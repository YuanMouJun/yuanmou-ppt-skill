import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  validatePagesPlan,
  bindDataToLayout,
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  readZip,
  writeZip,
  FontRegistry,
  runV21HealthChecks,
  PLACEHOLDER_LEAK_RE,
  mountPptxToCapsules,
  insertSlideIntoMountedPackage,
  applyCheckedOutSlidePatch,
  moveSlideInMountedPackage,
  extractSingleMountedSlideMicroPptx,
  packMountedPackage,
} from '../packages/pptx-core/index.mjs';
import { runCli } from '../packages/pptx-cli/src/cli/deck.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/cli/provider.mjs';
import { searchSlidesV2 } from '../packages/pptx-cli/src/providers/sqlite-v2.mjs';
import { encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';

const DECODER = new TextDecoder('utf-8');
const ENCODER = new TextEncoder();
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
// Group 1: Enum (toc/closing) & TypeScale dual naming
// ---------------------------------------------------------------------------
test('v2.1.2 Group 1: toc/closing aliases in validator & SQLite, dual-naming typeScale never falls back to 14pt', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v212-g1-'));
  try {
    const planCheck = validatePagesPlan({
      schemaVersion: '2.1',
      deckTitle: 'v2.1.2 枚举一致性校验',
      copyPolicy: 'distill',
      pages: [
        { slideIndex: 1, pageType: 'cover', pageRole: '策略规划', archetype: 'hero_statement', title: '封面', topology: { nodeCount: 1, verticalLayers: 1, usesTable: false } },
        { slideIndex: 2, pageType: 'toc', pageRole: '策略规划', archetype: 'process_pipeline', title: '提案目录', topology: { nodeCount: 4, verticalLayers: 1, usesTable: false } },
        { slideIndex: 3, pageType: 'closing', pageRole: '结案复盘', archetype: 'hero_statement', title: '感谢聆听', topology: { nodeCount: 1, verticalLayers: 1, usesTable: false } },
      ],
    });
    assert.equal(planCheck.ok, true, `toc/closing must pass validatePagesPlan: ${planCheck.errors.join('; ')}`);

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
        tone_chrome TEXT
      );
    `);
    const ins = db.prepare(`INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('CP_TOC_1', 4.8, 'dk1', '目录', 1, 0, 4, '目录导航', 'agenda_list', 'process_pipeline', 'light');
    ins.run('CP_END_1', 4.9, 'dk1', '封底', 0, 0, 2, '致谢封底', 'hero_statement', null, 'light');
    db.close();

    const tocRes = searchSlidesV2(dbPath, { pageType: 'toc', limit: 3 });
    assert.equal(tocRes.candidates.length, 1);
    assert.equal(tocRes.candidates[0].slideId, 'CP_TOC_1');

    const closeRes = searchSlidesV2(dbPath, { pageType: 'closing', limit: 3 });
    assert.equal(closeRes.candidates.length, 1);
    assert.equal(closeRes.candidates[0].slideId, 'CP_END_1');

    // Dual-naming typeScale: both default and custom contract.typeScale
    const contract = {
      schemaVersion: '2.1',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A' },
      typeScale: { title: 30, sectionLead: 20, cardTitle: 16, body: 13 },
    };
    const deck = resolveDeckToSceneGraph({
      contract,
      slides: [{
        schemaVersion: '2.1',
        slideIndex: 1,
        nodes: [
          { id: 'n_title', type: 'textbox', rect: { x: 48, y: 40, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '主标题', fontSize: 'pageTitle' }] }] },
          { id: 'n_h2', type: 'textbox', rect: { x: 48, y: 100, w: 600, h: 36 }, paragraphs: [{ runs: [{ text: '二级导语', fontSize: 'h2' }] }] },
          { id: 'n_h3', type: 'textbox', rect: { x: 48, y: 150, w: 600, h: 32 }, paragraphs: [{ runs: [{ text: '卡片标题', fontSize: 'h3' }] }] },
          { id: 'n_badge', type: 'textbox', rect: { x: 48, y: 200, w: 200, h: 28 }, paragraphs: [{ runs: [{ text: '标签', fontSize: 'badge' }] }] },
        ],
      }],
      fontRegistry: new FontRegistry(),
    });
    const nodes = deck.slides[0].nodes;
    assert.equal(nodes.find((n) => n.id === 'n_title').text.lines[0].runs[0].fontSizePt, 30, 'pageTitle alias must map to custom title=30');
    assert.equal(nodes.find((n) => n.id === 'n_h2').text.lines[0].runs[0].fontSizePt, 20, 'h2 alias must map to custom sectionLead=20');
    assert.equal(nodes.find((n) => n.id === 'n_h3').text.lines[0].runs[0].fontSizePt, 16, 'h3 alias must map to custom cardTitle=16');
    assert.equal(nodes.find((n) => n.id === 'n_badge').text.lines[0].runs[0].fontSizePt, 11.5, 'badge must resolve to 11.5pt default');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Group 2: batch-search --page incremental merge, plan-workers blueprint split
//          & 1-worker shared-layout packing, build-slide default --out
// ---------------------------------------------------------------------------
test('v2.1.2 Group 2: batch-search --page incremental merge, plan-workers blueprint split & single-worker packing, build-slide default --out', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v212-g2-'));
  try {
    const workDir = path.join(tmp, 'work');
    mkdirSync(workDir, { recursive: true });
    const planPath = path.join(workDir, 'pages.json');
    const candPath = path.join(workDir, 'batch_candidates.json');
    const boardPath = path.join(workDir, 'selection_board.html');

    const pagesPlan = {
      schemaVersion: '2.1',
      deckTitle: '增量刷新与共版测试',
      pages: [
        { pageId: 'p01_cov', slideIndex: 1, pageType: 'cover', pageRole: '封面', archetype: 'hero_statement', title: '封面' },
        { pageId: 'p02_demo1', slideIndex: 2, pageType: 'content', pageRole: '内容示例', archetype: 'case_showcase', imageSlotsNeeded: 2, title: 'Demo 1' },
        { pageId: 'p03_demo2', slideIndex: 3, pageType: 'content', pageRole: '内容示例', archetype: 'case_showcase', imageSlotsNeeded: 2, title: 'Demo 2' },
        { pageId: 'p04_demo3', slideIndex: 4, pageType: 'content', pageRole: '内容示例', archetype: 'case_showcase', imageSlotsNeeded: 2, title: 'Demo 3' },
      ],
    };
    writeFileSync(planPath, JSON.stringify(pagesPlan, null, 2));

    // Seed existing candidates with a sentinel on p01_cov
    writeFileSync(candPath, JSON.stringify({
      schemaVersion: '2.1',
      pages: [
        { slideIndex: 1, pageId: 'p01_cov', title: 'SENTINEL_UNTOUCHED', candidates: [{ slideId: 'CP_KEEP' }] },
        { slideIndex: 2, pageId: 'p02_demo1', title: 'OLD_DEMO_1', candidates: [] },
        { slideIndex: 3, pageId: 'p03_demo2', title: 'OLD_DEMO_2', candidates: [] },
        { slideIndex: 4, pageId: 'p04_demo3', title: 'OLD_DEMO_3', candidates: [] },
      ],
    }, null, 2));

    // Incremental refresh ONLY p02_demo1
    const incRes = await runProviderCli(['batch-search', '--plan', planPath, '--page', 'p02_demo1', '--out', candPath, '--board', boardPath, '--no-previews']);
    assert.equal(incRes.pagesCount, 4, 'incremental --page must preserve all 4 pages in batch_candidates.json');
    assert.equal(incRes.updatedPagesCount, 1);
    const merged = JSON.parse(readFileSync(candPath, 'utf8'));
    assert.equal(merged.pages[0].title, 'SENTINEL_UNTOUCHED', 'untouched page must stay intact');
    assert.equal(merged.pages[1].sharedLayoutGroup, 'grp_demo_2_4', 'full-plan sharedLayoutGroup must be computed even under --page');

    // deck_blueprint.json splits p04_demo3 onto a different template ([拆开单独选])
    const bpPath = path.join(workDir, 'deck_blueprint.json');
    writeFileSync(bpPath, JSON.stringify({
      schemaVersion: '2.1',
      slides: [
        { pageId: 'p01_cov', slideIndex: 1, selectedTemplateId: 'CP_A' },
        { pageId: 'p02_demo1', slideIndex: 2, selectedTemplateId: 'CP_DEMO_X', sharedLayoutGroup: 'grp_demo_2_4' },
        { pageId: 'p03_demo2', slideIndex: 3, selectedTemplateId: 'CP_DEMO_X', sharedLayoutGroup: 'grp_demo_2_4' },
        { pageId: 'p04_demo3', slideIndex: 4, selectedTemplateId: 'CP_DEMO_Y', sharedLayoutGroup: 'grp_demo_2_4' },
      ],
    }, null, 2));

    // plan-workers auto-detects sibling deck_blueprint.json
    const wp = await runCli(['plan-workers', '--plan', planPath, '--out', path.join(workDir, 'workers.json')]);
    const allWorkers = wp.waves.flatMap((w) => w.workers);
    const wDemoShared = allWorkers.find((w) => w.pageId === 'p02_demo1');
    const wDemoSplit = allWorkers.find((w) => w.pageId === 'p04_demo3');
    assert.ok(wDemoShared && Array.isArray(wDemoShared.pages) && wDemoShared.pages.length === 2, 'p02_demo1 and p03_demo2 must be packed into 1 single worker');
    assert.equal(wDemoShared.pages[1].layoutPath, 'work/slides/p02_demo1/layout.json');
    assert.ok(wDemoSplit, 'p04_demo3 with different selectedTemplateId must be split into its own worker');
    assert.equal(wDemoSplit.layoutPath, 'work/slides/p04_demo3/layout.json');

    // build-slide without --out must write capsule.json next to dataPath, NOT layoutPath
    const s2Dir = path.join(workDir, 'slides', 'p02_demo1');
    const s3Dir = path.join(workDir, 'slides', 'p03_demo2');
    mkdirSync(s2Dir, { recursive: true });
    mkdirSync(s3Dir, { recursive: true });
    const contractPath = path.join(workDir, 'deck_contract.json');
    writeFileSync(contractPath, JSON.stringify({
      schemaVersion: '2.1',
      canvas: { widthPx: 1280, heightPx: 720 },
      safeArea: { top: 40, right: 48, bottom: 36, left: 48 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#FF2442' },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
    }, null, 2));
    const sharedLayoutPath = path.join(s2Dir, 'layout.json');
    writeFileSync(sharedLayoutPath, JSON.stringify({
      schemaVersion: '2.1',
      slideIndex: 2,
      nodes: [{ id: 't', slot: 'slot:title', type: 'textbox', rect: { x: 48, y: 40, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '占位', fontSize: 24 }] }] }],
    }, null, 2));
    const s3DataPath = path.join(s3Dir, 'data.json');
    writeFileSync(s3DataPath, JSON.stringify({ schemaVersion: '2.1', slots: { 'slot:title': 'Demo 2 实测标题' } }, null, 2));

    const bRes = await runCli(['build-slide', '--contract', contractPath, '--layout', sharedLayoutPath, '--data', s3DataPath, '--page', 'p03_demo2']);
    assert.equal(bRes.ok, true);
    assert.equal(path.resolve(bRes.outPath), path.resolve(s3Dir, 'capsule.json'), 'default --out must follow dirname(dataPath)');
    assert.equal(existsSync(path.join(s2Dir, 'capsule.json')), false, 'must not overwrite lead slide capsule.json');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Group 3: repeat subSlot validation, cascade pruning, strict authorizedGaps & --strict-final
// ---------------------------------------------------------------------------
test('v2.1.2 Group 3: repeat subSlot guard, anchorTo/connector cascade pruning, strict authorizedGaps & pack --strict-final', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v212-g3-'));
  try {
    // 1) repeat subSlot validation & optional pruning & single-item null clear
    const repeatLayout = {
      schemaVersion: '2.1',
      slideIndex: 1,
      nodes: [{
        id: 'grid',
        slot: 'slot:cards',
        type: 'repeat',
        layout: 'row',
        columns: 2,
        gap: 16,
        rect: { x: 48, y: 120, w: 800, h: 200 },
        itemTemplate: {
          type: 'stack',
          fill: '#F8FAFC',
          children: [
            { id: 'c_title', subSlot: 'title', type: 'textbox', rect: { x: 0, y: 0, w: 380, h: 32 }, paragraphs: [{ runs: [{ text: '模板卡题', fontSize: 16 }] }] },
            { id: 'c_kpi', subSlot: 'kpi', valueKind: 'metric_number', type: 'textbox', rect: { x: 0, y: 40, w: 380, h: 32 }, paragraphs: [{ runs: [{ text: '0%', fontSize: 22 }] }] },
            { id: 'c_note', subSlot: 'note', optional: true, type: 'textbox', rect: { x: 0, y: 80, w: 380, h: 28 }, paragraphs: [{ runs: [{ text: '模板备注', fontSize: 12 }] }] },
            { id: 'c_allnull', subSlot: 'extra', optional: true, type: 'textbox', rect: { x: 0, y: 112, w: 380, h: 24 }, paragraphs: [{ runs: [{ text: '整列空', fontSize: 11 }] }] },
          ],
        },
        items: [],
      }],
    };

    // Missing required subSlot -> MISSING_REQUIRED_SLOT
    assert.throws(() => bindDataToLayout(repeatLayout, {
      schemaVersion: '2.1',
      slots: { 'slot:cards': { items: [{ title: '卡片1' }] } },
    }), /MISSING_REQUIRED_SLOT/);

    // Non-numeric metric_number inside repeat item -> METRIC_NUMBER_REQUIRED
    assert.throws(() => bindDataToLayout(repeatLayout, {
      schemaVersion: '2.1',
      slots: { 'slot:cards': { items: [{ title: '卡片1', kpi: '明显上升' }] } },
    }), /METRIC_NUMBER_REQUIRED/);

    // Single-item null clears text (no template leak); all-null optional subSlot is pruned
    const boundRepeat = bindDataToLayout(repeatLayout, {
      schemaVersion: '2.1',
      slots: {
        'slot:cards': {
          items: [
            { title: '卡片1', kpi: '+45%', note: '有备注', extra: null },
            { title: '卡片2', kpi: '3.2x', note: null, extra: null },
          ],
        },
      },
    });
    const repNode = boundRepeat.nodes[0];
    assert.equal(repNode.itemTemplate.children.some((c) => c.subSlot === 'extra'), false, 'all-null optional subSlot must be pruned from itemTemplate');
    const resolvedRepeat = resolveDeckToSceneGraph({
      contract: { schemaVersion: '2.1', canvas: { widthPx: 1280, heightPx: 720 }, palette: { bg: '#FFFFFF', textPrimary: '#0F172A' } },
      slides: [boundRepeat],
      fontRegistry: new FontRegistry(),
    });
    const allTexts = resolvedRepeat.slides[0].nodes.map((n) => n.text?.raw || '').join('|');
    assert.ok(!allTexts.includes('模板备注'), 'single-item null optional subSlot must not leak template text');
    assert.ok(!allTexts.includes('整列空'), 'pruned optional subSlot must not appear');

    // 2) Cascade pruning of anchorTo & connector when optional target node is pruned
    const cascadeLayout = {
      schemaVersion: '2.1',
      slideIndex: 1,
      nodes: [
        { id: 'main_box', slot: 'slot:main', type: 'shape', rect: { x: 48, y: 120, w: 300, h: 100 }, fill: '#EFF6FF', paragraphs: [{ runs: [{ text: '主框', fontSize: 16 }] }] },
        { id: 'opt_box', slot: 'slot:opt', optional: true, type: 'shape', rect: { x: 460, y: 120, w: 300, h: 100 }, fill: '#FEF2F2', paragraphs: [{ runs: [{ text: '可选框', fontSize: 16 }] }] },
        { id: 'opt_badge', role: 'decor', anchorTo: { nodeId: 'opt_box', edge: 'top-right' }, type: 'shape', rect: { x: 700, y: 110, w: 60, h: 24 }, fill: '#FF2442' },
        { id: 'conn_1', type: 'connector', from: 'main_box', to: 'opt_box', stroke: '#94A3B8' },
      ],
    };
    const prunedCascade = bindDataToLayout(cascadeLayout, {
      schemaVersion: '2.1',
      slots: { 'slot:main': '保留主模块', 'slot:opt': null },
    });
    assert.deepEqual(prunedCascade.nodes.map((n) => n.id), ['main_box'], 'anchorTo badge and connector referencing pruned optional node must be cascade-pruned');

    // 3) Strict authorizedGaps + PLACEHOLDER_LEAK_RE + pack --strict-final blocking vs draft pendingGapsChecklist
    assert.ok(PLACEHOLDER_LEAK_RE.test('[待补充：Q4预算]'));
    assert.ok(PLACEHOLDER_LEAK_RE.test('待客户确认'));
    const workDir = path.join(tmp, 'work');
    const s1Dir = path.join(workDir, 'slides', 'p01_kpi');
    mkdirSync(s1Dir, { recursive: true });
    writeFileSync(path.join(workDir, 'pages.json'), JSON.stringify({
      schemaVersion: '2.1',
      authorizedGaps: [{ pageId: 'p01_kpi', slot: 'slot:roi', token: '[待补充：历史ROI]' }],
      pages: [{ pageId: 'p01_kpi', slideIndex: 1, pageType: 'content', title: 'ROI 预测' }],
    }, null, 2));
    const contractPath = path.join(workDir, 'deck_contract.json');
    writeFileSync(contractPath, JSON.stringify({
      schemaVersion: '2.1',
      canvas: { widthPx: 1280, heightPx: 720 },
      safeArea: { top: 40, right: 48, bottom: 36, left: 48 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#FF2442' },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
    }, null, 2));
    const layoutPath = path.join(s1Dir, 'layout.json');
    const dataPath = path.join(s1Dir, 'data.json');
    writeFileSync(layoutPath, JSON.stringify({
      schemaVersion: '2.1',
      slideIndex: 1,
      pageId: 'p01_kpi',
      nodes: [
        { id: 'kpi', slot: 'slot:roi', valueKind: 'metric_number', type: 'textbox', rect: { x: 64, y: 80, w: 400, h: 48 }, paragraphs: [{ runs: [{ text: '0%', fontSize: 28 }] }] },
      ],
    }, null, 2));
    writeFileSync(dataPath, JSON.stringify({
      schemaVersion: '2.1',
      slots: { 'slot:roi': '[待补充：历史ROI]' },
    }, null, 2));

    // Draft build-slide succeeds because pages.json authorizedGaps is auto-merged
    const bOk = await runCli(['build-slide', '--contract', contractPath, '--layout', layoutPath, '--data', dataPath, '--page', 'p01_kpi']);
    assert.equal(bOk.ok, true);

    const manifestPath = path.join(workDir, 'deck_manifest.json');
    writeFileSync(manifestPath, JSON.stringify({
      schemaVersion: '2.1',
      contractPath: './deck_contract.json',
      slidesDir: './slides',
      pageOrder: ['p01_kpi'],
    }, null, 2));

    // Draft pack succeeds and emits pendingGapsChecklist
    const draftPack = await runCli(['pack', '--manifest', manifestPath, '--out', path.join(tmp, 'output', 'draft.pptx')]);
    assert.equal(draftPack.ok, true);
    assert.ok(draftPack.pendingGapsChecklist.length >= 1, 'draft pack must emit pendingGapsChecklist');

    // Final --strict-final pack MUST reject unresolved authorized gaps
    const prevExit = process.exitCode;
    const strictPack = await runCli(['pack', '--manifest', manifestPath, '--out', path.join(tmp, 'output', 'final.pptx'), '--strict-final']);
    process.exitCode = prevExit;
    assert.equal(strictPack.ok, false);
    assert.equal(strictPack.errorCode, 'UNRESOLVED_AUTHORIZED_GAP_IN_STRICT_FINAL');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Group 4: Mounted .pptx 10"×5.625" EMU scaling, --at/--after, 1-slide micro-PPTX,
//          non-colliding media + Content_Types, sectionLst sync on move
// ---------------------------------------------------------------------------
test('v2.1.2 Group 4: mounted insert EMU scaling (0.75x), --at/--after, extractSingleMountedSlideMicroPptx, media reg & sectionLst sync', async () => {
  const contract = {
    schemaVersion: '2.1',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB' },
  };
  const baseDeck = resolveDeckToSceneGraph({
    contract,
    slides: [
      { schemaVersion: '2.1', slideIndex: 1, nodes: [{ id: 's1', type: 'textbox', rect: { x: 64, y: 60, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: 'Slide 1', fontSize: 24 }] }] }] },
      { schemaVersion: '2.1', slideIndex: 2, nodes: [{ id: 's2', type: 'textbox', rect: { x: 64, y: 60, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: 'Slide 2', fontSize: 24 }] }] }] },
    ],
    fontRegistry: new FontRegistry(),
  });
  const baseBytes = await compileSceneGraphToPptx(baseDeck);
  const baseZip = await readZip(baseBytes);

  // Convert presentation.xml to 10" x 5.625" (9144000 x 5143500 EMU, scale = 0.75) + add a p14:sectionLst
  let presXml = decode(baseZip.get('ppt/presentation.xml'))
    .replace('cx="12192000" cy="6858000"', 'cx="9144000" cy="5143500"');
  const sectionExt = `<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"><p14:section name="Section A" id="{11111111-1111-1111-1111-111111111111}"><p14:sldIdLst><p14:sldId id="256"/><p14:sldId id="257"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst>`;
  presXml = presXml.replace('</p:presentation>', `${sectionExt}</p:presentation>`);
  baseZip.set('ppt/presentation.xml', ENCODER.encode(presXml));
  const scaledSourceBytes = await writeZip(baseZip);

  const mounted = await mountPptxToCapsules(scaledSourceBytes);
  assert.equal(mounted.canvas.heightEmu, 5143500);

  // 1) Unknown --after throws AFTER_PAGE_NOT_FOUND
  const newSlideIr = {
    schemaVersion: '2.1',
    slideIndex: 1,
    nodes: [{ id: 'ins_t', type: 'textbox', rect: { x: 100, y: 100, w: 400, h: 60 }, paragraphs: [{ runs: [{ text: 'Inserted Slide', fontSize: 20 }] }] }],
  };
  const resolvedIns = resolveDeckToSceneGraph({ contract, slides: [newSlideIr], fontRegistry: new FontRegistry() }).slides[0];
  await assert.rejects(
    () => insertSlideIntoMountedPackage(mounted, { resolvedSlide: resolvedIns, afterPageId: 'p99_missing' }),
    /AFTER_PAGE_NOT_FOUND/,
  );

  // 2) --at 1 inserts before slide 1 AND scales EMU/font by 0.75x (100px * 9525 * 0.75 = 714375; 20pt * 100 * 0.75 = 1500)
  const insRes = await insertSlideIntoMountedPackage(mounted, { resolvedSlide: resolvedIns, atIndex: 1 });
  assert.equal(mounted.slideOrder[0].pageId, insRes.pageId, 'atIndex=1 must insert at position 1');
  const insertedXml = decode(mounted.files.get(insRes.slidePart));
  assert.ok(insertedXml.includes('x="714375"'), 'inserted slide x EMU must be scaled by 0.75x');
  assert.ok(insertedXml.includes('sz="1500"'), 'inserted slide font size must be scaled by 0.75x');

  // 3) extractSingleMountedSlideMicroPptx produces a valid 1-slide PPTX
  const microBytes = await extractSingleMountedSlideMicroPptx(mounted, insRes.pageId);
  const microZip = await readZip(microBytes);
  const microPres = decode(microZip.get('ppt/presentation.xml'));
  assert.equal((microPres.match(/<p:sldId\b/g) || []).length, 1, 'micro PPTX must have exactly 1 slide');
  assert.ok(microZip.has(insRes.slidePart));

  // 4) applyCheckedOutSlidePatch allocates non-colliding media with real extension + Content_Types registration
  // Seed an existing ppt/media/media1.png and an image placeholder on slide 2 (original p01)
  mounted.files.set('ppt/media/media1.png', makeSolidPng(40, 40, 200, 200, 200));
  const targetPageId = mounted.slideOrder[1].pageId; // original slide 1
  const targetPart = mounted.slideOrder[1].slidePart;
  const relsPart = `ppt/slides/_rels/${path.posix.basename(targetPart)}.rels`;
  const origRels = decode(mounted.files.get(relsPart));
  mounted.files.set(relsPart, ENCODER.encode(origRels.replace(
    '</Relationships>',
    '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/media1.png"/></Relationships>',
  )));
  const origSlideXml = decode(mounted.files.get(targetPart));
  mounted.files.set(targetPart, ENCODER.encode(origSlideXml.replace(
    '</p:spTree>',
    '<p:pic><p:nvPicPr><p:cNvPr id="9" name="hero_img"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId9"/></p:blipFill><p:spPr/></p:pic></p:spTree>',
  )));
  // Minimal valid 1x1 GIF header bytes
  const gifBytes = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0]);
  await applyCheckedOutSlidePatch(mounted, targetPageId, {
    imagePatches: [{ targetId: 'hero_img', imageKey: 'anim.gif', ext: '.gif' }],
  }, new Map([['anim.gif', gifBytes]]));
  assert.ok(mounted.files.has('ppt/media/media2.gif'), 'must allocate next free media index with real .gif extension');
  const ctXml = decode(mounted.files.get('[Content_Types].xml'));
  assert.ok(ctXml.includes('Extension="gif"') && ctXml.includes('image/gif'), '[Content_Types].xml must register new gif extension');

  // 5) moveSlideInMountedPackage syncs p14:sectionLst order
  moveSlideInMountedPackage(mounted, 'p02', 2); // swap p02 ahead of p01
  const packedOut = await packMountedPackage(mounted);
  const outZip = await readZip(packedOut.pptxBytes);
  const outPres = decode(outZip.get('ppt/presentation.xml'));
  const secMatch = outPres.match(/<p14:sldIdLst>([\s\S]*?)<\/p14:sldIdLst>/);
  assert.ok(secMatch, 'sectionLst must be preserved');
  assert.ok(secMatch[1].indexOf('id="257"') < secMatch[1].indexOf('id="256"'), 'sectionLst sldId order must follow moved slide order');
});

// ---------------------------------------------------------------------------
// Group 5: Cache invalidation, Headline Widow <a:br/>, surfaceGrammar,
//          deckMeta.fonts -> theme1.xml, combo chart dual-axis
// ---------------------------------------------------------------------------
test('v2.1.2 Group 5: widow <a:br/>, surfaceGrammar on shape & flex, fonts->theme1, combo dual-axis & pack cache invalidation', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v212-g5-'));
  try {
    const contract = {
      schemaVersion: '2.1',
      autoFix: true,
      brandLabel: 'BRAND_V1',
      canvas: { widthPx: 1280, heightPx: 720 },
      safeArea: { top: 40, right: 48, bottom: 36, left: 48 },
      palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', accent1: '#FF2442', accent2: '#2563EB', border: '#CBD5E1' },
      fonts: { latin: ['Montserrat', 'Arial'], ea: ['Source Han Sans SC', 'PingFang SC'] },
      surfaceGrammar: { cardRadiusPx: 18, borderWidthPx: 2, shadowPreset: 'none' },
    };

    const slide = {
      schemaVersion: '2.1',
      slideIndex: 1,
      nodes: [
        // Headline crafted so Strategy B widow balancing triggers (12 chars = 470.4px on line 1 + 1-char orphan on line 2)
        {
          id: 'widow_h',
          type: 'textbox',
          rect: { x: 48, y: 36, w: 480, h: 96 },
          paragraphs: [{ runs: [{ text: '全域营销增长策略核心落地页', fontSize: 28, bold: true }] }],
        },
        // Shape card inheriting surfaceGrammar
        {
          id: 'card_shape',
          type: 'shape',
          role: 'card',
          fill: '#F8FAFC',
          rect: { x: 48, y: 150, w: 280, h: 120 },
          paragraphs: [{ runs: [{ text: '矢量卡片', fontSize: 15 }] }],
        },
        // Flex card container inheriting surfaceGrammar
        {
          id: 'card_flex',
          type: 'flex',
          role: 'card',
          fill: '#F8FAFC',
          rect: { x: 350, y: 150, w: 280, h: 120 },
          padding: 12,
          children: [
            { id: 'cf_t', type: 'textbox', rect: { x: 0, y: 0, w: 240, h: 40 }, paragraphs: [{ runs: [{ text: '容器卡片', fontSize: 15 }] }] },
          ],
        },
        // Combo chart with 100x magnitude gap -> automatic secondary right value axis
        {
          id: 'combo_ch',
          type: 'chart',
          chartType: 'combo',
          rect: { x: 48, y: 300, w: 720, h: 360 },
          categories: ['Q1', 'Q2', 'Q3', 'Q4'],
          series: [
            { name: '曝光量', seriesType: 'bar', values: [12000, 18000, 24000, 31000] },
            { name: '转化率%', seriesType: 'line', values: [2.4, 3.1, 3.8, 4.5] },
          ],
        },
      ],
    };

    const resolvedDeck = resolveDeckToSceneGraph({ contract, slides: [slide], fontRegistry: new FontRegistry() });
    const pptxBytes = await compileSceneGraphToPptx(resolvedDeck);
    const zip = await readZip(pptxBytes);

    // 1) theme1.xml fontScheme must reflect contract.fonts
    const themeXml = decode(zip.get('ppt/theme/theme1.xml'));
    assert.ok(themeXml.includes('typeface="Montserrat"'), 'theme1.xml major/minor latin font must match contract.fonts.latin[0]');
    assert.ok(themeXml.includes('typeface="Source Han Sans SC"'), 'theme1.xml ea font must match contract.fonts.ea[0]');

    // 2) surfaceGrammar applied to both shape & flex cards; shadowPreset='none' omits outerShdw
    const slideXml = decode(zip.get('ppt/slides/slide1.xml'));
    assert.ok(slideXml.includes('prst="roundRect"'), 'surfaceGrammar cardRadiusPx=18 must convert shape & flex card to roundRect');
    assert.ok(!slideXml.includes('<a:outerShdw'), 'surfaceGrammar shadowPreset="none" must not emit outerShdw');
    // Check both card_shape and card_flex__bg got stroke width = 2px = 19050 EMU
    const strokeMatches = slideXml.match(/<a:ln w="19050"/g) || [];
    assert.ok(strokeMatches.length >= 2, 'both shape card and flex card bg must inherit surfaceGrammar borderWidthPx=2');

    // 3) Headline widow Strategy B MUST trigger unconditionally and emit native <a:br>
    const widowNode = resolvedDeck.slides[0].nodes.find((n) => n.id === 'widow_h');
    assert.equal(widowNode._autoBalancedWidow, 'rebalance', '1-char widow headline must trigger Strategy B rebalance');
    assert.match(slideXml, /<a:br[\s/>]/, 'widow-balanced headline must emit native <a:br> in OOXML');

    // 4) Combo chart dual-axis (axPos="r", axId="4")
    const chartXml = decode(zip.get('ppt/charts/chart1.xml'));
    assert.ok(chartXml.includes('<c:barChart>') && chartXml.includes('<c:lineChart>'), 'combo chart must contain barChart + lineChart');
    assert.ok(chartXml.includes('<c:axPos val="r"/>'), 'combo chart with >=10x scale gap must emit secondary right axis');
    assert.ok(chartXml.includes('<c:axId val="4"/>'), 'combo chart secondary value axis must use axId=4');

    // 5) Cache fingerprint invalidation when brandLabel changes in pack --pdf
    const workDir = path.join(tmp, 'work');
    const s1Dir = path.join(workDir, 'slides', 'p01');
    mkdirSync(s1Dir, { recursive: true });
    const contractPath = path.join(workDir, 'deck_contract.json');
    writeFileSync(contractPath, JSON.stringify(contract, null, 2));
    const layoutPath = path.join(s1Dir, 'layout.json');
    writeFileSync(layoutPath, JSON.stringify({
      schemaVersion: '2.1',
      slideIndex: 1,
      pageId: 'p01',
      nodes: [{ id: 't1', type: 'textbox', rect: { x: 48, y: 40, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '缓存指纹测试', fontSize: 24 }] }] }],
    }, null, 2));
    await runCli(['build-slide', '--contract', contractPath, '--layout', layoutPath, '--page', 'p01', '--compare']);
    const manifestPath = path.join(workDir, 'deck_manifest.json');
    writeFileSync(manifestPath, JSON.stringify({
      schemaVersion: '2.1',
      contractPath: './deck_contract.json',
      slidesDir: './slides',
      pageOrder: ['p01'],
    }, null, 2));

    const pack1 = await runCli(['pack', '--manifest', manifestPath, '--out', path.join(tmp, 'out1.pptx'), '--pdf', path.join(tmp, 'c1.pdf')]);
    assert.equal(pack1.cacheHits, 1, 'first pack with unchanged brandLabel must hit cache');

    // Mutate brandLabel in contract -> cache MUST miss!
    writeFileSync(contractPath, JSON.stringify({ ...contract, brandLabel: 'BRAND_V2_CHANGED' }, null, 2));
    const pack2 = await runCli(['pack', '--manifest', manifestPath, '--out', path.join(tmp, 'out2.pptx'), '--pdf', path.join(tmp, 'c2.pdf')]);
    assert.equal(pack2.cacheHits, 0, 'changing brandLabel must invalidate rendered.png cache');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
