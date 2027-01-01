import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runPlanCopyBatches, runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import { extractPptxSlideToLayoutIr } from '../packages/pptx-core/src/surgery/extract-layout.mjs';
import { writeZip } from '../packages/pptx-core/src/zip/zip.mjs';
import { utf8Encode } from '../packages/pptx-core/src/util/bytes.mjs';

function mkSlide(slideIndex, overrides = {}) {
  return {
    pageId: `P${String(slideIndex).padStart(2, '0')}`,
    slideIndex,
    section: overrides.section || '01 行业趋势与平台洞察',
    pageType: overrides.pageType || 'content',
    pageRole: overrides.pageRole || '洞察诊断',
    archetype: overrides.archetype || 'matrix_grid',
    diagramFamily: overrides.diagramFamily ?? 'matrix',
    logicType: overrides.logicType || 'parallel',
    title: overrides.title || `小红书平台心智与搜索趋势 ${slideIndex}`,
    coreMessage: overrides.coreMessage || '小红书具备强评测与搜索决策心智。',
    hardEntities: overrides.hardEntities || [],
    onSlideNodes: overrides.onSlideNodes || ['要点一：平台心智优势', '要点二：用户搜索习惯'],
    topology: overrides.topology || { nodeCount: 2, weightMode: 'equal', verticalLayers: 2, usesTable: false },
    imageSlotsNeeded: overrides.imageSlotsNeeded ?? 0,
    ...overrides,
  };
}

function mkBasePlan(pages, overrides = {}) {
  const curYear = new Date().getFullYear();
  return {
    schemaVersion: '2.3',
    projectName: 'ADR-066 direct_reuse test',
    copyPolicy: overrides.copyPolicy || 'distill',
    deckScenario: overrides.deckScenario || 'seeding',
    borrowedDecks: overrides.borrowedDecks || [
      { deckHash: 'aaaa1111aaaa1111', fileName: `${curYear}标杆品牌小红书全案.pdf`, usage: '主干母体' },
      { deckHash: 'bbbb2222bbbb2222', fileName: `${curYear - 1}美妆种草指南.pdf`, usage: '局部页段微嫁接' },
      { deckHash: 'cccc3333cccc3333', fileName: '2021相宜本草双十二种草方案_20250730075107.pdf', usage: '淘汰对照' },
    ],
    structurePlan: overrides.structurePlan || {
      mode: 'backbone_plus_graft',
      backboneDeckHash: 'aaaa1111aaaa1111',
      chapters: [
        { section: '01 行业趋势与平台洞察', sourceDeckHash: 'aaaa1111aaaa1111', sourceChapter: 'P03-P08', adaptation: '保留通用行业与平台洞察' },
        { section: '02 策略与执行闭环', sourceDeckHash: 'aaaa1111aaaa1111', sourceChapter: 'P09-P20', adaptation: '替换为本案客户事实' },
      ],
    },
    briefDeliverables: overrides.briefDeliverables || [{ requirement: '核心方案', mappedPageIds: [pages[0]?.pageId || 'P01'] }],
    pages,
    ...overrides,
  };
}

test('ADR-066 M1: direct_reuse allows clean industry/platform slides and enforces provenance, content-only, client-specific blocklist, share cap & stale source year warning', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr066_m1_'));
  try {
    // 1) Valid 10-content-slide deck with 3 direct_reuse platform/industry slides (30%) -> PASS, zero direct_reuse errors
    const validPages = Array.from({ length: 10 }, (_, i) => (
      i < 3
        ? mkSlide(i + 1, {
            title: `小红书平台生态与搜索心智观察 ${i + 1}`,
            borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: `CP_plat_${i + 1}`, borrowMode: 'direct_reuse' },
          })
        : mkSlide(i + 1, { section: '02 策略与执行闭环', title: `星曜专属方案模块 ${i + 1}` })
    ));
    const pValid = path.join(tmp, 'valid.json');
    fs.writeFileSync(pValid, JSON.stringify(mkBasePlan(validPages), null, 2));
    const rValid = runValidatePlan({ planPath: pValid, outlineOutPath: path.join(tmp, 'valid.md') });
    assert.equal(rValid.ok, true, `valid direct_reuse plan must pass; errors=${rValid.errors.join('; ')}`);
    assert.ok(!rValid.warnings.some((w) => w.includes('DIRECT_REUSE_')), `unexpected warning: ${rValid.warnings.join('; ')}`);

    // 2) Missing provenance, non-content (cover), client-specific (竞品分析 / 预算分配), stale 2021 source (even with _20250730 timestamp!), and >40% share cap
    const badPages = [
      mkSlide(1, {
        pageType: 'cover',
        title: '封面',
        borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_cov', borrowMode: 'direct_reuse' },
      }),
      mkSlide(2, {
        title: '行业宏观趋势总览',
        borrowedFrom: { contentPageId: 'CP_no_hash', borrowMode: 'direct_reuse' },
      }),
      mkSlide(3, {
        title: '核心竞品分析与价格对比',
        borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_comp', borrowMode: 'direct_reuse' },
      }),
      mkSlide(4, {
        title: '年度预算分配与投放明细',
        borrowedFrom: { deckHash: 'cccc3333cccc', contentPageId: 'CP_stale', borrowMode: 'direct_reuse' },
      }),
      mkSlide(5, {
        title: '小红书通用算法机制',
        borrowedFrom: { deckHash: 'cccc3333cccc', contentPageId: 'CP_old', borrowMode: 'direct_reuse' },
      }),
      mkSlide(6, {
        title: '星曜专属执行页面',
      }),
    ];
    const pBad = path.join(tmp, 'bad.json');
    fs.writeFileSync(pBad, JSON.stringify(mkBasePlan(badPages), null, 2));
    const rBad = runValidatePlan({ planPath: pBad, outlineOutPath: path.join(tmp, 'bad.md') });
    assert.equal(rBad.ok, false);
    assert.ok(rBad.errors.some((e) => e.includes('DIRECT_REUSE_NON_CONTENT_FORBIDDEN')));
    assert.ok(rBad.errors.some((e) => e.includes('DIRECT_REUSE_MISSING_PROVENANCE')));
    assert.ok(rBad.errors.some((e) => e.includes('DIRECT_REUSE_CLIENT_SPECIFIC_FORBIDDEN') && e.includes('P03')));
    assert.ok(rBad.errors.some((e) => e.includes('DIRECT_REUSE_CLIENT_SPECIFIC_FORBIDDEN') && e.includes('P04')));
    assert.ok(rBad.errors.some((e) => e.includes('DIRECT_REUSE_SHARE_EXCEEDED')), '4/5 content slides (80%) must trigger DIRECT_REUSE_SHARE_EXCEEDED');
    assert.ok(
      rBad.warnings.some((w) => w.includes('DIRECT_REUSE_STALE_SOURCE_YEAR') && w.includes('2021')),
      `expected 2021 stale year warning (ignoring _20250730 suffix), got: ${rBad.warnings.join('; ')}`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-066 M2: batch-search auto-pins healthy direct_reuse slide to Slot #1 without --prefer-borrowed and still blocks severe-defect slides', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr066_m2_'));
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
        business_purpose TEXT,
        business_topic TEXT,
        raw_title TEXT,
        archetype TEXT,
        diagram_family TEXT,
        raw_layout TEXT,
        tone_chrome TEXT,
        visual_traits TEXT,
        aesthetic_tier INTEGER,
        stars REAL,
        image_slots INTEGER,
        text_slots INTEGER,
        transferability INTEGER,
        page_status TEXT DEFAULT 'active'
      );
    `);
    const ins = db.prepare(`
      INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    // Healthy off-hue/dark slide marked direct_reuse
    ins.run('CP_REUSE_OK', 'aaaa1111aaaa1111', '2025平台洞察.pdf', 4, '正文页', '洞察诊断', '种草与KFS', '小红书平台心智', 'matrix_grid', 'matrix', '双栏图表', '深蓝暗底', '暗底科技', 4, 4, 0, 6, 4, 'active');
    // Severe-defect / 1-star slide marked direct_reuse -> MUST be blocked
    ins.run('CP_REUSE_BAD', 'aaaa1111aaaa1111', '2025平台洞察.pdf', 5, '正文页', '洞察诊断', '种草与KFS', '坏图页', 'matrix_grid', 'matrix', '双栏图表', '白底极简', '黑块破图', 1, 1, 0, 6, 1, 'active');
    // Normal light slide
    ins.run('CP_NORM_1', 'bbbb2222bbbb2222', '2025美妆案.pdf', 2, '正文页', '洞察诊断', '种草与KFS', '普通白底页', 'matrix_grid', 'matrix', '白底卡片', '白底极简', '白底', 4, 4, 0, 6, 4, 'active');
    db.close();

    const planPath = path.join(tmp, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      borrowedDecks: [
        { deckHash: 'aaaa1111aaaa1111', fileName: '2025平台洞察.pdf', usage: '主干母体' },
        { deckHash: 'bbbb2222bbbb2222', fileName: '2025美妆案.pdf', usage: '对照' },
        { deckHash: 'cccc3333cccc3333', fileName: '2025备用案.pdf', usage: '对照' },
      ],
      pages: [
        mkSlide(1, {
          title: '小红书平台心智优势',
          borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_REUSE_OK', borrowMode: 'direct_reuse' },
        }),
        mkSlide(2, {
          title: '坏图直用测试',
          borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_REUSE_BAD', borrowMode: 'direct_reuse' },
        }),
      ],
    }, null, 2));

    const outJson = path.join(tmp, 'batch.json');
    const outBoard = path.join(tmp, 'board.html');
    await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--scenario', 'seeding',
      '--tone', 'light',
      '--no-previews',
      '--no-audit-sheets',
      '--out', outJson,
      '--board', outBoard,
    ]);
    const batch = JSON.parse(fs.readFileSync(outJson, 'utf8'));
    const p1 = batch.pages.find((x) => x.pageId === 'P01');
    const p2 = batch.pages.find((x) => x.pageId === 'P02');
    assert.equal(p1.candidates[0]?.slideId, 'CP_REUSE_OK', 'direct_reuse healthy slide must auto-pin to Slot #1 without --prefer-borrowed');
    assert.equal(p1.candidates[0]?.m1DirectReuse, true);
    const boardHtml = fs.readFileSync(outBoard, 'utf8');
    assert.ok(boardHtml.includes('M1原页直用·换肤'), 'board HTML must render direct_reuse badge');
    assert.ok(!p2.candidates.some((c) => c.slideId === 'CP_REUSE_BAD'), '1-star / severe-defect direct_reuse slide must still be blocked');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-066 M3: extractSlideLayoutFromPptx emits full origRows for native .pptx tables in referenceSlots', async () => {
  const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="2" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="457200" y="914400"/><a:ext cx="8229600" cy="2743200"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl>
            <a:tblGrid><a:gridCol w="2743200"/><a:gridCol w="2743200"/><a:gridCol w="2743200"/></a:tblGrid>
            <a:tr h="685800">
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>平台维度</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>核心心智</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>渗透率</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
            </a:tr>
            <a:tr h="685800">
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>小红书</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>评测种草</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
              <a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>78%</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>
            </a:tr>
          </a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>`;
  const pptxBytes = await writeZip([
    { name: 'ppt/presentation.xml', data: utf8Encode('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>') },
    { name: 'ppt/_rels/presentation.xml.rels', data: utf8Encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>') },
    { name: 'ppt/slides/slide1.xml', data: utf8Encode(slideXml) },
  ]);
  const res = await extractPptxSlideToLayoutIr(pptxBytes, { slideIndex: 1, pageId: 'P05' });
  const tblRef = res.referenceSlots.find((s) => s.kind === 'table');
  assert.ok(tblRef, 'referenceSlots must include extracted table entry');
  assert.deepEqual(tblRef.origRows, [
    ['平台维度', '核心心智', '渗透率'],
    ['小红书', '评测种草', '78%'],
  ]);
  assert.ok(tblRef.origCharCount >= 15);
  assert.equal(res.layout.nodes[0].rows.length, 0, 'Stage 3A layout.json table rows must stay cleared');
});

test('ADR-066 M4: direct_reuse widens referenceSlots bounds, preserves origRows, exempts verbatim/number leaks while strictly blocking FORBIDDEN_TERM_LEAK', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr066_m4_'));
  try {
    const planDir = path.join(tmp, 'YuanMouPPT');
    const slidesDir = path.join(planDir, 'slides');
    const s1Dir = path.join(slidesDir, 'P01');
    const s2Dir = path.join(slidesDir, 'P02');
    fs.mkdirSync(s1Dir, { recursive: true });
    fs.mkdirSync(s2Dir, { recursive: true });

    const longInsight = '小红书用户在高客单护肤决策前普遍完成先搜再买与多维评测比对，真实素颜实测与备案证据构成核心转化信任链。'.repeat(5); // ~260 chars (>120 legacy clip!)
    assert.ok(longInsight.length > 200);
    const refSlotsDoc = {
      refTotalChars: longInsight.length,
      slots: [
        { slot: 'body', origCharCount: longInsight.length, origText: longInsight },
        { slot: 'table_1', kind: 'table', origCharCount: 20, origRows: [['维度', '占比'], ['评测', '68%']], origText: '维度 | 占比\n评测 | 68%' },
      ],
    };
    fs.writeFileSync(path.join(s1Dir, 'reference_slots.json'), JSON.stringify(refSlotsDoc, null, 2));
    fs.writeFileSync(path.join(s1Dir, 'layout.lock.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P01',
      allowedSlots: ['title', 'body', 'table_1'],
      requiredSlots: ['title'],
      tableSlots: ['table_1'],
      imageSlots: [],
      referenceSlotsPath: path.join(s1Dir, 'reference_slots.json'),
      referenceSlotBindings: { body: { refSlot: 'body', origCharCount: longInsight.length } },
    }, null, 2));

    const planPath = path.join(planDir, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify(mkBasePlan([
      mkSlide(1, {
        title: '小红书高客单护肤搜索决策趋势',
        borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_01', borrowMode: 'direct_reuse' },
      }),
      mkSlide(2, {
        title: '通用平台方法论长页（无 reference_slots.json 降级）',
        borrowedFrom: { deckHash: 'aaaa1111aaaa', contentPageId: 'CP_02', borrowMode: 'direct_reuse' },
      }),
    ]), null, 2));
    fs.writeFileSync(path.join(planDir, 'brief.md'), '# Brief\n2027年新品全案', 'utf8');

    // 1) plan-copy-batches widens bounds & passes borrowMode + table origRows
    const bpRes = runPlanCopyBatches({ planPath, outDir: path.join(planDir, 'copy_batches'), batchSize: 3 });
    const b1 = JSON.parse(fs.readFileSync(bpRes.batches[0].batchPath, 'utf8'));
    const p1Batch = b1.slides.find((s) => s.pageId === 'P01');
    assert.equal(p1Batch.borrowMode, 'direct_reuse');
    assert.ok(p1Batch.referenceSlotsPath);
    assert.ok(p1Batch.referenceSlots.body.origText.length > 200, 'direct_reuse must NOT clip body at 120 chars');
    assert.deepEqual(p1Batch.referenceSlots.table_1.origRows, [['维度', '占比'], ['评测', '68%']]);

    // 2) validate-copy without deck.json forbiddenTerms -> warns DIRECT_REUSE_MISSING_FORBIDDEN_TERMS,
    //    exempts verbatim/number leak, flags stale year 2021, downgrades SLIDE_TEXT_WALL when refTotalChars===0
    fs.writeFileSync(path.join(s1Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P01',
      slots: {
        title: '小红书高客单护肤决策链（含2021旧数据待核）',
        body: `${longInsight} 行业均值68%。`,
        table_1: { headers: ['维度', '占比'], rows: [['评测', '68%']] },
      },
    }, null, 2));
    fs.writeFileSync(path.join(s2Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P02',
      slots: {
        title: '平台方法论无源件长页',
        body: '平台内容种草核心机制与长周期搜索复利逻辑说明。'.repeat(20),
      },
    }, null, 2));

    const vNoDeck = runValidateCopy({ planPath, slidesDir });
    assert.equal(vNoDeck.ok, true, `expected ok=true with warnings only; errors=${vNoDeck.errors.join('; ')}`);
    assert.ok(!vNoDeck.errors.some((e) => e.includes('REFERENCE_COPY_VERBATIM_LEAK')));
    assert.ok(!vNoDeck.errors.some((e) => e.includes('SLIDE_TEXT_WALL')));
    assert.ok(vNoDeck.warnings.some((w) => w.includes('DIRECT_REUSE_MISSING_FORBIDDEN_TERMS')));
    assert.ok(vNoDeck.warnings.some((w) => w.includes('DIRECT_REUSE_STALE_DATA_YEAR') && w.includes('2021')));

    // 3) Adding deck.json with forbiddenTerms=["施丹兰"] and leaking "施丹兰" on P01 -> HARD ERROR FORBIDDEN_TERM_LEAK
    fs.writeFileSync(path.join(planDir, 'deck.json'), JSON.stringify({
      schemaVersion: '2.3',
      brandLabel: 'LUMISTAR',
      canvas: { widthPx: 1280, heightPx: 720 },
      safeArea: { top: 56, right: 48, bottom: 40, left: 48 },
      palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#1E3A8A', accent2: '#0F766E' },
      fonts: { latin: ['Arial'], ea: ['Microsoft YaHei'] },
      forbiddenTerms: ['施丹兰'],
    }, null, 2));
    fs.writeFileSync(path.join(s1Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P01',
      slots: {
        title: '施丹兰小红书用户决策洞察',
        body: longInsight,
        table_1: { headers: ['维度', '占比'], rows: [['评测', '68%']] },
      },
    }, null, 2));
    const vLeak = runValidateCopy({ planPath, slidesDir });
    assert.equal(vLeak.ok, false);
    assert.ok(vLeak.errors.some((e) => e.includes('FORBIDDEN_TERM_LEAK') && e.includes('施丹兰')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
