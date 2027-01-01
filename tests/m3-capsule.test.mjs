import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  resolveDeckToSceneGraph,
  compileSlideCapsule,
  linkCapsulesToPptx,
  linkCapsulesWithMasterTemplate,
  readZip,
  writeZip,
  validateSlideData,
  generateWireframePlaceholderPng,
} from '../packages/pptx-core/index.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import {
  buildCompactPageBrief,
  runBuildSlide,
  runPackCapsules,
  runMountPptx,
  runCheckoutPptx,
  runApplyMountedSlide,
} from '../packages/pptx-cli/src/m3-capsule/index.mjs';
import { harvestTemplateIr } from '../packages/pptx-cli/src/shared/ir-cache.mjs';
import { extractVectorPdfToLayout, parseCairoSvgToSlideIr } from '../packages/pptx-cli/src/pdf/vector-extractor.mjs';
import { checkEnvironment } from '../packages/pptx-cli/src/render/pipeline.mjs';
import { encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';

test('M3 Part A-1: buildCompactPageBrief includes full strategy/blueprint fields and stays strictly < 4 KB', () => {
  const longText = '超长描述内容'.repeat(200);
  const briefJson = buildCompactPageBrief({
    page: {
      pageId: 'p04_strategy',
      slideIndex: 4,
      pageType: 'content',
      pageRole: '策略规划',
      title: 'KFS 闭环打穿核心人群',
      archetype: 'matrix_grid',
      diagramFamily: 'cycle',
      visualRelation: '三环协同递进',
      hardEntities: ['KOL', 'Feeds', 'Search'],
      onSlideNodes: ['节点A', '节点B', '节点C'],
      narrativeScript: longText,
      authorizedGaps: ['历史复购率'],
    },
    bp: {
      selectedTemplateId: 'CP_999',
      raw_layout: longText,
      raw_visual: longText,
      tone_chrome: 'light / minimal',
      slot_v2: longText,
      transferability: 5,
    },
    assets: [],
    globalSpec: { brandLabel: 'YUANMOU', canvas: { widthPx: 1280, heightPx: 720 }, palette: { bg: '#FFF', accent1: '#FF2442' } },
    leadId: 'p04_strategy',
    layoutPath: 'work/slides/p04_strategy/layout.json',
    layoutPreseeded: false,
    hasPrecompiledIr: false,
    planAuthorizedGaps: ['行业基准CTR'],
    deckAuthorizedGaps: [],
  });

  const bytes = Buffer.byteLength(briefJson, 'utf8');
  assert.ok(bytes < 4096, `brief.json must be < 4096 bytes, got ${bytes}`);
  const brief = JSON.parse(briefJson);
  assert.equal(brief.pageRole, '策略规划');
  assert.equal(brief.archetype, 'matrix_grid');
  assert.equal(brief.diagramFamily, 'cycle');
  assert.equal(brief.visualRelation, '三环协同递进');
  assert.deepEqual(brief.onSlideNodes, ['节点A', '节点B', '节点C']);
  assert.ok(brief.narrativeScript.length <= 245);
  assert.ok(brief.authorizedGaps.includes('历史复购率'));
  assert.ok(brief.authorizedGaps.includes('行业基准CTR'));
  assert.ok(brief.raw_layout.length <= 165);
  assert.ok(brief.raw_visual.length <= 125);
  assert.equal(brief.tone_chrome, 'light / minimal');
});

test('M3 Part A-2: Vector macros accept array shorthand, align="left", xAxisLabel/yAxisLabel/size, and image frame="card"', async () => {
  const pngBytes = (await generateWireframePlaceholderPng({ width: 320, height: 200, label: 'Demo' })).bytes;

  const dataObj = {
    pageId: 'p01_macros',
    slotBindings: {
      'slot:fly': [
        { title: '种草', detail: 'KOL矩阵' },
        { title: '加热', detail: '信息流' },
        { title: '转化', detail: '搜索承接' },
      ],
      'slot:conc': [
        { label: '核心圈', detail: '高潜人群' },
        { label: '扩展圈', detail: '泛兴趣人群' },
      ],
      'slot:quad': [
        { label: '爆款A', x: 0.6, y: 0.7, size: 18 },
        { label: '潜力B', x: -0.4, y: 0.3, size: 14 },
      ],
    },
  };
  const valRes = validateSlideData(dataObj);
  assert.equal(valRes.ok, true, `validateSlideData must allow quadrant x/y in [-1, 1]: ${JSON.stringify(valRes.errors)}`);
  const badStyleVal = validateSlideData({ pageId: 'p01_macros', slotBindings: { 'slot:x': { fill: '#FF0000' } } });
  assert.equal(badStyleVal.ok, false, 'validateSlideData must reject style mutation inside slotBindings');

  const contract = {
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#2563EB', accent2: '#10B981', border: '#CBD5E1' },
  };
  const resolved = resolveDeckToSceneGraph({
    contract,
    slides: [
      {
        id: 'p01_macros',
        pageType: 'content',
        slotBindings: dataObj.slotBindings,
        nodes: [
          { id: 'fw', slot: 'slot:fly', type: 'flywheel', rect: { x: 40, y: 60, w: 340, h: 300 }, centerLabel: 'KFS' },
          { id: 'cc', slot: 'slot:conc', type: 'concentric', align: 'left', rect: { x: 420, y: 60, w: 340, h: 300 } },
          { id: 'qd', slot: 'slot:quad', type: 'quadrant', xAxisLabel: '声量', yAxisLabel: '转化', rect: { x: 800, y: 60, w: 420, h: 300 } },
          { id: 'card_img', type: 'image', frame: 'card', bytes: pngBytes, rect: { x: 40, y: 400, w: 320, h: 200 } },
        ],
      },
    ],
  });

  const capsule = await compileSlideCapsule(resolved.slides[0], { contract, deckMeta: resolved.meta });
  assert.ok(capsule.slideXml.includes('种草'), 'flywheel array shorthand should render');
  assert.ok(capsule.slideXml.includes('KOL矩阵'), 'flywheel detail/subtitle shorthand should render');
  assert.ok(capsule.slideXml.includes('核心圈'), 'concentric array shorthand with label should render');
  assert.ok(capsule.slideXml.includes('声量') && capsule.slideXml.includes('转化'), 'quadrant xAxisLabel/yAxisLabel should render');
  assert.ok(capsule.slideXml.includes('爆款A'), 'quadrant array shorthand should render');
  assert.ok(capsule.slideXml.includes('roundRect') && capsule.slideXml.includes('<p:pic>'), 'image frame="card" should emit roundRect card + editable <p:pic>');
});

test('M3 Part A-3 & A-4: VI Master strips default <p:bg>, registers docProps/core.xml, supports slideIndices, and enforces strictFinal hidden-slide & apply forbiddenTerms guards', async () => {
  const contract = {
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', accent1: '#2563EB', border: '#CBD5E1' },
  };
  const resolvedMaster = resolveDeckToSceneGraph({
    contract,
    slides: [
      { id: 'm1', pageType: 'cover', nodes: [{ id: 'mt1', type: 'textbox', rect: { x: 80, y: 120, w: 600, h: 60 }, text: 'Master Cover', fontSize: 28, color: '#0F172A' }] },
      { id: 'm2', pageType: 'content', nodes: [{ id: 'mt2', type: 'textbox', rect: { x: 80, y: 120, w: 600, h: 60 }, text: 'Template', fontSize: 24, color: '#0F172A' }] },
    ],
  });
  const mCap1 = await compileSlideCapsule(resolvedMaster.slides[0], { contract, deckMeta: resolvedMaster.meta });
  const mCap2 = await compileSlideCapsule(resolvedMaster.slides[1], { contract, deckMeta: resolvedMaster.meta });
  const masterBytes = await linkCapsulesToPptx([mCap1, mCap2], { contract });

  const resolvedNew = resolveDeckToSceneGraph({
    contract,
    slides: [
      {
        id: 'p01_cover',
        pageType: 'cover',
        slotBindings: { 'slot:title': '客户 VI 嫁接验证' },
        nodes: [{ id: 't1', slot: 'slot:title', type: 'textbox', rect: { x: 80, y: 120, w: 800, h: 80 }, text: 'Cover', fontSize: 32, color: '#0F172A' }],
      },
    ],
  });
  const cap1 = await compileSlideCapsule(resolvedNew.slides[0], { contract, deckMeta: resolvedNew.meta });

  const linkedRes = await linkCapsulesWithMasterTemplate([cap1], masterBytes, {
    sanitize: true,
    brandLabel: 'YUANMOU',
    sections: [{ name: '开篇总览', slideIndices: [0] }],
  });
  const linkedBytes = linkedRes.pptxBytes ?? linkedRes;

  const zip = await readZip(linkedBytes);
  const dec = new TextDecoder();
  const s1Xml = dec.decode(zip.get('ppt/slides/slide1.xml'));
  assert.ok(!/<p:bg\b/.test(s1Xml), 'linkCapsulesWithMasterTemplate must strip default <p:bg> so VI master background shines through');
  const rootRels = dec.decode(zip.get('_rels/.rels'));
  assert.ok(rootRels.includes('docProps/core.xml'), '_rels/.rels must register docProps/core.xml');
  const ctXml = dec.decode(zip.get('[Content_Types].xml'));
  assert.ok(ctXml.includes('/docProps/core.xml'), '[Content_Types].xml must register /docProps/core.xml');
  const presXml = dec.decode(zip.get('ppt/presentation.xml'));
  assert.ok(presXml.includes('开篇总览'), 'sections with 0-based slideIndices must be written to presentation.xml');

  // Test apply --forbidden-terms & strictFinal hidden-slide leak guard
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m3_mount_'));
  try {
    const modZip = await readZip(masterBytes);
    const s1Orig = dec.decode(modZip.get('ppt/slides/slide1.xml')).replace('<p:sld ', '<p:sld show="0" ');
    modZip.set('ppt/slides/slide1.xml', new TextEncoder().encode(s1Orig));
    const hiddenPptxPath = path.join(tmp, 'hidden.pptx');
    await fs.writeFile(hiddenPptxPath, await writeZip(modZip));

    const workDir = path.join(tmp, 'mounted');
    await runMountPptx({ inPptx: hiddenPptxPath, workDir });
    const co = await runCheckoutPptx({ workDir, page: '2' });
    const targetId = co.textAnchors[0].id;

    // Forbidden term check (throws FORBIDDEN_TERM_LEAK under strictFinal)
    const badPatch = path.join(tmp, 'bad_patch.json');
    await fs.writeFile(badPatch, JSON.stringify({ textPatches: [{ targetId, paragraphs: ['竞品机密词'] }] }), 'utf8');
    await assert.rejects(
      () => runApplyMountedSlide({ workDir, page: '2', patchPath: badPatch, outPptx: path.join(tmp, 'out1.pptx'), forbiddenTerms: ['竞品机密词'], strictFinal: true, dropHidden: true }),
      /FORBIDDEN_TERM_LEAK/
    );

    // strictFinal without dropHidden must reject hidden slide leak
    const cleanPatch = path.join(tmp, 'clean_patch.json');
    await fs.writeFile(cleanPatch, JSON.stringify({ textPatches: [{ targetId, paragraphs: ['已定稿正文'] }] }), 'utf8');
    await assert.rejects(
      () => runApplyMountedSlide({ workDir, page: '2', patchPath: cleanPatch, outPptx: path.join(tmp, 'out2.pptx'), strictFinal: true, dropHidden: false }),
      /HIDDEN_SLIDE_LEAK_IN_STRICT_FINAL/
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('M3 v1.0.0: pyramid & funnel commercial vector macros expand to continuous-slope custom geometries with slotBindings', async () => {
  const contract = {
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', accent1: '#FF2442', accent2: '#FB7185', accent3: '#FDA4AF' },
  };
  const resolved = resolveDeckToSceneGraph({
    contract,
    slides: [
      {
        id: 'p_py_fn',
        pageType: 'content',
        slotBindings: {
          'slot:py': [
            { label: '头部定调', description: '标杆种草破圈' },
            { label: '腰部放量', description: '垂类实测避坑' },
            { label: '素人托底', description: '长尾词高频占位' },
          ],
          'slot:fn': [
            { label: '曝光触达', metric: '100%', description: '发现场广覆盖' },
            { label: '深度互动', metric: '34%', description: '强共鸣内容交互' },
            { label: '高意向回搜', metric: '12%', description: '搜索场口碑收口' },
          ],
        },
        nodes: [
          { id: 'py', slot: 'slot:py', type: 'pyramid', rect: { x: 40, y: 100, w: 560, h: 460 }, gap: 8, radius: 6 },
          { id: 'fn', slot: 'slot:fn', type: 'funnel', rect: { x: 660, y: 100, w: 560, h: 460 }, gap: 8, radius: 10 },
        ],
      },
    ],
  });
  const cap = await compileSlideCapsule(resolved.slides[0], { contract, deckMeta: resolved.meta });
  assert.ok(cap.slideXml.includes('<a:custGeom>'), 'pyramid & funnel must emit native OOXML custGeom');
  assert.ok(cap.slideXml.includes('头部定调') && cap.slideXml.includes('标杆种草破圈'), 'pyramid tiers & callouts must render');
  assert.ok(cap.slideXml.includes('曝光触达') && cap.slideXml.includes('34%') && cap.slideXml.includes('搜索场口碑收口'), 'funnel stages, metrics & callouts must render');
});

test('M3 v1.0.0: build-slide --compare --replica disables autoFix & computes pixelCompare, pack --prepare-audit returns clean audit handoff, and ir-cache rejects unslotted copy', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m3_replica_'));
  const prevCacheDir = process.env.YUANMOU_IR_CACHE_DIR;
  process.env.YUANMOU_IR_CACHE_DIR = path.join(tmp, 'ir-cache');
  try {
    // 1. IR Cache anti-poisoning guard
    const poisoned = {
      nodes: [
        { id: 'raw_biz', type: 'textbox', rect: { x: 40, y: 40, w: 500, h: 40 }, paragraphs: [{ runs: [{ text: '某客户全年达人投放预算拆分与转化指标复盘' }] }] },
      ],
    };
    const rejRes = await harvestTemplateIr({ templateId: 'CP_POISON', layoutObj: poisoned });
    assert.equal(rejRes.harvested, false);
    assert.equal(rejRes.reason, 'unslotted-business-copy-rejected');

    const cleanLayout = {
      schemaVersion: '2.3',
      pageId: 'p01_rep',
      slideIndex: 1,
      selectedTemplateId: 'CP_CLEAN_1',
      _provenance: 'pptx_native',
      background: '#FFFFFF',
      nodes: [
        { id: 'title', slot: 'slot:title', type: 'textbox', rect: { x: 64, y: 80, w: 800, h: 64 }, paragraphs: [{ runs: [{ text: '标题占位', fontSize: 28, bold: true, color: '#0F172A' }] }] },
        { id: 'box', type: 'shape', preset: 'roundRect', radius: 12, rect: { x: 64, y: 180, w: 400, h: 200 }, fill: '#2563EB' },
      ],
    };
    const okHarvest = await harvestTemplateIr({ templateId: 'CP_CLEAN_1', layoutObj: cleanLayout });
    assert.equal(okHarvest.harvested, true);

    // 2. build-slide --compare --replica + pack --prepare-audit
    const workDir = path.join(tmp, 'work');
    const slideDir = path.join(workDir, 'slides', 'p01_rep');
    const refsDir = path.join(workDir, 'refs');
    await fs.mkdir(slideDir, { recursive: true });
    await fs.mkdir(refsDir, { recursive: true });

    const deckPath = path.join(workDir, 'deck.json');
    await fs.writeFile(deckPath, JSON.stringify({
      schemaVersion: '2.3',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB' },
      pageOrder: ['p01_rep'],
    }, null, 2));

    const layoutPath = path.join(slideDir, 'layout.json');
    const dataPath = path.join(slideDir, 'data.json');
    await fs.writeFile(layoutPath, JSON.stringify(cleanLayout, null, 2));
    await fs.writeFile(dataPath, JSON.stringify({ schemaVersion: '2.3', slots: { 'slot:title': '高保真复刻实测' } }, null, 2));

    // Create a clean reference PNG
    const refRgba = new Uint8Array(160 * 90 * 4).fill(255);
    const refPngPath = path.join(refsDir, 'p01_rep.png');
    await fs.writeFile(refPngPath, encodePng(160, 90, refRgba));

    const buildRes = await runBuildSlide({
      contractPath: deckPath,
      layoutPath,
      dataPath,
      outPath: path.join(slideDir, 'capsule.json'),
      pageId: 'p01_rep',
      compare: true,
      replica: true,
      refPng: refPngPath,
    });
    assert.equal(buildRes.ok, true);
    assert.equal(buildRes.compare.replicaMode, true);
    assert.ok(buildRes.compare.pixelCompare, 'replica compare must include pixelCompare metrics');
    assert.equal(typeof buildRes.compare.pixelCompare.edgeSimilarity, 'number');
    assert.equal(Array.isArray(buildRes.compare.pixelCompare.top2Hotspots), true);

    // 3. pack --prepare-audit cleanly produces compare.pdf + renderSha256 without .failed.receipt.json
    const outPptx = path.join(tmp, 'output', 'deck.pptx');
    const prepRes = await runPackCapsules({
      manifestPath: deckPath,
      outPptx,
      strictFinal: true,
      prepareAudit: true,
      refDir: refsDir,
    });
    assert.equal(prepRes.ok, true);
    assert.equal(prepRes.stage, 'audit-prepared');
    assert.match(prepRes.renderSha256, /^[a-f0-9]{64}$/);
    assert.ok(prepRes.pdfPath && existsSync(prepRes.pdfPath), 'prepareAudit must generate compare.pdf');
    assert.equal(prepRes.compareSheets.length, 1);
    const historyDir = path.join(path.dirname(outPptx), 'history');
    const failedReceipts = existsSync(historyDir)
      ? readdirSync(historyDir).filter((f) => f.endsWith('.failed.receipt.json'))
      : [];
    assert.equal(failedReceipts.length, 0, 'prepareAudit must NOT write .failed.receipt.json');
  } finally {
    if (prevCacheDir === undefined) delete process.env.YUANMOU_IR_CACHE_DIR;
    else process.env.YUANMOU_IR_CACHE_DIR = prevCacheDir;
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('M3 v1.0.0: self-built pure-JS Vector PDF extractor (parseCairoSvgToSlideIr + live pdftocairo e2e)', async () => {
  // 1. Pure unit test on Cairo SVG DOM (runs everywhere regardless of Poppler/LO)
  const sampleSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="960pt" height="540pt" viewBox="0 0 960 540">
<defs>
  <linearGradient id="lg1" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0%" stop-color="rgb(14.5%, 38.8%, 92.2%)"/>
    <stop offset="100%" stop-color="rgb(11.4%, 30.6%, 84.7%)"/>
  </linearGradient>
</defs>
<path fill="rgb(97.3%, 98%, 98.8%)" stroke="none" d="M 0 0 L 960 0 L 960 540 L 0 540 Z"/>
<path fill="url(#lg1)" stroke="none" d="M 60 90 L 300 90 L 300 240 L 60 240 Z"/>
<path fill="none" stroke="rgb(11.8%, 25.1%, 68.6%)" stroke-width="1.5" d="M 60 90 L 300 90 L 300 240 L 60 240 Z"/>
<path fill="none" stroke="rgb(93.7%, 26.7%, 26.7%)" stroke-width="2" d="M 300 165 L 420 165"/>
<g fill="rgb(5.9%, 9%, 16.5%)"><use xlink:href="#glyph-0-0" x="70" y="50"/></g>
</svg>`;
  const parsed = parseCairoSvgToSlideIr(sampleSvg, {
    slideIndex: 1,
    pageId: 'p01',
    textPage: {
      width: 960,
      height: 540,
      blocks: [
        { xMin: 60, yMin: 30, xMax: 300, yMax: 60, lines: [{ xMin: 60, yMin: 30, xMax: 300, yMax: 60, text: '矢量 图形 提取 测试' }] },
      ],
    },
  });
  assert.equal(parsed.slideIr.background, '#F8FAFC');
  assert.equal(parsed.stats.vectorShapes, 1, 'fill+stroke twin rect must merge into 1 shape');
  assert.equal(parsed.stats.connectors, 1, '2-point stroke line must classify as connector');
  assert.equal(parsed.stats.textboxes, 1);
  const shapeNode = parsed.slideIr.nodes.find((n) => n.type === 'shape');
  assert.equal(shapeNode.preset, 'rect');
  assert.equal(shapeNode.fill.type, 'linear');
  assert.ok(Array.isArray(shapeNode.fill.stops) && shapeNode.fill.stops.length >= 2);
  assert.ok(shapeNode.stroke && shapeNode.stroke.color);
  const txtNode = parsed.slideIr.nodes.find((n) => n.type === 'textbox');
  assert.equal(txtNode.paragraphs[0].runs[0].text, '矢量图形提取测试');
  assert.equal(txtNode.paragraphs[0].runs[0].color, '#0F172A');

  // 2. End-to-end real PDF -> pdftocairo -svg -> layout.json + compiled PPTX (when Poppler + LO present)
  const env = checkEnvironment();
  if (env.tools.pdftocairo && env.tools.soffice) {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m3_pdfvec_'));
    try {
      const pngBytes = encodePng(16, 16, new Uint8Array(16 * 16 * 4).fill(180));
      const media = new Map([['demo.png', { bytes: pngBytes, width: 16, height: 16, ext: 'png' }]]);
      const resolved = resolveDeckToSceneGraph({
        contract: { schemaVersion: '2.3', canvas: { widthPx: 1280, heightPx: 720 }, fonts: { latin: ['Arial'], ea: ['PingFang SC'] } },
        slides: [{
          slideIndex: 1,
          background: '#F8FAFC',
          nodes: [
            { id: 'card', type: 'shape', preset: 'roundRect', radius: 14, rect: { x: 60, y: 120, w: 360, h: 200 }, fill: '#2563EB', stroke: { color: '#1E40AF', width: 2 } },
            { id: 'conn', type: 'connector', from: { x: 420, y: 220 }, to: { x: 540, y: 220 }, stroke: { color: '#EF4444', width: 2 } },
            { id: 'txt', type: 'textbox', rect: { x: 60, y: 40, w: 600, h: 50 }, paragraphs: [{ runs: [{ text: '纯JS矢量PDF提取实测', fontSize: 24, bold: true, color: '#0F172A' }] }] },
            { id: 'img', type: 'image', rect: { x: 560, y: 120, w: 240, h: 180 }, src: 'demo.png' },
          ],
        }],
        mediaAssets: media,
      });
      const cap = await compileSlideCapsule(resolved.slides[0], { mediaAssets: media, pageId: 'p01' });
      const pptxPath = path.join(tmp, 'src.pptx');
      await fs.writeFile(pptxPath, await linkCapsulesToPptx([cap], { widthPx: 1280, heightPx: 720 }));
      execFileSync(env.tools.soffice, ['--headless', '--convert-to', 'pdf', '--outdir', tmp, pptxPath], { stdio: 'pipe' });

      const outDir = path.join(tmp, 'extracted');
      const res = await extractVectorPdfToLayout({ pdfPath: path.join(tmp, 'src.pdf'), outDir, pages: '1', compilePptx: true });
      assert.equal(res.ok, true);
      assert.equal(res.extractedPageCount, 1);
      assert.ok(res.pages[0].stats.vectorShapes >= 1, 'should extract roundRect/rect shape');
      assert.ok(res.pages[0].stats.connectors >= 1, 'should extract red connector line');
      assert.ok(res.pages[0].stats.textboxes >= 1, 'should extract real editable textbox');
      assert.ok(res.compiledPptxPath && existsSync(res.compiledPptxPath), 'should compile extracted layout directly to PPTX');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }
});
