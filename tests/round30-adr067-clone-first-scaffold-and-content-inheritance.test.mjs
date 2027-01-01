import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

import { validatePagesPlan } from '../packages/pptx-core/index.mjs';
import { runScaffoldPlan, runValidatePlan, buildHumanOutlineMarkdown } from '../packages/pptx-cli/src/m1-strategy/index.mjs';

function createSyntheticStrategyDb(dbPath, { anonymous = false } = {}) {
  const db = new DatabaseSync(dbPath);
  if (anonymous) {
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT,
        deck_cluster_id TEXT,
        page_seq INTEGER,
        page_type TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        archetype TEXT,
        raw_layout TEXT,
        text_slots INTEGER,
        image_slots INTEGER,
        stage_count INTEGER,
        diagram_family TEXT,
        diagram_labels TEXT
      );
    `);
    const ins = db.prepare(`INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    ins.run('CP_a1', 'aaaa1111aaaa1111aaaa1111aaaa1111', 1, '封面', null, '美妆种草', 'hero_statement', null, 3, 0, null, null, null);
    ins.run('CP_a2', 'aaaa1111aaaa1111aaaa1111aaaa1111', 2, '章节页', null, '洞察', 'hero_statement', null, 2, 0, null, null, null);
    for (let i = 3; i <= 10; i++) {
      ins.run(`CP_a${i}`, 'aaaa1111aaaa1111aaaa1111aaaa1111', i, '正文页', '执行策略', '策略规划', 'matrix_grid', null, 4, 0, 3, 'quadrant', null);
    }
    ins.run('CP_a11', 'aaaa1111aaaa1111aaaa1111aaaa1111', 11, '致谢', null, null, 'hero_statement', null, 1, 0, null, null, null);
    db.close();
    return;
  }

  db.exec(`
    CREATE TABLE pages (
      content_page_id TEXT,
      full_sha256 TEXT,
      file_name TEXT,
      physical_page INTEGER,
      page_type TEXT,
      page_status TEXT,
      business_purpose TEXT,
      business_topic TEXT,
      raw_title TEXT,
      logic TEXT,
      archetype TEXT,
      raw_layout TEXT,
      text_slots INTEGER,
      image_slots INTEGER,
      stage_count INTEGER,
      diagram_family TEXT,
      diagram_labels TEXT
    );
  `);
  const ins = db.prepare(`INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const curYear = new Date().getFullYear();
  const motherHash = 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111';
  const motherFile = `${curYear}施丹兰STENDERS小红书营销方案.pdf`;

  const motherRows = [
    ['CP_m01', 1, '封面', '正常', '策略规划', '封面', '施丹兰STENDERS 小红书营销方案', null, 'hero_statement', 4, 0, null, null],
    ['CP_m02', 2, '目录', '正常', null, '目录', '目录', null, 'editorial_freeform', 4, 0, null, null],
    ['CP_m03', 3, '章节页', '正常', null, '洞察', 'Part one. 投放分析', null, 'hero_statement', 2, 0, null, null],
    ['CP_m04', 4, '正文页', '正常', '洞察分析', '平台洞察', '小红书心智优于其他平台，用户首选小红书评测', 'comparison', 'dual_chart_insight', 4, 0, 2, 'quadrant'],
    ['CP_m05', 5, '正文页', '正常', '洞察分析', '平台洞察', '用户行为偏好：最喜欢搜索看内容', 'parallel', 'matrix_grid', 4, 0, 3, 'matrix'],
    ['CP_m06', 6, '正文页', '正常', '洞察分析', '行业趋势', '宏观消费趋势与KFS方法论演进', 'flow', 'process_pipeline', 12, 0, 4, 'flow'],
    ['CP_m07', 7, '正文页', '正常', '洞察分析', '洗护调研', '身体洗护品类消费档位集中在60-200元', 'comparison', 'comparison_table', 8, 2, 3, 'comparison'],
    ['CP_m08', 8, '正文页', '受阻_渲染异常', '洞察分析', '脏页', '被阻断页必须被过滤', 'parallel', 'matrix_grid', 4, 0, 2, 'matrix'],
    ['CP_m09', 9, '广告附页', '正常', null, '广告', '水印广告页', null, 'matrix_grid', 2, 0, null, null],
    ['CP_m10', 10, '正文页', '正常', '洞察分析', '洗护香型', '洗护用品香型需求洞察', 'parallel', 'matrix_grid', 4, 0, 2, 'matrix'],
    ['CP_m11', 11, '正文页', '正常', '洞察分析', '平台洞察', '小红书内容影响力覆盖全决策链路', 'flow', 'process_pipeline', 4, 0, 3, 'flow'],
    ['CP_m12', 12, '章节页', '正常', null, '产品', 'Part two. 产品分析', null, 'hero_statement', 2, 0, null, null],
    ['CP_m13', 13, '正文页', '正常', '案例展示', '主推品', '主推爆品-啫喱慕斯沐浴露', 'parallel', 'evidence_showcase', 6, 2, 3, 'matrix'],
    ['CP_m14', 14, '正文页', '正常', '洞察分析', '竞品', '竞品品牌LUSH-小红书平台分析', 'comparison', 'comparison_table', 5, 2, 3, 'comparison'],
    ['CP_m15', 15, '正文页', '正常', '执行策略', '策略', '核心种草策略与人群分层', 'hierarchy', 'pyramid_layers', 6, 0, 3, 'hierarchy'],
    ['CP_m16', 16, '致谢', '正常', null, '尾页', '谢谢观看 施丹兰', null, 'hero_statement', 2, 0, null, null],
  ];
  for (const r of motherRows) {
    ins.run(r[0], motherHash, motherFile, r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], null, r[9], r[10], r[11], r[12], null);
  }

  // Donor deck (for --graft)
  const donorHash = 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222';
  const donorFile = `${curYear}美妆行业趋势指南.pdf`;
  for (let p = 1; p <= 6; p++) {
    ins.run(`CP_d0${p}`, donorHash, donorFile, p, '正文页', '正常', '洞察分析', '行业趋势', `抗老护肤市场趋势与小红书种草现状 ${p}`, 'parallel', 'matrix_grid', null, 4, 0, 3, 'matrix', null);
  }

  // Shortlisted comparison deck (for --ref-decks)
  const refHash = 'cccc3333cccc3333cccc3333cccc3333cccc3333cccc3333cccc3333cccc3333';
  ins.run('CP_c01', refHash, `${curYear}兰芝眼霜种草方案.pdf`, 1, '封面', '正常', null, '封面', '兰芝封面', null, 'hero_statement', null, 2, 0, null, null, null);
  db.close();
}

test('ADR-067 scaffold-plan: sanitizes dirty SQLite rows, supports repeatable --graft, --drop, opt-in --direct-reuse, refuses silent overwrite, and handles anonymous DB', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr067_scaf_'));
  try {
    const dbPath = path.join(tmp, 'idx.db');
    createSyntheticStrategyDb(dbPath);
    const outPath = path.join(tmp, 'pages.json');

    const res = await runScaffoldPlan({
      dbPath,
      mother: 'aaaa1111aaaa',
      grafts: ['bbbb2222bbbb:1-2@ch1', 'bbbb2222bbbb:3-4@end'],
      drop: '10',
      directReuse: '4,5,7,14,1',
      refDecks: 'cccc3333cccc',
      scenario: 'seeding',
      outPath,
    });
    assert.equal(res.ok, true);
    assert.equal(res.motherDeckHash, 'aaaa1111aaaa');
    assert.equal(res.directReuseCount, 2, 'only valid generic content slides P04 & P05 should become direct_reuse');
    assert.equal(res.skippedDirectReuse.length, 3, 'cover(1), narrow price tier(7), and 竞品品牌(14) must be rejected');
    assert.ok(res.motherBrandTokens.includes('施丹兰'));
    assert.ok(res.motherBrandTokens.includes('STENDERS'));
    assert.ok(res.candidateDirectReusePages.some((c) => c.physicalPage === 6), 'P06 should be advisory candidate (NOT auto-tagged)');

    const plan = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    // Zero schema errors right out of scaffold-plan (even with 致谢/quadrant/text_slots=12/table img=2/受阻/广告附页)
    const schemaRes = validatePagesPlan(plan);
    assert.equal(schemaRes.ok, true, `scaffolded pages.json must pass validatePagesPlan: ${schemaRes.errors.join('; ')}`);

    // Blocked & junk pages dropped
    assert.ok(!plan.pages.some((p) => p.borrowedFrom?.contentPageId === 'CP_m08'));
    assert.ok(!plan.pages.some((p) => p.borrowedFrom?.contentPageId === 'CP_m09'));
    // Dropped physical page 10 absent
    assert.ok(!plan.pages.some((p) => p.borrowedFrom?.contentPageId === 'CP_m10'));
    // Uses physicalPage (NOT sourcePage)
    assert.ok(plan.pages.every((p) => p.borrowedFrom?.physicalPage >= 1 && p.borrowedFrom?.sourcePage === undefined));
    // P06 is NOT auto-tagged direct_reuse
    const p6 = plan.pages.find((p) => p.borrowedFrom?.contentPageId === 'CP_m06');
    assert.equal(p6.borrowedFrom.borrowMode, 'frame_and_logic');
    assert.ok(p6.onSlideNodes[0].includes('CANDIDATE_DIRECT_REUSE'));
    // Table slide forced imageSlotsNeeded: 0
    const p7 = plan.pages.find((p) => p.borrowedFrom?.contentPageId === 'CP_m07');
    assert.equal(p7.imageSlotsNeeded, 0);
    // Ending slide normalized from 致谢 -> ending
    assert.equal(plan.pages[plan.pages.length - 1].pageType, 'ending');
    // Grafted segments present in borrowedDecks (total 3 decks)
    assert.equal(plan.borrowedDecks.length, 3);
    assert.equal(plan.structurePlan.scaffoldedFrom.graftedSegments.length, 2);

    // Refuses silent overwrite without --force
    await assert.rejects(
      () => runScaffoldPlan({ dbPath, mother: 'aaaa1111aaaa', outPath }),
      /Refusing to overwrite/,
    );

    // Anonymous public-trial DB works with zero false candidates
    const anonDb = path.join(tmp, 'anon.db');
    createSyntheticStrategyDb(anonDb, { anonymous: true });
    const anonOut = path.join(tmp, 'anon_pages.json');
    const anonRes = await runScaffoldPlan({ dbPath: anonDb, mother: 'aaaa1111aaaa', outPath: anonOut });
    assert.equal(anonRes.ok, true);
    assert.equal(anonRes.isAnonymousDb, true);
    assert.equal(anonRes.candidateDirectReusePages.length, 0);
    const anonPlan = JSON.parse(fs.readFileSync(anonOut, 'utf8'));
    assert.equal(validatePagesPlan(anonPlan).ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-067 validate-plan: blocks structural-page padding (v4 repro), ID farming, placeholders, brand leaks, chapter collapse & order scrambling', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr067_val_'));
  try {
    const mkBody = (i, overrides = {}) => ({
      pageId: `P${String(i).padStart(2, '0')}`,
      slideIndex: i,
      section: overrides.section || '01 洞察',
      pageType: overrides.pageType || 'content',
      pageRole: overrides.pageRole || '洞察诊断',
      archetype: 'matrix_grid',
      diagramFamily: 'matrix',
      logicType: 'parallel',
      title: overrides.title || `本案策略模块 ${i}`,
      coreMessage: overrides.coreMessage || '围绕星曜护肤业务事实展开分析。',
      hardEntities: overrides.hardEntities || [],
      onSlideNodes: overrides.onSlideNodes || ['核心要点：围绕客户目标展开'],
      topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 2, usesTable: false },
      imageSlotsNeeded: 0,
      ...overrides,
    });

    const baseMeta = {
      schemaVersion: '2.3',
      projectName: '星曜紧塑精华小红书全案',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      borrowedDecks: [
        { deckHash: 'aaaa1111aaaa', fileName: '2026施丹兰STENDERS小红书方案.pdf', usage: '主干母体' },
        { deckHash: 'bbbb2222bbbb', fileName: '2026美妆趋势指南.pdf', usage: '局部嫁接' },
        { deckHash: 'cccc3333cccc', fileName: '2025兰芝种草方案.pdf', usage: '淘汰对照' },
      ],
      briefDeliverables: [{ requirement: '核心方案', mappedPageIds: ['P04'] }],
    };

    // 1) Reproduce v4 padding trick: 6 structural pages carry backbone hash, only 3/10 content pages borrowed (30%!)
    const v4Pages = [
      { ...mkBody(1, { pageType: 'cover', pageRole: undefined }), borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_cov', physicalPage: 1, borrowMode: 'title_rhythm' } },
      { ...mkBody(2, { pageType: 'agenda', pageRole: undefined }), borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_toc', physicalPage: 2, borrowMode: 'frame_and_logic' } },
      { ...mkBody(3, { pageType: 'section', pageRole: undefined }), borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_s1', physicalPage: 3, borrowMode: 'frame_and_logic' } },
      { ...mkBody(4), borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_b1', physicalPage: 25, borrowMode: 'frame_and_logic' } },
      { ...mkBody(5), borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_b2', physicalPage: 17, borrowMode: 'frame_and_logic' } },
      { ...mkBody(6), borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_b3', physicalPage: 4, borrowMode: 'frame_and_logic' } },
      mkBody(7), mkBody(8), mkBody(9), mkBody(10), mkBody(11), mkBody(12), mkBody(13),
      { ...mkBody(14, { pageType: 'ending', pageRole: undefined, archetype: 'hero_statement', title: '谢谢聆听', onSlideNodes: ['谢谢聆听'] }) },
    ];
    const pV4 = path.join(tmp, 'v4.json');
    fs.writeFileSync(pV4, JSON.stringify({
      ...baseMeta,
      structurePlan: {
        mode: 'backbone_plus_graft',
        backboneDeckHash: 'aaaa1111aaaa',
        chapters: [{ section: '01 洞察', sourceDeckHash: 'aaaa1111aaaa', sourceChapter: 'P03-P25', adaptation: 'x' }],
      },
      pages: v4Pages,
    }, null, 2));
    const rV4 = runValidatePlan({ planPath: pV4, outlineOutPath: path.join(tmp, 'v4.md') });
    // ADR-080: Artificial LOW_BORROWED_CONTENT_RATIO percentage padding is abolished so genuine novel Brief pages stay cleanly unborrowed
    assert.equal(rV4.ok, true, `unexpected errors: ${rV4.errors.join('; ')}`);
    assert.ok(!rV4.errors.some((e) => e.includes('LOW_BORROWED_CONTENT_RATIO')));
    assert.ok(rV4.warnings.some((w) => w.includes('BORROWED_ORDER_SCRAMBLED')), `expected BORROWED_ORDER_SCRAMBLED, got ${rV4.warnings.join('; ')}`);
    assert.ok(rV4.warnings.some((w) => w.includes('UNSCAFFOLDED_FULL_DECK')));
    const v4Md = buildHumanOutlineMarkdown(JSON.parse(fs.readFileSync(pV4, 'utf8')));
    assert.ok(v4Md.includes('正文母体/嫁接继承：3/10 页（30%）'));

    // 2) chapter_stitch with novel unborrowed pages ALSO passes without forced ratio padding (ADR-080)
    const pStitch = path.join(tmp, 'stitch.json');
    fs.writeFileSync(pStitch, JSON.stringify({
      ...baseMeta,
      structurePlan: {
        mode: 'chapter_stitch',
        chapters: [{ section: '01 洞察', sourceDeckHash: 'aaaa1111aaaa', sourceChapter: 'P03-P10', adaptation: 'x' }],
      },
      pages: v4Pages,
    }, null, 2));
    const rStitch = runValidatePlan({ planPath: pStitch, outlineOutPath: path.join(tmp, 'stitch.md') });
    assert.equal(rStitch.ok, true);
    assert.ok(!rStitch.errors.some((e) => e.includes('LOW_BORROWED_CONTENT_RATIO')));

    // 3) Duplicate ID, placeholder leak, mother brand leak, collapsed mother chapter
    const scafPages = Array.from({ length: 12 }, (_, i) => ({
      ...mkBody(i + 1, {
        title: i === 0 ? '[ADAPT] 施丹兰新品分析' : `星曜策略模块 ${i + 1}`,
        borrowedFrom: i < 8 ? {
          deckHash: 'aaaa1111aaaa',
          contentPageId: i === 1 ? 'CP_same' : (i === 2 ? 'CP_same' : `CP_ok_${i + 1}`),
          physicalPage: 20 + i,
          borrowMode: 'frame_and_logic',
          sourceTitle: `原题 ${i + 1}`,
        } : undefined,
      }),
    }));
    const pScafBad = path.join(tmp, 'scaf_bad.json');
    fs.writeFileSync(pScafBad, JSON.stringify({
      ...baseMeta,
      structurePlan: {
        mode: 'backbone_plus_graft',
        backboneDeckHash: 'aaaa1111aaaa',
        chapters: [{ section: '01 洞察', sourceDeckHash: 'aaaa1111aaaa', sourceChapter: 'P20-P30', adaptation: 'x' }],
        scaffoldedFrom: {
          motherDeckHash: 'aaaa1111aaaa',
          motherContentCount: 12,
          motherBrandTokens: ['施丹兰', '星曜'], // '星曜' matches projectName -> must NOT false-positive!
          motherChapters: [{ index: 1, title: 'Part one. 投放分析', startPage: 3, endPage: 14, contentCount: 11 }],
          graftedSegments: [],
        },
      },
      pages: scafPages,
    }, null, 2));
    const rBad = runValidatePlan({ planPath: pScafBad, outlineOutPath: path.join(tmp, 'scaf_bad.md') });
    assert.equal(rBad.ok, false);
    assert.ok(rBad.errors.some((e) => e.includes('DUPLICATE_BORROWED_PAGE_ID')));
    assert.ok(rBad.errors.some((e) => e.includes('SCAFFOLD_PLACEHOLDER_LEAK')));
    assert.ok(rBad.errors.some((e) => e.includes('MOTHER_BRAND_LEAK') && e.includes('施丹兰')));
    assert.ok(!rBad.errors.some((e) => e.includes('MOTHER_BRAND_LEAK') && e.includes('星曜')));
    assert.ok(rBad.errors.some((e) => e.includes('MOTHER_CHAPTER_COLLAPSED')));

    // 4) Declaring droppedMotherChapters waiver + cleaning placeholders/brands/dups -> PASS
    const cleanPages = scafPages.map((p, i) => ({
      ...p,
      title: `星曜专属方案模块 ${i + 1}`,
      borrowedFrom: i < 8 ? { ...p.borrowedFrom, contentPageId: `CP_u_${i + 1}` } : undefined,
    }));
    const pClean = path.join(tmp, 'scaf_clean.json');
    fs.writeFileSync(pClean, JSON.stringify({
      ...baseMeta,
      structurePlan: {
        mode: 'backbone_plus_graft',
        backboneDeckHash: 'aaaa1111aaaa',
        chapters: [{ section: '01 洞察', sourceDeckHash: 'aaaa1111aaaa', sourceChapter: 'P20-P30', adaptation: 'x' }],
        droppedMotherChapters: [{ index: 1, title: 'Part one. 投放分析', reason: '身体洗护旧数据整章剔除，改用其他来源' }],
        scaffoldedFrom: {
          motherDeckHash: 'aaaa1111aaaa',
          motherContentCount: 12,
          motherBrandTokens: ['施丹兰'],
          motherChapters: [{ index: 1, title: 'Part one. 投放分析', startPage: 3, endPage: 14, contentCount: 11 }],
          graftedSegments: [],
        },
      },
      pages: cleanPages,
    }, null, 2));
    const rClean = runValidatePlan({ planPath: pClean, outlineOutPath: path.join(tmp, 'scaf_clean.md') });
    assert.equal(rClean.ok, true, `clean plan should pass; errors=${rClean.errors.join('; ')}`);

    // 5) Expanded direct_reuse client-specific blocklist catches 竞品品牌 / 消费档位 / 主推爆品
    const drBadPages = cleanPages.map((p, i) => (
      i === 0 ? { ...p, title: '竞品品牌LUSH分析', borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_dr1', physicalPage: 14, borrowMode: 'direct_reuse' } }
        : (i === 1 ? { ...p, title: '品类消费档位集中在60-200元', borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_dr2', physicalPage: 13, borrowMode: 'direct_reuse' } }
          : (i === 2 ? { ...p, title: '主推爆品拆解', borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_dr3', physicalPage: 17, borrowMode: 'direct_reuse' } } : p))
    ));
    const pDrBad = path.join(tmp, 'dr_bad.json');
    fs.writeFileSync(pDrBad, JSON.stringify({ ...baseMeta, structurePlan: { mode: 'backbone_plus_graft', backboneDeckHash: 'aaaa1111aaaa', chapters: [{ section: '01 洞察', sourceDeckHash: 'aaaa1111aaaa', sourceChapter: 'P20-P30', adaptation: 'x' }] }, pages: drBadPages }, null, 2));
    const rDrBad = runValidatePlan({ planPath: pDrBad, outlineOutPath: path.join(tmp, 'dr_bad.md') });
    assert.equal(rDrBad.errors.filter((e) => e.includes('DIRECT_REUSE_CLIENT_SPECIFIC_FORBIDDEN')).length, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-067 CLI hygiene: cli/deck.mjs < 150 lines & scaffold-plan --help exits 0 with zero writes', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const deckCli = path.join(repoRoot, 'packages', 'pptx-cli', 'src', 'cli', 'deck.mjs');
  const lineCount = fs.readFileSync(deckCli, 'utf8').trimEnd().split(/\r?\n/).length;
  assert.ok(lineCount < 150, `cli/deck.mjs must stay < 150 lines, got ${lineCount}`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr067_help_'));
  try {
    const out = execFileSync(process.execPath, [deckCli, 'scaffold-plan', '--help'], { cwd: tmp, encoding: 'utf8' });
    assert.ok(out.includes('scaffold-plan') && out.includes('--mother') && out.includes('--graft'));
    assert.equal(fs.readdirSync(tmp).length, 0, '--help must perform zero filesystem writes');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
