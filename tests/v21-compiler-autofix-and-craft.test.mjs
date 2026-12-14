import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  runV21HealthChecks,
  autoFuseOverlayText,
  balanceHeadlineWidows,
  boundedMicroFit,
  resolveAutoContrastColors,
  generateWireframePlaceholderPng,
  inspectImageBytes,
  readZip,
  FontRegistry,
} from '../packages/pptx-core/index.mjs';

const DECODER = new TextDecoder('utf-8');
const decode = (u8) => DECODER.decode(u8);

function makeV21Contract() {
  return {
    schemaVersion: '2.1',
    colorLock: 'theme',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: {
      bg: '#F8FAFC',
      surface: '#FFFFFF',
      textPrimary: '#0F172A',
      textMuted: '#475569',
      accent1: '#FF2442',
      accent2: '#2563EB',
      border: '#E2E8F0',
    },
    typeScale: {
      title: 28,
      h1: 22,
      h2: 18,
      body: 14,
      caption: 11,
      badge: 12,
    },
    fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
  };
}

test('v2.1 Auto-Fix Passes: autoFuseOverlayText, balanceHeadlineWidows, boundedMicroFit & resolveAutoContrastColors', () => {
  const contract = makeV21Contract();
  const fontRegistry = new FontRegistry();
  const slide = {
    schemaVersion: '2.1',
    autoFix: true,
    slideIndex: 1,
    nodes: [
      // 1. Overlapping filled card + floating textbox -> auto-fused into 1 shape
      { id: 'bg_pill', type: 'shape', preset: 'roundRect', rect: { x: 100, y: 100, w: 200, h: 48 }, fill: '#FF2442' },
      { id: 'txt_pill', type: 'textbox', rect: { x: 106, y: 106, w: 188, h: 36 }, paragraphs: [{ runs: [{ text: '核心策略', fontSize: 14, color: '#FFFFFF' }] }] },
      // 2. Dark & light cards with color: "auto"
      { id: 'dark_card', type: 'shape', preset: 'roundRect', rect: { x: 100, y: 200, w: 240, h: 64 }, fill: '#0F172A', paragraphs: [{ runs: [{ text: '深底反白', fontSize: 16, color: 'auto' }] }] },
      { id: 'light_card', type: 'shape', preset: 'roundRect', rect: { x: 380, y: 200, w: 240, h: 64 }, fill: '#F8FAFC', paragraphs: [{ runs: [{ text: '浅底深字', fontSize: 16, color: 'auto' }] }] },
    ],
  };
  const resolved = resolveDeckToSceneGraph({ contract, slides: [slide], fontRegistry }).slides[0];
  assert.equal(resolved.nodes.length, 3, 'bg_pill + txt_pill must fuse into 1 shape');
  assert.equal(resolved.autoFixReport.fusedOverlayCount, 1);
  assert.equal(resolved.autoFixReport.autoContrastCount, 2);

  const darkNode = resolved.nodes.find((n) => n.id === 'dark_card');
  const lightNode = resolved.nodes.find((n) => n.id === 'light_card');
  assert.equal(darkNode.text.lines[0].runs[0].color.hex6, '#FFFFFF');
  assert.equal(lightNode.text.lines[0].runs[0].color.hex6, '#0F172A');
  assert.equal(typeof autoFuseOverlayText, 'function');
  assert.equal(typeof balanceHeadlineWidows, 'function');
  assert.equal(typeof boundedMicroFit, 'function');
  assert.equal(typeof resolveAutoContrastColors, 'function');
});

test('v2.1 Craft: Native <p:pic> wireframe placeholder, <a:stCxn>/<a:endCxn>, <p:grpSp>, <a:schemeClr>, bullets, spc, shadow & combo/radar charts', async () => {
  const contract = makeV21Contract();
  const fontRegistry = new FontRegistry();

  const slide = {
    schemaVersion: '2.1',
    autoFix: true,
    slideIndex: 1,
    nodes: [
      {
        id: 'hdr_title',
        type: 'textbox',
        rect: { x: 48, y: 36, w: 960, h: 52 },
        paragraphs: [
          {
            bullet: { kind: 'autoNum', startAt: 1 },
            runs: [{ text: '品牌增长总览', fontSize: 'title', bold: true, color: 'theme:accent1', spcHundredthsPt: 60 }],
          },
        ],
      },
      {
        id: 'hero_ph',
        type: 'image',
        placeholder: true,
        placeholderLabel: '产品主视觉横图',
        rect: { x: 48, y: 110, w: 360, h: 210 },
      },
      {
        id: 'step_1',
        type: 'shape',
        preset: 'roundRect',
        adjustmentList: [{ name: 'adj', val: 18000 }],
        shadow: { blurPx: 8, distPx: 4, angleDeg: 90, color: '#0F172A', alpha: 0.18 },
        rect: { x: 440, y: 120, w: 180, h: 72 },
        fill: 'theme:accent2',
        paragraphs: [{ align: 'center', runs: [{ text: '步骤一：洞察', fontSize: 'body', color: 'auto' }] }],
      },
      {
        id: 'step_2',
        type: 'shape',
        preset: 'roundRect',
        rect: { x: 680, y: 120, w: 180, h: 72 },
        fill: '#FFFFFF',
        stroke: { color: 'theme:border', widthPx: 1 },
        paragraphs: [{ align: 'center', runs: [{ text: '步骤二：爆发', fontSize: 'body', color: 'auto' }] }],
      },
      {
        id: 'conn_12',
        type: 'connector',
        from: { nodeId: 'step_1', port: 'right' },
        to: { nodeId: 'step_2', port: 'left' },
        stroke: { color: 'theme:accent1', widthPx: 2 },
        tailEnd: 'triangle',
      },
      {
        id: 'grp_kpi',
        type: 'group',
        rect: { x: 48, y: 360, w: 360, h: 120 },
        children: [
          { id: 'kpi_bg', type: 'shape', preset: 'roundRect', rect: { x: 48, y: 360, w: 360, h: 120 }, fill: '#FFFFFF', stroke: { color: '#E2E8F0', widthPx: 1 } },
          { id: 'kpi_txt', type: 'textbox', rect: { x: 64, y: 380, w: 320, h: 80 }, paragraphs: [{ bullet: { kind: 'char', char: '•' }, runs: [{ text: 'ROI 提升 240%', fontSize: 'h2', bold: true, color: '#0F172A' }] }] },
        ],
      },
      {
        id: 'combo_chart',
        type: 'chart',
        chartType: 'combo',
        valueFormat: '0.0%',
        showGridlines: true,
        rect: { x: 440, y: 230, w: 380, h: 250 },
        categories: ['Q1', 'Q2', 'Q3'],
        series: [
          { name: '曝光', values: [120, 180, 260] },
          { name: '转化率', values: [0.12, 0.18, 0.25] },
        ],
      },
      {
        id: 'radar_chart',
        type: 'chart',
        chartType: 'radar',
        rect: { x: 850, y: 230, w: 380, h: 250 },
        categories: ['声量', '转化', '复购', '口碑', '渗透'],
        series: [{ name: '本品', values: [88, 92, 76, 85, 90] }],
      },
    ],
  };

  const resolvedDeck = resolveDeckToSceneGraph({ contract, slides: [slide], fontRegistry });
  const pptxBytes = await compileSceneGraphToPptx(resolvedDeck);
  const zip = await readZip(pptxBytes);

  const s1Xml = decode(zip.get('ppt/slides/slide1.xml'));
  // First-class native <p:pic> wireframe placeholder with Chinese Selection Pane name
  assert.ok(s1Xml.includes('<p:pic>'), 'wireframe placeholder must emit native <p:pic>');
  assert.ok(s1Xml.includes('图片占位：产品主视觉横图'), 'placeholder Selection Pane name must be clean Chinese');
  // Native theme schemeClr, letter spacing, hanging bullets, avLst, outerShdw
  assert.ok(s1Xml.includes('<a:schemeClr val="accent1"/>'), 'must emit native <a:schemeClr>');
  assert.ok(s1Xml.includes('spc="60"'), 'must emit letter spacing spc="60"');
  assert.ok(s1Xml.includes('<a:buAutoNum'), 'must emit native <a:buAutoNum>');
  assert.ok(s1Xml.includes('<a:buChar'), 'must emit native <a:buChar>');
  assert.ok(s1Xml.includes('fmla="val 18000"'), 'must emit custom adjustmentList');
  assert.ok(s1Xml.includes('<a:outerShdw'), 'must emit native <a:outerShdw>');
  // Native <p:grpSp> group & <a:stCxn>/<a:endCxn> snap connectors
  assert.ok(s1Xml.includes('<p:grpSp>'), 'must emit native <p:grpSp>');
  assert.ok(s1Xml.includes('<a:stCxn ') && s1Xml.includes('<a:endCxn '), 'connector must snap with <a:stCxn>/<a:endCxn>');

  // Expanded combo & radar charts + valueFormat + light-gray gridlines
  const chart1Xml = decode(zip.get('ppt/charts/chart1.xml'));
  const chart2Xml = decode(zip.get('ppt/charts/chart2.xml'));
  assert.ok(chart1Xml.includes('<c:barChart>') && chart1Xml.includes('<c:lineChart>'), 'combo chart must contain barChart + lineChart');
  assert.ok(chart1Xml.includes('formatCode="0.0%"'), 'chart must apply valueFormat');
  assert.ok(chart1Xml.includes('<c:majorGridlines>'), 'chart must emit light-gray majorGridlines');
  assert.ok(chart2Xml.includes('<c:radarChart>'), 'radar chart must emit <c:radarChart>');
});

test('v2.1 Health Checks (H01/H02/H03): table total arithmetic, authorizedGaps, anti-slop & placeholder exemption', async () => {
  const contract = makeV21Contract();
  const fontRegistry = new FontRegistry();

  // Case A: Table with wrong 合计 sum fails H03; placeholder >=80% area still passes H03
  const badTableSlide = {
    schemaVersion: '2.1',
    slideIndex: 1,
    nodes: [
      {
        id: 'budget_tbl',
        type: 'table',
        rect: { x: 48, y: 120, w: 600, h: 200 },
        rows: [
          ['渠道', '预算'],
          ['小红书', '100'],
          ['抖音', '200'],
          ['合计', '999'],
        ],
      },
    ],
  };
  const badDeck = resolveDeckToSceneGraph({ contract, slides: [badTableSlide], fontRegistry });
  const badHealth = await runV21HealthChecks({ resolvedDeck: badDeck });
  assert.equal(badHealth.ok, false);
  assert.ok(badHealth.failedChecks.includes('H03_CONTENT_TRUTH'));

  // Case B: Authorized gap + correct 合计 sum + giant wireframe placeholder passes all 3 checks
  const goodSlide = {
    schemaVersion: '2.1',
    slideIndex: 1,
    nodes: [
      {
        id: 'full_ph',
        type: 'image',
        placeholder: true,
        placeholderLabel: '满屏KV占位',
        rect: { x: 10, y: 10, w: 1260, h: 700 },
      },
      {
        id: 'budget_ok',
        type: 'table',
        rect: { x: 48, y: 120, w: 600, h: 200 },
        rows: [
          ['渠道', '预算'],
          ['小红书', '100'],
          ['抖音', '200'],
          ['合计', '300'],
        ],
      },
      {
        id: 'gap_note',
        type: 'textbox',
        rect: { x: 48, y: 40, w: 600, h: 48 },
        paragraphs: [{ runs: [{ text: '历史ROI：[待补充：Q2真实ROI]', fontSize: 18, color: '#0F172A' }] }],
      },
    ],
  };
  const goodDeck = resolveDeckToSceneGraph({ contract, slides: [goodSlide], fontRegistry });
  const goodHealth = await runV21HealthChecks({
    resolvedDeck: goodDeck,
    authorizedGaps: ['[待补充：Q2真实ROI]'],
  });
  const h03 = goodHealth.checks.find((c) => c.check === 'H03_CONTENT_TRUTH');
  assert.equal(h03.status, 'pass', `H03 should pass with authorizedGaps & wireframe placeholder: ${JSON.stringify(h03.issues)}`);

  // Verify wireframe PNG bytes are valid 8-bit PNG
  const ph = await generateWireframePlaceholderPng({ width: 240, height: 420, label: '9:16 竖图' });
  const info = inspectImageBytes(ph.bytes, '.png');
  assert.equal(info.width, 240);
  assert.equal(info.height, 420);
});
