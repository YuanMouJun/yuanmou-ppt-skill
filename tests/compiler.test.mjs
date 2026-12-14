import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateDeckContract,
  validatePagesPlan,
  validateSlideIR,
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  renderDeckToSvgs,
  runAll11HardGates,
  inspectPptxTemplate,
  applyInPlaceTextSurgery,
  verifyRecolorOnlyC14N,
  readZip,
  utf8Decode,
} from '../packages/pptx-core/index.mjs';

const SAMPLE_CONTRACT = {
  schemaVersion: '2.0',
  deckId: 'test-v2-deck',
  language: 'zh-CN',
  canvas: { widthPx: 1280, heightPx: 720 },
  palette: {
    bg: '#FFFFFF',
    surface: '#F8FAFC',
    textPrimary: '#0F172A',
    textMuted: '#475569',
    accent1: '#2563EB',
    accent2: '#0EA5E9',
    border: '#CBD5E1',
  },
  fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
  safeArea: { top: 48, right: 56, bottom: 48, left: 56 },
};

const SAMPLE_SLIDE = {
  schemaVersion: '2.0',
  phase: 'phase2',
  slideIndex: 1,
  mode: 'compose',
  background: '#FFFFFF',
  speakerNotes: 'Speaker notes for slide 1: 2026 Q4 growth drivers.',
  nodes: [
    {
      id: 'header_title',
      slot: 'slot:title',
      type: 'textbox',
      rect: { x: 56, y: 40, w: 960, h: 64 },
      paragraphs: [
        {
          align: 'left',
          runs: [{ text: '2026 品牌增长战略全景规划', fontSize: 28, bold: true, color: '#0F172A' }],
        },
      ],
    },
    {
      id: 'kpi_row',
      type: 'flex',
      direction: 'row',
      gap: 20,
      rect: { x: 56, y: 128, w: 1168, h: 140 },
      children: [
        {
          id: 'kpi_1',
          slot: 'slot:kpi_1',
          type: 'shape',
          preset: 'roundRect',
          radius: 12,
          fill: { type: 'linear', angle: 135, stops: [{ pos: 0, color: '#2563EB' }, { pos: 1, color: '#0EA5E9', alpha: 0.85 }] },
          paragraphs: [
            { align: 'center', runs: [{ text: 'GMV 增长 +42%', fontSize: 20, bold: true, color: '#FFFFFF' }] },
          ],
        },
        {
          id: 'kpi_2',
          slot: 'slot:kpi_2',
          type: 'shape',
          trapezoid: { topInsetPx: 18, cornerRadiusPx: 8 },
          fill: '#0F172A',
          paragraphs: [
            { align: 'center', runs: [{ text: '复购率 68.5%', fontSize: 20, bold: true, color: '#FFFFFF' }] },
          ],
        },
      ],
    },
    {
      id: 'data_table',
      type: 'table',
      rect: { x: 56, y: 296, w: 560, h: 340 },
      columns: ['1.5fr', '1fr', '1fr'],
      borderColor: '#CBD5E1',
      rows: [
        {
          height: 48,
          cells: [
            { fill: '#1E293B', paragraphs: [{ runs: [{ text: '渠道', bold: true, color: '#FFFFFF', fontSize: 13 }] }] },
            { fill: '#1E293B', paragraphs: [{ runs: [{ text: 'Q3 占比', bold: true, color: '#FFFFFF', fontSize: 13 }] }] },
            { fill: '#1E293B', paragraphs: [{ runs: [{ text: 'Q4 目标', bold: true, color: '#FFFFFF', fontSize: 13 }] }] },
          ],
        },
        {
          height: 44,
          cells: [
            { fill: '#F8FAFC', paragraphs: [{ runs: [{ text: '抖音自播', color: '#0F172A', fontSize: 13 }] }] },
            { fill: '#F8FAFC', paragraphs: [{ runs: [{ text: '38%', color: '#0F172A', fontSize: 13 }] }] },
            { fill: '#F8FAFC', paragraphs: [{ runs: [{ text: '46%', bold: true, color: '#2563EB', fontSize: 13 }] }] },
          ],
        },
      ],
    },
    {
      id: 'revenue_chart',
      type: 'chart',
      rect: { x: 644, y: 296, w: 580, h: 340 },
      chartType: 'bar',
      categories: ['Q1', 'Q2', 'Q3', 'Q4'],
      series: [
        { name: '实际营收', values: [120, 158, 195, 240], color: '#2563EB' },
        { name: '预算目标', values: [110, 145, 180, 220], color: '#0EA5E9' },
      ],
      showLegend: true,
      showDataLabels: true,
    },
  ],
};

test('Deck IR v2 validator enforces topology hard blocks and bans JS escape hatches', () => {
  assert.equal(validateDeckContract(SAMPLE_CONTRACT).ok, true);
  assert.equal(validateSlideIR(SAMPLE_SLIDE).ok, true);

  const badPlan = {
    schemaVersion: '2.0',
    copyPolicy: 'distill',
    pages: [
      {
        slideIndex: 1,
        title: 'Too Many Cards',
        pageRole: 'content',
        archetype: 'grid',
        diagramFamily: 'matrix',
        topology: { nodeCount: 9, weightMode: 'balanced', verticalLayers: 1, maxNestingDepth: 4, usesTable: false },
      },
    ],
  };
  const planRes = validatePagesPlan(badPlan);
  assert.equal(planRes.ok, false);
  assert.ok(planRes.errors.length >= 3, `Expected 3 topology hard blocks, got ${planRes.errors.length}`);

  const jsEscapeSlide = {
    ...SAMPLE_SLIDE,
    nodes: [{ id: 'evil', type: 'shape', script: 'alert(1)' }],
  };
  const slideRes = validateSlideIR(jsEscapeSlide);
  assert.equal(slideRes.ok, false);
  assert.match(slideRes.errors[0], /FORBIDDEN JS escape-hatch/);
});

test('End-to-end two-stage compiler: Deck IR -> SceneGraph -> .pptx & SVG -> 11 Hard Gates -> AST Surgery', async () => {
  const sceneGraph = resolveDeckToSceneGraph({
    contract: SAMPLE_CONTRACT,
    slides: [SAMPLE_SLIDE],
  });
  assert.equal(sceneGraph.slides.length, 1);
  assert.equal(sceneGraph.slides[0].nodes.length, 5);

  // Backend B: Isomorphic SVG (<400 lines) with Tier-2 watermark
  const svgs = renderDeckToSvgs(sceneGraph, { tier2Watermark: true });
  assert.equal(svgs.length, 1);
  assert.match(svgs[0], /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svgs[0], /\[Tier-2 APPROXIMATE-PREVIEW\]/);

  // Backend A: ECMA-376 AST -> .pptx Uint8Array (with embedded real .xlsx chart)
  const pptxBytes = await compileSceneGraphToPptx(sceneGraph);
  assert.ok(pptxBytes instanceof Uint8Array);
  assert.ok(pptxBytes.byteLength > 2000);

  const zipFiles = await readZip(pptxBytes);
  assert.ok(zipFiles.has('ppt/slides/slide1.xml'));
  assert.ok(zipFiles.has('ppt/charts/chart1.xml'));
  assert.ok(zipFiles.has('ppt/embeddings/chart1.xlsx'));
  assert.ok(zipFiles.has('ppt/notesSlides/notesSlide1.xml'));

  // All 11 deterministic hard gates must pass!
  const qa = await runAll11HardGates({ resolvedDeck: sceneGraph, pptxBytes });
  assert.equal(qa.ok, true, `Failed gates: ${JSON.stringify(qa.gates.filter((g) => g.status !== 'pass'), null, 2)}`);
  assert.equal(qa.totalGates, 11);
  assert.equal(qa.passedCount, 11);

  // Pure AST template inspection + Path A in-place text surgery
  const inspected = await inspectPptxTemplate(pptxBytes);
  assert.equal(inspected.slideCount, 1);
  assert.ok(inspected.textAnchors === undefined && inspected.slides[0].textAnchors.length >= 2);

  const titleAnchor = inspected.slides[0].textAnchors.find((a) => a.text.includes('品牌增长战略'));
  assert.ok(titleAnchor, 'Expected to locate title anchor via AST');

  const edited = await applyInPlaceTextSurgery(pptxBytes, [
    { slideIndex: 1, targetId: titleAnchor.id, paragraphs: ['2026 Brand Growth Strategy'] },
  ]);
  assert.equal(edited.patchedCount, 1);

  const afterInspect = await inspectPptxTemplate(edited.pptxBytes);
  assert.ok(afterInspect.slides[0].textAnchors.some((a) => a.text === '2026 Brand Growth Strategy'));

  // Recolor-only C14N lock check
  const slideXml = utf8Decode(zipFiles.get('ppt/slides/slide1.xml'));
  const recoloredXml = slideXml.replace(/2563EB/g, 'DC2626');
  assert.equal(verifyRecolorOnlyC14N(slideXml, recoloredXml), true);
});
