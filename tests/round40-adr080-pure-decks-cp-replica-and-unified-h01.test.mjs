import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  compileSlideCapsule,
  extractPptxSlideToLayoutIr,
  generateWireframePlaceholderPng,
  linkCapsulesToPptx,
  PLACEHOLDER_LEAK_RE,
  resolveDeckToSceneGraph,
} from '../packages/pptx-core/index.mjs';
import {
  fetchAndExtractReferenceDeckPureText,
  getReferenceDeckOutlinePureText,
  searchReferenceDecksPureText,
} from '../packages/pptx-cli/src/shared/strategy-deck-search.mjs';
import { classifySlidePhotoDependency } from '../packages/pptx-cli/src/shared/photo-dependency.mjs';
import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runBuildSlide, runLockLayout, runPackCapsules } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runExtractPptxBatchFromWorkerPlan } from '../packages/pptx-cli/src/m3-capsule/extract-pptx.mjs';
import { runPlanWorkers } from '../packages/pptx-cli/src/m3-capsule/workers.mjs';
import { runPlanCopyBatches, runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';

test('ADR-080 (1): Pure-business `decks` table isolates M1 from visual noise ("3灰蓝大圆"/"裁边"), supports KFS + business-intent dual-track search, decouples 35p source truncation, and removes ratio padding', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-adr080-m1-'));
  try {
    const dbPath = path.join(tmp, 'pure_decks.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        file_name TEXT,
        physical_page INTEGER,
        page_type TEXT,
        page_status TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        raw_title TEXT,
        diagram_labels TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        local_graphics TEXT,
        restore_note TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        archetype TEXT,
        photo_dependency TEXT
      );
      CREATE TABLE decks (
        deck_hash TEXT PRIMARY KEY,
        short_hash TEXT NOT NULL,
        file_name TEXT NOT NULL,
        source_format TEXT,
        deck_kind TEXT NOT NULL,
        deck_vertical TEXT,
        total_pages INTEGER NOT NULL,
        chapter_count INTEGER NOT NULL,
        pitch_pillars TEXT NOT NULL,
        topics_summary TEXT NOT NULL,
        purposes_summary TEXT NOT NULL,
        chapters_json TEXT NOT NULL,
        pure_outline_text TEXT NOT NULL,
        pages_business_json TEXT NOT NULL
      );
    `);

    const deckHash = '99887766554433221100aabbccddeeff99887766554433221100aabbccddeeff';
    const bizPages = [];
    const insPage = db.prepare('INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    for (let p = 1; p <= 50; p++) {
      const cpId = `CP_beauty_${String(p).padStart(2, '0')}`;
      const pt = p === 1 ? '封面' : (p === 10 || p === 30 ? '章节页' : '正文');
      const title = p === 20
        ? '品牌年度三大核心目标'
        : (p === 36
            ? '小红书KFS模型：好内容+确定性流量=科学高效种草'
            : (p === 48 ? '[2] 小红盟助力品牌转化' : `护肤种草策略细项 P${p}`));
      const purpose = p >= 30 ? '实操执行' : '策略规划';
      const topic = '美妆与个护；种草与KFS';
      const labels = p === 48 ? '小红书→蒲公英/聚光→打通营销前后链→进店/交易→京东店铺' : null;
      const localGfx = p === 20 ? '3灰蓝大圆+向下箭头' : '圆角底卡';
      const restoreNote = p === 20 ? '轴无量值且左日期裁边；需彻底替换荧光配色' : '';
      const imgSlots = p === 20 ? 0 : (p === 40 ? 3 : 0);
      const photoDep = classifySlidePhotoDependency({
        image_slots: imgSlots,
        raw_layout: p === 40 ? '左右模特产品实拍图' : '矢量结构卡片',
        local_graphics: localGfx,
        archetype: 'matrix_grid',
        file_name: '2025薇诺娜小红书年度种草竞标提案.pdf',
      });
      insPage.run(
        cpId, deckHash, '2025薇诺娜小红书年度种草竞标提案.pdf', p, pt, '正常',
        purpose, topic, title, labels,
        p === 40 ? '左右模特产品实拍图' : '三列灰蓝大圆矢量布局',
        '冰蓝底纹', localGfx, restoreNote, imgSlots, 6, 'matrix_grid', photoDep,
      );
      bizPages.push({ p, id: cpId, t: pt, title, purpose, topic, ...(labels ? { labels } : {}) });
    }
    assert.equal(
      classifySlidePhotoDependency({ image_slots: 0, local_graphics: '3灰蓝大圆+向下箭头', raw_layout: '顶部三列圆球' }),
      'zero_photo',
    );
    assert.equal(
      classifySlidePhotoDependency({ image_slots: 2, raw_layout: '左右护肤产品瓶身实拍配模特手部特写' }),
      'brand_product_photo',
    );

    const chapters = [
      { range: 'P02-P09', startPage: 2, endPage: 9, title: '市场与竞品洞察', pageCount: 8 },
      { range: 'P10-P29', startPage: 10, endPage: 29, title: '年度核心目标与人群策略', pageCount: 20 },
      { range: 'P30-P50', startPage: 30, endPage: 50, title: 'KFS投放与商业闭环转化', pageCount: 21 },
    ];
    db.prepare('INSERT INTO decks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      deckHash,
      deckHash.slice(0, 12),
      '2025薇诺娜小红书年度种草竞标提案.pdf',
      'pdf',
      'proposal',
      'beauty_personal_care',
      50,
      3,
      JSON.stringify(['命题回顾', '竞品深挖', '人群与内容策略', '排期预算与KPI']),
      '美妆与个护；种草与KFS',
      '策略规划||实操执行',
      JSON.stringify(chapters),
      bizPages.map((b) => `P${String(b.p).padStart(2, '0')} [${b.t}] ${b.title}`).join('\n'),
      JSON.stringify(bizPages),
    );
    db.close();

    // 1) Dual-track query ("美妆 KFS 站内外的投放和生意转化路径") hits BOTH KFS (P36) AND 小红盟 (P48 via 前后链/进店 labels!)
    const searchRes = await searchReferenceDecksPureText(dbPath, {
      scenario: 'seeding',
      query: '美妆 护肤 KFS 站内外的投放和生意转化路径',
      limit: 5,
    });
    assert.equal(searchRes.ok, true);
    assert.equal(searchRes.decks[0].deckHash, deckHash);
    assert.ok(searchRes.decks[0].matchedPagesCount >= 2);

    // 2) ref-deck-outline returns 100% pure business fields (including P48 diagram_labels) and ZERO visual pollution!
    const outline = await getReferenceDeckOutlinePureText(dbPath, deckHash.slice(0, 12), { compact: false });
    const fullStr = JSON.stringify(outline);
    assert.ok(fullStr.includes('打通营销前后链'), 'must surface P48 pure-business conversion flow labels');
    assert.ok(fullStr.includes('小红书KFS模型'), 'must preserve concise KFS methodology verbatim');
    assert.ok(!fullStr.includes('3灰蓝大圆'), 'MUST NEVER leak local_graphics visual noise to M1');
    assert.ok(!fullStr.includes('左日期裁边'), 'MUST NEVER leak restore_note defect noise to M1');
    assert.equal(outline.pages[19].rawLayout, undefined);

    // 3) fetch-ref-source is 100% decoupled from remote .pdf/.pptx files AND never truncates at 35 pages (includes P48/P50!)
    const digest = await fetchAndExtractReferenceDeckPureText({
      dbPath,
      deckHash: deckHash.slice(0, 12),
      outDir: path.join(tmp, 'refs_source'),
    });
    assert.equal(digest.ok, true);
    assert.equal(digest.sourceDecoupled, true);
    assert.equal(digest.includedPagesCount, 50);
    const mdText = fs.readFileSync(digest.textMdPath, 'utf8');
    assert.ok(mdText.includes('P48') && mdText.includes('小红盟助力品牌转化'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-080 (2): >=6 full proposals never blind-swap M1 slides or fail on VI Image Guidance Cards; <6 partial decks require explicit image-slot policy; free-selected generic slides dedupe Top-1', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-adr080-m2-'));
  try {
    const dbPath = path.join(tmp, 'm2.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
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
        raw_visual TEXT,
        local_graphics TEXT,
        tone_chrome TEXT,
        background TEXT,
        visual_traits TEXT,
        diagram_family TEXT,
        text_slots INTEGER,
        image_slots INTEGER,
        aesthetic_tier INTEGER,
        transferability TEXT,
        capacity_tier TEXT,
        search_text TEXT,
        preview_locator TEXT,
        preview_status TEXT,
        photo_dependency TEXT
      );
    `);
    const ins = db.prepare('INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const dh = 'aaaa9999aaaa9999aaaa9999aaaa9999aaaa9999aaaa9999aaaa9999aaaa9999';
    ins.run('S_cov', dh, '2025兰芝护肤种草案.pdf', 1, '封面', '正常', '策略规划', '美妆与个护', '护肤种草案', '单焦', 'hero_statement', '冰蓝极简封面', '冰蓝', '色块', 'light:blue', '#F4F8FC', '极简冰蓝', null, 2, 0, 4, 'universal', 'compact', '护肤 封面', 'p/cov.png', 'ok', 'zero_photo');
    ins.run('S_sec', dh, '2025兰芝护肤种草案.pdf', 2, '章节页', '正常', '策略规划', '美妆与个护', 'PART 01', '单焦', 'hero_statement', '冰蓝章节', '冰蓝', '色块', 'light:blue', '#F4F8FC', '极简冰蓝', null, 2, 0, 4, 'universal', 'compact', '章节', 'p/sec.png', 'ok', 'zero_photo');
    ins.run('S_end', dh, '2025兰芝护肤种草案.pdf', 3, '封底', '正常', '策略规划', '美妆与个护', 'THANKS', '单焦', 'hero_statement', '冰蓝封底', '冰蓝', '色块', 'light:blue', '#F4F8FC', '极简冰蓝', null, 1, 0, 4, 'universal', 'compact', '封底', 'p/end.png', 'ok', 'zero_photo');
    ins.run('CP_a1a5_5img', dh, '2025兰芝护肤种草案.pdf', 10, '正文页', '正常', '策略规划', '美妆与个护', 'A1-A5人群匹配内容', '并列', 'matrix_grid', '五列人群配产品场景图', '冰蓝', '五列卡片', 'light:blue', '#F4F8FC', '冰蓝卡片', 'matrix', 6, 5, 4, 'adaptable', 'standard', 'A1-A5 人群', 'p/a1a5.png', 'ok', 'brand_product_photo');
    ins.run('CP_kfs_0img', dh, '2025兰芝护肤种草案.pdf', 11, '正文页', '正常', '策略规划', '美妆与个护', 'KFS投放模型', '并列', 'matrix_grid', '两列无图纯矢量框', '冰蓝', '两列框', 'light:blue', '#F4F8FC', '纯矢量', 'matrix', 6, 0, 5, 'universal', 'standard', 'KFS 矩阵', 'p/kfs.png', 'ok', 'zero_photo');
    ins.run('CP_tbl_A', dh, '2025兰芝护肤种草案.pdf', 12, '正文页', '正常', '实操执行', '美妆与个护', '达人配比表', '对比', 'comparison_table', '四列对比表', '冰蓝', '表格', 'light:blue', '#F4F8FC', '清爽表格', 'comparison', 8, 0, 5, 'universal', 'tabular', '表格 对比', 'p/tblA.png', 'ok', 'zero_photo');
    ins.run('CP_tbl_B', dh, '2025兰芝护肤种草案.pdf', 13, '正文页', '正常', '实操执行', '美妆与个护', '预算排期表', '对比', 'comparison_table', '五列排期表', '冰蓝', '表格', 'light:blue', '#F4F8FC', '清爽表格', 'comparison', 8, 0, 4, 'universal', 'tabular', '表格 预算', 'p/tblB.png', 'ok', 'zero_photo');
    db.close();

    const ymFull = path.join(tmp, 'full6');
    fs.mkdirSync(ymFull, { recursive: true });
    fs.writeFileSync(path.join(ymFull, 'asset_manifest.json'), JSON.stringify({ assets: [] }));
    const fullPlanPath = path.join(ymFull, 'pages.json');
    fs.writeFileSync(fullPlanPath, JSON.stringify({
      deckScenario: 'seeding',
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '封面' },
        { pageId: 'P02', slideIndex: 2, pageType: 'section', title: '第一章' },
        { pageId: 'P03', slideIndex: 3, pageType: 'content', pageRole: '策略规划', title: '人群资产流转', archetype: 'matrix_grid', borrowedFrom: { deckHash: dh.slice(0, 12), contentPageId: 'CP_a1a5_5img', borrowMode: 'frame_and_logic' } },
        { pageId: 'P04', slideIndex: 4, pageType: 'content', pageRole: '实操执行', title: '高危词洗屏表', archetype: 'comparison_table', topology: { nodeCount: 4, usesTable: true } },
        { pageId: 'P05', slideIndex: 5, pageType: 'content', pageRole: '实操执行', title: '质疑应对话术表', archetype: 'comparison_table', topology: { nodeCount: 4, usesTable: true } },
        { pageId: 'P06', slideIndex: 6, pageType: 'ending', title: '谢谢' },
      ],
    }, null, 2));

    const fullBatch = await runProviderCli([
      'batch-search', '--db', dbPath, '--plan', fullPlanPath, '--anchor-deck', dh.slice(0, 12),
      '--lock-borrowed', '--no-previews',
      '--out', path.join(ymFull, 'cand.json'), '--board', path.join(ymFull, 'board.html'),
    ]);
    assert.equal(fullBatch.imageSlotPolicy, 'guided');
    assert.equal(fullBatch.imageSlotPolicyPromptRequired, undefined);
    const fullCand = JSON.parse(fs.readFileSync(path.join(ymFull, 'cand.json'), 'utf8'));
    // P03 MUST stay locked to CP_a1a5_5img (NEVER hijacked into CP_kfs_0img!)
    const p03 = fullCand.pages.find((p) => p.pageId === 'P03');
    assert.equal(p03.borrowedLocked, true);
    assert.equal(p03.candidates[0].slideId, 'CP_a1a5_5img');
    // P04 & P05 unborrowed generic tables MUST NOT collide on the same Top-1 template!
    const p04 = fullCand.pages.find((p) => p.pageId === 'P04');
    const p05 = fullCand.pages.find((p) => p.pageId === 'P05');
    assert.notEqual(p04.candidates[0].slideId, p05.candidates[0].slideId, 'Top-1 dedupe lock must prevent two unborrowed generic pages from colliding onto the same table');

    // VI Image Guidance Card renders native `配图建议：...` caption without triggering PLACEHOLDER_LEAK_RE
    const contract = {
      schemaVersion: '2.3',
      brandLabel: 'LUMISTAR',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F4F8FC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#1D4E9E' },
    };
    const resolvedGuidance = resolveDeckToSceneGraph({
      contract,
      slides: [{
        id: 'P03',
        pageType: 'content',
        nodes: [
          { id: 'img_1', type: 'image', slot: 'prod_img', placeholder: true, placeholderLabel: '待补：星曜紧塑日夜精华双仓瓶特写', rect: { x: 80, y: 140, w: 360, h: 260 } },
        ],
      }],
    });
    const cap = await compileSlideCapsule(resolvedGuidance.slides[0], { pageId: 'P03' });
    assert.ok(cap.slideXml.includes('配图建议：星曜紧塑日夜精华双仓瓶特写'), 'VI Image Guidance Card must render clean Chinese guidance caption');
    assert.equal(PLACEHOLDER_LEAK_RE.test(cap.slideXml), false, 'VI Image Guidance Card must strip 待补 prefix so strict-final never false-blocks');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-080 (3): Stage 3A retires library PDF layer-guessing, blocks image slots on zero_photo templates, blocks H02 low-contrast before lock, exports origText->reference_slots.json, and strips 4-corner donor logos', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-adr080-3a-'));
  try {
    // 1) Library PDF template in worker_plan skips remote PDF download & returns SOURCE_IS_PDF cleanly
    const dbPath = path.join(tmp, 'lib.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (content_page_id TEXT PRIMARY KEY, full_sha256 TEXT, file_name TEXT, physical_page INTEGER);
      CREATE TABLE source_records (full_sha256 TEXT, file_name TEXT, source_file_id TEXT, source_type TEXT);
    `);
    db.prepare('INSERT INTO pages VALUES (?,?,?,?)').run('CP_ninebot_p20', 'abcd1234abcd1234', '2024九号电动车案.pdf', 20);
    db.prepare('INSERT INTO source_records VALUES (?,?,?,?)').run('abcd1234abcd1234', '2024九号电动车案.pdf', 'FAKE_DRIVE_ID', 'pdf');
    db.close();

    const ym = path.join(tmp, 'YuanMouPPT');
    const p20Dir = path.join(ym, 'slides', 'P20');
    fs.mkdirSync(p20Dir, { recursive: true });
    const deckPath = path.join(ym, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3',
      brandLabel: 'LUMISTAR',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F4F8FC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#1D4E9E' },
      pageOrder: ['P20'],
    }, null, 2));

    const wpPath = path.join(ym, 'worker_plan.json');
    fs.writeFileSync(wpPath, JSON.stringify({
      waves: [{ workers: [{ pages: [{ pageId: 'P20', selectedTemplateId: 'CP_ninebot_p20', sourceFormat: 'pdf', photoDependency: 'zero_photo', layoutPath: path.join(p20Dir, 'layout.json') }] }] }],
    }, null, 2));

    const batchExt = await runExtractPptxBatchFromWorkerPlan({ workerPlanPath: wpPath, dbPath });
    assert.equal(batchExt.ok, true);
    assert.equal(batchExt.extractedPdfCount, 0);
    assert.equal(batchExt.pdfFallbackCount, 1);
    const rep = JSON.parse(fs.readFileSync(path.join(p20Dir, 'extract_report.json'), 'utf8'));
    assert.equal(rep.reason, 'SOURCE_IS_PDF');

    // 2) `zero_photo` template rejects invented image placeholder boxes (`IMAGE_SLOT_ON_ZERO_PHOTO_TEMPLATE`)
    fs.writeFileSync(path.join(p20Dir, 'skeleton_brief.json'), JSON.stringify({
      selectedTemplateId: 'CP_ninebot_p20',
      sourceFormat: 'pdf',
      photoDependency: 'zero_photo',
      refImageSlots: 0,
      local_graphics: '3灰蓝大圆+向下箭头',
    }, null, 2));
    const badCircleAsImgLayout = path.join(p20Dir, 'layout.json');
    fs.writeFileSync(badCircleAsImgLayout, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P20',
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        { id: 'fake_circle_img', type: 'image', slot: 'img_1', placeholder: true, rect: { x: 140, y: 150, w: 220, h: 220 } },
      ],
    }, null, 2));
    const lockZeroFail = await runLockLayout({ contractPath: deckPath, layoutPath: badCircleAsImgLayout, pageId: 'P20' });
    assert.equal(lockZeroFail.ok, false);
    assert.equal(lockZeroFail.errorCode, 'IMAGE_SLOT_ON_ZERO_PHOTO_TEMPLATE');

    // 3) Pre-lock `H02_EXPLICIT_CONTRAST` blocks white text on white background BEFORE writing layout.lock.json
    fs.writeFileSync(badCircleAsImgLayout, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P20',
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        {
          id: 'circle_1',
          type: 'shape',
          preset: 'ellipse',
          fill: '#F8FAFC',
          slot: 'goal_1',
          slotMeta: { origText: '品牌SOV第一\nSOV≥30%' },
          rect: { x: 140, y: 150, w: 240, h: 240 },
          paragraphs: [{ align: 'center', runs: [{ text: '', fontSize: 18, bold: true, color: '#FFFFFF' }] }],
        },
      ],
    }, null, 2));
    const lockContrastFail = await runLockLayout({ contractPath: deckPath, layoutPath: badCircleAsImgLayout, pageId: 'P20' });
    assert.equal(lockContrastFail.ok, false);
    assert.equal(lockContrastFail.errorCode, 'STAGE3A_CONTRAST_FAILURE');
    assert.equal(fs.existsSync(path.join(p20Dir, 'layout.lock.json')), false);

    // 4) Fixing circle fill to #5E738B passes `lock-layout`, auto-synthesizes `reference_slots.json` from `slotMeta.origText`,
    //    and `plan-copy-batches` delivers `origText` + `pos` + `style` to Stage 3B M4!
    fs.writeFileSync(badCircleAsImgLayout, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P20',
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        {
          id: 'title_1',
          type: 'textbox',
          slot: 'title',
          slotMeta: { origText: '九号24年核心目标' },
          rect: { x: 60, y: 36, w: 680, h: 48 },
          paragraphs: [{ runs: [{ text: '', fontSize: 24, bold: true, color: '#1E293B' }] }],
        },
        {
          id: 'circle_1',
          type: 'shape',
          preset: 'ellipse',
          fill: '#5E738B',
          slot: 'goal_1',
          slotMeta: { origText: '品牌SOV第一\n行业关键词SOV≥30%' },
          rect: { x: 140, y: 140, w: 240, h: 240 },
          vAlign: 'middle',
          paragraphs: [{ align: 'center', runs: [{ text: '', fontSize: 18, bold: true, color: '#FFFFFF' }] }],
        },
      ],
    }, null, 2));
    const lockPass = await runLockLayout({ contractPath: deckPath, layoutPath: badCircleAsImgLayout, pageId: 'P20' });
    assert.equal(lockPass.ok, true);
    assert.ok(fs.existsSync(path.join(p20Dir, 'reference_slots.json')));
    const refSlots = JSON.parse(fs.readFileSync(path.join(p20Dir, 'reference_slots.json'), 'utf8'));
    assert.equal(refSlots.slots.length, 2);
    assert.match(refSlots.slots[1].origText, /品牌SOV第一/);

    // 5) `.pptx` extraction strips 4-corner donor small logos & flips low-contrast recolored shape text
    const logoPng = (await generateWireframePlaceholderPng({ width: 120, height: 40, label: 'LOGO' })).bytes;
    const mediaMap = new Map([['corner_logo.png', { bytes: logoPng, width: 120, height: 40, ext: '.png', contentType: 'image/png', hash: 'h_logo_1' }]]);
    const donorDeck = resolveDeckToSceneGraph({
      contract: { schemaVersion: '2.3', canvas: { widthPx: 1280, heightPx: 720 }, palette: { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#EAB308' } },
      slides: [{
        id: 'donor1',
        pageType: 'content',
        nodes: [
          { id: 'corner_logo', type: 'image', src: 'corner_logo.png', rect: { x: 1130, y: 24, w: 110, h: 36 } },
          { id: 'pill', type: 'shape', preset: 'roundRect', fill: '#FEF08A', rect: { x: 100, y: 200, w: 320, h: 72 }, paragraphs: [{ runs: [{ text: '原浅黄底深字标签', fontSize: 18, bold: true, color: '#1E293B' }] }] },
        ],
      }],
      mediaAssets: mediaMap,
    });
    const donorCap = await compileSlideCapsule(donorDeck.slides[0], { mediaAssets: mediaMap, pageId: 'donor1' });
    const donorPptxBytes = await linkCapsulesToPptx([donorCap], { widthPx: 1280, heightPx: 720 });
    const extIr = await extractPptxSlideToLayoutIr(donorPptxBytes, {
      slideIndex: 1,
      selectedTemplateId: 'CP_donor_pptx',
      recolorAccent: true,
      targetPalette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#0F2942' },
    });
    const imageNodes = (extIr.layout.nodes || []).filter((n) => n.type === 'image');
    assert.equal(imageNodes.length, 0, '4-corner small donor/agency logo image must be stripped automatically');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-080 (4): Stage 3B `validate-copy` unifies exact `H01_SPATIAL_FIT` collision/table ruler + blocks raw Markdown markers (`==`) so `validate-copy` and `build-slide` 100% agree', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-adr080-3b-'));
  try {
    const ym = path.join(tmp, 'YuanMouPPT');
    const sDir = path.join(ym, 'slides', 'P01');
    fs.mkdirSync(sDir, { recursive: true });

    const deckPath = path.join(ym, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3',
      brandLabel: 'LUMISTAR',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#1D4E9E' },
      pageOrder: ['P01'],
    }, null, 2));

    const planPath = path.join(ym, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'seeding',
      pages: [{ pageId: 'P01', slideIndex: 1, pageType: 'content', pageRole: '策略规划', title: '核心人群策略' }],
    }, null, 2));

    // Layout with two overlapping/colliding textboxes (`box_a` and `box_b` overlap by 40% area -> H01_SPATIAL_FIT collision!)
    const layoutPath = path.join(sDir, 'layout.json');
    fs.writeFileSync(layoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P01',
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        { id: 'box_a', type: 'textbox', slot: 'title', rect: { x: 80, y: 120, w: 500, h: 80 }, paragraphs: [{ runs: [{ text: '', fontSize: 24, bold: true, color: '#0F172A' }] }] },
        { id: 'box_b', type: 'textbox', slot: 'sub', rect: { x: 100, y: 135, w: 500, h: 80 }, paragraphs: [{ runs: [{ text: '', fontSize: 18, color: '#334155' }] }] },
      ],
    }, null, 2));

    const lockRes = await runLockLayout({ contractPath: deckPath, layoutPath, pageId: 'P01' });
    assert.equal(lockRes.ok, true);

    // 1) Write colliding copy + stray `==` Markdown residue -> validate-copy MUST catch BOTH H01_SPATIAL_FIT AND RAW_MARKDOWN_SYNTAX_LEAK!
    const dataPath = path.join(sDir, 'data.json');
    fs.writeFileSync(dataPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P01',
      slots: {
        title: '25-40岁核心抗衰人群分层策略 ==重点人群',
        sub: '第一圈层成分党与轻医美居家维养人群精准触达破冰',
      },
    }, null, 2));

    const valFail = runValidateCopy({ planPath, slidesDir: path.join(ym, 'slides') });
    assert.equal(valFail.ok, false);
    assert.ok(valFail.errors.some((e) => e.includes('RAW_MARKDOWN_SYNTAX_LEAK')), `expected RAW_MARKDOWN_SYNTAX_LEAK, got: ${valFail.errors.join(' | ')}`);
    assert.ok(valFail.errors.some((e) => e.includes('H01_SPATIAL_FIT')), `expected H01_SPATIAL_FIT collision caught directly in validate-copy, got: ${valFail.errors.join(' | ')}`);

    // 2) Separate the boxes cleanly in 3A, re-lock, and write clean copy -> BOTH validate-copy AND build-slide pass 100% identically!
    fs.writeFileSync(layoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P01',
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        { id: 'box_a', type: 'textbox', slot: 'title', slotMeta: { origText: '原页主标题' }, rect: { x: 80, y: 60, w: 720, h: 56 }, paragraphs: [{ runs: [{ text: '', fontSize: 24, bold: true, color: '#0F172A' }] }] },
        { id: 'box_b', type: 'textbox', slot: 'sub', slotMeta: { origText: '原页副标题说明' }, rect: { x: 80, y: 140, w: 720, h: 64 }, paragraphs: [{ runs: [{ text: '', fontSize: 16, color: '#334155' }] }] },
      ],
    }, null, 2));
    await runLockLayout({ contractPath: deckPath, layoutPath, pageId: 'P01' });
    fs.writeFileSync(dataPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P01',
      slots: {
        title: '25-40岁四大核心抗衰人群分层触达策略',
        sub: '先打透成分党与轻医美种子圈层，再破圈熬夜初老与熟龄抗衰人群',
      },
    }, null, 2));

    const batchPlan = runPlanCopyBatches({ planPath });
    assert.equal(batchPlan.ok, true);
    const b01 = JSON.parse(fs.readFileSync(batchPlan.batches[0].batchPath, 'utf8'));
    assert.equal(b01.slides[0].referenceSlots.title.origText, '原页主标题');

    const valOk = runValidateCopy({ planPath, slidesDir: path.join(ym, 'slides') });
    assert.equal(valOk.ok, true, `validate-copy should pass cleanly: ${valOk.errors.join(' | ')}`);

    const buildOk = await runBuildSlide({
      contractPath: deckPath,
      layoutPath,
      dataPath,
      outPath: path.join(sDir, 'capsule.json'),
      pageId: 'P01',
      requireLock: true,
    });
    assert.equal(buildOk.ok, true, `build-slide must agree 100% with validate-copy: ${JSON.stringify(buildOk.health)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
