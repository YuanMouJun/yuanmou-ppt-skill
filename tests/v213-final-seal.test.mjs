import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  bindDataToLayout,
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  readZip,
  FontRegistry,
} from '../packages/pptx-core/index.mjs';
import { runCli } from '../packages/pptx-cli/src/cli/deck.mjs';
import { encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';

const DECODER = new TextDecoder('utf-8');
const decode = (u8) => DECODER.decode(u8);

function makeSolidPng(width, height, r, g, b, a = 255) {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return encodePng(width, height, rgba);
}

// ---------------------------------------------------------------------------
// v2.1.3 Bug 1: Layout -> Data style inheritance for chart, table, bullet, icon
// ---------------------------------------------------------------------------
test('v2.1.3 Bug 1: chart/table/bullet/icon Layout -> Data style inheritance', async () => {
  const contract = {
    schemaVersion: '2.1',
    autoFix: true,
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#FF2442', accent2: '#2563EB' },
  };

  const layout = {
    schemaVersion: '2.1',
    slideIndex: 1,
    nodes: [
      // 1) Combo chart template with custom colors, dual-axis & seriesType
      {
        id: 'ch_combo',
        slot: 'slot:chart',
        type: 'chart',
        chartType: 'combo',
        secondaryAxis: true,
        showDataLabels: true,
        valueFormat: '#,##0',
        rect: { x: 48, y: 40, w: 560, h: 280 },
        categories: ['M1', 'M2'],
        series: [
          { name: '模板柱', seriesType: 'bar', color: '#E11D48', values: [100, 200] },
          { name: '模板线', seriesType: 'line', color: '#0EA5E9', values: [1.5, 2.5] },
        ],
      },
      // 2) Table template with custom column ratios & dark navy header + white bold text
      {
        id: 'tbl_main',
        slot: 'slot:table',
        type: 'table',
        columns: ['2fr', '1fr', '1fr'],
        borderColor: '#94A3B8',
        borderWidth: 1.5,
        rect: { x: 640, y: 40, w: 580, h: 220 },
        rows: [
          {
            cells: [
              { fill: '#0F172A', paragraphs: [{ align: 'left', runs: [{ text: '阶段', color: '#FFFFFF', bold: true, fontSize: 13 }] }] },
              { fill: '#0F172A', paragraphs: [{ align: 'center', runs: [{ text: '预算', color: '#FFFFFF', bold: true, fontSize: 13 }] }] },
              { fill: '#0F172A', paragraphs: [{ align: 'center', runs: [{ text: 'KPI', color: '#FFFFFF', bold: true, fontSize: 13 }] }] },
            ],
          },
          {
            cells: [
              { fill: '#F8FAFC', paragraphs: [{ align: 'left', runs: [{ text: '占位', color: '#1E293B', fontSize: 12 }] }] },
              { fill: '#F8FAFC', paragraphs: [{ align: 'center', runs: [{ text: '0', color: '#1E293B', fontSize: 12 }] }] },
              { fill: '#F8FAFC', paragraphs: [{ align: 'center', runs: [{ text: '0', color: '#1E293B', fontSize: 12 }] }] },
            ],
          },
        ],
      },
      // 3) Top-level textbox with native bullet
      {
        id: 'tb_bullets',
        slot: 'slot:bullets',
        type: 'textbox',
        rect: { x: 48, y: 340, w: 420, h: 160 },
        paragraphs: [
          { bullet: { char: '•' }, lineHeight: 1.3, runs: [{ text: '模板要点', fontSize: 14, color: '#334155' }] },
        ],
      },
      // 4) Repeat container with native bullet subSlot
      {
        id: 'rep_bullets',
        slot: 'slot:rep_cards',
        type: 'repeat',
        layout: 'row',
        columns: 2,
        gap: 16,
        rect: { x: 48, y: 520, w: 560, h: 140 },
        itemTemplate: {
          type: 'stack',
          fill: '#F1F5F9',
          children: [
            {
              id: 'pts',
              subSlot: 'points',
              type: 'textbox',
              rect: { x: 0, y: 0, w: 260, h: 100 },
              paragraphs: [{ bullet: { char: '▪' }, runs: [{ text: '占位项', fontSize: 12, color: '#0F172A' }] }],
            },
          ],
        },
        items: [],
      },
      // 5) Top-level icon with slot binding
      {
        id: 'top_icon',
        slot: 'slot:icon',
        type: 'icon',
        name: 'target',
        color: '#E11D48',
        strokeWidth: 2.5,
        rect: { x: 640, y: 340, w: 48, h: 48 },
      },
    ],
  };

  // Pure data binding: zero style/layout keys
  const bound = bindDataToLayout(layout, {
    schemaVersion: '2.1',
    slots: {
      'slot:chart': {
        categories: ['Q1', 'Q2', 'Q3', 'Q4'],
        series: [
          { name: '实际曝光', values: [15000, 22000, 30000, 42000] },
          { name: 'CTR%', values: [3.2, 3.8, 4.4, 5.1] },
        ],
      },
      'slot:table': {
        rows: [
          ['渠道', '投入', '产出'],
          ['小红书', '120万', 'ROI 3.6'],
          ['抖音', '180万', 'ROI 3.1'],
        ],
      },
      'slot:bullets': '第一条核心洞察\n第二条落地动作',
      'slot:rep_cards': {
        items: [
          { points: ['卡片A要点1', '卡片A要点2'] },
          { points: ['卡片B要点1', '卡片B要点2'] },
        ],
      },
      'slot:icon': 'sparkles',
    },
  });

  const resolved = resolveDeckToSceneGraph({ contract, slides: [bound], fontRegistry: new FontRegistry() });
  const nodes = resolved.slides[0].nodes;

  // Verify chart inheritance
  const chNode = nodes.find((n) => n.id === 'ch_combo');
  assert.equal(chNode.chartType, 'combo', 'chart binding must inherit chartType="combo"');
  assert.equal(chNode.secondaryAxis, true, 'chart binding must inherit secondaryAxis=true');
  assert.equal(chNode.showDataLabels, true, 'chart binding must inherit showDataLabels=true');
  assert.equal(chNode.valueFormat, '#,##0', 'chart binding must inherit valueFormat');
  assert.equal(chNode.series[0].seriesType, 'bar', 'series[0] must inherit seriesType="bar"');
  assert.equal(chNode.series[0].color.hex6, '#E11D48', 'series[0] must inherit template color #E11D48');
  assert.equal(chNode.series[1].seriesType, 'line', 'series[1] must inherit seriesType="line"');
  assert.equal(chNode.series[1].color.hex6, '#0EA5E9', 'series[1] must inherit template color #0EA5E9');

  // Verify table inheritance (columns ratio 2:1:1 + dark header #0F172A + white bold text + body #F8FAFC)
  const tblNode = nodes.find((n) => n.id === 'tbl_main');
  assert.ok(Math.abs(tblNode.colWidthsPx[0] / tblNode.colWidthsPx[1] - 2) < 0.05, 'table binding must preserve 2fr:1fr:1fr column ratio');
  const hdrCell0 = tblNode.cells.find((c) => c.row === 0 && c.col === 0);
  const bodyCell2 = tblNode.cells.find((c) => c.row === 2 && c.col === 0);
  assert.equal(hdrCell0.fill.color.hex6, '#0F172A', 'table header must inherit #0F172A fill');
  assert.equal(hdrCell0.text.lines[0].runs[0].color.hex6, '#FFFFFF', 'table header text must inherit #FFFFFF');
  assert.equal(hdrCell0.text.lines[0].runs[0].bold, true, 'table header text must inherit bold=true');
  assert.equal(bodyCell2.fill.color.hex6, '#F8FAFC', 'extra bound body row must inherit template body row fill #F8FAFC');
  assert.equal(bodyCell2.text.lines[0].runs[0].color.hex6, '#1E293B', 'extra bound body row must inherit text color #1E293B');

  // Verify native bullet inheritance in both top-level textbox and repeat
  const bulletNode = nodes.find((n) => n.id === 'tb_bullets');
  assert.deepEqual(bulletNode.text.sourceParagraphs[0].bullet, { char: '•' }, 'top-level slotBinding must preserve bullet');
  assert.deepEqual(bulletNode.text.sourceParagraphs[1].bullet, { char: '•' }, 'multi-line slotBinding must preserve bullet on all lines');
  const repBulletNode = nodes.find((n) => n.id === 'rep_bullets__item_0__pts');
  assert.deepEqual(repBulletNode.text.sourceParagraphs[0].bullet, { char: '▪' }, 'repeat item must preserve bullet');

  // Verify top-level icon slot binding preserves color & strokeWidth while switching iconName
  const iconNode = nodes.find((n) => n.id === 'top_icon');
  assert.equal(iconNode.iconName, 'sparkles', 'top-level icon must switch to bound iconName "sparkles"');
  assert.equal(iconNode.stroke.color.hex6, '#E11D48', 'top-level icon must preserve template color');
  assert.equal(iconNode.stroke.widthPx, 2.5, 'top-level icon must preserve template strokeWidth');

  // Verify OOXML output contains combo dual-axis + buChar bullets
  const pptxBytes = await compileSceneGraphToPptx(resolved);
  const zip = await readZip(pptxBytes);
  const slideXml = decode(zip.get('ppt/slides/slide1.xml'));
  const chartXml = decode(zip.get('ppt/charts/chart1.xml'));
  assert.ok(slideXml.includes('<a:buChar char="•"/>'), 'OOXML must emit top-level native bullet');
  assert.ok(slideXml.includes('<a:buChar char="▪"/>'), 'OOXML must emit repeat native bullet');
  assert.ok(chartXml.includes('<c:barChart>') && chartXml.includes('<c:lineChart>'), 'OOXML combo chart must remain bar+line');
  assert.ok(chartXml.includes('<c:axPos val="r"/>'), 'OOXML combo chart must retain secondary right axis');
});

// ---------------------------------------------------------------------------
// v2.1.3 Bug 2: repeat real images, string-shorthand images, dual-base path,
//               and hard throw IMAGE_ASSET_NOT_FOUND on missing explicit src
// ---------------------------------------------------------------------------
test('v2.1.3 Bug 2: repeat real images & string-shorthand never downgrade to placeholder; bad path throws IMAGE_ASSET_NOT_FOUND', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v213-img-'));
  try {
    const workDir = path.join(tmp, 'work');
    const assetsDir = path.join(tmp, 'assets');
    const s1Dir = path.join(workDir, 'slides', 'p01');
    mkdirSync(assetsDir, { recursive: true });
    mkdirSync(s1Dir, { recursive: true });

    writeFileSync(path.join(assetsDir, 'hero.png'), makeSolidPng(320, 180, 37, 99, 235));
    writeFileSync(path.join(assetsDir, 'card1.png'), makeSolidPng(200, 200, 225, 29, 72));
    writeFileSync(path.join(assetsDir, 'card2.png'), makeSolidPng(200, 200, 16, 185, 129));

    const contractPath = path.join(workDir, 'deck_contract.json');
    writeFileSync(contractPath, JSON.stringify({
      schemaVersion: '2.1',
      canvas: { widthPx: 1280, heightPx: 720 },
      safeArea: { top: 40, right: 48, bottom: 36, left: 48 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB' },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
    }, null, 2));

    const layoutPath = path.join(s1Dir, 'layout.json');
    writeFileSync(layoutPath, JSON.stringify({
      schemaVersion: '2.1',
      slideIndex: 1,
      pageId: 'p01',
      nodes: [
        // String-shorthand hero image slot
        { id: 'hero_img', slot: 'slot:hero', type: 'image', rect: { x: 48, y: 40, w: 480, h: 270 } },
        // Repeat container with embedded image subSlot
        {
          id: 'rep_imgs',
          slot: 'slot:cards',
          type: 'repeat',
          layout: 'row',
          columns: 2,
          gap: 16,
          rect: { x: 48, y: 340, w: 600, h: 220 },
          itemTemplate: {
            type: 'stack',
            fill: '#F8FAFC',
            padding: 8,
            gap: 8,
            children: [
              { id: 'pic', subSlot: 'photo', type: 'image', height: 150 },
              { id: 'cap', subSlot: 'title', type: 'textbox', height: 36, paragraphs: [{ runs: [{ text: '标题', fontSize: 14 }] }] },
            ],
          },
          items: [],
        },
        // Explicit empty placeholder remains a placeholder
        { id: 'empty_ph', type: 'image', placeholder: true, placeholderLabel: '待补产品图', rect: { x: 680, y: 40, w: 300, h: 200 } },
      ],
    }, null, 2));

    const dataPath = path.join(s1Dir, 'data.json');
    writeFileSync(dataPath, JSON.stringify({
      schemaVersion: '2.1',
      slots: {
        'slot:hero': '../assets/hero.png',
        'slot:cards': {
          items: [
            { photo: '../assets/card1.png', title: '案例一' },
            { photo: '../assets/card2.png', title: '案例二' },
          ],
        },
      },
    }, null, 2));

    const res = await runCli([
      'build-slide',
      '--contract', contractPath,
      '--layout', layoutPath,
      '--data', dataPath,
      '--page', 'p01',
    ]);
    assert.equal(res.ok, true);
    // Only empty_ph should be a placeholder; hero + 2 repeat photos must be real embedded images!
    assert.equal(res.imagePlaceholdersGuide.length, 1, 'real hero & repeat images must NOT downgrade to placeholders');
    assert.equal(res.imagePlaceholdersGuide[0].nodeId, 'empty_ph');

    // Missing explicit image path MUST throw IMAGE_ASSET_NOT_FOUND
    const badDataPath = path.join(s1Dir, 'data_bad.json');
    writeFileSync(badDataPath, JSON.stringify({
      schemaVersion: '2.1',
      slots: {
        'slot:hero': '../assets/does_not_exist.png',
        'slot:cards': {
          items: [
            { photo: '../assets/card1.png', title: '案例一' },
          ],
        },
      },
    }, null, 2));

    await assert.rejects(
      () => runCli(['build-slide', '--contract', contractPath, '--layout', layoutPath, '--data', badDataPath, '--page', 'p01']),
      /IMAGE_ASSET_NOT_FOUND/,
      'explicit missing image path must throw IMAGE_ASSET_NOT_FOUND instead of silent placeholder downgrade',
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v2.1.3 Bug 3: Unconditional Strategy B headline widow <a:br/> assertion
// ---------------------------------------------------------------------------
test('v2.1.3 Bug 3: Strategy B headline widow unconditionally triggers rebalance and emits <a:br/>', async () => {
  const contract = {
    schemaVersion: '2.1',
    autoFix: true,
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#0F172A' },
  };
  const slide = {
    schemaVersion: '2.1',
    slideIndex: 1,
    nodes: [{
      id: 'h_widow',
      type: 'textbox',
      rect: { x: 48, y: 40, w: 480, h: 96 },
      paragraphs: [{ runs: [{ text: '全域营销增长策略核心落地页', fontSize: 28, bold: true }] }],
    }],
  };

  const resolved = resolveDeckToSceneGraph({ contract, slides: [slide], fontRegistry: new FontRegistry() });
  const node = resolved.slides[0].nodes.find((n) => n.id === 'h_widow');
  assert.equal(node._autoBalancedWidow, 'rebalance', 'must trigger Strategy B rebalance');
  assert.equal(node.text.lines.length, 2);
  const lastLineText = node.text.lines[1].runs.map((r) => r.text).join('').trim();
  assert.ok(lastLineText.length >= 2, `last line must no longer be 1-char widow, got "${lastLineText}"`);

  const pptxBytes = await compileSceneGraphToPptx(resolved);
  const zip = await readZip(pptxBytes);
  const slideXml = decode(zip.get('ppt/slides/slide1.xml'));
  assert.match(slideXml, /<a:br[\s/>]/, 'slide1.xml must contain native <a:br> for Strategy B widow rebalance');
});
