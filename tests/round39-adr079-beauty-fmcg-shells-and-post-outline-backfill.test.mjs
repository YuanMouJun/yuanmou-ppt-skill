import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';
import {
  searchReferenceDecksPureText,
  verifyPlanDutiesAgainstDbPureText,
} from '../packages/pptx-cli/src/shared/strategy-deck-search.mjs';
import { runM1Cli } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';

function makeSolidPng(w, h, [r, g, b]) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return encodePng(w, h, rgba);
}

test('ADR-079 (1): M2 search-shells prioritizes Beauty/Skincare & FMCG seeding proposals over electric scooters and generic media ad sales kits, rescues 1-star watermarked thank-you slides on 4-star beauty shells, and skips pinning cross-vertical scooter mother shells', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr079_shells_'));
  try {
    const imgPath = path.join(tmp, 'prev.png');
    fs.writeFileSync(imgPath, makeSolidPng(320, 180, [242, 246, 252]));
    const dbPath = path.join(tmp, 'shells.db');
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
        raw_title TEXT,
        archetype TEXT,
        aesthetic_tier INTEGER,
        image_slots INTEGER,
        text_slots INTEGER,
        tone_chrome TEXT,
        background TEXT,
        visual_traits TEXT,
        raw_visual TEXT,
        raw_layout TEXT,
        transferability TEXT,
        preview_locator TEXT,
        preview_status TEXT,
        page_status TEXT
      );
    `);
    const ins = db.prepare('INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');

    const addShellDeck = (hash, fileName, { covStar = 4, secStar = 3, endStar = 3, tone = 'light:frameless', bg = '白底', covLayout = '极简科研留白封面', extraLowSecCount = 0 } = {}) => {
      const pfx = hash.slice(0, 6);
      ins.run(`CP_${pfx}_cov`, hash, fileName, 1, '封面', '策略规划', '小红书种草', '年度种草传播方案', 'hero_statement', covStar, 0, 2, tone, bg, '高级 极简 留白', covLayout, covLayout, 'universal', imgPath, 'ok', 'ok');
      ins.run(`CP_${pfx}_sec1`, hash, fileName, 2, '章节页', '策略规划', '小红书种草', '01 市场洞察', 'hero_statement', secStar, 0, 2, tone, bg, '高级 极简', '清爽章节过渡页', '清爽章节过渡页', 'universal', imgPath, 'ok', 'ok');
      for (let k = 0; k < extraLowSecCount; k++) {
        ins.run(`CP_${pfx}_sec_low_${k}`, hash, fileName, 3 + k, '章节页', '策略规划', '小红书种草', `子节 ${k}`, 'hero_statement', 2, 0, 2, tone, bg, '极简', '子节过渡', '子节过渡', 'universal', imgPath, 'ok', 'ok');
      }
      for (let b = 1; b <= 10; b++) {
        ins.run(`CP_${pfx}_body_${b}`, hash, fileName, 10 + b, '正文页', '策略规划', '小红书种草', `种草策略页 ${b}`, 'matrix_grid', 3, 0, 6, tone, '白底', '极简', '三栏矩阵', '三栏矩阵', 'universal', imgPath, 'ok', 'ok');
      }
      ins.run(`CP_${pfx}_end`, hash, fileName, 30, '封底', '结案复盘', '小红书种草', 'THANKS', 'hero_statement', endStar, 0, 1, tone, bg, '极简', '封底致谢含二维码水印', '封底致谢', 'universal', imgPath, 'ok', 'ok');
    };

    const hashScooter = 'a'.repeat(64);
    const hashMediaKit = 'b'.repeat(64);
    const hashLaneige = 'c'.repeat(64);
    const hashSisley = 'd'.repeat(64);
    const hashFmcg = 'e'.repeat(64);

    // 1. Electric scooter seeding deck (4★/4★/4★, high stars, same seeding scenario, but clashing auto_mobility vertical!)
    addShellDeck(hashScooter, '2024九号电动车社交种草传播方案.pdf', {
      covStar: 4, secStar: 4, endStar: 4, tone: 'dark:neon', bg: '黑绿渐变', covLayout: '黑绿科技感电动车骑行封面',
    });
    // 2. Generic media-platform ad sales kit (4★/4★/4★, platform_kit)
    addShellDeck(hashMediaKit, '2025知乎平台营销通案.pdf', {
      covStar: 4, secStar: 4, endStar: 4, tone: 'light:blue', bg: '蓝白渐变', covLayout: '蓝白科技平台商业产品封面',
    });
    // 3. Top 4A Beauty Skincare seeding deck with 4★ cover, 3★ section, several 2★ sub-dividers, and 1★ QR-tagged thank-you slide
    //    (Previously dropped to avg_shell_stars < 2.5 and disqualified!)
    addShellDeck(hashLaneige, '2024兰芝致美视黄醇眼霜小红书种草投放方案.pdf', {
      covStar: 4, secStar: 3, endStar: 1, extraLowSecCount: 5, tone: 'light:editorial', bg: '银白冰蓝', covLayout: '左置护肤精华瓶身特写右置现代标题',
    });
    // 4. Native .pptx Luxury Skincare seeding deck (3★/3★/3★)
    addShellDeck(hashSisley, '高端护肤品法国希思黎全能乳液种草方案.pptx', {
      covStar: 3, secStar: 3, endStar: 3, tone: 'light:cream', bg: '柔白乳霜肌理', covLayout: '纯白乳霜肌理极简封面',
    });
    // 5. Sibling FMCG beverage seeding deck (3★/3★/3★)
    addShellDeck(hashFmcg, '2024 RIO微醺快消饮品小红书种草方案.pptx', {
      covStar: 3, secStar: 3, endStar: 3, tone: 'light:warm', bg: '浅米微醺', covLayout: '清爽极简快消种草封面',
    });
    db.close();

    const ymDir = path.join(tmp, 'YuanMouPPT');
    fs.mkdirSync(ymDir, { recursive: true });
    fs.writeFileSync(
      path.join(ymDir, 'brief.md'),
      '# 星曜紧塑日夜精华 2027 小红书整合种草竞标提案\n核心品类：功效护肤 / 抗衰紧致次抛精华（妆字号）\n',
      'utf8',
    );
    const manifestPath = path.join(ymDir, 'asset_manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        assets: [{ id: 'asset_01', usable: true, assetRole: 'reference_demo', width: 1100, height: 600 }],
      }),
      'utf8',
    );

    // Even if M1 originally borrowed scooter deck for KFS methodology as backboneDeckHash while also listing Laneige in borrowedDecks:
    const planPath = path.join(ymDir, 'pages.json');
    fs.writeFileSync(
      planPath,
      JSON.stringify({
        schemaVersion: '2.3',
        projectName: '星曜紧塑日夜精华 2027 小红书种草全案',
        copyPolicy: 'distill',
        deckScenario: 'seeding',
        borrowedDecks: [
          { deckHash: hashScooter.slice(0, 12), fileName: '2024九号电动车社交种草传播方案.pdf' },
          { deckHash: hashLaneige.slice(0, 12), fileName: '2024兰芝致美视黄醇眼霜小红书种草投放方案.pdf' },
          { deckHash: hashSisley.slice(0, 12), fileName: '高端护肤品法国希思黎全能乳液种草方案.pptx' },
        ],
        structurePlan: {
          mode: 'backbone_plus_graft',
          backboneDeckHash: hashScooter.slice(0, 12),
          chapters: [],
        },
        pages: [
          { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '星曜紧塑日夜精华小红书种草全案' },
          { pageId: 'P04', slideIndex: 4, pageType: 'content', title: '功效护肤抗衰精华赛道灰豚大盘洞察' },
        ],
      }),
      'utf8',
    );

    const res = await runProviderCli([
      'search-shells',
      '--db', dbPath,
      '--plan', planPath,
      '--assets', manifestPath,
      '--scenario', 'seeding',
      '--style-query', '蓝白 银白 极简 高级',
      '--limit', '3',
      '--out', path.join(ymDir, 'shells', 'shells.json'),
      '--trio', path.join(ymDir, 'shells', 'trio.png'),
    ]);

    assert.equal(res.ok, true);
    assert.equal(res.detectedVertical?.id, 'beauty_personal_care');
    assert.ok(res.motherShellCrossVerticalSkipped, 'clashing scooter mother shell must be skipped at Option A');
    assert.equal(res.motherShellCrossVerticalSkipped.relation, 'clash');

    const top3Hashes = res.shells.map((s) => s.deckHash);
    assert.equal(top3Hashes.includes(hashScooter), false, `electric scooter shell must NOT enter Top 3 beauty shells: ${res.shells.map((s) => s.fileName).join(', ')}`);
    assert.equal(top3Hashes.includes(hashMediaKit), false, `Zhihu platform ad kit must NOT enter Top 3 beauty shells: ${res.shells.map((s) => s.fileName).join(', ')}`);
    assert.ok(top3Hashes.includes(hashLaneige), 'Laneige 4★/3★/1★(QR) beauty shell must be rescued and enter Top 3');
    assert.ok(top3Hashes.includes(hashSisley), 'Sisley .pptx skincare shell must enter Top 3');
    assert.ok(top3Hashes.includes(hashFmcg), 'RIO sibling FMCG seeding shell must enter Top 3');
    assert.equal(res.shells[0].isSameVerticalBorrowedShell, true, 'same-vertical borrowedDecks beauty shell should promote to Option A');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-079 (2): post-outline DB-truth duty review (validate-plan --verify-db --autofill-source-meta) catches stripped sourceTitle, unborrowed originals, scooter riding scene clashes & Nickname duty mismatches, and search-ref-decks --mode pages backfills genuine modules', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr079_backfill_'));
  try {
    const dbPath = path.join(tmp, 'strategy.db');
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
        raw_title TEXT,
        logic TEXT,
        archetype TEXT,
        raw_layout TEXT,
        text_slots INTEGER,
        image_slots INTEGER,
        stage_count INTEGER,
        diagram_family TEXT,
        aesthetic_tier INTEGER,
        page_status TEXT
      );
    `);
    const ins = db.prepare('INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');

    const hashScooter = '1'.repeat(64);
    const hashLaneige = '2'.repeat(64);
    const hashClarins = '3'.repeat(64);
    const hashPr = '4'.repeat(64);

    // Scooter slides: 1 universal KFS funnel (allowed!) + 1 clashing outdoor scooter riding scene (forbidden on skincare!)
    ins.run('CP_sc_kfs', hashScooter, '2024九号电动车小红书种草方案.pdf', 20, '正文页', '策略规划', '小红书种草', 'KFS内容营销组合拳与聚光投流漏斗', '漏斗', 'funnel_flow', '三层漏斗模型', 6, 0, 3, 'funnel', 4, 'ok');
    ins.run('CP_sc_ride', hashScooter, '2024九号电动车小红书种草方案.pdf', 32, '正文页', '内容示例', '小红书种草', '踏春向野骑行季与机车露营改装DIY', '并列', 'evidence_showcase', '机车骑行四宫格', 4, 4, 0, 'matrix', 3, 'ok');

    // Laneige slide: P34 is a 1-textSlot single-tube glamour poster (wrong duty for a 3-Nickname comparison matrix!)
    ins.run('CP_ln_poster', hashLaneige, '2024兰芝眼霜种草方案.pdf', 34, '正文页', '内容示例', '护肤种草', '视黄醇眼霜单品写真海报', '单焦', 'hero_statement', '整版单品写真特写1个标题框', 1, 1, 0, null, 3, 'ok');

    // Clarins slide: genuine 3-Nickname naming & consumer hook matrix!
    ins.run('CP_cl_nick1', hashClarins, '2024娇韵诗弹簧霜小红书种草方案.pdf', 18, '正文页', '策略规划', '护肤种草', '新品三大Nickname昵称比选与消费者买点转译矩阵', '矩阵', 'matrix_grid', '三列Nickname命名与搜索心智对比表', 9, 0, 3, 'matrix', 4, 'ok');
    ins.run('CP_cl_nick2', hashClarins, '2024娇韵诗弹簧霜小红书种草方案.pdf', 19, '正文页', '策略规划', '护肤种草', '卖点转买点Message House人话翻译表', '对比', 'comparison_table', '双栏卖点转买点人话表', 8, 0, 0, 'comparison', 4, 'ok');

    // PR SOP deck: genuine Q&A objection handling & crisis SOP
    ins.run('CP_pr_sop', hashPr, '2025美妆品牌小红书舆情防守与评论区话术SOP.pptx', 12, '正文页', '实操执行', '舆情公关', '评论区高频质疑话术库与三级舆情应急SOP', '递进', 'process_pipeline', '左质疑问答表右三级响应流程', 8, 0, 3, 'flow', 4, 'ok');
    db.close();

    fs.writeFileSync(
      path.join(tmp, 'brief.md'),
      '# 星曜紧塑日夜精华小红书推广提案\n功效护肤抗衰次抛精华种草全案\n',
      'utf8',
    );

    const mkSlide = (idx, title, archetype, borrowedFrom, extra = {}) => ({
      pageId: `P${String(idx).padStart(2, '0')}`,
      slideIndex: idx,
      section: '01 核心策略与场景种草',
      subsection: '1.1 新品定位与场景',
      pageType: 'content',
      pageRole: '策略规划',
      archetype,
      diagramFamily: 'matrix',
      logicType: 'parallel',
      title,
      coreMessage: `${title} 核心策略结论`,
      hardEntities: ['¥399/盒'],
      onSlideNodes: ['要点一', '要点二', '要点三'],
      topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 1, usesTable: false },
      imageSlotsNeeded: 0,
      ...(borrowedFrom ? { borrowedFrom } : {}),
      ...extra,
    });

    const planPath = path.join(tmp, 'pages.json');
    const planObj = {
      schemaVersion: '2.3',
      projectName: '星曜紧塑日夜精华小红书种草提案',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      borrowedDecks: [
        { deckHash: hashScooter.slice(0, 12), fileName: '2024九号电动车小红书种草方案.pdf' },
        { deckHash: hashLaneige.slice(0, 12), fileName: '2024兰芝眼霜种草方案.pdf' },
        { deckHash: hashClarins.slice(0, 12), fileName: '2024娇韵诗弹簧霜小红书种草方案.pdf' },
      ],
      structurePlan: {
        mode: 'chapter_stitch',
        chapters: [
          {
            section: '01 核心策略与场景种草',
            subsections: ['1.1 新品定位与场景'],
            sourceDeckHash: hashClarins.slice(0, 12),
            sourceChapter: 'P18-P22',
            adaptation: '护肤种草定位与执行',
          },
        ],
      },
      pages: [
        {
          pageId: 'P01', slideIndex: 1, section: '封面', pageType: 'cover', archetype: 'hero_statement', diagramFamily: null,
          title: '星曜紧塑日夜精华小红书种草提案', hardEntities: ['星曜护肤'], onSlideNodes: ['2027提案'],
          topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, usesTable: false }, imageSlotsNeeded: 0,
        },
        {
          pageId: 'P02', slideIndex: 2, section: '01 核心策略与场景种草', pageType: 'section', archetype: 'hero_statement', diagramFamily: null,
          title: '01 核心策略与场景种草', hardEntities: [], onSlideNodes: ['01 核心策略与场景种草'],
          topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, usesTable: false }, imageSlotsNeeded: 0,
        },
        // P03: Universal KFS funnel borrowed from scooter deck, with sourceTitle stripped to "" -> allowed + autofilled!
        mkSlide(3, '小红书KFS内容投流组合漏斗', 'funnel_flow', {
          deckHash: hashScooter.slice(0, 12),
          contentPageId: 'CP_sc_kfs',
          physicalPage: 20,
          sourceTitle: '',
          borrowMode: 'frame_and_logic',
        }),
        // P04: Skincare morning/night routine wrongly bound to scooter outdoor riding slide (sourceTitle stripped!) -> CROSS_VERTICAL_SCENE_CLASH!
        mkSlide(4, '日抗垮夜紧塑核心护肤沟通场景', 'matrix_grid', {
          deckHash: hashScooter.slice(0, 12),
          contentPageId: 'CP_sc_ride',
          physicalPage: 32,
          sourceTitle: '',
          borrowMode: 'frame_and_logic',
        }),
        // P05: 3-Nickname comparison matrix wrongly bound to Laneige 1-textSlot single-product glamour poster -> SPECIALTY_DUTY_MISMATCH_NICKNAME!
        mkSlide(5, '三套Nickname产品昵称比选与推荐', 'matrix_grid', {
          deckHash: hashLaneige.slice(0, 12),
          contentPageId: 'CP_ln_poster',
          physicalPage: 34,
          sourceTitle: '',
          borrowMode: 'frame_and_logic',
        }),
        // P06: Unborrowed original gap (missing in mother deck!) -> UNBORROWED_ORIGINAL backfill target!
        mkSlide(6, '评论区高频质疑话术库与三级舆情SOP', 'process_pipeline', null),
        {
          pageId: 'P07', slideIndex: 7, section: '封底', pageType: 'ending', archetype: 'hero_statement', diagramFamily: null,
          title: '感谢聆听', hardEntities: [], onSlideNodes: ['感谢聆听'],
          topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, usesTable: false }, imageSlotsNeeded: 0,
        },
      ],
    };
    fs.writeFileSync(planPath, JSON.stringify(planObj, null, 2), 'utf8');

    const valRes = await runM1Cli('validate-plan', {
      plan: planPath,
      db: dbPath,
      'verify-db': true,
      'autofill-source-meta': true,
    });
    assert.equal(valRes.ok, true, `unexpected hard errors: ${valRes.errors.join('; ')}`);
    assert.ok(valRes.dbDutyAudit, 'expected dbDutyAudit summary when --verify-db is passed');
    assert.equal(valRes.dbDutyAudit.targetVertical?.id, 'beauty_personal_care');
    assert.equal(valRes.dbDutyAudit.autofilledCount, 3, 'all 3 stripped sourceTitle fields must be restored from SQLite ground truth');
    assert.equal(valRes.dbDutyAudit.unborrowedCount, 1, 'P06 unborrowed original must be listed for backfill');
    assert.equal(valRes.dbDutyAudit.crossVerticalClashCount, 1, 'P04 scooter riding scene clash must be caught despite universal P03 KFS passing');
    assert.equal(valRes.dbDutyAudit.dutyMismatchCount, 1, 'P05 1-slot poster masquerading as 3-Nickname matrix must be caught');

    const targetIds = valRes.dbDutyAudit.backfillTargets.map((t) => t.pageId);
    assert.deepEqual(targetIds, ['P04', 'P05', 'P06'], 'P03 universal KFS must pass cleanly while P04/P05/P06 enter backfillTargets');

    // Verify sourceTitle was restored on disk
    const updatedPlan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
    assert.equal(updatedPlan.pages[2].borrowedFrom.sourceTitle, 'KFS内容营销组合拳与聚光投流漏斗');

    // Now test search-ref-decks --mode pages to backfill P05 (Nickname) & P06 (舆情质疑话术SOP) — strictly pure-text!
    const nickPages = await searchReferenceDecksPureText(dbPath, {
      mode: 'pages',
      scenario: 'seeding',
      query: '美妆 护肤 Nickname 昵称 命名 买点',
      limit: 5,
    });
    assert.equal(nickPages.ok, true);
    assert.equal(nickPages.mode, 'pure-text-pages');
    assert.ok(nickPages.pages.length >= 1);
    assert.equal(nickPages.pages[0].contentPageId, 'CP_cl_nick1');
    assert.equal('stars' in nickPages.pages[0], false, 'mode=pages must never leak visual aesthetic stars');
    assert.equal('avgStars' in nickPages.pages[0], false);
    assert.ok(
      nickPages.pages[0].neighborPages?.some((nb) => nb.contentPageId === 'CP_cl_nick2'),
      'mode=pages should expose adjacent content slide neighborPages for 1-2p mini-module insertion',
    );

    const sopPages = await searchReferenceDecksPureText(dbPath, {
      mode: 'pages',
      scenario: 'seeding',
      query: '舆情 评论区 质疑 话术 SOP',
      limit: 5,
    });
    assert.equal(sopPages.pages[0].contentPageId, 'CP_pr_sop');

    // Backfill P04, P05, P06 and re-verify zero backfillTargets remain!
    updatedPlan.pages[3].borrowedFrom = {
      deckHash: hashClarins.slice(0, 12),
      contentPageId: 'CP_cl_nick2',
      physicalPage: 19,
      sourceTitle: '卖点转买点Message House人话翻译表',
      borrowMode: 'frame_and_logic',
    };
    updatedPlan.pages[4].borrowedFrom = {
      deckHash: hashClarins.slice(0, 12),
      contentPageId: 'CP_cl_nick1',
      physicalPage: 18,
      sourceTitle: nickPages.pages[0].rawTitle,
      borrowMode: 'frame_and_logic',
    };
    updatedPlan.pages[5].borrowedFrom = {
      deckHash: hashPr.slice(0, 12),
      contentPageId: 'CP_pr_sop',
      physicalPage: 12,
      sourceTitle: sopPages.pages[0].rawTitle,
      borrowMode: 'frame_and_logic',
    };
    const recheck = await verifyPlanDutiesAgainstDbPureText(dbPath, updatedPlan, {
      briefText: '功效护肤抗衰次抛精华种草全案',
    });
    assert.equal(recheck.summary.backfillNeededCount, 0, 'after backfilling genuine mature slides, 0 backfill targets remain');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-079 (3): Universal all-scenario coverage — Annual Gala (event) stays vertical-neutral despite incidental gift/prize mentions, EV launch (auto_mobility) symmetrically down-ranks beauty shells, B2B AI/SaaS catches skincare routine clash, and Media Sales Kit brief promotes platform kits', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr079_universal_'));
  try {
    const imgPath = path.join(tmp, 'prev.png');
    fs.writeFileSync(imgPath, makeSolidPng(320, 180, [245, 240, 235]));
    const dbPath = path.join(tmp, 'universal.db');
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
        raw_title TEXT,
        logic TEXT,
        archetype TEXT,
        aesthetic_tier INTEGER,
        image_slots INTEGER,
        text_slots INTEGER,
        tone_chrome TEXT,
        background TEXT,
        visual_traits TEXT,
        raw_visual TEXT,
        raw_layout TEXT,
        transferability TEXT,
        preview_locator TEXT,
        preview_status TEXT,
        page_status TEXT
      );
    `);
    const ins = db.prepare('INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');

    const addDeck = (hash, fileName, topic, styleTraits, covLayout, bodyTitle, bodyLayout = '标准三栏结构', bodyArch = 'matrix_grid', bodyTxt = 6) => {
      const pfx = hash.slice(0, 6);
      ins.run(`CP_${pfx}_1`, hash, fileName, 1, '封面', '策略规划', topic, `${fileName}封面`, '单焦', 'hero_statement', 4, 0, 2, 'light:frameless', styleTraits, styleTraits, covLayout, covLayout, 'universal', imgPath, 'ok', 'ok');
      ins.run(`CP_${pfx}_2`, hash, fileName, 2, '章节页', '策略规划', topic, '01 核心篇章', '单焦', 'hero_statement', 4, 0, 2, 'light:frameless', styleTraits, styleTraits, '极简章节页', '极简章节页', 'universal', imgPath, 'ok', 'ok');
      ins.run(`CP_${pfx}_3`, hash, fileName, 3, '正文页', '实操执行', topic, bodyTitle, '并列', bodyArch, 4, 0, bodyTxt, 'light:header_footer', '白底', styleTraits, bodyLayout, bodyLayout, 'universal', imgPath, 'ok', 'ok');
      ins.run(`CP_${pfx}_4`, hash, fileName, 4, '封底', '结案复盘', topic, '致谢', '单焦', 'hero_statement', 4, 0, 1, 'light:frameless', styleTraits, styleTraits, '极简致谢', '极简致谢', 'universal', imgPath, 'ok', 'ok');
    };

    const hashGala = '1'.repeat(64);
    const hashEv = '2'.repeat(64);
    const hashBeauty = '3'.repeat(64);
    const hashSaas = '4'.repeat(64);
    const hashMediaKit = '5'.repeat(64);

    addDeck(hashGala, '2026集团新春年会暨颁奖盛典策划案.pptx', '年会晚宴', '红金 国风 喜庆 盛典', '红金书法流光舞台封面', '晚宴全流程Rundown总表', '八行五列流程表', 'event_rundown', 12);
    addDeck(hashEv, '2026小鹏新能源汽车新车上市产品发布方案.pdf', '产品发布', '深蓝 科技 未来 极简', '深蓝流线科技几何封面', '智能座舱与百公里加速试驾体验', '试驾路线与性能卡片');
    addDeck(hashBeauty, '2026兰蔻护肤面霜新品种草传播方案.pdf', '品牌推广', '柔金 丝绒 高级 留白', '早C晚A护肤步骤与法令纹修护封面', '早C晚A护肤步骤与上妆服帖实测', '护肤步骤四步图');
    addDeck(hashSaas, '2026阿里云企业级AI大模型SaaS解决方案.pptx', '企业服务', '深蓝 科技 数字化 极简', '深蓝算力网格几何封面', '私有化部署架构与多租户API网关', '三层云原生架构图', 'layered_architecture', 8);
    addDeck(hashMediaKit, '2026巨量引擎商业产品广告招商通案.pdf', '营销推广', '蓝白 现代 商业 科技', '蓝白商业化全景封面', '平台广告资源刊例与招商政策', '商业产品矩阵');
    db.close();

    // Case A: Corporate Annual Gala (event) mentioning "伴手礼香氛" and "抽奖华为手机" once in body -> MUST stay vertical-neutral (null)!
    const galaDir = path.join(tmp, 'gala');
    fs.mkdirSync(galaDir, { recursive: true });
    fs.writeFileSync(
      path.join(galaDir, 'brief.md'),
      '# 2027集团十周年新春团拜年会暨颁奖盛典策划案\n晚宴抽奖一等奖包含华为手机1台，全员伴手礼配定制香氛礼盒。\n',
      'utf8',
    );
    const galaPlanPath = path.join(galaDir, 'pages.json');
    fs.writeFileSync(
      galaPlanPath,
      JSON.stringify({
        schemaVersion: '2.3',
        projectName: '2027集团十周年新春团拜年会暨颁奖盛典',
        deckScenario: 'event',
        pages: [
          { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '2027集团十周年新春年会暨颁奖盛典' },
          { pageId: 'P04', slideIndex: 4, pageType: 'content', title: '外场签到动线与内场颁奖流程总表' },
        ],
      }),
      'utf8',
    );
    const galaRes = await runProviderCli([
      'search-shells', '--db', dbPath, '--plan', galaPlanPath, '--scenario', 'event',
      '--style-query', '红金 国风 喜庆', '--no-previews', '--limit', '3',
      '--out', path.join(galaDir, 'shells.json'),
    ]);
    assert.equal(galaRes.detectedVertical || null, null, 'Annual Gala with incidental gift/prize words must NOT misfire a product vertical');
    assert.equal(galaRes.shells[0].deckHash, hashGala, 'Red-gold Annual Gala shell must rank #1 undisturbed');

    // Case B: EV Launch (auto_mobility) -> EV shell ranks #1, beauty skincare shell is symmetrically marked as clash!
    const evDir = path.join(tmp, 'ev');
    fs.mkdirSync(evDir, { recursive: true });
    const evPlanPath = path.join(evDir, 'pages.json');
    fs.writeFileSync(
      evPlanPath,
      JSON.stringify({
        schemaVersion: '2.3',
        projectName: '2027蔚来新能源汽车纯电SUV上市营销全案',
        deckScenario: 'product',
        pages: [
          { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '2027新能源汽车纯电SUV上市试驾整合方案' },
          { pageId: 'P04', slideIndex: 4, pageType: 'content', title: '智能座舱与城市试驾核心卖点' },
        ],
      }),
      'utf8',
    );
    const evRes = await runProviderCli([
      'search-shells', '--db', dbPath, '--plan', evPlanPath, '--scenario', 'product',
      '--style-query', '深蓝 科技 极简', '--no-previews', '--limit', '5',
      '--out', path.join(evDir, 'shells.json'),
    ]);
    assert.equal(evRes.detectedVertical?.id, 'auto_mobility');
    assert.equal(evRes.shells[0].deckHash, hashEv, 'EV auto_mobility shell must rank #1 for an EV pitch');
    const beautyInEv = evRes.shells.find((s) => s.deckHash === hashBeauty);
    if (beautyInEv) assert.equal(beautyInEv.industryRelation, 'clash', 'beauty shell must symmetrically register as clash on an EV pitch');

    // Case C: B2B AI/SaaS Enterprise Deck -> catches skincare facial-routine clash AND 1-slot poster bound to table in verifyPlanDutiesAgainstDbPureText!
    const saasPlan = {
      schemaVersion: '2.3',
      projectName: '企业级AI大模型与云原生SaaS私有化解决方案',
      deckScenario: 'corporate',
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '企业级AI大模型SaaS平台商业化方案' },
        {
          pageId: 'P03', slideIndex: 3, pageType: 'content', title: '私有化算力集群与多租户技术架构',
          archetype: 'layered_architecture', topology: { nodeCount: 4, usesTable: false }, imageSlotsNeeded: 0,
          borrowedFrom: { deckHash: hashBeauty.slice(0, 12), contentPageId: `CP_${hashBeauty.slice(0, 6)}_3`, borrowMode: 'frame_and_logic' },
        },
        {
          pageId: 'P04', slideIndex: 4, pageType: 'content', title: '企业版与旗舰版SLA服务报价对比总表',
          archetype: 'comparison_table', topology: { nodeCount: 5, usesTable: true }, imageSlotsNeeded: 0,
          borrowedFrom: { deckHash: hashSaas.slice(0, 12), contentPageId: `CP_${hashSaas.slice(0, 6)}_1`, borrowMode: 'frame_and_logic' },
        },
      ],
    };
    const saasAudit = await verifyPlanDutiesAgainstDbPureText(dbPath, saasPlan, {
      briefText: '# 企业级AI大模型与云计算SaaS技术方案\n面向金融与政企客户的智能体私有化部署。\n',
    });
    assert.equal(saasAudit.summary.targetVertical?.id, 'tech_ai_enterprise');
    assert.equal(saasAudit.summary.crossVerticalClashCount, 1, 'skincare早C晚A slide bound to B2B AI architecture must be caught symmetrically');
    assert.equal(saasAudit.summary.dutyMismatchCount, 1, '2-slot hero cover/poster bound to multi-row SLA pricing table must be caught');

    // Case D: Client itself is writing a Media-Platform Ad Sales Kit ("2027平台商业化广告招商通案") -> platform kit is promoted, NOT penalized!
    const mediaSearch = await searchReferenceDecksPureText(dbPath, {
      scenario: 'pitch',
      query: '2027平台商业化广告招商通案 商业产品刊例',
      deckKind: 'any',
      limit: 5,
    });
    assert.equal(mediaSearch.decks[0].deckHash, hashMediaKit, 'when client explicitly queries for an ad sales kit, platform media kits must rank #1');
    assert.equal(mediaSearch.decks[0].industryRelation, 'same');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
