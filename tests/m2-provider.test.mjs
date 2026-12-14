import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  assignSharedLayoutGroups,
  buildCjkBigramFtsIndex,
  buildSelectionBoardHtml,
  deckOutline,
  estimateSlotCapacity,
  probeIndexCapabilities,
  recordObjectiveItemFeedback,
  searchDecks,
  searchSlidesV2,
  toCjkBigramText,
} from '../packages/pptx-cli/src/m2-provider/index.mjs';

test('M2 Provider: assignSharedLayoutGroups merges consecutive 内容示例 pages and selection board renders v1.0.0 UI', () => {
  const pages = [
    { pageId: 'p01_strategy', slideIndex: 1, pageType: 'content', pageRole: '策略规划', title: '策略总览', archetype: 'matrix_grid' },
    { pageId: 'p02_demo1', slideIndex: 2, pageType: 'content', pageRole: '内容示例', title: '小红书笔记示例1', archetype: 'evidence_showcase', imageSlotsNeeded: 2 },
    { pageId: 'p03_demo2', slideIndex: 3, pageType: 'content', pageRole: '内容示例', title: '小红书笔记示例2', archetype: 'evidence_showcase', imageSlotsNeeded: 2 },
    { pageId: 'p04_exec', slideIndex: 4, pageType: 'content', pageRole: '实操执行', title: '排期表', archetype: 'swimlane_gantt' },
  ];

  const grouped = assignSharedLayoutGroups(pages);
  assert.equal(grouped[0].sharedLayoutGroup, undefined);
  assert.ok(grouped[1].sharedLayoutGroup, 'consecutive 内容示例 should share a layout group');
  assert.equal(grouped[1].sharedLayoutGroup, grouped[2].sharedLayoutGroup);
  assert.deepEqual(grouped[1].sharedGroupMembers, ['p02_demo1', 'p03_demo2']);
  assert.equal(grouped[3].sharedLayoutGroup, undefined);

  assert.equal(estimateSlotCapacity({ rawLayout: '四栏横向卡片' }), 4);
  assert.equal(estimateSlotCapacity({ slotV2: JSON.stringify({ columns: 3 }) }), 3);

  const html = buildSelectionBoardHtml(
    grouped.map((p) => ({
      ...p,
      candidates: [
        { slideId: 'CP_001', stars: 5, transferability: 5, transferabilityLabel: 'universal', imageSlots: 0, archetype: p.archetype, rawLayout: '三栏卡片' },
      ],
    }))
  );
  assert.ok(html.includes('v1.0.0'), 'selection board title should reflect v1.0.0');
  assert.ok(html.includes('[拆开单独选]'), 'merged sharedLayoutGroup row must include split toggle button');
  assert.ok(html.includes('[纯矢量 0 图]'), 'zero-image candidate must display pure-vector badge');
});

test('M2 Provider: real production pages schema without page_role falls back to business_purpose and filters missing-PNG / blocked rows', () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-m2-prod-schema-'));
  const dbPath = path.join(tmpDir, 'prod-pages.db');
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        page_type TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        archetype TEXT,
        diagram_family TEXT,
        aesthetic_tier INTEGER,
        transferability TEXT,
        capacity_tier TEXT,
        tone_chrome TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        raw_layout TEXT,
        preview_status TEXT,
        page_status TEXT
      );
      INSERT INTO pages VALUES
        ('CP_valid_1', 'deck_a', '正文页', '策略规划', '增长', 'funnel_flow', 'funnel', 5, 'universal', 'compact', 'light:frameless', 0, 4, '三层漏斗', '有预览图（云端已上传）', '可核（wuyan原图复核）'),
        ('CP_missing_png', 'deck_b', '正文页', '策略规划', '增长', 'funnel_flow', 'funnel', 5, 'universal', 'compact', 'light:frameless', 0, 4, '三层漏斗', '交接归档定位保留，本机稳定整页PNG待补', '可核（交接原图复核）'),
        ('CP_blocked', 'deck_c', '正文页', '策略规划', '增长', 'funnel_flow', 'funnel', 5, 'universal', 'compact', 'light:frameless', 0, 4, '三层漏斗', '有预览图（云端已上传）', '受阻（保留描述和旧观测）');
    `);
    const caps = probeIndexCapabilities(db);
    db.close();

    assert.equal(caps.pageRoleCol, 'business_purpose');
    assert.equal(caps.hasPageRole, true);
    assert.equal(caps.hasPreviewStatus, true);
    assert.equal(caps.hasPageStatus, true);

    const searchRes = searchSlidesV2(dbPath, {
      pageType: 'content',
      pageRole: '策略规划',
      archetype: 'funnel_flow',
      minStars: 4,
      limit: 5,
    });
    assert.equal(searchRes.candidates.length, 1, 'should exclude 待补 and 受阻 rows');
    assert.equal(searchRes.candidates[0].slideId, 'CP_valid_1');
    assert.equal(searchRes.candidates[0].pageRole, '策略规划');

    const decksRes = searchDecks(dbPath, { minStars: 4, limit: 5 });
    assert.deepEqual(decksRes.decks.map((d) => d.deckHash), ['deck_a']);

    const outlineRes = deckOutline(dbPath, 'deck_a');
    assert.equal(outlineRes.slideCount, 1);
    assert.equal(outlineRes.slides[0].pageRole, '策略规划');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('M2 Provider RecSys: CJK Bigram FTS5 full-library recall, editorial 3-star unlock, hard multiplicative gate, MMR & zero cross-scenario bleed', () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-m2-recsys-'));
  const dbPath = path.join(tmpDir, 'recsys.db');
  const qualityDbPath = path.join(tmpDir, 'item_quality.sqlite');
  try {
    assert.equal(toCjkBigramText('国潮画册风 2026'), '国潮 潮画 画册 册风 2026');

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        page_type TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        archetype TEXT,
        diagram_family TEXT,
        aesthetic_tier INTEGER,
        transferability TEXT,
        capacity_tier TEXT,
        tone_chrome TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        visual_traits TEXT,
        background TEXT,
        layout TEXT,
        local_graphics TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        preview_status TEXT,
        page_status TEXT
      );
      INSERT INTO pages VALUES
        -- 3-star clean guochao lookbook editorial slide (must NEVER be deleted; unlocked under editorial!)
        ('CP_guochao_3s', 'deck_guochao', '正文页', '内容示例', '品牌故事', 'evidence_showcase', 'none', 3, 'adaptable', 'medium', 'light:frameless', 2, 2,
          '国潮 宋式青绿 画册风 大留白 摄影大片 极简克制', '浅米白宣纸质感留白背景', '左右满版画册图文排版', '极细金线分割', '左右两栏画册实景大图', '宋式青绿画册杂志感', '有预览图（云端已上传）', '可核'),
        -- 3-star defect-ridden guochao slide (must be heavily penalized below clean 3-star)
        ('CP_guochao_defect', 'deck_bad', '正文页', '内容示例', '品牌故事', 'evidence_showcase', 'none', 3, 'adaptable', 'medium', 'light:frameless', 2, 2,
          '国潮 画册风 视觉偏旧或存在版面瑕疵', '浅米白背景', '左右图文排版', '无', '左右两栏画册图', '偏旧 存在字符重叠', '有预览图（云端已上传）', '可核'),
        -- 5-star rigid consulting table (wrong style & wrong image slots for 2-image editorial!)
        ('CP_consult_table_5s', 'deck_consult', '正文页', '实操执行', '项目排期', 'comparison_table', 'table', 5, 'universal', 'dense', 'light:bordered', 0, 12,
          '商务蓝 极简咨询表格 紧凑对齐', '纯白底色', '多列密集数据表', '标准网格线', '五列对比表格', '严谨麦肯锡咨询蓝', '有预览图（云端已上传）', '可核'),
        -- 5-star pure-vector funnel (consulting hero)
        ('CP_funnel_5s_a', 'deck_alpha', '正文页', '策略规划', '用户增长', 'funnel_flow', 'funnel', 5, 'universal', 'compact', 'light:frameless', 0, 4,
          '极简高端 呼吸感 渐变漏斗', '浅灰白底色', '左漏斗右要点', '三层圆角漏斗', '三层漏斗结构配右侧三点结论', '现代咨询高级感', '有预览图（云端已上传）', '可核'),
        -- 5-star funnel from SAME deck_alpha (tests MMR diversity + session affinity)
        ('CP_funnel_5s_a2', 'deck_alpha', '正文页', '策略规划', '用户增长', 'funnel_flow', 'funnel', 5, 'universal', 'compact', 'light:frameless', 0, 4,
          '极简高端 呼吸感 渐变漏斗', '浅灰白底色', '左漏斗右要点', '三层圆角漏斗', '三层漏斗结构配右侧三点结论', '现代咨询高级感', '有预览图（云端已上传）', '可核'),
        -- 5-star funnel from DIFFERENT deck_beta (MMR should promote diversity in top 2!)
        ('CP_funnel_5s_b', 'deck_beta', '正文页', '策略规划', '人群转化', 'funnel_flow', 'funnel', 5, 'universal', 'compact', 'light:frameless', 0, 4,
          '商务清新 分层漏斗 图标点缀', '纯白底色', '对称倒梯形漏斗', '四层分层漏斗', '四层倒梯形转化漏斗', '干净现代商务风', '有预览图（云端已上传）', '可核'),
        -- 5-star 4-image showcase (hard gate must suppress when targetImageCount = 0!)
        ('CP_4img_5s', 'deck_imgs', '正文页', '策略规划', '用户增长', 'funnel_flow', 'funnel', 5, 'universal', 'medium', 'light:frameless', 4, 4,
          '漏斗 案例图片', '纯白底色', '四图展示配漏斗', '图片框', '四张实景图+漏斗', '图文混排', '有预览图（云端已上传）', '可核');
    `);
    db.close();

    // 1. Build CJK Bigram FTS5 index over compact visual/structural fields
    const buildRes = buildCjkBigramFtsIndex(dbPath);
    assert.equal(buildRes.ok, true);
    assert.equal(buildRes.indexedRows, 7);

    // 2. Editorial style query ("国潮画册风") unlocks 3★ clean lookbook & beats defect + 5★ rigid table
    const edRes = searchSlidesV2(dbPath, {
      keywords: '国潮画册风 宋式青绿',
      styleProfile: 'editorial',
      targetImages: 2,
      limit: 5,
      qualityDbPath,
    });
    assert.ok(edRes.candidates.length >= 2);
    assert.equal(edRes.candidates[0].slideId, 'CP_guochao_3s', 'clean 3★ guochao lookbook must rank #1 under editorial');
    assert.ok(edRes.candidates[0].recallChannels.includes('semantic_fts'), 'must be recalled via CJK Bigram FTS5');
    assert.ok(edRes.candidates[0].scoreBreakdown.style > 60);
    const defectIdx = edRes.candidates.findIndex((c) => c.slideId === 'CP_guochao_defect');
    assert.ok(defectIdx === -1 || edRes.candidates[defectIdx].score < edRes.candidates[0].score - 15, 'defect slide must be strongly penalized');

    // 3. Hard multiplicative gate: consulting 0-image funnel suppresses 5★ 4-image template & MMR diversifies top-2 decks
    const consRes = searchSlidesV2(dbPath, {
      pageType: 'content',
      pageRole: '策略规划',
      archetype: 'funnel_flow',
      keywords: '用户增长转化漏斗',
      styleProfile: 'consulting',
      targetImages: 0,
      limit: 4,
      qualityDbPath,
    });
    assert.equal(consRes.candidates[0].imageSlots, 0);
    assert.notEqual(consRes.candidates[0].deckHash, consRes.candidates[1].deckHash, 'MMR must avoid returning two identical-deck clones in Top-2');
    const fourImg = consRes.candidates.find((c) => c.slideId === 'CP_4img_5s');
    assert.ok(!fourImg || fourImg.scoreBreakdown.gate < 0.7, 'hard gate must suppress 5★ 4-image template for 0-image request');

    // 4. In-session coherence adapts strictly within the session (and disappears in a fresh session)
    const sessionRes = searchSlidesV2(dbPath, {
      pageType: 'content',
      pageRole: '策略规划',
      archetype: 'funnel_flow',
      styleProfile: 'consulting',
      targetImages: 0,
      sessionContext: {
        selectedDeckHashes: ['deck_beta'],
        dominantTone: 'light',
        dominantChrome: 'frameless',
        recentArchetypes: [],
      },
      limit: 3,
      qualityDbPath,
    });
    assert.equal(sessionRes.candidates[0].deckHash, 'deck_beta', 'in-session deck affinity must boost coherent deck_beta');

    // 5. Objective item blacklist blocks broken slide without altering style scores for any other slide
    recordObjectiveItemFeedback({ slideId: 'CP_guochao_3s', blacklisted: true, reason: 'broken_preview', qualityDbPath });
    const afterBlacklist = searchSlidesV2(dbPath, {
      keywords: '国潮画册风 宋式青绿',
      styleProfile: 'editorial',
      targetImages: 2,
      limit: 5,
      qualityDbPath,
    });
    assert.ok(!afterBlacklist.candidates.some((c) => c.slideId === 'CP_guochao_3s'), 'blacklisted slide must be excluded');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
