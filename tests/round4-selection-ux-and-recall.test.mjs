import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { runCli } from '../packages/pptx-cli/src/cli/deck.mjs';
import { runProviderCli, searchSlidesV2 } from '../packages/pptx-cli/src/m2-provider/index.mjs';

function createTinyPngBuf() {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
}

function buildRound4TestDb(dbPath) {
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
      transferability TEXT,
      capacity_tier TEXT,
      image_slots INTEGER,
      text_slots INTEGER,
      tone_chrome TEXT,
      background TEXT,
      visual_traits TEXT,
      raw_title TEXT,
      raw_layout TEXT,
      raw_visual TEXT,
      logic TEXT,
      page_status TEXT,
      preview_status TEXT
    );
  `);

  const ins = db.prepare(`
    INSERT INTO pages (
      content_page_id, full_sha256, file_name, physical_page, page_type,
      business_purpose, business_topic, archetype, diagram_family, aesthetic_tier,
      transferability, capacity_tier, image_slots, text_slots, tone_chrome,
      background, visual_traits, raw_title, raw_layout, raw_visual, logic,
      page_status, preview_status
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);

  const hShellA = 'a'.repeat(64);
  const hShellB = 'b'.repeat(64);
  const hEventC = 'c'.repeat(64);
  const hEventD = 'd'.repeat(64);
  const hFmcgRed = 'e'.repeat(64);
  const hXhsRed = 'f'.repeat(64);

  // Shell A: Festive Red-Gold Event Deck (with cover + section + ending + 2 content)
  ins.run('CP_SA_COV', hShellA, '2025新春盛典“福启新程”活动策划方案.pptx', 1, '封面', '策略规划', '新春年会活动', 'hero_statement', null, 4, 'adaptable', 'compact', 0, 2, 'solid:red', '正红鎏金渐变底', '红金 国风 新春 鎏金 喜庆', '福启新程 2025新春盛典', '居中大字封面', '红金书法', '主视觉', '可用', '已就绪');
  ins.run('CP_SA_SEC', hShellA, '2025新春盛典“福启新程”活动策划方案.pptx', 5, '章节页', '策略规划', '新春年会活动', 'hero_statement', null, 4, 'universal', 'compact', 0, 2, 'solid:red', '正红鎏金底', '红金 新春 章节过渡', 'PART 01 序厅签到', '左右章节页', '鎏金线条', '章节过渡', '可用', '已就绪');
  ins.run('CP_SA_END', hShellA, '2025新春盛典“福启新程”活动策划方案.pptx', 20, '封底', '策略规划', '新春年会活动', 'hero_statement', null, 4, 'universal', 'compact', 0, 1, 'solid:red', '正红鎏金底', '红金 新春 致谢封底', '感谢聆听', '居中致谢封底', '红金祥云', '致谢', '可用', '已就绪');
  ins.run('CP_SA_C1', hShellA, '2025新春盛典“福启新程”活动策划方案.pptx', 6, '正文页', '实操执行', '新春年会活动', 'process_pipeline', 'flow', 3, 'universal', 'medium', 0, 6, 'light:bordered', '暖白底红金描边', '红白 极简 红金 晚宴 流程步骤', '序厅签到三步动线闭环', '三步水平流程卡片', '红白清雅', '三步递进', '可用', '已就绪');

  // Shell B: Modern Red-White Gala Deck (cover + section + ending + 1 content)
  ins.run('CP_SB_COV', hShellB, '2025赖茅新春答谢晚宴活动策划方案.pptx', 1, '封面', '策略规划', '新春答谢晚宴', 'hero_statement', null, 4, 'adaptable', 'compact', 0, 2, 'solid:red', '深红丝绸鎏金底', '红白 红金 鎏金 晚宴 现代', '迎春家宴 感恩同行', '现代留白封面', '红金丝绸', '主视觉', '可用', '已就绪');
  ins.run('CP_SB_SEC', hShellB, '2025赖茅新春答谢晚宴活动策划方案.pptx', 4, '章节页', '策略规划', '新春答谢晚宴', 'hero_statement', null, 4, 'universal', 'compact', 0, 2, 'light:bordered', '极简暖白底红竖签', '红白 极简 留白 现代 晚宴', '壹 · 序厅氛围营造', '白底朱红章节页', '红白留白', '章节过渡', '可用', '已就绪');
  ins.run('CP_SB_END', hShellB, '2025赖茅新春答谢晚宴活动策划方案.pptx', 18, '封底', '策略规划', '新春答谢晚宴', 'hero_statement', null, 4, 'universal', 'compact', 0, 1, 'solid:red', '深红丝绸鎏金底', '红金 鎏金 晚宴 封底', 'THANK YOU', '红金致谢页', '鎏金光效', '致谢', '可用', '已就绪');
  ins.run('CP_SB_C1', hShellB, '2025赖茅新春答谢晚宴活动策划方案.pptx', 7, '正文页', '实操执行', '新春答谢晚宴', 'matrix_grid', 'matrix', 3, 'universal', 'medium', 0, 6, 'light:bordered', '纯白底朱红标题栏', '红白 极简 留白 晚宴 四栏卡片', '餐间四轮互动亮点总览', '四栏均分卡片', '红白极简', '四栏并列', '可用', '已就绪');

  // Additional Event Decks C & D (rich 3★/4★ event content layouts for reselection testing!)
  for (let i = 1; i <= 5; i++) {
    ins.run(`CP_EC_P${i}`, hEventC, '2026企业集团年会联欢庆典落地方案.pptx', i + 2, '正文页', '实操执行', '企业年会联欢', 'process_pipeline', 'flow', i <= 2 ? 4 : 3, 'universal', 'medium', 0, 6, 'light:frameless', '米白底暖红强调', '红白 极简 年会 活动流程 执行步骤', `年会环节流程模块${i}`, '四步水平流程条', '暖红留白', '四步流程', '可用', '已就绪');
  }
  for (let i = 1; i <= 5; i++) {
    ins.run(`CP_ED_M${i}`, hEventD, '2025高校教师迎新晚会策划执行方案.pptx', i + 2, '正文页', '实操执行', '高校迎新联欢', 'matrix_grid', 'matrix', i <= 2 ? 4 : 3, 'universal', 'medium', 0, 6, 'light:bordered', '白底酒红强调', '红白 极简 晚会 联欢 互动机制', `互动环节执行矩阵${i}`, '四格结构化卡片', '酒红极简', '并列卡片', '可用', '已就绪');
  }

  // Competing Off-Domain Red-Colored Marketing, Private-Domain & App-Retention Decks (MUST NOT hijack `--scenario event`!)
  ins.run('CP_FMCG_1', hFmcgRed, '2022王老吉红罐品牌传播月报及抖音种草结案复盘.pdf', 8, '正文页', '结案复盘', '抖音种草月报', 'process_pipeline', 'flow', 4, 'universal', 'medium', 0, 6, 'light:bordered', '白底大红罐配色', '红白 极简 红金 品牌月报 抖音 投放 复盘', '抖音KFS投放复盘节奏', '三步投放漏斗', '红白商务', '三步流程', '可用', '已就绪');
  ins.run('CP_XHS_1', hXhsRed, '2024小红书留学行业种草内容营销通案.pdf', 12, '正文页', '策略规划', '小红书种草营销', 'matrix_grid', 'matrix', 4, 'universal', 'medium', 0, 6, 'light:bordered', '白底小红书红卡片', '红白 极简 小红书 种草 达人 KOL 信息流', '小红书达人矩阵种草打法', '四栏达人矩阵', '小红书红白', '四栏并列', '可用', '已就绪');
  ins.run('CP_APP_1', '1'.repeat(64), '2024卡萨帝小程序用户运营优化方案.pdf', 9, '正文页', '实操执行', '签到活动与会员任务', 'process_pipeline', 'flow', 4, 'universal', 'medium', 0, 6, 'light:bordered', '白底红金点缀', '红白 极简 晚宴 流程 签到', '小程序每日签到活动流程', '三步签到流程', '红白极简', '三步流程', '可用', '已就绪');

  db.close();
  return { hShellA, hShellB, hEventC, hEventD, hFmcgRed, hXhsRed };
}

test('ADR-027: Channel 4 Chinese-keyword scenario recall fires on --scenario event & event decks outrank off-domain red FMCG/seeding decks', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym_r4_scen_'));
  try {
    const dbPath = path.join(tmp, 'test.db');
    buildRound4TestDb(dbPath);

    const res = searchSlidesV2(dbPath, {
      pageType: 'content',
      archetype: 'process_pipeline',
      diagramFamily: 'flow',
      scenario: 'event',
      styleQuery: '红白 极简 红金 鎏金 晚宴',
      preferredTonePolarity: 'light',
      limit: 3,
    });

    assert.ok(res.recallStats.scenarioDomain > 0, `Channel 4 scenarioDomain MUST recall Chinese event rows under --scenario event (got ${res.recallStats.scenarioDomain})`);
    assert.ok(res.candidates.length >= 2);
    const top1 = res.candidates[0];
    assert.equal(top1.sameScenarioMatch, true, `Top #1 must be a same-scenario event layout (got ${top1.slideId} from ${top1.fileName})`);
    assert.ok(top1.fileName && /活动|年会|晚宴|晚会|盛典/.test(top1.fileName), `Top #1 must expose real event fileName (got "${top1.fileName}")`);
    assert.notEqual(top1.slideId, 'CP_FMCG_1', 'Off-domain red FMCG seeding report must NOT hijack #1 under --scenario event');
    assert.notEqual(top1.slideId, 'CP_APP_1', 'App mini-program retention deck with slide micro-topic "签到活动" must NOT hijack #1 under --scenario event');
    const appHit = res.candidates.find((c) => c.slideId === 'CP_APP_1');
    if (appHit) assert.equal(appHit.sameScenarioMatch, false, 'Deck-first taxonomy must classify 小程序用户运营 as non-event');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-028: In-place locked shells, default-unchecked reselection board, --reselect-from exclusion loop & build-blueprint guard', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym_r4_board_'));
  try {
    const dbPath = path.join(tmp, 'test.db');
    const { hShellB } = buildRound4TestDb(dbPath);
    const ymDir = path.join(tmp, 'YuanMouPPT');
    mkdirSync(ymDir, { recursive: true });

    const planPath = path.join(ymDir, 'pages.json');
    writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'event',
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', pageRole: '策略规划', title: '同心育桃李 · 暖岁启新程' },
        { pageId: 'P02', slideIndex: 2, pageType: 'content', pageRole: '实操执行', archetype: 'process_pipeline', diagramFamily: 'flow', title: '序厅三步签到动线' },
        { pageId: 'P03', slideIndex: 3, pageType: 'section', pageRole: '策略规划', title: 'PART 02 餐间互动环节' },
        { pageId: 'P04', slideIndex: 4, pageType: 'content', pageRole: '实操执行', archetype: 'matrix_grid', diagramFamily: 'matrix', title: '四轮全员破冰互动机制' },
        { pageId: 'P05', slideIndex: 5, pageType: 'ending', pageRole: '策略规划', title: '暖岁启新程 感谢同行' },
      ],
    }, null, 2));

    const candPath = path.join(ymDir, 'batch_candidates.json');
    const boardPath = path.join(ymDir, 'selection_board.html');

    // Round 1 batch-search anchored on Shell B
    const r1 = await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--scenario', 'event',
      '--anchor-deck', hShellB.slice(0, 12),
      '--style-query', '红白 极简 晚宴',
      '--tone', 'light',
      '--limit', '3',
      '--no-previews',
      '--out', candPath,
      '--board', boardPath,
    ]);

    assert.equal(r1.shellLockedCount, 3, 'Cover, Section, Ending must be locked in-place (3 pages)');
    assert.equal(r1.selectablePagesCount, 2, 'Only 2 content pages should be selectable');

    const batch1 = JSON.parse(readFileSync(candPath, 'utf8'));
    assert.equal(batch1.pages[0].shellLocked, true);
    assert.equal(batch1.pages[0].candidates.length, 1);
    assert.equal(batch1.pages[0].candidates[0].slideId, 'CP_SB_COV');
    assert.equal(batch1.pages[2].shellLocked, true);
    assert.equal(batch1.pages[2].candidates[0].slideId, 'CP_SB_SEC');
    assert.equal(batch1.pages[4].shellLocked, true);
    assert.equal(batch1.pages[4].candidates[0].slideId, 'CP_SB_END');

    // Board HTML verification: locked shells fixed in-place, content cards default UNCHECKED, source deck names shown
    const html1 = readFileSync(boardPath, 'utf8');
    assert.ok(html1.includes('已锁定主视觉套壳 · 无需重选'), 'Board must show read-only locked shell bars');
    assert.ok(html1.includes('data-shell-locked="1"'), 'Board must tag locked shells with data-shell-locked="1"');
    assert.ok(!/<input type="radio"[^>]*\bchecked\b/.test(html1), 'Default initial board MUST have ZERO pre-checked content radios');
    assert.ok(html1.includes('来源：'), 'Board candidate cards must display source deck fileName');
    assert.ok(html1.includes('[同场景]'), 'Board candidate cards must show same-scenario badge');

    // User picks P02, leaves P04 UNCHECKED (reselect: ['P04'])
    const p02PickedId = batch1.pages[1].candidates[0].slideId;
    const p04RejectedIds = batch1.pages[3].candidates.map((c) => c.slideId);
    const selPartialPath = path.join(ymDir, 'selections_partial.json');
    writeFileSync(selPartialPath, JSON.stringify({
      lockedShell: { P01: 'CP_SB_COV', P03: 'CP_SB_SEC', P05: 'CP_SB_END' },
      selected: { P02: p02PickedId },
      reselect: ['P04'],
    }, null, 2));

    // build-blueprint MUST refuse partial selections unless --allow-partial
    await assert.rejects(
      () => runProviderCli(['build-blueprint', '--candidates', candPath, '--selections', selPartialPath, '--out', path.join(ymDir, 'bp_fail.json')]),
      /RESELECT_PENDING/,
    );

    // Run --reselect-from: ONLY P04 refreshes, rejected P04 candidates auto-excluded, P02 stays pre-checked on board
    const r2 = await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--scenario', 'event',
      '--anchor-deck', hShellB.slice(0, 12),
      '--style-query', '红白 极简 晚宴',
      '--tone', 'light',
      '--reselect-from', selPartialPath,
      '--limit', '3',
      '--no-previews',
      '--out', candPath,
      '--board', boardPath,
    ]);

    assert.equal(r2.updatedPagesCount, 1, '--reselect-from must refresh ONLY the 1 unchecked page (P04)');
    const batch2 = JSON.parse(readFileSync(candPath, 'utf8'));
    const p04NewIds = batch2.pages[3].candidates.map((c) => c.slideId);
    assert.ok(p04NewIds.length > 0, 'P04 must receive fresh candidates');
    for (const oldId of p04RejectedIds) {
      assert.ok(!p04NewIds.includes(oldId), `Rejected candidate ${oldId} must be auto-excluded on reselect`);
    }

    const html2 = readFileSync(boardPath, 'utf8');
    const checkedMatches = html2.match(/<input type="radio"[^>]*\bchecked\b/g) || [];
    assert.equal(checkedMatches.length, 1, 'After --reselect-from, ONLY previously picked P02 should be checked while refreshed P04 remains unchecked');
    assert.ok(checkedMatches[0].includes(`value="${p02PickedId}"`), 'Preserved checked card must match user-selected P02 slideId');

    // Now user finishes picking P04 -> reselect: [] -> build-blueprint succeeds with all 5 pages
    const selFinalPath = path.join(ymDir, 'selections_final.json');
    writeFileSync(selFinalPath, JSON.stringify({
      lockedShell: { P01: 'CP_SB_COV', P03: 'CP_SB_SEC', P05: 'CP_SB_END' },
      selected: { P02: p02PickedId, P04: p04NewIds[0] },
      reselect: [],
    }, null, 2));

    const bp = await runProviderCli([
      'build-blueprint',
      '--candidates', candPath,
      '--selections', selFinalPath,
      '--out', path.join(ymDir, 'deck_blueprint.json'),
    ]);
    assert.equal(bp.slides.length, 5);
    assert.equal(bp.slides[0].selectedTemplateId, 'CP_SB_COV');
    assert.equal(bp.slides[1].selectedTemplateId, p02PickedId);
    assert.equal(bp.slides[2].selectedTemplateId, 'CP_SB_SEC');
    assert.equal(bp.slides[3].selectedTemplateId, p04NewIds[0]);
    assert.equal(bp.slides[4].selectedTemplateId, 'CP_SB_END');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-029 + ADR-043: search-shells --decks & --labels compose curated shells into shells.json without redundant shell_trio.html', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym_r4_shells_'));
  try {
    const dbPath = path.join(tmp, 'test.db');
    const { hShellA, hShellB } = buildRound4TestDb(dbPath);
    const outJson = path.join(tmp, 'YuanMouPPT/shells/shells.json');

    const res = await runProviderCli([
      'search-shells',
      '--db', dbPath,
      '--decks', `${hShellA.slice(0, 12)},${hShellB.slice(0, 12)}`,
      '--labels', '经典正红鎏金 · 书法盛典风|质感红白留白 · 现代鎏金晚宴风',
      '--no-previews',
      '--out', outJson,
    ]);

    assert.equal(res.curated, true);
    assert.equal(res.shells.length, 2);
    assert.equal(res.shells[0].shellLabel, 'A');
    assert.equal(res.shells[0].styleTitle, '经典正红鎏金 · 书法盛典风');
    assert.equal(res.shells[1].shellLabel, 'B');
    assert.equal(res.shells[1].styleTitle, '质感红白留白 · 现代鎏金晚宴风');
    assert.equal(existsSync(path.join(tmp, 'YuanMouPPT/shells/shell_trio.html')), false, 'ADR-043: no redundant shell_trio.html');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-030: YuanMouPPT/ workspace defaults, M0 assets_summary.md, M1 outline.md, compact ref-deck-outline & audit-gaps refresh', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym_r4_ux_'));
  try {
    const dbPath = path.join(tmp, 'test.db');
    const { hShellA, hShellB, hEventC } = buildRound4TestDb(dbPath);
    const imgDir = path.join(tmp, 'imgs');
    const ymDir = path.join(tmp, 'YuanMouPPT');
    mkdirSync(imgDir, { recursive: true });
    mkdirSync(ymDir, { recursive: true });

    writeFileSync(path.join(imgDir, 'venue_clean.png'), createTinyPngBuf());
    writeFileSync(path.join(imgDir, 'dirty_watermark.png'), Buffer.concat([createTinyPngBuf(), Buffer.from('extra')]));

    // 1. M0 collect-assets auto-writes YuanMouPPT/assets_summary.md
    const manifestPath = path.join(ymDir, 'asset_manifest.json');
    const m0Res = await runCli(['collect-assets', '--dir', imgDir, '--out', manifestPath]);
    assert.ok(m0Res.assetsSummaryPath && existsSync(m0Res.assetsSummaryPath), 'M0 must auto-emit assets_summary.md');
    assert.ok(readFileSync(m0Res.assetsSummaryPath, 'utf8').includes('venue_clean.png'));

    // Mark dirty image unusable and verify audit-gaps refreshes assets_summary.md
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const dirty = manifest.assets.find((a) => a.filename === 'dirty_watermark.png');
    dirty.usable = false;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    // 2. M1 ref-deck-outline defaults to compact outlineLines
    const outlineRes = await runCli(['ref-deck-outline', '--db', dbPath, '--deck', hEventC.slice(0, 12)]);
    assert.equal(outlineRes.compact, true);
    assert.ok(Array.isArray(outlineRes.outlineLines) && outlineRes.outlineLines.length === 5);

    // 3. M1 validate-plan auto-writes human-readable YuanMouPPT/outline.md
    const planPath = path.join(ymDir, 'pages.json');
    writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'event',
      borrowedDecks: [
        { deckHash: hShellA, fileName: 'A.pptx', usage: '套壳参考' },
        { deckHash: hShellB, fileName: 'B.pptx', usage: '结构参考' },
        { deckHash: hEventC, fileName: 'C.pptx', usage: '流程参考' },
      ],
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', pageRole: '策略规划', title: '封面测试', logicType: 'hierarchy', hardEntities: ['主题'], topology: { nodeCount: 1, weightMode: 'balanced', verticalLayers: 1, maxNestingDepth: 1, usesTable: false } },
        { pageId: 'P02', slideIndex: 2, pageType: 'content', pageRole: '实操执行', archetype: 'process_pipeline', logicType: 'process', title: '序厅签到三步动线', coreMessage: '三步闭环防拥堵', hardEntities: ['签到', '领券', '入座'], topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 2, maxNestingDepth: 1, usesTable: false } },
      ],
    }, null, 2));

    const valRes = await runCli(['validate-plan', '--plan', planPath]);
    assert.equal(valRes.ok, true);
    assert.ok(valRes.outlineMdPath && existsSync(valRes.outlineMdPath), 'validate-plan must auto-emit YuanMouPPT/outline.md');
    const outlineMd = readFileSync(valRes.outlineMdPath, 'utf8');
    assert.ok(outlineMd.includes('序厅签到三步动线') && outlineMd.includes('三步闭环防拥堵'));

    // 4. audit-gaps refreshes assets_summary.md to exclude usable:false dirty image
    const gapRes = await runCli(['audit-gaps', '--plan', planPath, '--assets', manifestPath, '--out', path.join(ymDir, 'gaps_report.json')]);
    assert.equal(gapRes.availableAssetsCount, 1);
    assert.equal(gapRes.screenedOutAssetsCount, 1);
    const refreshedSummary = readFileSync(path.join(ymDir, 'assets_summary.md'), 'utf8');
    assert.ok(refreshedSummary.includes('venue_clean.png'));
    assert.ok(!refreshedSummary.includes('dirty_watermark.png'), 'audit-gaps must strip usable:false dirty images from assets_summary.md');

    // 5. plan-workers emits YuanMouPPT/slides/... paths when plan sits in YuanMouPPT/
    const wp = await runCli(['plan-workers', '--plan', planPath, '--out', path.join(ymDir, 'worker_plan.json')]);
    assert.equal(wp.waves[0].workers[0].layoutPath, 'YuanMouPPT/slides/P01/layout.json');

    // 6. Machine-enforced STALE_GAPS_REPORT guard: hand-editing pages.json without re-running audit-gaps MUST block batch-search
    const mutatedPlan = JSON.parse(readFileSync(planPath, 'utf8'));
    mutatedPlan.pages = mutatedPlan.pages.slice(0, 1);
    writeFileSync(planPath, JSON.stringify(mutatedPlan, null, 2));
    await assert.rejects(
      () => runProviderCli(['batch-search', '--db', dbPath, '--plan', planPath, '--no-previews', '--out', path.join(ymDir, 'b.json'), '--board', path.join(ymDir, 'b.html')]),
      /STALE_GAPS_REPORT/,
    );
    // Re-running audit-gaps refreshes planPagesCount + planSha256 and unblocks batch-search
    await runCli(['audit-gaps', '--plan', planPath, '--assets', manifestPath, '--out', path.join(ymDir, 'gaps_report.json')]);
    const okAfterRefresh = await runProviderCli(['batch-search', '--db', dbPath, '--plan', planPath, '--no-previews', '--out', path.join(ymDir, 'b.json'), '--board', path.join(ymDir, 'b.html')]);
    assert.equal(okAfterRefresh.ok, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
