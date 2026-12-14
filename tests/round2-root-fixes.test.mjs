import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  bindDataToLayout,
  compileSlideCapsule,
  FontRegistry,
  generateWireframePlaceholderPng,
  mergeSlotBindingParagraphs,
  parseXml,
  resolveDeckToSceneGraph,
  runV21HealthChecks,
  utf8Encode,
  validateChildOrder,
  validateSlideData,
  writeZip,
} from '../packages/pptx-core/index.mjs';
import { runCollectAssets } from '../packages/pptx-cli/src/m0-intake/index.mjs';
import { runValidatePlan, runSearchRefDecks } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import {
  buildSelectionBoardHtml,
  runProviderCli,
  searchSlidesV2,
} from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runBuildSlide, runLockLayout, runPackCapsules, runPlanWorkers } from '../packages/pptx-cli/src/m3-capsule/index.mjs';
import { runCrossSlideAudit } from '../packages/pptx-cli/src/shared/cross-slide-audit.mjs';

test('ADR-017 + ADR-038: Option 1 Boundary (Outer Box Locked, In-Box Typography Unlocked) & Full Typography Gene Inheritance', async () => {
  // 1. validateSlideData hard-blocks outer geometry/box/theme/highlight keys while unlocking in-box typography
  const badGeom = validateSlideData({
    pageId: 'p01',
    slots: { title: { text: 'Test', rect: { x: 10, y: 10, w: 100, h: 40 }, fill: '#FF0000', fontFamily: 'Comic Sans MS' } },
  });
  assert.equal(badGeom.ok, false);
  assert.ok(badGeom.errors.some((e) => e.includes('rect')));
  assert.ok(badGeom.errors.some((e) => e.includes('fill')));
  assert.ok(badGeom.errors.some((e) => e.includes('fontFamily')));

  const badRun = validateSlideData({
    pageId: 'p01',
    slots: { body: { paragraphs: [{ runs: [{ text: 'Sneaky', highlight: '#FFFF00' }] }] } },
  });
  assert.equal(badRun.ok, false);
  assert.ok(badRun.errors.some((e) => e.includes('highlight')));

  const goodInBoxTypo = validateSlideData({
    pageId: 'p01',
    slots: {
      title: { text: '2027 GALA DETAILS', fontSize: 22, bold: true, color: '#111827', align: 'left', vAlign: 'middle' },
      body: { paragraphs: [{ text: '行距与字重精调', fontSize: 14, lineHeight: 1.35, italic: false }] },
    },
  });
  assert.equal(goodInBoxTypo.ok, true, `In-box typography must be allowed under ADR-038: ${JSON.stringify(goodInBoxTypo.errors)}`);

  const goodSemantic = validateSlideData({
    pageId: 'p01',
    slots: {
      title: '打造**核心增长**==飞轮==',
      body: { runs: [{ text: '全员覆盖 ' }, { text: '180人', role: 'num' }] },
    },
  });
  assert.equal(goodSemantic.ok, true, `Semantic role/markup must be allowed: ${JSON.stringify(goodSemantic.errors)}`);

  // 2. Semantic markup + auto-colon lead + minimalist highlight fallback guard
  const baseLeadParas = [{
    align: 'left',
    runs: [
      { text: '领词：', fontSize: 15, bold: true, color: '#8E0E1A' },
      { text: '正文模板', fontSize: 14, bold: false, color: '#334155' },
    ],
  }];
  const autoSplit = mergeSlotBindingParagraphs(baseLeadParas, '破冰原则：零强迫才艺，桌桌都能玩');
  assert.equal(autoSplit[0].runs.length, 2);
  assert.equal(autoSplit[0].runs[0].text, '破冰原则：');
  assert.equal(autoSplit[0].runs[0].bold, true);
  assert.equal(autoSplit[0].runs[0].color, '#8E0E1A');
  assert.equal(autoSplit[0].runs[1].text, '零强迫才艺，桌桌都能玩');
  assert.equal(autoSplit[0].runs[1].bold, false);

  // Minimalist template (no `hl` defined) -> `==text==` MUST NOT invent yellow highlight; falls back to `em`
  const minTemplate = [{ runs: [{ text: '', fontSize: 16, color: '#0F172A' }] }];
  const minBound = mergeSlotBindingParagraphs(minTemplate, '克制==重点==与*斜体*，算式 3 * 4 == 12 不误触发', {
    em: { bold: true, color: '#8E0E1A' },
  });
  assert.ok(minBound[0].runs.some((r) => r.text === '重点' && r.bold === true && r.color === '#8E0E1A' && !r.highlight));
  assert.ok(minBound[0].runs.some((r) => r.text === '斜体' && r.italic === true));
  assert.ok(minBound[0].runs.some((r) => r.text.includes('3 * 4 == 12')));

  // Rich highlight template -> emits valid ECMA-376 <a:highlight> + strike + cap + fontWeight
  const contract = {
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#C8102E' },
    fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
    safeArea: { top: 40, right: 48, bottom: 40, left: 48 },
  };
  const layout = {
    schemaVersion: '2.3',
    pageId: 'p01',
    slideIndex: 1,
    inlineStyles: {
      hl: { bold: true, highlight: '#FEF08A', color: '#111827' },
      num: { fontSize: 24, fontWeight: 700, color: 'theme:accent1' },
    },
    nodes: [
      {
        id: 't1',
        type: 'textbox',
        slot: 'headline',
        rect: { x: 64, y: 80, w: 900, h: 90 },
        paragraphs: [{ runs: [{ text: '', fontSize: 20, fontWeight: 600, cap: 'all', strike: true, color: '#111827' }] }],
      },
      {
        id: 'tbl1',
        type: 'table',
        slot: 'matrix',
        rect: { x: 64, y: 200, w: 900, h: 240 },
        headerFill: '#C8102E',
        headerStyle: { color: '#FFFFFF', bold: true, fontSize: 13 },
        firstColStyle: { bold: true, color: '#111827', fontSize: 12 },
        cellStyle: { color: '#334155', fontSize: 12 },
      },
    ],
  };
  const bound = bindDataToLayout(layout, {
    slots: {
      headline: '聚焦==核心动作==加速落地',
      matrix: {
        headers: ['阶段', '动作', '负责'],
        rows: [
          ['蓄水', '开放打卡', '外场组'],
          ['破冰', '桌长领衔', '主持组'],
        ],
      },
    },
  });
  const resolved = resolveDeckToSceneGraph({ contract, slides: [bound], fontRegistry: new FontRegistry() });
  const capsule = await compileSlideCapsule(resolved.slides[0], { pageId: 'p01' });
  assert.ok(capsule.slideXml.includes('<a:highlight>'), 'Compiled OOXML must emit native <a:highlight>');
  assert.ok(capsule.slideXml.includes('cap="all"'), 'Compiled OOXML must preserve cap="all"');
  assert.ok(capsule.slideXml.includes('strike="sngStrike"'), 'Compiled OOXML must preserve strike');
  const parsedXml = parseXml(capsule.slideXml);
  assert.deepEqual(validateChildOrder(parsedXml), [], 'ECMA-376 child ordering must stay 100% valid with <a:highlight>');

  // Verify table did NOT invent zebra stripeFill when layout.json omitted stripeFill
  const tableNode = resolved.slides[0].nodes.find((n) => n.kind === 'table');
  const bodyCellRow2 = tableNode.cells.find((c) => c.row === 2 && c.col === 1);
  assert.ok(!bodyCellRow2.fill || bodyCellRow2.fill.kind === 'none', 'Table without layout stripeFill must remain pure clean white/transparent');
});

test('ADR-017: Stage 3A lock-layout rejects unslotted copy, writes layout.lock.json & Stage 3B build-slide blocks LAYOUT_LOCK_TAMPERED', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_lock_gate_'));
  try {
    const workDir = path.join(tmp, 'work');
    const slideDir = path.join(workDir, 'slides', 'p05');
    await fs.mkdir(slideDir, { recursive: true });
    const deckPath = path.join(workDir, 'deck.json');
    await fs.writeFile(deckPath, JSON.stringify({
      schemaVersion: '2.3',
      brandLabel: 'DEMO',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#111827', textMuted: '#64748B', accent1: '#C8102E', border: '#E2E8F0' },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
      safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
      slidesDir: './slides',
      pageOrder: ['p05'],
    }), 'utf8');

    // 1. Dirty layout containing unslotted business copy must be blocked by lock-layout
    const layoutPath = path.join(slideDir, 'layout.json');
    await fs.writeFile(layoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p05',
      slideIndex: 5,
      nodes: [
        { id: 'leaked', type: 'textbox', rect: { x: 80, y: 120, w: 600, h: 60 }, text: '辅导员新春联欢会三大策划铁律必须严格执行', fontSize: 22 },
      ],
    }), 'utf8');
    const badLock = await runLockLayout({ contractPath: deckPath, layoutPath, pageId: 'p05' });
    assert.equal(badLock.ok, false);
    assert.equal(badLock.errorCode, 'UNSLOTTED_BUSINESS_COPY_IN_SKELETON');

    // 2. Clean slotted layout + repeat container locks cleanly and emits slotBudgets
    const cleanLayout = {
      schemaVersion: '2.3',
      pageId: 'p05',
      slideIndex: 5,
      nodes: [
        { id: 'h1', type: 'textbox', slot: 'title', rect: { x: 64, y: 60, w: 900, h: 52 }, paragraphs: [{ runs: [{ text: '', fontSize: 26, bold: true, color: '#111827' }] }] },
        {
          id: 'cards',
          type: 'repeat',
          slot: 'pillars',
          layout: 'row',
          columns: 3,
          gap: 20,
          rect: { x: 64, y: 160, w: 1152, h: 360 },
          itemTemplate: {
            id: 'card',
            type: 'shape',
            fill: '#F8FAFC',
            children: [
              { id: 'ct', type: 'textbox', subSlot: 'head', rect: { x: 16, y: 20, w: 300, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 20, bold: true, color: '#C8102E' }] }] },
              { id: 'cb', type: 'textbox', subSlot: 'desc', rect: { x: 16, y: 80, w: 300, h: 120 }, paragraphs: [{ runs: [{ text: '', fontSize: 13, color: '#334155' }] }] },
            ],
          },
        },
      ],
    };
    await fs.writeFile(layoutPath, JSON.stringify(cleanLayout, null, 2), 'utf8');
    const locked = await runLockLayout({ contractPath: deckPath, layoutPath, pageId: 'p05' });
    assert.equal(locked.ok, true, `lock-layout failed: ${JSON.stringify(locked)}`);
    assert.ok(existsSync(locked.lockPath));
    assert.ok(locked.allowedSlots.includes('title'));
    assert.ok(locked.allowedSlots.includes('pillars'));

    // 3. Stage 3B fills pure-text data.json with 4 parallel cards (elastic scaling +1!) -> compiles cleanly
    const dataPath = path.join(slideDir, 'data.json');
    await fs.writeFile(dataPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p05',
      slots: {
        title: '四大执行支柱清晰落地',
        pillars: [
          { head: '享', desc: '零折腾纯享快乐' },
          { head: '融', desc: '桌桌参与破壁垒' },
          { head: '安', desc: '安全底线大于好玩' },
          { head: '简', desc: '全流程轻量化控场' },
        ],
      },
    }), 'utf8');
    const builtOk = await runBuildSlide({ contractPath: deckPath, layoutPath, dataPath, pageId: 'p05', requireLock: true });
    assert.equal(builtOk.ok, true, `Locked Stage 3B build must succeed: ${JSON.stringify(builtOk)}`);

    // 4. Secretly tampering with layout.json in Stage 3B -> HARD BLOCKED with LAYOUT_LOCK_TAMPERED
    const tampered = { ...cleanLayout, nodes: [...cleanLayout.nodes, { id: 'ai_box', type: 'shape', rect: { x: 64, y: 540, w: 1152, h: 80 }, fill: '#FEF3C7' }] };
    await fs.writeFile(layoutPath, JSON.stringify(tampered, null, 2), 'utf8');
    const blocked = await runBuildSlide({ contractPath: deckPath, layoutPath, dataPath, pageId: 'p05', requireLock: true });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.errorCode, 'LAYOUT_LOCK_TAMPERED');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-018 (R1/R2/R3): Palette-adaptive placeholder PNG, H01 safeArea & tight-edge gate, and global chrome.footer auto-injection', async () => {
  // R1: Crimson cover background produces warm crimson-tinted placeholder (NOT hardcoded dark slate #1E293B = [30,41,59])
  const ph = await generateWireframePlaceholderPng({
    width: 320,
    height: 120,
    themeBgColor: '#8E0E1A',
    themeAccentColor: '#F59E0B',
  });
  assert.ok(ph.bgRgb[0] > 120 && ph.bgRgb[0] > ph.bgRgb[2] * 2, `Crimson bg must produce warm red tint, got ${ph.bgRgb}`);

  // R3: Global chrome.footer auto-injected on content slide and skipped on cover slide
  const contract = {
    schemaVersion: '2.3',
    brandLabel: '渊眸演示',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#0F172A', textMuted: '#64748B', accent1: '#C8102E' },
    fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
    safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
    chrome: {
      footer: {
        text: '2027 年度专场执行方案',
        showPageNumber: true,
        borderTopColor: '#E2E8F0',
        skipPageTypes: ['cover', 'section', 'ending'],
      },
    },
  };
  const resolved = resolveDeckToSceneGraph({
    contract,
    fontRegistry: new FontRegistry(),
    slides: [
      { pageId: 'p01_cover', slideIndex: 1, pageType: 'cover', nodes: [{ id: 't1', type: 'textbox', rect: { x: 80, y: 200, w: 600, h: 80 }, text: '封面大标', fontSize: 36 }] },
      { pageId: 'p02_body', slideIndex: 2, pageType: 'content', nodes: [{ id: 't2', type: 'textbox', rect: { x: 80, y: 120, w: 600, h: 60 }, text: '正文标题', fontSize: 22 }] },
      // R2: Slide invading bottom footer/safeArea zone (y=672, h=42 -> maxY=714)
      { pageId: 'p03_crowd', slideIndex: 3, pageType: 'content', nodes: [{ id: 'banner', type: 'shape', rect: { x: 64, y: 672, w: 1152, h: 42 }, fill: '#FEF3C7', text: '底部通栏越界撞页脚', fontSize: 13 }] },
    ],
  });
  assert.equal(resolved.slides[0].nodes.some((n) => n.id === '__chrome_footer__'), false, 'Cover must skip chrome.footer');
  assert.equal(resolved.slides[1].nodes.some((n) => n.id === '__chrome_footer__'), true, 'Content slide must auto-inject chrome.footer');
  assert.equal(resolved.slides[1].nodes.some((n) => n.id === '__chrome_page_num__'), true, 'Content slide must auto-inject page number');

  // R2: H01 catches p03_crowd bottom safeArea/footer crowding while p02_body passes
  const healthOk = await runV21HealthChecks({ resolvedDeck: resolved, dirtySlideIndices: [2] });
  assert.equal(healthOk.ok, true, `Clean content slide with auto footer should pass: ${JSON.stringify(healthOk.checks)}`);
  const healthBad = await runV21HealthChecks({ resolvedDeck: resolved, dirtySlideIndices: [3] });
  assert.equal(healthBad.ok, false, 'Banner at y=672..714 crowding footer must FAIL H01_SPATIAL_FIT');
  assert.ok(healthBad.failedChecks.includes('H01_SPATIAL_FIT'));
});

test('ADR-019: M0 --extract-outline extracts .pptx outline + external video links; --contact-sheet generates 4x4 PNG; workers.mjs filters usable:false', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m0_r2_'));
  try {
    const img1 = (await generateWireframePlaceholderPng({ width: 320, height: 180, label: 'CLEAN' })).bytes;
    const img2 = (await generateWireframePlaceholderPng({ width: 320, height: 180, label: 'DIRTY' })).bytes;
    const pptxBytes = await writeZip([
      { name: 'ppt/slides/slide1.xml', data: utf8Encode('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>2026 旧版活动回顾</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>') },
      { name: 'ppt/slides/_rels/slide1.xml.rels', data: utf8Encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/video" Target="file:///external/promo.mp4" TargetMode="External"/></Relationships>') },
      { name: 'ppt/media/image1.png', data: img1 },
    ]);
    const oldPptx = path.join(tmp, 'old.pptx');
    const extraDir = path.join(tmp, 'photos');
    await fs.mkdir(extraDir, { recursive: true });
    await fs.writeFile(oldPptx, pptxBytes);
    await fs.writeFile(path.join(extraDir, 'dirty.png'), img2);

    const manifestPath = path.join(tmp, 'work', 'asset_manifest.json');
    const res = await runCollectAssets({
      dirs: [extraDir],
      pptxFiles: [oldPptx],
      outPath: manifestPath,
      extractOutline: true,
      contactSheet: true,
    });
    assert.equal(res.totalCount, 2);
    assert.ok(res.outlinePath && existsSync(res.outlinePath));
    assert.equal(res.pptxOutlines[0].slides[0].title, '2026 旧版活动回顾');
    assert.equal(res.pptxOutlines[0].externalMediaWarnings.length, 1);
    assert.equal(res.contactSheets.length, 1);
    assert.ok(existsSync(res.contactSheets[0].path));

    // Mark dirty asset as usable: false and verify plan-workers excludes it from content_brief.json & omits M1 copy from skeleton_brief.json
    res.assets[1].usable = false;
    await fs.writeFile(manifestPath, JSON.stringify(res, null, 2), 'utf8');
    const planPath = path.join(tmp, 'work', 'pages.json');
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      pages: [{ pageId: 'p01', slideIndex: 1, pageType: 'content', title: '机密长文案标题不应泄露到3A骨架简报', bulletPoints: ['不应该出现在skeleton_brief的长文案'] }],
    }), 'utf8');
    runPlanWorkers({ planPath, assetsPath: manifestPath, outPath: path.join(tmp, 'work', 'worker_plan.json') });

    const skelBrief = JSON.parse(await fs.readFile(path.join(tmp, 'work', 'slides', 'p01', 'skeleton_brief.json'), 'utf8'));
    assert.equal(skelBrief.title, undefined, 'skeleton_brief.json must NOT contain M1 title/copy');
    assert.equal(skelBrief.bulletPoints, undefined, 'skeleton_brief.json must NOT contain M1 bulletPoints');

    const contentBrief = JSON.parse(await fs.readFile(path.join(tmp, 'work', 'slides', 'p01', 'content_brief.json'), 'utf8'));
    assert.equal(contentBrief.assets.length, 1, 'content_brief.json must exclude M0-flagged usable:false dirty assets');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-020: M1 validate-plan hard-enforces >=3 distinct reference decks on full decks, emits ref_decks_summary.md & audits headcount units', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m1_r2_'));
  try {
    const pages6 = Array.from({ length: 6 }, (_, i) => ({
      pageId: `p0${i + 1}`,
      slideIndex: i + 1,
      pageType: i === 0 ? 'cover' : 'content',
      pageRole: '策略规划',
      logicType: 'parallel',
      title: `第${i + 1}页策略`,
      topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 2, maxNestingDepth: 1, usesTable: false },
    }));
    const planPath = path.join(tmp, 'pages.json');

    // Only 2 reference decks -> MUST FAIL INSUFFICIENT_REF_DECKS
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: '活动策划',
      borrowedDecks: [
        { deckHash: '11111111aaaa', fileName: '方案A.pptx', usage: '骨架参考' },
        { deckHash: '22222222bbbb', fileName: '方案B.pptx', usage: '流程参考' },
      ],
      pages: pages6,
    }), 'utf8');
    const bad = runValidatePlan({ planPath });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes('INSUFFICIENT_REF_DECKS')));

    // 3 distinct reference decks + chapter structurePlan -> PASS & writes outline.md (no separate ref_decks_summary.md per ADR-043)
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: '活动策划',
      borrowedDecks: [
        { deckHash: '11111111aaaa', fileName: '方案A.pptx', usage: '骨架参考' },
        { deckHash: '22222222bbbb', fileName: '方案B.pptx', usage: '流程参考' },
        { deckHash: '33333333cccc', fileName: '方案C.pptx', usage: '破冰互动参考' },
      ],
      structurePlan: {
        mode: 'backbone_plus_graft',
        backboneDeckHash: '11111111aaaa',
        chapters: [
          { section: '01 活动总纲', sourceDeckHash: '11111111aaaa', sourceChapter: 'P02-P08 活动概述', adaptation: '保留受众定位与时间轴骨架' },
          { section: '02 破冰互动', sourceDeckHash: '33333333cccc', sourceChapter: 'P12-P20 互动环节', adaptation: '嫁接高参与破冰玩法' },
        ],
      },
      pages: pages6,
    }), 'utf8');
    const ok = runValidatePlan({ planPath });
    assert.equal(ok.ok, true, `Expected 3 distinct ref decks + structurePlan to pass: ${JSON.stringify(ok.errors)}`);
    assert.equal(ok.uniqueRefDecksCount, 3);
    assert.ok(ok.outlineMdPath && existsSync(ok.outlineMdPath));
    assert.equal(existsSync(path.join(tmp, 'ref_decks_summary.md')), false, 'ADR-043: no separate ref_decks_summary.md emitted');
    const outlineText = await fs.readFile(ok.outlineMdPath, 'utf8');
    assert.ok(outlineText.includes('## 方案章节骨架') && outlineText.includes('方案A'), 'outline.md must embed compact chapter-skeleton table');

    // Cross-slide audit catches headcount mismatch (`5人` vs `4人`) without false-positiving `5人` vs `5桌`
    const audit = runCrossSlideAudit({
      metricsLedger: { '总控统筹组': '5人' },
      slides: [
        { pageId: 'p06', pageType: 'content', title: '执行', text: '总控统筹组 5人，服务现场 5桌' },
        { pageId: 'p23', pageType: 'content', title: '复盘', text: '总控统筹组 4人负责收尾' },
      ],
    });
    assert.equal(audit.ok, false);
    assert.equal(audit.metricsConflicts.length, 1);
    assert.equal(audit.metricsConflicts[0].pageId, 'p23');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-021: M2 within-scenario calibration, hero tone exemption, Slot-1 1-5★ M1 pass-through, non-contiguous board header & toast UX', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m2_r2_'));
  try {
    const dbPath = path.join(tmp, 'test.db');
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
        diagram_family TEXT,
        aesthetic_tier INTEGER,
        has_logic_structure INTEGER,
        image_slots INTEGER,
        tone_chrome TEXT,
        background TEXT,
        visual_traits TEXT,
        transferability TEXT,
        preview_locator TEXT,
        preview_status TEXT,
        page_status TEXT
      );
      CREATE TABLE source_records (
        full_sha256 TEXT PRIMARY KEY,
        source_file_id TEXT
      );
    `);
    const p1 = path.join(tmp, 'CP_evt_low2.png');
    const p2 = path.join(tmp, 'CP_evt_3star.png');
    const p3 = path.join(tmp, 'CP_mkt_5star.png');
    const imgBytes = (await generateWireframePlaceholderPng({ width: 320, height: 180, label: 'TPL' })).bytes;
    await fs.writeFile(p1, imgBytes);
    await fs.writeFile(p2, imgBytes);
    await fs.writeFile(p3, imgBytes);

    const ins = db.prepare(`INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    // M1 borrowed 2★ event slide (must STILL pass through to Slot #1!)
    ins.run('CP_evt_low2', 'aaaa1111aaaa1111', '2026新春联欢年会执行方案.pptx', 1, '封面', '策略规划', '活动策划', '新春联欢主视觉', '封面', 'hero_statement', null, 2, 1, 1, 'dark:frameless', '深红底', '红金 喜庆 活动 年会', 'adaptable', p1, 'ok', 'ok');
    // 3★ dark crimson event cover (must NOT be killed by --tone light on cover!)
    ins.run('CP_evt_3star', 'bbbb2222bbbb2222', '2026春节游园嘉年华活动方案.pptx', 1, '封面', '策略规划', '活动策划', '游园活动封面', '封面', 'hero_statement', null, 3, 1, 1, 'dark:frameless', '深红底', '国潮 红金 活动 游园', 'adaptable', p2, 'ok', 'ok');
    // 5★ light Xiaohongshu marketing cover (competing scenario)
    ins.run('CP_mkt_5star', 'cccc3333cccc3333', '2026小红书达人种草大促投放方案.pptx', 1, '封面', '策略规划', '种草营销', '大促种草投放', '封面', 'hero_statement', null, 5, 1, 1, 'light:frameless', '白底', '小红书 种草 达人 电商', 'scene_specific', p3, 'ok', 'ok');
    db.prepare(`INSERT INTO source_records VALUES (?, ?)`).run('aaaa1111aaaa1111', 'src_file_001');
    db.close();

    // 1. M1 search-ref-decks exposes sourceFileId & boosts same-scenario event decks
    const m1Search = await runSearchRefDecks({ dbPath, query: '新春 年会 活动 封面', scenario: 'event', minPages: 1 });
    assert.equal(m1Search.decks[0].sourceFileId, 'src_file_001');

    // 2. M2 searchSlidesV2 on event cover with --tone light ranks 3★ dark event cover ABOVE 5★ light seeding cover!
    const m2Cover = searchSlidesV2(dbPath, {
      pageType: 'cover',
      scenario: 'event',
      preferredTonePolarity: 'light',
      archetype: 'hero_statement',
      limit: 3,
    });
    assert.equal(m2Cover.candidates[0].slideId, 'CP_evt_3star', 'Event 3★ dark cover must beat competing 5★ light seeding cover on hero cover');

    // 3. batch-search includes 2★ M1 borrowed slide on the board as demoted reference (ADR-026) while keeping high-craft 3★ event cover at default Slot #1
    const planPath = path.join(tmp, 'plan.json');
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: '活动策划',
      pages: [
        {
          pageId: 'p01_cover',
          slideIndex: 1,
          pageType: 'cover',
          title: '2027 新春联欢',
          borrowedFrom: { deckHash: 'aaaa1111aaaa1111', fileName: '2026新春联欢年会执行方案.pptx', physicalPage: 1, contentPageId: 'CP_evt_low2', borrowMode: 'whole_deck' },
        },
      ],
    }), 'utf8');
    const boardPath = path.join(tmp, 'board.html');
    const candPath = path.join(tmp, 'cands.json');
    await runProviderCli(['batch-search', '--plan', planPath, '--db', dbPath, '--scenario', 'event', '--tone', 'light', '--limit', '3', '--out', candPath, '--board', boardPath]);
    const candsDoc = JSON.parse(await fs.readFile(candPath, 'utf8'));
    assert.equal(candsDoc.pages[0].candidates[0].slideId, 'CP_evt_3star', 'ADR-026: 3★ event cover must hold default Slot #1 ahead of 2★ M1 reference');
    const m1Entry = candsDoc.pages[0].candidates.find((c) => c.slideId === 'CP_evt_low2');
    assert.ok(m1Entry && m1Entry.fromM1Reference === true && m1Entry.m1DemotedReference === true, 'ADR-026: 2★ M1 reference slide stays visible as demoted reference card');

    // 4. Non-contiguous sharedLayoutGroup renders `P3 / P7 / P13 / P20 共版选型` (NOT `P3–P20`) + toast/download UX
    const boardHtml = buildSelectionBoardHtml([
      { pageId: 'p03', slideIndex: 3, title: '篇章一', pageType: 'section', sharedLayoutGroup: 'sec', sharedGroupLabel: '章节过渡', sharedGroupMembers: ['p03', 'p07', 'p13', 'p20'], candidates: candsDoc.pages[0].candidates },
      { pageId: 'p07', slideIndex: 7, title: '篇章二', pageType: 'section', sharedLayoutGroup: 'sec', sharedGroupLabel: '章节过渡', sharedGroupMembers: ['p03', 'p07', 'p13', 'p20'], candidates: candsDoc.pages[0].candidates },
      { pageId: 'p13', slideIndex: 13, title: '篇章三', pageType: 'section', sharedLayoutGroup: 'sec', sharedGroupLabel: '章节过渡', sharedGroupMembers: ['p03', 'p07', 'p13', 'p20'], candidates: candsDoc.pages[0].candidates },
      { pageId: 'p20', slideIndex: 20, title: '篇章四', pageType: 'section', sharedLayoutGroup: 'sec', sharedGroupLabel: '章节过渡', sharedGroupMembers: ['p03', 'p07', 'p13', 'p20'], candidates: candsDoc.pages[0].candidates },
    ]);
    assert.ok(boardHtml.includes('P3 / P7 / P13 / P20 共版选型'), 'Non-contiguous shared group must list exact page numbers');
    assert.ok(!boardHtml.includes('P3–P20 共版选型'));
    assert.ok(boardHtml.includes('M1策略原页 · 仅参考 ★2'));
    assert.ok(boardHtml.includes('下载 selections.json') && boardHtml.includes('showToast'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-022: pack --prepare-audit exposes direct HD renderedPngPath on every compareSheets entry for fast M5 QA', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m5_hd_'));
  try {
    const workDir = path.join(tmp, 'work');
    const sDir = path.join(workDir, 'slides', 'p01');
    await fs.mkdir(sDir, { recursive: true });
    const deckPath = path.join(workDir, 'deck.json');
    await fs.writeFile(deckPath, JSON.stringify({
      schemaVersion: '2.3',
      brandLabel: 'TEST',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#2563EB' },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
      safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
      slidesDir: './slides',
      pageOrder: ['p01'],
    }), 'utf8');
    const layoutPath = path.join(sDir, 'layout.json');
    const dataPath = path.join(sDir, 'data.json');
    await fs.writeFile(layoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      slideIndex: 1,
      pageType: 'cover',
      nodes: [{ id: 't1', type: 'textbox', slot: 'title', rect: { x: 80, y: 200, w: 600, h: 80 }, text: 'Title', fontSize: 32, color: '#111827' }],
    }), 'utf8');
    await fs.writeFile(dataPath, JSON.stringify({ schemaVersion: '2.3', pageId: 'p01', slots: { title: '高清直读测试页' } }), 'utf8');

    const built = await runBuildSlide({ contractPath: deckPath, layoutPath, dataPath, pageId: 'p01', outPath: path.join(sDir, 'capsule.json') });
    assert.equal(built.ok, true);

    const prep = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: path.join(tmp, 'output', 'final.pptx'),
      prepareAudit: true,
      pdfOut: path.join(tmp, 'output', 'compare.pdf'),
    });
    assert.equal(prep.ok, true);
    assert.equal(prep.compareSheets.length, 1);
    assert.ok(prep.compareSheets[0].renderedPngPath && existsSync(prep.compareSheets[0].renderedPngPath), 'pack --prepare-audit must expose existing HD renderedPngPath');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
