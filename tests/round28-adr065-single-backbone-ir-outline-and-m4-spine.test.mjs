import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  searchReferenceDecksPureText,
  getReferenceDeckOutlinePureText,
} from '../packages/pptx-cli/src/shared/strategy-deck-search.mjs';
import { runValidatePlan, buildHumanOutlineMarkdown } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runPlanCopyBatches } from '../packages/pptx-cli/src/m4-copy/index.mjs';

function createSyntheticStrategyDb(dbPath, decks) {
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
      diagram_labels TEXT,
      page_status TEXT DEFAULT 'active'
    );
  `);
  const ins = db.prepare(`
    INSERT INTO pages (
      content_page_id, full_sha256, file_name, physical_page, page_type,
      business_purpose, business_topic, raw_title, logic, archetype,
      raw_layout, text_slots, image_slots, stage_count, diagram_family, diagram_labels
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  let seq = 1;
  for (const d of decks) {
    for (let i = 1; i <= d.pages.length; i++) {
      const p = d.pages[i - 1];
      ins.run(
        p.id || `CP_${d.hash.slice(0, 6)}_${String(seq++).padStart(4, '0')}`,
        d.hash,
        d.fileName,
        i,
        p.pageType || '正文页',
        p.purpose || '策略规划',
        p.topic || '种草与KFS',
        p.title || `第${i}页内容`,
        p.logic || '并列；递进逻辑说明文字',
        p.archetype || 'process_pipeline',
        p.rawLayout || '三栏横向卡片布局加顶部标题和底部注释条描述信息',
        p.textSlots ?? 5,
        p.imageSlots ?? 1,
        p.stageCount ?? 3,
        p.diagramFamily || 'flow',
        p.diagramLabels || '步骤一|步骤二|步骤三',
      );
    }
  }
  db.close();
}

function mkSlide(slideIndex, overrides = {}) {
  return {
    pageId: `P${String(slideIndex).padStart(2, '0')}`,
    slideIndex,
    section: overrides.section || '01 市场与竞品洞察',
    pageType: overrides.pageType || 'content',
    pageRole: overrides.pageRole || '洞察诊断',
    archetype: overrides.archetype || 'matrix_grid',
    diagramFamily: overrides.diagramFamily ?? 'matrix',
    logicType: overrides.logicType || 'parallel',
    title: overrides.title || `第${slideIndex}页核心议题`,
    coreMessage: overrides.coreMessage || '围绕核心命题给出明确判断。',
    hardEntities: overrides.hardEntities || ['900万元'],
    onSlideNodes: overrides.onSlideNodes || ['要点一：核心洞察', '要点二：落地动作'],
    topology: overrides.topology || { nodeCount: 2, weightMode: 'equal', verticalLayers: 2, usesTable: false },
    imageSlotsNeeded: overrides.imageSlotsNeeded ?? 0,
    ...overrides,
  };
}

test('ADR-065: universal IR calibration strips bracket tags, applies BM25 saturation, fixes DECK_KIND (protects 沟通案) & emits chapterCount/chaptersPreview', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr065_ir_'));
  try {
    const dbPath = path.join(tmp, 'ir.db');
    const makeMatureBeauty = () => {
      const pages = [
        { pageType: '封面', title: '2024 兰芝抗老眼霜小红书推广方案' },
        { pageType: '章节页', title: 'PART 01 竞品洞察与赛道机会' },
        ...Array.from({ length: 12 }, (_, i) => ({ title: `抗老护肤精华竞品分析 ${i + 1}`, topic: '种草与KFS；竞品对标' })),
        { pageType: '章节页', title: 'PART 02 品牌核心策略与产品定位' },
        ...Array.from({ length: 12 }, (_, i) => ({ title: `护肤抗老核心卖点与小红书种草策略 ${i + 1}`, topic: '种草与KFS；产品卖点与GTM' })),
        { pageType: '章节页', title: 'PART 03 全年波次达人投放规划' },
        ...Array.from({ length: 12 }, (_, i) => ({ title: `小红书KFS与抗老精华达人投放 ${i + 1}`, topic: '种草与KFS；达人KOL/KOC' })),
        { pageType: '章节页', title: 'PART 04 预算测算与执行保障' },
        { title: '年度投放预算与KPI测算' },
      ];
      return pages;
    };
    const decks = [
      { hash: 'aaaa1111aaaa1111aaaa1111aaaa1111', fileName: '2024兰芝视黄醇眼霜种草方案.pdf', pages: makeMatureBeauty() },
      {
        hash: 'bbbb2222bbbb2222bbbb2222bbbb2222',
        fileName: '2019角鲨烷安瓶精华油直播脚本方案【护肤美妆】【电商】.pptx',
        pages: [
          { title: '护肤精华油直播脚本开场' },
          ...Array.from({ length: 24 }, (_, i) => ({ title: `直播话术第${i + 1}段`, topic: '电商直播' })),
        ],
      },
      {
        hash: 'cccc3333cccc3333cccc3333cccc3333',
        fileName: '中医药老字号健康养生整合营销方案.pdf',
        pages: [
          { title: '品牌背景：顺口提及一次抗老护肤趋势', topic: '品牌定位与主张' },
          ...Array.from({ length: 79 }, (_, i) => ({ title: `中医养生健康传播页 ${i + 1}`, topic: '品牌定位与主张' })),
        ],
      },
      {
        hash: 'dddd4444dddd4444dddd4444dddd4444',
        fileName: '2025小红书营销IP通案-品牌好势发生.pdf',
        pages: Array.from({ length: 25 }, (_, i) => ({ title: `小红书护肤种草IP资源 ${i + 1}`, topic: '种草与KFS' })),
      },
      {
        hash: 'eeee5555eeee5555eeee5555eeee5555',
        fileName: '海尔空调社会化媒体运营传播策略沟通案.pdf',
        pages: Array.from({ length: 12 }, (_, i) => ({ title: `海尔小红书社媒沟通策略 ${i + 1}`, topic: '种草与KFS' })),
      },
      {
        hash: 'ffff6666ffff6666ffff6666ffff6666',
        fileName: '2022护肤品牌刷酸精华社交传播brief.pdf',
        pages: Array.from({ length: 12 }, (_, i) => ({ title: `护肤精华种草brief要求 ${i + 1}`, topic: '种草与KFS' })),
      },
      {
        hash: '77778888777788887777888877778888',
        fileName: '2025京东618招商合作方案.pdf',
        pages: Array.from({ length: 12 }, (_, i) => ({ title: `618招商合作资源 ${i + 1}`, topic: '公司与资质' })),
      },
    ];
    createSyntheticStrategyDb(dbPath, decks);

    const res = await searchReferenceDecksPureText(dbPath, {
      scenario: 'seeding',
      query: '护肤 抗老 精华 小红书 种草 推广',
      limit: 10,
    });
    assert.equal(res.ok, true);
    assert.equal(res.decks[0].shortHash, 'aaaa1111aaaa', `mature skincare proposal must rank #1, got: ${res.decks.map((d) => `${d.fileName}(${d.deckKind}:${d.matchScore})`).join(' | ')}`);
    assert.ok(res.decks[0].chapterCount >= 4, `must report chapterCount >= 4, got ${res.decks[0].chapterCount}`);
    assert.ok(Array.isArray(res.decks[0].chaptersPreview) && res.decks[0].chaptersPreview.length >= 4, 'must emit chaptersPreview');

    const byHash = new Map(res.decks.map((d) => [d.shortHash, d]));
    assert.equal(byHash.get('dddd4444dddd')?.deckKind, 'guide', '营销IP通案 must classify as guide');
    assert.equal(byHash.get('eeee5555eeee')?.deckKind, 'proposal', '策略沟通案 must NOT be misclassified as guide');
    assert.equal(byHash.get('ffff6666ffff')?.deckKind, 'brief', 'brief file must classify as brief');
    assert.equal(byHash.get('bbbb2222bbbb')?.deckKind, 'guide', '直播脚本 must classify as guide');

    // Corporate scenario must NOT penalize 招商合作 (profile)
    const corpRes = await searchReferenceDecksPureText(dbPath, {
      scenario: 'corporate',
      query: '招商合作 618 资源',
      limit: 5,
    });
    const zs = corpRes.decks.find((d) => d.shortHash === '777788887777');
    assert.equal(zs?.deckKind, 'profile');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-065: ref-deck-outline 4-tier lossless compression keeps <=110p untruncated, <=14KB, preserves small-deck pages[] & supports --pages slicing', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr065_outline_'));
  try {
    const dbPath = path.join(tmp, 'outline.db');
    const mkDeckPages = (n) => Array.from({ length: n }, (_, i) => ({
      pageType: i === 0 ? '封面' : (i % 20 === 1 ? '章节页' : '正文页'),
      title: i % 20 === 1 ? `PART 0${Math.floor(i / 20) + 1} 核心战略模块` : `核心策略推导与执行落地拆解细项说明第${i + 1}页内容`,
      archetype: 'process_pipeline',
      stageCount: 3,
      textSlots: 5,
      imageSlots: 1,
      diagramFamily: 'flow',
    }));
    createSyntheticStrategyDb(dbPath, [
      { hash: '1111aaaa1111aaaa1111aaaa1111aaaa', fileName: '小案8页.pptx', pages: mkDeckPages(8) },
      { hash: '2222bbbb2222bbbb2222bbbb2222bbbb', fileName: '中案60页.pdf', pages: mkDeckPages(60) },
      { hash: '3333cccc3333cccc3333cccc3333cccc', fileName: '大案105页.pdf', pages: mkDeckPages(105) },
      { hash: '4444dddd4444dddd4444dddd4444dddd', fileName: '超大案175页.pdf', pages: mkDeckPages(175) },
    ]);

    // Tier 0: 8p small real-title deck retains pure-business pages[] with ZERO visual rawLayout noise (ADR-080)
    const r8 = await getReferenceDeckOutlinePureText(dbPath, '1111aaaa1111', { compact: true });
    assert.equal(r8.pages.length, 8);
    assert.ok(r8.pages[0].rawTitle, 'Tier 0 small deck must retain rawTitle');
    assert.equal(r8.pages[0].rawLayout, undefined, 'M1 pure-business outline must exclude visual rawLayout noise');
    assert.ok(!r8.pagesOmitted && !r8.compactTruncated);

    // Tier 1: 60p deck drops pages[] with pagesOmitted=true, ZERO compactTruncated, all 60 outlineLines intact, <=14KB
    const r60 = await getReferenceDeckOutlinePureText(dbPath, '2222bbbb2222', { compact: true });
    assert.equal(r60.outlineLines.length, 60);
    assert.equal(r60.pagesOmitted, true);
    assert.ok(!r60.compactTruncated, '60p deck must NOT raise false compactTruncated');
    assert.ok(Buffer.byteLength(JSON.stringify(r60, null, 2), 'utf8') <= 14 * 1024);

    // Tier 2: 105p mature deck stays 100% untruncated under <=14KB while keeping pure business titles (zero visual archetype noise)
    const r105 = await getReferenceDeckOutlinePureText(dbPath, '3333cccc3333', { compact: true });
    assert.equal(r105.outlineLines.length, 105, `105p deck should keep all 105 outlineLines, got ${r105.outlineLines.length}`);
    assert.ok(!r105.compactTruncated, '105p deck must NOT truncate under Tier 2');
    assert.ok(r105.outlineLines[2].includes('核心策略推导') && !r105.outlineLines[2].includes('process_pipeline'), 'Tier 2 must preserve pure business title without visual archetype tags');
    assert.ok(Buffer.byteLength(JSON.stringify(r105, null, 2), 'utf8') <= 14 * 1024);

    // Tier 3: 175p mega deck truncates cleanly with pagesHint, and --pages 41-55 returns full-deck chapters + sliced pages[]
    const r175 = await getReferenceDeckOutlinePureText(dbPath, '4444dddd4444', { compact: true });
    assert.equal(r175.compactTruncated, true);
    assert.ok(String(r175.pagesHint || '').includes('--pages'));
    assert.ok(Buffer.byteLength(JSON.stringify(r175, null, 2), 'utf8') <= 14 * 1024);

    const rSlice = await getReferenceDeckOutlinePureText(dbPath, '4444dddd4444', { compact: true, pageRange: '41-55' });
    assert.equal(rSlice.slideCount, 175, 'slideCount remains total deck pages');
    assert.ok(rSlice.chapters.length >= 8, 'full-deck chapters[] preserved during --pages slice');
    assert.equal(rSlice.outlineLines.length, 15);
    assert.equal(rSlice.pageRange.start, 41);
    assert.equal(rSlice.pageRange.end, 55);
    assert.equal(rSlice.pages.length, 15, '15-page slice keeps full pages[] metadata');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-065: validate-plan blocks 6-deck Franken backbone_plus_graft (BACKBONE_FRAGMENTED), warns on missing deckHash / page drift / constraint chapter, allows clean backbone & chapter_stitch', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr065_val_'));
  try {
    const borrowedDecks = [
      { deckHash: 'aaaa1111aaaa1111', fileName: '2021兰芝致美视黄醇眼霜种草方案.pdf', usage: '主干母体' },
      { deckHash: 'bbbb2222bbbb2222', fileName: '2023太平鸟小红书案.pdf', usage: '局部页段微嫁接' },
      { deckHash: 'cccc3333cccc3333', fileName: '2021相宜本草双十二.pdf', usage: '淘汰对照' },
      { deckHash: 'dddd4444dddd4444', fileName: '2024奥伊澜案.pdf', usage: '淘汰对照' },
    ];
    const basePages = Array.from({ length: 8 }, (_, i) => mkSlide(i + 1));

    // 1) Franken 6-chapter / 6-deck plan pretending to be backbone_plus_graft -> HARD ERROR BACKBONE_FRAGMENTED + CHAPTER_CONSTRAINT_PROMOTED
    const frankenPath = path.join(tmp, 'franken.json');
    fs.writeFileSync(frankenPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      borrowedDecks,
      structurePlan: {
        mode: 'backbone_plus_graft',
        backboneDeckHash: 'aaaa1111aaaa1111',
        chapters: [
          { section: '01 洞察诊断', sourceDeckHash: 'aaaa1111aaaa1111', sourceChapter: 'P03-P12', adaptation: 'a' },
          { section: '02 总领策略与合规护城河', sourceDeckHash: 'bbbb2222bbbb2222', sourceChapter: 'P10-P18', adaptation: 'b' },
          { section: '03 人群与内容', sourceDeckHash: 'cccc3333cccc3333', sourceChapter: 'P15-P24', adaptation: 'c' },
          { section: '04 舆情与前置保障', sourceDeckHash: 'dddd4444dddd4444', sourceChapter: 'P30-P35', adaptation: 'd' },
        ],
      },
      briefDeliverables: [{ requirement: '核心方案', mappedPageIds: ['P01'] }],
      pages: basePages.map((p, idx) => idx === 0
        ? { ...p, borrowedFrom: { contentPageId: 'CP_no_hash', borrowMode: 'frame_and_logic' } }
        : p),
    }, null, 2));
    const rFranken = runValidatePlan({ planPath: frankenPath, outlineOutPath: path.join(tmp, 'franken.md') });
    assert.equal(rFranken.ok, false);
    assert.ok(rFranken.errors.some((e) => e.includes('BACKBONE_FRAGMENTED')), `expected BACKBONE_FRAGMENTED, got: ${rFranken.errors.join('; ')}`);
    assert.ok(rFranken.warnings.some((w) => w.includes('CHAPTER_CONSTRAINT_PROMOTED')), 'must warn on 合规护城河/前置保障 chapter');
    assert.ok(rFranken.warnings.some((w) => w.includes('BORROWED_FROM_MISSING_DECK_HASH')), 'must warn on missing deckHash');

    // 2) Clean single-backbone plan (3/4 chapters from backbone, 1 grafted chapter) -> PASS + backbone rendered in outline
    const cleanPlan = {
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      borrowedDecks,
      structurePlan: {
        mode: 'backbone_plus_graft',
        backboneDeckHash: 'aaaa1111aaaa1111',
        chapters: [
          { section: '01 竞品与赛道洞察', sourceDeckHash: 'aaaa1111aaaa1111', sourceChapter: 'Part 1', adaptation: '保留完整竞品诊断' },
          { section: '02 总领策略与产品立品', sourceDeckHash: 'aaaa1111aaaa1111', sourceChapter: 'Part 2', adaptation: '内嵌Nickname与去医疗化合规页' },
          { section: '03 全年分波次种草战役', sourceDeckHash: 'aaaa1111aaaa1111', sourceChapter: 'Phase 1-3', adaptation: '适配3-12月五波次' },
          { section: '04 预算测算与口碑护航', sourceDeckHash: 'bbbb2222bbbb2222', sourceChapter: 'P44-P52', adaptation: '嫁接SEO清屏与预算模型' },
        ],
      },
      briefDeliverables: [{ requirement: '核心方案', mappedPageIds: ['P01'] }],
      pages: basePages.map((p, idx) => ({
        ...p,
        borrowedFrom: { deckHash: idx < 2 ? 'aaaa1111aaaa' : 'bbbb2222bbbb', contentPageId: `CP_${idx + 1}`, borrowMode: 'frame_and_logic' },
      })),
    };
    const cleanPath = path.join(tmp, 'clean.json');
    fs.writeFileSync(cleanPath, JSON.stringify(cleanPlan, null, 2));
    const rClean = runValidatePlan({ planPath: cleanPath, outlineOutPath: path.join(tmp, 'clean.md') });
    assert.equal(rClean.ok, true, `clean single-backbone plan must pass; errors: ${rClean.errors.join('; ')}`);
    assert.ok(!rClean.warnings.some((w) => w.includes('BACKBONE_PAGE_DRIFT')), 'ADR-080 abolished artificial BACKBONE_PAGE_DRIFT ratio warnings');
    const md = buildHumanOutlineMarkdown(cleanPlan);
    assert.ok(md.includes('主干母体：2021兰芝致美视黄醇眼霜种草方案'), 'outline header must display backbone deck name');

    // 3) Explicit chapter_stitch (public trial / cross-domain fallback) -> PASS without BACKBONE_FRAGMENTED
    const stitchPath = path.join(tmp, 'stitch.json');
    fs.writeFileSync(stitchPath, JSON.stringify({
      ...cleanPlan,
      structurePlan: {
        mode: 'chapter_stitch',
        chapters: [
          { section: '01 洞察', sourceDeckHash: 'aaaa1111aaaa1111', sourceChapter: 'P03-P08', adaptation: 'a' },
          { section: '02 策略', sourceDeckHash: 'bbbb2222bbbb2222', sourceChapter: 'P09-P14', adaptation: 'b' },
          { section: '03 预算', sourceDeckHash: 'cccc3333cccc3333', sourceChapter: 'P15-P18', adaptation: 'c' },
        ],
      },
      pages: basePages,
    }, null, 2));
    const rStitch = runValidatePlan({ planPath: stitchPath, outlineOutPath: path.join(tmp, 'stitch.md') });
    assert.equal(rStitch.ok, true, `explicit chapter_stitch must pass; errors: ${rStitch.errors.join('; ')}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-065: M4 plan-copy-batches injects chapterSpine & section-prefixed deckOutline, and cli/deck.mjs remains <150 lines', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr065_m4_'));
  try {
    const planPath = path.join(tmp, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      structurePlan: {
        mode: 'backbone_plus_graft',
        backboneDeckHash: 'aaaa1111aaaa1111',
        narrativeArc: ['诊断破题', '总领立品', '波次收口'],
        chapters: [
          { section: '01 市场与竞品洞察', sourceDeckHash: 'aaaa1111aaaa1111', sourceChapter: 'Part 1', adaptation: '拆解核心竞品' },
          { section: '02 总领策略与立品', sourceDeckHash: 'aaaa1111aaaa1111', sourceChapter: 'Part 2', adaptation: 'Big Idea与双曜瓶' },
        ],
      },
      pages: [
        mkSlide(1, { section: '01 市场与竞品洞察', title: '行业洞察' }),
        mkSlide(2, { section: '02 总领策略与立品', title: '总领策略总图' }),
      ],
    }, null, 2));
    const outDir = path.join(tmp, 'copy_batches');
    const res = runPlanCopyBatches({ planPath, outDir, batchSize: 3 });
    assert.equal(res.ok, true);
    const b1 = JSON.parse(fs.readFileSync(res.batches[0].batchPath, 'utf8'));
    assert.ok(Array.isArray(b1.chapterSpine) && b1.chapterSpine.length === 2, 'batch must include chapterSpine');
    assert.ok(b1.chapterSpine[0].includes('01 市场与竞品洞察'));
    assert.ok(b1.deckOutline[0].includes('01 市场与竞品洞察'), 'deckOutline must include section prefix');
    assert.ok(b1.deckOutline[1].includes('02 总领策略与立品'));

    const deckCliPath = path.resolve(import.meta.dirname, '../packages/pptx-cli/src/cli/deck.mjs');
    const lineCount = fs.readFileSync(deckCliPath, 'utf8').trim().split('\n').length;
    assert.ok(lineCount < 150, `cli/deck.mjs must stay < 150 lines, got ${lineCount}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
