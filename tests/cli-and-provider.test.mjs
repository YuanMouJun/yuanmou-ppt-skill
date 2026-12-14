import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkEnvironment,
  encodePng,
  decodePng,
  compareSlidePngs,
  buildComparePdf,
  searchSlidesV2,
  harvestPrecompiledIr,
  syncIndexStreaming,
  evaluateBlindEvalTrigger,
  runCli,
} from '../packages/pptx-cli/index.mjs';

test('checkEnvironment reports zero Python requirement and valid render tier', () => {
  const env = checkEnvironment();
  assert.equal(env.pythonRequired, false);
  assert.ok(env.renderTier === 'tier1-libreoffice' || env.renderTier === 'tier2-svg-approx');
});

test('Pure-Node PNG encode/decode, Sobel edge compare, heatmap/X-Ray/hotspots, and compare.pdf', () => {
  const tmp = path.join(os.tmpdir(), `yuanmou-vision-test-${Date.now()}`);
  mkdirSync(tmp, { recursive: true });
  try {
    const W = 160, H = 96;
    const rgbaA = new Uint8Array(W * H * 4);
    const rgbaB = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const inBox = x > 20 && x < 140 && y > 16 && y < 80;
        rgbaA[i] = inBox ? 37 : 255; rgbaA[i + 1] = inBox ? 99 : 255; rgbaA[i + 2] = inBox ? 235 : 255; rgbaA[i + 3] = 255;
        const inBoxB = x > 24 && x < 140 && y > 16 && y < 80;
        rgbaB[i] = inBoxB ? 37 : 255; rgbaB[i + 1] = inBoxB ? 99 : 255; rgbaB[i + 2] = inBoxB ? 235 : 255; rgbaB[i + 3] = 255;
      }
    }

    const pA = path.join(tmp, 'ref.png');
    const pB = path.join(tmp, 'out.png');
    writeFileSync(pA, encodePng(W, H, rgbaA));
    writeFileSync(pB, encodePng(W, H, rgbaB));

    const decoded = decodePng(readFileSync(pA));
    assert.equal(decoded.width, W);
    assert.equal(decoded.height, H);

    const diff = compareSlidePngs(pA, pB, path.join(tmp, 'diff'));
    assert.ok(diff.edgeSimilarity >= 0 && diff.edgeSimilarity <= 1);
    assert.equal(diff.top2Hotspots.length, 2);
    assert.ok(existsSync(diff.artifacts.heatmapPath));
    assert.ok(existsSync(diff.artifacts.xrayPath));
    assert.equal(diff.artifacts.hotspotZoomPaths.length, 2);

    const pdfPath = path.join(tmp, 'compare.pdf');
    const pdfRes = buildComparePdf([{ refPng: pA, renderedPng: pB }], pdfPath);
    assert.equal(pdfRes.pageCount, 1);
    const pdfBytes = readFileSync(pdfPath);
    assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Million-scale SQLite v2: streaming gunzip sync, FTS5, _taxonomy_meta, deck_hash exclusion, preview_locator & harvest-ir', async () => {
  const tmp = path.join(os.tmpdir(), `yuanmou-sqlite-test-${Date.now()}`);
  mkdirSync(tmp, { recursive: true });
  try {
    const srcDbPath = path.join(tmp, 'source.db');
    const db = new DatabaseSync(srcDbPath);
    db.exec(`
      CREATE TABLE slides (
        slide_id TEXT PRIMARY KEY,
        page_role TEXT,
        archetype TEXT,
        diagram_family TEXT,
        stars INTEGER,
        deck_hash TEXT,
        tone_chrome TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        slot_v2 TEXT,
        preview_locator TEXT
      );
      CREATE VIRTUAL TABLE slides_fts USING fts5(raw_layout, raw_visual, content='slides', content_rowid='rowid');
      CREATE TABLE _taxonomy_meta (category TEXT, canonical TEXT, aliases_json TEXT);
      INSERT INTO _taxonomy_meta VALUES ('domain', 'comparison_matrix', '["vs_table","benchmark_grid"]');
      INSERT INTO slides VALUES ('CP_00000000000000000001', 'content', 'comparison_matrix', 'matrix', 5, 'deck_A', 'dark-glass', '3-col glass card layout', 'deep navy gradient', '{"title":1}', 'oss://slides/cp1.png');
      INSERT INTO slides VALUES ('CP_00000000000000000002', 'content', 'comparison_matrix', 'matrix', 5, 'deck_A', 'dark-glass', '3-col glass card duplicate deck', 'deep navy gradient', '{"title":1}', 'oss://slides/cp2.png');
      INSERT INTO slides VALUES ('CP_00000000000000000003', 'content', 'comparison_matrix', 'matrix', 4, 'deck_B', 'light-clean', '3-col glass card layout', 'minimal white', '{"title":1}', 'oss://slides/cp3.png');
      INSERT INTO slides_fts(slides_fts) VALUES('rebuild');
    `);
    db.close();

    const gzBytes = gzipSync(readFileSync(srcDbPath));
    const localDb = path.join(tmp, 'synced.db');
    const mockFetch = async (url) => {
      if (url.endsWith('meta.json')) {
        return new Response(JSON.stringify({ hot4Star: { url: 'local://index.db.gz', sha256: 'abc123' } }), { status: 200 });
      }
      return new Response(new ReadableStream({
        start(ctrl) { ctrl.enqueue(gzBytes); ctrl.close(); },
      }), { status: 200 });
    };

    const sync1 = await syncIndexStreaming({ metaUrl: 'local://meta.json', localDbPath: localDb, fetchImpl: mockFetch });
    assert.equal(sync1.status, 'updated');
    const sync2 = await syncIndexStreaming({ metaUrl: 'local://meta.json', localDbPath: localDb, fetchImpl: mockFetch });
    assert.equal(sync2.status, 'up-to-date');
    assert.equal(sync2.bytesDownloaded, 0);

    const search = searchSlidesV2(localDb, {
      pageRole: 'content',
      archetype: 'vs_table',
      visualQuery: 'glass card',
      minStars: 4,
    });
    assert.equal(search.capabilities.hasFts5, true);
    assert.equal(search.capabilities.hasPreviewLocator, true);
    assert.equal(search.candidates.length, 2);
    assert.equal(search.candidates[0].slideId, 'CP_00000000000000000001');
    assert.equal(search.candidates[0].previewLocator, 'oss://slides/cp1.png');

    const harvested = harvestPrecompiledIr({
      dbPath: localDb,
      slideId: 'CP_00000000000000000001',
      slideIr: { schemaVersion: '2.0', phase: 'phase1', slideIndex: 1, mode: 'compose', nodes: [] },
    });
    assert.equal(harvested.updated, 1);

    const afterHarvest = searchSlidesV2(localDb, { pageRole: 'content', minStars: 5 });
    assert.equal(afterHarvest.candidates[0].precompiledIr.schemaVersion, '2.0');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Zero-escape-hatch CLI rejects --allow-single-stage and routes binary blind-eval correctly', async () => {
  await assert.rejects(
    () => runCli(['verify', '--allow-single-stage']),
    /permanently removed in v2\.0/,
  );

  assert.equal(evaluateBlindEvalTrigger({ slideCount: 4, isReplica: false, isPathALocalEdit: false }).trigger, false);
  assert.equal(evaluateBlindEvalTrigger({ slideCount: 10, isReplica: false, isPathALocalEdit: true }).trigger, false);
  const fullEval = evaluateBlindEvalTrigger({ slideCount: 6, isReplica: false, isPathALocalEdit: false });
  assert.equal(fullEval.trigger, true);
  assert.equal(fullEval.standard.minScore, 80);
  assert.equal(fullEval.standard.maxP0Defects, 0);
  assert.equal(fullEval.standard.maxRepairRounds, 2);
});
