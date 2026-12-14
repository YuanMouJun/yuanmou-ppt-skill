import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  bindDataToLayout,
  compileSceneGraphToPptx,
  computeDeckSlotBudgets,
  computeRgbChroma,
  extractPptxSlideToLayoutIr,
  FontRegistry,
  mergeSlotBindingParagraphs,
  remapChromaticColorPreservingLightness,
  resolveDeckToSceneGraph,
  runV21HealthChecks,
  solveRepeatLayout,
  validateSlideData,
} from '../packages/pptx-core/index.mjs';
import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runExtractPptxLayout, runLockLayout, runPlanWorkers } from '../packages/pptx-cli/src/m3-capsule/index.mjs';
import { runPlanCopyBatches, runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import { hasLocalExtractedMediaDependency } from '../packages/pptx-cli/src/shared/ir-cache.mjs';

const BASE_CONTRACT = {
  schemaVersion: '2.3',
  canvas: { widthPx: 1280, heightPx: 720 },
  palette: {
    bg: '#FFFFFF',
    surface: '#F8FAFC',
    textPrimary: '#111827',
    textMuted: '#64748B',
    accent1: '#B91C1C',
    accent2: '#D97706',
    border: '#E2E8F0',
  },
  fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
  safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
};

test('ADR-037: Pure-JS extract-pptx-layout round-trip (custom svgPath, homePlate, neutral-preserving RGB Chroma recolor, reading-order slots & CLI)', async () => {
  // 1. Verify RGB Chroma neutrality protects warm beige #E8DFD5 & cool slate #DCE4EE (HSL trap fixed!)
  assert.ok(computeRgbChroma('#E8DFD5') < 0.16, 'Warm beige #E8DFD5 must be neutral');
  assert.ok(computeRgbChroma('#DCE4EE') < 0.16, 'Cool slate #DCE4EE must be neutral');
  assert.ok(computeRgbChroma('#111827') < 0.16, 'Near-black #111827 must be neutral');
  assert.ok(computeRgbChroma('#2563EB') >= 0.16, 'Brand blue #2563EB must be chromatic');
  assert.equal(remapChromaticColorPreservingLightness('#E8DFD5', '#B91C1C'), '#E8DFD5');
  assert.equal(remapChromaticColorPreservingLightness('#111827', '#B91C1C'), '#111827');
  const recoloredBlue = remapChromaticColorPreservingLightness('#2563EB', '#B91C1C');
  assert.notEqual(recoloredBlue, '#2563EB');

  // 2. Build a synthetic source .pptx with neutral beige card, neutral black text, chromatic blue homePlate arrow, custom svgPath & native table
  const sourceDeck = resolveDeckToSceneGraph({
    contract: BASE_CONTRACT,
    slides: [{
      schemaVersion: '2.3',
      slideIndex: 1,
      pageId: 'p01',
      background: '#FFFFFF',
      nodes: [
        {
          id: 'decor_curve',
          type: 'shape',
          role: 'decor',
          geometry: 'custom',
          svgPath: 'M 0 0 L 240 0 Q 280 120 240 240 L 0 240 Z',
          rect: { x: 0, y: 0, w: 280, h: 240 },
          fill: '#2563EB',
        },
        {
          id: 'neutral_card',
          type: 'shape',
          rect: { x: 60, y: 200, w: 320, h: 180 },
          fill: '#E8DFD5',
          stroke: { color: '#CBD5E1', width: 1 },
          paragraphs: [{ align: 'left', runs: [{ text: '原模板旧案例正文说明', fontSize: 14, color: '#111827' }] }],
        },
        {
          id: 'title_box',
          type: 'textbox',
          rect: { x: 60, y: 48, w: 720, h: 56 },
          paragraphs: [{ align: 'left', runs: [{ text: '2025 ORIGINAL TITLE', fontSize: 28, bold: true, color: '#111827' }] }],
        },
        {
          id: 'arrow_step',
          type: 'shape',
          preset: 'homePlate',
          rect: { x: 420, y: 220, w: 220, h: 64 },
          fill: '#2563EB',
          paragraphs: [{ align: 'center', runs: [{ text: 'STEP 01', fontSize: 16, bold: true, color: '#FFFFFF' }] }],
        },
      ],
    }],
    fontRegistry: new FontRegistry(),
  });
  // Verify B1 fix: shape.svgPath compiled into real customPath!
  const curveNode = sourceDeck.slides[0].nodes.find((n) => n.id === 'decor_curve');
  assert.ok(Array.isArray(curveNode.customPath) && curveNode.customPath.length >= 4, 'type:shape with svgPath must compile customPath');

  const pptxBytes = await compileSceneGraphToPptx(sourceDeck);
  const extracted = await extractPptxSlideToLayoutIr(pptxBytes, {
    slideIndex: 1,
    pageId: 'p07',
    recolorAccent: true,
    targetPalette: BASE_CONTRACT.palette,
  });

  assert.equal(extracted.ok, true);
  assert.equal(extracted.extractionConfidence, 'high');
  // Reading-order slot naming: top 28pt title gets "title" even though it was 3rd in z-order!
  const titleNode = extracted.layout.nodes.find((n) => n.slot === 'title');
  assert.ok(titleNode, 'Top headline must be named slot "title" by reading order');
  assert.equal(titleNode.paragraphs[0].runs[0].text, '', 'Extracted layout.json must clear original text to blank');
  assert.equal(titleNode.paragraphs[0].runs[0].color, '#111827', 'Neutral black text must NOT be tinted red');

  // Neutral warm beige card stays #E8DFD5, while chromatic blue homePlate gets recolored toward #B91C1C!
  const beigeCard = extracted.layout.nodes.find((n) => n.fill === '#E8DFD5');
  assert.ok(beigeCard, 'Neutral warm beige card must keep exact #E8DFD5 fill under --recolor-accent');
  const arrowNode = extracted.layout.nodes.find((n) => n.preset === 'homePlate');
  assert.ok(arrowNode, 'homePlate preset must be preserved verbatim');
  assert.notEqual(arrowNode.fill, '#2563EB', 'Chromatic blue homePlate must recolor toward target accent1');
  const extractedCurve = extracted.layout.nodes.find((n) => typeof n.svgPath === 'string' && n.svgPath.includes('M '));
  assert.ok(extractedCurve, '<a:custGeom> must be extracted back to normalized svgPath');

  // M3-only report has origTextPreview, while layout.json has ZERO old client text
  const layoutJsonStr = JSON.stringify(extracted.layout);
  assert.ok(!layoutJsonStr.includes('原模板旧案例'), 'layout.json must NEVER leak original template copy');
  assert.ok(extracted.report.slots.some((s) => s.origTextPreview?.includes('原模板旧案例')), 'M3-only extract_report keeps origTextPreview');

  // CLI end-to-end test + ir-cache guard
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ym-r7-extract-'));
  try {
    const srcPath = path.join(tmpDir, 'src.pptx');
    const deckPath = path.join(tmpDir, 'deck.json');
    const outLayout = path.join(tmpDir, 'slides', 'p07', 'layout.json');
    await fs.writeFile(srcPath, pptxBytes);
    await fs.writeFile(deckPath, JSON.stringify(BASE_CONTRACT, null, 2));
    const cliRes = await runExtractPptxLayout({
      pptxPath: srcPath,
      page: 1,
      outLayoutPath: outLayout,
      deckPath,
      pageId: 'p07',
      recolorAccent: true,
    });
    assert.equal(cliRes.ok, true);
    assert.ok(existsSync(outLayout));
    assert.ok(existsSync(cliRes.reportPath));
    // Extracted layout passes lock-layout cleanly!
    const lockRes = await runLockLayout({ contractPath: deckPath, layoutPath: outLayout, pageId: 'p07' });
    assert.equal(lockRes.ok, true, `Extracted layout must lock cleanly: ${JSON.stringify(lockRes)}`);
    assert.equal(hasLocalExtractedMediaDependency({ nodes: [{ type: 'image', role: 'decor', src: 'slides/p07/extracted_media/media_01.png' }] }), true);
    assert.equal(hasLocalExtractedMediaDependency({ nodes: [{ type: 'image', slot: 'img_1', placeholder: true }] }), false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ADR-038: Option 1 End-to-End (M4 in-box typography compiles, outer box stays locked, flattenSlotText ignores typography keys, batchSize=3 + palette)', async () => {
  // 1. mergeSlotBindingParagraphs respects object-level & paragraph-level typography overrides + inherits template defaults
  const baseParas = [{ align: 'center', lineHeight: 1.2, runs: [{ text: '', fontSize: 20, bold: false, color: '#111827' }] }];
  const mergedSlotObj = mergeSlotBindingParagraphs(baseParas, {
    text: '2027 GALA DETAILS',
    fontSize: 16,
    bold: true,
    align: 'left',
    lineHeight: 1.35,
  });
  assert.equal(mergedSlotObj[0].align, 'left');
  assert.equal(mergedSlotObj[0].lineHeight, 1.35);
  assert.equal(mergedSlotObj[0].runs[0].fontSize, 16);
  assert.equal(mergedSlotObj[0].runs[0].bold, true);
  assert.equal(mergedSlotObj[0].runs[0].color, '#111827', 'Omitted color inherits template baseline');

  // 2. Full compile: binding.vAlign + fontSize + bold propagate through bindDataToLayout -> resolveDeckToSceneGraph
  const layout = {
    schemaVersion: '2.3',
    pageId: 'p07',
    slideIndex: 1,
    nodes: [
      {
        id: 't1',
        type: 'textbox',
        slot: 'title',
        rect: { x: 64, y: 64, w: 600, h: 90 },
        vAlign: 'top',
        paragraphs: [{ align: 'center', runs: [{ text: '', fontSize: 24, bold: false, color: '#111827' }] }],
      },
      {
        id: 'metric_box',
        type: 'textbox',
        slot: 'metric',
        valueKind: 'metric_number',
        rect: { x: 64, y: 180, w: 300, h: 60 },
        paragraphs: [{ runs: [{ text: '', fontSize: 28, bold: true, color: '#B91C1C' }] }],
      },
    ],
  };
  const data = {
    schemaVersion: '2.3',
    pageId: 'p07',
    slots: {
      title: { text: 'EVENT DETAILS', fontSize: 18, bold: true, align: 'left', vAlign: 'middle', color: '#1F2937' },
      metric: { runs: [{ text: '180人' }] },
    },
  };
  assert.equal(validateSlideData(data).ok, true);
  const bound = bindDataToLayout(layout, data);
  const resolved = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [bound], fontRegistry: new FontRegistry() });
  const t1 = resolved.slides[0].nodes.find((n) => n.id === 't1');
  assert.equal(t1.text.vAlign, 'middle');
  assert.equal(t1.text.lines[0].align, 'left');
  assert.equal(t1.text.lines[0].runs[0].fontSizePt, 18);
  assert.equal(t1.text.lines[0].runs[0].bold, true);

  // 3. computeDeckSlotBudgets exposes baseline align/vAlign/bold/color for M4
  const budgets = computeDeckSlotBudgets(resolved, new FontRegistry());
  const b0 = budgets.slides[0].slots.find((s) => s.slot === 'title');
  assert.equal(b0.align, 'left');
  assert.equal(b0.vAlign, 'middle');
  assert.equal(b0.bold, true);
  assert.equal(b0.color, '#1F2937');

  // 4. plan-copy-batches defaults to batchSize=3, forwards palette, omits usableAssets on 0-image slides & validate-copy ignores fontSize numbers
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ym-r7-m4-'));
  try {
    const planPath = path.join(tmpDir, 'pages.json');
    const deckPath = path.join(tmpDir, 'deck.json');
    await fs.writeFile(deckPath, JSON.stringify(BASE_CONTRACT, null, 2));
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      metricsLedger: { '参会人数': '180人' },
      pages: [1, 2, 3, 4].map((n) => ({
        pageId: `p0${n}`,
        slideIndex: n,
        pageType: 'content',
        pageRole: '实操执行',
        archetype: 'process_pipeline',
        title: `第${n}页`,
        topology: { nodeCount: 3, verticalLayers: 2, maxNestingDepth: 2 },
      })),
    }, null, 2));
    const p1Dir = path.join(tmpDir, 'slides', 'p01');
    await fs.mkdir(p1Dir, { recursive: true });
    await fs.writeFile(path.join(p1Dir, 'layout.lock.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      allowedSlots: ['title'],
      requiredSlots: ['title'],
      imageSlots: [],
      slotBudgets: [{ slot: 'title', maxCjkChars: 24 }],
    }));
    await fs.writeFile(path.join(p1Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      slots: { title: { text: '参会人数 180人 全员覆盖', fontSize: 16, lineHeight: 1.35 } },
    }));

    const batched = runPlanCopyBatches({ planPath });
    assert.equal(batched.batchSize, 3, 'Default batchSize must be 3');
    assert.equal(batched.batchCount, 2, '4 slides at batchSize=3 -> 2 batches');
    const b1 = JSON.parse(await fs.readFile(batched.batches[0].batchPath, 'utf8'));
    assert.equal(b1.palette.accent1, '#B91C1C', 'batch_01.json must forward deck.json palette');
    assert.equal(b1.slides[0].usableAssets, undefined, '0-image slide must omit usableAssets');

    const vc = runValidateCopy({ planPath });
    assert.equal(vc.ok, true, `fontSize:16 must NOT leak into copy_deck or trigger false ledger conflict: ${JSON.stringify(vc.errors)}`);
    const md = await fs.readFile(vc.copyDeckMdPath, 'utf8');
    assert.ok(!md.includes('1.35'), 'Typography numbers must not leak into copy_deck.md');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ADR-039: Purified skeleton_brief, Envelope-Clamped repeat.staggerY, True "auto" Footer Contrast, Body Orphan Warning & Smart ASCII Ledger Check', async () => {
  // 1. Envelope-clamped ascending & grow-up staircase repeat.staggerY stays strictly inside rect
  const envRect = { x: 80, y: 180, w: 1120, h: 420 };
  const stepped = solveRepeatLayout({ rect: envRect, layout: 'row', count: 5, gap: 16, staggerY: -45 });
  assert.equal(stepped.cells.length, 5);
  assert.ok(stepped.cells[0].y > stepped.cells[4].y, 'Negative staggerY must ascend left-to-right');
  for (const c of stepped.cells) {
    assert.ok(c.y >= envRect.y - 0.01, `Cell y=${c.y} escaped above envelope ${envRect.y}`);
    assert.ok(c.y + c.h <= envRect.y + envRect.h + 0.01, `Cell bottom ${c.y + c.h} escaped below envelope`);
  }
  const growUp = solveRepeatLayout({ rect: envRect, layout: 'row', count: 4, gap: 16, staggerY: -50, staggerMode: 'grow-up' });
  assert.ok(growUp.cells[3].h > growUp.cells[0].h, 'grow-up mode increases height ascending');
  for (const c of growUp.cells) {
    assert.ok(Math.abs((c.y + c.h) - (envRect.y + envRect.h)) < 0.1, 'grow-up cells share flush bottom edge');
  }

  // 2. True chrome.footer color:"auto" + borderTopColor:"auto" on dark-bottom gradient vs light slide
  const autoFooterContract = {
    ...BASE_CONTRACT,
    chrome: {
      footer: { text: '测试项目', showPageNumber: true, color: 'auto', borderTopColor: 'auto' },
    },
  };
  const resolved = resolveDeckToSceneGraph({
    contract: autoFooterContract,
    slides: [
      {
        schemaVersion: '2.3',
        slideIndex: 1,
        pageType: 'content',
        // Top is white, bottom is deep crimson — bottom-point sampling must flip footer light!
        background: { type: 'linear', angle: 180, stops: [{ pos: 0, color: '#FFFFFF' }, { pos: 1, color: '#7F1D1D' }] },
        nodes: [],
      },
      {
        schemaVersion: '2.3',
        slideIndex: 2,
        pageType: 'content',
        background: '#FFFFFF',
        nodes: [
          {
            id: 'orphan_body',
            type: 'textbox',
            rect: { x: 64, y: 120, w: 180, h: 120 },
            paragraphs: [{ runs: [{ text: '全员分桌协作推进落地场。', fontSize: 13, color: '#111827' }] }],
          },
        ],
      },
    ],
    fontRegistry: new FontRegistry(),
  });
  const s1Footer = resolved.slides[0].nodes.find((n) => n.id === '__chrome_footer__');
  const s2Footer = resolved.slides[1].nodes.find((n) => n.id === '__chrome_footer__');
  assert.equal(s1Footer.text.lines[0].runs[0].color.hex6, '#E2E8F0', 'Dark-bottom gradient must flip auto footer light');
  assert.equal(s2Footer.text.lines[0].runs[0].color.hex6, '#64748B', 'Light slide must render subtle slate auto footer');

  // 3. Kinsoku-aware body single-char CJK orphan warning (warning only, never H01 fail!)
  const hc = await runV21HealthChecks({ resolvedDeck: resolved });
  assert.equal(hc.ok, true, 'Body orphan warning must never hard-fail H01');
  assert.ok(hc.warnings.some((w) => w.includes('BODY_SINGLE_CHAR_ORPHAN')), `Expected BODY_SINGLE_CHAR_ORPHAN warning, got: ${JSON.stringify(hc.warnings)}`);

  // 4. Purified skeleton_brief strips M1 pre-selection guesses & surfaceGrammar; workers forwards sceneCategory/sceneNote
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ym-r7-skel-'));
  try {
    const planPath = path.join(tmpDir, 'pages.json');
    const deckPath = path.join(tmpDir, 'deck.json');
    const assetsPath = path.join(tmpDir, 'asset_manifest.json');
    await fs.writeFile(deckPath, JSON.stringify({
      ...BASE_CONTRACT,
      surfaceGrammar: { fillStyle: 'flat-card', cardRadiusPx: 8 },
    }));
    await fs.writeFile(assetsPath, JSON.stringify({
      assets: [{ id: 'a1', filename: 'hall.jpg', path: '/tmp/hall.jpg', category: 'landscape', width: 1920, height: 1080, usable: true, sceneCategory: '场馆', sceneNote: '宴会厅全景' }],
    }));
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      offlineMode: true,
      metricsLedger: { totalAttendees: '180人', GMV: '500万', '破冰时长': '25分钟' },
      pages: [{
        pageId: 'p01',
        slideIndex: 1,
        pageType: 'content',
        pageRole: '策略规划',
        archetype: 'message_house',
        diagramFamily: 'matrix',
        title: '全员破冰方案与执行策略总览',
        coreMessage: '围绕轻松破冰与安全底线设计活动流程，兼顾全员参与感与现场节奏控制',
        topology: { nodeCount: 4, verticalLayers: 2, maxNestingDepth: 2, usesTable: true },
      }],
    }));

    // M1 validate-plan warns on code-identifier totalAttendees but exempts real KPI acronym GMV!
    const vPlan = runValidatePlan({ planPath, allowFewRefs: true });
    assert.ok(vPlan.warnings.some((w) => w.includes('ASCII_METRICS_LEDGER_KEY') && w.includes('totalAttendees')));
    assert.ok(!vPlan.warnings.some((w) => w.includes('GMV')), 'Legitimate KPI acronym GMV must NOT trigger ASCII ledger warning');

    runPlanWorkers({ planPath, assetsPath, contractPath: deckPath, outPath: path.join(tmpDir, 'worker_plan.json') });
    const skel = JSON.parse(await fs.readFile(path.join(tmpDir, 'slides', 'p01', 'skeleton_brief.json'), 'utf8'));
    assert.equal(skel.archetype, undefined, 'skeleton_brief must strip M1 archetype guess');
    assert.equal(skel.diagramFamily, undefined, 'skeleton_brief must strip M1 diagramFamily guess');
    assert.equal(skel.usesTable, undefined, 'skeleton_brief must strip M1 usesTable guess');
    assert.equal(skel.parallelItemHint, undefined, 'skeleton_brief must strip M1 parallelItemHint');
    assert.equal(skel.globalSpec?.surfaceGrammar, undefined, 'skeleton_brief must strip globalSpec.surfaceGrammar');

    const content = JSON.parse(await fs.readFile(path.join(tmpDir, 'slides', 'p01', 'content_brief.json'), 'utf8'));
    assert.equal(content.assets[0].sceneCategory, '场馆');
    assert.equal(content.assets[0].sceneNote, '宴会厅全景');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
