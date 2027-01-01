import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { searchReferenceDecksPureText, scaffoldPlanFromMotherDeckPureText } from '../packages/pptx-cli/src/shared/strategy-deck-search.mjs';
import { analyzeBitmapLayoutFromRgba } from '../packages/pptx-cli/src/pdf/raster-extractor.mjs';
import { detectOutlinedGlyphClusterIds, isTrivialPageNumberOrMark } from '../packages/pptx-cli/src/pdf/vector-extractor.mjs';
import { resolveDeckToSceneGraph } from '../packages/pptx-core/index.mjs';
import { writeFailureExtractReport } from '../packages/pptx-cli/src/m3-capsule/extract-pptx.mjs';
import { isCachedIrCompatible, loadIrFromLocalCache, saveIrToLocalCache } from '../packages/pptx-cli/src/shared/ir-cache.mjs';
import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runLockLayout } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import { isCacheableExtractedProvenance, isIncompatibleRoleDrift, isSourceExtractedProvenance } from '../packages/pptx-cli/src/shared/governance-rules.mjs';

function makeSyntheticRgba(w, h, fillFn) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fillFn(x, y);
      const i = (y * w + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

test('ADR-072 (1): Content-first search-ref-decks gives ZERO format bonus to .pptx over content-equivalent .pdf', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr072_search_'));
  try {
    const dbPath = path.join(tmp, 'test.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        page_key TEXT PRIMARY KEY,
        full_sha256 TEXT,
        physical_page INTEGER,
        content_page_id TEXT UNIQUE,
        file_name TEXT,
        page_status TEXT,
        page_type TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        raw_title TEXT,
        logic TEXT,
        archetype TEXT,
        aesthetic_tier INTEGER,
        tone_chrome TEXT,
        visual_traits TEXT,
        background TEXT,
        raw_visual TEXT,
        raw_layout TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        preview_file TEXT
      );
    `);
    const ins = db.prepare(`INSERT INTO pages VALUES (?, ?, ?, ?, ?, 'ok', ?, ?, ?, ?, ?, ?, ?, 'light|minimal', '简洁', '白底', '紫色', '左右分栏', 1, 4, ?)`);
    for (let i = 1; i <= 5; i++) {
      ins.run(`pdf_${i}`, 'aaaa1111bbbb2222aaaa1111bbbb2222', i, `CP_PDF_${i}`, '2026美妆精华小红书种草提案.pdf', i === 1 ? 'cover' : 'content', '策略规划', '美妆护肤精华种草', `精华种草策略${i}`, '种草框架', 'matrix_grid', 5, `CP_PDF_${i}.png`);
      ins.run(`pptx_${i}`, 'cccc3333dddd4444cccc3333dddd4444', i, `CP_PPTX_${i}`, '2026美妆精华小红书种草提案.pptx', i === 1 ? 'cover' : 'content', '策略规划', '美妆护肤精华种草', `精华种草策略${i}`, '种草框架', 'matrix_grid', 5, `CP_PPTX_${i}.png`);
    }
    db.close();

    const res = await searchReferenceDecksPureText(dbPath, { query: '美妆精华 小红书种草', scenario: 'seeding', limit: 5 });
    const pdfHit = res.decks.find((d) => d.sourceFormat === 'pdf');
    const pptxHit = res.decks.find((d) => d.sourceFormat === 'pptx');
    assert.ok(pdfHit && pptxHit, `both pdf and pptx decks should be returned, got ${JSON.stringify(res.decks)}`);
    assert.equal(pdfHit.matchScore, pptxHit.matchScore, 'content-equivalent PDF and PPTX MUST receive identical matchScore (zero extractability bias)');
    assert.equal(pptxHit.extractableHint, 'native_pptx');
    assert.equal(pdfHit.extractableHint, 'pdf_vector_or_raster');

    // Also verify scaffoldPlanFromMotherDeckPureText does NOT reject a raster PDF mother deck
    const scaf = await scaffoldPlanFromMotherDeckPureText(dbPath, { motherDeckHash: 'aaaa1111bbbb2222aaaa1111bbbb2222', scenario: 'seeding' });
    assert.equal(scaf.plan.structurePlan.scaffoldedFrom.motherDeckHash, 'aaaa1111bbbb');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-072 (2): analyzeBitmapLayoutFromRgba reconstructs background, solid panel, photo slot, rotated label filter, text colors & column alignment', () => {
  const W = 640;
  const H = 360;
  // Deep purple bg (#563078), right light lavender panel (#CFC5D5), noisy left product visual, dark purple text pixels
  const rgba = makeSyntheticRgba(W, H, (x, y) => {
    // High-variance left visual region (x: 40..170, y: 50..320)
    if (x >= 40 && x <= 170 && y >= 50 && y <= 320) {
      const v = ((x * 37 + y * 91) ^ (x * y)) & 255;
      return [v, (v * 3) & 255, (255 - v) & 255];
    }
    // Right solid lavender panel (x: 180..610, y: 24..336)
    if (x >= 180 && x <= 610 && y >= 24 && y <= 336) {
      // Simulate dark-purple glyphs inside title box (x: 240..380, y: 78..102)
      if (x >= 245 && x <= 375 && y >= 82 && y <= 98 && (x % 6 < 3)) {
        return [58, 25, 94]; // #3A195E
      }
      // Simulate dark charcoal body glyphs inside centered column
      if (x >= 240 && x <= 310 && y >= 210 && y <= 226 && (x % 5 < 2)) {
        return [45, 45, 55];
      }
      return [207, 197, 213]; // #CFC5D5
    }
    return [86, 48, 120]; // #563078
  });

  const ocrItems = [
    // Rotated product label on bottle (MUST be filtered out!)
    { text: 'PERFECT RENEW', confidence: 0.99, x: 0.14, y: 0.2, w: 0.04, h: 0.25 },
    // Margin page number (MUST be filtered out!)
    { text: '12', confidence: 0.98, x: 0.95, y: 0.94, w: 0.025, h: 0.03 },
    // Title
    { text: 'BRIEF RECAP', confidence: 0.95, x: 0.375, y: 0.22, w: 0.22, h: 0.06 },
    // Centered KPI column
    { text: '2', confidence: 0.92, x: 0.42, y: 0.44, w: 0.04, h: 0.09 },
    { text: '市场突围', confidence: 0.96, x: 0.38, y: 0.58, w: 0.12, h: 0.05 },
  ];

  const res = analyzeBitmapLayoutFromRgba({
    width: W,
    height: H,
    rgba,
    ocrItems,
    pageId: 'P02',
    provenance: 'pdf_raster_ocr',
  });

  assert.equal(res.ok, true);
  assert.equal(res.layout._provenance, 'pdf_raster_ocr');
  assert.equal(res.layout.background, '#563078');
  assert.equal(res.droppedProductLabels.length, 1);
  assert.equal(res.droppedProductLabels[0], 'PERFECT RENEW');

  const panels = res.layout.nodes.filter((n) => n.type === 'shape');
  assert.ok(panels.length >= 1, 'should detect the solid lavender panel');
  assert.equal(panels[0].fill, '#CFC5D5');
  assert.ok(panels[0].rect.w >= 700 && panels[0].rect.h >= 500, `panel rect should match right card, got ${JSON.stringify(panels[0].rect)}`);

  const imgs = res.layout.nodes.filter((n) => n.type === 'image');
  assert.ok(imgs.length >= 1, 'should detect left high-variance product visual as image placeholder slot');
  assert.equal(imgs[0].placeholder, true);

  const txts = res.layout.nodes.filter((n) => n.type === 'textbox');
  assert.equal(txts.length, 3, 'should keep title + numeral + CJK heading (dropping rotated label & page number)');
  const titleSlot = res.referenceSlots.find((s) => s.origText === 'BRIEF RECAP');
  assert.ok(titleSlot);
  assert.equal(titleSlot.color, '#3A195E', 'should sample exact dark-purple ink color from pixels');
  const kpiNum = res.referenceSlots.find((s) => s.origText === '2');
  const kpiHead = res.referenceSlots.find((s) => s.origText === '市场突围');
  assert.equal(kpiNum.align, 'center', 'vertically aligned KPI column should be detected as centered');
  assert.equal(kpiHead.align, 'center');
});

test('ADR-072 (3): pdf_raster_ocr provenance is honored by lock-layout & M4 typography lock', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr072_lock_'));
  const prevCache = process.env.YUANMOU_IR_CACHE_DIR;
  process.env.YUANMOU_IR_CACHE_DIR = path.join(tmp, 'ir-cache');
  try {
    const deckPath = path.join(tmp, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3', brandLabel: 'T', canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#563078', surface: '#CFC5D5', textPrimary: '#3A195E', textMuted: '#587098', accent1: '#563078', accent2: '#8B5CF6' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    }));
    const pDir = path.join(tmp, 'slides', 'P02');
    fs.mkdirSync(pDir, { recursive: true });
    fs.writeFileSync(path.join(pDir, 'skeleton_brief.json'), JSON.stringify({ selectedTemplateId: 'CP_scan_02', sourceFormat: 'pdf' }));
    const layoutObj = {
      schemaVersion: '2.3',
      pageId: 'P02',
      _provenance: 'pdf_raster_ocr',
      background: '#563078',
      nodes: [
        { id: 'panel_01', role: 'decor', type: 'shape', preset: 'rect', rect: { x: 320, y: 40, w: 900, h: 640 }, fill: '#CFC5D5' },
        { id: 'img_01', slot: 'img_01', type: 'image', placeholder: true, placeholderLabel: '主视觉', fit: 'cover', rect: { x: 20, y: 40, w: 300, h: 640 } },
        { id: 'txt_01', slot: 'title', type: 'textbox', rect: { x: 480, y: 150, w: 320, h: 48 }, paragraphs: [{ align: 'left', runs: [{ text: '', fontSize: 30, bold: true, color: '#3A195E' }] }] },
      ],
    };
    fs.writeFileSync(path.join(pDir, 'layout.json'), JSON.stringify(layoutObj, null, 2));
    fs.writeFileSync(path.join(pDir, 'extract_report.json'), JSON.stringify({
      ok: true, sourceFormat: 'pdf', extractionMode: 'raster_ocr_geometry', nodeCount: 3, imageSlotCount: 1,
      rawNodeManifest: layoutObj.nodes.map((n) => ({ id: n.id, type: n.type, preset: n.preset || null, hasSvgPath: false, isImage: n.type === 'image' })),
    }));
    const locked = await runLockLayout({ contractPath: deckPath, layoutPath: path.join(pDir, 'layout.json'), pageId: 'P02', renderPreview: false });
    assert.equal(locked.ok, true, 'pdf_raster_ocr skeleton must pass EXTRACTION_BYPASSED gate cleanly');

    // M4 typography lock should treat pdf_raster_ocr as source-extracted
    const pages = Array.from({ length: 6 }, (_, i) => ({ pageId: `P0${i + 1}`, slideIndex: i + 1, pageType: i === 0 ? 'cover' : 'content', title: `P${i + 1}` }));
    fs.writeFileSync(path.join(tmp, 'pages.json'), JSON.stringify({ schemaVersion: '2.3', copyPolicy: 'distill', pages }));
    fs.writeFileSync(path.join(pDir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      slots: { title: { text: 'BRIEF RECAP', color: '#FF0000' } },
    }));
    const val = runValidateCopy({ planPath: path.join(tmp, 'pages.json'), slidesDir: path.join(tmp, 'slides') });
    assert.equal(val.ok, false);
    assert.ok(val.errors.some((e) => e.includes('M4_UNJUSTIFIED_TYPOGRAPHY_OVERRIDE')));
  } finally {
    if (prevCache === undefined) delete process.env.YUANMOU_IR_CACHE_DIR;
    else process.env.YUANMOU_IR_CACHE_DIR = prevCache;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-073 (4): subtle #F2F2F2 cards on #FFFFFF, nested white cards inside dark container, word-cloud collapse, recolorAccent & watermark filter', () => {
  // 4a) Aggregator download watermark must be filtered so raster PDFs cannot bypass detection
  assert.equal(isTrivialPageNumberOrMark('userid:529794,docid:174964,date:2024-09-15,sgpjbg.com', { x: 20, y: 690, w: 300, h: 16 }, 1280, 720), true);
  assert.equal(isTrivialPageNumberOrMark('核心策略规划', { x: 100, y: 120, w: 200, h: 40 }, 1280, 720), false);

  // 4b) Subtle #F2F2F2 cards on pure #FFFFFF white background (deckC_p2 pattern)
  const W = 640; const H = 360;
  const subtleRgba = makeSyntheticRgba(W, H, (x, y) => {
    if (x >= 30 && x <= 190 && y >= 80 && y <= 280) return [242, 242, 242];
    if (x >= 220 && x <= 380 && y >= 80 && y <= 280) return [242, 242, 242];
    if (x >= 410 && x <= 570 && y >= 80 && y <= 280) return [242, 242, 242];
    return [255, 255, 255];
  });
  const subtleRes = analyzeBitmapLayoutFromRgba({
    width: W, height: H, rgba: subtleRgba,
    ocrItems: [
      { text: '美妆护肤', confidence: 0.99, x: 0.08, y: 0.28, w: 0.12, h: 0.05 },
      { text: '面膜、精华、面霜', confidence: 0.95, x: 0.08, y: 0.42, w: 0.16, h: 0.04 },
      { text: '彩妆、口红、粉底', confidence: 0.95, x: 0.08, y: 0.47, w: 0.16, h: 0.04 },
    ],
    pageId: 'deckC_p2',
  });
  assert.equal(subtleRes.layout.nodes.filter((n) => n.type === 'shape').length, 3, 'all 3 subtle #F2F2F2 cards on #FFFFFF must be detected');
  assert.equal(subtleRes.layout.nodes.filter((n) => n.type === 'textbox').length, 2, 'adjacent matching body lines inside same card should merge into 1 paragraph textbox');

  // 4c) Nested white cards inside dark purple container (laneige_p20 pattern)
  const nestedRgba = makeSyntheticRgba(W, H, (x, y) => {
    if (x >= 160 && x <= 600 && y >= 60 && y <= 310) {
      if (x >= 190 && x <= 320 && y >= 90 && y <= 280) return [217, 214, 222]; // left gray card
      if (x >= 360 && x <= 460 && y >= 90 && y <= 175) return [255, 255, 255]; // white card 1
      if (x >= 480 && x <= 580 && y >= 90 && y <= 175) return [255, 255, 255]; // white card 2
      return [109, 86, 150]; // purple container #6D5696
    }
    return [239, 235, 236]; // slide bg #EFEBEC
  });
  const nestedRes = analyzeBitmapLayoutFromRgba({
    width: W, height: H, rgba: nestedRgba,
    ocrItems: [{ text: '产品卖点', confidence: 0.99, x: 0.05, y: 0.06, w: 0.18, h: 0.07 }],
    pageId: 'laneige_p20',
    recolorAccent: true,
    targetPalette: { bg: '#FFFBF5', surface: '#FFF1E6', textPrimary: '#2B1810', textMuted: '#6B5B50', accent1: '#C0392B', accent2: '#D4AF37' },
  });
  assert.ok(nestedRes.qualityMetrics.nestedPanelCount >= 3, `expected >=3 nested child cards inside purple container, got ${nestedRes.qualityMetrics.nestedPanelCount}`);
  const outerContainer = nestedRes.layout.nodes.find((n) => n.id === 'panel_01');
  assert.ok(outerContainer && outerContainer.fill !== '#6D5696', `recolorAccent must remap purple container fill, got ${outerContainer?.fill}`);

  // 4d) Dense overlapping word-cloud cluster collapses into 1 image slot & sets low confidence
  const wcItems = [
    { text: 'Oay超A', confidence: 0.3, x: 0.10, y: 0.45, w: 0.12, h: 0.08 },
    { text: '抗老', confidence: 0.35, x: 0.12, y: 0.48, w: 0.08, h: 0.06 },
    { text: '淡纹', confidence: 0.3, x: 0.18, y: 0.47, w: 0.08, h: 0.06 },
    { text: '成分', confidence: 0.4, x: 0.14, y: 0.52, w: 0.08, h: 0.06 },
    { text: '抽送', confidence: 0.3, x: 0.20, y: 0.51, w: 0.07, h: 0.06 },
    { text: '精华', confidence: 0.35, x: 0.11, y: 0.56, w: 0.07, h: 0.05 },
    { text: '小白瓶', confidence: 0.3, x: 0.16, y: 0.56, w: 0.09, h: 0.05 },
    { text: '面霜', confidence: 0.3, x: 0.22, y: 0.55, w: 0.06, h: 0.05 },
    { text: '投放分析标题', confidence: 0.99, x: 0.06, y: 0.08, w: 0.25, h: 0.07 },
  ];
  const wcRes = analyzeBitmapLayoutFromRgba({ width: W, height: H, rgba: subtleRgba, ocrItems: wcItems, pageId: 'wc_test' });
  assert.equal(wcRes.stats.collapsedGraphicClusters, 1, 'word cloud cluster must collapse into 1 graphic placeholder slot');
  assert.equal(wcRes.extractionConfidence, 'low', 'collapsed word cloud page must be tagged low confidence');
  assert.equal(wcRes.layout.allowSkeletonEdit, true, 'low confidence raster skeleton must allow Luna cleanup');
});

test('ADR-073 (5): resolveDeckToSceneGraph marks pdf_raster_ocr/bitmap_ocr as isSourceExtracted & low-conf raster bypasses EXTRACTED_SKELETON_MUTILATED', async () => {
  const sg = resolveDeckToSceneGraph({
    contract: {
      schemaVersion: '2.3', brandLabel: 'T', canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F2F2F2', textPrimary: '#1E293B', textMuted: '#64748B', accent1: '#2E7BB5', accent2: '#6898B8' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    },
    slides: [
      { pageId: 'P01', slideIndex: 1, pageType: 'content', _provenance: 'pdf_raster_ocr', nodes: [] },
      { pageId: 'P02', slideIndex: 2, pageType: 'content', _provenance: 'bitmap_ocr', nodes: [] },
    ],
  });
  assert.equal(sg.slides[0].isSourceExtracted, true);
  assert.equal(sg.slides[1].isSourceExtracted, true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr073_unlock_'));
  try {
    const deckPath = path.join(tmp, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3', brandLabel: 'T', canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F2F2F2', textPrimary: '#1E293B', textMuted: '#64748B', accent1: '#2E7BB5', accent2: '#6898B8' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    }));
    const pDir = path.join(tmp, 'slides', 'P06');
    fs.mkdirSync(pDir, { recursive: true });
    fs.writeFileSync(path.join(pDir, 'extract_report.json'), JSON.stringify({
      ok: true, sourceFormat: 'pdf', extractionMode: 'raster_ocr_geometry', extractionConfidence: 'low',
      nodeCount: 20, imageSlotCount: 3,
      rawNodeManifest: Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, type: 'textbox', preset: null, hasSvgPath: false, isImage: false })),
    }));
    // Luna cleans up 20 noisy OCR boxes down to 4 clean nodes — MUST succeed on low-conf raster!
    fs.writeFileSync(path.join(pDir, 'layout.json'), JSON.stringify({
      schemaVersion: '2.3', pageId: 'P06', _provenance: 'pdf_raster_ocr',
      nodes: [
        { id: 'h1', slot: 'title', type: 'textbox', rect: { x: 60, y: 40, w: 400, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 24, color: '#1E293B' }] }] },
        { id: 'g1', slot: 'img_01', type: 'image', placeholder: true, rect: { x: 60, y: 140, w: 500, h: 400 } },
      ],
    }));
    const lockRes = await runLockLayout({ contractPath: deckPath, layoutPath: path.join(pDir, 'layout.json'), pageId: 'P06', renderPreview: false });
    assert.equal(lockRes.ok, true, 'low-confidence raster OCR skeleton must NOT deadlock Luna during cleanup');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-074 (6): layout.lock.json persists provenance, ir-cache excludes raster OCR, universal role-drift matrix & zero globalThis leak', async () => {
  // 6a) Single-source provenance predicates
  assert.equal(isSourceExtractedProvenance({ _provenance: 'pdf_raster_ocr' }), true);
  assert.equal(isSourceExtractedProvenance({ _provenance: 'bitmap_ocr' }), true);
  assert.equal(isCacheableExtractedProvenance({ _provenance: 'pptx_native' }), true);
  assert.equal(isCacheableExtractedProvenance({ _provenance: 'pdf_vector' }), true);
  assert.equal(isCacheableExtractedProvenance({ _provenance: 'pdf_raster_ocr' }), false, 'raster OCR must NOT enter ir-cache');
  assert.equal(isCacheableExtractedProvenance({ _provenance: 'bitmap_ocr' }), false, 'bitmap OCR must NOT enter ir-cache');

  // 6b) Universal 6-role structural drift matrix (adjacent roles ok, incompatible leap warned)
  assert.equal(isIncompatibleRoleDrift('洞察诊断', '策略规划'), false);
  assert.equal(isIncompatibleRoleDrift('策略规划', '实操执行'), false);
  assert.equal(isIncompatibleRoleDrift('洞察诊断', '实操执行'), true);
  assert.equal(isIncompatibleRoleDrift('案例与资源', '结案复盘'), true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr074_'));
  const prevCache = process.env.YUANMOU_IR_CACHE_DIR;
  process.env.YUANMOU_IR_CACHE_DIR = path.join(tmp, 'ir-cache');
  try {
    // 6c) runLockLayout persists isSourceExtracted + _provenance into layout.lock.json & skips ir-cache harvest for raster OCR
    const deckPath = path.join(tmp, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3', brandLabel: 'T', canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F2F2F2', textPrimary: '#1E293B', textMuted: '#64748B', accent1: '#2E7BB5', accent2: '#6898B8' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    }));
    const pDir = path.join(tmp, 'slides', 'P02');
    fs.mkdirSync(pDir, { recursive: true });
    fs.writeFileSync(path.join(pDir, 'layout.json'), JSON.stringify({
      schemaVersion: '2.3', pageId: 'P02', _provenance: 'pdf_raster_ocr', selectedTemplateId: 'CP_raster_01',
      nodes: [{ id: 'h1', slot: 'title', type: 'textbox', rect: { x: 60, y: 40, w: 400, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 24, color: '#1E293B' }] }] }],
    }));
    const lockRes = await runLockLayout({ contractPath: deckPath, layoutPath: path.join(pDir, 'layout.json'), pageId: 'P02', renderPreview: false });
    assert.equal(lockRes.ok, true);
    const lockDoc = JSON.parse(fs.readFileSync(lockRes.lockPath, 'utf8'));
    assert.equal(lockDoc.isSourceExtracted, true);
    assert.equal(lockDoc._provenance, 'pdf_raster_ocr');
    assert.equal(fs.existsSync(path.join(tmp, 'ir-cache')), false, 'pdf_raster_ocr must NOT write to ir-cache');

    // 6d) runValidatePlan emits BORROWED_ROLE_DRIFT from structural sourcePageRole vs pageRole (12p full deck)
    const planPath = path.join(tmp, 'pages.json');
    const pages = Array.from({ length: 12 }, (_, i) => ({
      pageId: `P${String(i + 1).padStart(2, '0')}`, slideIndex: i + 1, pageType: i === 0 ? 'cover' : 'content',
      section: '一、策略', pageRole: i === 2 ? '实操执行' : '策略规划', title: `Page ${i + 1}`,
      borrowedFrom: i === 2
        ? { deckHash: 'aaaa1111bbbb', contentPageId: 'CP_1', physicalPage: 3, sourcePageRole: '洞察诊断', borrowMode: 'frame_and_logic' }
        : { deckHash: 'aaaa1111bbbb', contentPageId: `CP_${i + 10}`, physicalPage: i + 1, sourcePageRole: '策略规划', borrowMode: 'frame_and_logic' },
    }));
    fs.writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3', copyPolicy: 'distill',
      borrowedDecks: [
        { deckHash: 'aaaa1111bbbb', fileName: 'A.pptx', usage: '主干母体' },
        { deckHash: 'cccc2222dddd', fileName: 'B.pptx', usage: '对照' },
        { deckHash: 'eeee3333ffff', fileName: 'C.pptx', usage: '对照' },
      ],
      structurePlan: {
        mode: 'whole_deck', backboneDeckHash: 'aaaa1111bbbb',
        chapters: [{ section: '一、策略', sourceDeckHash: 'aaaa1111bbbb', sourceChapter: 'P1-P6', adaptation: '测试' }],
      },
      pages,
    }));
    const vPlan = runValidatePlan({ planPath });
    assert.ok(vPlan.warnings.some((w) => w.includes('BORROWED_ROLE_DRIFT')), `expected BORROWED_ROLE_DRIFT warning, got: ${vPlan.warnings.join('; ')}`);

    // 6e) globalThis.__ymUnrequestedFooterText is no longer used by runValidateCopy
    assert.equal(globalThis.__ymUnrequestedFooterText, undefined);
  } finally {
    if (prevCache === undefined) delete process.env.YUANMOU_IR_CACHE_DIR;
    else process.env.YUANMOU_IR_CACHE_DIR = prevCache;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-075 (7): failure extract_report prevents EXTRACTION_BYPASSED deadlock, ir-cache v2 blocks format mismatch & glyph clusters/shell backdrop exemptions work', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr075_'));
  const prevCache = process.env.YUANMOU_IR_CACHE_DIR;
  process.env.YUANMOU_IR_CACHE_DIR = path.join(tmp, 'ir-cache');
  try {
    const deckPath = path.join(tmp, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3', brandLabel: 'T', canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F2F2F2', textPrimary: '#1E293B', textMuted: '#64748B', accent1: '#2E7BB5', accent2: '#6898B8' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    }));

    // 7a) Legit fallback report allows hand-drawn fallback without EXTRACTION_BYPASSED deadlock; EXTRACT_FAILED still blocks
    const fbDir = path.join(tmp, 'slides', 'P04');
    fs.mkdirSync(fbDir, { recursive: true });
    fs.writeFileSync(path.join(fbDir, 'skeleton_brief.json'), JSON.stringify({ selectedTemplateId: 'CP_fb', sourceFormat: 'pdf' }));
    fs.writeFileSync(path.join(fbDir, 'layout.json'), JSON.stringify({
      schemaVersion: '2.3', pageId: 'P04', pageType: 'section',
      nodes: [{ id: 'h1', slot: 'title', type: 'textbox', rect: { x: 80, y: 200, w: 400, h: 60 }, paragraphs: [{ runs: [{ text: '', fontSize: 32, color: '#1E293B' }] }] }],
    }));
    writeFailureExtractReport(path.join(fbDir, 'layout.json'), { reason: 'PDF_RASTER_OR_OUTLINED', subReason: 'OVERFRAGMENTED_VECTOR', sourceFormat: 'pdf', pageId: 'P04', templateId: 'CP_fb' });
    const fbLock = await runLockLayout({ contractPath: deckPath, layoutPath: path.join(fbDir, 'layout.json'), pageId: 'P04', renderPreview: false });
    assert.equal(fbLock.ok, true, 'legit fallback extract_report.json must unblock lock-layout');

    writeFailureExtractReport(path.join(fbDir, 'layout.json'), { reason: 'EXTRACT_FAILED', sourceFormat: 'pdf', pageId: 'P04', templateId: 'CP_fb' });
    const hardFailLock = await runLockLayout({ contractPath: deckPath, layoutPath: path.join(fbDir, 'layout.json'), pageId: 'P04', renderPreview: false });
    assert.equal(hardFailLock.ok, false);
    assert.equal(hardFailLock.errorCode, 'EXTRACTION_BYPASSED');

    // 7b) ir-cache v2 validates schemaVersion, provenance, and sourceFormat <-> _provenance match
    const samplePptx = { schemaVersion: '2.3', _provenance: 'pptx_native', selectedTemplateId: 'CP_x1', nodes: [{ id: 't1', slot: 'title', type: 'textbox', rect: { x: 40, y: 40, w: 300, h: 40 }, paragraphs: [{ runs: [{ text: '', fontSize: 24, color: '#1E293B' }] }] }] };
    assert.ok(saveIrToLocalCache('CP_x1', samplePptx, { expectedSourceFormat: 'pptx' }));
    assert.ok(loadIrFromLocalCache('CP_x1', { expectedSourceFormat: 'pptx' }), 'v2 pptx_native must load for pptx');
    assert.equal(loadIrFromLocalCache('CP_x1', { expectedSourceFormat: 'pdf' }), null, 'pptx_native must NOT load when expectedSourceFormat is pdf');
    assert.equal(saveIrToLocalCache('CP_bad_ocr', { ...samplePptx, _provenance: 'pdf_raster_ocr', selectedTemplateId: 'CP_bad_ocr' }), null, 'pdf_raster_ocr must never enter ir-cache');
    assert.equal(isCachedIrCompatible({ _provenance: 'pdf_vector', _irCacheMeta: { templateId: 'CP_old' } }, { templateId: 'CP_old' }), false, 'pre-v2 cache lacking schemaVersion:2 must be rejected');

    // 7c) Outlined brand glyph cluster detection & shell-only clean-plate exemption (content slides remain strictly locked)
    const glyphNodes = Array.from({ length: 6 }, (_, i) => ({
      id: `g${i}`, type: 'svgPath', svgPath: 'M0 0 L10 0 L10 20 Z', fill: '#112233',
      rect: { x: 100 + i * 22, y: 100, w: 16, h: 24 },
    }));
    const clusterIds = detectOutlinedGlyphClusterIds([
      ...glyphNodes,
      { id: 'big_diag', type: 'svgPath', svgPath: 'M0 0 L200 0 L100 120 Z', fill: '#2E7BB5', rect: { x: 400, y: 300, w: 200, h: 120 } },
    ]);
    assert.equal(clusterIds.size, 6, '6 horizontal small same-fill svgPaths must be flagged as glyph cluster');
    assert.equal(clusterIds.has('big_diag'), false, 'large diagram svgPath must NEVER be flagged as glyph cluster');

    const shellDir = path.join(tmp, 'slides', 'P01');
    const assetsDir = path.join(tmp, 'assets');
    fs.mkdirSync(shellDir, { recursive: true });
    fs.mkdirSync(assetsDir, { recursive: true });
    // Minimal valid 1x1 PNG so resolveDeckToSceneGraph resolves the clean-plate backdrop asset
    fs.writeFileSync(path.join(assetsDir, 'clean_cover.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    fs.writeFileSync(path.join(shellDir, 'extract_report.json'), JSON.stringify({
      ok: true, sourceFormat: 'pdf', nodeCount: 8, imageSlotCount: 0,
      rawNodeManifest: [
        ...glyphNodes.map((n) => ({ id: n.id, type: 'svgPath', preset: null, hasSvgPath: true, isImage: false, isGlyphCluster: true })),
        { id: 'bg_box', type: 'shape', preset: 'rect', hasSvgPath: false, isImage: false },
        { id: 'h1', type: 'textbox', preset: null, hasSvgPath: false, isImage: false },
      ],
    }));
    fs.writeFileSync(path.join(shellDir, 'layout.json'), JSON.stringify({
      schemaVersion: '2.3', pageId: 'P01', pageType: 'cover', _provenance: 'pdf_vector',
      nodes: [
        { id: 'clean_bg', type: 'image', isBackdrop: true, src: 'assets/clean_cover.png', rect: { x: 0, y: 0, w: 1280, h: 720 } },
        { id: 'h1', slot: 'title', type: 'textbox', rect: { x: 80, y: 200, w: 500, h: 60 }, paragraphs: [{ runs: [{ text: '', fontSize: 36, color: '#1E293B' }] }] },
      ],
    }));
    const shellLock = await runLockLayout({ contractPath: deckPath, layoutPath: path.join(shellDir, 'layout.json'), pageId: 'P01', pageType: 'cover', renderPreview: false });
    assert.equal(shellLock.ok, true, 'cover shell with clean-plate isBackdrop and glyph-cluster removal must unlock cleanly');
  } finally {
    if (prevCache === undefined) delete process.env.YUANMOU_IR_CACHE_DIR;
    else process.env.YUANMOU_IR_CACHE_DIR = prevCache;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
