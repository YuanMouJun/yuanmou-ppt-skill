import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  compileSceneGraphToPptx,
  resolveDeckToSceneGraph,
  FontRegistry,
  mountPptxToCapsules,
  applyMountedDeckPatchAst,
  VALID_V3_ARCHETYPES,
  VALID_V3_DIAGRAM_FAMILIES,
} from '../packages/pptx-core/index.mjs';
import { readZip, utf8Decode } from '../packages/pptx-core/index.mjs';
import {
  normalizePageStructuralIntent,
  runProviderCli,
  resolveStyleProfile,
  scoreCandidateRecSys,
} from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { detectScenario, scoreScenarioAffinity } from '../packages/pptx-cli/src/shared/scenario-taxonomy.mjs';
import { runScreenAssets } from '../packages/pptx-cli/src/m0-intake/index.mjs';
import { buildContentOnlyBrief } from '../packages/pptx-cli/src/m3-capsule/workers.mjs';
import { runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';

test('ADR-057-1: normalizePageStructuralIntent re-infers ghost archetypes & invalid diagramFamily instead of querying 0 SQL rows', () => {
  const r1 = normalizePageStructuralIntent({
    pageId: 'add_a',
    pageType: 'content',
    archetype: 'three_column_cards',
    diagramFamily: 'three_column',
    title: '每桌幸运代表推选机制',
    topology: { nodeCount: 3, usesTable: false },
  });
  assert.equal(r1.archetype, 'matrix_grid');
  assert.equal(r1.diagramFamily, 'matrix');
  assert.ok(VALID_V3_ARCHETYPES.has(r1.archetype));
  assert.ok(VALID_V3_DIAGRAM_FAMILIES.has(r1.diagramFamily));

  const r2 = normalizePageStructuralIntent({
    pageId: 'add_b',
    pageType: 'content',
    archetype: 'two_column_compare',
    diagramFamily: 'two_col_custom',
    title: '两套热身玩法对比',
    topology: { nodeCount: 2, usesTable: false },
  });
  assert.equal(r2.archetype, 'comparison_table');
  assert.equal(r2.diagramFamily, 'comparison');

  const r3 = normalizePageStructuralIntent({
    pageId: 'p05',
    pageType: 'content',
    archetype: 'timeline',
    diagramFamily: 'timeline',
    title: '晚宴全流程玩法时间轴',
    topology: { nodeCount: 7, usesTable: false },
  });
  assert.equal(r3.archetype, 'event_rundown');
  assert.equal(r3.diagramFamily, 'timeline');
  assert.notEqual(r3.capacityTier, 'tabular');
});

test('ADR-057-2: scenario-taxonomy & recsys reject competing ecommerce/PR/investment decks under event scenario', () => {
  const eventScen = detectScenario('新年晚宴联欢活动策划', 'event');
  assert.equal(eventScen?.id, 'event');

  // Competing decks with single strong competing signals must be flagged as competingScenario (never neutral)
  for (const fname of [
    '2024某服饰品牌小红书营销方案.pptx',
    '2024某漫展招商方案.pptx',
    '2023某运动品牌天猫超级品牌日方案.pptx',
    '2025某品牌全域营销手册.pptx',
    '某科技品牌P系列公关传播全案.pptx',
  ]) {
    const info = scoreScenarioAffinity(fname, 'event');
    assert.ok(info.competingScenario !== null, `Expected competingScenario for "${fname}", got ${JSON.stringify(info)}`);
    assert.ok(info.affinity < 0.45, `Expected low affinity for "${fname}", got ${info.affinity}`);
  }

  // Ambiguous filename ("汽车品牌京东开业方案") must NOT earn sameScenarioMatch under event
  const eventProfile = resolveStyleProfile('event');
  const jdOpenScore = scoreCandidateRecSys(
    {
      slide_id: 'CP_jd_open',
      deck_hash: 'h_jd',
      file_name: '某汽车品牌京东开业方案.pptx',
      business_topic: '京东整车开店账号企业及品牌三类资质清单',
      page_type: 'content',
      archetype: 'matrix_grid',
      stars: 4,
      transferability: 'adaptable',
    },
    { query: { pageType: 'content', archetype: 'matrix_grid', scenario: 'event' }, profile: eventProfile, activeScenario: eventScen },
  );
  assert.equal(jdOpenScore.sameScenarioMatch, false);

  // True event deck still earns sameScenarioMatch
  const trueEventScore = scoreCandidateRecSys(
    {
      slide_id: 'CP_true_event',
      deck_hash: 'h_ev',
      file_name: '2027新春晚宴联欢活动策划方案.pptx',
      business_topic: '晚宴互动环节与流程安排',
      page_type: 'content',
      archetype: 'matrix_grid',
      stars: 4,
      transferability: 'adaptable',
    },
    { query: { pageType: 'content', archetype: 'matrix_grid', scenario: 'event' }, profile: eventProfile, activeScenario: eventScen },
  );
  assert.equal(trueEventScore.sameScenarioMatch, true);
});

test('ADR-057-3: batch-search --keep retains user-pinned candidates side-by-side with fresh options during reselection', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr057_keep_'));
  try {
    const dbPath = path.join(tmp, 'test_idx.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        physical_page INTEGER,
        file_name TEXT,
        page_type TEXT,
        business_purpose TEXT,
        archetype TEXT,
        diagram_family TEXT,
        capacity_tier TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        aesthetic_tier INTEGER,
        transferability TEXT,
        tone_chrome TEXT,
        business_topic TEXT,
        raw_title TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        background TEXT,
        visual_traits TEXT,
        page_status TEXT
      );
    `);
    const ins = db.prepare(`
      INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    for (let i = 1; i <= 6; i++) {
      ins.run(
        `CP_TL_0${i}`,
        `deck_hash_0${i}`,
        5,
        `2026新春活动策划方案_${i}.pptx`,
        '正文页',
        '策略规划',
        'event_rundown',
        'timeline',
        'balanced',
        0,
        6,
        5 - Math.floor((i - 1) / 2),
        'universal',
        'light:clean',
        '活动流程时间轴安排',
        `活动流程时间轴方案${i}`,
        `横向时间轴节点布局${i}`,
        '白底红金简约',
        'light',
        '红金',
        '可核',
      );
    }
    db.close();

    const planPath = path.join(tmp, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'event',
      pages: [{
        pageId: 'p05',
        slideIndex: 5,
        pageType: 'content',
        pageRole: '策略规划',
        archetype: 'timeline',
        diagramFamily: 'timeline',
        title: '活动全流程时间轴',
        topology: { nodeCount: 6, usesTable: false },
      }],
    }, null, 2));

    const jsonOut = path.join(tmp, 'batch_candidates.json');
    const boardOut = path.join(tmp, 'board.html');

    // Round 1: pick 3 initial candidates
    await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--scenario', 'event',
      '--limit', '3',
      '--no-previews',
      '--out', jsonOut,
      '--board', boardOut,
    ]);
    const r1 = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
    const r1Ids = r1.pages[0].candidates.map((c) => c.slideId);
    assert.equal(r1Ids.length, 3);

    // Round 2: user keeps first 2 cards and refreshes the rest via --reselect-from + --keep
    const selPath = path.join(tmp, 'selections.json');
    fs.writeFileSync(selPath, JSON.stringify({ lockedShell: {}, selected: {}, reselect: ['p05'] }, null, 2));

    await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--scenario', 'event',
      '--reselect-from', selPath,
      '--keep', `p05:${r1Ids[0]},p05:${r1Ids[1]}`,
      '--no-previews',
      '--out', jsonOut,
      '--board', boardOut,
    ]);
    const r2 = JSON.parse(fs.readFileSync(jsonOut, 'utf8'));
    const r2Cands = r2.pages[0].candidates;
    const r2Ids = r2Cands.map((c) => c.slideId);

    // Both kept cards stay pinned at front; dropped 3rd card is excluded; fresh cards fill remaining slots
    assert.equal(r2Ids[0], r1Ids[0]);
    assert.equal(r2Ids[1], r1Ids[1]);
    assert.equal(r2Cands[0].pinnedByUser, true);
    assert.equal(r2Cands[1].pinnedByUser, true);
    assert.ok(!r2Ids.includes(r1Ids[2]), `Rejected card ${r1Ids[2]} should be excluded`);
    assert.ok(r2Ids.length >= 4, `Expected >=4 cards (2 kept + >=2 fresh), got ${r2Ids.length}`);
    assert.equal(new Set(r2Ids).size, r2Ids.length, 'Pinned + fresh candidates must not duplicate');

    const html = fs.readFileSync(boardOut, 'utf8');
    assert.ok(html.includes('[保留候选]') || html.includes('[Pinned]'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-057-4: mountedSkin.zeroPaddedPageNum emits static 05 page footer & renumberStatic aligns deck zero-padding', async () => {
  const fontRegistry = new FontRegistry();
  const baseContract = {
    schemaVersion: '2.3',
    brandLabel: 'TEST',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', surface: '#FFF7F5', textPrimary: '#1F1716', textMuted: '#6B5A57', accent1: '#D92332', border: '#E2E8F0' },
    chrome: { footer: { text: '', showPageNumber: true, skipPageTypes: ['cover', 'section', 'ending'] } },
  };
  const sampleSlides = [{
    schemaVersion: '2.3',
    pageId: 'p05',
    slideIndex: 5,
    pageType: 'content',
    nodes: [{ id: 't1', type: 'textbox', rect: { x: 80, y: 80, w: 600, h: 60 }, paragraphs: [{ runs: [{ text: '测试标题', fontSize: 28, color: '#1F1716' }] }] }],
  }];

  // Normal new deck keeps dynamic slidenum field
  const normalResolved = resolveDeckToSceneGraph({ contract: baseContract, slides: sampleSlides, fontRegistry });
  const normalBytes = await compileSceneGraphToPptx(normalResolved, { suppressMasterFooter: true });
  const normalEntries = await readZip(normalBytes);
  const normalSldXml = utf8Decode(normalEntries.get('ppt/slides/slide1.xml'));
  assert.ok(normalSldXml.includes('type="slidenum"'), 'Normal deck must preserve dynamic slidenum field');

  // Mounted deck with zeroPaddedPageNum: true emits static "05" without slidenum field
  const zpResolved = resolveDeckToSceneGraph({
    contract: { ...baseContract, mountedSkin: { zeroPaddedPageNum: true } },
    slides: sampleSlides,
    fontRegistry,
  });
  const zeroPadBytes = await compileSceneGraphToPptx(zpResolved, { suppressMasterFooter: true });
  const zpEntries = await readZip(zeroPadBytes);
  const zpSldXml = utf8Decode(zpEntries.get('ppt/slides/slide1.xml'));
  assert.ok(!zpSldXml.includes('type="slidenum"'), 'zeroPaddedPageNum slide must omit dynamic slidenum so PowerPoint/LO keeps 05');
  assert.ok(zpSldXml.includes('>05<'), 'zeroPaddedPageNum slide must contain static 05 text');

  // renumberStatic detects deck-wide zero-padding ("04") and zero-pads single-digit "5" -> "02"
  const deckResolved = resolveDeckToSceneGraph({
    contract: { ...baseContract, chrome: { footer: { showPageNumber: false } } },
    slides: [
      {
        schemaVersion: '2.3',
        pageId: 'p01',
        slideIndex: 1,
        pageType: 'content',
        nodes: [
          { id: 't1', type: 'textbox', rect: { x: 80, y: 80, w: 600, h: 60 }, paragraphs: [{ runs: [{ text: '第一页', fontSize: 24, color: '#1F1716' }] }] },
          { id: 'pn1', type: 'textbox', rect: { x: 1180, y: 670, w: 60, h: 30 }, paragraphs: [{ runs: [{ text: '04', fontSize: 10, color: '#666666' }] }] },
        ],
      },
      {
        schemaVersion: '2.3',
        pageId: 'p02',
        slideIndex: 2,
        pageType: 'content',
        nodes: [
          { id: 't2', type: 'textbox', rect: { x: 80, y: 80, w: 600, h: 60 }, paragraphs: [{ runs: [{ text: '第二页', fontSize: 24, color: '#1F1716' }] }] },
          { id: 'pn2', type: 'textbox', rect: { x: 1180, y: 670, w: 60, h: 30 }, paragraphs: [{ runs: [{ text: '5', fontSize: 10, color: '#666666' }] }] },
        ],
      },
    ],
    fontRegistry,
  });
  const deckBytes = await compileSceneGraphToPptx(deckResolved, { suppressMasterFooter: true });
  const mounted = await mountPptxToCapsules(deckBytes);
  const rep = applyMountedDeckPatchAst(mounted, { renumberStatic: true });
  assert.deepEqual(
    rep.renumbered.map((r) => [r.pageId, r.to]),
    [['p01', '01'], ['p02', '02']],
  );
});

test('ADR-057-5: 3-tier asset contract (brand_clean / reference_demo / drop) flows cleanly across M0, M3, and M4', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr057_assets_'));
  try {
    const imgClean = path.join(tmp, 'venue_clean.jpg');
    const imgDemo = path.join(tmp, 'game_demo.jpg');
    const imgDrop = path.join(tmp, 'pure_text_card.jpg');
    for (const p of [imgClean, imgDemo, imgDrop]) fs.writeFileSync(p, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const manifestPath = path.join(tmp, 'asset_manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify({
      schemaVersion: '2.3',
      assets: [
        { id: 'asset_01', filename: 'venue_clean.jpg', path: imgClean, category: 'landscape', width: 1280, height: 720, usable: true },
        { id: 'asset_02', filename: 'game_demo.jpg', path: imgDemo, category: 'landscape', width: 1080, height: 720, usable: true },
        { id: 'asset_03', filename: 'pure_text_card.jpg', path: imgDrop, category: 'portrait', width: 1080, height: 1440, usable: true },
      ],
    }, null, 2));

    const res = runScreenAssets({
      manifestPath,
      keep: 'asset_01',
      demo: 'asset_02',
      drop: 'asset_03',
      reason: 'pure_text_wall',
      notes: 'asset_01=主会场实拍;asset_02=桌游互动玩法实拍示意',
    });
    assert.equal(res.usableCount, 2);
    assert.equal(res.demoCount, 1);
    assert.equal(res.droppedCount, 1);

    const updated = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(updated.referenceDemoCount, 1);
    assert.equal(updated.assets[0].assetRole, 'brand_clean');
    assert.equal(updated.assets[1].assetRole, 'reference_demo');
    assert.equal(updated.assets[1].usable, true);
    assert.equal(updated.assets[2].usable, false);

    const summaryMd = fs.readFileSync(res.assetsSummaryPath, 'utf8');
    assert.ok(summaryMd.includes('[参考Demo·仅限示意槽]'));
    assert.ok(!summaryMd.includes('pure_text_card.jpg'));

    // M3 workers brief: cover excludes reference_demo; content includes reference_demo with assetRole preserved
    const coverBrief = JSON.parse(buildContentOnlyBrief({
      page: { pageId: 'p01', slideIndex: 1, pageType: 'cover', title: '封面' },
      assets: updated.assets,
    }));
    assert.deepEqual(coverBrief.assets.map((a) => a.id), ['asset_01']);

    const contentBrief = JSON.parse(buildContentOnlyBrief({
      page: { pageId: 'p05', slideIndex: 5, pageType: 'content', title: '互动玩法' },
      assets: updated.assets,
    }));
    assert.ok(contentBrief.assets.some((a) => a.id === 'asset_02' && a.assetRole === 'reference_demo'));

    // M4 validate-copy blocks reference_demo on cover, allows it on content
    const planPath = path.join(tmp, 'pages.json');
    const slidesDir = path.join(tmp, 'slides');
    fs.mkdirSync(path.join(slidesDir, 'p01'), { recursive: true });
    fs.mkdirSync(path.join(slidesDir, 'p02'), { recursive: true });
    fs.writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'cover', title: '活动封面' },
        { pageId: 'p02', slideIndex: 2, pageType: 'content', title: '互动玩法示意' },
      ],
    }, null, 2));
    const lockObj = { imageSlots: [{ slot: 'heroImg', inRepeat: false }], textSlots: [{ slot: 'title', maxChars: 40 }] };
    fs.writeFileSync(path.join(slidesDir, 'p01', 'layout.lock.json'), JSON.stringify(lockObj));
    fs.writeFileSync(path.join(slidesDir, 'p02', 'layout.lock.json'), JSON.stringify(lockObj));
    fs.writeFileSync(path.join(slidesDir, 'p01', 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      slots: { title: '活动封面', heroImg: imgDemo },
    }));
    fs.writeFileSync(path.join(slidesDir, 'p02', 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slots: { title: '互动玩法示意', heroImg: imgDemo },
    }));

    const vc = runValidateCopy({ planPath, slidesDir, assetsPath: manifestPath });
    assert.equal(vc.ok, false);
    assert.ok(vc.errors.some((e) => e.includes('p01') && e.includes('DEMO_ASSET_ON_HERO_PAGE')));
    assert.ok(!vc.errors.some((e) => e.includes('p02') && e.includes('DEMO_ASSET_ON_HERO_PAGE')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
