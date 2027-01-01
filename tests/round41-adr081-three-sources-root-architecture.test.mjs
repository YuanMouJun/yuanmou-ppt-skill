import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  resolveDeckToSceneGraph,
  runOpcAndXmlIntegrityGates,
  runV21HealthChecksSync,
  writeZip,
  utf8Encode,
} from '../packages/pptx-core/index.mjs';
import {
  extractNamedFrameworkTokens,
  hasMismatchedNamedFramework,
  parseBriefDualChannels,
} from '../packages/pptx-cli/src/shared/governance-rules.mjs';
import { searchReferenceDecksPureText } from '../packages/pptx-cli/src/shared/strategy-deck-search.mjs';
import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { buildSkeletonOnlyBrief } from '../packages/pptx-cli/src/m3-capsule/workers.mjs';
import { runLockLayout } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runPlanCopyBatches, runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import {
  buildOverlay3PanelPng,
  decodePng,
  encodePng,
  evaluateStage3aVisualFidelity,
  inspectRefImage,
} from '../packages/pptx-cli/src/vision/compare.mjs';

function makeColoredPng(w, h, fillFn) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fillFn(x, y);
      const i = (y * w + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = 255;
    }
  }
  return encodePng(w, h, rgba);
}

test('ADR-081 Source 1: Dual-channel Brief split, guardrail-chapter & cross-chapter-duplication warnings, Brief-anchored mother ranking, 1-star Message House preservation & framework hijacking lock', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr081_s1_'));
  try {
    const briefMd = [
      '# 星曜紧塑日夜精华 2027 小红书种草提案 Brief',
      '产品：60ml 黑白双仓抗衰紧塑精华，¥399，主打早晚分层抗老。',
      '',
      '## 竞标正面命题清单',
      '- 1. 面部抗衰精华赛道与标杆竞品诊断',
      '- 2. 新品卖点转译与 Nickname 打造',
      '- 3. 核心人群 × 高转化场景内容策略',
      '- 4. KFS 投放组合、买手直播、达人候选名单、分期预算与搜索词表',
      '',
      '## 内部创作红线与口径底线',
      '- 严禁使用医生人设或医院同款表述',
      '- 严禁在提案中渲染黑猫投诉负面词条',
    ].join('\n');

    const parsed = parseBriefDualChannels(briefMd);
    assert.equal(parsed.pitchQuestions.length, 4);
    assert.equal(parsed.creativeGuardrails.length, 2);
    assert.ok(!parsed.pitchBodyText.includes('黑猫投诉'), 'pitchBodyText must strip internal guardrails');

    // 1b) validate-plan flags GUARDRAIL_PROMOTED_TO_CHAPTER & CROSS_CHAPTER_TOPIC_DUPLICATION
    const ymDir = path.join(tmp, 'YuanMouPPT');
    fs.mkdirSync(ymDir, { recursive: true });
    const briefPath = path.join(ymDir, 'brief.md');
    fs.writeFileSync(briefPath, briefMd, 'utf8');

    const makeBodyPage = (idx, section, title) => ({
      pageId: `P${String(idx).padStart(2, '0')}`,
      slideIndex: idx,
      section,
      pageType: 'content',
      pageRole: '策略规划',
      archetype: 'matrix_grid',
      logicType: 'parallel',
      title,
      hardEntities: ['精华'],
      topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 1, usesTable: false },
    });
    const badPages = [
      { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '封面', logicType: 'parallel', hardEntities: ['星曜'], topology: { nodeCount: 1, weightMode: 'balanced', verticalLayers: 1, usesTable: false } },
      ...Array.from({ length: 5 }, (_, i) => makeBodyPage(i + 2, '01 赛道与竞品洞察', i === 4 ? '竞品SEO搜索占位现状' : `赛道洞察 ${i + 1}`)),
      ...Array.from({ length: 5 }, (_, i) => makeBodyPage(i + 7, '02 合规红线与负面投诉风控', `五严禁红线 ${i + 1}`)),
      ...Array.from({ length: 5 }, (_, i) => makeBodyPage(i + 12, '03 投放执行规划', i === 0 ? '买手直播运营链路' : `执行策略 ${i}`)),
      ...Array.from({ length: 4 }, (_, i) => makeBodyPage(i + 17, '04 搜索与预算收官', i === 0 ? '四层SEO搜索占位词表' : (i === 1 ? '买手直播矩阵梯度' : `收官 ${i}`))),
    ];
    const badPlanPath = path.join(ymDir, 'pages.json');
    fs.writeFileSync(badPlanPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      borrowedDecks: [
        { deckHash: '111122223333', fileName: 'A.pdf' },
        { deckHash: '444455556666', fileName: 'B.pdf' },
        { deckHash: '777788889999', fileName: 'C.pdf' },
      ],
      structurePlan: { mode: 'user_outline', chapters: [] },
      pages: badPages,
    }, null, 2));
    const valRes = runValidatePlan({ planPath: badPlanPath });
    assert.ok(valRes.warnings.some((w) => w.includes('GUARDRAIL_PROMOTED_TO_CHAPTER')), 'must warn when internal guardrails become a client-lecturing chapter');
    assert.ok(valRes.warnings.some((w) => w.includes('CROSS_CHAPTER_TOPIC_DUPLICATION')), 'must warn when SEO / buyer-live is duplicated across chapters');

    // 1c) Brief-anchored mother-deck search boosts anti-aging serum proposal over bath-salt deck even on short query
    const stratDbPath = path.join(tmp, 'strat.db');
    const sdb = new DatabaseSync(stratDbPath);
    sdb.exec(`
      CREATE TABLE decks (
        deck_hash TEXT PRIMARY KEY,
        file_name TEXT,
        source_format TEXT,
        deck_kind TEXT,
        deck_vertical TEXT,
        total_pages INTEGER,
        chapter_count INTEGER,
        pitch_pillars TEXT,
        topics_summary TEXT,
        purposes_summary TEXT,
        chapters_json TEXT,
        pages_business_json TEXT
      );
      CREATE TABLE pages (content_page_id TEXT PRIMARY KEY, full_sha256 TEXT, file_name TEXT, physical_page INTEGER, page_status TEXT);
    `);
    const insDeck = sdb.prepare('INSERT INTO decks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    insDeck.run(
      'bath1111bath1111bath1111bath1111bath1111bath1111bath1111bath1111',
      '2024某沐浴球小红书营销方案.pdf',
      'pdf', 'proposal', 'beauty_personal_care', 50, 4,
      JSON.stringify(['人群与内容策略']),
      '种草||沐浴洗护', '策略规划',
      JSON.stringify([{ index: 1, title: '沐浴洗护投放', range: 'P1-P50' }]),
      JSON.stringify([{ p: 4, id: 'CP_b1', t: '正文页', title: '沐浴球小红书日常种草', topic: '沐浴洗护', purpose: '策略规划' }]),
    );
    insDeck.run(
      'serum222serum222serum222serum222serum222serum222serum222serum222',
      '2023致美抗衰精华种草投放方案.pdf',
      'pdf', 'proposal', 'beauty_personal_care', 76, 8,
      JSON.stringify(['命题回顾', '竞品深挖', '人群与内容策略', '排期预算与KPI']),
      '种草||抗衰精华', '策略规划||实操执行',
      JSON.stringify([{ index: 1, title: '抗衰精华赛道与竞品', range: 'P1-P76' }]),
      JSON.stringify([
        { p: 5, id: 'CP_s1', t: '正文页', title: '面部抗衰精华赛道与标杆竞品拆解', topic: '护肤抗衰', purpose: '洞察诊断' },
        { p: 20, id: 'CP_s2', t: '正文页', title: 'Nickname与核心人群场景种草策略', topic: '买点转译', purpose: '策略规划' },
        { p: 45, id: 'CP_s3', t: '正文页', title: 'KFS投放组合与买手直播分期预算搜索词表', topic: '投放执行', purpose: '实操执行' },
      ]),
    );
    sdb.close();

    const searchRes = await searchReferenceDecksPureText(stratDbPath, {
      scenario: 'seeding',
      query: '小红书 美妆 种草 方案',
      briefPath,
      limit: 5,
    });
    assert.equal(searchRes.decks[0].shortHash, 'serum222seru', 'Brief-anchored search must rank sub-category serum proposal #1 ahead of bath-salt deck');

    // 1d) M1/M2 Slide Ownership Boundary: 1-star readable Message House stays locked, while unborrowed original page never gets KFS/AISAS!
    assert.deepEqual(extractNamedFrameworkTokens('KFS种草营销组合策略'), ['KFS']);
    assert.equal(
      hasMismatchedNamedFramework(
        { rawTitle: 'KFS种草营销组合策略', diagramLabels: 'K内容策略与FS投放策略' },
        { title: '品牌核心传播屋与证据链', coreMessage: '顶层主张与三大支柱' },
      ).hijacked,
      true,
    );

    const m2DbPath = path.join(tmp, 'm2.db');
    const m2db = new DatabaseSync(m2DbPath);
    m2db.exec(`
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
        diagram_labels TEXT,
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
    const insP = m2db.prepare('INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const dh = 'dddd8888dddd8888dddd8888dddd8888dddd8888dddd8888dddd8888dddd8888';
    insP.run('S_cov', dh, '2025护肤种草案.pdf', 1, '封面', '正常', '策略规划', '美妆', '封面', '单焦', 'hero_statement', '封面', '冰蓝', '色块', null, 'light:blue', '#F4F8FC', '冰蓝', null, 2, 0, 4, 'universal', 'compact', '封面', 'p/1.png', 'ok', 'zero_photo');
    insP.run('S_sec', dh, '2025护肤种草案.pdf', 2, '章节页', '正常', '策略规划', '美妆', 'PART 01', '单焦', 'hero_statement', '章节', '冰蓝', '色块', null, 'light:blue', '#F4F8FC', '冰蓝', null, 2, 0, 4, 'universal', 'compact', '章节', 'p/2.png', 'ok', 'zero_photo');
    insP.run('S_end', dh, '2025护肤种草案.pdf', 3, '封底', '正常', '策略规划', '美妆', 'THANKS', '单焦', 'hero_statement', '封底', '冰蓝', '色块', null, 'light:blue', '#F4F8FC', '冰蓝', null, 1, 0, 4, 'universal', 'compact', '封底', 'p/3.png', 'ok', 'zero_photo');
    // 1-star readable Message House chosen by M1
    insP.run('CP_mh_1star', dh, '2021兰芝眼霜案.pdf', 28, '正文页', '可核（人工原图复核）', '策略规划', '品牌定位', 'Message House', '层级', 'layered_architecture', '屋顶三支柱', '浅蓝', '屋顶架构', null, 'light:blue', '#F4F8FC', '清晰', 'hierarchy', 6, 0, 1, 'universal', 'standard', 'Message House 架构', 'p/mh.png', '有预览图（云端已上传）', 'zero_photo');
    // 5-star KFS slide with same `layered_architecture` geometry (must NOT hijack unborrowed non-KFS page!)
    insP.run('CP_kfs_5star', dh, '2025护肤种草案.pdf', 15, '正文页', '正常', '策略规划', '种草与KFS', 'KFS种草营销组合策略', '层级', 'layered_architecture', '左K右FS双卡', '冰蓝', '双卡', 'K内容策略与FS投放策略', 'light:blue', '#F4F8FC', '精致', 'hierarchy', 6, 0, 5, 'universal', 'standard', '策略 架构 双卡', 'p/kfs.png', 'ok', 'zero_photo');
    // 4-star framework-neutral universal container
    insP.run('CP_clean_arch', dh, '2025护肤种草案.pdf', 16, '正文页', '正常', '策略规划', '产品卖点', '双维价值支撑体系', '层级', 'layered_architecture', '上下双层三栏容器', '冰蓝', '三栏卡片', null, 'light:blue', '#F4F8FC', '清爽', 'hierarchy', 6, 0, 4, 'universal', 'standard', '策略 架构 三栏 支撑', 'p/arch.png', 'ok', 'zero_photo');
    m2db.close();

    const m2PlanPath = path.join(tmp, 'm2_pages.json');
    fs.writeFileSync(m2PlanPath, JSON.stringify({
      deckScenario: 'seeding',
      structurePlan: { mode: 'backbone_plus_graft', backboneDeckHash: dh.slice(0, 12), preferBorrowedLayouts: true },
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '封面' },
        { pageId: 'P02', slideIndex: 2, pageType: 'section', title: '第一章' },
        { pageId: 'P28', slideIndex: 3, pageType: 'content', pageRole: '策略规划', title: '品牌核心 Message House', archetype: 'layered_architecture', borrowedFrom: { deckHash: dh.slice(0, 12), contentPageId: 'CP_mh_1star', borrowMode: 'frame_and_logic' } },
        { pageId: 'P29', slideIndex: 4, pageType: 'content', pageRole: '策略规划', title: '日夜双仓卖点转译架构', archetype: 'layered_architecture' },
        { pageId: 'P30', slideIndex: 5, pageType: 'ending', title: '致谢' },
      ],
    }, null, 2));

    const candPath = path.join(tmp, 'cand.json');
    await runProviderCli([
      'batch-search', '--db', m2DbPath, '--plan', m2PlanPath, '--anchor-deck', dh.slice(0, 12),
      '--lock-borrowed', '--no-previews', '--out', candPath, '--board', path.join(tmp, 'board.html'),
    ]);
    const candDoc = JSON.parse(fs.readFileSync(candPath, 'utf8'));
    const p28 = candDoc.pages.find((p) => p.pageId === 'P28');
    assert.equal(p28.borrowedLocked, true, '1-star readable Message House selected by M1 MUST stay locked');
    assert.equal(p28.candidates[0].slideId, 'CP_mh_1star');

    const p29 = candDoc.pages.find((p) => p.pageId === 'P29');
    assert.equal(p29.candidates[0].slideId, 'CP_clean_arch', 'Unborrowed non-KFS page MUST skip KFS slide and pick framework-neutral container');
    assert.ok(!p29.candidates.some((c) => c.slideId === 'CP_kfs_5star'), 'KFS framework slide must be filtered out from unborrowed non-KFS page');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-081 Source 2: Restored original inspect-ref (2x crops, top/mid/bottomHex, darkestInkHex, clean_backdrop), 3-panel 50% X-Ray Overlay, zero M1 structuralHint leak & BACKDROP_WHITEWASHED detection', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr081_s2_'));
  try {
    const refPath = path.join(tmp, 'ref_aura.png');
    // Soft ice-blue gradient canvas with a dark navy ink bar inside top_header
    fs.writeFileSync(refPath, makeColoredPng(640, 360, (x, y) => {
      if (x >= 80 && x <= 260 && y >= 30 && y <= 52) return [18, 36, 72]; // dark navy text ink
      const t = y / 360;
      return [Math.round(215 - 35 * t), Math.round(232 - 25 * t), 250];
    }));

    const inspectOut = path.join(tmp, 'inspect');
    const rep = inspectRefImage(refPath, inspectOut, {
      saveCrops: true,
      cleanBackdrop: true,
      eraseBoxes: [{ x: 150, y: 55, w: 380, h: 55 }],
    });
    assert.equal(rep.crops.length, 4, 'default 4 zones must be restored when --crops is omitted');
    const topCrop = rep.crops[0];
    assert.ok(fs.existsSync(topCrop.cropPng2x), '2x zoomed local crop PNG must be generated');
    const zoomDecoded = decodePng(fs.readFileSync(topCrop.cropPng2x));
    assert.equal(zoomDecoded.width, 1280 * 2);
    assert.equal(zoomDecoded.height, 200 * 2);
    assert.ok(topCrop.topHex && topCrop.midHex && topCrop.bottomHex && topCrop.darkestInkHex);
    assert.equal(topCrop.darkestInkHex, '#122448', '5th-percentile darkestInkHex must capture exact text ink color');
    assert.ok(Array.isArray(topCrop.dominantColors) && topCrop.dominantColors.length >= 1);
    assert.ok(topCrop.savedCropPath && fs.existsSync(topCrop.savedCropPath), '--save-crops must save 1x region PNG');
    assert.ok(rep.cleanBackdropPath && fs.existsSync(rep.cleanBackdropPath), '--clean-backdrop must output erased backdrop PNG');

    // 3-panel 50% X-Ray Overlay sheet + backdropWhitewashed fidelity check
    const whiteOutPath = path.join(tmp, 'white_out.png');
    fs.writeFileSync(whiteOutPath, makeColoredPng(640, 360, () => [255, 255, 255]));
    const ov3Path = path.join(tmp, 'overlay_3panel_P03.png');
    const ov3 = buildOverlay3PanelPng({ refPngPath: refPath, renderedPngPath: whiteOutPath, outPath: ov3Path });
    assert.ok(ov3 && fs.existsSync(ov3.outPath));
    assert.equal(ov3.width, 800 * 3 + 12 * 4);
    assert.ok(typeof ov3.fullSimilarityPct === 'number' && ov3.fullSimilarityPct < 95);

    const fid = evaluateStage3aVisualFidelity(refPath, whiteOutPath);
    assert.equal(fid.backdropWhitewashed, true, 'collapsing an ice-blue tinted slide to stark white must trigger backdropWhitewashed');

    // Stage 3A skeleton_brief.json must NOT contain M1 blind structuralHint when selectedTemplateId exists
    const skelJson = JSON.parse(buildSkeletonOnlyBrief({
      page: {
        pageId: 'P20',
        slideIndex: 20,
        pageType: 'content',
        topology: { nodeCount: 4, verticalLayers: 2, usesTable: true },
        onSlideNodes: ['盲猜1：A', '盲猜2：B', '盲猜3：C', '盲猜4：D'],
      },
      bp: {
        selectedTemplateId: 'CP_ninebot_p20',
        sourceFormat: 'pdf',
        refPngPath: refPath,
        photoDependency: 'zero_photo',
        refImageSlots: 0,
      },
      globalSpec: null,
      leadId: 'P20',
      layoutPath: 'YuanMouPPT/slides/P20/layout.json',
      lockPath: 'YuanMouPPT/slides/P20/layout.lock.json',
      layoutPreseeded: false,
      hasPrecompiledIr: false,
    }));
    assert.equal(skelJson.structuralHint, undefined, 'Stage 3A skeleton_brief must NOT leak M1 blind structuralHint onto template replicas');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-081 Source 3: Untruncated per-slot origText (>200 chars), creativeGuardrails forwarding & METHODOLOGY_ANCHOR_OVERWRITTEN check', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr081_s3_'));
  try {
    const ym = path.join(tmp, 'YuanMouPPT');
    const p35Dir = path.join(ym, 'slides', 'P35');
    fs.mkdirSync(p35Dir, { recursive: true });
    fs.writeFileSync(path.join(ym, 'brief.md'), [
      '# Brief',
      '## 竞标正面命题清单',
      '- KFS 种草组合投放策略',
      '## 内部创作红线与口径底线',
      '- 严禁使用医生白大褂形象与医院同款词',
    ].join('\n'), 'utf8');

    const longOrig = '商业笔记蒲公英搭建商业内容体系核心：第一层锚定25至40岁核心抗衰人群痛点做成分与分层护肤机制拆解，第二层通过高互动测评笔记测试点击率与搜后词转化效率，第三层沉淀高优爆文池持续追投放大长尾人群资产，实现品效协同增长闭环。';
    assert.ok(longOrig.length > 100);
    const full220Orig = `${longOrig}${longOrig}`;
    assert.ok(full220Orig.length > 200);

    fs.writeFileSync(path.join(p35Dir, 'reference_slots.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P35',
      sourceFormat: 'cp_png_replica',
      refTotalChars: full220Orig.length + 3,
      slots: [
        { slot: 'badge_k', origCharCount: 1, origText: 'K', rect: { x: 80, y: 200, w: 60, h: 60 }, fontSize: 40, bold: true },
        { slot: 'body_k', origCharCount: full220Orig.length, origText: full220Orig, rect: { x: 150, y: 200, w: 400, h: 240 }, fontSize: 13 },
      ],
    }, null, 2));

    fs.writeFileSync(path.join(p35Dir, 'layout.lock.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P35',
      allowedSlots: ['title', 'badge_k', 'body_k'],
      requiredSlots: ['title', 'badge_k', 'body_k'],
      optionalSlots: [],
      repeatSlots: [],
      tableSlots: [],
      imageSlots: [],
      slotBudgets: [
        { slot: 'title', maxCjkChars: 28, fontSizePt: 24 },
        { slot: 'badge_k', maxCjkChars: 4, fontSizePt: 40, boxPx: { x: 80, y: 200, w: 60, h: 60 } },
        { slot: 'body_k', maxCjkChars: 300, fontSizePt: 13, boxPx: { x: 150, y: 200, w: 400, h: 240 } },
      ],
    }, null, 2));

    const planPath = path.join(ym, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      pages: [
        {
          pageId: 'P35',
          slideIndex: 1,
          section: '03 整合投放执行',
          pageType: 'content',
          pageRole: '策略规划',
          title: '小红书 KFS 科学种草组合模型',
          coreMessage: '以 K 内容破冰联动 FS 确定性流量抢占抗衰赛道',
          hardEntities: ['KFS'],
          topology: { nodeCount: 2, weightMode: 'balanced', verticalLayers: 1, usesTable: false },
        },
      ],
    }, null, 2));

    const batchRes = runPlanCopyBatches({ planPath, batchSize: 3 });
    assert.equal(batchRes.batchCount, 1);
    const batch01 = JSON.parse(fs.readFileSync(batchRes.batches[0].batchPath, 'utf8'));
    assert.deepEqual(batch01.creativeGuardrails, ['严禁使用医生白大褂形象与医院同款词']);
    assert.equal(batch01.slides[0].referenceSlots.body_k.origText.length, full220Orig.length, '200+ char origText must NOT be truncated at 140 chars');

    // Overwriting "K" badge with "M" on a KFS slide must trigger METHODOLOGY_ANCHOR_OVERWRITTEN
    fs.writeFileSync(path.join(p35Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P35',
      slots: {
        title: '星曜双仓精华 KFS 全链路种草打法：好内容乘确定性流量',
        badge_k: 'M',
        body_k: '依托蒲公英筛选成分党与护肤测评达人产出日夜双仓实测笔记，夯实种子口碑转化底座。',
      },
    }, null, 2));
    const copyVal = runValidateCopy({ planPath, slidesDir: path.join(ym, 'slides') });
    assert.ok(copyVal.warnings.some((w) => w.includes('METHODOLOGY_ANCHOR_OVERWRITTEN')), 'overwriting K badge with M on a KFS slide must emit METHODOLOGY_ANCHOR_OVERWRITTEN');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-081 Reconnected v1.0.0 Hard Gates: G09 single-shape rich-text lock, fake typed bullets, space-padding alignment, >=20pt headline orphan wrap, em-dash/bullet-chain slop & G01-G03 OPC/XML verifier', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr081_gates_'));
  try {
    const deckPath = path.join(tmp, 'deck.json');
    const contract = {
      schemaVersion: '2.3',
      brandLabel: 'LUMISTAR',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F4F8FC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#1D4E9E' },
    };
    fs.writeFileSync(deckPath, JSON.stringify(contract, null, 2));

    // 1) G09_CAPSULE_SINGLE_SP blocked right at Stage 3A `lock-layout` when floating 1 textbox over a filled pill/circle shape
    const badG09Layout = path.join(tmp, 'bad_g09.json');
    fs.writeFileSync(badG09Layout, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P10',
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        { id: 'pill_bg', type: 'shape', preset: 'roundRect', radius: 16, fill: '#1D4E9E', rect: { x: 100, y: 160, w: 260, h: 80 } },
        { id: 'pill_txt', type: 'textbox', slot: 'pill_label', rect: { x: 112, y: 174, w: 236, h: 52 }, paragraphs: [{ align: 'center', runs: [{ text: '', fontSize: 18, bold: true, color: '#FFFFFF' }] }] },
      ],
    }, null, 2));
    const g09Lock = await runLockLayout({ contractPath: deckPath, layoutPath: badG09Layout, pageId: 'P10' });
    assert.equal(g09Lock.ok, false);
    assert.equal(g09Lock.errorCode, 'G09_CAPSULE_SINGLE_SP');

    // Legitimate multi-slot background card containing >=2 child slots passes cleanly without false positive!
    const okMultiCardLayout = path.join(tmp, 'ok_card.json');
    fs.writeFileSync(okMultiCardLayout, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P11',
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        { id: 'card_panel', type: 'shape', preset: 'roundRect', radius: 12, fill: '#F4F8FC', rect: { x: 80, y: 140, w: 360, h: 360 } },
        { id: 'card_h', type: 'textbox', slot: 'h1', rect: { x: 104, y: 164, w: 312, h: 44 }, paragraphs: [{ runs: [{ text: '', fontSize: 20, bold: true, color: '#0F172A' }] }] },
        { id: 'card_b', type: 'textbox', slot: 'b1', rect: { x: 104, y: 224, w: 312, h: 220 }, paragraphs: [{ runs: [{ text: '', fontSize: 14, color: '#334155' }] }] },
      ],
    }, null, 2));
    const multiCardLock = await runLockLayout({ contractPath: deckPath, layoutPath: okMultiCardLayout, pageId: 'P11' });
    assert.equal(multiCardLock.ok, true, 'multi-slot parent card panel must NOT false-trigger G09');

    // 2) Fake typed bullets (`• `), space-padding alignment (`      `), >=20pt headline orphan wrap (`G06`), and `——...——` / `A • B • C` slop
    const resolvedViolations = resolveDeckToSceneGraph({
      contract,
      slides: [{
        id: 'P12',
        slideIndex: 1,
        pageType: 'content',
        phase: 'phase2',
        autoFix: false,
        nodes: [
          {
            id: 'headline_orphan',
            type: 'textbox',
            rect: { x: 64, y: 52, w: 280, h: 96 },
            paragraphs: [{ runs: [{ text: '抗衰精华赛道破局之', fontSize: 24, bold: true, color: '#0F172A' }] }],
          },
          {
            id: 'fake_bul',
            type: 'textbox',
            rect: { x: 64, y: 180, w: 520, h: 120 },
            paragraphs: [
              { runs: [{ text: '• 手敲假圆点没有悬挂缩进', fontSize: 14, color: '#0F172A' }] },
              { runs: [{ text: '左标签        右数值靠空格对齐', fontSize: 14, color: '#0F172A' }] },
              { runs: [{ text: '种草 —— 拔草 —— 复购双破折号滥用', fontSize: 14, color: '#0F172A' }] },
            ],
          },
        ],
      }],
    });
    const hc = runV21HealthChecksSync({ resolvedDeck: resolvedViolations });
    assert.equal(hc.ok, false);
    const h01Issues = hc.checks.find((c) => c.check === 'H01_SPATIAL_FIT').issues.join('\n');
    const h03Issues = hc.checks.find((c) => c.check === 'H03_CONTENT_TRUTH').issues.join('\n');
    assert.ok(h01Issues.includes('G06_HEADLINE_ORPHAN_WRAP'), 'must hard-fail >=20pt headline single-char orphan wrap');
    assert.ok(h01Issues.includes('SPACE_PADDING_ALIGNMENT'), 'must hard-fail 6+ space layout padding');
    assert.ok(h03Issues.includes('FAKE_TYPED_BULLET'), 'must hard-fail literal typed bullet prefix without native bullet');
    assert.ok(h03Issues.includes('AI-slop cliché'), 'must catch double em-dash AI-slop pattern');

    // 3) Package-level `runOpcAndXmlIntegrityGates` catches broken internal `.rels` targets
    const badZip = await writeZip([
      { name: '[Content_Types].xml', data: utf8Encode('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
      { name: '_rels/.rels', data: utf8Encode('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="t" Target="ppt/presentation.xml"/></Relationships>') },
      { name: 'ppt/presentation.xml', data: utf8Encode('<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>') },
      { name: 'ppt/_rels/presentation.xml.rels', data: utf8Encode('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="slide" Target="slides/slide99.xml"/></Relationships>') },
    ]);
    const opcRes = await runOpcAndXmlIntegrityGates(badZip);
    assert.equal(opcRes.ok, false);
    assert.ok(opcRes.g01.some((e) => e.includes('slide99.xml')), 'G01 must catch broken internal .rels target');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
