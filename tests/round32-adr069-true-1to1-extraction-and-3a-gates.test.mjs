import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  encodePng,
  decodePng,
  hueShiftImageFilePreservingLightness,
  sampleShellPaletteFromPng,
  evaluateStage3aVisualFidelity,
} from '../packages/pptx-cli/src/vision/compare.mjs';
import { remapChromaticColorPreservingLightness, computeRgbChroma } from '../packages/pptx-core/src/surgery/extract-layout.mjs';
import { runLockLayout } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runExtractPptxBatchFromWorkerPlan } from '../packages/pptx-cli/src/m3-capsule/extract-pptx.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';

function makeSolidOrSplitPng(filePath, w, h, pixelFn) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [r, g, b, a = 255] = pixelFn(x, y, w, h);
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
    }
  }
  fs.writeFileSync(filePath, encodePng(w, h, rgba));
  return filePath;
}

test('ADR-069 (1): hueShiftImageFilePreservingLightness shifts pink backdrop toward blue while keeping lightness & neutrals', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr069_hs_'));
  try {
    const inPng = makeSolidOrSplitPng(path.join(tmp, 'pink.png'), 40, 20, (x) => (
      x < 20 ? [246, 206, 214, 255] : [250, 250, 250, 255]
    ));
    const outPng = path.join(tmp, 'blue.png');
    const res = hueShiftImageFilePreservingLightness(inPng, outPng, '#2B78C5');
    assert.equal(res.ok, true);
    assert.ok(res.shiftedRatio > 0.4 && res.shiftedRatio < 0.6, `expected ~50% shifted pixels, got ${res.shiftedRatio}`);

    const decoded = decodePng(fs.readFileSync(outPng));
    // Left half (pink -> light blue): blue channel now dominates red, high lightness preserved
    const lIdx = (10 * 40 + 5) * 4;
    const lr = decoded.rgba[lIdx], lg = decoded.rgba[lIdx + 1], lb = decoded.rgba[lIdx + 2];
    assert.ok(lb > lr, `expected blue > red on shifted pixel, got rgb(${lr},${lg},${lb})`);
    assert.ok((lr + lg + lb) / 3 > 195, `expected airy lightness preserved, got rgb(${lr},${lg},${lb})`);
    // Right half (neutral near-white) untouched
    const rIdx = (10 * 40 + 35) * 4;
    assert.equal(decoded.rgba[rIdx], 250);
    assert.equal(decoded.rgba[rIdx + 1], 250);
    assert.equal(decoded.rgba[rIdx + 2], 250);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-069 (2): sampleShellPaletteFromPng preserves light ice-blue shell brightness & evaluateStage3aVisualFidelity catches polarity inversion', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr069_pal_'));
  try {
    const iceBluePng = makeSolidOrSplitPng(path.join(tmp, 'ice_shell.png'), 160, 90, (x, y) => (
      y > 30 && y < 60 && x > 40 && x < 120 ? [116, 178, 224, 255] : [236, 245, 252, 255]
    ));
    const darkNavyPng = makeSolidOrSplitPng(path.join(tmp, 'dark_navy.png'), 160, 90, () => [18, 35, 96, 255]);

    const pal = sampleShellPaletteFromPng(iceBluePng);
    assert.ok(pal);
    assert.equal(pal.isDarkBg, false);
    assert.ok(pal.meanLuma > 0.78, `expected light shell meanLuma > 0.78, got ${pal.meanLuma}`);
    assert.ok(pal.accent1.startsWith('#') && pal.accentSoft.startsWith('#'));

    const fid = evaluateStage3aVisualFidelity(iceBluePng, darkNavyPng);
    assert.equal(fid.polarityInverted, true);
    assert.ok(fid.lumaShift > 0.5);

    const sameFid = evaluateStage3aVisualFidelity(iceBluePng, iceBluePng);
    assert.equal(sameFid.polarityInverted, false);
    assert.ok(sameFid.structuralCorr > 0.95);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-069 (3): schemeClr pastel accent lightness preservation helper keeps light accents airy', () => {
  const origPastelPink = '#F4B8C4';
  assert.ok(computeRgbChroma(origPastelPink) >= 0.12);
  const remapped = remapChromaticColorPreservingLightness(origPastelPink, '#122360');
  const r = parseInt(remapped.slice(1, 3), 16);
  const g = parseInt(remapped.slice(3, 5), 16);
  const b = parseInt(remapped.slice(5, 7), 16);
  assert.ok(b > r, `expected blue hue shift, got ${remapped}`);
  assert.ok((r + g + b) / 3 > 175, `expected pastel lightness preserved instead of crushed to #122360, got ${remapped}`);
});

test('ADR-069 (4): extract-pptx-batch fails closed (ok: false) when a real template failure occurs & keeps legitimate fallback ok: true', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr069_ext_'));
  try {
    const dbPath = path.join(tmp, 'idx.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        file_name TEXT,
        physical_page INTEGER
      );
      CREATE TABLE source_records (
        source_sha256 TEXT PRIMARY KEY,
        file_name TEXT,
        source_file_id TEXT,
        format TEXT
      );
    `);
    db.prepare('INSERT INTO pages VALUES (?,?,?,?)').run('CP_no_fid', '1111111111111111', 'sample.pdf', 1);
    db.prepare('INSERT INTO source_records VALUES (?,?,?,?)').run('1111111111111111', 'sample.pdf', '', 'pdf');
    db.close();

    // Legitimate NO_SOURCE_FILE_ID stays ok: true and counted in rasterPdfFallbackCount
    const wpFallback = path.join(tmp, 'wp_fallback.json');
    fs.writeFileSync(wpFallback, JSON.stringify({
      waves: [{ workers: [{ pages: [{ pageId: 'P01', selectedTemplateId: 'CP_no_fid', layoutPath: path.join(tmp, 'p01/layout.json') }] }] }],
    }));
    const resFallback = await runExtractPptxBatchFromWorkerPlan({ workerPlanPath: wpFallback, dbPath, forcePublicTrial: true });
    assert.equal(resFallback.ok, true);
    assert.equal(resFallback.failedCount, 0);
    assert.equal(resFallback.rasterPdfFallbackCount, 1);

    // Real TEMPLATE_NOT_FOUND failure -> ok: false, failedCount: 1
    const wpFail = path.join(tmp, 'wp_fail.json');
    fs.writeFileSync(wpFail, JSON.stringify({
      waves: [{ workers: [{ pages: [{ pageId: 'P01', selectedTemplateId: 'CP_MISSING_XYZ', layoutPath: path.join(tmp, 'p02/layout.json') }] }] }],
    }));
    const resFail = await runExtractPptxBatchFromWorkerPlan({ workerPlanPath: wpFail, dbPath, forcePublicTrial: true });
    assert.equal(resFail.ok, false);
    assert.equal(resFail.failedCount, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-069 (5): runLockLayout enforces EXTRACTION_BYPASSED & CLIPART_ON_PHOTO_TEMPLATE and blocks non-extracted ir-cache harvest', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr069_lock_'));
  try {
    const deckPath = path.join(tmp, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3',
      brandLabel: 'TestBrand',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#2563EB', accent2: '#0EA5E9' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    }));

    // Case A: EXTRACTION_BYPASSED when extract_report.json failed with timeout
    const slideA = path.join(tmp, 'slides', 'P01');
    fs.mkdirSync(slideA, { recursive: true });
    const layoutA = path.join(slideA, 'layout.json');
    fs.writeFileSync(path.join(slideA, 'skeleton_brief.json'), JSON.stringify({ selectedTemplateId: 'CP_t1', sourceFormat: 'pdf' }));
    fs.writeFileSync(path.join(slideA, 'extract_report.json'), JSON.stringify({ ok: false, reason: 'EXTRACT_FAILED', message: 'timeout' }));
    fs.writeFileSync(layoutA, JSON.stringify({
      schemaVersion: '2.3', pageId: 'P01', pageType: 'content', selectedTemplateId: 'CP_t1', background: '#FFFFFF',
      nodes: [{ id: 't1', type: 'text', slot: 'title', rect: { x: 60, y: 60, w: 600, h: 60 }, runs: [] }],
    }));
    const lockA = await runLockLayout({ contractPath: deckPath, layoutPath: layoutA, pageId: 'P01', renderPreview: false });
    assert.equal(lockA.ok, false);
    assert.equal(lockA.errorCode, 'EXTRACTION_BYPASSED');

    // Case B: CLIPART_ON_PHOTO_TEMPLATE when non-extracted layout has 0 images on 4-image template
    const slideB = path.join(tmp, 'slides', 'P02');
    fs.mkdirSync(slideB, { recursive: true });
    const layoutB = path.join(slideB, 'layout.json');
    fs.writeFileSync(path.join(slideB, 'skeleton_brief.json'), JSON.stringify({ selectedTemplateId: 'CP_t2', slot_v2: 'image_slots: 4' }));
    fs.writeFileSync(layoutB, JSON.stringify({
      schemaVersion: '2.3', pageId: 'P02', pageType: 'content', selectedTemplateId: 'CP_t2', background: '#FFFFFF',
      nodes: [
        { id: 'r1', type: 'shape', preset: 'rect', rect: { x: 60, y: 120, w: 200, h: 200 }, fill: '#E2E8F0' },
        { id: 't1', type: 'text', slot: 'title', rect: { x: 60, y: 40, w: 600, h: 50 }, runs: [] },
      ],
    }));
    const lockB = await runLockLayout({ contractPath: deckPath, layoutPath: layoutB, pageId: 'P02', renderPreview: false });
    assert.equal(lockB.ok, false);
    assert.equal(lockB.errorCode, 'CLIPART_ON_PHOTO_TEMPLATE');

    // Case C: Hand-drawn layout without _provenance does NOT harvest into ir-cache
    const slideC = path.join(tmp, 'slides', 'P03');
    fs.mkdirSync(slideC, { recursive: true });
    const layoutC = path.join(slideC, 'layout.json');
    fs.writeFileSync(layoutC, JSON.stringify({
      schemaVersion: '2.3', pageId: 'P03', pageType: 'content', selectedTemplateId: 'CP_t3', background: '#FFFFFF',
      nodes: [{ id: 't1', type: 'text', slot: 'title', rect: { x: 60, y: 60, w: 600, h: 60 }, runs: [] }],
    }));
    const lockC = await runLockLayout({ contractPath: deckPath, layoutPath: layoutC, pageId: 'P03', renderPreview: false });
    assert.equal(lockC.ok, true);
    assert.equal(lockC.harvest, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-069/070 (6): M2 --lock-borrowed keeps healthy mother slides locked (no imageSlots unlock churn) & emits deckSeed.shellPalette', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr069_m2_'));
  try {
    const dbPath = path.join(tmp, 'idx.db');
    const qualityDbPath = path.join(tmp, 'quality.db');
    const cacheDir = path.join(tmp, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    makeSolidOrSplitPng(path.join(cacheDir, 'CP_sh_cov.png'), 160, 90, () => [235, 245, 253, 255]);

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY, full_sha256 TEXT, file_name TEXT, physical_page INTEGER,
        page_type TEXT, page_status TEXT, business_purpose TEXT, business_topic TEXT, raw_title TEXT,
        logic TEXT, archetype TEXT, raw_layout TEXT, raw_visual TEXT, tone_chrome TEXT, background TEXT,
        visual_traits TEXT, diagram_family TEXT, text_slots INTEGER, image_slots INTEGER,
        aesthetic_tier INTEGER, transferability INTEGER, capacity_tier TEXT, search_text TEXT,
        preview_locator TEXT, preview_status TEXT
      );
    `);
    const ins = db.prepare(`INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const anchor = 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111';
    const mother = 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222';
    ins.run('CP_sh_cov', anchor, '2026冰蓝套壳.pptx', 1, '封面', '正常', null, '美妆', '封面', null, 'hero_statement', '极简', '冰蓝留白', 'light_clean', '#EBF5FD', 'minimal', null, 2, 0, 5, 5, 'compact', '封面 美妆', null, 'ok');
    ins.run('CP_sh_end', anchor, '2026冰蓝套壳.pptx', 2, '封底', '正常', null, '美妆', '谢谢', null, 'hero_statement', '封底', '冰蓝留白', 'light_clean', '#EBF5FD', 'minimal', null, 1, 0, 5, 5, 'compact', '封底 美妆', null, 'ok');
    ins.run('CP_m_4img', mother, '2024母体.pdf', 55, '正文页', '正常', '执行规划', '排期', '4图展示页', 'parallel', 'matrix_grid', '四机截图', '浅色', 'light_clean', '#FFFFFF', 'clean', 'matrix', 4, 4, 4, 4, 'standard', '排期 里程碑 四图', null, 'ok');
    ins.run('CP_m_dr4img', mother, '2024母体.pdf', 56, '正文页', '正常', '洞察诊断', '生态', '4图直用页', 'parallel', 'matrix_grid', '四图直用', '浅色', 'light_clean', '#FFFFFF', 'clean', 'matrix', 4, 4, 4, 4, 'standard', '直用 生态', null, 'ok');
    ins.run('CP_lib_0img', anchor, '2026冰蓝套壳.pptx', 3, '正文页', '正常', '执行规划', '里程碑', '纯文字里程碑', 'timeline', 'process_pipeline', '时间轴', '冰蓝留白', 'light_clean', '#FFFFFF', 'clean', 'flow', 4, 0, 5, 5, 'standard', '里程碑 排期 时间轴 推进', null, 'ok');
    db.close();

    const qdb = new DatabaseSync(qualityDbPath);
    qdb.exec(`CREATE TABLE item_quality (slide_id TEXT PRIMARY KEY, blacklisted INTEGER NOT NULL DEFAULT 0, blacklist_reason TEXT, verified_score REAL, exposures INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);`);
    qdb.close();

    const planPath = path.join(tmp, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'seeding',
      borrowedDecks: [{ deckHash: mother, fileName: '2024母体.pdf', usage: '主干' }],
      structurePlan: { mode: 'backbone_plus_graft', backboneDeckHash: mother.slice(0, 12), scaffoldedFrom: { motherDeckHash: mother.slice(0, 12), motherContentCount: 2 } },
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '封面', archetype: 'hero_statement', imageSlotsNeeded: 0 },
        { pageId: 'P02', slideIndex: 2, pageType: 'content', pageRole: '执行规划', title: '里程碑', archetype: 'matrix_grid', diagramFamily: 'matrix', imageSlotsNeeded: 0, borrowedFrom: { deckHash: mother.slice(0, 12), contentPageId: 'CP_m_4img', physicalPage: 55, borrowMode: 'frame_and_logic' } },
        { pageId: 'P03', slideIndex: 3, pageType: 'content', pageRole: '洞察诊断', title: '直用四图', archetype: 'matrix_grid', diagramFamily: 'matrix', imageSlotsNeeded: 0, borrowedFrom: { deckHash: mother.slice(0, 12), contentPageId: 'CP_m_dr4img', physicalPage: 56, borrowMode: 'direct_reuse' } },
        { pageId: 'P04', slideIndex: 4, pageType: 'ending', title: '谢谢', archetype: 'hero_statement', imageSlotsNeeded: 0 },
      ],
    }));

    const outJson = path.join(tmp, 'batch.json');
    const outBoard = path.join(tmp, 'board.html');
    const batchRes = await runProviderCli([
      'batch-search', '--db', dbPath, '--quality-db', qualityDbPath, '--cache-dir', cacheDir,
      '--plan', planPath, '--scenario', 'seeding', '--anchor-deck', anchor, '--lock-borrowed',
      '--style-query', '冰蓝 留白', '--tone', 'light', '--limit', '3', '--no-download',
      '--out', outJson, '--board', outBoard,
    ]);
    const fallbacks = batchRes.borrowedFallbackPageIds || [];
    assert.ok(!fallbacks.includes('P02'), `ADR-070: healthy mother slide P02 MUST stay locked regardless of imageSlots (leave placeholders instead of unlocking), got ${JSON.stringify(fallbacks)}`);
    assert.ok(!fallbacks.includes('P03'), 'expected direct_reuse P03 to stay locked');
    assert.equal(batchRes.allPagesLocked, true);

    const bpOut = path.join(tmp, 'bp.json');
    const bp = await runProviderCli([
      'build-blueprint', '--candidates', outJson, '--plan', planPath, '--cache-dir', cacheDir, '--out', bpOut,
    ]);
    assert.ok(bp.deckSeed?.shellPalette, 'expected deckSeed.shellPalette sampled from cover refPng');
    assert.equal(bp.deckSeed.shellPalette.isDarkBg, false);
    assert.ok(bp.deckSeed.shellPalette.meanLuma > 0.85);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
