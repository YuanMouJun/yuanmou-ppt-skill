import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateSlideData,
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  inspectPptxTemplate,
  readZip,
  writeZip,
  FontRegistry,
  generateWireframePlaceholderPng,
  inspectImageBytes,
  utf8Encode,
} from '../packages/pptx-core/index.mjs';
import { runCli } from '../packages/pptx-cli/src/cli/deck.mjs';
import {
  renderSlideXmlToSchematicPng,
  runCrossSlideAudit,
  loadIrFromLocalCache,
} from '../packages/pptx-cli/src/cli/v21-commands.mjs';
import { decodePng, encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';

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

test('v2.2.0 Module 1: plan-workers <4KB brief.json, local IR cache auto-harvest & auto-preseed flywheel', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v220-m1-'));
  const cacheDir = path.join(tmp, 'ir-cache');
  const prevEnv = process.env.YUANMOU_IR_CACHE_DIR;
  process.env.YUANMOU_IR_CACHE_DIR = cacheDir;

  try {
    const workDir = path.join(tmp, 'work');
    const s1Dir = path.join(workDir, 'slides', 'p01_cover');
    mkdirSync(s1Dir, { recursive: true });

    const deckJsonPath = path.join(workDir, 'deck.json');
    writeFileSync(deckJsonPath, JSON.stringify({
      schemaVersion: '2.2',
      brandLabel: 'YUANMOU',
      canvas: { widthPx: 1280, heightPx: 720 },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
      safeArea: { top: 40, right: 48, bottom: 36, left: 48 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB' },
      slidesDir: './slides',
      pageOrder: ['p01_cover'],
    }, null, 2));

    const pagesPath = path.join(workDir, 'pages.json');
    writeFileSync(pagesPath, JSON.stringify({
      schemaVersion: '2.2',
      pages: [
        {
          pageId: 'p01_cover',
          slideIndex: 1,
          pageType: 'cover',
          title: '2026 品牌增长战略提案',
          coreMessage: '全域种草驱动复购增长',
          hardEntities: ['小红书种草', '抖音直播', '天猫转化'],
          imageOrientation: 'landscape',
        },
      ],
    }, null, 2));

    const bpPath = path.join(workDir, 'deck_blueprint.json');
    writeFileSync(bpPath, JSON.stringify({
      schemaVersion: '2.2',
      slides: [
        { pageId: 'p01_cover', slideIndex: 1, selectedTemplateId: 'CP_TPL_888', refPngPath: 'work/refs/p01_cover.png' },
      ],
    }, null, 2));

    const assetsPath = path.join(workDir, 'asset_manifest.json');
    writeFileSync(assetsPath, JSON.stringify({
      schemaVersion: '2.2',
      assets: [
        { id: 'asset_01', filename: 'hero.png', path: '/tmp/hero.png', category: 'landscape', width: 1600, height: 900, white_bg_product: false, low_res_warn: false },
        { id: 'asset_02', filename: 'tall.png', path: '/tmp/tall.png', category: 'portrait', width: 600, height: 1200, white_bg_product: true, low_res_warn: false },
      ],
    }, null, 2));

    // Step 1: plan-workers creates <4KB brief.json (explicit --legacy-brief for v2.2 backward compat)
    const planRes = await runCli(['plan-workers', '--plan', pagesPath, '--out', path.join(workDir, 'worker_plan.json'), '--legacy-brief']);
    const task1 = planRes.waves[0].workers[0].pages[0];
    assert.equal(task1.briefPath, 'work/slides/p01_cover/brief.json');
    assert.equal(task1.selectedTemplateId, 'CP_TPL_888');
    assert.equal(task1.layoutPreseeded, false);

    const briefAbs = path.join(s1Dir, 'brief.json');
    assert.ok(existsSync(briefAbs), 'brief.json must be generated');
    assert.ok(statSync(briefAbs).size < 4096, 'brief.json must be strictly < 4 KB');
    const brief = JSON.parse(readFileSync(briefAbs, 'utf8'));
    assert.equal(brief.selectedTemplateId, 'CP_TPL_888');
    assert.equal(brief.assets.length, 1, 'portrait asset should be filtered out for landscape page');
    assert.equal(brief.assets[0].filename, 'hero.png');

    // Step 2: build-slide --harvest caches layout into YUANMOU_IR_CACHE_DIR
    const layoutPath = path.join(s1Dir, 'layout.json');
    const dataPath = path.join(s1Dir, 'data.json');
    writeFileSync(layoutPath, JSON.stringify({
      schemaVersion: '2.2',
      slideIndex: 1,
      pageId: 'p01_cover',
      pageType: 'cover',
      selectedTemplateId: 'CP_TPL_888',
      _provenance: 'pptx_native',
      nodes: [
        { id: 't1', slot: 'slot:title', type: 'textbox', rect: { x: 64, y: 120, w: 960, h: 64 }, paragraphs: [{ runs: [{ text: '标题占位', fontSize: 32, bold: true, color: '#0F172A' }] }] },
      ],
    }, null, 2));
    writeFileSync(dataPath, JSON.stringify({
      schemaVersion: '2.2',
      slots: { 'slot:title': '2026 品牌增长战略提案' },
    }, null, 2));

    const buildRes = await runCli([
      'build-slide',
      '--deck', deckJsonPath,
      '--layout', layoutPath,
      '--data', dataPath,
      '--page', 'p01_cover',
      '--harvest',
    ]);
    assert.equal(buildRes.ok, true);
    assert.equal(buildRes.harvest.harvested, true);
    const cached = loadIrFromLocalCache('CP_TPL_888');
    assert.ok(cached && Array.isArray(cached.nodes), 'layout must be cached in local IR cache');

    // Step 3: Fresh project with same selectedTemplateId auto-preseeds layout.json
    const workDir2 = path.join(tmp, 'work2');
    mkdirSync(workDir2, { recursive: true });
    writeFileSync(path.join(workDir2, 'pages.json'), JSON.stringify({
      schemaVersion: '2.2',
      pages: [{ pageId: 'p01_new', slideIndex: 1, pageType: 'cover', title: '新提案封面' }],
    }, null, 2));
    writeFileSync(path.join(workDir2, 'deck_blueprint.json'), JSON.stringify({
      schemaVersion: '2.2',
      slides: [{ pageId: 'p01_new', slideIndex: 1, selectedTemplateId: 'CP_TPL_888' }],
    }, null, 2));

    const planRes2 = await runCli(['plan-workers', '--plan', path.join(workDir2, 'pages.json'), '--out', path.join(workDir2, 'worker_plan.json')]);
    const task2 = planRes2.waves[0].workers[0].pages[0];
    assert.equal(task2.hasPrecompiledIr, true);
    assert.equal(task2.layoutPreseeded, true);
    assert.ok(existsSync(path.join(workDir2, 'slides', 'p01_new', 'layout.json')), 'layout.json must be auto-preseeded from IR cache');
  } finally {
    if (prevEnv === undefined) delete process.env.YUANMOU_IR_CACHE_DIR;
    else process.env.YUANMOU_IR_CACHE_DIR = prevEnv;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v2.2.0 Module 2: client VI masterTemplate grafting, Appendix section/numbering & crossSlideAudit (TOC_SECTION_DRIFT / METRICS_LEDGER_CONFLICT)', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v220-m2-'));
  try {
    // 1) Create a custom client VI master .pptx (with custom canvas height 7500000 EMU to test proportional scaling)
    const masterDeck = resolveDeckToSceneGraph({
      contract: {
        schemaVersion: '2.2',
        brandLabel: 'CLIENT_VI_CORP',
        canvas: { widthPx: 1400, heightPx: 787.5, widthEmu: 13335000, heightEmu: 7500000 },
        palette: { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#E11D48' },
      },
      slides: [{
        schemaVersion: '2.2',
        slideIndex: 1,
        nodes: [{ id: 'm1', type: 'textbox', rect: { x: 40, y: 40, w: 400, h: 40 }, paragraphs: [{ runs: [{ text: 'Master Seed', fontSize: 18 }] }] }],
      }],
      fontRegistry: new FontRegistry(),
    });
    const masterBytes = await compileSceneGraphToPptx(masterDeck, { brandLabel: 'CLIENT_VI_CORP' });
    const workDir = path.join(tmp, 'work');
    mkdirSync(workDir, { recursive: true });
    const masterPath = path.join(workDir, 'client_master.pptx');
    writeFileSync(masterPath, masterBytes);

    // 2) Build 4 capsules: TOC, Section 1, Content (with budget), Appendix (with isAppendix: true)
    const deckJsonPath = path.join(workDir, 'deck.json');
    writeFileSync(deckJsonPath, JSON.stringify({
      schemaVersion: '2.2',
      brandLabel: 'CLIENT_VI_CORP',
      canvas: { widthPx: 1280, heightPx: 720 },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
      safeArea: { top: 40, right: 48, bottom: 36, left: 48 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB' },
      masterTemplate: { path: './client_master.pptx', coverLayoutIndex: 1, contentLayoutIndex: 2 },
      appendixNumbering: true,
      metricsLedger: { '总预算': '3200万' },
      slidesDir: './slides',
      pageOrder: ['p01_toc', 'p02_sec1', 'p03_budget', 'p04_app1'],
    }, null, 2));

    const pagesPath = path.join(workDir, 'pages.json');
    writeFileSync(pagesPath, JSON.stringify({
      schemaVersion: '2.2',
      metricsLedger: { '总预算': '3200万' },
      pages: [
        { pageId: 'p01_toc', slideIndex: 1, pageType: 'toc', title: '目录：市场洞察与增长策略' },
        { pageId: 'p02_sec1', slideIndex: 2, pageType: 'section', title: '一、市场洞察' },
        { pageId: 'p03_budget', slideIndex: 3, pageType: 'content', title: '媒介投放总预算 3200万 分配方案' },
        { pageId: 'p04_app1', slideIndex: 4, pageType: 'appendix', isAppendix: true, title: '附录：历史归因明细' },
      ],
    }, null, 2));

    const makeSlide = async (pid, pageType, text, isAppendix = false) => {
      const dir = path.join(workDir, 'slides', pid);
      mkdirSync(dir, { recursive: true });
      const lp = path.join(dir, 'layout.json');
      const dp = path.join(dir, 'data.json');
      writeFileSync(lp, JSON.stringify({
        schemaVersion: '2.2',
        slideIndex: 1,
        pageId: pid,
        pageType,
        isAppendix,
        nodes: [{ id: 't', slot: 'slot:title', type: 'textbox', rect: { x: 64, y: 64, w: 900, h: 56 }, paragraphs: [{ runs: [{ text: '占位', fontSize: 24, bold: true, color: '#0F172A' }] }] }],
      }, null, 2));
      writeFileSync(dp, JSON.stringify({ schemaVersion: '2.2', slots: { 'slot:title': text } }, null, 2));
      const r = await runCli(['build-slide', '--deck', deckJsonPath, '--layout', lp, '--data', dp, '--page', pid]);
      assert.equal(r.ok, true);
    };

    await makeSlide('p01_toc', 'toc', '01 市场洞察 | 02 增长策略');
    await makeSlide('p02_sec1', 'section', '市场洞察');
    await makeSlide('p03_budget', 'content', '本次全案总预算 3200万，聚焦小红书与抖音');
    await makeSlide('p04_app1', 'appendix', '附录明细表：媒介点位排期', true);

    const outPptx = path.join(tmp, 'output', 'master_grafted.pptx');
    const packRes = await runCli(['pack', '--deck', deckJsonPath, '--out', outPptx, '--strict-final']);
    assert.equal(packRes.ok, true);
    assert.ok(packRes.masterGraftReport, 'pack must report masterGraftReport');
    assert.ok(Math.abs(packRes.masterGraftReport.scaleFactor - (7500000 / 6858000)) < 0.001, 'must scale by master sldSz.cy / 6858000');

    const zip = await readZip(new Uint8Array(readFileSync(outPptx)));
    const presXml = decode(zip.get('ppt/presentation.xml'));
    assert.ok(presXml.includes('Appendix / 附录'), 'Appendix slides must be grouped in trailing Appendix / 附录 p14:section');
    const slide4Xml = decode(zip.get('ppt/slides/slide4.xml'));
    assert.ok(slide4Xml.includes('A-01'), 'appendixNumbering: true must inject A-01 badge');

    // 3) Cross-slide audit catches TOC_SECTION_DRIFT and METRICS_LEDGER_CONFLICT
    const driftAudit = runCrossSlideAudit({
      slides: [
        { pageId: 'p01', pageType: 'toc', title: '目录', text: '01 品牌背景 02 投放节奏' },
        { pageId: 'p02', pageType: 'section', title: '三、达人矩阵破局', text: '达人矩阵破局' },
        { pageId: 'p03', pageType: 'appendix', isAppendix: true, title: '附录：未列目录的备查表', text: '备查表' },
        { pageId: 'p04', pageType: 'content', title: '预算', text: '项目总预算 4500万 覆盖全渠道' },
      ],
      metricsLedger: { '总预算': '3200万' },
    });
    assert.equal(driftAudit.ok, false);
    assert.equal(driftAudit.tocDrift.length, 1, 'non-appendix missing section triggers TOC_SECTION_DRIFT while appendix is exempt');
    assert.equal(driftAudit.tocDrift[0].code, 'TOC_SECTION_DRIFT');
    assert.equal(driftAudit.metricsConflicts.length, 1);
    assert.equal(driftAudit.metricsConflicts[0].code, 'METRICS_LEDGER_CONFLICT');
    assert.equal(driftAudit.metricsConflicts[0].foundValue, '4500万');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v2.2.0 Module 3: vertical height:"auto" + 4 commercial vector macros (flywheel, concentric, quadrant, phone/browser frame)', async () => {
  // Validate slide data accepts quadrant [-1, 1] x/y & steps/rings without tripping layout-lock
  const dataCheck = validateSlideData({
    schemaVersion: '2.2',
    slots: {
      'slot:fw': { steps: [{ title: '种草' }, { title: '搜索' }, { title: '转化' }, { title: '复购' }] },
      'slot:quad': { items: [{ label: '核心爆品', x: 0.7, y: 0.8, size: 18 }, { label: '引流款', x: -0.5, y: 0.4, size: 12 }] },
    },
  });
  assert.equal(dataCheck.ok, true, `validateSlideData failed: ${dataCheck.errors.join('; ')}`);

  const ph = await generateWireframePlaceholderPng({ width: 300, height: 540, label: 'APP' });
  const mediaAssets = new Map([['demo.png', inspectImageBytes(ph.bytes, '.png')]]);

  const contract = {
    schemaVersion: '2.2',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', accent1: '#2563EB', accent2: '#0EA5E9', accent3: '#10B981', accent4: '#F59E0B' },
  };

  const slides = [
    {
      schemaVersion: '2.2',
      slideIndex: 1,
      nodes: [
        {
          id: 'auto_stack',
          type: 'stack',
          direction: 'vertical',
          gap: 12,
          rect: { x: 48, y: 48, w: 320, h: 400 },
          children: [
            {
              id: 'auto_txt_1',
              type: 'textbox',
              height: 'auto',
              minHeight: 28,
              paragraphs: [{ runs: [{ text: '这是一段会自动根据真实字体宽度折行并撑开容器高度的纵向流文本段落，不再需要手工试错像素高度。', fontSize: 14, color: '#0F172A' }] }],
            },
            {
              id: 'auto_txt_2',
              type: 'shape',
              height: 'auto',
              minHeight: 36,
              fill: '#EFF6FF',
              paragraphs: [{ runs: [{ text: '紧随其后的自适应卡片', fontSize: 13, color: '#1E40AF' }] }],
            },
          ],
        },
        {
          id: 'fw_1',
          type: 'flywheel',
          rect: { x: 400, y: 60, w: 360, h: 360 },
          centerLabel: '增长飞轮',
          steps: [{ title: '内容种草' }, { title: '搜索截流' }, { title: '直播转化' }, { title: '私域复购' }],
        },
        {
          id: 'phone_shot',
          type: 'image',
          src: 'demo.png',
          frame: 'phone',
          rect: { x: 840, y: 60, w: 220, h: 420 },
        },
      ],
    },
    {
      schemaVersion: '2.2',
      slideIndex: 2,
      nodes: [
        {
          id: 'cc_1',
          type: 'concentric',
          rect: { x: 48, y: 80, w: 460, h: 460 },
          rings: [{ title: '外圈：泛人群曝光' }, { title: '中圈：兴趣种草' }, { title: '核心：高价值会员' }],
        },
        {
          id: 'qd_1',
          type: 'quadrant',
          rect: { x: 560, y: 80, w: 640, h: 460 },
          xAxisLabel: '市场增速',
          yAxisLabel: '品牌渗透率',
          quadrantLabels: ['高潜明星', '核心现金牛', '观察培育', '防御收割'],
          items: [
            { label: '高端线', x: 0.65, y: 0.72, size: 22 },
            { label: '基础线', x: -0.4, y: -0.3, size: 16 },
          ],
        },
      ],
    },
  ];

  const resolvedDeck = resolveDeckToSceneGraph({ contract, slides, fontRegistry: new FontRegistry(), mediaAssets });
  const s1 = resolvedDeck.slides[0];
  const auto1 = s1.nodes.find((n) => n.id === 'auto_txt_1');
  const auto2 = s1.nodes.find((n) => n.id === 'auto_txt_2');
  assert.ok(auto1.box.hPx > 50, `height:"auto" must expand for multi-line text, got ${auto1.box.hPx}`);
  assert.ok(auto2.box.yPx >= auto1.box.yPx + auto1.box.hPx + 11, 'subsequent stack child must sit cleanly below expanded auto-height node');
  assert.ok(s1.nodes.some((n) => n.id === 'fw_1__hub'), 'flywheel macro must expand center hub node');
  assert.ok(s1.nodes.some((n) => n.id === 'phone_shot__bezel'), 'phone frame macro must emit bezel');

  const s2 = resolvedDeck.slides[1];
  assert.ok(s2.nodes.some((n) => n.id === 'cc_1__ring_0'), 'concentric macro must emit rings');
  assert.ok(s2.nodes.some((n) => n.id === 'qd_1__bubble_0'), 'quadrant macro must emit scatter items');

  const pptxBytes = await compileSceneGraphToPptx(resolvedDeck, { mediaAssets });
  const zip = await readZip(pptxBytes);
  assert.ok(decode(zip.get('ppt/slides/slide1.xml')).includes('增长飞轮'));
  assert.ok(decode(zip.get('ppt/slides/slide2.xml')).includes('高端线'));
});

test('v2.2.0 Module 4: native comments + hidden slide extraction, --sanitize --drop-hidden & FORBIDDEN_TERM_LEAK', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v220-m4-'));
  try {
    // 1) Build a 2-slide PPTX and inject a legacy comment, hidden show="0" on slide2, and dirty core.xml
    const deck = resolveDeckToSceneGraph({
      contract: { schemaVersion: '2.2', canvas: { widthPx: 1280, heightPx: 720 }, palette: { bg: '#FFFFFF' } },
      slides: [
        { schemaVersion: '2.2', slideIndex: 1, nodes: [{ id: 't1', type: 'textbox', rect: { x: 60, y: 60, w: 700, h: 50 }, paragraphs: [{ runs: [{ text: '正式提案页：品牌增长方案', fontSize: 24 }] }] }] },
        { schemaVersion: '2.2', slideIndex: 2, nodes: [{ id: 't2', type: 'textbox', rect: { x: 60, y: 60, w: 700, h: 50 }, paragraphs: [{ runs: [{ text: '隐藏草稿页：内部讨论备注', fontSize: 24 }] }] }] },
      ],
      fontRegistry: new FontRegistry(),
    });
    const baseBytes = await compileSceneGraphToPptx(deck);
    const zip = await readZip(baseBytes);

    // Mark slide2 hidden (show="0")
    const s2Xml = decode(zip.get('ppt/slides/slide2.xml')).replace('<p:sld ', '<p:sld show="0" ');
    zip.set('ppt/slides/slide2.xml', utf8Encode(s2Xml));

    // Inject commentAuthors + comment1 + slide1 rel
    zip.set('ppt/commentAuthors.xml', utf8Encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmAuthorLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cmAuthor id="0" name="张总监" initials="Z"/></p:cmAuthorLst>'));
    zip.set('ppt/comments/comment1.xml', utf8Encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cm authorId="0" dt="2026-12-01T10:00:00" idx="1"><p:pos x="100" y="100"/><p:text>这里请把ROI改成3.8x</p:text></p:cm></p:cmLst>'));
    const s1Rels = decode(zip.get('ppt/slides/_rels/slide1.xml.rels')).replace(
      '</Relationships>',
      '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments/comment1.xml"/></Relationships>',
    );
    zip.set('ppt/slides/_rels/slide1.xml.rels', utf8Encode(s1Rels));
    zip.set('docProps/core.xml', utf8Encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>InternalDraftUser</dc:creator><cp:lastModifiedBy>FormerAgency</cp:lastModifiedBy></cp:coreProperties>'));

    const dirtyPptxBytes = await writeZip([...zip.entries()].map(([name, data]) => ({ name, data })));
    const inspectRes = await inspectPptxTemplate(dirtyPptxBytes);
    assert.equal(inspectRes.totalCommentsCount, 1);
    assert.deepEqual(inspectRes.hiddenSlides, [2]);
    assert.equal(inspectRes.slides[0].comments[0].author, '张总监');
    assert.equal(inspectRes.slides[0].comments[0].text, '这里请把ROI改成3.8x');
    assert.equal(inspectRes.slides[1].hidden, true);

    // 2) mount -> checkout -> apply --sanitize --drop-hidden
    const dirtyPath = path.join(tmp, 'dirty.pptx');
    const mountWork = path.join(tmp, 'mounted');
    writeFileSync(dirtyPath, dirtyPptxBytes);

    const mountRes = await runCli(['mount', '--in', dirtyPath, '--work', mountWork]);
    assert.equal(mountRes.totalCommentsCount, 1);
    assert.deepEqual(mountRes.hiddenSlides, [2]);

    const co1 = await runCli(['checkout', '--work', mountWork, '--page', '1']);
    assert.equal(co1.comments.length, 1);
    assert.equal(co1.comments[0].text, '这里请把ROI改成3.8x');

    const patchPath = path.join(mountWork, 'p1_patch.json');
    writeFileSync(patchPath, JSON.stringify({
      textPatches: [{ targetId: co1.textAnchors[0].name, paragraphs: ['正式提案页：ROI 提升至 3.8x'] }],
    }, null, 2));

    const cleanOut = path.join(tmp, 'clean_pitch.pptx');
    const applyRes = await runCli([
      'apply', '--work', mountWork, '--page', '1', '--patch', patchPath, '--out', cleanOut,
      '--sanitize', '--drop-hidden', '--brand-label', 'YUANMOU_CLEAN',
    ]);
    assert.equal(applyRes.ok, true);
    assert.equal(applyRes.slideCount, 1, 'hidden slide2 must be dropped');
    assert.ok(applyRes.sanitizeReport.commentsRemovedCount >= 1);

    const cleanZip = await readZip(new Uint8Array(readFileSync(cleanOut)));
    assert.equal([...cleanZip.keys()].some((k) => k.includes('comments')), false, 'all comment XMLs must be purged');
    const cleanCore = decode(cleanZip.get('docProps/core.xml'));
    assert.ok(cleanCore.includes('YUANMOU_CLEAN') && !cleanCore.includes('InternalDraftUser'), 'core.xml metadata must be reset');

    // 3) pack --strict-final blocks FORBIDDEN_TERM_LEAK
    const workDir = path.join(tmp, 'forbid-work');
    const sDir = path.join(workDir, 'slides', 'p01');
    mkdirSync(sDir, { recursive: true });
    const deckJson = path.join(workDir, 'deck.json');
    writeFileSync(deckJson, JSON.stringify({
      schemaVersion: '2.2',
      canvas: { widthPx: 1280, heightPx: 720 },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
      safeArea: { top: 40, right: 48, bottom: 36, left: 48 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB' },
      forbiddenTerms: ['竞品机密代号'],
      slidesDir: './slides',
      pageOrder: ['p01'],
    }, null, 2));
    writeFileSync(path.join(sDir, 'layout.json'), JSON.stringify({
      schemaVersion: '2.2',
      slideIndex: 1,
      pageId: 'p01',
      nodes: [{ id: 't', slot: 'slot:t', type: 'textbox', rect: { x: 40, y: 40, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '占位', fontSize: 20 }] }] }],
    }, null, 2));
    writeFileSync(path.join(sDir, 'data.json'), JSON.stringify({
      schemaVersion: '2.2',
      slots: { 'slot:t': '本页意外遗留了竞品机密代号文案' },
    }, null, 2));
    await runCli(['build-slide', '--deck', deckJson, '--layout', path.join(sDir, 'layout.json'), '--data', path.join(sDir, 'data.json'), '--page', 'p01']);
    const forbidPack = await runCli(['pack', '--deck', deckJson, '--out', path.join(tmp, 'forbid.pptx'), '--strict-final']);
    assert.equal(forbidPack.ok, false);
    assert.equal(forbidPack.errorCode, 'FORBIDDEN_TERM_LEAK');
    assert.equal(forbidPack.forbiddenTermLeaks[0].term, '竞品机密代号');
    process.exitCode = 0;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v2.2.0 Module 5: .blobs/ content-addressed pool, strict-final >=6 slides blind-eval lock & AST grpSp+schemeClr schematic PNG', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v220-m5-'));
  try {
    const workDir = path.join(tmp, 'work');
    mkdirSync(workDir, { recursive: true });
    const imgPath = path.join(workDir, 'hero_sample.png');
    writeFileSync(imgPath, makeSolidPng(480, 270, 37, 99, 235));

    const pageIds = ['p01', 'p02', 'p03', 'p04', 'p05', 'p06'];
    const deckJson = path.join(workDir, 'deck.json');
    writeFileSync(deckJson, JSON.stringify({
      schemaVersion: '2.2',
      canvas: { widthPx: 1280, heightPx: 720 },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
      safeArea: { top: 40, right: 48, bottom: 36, left: 48 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB' },
      slidesDir: './slides',
      pageOrder: pageIds,
    }, null, 2));

    for (let i = 0; i < pageIds.length; i++) {
      const pid = pageIds[i];
      const sDir = path.join(workDir, 'slides', pid);
      mkdirSync(sDir, { recursive: true });
      const lp = path.join(sDir, 'layout.json');
      const dp = path.join(sDir, 'data.json');
      writeFileSync(lp, JSON.stringify({
        schemaVersion: '2.2',
        slideIndex: i + 1,
        pageId: pid,
        nodes: [
          { id: 't', slot: 'slot:t', type: 'textbox', rect: { x: 48, y: 40, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '占位', fontSize: 24, bold: true, color: '#0F172A' }] }] },
          ...(i === 0 ? [{ id: 'img', slot: 'slot:img', type: 'image', rect: { x: 48, y: 120, w: 480, h: 270 } }] : []),
        ],
      }, null, 2));
      writeFileSync(dp, JSON.stringify({
        schemaVersion: '2.2',
        slots: { 'slot:t': `第 ${i + 1} 页核心结论`, ...(i === 0 ? { 'slot:img': imgPath } : {}) },
      }, null, 2));
      const b = await runCli(['build-slide', '--deck', deckJson, '--layout', lp, '--data', dp, '--page', pid]);
      assert.equal(b.ok, true);
    }

    // Verify capsule.json uses .blobs/ reference instead of inline base64
    const cap1Path = path.join(workDir, 'slides', 'p01', 'capsule.json');
    const cap1 = JSON.parse(readFileSync(cap1Path, 'utf8'));
    assert.ok(cap1.media[0].blobPath && cap1.media[0].blobPath.startsWith('.blobs/'), 'media must use .blobs/ content-addressed pool');
    assert.equal(cap1.media[0].base64, undefined, 'capsule.json must not inline base64');
    assert.ok(statSync(cap1Path).size < 15360, 'capsule.json must be < 15 KB');

    // Verify pack --strict-final blocks >= 6 slides when FIDELITY.md is omitted
    const outPptx = path.join(tmp, 'output', 'six_slides.pptx');
    const blocked = await runCli(['pack', '--deck', deckJson, '--out', outPptx, '--strict-final']);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.stage, 'fidelity-gate');
    assert.equal(blocked.blindEval.trigger, true);
    process.exitCode = 0;

    // Verify waiver --blind-audit-host-unsupported allows packing and hydrates .blobs/ into ppt/media/
    const waived = await runCli(['pack', '--deck', deckJson, '--out', outPptx, '--strict-final', '--blind-audit-host-unsupported']);
    assert.equal(waived.ok, true);
    assert.equal(waived.fidelityAudit.status, 'host-unsupported-waiver');
    const zip = await readZip(new Uint8Array(readFileSync(outPptx)));
    assert.ok([...zip.keys()].some((k) => k.startsWith('ppt/media/media')), 'blobs must be hydrated into ppt/media/*');

    // Verify AST-based renderSlideXmlToSchematicPng penetrates <p:grpSp> and resolves <a:schemeClr>
    const grpSlideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:cSld>
          <p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg>
          <p:spTree>
            <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
            <p:grpSpPr/>
            <p:grpSp>
              <p:nvGrpSpPr><p:cNvPr id="2" name="G1"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
              <p:grpSpPr><a:xfrm><a:off x="952500" y="952500"/><a:ext cx="3810000" cy="1905000"/><a:chOff x="0" y="0"/><a:chExt cx="3810000" cy="1905000"/></a:xfrm></p:grpSpPr>
              <p:sp>
                <p:nvSpPr><p:cNvPr id="3" name="Card"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
                <p:spPr>
                  <a:xfrm><a:off x="0" y="0"/><a:ext cx="3810000" cy="1905000"/></a:xfrm>
                  <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                  <a:solidFill><a:schemeClr val="accent1"/></a:solidFill>
                </p:spPr>
              </p:sp>
            </p:grpSp>
          </p:spTree>
        </p:cSld>
      </p:sld>`;
    const pngBytes = renderSlideXmlToSchematicPng(grpSlideXml, 1280, 720, { accent1: '#FF2442' });
    const img = decodePng(pngBytes);
    // Center of grouped shape is at x = (100 + 200)/1280 * 640 = 150, y = (100 + 100)/720 * 360 = 100
    const idx = (100 * img.width + 150) * 4;
    assert.equal(img.rgba[idx], 0xFF, 'AST schematic PNG must penetrate <p:grpSp> and resolve <a:schemeClr val="accent1"> red channel');
    assert.equal(img.rgba[idx + 1], 0x24, 'green channel');
    assert.equal(img.rgba[idx + 2], 0x42, 'blue channel');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
