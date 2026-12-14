/**
 * Round-5 Comprehensive Regression Suite (ADR-031 .. ADR-036):
 *   - ADR-031: valign/alignItems/column repeat/textbox styling, repeat-scoped group & layers coords,
 *              repeat inlineStyles inheritance, object table tracks & colSpan normalization, placeholder override
 *   - ADR-032: zero duplicate master footer, composite-surface auto-contrast chrome.footer, CSS-angle gradient H02
 *   - ADR-033: font-accurate 3A slotBudgets + empty repeat sub-slot budgets, ir-cache fallback, wireframe preview, 24-asset staggered routing
 *   - ADR-034: single-source parseFidelityReport (cleanPass priority, zero-P0 circuit breaker, >=70 floor, rubric sum warn)
 *   - ADR-035: cell-isolated cross-slide audit (\n boundary, clock skip, composite tuple extraction, safe stem match)
 *   - ADR-036: all-scenario hue harmony (idiom-safe, zero white-bg logic penalty), tabular boost, photo-dump gate,
 *              M4 shared lockPath & asset hygiene, M0 atomic screen-assets
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveDeckToSceneGraph,
  resolveTrackSizes,
  computeDeckSlotBudgets,
  compileSceneGraphToPptx,
  runV21HealthChecks,
  validateSlideIR,
  readZip,
  utf8Decode,
  wcagContrastRatio,
  resolveColorToRGBA,
} from '../packages/pptx-core/index.mjs';
import { parseFidelityReport as parseSharedFidelity } from '../packages/pptx-cli/src/shared/fidelity-helpers.mjs';
import { parseFidelityReport as parseM5Fidelity } from '../packages/pptx-cli/src/m5-qa/index.mjs';
import { runCrossSlideAudit } from '../packages/pptx-cli/src/shared/cross-slide-audit.mjs';
import { runLockLayout } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { buildContentOnlyBrief } from '../packages/pptx-cli/src/m3-capsule/workers.mjs';
import { runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import { runScreenAssets } from '../packages/pptx-cli/src/m0-intake/index.mjs';
import {
  detectHueFamilyFromVisualFields,
  expandQueryTerms,
  resolveStyleProfile,
  scoreCandidateRecSys,
} from '../packages/pptx-cli/src/m2-provider/recsys.mjs';

const BASE_CONTRACT = {
  schemaVersion: '2.3',
  canvas: { widthPx: 1280, heightPx: 720 },
  fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
  palette: { bg: '#FFFFFF', textPrimary: '#111827', textMuted: '#64748B', accent1: '#C41E24', accent2: '#D97706' },
  inlineStyles: {
    em: { bold: true, color: '#C41E24' },
    hl: { bold: true, color: '#111827', highlight: '#FEF08A' },
  },
};

test('ADR-031: valign, flex.alignItems, repeat.layout=column, styled textbox & repeat group/layers local coords (macros intact)', () => {
  const slideIr = {
    schemaVersion: '2.3',
    phase: 'phase2',
    mode: 'compose',
    slideIndex: 1,
    nodes: [
      {
        id: 'tb_valign',
        type: 'textbox',
        valign: 'middle',
        fill: '#C41E24',
        stroke: { color: '#991B1B', width: 1 },
        radius: 8,
        rect: { x: 40, y: 20, w: 300, h: 80 },
        paragraphs: [{ align: 'center', runs: [{ text: '居中卡片', fontSize: 18, color: '#FFFFFF' }] }],
      },
      {
        id: 'tb_plain',
        type: 'textbox',
        valign: 'bottom',
        rect: { x: 360, y: 20, w: 200, h: 60 },
        paragraphs: [{ runs: [{ text: '纯文本框', fontSize: 14, color: '#111827' }] }],
      },
      {
        id: 'flex_box',
        type: 'flex',
        direction: 'row',
        alignItems: 'center',
        rect: { x: 40, y: 120, w: 400, h: 100 },
        children: [
          { id: 'f_child', type: 'shape', width: 100, height: 40, fill: '#E2E8F0' },
        ],
      },
      {
        id: 'rep_group',
        type: 'repeat',
        slot: 'slot:cards',
        layout: 'row',
        gap: 20,
        rect: { x: 40, y: 240, w: 940, h: 180 },
        itemTemplate: {
          id: 'tpl_grp',
          type: 'group',
          rect: { x: 0, y: 0, w: 300, h: 180 },
          children: [
            { id: 'dot', type: 'shape', preset: 'ellipse', rect: { x: 10, y: 10, w: 40, h: 40 }, fill: '#C41E24' },
            { id: 'lbl', type: 'textbox', subSlot: 'title', rect: { x: 60, y: 10, w: 220, h: 50 }, paragraphs: [{ runs: [{ text: '', fontSize: 16, color: '#111827' }] }] },
          ],
        },
        items: [
          { title: '第一项 **重点**' },
          { title: '第二项 ==高亮==' },
          { title: '第三项 常规' },
        ],
      },
      {
        id: 'rep_col',
        type: 'repeat',
        slot: 'slot:rows',
        layout: 'column',
        gap: 10,
        rect: { x: 40, y: 450, w: 500, h: 190 },
        itemTemplate: {
          id: 'row_layer',
          type: 'layers',
          rect: { x: 0, y: 0, w: 500, h: 90 },
          children: [
            { id: 'bg', type: 'shape', rect: { x: 0, y: 0, w: 500, h: 90 }, fill: '#F8FAFC' },
            { id: 'txt', type: 'textbox', subSlot: 'label', rect: { x: 16, y: 20, w: 460, h: 40 }, paragraphs: [{ runs: [{ text: '', fontSize: 14, color: '#111827' }] }] },
          ],
        },
        items: [{ label: '行一' }, { label: '行二' }],
      },
      {
        id: 'macro_pyr',
        type: 'pyramid',
        rect: { x: 600, y: 450, w: 580, h: 200 },
        layers: [{ label: 'L1', detail: '顶层' }, { label: 'L2', detail: '中层' }],
      },
    ],
  };

  const val = validateSlideIR(slideIr);
  assert.equal(val.ok, true, `validateSlideIR should accept layout="column": ${val.errors.join('; ')}`);

  const deck = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [slideIr] });
  const nodes = deck.slides[0].nodes;

  const styledTb = nodes.find((n) => n.id === 'tb_valign');
  assert.equal(styledTb.kind, 'shape', 'textbox with fill/stroke/radius renders with box styling');
  assert.equal(styledTb.text.vAlign, 'middle', 'lowercase valign maps to vAlign');

  const plainTb = nodes.find((n) => n.id === 'tb_plain');
  assert.equal(plainTb.kind, 'textbox');
  assert.equal(plainTb.text.vAlign, 'bottom');

  const flexChild = nodes.find((n) => n.id === 'f_child');
  assert.equal(flexChild.box.yPx, 150, 'flex.alignItems="center" centers 40px child inside 100px row (y=120+30)');

  // Check 3 repeat group items sit at distinct non-overlapping x positions!
  const item0Lbl = nodes.find((n) => n.id === 'rep_group__item_0__lbl');
  const item1Lbl = nodes.find((n) => n.id === 'rep_group__item_1__lbl');
  const item2Lbl = nodes.find((n) => n.id === 'rep_group__item_2__lbl');
  assert.ok(item1Lbl.box.xPx > item0Lbl.box.xPx + 250, 'repeat group item 1 must translate right of item 0');
  assert.ok(item2Lbl.box.xPx > item1Lbl.box.xPx + 250, 'repeat group item 2 must translate right of item 1');

  // Check repeat inherits contract inlineStyles (**em** -> #C41E24, ==hl== -> #FEF08A)
  const emRun = item0Lbl.text.sourceParagraphs[0].runs.find((r) => r.text === '重点');
  assert.equal(emRun?.color?.hex6, '#C41E24', 'repeat inherits contract inlineStyles.em color');
  const hlRun = item1Lbl.text.sourceParagraphs[0].runs.find((r) => r.text === '高亮');
  assert.equal(hlRun?.highlight?.hex6, '#FEF08A', 'repeat inherits contract inlineStyles.hl highlight');

  // Check column repeat layers items stack vertically
  const row0Bg = nodes.find((n) => n.id === 'rep_col__item_0__bg');
  const row1Bg = nodes.find((n) => n.id === 'rep_col__item_1__bg');
  assert.ok(row1Bg.box.yPx >= row0Bg.box.yPx + 90, 'column repeat layers item 1 stacks below item 0');

  // Check global macro group did NOT fly off canvas
  const pyrNodes = nodes.filter((n) => n.id.startsWith('macro_pyr'));
  assert.ok(pyrNodes.length >= 2);
  for (const pn of pyrNodes) {
    assert.ok(pn.box.xPx >= 590 && pn.box.xPx + pn.box.wPx <= 1280, `pyramid macro node ${pn.id} stays inside canvas`);
  }
});

test('ADR-031: resolveTrackSizes object tracks, colSpan-safe table normalization & placeholder:true override', () => {
  const tracks = resolveTrackSizes([{ width: 120 }, { width: 80 }, { width: 180 }, { width: 820 }], 1200, 0);
  assert.deepEqual(tracks, [120, 80, 180, 820]);

  const fakeImg = { width: 800, height: 600, contentType: 'image/png', ext: 'png', hash: 'abc', bytes: new Uint8Array([1, 2, 3]) };
  const mediaAssets = new Map([['photo.png', fakeImg]]);

  const deck = resolveDeckToSceneGraph({
    contract: BASE_CONTRACT,
    mediaAssets,
    slides: [{
      schemaVersion: '2.3',
      slideIndex: 1,
      slotBindings: {
        heroImg: 'photo.png',
        tbl: {
          headers: ['列A', '列B', '列C', '列D'],
          rows: [['1', '2', '3', '4']],
        },
        mergedTbl: {
          headers: [{ text: '项目' }, { text: '上半年', colSpan: 2 }],
          rows: [['预算', '100', '200']],
        },
      },
      nodes: [
        { id: 'img1', type: 'image', slot: 'heroImg', placeholder: true, rect: { x: 40, y: 40, w: 300, h: 200 } },
        {
          id: 't1',
          type: 'table',
          slot: 'tbl',
          rect: { x: 40, y: 260, w: 1000, h: 160 },
          columns: [{ width: 100 }, { width: 100 }, { width: 200 }, { width: 400 }, { width: 200 }],
        },
        {
          id: 't2',
          type: 'table',
          slot: 'mergedTbl',
          rect: { x: 40, y: 460, w: 900, h: 120 },
          columns: [200, 350, 350],
        },
      ],
    }],
  });

  const imgNode = deck.slides[0].nodes.find((n) => n.id === 'img1');
  assert.equal(Boolean(imgNode.isPlaceholder), false, 'explicit Stage 3B src binding overrides placeholder:true');
  assert.equal(imgNode.mediaHash, 'abc');

  const t1 = deck.slides[0].nodes.find((n) => n.id === 't1');
  assert.equal(t1.colWidthsPx.length, 4, 'excess 5th track trimmed to 4 actual columns');
  const sum1 = t1.colWidthsPx.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum1 - 1000) <= 1, `trimmed table rescales to fill box.wPx (got ${sum1})`);
  assert.ok(t1.colWidthsPx[3] > t1.colWidthsPx[0] * 3, 'proportioned { width } weights preserved (400 vs 100)');

  const t2 = deck.slides[0].nodes.find((n) => n.id === 't2');
  assert.equal(t2.colWidthsPx.length, 3, 'colSpan header keeps all 3 effective columns (does NOT truncate to headers.length=2)');
});

test('ADR-032: zero duplicate master footer, composite-surface chrome.footer auto-contrast (dark slide vs white-card-on-red slide) & CSS-angle gradient H02', async () => {
  const contract = {
    ...BASE_CONTRACT,
    brandLabel: 'TestBrand',
    chrome: {
      footer: {
        enabled: true,
        text: 'TestBrand · 2027 执行方案',
        color: '#64748B',
        borderTopColor: '#E2E8F0',
        showPageNumber: true,
      },
    },
  };

  const fakePhoto = { width: 1280, height: 400, contentType: 'image/png', ext: 'png', hash: 'ph1', bytes: new Uint8Array([137, 80, 78, 71]) };
  const deck = resolveDeckToSceneGraph({
    contract,
    mediaAssets: new Map([['bg_photo.png', fakePhoto]]),
    slides: [
      // Slide 1: dark crimson background -> footer must auto-flip to light color
      {
        schemaVersion: '2.3',
        slideIndex: 1,
        pageType: 'content',
        background: '#A81B20',
        nodes: [
          { id: 'footer_mark', type: 'textbox', rect: { x: 48, y: 60, w: 300, h: 40 }, paragraphs: [{ runs: [{ text: '不是页脚的标记', fontSize: 16, color: '#FFFFFF' }] }] },
        ],
      },
      // Slide 2: red background WITH white card covering footer zone (P05/P10 case!) -> footer MUST stay dark slate!
      {
        schemaVersion: '2.3',
        slideIndex: 2,
        pageType: 'content',
        background: '#C41E24',
        nodes: [
          { id: 'white_card', type: 'shape', isBackdrop: true, rect: { x: 24, y: 20, w: 1232, h: 696 }, fill: '#FDF8F6', radius: 12 },
          { id: 'body_t', type: 'textbox', rect: { x: 60, y: 60, w: 400, h: 50 }, paragraphs: [{ runs: [{ text: '正文标题', fontSize: 22, color: '#111827' }] }] },
        ],
      },
      // Slide 3: photo + left crimson opaque gradient scrim (P08 case) -> white left headline MUST pass H02!
      {
        schemaVersion: '2.3',
        slideIndex: 3,
        pageType: 'content',
        background: '#FFFFFF',
        nodes: [
          { id: 'hero_photo', type: 'image', src: 'bg_photo.png', isBackdrop: true, rect: { x: 0, y: 0, w: 1280, h: 360 } },
          {
            id: 'scrim',
            type: 'shape',
            isBackdrop: true,
            rect: { x: 0, y: 0, w: 1280, h: 360 },
            fill: {
              type: 'linear',
              angle: 90,
              stops: [
                { pos: 0, color: '#A81B20', alpha: 0.96 },
                { pos: 0.48, color: '#A81B20', alpha: 0.85 },
                { pos: 1, color: '#A81B20', alpha: 0.0 },
              ],
            },
          },
          {
            id: 'hero_title',
            type: 'textbox',
            rect: { x: 48, y: 180, w: 500, h: 70 },
            paragraphs: [{ align: 'left', runs: [{ text: '点位A 领章分桌', fontSize: 34, bold: true, color: '#FFFFFF' }] }],
          },
        ],
      },
    ],
  });

  // Slide 1: footer_mark did NOT suppress chrome.footer, and footer flipped to light on crimson
  const s1Footer = deck.slides[0].nodes.find((n) => n.id === '__chrome_footer__');
  assert.ok(s1Footer, 'footer_mark must NOT suppress __chrome_footer__');
  const s1Color = s1Footer.text.lines[0].runs[0].color;
  assert.ok(wcagContrastRatio(s1Color, resolveColorToRGBA('#A81B20', {})) >= 4.5, `dark slide footer must have high contrast (got ${s1Color.hex6})`);

  // Slide 2: white card on crimson -> footer stays dark slate (NOT white-on-white!)
  const s2Footer = deck.slides[1].nodes.find((n) => n.id === '__chrome_footer__');
  assert.ok(s2Footer);
  const s2Color = s2Footer.text.lines[0].runs[0].color;
  assert.ok(wcagContrastRatio(s2Color, resolveColorToRGBA('#FDF8F6', {})) >= 4.0, `white-card-on-red slide footer must stay dark (got ${s2Color.hex6})`);

  // Slide 3: P08-style photo + gradient scrim -> H02 passes!
  const health = await runV21HealthChecks({ resolvedDeck: deck, dirtySlideIndices: [3] });
  const h02 = health.checks.find((c) => c.check === 'H02_EXPLICIT_CONTRAST');
  assert.equal(h02.status, 'pass', `opaque left crimson scrim over photo must pass H02: ${h02.issues.join('; ')}`);

  // Compiled PPTX slideLayout2.xml must NOT emit duplicate master brandLabel / sldNum when chrome.footer is active
  const pptxBytes = await compileSceneGraphToPptx(deck, {
    mediaAssets: new Map([['bg_photo.png', fakePhoto]]),
    brandLabel: 'TestBrand',
    chrome: contract.chrome,
  });
  const zip = await readZip(pptxBytes);
  const layout2Xml = utf8Decode(zip.get('ppt/slideLayouts/slideLayout2.xml'));
  assert.ok(!layout2Xml.includes('Footer Brand') && !layout2Xml.includes('type="slidenum"'), 'slideLayout2.xml must suppress duplicate master footer when chrome.footer is active');
});

test('ADR-033: Stage 3A font-accurate slotBudgets, empty repeat budgets, ir-cache templateId fallback & 24-asset staggered routing', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-r5-adr33-'));
  try {
    const deckPath = path.join(tmpDir, 'deck.json');
    writeFileSync(deckPath, JSON.stringify(BASE_CONTRACT), 'utf8');
    const slideDir = path.join(tmpDir, 'slides', 'p08');
    mkdirSync(slideDir, { recursive: true });
    writeFileSync(
      path.join(slideDir, 'skeleton_brief.json'),
      JSON.stringify({ selectedTemplateId: 'CP_test_tpl_001', parallelItemHint: 4, refImageSlots: 2 }),
      'utf8',
    );
    const layoutPath = path.join(slideDir, 'layout.json');
    writeFileSync(
      layoutPath,
      JSON.stringify({
        schemaVersion: '2.3',
        pageId: 'p08',
        slideIndex: 8,
        nodes: [
          {
            id: 'h1',
            type: 'textbox',
            slot: 'title',
            rect: { x: 48, y: 40, w: 600, h: 70 },
            paragraphs: [{ runs: [{ text: '', fontSize: 38, bold: true, color: '#111827' }] }],
          },
          {
            id: 'cards',
            type: 'repeat',
            slot: 'items',
            layout: 'row',
            columns: 3,
            rect: { x: 48, y: 150, w: 1184, h: 360 },
            itemTemplate: {
              id: 'card',
              type: 'stack',
              children: [
                { id: 'c_title', type: 'textbox', subSlot: 'name', height: 40, paragraphs: [{ runs: [{ text: '', fontSize: 20, bold: true }] }] },
                { id: 'c_body', type: 'textbox', subSlot: 'desc', height: 120, paragraphs: [{ runs: [{ text: '', fontSize: 13 }] }] },
              ],
            },
            items: [],
          },
        ],
      }),
      'utf8',
    );

    const lockRes = await runLockLayout({ contractPath: deckPath, layoutPath, pageId: 'p08' });
    assert.equal(lockRes.ok, true);
    const lockDoc = JSON.parse(readFileSync(lockRes.lockPath, 'utf8'));
    assert.equal(lockDoc.selectedTemplateId, 'CP_test_tpl_001', 'falls back to skeleton_brief.json selectedTemplateId');

    const titleBudget = lockDoc.slotBudgets.find((s) => s.slot === 'title');
    assert.equal(titleBudget?.fontSizePt, 38, '3A empty headline reads real 38pt from sourceParagraphs (NOT 14pt)');
    const subBudget = lockDoc.slotBudgets.find((s) => s.slot === 'items.name');
    assert.equal(subBudget?.fontSizePt, 20, 'empty repeat emits virtual sub-slot budget at real 20pt');
    assert.ok(lockRes.warnings?.some((w) => w.includes('TEMPLATE_IMAGE_DROPPED')), 'warns when >=2 photo template drops to 0 image nodes');

    // 24-asset staggered routing
    const assets = Array.from({ length: 30 }, (_, i) => ({
      id: `asset_${String(i + 1).padStart(2, '0')}`,
      filename: `photo_${i + 1}.jpg`,
      path: `/fake/photo_${i + 1}.jpg`,
      category: 'landscape',
      usable: true,
      width: 1200,
      height: 800,
    }));
    const b1 = JSON.parse(buildContentOnlyBrief({ page: { pageId: 'p01', slideIndex: 1, title: '活动总览' }, assets, lockPath: 'l', dataPath: 'd' }));
    const b2 = JSON.parse(buildContentOnlyBrief({ page: { pageId: 'p02', slideIndex: 2, title: '现场互动' }, assets, lockPath: 'l', dataPath: 'd' }));
    assert.equal(b1.assets.length, 24, 'provides up to 24 usable assets instead of starving at 8');
    assert.notEqual(b1.assets[0].id, b2.assets[0].id, 'staggered rotation gives consecutive slides distinct top asset order');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ADR-034: single-source parseFidelityReport cleanPass priority, zero-P0 circuit breaker & >=70 floor', () => {
  const sha = 'a'.repeat(64);
  const cleanRound3 = `Render-SHA256: ${sha}\nRound: 3\nScore: 91/100\nP0: 0\n| 维度 | 得分 |\n|---|---|\n| 模板视觉还原 | 29 |\n| 全案风格统一 | 17 |\n| 文案口径一致 | 25 |\n| 零旧案脱敏 | 19 |\n`;
  for (const fn of [parseSharedFidelity, parseM5Fidelity]) {
    const r3 = fn(cleanRound3, { expectedRenderSha256: sha, requirePriorHistoryForRound2: true, hasPriorFailedReceipt: false });
    assert.equal(r3.passed, true, 'cleanPass (91/100, P0=0, Round=3) MUST pass even without prior failed receipt');
    assert.ok(r3.warnings?.some((w) => w.includes('90') && w.includes('91')), 'warns on rubric sum arithmetic mismatch');

    const p0Round2 = `Render-SHA256: ${sha}\nRound: 2\nScore: 82/100\nP0: 1\n`;
    const rP0 = fn(p0Round2, { expectedRenderSha256: sha, requirePriorHistoryForRound2: false });
    assert.equal(rP0.passed, false, 'Round 2 circuit breaker NEVER waives P0 > 0');

    const lowRound2 = `Render-SHA256: ${sha}\nRound: 2\nScore: 65/100\nP0: 0\n`;
    const rLow = fn(lowRound2, { expectedRenderSha256: sha, requirePriorHistoryForRound2: true, hasPriorFailedReceipt: true });
    assert.equal(rLow.passed, false, 'Round 2 circuit breaker enforces >= 70 floor');

    const okWaiver = `Render-SHA256: ${sha}\nRound: 2\nScore: 76/100\nP0: 0\n`;
    const rWaiver = fn(okWaiver, { expectedRenderSha256: sha, requirePriorHistoryForRound2: true, hasPriorFailedReceipt: true });
    assert.equal(rWaiver.passed, true);
    assert.equal(rWaiver.circuitBreakerUsed, true);
  }
});

test('ADR-035: cell-isolated cross-slide audit skips HH:MM clock times, validates composite ledgers & safe stem match', () => {
  const ledger = {
    '大屏扫码竞速': '180 人同步扫码，2 轮正式赛（每轮 30 秒）',
    '同桌破冰时长': '7 分钟',
  };

  // P05 table row boundary with \n + next row HH:MM timestamp -> ZERO false positive!
  const cleanRes = runCrossSlideAudit({
    metricsLedger: ledger,
    slides: [
      { pageId: 'P05', pageType: 'content', text: '20:25-20:40\n大屏扫码竞速（主持/音控）。\n20:40-20:48\n温情收官\n180 人参与 2 轮' },
      { pageId: 'P11', pageType: 'content', text: '同桌破冰仅需 7 分钟即可破冰' },
    ],
  });
  assert.equal(cleanRes.ok, true, `should not false-fail on next-row clock time: ${JSON.stringify(cleanRes.metricsConflicts)}`);

  // Real conflicts in BOTH composite ledger (120 人 != 180 人) AND safe stem match (同桌破冰 5 分钟 != 7 分钟)
  const conflictRes = runCrossSlideAudit({
    metricsLedger: ledger,
    slides: [
      { pageId: 'P05', pageType: 'content', text: '大屏扫码竞速共 120 人参与' },
      { pageId: 'P11', pageType: 'content', text: '同桌破冰仅需 5 分钟' },
    ],
  });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.metricsConflicts.length, 2);
});

test('ADR-036: all-scenario hue harmony (idiom-safe, zero white-bg logic penalty), tabular boost, M4 shared lock & M0 screen-assets', () => {
  // Idiom safety: non-color Chinese words NEVER misclassify hue
  assert.equal(detectHueFamilyFromVisualFields('小红书 种草 白皮书 金融 黑科技 蓝牙'), null);
  assert.equal(detectHueFamilyFromVisualFields('深红底 鎏金 国潮红金'), 'warm_red_gold');
  assert.equal(detectHueFamilyFromVisualFields('极简纯白 底色 黑白灰'), 'neutral_mono');

  // Chinese punctuation splitting
  const { rawTerms } = expandQueryTerms('《耍大牌》2.0：破冰「零折腾」');
  assert.ok(rawTerms.includes('耍大牌') && rawTerms.includes('零折腾'));

  const profile = resolveStyleProfile('event');
  // White-bg blue logic skeleton must NOT be penalized vs neutral under warm_red_gold target
  const blueWhiteLogic = scoreCandidateRecSys(
    { archetype: 'comparison_table', diagram_family: 'matrix', capacity_tier: 'tabular', stars: 4, image_slots: 0, text_slots: 6, background: '纯白底', tone_chrome: 'white:blue_accent', visual_traits: '白底 商务蓝 表格' },
    { profile, query: { capacityTier: 'tabular', targetHueFamily: 'warm_red_gold' }, mappedArchetype: 'comparison_table', pageNature: 'logic' },
  );
  const nonTableFiveCol = scoreCandidateRecSys(
    { archetype: 'matrix_grid', diagram_family: null, capacity_tier: 'rich', stars: 4, image_slots: 0, text_slots: 10, background: '纯白底', tone_chrome: 'white:red_accent', visual_traits: '白底 珊瑚红 5栏纯文' },
    { profile, query: { capacityTier: 'tabular', targetHueFamily: 'warm_red_gold' }, mappedArchetype: 'comparison_table', pageNature: 'logic' },
  );
  assert.ok(blueWhiteLogic.finalScore > nonTableFiveCol.finalScore + 10, `real table (${blueWhiteLogic.finalScore}) must decisively beat non-table red card (${nonTableFiveCol.finalScore})`);

  // M0 screen-assets + M4 shared lockPath & dirty asset blocking
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-r5-adr36-'));
  try {
    const imgGood = path.join(tmpDir, 'good.jpg');
    const imgDirty = path.join(tmpDir, 'dirty.jpg');
    writeFileSync(imgGood, 'fakejpg');
    writeFileSync(imgDirty, 'fakejpg');
    const manifestPath = path.join(tmpDir, 'asset_manifest.json');
    writeFileSync(manifestPath, JSON.stringify({
      assets: [
        { id: 'asset_01', filename: 'good.jpg', path: imgGood, category: 'landscape', width: 1200, height: 800, usable: true },
        { id: 'asset_02', filename: 'dirty.jpg', path: imgDirty, category: 'landscape', width: 1200, height: 800, usable: true },
      ],
    }), 'utf8');

    const screenRes = runScreenAssets({ manifestPath, drop: 'asset_02', reason: 'watermark' });
    assert.equal(screenRes.ok, true);
    assert.equal(screenRes.usableCount, 1);
    assert.ok(existsSync(screenRes.assetsSummaryPath));
    const summaryMd = readFileSync(screenRes.assetsSummaryPath, 'utf8');
    assert.ok(summaryMd.includes('good.jpg') && !summaryMd.includes('dirty.jpg'));

    // M4 validate-copy with shared lockPath via worker_plan.json
    const planPath = path.join(tmpDir, 'pages.json');
    writeFileSync(planPath, JSON.stringify({
      pages: [
        { pageId: 'p01', slideIndex: 1, title: '页一', imageSlotsNeeded: 1 },
        { pageId: 'p02', slideIndex: 2, title: '页二', imageSlotsNeeded: 1 },
      ],
    }), 'utf8');
    const leadDir = path.join(tmpDir, 'slides', 'p01');
    const childDir = path.join(tmpDir, 'slides', 'p02');
    mkdirSync(leadDir, { recursive: true });
    mkdirSync(childDir, { recursive: true });
    const sharedLock = path.join(leadDir, 'layout.lock.json');
    writeFileSync(sharedLock, JSON.stringify({
      allowedSlots: ['title', 'heroImg'],
      requiredSlots: ['title'],
      imageSlots: [{ slot: 'heroImg', id: 'img1' }],
    }), 'utf8');
    writeFileSync(path.join(tmpDir, 'worker_plan.json'), JSON.stringify({
      pageTasks: [
        { pageId: 'p01', lockPath: sharedLock },
        { pageId: 'p02', lockPath: sharedLock },
      ],
    }), 'utf8');
    // p01 leaves heroImg empty (warning-only, MUST NOT error); p02 references dirty asset_02 (MUST error!)
    writeFileSync(path.join(leadDir, 'data.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'p01', slots: { title: '干净页', heroImg: null } }), 'utf8');
    writeFileSync(path.join(childDir, 'data.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'p02', slots: { title: '共享锁页', heroImg: imgDirty } }), 'utf8');

    const vcDirty = runValidateCopy({ planPath, slidesDir: path.join(tmpDir, 'slides') });
    assert.equal(vcDirty.ok, false);
    assert.ok(vcDirty.errors.some((e) => e.includes('UNUSABLE_ASSET_REFERENCED')), `shared lockPath must catch dirty asset: ${vcDirty.errors.join('; ')}`);

    // Replace dirty with good -> now ok: true (empty heroImg on p01 stays warning-only!)
    writeFileSync(path.join(childDir, 'data.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'p02', slots: { title: '共享锁页', heroImg: imgGood } }), 'utf8');
    const vcClean = runValidateCopy({ planPath, slidesDir: path.join(tmpDir, 'slides') });
    assert.equal(vcClean.ok, true, `empty imageSlot must remain warning-only: ${vcClean.errors.join('; ')}`);
    assert.ok(vcClean.warnings.some((w) => w.includes('native replaceable placeholder')));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
