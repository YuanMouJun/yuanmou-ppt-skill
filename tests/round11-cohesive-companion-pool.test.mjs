import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildCohesiveCompanionPool,
  buildSelectionBoardHtml,
  evaluateM1PassThroughInPool,
  isCandidateStructurallyAdequate,
  rerankWithMmr,
  resolveSelectionScopeMode,
  runProviderCli,
} from '../packages/pptx-cli/src/m2-provider/index.mjs';

function createRichMultiScenarioDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE pages (
      content_page_id TEXT PRIMARY KEY,
      full_sha256 TEXT,
      file_name TEXT,
      physical_page INTEGER,
      page_type TEXT,
      business_purpose TEXT,
      business_topic TEXT,
      archetype TEXT,
      diagram_family TEXT,
      aesthetic_tier INTEGER,
      has_logic_structure INTEGER,
      image_slots INTEGER,
      text_slots INTEGER,
      tone_chrome TEXT,
      background TEXT,
      visual_traits TEXT,
      raw_visual TEXT,
      raw_layout TEXT,
      transferability TEXT,
      preview_path TEXT
    );
  `);
  const ins = db.prepare(`
    INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  const add = (r) => ins.run(
    r.id, r.hash, r.file, r.p ?? 1, r.pt ?? '正文页', r.role ?? '策略规划', r.topic ?? '通用',
    r.arch ?? 'matrix_grid', r.df ?? null, r.stars ?? 3, r.logic ?? 1, r.imgs ?? 0, r.texts ?? 4,
    r.tc ?? 'light:bordered', r.bg ?? '白色', r.vt ?? '暖红留白', r.rv ?? '红白卡片', r.rl ?? '标准多列排版',
    r.tr ?? 'adaptable', r.prev ?? `previews/${r.id}.png`,
  );

  // Deck 1: Anchor deck (DARK cover + LIGHT warm-red body, 0 light tables, only 1 light photo slide)
  const hAnchor = 'a'.repeat(64);
  add({ id: 'CP_A_COV', hash: hAnchor, file: '2026盛典年会活动策划方案.pptx', p: 1, pt: '封面', arch: 'hero_statement', stars: 4, imgs: 1, tc: 'dark:frameless', bg: '深黑红霓虹', rv: '深红霓虹封面' });
  add({ id: 'CP_A_TOC', hash: hAnchor, file: '2026盛典年会活动策划方案.pptx', p: 2, pt: '目录', arch: 'matrix_grid', stars: 4, imgs: 0, tc: 'dark:frameless', bg: '深红' });
  add({ id: 'CP_A_SEC', hash: hAnchor, file: '2026盛典年会活动策划方案.pptx', p: 3, pt: '章节页', arch: 'hero_statement', stars: 4, imgs: 1, tc: 'dark:frameless', bg: '深红' });
  add({ id: 'CP_A_END', hash: hAnchor, file: '2026盛典年会活动策划方案.pptx', p: 9, pt: '封底', arch: 'hero_statement', stars: 4, imgs: 1, tc: 'dark:frameless', bg: '深红' });
  add({ id: 'CP_A_MAT1', hash: hAnchor, file: '2026盛典年会活动策划方案.pptx', p: 4, arch: 'matrix_grid', df: 'matrix', stars: 3, imgs: 0, tc: 'light:bordered', bg: '白底红框', rv: '暖红四象限' });
  add({ id: 'CP_A_MAT2', hash: hAnchor, file: '2026盛典年会活动策划方案.pptx', p: 5, arch: 'matrix_grid', df: 'matrix', stars: 3, imgs: 0, tc: 'light:bordered', bg: '白底红框', rv: '暖红五栏' });
  add({ id: 'CP_A_DARK_RUNDOWN', hash: hAnchor, file: '2026盛典年会活动策划方案.pptx', p: 6, role: '实操执行', arch: 'event_rundown', df: 'timeline', stars: 3, imgs: 1, tc: 'dark:frameless', bg: '深红', rv: '深红蛇形流程图' });

  // Deck 2: Warm-red bordered Annual Gala Photo-Split Specialist (light:bordered, 6 photo splits + 1 hero quote)
  const hPhoto = 'b'.repeat(64);
  for (let i = 1; i <= 6; i++) {
    add({
      id: `CP_B_PH${i}`, hash: hPhoto, file: '2025企业年会盛典互动方案.pptx', p: i,
      role: '实操执行', arch: 'evidence_showcase', stars: 4, imgs: i % 2 === 0 ? 2 : 1, texts: 5,
      tc: 'light:bordered', bg: '白底红框', vt: '暖红极简杂志风', rv: '白底深红边框图文分栏', rl: '红框白底左右图文规则卡',
    });
  }
  add({ id: 'CP_B_QUOTE', hash: hPhoto, file: '2025企业年会盛典互动方案.pptx', p: 10, arch: 'hero_statement', stars: 4, imgs: 1, texts: 1, tc: 'light:bordered', bg: '白底红框', rv: '红白引言过渡' });

  // Deck 3: Warm-red Annual Gala Clean Table Specialist (light, 4 real multi-column tables)
  const hTable = 'c'.repeat(64);
  for (let i = 1; i <= 4; i++) {
    add({
      id: `CP_C_TBL${i}`, hash: hTable, file: '2025集团年会庆典执行手册.pptx', p: i,
      role: '实操执行', arch: i <= 2 ? 'event_rundown' : 'comparison_table', df: i <= 2 ? 'timeline' : 'comparison',
      stars: 4, imgs: 0, texts: 8, tc: 'light:header_footer', bg: '白底红顶', vt: '白底暖红表格', rv: '珊瑚红表头浅粉斑马纹', rl: '白底红表头多列表格清单',
    });
  }

  // Deck 4: Clashing Blue-Cyan Pop-Comic Summer Deck (fake horizontal timeline, mixed blue/orange — MUST NOT WIN!)
  const hClash = 'd'.repeat(64);
  for (let i = 1; i <= 5; i++) {
    add({
      id: `CP_D_CLASH${i}`, hash: hClash, file: '2024六月夏日端午活动策划.pptx', p: i,
      role: '实操执行', arch: 'event_rundown', df: 'timeline', stars: 3, imgs: 0, texts: 4,
      tc: 'light:bordered', bg: '青蓝彩框', vt: '青蓝绿橙波普', rv: '青色蓝色绿色橙色彩框', rl: '单行横向点状时间轴',
    });
  }

  // Deck 5: Rare-Diagram Specialist (light warm-red funnel_flow NOT present in Decks 1-3!)
  const hRare = 'e'.repeat(64);
  add({ id: 'CP_E_FUNNEL', hash: hRare, file: '2025品牌整合营销增长通案.pdf', p: 1, role: '策略规划', arch: 'funnel_flow', df: 'funnel', stars: 5, imgs: 0, texts: 6, tc: 'light:frameless', bg: '白底红点缀', vt: '暖红极简漏斗', rv: '白底暖红四层漏斗图', tr: 'universal' });
  add({ id: 'CP_E_MAT', hash: hRare, file: '2025品牌整合营销增长通案.pdf', p: 2, role: '策略规划', arch: 'matrix_grid', df: 'matrix', stars: 4, imgs: 0, texts: 6, tc: 'light:frameless', bg: '白底红点缀', vt: '暖红矩阵', rv: '白底暖红四宫格', tr: 'universal' });

  // Deck 6: Dark Tech/Corporate Deck (for Pitch dark-mode cross-scenario verification + M1 off-tone pass-through test)
  const hDark = 'f'.repeat(64);
  for (let i = 1; i <= 4; i++) {
    add({
      id: `CP_F_DK${i}`, hash: hDark, file: '2025科技品牌年度整合战略通案.pptx', p: i,
      role: '策略规划', arch: i === 1 ? 'comparison_table' : 'matrix_grid', df: i === 1 ? 'comparison' : 'matrix',
      stars: 4, imgs: i === 4 ? 1 : 0, texts: 6, tc: 'dark:frameless', bg: '深蓝科技黑', vt: '科技蓝深色极简', rv: '深蓝科技质感卡片', rl: i === 1 ? '深色多列对比表格' : '深色多列矩阵', tr: 'universal',
    });
  }

  db.close();
  return { hAnchor, hPhoto, hTable, hClash, hRare, hDark };
}

test('ADR-045: 3-tier scope router handles direct, inherit, anchor-switch & partial chapter cleanly', () => {
  // 1-3 pages fresh -> always direct (even with anchorDeckHash, preventing round3/4/10 regression)
  assert.equal(resolveSelectionScopeMode({ targetContentCount: 3, resolvedAnchorDeckHash: 'aaa' }), 'direct');
  // Explicit --deck-scope or --no-companion-pool -> direct
  assert.equal(resolveSelectionScopeMode({ targetContentCount: 12, hasExplicitDeckScope: true }), 'direct');
  assert.equal(resolveSelectionScopeMode({ targetContentCount: 12, disableCompanionPool: true }), 'direct');
  // Fresh >= 4 content pages -> cohesive_pool
  assert.equal(resolveSelectionScopeMode({ targetContentCount: 5, resolvedAnchorDeckHash: null }), 'cohesive_pool');
  // Partial / reselect with matching prevCohesivePool -> inherit
  const prevPool = { anchorDeckHash: 'a'.repeat(64), companionDecks: [{ deckHash: 'b'.repeat(64) }] };
  assert.equal(
    resolveSelectionScopeMode({ targetContentCount: 2, hasPartialFilter: true, prevCohesivePool: prevPool, resolvedAnchorDeckHash: 'a'.repeat(64) }),
    'inherit',
  );
  // Switching anchor Shell A -> Shell B MUST NOT inherit Shell A's pool!
  assert.equal(
    resolveSelectionScopeMode({ targetContentCount: 6, hasPartialFilter: true, prevCohesivePool: prevPool, resolvedAnchorDeckHash: '9'.repeat(64) }),
    'cohesive_pool',
  );
});

test('ADR-045: rerankWithMmr relaxDeckLock returns multiple strong slides from 2-deck pool without garbage cross-deck forcing', () => {
  const scored = [
    { slideId: 'T1', deckHash: 'compTbl', score: 88, archetype: 'event_rundown', imageSlots: 0 },
    { slideId: 'T2', deckHash: 'compTbl', score: 86, archetype: 'comparison_table', imageSlots: 0 },
    { slideId: 'T3', deckHash: 'compTbl', score: 84, archetype: 'event_rundown', imageSlots: 0 },
    { slideId: 'BAD', deckHash: 'anchor', score: 22, archetype: 'editorial_freeform', imageSlots: 2 },
  ];
  const relaxed = rerankWithMmr(scored, 3, 0.85, { relaxDeckLock: true });
  assert.deepEqual(relaxed.map((c) => c.slideId), ['T1', 'T2', 'T3'], 'must pick 3 strong specialist tables instead of forcing 22-pt garbage');

  const strict = rerankWithMmr(scored, 3, 0.85, { relaxDeckLock: false });
  assert.equal(strict.length, 2, 'default strict MMR retains cross-deck mutual exclusion');
});

test('ADR-045: Dark-Cover + Light-Body anchor picks warm-red Photo + Table specialists, excludes hero_statement & guards M1 pass-through', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym_r11_pool_'));
  try {
    const dbPath = path.join(tmp, 'index.db');
    const { hAnchor, hPhoto, hTable, hClash, hRare, hDark } = createRichMultiScenarioDb(dbPath);

    const planPath = path.join(tmp, 'pages.json');
    const plan = {
      schemaVersion: '2.3',
      deckScenario: 'event',
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '盛典封面', hardEntities: ['年会'] },
        { pageId: 'P02', slideIndex: 2, pageType: 'content', pageRole: '策略规划', archetype: 'matrix_grid', title: '核心策略', imageSlotsNeeded: [], topology: { nodeCount: 4, usesTable: false }, hardEntities: ['策略'] },
        { pageId: 'P03', slideIndex: 3, pageType: 'content', pageRole: '实操执行', archetype: 'event_rundown', title: '晚宴全流程总表', imageSlotsNeeded: [], topology: { nodeCount: 8, usesTable: true }, hardEntities: ['流程表'] },
        { pageId: 'P04', slideIndex: 4, pageType: 'content', pageRole: '实操执行', archetype: 'process_pipeline', title: '互动一', imageSlotsNeeded: [{ slot: '图1' }], topology: { nodeCount: 4, usesTable: false }, borrowedFrom: { deckHash: hDark, contentPageId: 'CP_F_DK2' }, hardEntities: ['互动一'] },
        { pageId: 'P05', slideIndex: 5, pageType: 'content', pageRole: '实操执行', archetype: 'process_pipeline', title: '互动二', imageSlotsNeeded: [{ slot: '图1' }, { slot: '图2' }], topology: { nodeCount: 4, usesTable: false }, hardEntities: ['互动二'] },
        { pageId: 'P06', slideIndex: 6, pageType: 'content', pageRole: '策略规划', archetype: 'funnel_flow', diagramFamily: 'funnel', title: '转化漏斗分析', imageSlotsNeeded: [], topology: { nodeCount: 4, usesTable: false }, hardEntities: ['漏斗'] },
        { pageId: 'P07', slideIndex: 7, pageType: 'content', pageRole: '实操执行', archetype: 'comparison_table', title: '物料采买总清单', imageSlotsNeeded: [], topology: { nodeCount: 4, usesTable: true }, hardEntities: ['物料'] },
        { pageId: 'P08', slideIndex: 8, pageType: 'ending', title: '致谢', hardEntities: ['致谢'] },
      ],
    };
    writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf8');

    const outJson = path.join(tmp, 'batch_candidates.json');
    const outBoard = path.join(tmp, 'selection_board.html');
    await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--scenario', 'event',
      '--anchor-deck', hAnchor.slice(0, 12),
      '--style-query', '红金 暖红 留白',
      '--no-previews',
      '--out', outJson,
      '--board', outBoard,
    ]);

    const batch = JSON.parse(readFileSync(outJson, 'utf8'));
    assert.ok(batch.cohesivePool, 'must persist cohesivePool in batch_candidates.json');
    assert.equal(batch.cohesivePool.contentPolarity, 'light', 'dark cover + light body MUST resolve to light content polarity');
    assert.equal(batch.cohesivePool.contentHueFamily, 'warm_red_gold', 'must never emit light + dark_neon_tech');
    const compHashes = batch.cohesivePool.companionDecks.map((d) => d.deckHash);
    assert.ok(compHashes.includes(hPhoto), 'must select warm-red photo specialist');
    assert.ok(compHashes.includes(hTable), 'must select warm-red multi-column table specialist');
    assert.ok(!compHashes.includes(hClash), 'must reject clashing cyan/blue pop-comic deck');

    const byId = Object.fromEntries(batch.pages.map((p) => [p.pageId, p]));
    // Shell pages locked
    assert.equal(byId.P01.shellLocked, true);
    assert.equal(byId.P08.shellLocked, true);
    // Table pages get clean 0-img tables from hTable (NOT dark snake rundown)
    assert.equal(byId.P03.candidates[0].deckHash, hTable);
    assert.equal(byId.P07.candidates[0].deckHash, hTable);
    // Photo pages get photo splits from hPhoto, never hero_statement quote, and M1 dark borrowed slide is DROPPED!
    assert.equal(byId.P04.candidates[0].deckHash, hPhoto);
    assert.ok(byId.P04.candidates.every((c) => c.slideId !== 'CP_F_DK2'), 'off-tone dark M1 slide must be dropped inside light cohesive pool');
    assert.ok(byId.P04.candidates.every((c) => c.slideId !== 'CP_B_QUOTE'), 'hero_statement must be excluded from structured content scoped recall');
    assert.notEqual(byId.P04.candidates[0].slideId, byId.P05.candidates[0].slideId, 'progressive soft penalty must alternate across sibling slides');
    // Rare funnel_flow triggers calibrated Escape Hatch -> picks CP_E_FUNNEL
    assert.equal(byId.P06.candidates[0].slideId, 'CP_E_FUNNEL');
    assert.equal(byId.P06.candidates[0].fromEscapeHatch, true);
    assert.ok(batch.cohesivePool.escapePages.includes('P06'));

    const boardHtml = readFileSync(outBoard, 'utf8');
    assert.ok(boardHtml.includes('同系选版池'), 'selection board must render cohesive pool banner');
    assert.ok(boardHtml.includes('[同系搭档]'), 'selection board must render companion deck badge');
    assert.ok(boardHtml.includes('[稀缺图谱]'), 'selection board must render rare-diagram escape badge');

    // Inherit mode check on partial `--pages P05` re-search
    await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--scenario', 'event',
      '--anchor-deck', hAnchor,
      '--pages', 'P05',
      '--no-previews',
      '--out', outJson,
      '--board', outBoard,
    ]);
    const inherited = JSON.parse(readFileSync(outJson, 'utf8'));
    assert.equal(inherited.cohesivePool.mode, 'inherit', 'partial re-search must inherit existing cohesive pool');
    assert.deepEqual(inherited.cohesivePool.companionDecks.map((d) => d.deckHash), compHashes);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-045: Pitch dark-mode cross-scenario & Client-VI no-anchor modes never starve or mix polarities', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym_r11_scen_'));
  try {
    const dbPath = path.join(tmp, 'index.db');
    const { hDark } = createRichMultiScenarioDb(dbPath);
    const pitchPages = Array.from({ length: 5 }, (_, i) => ({
      pageId: `P0${i + 1}`,
      slideIndex: i + 1,
      pageType: 'content',
      archetype: i === 0 ? 'comparison_table' : 'matrix_grid',
      topology: { usesTable: i === 0, nodeCount: 4 },
      imageSlotsNeeded: [],
      title: `商业计划模块${i + 1}`,
    }));
    const pool = buildCohesiveCompanionPool(dbPath, {
      contentPages: pitchPages,
      anchorDeckHash: null,
      explicitTone: 'dark',
      styleQuery: '科技 深蓝 极简',
      scenario: 'pitch',
      mode: 'cohesive_pool',
    });
    assert.equal(pool.contentPolarity, 'dark');
    assert.ok(pool.poolHashes.includes(hDark), 'dark pitch must cleanly recruit dark corporate/marketing deck across scenarios');
    for (const c of pool.companionDecks) {
      assert.equal(c.polarity, 'dark', 'no-anchor mode must lock all companions to same polarity');
    }

    // M1 pass-through helper unit check: tone-compatible external M1 card demotes to reference when core is adequate
    const res = evaluateM1PassThroughInPool(
      { deckHash: 'x'.repeat(64), tonePolarity: 'light', background: '白底红字' },
      { corePoolSet: new Set(['a'.repeat(64)]), targetPolarity: 'light', targetHueFamily: 'warm_red_gold', coreAdequate: true },
    );
    assert.equal(res.action, 'demote_reference');

    // Structural adequacy honors photo-split companion evidence_showcase without false escape
    assert.equal(
      isCandidateStructurallyAdequate(
        { archetype: 'evidence_showcase', imageSlots: 2, score: 70, scoreBreakdown: { struct: 46, gate: 0.9 } },
        { effectiveArchetype: 'process_pipeline', usesTable: false, targetImages: 2 },
      ),
      true,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
