// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  buildCohesiveCompanionPool,
  buildDeckHashPrefixSql,
  detectHueFamilyFromVisualFields,
  detectPlanDbMismatch,
  extractPageIntentTerms,
  isCandidateStructurallyAdequate,
  runProviderCli,
  scoreCandidateRecSys,
  resolveStyleProfile,
} from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { scoreDeckScenarioDominance } from '../packages/pptx-cli/src/shared/scenario-taxonomy.mjs';
import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';

function createProdLikeSchemaDb(dbPath, { anonymous = false } = {}) {
  const db = new DatabaseSync(dbPath);
  if (anonymous) {
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        deck_cluster_id TEXT NOT NULL,
        page_seq INTEGER NOT NULL,
        page_type TEXT,
        page_role TEXT,
        archetype TEXT,
        diagram_family TEXT,
        aesthetic_tier INTEGER,
        has_logic_structure INTEGER DEFAULT 1,
        capacity_tier TEXT,
        image_slots INTEGER DEFAULT 0,
        text_slots INTEGER DEFAULT 4,
        business_topic TEXT,
        business_purpose TEXT,
        visual_traits TEXT,
        background TEXT,
        tone_chrome TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        diagram_labels TEXT,
        preview_status TEXT DEFAULT 'ok',
        page_status TEXT DEFAULT 'ok',
        transferability TEXT DEFAULT 'universal',
        preview_file TEXT
      );
      CREATE INDEX pages_cluster_seq_idx ON pages(deck_cluster_id, page_seq);
      CREATE INDEX pages_page_type_idx ON pages(page_type);
      CREATE INDEX idx_pages_ortho ON pages(archetype, page_role, aesthetic_tier DESC);
    `);
  } else {
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT NOT NULL,
        file_name TEXT,
        physical_page INTEGER NOT NULL,
        page_type TEXT,
        page_role TEXT,
        archetype TEXT,
        diagram_family TEXT,
        aesthetic_tier INTEGER,
        has_logic_structure INTEGER DEFAULT 1,
        capacity_tier TEXT,
        image_slots INTEGER DEFAULT 0,
        text_slots INTEGER DEFAULT 4,
        business_topic TEXT,
        business_purpose TEXT,
        visual_traits TEXT,
        background TEXT,
        tone_chrome TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        raw_title TEXT,
        diagram_labels TEXT,
        preview_status TEXT DEFAULT 'ok',
        page_status TEXT DEFAULT 'ok',
        transferability TEXT DEFAULT 'universal',
        preview_locator TEXT,
        UNIQUE(full_sha256, physical_page)
      );
      CREATE INDEX pages_page_type_idx ON pages(page_type);
      CREATE INDEX idx_pages_ortho ON pages(archetype, page_role, aesthetic_tier DESC);
    `);
  }
  return db;
}

test('ADR-061: Indexed query plans avoid full-table SCAN and pages_page_type_idx hijack', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym_r25_plan_'));
  try {
    const dbPath = path.join(tmp, 'prod.db');
    const db = createProdLikeSchemaDb(dbPath);
    const ins = db.prepare(`
      INSERT INTO pages (content_page_id, full_sha256, file_name, physical_page, page_type, page_role, archetype, diagram_family, aesthetic_tier)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const hA = 'a'.repeat(64);
    const hB = 'b'.repeat(64);
    for (let i = 1; i <= 50; i++) {
      ins.run(`CP_A_${i}`, hA, 'A.pptx', i, '正文页', '策略规划', i % 2 === 0 ? 'funnel_flow' : 'matrix_grid', i % 2 === 0 ? 'funnel' : 'matrix', 4);
      ins.run(`CP_B_${i}`, hB, 'B.pptx', i, '正文页', '实操执行', 'editorial_freeform', null, 3);
    }

    // 1) Deck-scoped query using buildDeckHashPrefixSql (both full 64-char AND 12-char prefix) + unary `+s.page_type`
    const pFull = [];
    const predFull = buildDeckHashPrefixSql('s.full_sha256', hA, { isAnonymousCluster: false }, pFull);
    pFull.push('正文页', 3);
    const planFull = db.prepare(`EXPLAIN QUERY PLAN SELECT s.content_page_id FROM pages s WHERE ${predFull} AND +s.page_type = ? AND +s.aesthetic_tier >= ?`).all(...pFull);
    const fullText = planFull.map((r) => String(r.detail || '')).join(' | ');
    assert.ok(/SEARCH s USING.*sqlite_autoindex_pages/i.test(fullText), `expected deck index SEARCH for 64-char hash, got: ${fullText}`);
    assert.ok(!/pages_page_type_idx/i.test(fullText), `must NOT hijack via pages_page_type_idx: ${fullText}`);

    const pPref = [];
    const predPref = buildDeckHashPrefixSql('s.full_sha256', hA.slice(0, 12), { isAnonymousCluster: false }, pPref);
    pPref.push('正文页', 3);
    const planPref = db.prepare(`EXPLAIN QUERY PLAN SELECT s.content_page_id FROM pages s WHERE ${predPref} AND +s.page_type = ? AND +s.aesthetic_tier >= ?`).all(...pPref);
    const prefText = planPref.map((r) => String(r.detail || '')).join(' | ');
    assert.ok(/SEARCH s USING.*sqlite_autoindex_pages/i.test(prefText), `expected indexed range SEARCH for 12-char prefix, got: ${prefText}`);
    assert.ok(!/SCAN s\b/i.test(prefText), `must NOT full-scan pages: ${prefText}`);

    // 2) Structural Tier-1 query with `+s.page_type = ?` + `s.archetype = ?` hits `idx_pages_ortho`
    const planTier1 = db.prepare(`
      EXPLAIN QUERY PLAN
      SELECT s.content_page_id FROM pages s
      WHERE s.aesthetic_tier >= ? AND +s.page_type = ? AND s.archetype = ?
      ORDER BY s.aesthetic_tier DESC LIMIT 240
    `).all(4, '正文页', 'funnel_flow');
    const tier1Text = planTier1.map((r) => String(r.detail || '')).join(' | ');
    assert.ok(/idx_pages_ortho/i.test(tier1Text), `expected idx_pages_ortho for structural query, got: ${tier1Text}`);
    assert.ok(!/pages_page_type_idx/i.test(tier1Text), `must NOT pick pages_page_type_idx: ${tier1Text}`);
    db.close();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-061: 7-hue parity (fresh_green_teal, warm_neutral_beige), idiom safety, and pitch non-marketing guard', () => {
  // 1) 奶油白 / 暖米 classifies to warm_neutral_beige; 小红书 + 暖灰 is NOT warm_red_gold
  assert.equal(detectHueFamilyFromVisualFields('奶油白 暖米 极简 治愈'), 'warm_neutral_beige');
  assert.notEqual(detectHueFamilyFromVisualFields('小红书 种草 暖灰 白底 简约'), 'warm_red_gold');

  // 2) Companion pool emits fresh_green_teal (NEVER typo natural_green_earth) and respects idiom-safe hue SQL
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym_r25_hue_'));
  try {
    const dbPath = path.join(tmp, 'hue.db');
    const db = createProdLikeSchemaDb(dbPath);
    const ins = db.prepare(`
      INSERT INTO pages (content_page_id, full_sha256, file_name, physical_page, page_type, page_role, archetype, diagram_family, aesthetic_tier, capacity_tier, image_slots, background, tone_chrome, visual_traits, business_topic)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const hGreen = '1'.repeat(64);
    const hNeutralXhs = '2'.repeat(64);
    for (let i = 1; i <= 5; i++) {
      ins.run(`CP_G_${i}`, hGreen, '生态茶饮种草.pptx', i, '正文页', '策略规划', i === 1 ? 'funnel_flow' : 'matrix_grid', i === 1 ? 'funnel' : 'matrix', 4, 'tabular', 0, '薄荷绿 浅白底 清新', 'light:green', '清新 森林绿 自然 卡片', '小红书种草');
      ins.run(`CP_N_${i}`, hNeutralXhs, '小红书极简家电.pptx', i, '正文页', '策略规划', 'matrix_grid', 'matrix', 4, 'compact', 0, '纯白底 暖灰 极简', 'light:gray', '小红书 网红 极简 白底', '小红书种草');
    }
    db.close();

    const pool = buildCohesiveCompanionPool(dbPath, {
      contentPages: [
        { pageId: 'p01', pageType: 'content', archetype: 'funnel_flow', diagramFamily: 'funnel', topology: { usesTable: true }, imageSlotsNeeded: 0, title: '转化漏斗' },
        { pageId: 'p02', pageType: 'content', archetype: 'matrix_grid', diagramFamily: 'matrix', imageSlotsNeeded: 0, title: '人群矩阵' },
        { pageId: 'p03', pageType: 'content', archetype: 'matrix_grid', diagramFamily: 'matrix', imageSlotsNeeded: 0, title: '内容方向' },
        { pageId: 'p04', pageType: 'content', archetype: 'matrix_grid', diagramFamily: 'matrix', imageSlotsNeeded: 0, title: '达人策略' },
      ],
      anchorDeckHash: null,
      explicitTone: 'light',
      styleQuery: '薄荷绿 清新 自然 极简',
      scenario: 'seeding',
      mode: 'cohesive_pool',
    });
    assert.ok(pool.companionDecks.length >= 1, 'should recruit green companion deck');
    const greenComp = pool.companionDecks.find((d) => d.deckHash === hGreen);
    assert.ok(greenComp, 'green deck must be recruited for green styleQuery');
    assert.equal(greenComp.hueFamily, 'fresh_green_teal', 'must emit fresh_green_teal (NOT natural_green_earth)');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // 3) Pitch fallback guard: a deck with >25% editorial/event slides must NOT get 0.80 pitch affinity
  const resEditorialHeavy = scoreDeckScenarioDominance(
    [
      '景区 文旅 景点 打卡 城市印象 旅游 摄影',
      '景区 文旅 游记 风景 风光 画册 旅游',
      '景区 文旅 景点 路线 城市风光 摄影',
      '品牌 策略 方法论',
    ],
    'pitch',
  );
  assert.ok(resEditorialHeavy.affinity < 0.70, `editorial-heavy scenic deck must NOT get 0.80 pitch fallback, got ${resEditorialHeavy.affinity}`);
});

test('ADR-061: Daewoo-shape 10-page E2E — companion recruitment, Brief Recap intent recall, 0-img table adequacy, scenic block & Rank-#1 dedupe', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym_r25_daewoo_'));
  try {
    const dbPath = path.join(tmp, 'daewoo.db');
    const db = createProdLikeSchemaDb(dbPath);
    const ins = db.prepare(`
      INSERT INTO pages (
        content_page_id, full_sha256, file_name, physical_page, page_type, page_role,
        archetype, diagram_family, aesthetic_tier, capacity_tier, image_slots, text_slots,
        business_topic, visual_traits, background, tone_chrome, raw_layout, raw_visual, raw_title, diagram_labels
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const hAnchor = 'a'.repeat(64);
    const hCompTable = 'b'.repeat(64);
    const hCompDiag = 'c'.repeat(64);
    const hExtIntent = 'd'.repeat(64);

    // Anchor deck: warm-beige shell + 6 scenic 3-star slides (ZERO tables, ZERO funnel/KFS/hierarchy, ZERO Brief Recap)
    ins.run('CP_ANC_COV', hAnchor, '奶白美学画册.pptx', 1, '封面', '', 'hero_statement', null, 4, 'compact', 1, 2, '品牌美学', '奶油白 暖米 留白', '奶油白底', 'light:beige', '大图封面', '奶油白极简', '品牌视觉', null);
    ins.run('CP_ANC_SEC', hAnchor, '奶白美学画册.pptx', 2, '章节页', '', 'hero_statement', null, 4, 'compact', 1, 2, '品牌美学', '奶油白 暖米 留白', '奶油白底', 'light:beige', '章节页', '奶油白极简', 'PART 01', null);
    ins.run('CP_ANC_END', hAnchor, '奶白美学画册.pptx', 9, '封底', '', 'hero_statement', null, 4, 'compact', 0, 1, '品牌美学', '奶油白 暖米 留白', '奶油白底', 'light:beige', '致谢封底', '奶油白极简', 'THANKS', null);
    for (let i = 3; i <= 8; i++) {
      ins.run(
        `CP_ANC_SCENIC_${i}`, hAnchor, '奶白美学画册.pptx', i, '正文页', '内容示例',
        i % 2 === 0 ? 'editorial_freeform' : 'kpi_scorecard', null, 3, 'compact', 2, 3,
        '风景画册', '奶油白 暖米 留白 现代 治愈', '奶油白底', 'light:beige',
        '左右大图风景杂志图文排版', '奶油白暖米极简画册', `风景画册展示${i}`, null,
      );
    }

    // Companion 1: Warm-beige multi-column tables (0 images, 4-star)
    for (let i = 1; i <= 4; i++) {
      ins.run(
        `CP_TBL_${i}`, hCompTable, '小家电小红书投放排期方案.pptx', i, '正文页', '实操执行',
        i <= 2 ? 'comparison_table' : 'event_rundown', i <= 2 ? 'comparison' : 'timeline', 4, 'tabular', 0, 8,
        '小红书投放 排期 报价', '奶油白 暖米 极简 留白 清晰表格', '浅米白底', 'light:beige',
        '多列表格排期与预算拆解', '奶油白浅米表格', i <= 2 ? `竞品对比与预算表${i}` : `ROADMAP 节奏排期表${i}`, '表格 排期',
      );
    }

    // Companion 2: Warm-beige structured diagrams (funnel, ecosystem/KFS, hierarchy, matrix, process)
    ins.run('CP_DIAG_FUNNEL', hCompDiag, '家电种草整合策略.pptx', 1, '正文页', '策略规划', 'funnel_flow', 'funnel', 4, 'balanced', 0, 5, '种草转化', '奶油白 暖米 极简', '浅米白底', 'light:beige', '三层转化漏斗图示', '奶油白结构图', '转化漏斗与人群分层', '曝光 互动 转化');
    ins.run('CP_DIAG_KFS', hCompDiag, '家电种草整合策略.pptx', 2, '正文页', '策略规划', 'ecosystem_flow', 'cycle', 4, 'balanced', 0, 5, '小红书 KFS 闭环', '奶油白 暖米 极简', '浅米白底', 'light:beige', 'KFS三环闭环生态图', '奶油白结构图', 'KFS 种草闭环打法', 'KOL Feeds Search');
    ins.run('CP_DIAG_HIER', hCompDiag, '家电种草整合策略.pptx', 3, '正文页', '策略规划', 'layered_architecture', 'hierarchy', 4, 'balanced', 0, 5, '达人金字塔', '奶油白 暖米 极简', '浅米白底', 'light:beige', '三层金字塔达人矩阵', '奶油白结构图', 'KOL 金字塔架构', '头部 腰部 素人');
    ins.run('CP_DIAG_PROC', hCompDiag, '家电种草整合策略.pptx', 4, '正文页', '实操执行', 'process_pipeline', 'flow', 4, 'balanced', 0, 5, '投放流程', '奶油白 暖米 极简', '浅米白底', 'light:beige', '四步横排推进流程', '奶油白结构图', '投放执行流程', '建联 审稿 投放 复盘');
    ins.run('CP_DIAG_MAT1', hCompDiag, '家电种草整合策略.pptx', 5, '正文页', '洞察诊断', 'matrix_grid', 'matrix', 4, 'balanced', 1, 6, '人群画像', '奶油白 暖米 极简', '浅米白底', 'light:beige', '三栏人群画像卡片', '奶油白卡片', '目标人群画像拆解', '精致妈妈 新锐白领');
    ins.run('CP_DIAG_MAT2', hCompDiag, '家电种草整合策略.pptx', 6, '正文页', '策略规划', 'matrix_grid', 'matrix', 4, 'balanced', 1, 6, '内容方向', '奶油白 暖米 极简', '浅米白底', 'light:beige', '四宫格内容主题矩阵', '奶油白卡片', '四大核心内容方向', '痛点 测评 场景 攻略');
    ins.run('CP_DIAG_MAT3', hCompDiag, '家电种草整合策略.pptx', 7, '正文页', '内容示例', 'evidence_showcase', null, 4, 'balanced', 2, 4, '爆文案例', '奶油白 暖米 极简', '浅米白底', 'light:beige', '双图图文案例拆解', '奶油白案例页', '高互动爆文图文拆解', null);
    ins.run('CP_DIAG_MAT4', hCompDiag, '家电种草整合策略.pptx', 8, '正文页', '案例与资源', 'matrix_grid', 'matrix', 4, 'balanced', 0, 6, '服务团队', '奶油白 暖米 极简', '浅米白底', 'light:beige', '多栏团队架构介绍', '奶油白团队页', '项目专属服务团队', '策略 媒介 优化');

    // External 4-star canonical Brief Recap slide (NOT in anchor or companions -> must be recalled via batchIntentRows!)
    ins.run(
      'CP_BRIEF_RECAP', hExtIntent, '大宇小红书种草全案参考.pptx', 3, '正文页', '洞察诊断',
      'matrix_grid', 'matrix', 4, 'balanced', 0, 6,
      '小红书种草 品牌诊断', '奶油白 暖米 极简 清爽', '浅米白底', 'light:beige',
      'Brief Recap 需求复盘三栏结构', '奶油白极简商业版式', 'BRIEF RECAP 项目背景与核心诉求', 'Brief Recap 目标 痛点',
    );
    db.close();

    // Unit check: scenic slide MUST fail isCandidateStructurallyAdequate on funnel_flow / ecosystem_flow / layered_architecture
    assert.equal(
      isCandidateStructurallyAdequate(
        { archetype: 'kpi_scorecard', imageSlots: 2, score: 78, scoreBreakdown: { struct: 64, gate: 0.9 } },
        { effectiveArchetype: 'funnel_flow', diagramFamily: 'funnel', usesTable: false, targetImages: 1 },
      ),
      false,
      'scenic kpi_scorecard must fail adequacy on specialized funnel_flow',
    );
    // Unit check: 0-img table MUST pass isCandidateStructurallyAdequate even when targetImages=1
    assert.equal(
      isCandidateStructurallyAdequate(
        { archetype: 'comparison_table', capacityTier: 'tabular', imageSlots: 0, score: 80, scoreBreakdown: { struct: 72, gate: 0.9 } },
        { effectiveArchetype: 'comparison_table', usesTable: true, targetImages: 1 },
      ),
      true,
      'clean 0-img table must be structurally adequate for usesTable page even if M1 set targetImages=1',
    );
    // Unit check: specialized vector diagram (KFS cycle) with 0 imgs keeps high gate (0.90) on targetImages=1
    const kfsScore = scoreCandidateRecSys(
      { archetype: 'ecosystem_flow', diagram_family: 'cycle', image_slots: 0, text_slots: 5, stars: 4, tone_chrome: 'light:beige', raw_title: 'KFS 种草闭环' },
      {
        profile: resolveStyleProfile({ scenario: 'seeding' }),
        query: { archetype: 'ecosystem_flow', diagramFamily: 'cycle', targetImages: 1, pageType: 'content', preferredTonePolarity: 'light' },
        mappedArchetype: 'ecosystem_flow',
        roleAliasesSet: new Set(),
        intentRawTerms: ['KFS'],
        intentExpandedTerms: ['KFS'],
        pageNature: 'logic',
      },
    );
    assert.ok(kfsScore.breakdown.gate >= 0.88, `matching specialized vector diagram must not be harsh-gated when targetImages=1, got ${kfsScore.breakdown.gate}`);

    // Build Daewoo-shape 10-page plan (note M1 inflates imageSlotsNeeded=1 on several logic/table pages!)
    const plan = {
      schemaVersion: '2.3',
      deckScenario: 'seeding',
      tonePolarity: 'light',
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'cover', title: '小家电小红书种草提案', archetype: 'hero_statement', imageSlotsNeeded: 1 },
        { pageId: 'p02', slideIndex: 2, pageType: 'content', pageRole: '洞察诊断', title: 'Brief Recap：项目核心诉求与突围挑战', archetype: 'matrix_grid', diagramFamily: 'matrix', keywords: ['Brief Recap', '需求回顾', '挑战'], imageSlotsNeeded: 0 },
        { pageId: 'p03', slideIndex: 3, pageType: 'content', pageRole: '策略规划', title: '小红书 KFS 种草闭环打法', archetype: 'ecosystem_flow', diagramFamily: 'cycle', keywords: ['KFS', '种草闭环', '搜索拦截'], imageSlotsNeeded: 1 },
        { pageId: 'p04', slideIndex: 4, pageType: 'content', pageRole: '策略规划', title: '种草转化漏斗与心智路径', archetype: 'funnel_flow', diagramFamily: 'funnel', keywords: ['漏斗', '种草转化'], imageSlotsNeeded: 1 },
        { pageId: 'p05', slideIndex: 5, pageType: 'content', pageRole: '策略规划', title: '达人金字塔分层配比', archetype: 'layered_architecture', diagramFamily: 'hierarchy', keywords: ['金字塔', 'KOL分层'], imageSlotsNeeded: 1 },
        { pageId: 'p06', slideIndex: 6, pageType: 'content', pageRole: '实操执行', title: '月度投放预算与资源对比表', archetype: 'comparison_table', diagramFamily: 'comparison', topology: { usesTable: true, rowCount: 5 }, keywords: ['预算', '对比表'], imageSlotsNeeded: 1 },
        { pageId: 'p07', slideIndex: 7, pageType: 'content', pageRole: '实操执行', title: 'ROADMAP 阶段推进排期总表', archetype: 'event_rundown', diagramFamily: 'timeline', topology: { usesTable: true, rowCount: 6 }, keywords: ['ROADMAP', '排期'], imageSlotsNeeded: 0 },
        { pageId: 'p08', slideIndex: 8, pageType: 'content', pageRole: '洞察诊断', title: '核心目标人群画像拆解', archetype: 'matrix_grid', diagramFamily: 'matrix', keywords: ['用户画像', '人群'], imageSlotsNeeded: 1 },
        { pageId: 'p09', slideIndex: 9, pageType: 'content', pageRole: '策略规划', title: '四大内容方向与卖点矩阵', archetype: 'matrix_grid', diagramFamily: 'matrix', keywords: ['内容方向', '卖点矩阵'], imageSlotsNeeded: 1 },
        { pageId: 'p10', slideIndex: 10, pageType: 'ending', title: 'THANKS', archetype: 'hero_statement', imageSlotsNeeded: 0 },
      ],
    };
    const planPath = path.join(tmp, 'pages.json');
    const outJson = path.join(tmp, 'batch_candidates.json');
    const outBoard = path.join(tmp, 'selection_board.html');
    writeFileSync(planPath, JSON.stringify(plan, null, 2));

    await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--scenario', 'seeding',
      '--anchor-deck', hAnchor.slice(0, 12),
      '--style-query', '奶油白 暖米 极简 高级 清爽 现代 留白 治愈 呼吸感',
      '--tone', 'light',
      '--no-previews',
      '--out', outJson,
      '--board', outBoard,
    ]);

    const batch = JSON.parse(readFileSync(outJson, 'utf8'));
    assert.ok(batch.cohesivePool, 'must build cohesivePool');
    assert.ok(batch.cohesivePool.companionDecks.length >= 1, 'must recruit companion decks despite M1 imageSlotsNeeded >= 1');
    const byId = Object.fromEntries(batch.pages.map((p) => [p.pageId, p]));

    // 1) Brief Recap canonical page-intent recall works even with 9 style adjectives
    const p02Ids = (byId.p02.candidates || []).map((c) => c.slideId);
    assert.ok(p02Ids.includes('CP_BRIEF_RECAP'), `p02 Brief Recap must recall CP_BRIEF_RECAP, got ${p02Ids.join(', ')}`);

    // 2) Specialized diagrams (KFS / Funnel / Pyramid) recall real diagram slides, NEVER scenic anchor slides!
    assert.equal(byId.p03.candidates[0].slideId, 'CP_DIAG_KFS', 'p03 KFS must pick ecosystem_flow KFS slide');
    assert.equal(byId.p04.candidates[0].slideId, 'CP_DIAG_FUNNEL', 'p04 Funnel must pick funnel_flow slide');
    assert.equal(byId.p05.candidates[0].slideId, 'CP_DIAG_HIER', 'p05 Pyramid must pick layered_architecture slide');

    // 3) Table pages pick real 0-img tables even when M1 tagged imageSlotsNeeded=1
    assert.ok(byId.p06.candidates[0].slideId.startsWith('CP_TBL_'), `p06 table page must pick clean table, got ${byId.p06.candidates[0].slideId}`);
    assert.ok(byId.p07.candidates[0].slideId.startsWith('CP_TBL_'), `p07 roadmap table must pick clean table, got ${byId.p07.candidates[0].slideId}`);

    // 4) ZERO non-group Rank-#1 repeats across ALL content pages!
    const contentTopIds = batch.pages
      .filter((p) => !p.shellLocked && !p.sharedLayoutGroup)
      .map((p) => p.candidates?.[0]?.slideId)
      .filter(Boolean);
    assert.equal(
      new Set(contentTopIds).size,
      contentTopIds.length,
      `expected zero Rank-#1 repeats across content pages, got: ${contentTopIds.join(', ')}`,
    );

    // 5) extractPageIntentTerms preserves multi-word English structural phrase "Brief Recap"
    const terms = extractPageIntentTerms(plan.pages[1]);
    assert.ok(terms.some((t) => /brief recap/i.test(t)), `expected "Brief Recap" preserved intact, got: ${terms.join(', ')}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-061: PLAN_DB_MISMATCH warning, search-shells --plan scenario inheritance, and M1 TABLE_IMAGE_SLOTS_INFLATED warning', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym_r25_mismatch_'));
  try {
    // 1) Anonymous public-trial-like DB with deck_cluster_id
    const dbPath = path.join(tmp, 'trial.db');
    const db = createProdLikeSchemaDb(dbPath, { anonymous: true });
    const ins = db.prepare(`
      INSERT INTO pages (
        content_page_id, deck_cluster_id, page_seq, page_type, page_role, archetype, diagram_family,
        aesthetic_tier, capacity_tier, image_slots, business_topic, visual_traits, background, tone_chrome, raw_layout, raw_visual
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    ins.run('CP_T_1', 'dk_112233445566', 1, '封面', '', 'hero_statement', null, 4, 'compact', 1, '小红书种草 美妆护肤', '奶油白 极简', '浅白底', 'light:beige', '种草封面', '奶油白');
    ins.run('CP_T_2', 'dk_112233445566', 2, '目录', '', 'hero_statement', null, 4, 'compact', 0, '小红书种草', '奶油白 极简', '浅白底', 'light:beige', '目录页', '奶油白');
    ins.run('CP_T_3', 'dk_112233445566', 3, '章节页', '', 'hero_statement', null, 4, 'compact', 0, '小红书种草', '奶油白 极简', '浅白底', 'light:beige', '章节页', '奶油白');
    ins.run('CP_T_4', 'dk_112233445566', 4, '正文页', '策略规划', 'matrix_grid', 'matrix', 4, 'balanced', 0, '小红书种草', '奶油白 极简', '浅白底', 'light:beige', '三栏策略', '奶油白');
    ins.run('CP_T_5', 'dk_112233445566', 5, '封底', '', 'hero_statement', null, 4, 'compact', 0, '小红书种草', '奶油白 极简', '浅白底', 'light:beige', '封底致谢', '奶油白');
    db.close();

    // Plan carries 64-char SHA-256 hashes from a private DB -> triggers PLAN_DB_MISMATCH on anonymous DB!
    const plan = {
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      borrowedDecks: [
        { deckHash: 'f'.repeat(64), fileName: '参考1.pptx', usage: '骨架' },
        { deckHash: 'e'.repeat(64), fileName: '参考2.pptx', usage: '方法' },
        { deckHash: 'd'.repeat(64), fileName: '参考3.pptx', usage: '案例' },
      ],
      structurePlan: {
        mode: 'whole_deck',
        chapters: [{ section: '策略', sourceDeckHash: 'f'.repeat(64), sourceChapter: '策略', adaptation: '适配' }],
      },
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'cover', title: '封面', archetype: 'hero_statement', topology: { nodeCount: 1, usesTable: false }, imageSlotsNeeded: 0, onSlideNodes: ['主题'] },
        { pageId: 'p02', slideIndex: 2, pageType: 'content', pageRole: '实操执行', title: '预算与排期表', archetype: 'comparison_table', topology: { usesTable: true, nodeCount: 5, rowCount: 5 }, imageSlotsNeeded: 2, missingImages: [], onSlideNodes: ['排期表'] },
        { pageId: 'p03', slideIndex: 3, pageType: 'content', pageRole: '策略规划', title: '核心策略', archetype: 'matrix_grid', topology: { nodeCount: 2, usesTable: false }, imageSlotsNeeded: 0, onSlideNodes: ['要点1', '要点2'] },
        { pageId: 'p04', slideIndex: 4, pageType: 'content', pageRole: '策略规划', title: '达人矩阵', archetype: 'matrix_grid', topology: { nodeCount: 2, usesTable: false }, imageSlotsNeeded: 0, onSlideNodes: ['头部', '腰部'] },
        { pageId: 'p05', slideIndex: 5, pageType: 'content', pageRole: '实操执行', title: '内容方向', archetype: 'matrix_grid', topology: { nodeCount: 2, usesTable: false }, imageSlotsNeeded: 0, onSlideNodes: ['痛点', '场景'] },
        { pageId: 'p06', slideIndex: 6, pageType: 'ending', title: '致谢', archetype: 'hero_statement', topology: { nodeCount: 1, usesTable: false }, imageSlotsNeeded: 0, onSlideNodes: ['THANKS'] },
      ],
    };
    const planPath = path.join(tmp, 'pages.json');
    writeFileSync(planPath, JSON.stringify(plan, null, 2));

    // Unit check: detectPlanDbMismatch
    const warnMsg = detectPlanDbMismatch(plan, { isAnonymousCluster: true }, { forcePublicTrial: true, hasCustomProv: true });
    assert.ok(warnMsg && warnMsg.includes('PLAN_DB_MISMATCH') && warnMsg.includes('--public-trial'));

    // 2) search-shells --plan inherits deckScenario="seeding" AND emits dbMismatchWarning
    const shellsOut = path.join(tmp, 'shells.json');
    const shellRes = await runProviderCli([
      'search-shells',
      '--db', dbPath,
      '--plan', planPath,
      '--no-previews',
      '--out', shellsOut,
    ]);
    assert.equal(shellRes.detectedScenario?.id, 'seeding', 'search-shells --plan must inherit plan.deckScenario');
    assert.ok(shellRes.dbMismatchWarning && shellRes.dbMismatchWarning.includes('PLAN_DB_MISMATCH'), 'search-shells must emit dbMismatchWarning on SHA-256 vs anonymous DB');

    // 3) batch-search emits dbMismatchWarning in JSON + renders amber warning banner in HTML board
    const batchOut = path.join(tmp, 'batch.json');
    const boardOut = path.join(tmp, 'board.html');
    const batchRes = await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--no-previews',
      '--out', batchOut,
      '--board', boardOut,
    ]);
    assert.ok(batchRes.dbMismatchWarning && batchRes.dbMismatchWarning.includes('PLAN_DB_MISMATCH'));
    const html = readFileSync(boardOut, 'utf8');
    assert.ok(html.includes('PLAN_DB_MISMATCH'), 'selection_board.html must display PLAN_DB_MISMATCH banner');

    // 4) M1 validate-plan emits soft TABLE_IMAGE_SLOTS_INFLATED warning (non-blocking ok=true)
    const valRes = runValidatePlan({ planPath, outlineOutPath: path.join(tmp, 'outline.md') });
    assert.equal(valRes.ok, true, `validate-plan should remain ok=true, errors: ${valRes.errors.join('; ')}`);
    assert.ok(
      valRes.warnings.some((w) => w.includes('TABLE_IMAGE_SLOTS_INFLATED') && w.includes('p02')),
      `expected TABLE_IMAGE_SLOTS_INFLATED warning for p02, got: ${valRes.warnings.join('; ')}`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
