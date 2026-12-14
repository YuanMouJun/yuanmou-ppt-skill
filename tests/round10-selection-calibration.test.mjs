import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  scoreCandidateRecSys,
  resolveStyleProfile,
  hasSevereDefect,
  runProviderCli,
} from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';

test('ADR-044: Strict monotonic craft ceilings (★3 <= 78 < ★4 <= 93 < ★5) & defect penalty for 误配', () => {
  const profile = resolveStyleProfile('event');
  const activeScenario = { id: 'event', label: '活动策划', midStarHeavy: true, keywords: ['年会', '活动'] };
  const baseRow = {
    deck_hash: 'ext_11111111111111111111',
    file_name: '2025企业新春年会活动策划方案.pptx',
    page_type: '正文页',
    page_role: '实操执行',
    archetype: 'matrix_grid',
    diagram_family: 'matrix',
    image_slots: 0,
    text_slots: 6,
    tone_chrome: 'light:card',
    background: '白底',
    visual_traits: '白底红金清晰卡片',
    raw_layout: '四列卡片矩阵布局',
    transferability: 'universal',
  };
  const ctx = {
    profile,
    query: { archetype: 'matrix_grid', diagramFamily: 'matrix', targetImages: 0, targetNodeCount: 4, preferredTonePolarity: 'light' },
    mappedArchetype: 'matrix_grid',
    roleAliasesSet: new Set(['实操执行']),
    activeScenario,
    pageNature: 'logic',
  };

  const r3 = scoreCandidateRecSys({ ...baseRow, stars: 3 }, ctx);
  const r4 = scoreCandidateRecSys({ ...baseRow, stars: 4 }, ctx);
  const r5 = scoreCandidateRecSys({ ...baseRow, stars: 5 }, ctx);

  assert.ok(r3.breakdown.craft <= 78, `★3 craft must be capped <= 78, got ${r3.breakdown.craft}`);
  assert.ok(r4.breakdown.craft > r3.breakdown.craft && r4.breakdown.craft <= 93, `★4 craft (${r4.breakdown.craft}) must clearly beat ★3 (${r3.breakdown.craft})`);
  assert.ok(r5.breakdown.craft > r4.breakdown.craft, `★5 craft (${r5.breakdown.craft}) must beat ★4 (${r4.breakdown.craft})`);

  // 误配 defect penalty catches mispaired foreign illustration
  const rMispaired = scoreCandidateRecSys({ ...baseRow, stars: 3, visual_traits: '左侧列表整齐，右侧误配尼日利亚国庆英文插图' }, ctx);
  assert.ok(rMispaired.breakdown.craft < r3.breakdown.craft * 0.72, `误配 slide craft (${rMispaired.breakdown.craft}) must be penalized vs clean (${r3.breakdown.craft})`);

  // 1-photo gameplay/venue page must gate 0-image pure-text cards (gate <= 0.75)
  const rZeroOnOnePhoto = scoreCandidateRecSys({ ...baseRow, stars: 3, image_slots: 0 }, {
    ...ctx,
    query: { ...ctx.query, targetImages: 1 },
  });
  assert.ok(rZeroOnOnePhoto.breakdown.gate <= 0.75, `0-img pure-text card on 1-photo page must be gated, got ${rZeroOnOnePhoto.breakdown.gate}`);

  // Severe defect helper detects 文字重叠 / 乱码
  assert.equal(hasSevereDefect({ visual_traits: '含文字重叠/遮挡/乱码硬伤' }), true);
  assert.equal(hasSevereDefect({ visual_traits: '红金简约留白清晰' }), false);
});

test('ADR-044: Array imageSlotsNeeded normalization, same-deck priority (★2+ & tone-exempt), capacity match & ★1 M1 pass-through drop', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r10_sel_'));
  try {
    const dbPath = path.join(tmp, 'test.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        file_name TEXT,
        physical_page INTEGER,
        page_type TEXT,
        business_purpose TEXT,
        aesthetic_tier INTEGER,
        archetype TEXT,
        diagram_family TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        tone_chrome TEXT,
        background TEXT,
        visual_traits TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        business_topic TEXT,
        transferability TEXT,
        has_logic_structure INTEGER
      );
    `);
    const ins = db.prepare(`INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const hAnchor = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const hExt1 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const hExt2 = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
    const hBadM1 = 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd';

    // Anchor shell + clean ★3 dark event_rundown + clean ★2 evidence_showcase
    ins.run('CP_A_COV', hAnchor, '2026新春时尚年会盛典.pptx', 1, '封面', '封面', 4, 'hero_statement', null, 1, 2, 'dark:frameless', '红底', '红金潮流', '', '', '年会', 'universal', 1);
    ins.run('CP_A_SEC', hAnchor, '2026新春时尚年会盛典.pptx', 2, '章节页', '过渡', 4, 'hero_statement', null, 1, 2, 'dark:frameless', '红底', '红金潮流', '', '', '年会', 'universal', 1);
    ins.run('CP_A_END', hAnchor, '2026新春时尚年会盛典.pptx', 3, '封底', '致谢', 4, 'hero_statement', null, 1, 2, 'dark:frameless', '红底', '红金潮流', '', '', '年会', 'universal', 1);
    ins.run('CP_A_RUN', hAnchor, '2026新春时尚年会盛典.pptx', 11, '正文页', '实操执行', 3, 'event_rundown', 'timeline', 0, 7, 'dark:frameless', '深红底', '深红鎏金流程时间表', '四段晚宴流程时间总表', '', '年会流程', 'universal', 1);
    ins.run('CP_A_SHO', hAnchor, '2026新春时尚年会盛典.pptx', 24, '正文页', '实操执行', 2, 'evidence_showcase', null, 2, 2, 'light:bordered', '浅底', '红金序厅打卡互动实拍', '左右双图互动实拍展示', '', '序厅互动', 'adaptable', 1);

    // External competing slides: white 3★ rundown, 5-photo dump for 0-img page, 0-img 3-col matrix vs 5-col matrix, and ★1 severe defect M1 slide
    ins.run('CP_E_RUN', hExt1, '2020端午节活动方案.pptx', 5, '正文页', '实操执行', 3, 'event_rundown', 'timeline', 0, 7, 'light:card', '白底', '白底简约表格', '时间流程表格', '', '活动流程', 'universal', 1);
    ins.run('CP_E_PIC5', hExt1, '2023年会礼仪规范.pptx', 9, '正文页', '实操执行', 4, 'matrix_grid', 'matrix', 5, 5, 'light:card', '白底', '白底五图礼仪', '五栏人物实拍图', '', '年会执行', 'universal', 1);
    ins.run('CP_E_3COL', hExt2, '2025企业年会策划案.pptx', 6, '正文页', '洞察诊断', 4, 'matrix_grid', 'matrix', 0, 5, 'light:card', '白底', '红金三栏清晰卡片', '三栏卡片并列结构', '', '年会策划', 'universal', 1);
    ins.run('CP_E_5COL', hExt1, '2025活动执行案.pptx', 7, '正文页', '洞察诊断', 4, 'matrix_grid', 'matrix', 0, 7, 'light:card', '白底', '红金五栏卡片', '五栏并列卡片结构', '', '年会策划', 'universal', 1);
    ins.run('CP_M1_BAD', hBadM1, '2026团建方案.pptx', 12, '正文页', '实操执行', 1, 'evidence_showcase', null, 2, 2, 'dark:frameless', '红底', '含文字重叠/乱码硬伤', '拼贴展示', '', '年会', 'adaptable', 0);
    db.close();

    // Pages intentionally use ARRAY imageSlotsNeeded (`[]` and `[{...},{...}]`) like real M1 output!
    const planPath = path.join(tmp, 'pages.json');
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'event',
      offlineMode: true,
      pages: [
        {
          pageId: 'P04', slideIndex: 4, pageType: 'content', pageRole: '洞察诊断',
          archetype: 'matrix_grid', diagramFamily: 'matrix', title: '三大体验主张',
          imageSlotsNeeded: [],
          topology: { nodeCount: 3, usesTable: false },
        },
        {
          pageId: 'P06', slideIndex: 6, pageType: 'content', pageRole: '实操执行',
          archetype: 'event_rundown', diagramFamily: 'timeline', title: '晚宴全流程执行总表',
          imageSlotsNeeded: [],
          topology: { nodeCount: 6, usesTable: true },
        },
        {
          pageId: 'P08', slideIndex: 8, pageType: 'content', pageRole: '实操执行',
          archetype: 'evidence_showcase', title: '序厅主打卡互动区',
          imageSlotsNeeded: [{ desc: '红包墙' }, { desc: '心愿卡' }],
          borrowedFrom: { deckHash: hBadM1, fileName: '2026团建方案.pptx', physicalPage: 12, contentPageId: 'CP_M1_BAD', borrowMode: 'frame_and_logic' },
          topology: { nodeCount: 2, usesTable: false },
        },
      ],
    }, null, 2));

    // validate-plan warns on non-numeric imageSlotsNeeded
    const vRes = runValidatePlan({ planPath });
    assert.ok(vRes.warnings.some((w) => w.includes('NON_NUMERIC_IMAGE_SLOTS')), 'validate-plan must warn on array imageSlotsNeeded');

    const outJson = path.join(tmp, 'batch_candidates.json');
    const outBoard = path.join(tmp, 'selection_board.html');
    await runProviderCli([
      'batch-search', '--db', dbPath, '--plan', planPath, '--scenario', 'event',
      '--anchor-deck', hAnchor, '--style-query', '红金 留白', '--tone', 'light',
      '--no-previews', '--allow-stale-gaps', '--out', outJson, '--board', outBoard,
    ]);
    const batch = JSON.parse(readFileSync(outJson, 'utf8'));
    const byId = Object.fromEntries(batch.pages.map((p) => [p.pageId, p]));

    // 1. P04 (0-img array `[]`, 3 pillars): 0-img 3-col MUST beat 5-col AND 5-photo slide!
    assert.equal(byId.P04.candidates[0].slideId, 'CP_E_3COL', `Expected 0-img 3-col #1, got ${JSON.stringify(byId.P04.candidates.map(c => [c.slideId, c.score]))}`);
    const pic5 = byId.P04.candidates.find((c) => c.slideId === 'CP_E_PIC5');
    if (pic5) assert.ok(pic5.scoreBreakdown.gate <= 0.4, `5-photo slide on 0-img page must hit image gate, got ${pic5.scoreBreakdown.gate}`);

    // 2. P06 (event_rundown with --tone light): Anchor deck's OWN dark ★3 rundown MUST beat external 2020 端午节 white rundown!
    assert.equal(byId.P06.candidates[0].slideId, 'CP_A_RUN', `Anchor deck's own rundown must win #1, got ${JSON.stringify(byId.P06.candidates.map(c => [c.slideId, c.score]))}`);
    assert.equal(byId.P06.candidates[0].fromAnchorDeck, true);

    // 3. P08 (evidence_showcase with 2-item array): Anchor deck's OWN ★2 showcase wins #1, AND ★1 severe-defect CP_M1_BAD is DROPPED!
    assert.equal(byId.P08.candidates[0].slideId, 'CP_A_SHO', `Anchor deck's ★2 showcase must win #1, got ${JSON.stringify(byId.P08.candidates.map(c => [c.slideId, c.score]))}`);
    assert.equal(byId.P08.candidates.some((c) => c.slideId === 'CP_M1_BAD'), false, '★1 severe-defect M1 slide must NEVER be forced into board');

    // 4. selection_board.html shows [同方案] badge for anchor-deck content slides
    const html = readFileSync(outBoard, 'utf8');
    assert.ok(html.includes('[同方案'), 'Board HTML must highlight same-deck candidates with [同方案] badge');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
