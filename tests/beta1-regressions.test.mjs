/**
 * @yuanmou/pptx-kit v2.0.0-beta.1 Regression & Architectural Verification Suite.
 * Covers all 9 low-level bug fixes + all 5 architectural upgrades + optional live LO check.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';

import {
  rotatedBoundingBox,
  makeResolvedBox,
  parseSvgPathToCommands,
  resolveDeckToSceneGraph,
  computeDeckSlotBudgets,
  compileSceneGraphToPptx,
  runAll11HardGates,
  tokenizeForWrap,
  layoutParagraphs,
  FontRegistry,
  probeImageDimensions,
  computeImagePlacementAndCrop,
  base64ToBytes,
  bytesToBase64,
  getCommercialIconPath,
  listCommercialIcons,
  validateSlideIR,
} from '../packages/pptx-core/index.mjs';

import { checkEnvironment, renderPptxToPngsTier1 } from '../packages/pptx-cli/src/render/pipeline.mjs';
import { parsePdfBboxLayoutXml, parsePdfImagesList } from '../packages/pptx-cli/src/pdf/poppler.mjs';
import { normalizeIndexMeta, syncIndexStreaming, searchSlidesV2 } from '../packages/pptx-cli/src/providers/sqlite-v2.mjs';
import { encodePng, buildCompareSheetPng } from '../packages/pptx-cli/src/vision/compare.mjs';
import { parseFidelityReport } from '../packages/pptx-cli/src/cli/deck.mjs';

const BASE_CONTRACT = {
  schemaVersion: '2.0',
  canvas: { widthPx: 1280, heightPx: 720 },
  safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
  surfaceGrammar: { cardRadiusPx: 12, borderWidthPx: 1, fillStyle: 'flat-card', shadowPreset: 'none' },
  palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB', accent2: '#0EA5E9' },
  fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
};

test('Bug 1: rotatedBoundingBox & makeResolvedBox expand AABB accurately for 30° and -45°', () => {
  const b30 = makeResolvedBox(100, 100, 200, 100, 30);
  const expectedW30 = 200 * Math.cos(Math.PI / 6) + 100 * Math.sin(Math.PI / 6);
  const expectedH30 = 200 * Math.sin(Math.PI / 6) + 100 * Math.cos(Math.PI / 6);
  assert.ok(Math.abs((b30.aabbPx.maxX - b30.aabbPx.minX) - expectedW30) < 0.2);
  assert.ok(Math.abs((b30.aabbPx.maxY - b30.aabbPx.minY) - expectedH30) < 0.2);

  const bNeg45 = rotatedBoundingBox({ left: 0, top: 0, width: 100, height: 100 }, -45);
  assert.ok(Math.abs(bNeg45.width - Math.SQRT2 * 100) < 0.2);
  assert.ok(Math.abs(bNeg45.height - Math.SQRT2 * 100) < 0.2);
});

test('Bug 2: SVG Path parser handles A/a elliptical arcs, S/s & T/t smooth curves and rejects bad tokens without hanging', () => {
  const arcCmds = parseSvgPathToCommands('M10 10 A20 20 0 0 1 50 10 a10 10 0 1 0 20 0 Z');
  const cubics = arcCmds.filter((c) => c.cubicBezTo);
  assert.ok(cubics.length >= 2, 'Elliptical arcs must convert to cubicBezTo curves');
  const lastCubic = cubics[cubics.length - 1].cubicBezTo;
  assert.ok(Math.abs(lastCubic.x - 70) < 0.05 && Math.abs(lastCubic.y - 10) < 0.05, 'Relative arc endpoint must track curX/curY');

  const smoothCmds = parseSvgPathToCommands('M0 0 C10 0 20 10 20 20 S30 40 40 40 Q50 50 60 40 T80 40');
  assert.equal(smoothCmds.filter((c) => c.cubicBezTo).length, 2);
  assert.equal(smoothCmds.filter((c) => c.quadBezTo).length, 2);

  assert.throws(() => parseSvgPathToCommands('M0 0 @@@ L10 10'), /Unexpected SVG path token|Invalid SVG path/i);
});

test('Bug 3: Inscribed shape bounds (triangle/trapezoid) & compact 26px pill badge avoid false G05 overflow', async () => {
  const slide = {
    schemaVersion: '2.0',
    phase: 'phase2',
    slideIndex: 1,
    mode: 'compose',
    nodes: [
      {
        id: 'tri_1',
        slot: 'slot:tri',
        type: 'shape',
        geometry: 'triangle',
        rect: { x: 80, y: 100, w: 300, h: 240 },
        fill: '#EFF6FF',
        paragraphs: [{ align: 'center', runs: [{ text: '顶层战略洞察', fontSize: 14, color: '#0F172A' }] }],
      },
      {
        id: 'pill_badge',
        slot: 'slot:badge',
        type: 'shape',
        preset: 'roundRect',
        radius: 13,
        rect: { x: 440, y: 100, w: 120, h: 26 },
        fill: '#2563EB',
        paragraphs: [{ align: 'center', runs: [{ text: '核心指标', fontSize: 12, bold: true, color: '#FFFFFF' }] }],
      },
    ],
  };

  const deck = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [slide] });
  const triNode = deck.slides[0].nodes.find((n) => n.id === 'tri_1');
  const pillNode = deck.slides[0].nodes.find((n) => n.id === 'pill_badge');

  assert.ok(triNode.text.contentBoxPx.w < 300 * 0.55, 'Triangle inscribed text width must shrink to ~0.48x');
  assert.ok(triNode.text.contentBoxPx.y > 100 + 240 * 0.25, 'Triangle text centroid must shift downward');
  assert.equal(pillNode.text.overflowPx, 0, 'Compact 26px badge must not trigger false text overflow');

  const budgets = computeDeckSlotBudgets(deck);
  const triBudget = budgets.slides[0].slots.find((s) => s.nodeId === 'tri_1');
  assert.equal(triBudget.shapeClass, 'triangle');
  assert.equal(triBudget.inscribedFactor.w, 0.48);
});

test('Bug 4: Chinese Kinsoku 避头尾 binds punctuation & single-line text uses literal ~1.05x height', () => {
  const tokens = tokenizeForWrap('核心洞察，启动（第一阶段）。');
  assert.ok(tokens.includes('察，'), 'Closing comma must bind to preceding glyph');
  assert.ok(tokens.includes('（第'), 'Opening paren must bind to following glyph');
  assert.ok(tokens.includes('段）。'), 'Closing paren+period must bind to preceding glyph');

  const reg = new FontRegistry();
  const layout = layoutParagraphs(
    [{ lineHeight: 1.5, runs: [{ text: '单行徽章', fontFamily: 'Inter', fontFamilyEA: 'PingFang SC', fontSizePt: 12, bold: false, italic: false, underline: false, color: { r: 0, g: 0, b: 0, a: 1, hex6: '#000000' } }] }],
    { x: 0, y: 0, w: 120, h: 20 },
    'middle',
    reg,
  );
  assert.equal(layout.lines.length, 1);
  assert.ok(layout.measuredHeightPx <= 12 * (96 / 72) * 1.06, 'Single-line height must not include trailing multi-line leading');
  assert.equal(layout.overflowPx, 0);
});

test('Bug 5: probeImageDimensions parses real PNG/GIF/SVG & computeImagePlacementAndCrop refuses 200x200 fabrication', () => {
  const pngBytes = encodePng(32, 16, new Uint8Array(32 * 16 * 4).fill(200));
  const probed = probeImageDimensions(pngBytes);
  assert.equal(probed.width, 32);
  assert.equal(probed.height, 16);
  assert.equal(probed.contentType, 'image/png');

  const svgDim = probeImageDimensions(new TextEncoder().encode('<svg viewBox="0 0 640 360"></svg>'));
  assert.equal(svgDim.width, 640);
  assert.equal(svgDim.height, 360);

  assert.throws(
    () => computeImagePlacementAndCrop({ frame: { x: 0, y: 0, w: 400, h: 200 }, fit: 'cover' }),
    /requires real sourceWidth\/sourceHeight or valid image bytes/,
  );
});

test('Bug 6: base64ToBytes strips data URI, supports Base64URL, auto-pads, and rejects invalid chars', () => {
  const orig = new Uint8Array([0xfb, 0xff, 0xfe, 0x01, 0x02]);
  const b64 = bytesToBase64(orig);
  const b64url = b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const decoded = base64ToBytes(`data:image/png;base64,${b64url}`);
  assert.deepEqual(decoded, orig);

  assert.throws(() => base64ToBytes('ABCD$EFG'), /Invalid Base64 character/i);
});

test('Bug 7: checkEnvironment exposes multi-page pdfRasterizer without sips', () => {
  const env = checkEnvironment();
  assert.equal(env.pythonRequired, false);
  assert.equal(Object.prototype.hasOwnProperty.call(env.tools, 'sips'), false, 'Broken sips branch must be removed');
});

test('Bug 8: parsePdfBboxLayoutXml & parsePdfImagesList parse Poppler structured output cleanly', () => {
  const sampleXml = `<!DOCTYPE html><html><body><doc><page width="960" height="540"><block xMin="40" yMin="30" xMax="400" yMax="70"><line xMin="40" yMin="30" xMax="400" yMax="70"><word xMin="40" yMin="30" xMax="180" yMax="70">Strategy</word><word xMin="190" yMin="30" xMax="400" yMax="70">Roadmap</word></line></block></page></doc></body></html>`;
  const pages = parsePdfBboxLayoutXml(sampleXml);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].blocks[0].lines[0].words.length, 2);
  assert.equal(pages[0].blocks[0].lines[0].words[0].xMin, 40);

  const listText = `page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio
--------------------------------------------------------------------------------------------
   2     0 image    1280   720  rgb     3   8  jpeg   no        12  0   150   150  120K 4.4%
   1     1 smask     400   300  gray    1   8  image  no        13  0   150   150   10K 8.3%
   1     0 image     800     2  rgb     3   8  image  no        11  0   150   150    1K 20%`;
  const imgs = parsePdfImagesList(listText);
  assert.equal(imgs[0].page, 1);
  assert.equal(imgs[0].isThinStrip, true);
  assert.equal(imgs[1].isMask, true);
  assert.equal(imgs[2].page, 2);
  assert.equal(imgs[2].isMask, false);
});

test('Bug 9 & Arch 2: normalizeIndexMeta handles real production schema without url + Anti-Frankenstein tone/deck_hash ranking', async () => {
  const realMeta = {
    version: '2026.12.10',
    updated_at: '2026-12-10T08:00:00Z',
    full_db_bytes: 123456,
    full_db_sha256: 'a'.repeat(64),
    full_gz_mb: 18.2,
    lite_gz_mb: 4.1,
    checks: { total_slides: 116000 },
  };
  const norm = normalizeIndexMeta(realMeta, true);
  assert.equal(norm.sha256, 'a'.repeat(64));
  assert.equal(norm.url, null);
  assert.equal(norm.variant, 'lite');

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-beta1-db-'));
  try {
    const dbPath = path.join(tmpDir, 'index.db');
    const gzBytes = gzipSync(Buffer.from('SQLite stub payload'));
    const syncRes = await syncIndexStreaming({
      localDbPath: dbPath,
      fetchMeta: async () => realMeta,
      downloader: async () => Readable.from([gzBytes]),
    });
    assert.equal(syncRes.status, 'updated');

    // Create a real SQLite DB to test Anti-Frankenstein polarity + deck_hash exclusion/affinity
    const searchDbPath = path.join(tmpDir, 'search.db');
    const db = new DatabaseSync(searchDbPath);
    db.exec(`
      CREATE TABLE slides (
        slide_id TEXT, page_role TEXT, archetype TEXT, diagram_family TEXT,
        stars INT, deck_hash TEXT, tone_chrome TEXT, raw_layout TEXT, slot_v2 TEXT
      );
      INSERT INTO slides VALUES
        ('CP_01', '策略规划', 'matrix_grid', 'comparison', 5, 'deck_A', 'dark_chrome', '3 card layout', '{"columns":3}'),
        ('CP_02', '策略规划', 'matrix_grid', 'comparison', 5, 'deck_B', 'light_clean', '3 card layout', '{"columns":3}'),
        ('CP_03', '策略规划', 'matrix_grid', 'comparison', 5, 'deck_B', 'light_clean', '3 card duplicate deck', '{"columns":3}'),
        ('CP_04', '策略规划', 'matrix_grid', 'comparison', 4, 'deck_C', 'light_clean', 'table matrix', '{"columns":4}');
    `);
    db.close();

    const found = searchSlidesV2(searchDbPath, {
      pageRole: '策略规划',
      preferredTonePolarity: 'light',
      capacityTier: 'compact',
      limit: 4,
    });
    assert.equal(found.candidates[0].slideId, 'CP_02', 'Light polarity candidate must outrank dark candidate');
    const deckBCount = found.candidates.filter((c) => c.deckHash === 'deck_B').length;
    assert.equal(deckBCount, 1, 'Intra-slide same deck_hash must be mutually excluded');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Arch 3: anchorTo relative snapping, node-port connector, and 60+ built-in commercial icons compile to valid PPTX', async () => {
  assert.ok(listCommercialIcons().length >= 60, 'Commercial icon catalog must have >=60 icons');
  assert.ok(getCommercialIconPath('target'), 'Built-in icon "target" must exist');

  const slide = {
    schemaVersion: '2.0',
    phase: 'phase2',
    slideIndex: 1,
    mode: 'compose',
    nodes: [
      {
        id: 'card_1',
        type: 'shape',
        preset: 'roundRect',
        radius: 12,
        rect: { x: 80, y: 180, w: 320, h: 200 },
        fill: '#F8FAFC',
        stroke: { color: '#CBD5E1', width: 1 },
      },
      {
        id: 'card_2',
        type: 'shape',
        preset: 'roundRect',
        radius: 12,
        rect: { x: 480, y: 180, w: 320, h: 200 },
        fill: '#F8FAFC',
        stroke: { color: '#CBD5E1', width: 1 },
      },
      {
        id: 'badge_1',
        type: 'shape',
        preset: 'roundRect',
        radius: 12,
        width: 44,
        height: 26,
        anchorTo: { targetId: 'card_1', position: 'top-left-straddle' },
        fill: '#2563EB',
        paragraphs: [{ align: 'center', runs: [{ text: '01', fontSize: 12, bold: true, color: '#FFFFFF' }] }],
      },
      {
        id: 'icon_1',
        type: 'icon',
        name: 'target',
        color: '#2563EB',
        rect: { x: 100, y: 220, w: 28, h: 28 },
      },
      {
        id: 'conn_1',
        type: 'connector',
        from: { nodeId: 'card_1', port: 'right' },
        to: { nodeId: 'card_2', port: 'left' },
        tailEnd: 'triangle',
      },
    ],
  };

  assert.equal(validateSlideIR(slide).ok, true);
  const deck = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [slide] });
  const badge = deck.slides[0].nodes.find((n) => n.id === 'badge_1');
  const conn = deck.slides[0].nodes.find((n) => n.id === 'conn_1');
  const ico = deck.slides[0].nodes.find((n) => n.id === 'icon_1');

  assert.equal(badge.box.xPx, 96);
  assert.equal(badge.box.yPx, 167);
  assert.equal(conn.fromPx.x, 400);
  assert.equal(conn.toPx.x, 480);
  assert.equal(ico.kind, 'svgPath');
  assert.ok(ico.commands.length > 0);

  const pptxBytes = await compileSceneGraphToPptx(deck);
  const qa = await runAll11HardGates({ resolvedDeck: deck, pptxBytes });
  assert.equal(qa.ok, true, `11 hard gates failed: ${JSON.stringify(qa.gates.filter((g) => !g.pass))}`);
});

test('Arch 4: Anti-forgery Render-SHA256 & Round>=2 history check + compare_sheet PNG composition', () => {
  const fakeSha = 'f'.repeat(64);
  const missingSha = parseFidelityReport('Score: 90\nP0: 0\nRound: 1', { expectedRenderSha256: fakeSha });
  assert.equal(missingSha.passed, false);

  const forgedRound2 = parseFidelityReport(`Score: 60\nP0: 2\nRound: 2\nRender-SHA256: ${fakeSha}`, {
    expectedRenderSha256: fakeSha,
    requirePriorHistoryForRound2: true,
    hasPriorFailedReceipt: false,
  });
  assert.equal(forgedRound2.passed, false, 'Forged Round 2 without prior failed receipt must be rejected');

  const p0Round2 = parseFidelityReport(`Score: 76\nP0: 1\nRound: 2\nRender-SHA256: ${fakeSha}`, {
    expectedRenderSha256: fakeSha,
    requirePriorHistoryForRound2: true,
    hasPriorFailedReceipt: true,
  });
  assert.equal(p0Round2.passed, false, 'ADR-034: Round 2 circuit breaker must NEVER waive P0 > 0');

  const validRound2 = parseFidelityReport(`Score: 76\nP0: 0\nRound: 2\nRender-SHA256: ${fakeSha}`, {
    expectedRenderSha256: fakeSha,
    requirePriorHistoryForRound2: true,
    hasPriorFailedReceipt: true,
  });
  assert.equal(validRound2.passed, true);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-sheet-'));
  try {
    const p1 = path.join(tmpDir, 'ref.png');
    const p2 = path.join(tmpDir, 'out.png');
    const sheetPath = path.join(tmpDir, 'compare_sheet_01.png');
    writeFileSync(p1, encodePng(40, 20, new Uint8Array(40 * 20 * 4).fill(180)));
    writeFileSync(p2, encodePng(40, 20, new Uint8Array(40 * 20 * 4).fill(90)));
    const sheet = buildCompareSheetPng({ refPngPath: p1, renderedPngPath: p2, outPath: sheetPath });
    assert.equal(existsSync(sheetPath), true);
    assert.equal(sheet.width, 96);
    assert.equal(sheet.height, 20);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Arch 5: Live LibreOffice multi-page rasterization smoke test (gracefully skips if sandbox EPERM)', async () => {
  const env = checkEnvironment();
  if (!env.tools.soffice) return;
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-lo-smoke-'));
  try {
    const slides = [1, 2].map((idx) => ({
      schemaVersion: '2.0',
      phase: 'phase2',
      slideIndex: idx,
      mode: 'compose',
      nodes: [
        {
          id: `title_${idx}`,
          type: 'textbox',
          rect: { x: 64, y: 64, w: 600, h: 60 },
          paragraphs: [{ runs: [{ text: `Slide ${idx}`, fontSize: 28, bold: true, color: '#0F172A' }] }],
        },
      ],
    }));
    const deck = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides });
    const pptxBytes = await compileSceneGraphToPptx(deck);
    const pptxPath = path.join(tmpDir, 'two-slides.pptx');
    writeFileSync(pptxPath, pptxBytes);
    try {
      const res = renderPptxToPngsTier1(pptxPath, path.join(tmpDir, 'out'), { expectedSlideCount: 2 });
      assert.equal(res.pngPaths.length, 2);
    } catch (err) {
      if (/EPERM|EACCES|ENOENT/i.test(err.message)) {
        // Expected under macOS Seatbelt sandbox
        assert.ok(true);
      } else {
        throw err;
      }
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
