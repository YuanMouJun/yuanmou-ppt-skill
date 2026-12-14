/**
 * v2.0.0-alpha.2 End-to-End Test Suite:
 *   - Suite A: M1 -> M2 -> M3 -> M4 Full Chain (pageType/pageRole, streaming meta schema,
 *              selection_board Col-1, hardEntities reconciliation, inspect-ref, make-placeholder,
 *              slot_budgets inscribed widths, skeletonFrom + recolor, hierarchical elastic G10,
 *              FIDELITY.md code gate + history/ archive + Tier-2 compare.pdf)
 *   - Suite B: Path A 4-Slide AST Surgery (selectSlides + GC, tablePatches, imagePatches isolated rId,
 *              chartPatches, eaVert->vert270, reverse-parse) + Negative Gate Traps (including
 *              #FF2442 white-text brand pill NOT false-positived).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  validatePagesPlan,
  normalizePageType,
  resolveDeckToSceneGraph,
  computeDeckSlotBudgets,
  compileSceneGraphToPptx,
  runAll11HardGates,
  applySurgeryPlan,
  parsePptxToResolvedDeck,
  applyOoxmlColorTransformsHsl,
  flattenGroupTransform,
  FontRegistry,
  readZip,
  parseXml,
  utf8Decode,
  findAll,
} from '../packages/pptx-core/index.mjs';
import { syncIndexStreaming } from '../packages/pptx-cli/src/providers/sqlite-v2.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/cli/provider.mjs';
import { runCli, parseFidelityReport } from '../packages/pptx-cli/src/cli/deck.mjs';
import { encodePng, inspectRefImage, makePlaceholderPng } from '../packages/pptx-cli/src/vision/compare.mjs';

function makeSolidPngBytes(w, h, r, g, b) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return encodePng(w, h, rgba);
}

test('M1->M2->M3->M4 full chain: decoupled pageType/pageRole, streaming sync, budgets, elastic G10 & FIDELITY gate', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-alpha2-e2e-'));
  try {
    // --- M1: pages.json with decoupled pageType (CN alias + EN) & v3_rubric pageRole ---
    assert.equal(normalizePageType('正文页'), 'content');
    assert.equal(normalizePageType('封面'), 'cover');

    const pagesPlan = {
      schemaVersion: '2.0',
      copyPolicy: 'distill',
      pages: [
        {
          slideIndex: 1,
          pageType: '正文页',
          pageRole: '策略规划',
          title: 'KFS 三维协同打穿核心人群，Q3 搜索指数预计提升 180%',
          archetype: 'matrix_grid',
          diagramFamily: 'comparison',
          hardEntities: ['小红书KOL', '抖音短视频', '信息流Feeds', '搜索Search'],
          topology: { nodeCount: 4, weightMode: 'balanced', verticalLayers: 3, maxNestingDepth: 2, usesTable: false },
        },
      ],
    };
    const planCheck = validatePagesPlan(pagesPlan);
    assert.equal(planCheck.ok, true, `validatePagesPlan failed: ${planCheck.errors.join('; ')}`);

    const pagesPath = path.join(tmp, 'work/pages.json');
    mkdirSync(path.dirname(pagesPath), { recursive: true });
    writeFileSync(pagesPath, JSON.stringify(pagesPlan, null, 2));

    // --- M2: Build mock SQLite DB + test real production meta schema streaming sync ---
    const srcDbPath = path.join(tmp, 'src-index.db');
    const db = new DatabaseSync(srcDbPath);
    db.exec(`
      CREATE TABLE slides (
        slide_id TEXT PRIMARY KEY,
        page_role TEXT,
        archetype TEXT,
        diagram_family TEXT,
        stars INTEGER,
        deck_hash TEXT,
        tone_chrome TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        slot_v2 TEXT,
        preview_locator TEXT
      );
      INSERT INTO slides VALUES (
        'CP_0123456789abcdef0123', '策略规划', 'matrix_grid', 'comparison',
        5, 'deck_aaa', 'clean_light', '三栏策略柱状卡片', '红蓝撞色胶囊',
        '{"columns": 3}', NULL
      );
    `);
    db.close();

    const gzBytes = gzipSync(readFileSync(srcDbPath));
    const syncedDbPath = path.join(tmp, 'synced/ppt-index-v2.db');
    const syncRes = await syncIndexStreaming({
      localDbPath: syncedDbPath,
      preferHot4Star: true,
      fetchMeta: async () => ({
        version: '2026.12.01',
        full_db_sha256: 'sha_full_demo',
        lite_db_sha256: 'sha_lite_demo',
        full_gz_mb: 120,
        lite_gz_mb: 18,
        checks: { ok: true },
      }),
      downloader: async () => Readable.from([gzBytes]),
    });
    assert.equal(syncRes.status, 'updated');
    assert.equal(syncRes.variant, 'lite');
    assert.equal(existsSync(syncedDbPath), true);

    // Run provider batch-search & build-blueprint
    const boardPath = path.join(tmp, 'work/selection_board.html');
    const candPath = path.join(tmp, 'work/batch_candidates.json');
    const bpPath = path.join(tmp, 'work/deck_blueprint.json');
    const batchRes = await runProviderCli([
      'batch-search', '--db', syncedDbPath, '--plan', pagesPath, '--board', boardPath, '--out', candPath,
    ]);
    assert.equal(batchRes.ok, true);
    assert.ok(batchRes.boardBytes < 20_000, 'selection_board.html should stay < 20KB');
    const boardHtml = readFileSync(boardPath, 'utf8');
    assert.ok(boardHtml.includes('硬实体(4)'), 'selection_board.html should render Col-1 original summary with hardEntities');

    const bp = await runProviderCli([
      'build-blueprint', '--candidates', candPath, '--out', bpPath,
    ]);
    assert.equal(bp.slides[0].columnExpansionRequired, true, '4 hardEntities vs 3-column template must flag columnExpansionRequired');
    assert.equal(bp.slides[0].entityDelta, 1);

    // --- M3: inspect-ref + make-placeholder + Phase 1 skeleton + verify-master ---
    const refDir = path.join(tmp, 'work/refs');
    mkdirSync(refDir, { recursive: true });
    const refPngPath = path.join(refDir, 'slide-01.png');
    writeFileSync(refPngPath, makeSolidPngBytes(320, 180, 248, 250, 252));

    const inspectOut = inspectRefImage(refPngPath, path.join(tmp, 'work/ref-inspect'), {
      crops: [{ name: 'hdr', x: 0, y: 0, w: 320, h: 60 }],
    });
    assert.equal(inspectOut.slideBgHex, '#F8FAFC');
    assert.equal(existsSync(inspectOut.rulerPngPath), true);

    const phRes = makePlaceholderPng({
      width: 400,
      height: 300,
      outPath: path.join(tmp, 'work/assets/ph.png'),
      avoidBoxes: [{ x: 0, y: 0, w: 400, h: 210 }], // blocks top & mid -> must choose bottom
    });
    assert.equal(phRes.chosenBand, 'bottom');
    assert.equal(existsSync(phRes.outPath), true);

    const contract = {
      schemaVersion: '2.0',
      canvas: { widthPx: 1280, heightPx: 720 },
      safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
      palette: { bg: '#F8FAFC', surface: '#FFFFFF', textPrimary: '#0F172A', accent1: '#FF2442', accent2: '#2563EB' },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
    };
    const contractPath = path.join(tmp, 'work/deck_contract.json');
    writeFileSync(contractPath, JSON.stringify(contract, null, 2));

    const p1Dir = path.join(tmp, 'work/phase1/slides');
    mkdirSync(p1Dir, { recursive: true });
    const p1Slide = {
      schemaVersion: '2.0',
      phase: 'phase1',
      slideIndex: 1,
      mode: 'compose',
      nodes: [
        {
          id: 'title',
          slot: 'slot:title',
          type: 'textbox',
          rect: { x: 48, y: 40, w: 960, h: 52 },
          paragraphs: [{ runs: [{ text: '标题占位', fontSize: 24, bold: true, color: 'theme:textPrimary' }] }],
        },
        {
          id: 'pill_brand',
          slot: 'slot:pill',
          type: 'shape',
          preset: 'roundRect',
          radius: 18,
          rect: { x: 48, y: 112, w: 180, h: 36 },
          fill: '#FF2442',
          paragraphs: [{ align: 'center', runs: [{ text: 'KFS 引擎', fontSize: 13, bold: true, color: '#FFFFFF' }] }],
        },
        {
          id: 'funnel_top',
          slot: 'slot:funnel',
          type: 'shape',
          trapezoid: { topInsetPx: 20, cornerRadiusPx: 8 },
          rect: { x: 48, y: 180, w: 320, h: 72 },
          fill: '#2563EB',
          paragraphs: [{ align: 'center', runs: [{ text: '梯形漏斗', fontSize: 14, color: '#FFFFFF' }] }],
        },
        {
          id: 'tri_tip',
          slot: 'slot:tri',
          type: 'shape',
          preset: 'triangle',
          rect: { x: 420, y: 180, w: 220, h: 120 },
          fill: '#0F172A',
          paragraphs: [{ align: 'center', runs: [{ text: '三角', fontSize: 13, color: '#FFFFFF' }] }],
        },
      ],
    };
    writeFileSync(path.join(p1Dir, 'slide-01.json'), JSON.stringify(p1Slide, null, 2));

    const masterLockPath = path.join(tmp, 'work/phase1/master_lock.json');
    const vmRes = await runCli([
      'verify-master', '--ref-dir', refDir, '--contract', contractPath, '--slides', p1Dir, '--out', masterLockPath,
    ]);
    assert.equal(vmRes.ok, true);
    assert.equal(existsSync(masterLockPath), true);
    const budgetsPath = path.join(tmp, 'work/phase1/slot_budgets.json');
    assert.equal(existsSync(budgetsPath), true);
    const budgets = JSON.parse(readFileSync(budgetsPath, 'utf8'));
    const triSlot = budgets.slides[0].slots.find((s) => s.slot === 'slot:tri');
    const trapSlot = budgets.slides[0].slots.find((s) => s.slot === 'slot:funnel');
    const pillSlot = budgets.slides[0].slots.find((s) => s.slot === 'slot:pill');
    assert.equal(triSlot.inscribedFactor.w, 0.48);
    assert.equal(trapSlot.inscribedFactor.w, 0.68);
    assert.equal(pillSlot.inscribedFactor.w, 0.78);

    // --- M4: Phase 2 skeletonFrom + slotBindings + recolor + FIDELITY.md code gate ---
    const p2Dir = path.join(tmp, 'work/phase2/slides');
    mkdirSync(p2Dir, { recursive: true });
    const p2Slide = {
      schemaVersion: '2.0',
      phase: 'phase2',
      slideIndex: 1,
      mode: 'compose',
      skeletonFrom: '../../phase1/slides/slide-01.json',
      recolor: { '#2563EB': '#1D4ED8' },
      slotBindings: {
        'slot:title': {
          paragraphs: [{ runs: [{ text: 'KFS 三维协同打穿核心人群，Q3 搜索指数预计 +180%', fontSize: 24, bold: true, color: 'theme:textPrimary' }] }],
        },
        'slot:pill': {
          paragraphs: [{ align: 'center', runs: [{ text: '核心破局点', fontSize: 13, bold: true, color: '#FFFFFF' }] }],
        },
        'slot:funnel': {
          paragraphs: [{ align: 'center', runs: [{ text: '公域种草蓄水', fontSize: 14, color: '#FFFFFF' }] }],
        },
        'slot:tri': {
          paragraphs: [{ align: 'center', runs: [{ text: '转化', fontSize: 13, color: '#FFFFFF' }] }],
        },
      },
      speakerNotes: '详细数据见 Q2 归因复盘表。',
    };
    writeFileSync(path.join(p2Dir, 'slide-01.json'), JSON.stringify(p2Slide, null, 2));

    const outPptx = path.join(tmp, 'output/final.pptx');
    const outPdf = path.join(tmp, 'output/compare.pdf');

    // Without --fidelity when --ref-dir is present -> must be blocked by fidelity-gate
    const blockedRes = await runCli([
      'verify', '--contract', contractPath, '--slides', p2Dir, '--master-lock', masterLockPath,
      '--pages', pagesPath, '--ref-dir', refDir, '--out', outPptx, '--pdf', outPdf,
    ]);
    assert.equal(blockedRes.ok, false);
    assert.equal(blockedRes.stage, 'fidelity-gate');
    process.exitCode = 0;

    // With valid FIDELITY.md (Score 88, P0 0 + matching Render-SHA256) -> must pass, emit compare.pdf + .validation.json
    const fidelityPath = path.join(tmp, 'work/FIDELITY.md');
    writeFileSync(
      fidelityPath,
      `# Visual Fidelity Blind Audit Report\n\nScore: 88/100\nP0: 0\nRound: 1\nRender-SHA256: ${blockedRes.renderSha256}\n`,
    );
    const parsedFid = parseFidelityReport(readFileSync(fidelityPath, 'utf8'), {
      expectedRenderSha256: blockedRes.renderSha256,
    });
    assert.equal(parsedFid.passed, true);

    const passRes = await runCli([
      'verify', '--contract', contractPath, '--slides', p2Dir, '--master-lock', masterLockPath,
      '--pages', pagesPath, '--ref-dir', refDir, '--fidelity', fidelityPath, '--out', outPptx, '--pdf', outPdf,
    ]);
    assert.equal(passRes.qa.ok, true);
    assert.equal(passRes.fidelityAudit.status, 'passed');
    assert.equal(existsSync(outPptx), true);
    assert.equal(existsSync(outPdf), true);
    assert.equal(existsSync(`${outPptx}.validation.json`), true);

    // Run a second verify to verify history/ archiving
    const secondRes = await runCli([
      'verify', '--contract', contractPath, '--slides', p2Dir, '--master-lock', masterLockPath,
      '--pages', pagesPath, '--ref-dir', refDir, '--fidelity', fidelityPath, '--out', outPptx, '--pdf', outPdf,
    ]);
    assert.ok(secondRes.archivedPrior && existsSync(secondRes.archivedPrior), 'prior deliverable should be archived to history/');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Path A 4-slide full AST surgery + reverse-parse + negative gate traps (incl. #FF2442 pill no false-positive)', async () => {
  // 1. Verify HSL lumMod/lumOff & 2D group affine flattening
  const darkened = applyOoxmlColorTransformsHsl('#2563EB', { lumMod: 75000 });
  assert.match(darkened, /^#[0-9A-F]{6}$/);
  assert.notEqual(darkened, '#2563EB');

  const flat = flattenGroupTransform(
    { x: 100, y: 50, w: 400, h: 200, chX: 0, chY: 0, chW: 200, chH: 100, rotDeg: 0, flipH: false, flipV: false },
    { x: 10, y: 20, w: 50, h: 30, rotDeg: 0 },
  );
  assert.deepEqual(flat, { x: 120, y: 90, w: 100, h: 60, rotDeg: 0 });

  // 2. Build a 4-slide source PPTX with text, table, image, and chart
  const contract = {
    schemaVersion: '2.0',
    canvas: { widthPx: 1280, heightPx: 720 },
    safeArea: { top: 40, right: 40, bottom: 40, left: 40 },
    palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#FF2442', accent2: '#2563EB' },
    fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
  };
  const imgA = makeSolidPngBytes(160, 120, 37, 99, 235);
  const imgB = makeSolidPngBytes(240, 120, 16, 185, 129);
  const mediaAssets = new Map([
    ['hero.png', { width: 160, height: 120, contentType: 'image/png', hash: 'hash_hero_a', bytes: imgA }],
  ]);

  const slides = [
    {
      schemaVersion: '2.0', phase: 'phase2', slideIndex: 1, mode: 'compose',
      nodes: [
        { id: 'Title1', type: 'textbox', rect: { x: 60, y: 60, w: 800, h: 60 }, paragraphs: [{ runs: [{ text: '旧封面标题', fontSize: 28, bold: true }] }] },
      ],
    },
    {
      schemaVersion: '2.0', phase: 'phase2', slideIndex: 2, mode: 'compose',
      nodes: [
        {
          id: 'Tbl1', type: 'table', rect: { x: 60, y: 100, w: 600, h: 180 },
          columns: ['1fr', '1fr'],
          rows: [
            { cells: [{ paragraphs: [{ runs: [{ text: '指标', fontSize: 14, bold: true }] }] }, { paragraphs: [{ runs: [{ text: '数值', fontSize: 14, bold: true }] }] }] },
            { cells: [{ paragraphs: [{ runs: [{ text: 'ROI', fontSize: 14 }] }] }, { paragraphs: [{ runs: [{ text: '120%', fontSize: 14 }] }] }] },
          ],
        },
      ],
    },
    {
      schemaVersion: '2.0', phase: 'phase2', slideIndex: 3, mode: 'compose',
      nodes: [
        { id: 'Pic1', type: 'image', src: 'hero.png', rect: { x: 80, y: 100, w: 320, h: 240 }, fit: 'cover' },
      ],
    },
    {
      schemaVersion: '2.0', phase: 'phase2', slideIndex: 4, mode: 'compose',
      nodes: [
        {
          id: 'Chart1', type: 'chart', chartType: 'bar', rect: { x: 80, y: 100, w: 640, h: 360 },
          categories: ['Q1', 'Q2', 'Q3'],
          series: [{ name: 'GMV', values: [100, 150, 200] }],
        },
      ],
    },
  ];

  const resolvedSrc = resolveDeckToSceneGraph({ contract, slides, fontRegistry: new FontRegistry(), mediaAssets });
  const srcPptxBytes = await compileSceneGraphToPptx(resolvedSrc, { mediaAssets });

  // Execute 5-step Path A surgery: reorder/clone [1, 2, 3, 4], patch text, table cell, image (isolated rId), chart
  const surgeryRes = await applySurgeryPlan(
    srcPptxBytes,
    {
      selectSlides: [1, 2, 3, 4],
      fixEaVertToVert270: true,
      textPatches: [{ slideIndex: 1, targetId: 'Title1', paragraphs: ['Q3 Global Brand Pitch'] }],
      tablePatches: [{ slideIndex: 2, targetId: 'Tbl1', row: 1, col: 1, paragraphs: ['215%'] }],
      imagePatches: [{ slideIndex: 3, targetId: 'Pic1', imageKey: 'hero_new.png', fit: 'cover', preserveMask: true }],
      chartPatches: [{ slideIndex: 4, chartIndex: 0, categories: ['Q1', 'Q2', 'Q3'], series: [{ name: 'GMV', values: [120, 190, 280] }] }],
    },
    new Map([['hero_new.png', imgB]]),
  );

  assert.equal(surgeryRes.audit.textPatched, 1);
  assert.equal(surgeryRes.audit.tableCellsPatched, 1);
  assert.equal(surgeryRes.audit.imagesSwapped, 1);
  assert.equal(surgeryRes.audit.imageAudit.length, 1);
  assert.equal(surgeryRes.audit.chartsPatched, 1);

  // Verify patched XML contents directly
  const outFiles = await readZip(surgeryRes.pptxBytes);
  const s1Text = utf8Decode(outFiles.get('ppt/slides/slide1.xml'));
  assert.ok(s1Text.includes('Q3 Global Brand Pitch'));
  const s2Text = utf8Decode(outFiles.get('ppt/slides/slide2.xml'));
  assert.ok(s2Text.includes('215%'));
  const chartText = utf8Decode(outFiles.get('ppt/charts/chart1.xml'));
  assert.ok(chartText.includes('280'));

  // Reverse-parse & verify 11 hard gates pass cleanly
  const revDeck = await parsePptxToResolvedDeck(surgeryRes.pptxBytes);
  assert.equal(revDeck.slides.length, 4);
  const surgeryQa = await runAll11HardGates({ resolvedDeck: revDeck, pptxBytes: surgeryRes.pptxBytes });
  assert.equal(surgeryQa.ok, true, `Path A surgery QA failed: ${JSON.stringify(surgeryQa.gates.filter((g) => g.status === 'fail'))}`);

  // 3. Negative Gate Traps:
  //    - G05: 8pt body text -> FAIL
  //    - G07: overlapping text shapes -> FAIL
  //    - G08: #FF2442 white-text brand pill -> MUST NOT FAIL (pass/warn only!)
  //    - G09: filled shape (<45%) overlaid by unfilled textbox (>=65%) -> FAIL
  //    - G11: CN Anti-Slop "深度赋能" & placeholder "[待补充]" -> FAIL
  const brandPillDeck = resolveDeckToSceneGraph({
    contract,
    slides: [
      {
        schemaVersion: '2.0', phase: 'phase2', slideIndex: 1, mode: 'compose',
        nodes: [
          {
            id: 'xhs_pill', type: 'shape', preset: 'roundRect', radius: 18,
            rect: { x: 60, y: 60, w: 180, h: 36 },
            fill: '#FF2442',
            paragraphs: [{ align: 'center', runs: [{ text: '小红书种草', fontSize: 13, bold: true, color: '#FFFFFF' }] }],
          },
          {
            id: 'footer_note', role: 'footer', type: 'textbox',
            rect: { x: 60, y: 680, w: 300, h: 24 },
            paragraphs: [{ runs: [{ text: 'Source: Q2 2026', fontSize: 8, color: '#475569' }] }],
          },
        ],
      },
    ],
  });
  const pillQa = await runAll11HardGates({ resolvedDeck: brandPillDeck });
  const g08Pill = pillQa.gates.find((g) => g.gate === 'G08_WCAG_CONTRAST');
  const g05Pill = pillQa.gates.find((g) => g.gate === 'G05_TEXT_OVERFLOW');
  assert.notEqual(g08Pill.status, 'fail', '#FF2442 white-text pill must NOT trigger G08 fail');
  assert.equal(g05Pill.status, 'pass', '8pt footer note must be exempt from G05 min font fail');

  const trapDeck = resolveDeckToSceneGraph({
    contract,
    slides: [
      {
        schemaVersion: '2.0', phase: 'phase2', slideIndex: 1, mode: 'compose',
        nodes: [
          {
            id: 'tiny_body', type: 'textbox', rect: { x: 40, y: 40, w: 400, h: 40 },
            paragraphs: [{ runs: [{ text: '深度赋能品牌 [待补充]', fontSize: 8, color: '#0F172A' }] }],
          },
          {
            id: 'col_a', type: 'shape', rect: { x: 40, y: 120, w: 240, h: 80 }, fill: '#E2E8F0',
            paragraphs: [{ runs: [{ text: '卡片A', fontSize: 14, color: '#0F172A' }] }],
          },
          {
            id: 'col_b', type: 'shape', rect: { x: 100, y: 130, w: 240, h: 80 }, fill: '#E2E8F0',
            paragraphs: [{ runs: [{ text: '卡片B', fontSize: 14, color: '#0F172A' }] }],
          },
          {
            id: 'bad_capsule_bg', type: 'shape', rect: { x: 500, y: 120, w: 180, h: 40 }, fill: '#2563EB',
          },
          {
            id: 'bad_capsule_txt', type: 'textbox', rect: { x: 510, y: 125, w: 160, h: 30 },
            paragraphs: [{ runs: [{ text: '悬浮字', fontSize: 14, color: '#0F172A' }] }],
          },
        ],
      },
    ],
  });
  const trapQa = await runAll11HardGates({ resolvedDeck: trapDeck });
  assert.equal(trapQa.ok, false);
  assert.ok(trapQa.failedGates.includes('G05_TEXT_OVERFLOW'), '8pt body text must fail G05');
  assert.ok(trapQa.failedGates.includes('G07_SHAPE_COLLISION'), 'overlapping text shapes must fail G07');
  assert.ok(trapQa.failedGates.includes('G09_CAPSULE_SINGLE_SP'), 'floating textbox on filled shape must fail G09');
  assert.ok(trapQa.failedGates.includes('G11_TOPOLOGY_AND_EVIDENCE'), 'Anti-Slop & [待补充] must fail G11');
});
