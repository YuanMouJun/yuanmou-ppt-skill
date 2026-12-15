import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { deflateSync } from 'node:zlib';
import {
  computeLibreOfficeEffectiveOverflowPx,
  FontRegistry,
  layoutParagraphs,
  materializeSlidePlaceholdersAndAutoContrast,
  resolveColorToRGBA,
  resolveDeckToSceneGraph,
  runV21HealthChecks,
  wcagContrastRatio,
} from '../packages/pptx-core/index.mjs';
import { runScreenAssets } from '../packages/pptx-cli/src/m0-intake/index.mjs';
import { runLockLayout, runBuildSlidesFromWorkerPlan } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runPlanWorkers } from '../packages/pptx-cli/src/m3-capsule/workers.mjs';
import { runPlanCopyBatches, runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';

function makeSolidPng(w, h, r, g, b) {
  const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); return c >>> 0; });
  const crc32 = (buf) => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    t.copy(out, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([t, data])), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 3);
    raw[row] = 0;
    for (let x = 0; x < w; x++) { raw[row + 1 + x * 3] = r; raw[row + 2 + x * 3] = g; raw[row + 3 + x * 3] = b; }
  }
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
}

test('Round 12 (ADR-046): plan-copy-batches forwards briefPath + deckOutline + repeat origCharCount; validate-copy handles object title & bidirectional TOC', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-r12-copy-'));
  const workDir = path.join(tmp, 'YuanMouPPT');
  mkdirSync(path.join(workDir, 'slides', 'P01'), { recursive: true });
  mkdirSync(path.join(workDir, 'slides', 'P02'), { recursive: true });
  mkdirSync(path.join(workDir, 'slides', 'P03'), { recursive: true });

  writeFileSync(path.join(workDir, 'brief.md'), '# Client Brief\nFormal university annual event.\n', 'utf8');
  const deckPath = path.join(workDir, 'deck.json');
  writeFileSync(deckPath, JSON.stringify({
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#B91C1C' },
  }), 'utf8');

  const layoutP01 = {
    schemaVersion: '2.3',
    pageId: 'P01',
    slideIndex: 1,
    nodes: [
      { id: 't', type: 'textbox', slot: 'title', rect: { x: 48, y: 36, w: 600, h: 48 }, paragraphs: [{ runs: [{ text: '目录', fontSize: 28, bold: true }] }] },
      {
        id: 'list',
        type: 'repeat',
        slot: 'slot:items',
        rect: { x: 48, y: 120, w: 1180, h: 400 },
        layout: 'vertical',
        itemTemplate: {
          id: 'item_card',
          type: 'group',
          rect: { x: 0, y: 0, w: 1180, h: 80 },
          children: [
            { id: 'it_bg', type: 'shape', preset: 'roundRect', rect: { x: 0, y: 0, w: 1180, h: 80 }, fill: '#F8FAFC' },
            { id: 'it_lbl', type: 'textbox', subSlot: 'label', slotMeta: { origCharCount: 28, origLineCount: 1 }, rect: { x: 16, y: 16, w: 900, h: 44 }, paragraphs: [{ runs: [{ text: '章节名称', fontSize: 18 }] }] },
          ],
        },
        items: [{ label: '01 序章' }],
      },
    ],
  };
  const layoutP02 = {
    schemaVersion: '2.3',
    pageId: 'P02',
    slideIndex: 2,
    nodes: [
      { id: 't2', type: 'textbox', slot: 'title', slotMeta: { origCharCount: 12 }, rect: { x: 48, y: 120, w: 800, h: 64 }, paragraphs: [{ runs: [{ text: '章节标题', fontSize: 36, bold: true }] }] },
    ],
  };
  writeFileSync(path.join(workDir, 'slides', 'P01', 'layout.json'), JSON.stringify(layoutP01), 'utf8');
  writeFileSync(path.join(workDir, 'slides', 'P02', 'layout.json'), JSON.stringify(layoutP02), 'utf8');
  writeFileSync(path.join(workDir, 'slides', 'P03', 'layout.json'), JSON.stringify({ ...layoutP02, pageId: 'P03', slideIndex: 3 }), 'utf8');

  const lock1 = await runLockLayout({ contractPath: deckPath, layoutPath: path.join(workDir, 'slides', 'P01', 'layout.json'), pageId: 'P01' });
  await runLockLayout({ contractPath: deckPath, layoutPath: path.join(workDir, 'slides', 'P02', 'layout.json'), pageId: 'P02' });
  await runLockLayout({ contractPath: deckPath, layoutPath: path.join(workDir, 'slides', 'P03', 'layout.json'), pageId: 'P03' });

  // Verify repeat sub-slot origCharCount propagated into layout.lock.json!
  const lock1Doc = JSON.parse(readFileSync(lock1.lockPath, 'utf8'));
  const subBudget = lock1Doc.slotBudgets.find((b) => String(b.slot).includes('items.label'));
  assert.equal(subBudget?.origCharCount, 28, 'repeat sub-slot origCharCount must propagate to lock.slotBudgets');

  const planPath = path.join(workDir, 'pages.json');
  writeFileSync(planPath, JSON.stringify({
    schemaVersion: '2.3',
    deckScenario: 'event',
    copyPolicy: 'distill',
    pages: [
      { pageId: 'P01', slideIndex: 1, pageType: 'agenda', title: '活动目录' },
      { pageId: 'P02', slideIndex: 2, pageType: 'section', title: '02 全员破冰互动' },
      { pageId: 'P03', slideIndex: 3, pageType: 'section', title: '03 应急预案' },
    ],
  }), 'utf8');

  const batchRes = runPlanCopyBatches({ planPath, batchSize: 3 });
  const batch01 = JSON.parse(readFileSync(batchRes.batches[0].batchPath, 'utf8'));
  assert.equal(batch01.briefPath, path.join(workDir, 'brief.md'));
  assert.equal(batch01.deckOutline.length, 3);
  assert.match(batch01.deckOutline[1], /P02 \(section\): 02 全员破冰互动/);

  // TOC has abbreviated "02 全员破冰" (should match P02 object-formatted "02 全员破冰互动") but misses P03 "03 应急预案" (should error!)
  writeFileSync(path.join(workDir, 'slides', 'P01', 'data.json'), JSON.stringify({
    schemaVersion: '2.3',
    pageId: 'P01',
    slots: { title: '目录', items: [{ label: '02 全员破冰' }] },
  }), 'utf8');
  writeFileSync(path.join(workDir, 'slides', 'P02', 'data.json'), JSON.stringify({
    schemaVersion: '2.3',
    pageId: 'P02',
    slots: { title: { text: '02 全员破冰互动', fontSize: 32 } },
  }), 'utf8');
  writeFileSync(path.join(workDir, 'slides', 'P03', 'data.json'), JSON.stringify({
    schemaVersion: '2.3',
    pageId: 'P03',
    slots: { title: '03 应急预案' },
  }), 'utf8');

  const val = runValidateCopy({ planPath, slidesDir: path.join(workDir, 'slides') });
  assert.equal(val.ok, false, 'genuine TOC drift on P03 must fail validate-copy');
  assert.equal(val.errors.some((e) => e.includes('P02')), false, 'abbreviated TOC + object title on P02 must NOT false-fail');
  assert.equal(val.errors.some((e) => e.includes('P03')), true, 'unmatched P03 section must produce TOC drift error');
});

test('Round 12 (ADR-046): scenario-safe craft warnings (CLICHE_REPETITION >=3 vs 1x, META_NOTE_LEAK, NOTE_BRACKET_OVERUSE, DENSITY_OVER_TEMPLATE) & preserve exemption', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-r12-craft-'));
  const workDir = path.join(tmp, 'YuanMouPPT');
  const deckPath = path.join(workDir, 'deck.json');
  mkdirSync(workDir, { recursive: true });
  writeFileSync(deckPath, JSON.stringify({
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', text: '#111827', accent1: '#2563EB' },
  }), 'utf8');

  for (const pid of ['P01', 'P02', 'P03']) {
    const sDir = path.join(workDir, 'slides', pid);
    mkdirSync(sDir, { recursive: true });
    const lPath = path.join(sDir, 'layout.json');
    writeFileSync(lPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: pid,
      slideIndex: Number(pid.slice(1)),
      nodes: [
        { id: 'body', type: 'textbox', slot: 'body', slotMeta: { origCharCount: 45 }, rect: { x: 48, y: 48, w: 600, h: 420 }, paragraphs: [{ runs: [{ text: '正文', fontSize: 16 }] }] },
      ],
    }), 'utf8');
    await runLockLayout({ contractPath: deckPath, layoutPath: lPath, pageId: pid });
  }

  const planPath = path.join(workDir, 'pages.json');
  const writePlan = (copyPolicy) => writeFileSync(planPath, JSON.stringify({
    schemaVersion: '2.3',
    deckScenario: 'seeding',
    copyPolicy,
    pages: [
      { pageId: 'P01', slideIndex: 1, pageType: 'content', title: 'S1' },
      { pageId: 'P02', slideIndex: 2, pageType: 'content', title: 'S2' },
      { pageId: 'P03', slideIndex: 3, pageType: 'content', title: 'S3' },
    ],
  }), 'utf8');

  // 1x skincare "丝滑" -> zero CLICHE_REPETITION warning
  writePlan('distill');
  writeFileSync(path.join(workDir, 'slides', 'P01', 'data.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'P01', slots: { body: '面霜质地丝滑，涂抹后 3 秒吸收不粘枕头。' } }), 'utf8');
  writeFileSync(path.join(workDir, 'slides', 'P02', 'data.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'P02', slots: { body: '核心成分经临床测试保湿 24 小时。' } }), 'utf8');
  writeFileSync(path.join(workDir, 'slides', 'P03', 'data.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'P03', slots: { body: '首发期提供 15ml 旅行装试用。' } }), 'utf8');
  const cleanRes = runValidateCopy({ planPath, slidesDir: path.join(workDir, 'slides') });
  assert.equal(cleanRes.warnings.some((w) => w.includes('CLICHE_REPETITION')), false, '1x legitimate skincare 丝滑 must not warn');

  // 3x "丝滑" + parenthetical meta note + 2x 【...】 + >180-char text wall over 45-char template (ADR-049 raised floor 110 -> 180)
  const denseWall = '【设计亮点】红金主视觉方案（承接官方邀请函）【落地细节】现场分区导览动线清晰，入口设置合影打卡区、签到签语墙与轻互动体验角，主厅预留充足舞台前互动空间并配置专业灯光音响与主持流程协同，同时配备专职导览人员与应急备品保障包，确保入场签到、互动打卡、晚宴开场及抽奖领奖各环节衔接顺畅，全员参与无障碍，且全程体验丝滑流畅，让每位来宾都能轻松融入现场氛围并留下完整纪念回忆。';
  writeFileSync(path.join(workDir, 'slides', 'P01', 'data.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'P01', slots: { body: denseWall } }), 'utf8');
  writeFileSync(path.join(workDir, 'slides', 'P02', 'data.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'P02', slots: { body: '签到通道 30 秒丝滑通行。' } }), 'utf8');
  writeFileSync(path.join(workDir, 'slides', 'P03', 'data.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'P03', slots: { body: '晚宴转场节奏丝滑衔接。' } }), 'utf8');

  const warnRes = runValidateCopy({ planPath, slidesDir: path.join(workDir, 'slides') });
  assert.equal(warnRes.ok, true, 'craft checks are warning-only and must not false-block');
  assert.equal(warnRes.warnings.some((w) => w.includes('CLICHE_REPETITION') && w.includes('丝滑')), true);
  assert.equal(warnRes.warnings.some((w) => w.includes('META_NOTE_LEAK')), true);
  assert.equal(warnRes.warnings.some((w) => w.includes('NOTE_BRACKET_OVERUSE')), true);
  assert.equal(warnRes.warnings.some((w) => w.includes('DENSITY_OVER_TEMPLATE')), true);

  // Under copyPolicy: "preserve", all 4 craft warnings are exempt!
  writePlan('preserve');
  const preserveRes = runValidateCopy({ planPath, slidesDir: path.join(workDir, 'slides') });
  assert.equal(preserveRes.warnings.some((w) => /CLICHE_REPETITION|META_NOTE_LEAK|NOTE_BRACKET_OVERUSE|DENSITY_OVER_TEMPLATE/.test(w)), false);
});

test('Round 12 (ADR-046): footer auto-contrast works on BOTH dark #6D1B4B + JPEG (--replica) AND white #FFFFFF + dark PNG backdrop', async () => {
  const fontRegistry = new FontRegistry();
  const baseContract = {
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', text: '#1F1716', accent1: '#B91C1C' },
    chrome: { footer: { text: '2027 Annual Gala', color: 'auto', showPageNumber: true } },
  };

  // Case A: Dark slide background #6D1B4B + full-bleed JPEG backdrop + autoFix: false (--replica)
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const mediaA = new Map([['bg_jpg', { bytes: jpegBytes, contentType: 'image/jpeg', hash: 'h_jpg', width: 1280, height: 720 }]]);
  const deckA = resolveDeckToSceneGraph({
    contract: baseContract,
    slides: [{
      schemaVersion: '2.3',
      pageId: 'P04',
      slideIndex: 4,
      autoFix: false,
      background: '#6D1B4B',
      nodes: [{ id: 'bg', type: 'image', isBackdrop: true, src: 'bg_jpg', rect: { x: 0, y: 0, w: 1280, h: 720 } }],
    }],
    fontRegistry,
    mediaAssets: mediaA,
  });
  const matA = await materializeSlidePlaceholdersAndAutoContrast(deckA.slides[0], { contract: baseContract, mediaAssets: mediaA });
  const footerA = matA.slide.nodes.find((n) => n.id === '__chrome_footer__');
  const colA = footerA.text.lines[0].runs[0].color;
  const darkBgRgba = resolveColorToRGBA('#6D1B4B', {});
  assert.ok(wcagContrastRatio(colA, darkBgRgba) >= 3.5, `dark bg + JPEG backdrop footer must have light contrast, got ${colA.hex6}`);

  // Case B: White slide background #FFFFFF + solid dark PNG backdrop -> pixel luma must still flip footer to #FFFFFF!
  const darkPng = makeSolidPng(32, 32, 18, 22, 36);
  const mediaB = new Map([['bg_png', { bytes: darkPng, contentType: 'image/png', hash: 'h_png', width: 32, height: 32 }]]);
  const deckB = resolveDeckToSceneGraph({
    contract: baseContract,
    slides: [{
      schemaVersion: '2.3',
      pageId: 'P05',
      slideIndex: 5,
      autoFix: false,
      background: '#FFFFFF',
      nodes: [{ id: 'bg', type: 'image', isBackdrop: true, src: 'bg_png', rect: { x: 0, y: 0, w: 1280, h: 720 } }],
    }],
    fontRegistry,
    mediaAssets: mediaB,
  });
  const matB = await materializeSlidePlaceholdersAndAutoContrast(deckB.slides[0], { contract: baseContract, mediaAssets: mediaB });
  const footerB = matB.slide.nodes.find((n) => n.id === '__chrome_footer__');
  assert.equal(footerB.text.lines[0].runs[0].color.hex6, '#FFFFFF', 'dark PNG over white bg must still flip auto footer to white');
});

test('Round 12 (ADR-046): single-ruler LibreOffice CJK multi-line overflow + H01 rendered-text ink collision with ghost watermark exemption', async () => {
  const fontRegistry = new FontRegistry();
  const darkInk = resolveColorToRGBA('#111827', {});
  // Tight 6-line CJK block: nominal 1.25x = 6 * (16*4/3*1.25) = 160px fits 161px box, but LibreOffice +8% = 172.8px overflows by >11px!
  const cjkParas = Array.from({ length: 6 }, (_, i) => ({
    align: 'left',
    lineHeight: 1.25,
    runs: [{ text: `第${i + 1}条中文排版密度校准测试行`, fontSizePt: 16, bold: false, fontFamily: 'Inter', fontFamilyEA: 'PingFang SC', color: darkInk }],
  }));
  const tightLayout = layoutParagraphs(cjkParas, { x: 0, y: 0, w: 400, h: 161 }, 'top', fontRegistry);
  assert.equal(tightLayout.overflowPx, 0, 'nominal 1.25x fits 161px');
  assert.ok(computeLibreOfficeEffectiveOverflowPx(tightLayout) > 10, 'LibreOffice CJK ruler must catch >10px multi-line overflow');

  // Rendered-text ink collision: 36pt title in 36px box spills downward onto subtitle at y=80 (static AABB overlap = 0%!)
  const contract = { schemaVersion: '2.3', canvas: { widthPx: 1280, heightPx: 720 }, palette: { bg: '#FFFFFF', text: '#111827' } };
  const spillDeck = resolveDeckToSceneGraph({
    contract,
    slides: [{
      schemaVersion: '2.3',
      slideIndex: 1,
      autoFix: false,
      background: '#FFFFFF',
      nodes: [
        { id: 'headline', type: 'textbox', rect: { x: 48, y: 40, w: 600, h: 36 }, paragraphs: [{ runs: [{ text: '晚宴互动全景矩阵', fontSize: 36, bold: true, color: '#111827' }] }] },
        { id: 'subtitle', type: 'textbox', rect: { x: 48, y: 78, w: 600, h: 28 }, paragraphs: [{ runs: [{ text: '遵循黄金波浪节奏覆盖全场', fontSize: 14, color: '#475569' }] }] },
      ],
    }],
    fontRegistry,
  });
  const spillQa = await runV21HealthChecks({ resolvedDeck: spillDeck });
  assert.equal(spillQa.ok, false, 'H01 must fail when rendered headline ink spills onto subtitle');
  assert.equal(spillQa.checks[0].issues.some((m) => m.includes('rendered text collides')), true);

  // Ghost giant "01" watermark behind title must NOT false-fail H01!
  const watermarkDeck = resolveDeckToSceneGraph({
    contract,
    slides: [{
      schemaVersion: '2.3',
      slideIndex: 1,
      autoFix: false,
      background: '#FFFFFF',
      nodes: [
        { id: 'ghost_num', type: 'textbox', rect: { x: 48, y: 40, w: 120, h: 80 }, paragraphs: [{ runs: [{ text: '01', fontSize: 64, bold: true, color: '#E2E8F0', alpha: 0.25 }] }] },
        { id: 'real_title', type: 'textbox', rect: { x: 64, y: 64, w: 400, h: 44 }, paragraphs: [{ runs: [{ text: '第一章 策划定位', fontSize: 24, bold: true, color: '#111827' }] }] },
      ],
    }],
    fontRegistry,
  });
  const wmQa = await runV21HealthChecks({ resolvedDeck: watermarkDeck });
  assert.equal(wmQa.checks[0].issues.some((m) => m.includes('rendered text collides')), false, 'translucent giant watermark must not false-fail ink collision');
});

test('Round 12 (ADR-046): M0 screen-assets --notes-json annotates sceneNote & workers.mjs ranks matching sceneNote #1', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-r12-m0-'));
  const workDir = path.join(tmp, 'YuanMouPPT');
  mkdirSync(workDir, { recursive: true });

  const img1 = path.join(workDir, 'img_01.png');
  const img2 = path.join(workDir, 'img_02.png');
  writeFileSync(img1, makeSolidPng(16, 10, 200, 30, 30));
  writeFileSync(img2, makeSolidPng(16, 10, 30, 120, 200));

  const manifestPath = path.join(workDir, 'asset_manifest.json');
  writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: '2.3',
    assets: [
      { id: 'asset_01', filename: 'img_01.png', path: img1, category: 'landscape', width: 1600, height: 1000, usable: true },
      { id: 'asset_02', filename: 'img_02.png', path: img2, category: 'landscape', width: 1600, height: 1000, usable: true },
    ],
  }), 'utf8');

  const notesJson = path.join(workDir, 'asset_notes.json');
  writeFileSync(notesJson, JSON.stringify({
    asset_01: { sceneNote: '宴会厅外观全景实拍', sceneCategory: 'venue' },
    asset_02: { sceneNote: '红金心愿红包墙打卡现场', sceneCategory: 'checkin' },
  }), 'utf8');

  const screenRes = runScreenAssets({ manifestPath, notesJsonPath: notesJson });
  assert.equal(screenRes.annotatedCount, 2);
  const summaryMd = readFileSync(screenRes.assetsSummaryPath, 'utf8');
  assert.match(summaryMd, /红金心愿红包墙打卡现场/);

  // Now run plan-workers and verify page targeting "红包墙" ranks asset_02 #1 via sceneNote!
  const planPath = path.join(workDir, 'pages.json');
  const bpPath = path.join(workDir, 'deck_blueprint.json');
  const deckPath = path.join(workDir, 'deck.json');
  writeFileSync(deckPath, JSON.stringify({ schemaVersion: '2.3', canvas: { widthPx: 1280, heightPx: 720 }, palette: { bg: '#FFFFFF', text: '#111827' } }), 'utf8');
  writeFileSync(planPath, JSON.stringify({
    schemaVersion: '2.3',
    pages: [{ pageId: 'P08', slideIndex: 8, pageType: 'content', title: '序厅红包墙打卡方案', coreMessage: '红金心愿红包墙', imageSlotsNeeded: 1 }],
  }), 'utf8');
  writeFileSync(bpPath, JSON.stringify({
    schemaVersion: '2.3',
    slides: [{ pageId: 'P08', slideIndex: 8, pageType: 'content', title: '序厅红包墙打卡方案' }],
  }), 'utf8');

  runPlanWorkers({ planPath, blueprintPath: bpPath, assetsPath: manifestPath, contractPath: deckPath, outPath: path.join(workDir, 'worker_plan.json') });
  const brief = JSON.parse(readFileSync(path.join(workDir, 'slides', 'P08', 'content_brief.json'), 'utf8'));
  assert.equal(brief.assets[0].id, 'asset_02', 'workers.mjs must rank asset_02 #1 using sceneNote match');
  assert.equal(brief.assets[0].sceneNote, '红金心愿红包墙打卡现场');
});

test('Round 12 (ADR-046): build-slide --from-worker-plan supports selective --pages copy-only rebuild & enforces --require-lock', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-r12-batchbuild-'));
  const workDir = path.join(tmp, 'YuanMouPPT');
  const deckPath = path.join(workDir, 'deck.json');
  mkdirSync(workDir, { recursive: true });
  writeFileSync(deckPath, JSON.stringify({
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#B91C1C' },
  }), 'utf8');

  const pages = [];
  for (const [idx, pid] of [[1, 'P01'], [2, 'P02']]) {
    const sDir = path.join(workDir, 'slides', pid);
    mkdirSync(sDir, { recursive: true });
    const lPath = path.join(sDir, 'layout.json');
    const dPath = path.join(sDir, 'data.json');
    writeFileSync(lPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: pid,
      slideIndex: idx,
      nodes: [{ id: 't', type: 'textbox', slot: 'title', rect: { x: 48, y: 48, w: 600, h: 52 }, paragraphs: [{ runs: [{ text: '标题', fontSize: 28, bold: true }] }] }],
    }), 'utf8');
    writeFileSync(dPath, JSON.stringify({ schemaVersion: '2.3', pageId: pid, slots: { title: `精修标题 ${pid}` } }), 'utf8');
    await runLockLayout({ contractPath: deckPath, layoutPath: lPath, pageId: pid });
    pages.push({ pageId: pid, slideIndex: idx, layoutPath: lPath, dataPath: dPath, lockPath: path.join(sDir, 'layout.lock.json') });
  }
  const wpPath = path.join(workDir, 'worker_plan.json');
  writeFileSync(wpPath, JSON.stringify({ waves: [{ wave: 1, workers: [{ pages }] }] }), 'utf8');

  // Selective --pages P02 copy-only rebuild succeeds without waking M3
  const subRes = await runBuildSlidesFromWorkerPlan({ contractPath: deckPath, workerPlanPath: wpPath, pages: 'P02', requireLock: true });
  assert.equal(subRes.ok, true);
  assert.equal(subRes.totalPages, 1);
  assert.equal(subRes.builtCount, 1);

  // Tampering layout.json triggers LAYOUT_LOCK_TAMPERED cleanly
  writeFileSync(pages[0].layoutPath, `${readFileSync(pages[0].layoutPath, 'utf8')} `, 'utf8');
  const tamperRes = await runBuildSlidesFromWorkerPlan({ contractPath: deckPath, workerPlanPath: wpPath, pages: 'P01', requireLock: true });
  assert.equal(tamperRes.ok, false);
  assert.equal(tamperRes.failedPages[0].errorCode, 'LAYOUT_LOCK_TAMPERED');
});
