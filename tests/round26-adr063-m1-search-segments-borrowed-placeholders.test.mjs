import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { searchReferenceDecksPureText } from '../packages/pptx-cli/src/shared/strategy-deck-search.mjs';
import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runPlanCopyBatches, runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';

function buildSyntheticStrategyDb(dbPath, { anonymous = false } = {}) {
  const db = new DatabaseSync(dbPath);
  if (anonymous) {
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        deck_cluster_id TEXT,
        page_seq INTEGER,
        page_status TEXT,
        page_type TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        logic TEXT,
        archetype TEXT,
        aesthetic_tier INTEGER,
        tone_chrome TEXT,
        visual_traits TEXT,
        background TEXT,
        raw_visual TEXT,
        raw_layout TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        preview_file TEXT
      );
    `);
    const ins = db.prepare(`
      INSERT INTO pages (
        content_page_id, deck_cluster_id, page_seq, page_status, page_type,
        business_purpose, business_topic, logic, archetype, aesthetic_tier,
        tone_chrome, visual_traits, background, raw_visual, raw_layout,
        image_slots, text_slots, preview_file
      ) VALUES (?, ?, ?, 'ok', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Cluster A: focused 8-page seeding deck with KFS + Nickname
    const clusterA = [
      ['CP_AN_A1', 1, 'cover', '封面展示', '美妆护肤种草', '封面', 'hero_statement', 4],
      ['CP_AN_A2', 2, 'content', '洞察诊断', '美妆护肤大盘洞察', '市场趋势对比', 'matrix_grid', 4],
      ['CP_AN_A3', 3, 'content', '策略规划', '新品Nickname与卖点', '产品昵称定位', 'comparison_table', 4],
      ['CP_AN_A4', 4, 'content', '策略规划', '核心人群与内容场景', '人群分层', 'matrix_grid', 4],
      ['CP_AN_A5', 5, 'content', '实操执行', '小红书KFS投放与赛马', 'KFS种草打法', 'process_pipeline', 4],
      ['CP_AN_A6', 6, 'content', '实操执行', '小红书KFS搜索词矩阵', '搜索拦截', 'layered_architecture', 4],
      ['CP_AN_A7', 7, 'content', '实操执行', '明星买手直播放量', '买手矩阵', 'matrix_grid', 4],
      ['CP_AN_A8', 8, 'ending', '封底致谢', '美妆护肤种草', '收尾', 'hero_statement', 4],
    ];
    for (const [id, seq, pt, purp, topic, logic, arch, stars] of clusterA) {
      ins.run(id, 'cluster_seeding_001', seq, pt, purp, topic, logic, arch, stars, 'light|minimal', '蓝白极简', '白底', '科技蓝', '三栏结构', 0, 4, `${id}.png`);
    }
    // Cluster B: 6-page PR/舆情 deck
    for (let i = 1; i <= 6; i++) {
      ins.run(
        `CP_AN_B${i}`, 'cluster_pr_002', i, i === 1 ? 'cover' : 'content',
        i >= 3 && i <= 5 ? '实操执行' : '策略规划',
        i >= 3 && i <= 5 ? '舆情监控与负面分级处理' : '品牌公关传播',
        i >= 3 && i <= 5 ? '舆情SEO与评论区维护' : '公关框架',
        'process_pipeline', 4, 'light|minimal', '深灰蓝', '白底', '商务蓝', '流程图', 0, 4, `CP_AN_B${i}.png`,
      );
    }
    db.close();
    return;
  }

  db.exec(`
    CREATE TABLE pages (
      page_key TEXT PRIMARY KEY,
      full_sha256 TEXT,
      physical_page INTEGER,
      content_page_id TEXT UNIQUE,
      file_name TEXT,
      page_status TEXT,
      page_type TEXT,
      business_purpose TEXT,
      business_topic TEXT,
      raw_title TEXT,
      logic TEXT,
      archetype TEXT,
      aesthetic_tier INTEGER,
      tone_chrome TEXT,
      visual_traits TEXT,
      background TEXT,
      raw_visual TEXT,
      raw_layout TEXT,
      image_slots INTEGER,
      text_slots INTEGER,
      preview_path TEXT
    );
  `);
  const ins = db.prepare(`
    INSERT INTO pages (
      page_key, full_sha256, physical_page, content_page_id, file_name,
      page_status, page_type, business_purpose, business_topic, raw_title, logic,
      archetype, aesthetic_tier, tone_chrome, visual_traits, background, raw_visual, raw_layout,
      image_slots, text_slots, preview_path
    ) VALUES (?, ?, ?, ?, ?, 'ok', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const hProposal = 'a'.repeat(64);
  const hGuide = 'b'.repeat(64);
  const hContest = 'c'.repeat(64);
  const hPrPptx = 'd'.repeat(64);
  const hDataReport = 'e'.repeat(64);
  const hCorpProfile = 'f'.repeat(64);

  // 1) True 30-page brand proposal WITHOUT year in filename (like 植物主义身体乳) — green palette (cross-hue vs blue client VI!)
  const propTitles = [
    ['封面', '封面展示', '护肤品牌小红书全案'],
    ['目录', '目录页', '目录 CONTENTS'],
    ['content', '洞察诊断', '站内大盘洞察：护肤抗老趋势'],
    ['content', '洞察诊断', '护肤精华品类词搜索解剖'],
    ['content', '洞察诊断', '核心人群画像与消费趋势'],
    ['content', '洞察诊断', '竞品研究与品牌机会点'],
    ['content', '策略规划', '新品上市Nickname命名与卖点'],
    ['content', '策略规划', '核心TA人群分层与内容场景'],
    ['content', '实操执行', 'KFS种草打法与达人金字塔'],
    ['content', '实操执行', 'FEEDS聚光信息流赛马策略'],
    ['content', '实操执行', 'SEARCH搜索词占位与买手放量'],
    ['content', '实操执行', '全年预算规划与ROI测算'],
  ];
  for (let i = 1; i <= 30; i++) {
    const spec = propTitles[(i - 1) % propTitles.length];
    const pt = i === 1 ? 'cover' : (i === 2 ? 'agenda' : (i === 30 ? 'ending' : 'content'));
    ins.run(
      `${hProposal}:${i}`, hProposal, i, `CP_PROP_${String(i).padStart(2, '0')}`,
      '植物主义身体乳小红书全案规划.pdf',
      pt, spec[1], '美妆护肤小红书种草', spec[2], '策略推导与投放',
      i === 7 ? 'comparison_table' : 'matrix_grid', 4,
      'light|minimal', '牛油果绿 清新自然', '浅绿白底', '牛油果绿主色', '三栏卡片结构', 0, 5, `CP_PROP_${i}.png`,
    );
  }

  // 2) Bloated 180-page platform catalog/guide mentioning generic terms on tons of pages
  for (let i = 1; i <= 180; i++) {
    ins.run(
      `${hGuide}:${i}`, hGuide, i, `CP_GUIDE_${String(i).padStart(3, '0')}`,
      '2025小红书营销IP新版图.pdf',
      i === 1 ? 'cover' : 'content', '洞察诊断', '小红书美妆种草', `2025小红书美妆种草IP资源刊例第${i}页`, '平台资源介绍',
      'matrix_grid', 4, 'light|minimal', '红白', '白底', '小红书红', '列表', 1, 4, `CP_GUIDE_${i}.png`,
    );
  }

  // 3) Campus contest deck mentioning 买手
  for (let i = 1; i <= 12; i++) {
    ins.run(
      `${hContest}:${i}`, hContest, i, `CP_CONT_${i}`,
      '京东校园买手节大赛活动策划案.pdf',
      i === 1 ? 'cover' : 'content', '实操执行', '校园买手大赛', `校园买手节大赛流程${i}`, '线下大赛',
      'process_pipeline', 3, 'light|minimal', '红蓝', '白底', '红色', '流程图', 0, 4, `CP_CONT_${i}.png`,
    );
  }

  // 4) Native .pptx deck with contiguous PR/舆情/SEO segment on P15-P17
  for (let i = 1; i <= 24; i++) {
    const isPrSeg = i >= 15 && i <= 17;
    const title = isPrSeg
      ? (i === 15 ? '舆情监控与负面预警机制' : (i === 16 ? '负面舆情分级判定与SEO洗屏' : '评论区维护与危机响应SOP'))
      : `品牌年度公关规划第${i}页`;
    ins.run(
      `${hPrPptx}:${i}`, hPrPptx, i, `CP_PR_${String(i).padStart(2, '0')}`,
      '2023阿维塔年度公关方案.pptx',
      i === 1 ? 'cover' : 'content', '实操执行', isPrSeg ? '舆情管理与SEO维护' : '汽车公关传播', title,
      isPrSeg ? '舆情防控SOP' : '传播框架',
      'process_pipeline', 4, 'dark|tech', '深蓝科技', '深蓝底', '科技蓝', '流程结构', 0, 5, `CP_PR_${i}.png`,
    );
  }

  // 5) Data wrap-up report (must NOT be killed when scenario === 'data')
  for (let i = 1; i <= 10; i++) {
    ins.run(
      `${hDataReport}:${i}`, hDataReport, i, `CP_DATA_${i}`,
      '2025美妆双11小红书复盘结案报告.pdf',
      i === 1 ? 'cover' : 'content', '结案复盘', '数据分析与复盘结案', `双11投放ROI复盘数据拆解${i}`, '归因分析',
      'comparison_table', 4, 'light|minimal', '蓝色', '白底', '商务蓝', '表格', 0, 5, `CP_DATA_${i}.png`,
    );
  }

  // 6) Corporate profile (must NOT be killed when scenario === 'corporate')
  for (let i = 1; i <= 10; i++) {
    ins.run(
      `${hCorpProfile}:${i}`, hCorpProfile, i, `CP_CORP_${i}`,
      '某生物科技公司简介与融资BP.pptx',
      i === 1 ? 'cover' : 'content', '策略规划', '公司介绍与融资BP', `公司核心业务与团队优势${i}`, '商业模式',
      'matrix_grid', 4, 'light|minimal', '深蓝', '白底', '科技蓝', '矩阵', 0, 5, `CP_CORP_${i}.png`,
    );
  }

  db.close();
}

test('ADR-063: searchReferenceDecksPureText IDF + length-norm + scenario-aware deckKind + segments + anonymous trial parity', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym-adr063-search-'));
  try {
    const privDb = path.join(tmp, 'priv.db');
    const trialDb = path.join(tmp, 'trial.db');
    buildSyntheticStrategyDb(privDb, { anonymous: false });
    buildSyntheticStrategyDb(trialDb, { anonymous: true });

    // 1. Long multi-term query (>8 tokens): late rare terms MUST NOT be truncated, brand proposal beats 180p IP catalog!
    const q1 = await searchReferenceDecksPureText(privDb, {
      query: '美妆 护肤 抗老精华 小红书 种草 趋势 人群 竞品 KFS 买手 新品上市 Nickname',
      scenario: 'seeding',
      limit: 5,
    });
    assert.equal(q1.ok, true);
    assert.equal(q1.decks[0].fileName, '植物主义身体乳小红书全案规划.pdf', 'Focused brand proposal without year must outrank 180p IP catalog');
    assert.equal(q1.decks[0].deckKind, 'proposal');
    assert.equal(q1.decks[0].sourceFormat, 'pdf');

    // 2. Explicit `--deck-kind guide` surfaces platform guide on top
    const qGuide = await searchReferenceDecksPureText(privDb, {
      query: '小红书 美妆 种草 IP 资源',
      scenario: 'seeding',
      deckKind: 'guide',
      limit: 5,
    });
    assert.equal(qGuide.decks[0].fileName, '2025小红书营销IP新版图.pdf');

    // 3. Zero cross-scenario friendly fire: data report & corporate profile rank #1 in their own scenarios
    const qData = await searchReferenceDecksPureText(privDb, {
      query: '双11 投放 ROI 复盘 结案',
      scenario: 'data',
      limit: 3,
    });
    assert.equal(qData.decks[0].fileName, '2025美妆双11小红书复盘结案报告.pdf', 'data scenario must never penalize wrap-up reports');

    const qCorp = await searchReferenceDecksPureText(privDb, {
      query: '公司 核心业务 融资 BP',
      scenario: 'corporate',
      limit: 3,
    });
    assert.equal(qCorp.decks[0].fileName, '某生物科技公司简介与融资BP.pptx', 'corporate scenario must never penalize company profiles');
    assert.equal(qCorp.decks[0].sourceFormat, 'pptx');

    // 4. Segments mode (`--mode segments`): clusters P15-P17 PR/舆情 segment cleanly and skips campus contest noise
    const qSeg = await searchReferenceDecksPureText(privDb, {
      query: '舆情 监控 负面 分级 SEO 评论区',
      scenario: 'seeding',
      mode: 'segments',
      limit: 5,
    });
    assert.equal(qSeg.mode, 'pure-text-segments');
    assert.equal(qSeg.segments[0].fileName, '2023阿维塔年度公关方案.pptx');
    assert.equal(qSeg.segments[0].range, 'P15-P17');
    assert.equal(qSeg.segments[0].sourceFormat, 'pptx');
    assert.equal(qSeg.segments[0].pages.length, 3);

    // 5. Public anonymous trial DB parity (no file_name, no raw_title, <20p clusters)
    const qTrialDecks = await searchReferenceDecksPureText(trialDb, {
      query: '小红书 KFS 买手 Nickname',
      scenario: 'seeding',
      limit: 3,
    });
    assert.equal(qTrialDecks.ok, true);
    assert.equal(qTrialDecks.decks[0].deckHash, 'cluster_seeding_001');
    assert.equal(qTrialDecks.decks[0].sourceFormat, null);

    const qTrialSeg = await searchReferenceDecksPureText(trialDb, {
      query: '舆情 负面 分级 SEO',
      scenario: 'seeding',
      mode: 'segments',
      limit: 3,
    });
    assert.equal(qTrialSeg.segments[0].deckHash, 'cluster_pr_002');
    assert.equal(qTrialSeg.segments[0].range, 'P3-P5');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-063: M1 narrativeArc outline rendering + narrow TAIL_FOUNDATION_AFTER_CLOSING (zero false positive on Exec Summary / data)', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym-adr063-m1-'));
  try {
    const commonBorrowed = [
      { deckHash: 'a'.repeat(64), fileName: 'A.pdf', usage: 'main' },
      { deckHash: 'b'.repeat(64), fileName: 'B.pdf', usage: 'ref' },
      { deckHash: 'c'.repeat(64), fileName: 'C.pptx', usage: 'ref' },
    ];
    const baseStructure = {
      mode: 'backbone_plus_graft',
      backboneDeckHash: 'a'.repeat(64),
      narrativeArc: [
        '洞察：次抛红海下跌，PDRN/ECM 逆势高增',
        '破局：以双曜瓶日夜双仓跳出单管比价',
        '落地：KFS 词表承接蓝海词 + 明星买手破单',
      ],
      chapters: [{ section: '全案主干', sourceDeckHash: 'a'.repeat(64), sourceChapter: 'P01-P08', adaptation: '换品牌' }],
    };

    const mkPage = (slideIndex, pageType, title) => ({
      pageId: `P${String(slideIndex).padStart(2, '0')}`,
      slideIndex,
      pageType,
      title,
      archetype: pageType === 'content' ? 'matrix_grid' : 'hero_statement',
      topology: { nodeCount: pageType === 'content' ? 3 : 1, weightMode: 'uniform', verticalLayers: 1, usesTable: false },
    });

    // Case A: Tail-dumped Nickname AFTER closing budget -> triggers non-blocking Warning
    const tailPlanPath = path.join(tmp, 'tail_pages.json');
    const tailOutlinePath = path.join(tmp, 'tail_outline.md');
    await fs.writeFile(tailPlanPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      borrowedDecks: commonBorrowed,
      structurePlan: baseStructure,
      briefDeliverables: [{ requirement: '预算报价', mappedPageIds: ['P07'] }],
      pages: [
        mkPage(1, 'cover', '封面'),
        mkPage(2, 'agenda', '目录'),
        mkPage(3, 'content', '大盘洞察'),
        mkPage(4, 'content', '竞品分析'),
        mkPage(5, 'content', 'KFS 投放策略'),
        mkPage(6, 'content', '买手直播规划'),
        mkPage(7, 'content', '全年预算与商务报价清单'),
        mkPage(8, 'content', '新品 Nickname 命名与卖点提炼'),
      ],
    }, null, 2));
    const tailRes = runValidatePlan({ planPath: tailPlanPath, outlineOutPath: tailOutlinePath });
    assert.equal(tailRes.ok, true, `TAIL_FOUNDATION_AFTER_CLOSING must be non-blocking warning; errors=${JSON.stringify(tailRes.errors)}`);
    assert.ok(tailRes.warnings.some((w) => w.includes('TAIL_FOUNDATION_AFTER_CLOSING')), 'Must warn on tail-dumped Nickname after closing budget');
    const md = await fs.readFile(tailOutlinePath, 'utf8');
    assert.ok(md.includes('## 策略主线（'), 'Must render narrativeArc section in outline');
    assert.ok(md.includes('以双曜瓶日夜双仓跳出单管比价'));

    // Case B: Executive Summary (Conclusion-First: P03 mentions budget/strategy before P04 insights & P05 Nickname) -> ZERO warning!
    const execPlanPath = path.join(tmp, 'exec_pages.json');
    await fs.writeFile(execPlanPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'pitch',
      borrowedDecks: commonBorrowed,
      structurePlan: baseStructure,
      briefDeliverables: [{ requirement: '核心方案', mappedPageIds: ['P03', 'P05'] }],
      pages: [
        mkPage(1, 'cover', '封面'),
        mkPage(2, 'agenda', '目录'),
        mkPage(3, 'content', '执行摘要：900万预算与核心破局策略总览'),
        mkPage(4, 'content', '市场洞察与竞品诊断'),
        mkPage(5, 'content', '新品 Nickname 与核心卖点提炼'),
        mkPage(6, 'content', 'KFS 投放打法'),
        mkPage(7, 'content', '全年预算拆解与报价'),
        mkPage(8, 'ending', '致谢'),
      ],
    }, null, 2));
    const execRes = runValidatePlan({ planPath: execPlanPath });
    assert.equal(execRes.ok, true);
    assert.ok(!execRes.warnings.some((w) => w.includes('TAIL_FOUNDATION_AFTER_CLOSING')), 'Must NEVER false-positive on Executive Summary');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-063: M2 --prefer-borrowed keeps cross-hue M1 slide at Slot #1 without dropping, while default remains unchanged', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym-adr063-m2-'));
  try {
    const dbPath = path.join(tmp, 'm2.db');
    buildSyntheticStrategyDb(dbPath, { anonymous: false });
    const planPath = path.join(tmp, 'pages.json');
    const hProp = 'a'.repeat(64);
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'seeding',
      tonePolarity: 'light',
      styleQuery: '深蓝 科技 极简',
      structurePlan: { mode: 'whole_deck', backboneDeckHash: hProp, preferBorrowedLayouts: true, chapters: [{ section: '全案', sourceDeckHash: hProp, sourceChapter: 'P1-P8', adaptation: '换蓝银VI' }] },
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '封面', borrowedFrom: { deckHash: hProp, contentPageId: 'CP_PROP_01', borrowMode: 'whole_deck' } },
        { pageId: 'P02', slideIndex: 2, pageType: 'content', title: '市场洞察', archetype: 'matrix_grid', borrowedFrom: { deckHash: hProp, contentPageId: 'CP_PROP_03', borrowMode: 'whole_deck' } },
        { pageId: 'P03', slideIndex: 3, pageType: 'content', title: '竞品分析', archetype: 'matrix_grid', borrowedFrom: { deckHash: hProp, contentPageId: 'CP_PROP_06', borrowMode: 'whole_deck' } },
        { pageId: 'P04', slideIndex: 4, pageType: 'content', title: 'Nickname 命名', archetype: 'comparison_table', borrowedFrom: { deckHash: hProp, contentPageId: 'CP_PROP_07', borrowMode: 'whole_deck' } },
        { pageId: 'P05', slideIndex: 5, pageType: 'content', title: 'KFS 投放', archetype: 'matrix_grid', borrowedFrom: { deckHash: hProp, contentPageId: 'CP_PROP_09', borrowMode: 'whole_deck' } },
        { pageId: 'P06', slideIndex: 6, pageType: 'content', title: '搜索词占位', archetype: 'matrix_grid', borrowedFrom: { deckHash: hProp, contentPageId: 'CP_PROP_11', borrowMode: 'whole_deck' } },
      ],
    }, null, 2));

    const outJson = path.join(tmp, 'batch.json');
    const outBoard = path.join(tmp, 'board.html');
    await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--scenario', 'seeding',
      '--style-query', '深蓝 科技 极简',
      '--tone', 'light',
      '--prefer-borrowed',
      '--no-download',
      '--out', outJson,
      '--board', outBoard,
    ]);
    const batch = JSON.parse(await fs.readFile(outJson, 'utf8'));
    const p04 = batch.pages.find((p) => p.pageId === 'P04');
    assert.ok(p04?.candidates?.length > 0);
    assert.equal(p04.candidates[0].slideId, 'CP_PROP_07', '--prefer-borrowed must pin cross-hue borrowed slide at Slot #1 without dropping');
    assert.equal(p04.candidates[0].m1BorrowedRecolor, true);
    const html = await fs.readFile(outBoard, 'utf8');
    assert.ok(html.includes('M1原案页·换肤'), 'Selection board must render [M1原案页·换肤] badge');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-063: M4 narrativeArc batch propagation + flattenSlotText ignores placeholderLabel + authorizedGaps placeholder gating', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym-adr063-m4-'));
  try {
    const slidesDir = path.join(tmp, 'slides');
    await fs.mkdir(path.join(slidesDir, 'P01'), { recursive: true });
    await fs.mkdir(path.join(slidesDir, 'P02'), { recursive: true });
    const planPath = path.join(tmp, 'pages.json');
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'seeding',
      structurePlan: {
        mode: 'whole_deck',
        narrativeArc: ['市场痛点：次抛内卷', '创意锚点：双曜瓶日夜双仓'],
        chapters: [{ section: 'S1', sourceChapter: 'P1-P2', adaptation: '测试' }],
      },
      authorizedGaps: [
        { pageId: 'P01', slot: 'slot:kpi', token: '[待补]' },
      ],
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'content', title: '授权占位与原生图框页' },
        { pageId: 'P02', slideIndex: 2, pageType: 'content', title: '未授权占位页' },
      ],
    }, null, 2));

    // P01: authorized [待补] + native image placeholder object with Chinese "待补门店实拍" -> MUST PASS (0 errors!)
    await fs.writeFile(path.join(slidesDir, 'P01', 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P01',
      slots: {
        title: '双曜瓶日夜分层核心策略',
        kpi: '功效报告数值 [待补]',
        heroImg: { placeholder: true, placeholderLabel: '待补门店实拍' },
      },
    }, null, 2));

    // P02: unauthorized "待填入KOL示例" + "（黑猫实拍待补）" -> MUST FAIL with UNAUTHORIZED_PLACEHOLDER_LEAK!
    await fs.writeFile(path.join(slidesDir, 'P02', 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P02',
      slots: {
        title: '达人矩阵示例',
        body: '待填入KOL示例（黑猫实拍待补）',
      },
    }, null, 2));

    // 1. Check plan-copy-batches propagates narrativeArc
    const batchDir = path.join(tmp, 'copy_batches');
    const planRes = runPlanCopyBatches({ planPath, outDir: batchDir, batchSize: 3 });
    assert.equal(planRes.ok, true);
    const b1 = JSON.parse(await fs.readFile(path.join(batchDir, 'batch_01.json'), 'utf8'));
    assert.deepEqual(b1.narrativeArc, ['市场痛点：次抛内卷', '创意锚点：双曜瓶日夜双仓']);

    // 2. Check validate-copy: P01 passes (0 errors, authorized warning only), P02 fails (UNAUTHORIZED_PLACEHOLDER_LEAK)
    const valRes = runValidateCopy({ planPath, slidesDir });
    assert.equal(valRes.ok, false);
    assert.ok(!valRes.errors.some((e) => e.startsWith('P01')), `P01 must NOT error on authorized [待补] or placeholderLabel; got: ${JSON.stringify(valRes.errors)}`);
    assert.ok(valRes.warnings.some((w) => w.includes('P01') && w.includes('AUTHORIZED_GAP_PLACEHOLDER')));
    assert.ok(valRes.errors.some((e) => e.includes('P02') && e.includes('UNAUTHORIZED_PLACEHOLDER_LEAK') && e.includes('待填入')));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
