import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  validatePagesPlan,
  validateSlideIR,
  bindDataToLayout,
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  readZip,
  FontRegistry,
  generateWireframePlaceholderPng,
  inspectImageBytes,
} from '../packages/pptx-core/index.mjs';
import { runCli } from '../packages/pptx-cli/src/cli/deck.mjs';
import { runProviderCli, assignSharedLayoutGroups } from '../packages/pptx-cli/src/cli/provider.mjs';
import { searchSlidesV2 } from '../packages/pptx-cli/src/providers/sqlite-v2.mjs';
import { encodePng, decodePng } from '../packages/pptx-cli/src/vision/compare.mjs';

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

test('v2.1.1 Bug 1 & Bug 3: validate-plan 2.1, build-slide --compare, cached pack --pdf/--ref-dir/--fidelity, palette->theme1, srgb colorLock, roundRect adj & table bandRow=0', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v211-b13-'));
  try {
    // 1) validatePagesPlan & validateSlideIR accept schemaVersion "2.1"
    const planCheck = validatePagesPlan({
      schemaVersion: '2.1',
      deckTitle: 'v2.1.1 验收提案',
      copyPolicy: 'distill',
      pages: [{
        slideIndex: 1,
        pageType: 'cover',
        pageRole: '策略规划',
        archetype: 'hero_statement',
        title: '核心结论',
        topology: { nodeCount: 1, verticalLayers: 1, usesTable: false },
      }],
    });
    assert.equal(planCheck.ok, true, `validatePagesPlan 2.1 failed: ${planCheck.errors.join('; ')}`);

    const irCheck = validateSlideIR({
      schemaVersion: '2.1',
      phase: 'phase2',
      mode: 'compose',
      slideIndex: 1,
      nodes: [{ id: 't1', type: 'textbox', rect: { x: 64, y: 60, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: 'Hello' }] }] }],
    });
    assert.equal(irCheck.ok, true, `validateSlideIR 2.1 failed: ${irCheck.errors.join('; ')}`);

    // 2) Default colorLock='srgb' vs 'theme', roundRect image adj, table bandRow="0"
    const ph = await generateWireframePlaceholderPng({ width: 320, height: 180, label: 'IMG' });
    const mediaAssets = new Map([['shot.png', inspectImageBytes(ph.bytes, '.png')]]);
    const baseSlide = {
      schemaVersion: '2.1',
      slideIndex: 1,
      nodes: [
        { id: 'box1', type: 'shape', rect: { x: 60, y: 60, w: 300, h: 60 }, fill: 'theme:accent1', paragraphs: [{ runs: [{ text: '品牌色块', fontSize: 16, color: '#FFFFFF' }] }] },
        { id: 'img1', type: 'image', src: 'shot.png', rect: { x: 60, y: 150, w: 320, h: 180 }, radius: 18 },
        { id: 'tbl1', type: 'table', rect: { x: 420, y: 150, w: 500, h: 180 }, columns: ['1fr', '1fr'], rows: [['项目', '数值'], ['曝光', '120万']] },
      ],
    };
    const contractSrgb = {
      schemaVersion: '2.1',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#FF2442' },
    };
    const deckSrgb = resolveDeckToSceneGraph({ contract: contractSrgb, slides: [baseSlide], fontRegistry: new FontRegistry(), mediaAssets });
    const pptxSrgb = await compileSceneGraphToPptx(deckSrgb, { mediaAssets });
    const zipSrgb = await readZip(pptxSrgb);
    const s1Srgb = decode(zipSrgb.get('ppt/slides/slide1.xml'));
    assert.ok(s1Srgb.includes('<a:srgbClr val="FF2442"'), 'default colorLock="srgb" must emit <a:srgbClr>');
    assert.ok(!s1Srgb.includes('<a:schemeClr val="accent1"'), 'default colorLock="srgb" must not emit <a:schemeClr>');
    assert.ok(s1Srgb.includes('<a:gd name="adj" fmla="val '), 'roundRect image must emit <a:gd name="adj">');
    assert.ok(s1Srgb.includes('bandRow="0"'), 'table must emit bandRow="0"');

    // 3) Full build-slide --compare -> pack --pdf --ref-dir --fidelity with palette->theme1.xml & cache hit
    const workDir = path.join(tmp, 'work');
    const s1Dir = path.join(workDir, 'slides', 'p01_cover');
    const refsDir = path.join(workDir, 'refs');
    mkdirSync(s1Dir, { recursive: true });
    mkdirSync(refsDir, { recursive: true });

    const contractPath = path.join(workDir, 'deck_contract.json');
    writeFileSync(contractPath, JSON.stringify({
      schemaVersion: '2.1',
      brandLabel: 'YUANMOU',
      canvas: { widthPx: 1280, heightPx: 720 },
      safeArea: { top: 40, right: 48, bottom: 36, left: 48 },
      palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', accent1: '#FF2442', accent2: '#2563EB' },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
    }, null, 2));

    writeFileSync(path.join(refsDir, 'p01_cover.png'), makeSolidPng(320, 180, 240, 244, 248));

    const layoutPath = path.join(s1Dir, 'layout.json');
    const dataPath = path.join(s1Dir, 'data.json');
    writeFileSync(layoutPath, JSON.stringify({
      schemaVersion: '2.1',
      slideIndex: 1,
      pageId: 'p01_cover',
      pageType: 'cover',
      nodes: [
        { id: 'hdr', slot: 'slot:title', type: 'textbox', rect: { x: 64, y: 60, w: 900, h: 56 }, paragraphs: [{ runs: [{ text: '占位', fontSize: 28, bold: true, color: '#0F172A' }] }] },
      ],
    }, null, 2));
    writeFileSync(dataPath, JSON.stringify({
      schemaVersion: '2.1',
      slots: { 'slot:title': { text: 'Q4 全域增长战略提案' } },
    }, null, 2));

    const buildRes = await runCli([
      'build-slide',
      '--contract', contractPath,
      '--layout', layoutPath,
      '--data', dataPath,
      '--page', 'p01_cover',
      '--out', path.join(s1Dir, 'capsule.json'),
      '--compare',
      '--ref-dir', refsDir,
      '--qa-dir', path.join(workDir, 'qa'),
      '--compare-pdf', path.join(tmp, 'output', 'compare_p01_cover.pdf'),
    ]);
    assert.equal(buildRes.ok, true);
    assert.ok(buildRes.compare, 'build-slide --compare must return compare artifacts');
    assert.ok(existsSync(buildRes.compare.renderedPngPath), 'rendered.png must be cached in slide dir');
    assert.ok(existsSync(buildRes.compare.comparePngPath), 'compare_p01_cover.png must exist');
    assert.ok(existsSync(buildRes.compare.comparePdfPath), 'compare_p01_cover.pdf must exist');
    assert.ok(decode(readFileSync(buildRes.compare.comparePdfPath)).startsWith('%PDF-'));

    const manifestPath = path.join(workDir, 'deck_manifest.json');
    writeFileSync(manifestPath, JSON.stringify({
      schemaVersion: '2.1',
      contractPath: './deck_contract.json',
      slidesDir: './slides',
      pageOrder: ['p01_cover'],
    }, null, 2));

    const outPptx = path.join(tmp, 'output', 'final.pptx');
    const outPdf = path.join(tmp, 'output', 'compare.pdf');
    // v2.2.0: --strict-final with --ref-dir blocks without FIDELITY.md, returning renderSha256
    const blockedRes = await runCli([
      'pack',
      '--manifest', manifestPath,
      '--out', outPptx,
      '--strict-final',
      '--pdf', outPdf,
      '--ref-dir', refsDir,
      '--qa-dir', path.join(workDir, 'qa'),
    ]);
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.stage, 'fidelity-gate');
    assert.ok(blockedRes.renderSha256 && blockedRes.renderSha256.length === 64);
    process.exitCode = 0;

    // Draft pack (without --strict-final) writes PPTX & reuses cached rendered.png
    const packRes = await runCli([
      'pack',
      '--manifest', manifestPath,
      '--out', outPptx,
      '--pdf', outPdf,
      '--ref-dir', refsDir,
      '--qa-dir', path.join(workDir, 'qa'),
    ]);
    assert.equal(packRes.ok, true);
    assert.equal(packRes.cacheHits, 1, 'pack --pdf must reuse cached rendered.png from build-slide --compare');
    assert.equal(packRes.compareSheets.length, 1);
    assert.equal(packRes.compareSheets[0].refPngPath, path.join(refsDir, 'p01_cover.png'));
    assert.ok(packRes.renderSha256 && packRes.renderSha256.length === 64);
    assert.ok(decode(readFileSync(outPdf)).startsWith('%PDF-'));

    // Verify contract.palette synced into ppt/theme/theme1.xml
    const packedZip = await readZip(new Uint8Array(readFileSync(outPptx)));
    const themeXml = decode(packedZip.get('ppt/theme/theme1.xml'));
    assert.ok(themeXml.includes('val="FF2442"'), 'pack must sync contract.palette.accent1 into ppt/theme/theme1.xml');

    // Verify --fidelity gate validates Render-SHA256
    const fidelityPath = path.join(workDir, 'FIDELITY.md');
    writeFileSync(fidelityPath, `Score: 90/100\nP0: 0\nRound: 1\nRender-SHA256: ${packRes.renderSha256}\n`, 'utf8');
    const packFidOk = await runCli([
      'pack',
      '--manifest', manifestPath,
      '--out', outPptx,
      '--strict-final',
      '--pdf', outPdf,
      '--ref-dir', refsDir,
      '--qa-dir', path.join(workDir, 'qa'),
      '--fidelity', fidelityPath,
    ]);
    assert.equal(packFidOk.ok, true);
    assert.equal(packFidOk.fidelityAudit.passed, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v2.1.1 Bug 2: mount -> checkout -> apply --compare with chartPatches dual-writes .xlsx & preserves untouched slides byte-for-byte', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v211-b2-'));
  try {
    const contract = {
      schemaVersion: '2.1',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB' },
    };
    const resolvedDeck = resolveDeckToSceneGraph({
      contract,
      slides: [
        {
          schemaVersion: '2.1',
          slideIndex: 1,
          nodes: [{ id: 's1_t', type: 'textbox', rect: { x: 64, y: 60, w: 800, h: 54 }, paragraphs: [{ runs: [{ text: '封面页原封不动', fontSize: 28, bold: true, color: '#0F172A' }] }] }],
        },
        {
          schemaVersion: '2.1',
          slideIndex: 2,
          nodes: [
            { id: 's2_t', type: 'textbox', rect: { x: 64, y: 40, w: 800, h: 48 }, paragraphs: [{ runs: [{ text: '旧季度数据标题', fontSize: 24, bold: true, color: '#0F172A' }] }] },
            { id: 's2_chart', type: 'chart', chartType: 'bar', rect: { x: 64, y: 120, w: 680, h: 360 }, categories: ['Q1', 'Q2'], series: [{ name: '营收', values: [100, 150] }] },
          ],
        },
      ],
      fontRegistry: new FontRegistry(),
    });
    const baseBytes = await compileSceneGraphToPptx(resolvedDeck);
    const baseZip = await readZip(baseBytes);
    const origSlide1Bytes = baseZip.get('ppt/slides/slide1.xml');

    const srcPptx = path.join(tmp, 'source.pptx');
    const mountWork = path.join(tmp, 'mounted');
    writeFileSync(srcPptx, baseBytes);

    await runCli(['mount', '--in', srcPptx, '--work', mountWork]);
    const co = await runCli(['checkout', '--work', mountWork, '--page', '2', '--out', path.join(mountWork, 'p02.json')]);
    assert.ok(existsSync(co.beforeSnapshotPath), 'checkout must snapshot before.png');

    const patchPath = path.join(mountWork, 'p02_patch.json');
    writeFileSync(patchPath, JSON.stringify({
      textPatches: [{ targetId: co.textAnchors[0].name, paragraphs: ['新季度增长 260%'] }],
      chartPatches: [{ categories: ['Q3', 'Q4'], series: [{ name: '新营收', values: [220, 360] }] }],
    }, null, 2));

    const updatedPptx = path.join(tmp, 'updated.pptx');
    const applyRes = await runCli([
      'apply',
      '--work', mountWork,
      '--page', co.pageId,
      '--patch', patchPath,
      '--out', updatedPptx,
      '--compare',
    ]);
    assert.equal(applyRes.ok, true);
    assert.ok(applyRes.compare && existsSync(applyRes.compare.comparePngPath) && existsSync(applyRes.compare.comparePdfPath));

    const outZip = await readZip(new Uint8Array(readFileSync(updatedPptx)));
    // Slide 1 untouched byte-for-byte
    assert.deepEqual(outZip.get('ppt/slides/slide1.xml'), origSlide1Bytes);
    // Slide 2 text & chart updated
    assert.ok(decode(outZip.get('ppt/slides/slide2.xml')).includes('新季度增长 260%'));
    const chartXml = decode(outZip.get('ppt/charts/chart1.xml'));
    assert.ok(chartXml.includes('新营收') && chartXml.includes('360'));
    // Embedded .xlsx dual-written!
    const xlsxKey = [...outZip.keys()].find((k) => /^ppt\/embeddings\/.*\.xlsx$/i.test(k));
    assert.ok(xlsxKey, 'embedded xlsx must exist');
    const xlsxZip = await readZip(outZip.get(xlsxKey));
    const sheetXml = decode(xlsxZip.get('xl/worksheets/sheet1.xml'));
    assert.ok(sheetXml.includes('新营收') && sheetXml.includes('360'), 'embedded xlsx sheet1.xml must be dual-written with new chart data');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v2.1.1 Bug 4: SQLite pages.transferability + --vector-only + collect-assets .pptx media extraction & white-BG/low-res detection', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v211-b4-'));
  try {
    // 1) Real SQLite pages table with transferability column
    const dbPath = path.join(tmp, 'pages.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        aesthetic_tier REAL,
        full_sha256 TEXT,
        page_type TEXT,
        has_logic_structure INTEGER,
        image_slots INTEGER,
        text_slots INTEGER,
        page_role TEXT,
        archetype TEXT,
        diagram_family TEXT,
        tone_chrome TEXT,
        transferability TEXT
      );
    `);
    const ins = db.prepare(`INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('CP_VEC_UNI', 4.5, 'dk_a', '正文页', 1, 0, 5, '策略拆解', 'cards_grid', 'matrix_grid', 'light', 'universal');
    ins.run('CP_VEC_SCENE', 5.0, 'dk_b', '正文页', 1, 0, 5, '策略拆解', 'cards_grid', 'matrix_grid', 'light', 'scene_specific');
    ins.run('CP_IMG_UNI', 5.0, 'dk_c', '正文页', 1, 2, 5, '策略拆解', 'cards_grid', 'matrix_grid', 'light', 'universal');
    db.close();

    const vecRes = searchSlidesV2(dbPath, { pageType: 'content', archetype: 'cards_grid', vectorOnly: true, limit: 5 });
    assert.equal(vecRes.capabilities.hasTransferability, true);
    assert.ok(vecRes.candidates.every((c) => c.imageSlots === 0), '--vector-only must exclude image_slots > 0');
    assert.equal(vecRes.candidates[0].slideId, 'CP_VEC_UNI', 'universal transferability must outrank scene_specific under --vector-only');
    assert.equal(vecRes.candidates[0].transferabilityLabel, 'universal');
    assert.equal(vecRes.candidates[0].transferability, 5);

    // 2) collect-assets on .pptx file: extract ppt/media/* + white_bg_product + low_res_warn
    const whiteProductPng = makeSolidPng(200, 200, 255, 255, 255); // pure white 4 corners + <400px short edge
    const darkHeroPng = makeSolidPng(800, 450, 15, 23, 42);        // dark corners + >=400px short edge
    const mediaAssets = new Map([
      ['prod.png', inspectImageBytes(whiteProductPng, '.png')],
      ['hero.png', inspectImageBytes(darkHeroPng, '.png')],
    ]);
    const deck = resolveDeckToSceneGraph({
      contract: { schemaVersion: '2.1', canvas: { widthPx: 1280, heightPx: 720 }, palette: { bg: '#FFFFFF' } },
      slides: [{
        schemaVersion: '2.1',
        slideIndex: 1,
        nodes: [
          { id: 'p1', type: 'image', src: 'prod.png', rect: { x: 40, y: 40, w: 200, h: 200 } },
          { id: 'p2', type: 'image', src: 'hero.png', rect: { x: 300, y: 40, w: 600, h: 338 } },
        ],
      }],
      fontRegistry: new FontRegistry(),
      mediaAssets,
    });
    const pptxPath = path.join(tmp, 'client_assets.pptx');
    writeFileSync(pptxPath, await compileSceneGraphToPptx(deck, { mediaAssets }));

    const manifestOut = path.join(tmp, 'work', 'asset_manifest.json');
    const colRes = await runCli(['collect-assets', '--dir', pptxPath, '--out', manifestOut]);
    assert.equal(colRes.totalCount, 2);
    assert.equal(colRes.whiteBgProductCount, 1);
    assert.equal(colRes.lowResWarnCount, 1);
    const whiteItem = colRes.assets.find((a) => a.white_bg_product);
    const darkItem = colRes.assets.find((a) => !a.white_bg_product);
    assert.ok(whiteItem && whiteItem.low_res_warn === true);
    assert.ok(darkItem && darkItem.low_res_warn === false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v2.1.1 Mechanism 1: Consecutive Demo & Section sharedLayoutGroup grouping, merged selection_board.html row & shared layoutPath in plan-workers', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v211-m1-'));
  try {
    const pagesPlan = {
      schemaVersion: '2.1',
      deckTitle: '连续 Demo 共版测试',
      pages: [
        { pageId: 'p01_sec1', slideIndex: 1, pageType: 'section', pageRole: '章节过渡', archetype: 'section_divider', title: '一、市场洞察' },
        { pageId: 'p02_ins', slideIndex: 2, pageType: 'content', pageRole: '市场洞察', archetype: 'cards_grid', title: '普通洞察页 1' },
        { pageId: 'p03_str', slideIndex: 3, pageType: 'content', pageRole: '策略拆解', archetype: 'cards_grid', title: '普通策略页 2' },
        { pageId: 'p04_sec2', slideIndex: 4, pageType: 'section', pageRole: '章节过渡', archetype: 'section_divider', title: '二、达人内容 Demo' },
        { pageId: 'p05_demo1', slideIndex: 5, pageType: 'content', pageRole: '内容示例', archetype: 'case_showcase', imageSlotsNeeded: 2, imageOrientation: 'portrait', title: '小红书种草 Demo 1' },
        { pageId: 'p06_demo2', slideIndex: 6, pageType: 'content', pageRole: '内容示例', archetype: 'case_showcase', imageSlotsNeeded: 2, imageOrientation: 'portrait', title: '小红书种草 Demo 2' },
        { pageId: 'p07_demo3', slideIndex: 7, pageType: 'content', pageRole: '内容示例', archetype: 'case_showcase', imageSlotsNeeded: 2, imageOrientation: 'portrait', title: '小红书种草 Demo 3' },
      ],
    };

    const grouped = assignSharedLayoutGroups(pagesPlan.pages);
    // Normal insight/strategy pages are NEVER grouped
    assert.equal(grouped[1].sharedLayoutGroup, undefined);
    assert.equal(grouped[2].sharedLayoutGroup, undefined);
    // Section pages share grp_section
    assert.equal(grouped[0].sharedLayoutGroup, 'grp_section');
    assert.equal(grouped[3].sharedLayoutGroup, 'grp_section');
    // Consecutive 3 Demo pages share grp_demo_5_7
    assert.equal(grouped[4].sharedLayoutGroup, 'grp_demo_5_7');
    assert.equal(grouped[5].sharedLayoutGroup, 'grp_demo_5_7');
    assert.equal(grouped[6].sharedLayoutGroup, 'grp_demo_5_7');

    const planPath = path.join(tmp, 'pages.json');
    const boardPath = path.join(tmp, 'selection_board.html');
    const candPath = path.join(tmp, 'batch_candidates.json');
    writeFileSync(planPath, JSON.stringify({ ...pagesPlan, pages: grouped }, null, 2));

    await runProviderCli(['batch-search', '--plan', planPath, '--out', candPath, '--board', boardPath, '--no-previews']);
    const html = readFileSync(boardPath, 'utf8');
    assert.ok(html.includes('P5–P7'), 'selection_board.html must show merged P5–P7 range');
    assert.ok(html.includes('连续 Demo 统一版式 · 共 3 页'), 'selection_board.html must show merged demo badge');
    assert.ok(html.includes('[拆开单独选]'), 'selection_board.html must include split toggle button');

    const workerPlan = await runCli(['plan-workers', '--plan', planPath, '--out', path.join(tmp, 'workers.json')]);
    const allWorkers = workerPlan.waves.flatMap((w) => w.workers);
    const wDemoGroup = allWorkers.find((w) => w.pageId === 'p05_demo1');
    assert.ok(wDemoGroup, 'lead worker for shared demo group must exist');
    assert.equal(wDemoGroup.layoutPath, 'YuanMouPPT/slides/p05_demo1/layout.json');
    assert.ok(Array.isArray(wDemoGroup.pages) && wDemoGroup.pages.length === 3, 'shared demo group must be packed into 1 single worker');
    const wDemo3 = wDemoGroup.pages.find((p) => p.pageId === 'p07_demo3');
    assert.equal(wDemo3.layoutPath, 'YuanMouPPT/slides/p05_demo1/layout.json', 'shared demo group members must reuse lead layout.json');
    assert.equal(wDemo3.dataPath, 'YuanMouPPT/slides/p07_demo3/data.json');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('v2.1.1 Mechanism 2: Compile-time anti-hallucination guards, peerSyncGroup uniform shrink & role="decor" auto-contrast exemption', () => {
  // 1) MISSING_REQUIRED_SLOT
  const layoutReq = {
    schemaVersion: '2.1',
    slideIndex: 1,
    nodes: [
      { id: 't1', slot: 'slot:title', type: 'textbox', rect: { x: 40, y: 40, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '模板占位标题', fontSize: 24 }] }] },
      { id: 'opt1', slot: 'slot:subtitle', optional: true, type: 'textbox', rect: { x: 40, y: 100, w: 600, h: 36 }, paragraphs: [{ runs: [{ text: '可选副标题', fontSize: 14 }] }] },
    ],
  };
  assert.throws(() => bindDataToLayout(layoutReq, { schemaVersion: '2.1', slots: {} }), /MISSING_REQUIRED_SLOT/);

  // 2) optional: true + null prunes node
  const pruned = bindDataToLayout(layoutReq, { schemaVersion: '2.1', slots: { 'slot:title': '真实标题', 'slot:subtitle': null } });
  assert.equal(pruned.nodes.length, 1);
  assert.equal(pruned.nodes[0].id, 't1');

  // 3) valueKind: "metric_number" rejects non-numeric text unless authorizedGaps or [待补充：...]
  const layoutMetric = {
    schemaVersion: '2.1',
    slideIndex: 1,
    nodes: [
      { id: 'kpi1', slot: 'slot:roi', valueKind: 'metric_number', type: 'textbox', rect: { x: 40, y: 40, w: 200, h: 48 }, paragraphs: [{ runs: [{ text: '0%', fontSize: 28 }] }] },
    ],
  };
  assert.throws(() => bindDataToLayout(layoutMetric, { schemaVersion: '2.1', slots: { 'slot:roi': '大幅提升' } }), /METRIC_NUMBER_REQUIRED/);
  assert.throws(() => bindDataToLayout(layoutMetric, { schemaVersion: '2.1', slots: { 'slot:roi': '[待补充：历史ROI]' } }), /METRIC_NUMBER_REQUIRED/);
  assert.doesNotThrow(() => bindDataToLayout(layoutMetric, { schemaVersion: '2.1', slots: { 'slot:roi': '3.8x' } }));
  assert.doesNotThrow(() => bindDataToLayout(layoutMetric, { schemaVersion: '2.1', slots: { 'slot:roi': '[待补充：历史ROI]' }, authorizedGaps: ['历史ROI'] }));
  assert.doesNotThrow(() => bindDataToLayout(layoutMetric, { schemaVersion: '2.1', slots: { 'slot:roi': '待客户确认' }, authorizedGaps: ['slot:roi'] }));

  // 4) UNSLOTTED_STATIC_TEXT_LEAK blocks non-decor CJK text, allows role="decor"
  const layoutLeak = {
    schemaVersion: '2.1',
    slideIndex: 1,
    nodes: [
      { id: 'leak', type: 'textbox', rect: { x: 40, y: 40, w: 300, h: 40 }, paragraphs: [{ runs: [{ text: '遗留模板文案', fontSize: 14 }] }] },
    ],
  };
  assert.throws(() => bindDataToLayout(layoutLeak, { schemaVersion: '2.1', slots: {} }), /UNSLOTTED_STATIC_TEXT_LEAK/);
  const layoutDecor = {
    schemaVersion: '2.1',
    slideIndex: 1,
    nodes: [
      { id: 'wm', role: 'decor', type: 'textbox', rect: { x: 40, y: 40, w: 300, h: 80 }, paragraphs: [{ runs: [{ text: '装饰水印', fontSize: 48, color: 'auto' }] }] },
    ],
  };
  assert.doesNotThrow(() => bindDataToLayout(layoutDecor, { schemaVersion: '2.1', slots: {} }));

  // 5) peerSyncGroup uniform font-size shrink + role="decor" exempt from auto-contrast override
  const contract = {
    schemaVersion: '2.1',
    autoFix: true,
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#0F172A', textPrimary: '#1E293B' },
  };
  const slide = {
    schemaVersion: '2.1',
    slideIndex: 1,
    background: '#0F172A',
    nodes: [
      {
        id: 'card_short',
        type: 'textbox',
        peerSyncGroup: 'cards_body',
        rect: { x: 40, y: 100, w: 240, h: 72 },
        paragraphs: [{ runs: [{ text: '短句卡片内容', fontSize: 15, color: '#FFFFFF' }] }],
      },
      {
        id: 'card_tight',
        type: 'textbox',
        peerSyncGroup: 'cards_body',
        rect: { x: 320, y: 100, w: 240, h: 72 },
        paragraphs: [{ runs: [{ text: '这是一段刚好轻微超出高度十几个百分点需要自动缩字同步的同级卡片核心说明文字内容', fontSize: 15, color: '#FFFFFF' }] }],
      },
      {
        id: 'decor_num',
        role: 'decor',
        type: 'textbox',
        rect: { x: 900, y: 40, w: 200, h: 100 },
        paragraphs: [{ runs: [{ text: '01', fontSize: 60, color: 'auto' }] }],
      },
    ],
  };
  const resolved = resolveDeckToSceneGraph({ contract, slides: [slide], fontRegistry: new FontRegistry() }).slides[0];
  const nShort = resolved.nodes.find((n) => n.id === 'card_short');
  const nTight = resolved.nodes.find((n) => n.id === 'card_tight');
  const nDecor = resolved.nodes.find((n) => n.id === 'decor_num');
  assert.equal(
    nShort.text.lines[0].runs[0].fontSizePt,
    nTight.text.lines[0].runs[0].fontSizePt,
    'peerSyncGroup must keep sibling cards at identical font size',
  );
  assert.equal(nDecor._autoContrastResolved, undefined, 'role="decor" must be exempted from resolveAutoContrastColors');
});
