import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { validatePagesPlan } from '../packages/pptx-core/src/ir/validator.mjs';
import { runCrossSlideAudit } from '../packages/pptx-cli/src/shared/cross-slide-audit.mjs';
import { runValidatePlan, runAuditGaps, buildHumanOutlineMarkdown } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runBuildSlide, runPackCapsules } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';

function mkSlide(slideIndex, overrides = {}) {
  return {
    pageId: `P${String(slideIndex).padStart(2, '0')}`,
    slideIndex,
    section: overrides.section || '01 品牌诊断与破局',
    pageType: overrides.pageType || 'content',
    pageRole: overrides.pageRole || '洞察诊断',
    archetype: overrides.archetype || 'matrix_grid',
    diagramFamily: overrides.diagramFamily ?? 'matrix',
    logicType: overrides.logicType || 'parallel',
    title: overrides.title || `第${slideIndex}页核心结论`,
    coreMessage: overrides.coreMessage || '围绕新品破局给出清晰判断。',
    hardEntities: overrides.hardEntities || ['900万元'],
    onSlideNodes: overrides.onSlideNodes || ['节点一：核心洞察与目标人群界定', '节点二：差异化定位与行动路径'],
    topology: overrides.topology || { nodeCount: 2, weightMode: 'equal', verticalLayers: 2, usesTable: false },
    imageSlotsNeeded: overrides.imageSlotsNeeded ?? 0,
    ...overrides,
  };
}

function mkBasePlan(pages, overrides = {}) {
  return {
    schemaVersion: '2.3',
    projectName: '测试新品全案',
    copyPolicy: overrides.copyPolicy || 'distill',
    deckScenario: overrides.deckScenario || 'seeding',
    metricsLedger: overrides.metricsLedger ?? { 全年预算: '900万元', 新品单价: '399元/盒' },
    borrowedDecks: [
      { deckHash: 'aaaa1111bbbb2222', fileName: '2024品牌年度全案A.pptx', usage: '主干' },
      { deckHash: 'cccc3333dddd4444', fileName: '2024小红书美妆种草B.pdf', usage: '人群嫁接' },
      { deckHash: 'eeee5555ffff6666', fileName: '2025舆情SEO专项C.pptx', usage: '舆情嫁接' },
    ],
    structurePlan: {
      mode: 'backbone_plus_graft',
      backboneDeckHash: 'aaaa1111bbbb2222',
      narrativeArc: ['先破诊断痛点', '再立总领战略枢纽', '最后四链路落地闭环'],
      chapters: [
        { section: '01 品牌诊断与破局', sourceDeckHash: 'aaaa1111bbbb2222', sourceChapter: 'P03-P12', adaptation: '保留完整诊断' },
      ],
    },
    briefDeliverables: overrides.briefDeliverables ?? [
      { requirement: '品牌诊断', mappedPageIds: [pages[0]?.pageId || 'P01'] },
    ],
    pages,
    ...overrides,
  };
}

test('ADR-064: metricsLedger rejects arrays & non-scalar values in validator and stays safe in cross-slide-audit', () => {
  const arrayPlan = mkBasePlan([mkSlide(1)], {
    metricsLedger: [{ name: '全年预算', value: '900万元' }],
  });
  const resArr = validatePagesPlan(arrayPlan);
  assert.equal(resArr.ok, false);
  assert.ok(resArr.errors.some((e) => e.includes('INVALID_METRICS_LEDGER')));

  const nestedPlan = mkBasePlan([mkSlide(1)], {
    metricsLedger: { 全年预算: { amount: 900 } },
  });
  const resNested = validatePagesPlan(nestedPlan);
  assert.equal(resNested.ok, false);
  assert.ok(resNested.errors.some((e) => e.includes('INVALID_METRICS_LEDGER')));

  const validPlan = mkBasePlan([mkSlide(1)], {
    metricsLedger: { 全年预算: '900万元', 规划篇数: 620 },
  });
  assert.equal(validatePagesPlan(validPlan).ok, true);

  // Defense-in-depth inside runCrossSlideAudit when called directly with array/object values
  const auditSafe = runCrossSlideAudit({
    slides: [{ pageId: 'P01', pageType: 'content', title: '预算总览', text: '0 项 900万元 1 项 399元' }],
    metricsLedger: [{ name: '全年预算', value: '900万元' }],
  });
  assert.equal(auditSafe.ok, true);
  assert.equal(auditSafe.metricsConflicts.length, 0);
});

test('ADR-064: scale-invariant pages.json guards allow 70-page lean formatted deck (>90KB) while flagging bloated 12-page deck & 3-in-1 overstuffed slide', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr064_scale_'));
  try {
    // 1) 70-page lean pretty-printed deck (~95KB+ raw) must produce ZERO size/overstuff warnings
    const pages70 = Array.from({ length: 70 }, (_, i) => mkSlide(i + 1, {
      section: i < 20 ? '01 诊断与洞察' : (i < 45 ? '02 总领策略与立品' : '03 波次执行与预算'),
      title: `第${i + 1}页：核心细分策略议题与阶段落地行动方案`,
      coreMessage: '聚焦单一核心商业决策与可执行抓手，围绕新品上市路径给出明确结论与指标口径。',
      keywords: ['新品上市', '小红书种草', '人群分层', '转化闭环'],
      hardEntities: ['900万元', '399元/盒', '60ml', '月均ROI 2.0'],
      onSlideNodes: [
        '核心事实一：针对25-40岁目标人群熬夜垮脸痛点建立清晰日夜分时认知',
        '核心事实二：借双仓现混与避光锁活结构拉开与常规精华及塑料次抛的代差',
        '核心事实三：配套KFS种草、商销与买手直播协同动作，明确月度验收阈值',
      ],
      topology: { nodeCount: 3, weightMode: 'equal', verticalLayers: 2, usesTable: false },
      borrowedFrom: {
        deckHash: 'aaaa1111aaaa',
        contentPageId: `CP_scale_${i + 1}`,
        physicalPage: i + 1,
        borrowMode: 'frame_and_logic',
      },
    }));
    const plan70 = mkBasePlan(pages70);
    const p70Path = path.join(tmp, 'pages70.json');
    const pretty70 = JSON.stringify(plan70, null, 2);
    assert.ok(Buffer.byteLength(pretty70, 'utf8') > 65_000, '70-page pretty JSON should exceed legacy 65KB wall');
    fs.writeFileSync(p70Path, pretty70, 'utf8');
    const r70 = runValidatePlan({ planPath: p70Path, outlineOutPath: path.join(tmp, 'out70.md') });
    assert.equal(r70.ok, true, `errors: ${r70.errors.join('; ')}`);
    assert.ok(!r70.warnings.some((w) => w.includes('AVG_SLIDE_BYTES_HIGH')), `unexpected AVG_SLIDE_BYTES_HIGH: ${r70.warnings.join('; ')}`);
    assert.ok(!r70.warnings.some((w) => w.includes('SLIDE_OVERSTUFFED')), `unexpected SLIDE_OVERSTUFFED: ${r70.warnings.join('; ')}`);
    assert.ok(!r70.warnings.some((w) => w.includes('>65KB')), 'legacy >65KB wall must be gone');

    // 2) Bloated 10-page deck (~2.5KB/page compact) triggers AVG_SLIDE_BYTES_HIGH even when minified to 1 line (<30KB raw!)
    const bloatText = '重复冗长口播复读段落实测内容'.repeat(30);
    const pages10Bloat = Array.from({ length: 10 }, (_, i) => mkSlide(i + 1, {
      coreMessage: bloatText.slice(0, 260),
      onSlideNodes: [bloatText.slice(0, 220), bloatText.slice(0, 220)],
      speakerNotes: bloatText.slice(0, 280),
    }));
    const p10Path = path.join(tmp, 'pages10_minified.json');
    const minified10 = JSON.stringify(mkBasePlan(pages10Bloat));
    assert.ok(Buffer.byteLength(minified10, 'utf8') < 45_000, 'minified 10-page deck is well below legacy 65KB');
    fs.writeFileSync(p10Path, minified10, 'utf8');
    const r10 = runValidatePlan({ planPath: p10Path, outlineOutPath: path.join(tmp, 'out10.md') });
    assert.equal(r10.ok, true);
    assert.ok(r10.warnings.some((w) => w.includes('AVG_SLIDE_BYTES_HIGH')), 'minified bloated 10p deck must trigger AVG_SLIDE_BYTES_HIGH');
    assert.ok(r10.warnings.some((w) => w.includes('SLIDE_OVERSTUFFED')), 'overstuffed content slides must trigger SLIDE_OVERSTUFFED');

    // 3) Table slide & preserve-policy slide are exempt from SLIDE_OVERSTUFFED
    const denseNodes = ['竞品A核心拆解：'.padEnd(130, '详'), '竞品B核心拆解：'.padEnd(130, '详'), '竞品C核心拆解：'.padEnd(130, '详')];
    const tableSlide = mkSlide(1, { onSlideNodes: denseNodes, topology: { nodeCount: 3, weightMode: 'equal', verticalLayers: 2, usesTable: true } });
    const pTablePath = path.join(tmp, 'pages_table.json');
    fs.writeFileSync(pTablePath, JSON.stringify(mkBasePlan([tableSlide]), null, 2), 'utf8');
    const rTable = runValidatePlan({ planPath: pTablePath, allowFewRefs: true, outlineOutPath: path.join(tmp, 'out_table.md') });
    assert.ok(!rTable.warnings.some((w) => w.includes('SLIDE_OVERSTUFFED')), 'usesTable=true must be exempt from SLIDE_OVERSTUFFED');

    const pPresPath = path.join(tmp, 'pages_preserve.json');
    fs.writeFileSync(pPresPath, JSON.stringify(mkBasePlan([mkSlide(1, { onSlideNodes: denseNodes })], { copyPolicy: 'preserve' }), null, 2), 'utf8');
    const rPres = runValidatePlan({ planPath: pPresPath, allowFewRefs: true, outlineOutPath: path.join(tmp, 'out_pres.md') });
    assert.ok(!rPres.warnings.some((w) => w.includes('SLIDE_OVERSTUFFED')), 'copyPolicy=preserve must be exempt from SLIDE_OVERSTUFFED');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-064: onSlideNodes is scanned by audit-gaps (eliminates P02 TOC false drift & catches metrics conflicts inside onSlideNodes) + brief.md deliverable count cross-check', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr064_audit_'));
  try {
    // Sibling brief.md with 4 explicit deliverables
    fs.writeFileSync(path.join(tmp, 'brief.md'), [
      '# 项目 Brief',
      '',
      '## Brief 必交清单',
      '- 品牌诊断与竞品锚定',
      '- 总领上市策略与双曜瓶立品',
      '- 过往高转化内容案例',
      '- 全年预算与KPI测算',
      '',
      '## 其他说明',
      '- 团队介绍暂不写',
    ].join('\n'), 'utf8');

    const pages = [
      mkSlide(1, { pageType: 'cover', pageRole: undefined, title: '新品上市全案', hardEntities: [], onSlideNodes: ['新品上市全案'] }),
      mkSlide(2, {
        pageType: 'agenda',
        pageRole: undefined,
        title: '全案目录',
        hardEntities: [], // intentionally empty — chapter titles live in onSlideNodes!
        onSlideNodes: ['01 品牌诊断与竞品锚定', '02 总领上市策略与双曜瓶立品'],
      }),
      mkSlide(3, { pageType: 'section', pageRole: undefined, section: '01 品牌诊断与竞品锚定', title: '01 品牌诊断与竞品锚定', hardEntities: [], onSlideNodes: ['01 品牌诊断与竞品锚定'] }),
      mkSlide(4, {
        section: '01 品牌诊断与竞品锚定',
        title: '年度预算分配总览',
        hardEntities: [],
        coreMessage: '按季度合理分配投放资源。',
        onSlideNodes: ['全年预算合计 750万元，聚焦核心大促放量'], // conflicts with metricsLedger 900万元!
      }),
      mkSlide(5, { pageType: 'section', pageRole: undefined, section: '02 总领上市策略与双曜瓶立品', title: '02 总领上市策略与双曜瓶立品', hardEntities: [], onSlideNodes: ['02 总领上市策略与双曜瓶立品'] }),
      mkSlide(6, { pageType: 'ending', pageRole: undefined, archetype: 'hero_statement', diagramFamily: null, title: '感谢聆听', hardEntities: [], onSlideNodes: ['感谢聆听'], topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, usesTable: false } }),
    ];

    // Only map 2 out of 4 deliverables in briefDeliverables -> triggers BRIEF_DELIVERABLES_COUNT_GAP
    const plan = mkBasePlan(pages, {
      metricsLedger: { 全年预算: '900万元' },
      briefDeliverables: [
        { requirement: '品牌诊断与竞品锚定', mappedPageIds: ['P04'] },
        { requirement: '总领上市策略与双曜瓶立品', mappedPageIds: ['P05'] },
      ],
    });
    const planPath = path.join(tmp, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf8');

    const valRes = runValidatePlan({ planPath, outlineOutPath: path.join(tmp, '方案大纲.md') });
    assert.equal(valRes.ok, true);
    assert.ok(valRes.warnings.some((w) => w.includes('BRIEF_DELIVERABLES_COUNT_GAP')), `expected BRIEF_DELIVERABLES_COUNT_GAP, got: ${valRes.warnings.join('; ')}`);

    const outlineMd = buildHumanOutlineMarkdown(plan);
    assert.ok(outlineMd.includes('总领枢纽页'), 'outline narrativeArc header should guide landing Strategic Hub slides');

    const gapRes = runAuditGaps({
      planPath,
      assetsPath: path.join(tmp, 'missing_assets.json'),
      outPath: path.join(tmp, 'gaps_report.json'),
      mdOutPath: path.join(tmp, '待确认缺口清单.md'),
    });
    assert.equal(gapRes.crossSlideAudit.tocDrift.length, 0, `P02 onSlideNodes should prevent false TOC_SECTION_DRIFT: ${JSON.stringify(gapRes.crossSlideAudit.tocDrift)}`);
    assert.ok(gapRes.crossSlideAudit.metricsConflicts.length >= 1, 'metrics conflict inside onSlideNodes must be detected by audit-gaps');
    assert.equal(gapRes.crossSlideAudit.metricsConflicts[0].pageId, 'P04');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-064: build-blueprint emits compact deckSeed for M2 & pack --prepare-audit embeds metricsLedger/borrowedDeckNames at top of audit_telemetry.json for M5', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr064_decouple_'));
  try {
    const workDir = path.join(tmp, 'YuanMouPPT');
    fs.mkdirSync(workDir, { recursive: true });

    const plan = mkBasePlan([
      mkSlide(1, { pageId: 'P01', section: '开篇', pageType: 'cover', title: '封面' }),
      mkSlide(2, { pageId: 'P02', section: '01 诊断', pageType: 'content', title: '品牌诊断' }),
      mkSlide(3, { pageId: 'P03', section: '02 策略', pageType: 'content', title: '总领策略' }),
    ], {
      metricsLedger: { 全年预算: '900万元', 目标ROI: '2.0' },
    });
    const planPath = path.join(workDir, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf8');

    const candidatesPath = path.join(workDir, 'batch_candidates.json');
    fs.writeFileSync(candidatesPath, JSON.stringify({
      pages: [
        { pageId: 'P01', slideIndex: 1, title: '封面', pageType: 'cover', candidates: [{ slideId: 'CP_1', fileName: '2024品牌年度全案A.pptx' }] },
        { pageId: 'P02', slideIndex: 2, title: '品牌诊断', pageType: 'content', candidates: [{ slideId: 'CP_2', fileName: '2024品牌年度全案A.pptx' }] },
        { pageId: 'P03', slideIndex: 3, title: '总领策略', pageType: 'content', candidates: [{ slideId: 'CP_3', fileName: '2024小红书美妆种草B.pdf' }] },
      ],
    }, null, 2), 'utf8');

    const bpOut = path.join(workDir, 'deck_blueprint.json');
    const bp = await runProviderCli(['build-blueprint', '--candidates', candidatesPath, '--out', bpOut]);
    assert.ok(bp.deckSeed, 'build-blueprint must attach deckSeed');
    assert.deepEqual(bp.deckSeed.metricsLedger, { 全年预算: '900万元', 目标ROI: '2.0' });
    assert.deepEqual(bp.deckSeed.borrowedDeckNames, ['2024品牌年度全案A', '2024小红书美妆种草B', '2025舆情SEO专项C']);
    assert.deepEqual(bp.deckSeed.pageOrder, ['P01', 'P02', 'P03']);
    assert.equal(bp.deckSeed.sections.length, 3);
    // Verify deckSeed appears near top of persisted file (before slides)
    const rawBp = fs.readFileSync(bpOut, 'utf8');
    assert.ok(rawBp.indexOf('"deckSeed"') > 0 && rawBp.indexOf('"deckSeed"') < rawBp.indexOf('"slides"'), 'deckSeed must precede slides in deck_blueprint.json');

    // Now test pack --prepare-audit telemetry header decoupling for M5
    const deckJsonPath = path.join(workDir, 'deck.json');
    fs.writeFileSync(deckJsonPath, JSON.stringify({
      schemaVersion: '2.3',
      brandLabel: 'LUMISTAR',
      canvas: { widthPx: 1280, heightPx: 720 },
      safeArea: { top: 56, right: 48, bottom: 40, left: 48 },
      palette: {
        bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A',
        textMuted: '#475569', accent1: '#1E3A8A', accent2: '#0F766E',
      },
      fonts: { latin: ['Arial'], ea: ['Microsoft YaHei'] },
      metricsLedger: { 全年预算: '900万元', 目标ROI: '2.0' },
      slidesDir: './slides',
      pageOrder: ['P01'],
    }, null, 2), 'utf8');

    const sDir = path.join(workDir, 'slides', 'P01');
    fs.mkdirSync(sDir, { recursive: true });
    const layoutPath = path.join(sDir, 'layout.json');
    const dataPath = path.join(sDir, 'data.json');
    fs.writeFileSync(layoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P01',
      pageType: 'cover',
      root: {
        type: 'box',
        x: 64,
        y: 120,
        w: 1152,
        h: 480,
        children: [{ type: 'text', slot: 'title', x: 0, y: 120, w: 1152, h: 120, style: { fontSize: 36, bold: true, color: 'textPrimary' } }],
      },
    }, null, 2), 'utf8');
    fs.writeFileSync(dataPath, JSON.stringify({ slots: { title: '星曜双曜瓶 2027 新品全案' } }, null, 2), 'utf8');

    const built = await runBuildSlide({ contractPath: deckJsonPath, layoutPath, dataPath, outPath: path.join(sDir, 'capsule.json'), pageId: 'P01' });
    assert.equal(built.ok, true);

    const packed = await runPackCapsules({
      manifestPath: deckJsonPath,
      outPptx: path.join(tmp, 'out.pptx'),
      prepareAudit: true,
      pagesPath: planPath,
    });
    assert.equal(packed.ok, true);
    const telemetryPath = path.join(workDir, 'qa', 'audit_telemetry.json');
    assert.ok(fs.existsSync(telemetryPath), 'audit_telemetry.json must exist');
    const rawTel = fs.readFileSync(telemetryPath, 'utf8');
    const tel = JSON.parse(rawTel);
    assert.deepEqual(tel.metricsLedger, { 全年预算: '900万元', 目标ROI: '2.0' });
    assert.deepEqual(tel.borrowedDeckNames, ['2024品牌年度全案A', '2024小红书美妆种草B', '2025舆情SEO专项C']);
    assert.ok(rawTel.indexOf('"metricsLedger"') < rawTel.indexOf('"slides"'), 'metricsLedger must appear at top of audit_telemetry.json');
    assert.ok(rawTel.indexOf('"borrowedDeckNames"') < rawTel.indexOf('"slides"'), 'borrowedDeckNames must appear at top of audit_telemetry.json');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-064: cli/deck.mjs stays strictly under 150 lines and M1 dispatcher forwards compactTruncated', () => {
  const deckCliPath = path.resolve(import.meta.dirname, '../packages/pptx-cli/src/cli/deck.mjs');
  const m1IdxPath = path.resolve(import.meta.dirname, '../packages/pptx-cli/src/m1-strategy/index.mjs');
  const src = fs.readFileSync(deckCliPath, 'utf8');
  const m1Src = fs.readFileSync(m1IdxPath, 'utf8');
  const lineCount = src.trim().split('\n').length;
  assert.ok(lineCount < 150, `cli/deck.mjs must stay < 150 lines, got ${lineCount}`);
  assert.ok(src.includes('compactTruncated') || m1Src.includes('compactTruncated'), 'ref-deck-outline dispatcher must forward compactTruncated');
});
