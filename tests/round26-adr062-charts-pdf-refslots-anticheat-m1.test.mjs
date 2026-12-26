import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  bindDataToLayout,
  compileSlideCapsule,
  detectRepeatingGroups,
  expandMacroNodes,
  findAll,
  liftStaticGroupToRepeat,
  linkCapsulesToPptx,
  parseXml,
  resolveColorToRGBA,
  resolveDeckToSceneGraph,
} from '../packages/pptx-core/index.mjs';
import { decodePng, encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';
import {
  auditCookieCutterLayouts,
  auditUnwarrantedBoxChrome,
  computeContainerChromeStats,
} from '../packages/pptx-cli/src/m3-capsule/anti-cheat.mjs';
import { runBuildSlide, runLockLayout, runPackCapsules } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runCollectAssets, runScreenAssets } from '../packages/pptx-cli/src/m0-intake/index.mjs';
import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runPlanCopyBatches, runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import { scanPptxSourceTermLeakage } from '../packages/pptx-cli/src/m5-qa/index.mjs';
import {
  buildMultiHueRecolorMapper,
  compositeSoftMaskPngBytes,
  dedupeOverlappingImages,
  mergeTextLinesToParagraphBlocks,
  normalizePdfSlideIrToSkeleton,
} from '../packages/pptx-cli/src/pdf/vector-extractor.mjs';
import { parsePdfToHtmlXml } from '../packages/pptx-cli/src/pdf/poppler.mjs';
import {
  fetchAndExtractReferenceDeckPureText,
  getReferenceDeckOutlinePureText,
} from '../packages/pptx-cli/src/shared/strategy-deck-search.mjs';

function makeSolidPng(w, h, rgba) {
  const buf = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = rgba[0];
    buf[i * 4 + 1] = rgba[1];
    buf[i * 4 + 2] = rgba[2];
    buf[i * 4 + 3] = rgba[3];
  }
  return encodePng(w, h, buf);
}

function flattenNodes(nodes) {
  const out = [];
  const walk = (arr) => {
    for (const n of arr || []) {
      if (!n || typeof n !== 'object') continue;
      out.push(n);
      if (Array.isArray(n.children)) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

const BASE_CONTRACT = {
  schemaVersion: '2.3',
  brandLabel: 'TestBrand',
  canvas: { widthPx: 1280, heightPx: 720 },
  safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
  palette: {
    bg: '#FFFFFF',
    surface: '#F8FAFC',
    textPrimary: '#0F172A',
    textMuted: '#475569',
    accent1: '#C8102E',
    accent2: '#1E3A8A',
    chartPalette: ['#C8102E', '#1E3A8A', '#0F766E', '#D97706'],
  },
  fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
};

test('ADR-062 Wave 1: WPS chart <c:ser><c:dLbls>, <c:firstSliceAng val="0"/> & stackedBar ECMA-376 <c:overlap> order', async () => {
  const slide = {
    schemaVersion: '2.3',
    pageId: 'p01_charts',
    slideIndex: 1,
    pageType: 'content',
    background: '#FFFFFF',
    nodes: [
      {
        id: 'ch_donut',
        type: 'chart',
        chartType: 'doughnut',
        rect: { x: 48, y: 60, w: 340, h: 240 },
        categories: ['线上', '线下', '私域'],
        series: [{ name: '占比', values: [45, 35, 20] }],
        sliceColors: ['#8E0E1A', '#1E3A8A', '#0F766E'],
        showPercent: true,
        showDataLabels: true,
      },
      {
        id: 'ch_pie',
        type: 'chart',
        chartType: 'pie',
        rect: { x: 420, y: 60, w: 340, h: 240 },
        categories: ['A', 'B'],
        series: [{ name: '份额', values: [60, 40] }],
        showVal: true,
      },
      {
        id: 'ch_stacked',
        type: 'chart',
        chartType: 'stackedBar',
        rect: { x: 790, y: 60, w: 420, h: 240 },
        categories: ['Q1', 'Q2'],
        series: [
          { name: '线上', values: [40, 60] },
          { name: '线下', values: [60, 40] },
        ],
        showDataLabels: true,
      },
      {
        id: 'ch_bar',
        type: 'chart',
        chartType: 'bar',
        rect: { x: 48, y: 360, w: 560, h: 260 },
        categories: ['Q1', 'Q2', 'Q3'],
        series: [
          { name: '目标', values: [100, 120, 150] },
          { name: '实际', values: [95, 130, 160] },
        ],
        showDataLabels: true,
      },
      {
        id: 'ch_line_off',
        type: 'chart',
        chartType: 'line',
        rect: { x: 640, y: 360, w: 560, h: 260 },
        categories: ['M1', 'M2', 'M3'],
        series: [{ name: '趋势', values: [10, 20, 30] }],
        showDataLabels: false,
      },
    ],
  };

  const resolved = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [slide] });
  const capsule = await compileSlideCapsule(resolved.slides[0], { pageId: 'p01_charts' });
  assert.equal(capsule.charts.length, 5);

  // 1. Doughnut
  const donutXml = capsule.charts[0].chartXml;
  assert.match(donutXml, /<c:firstSliceAng val="0"\/>/);
  const donutDoc = parseXml(donutXml);
  const donutPlot = findAll(donutDoc.root, 'c:doughnutChart')[0];
  assert.ok(donutPlot);
  const donutDirectDLbls = donutPlot.children.find((c) => c.name === 'c:dLbls');
  assert.ok(donutDirectDLbls);
  assert.equal(findAll(donutDirectDLbls, 'c:dLbl').length, 0, 'chart-level dLbls must NOT carry per-point <c:dLbl>');
  assert.equal(findAll(donutDirectDLbls, 'c:txPr').length, 0, 'chart-level dLbls must NOT carry <c:txPr>');
  const donutSer = findAll(donutPlot, 'c:ser')[0];
  const serChildNames = donutSer.children.map((c) => c.name);
  const dLblsIdx = serChildNames.indexOf('c:dLbls');
  const catIdx = serChildNames.indexOf('c:cat');
  assert.ok(dLblsIdx >= 0 && catIdx > dLblsIdx, 'series <c:dLbls> must precede <c:cat>');
  const serDLbls = donutSer.children[dLblsIdx];
  assert.equal(findAll(serDLbls, 'c:dLbl').length, 3, 'per-point <c:dLbl> lives inside <c:ser><c:dLbls>');

  // 2. Pie
  assert.match(capsule.charts[1].chartXml, /<c:firstSliceAng val="0"\/>/);

  // 3. StackedBar ECMA-376 <c:overlap> MUST come AFTER <c:dLbls> and BEFORE <c:axId> (P0-3)
  const stackedDoc = parseXml(capsule.charts[2].chartXml);
  const stackedBar = findAll(stackedDoc.root, 'c:barChart')[0];
  const sbNames = stackedBar.children.map((c) => c.name);
  const sbDLblsIdx = sbNames.indexOf('c:dLbls');
  const sbOverlapIdx = sbNames.indexOf('c:overlap');
  const sbAxIdIdx = sbNames.indexOf('c:axId');
  assert.ok(sbDLblsIdx > 0 && sbOverlapIdx > sbDLblsIdx && sbOverlapIdx < sbAxIdIdx, `invalid c:barChart order: ${sbNames.join(',')}`);

  // 4. Bar (2 series each with own <c:dLbls>)
  const barDoc = parseXml(capsule.charts[3].chartXml);
  const barSers = findAll(barDoc.root, 'c:ser');
  assert.equal(barSers.length, 2);
  for (const s of barSers) {
    assert.ok(s.children.some((c) => c.name === 'c:dLbls'));
  }

  // 5. Line with showDataLabels=false -> series <c:dLbls><c:delete val="1"/></c:dLbls>
  const lineDoc = parseXml(capsule.charts[4].chartXml);
  const lineSer = findAll(lineDoc.root, 'c:ser')[0];
  const lineSerDLbls = lineSer.children.find((c) => c.name === 'c:dLbls');
  assert.ok(lineSerDLbls);
  assert.equal(findAll(lineSerDLbls, 'c:delete')[0]?.attrs?.val, '1');
});

test('ADR-062 Wave 2: Pure-Node SMask, paragraph merging, image dedupe, multi-hue recolor (single-# valid hex), Z-order & pdftohtml XML', () => {
  // 1. Pure-Node SMask composite (4x4 opaque red RGB + 2x2 luminance mask: left black, right white)
  const rgbPng = makeSolidPng(4, 4, [220, 40, 40, 255]);
  const maskRgba = new Uint8Array([
    0, 0, 0, 255, 255, 255, 255, 255,
    0, 0, 0, 255, 255, 255, 255, 255,
  ]);
  const maskPng = encodePng(2, 2, maskRgba);
  const rgbUri = `data:image/png;base64,${Buffer.from(rgbPng).toString('base64')}`;
  const maskUri = `data:image/png;base64,${Buffer.from(maskPng).toString('base64')}`;
  const composited = compositeSoftMaskPngBytes(rgbUri, maskUri);
  assert.ok(composited instanceof Uint8Array, 'composited result must be PNG bytes');
  const decoded = decodePng(composited);
  assert.equal(decoded.width, 4);
  assert.equal(decoded.height, 4);
  assert.ok(decoded.rgba[0 * 4 + 3] < 20, 'left masked pixel should be near-transparent');
  assert.ok(decoded.rgba[3 * 4 + 3] > 235, 'right unmasked pixel should remain near-opaque');

  // 2. Paragraph line merging
  const merged = mergeTextLinesToParagraphBlocks([
    { xMin: 60, yMin: 50, xMax: 420, yMax: 84, fontSize: 26, plainText: '核心营销策略总览', runs: [{ text: '核心营销策略总览', fontSize: 26, bold: true, color: '#111827' }] },
    { xMin: 60, yMin: 160, xMax: 480, yMax: 180, fontSize: 14, plainText: '通过小红书达人分层种草矩阵，', runs: [{ text: '通过小红书达人分层种草矩阵，', fontSize: 14, bold: false, color: '#334155' }] },
    { xMin: 60, yMin: 184, xMax: 470, yMax: 204, fontSize: 14, plainText: '覆盖核心高潜护肤人群并承接搜索转化，', runs: [{ text: '覆盖核心高潜护肤人群并承接搜索转化，', fontSize: 14, bold: false, color: '#334155' }] },
    { xMin: 60, yMin: 208, xMax: 360, yMax: 228, fontSize: 14, plainText: '同步沉淀品牌口碑资产。', runs: [{ text: '同步沉淀品牌口碑资产。', fontSize: 14, bold: false, color: '#334155' }] },
    { xMin: 680, yMin: 160, xMax: 1120, yMax: 180, fontSize: 14, plainText: '右栏独立模块内容。', runs: [{ text: '右栏独立模块内容。', fontSize: 14, bold: false, color: '#334155' }] },
  ], 'p05');
  assert.equal(merged.length, 3);
  const bodyBlock = merged.find((b) => (b.paragraphs || []).map((p) => (p.runs || []).map((r) => r.text).join('')).join('').includes('同步沉淀品牌口碑资产'));
  assert.ok(bodyBlock);

  // 3. Overlapping shadow-twin image deduplication
  const deduped = dedupeOverlappingImages([
    { id: 'img_shadow', type: 'image', rect: { x: 100, y: 100, w: 300, h: 200 }, src: 'shadow.png' },
    { id: 'img_fg', type: 'image', rect: { x: 102, y: 98, w: 298, h: 200 }, src: 'fg.png' },
    { id: 'img_other', type: 'image', rect: { x: 600, y: 100, w: 300, h: 200 }, src: 'other.png' },
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].id, 'img_fg');

  // 4. Multi-hue recolor mapper with CORRECT arg order (targetPalette, sourceHexSamples) — catches P0-1 double-# bug!
  const targetPal = { accent1: '#C8102E', chartPalette: ['#C8102E', '#1E3A8A', '#0F766E'] };
  const mapper = buildMultiHueRecolorMapper(targetPal, ['#22C55E', '#3B82F6', '#F59E0B']);
  const mappedA = mapper('#22C55E');
  const mappedB = mapper('#3B82F6');
  const mappedC = mapper('#F59E0B');
  for (const hex of [mappedA, mappedB, mappedC]) {
    assert.match(hex, /^#[0-9A-F]{6}$/, `remapped color must be valid single-# hex, got "${hex}"`);
    assert.equal(resolveColorToRGBA(hex, {}).hex6.toUpperCase(), hex.toUpperCase(), 'remapped color must NOT fall back to black #111827');
  }
  assert.notEqual(mappedA, '#22C55E', 'source green must actually remap toward target palette');
  assert.equal(new Set([mappedA, mappedB, mappedC]).size, 3, 'distinct source hues must map to distinct target hues');
  assert.equal(mapper('#FFFFFF'), '#FFFFFF');
  assert.equal(mapper('#333333'), '#333333');

  // 5. End-to-end normalizePdfSlideIrToSkeleton({ recolorAccent: true }) -> Z-order, valid single-# hex & hasDropShadow=false!
  const syntheticConverted = {
    slideIr: {
      schemaVersion: '2.3',
      slideIndex: 1,
      pageId: 'p05_pdf',
      background: '#FFFFFF',
      nodes: [
        { id: 'v_bg_panel', type: 'shape', preset: 'rect', rect: { x: 40, y: 100, w: 500, h: 420 }, fill: '#22C55E' },
        { id: 'img_shadow', type: 'image', rect: { x: 620, y: 120, w: 400, h: 300 }, src: 'shadow.png' },
        { id: 'img_main', type: 'image', rect: { x: 622, y: 118, w: 398, h: 300 }, src: 'main.png' },
        // Foreground vector badge painted AFTER image — must preserve Z-order above image!
        { id: 'v_fg_badge', type: 'shape', preset: 'roundRect', rect: { x: 640, y: 140, w: 120, h: 32 }, fill: '#F59E0B', radius: 8 },
        { id: 't1', type: 'textbox', rect: { x: 48, y: 40, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '母婴身体乳人群策略总览', fontSize: 24, bold: true, color: '#22C55E' }] }] },
        { id: 't2', type: 'textbox', rect: { x: 60, y: 140, w: 460, h: 120 }, paragraphs: [{ runs: [{ text: '核心聚焦孕期与敏感肌人群温和保湿需求，联动垂类达人建立成分信任心智。', fontSize: 14, color: '#334155' }] }] },
      ],
    },
    extractedAssets: [],
    stats: { images: 2, textboxes: 2 },
  };
  const norm = normalizePdfSlideIrToSkeleton(syntheticConverted, {
    pageId: 'p05_pdf',
    recolorAccent: true,
    targetPalette: targetPal,
  });
  assert.equal(norm.ok, true);
  assert.equal(norm.report.containerDna.hasDropShadow, false, 'overlapping image merge must NOT set containerDna.hasDropShadow=true (P0-2)');
  const bgPanelIdx = norm.layout.nodes.findIndex((n) => n.rect?.w === 500 && n.type === 'shape');
  const photoIdx = norm.layout.nodes.findIndex((n) => n.type === 'image' && n.slot === 'img_1');
  const fgBadgeIdx = norm.layout.nodes.findIndex((n) => n.rect?.w === 120 && n.type === 'shape');
  assert.ok(bgPanelIdx < photoIdx && photoIdx < fgBadgeIdx, `Z-order must preserve bg(${bgPanelIdx}) < photo(${photoIdx}) < fgBadge(${fgBadgeIdx})`);
  for (const n of norm.layout.nodes) {
    if (typeof n.fill === 'string' && n.fill !== 'none') {
      assert.match(n.fill, /^#[0-9A-F]{6}$/, `recolored fill must be valid single-# hex, got ${n.fill}`);
    }
    for (const p of n.paragraphs || []) {
      for (const r of p.runs || []) {
        if (typeof r.color === 'string') {
          assert.match(r.color, /^#[0-9A-F]{6}$/, `recolored text color must be valid single-# hex, got ${r.color}`);
        }
      }
    }
  }
  const resolvedPdf = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [norm.layout] });
  assert.ok(resolvedPdf.slides[0].nodes.length >= 4);

  // 6. pdftohtml -xml AST parser
  const htmlXml = `<?xml version="1.0" encoding="UTF-8"?>
<pdf2xml>
  <page number="1" width="960" height="540">
    <fontspec id="0" size="24" family="PingFangSC" color="#111827"/>
    <fontspec id="1" size="14" family="PingFangSC" color="#475569"/>
    <text top="40" left="50" width="240" height="28" font="0"><b>年度品牌策略</b></text>
    <text top="90" left="50" width="300" height="18" font="1">核心人群<i>深度洞察</i>与转化</text>
  </page>
</pdf2xml>`;
  const parsed = parsePdfToHtmlXml(htmlXml);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].spans.length, 2);
  assert.equal(parsed[0].spans[0].runs[0].bold, true);
  assert.equal(parsed[0].spans[1].runs.some((r) => r.italic && r.text === '深度洞察'), true);
});

test('ADR-062 Wave 3: detectRepeatingGroups + liftStaticGroupToRepeat 3->4 scaling, variantFill guard & real recursive borderless macro check', async () => {
  const staticLayout = {
    schemaVersion: '2.3',
    pageId: 'p04_cards',
    background: '#FFFFFF',
    nodes: [
      { id: 't_head', type: 'textbox', slot: 'title', rect: { x: 48, y: 36, w: 900, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 24, bold: true, color: '#0F172A' }] }] },
      ...[0, 1, 2].flatMap((i) => {
        const x = 60 + i * 390;
        return [
          { id: `bg_${i}`, type: 'shape', preset: 'roundRect', rect: { x, y: 140, w: 360, h: 420 }, fill: i === 1 ? { type: 'solid', color: '#EFF6FF', alpha: 0.9 } : '#F8FAFC', radius: 10 },
          { id: `h_${i}`, type: 'textbox', slot: `slot_${String(i * 2 + 1).padStart(2, '0')}`, rect: { x: x + 20, y: 164, w: 320, h: 36 }, paragraphs: [{ runs: [{ text: '', fontSize: 18, bold: true, color: '#0F172A' }] }] },
          { id: `b_${i}`, type: 'textbox', slot: `slot_${String(i * 2 + 2).padStart(2, '0')}`, rect: { x: x + 20, y: 214, w: 320, h: 120 }, paragraphs: [{ runs: [{ text: '', fontSize: 13, color: '#475569' }] }] },
        ];
      }),
    ],
  };

  const groups = detectRepeatingGroups(staticLayout);
  assert.ok(groups.length >= 1);
  assert.equal(groups[0].count, 3);

  const lifted = liftStaticGroupToRepeat(staticLayout, 0);
  assert.equal(lifted.ok, true);
  const repNode = lifted.layout.nodes.find((n) => n.type === 'repeat');
  assert.ok(repNode);
  // Mixed string + object fill across sibling items MUST NOT emit broken 'variant:fill' string (P1-3)
  const tplCard = repNode.itemTemplate.children.find((c) => c.type === 'shape');
  assert.notEqual(tplCard.fill, 'variant:fill', 'non-string sibling fill must guard against emitting literal variant:fill');

  // Bind 4 parallel items into lifted repeat and compile to verify 3->4 scaling
  const bound = bindDataToLayout(lifted.layout, {
    slots: {
      title: '四大增长引擎',
      [lifted.repeatSlot]: {
        items: [
          { heading: '人群破圈', body: '拓展年轻护肤客群' },
          { heading: '爆品矩阵', body: '打造核心单品心智' },
          { heading: '搜索承接', body: '拦截高意向转化词' },
          { heading: '私域复购', body: '建立会员长效留存' },
        ],
      },
    },
  });
  const resolved = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [bound] });
  const textNodes = resolved.slides[0].nodes.filter((n) => n.kind === 'textbox');
  assert.ok(textNodes.length >= 9);
  const cap34 = await compileSlideCapsule(resolved.slides[0], { pageId: 'p04_cards' });
  for (const kw of ['四大增长引擎', '人群破圈', '爆品矩阵', '搜索承接', '私域复购']) {
    assert.ok(cap34.slideXml.includes(kw));
  }

  // Real recursive macro borderless check (P1-7: flatten children & assert callouts actually exist!)
  for (const macroNode of [
    { id: 'm1', type: 'concentric', rect: { x: 60, y: 100, w: 960, h: 420 }, rings: [{ label: '核心', description: '内圈说明' }, { label: '扩展', description: '外圈说明' }] },
    { id: 'm2', type: 'pyramid', calloutSide: 'right', rect: { x: 60, y: 100, w: 960, h: 420 }, layers: [{ label: '顶层', description: '战略' }, { label: '中层', description: '战术' }, { label: '底层', description: '执行' }] },
    { id: 'm3', type: 'funnel', calloutSide: 'right', rect: { x: 60, y: 100, w: 960, h: 420 }, stages: [{ label: '曝光', description: '100万' }, { label: '种草', description: '20万' }, { label: '转化', description: '2万' }] },
  ]) {
    const expanded = expandMacroNodes([macroNode], {}, BASE_CONTRACT.palette);
    const allExpanded = flattenNodes(expanded);
    const callouts = allExpanded.filter((n) => /callout/i.test(String(n.id || '')));
    assert.ok(callouts.length >= 2, `${macroNode.type} must emit >=2 callout nodes (got ${callouts.length})`);
    const strokedCallouts = callouts.filter((n) => n.stroke && n.stroke !== 'none');
    assert.equal(strokedCallouts.length, 0, `${macroNode.type} macro must not add forced callout strokes by default`);
  }
});

test('ADR-062 Anti-Cheat: role:"decor" disguise, totalHetero loophole, incremental UNWARRANTED_BOX_CHROME & repeat card penetration', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-adr062-ac-'));
  try {
    const slidesDir = path.join(tmpDir, 'slides');
    mkdirSync(slidesDir, { recursive: true });
    writeFileSync(path.join(tmpDir, 'deck.json'), JSON.stringify(BASE_CONTRACT, null, 2));

    const rawCapsulesMeta = [];
    for (let i = 1; i <= 10; i++) {
      const pid = `p${String(i).padStart(2, '0')}`;
      const lp = path.join(slidesDir, `${pid}_layout.json`);
      const layoutObj = i < 10
        ? {
            schemaVersion: '2.3',
            pageId: pid,
            nodes: [
              { id: 'c1', type: 'shape', preset: 'roundRect', role: 'decor', rect: { x: 48, y: 120, w: 360, h: 240 }, fill: '#FFFFFF', stroke: { color: '#CBD5E1', width: 1 }, radius: 12 },
              { id: 'c2', type: 'shape', preset: 'roundRect', role: 'decor', rect: { x: 440, y: 120, w: 360, h: 240 }, fill: '#FFFFFF', stroke: { color: '#CBD5E1', width: 1 }, radius: 12 },
              { id: 't1', type: 'textbox', slot: 'title', rect: { x: 48, y: 40, w: 800, h: 44 }, paragraphs: [{ runs: [{ text: '', fontSize: 22 }] }] },
            ],
          }
        : {
            schemaVersion: '2.3',
            pageId: pid,
            nodes: [
              { id: 'ch1', type: 'chart', chartType: 'bar', rect: { x: 60, y: 120, w: 800, h: 420 }, categories: ['A', 'B'], series: [{ name: 'S', values: [10, 20] }] },
            ],
          };
      writeFileSync(lp, JSON.stringify(layoutObj));
      rawCapsulesMeta.push({ pageId: pid, pageType: 'content', layoutPath: lp });
    }
    assert.equal(auditCookieCutterLayouts({ rawCapsulesMeta, pagesMetaById: new Map(), baseDir: tmpDir }).ok, false);
    assert.equal(auditCookieCutterLayouts({ rawCapsulesMeta: rawCapsulesMeta.slice(0, 5).concat([rawCapsulesMeta[9]]), pagesMetaById: new Map(), baseDir: tmpDir }).ok, true);

    // P0-2: Even when source template had 1 minor stroked box (strokedContainerCount=1), a repeat with 4 omitted-rect stroked+shadowed cards MUST be blocked!
    const pRepBadDir = path.join(slidesDir, 'p_rep_chrome');
    mkdirSync(pRepBadDir, { recursive: true });
    writeFileSync(path.join(pRepBadDir, 'extract_report.json'), JSON.stringify({
      containerDna: { roundRectCount: 0, strokedContainerCount: 1, hasBoxedCards: false, hasDropShadow: false, refTotalChars: 140 },
    }));
    const repBadLayoutPath = path.join(pRepBadDir, 'layout.json');
    writeFileSync(repBadLayoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p_rep_chrome',
      nodes: [
        { id: 't1', type: 'textbox', slot: 'title', rect: { x: 48, y: 40, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 24 }] }] },
        {
          id: 'rep_cards',
          type: 'repeat',
          slot: 'cards',
          layout: 'row',
          columns: 4,
          rect: { x: 48, y: 140, w: 1184, h: 360 },
          itemTemplate: {
            id: 'card_bg',
            type: 'shape',
            preset: 'roundRect',
            // Intentionally omit rect to test P0-2 repeat auto-card multiplier!
            fill: '#FFFFFF',
            stroke: { color: '#CBD5E1', width: 1.5 },
            shadow: 'soft',
            radius: 12,
            children: [{ id: 'c_txt', type: 'textbox', subSlot: 'body', paragraphs: [{ runs: [{ text: '', fontSize: 13 }] }] }],
          },
        },
      ],
    }));
    const lockRepBad = await runLockLayout({ contractPath: path.join(tmpDir, 'deck.json'), layoutPath: repBadLayoutPath, pageId: 'p_rep_chrome' });
    assert.equal(lockRepBad.ok, false, 'repeat with 4 omitted-rect stroked+shadowed cards must fail UNWARRANTED_BOX_CHROME');
    assert.equal(lockRepBad.errorCode, 'UNWARRANTED_BOX_CHROME');

    // Clean borderless layout passes
    const cleanStats = computeContainerChromeStats({ nodes: [{ id: 't1', type: 'textbox', slot: 'title', rect: { x: 48, y: 40, w: 600, h: 48 } }] });
    assert.equal(cleanStats.strokedBoxCount, 0);
    assert.equal(auditUnwarrantedBoxChrome(
      { nodes: [{ id: 't1', type: 'textbox', slot: 'title', rect: { x: 48, y: 40, w: 600, h: 48 } }] },
      { containerDna: { hasBoxedCards: false, hasDropShadow: false, strokedContainerCount: 0 } },
    ).ok, true);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ADR-062 M0 --merge (idempotent + sequential contact sheets), M4 & short-deck pack UNMANIFESTED_ASSET_FORBIDDEN & Chart XML leakage', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-adr062-m0-'));
  try {
    const dirA = path.join(tmpDir, 'inputs_a');
    const dirB = path.join(tmpDir, 'web_assets');
    const unregDir = path.join(tmpDir, 'rogue_imgs');
    mkdirSync(dirA, { recursive: true });
    mkdirSync(dirB, { recursive: true });
    mkdirSync(unregDir, { recursive: true });

    const imgA = path.join(dirA, 'hero.png');
    const imgB = path.join(dirB, 'product_new.png');
    const imgRogue = path.join(unregDir, 'unscreened_competitor.png');
    writeFileSync(imgA, makeSolidPng(800, 600, [200, 30, 50, 255]));
    writeFileSync(imgB, makeSolidPng(800, 600, [30, 120, 200, 255]));
    writeFileSync(imgRogue, makeSolidPng(800, 600, [50, 180, 60, 255]));

    const ymDir = path.join(tmpDir, 'YuanMouPPT');
    const manifestPath = path.join(ymDir, 'asset_manifest.json');
    const res1 = await runCollectAssets({ dirs: [dirA], outPath: manifestPath, contactSheet: true });
    assert.equal(res1.totalCount, 1);
    assert.ok(existsSync(path.join(ymDir, 'asset_contact_sheet_1.png')));
    runScreenAssets({ manifestPath, keep: ['asset_01'], notes: 'asset_01=官方主视觉实拍' });

    // P1-6: Re-merging dirA (same path) + dirB must NOT pollute duplicateSources and must write sequential asset_contact_sheet_2.png!
    const res2 = await runCollectAssets({ dirs: [dirA, dirB], mergePath: manifestPath, contactSheet: true });
    assert.equal(res2.mergedBaseCount, 1);
    assert.equal(res2.newlyAddedCount, 1);
    assert.equal(res2.duplicatesSkipped, 0, 'idempotent self-merge must not inflate duplicatesSkipped');
    assert.equal(res2.totalCount, 2);
    assert.ok(existsSync(path.join(ymDir, 'asset_contact_sheet_1.png')), 'original contact sheet 1 must NOT be overwritten');
    assert.ok(existsSync(path.join(ymDir, 'asset_contact_sheet_2.png')), 'merged contact sheet must increment to _2.png');
    const mergedManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(mergedManifest.assets[0].sceneNote, '官方主视觉实拍');
    assert.equal(mergedManifest.assets[0].duplicateSources, undefined, 'idempotent self-merge must not pollute duplicateSources');

    // Verify UNMANIFESTED_ASSET_FORBIDDEN in BOTH validate-copy AND short-deck (<6 slides) pack --prepare-audit (P1-4)
    const slideDir = path.join(ymDir, 'slides', 'p01');
    const sharedDir = path.join(ymDir, 'slides', 'p02');
    mkdirSync(slideDir, { recursive: true });
    mkdirSync(sharedDir, { recursive: true });
    writeFileSync(path.join(ymDir, 'deck.json'), JSON.stringify({ ...BASE_CONTRACT, slidesDir: './slides', pageOrder: ['p01', 'p02'] }, null, 2));
    writeFileSync(path.join(ymDir, 'pages.json'), JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'product',
      copyPolicy: 'distill',
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'content', title: '产品展示一', imageSlotsNeeded: 1 },
        { pageId: 'p02', slideIndex: 2, pageType: 'content', title: '产品展示二', imageSlotsNeeded: 1 },
      ],
    }, null, 2));
    const layoutPath = path.join(slideDir, 'layout.json');
    writeFileSync(layoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      nodes: [
        { id: 't1', type: 'textbox', slot: 'title', rect: { x: 48, y: 40, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 24 }] }] },
        { id: 'i1', type: 'image', slot: 'photo', rect: { x: 48, y: 120, w: 500, h: 360 } },
      ],
    }, null, 2));
    writeFileSync(path.join(slideDir, 'reference_slots.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'p01', refTotalChars: 96, slots: [] }));
    await runLockLayout({ contractPath: path.join(ymDir, 'deck.json'), layoutPath, pageId: 'p01' });

    writeFileSync(path.join(slideDir, 'data.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'p01', slots: { title: '新品展示一', photo: imgA } }));
    writeFileSync(path.join(sharedDir, 'data.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'p02', slots: { title: '新品展示二', photo: imgRogue } }));
    const valRogue = runValidateCopy({ planPath: path.join(ymDir, 'pages.json') });
    assert.equal(valRogue.ok, false);
    assert.ok(valRogue.errors.some((e) => e.includes('UNMANIFESTED_ASSET_FORBIDDEN')));

    // Build both slides where p02 shares p01/layout.json -> pack --prepare-audit must read p01/reference_slots.json AND block unmanifested rogue asset!
    await runBuildSlide({ contractPath: path.join(ymDir, 'deck.json'), layoutPath, dataPath: path.join(slideDir, 'data.json'), outPath: path.join(slideDir, 'capsule.json'), pageId: 'p01', requireLock: true });
    await runBuildSlide({ contractPath: path.join(ymDir, 'deck.json'), layoutPath, dataPath: path.join(sharedDir, 'data.json'), outPath: path.join(sharedDir, 'capsule.json'), pageId: 'p02', requireLock: true });
    const prepShort = await runPackCapsules({ manifestPath: path.join(ymDir, 'deck.json'), outPptx: path.join(tmpDir, 'short.pptx'), prepareAudit: true });
    assert.equal(prepShort.ok, false, 'short-deck pack --prepare-audit must block UNMANIFESTED_ASSET_FORBIDDEN');
    assert.ok(prepShort.preAuditBlockers.some((b) => b.includes('UNMANIFESTED_ASSET_FORBIDDEN')));
    const shortTel = JSON.parse(readFileSync(prepShort.telemetryPath, 'utf8'));
    assert.equal(shortTel.slides[1].refTotalChars, 96, 'shared-layout follower slide must read refTotalChars from layout owner dir (P1-4)');

    // Chart XML leakage check (M3 pack + M5 scanPptxSourceTermLeakage)
    const chSlideDir = path.join(ymDir, 'slides', 'p03_chart');
    mkdirSync(chSlideDir, { recursive: true });
    const chLayoutPath = path.join(chSlideDir, 'layout.json');
    writeFileSync(chLayoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p03_chart',
      nodes: [
        { id: 't1', type: 'textbox', slot: 'title', rect: { x: 48, y: 40, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 24 }] }] },
        { id: 'c1', type: 'chart', chartType: 'bar', rect: { x: 48, y: 120, w: 800, h: 400 }, categories: ['OldBrandX', '[TBD]'], series: [{ name: '增速', values: [30, 50] }] },
      ],
    }, null, 2));
    await runBuildSlide({ contractPath: path.join(ymDir, 'deck.json'), layoutPath: chLayoutPath, dataPath: undefined, outPath: path.join(chSlideDir, 'capsule.json'), pageId: 'p03_chart' });
    writeFileSync(path.join(ymDir, 'deck_ch.json'), JSON.stringify({ ...BASE_CONTRACT, slidesDir: './slides', pageOrder: ['p03_chart'] }, null, 2));
    const prepRes = await runPackCapsules({ manifestPath: path.join(ymDir, 'deck_ch.json'), outPptx: path.join(tmpDir, 'out_ch.pptx'), prepareAudit: true });
    assert.ok(prepRes.pendingGapsChecklist.some((g) => g.source === 'chart' && /TBD/i.test(g.match)));

    const cap = JSON.parse(readFileSync(path.join(chSlideDir, 'capsule.json'), 'utf8'));
    const pptxBytes = await linkCapsulesToPptx([{
      ...cap,
      media: [],
      charts: cap.charts.map((ch) => ({ localName: ch.localName, chartXml: ch.chartXml, xlsxBytes: readFileSync(path.resolve(ymDir, ch.blobPath)) })),
    }], BASE_CONTRACT);
    const outPptx = path.join(tmpDir, 'leak_chart.pptx');
    writeFileSync(outPptx, pptxBytes);
    const leakScan = await scanPptxSourceTermLeakage(outPptx, ['OldBrandX']);
    assert.equal(leakScan.checked, true);
    assert.ok(leakScan.leaks.some((l) => /charts\/chart\d+\.xml/.test(l.part)));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ADR-062 M1: 7-col ref-deck-outline (pretty-printed <=14KB & structureOnlyNotice), compact digest (<=16KB) & briefDeliverables', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-adr062-m1-'));
  try {
    const dbPath = path.join(tmpDir, 'trial.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        deck_cluster_id TEXT,
        page_seq INTEGER,
        page_type TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        logic TEXT,
        archetype TEXT,
        raw_layout TEXT,
        text_slots INTEGER,
        image_slots INTEGER,
        stage_count INTEGER,
        diagram_family TEXT,
        diagram_labels TEXT
      );
    `);
    const ins = db.prepare(`INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (let i = 1; i <= 70; i++) {
      ins.run(
        `CP_TRIAL_${String(i).padStart(3, '0')}`,
        'cluster_abc123456789',
        i,
        i === 1 ? '封面' : (i % 10 === 0 ? '章节页' : '正文'),
        '品牌种草策略规划',
        '美妆护肤小红书营销',
        '三阶人群递进打法与转化闭环拆解',
        'process_pipeline',
        '左侧三栏递进图标卡片配右侧人群转化数据流向长描述布局模板结构说明文字超出四十四字截断测试',
        5,
        2,
        3,
        'flow',
        '认知->种草->转化->复购长标签测试',
      );
    }
    db.close();

    const outline = await getReferenceDeckOutlinePureText(dbPath, 'cluster_abc1', { compact: true });
    assert.equal(outline.ok, true);
    assert.ok(outline.structureOnlyNotice);
    assert.ok(Buffer.byteLength(JSON.stringify(outline, null, 2), 'utf8') <= 14 * 1024, 'pretty-printed compact outline must stay <= 14KB (P2)');
    assert.ok(outline.outlineLines[1].includes('process_pipeline') && outline.outlineLines[1].includes('3阶') && outline.outlineLines[1].includes('T5/I2'));

    const slides = [];
    for (let i = 1; i <= 30; i++) {
      slides.push({
        schemaVersion: '2.3',
        pageId: `s${i}`,
        slideIndex: i,
        nodes: [
          {
            id: `t_${i}`,
            type: 'textbox',
            rect: { x: 40, y: 40, w: 1100, h: 600 },
            paragraphs: [
              { runs: [{ text: 'CONFIDENTIAL AGENCY FOOTER 2026', fontSize: 10 }] },
              { runs: [{ text: `第${i}页核心策略：${'基于小红书高潜用户搜索意图拆解内容种草与达人分层投放策略，形成完整闭环转化。'.repeat(12)}`, fontSize: 14 }] },
              { runs: [{ text: String(i), fontSize: 10 }] },
            ],
          },
        ],
      });
    }
    const resolved = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides });
    const caps = [];
    for (let i = 0; i < resolved.slides.length; i++) {
      caps.push(await compileSlideCapsule(resolved.slides[i], { pageId: `s${i + 1}` }));
    }
    const refPptxPath = path.join(tmpDir, 'ref_deck.pptx');
    writeFileSync(refPptxPath, await linkCapsulesToPptx(caps, BASE_CONTRACT));

    const digestRes = await fetchAndExtractReferenceDeckPureText({ localFilePath: refPptxPath, outDir: path.join(tmpDir, 'refs_source') });
    assert.equal(digestRes.ok, true);
    assert.equal(digestRes.digestMode, 'compact');
    assert.ok(digestRes.digestBytes <= 16 * 1024);
    assert.ok(digestRes.strippedChromeLinesCount >= 20);
    assert.equal(readFileSync(digestRes.textMdPath, 'utf8').includes('CONFIDENTIAL AGENCY FOOTER 2026'), false);

    const fullRes = await fetchAndExtractReferenceDeckPureText({ localFilePath: refPptxPath, outDir: path.join(tmpDir, 'refs_source_full'), full: true });
    assert.equal(fullRes.digestMode, 'full');
    assert.ok(fullRes.digestBytes > digestRes.digestBytes);

    const planPath = path.join(tmpDir, 'pages.json');
    writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'seeding',
      copyPolicy: 'distill',
      offlineMode: true,
      briefDeliverables: [
        { requirement: '达人矩阵', mappedPageIds: ['p02'] },
        { requirement: '竞品拆解', mappedPageIds: [] },
      ],
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'cover', section: '封面', pageRole: '策略规划', title: '星光护肤年度小红书全案提案', coreMessage: '星光护肤年度小红书全案提案', archetype: 'hero_statement', logicType: 'parallel', keywords: ['小红书', '护肤', '种草'], topology: { nodeCount: 2, weightMode: 'focal', verticalLayers: 1, usesTable: false }, imageSlotsNeeded: 1 },
        { pageId: 'p02', slideIndex: 2, pageType: 'content', section: '达人矩阵', pageRole: '实操执行', title: '达人分层种草矩阵', coreMessage: '覆盖头腰尾三层达人实现精准转化', archetype: 'matrix_grid', logicType: 'parallel', keywords: ['达人', '矩阵', '种草'], topology: { nodeCount: 3, weightMode: 'equal', verticalLayers: 1, usesTable: false }, imageSlotsNeeded: 0 },
      ],
    }, null, 2));
    const vBad = runValidatePlan({ planPath, allowFewRefs: true });
    assert.equal(vBad.ok, false);
    assert.ok(vBad.errors.some((e) => e.includes('BRIEF_DELIVERABLE_UNMAPPED')));

    const fixedPlan = JSON.parse(readFileSync(planPath, 'utf8'));
    fixedPlan.briefDeliverables[1].explicitlyRemovedReason = '客户确认二期补充';
    writeFileSync(planPath, JSON.stringify(fixedPlan, null, 2));
    const vGood = runValidatePlan({ planPath, allowFewRefs: true });
    assert.equal(vGood.ok, true, `valid briefDeliverables plan should pass: ${vGood.errors.join('; ')}`);
    assert.ok(readFileSync(vGood.outlineMdPath, 'utf8').includes('Brief 必交项核对表'));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ADR-062 reference_slots.json multi-card repeat leak check, real-world date governance regex, dynamic wall & QA telemetry', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-adr062-refslots-'));
  try {
    const ymDir = path.join(tmpDir, 'YuanMouPPT');
    const slideDir = path.join(ymDir, 'slides', 'p01');
    const repSlideDir = path.join(ymDir, 'slides', 'p02');
    mkdirSync(slideDir, { recursive: true });
    mkdirSync(repSlideDir, { recursive: true });
    writeFileSync(path.join(ymDir, 'deck.json'), JSON.stringify({ ...BASE_CONTRACT, slidesDir: './slides', pageOrder: ['p01', 'p02'] }, null, 2));
    writeFileSync(path.join(ymDir, 'brief.md'), '# 客户 Brief\n品牌：星光护肤\n核心指标：复购率 42%，3.8大促与 6.18 节点及 12.25 圣诞活动档期 2026.10.19-12.03，转化率提升 12.5%。\n');
    writeFileSync(path.join(ymDir, 'pages.json'), JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'seeding',
      copyPolicy: 'distill',
      metricsLedger: { 复购率: '42%' },
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'content', title: '星光护肤人群洞察' },
        { pageId: 'p02', slideIndex: 2, pageType: 'content', title: '三阶运营模块' },
      ],
    }, null, 2));

    // p01: exact + spatial IoU renamed slot
    writeFileSync(path.join(slideDir, 'reference_slots.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      sourceFormat: 'pdf',
      refTotalChars: 120,
      slots: [
        { slot: 'title', rect: { x: 48, y: 40, w: 900, h: 48 }, origCharCount: 16, origText: '植物主义母婴人群核心痛点深度洞察分析' },
        { slot: 'slot_02', rect: { x: 48, y: 120, w: 900, h: 200 }, origCharCount: 25, origText: '母婴敏感肌人群占比高达 68.5%，孕期身体乳保湿需求年增速超过 35%，核心关注无香精温和成分。' },
      ],
    }, null, 2));
    const layoutPath = path.join(slideDir, 'layout.json');
    writeFileSync(layoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      nodes: [
        { id: 't1', type: 'textbox', slot: 'title', rect: { x: 48, y: 40, w: 900, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 22 }] }] },
        { id: 't2', type: 'textbox', slot: 'body_renamed', slotMeta: { origCharCount: 25 }, rect: { x: 52, y: 124, w: 890, h: 196 }, paragraphs: [{ runs: [{ text: '', fontSize: 13 }] }] },
      ],
    }, null, 2));
    const lockRes = await runLockLayout({ contractPath: path.join(ymDir, 'deck.json'), layoutPath, pageId: 'p01' });
    assert.equal(lockRes.ok, true);
    const lockDoc = JSON.parse(readFileSync(lockRes.lockPath, 'utf8'));
    assert.equal(lockDoc.referenceSlotBindings.title.matchedBy, 'exact');
    assert.equal(lockDoc.referenceSlotBindings.body_renamed.matchedBy, 'spatial-iou');

    // p02: lifted 3-card repeat where card 2's reference copy must ALSO be bound in allRefSlots[] (P1-3)
    const static3 = {
      schemaVersion: '2.3',
      pageId: 'p02',
      nodes: [
        { id: 'p2_t', type: 'textbox', slot: 'title', rect: { x: 48, y: 36, w: 900, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 22 }] }] },
        ...[0, 1, 2].flatMap((i) => {
          const x = 60 + i * 390;
          return [
            { id: `bg_${i}`, type: 'shape', preset: 'roundRect', rect: { x, y: 140, w: 360, h: 320 }, fill: '#F8FAFC', radius: 8 },
            { id: `h_${i}`, type: 'textbox', slot: `slot_${i * 2 + 1}`, rect: { x: x + 20, y: 164, w: 320, h: 36 }, paragraphs: [{ runs: [{ text: '', fontSize: 16, bold: true }] }] },
            { id: `b_${i}`, type: 'textbox', slot: `slot_${i * 2 + 2}`, rect: { x: x + 20, y: 214, w: 320, h: 120 }, paragraphs: [{ runs: [{ text: '', fontSize: 13 }] }] },
          ];
        }),
      ],
    };
    writeFileSync(path.join(repSlideDir, 'reference_slots.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      sourceFormat: 'pptx',
      refTotalChars: 420,
      slots: [
        { slot: 'title', rect: { x: 48, y: 36, w: 900, h: 48 }, origCharCount: 10, origText: '植物主义三阶营销机制' },
        { slot: 'slot_2', rect: { x: 80, y: 214, w: 320, h: 120 }, origCharCount: 22, origText: '第一张原卡母婴蓄水种草机制说明文本' },
        { slot: 'slot_4', rect: { x: 470, y: 214, w: 320, h: 120 }, origCharCount: 24, origText: '第二张原卡孕产妇身体乳达人专属推广话术模板' },
        { slot: 'slot_6', rect: { x: 860, y: 214, w: 320, h: 120 }, origCharCount: 22, origText: '第三张原卡私域复购核销权益体系机制' },
      ],
    }, null, 2));
    const liftedP2 = liftStaticGroupToRepeat(static3, 0);
    const p2LayoutPath = path.join(repSlideDir, 'layout.json');
    writeFileSync(p2LayoutPath, JSON.stringify(liftedP2.layout, null, 2));
    const p2Lock = await runLockLayout({ contractPath: path.join(ymDir, 'deck.json'), layoutPath: p2LayoutPath, pageId: 'p02' });
    assert.equal(p2Lock.ok, true);
    const p2LockDoc = JSON.parse(readFileSync(p2Lock.lockPath, 'utf8'));
    assert.ok(p2LockDoc.referenceSlotBindings['repeat_group_1.body'].allRefSlots.includes('slot_4'), 'card 2 refSlot MUST be bound in allRefSlots[] (P1-3)');

    // Batch planning forwards bounded referenceSlots
    const batchRes = runPlanCopyBatches({ planPath: path.join(ymDir, 'pages.json'), batchSize: 3 });
    const batch01 = JSON.parse(readFileSync(batchRes.batches[0].batchPath, 'utf8'));
    assert.ok(batch01.slides[0].referenceSlots?.body_renamed?.origText.includes('68.5%'));

    // Bad data.json testing real-world P1-1 governance date leaks + P1-3 card-2 verbatim leak + multi-slot DENSITY_OVER_TEMPLATE
    writeFileSync(path.join(slideDir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      slots: {
        title: '[4] 12.25 严格去医师化合规铁律',
        body_renamed: '严守12.25四不红线与按4.16改稿要求执行，母婴敏感肌人群占比高达 68.5%，孕期身体乳保湿需求年增速超过 35%。' + '补充大量冗余阐述内容用于触发四百字文字墙门禁检测。'.repeat(18),
      },
    }, null, 2));
    writeFileSync(path.join(repSlideDir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slots: {
        title: '三阶增长运营模块',
        repeat_group_1: {
          items: [
            { heading: '阶段一', body: '星光护肤精准种草蓄水' },
            { heading: '阶段二', body: '第二张原卡孕产妇身体乳达人专属推广话术模板' }, // verbatim leak from card 2!
            { heading: '阶段三', body: '星光护肤私域复购留存' },
          ],
        },
      },
    }, null, 2));
    const badCopy = runValidateCopy({ planPath: path.join(ymDir, 'pages.json') });
    assert.equal(badCopy.ok, false);
    assert.ok(badCopy.errors.some((e) => e.includes('p01') && e.includes('REFERENCE_COPY_VERBATIM_LEAK')));
    assert.ok(badCopy.errors.some((e) => e.includes('p02') && e.includes('repeat_group_1[1].body') && e.includes('REFERENCE_COPY_VERBATIM_LEAK')), 'card 2 verbatim leak must be caught');
    assert.ok(badCopy.warnings.some((w) => w.includes('REFERENCE_NUMBER_LEAK')));
    assert.ok(badCopy.warnings.some((w) => w.includes('DENSITY_OVER_TEMPLATE')), 'multi-slot 25->400+ bloat must trigger DENSITY_OVER_TEMPLATE');
    assert.ok(badCopy.errors.some((e) => e.includes('p01 slot "title": INTERNAL_DATE_GOVERNANCE_LEAK')), 'must catch "12.25 严格去医师化合规铁律"');
    assert.ok(badCopy.errors.some((e) => e.includes('p01 slot "body_renamed": INTERNAL_DATE_GOVERNANCE_LEAK')), 'must catch "严守12.25四不红线"');
    assert.ok(badCopy.errors.some((e) => e.includes('ORPHAN_TITLE_PREFIX_LEAK')));
    assert.ok(badCopy.errors.some((e) => e.includes('SLIDE_TEXT_WALL')));

    // Good data.json: marketing dates (3.8, 6.18, 12.25 圣诞) + decimal "12.5% 转化要求" + high-density p02 (405 chars < 420*1.15=483) -> ZERO false positives!
    writeFileSync(path.join(slideDir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      slots: {
        title: '星光护肤三大节点种草策略',
        body_renamed: '紧扣 3.8 大促、6.18 狂欢与 12.25 圣诞合规商品（2026.10.19-12.03 蓄水），达成 12.5% 转化要求与复购率 42%。',
      },
    }, null, 2));
    writeFileSync(path.join(repSlideDir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slots: {
        title: '星光护肤高密三阶运营拆解',
        repeat_group_1: {
          items: [
            { heading: '人群破圈蓄水', body: '面向一二线都市年轻护肤客群，围绕换季修护与熬夜暗沉场景布局垂类达人真实测评内容，建立高频搜索心智认知并沉淀首轮高意向种子人群资产。' },
            { heading: '爆品矩阵转化', body: '依托核心精华与面霜组合货盘，联动腰部口碑博主拆解配方机理与早晚搭配用法，承接电商节点搜索流量并显著拉升首单客单价与加购转化效率。' },
            { heading: '私域长效复购', body: '打通小程序会员档案与空瓶回购激励计划，按肤质周期推送定制护肤方案与限时礼遇活动，持续提升老客复购频次与跨品类连带贡献率实现稳健增长。' },
          ],
        },
      },
    }, null, 2));
    const goodCopy = runValidateCopy({ planPath: path.join(ymDir, 'pages.json') });
    assert.equal(goodCopy.ok, true, `legitimate marketing dates, decimals & high-density 1:1 template must pass: ${goodCopy.errors.join('; ')}`);

    await runBuildSlide({ contractPath: path.join(ymDir, 'deck.json'), layoutPath, dataPath: path.join(slideDir, 'data.json'), outPath: path.join(slideDir, 'capsule.json'), pageId: 'p01', requireLock: true });
    await runBuildSlide({ contractPath: path.join(ymDir, 'deck.json'), layoutPath: p2LayoutPath, dataPath: path.join(repSlideDir, 'data.json'), outPath: path.join(repSlideDir, 'capsule.json'), pageId: 'p02', requireLock: true });
    const prep = await runPackCapsules({ manifestPath: path.join(ymDir, 'deck.json'), outPptx: path.join(tmpDir, 'out.pptx'), prepareAudit: true });
    assert.ok(prep.telemetryPath && existsSync(prep.telemetryPath));
    const telemetry = JSON.parse(readFileSync(prep.telemetryPath, 'utf8'));
    assert.equal(telemetry.totalSlides, 2);
    assert.ok(telemetry.paletteHueSpreadDeg >= 60);
    assert.equal(telemetry.slides[0].refTotalChars, 120);
    assert.equal(telemetry.slides[1].refTotalChars, 420);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
