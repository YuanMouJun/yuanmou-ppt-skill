import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import {
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  renderSlideToSvg,
  readZip,
  utf8Decode,
} from '../packages/pptx-core/index.mjs';
import {
  parseCairoSvgToSlideIr,
  normalizePdfSlideIrToSkeleton,
} from '../packages/pptx-cli/src/pdf/vector-extractor.mjs';
import {
  hasValidPdfIntegrity,
  runExtractPptxLayout,
} from '../packages/pptx-cli/src/m3-capsule/extract-pptx.mjs';
import {
  runLockLayout,
  runPackCapsules,
  extractLayoutSlotMetadata,
} from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runPackMountedPptx } from '../packages/pptx-cli/src/m3-capsule/mounted.mjs';
import {
  runPlanWorkers,
  buildContentOnlyBrief,
} from '../packages/pptx-cli/src/m3-capsule/workers.mjs';
import {
  encodePng,
  decodePng,
  encodeCompressedBoardThumbnailsSync,
} from '../packages/pptx-cli/src/vision/compare.mjs';
import { buildSelectionBoardHtml, runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import { writeAssetsSummaryMarkdown } from '../packages/pptx-cli/src/shared/assets-summary.mjs';
import { checkEnvironment } from '../packages/pptx-cli/src/render/pipeline.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function makeSolidPng(w, h, r, g, b) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return encodePng(w, h, rgba);
}

test('ADR-060 #1: pptx-core native OOXML & SVG chart compiler (brand sliceColors, compact doughnut legend suppression, explicit 6x dLbl flags, single-series bar legend off)', async () => {
  const contract = {
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: {
      bg: '#FFFFFF',
      surface: '#F8FAFC',
      textPrimary: '#1A1F36',
      textMuted: '#64748B',
      accent1: '#B8860B',
      accent2: '#233B6E',
      border: '#E2E8F0',
    },
    fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
  };

  const scene = resolveDeckToSceneGraph({
    contract,
    slides: [
      {
        slideIndex: 1,
        pageId: 'p01_charts',
        background: '#FFFFFF',
        nodes: [
          {
            id: 'compact_donut',
            type: 'chart',
            chartType: 'doughnut',
            rect: { x: 40, y: 80, w: 200, h: 140 },
            categories: ['种草', '投流', '口碑'],
            series: [{ name: '预算分配', values: [50, 30, 20] }],
          },
          {
            id: 'wide_pie',
            type: 'chart',
            chartType: 'pie',
            legendPos: 'r',
            rect: { x: 280, y: 80, w: 420, h: 280 },
            categories: ['抖音', '小红书', '微信', '线下'],
            series: [{ name: '渠道占比', values: [40, 35, 15, 10] }],
          },
          {
            id: 'bar_single',
            type: 'chart',
            chartType: 'horizontalBar',
            rect: { x: 40, y: 380, w: 500, h: 240 },
            categories: ['核心人群', '潜力人群', '泛兴趣人群'],
            series: [{ name: '占比', values: [45, 35, 20] }],
          },
          {
            id: 'bar_multi',
            type: 'chart',
            chartType: 'bar',
            rect: { x: 580, y: 380, w: 560, h: 240 },
            categories: ['Q1', 'Q2', 'Q3'],
            series: [
              { name: '曝光', values: [120, 180, 240] },
              { name: '互动', values: [30, 48, 72] },
            ],
          },
        ],
      },
    ],
  });

  const nodes = scene.slides[0].nodes;
  const donutNode = nodes.find((n) => n.id === 'compact_donut');
  const pieNode = nodes.find((n) => n.id === 'wide_pie');
  const barSingle = nodes.find((n) => n.id === 'bar_single');
  const barMulti = nodes.find((n) => n.id === 'bar_multi');

  // Compact doughnut auto-suppresses legend & switches on showCatName + showPercent
  assert.equal(donutNode.showLegend, false);
  assert.equal(donutNode.showCatName, true);
  assert.equal(donutNode.showPercent, true);
  assert.equal(donutNode.showVal, false);
  assert.equal(donutNode.holeSize, 55);
  assert.equal(donutNode.sliceColors.length, 3);
  for (const sc of donutNode.sliceColors) {
    assert.match(sc.hex6, /^#?[0-9A-F]{6}$/i, 'derived sliceColors MUST carry valid 6-char hex6 (not default near-black)');
    assert.notEqual(sc.hex6.replace(/^#/, '').toUpperCase(), '0F172A');
  }
  assert.equal(new Set(donutNode.sliceColors.map((s) => s.hex6)).size, 3, 'all 3 slices must have distinct brand-derived colors');

  // Larger pie keeps legend on right; single-series bar hides legend; multi-series bar keeps legend
  assert.equal(pieNode.showLegend, true);
  assert.equal(pieNode.legendPos, 'r');
  assert.equal(barSingle.showLegend, false);
  assert.equal(barMulti.showLegend, true);

  // Verify emitted OOXML chart parts
  const pptxBytes = await compileSceneGraphToPptx(scene);
  const zip = await readZip(pptxBytes);
  const chart1Xml = utf8Decode(zip.get('ppt/charts/chart1.xml'));
  const chart2Xml = utf8Decode(zip.get('ppt/charts/chart2.xml'));
  const chart3Xml = utf8Decode(zip.get('ppt/charts/chart3.xml'));
  const chart4Xml = utf8Decode(zip.get('ppt/charts/chart4.xml'));

  // chart1: compact doughnut — per-slice <c:dPt>, NO <c:ser><c:spPr>, NO <c:legend>, explicit 6 show* inside per-point <c:dLbl>
  assert.ok(chart1Xml.includes('<c:doughnutChart>'));
  assert.ok(chart1Xml.includes('<c:holeSize val="55"/>'));
  assert.equal((chart1Xml.match(/<c:dPt>/g) || []).length, 3, 'doughnut must emit 3 per-slice <c:dPt> entries');
  assert.ok(!/<c:ser>[\s\S]*?<c:tx>[\s\S]*?<\/c:tx>\s*<c:spPr>/.test(chart1Xml), 'pie/doughnut must NOT emit series-level <c:spPr> that overrides <c:dPt>');
  assert.ok(!chart1Xml.includes('<c:legend>'), 'compact doughnut must suppress <c:legend>');
  assert.ok(/<c:dLbl><c:idx val="\d+"\/>/.test(chart1Xml), 'dark slices (navy accent2) must emit per-slice contrast <c:dLbl>');
  assert.ok(chart1Xml.includes('<c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="1"/><c:showSerName val="0"/><c:showPercent val="1"/><c:showBubbleSize val="0"/>'), 'per-slice <c:dLbl> must explicitly repeat all 6 show* flags for LibreOffice');

  // chart2: larger pie with right legend — emits <c:legendPos val="r"/>, <c:manualLayout>, and <c:txPr>
  assert.ok(chart2Xml.includes('<c:pieChart>'));
  assert.ok(chart2Xml.includes('<c:legendPos val="r"/>'));
  assert.ok(chart2Xml.includes('<c:manualLayout>'), 'legend-enabled pie must emit explicit plotArea <c:manualLayout> floor');
  assert.ok(chart2Xml.includes('<c:txPr>'), 'chart must emit explicit <c:txPr> font sizing');

  // chart3 & chart4: single-series vs multi-series legend defaults
  assert.ok(!chart3Xml.includes('<c:legend>'), 'single-series horizontalBar must omit <c:legend>');
  assert.ok(chart4Xml.includes('<c:legend>'), 'multi-series bar must keep <c:legend>');

  // SVG backend also renders sliceColors & doughnut hole cleanly
  const svg = renderSlideToSvg(scene.slides[0], { canvas: scene.canvas });
  const c0 = donutNode.sliceColors[0].hex6.startsWith('#') ? donutNode.sliceColors[0].hex6 : `#${donutNode.sliceColors[0].hex6}`;
  const c1 = donutNode.sliceColors[1].hex6.startsWith('#') ? donutNode.sliceColors[1].hex6 : `#${donutNode.sliceColors[1].hex6}`;
  assert.ok(svg.includes(c0));
  assert.ok(svg.includes(c1));
});

test('ADR-060 #2: vector-extractor schema fixes, Stage 3A normalizer, Guardrails A/B, PDF integrity probe & live PDF extraction', async () => {
  const tmpDir = path.join(os.tmpdir(), `ym_r24_pdf_${Date.now()}_${process.pid}`);
  mkdirSync(tmpDir, { recursive: true });
  try {
    // 2a) hasValidPdfIntegrity accepts valid %PDF-...%%EOF and rejects HTML / truncated files
    const goodPdf = path.join(tmpDir, 'good.pdf');
    const truncPdf = path.join(tmpDir, 'trunc.pdf');
    const htmlErr = path.join(tmpDir, 'err.pdf');
    writeFileSync(goodPdf, '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n' + '0'.repeat(128) + '\n%%EOF\n', 'latin1');
    writeFileSync(truncPdf, '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n' + '0'.repeat(128), 'latin1');
    writeFileSync(htmlErr, '<!doctype html><html><body>502 Bad Gateway</body></html>', 'utf8');
    assert.equal(hasValidPdfIntegrity(goodPdf), true);
    assert.equal(hasValidPdfIntegrity(truncPdf), false);
    assert.equal(hasValidPdfIntegrity(htmlErr), false);

    // 2b) parseCairoSvgToSlideIr emits resolve.mjs-compliant fill/stroke schemas (solid alpha, stroke alpha, linear gradient)
    const sampleSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 960 540">
<defs>
  <linearGradient id="lg1" x1="0" y1="0" x2="100" y2="0">
    <stop offset="0" stop-color="rgb(80%, 10%, 20%)" stop-opacity="1"/>
    <stop offset="1" stop-color="rgb(95%, 60%, 15%)" stop-opacity="0.85"/>
  </linearGradient>
</defs>
<path fill="rgb(100%, 100%, 100%)" stroke="none" d="M 0 0 L 960 0 L 960 540 L 0 540 Z"/>
<path fill="rgb(10%, 20%, 60%)" fill-opacity="0.5" stroke="rgb(80%, 20%, 20%)" stroke-opacity="0.7" stroke-width="2" d="M 40 120 L 320 120 L 320 300 L 40 300 Z"/>
<path fill="url(#lg1)" stroke="none" d="M 360 120 L 680 120 L 680 300 L 360 300 Z"/>
<path fill="rgb(10%, 10%, 10%)" stroke="none" d="M 10 10 L 14 10 L 12 14 Z"/>
</svg>`;
    const parsed = parseCairoSvgToSlideIr(sampleSvg, {
      slideIndex: 1,
      pageId: 'p01_vec',
      textPage: {
        width: 960,
        height: 540,
        blocks: [
          { xMin: 40, yMin: 24, xMax: 520, yMax: 64, lines: [{ xMin: 40, yMin: 24, xMax: 520, yMax: 64, text: '品牌种草年度策略全景' }] },
          { xMin: 56, yMin: 140, xMax: 300, yMax: 210, lines: [{ xMin: 56, yMin: 140, xMax: 300, yMax: 210, text: '核心目标人群分层洞察与内容触点布局' }] },
        ],
      },
    });
    const solidAlphaShape = parsed.slideIr.nodes.find((n) => n.type === 'shape' && typeof n.fill === 'object' && n.fill.type === 'solid');
    const gradShape = parsed.slideIr.nodes.find((n) => n.type === 'shape' && typeof n.fill === 'object' && n.fill.type === 'linear');
    assert.ok(solidAlphaShape, 'fill-opacity < 1 must emit { type: "solid", color, alpha }');
    assert.equal(solidAlphaShape.fill.alpha, 0.5);
    assert.equal(solidAlphaShape.stroke.alpha, 0.7);
    assert.ok(gradShape, 'linearGradient must emit { type: "linear", angle, stops }');
    assert.equal(typeof gradShape.fill.angle, 'number');
    assert.equal(gradShape.fill.stops.length, 2);

    // 2c) normalizePdfSlideIrToSkeleton: strips legacy copy, drops micro-path (<8x8), grades backdrops & photo slots, drops >12 tiny rasters
    const bgFile = path.join(tmpDir, 'bg.png');
    const midFile = path.join(tmpDir, 'mid.png');
    const tinyFile = path.join(tmpDir, 'tiny.png');
    writeFileSync(bgFile, makeSolidPng(32, 18, 240, 240, 245));
    writeFileSync(midFile, makeSolidPng(24, 18, 120, 160, 200));
    writeFileSync(tinyFile, makeSolidPng(8, 8, 90, 90, 90));

    const synthConverted = {
      slideIr: {
        ...parsed.slideIr,
        nodes: [
          ...parsed.slideIr.nodes,
          { id: 'bg1', type: 'image', src: 'assets/bg.png', rect: { x: 0, y: 0, w: 1280, h: 720 } },
          { id: 'mid1', type: 'image', src: 'assets/mid.png', rect: { x: 740, y: 140, w: 440, h: 320 } },
          ...Array.from({ length: 30 }, (_, i) => ({
            id: `tiny_${i}`,
            type: 'image',
            src: 'assets/tiny.png',
            rect: { x: 40 + i * 24, y: 600, w: 20, h: 20 },
          })),
        ],
      },
      extractedAssets: [
        { relSrc: 'assets/bg.png', fileName: 'bg.png', absPath: bgFile },
        { relSrc: 'assets/mid.png', fileName: 'mid.png', absPath: midFile },
        { relSrc: 'assets/tiny.png', fileName: 'tiny.png', absPath: tinyFile },
      ],
    };

    const norm = normalizePdfSlideIrToSkeleton(synthConverted, {
      pageId: 'p01_vec',
      pageType: 'content',
      selectedTemplateId: 'CP_TEST_PDF_01',
      recolorAccent: true,
      targetPalette: { accent1: '#B8860B' },
    });
    assert.equal(norm.ok, true);
    assert.equal(norm.report.droppedMicroPaths >= 1, true, 'must drop <8x8 micro path');
    assert.equal(norm.report.backdrops.length, 1, 'must keep at most 1 full-bleed backdrop');
    assert.equal(norm.report.imageSlotCount, 1, 'mid-size image must become placeholder photo slot');
    const photoSlot = norm.layout.nodes.find((n) => n.slot === 'img_1');
    assert.equal(photoSlot.placeholder, true);
    assert.ok(norm.report.warnings.some((w) => w.includes('SKIPPED_EXCESS_TINY_RASTERS')), 'must drop >28 tiny rasters');
    const textSlots = norm.layout.nodes.filter((n) => n.type === 'textbox');
    assert.equal(textSlots.length, 2);
    for (const ts of textSlots) {
      assert.equal(ts.paragraphs[0].runs[0].text, '', 'all legacy PDF business text must be stripped to empty runs');
      assert.ok(ts.slot, 'every textbox must have a slot name');
    }

    // Verify normalized skeleton passes lock-layout with ZERO UNSLOTTED_BUSINESS_COPY!
    const deckPath = path.join(tmpDir, 'deck.json');
    const slideDir = path.join(tmpDir, 'slides', 'p01_vec');
    mkdirSync(path.join(slideDir, 'extracted_media'), { recursive: true });
    writeFileSync(path.join(slideDir, 'extracted_media', 'backdrop_01.png'), readFileSync(bgFile));
    writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#B8860B', accent2: '#233B6E', border: '#E2E8F0' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    }), 'utf8');
    const layoutPath = path.join(slideDir, 'layout.json');
    norm.layout.nodes.forEach((n) => {
      if (n.isBackdrop && n.src) n.src = path.join(slideDir, 'extracted_media', 'backdrop_01.png');
    });
    writeFileSync(layoutPath, JSON.stringify(norm.layout, null, 2), 'utf8');
    const locked = await runLockLayout({ contractPath: deckPath, layoutPath, pageId: 'p01_vec' });
    assert.equal(locked.ok, true, 'normalized PDF skeleton must pass lock-layout cleanly');

    // 2d) Guardrail A: page-number-only scanned PDF trips PDF_RASTER_OR_OUTLINED
    const scannedTrip = normalizePdfSlideIrToSkeleton({
      slideIr: {
        schemaVersion: '2.3',
        background: '#FFFFFF',
        nodes: [
          { id: 'bg', type: 'image', src: 'assets/bg.png', rect: { x: 0, y: 0, w: 1280, h: 720 } },
          { id: 'pg', type: 'textbox', rect: { x: 1200, y: 680, w: 40, h: 24 }, paragraphs: [{ runs: [{ text: '12', fontSize: 10, color: '#64748B' }] }] },
        ],
      },
      extractedAssets: [{ relSrc: 'assets/bg.png', fileName: 'bg.png', absPath: bgFile }],
    }, { pageId: 'p02_scan' });
    assert.equal(scannedTrip.ok, false);
    assert.equal(scannedTrip.reason, 'PDF_RASTER_OR_OUTLINED');

    // 2e) Guardrail A: bigSvgPaths > 400 trips PDF_RASTER_OR_OUTLINED
    const overFragTrip = normalizePdfSlideIrToSkeleton({
      slideIr: {
        schemaVersion: '2.3',
        background: '#FFFFFF',
        nodes: [
          { id: 't1', type: 'textbox', rect: { x: 40, y: 40, w: 500, h: 50 }, paragraphs: [{ runs: [{ text: '矢量复杂度熔断测试标题文本', fontSize: 24, color: '#0F172A' }] }] },
          ...Array.from({ length: 405 }, (_, i) => ({
            id: `p_${i}`,
            type: 'svgPath',
            svgPath: 'M 0 0 L 20 0 L 10 20 Z',
            rect: { x: (i % 40) * 25, y: 120 + Math.floor(i / 40) * 25, w: 20, h: 20 },
            fill: '#334155',
          })),
        ],
      },
      assets: [],
    }, { pageId: 'p03_frag' });
    assert.equal(overFragTrip.ok, false);
    assert.equal(overFragTrip.reason, 'PDF_RASTER_OR_OUTLINED');

    // 2f) Live end-to-end PPTX -> soffice PDF -> runExtractPptxLayout(.pdf) -> lock-layout (when Poppler + LO available)
    const env = checkEnvironment();
    if (env.tools.pdftocairo && env.tools.soffice) {
      const liveScene = resolveDeckToSceneGraph({
        contract: { schemaVersion: '2.3', canvas: { widthPx: 1280, heightPx: 720 }, fonts: { latin: ['Arial'], ea: ['PingFang SC'] } },
        slides: [{
          slideIndex: 1,
          background: '#F8FAFC',
          nodes: [
            { id: 'card1', type: 'shape', preset: 'roundRect', radius: 12, rect: { x: 60, y: 140, w: 360, h: 220 }, fill: '#2563EB', stroke: { color: '#1E40AF', width: 2 } },
            { id: 'card2', type: 'shape', preset: 'roundRect', radius: 12, rect: { x: 460, y: 140, w: 360, h: 220 }, fill: '#0EA5E9' },
            { id: 't_head', type: 'textbox', rect: { x: 60, y: 44, w: 760, h: 56 }, paragraphs: [{ runs: [{ text: '统一PDF模板骨架直抽端到端测试', fontSize: 28, bold: true, color: '#0F172A' }] }] },
            { id: 't_body', type: 'textbox', rect: { x: 84, y: 180, w: 310, h: 120 }, paragraphs: [{ runs: [{ text: '核心策略要点与视觉卡片坐标精确提取', fontSize: 16, color: '#FFFFFF' }] }] },
          ],
        }],
      });
      const livePptx = path.join(tmpDir, 'live_src.pptx');
      writeFileSync(livePptx, await compileSceneGraphToPptx(liveScene));
      const loProf = path.join(tmpDir, 'lo_prof');
      execFileSync(env.tools.soffice, [
        '--headless', '--norestore',
        `-env:UserInstallation=file://${loProf}`,
        '--convert-to', 'pdf', '--outdir', tmpDir, livePptx,
      ], { stdio: 'pipe', timeout: 60_000 });
      const livePdf = path.join(tmpDir, 'live_src.pdf');
      assert.equal(existsSync(livePdf), true);
      const outPdfLayout = path.join(tmpDir, 'slides', 'p_live_pdf', 'layout.json');
      const extRes = await runExtractPptxLayout({
        pptxPath: livePdf,
        page: 1,
        deckPath,
        pageId: 'p_live_pdf',
        outLayoutPath: outPdfLayout,
        recolorAccent: true,
      });
      assert.equal(extRes.ok, true, `live PDF extraction failed: ${JSON.stringify(extRes)}`);
      assert.equal(extRes.sourceFormat, 'pdf');
      assert.ok(extRes.textSlotCount >= 2);
      const lockLive = await runLockLayout({ contractPath: deckPath, layoutPath: outPdfLayout, pageId: 'p_live_pdf' });
      assert.equal(lockLive.ok, true, 'live extracted PDF layout must pass lock-layout cleanly');
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ADR-060 #3: build-blueprint & plan-workers propagate sourceFormat with zero SQLite in workers.mjs', async () => {
  // Static zero-sqlite proof on workers.mjs (strip comments like dev_gate.mjs)
  const workersCode = readFileSync(path.join(REPO_ROOT, 'packages/pptx-cli/src/m3-capsule/workers.mjs'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/node:sqlite|sqlite-v2/.test(workersCode), 'workers.mjs must stay 100% zero-sqlite (G07)');

  const tmpDir = path.join(os.tmpdir(), `ym_r24_srcfmt_${Date.now()}_${process.pid}`);
  mkdirSync(tmpDir, { recursive: true });
  try {
    const candPath = path.join(tmpDir, 'batch_candidates.json');
    const bpPath = path.join(tmpDir, 'deck_blueprint.json');
    const planPath = path.join(tmpDir, 'pages.json');
    const deckPath = path.join(tmpDir, 'deck.json');
    const wpPath = path.join(tmpDir, 'worker_plan.json');

    writeFileSync(candPath, JSON.stringify({
      pages: [
        { pageId: 'p01', slideIndex: 1, title: '封面', pageType: 'cover', candidates: [{ slideId: 'CP_PPTX_1', fileName: 'deck_a.pptx', stars: 5 }] },
        { pageId: 'p02', slideIndex: 2, title: '洞察', pageType: 'content', candidates: [{ slideId: 'CP_PDF_1', fileName: 'deck_b.pdf', stars: 4 }] },
        { pageId: 'p03', slideIndex: 3, title: '策略', pageType: 'content', candidates: [{ slideId: 'CP_UNK_1', fileName: 'deck_c', stars: 4 }] },
      ],
    }), 'utf8');

    const bp = await runProviderCli(['build-blueprint', '--candidates', candPath, '--out', bpPath]);
    assert.equal(bp.slides[0].sourceFormat, 'pptx');
    assert.equal(bp.slides[1].sourceFormat, 'pdf');
    assert.equal(bp.slides[2].sourceFormat, null);

    writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      pages: [
        { pageId: 'p01', slideIndex: 1, title: '封面', pageType: 'cover' },
        { pageId: 'p02', slideIndex: 2, title: '洞察', pageType: 'content' },
        { pageId: 'p03', slideIndex: 3, title: '策略', pageType: 'content' },
      ],
    }), 'utf8');
    writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#2563EB', accent2: '#0EA5E9', border: '#E2E8F0' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    }), 'utf8');

    const wp = runPlanWorkers({ planPath, blueprintPath: bpPath, deckPath, outPath: wpPath });
    assert.equal(wp.sourceExtractionSummary.pptxCount, 1);
    assert.equal(wp.sourceExtractionSummary.pdfCount, 1);
    assert.equal(wp.sourceExtractionSummary.totalExtractableLayouts, 3);
    assert.equal(wp.sourceExtractionSummary.unknownFormatCount, 1);
    const sk1 = JSON.parse(readFileSync(path.join(tmpDir, 'slides/p01/skeleton_brief.json'), 'utf8'));
    const sk2 = JSON.parse(readFileSync(path.join(tmpDir, 'slides/p02/skeleton_brief.json'), 'utf8'));
    assert.equal(sk1.sourceFormat, 'pptx');
    assert.equal(sk2.sourceFormat, 'pdf');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ADR-060 #4: Single-file self-contained selection board HTML (deduped IMGS Base64, pure-Node RGB-Sub PNG, lightbox, textarea fallback, browser tip)', () => {
  const tmpDir = path.join(os.tmpdir(), `ym_r24_board_${Date.now()}_${process.pid}`);
  const assetsDir = path.join(tmpDir, 'board_assets');
  mkdirSync(assetsDir, { recursive: true });
  try {
    const png1 = path.join(assetsDir, 'CP_DUP_01.png');
    const png2 = path.join(assetsDir, 'CP_UNIQ_02.png');
    writeFileSync(png1, makeSolidPng(800, 450, 180, 30, 45));
    writeFileSync(png2, makeSolidPng(800, 450, 30, 80, 180));

    // Pure-Node RGB-Sub PNG compressor check
    const pureMap = encodeCompressedBoardThumbnailsSync(
      [{ id: 'CP_DUP_01', filePath: png1 }, { id: 'CP_DUP_01', filePath: png1 }],
      { forcePureNode: true },
    );
    assert.equal(pureMap.size, 1);
    const pureUri = pureMap.get('CP_DUP_01');
    assert.ok(pureUri.startsWith('data:image/png;base64,'));
    const decoded = decodePng(Buffer.from(pureUri.slice('data:image/png;base64,'.length), 'base64'));
    assert.equal(decoded.width, 420, 'pure-Node fallback for <=45 images must downsample to 420px wide');

    const boardOut = path.join(tmpDir, '正文选版看板.html');
    const html = buildSelectionBoardHtml([
      {
        pageId: 'p01',
        slideIndex: 1,
        title: '核心增长策略',
        pageType: 'content',
        candidates: [
          { slideId: 'CP_DUP_01', stars: 5, fileName: 'a.pptx', boardAssetRelPath: 'board_assets/CP_DUP_01.png' },
          { slideId: 'CP_UNIQ_02', stars: 4, fileName: 'b.pdf', boardAssetRelPath: 'board_assets/CP_UNIQ_02.png' },
        ],
      },
      {
        pageId: 'p02',
        slideIndex: 2,
        title: '渠道打法矩阵',
        pageType: 'content',
        candidates: [
          { slideId: 'CP_DUP_01', stars: 5, fileName: 'a.pptx', boardAssetRelPath: 'board_assets/CP_DUP_01.png' },
        ],
      },
    ], { boardOut });

    assert.ok(html.includes('const IMGS='), 'must emit deduplicated IMGS Base64 dictionary');
    assert.ok(html.includes('data:image/'), 'must inline data URI images');
    assert.ok(html.includes('loading="lazy"'), 'must preserve loading="lazy" attribute');
    assert.ok(html.includes('id="lb"') && html.includes('openZoom('), 'must include lightbox zoom UI');
    assert.ok(html.includes('<textarea id="o"'), 'must include selectable textarea clipboard fallback');
    assert.ok(html.includes('<noscript>'), 'must include noscript warning');
    assert.ok(html.includes('系统默认浏览器'), 'ZH board must display default-browser hint');
    // Verify deduplication: CP_DUP_01 key appears only once inside const IMGS={...}
    const imgsMatch = html.match(/const IMGS=(\{.*?\});/);
    assert.ok(imgsMatch);
    const imgsObj = JSON.parse(imgsMatch[1]);
    assert.deepEqual(Object.keys(imgsObj).sort(), ['CP_DUP_01', 'CP_UNIQ_02']);
    // board_assets/ remains untouched on disk for Round-2 --reselect-from
    assert.equal(existsSync(png1), true);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ADR-060 #5: PDF_OUTPUT_PATH_COLLISION fail-fast in pack & mounted pack, and LOW_TEMPLATE_SIMILARITY removed', async () => {
  const samePdf = path.join(os.tmpdir(), `ym_r24_collision_${process.pid}.pdf`);
  const packCollision = await runPackCapsules({
    manifestPath: path.join(os.tmpdir(), 'nonexistent_deck.json'),
    outPptx: path.join(os.tmpdir(), 'out.pptx'),
    pdfOut: samePdf,
    cleanPdfOut: samePdf,
  });
  assert.equal(packCollision.ok, false);
  assert.equal(packCollision.errorCode, 'PDF_OUTPUT_PATH_COLLISION');

  const mountedCollision = await runPackMountedPptx({
    workDir: path.join(os.tmpdir(), 'nonexistent_mounted'),
    outPptx: path.join(os.tmpdir(), 'out_m.pptx'),
    pdfOut: samePdf,
    cleanPdfOut: samePdf,
  });
  assert.equal(mountedCollision.ok, false);
  assert.equal(mountedCollision.errorCode, 'PDF_OUTPUT_PATH_COLLISION');

  const buildAndPackCode = readFileSync(path.join(REPO_ROOT, 'packages/pptx-cli/src/m3-capsule/build-and-pack.mjs'), 'utf8');
  assert.ok(!buildAndPackCode.includes('LOW_TEMPLATE_SIMILARITY'), '100%-false-positive LOW_TEMPLATE_SIMILARITY must be removed');
});

test('ADR-060 #6: page_backdrop role demotion on content slides + unified null vs { placeholder: true } image slot contracts', () => {
  const tmpDir = path.join(os.tmpdir(), `ym_r24_contracts_${Date.now()}_${process.pid}`);
  const slidesDir = path.join(tmpDir, 'slides');
  const pContentDir = path.join(slidesDir, 'p02');
  const pCoverDir = path.join(slidesDir, 'p01');
  mkdirSync(pContentDir, { recursive: true });
  mkdirSync(pCoverDir, { recursive: true });
  try {
    // 6a) assets-summary displays [重复页底纹·仅限背景] for assetRole: 'page_backdrop'
    const bgPath = path.join(tmpDir, 'pdf_bg.png');
    const photoPath = path.join(tmpDir, 'product.png');
    writeFileSync(bgPath, makeSolidPng(1280, 720, 245, 240, 230));
    writeFileSync(photoPath, makeSolidPng(800, 600, 40, 120, 200));

    const assets = [
      { id: 'asset_01', filename: 'pdf_bg.png', path: bgPath, width: 1280, height: 720, orientation: 'landscape', usable: true, assetRole: 'page_backdrop', sceneNote: 'PDF多页重复页底纹' },
      { id: 'asset_02', filename: 'product.png', path: photoPath, width: 800, height: 600, orientation: 'landscape', usable: true, assetRole: 'brand_clean', sceneNote: '产品主图实拍' },
    ];
    const sumPath = writeAssetsSummaryMarkdown(assets, tmpDir, { outPath: path.join(tmpDir, '可用素材清单.md') });
    const sumMd = readFileSync(sumPath, 'utf8');
    assert.ok(sumMd.includes('[重复页底纹·仅限背景]'));

    // 6b) workers.mjs buildContentOnlyBrief excludes page_backdrop on content pages, keeps it on cover pages
    const contentBrief = JSON.parse(buildContentOnlyBrief({
      page: { pageId: 'p02', slideIndex: 2, pageType: 'content', title: '产品拆解' },
      bp: {},
      assets,
      lockPath: path.join(pContentDir, 'layout.lock.json'),
      dataPath: path.join(pContentDir, 'data.json'),
    }));
    assert.ok(!contentBrief.assets.some((a) => a.id === 'asset_01'), 'content slide must exclude page_backdrop');
    assert.ok(contentBrief.assets.some((a) => a.id === 'asset_02'));

    const coverBrief = JSON.parse(buildContentOnlyBrief({
      page: { pageId: 'p01', slideIndex: 1, pageType: 'cover', title: '年度方案封面' },
      bp: {},
      assets,
      lockPath: path.join(pCoverDir, 'layout.lock.json'),
      dataPath: path.join(pCoverDir, 'data.json'),
    }));
    assert.ok(coverBrief.assets.some((a) => a.id === 'asset_01'), 'cover slide must still allow page_backdrop');

    // 6c) resolve.mjs renders native placeholder when binding is { placeholder: true, placeholderLabel } even if node had default src
    const resolved = resolveDeckToSceneGraph({
      contract: { schemaVersion: '2.3', canvas: { widthPx: 1280, heightPx: 720 }, fonts: { latin: ['Arial'], ea: ['PingFang SC'] } },
      slides: [{
        slideIndex: 1,
        background: '#FFFFFF',
        nodes: [{ id: 'pic1', type: 'image', slot: 'heroImg', src: 'default_ref.png', rect: { x: 80, y: 120, w: 400, h: 280 } }],
        slotBindings: { heroImg: { placeholder: true, placeholderLabel: '待补门店实拍' } },
      }],
    });
    const resolvedPic = resolved.slides[0].nodes.find((n) => n.id === 'pic1');
    assert.equal(resolvedPic.isPlaceholder, true);
    assert.ok(!resolvedPic.src);
    assert.equal(resolvedPic.placeholderLabel, '待补门店实拍');

    // 6d) extractLayoutSlotMetadata preserves `optional: true` on imageSlots
    const meta = extractLayoutSlotMetadata({
      nodes: [
        { id: 'img_opt', type: 'image', slot: 'optImg', optional: true, rect: { x: 0, y: 0, w: 200, h: 120 } },
        { id: 'img_req', type: 'image', slot: 'reqImg', rect: { x: 220, y: 0, w: 200, h: 120 } },
      ],
    });
    assert.equal(meta.imageSlots.find((s) => s.slot === 'optImg').optional, true);
    assert.equal(meta.imageSlots.find((s) => s.slot === 'reqImg').optional, false);

    // 6e) validate-copy: accepts { placeholder: true }, allows null on optional: true, errors MISSING_REQUIRED_SLOT on null inside repeat, warns PAGE_BACKDROP_ON_CONTENT_SLOT
    writeFileSync(path.join(tmpDir, 'asset_manifest.json'), JSON.stringify({ assets }), 'utf8');
    const planPath = path.join(tmpDir, 'pages.json');
    writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'cover', title: '封面主视觉', imageSlotsNeeded: 1 },
        { pageId: 'p02', slideIndex: 2, pageType: 'content', title: '正文卖点拆解', imageSlotsNeeded: 2 },
      ],
    }), 'utf8');
    writeFileSync(path.join(pCoverDir, 'layout.lock.json'), JSON.stringify({
      allowedSlots: ['title', 'heroImg'],
      requiredSlots: ['title', 'heroImg'],
      imageSlots: [{ slot: 'heroImg', id: 'img_c', optional: false }],
    }), 'utf8');
    writeFileSync(path.join(pCoverDir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      slots: { title: '品牌年度种草计划', heroImg: bgPath },
    }), 'utf8');

    writeFileSync(path.join(pContentDir, 'layout.lock.json'), JSON.stringify({
      allowedSlots: ['title', 'optImg', 'reqImg', 'cards'],
      requiredSlots: ['title', 'reqImg', 'cards'],
      optionalSlots: ['optImg'],
      repeatSlots: ['cards'],
      imageSlots: [
        { slot: 'optImg', id: 'i1', optional: true },
        { slot: 'reqImg', id: 'i2', optional: false },
        { slot: 'cards.photo', id: 'i3', inRepeat: true, optional: false },
      ],
    }), 'utf8');

    // Case 1: null on required repeat image slot -> MUST error MISSING_REQUIRED_SLOT
    writeFileSync(path.join(pContentDir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slots: {
        title: '核心卖点矩阵',
        optImg: null,
        reqImg: { placeholder: true },
        cards: [{ photo: null }],
      },
    }), 'utf8');
    const badRes = runValidateCopy({ planPath, slidesDir });
    assert.equal(badRes.ok, false);
    assert.ok(badRes.errors.some((e) => e.includes('MISSING_REQUIRED_SLOT') && e.includes('cards[0].photo')));

    // Case 2: { placeholder: true } on repeat + page_backdrop on content slot -> passes ok:true with PAGE_BACKDROP_ON_CONTENT_SLOT warning
    writeFileSync(path.join(pContentDir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slots: {
        title: '核心卖点矩阵',
        optImg: null,
        reqImg: bgPath,
        cards: [{ photo: { placeholder: true, placeholderLabel: '待补场景图' } }],
      },
    }), 'utf8');
    const okRes = runValidateCopy({ planPath, slidesDir });
    assert.equal(okRes.ok, true, `expected ok:true, got errors: ${okRes.errors.join('; ')}`);
    assert.ok(okRes.warnings.some((w) => w.includes('PAGE_BACKDROP_ON_CONTENT_SLOT')));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ADR-060 #7: 4A Single-Outlet, Dual PDF Names, M3 Step Order, M4 Concurrency Cap, M5 Read-Only & Doc Size Budgets', () => {
  const skillMd = readFileSync(path.join(REPO_ROOT, 'skills/yuanmou-ppt/SKILL.md'), 'utf8');
  const m0 = readFileSync(path.join(REPO_ROOT, 'skills/yuanmou-ppt/references/m0-intake-assets.md'), 'utf8');
  const m1 = readFileSync(path.join(REPO_ROOT, 'skills/yuanmou-ppt/references/m1-strategy-flatplan.md'), 'utf8');
  const m2 = readFileSync(path.join(REPO_ROOT, 'skills/yuanmou-ppt/references/m2-art-direction.md'), 'utf8');
  const m3 = readFileSync(path.join(REPO_ROOT, 'skills/yuanmou-ppt/references/m3-capsule-worker.md'), 'utf8');
  const m4 = readFileSync(path.join(REPO_ROOT, 'skills/yuanmou-ppt/references/m4-copy-director.md'), 'utf8');
  const m5 = readFileSync(path.join(REPO_ROOT, 'skills/yuanmou-ppt/references/m5-qa-director.md'), 'utf8');
  const irContracts = readFileSync(path.join(REPO_ROOT, 'skills/yuanmou-ppt/references/ir-contracts.md'), 'utf8');

  assert.ok(skillMd.includes('单出口交付铁律'));
  assert.ok(skillMd.includes('<项目名>_提案方案.pdf') && skillMd.includes('<项目名>_成稿对照.pdf'));
  assert.ok(skillMd.includes('默认浏览器'));
  for (const [name, txt] of [['m0', m0], ['m1', m1], ['m2', m2], ['m3', m3], ['m4', m4], ['m5', m5]]) {
    assert.ok(txt.includes('单出口交付纪律') || txt.includes('单出口纪律'), `${name} manual must carry single-outlet rule`);
  }
  // M3 Route A must list plan-workers BEFORE extract-pptx-layout
  const routeA = m3.slice(m3.indexOf('## 路线 A'));
  assert.ok(routeA.indexOf('plan-workers') < routeA.indexOf('extract-pptx-layout'), 'M3 Route A must put plan-workers before extract-pptx-layout');
  assert.ok(m4.includes('<= 2') && m4.includes('{ "placeholder": true }'));
  assert.ok(m5.includes('全程只读') && m5.includes('核心视觉载体'));
  assert.ok(Buffer.byteLength(irContracts, 'utf8') < 7680, 'ir-contracts.md must stay under 7.5 KB (7680 bytes)');
});
