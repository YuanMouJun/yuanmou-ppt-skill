import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  FontRegistry,
  isCJKCodePoint,
  parseHexColor,
  pickRestrainedContrastColor,
  wcagContrastRatio,
  resolveDeckToSceneGraph,
  computeDeckSlotBudgets,
  compileSceneGraphToPptx,
  runV21HealthChecks,
  autoFuseOverlayText,
  readZip,
  utf8Decode,
} from '../packages/pptx-core/index.mjs';
import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runPlanWorkers } from '../packages/pptx-cli/src/m3-capsule/workers.mjs';
import { runLockLayout } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import { hasValidZipEocd, runExtractPptxLayout } from '../packages/pptx-cli/src/m3-capsule/extract-pptx.mjs';

test('ADR-040: metrics.mjs circled symbols full-width + computeDeckSlotBudgets real lineHeight/bold/table + M4 real wrap/orphan/waves/forbiddenTerms', async () => {
  // 1. Circled symbols U+2460-24FF recognized as full-width CJK
  assert.equal(isCJKCodePoint('③'.codePointAt(0)), true, '③ must be full-width CJK');
  assert.equal(isCJKCodePoint('①'.codePointAt(0)), true, '① must be full-width CJK');

  // 2. Real lineHeight=1.6 in computeDeckSlotBudgets (reproduces exact P15/P16 286px / 16pt / 1.6 = 8 lines, NOT fake 10 lines!)
  const contract = {
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', text: '#111827', accent1: '#B91C1C' },
    forbiddenTerms: ['旧品牌禁词'],
  };
  const slide = {
    schemaVersion: '2.3',
    pageId: 'p15',
    slideIndex: 1,
    pageType: 'content',
    background: '#FFFFFF',
    nodes: [
      {
        id: 'rule_box',
        type: 'textbox',
        slot: 'rule_body',
        rect: { x: 48, y: 120, w: 500, h: 286 },
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        paragraphs: [{ align: 'left', lineHeight: 1.6, runs: [{ text: '', fontSize: 16, bold: true, color: '#111827' }] }],
      },
      {
        id: 'cards',
        type: 'repeat',
        slot: 'midPillars',
        layout: 'grid',
        columns: 3,
        gap: 16,
        rect: { x: 48, y: 420, w: 1184, h: 240 },
        itemTemplate: {
          id: 'card',
          type: 'group',
          rect: { x: 0, y: 0, w: 380, h: 112 },
          children: [
            { id: 'bg', type: 'shape', preset: 'roundRect', rect: { x: 0, y: 0, w: 380, h: 112 }, fill: '#F8FAFC' },
            {
              id: 'txt',
              type: 'textbox',
              slot: 'body_txt', // bare slot inside repeat! (ADR-042)
              rect: { x: 12, y: 12, w: 324, h: 78 },
              padding: { top: 0, right: 0, bottom: 0, left: 0 },
              paragraphs: [{ align: 'left', lineHeight: 1.5, runs: [{ text: '', fontSize: 13.5, bold: true, color: '#111827' }] }],
            },
          ],
        },
      },
      {
        id: 'tbl',
        type: 'table',
        slot: 'schedule_tbl',
        rect: { x: 600, y: 120, w: 620, h: 286 },
        columns: ['120px', '1fr'],
        headerStyle: { bold: true, fontSize: 13, fill: '#B91C1C', color: '#FFFFFF' },
        cellStyle: { fontSize: 12, fill: '#FAF0F0', color: '#111827' },
        rows: [
          { cells: ['阶段', '执行内容'] },
          { cells: ['准备', '短内容'] },
          { cells: ['执行', '短内容'] },
        ],
      },
    ],
  };

  const resolved = resolveDeckToSceneGraph({ contract, slides: [slide] });
  const budgets = computeDeckSlotBudgets(resolved);
  const sBudgets = budgets.slides[0].slots;
  const ruleB = sBudgets.find((b) => b.slot === 'rule_body');
  assert.ok(ruleB, 'rule_body budget must exist');
  assert.equal(ruleB.lineHeight, 1.6, 'budget must carry real lineHeight=1.6');
  assert.equal(ruleB.maxLines, 8, '286px / (16*(4/3)*1.6=34.13px) must yield 8 lines, not fake 10');

  const subB = sBudgets.find((b) => b.slot === 'midPillars.body_txt');
  assert.ok(subB, 'bare slot inside repeat.itemTemplate must produce midPillars.body_txt budget');
  assert.equal(subB.maxLines, 2, '78px / (13.5*(4/3)*1.5=27px) must yield 2 lines, not fake 3');

  const tblB = sBudgets.find((b) => b.slot === 'schedule_tbl');
  assert.ok(tblB && tblB.kind === 'table' && tblB.colBudgets.length === 2, 'table slot must emit colBudgets');

  // 3. End-to-end M4 validate-copy: catches repeat sub-slot overflow, shared wp.waves lockPath, and copy-only forbiddenTerms (never file paths!)
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r8_m4_'));
  try {
    const workDir = path.join(tmp, 'YuanMouPPT');
    await fs.mkdir(path.join(workDir, 'slides', 'p15'), { recursive: true });
    await fs.mkdir(path.join(workDir, 'slides', 'p16'), { recursive: true });
    const deckPath = path.join(workDir, 'deck.json');
    const planPath = path.join(workDir, 'pages.json');
    const bpPath = path.join(workDir, 'deck_blueprint.json');
    const wpPath = path.join(workDir, 'worker_plan.json');
    const layoutPath = path.join(workDir, 'slides', 'p15', 'layout.json');

    await fs.writeFile(deckPath, JSON.stringify(contract, null, 2));
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      offlineMode: true,
      pages: [
        { pageId: 'p15', slideIndex: 1, pageType: 'content', title: '页面15', sharedLayoutGroup: 'grp_rules' },
        { pageId: 'p16', slideIndex: 2, pageType: 'content', title: '页面16', sharedLayoutGroup: 'grp_rules' },
      ],
    }, null, 2));
    await fs.writeFile(bpPath, JSON.stringify({
      schemaVersion: '2.3',
      slides: [
        { pageId: 'p15', slideIndex: 1, selectedTemplateId: 'CP_R8_01' },
        { pageId: 'p16', slideIndex: 2, selectedTemplateId: 'CP_R8_01' },
      ],
    }, null, 2));
    await fs.writeFile(layoutPath, JSON.stringify(slide, null, 2));

    runPlanWorkers({ planPath, blueprintPath: bpPath, contractPath: deckPath, outPath: wpPath });
    await runLockLayout({ contractPath: deckPath, layoutPath, pageId: 'p15' });

    // Shared slide p16 overflows repeat sub-slot & leaks forbiddenTerms; p15 clean
    await fs.writeFile(path.join(workDir, 'slides', 'p15', 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p15',
      slots: {
        rule_body: '简洁规范说明内容。',
        midPillars: [{ body_txt: '短句测试内容' }],
        schedule_tbl: { headers: ['阶段', '执行内容'], rows: [['准备', '确认场地'], ['执行', '现场控场']] },
      },
    }, null, 2));
    await fs.writeFile(path.join(workDir, 'slides', 'p16', 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p16',
      slots: {
        rule_body: '包含旧品牌禁词的一段合规测试正文。',
        midPillars: [{ body_txt: '这是一段故意超长会溢出的重复卡片子槽测试文案，连续写入超过三行以上的详细说明文字以验证折行拦截。' }],
        schedule_tbl: { headers: ['阶段', '执行内容'], rows: [['准备', '确认场地']] },
      },
    }, null, 2));

    const valRes = runValidateCopy({ planPath });
    assert.equal(valRes.ok, false, 'validate-copy must fail on shared-layout p16 overflow + forbiddenTerm');
    assert.ok(valRes.errors.some((e) => e.includes('p16') && e.includes('COPY_LAYOUT_OVERFLOW') && e.includes('midPillars[0].body_txt')),
      `Expected wp.waves shared lockPath + repeat sub-slot COPY_LAYOUT_OVERFLOW error, got: ${JSON.stringify(valRes.errors)}`);
    assert.ok(valRes.errors.some((e) => e.includes('p16') && e.includes('FORBIDDEN_TERM_LEAK')),
      'Expected FORBIDDEN_TERM_LEAK error');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-041: True WCAG dual-ladder footer on mid-tone pastel/coral gradients, safe autoFuseOverlayText, badge wrap=none, and weighted table rows + backing card', async () => {
  // 1. Dual-ladder WCAG contrast on tricky mid-tone pastel pink (#F8B3AE) & coral (#F25D5C, L=0.275)
  const pastelPink = parseHexColor('#F8B3AE');
  const coralRed = parseHexColor('#F25D5C');
  const onPink = pickRestrainedContrastColor([pastelPink], { minRatio: 3.5 });
  const onCoral = pickRestrainedContrastColor([coralRed], { minRatio: 3.5 });
  assert.ok(wcagContrastRatio(parseHexColor(onPink), pastelPink) >= 3.5, `Color ${onPink} on #F8B3AE must pass >=3.5:1`);
  assert.ok(wcagContrastRatio(parseHexColor(onCoral), coralRed) >= 3.5, `Color ${onCoral} on #F25D5C must pass >=3.5:1`);

  // 2. Consistent left/right chrome footer across horizontal coral gradient + weighted table rows over white card on dark red slide
  const contract = {
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', text: '#111827', accent1: '#B91C1C' },
    chrome: { footer: { text: '测试方案页脚', color: 'auto', showPageNumber: true } },
  };
  const slide1 = {
    schemaVersion: '2.3',
    pageId: 'p04',
    slideIndex: 4,
    pageType: 'content',
    background: { type: 'linear', angle: 90, stops: [{ pos: 0, color: '#FA8F8F' }, { pos: 1, color: '#F25757' }] },
    nodes: [
      { id: 't', type: 'textbox', rect: { x: 48, y: 48, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '标题', fontSize: 24, bold: true, color: '#111827' }] }] },
    ],
  };
  const slide2 = {
    schemaVersion: '2.3',
    pageId: 'p05',
    slideIndex: 5,
    pageType: 'content',
    background: '#B91C1C',
    nodes: [
      { id: 'white_card', type: 'shape', preset: 'roundRect', rect: { x: 48, y: 80, w: 1184, h: 520 }, fill: '#FFFFFF' },
      {
        id: 'weighted_tbl',
        type: 'table',
        rect: { x: 80, y: 110, w: 1120, h: 240 },
        columns: ['160px', '1fr'],
        headerStyle: { bold: true, fontSize: 13, fill: '#B91C1C', color: '#FFFFFF' },
        cellStyle: { fontSize: 12, color: '#1E1B18' }, // transparent cell over white_card!
        rows: [
          { cells: ['时段', '核心事项'] },
          { cells: ['17:30', '第一行只有很短的一句话。'] },
          { cells: ['18:10', '第二行有很多执行细节需要自动分到更高行高，包括分批入场引导、大屏字幕切换、灯光聚焦控制以及全场鼓掌礼遇和暖心快闪播放等完整动作。'] },
        ],
      },
      // Compact 36.03px badge circle (floating-point drift from repeat scaling) + explicit padding: 0
      { id: 'badge_bg', type: 'shape', preset: 'ellipse', rect: { x: 80, y: 400, w: 36.03, h: 36.03 }, fill: '#B91C1C' },
      { id: 'badge_num', type: 'textbox', rect: { x: 80, y: 400, w: 36.03, h: 36.03 }, padding: 0, vAlign: 'middle', paragraphs: [{ align: 'center', runs: [{ text: '01', fontSize: 14, bold: true, color: '#FFFFFF' }] }] },
      // Decor rotated shape MUST NOT be fused by autoFuseOverlayText (B4)
      { id: 'decor_ribbon', type: 'shape', preset: 'rect', role: 'decor', rotation: 15, rect: { x: 400, y: 400, w: 180, h: 50 }, fill: '#FDE68A' },
      { id: 'decor_label', type: 'textbox', rect: { x: 410, y: 405, w: 160, h: 40 }, paragraphs: [{ runs: [{ text: '装饰叠字', fontSize: 14, color: '#111827' }] }] },
    ],
  };

  const resolved = resolveDeckToSceneGraph({ contract, slides: [slide1, slide2] });
  const health = await runV21HealthChecks({ resolvedDeck: resolved });
  const h02Issues = health.checks.find((c) => c.check === 'H02_READABILITY')?.issues || [];

  // Footer left & right must match color and pass H02!
  const s1Nodes = resolved.slides[0].nodes;
  const fTxt = s1Nodes.find((n) => n.id === '__chrome_footer__');
  const fNum = s1Nodes.find((n) => n.id === '__chrome_page_num__');
  assert.equal(fTxt.text.lines[0].runs[0].color.hex6, fNum.text.lines[0].runs[0].color.hex6, 'Left & right footer must never split colors');
  assert.equal(h02Issues.filter((m) => m.includes('__chrome_')).length, 0, `Auto footer must pass H02 on coral gradient, got: ${JSON.stringify(h02Issues)}`);

  // Transparent table cells over white_card on dark red bg must pass H02, and long row > header row!
  const tblNode = resolved.slides[1].nodes.find((n) => n.id === 'weighted_tbl');
  assert.ok(tblNode.rowHeightsPx[2] > tblNode.rowHeightsPx[0], `Long body row (${tblNode.rowHeightsPx[2]}) must get more height than compact header (${tblNode.rowHeightsPx[0]})`);
  assert.equal(h02Issues.filter((m) => m.includes('weighted_tbl')).length, 0, `Table over white card must pass H02, got: ${JSON.stringify(h02Issues)}`);

  // Decor rotated shape must NOT fuse decor_label
  assert.ok(resolved.slides[1].nodes.some((n) => n.id === 'decor_label'), 'autoFuseOverlayText must NOT swallow textbox into decor/rotated shape');

  // Fused 36.03px badge circle must compile with wrap="none" and compact lIns <= 1px (9525 EMU)
  const pptxBytes = await compileSceneGraphToPptx(resolved);
  const zip = await readZip(pptxBytes);
  const s2Xml = utf8Decode(zip.get('ppt/slides/slide2.xml'));
  assert.ok(s2Xml.includes('wrap="none"'), '36.03px compact badge "01" must emit wrap="none"');
  assert.ok(!s2Xml.includes('lIns="38100"'), 'autoFuseOverlayText must NOT force 4px (38100 EMU) padding onto compact badge');
});

test('ADR-042: ENDING_SLIDE_OVERLOADED hard gate & ZIP EOCD integrity validator', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r8_m1_'));
  try {
    const planPath = path.join(tmp, 'pages.json');
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      offlineMode: true,
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '封面' },
        { pageId: 'P02', slideIndex: 2, pageType: 'agenda', title: '目录' },
        { pageId: 'P03', slideIndex: 3, pageType: 'content', title: '核心策略' },
        { pageId: 'P04', slideIndex: 4, pageType: 'content', title: '方案落地' },
        { pageId: 'P05', slideIndex: 5, pageType: 'content', title: '筹备里程碑' },
        {
          pageId: 'P06',
          slideIndex: 6,
          pageType: 'ending',
          archetype: 'matrix_grid',
          title: '下一步推进：6项待拍板确认',
          onSlideNodes: ['待办1', '待办2', '待办3', '待办4', '待办5', '待办6'],
        },
      ],
    }, null, 2));
    const res = runValidatePlan({ planPath });
    assert.equal(res.ok, false, 'Overloaded ending slide with 6 TODO cards must fail validate-plan');
    assert.ok(res.errors.some((e) => e.includes('ENDING_SLIDE_OVERLOADED')), 'Must report ENDING_SLIDE_OVERLOADED');
    assert.ok(res.warnings.some((w) => w.includes('INTERNAL_DRAFT_HINT')), 'Must flag internal draft marker');

    // Truncated ZIP fails hasValidZipEocd
    const badZip = path.join(tmp, 'truncated.pptx');
    await fs.writeFile(badZip, Buffer.from('PK\x03\x04truncated_partial_bytes_without_eocd'));
    assert.equal(hasValidZipEocd(badZip), false, 'Truncated ZIP must fail EOCD check');

    // Batch worker-plan extraction skips preseeded slides cleanly
    const wpPath = path.join(tmp, 'worker_plan.json');
    await fs.writeFile(wpPath, JSON.stringify({
      waves: [{ workers: [{ pages: [{ pageId: 'P01', layoutPath: path.join(tmp, 'p01/layout.json'), layoutPreseeded: true, selectedTemplateId: 'CP_PRE' }] }] }],
    }, null, 2));
    const batchRes = await runExtractPptxLayout({ workerPlanPath: wpPath });
    assert.equal(batchRes.ok, true);
    assert.equal(batchRes.skippedPreseededCount, 1);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
