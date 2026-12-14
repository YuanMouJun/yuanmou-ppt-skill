// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';

import {
  DEFAULT_PUBLIC_TRIAL_BASE_URL,
  TRIAL_CLIENT_HEADER_NAME,
  TRIAL_CLIENT_HEADER_VALUE,
  createPublicTrialProvider,
  resolveDefaultDbPath,
  syncPublicTrialIndex,
} from '../packages/pptx-cli/src/shared/public-trial.mjs';
import {
  getReferenceDeckOutlinePureText,
  searchReferenceDecksPureText,
} from '../packages/pptx-cli/src/shared/strategy-deck-search.mjs';
import {
  lookupDeckShellSlides,
  runProviderCli,
  searchVisualShellsV2,
} from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { buildCohesiveCompanionPool } from '../packages/pptx-cli/src/m2-provider/companion-pool.mjs';
import { generateWireframePlaceholderPng } from '../packages/pptx-core/index.mjs';

function createAnonymizedTrialDb(dbPath, { withClusters = true } = {}) {
  const db = new DatabaseSync(dbPath);
  const clusterCols = withClusters ? 'deck_cluster_id TEXT, page_seq INTEGER,' : '';
  db.exec(`
    CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO metadata VALUES ('db_variant', '${withClusters ? 'curated_trial_v22_clusters' : 'curated_trial_v21_flat'}');
    CREATE TABLE pages (
      content_page_id TEXT PRIMARY KEY,
      preview_file TEXT NOT NULL,
      ${clusterCols}
      page_status TEXT,
      business_purpose TEXT,
      business_topic TEXT,
      page_type TEXT,
      layout TEXT,
      logic TEXT,
      visual_traits TEXT,
      background TEXT,
      text_slots INTEGER,
      image_slots INTEGER,
      raw_layout TEXT,
      raw_visual TEXT,
      diagram_family TEXT,
      search_text TEXT,
      archetype TEXT,
      transferability TEXT,
      capacity_tier TEXT,
      aesthetic_tier INTEGER,
      tone_chrome TEXT
    );
  `);

  const cols = [
    'content_page_id', 'preview_file',
    ...(withClusters ? ['deck_cluster_id', 'page_seq'] : []),
    'page_status', 'business_purpose', 'business_topic', 'page_type', 'layout', 'logic',
    'visual_traits', 'background', 'text_slots', 'image_slots', 'raw_layout', 'raw_visual',
    'diagram_family', 'search_text', 'archetype', 'transferability', 'capacity_tier',
    'aesthetic_tier', 'tone_chrome',
  ];
  const ins = db.prepare(`INSERT INTO pages (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);

  const add = (row) => {
    const vals = [
      row.cid, `${row.cid}.png`,
      ...(withClusters ? [row.cluster, row.seq] : []),
      '正常', row.purpose, row.topic, row.pageType, row.layout || '卡片', row.logic || '并列',
      row.traits, row.bg, row.textSlots ?? 4, row.imgSlots ?? 0,
      row.rawLayout || '结构化卡片', row.rawVisual || row.traits, row.diagram || null,
      `${row.topic} ${row.purpose} ${row.traits}`, row.arch || 'matrix_grid', row.trans || 'universal',
      row.cap || 'standard', row.stars ?? 4, row.tone || 'light:bordered',
    ];
    ins.run(...vals);
  };

  // Cluster A: Complete 3-piece + agenda + content (Red-Gold Festive Event)
  add({ cid: 'CP_A01', cluster: 'dk_aaa111222333', seq: 1, purpose: '封面', topic: '新春年会盛典策划', pageType: '封面', traits: '红金 国风 新春 喜庆', bg: '深红底', imgSlots: 1, arch: 'hero_statement', stars: 5, tone: 'dark:frameless' });
  add({ cid: 'CP_A02', cluster: 'dk_aaa111222333', seq: 2, purpose: '目录', topic: '新春年会盛典策划', pageType: '目录', traits: '红金 暖白 目录', bg: '米白底', imgSlots: 0, arch: 'hero_statement', stars: 4, tone: 'light:bordered' });
  add({ cid: 'CP_A03', cluster: 'dk_aaa111222333', seq: 3, purpose: '策略规划', topic: '新春年会盛典策划', pageType: '章节页', traits: '红金 国风 章节过渡', bg: '深红底', imgSlots: 0, arch: 'hero_statement', stars: 4, tone: 'dark:frameless' });
  add({ cid: 'CP_A04', cluster: 'dk_aaa111222333', seq: 4, purpose: '执行策略', topic: '新春年会盛典策划', pageType: '正文页', traits: '红金 暖白 三栏并列', bg: '浅米白底', imgSlots: 0, arch: 'matrix_grid', diagram: 'matrix', stars: 4, tone: 'light:bordered' });
  add({ cid: 'CP_A05', cluster: 'dk_aaa111222333', seq: 5, purpose: '执行策略', topic: '新春年会盛典策划', pageType: '正文页', traits: '红金 暖白 流程动线', bg: '浅米白底', imgSlots: 0, arch: 'process_pipeline', diagram: 'flow', stars: 4, tone: 'light:bordered' });
  add({ cid: 'CP_A06', cluster: 'dk_aaa111222333', seq: 12, purpose: '致谢', topic: '新春年会盛典策划', pageType: '致谢', traits: '红金 国风 致谢封底', bg: '深红底', imgSlots: 0, arch: 'hero_statement', stars: 4, tone: 'dark:frameless' });

  // Cluster B: 2-piece Cover+Section (no ending in cluster -> borrows tone-matched ending!) + tabular + photo-split companion
  add({ cid: 'CP_B01', cluster: 'dk_bbb444555666', seq: 1, purpose: '封面', topic: '品牌晚宴与年会运营', pageType: '封面', traits: '暖红 留白 现代盛典', bg: '暖白底', imgSlots: 1, arch: 'hero_statement', stars: 4, tone: 'light:bordered' });
  add({ cid: 'CP_B02', cluster: 'dk_bbb444555666', seq: 3, purpose: '策略规划', topic: '品牌晚宴与年会运营', pageType: '章节页', traits: '暖红 留白 章节', bg: '暖白底', imgSlots: 0, arch: 'hero_statement', stars: 4, tone: 'light:bordered' });
  add({ cid: 'CP_B03', cluster: 'dk_bbb444555666', seq: 5, purpose: '执行策略', topic: '品牌晚宴与年会运营', pageType: '正文页', traits: '暖红 暖白 排期日程表', bg: '浅米白底', rawLayout: '多列时间轴排期表格', imgSlots: 0, arch: 'event_rundown', cap: 'tabular', stars: 4, tone: 'light:bordered' });
  add({ cid: 'CP_B04', cluster: 'dk_bbb444555666', seq: 6, purpose: '执行策略', topic: '品牌晚宴与年会运营', pageType: '正文页', traits: '暖红 暖白 预算对比表', bg: '浅米白底', rawLayout: '对比矩阵表格', imgSlots: 0, arch: 'comparison_table', cap: 'tabular', stars: 4, tone: 'light:bordered' });
  add({ cid: 'CP_B05', cluster: 'dk_bbb444555666', seq: 7, purpose: '案例展示', topic: '品牌晚宴与年会运营', pageType: '正文页', traits: '暖红 暖白 图文展示', bg: '浅米白底', textSlots: 5, imgSlots: 2, arch: 'evidence_showcase', stars: 4, tone: 'light:bordered' });
  add({ cid: 'CP_B06', cluster: 'dk_bbb444555666', seq: 8, purpose: '案例展示', topic: '品牌晚宴与年会运营', pageType: '正文页', traits: '暖红 暖白 互动玩法图文', bg: '浅米白底', textSlots: 5, imgSlots: 1, arch: 'evidence_showcase', stars: 4, tone: 'light:bordered' });

  // Cluster C: Complete 3-piece Dark Tech Shell
  add({ cid: 'CP_C01', cluster: 'dk_ccc777888999', seq: 1, purpose: '封面', topic: 'AI新品发布会全案', pageType: '封面', traits: '深蓝 科技 极简 发布会', bg: '深蓝底', imgSlots: 1, arch: 'hero_statement', stars: 5, tone: 'dark:frameless' });
  add({ cid: 'CP_C02', cluster: 'dk_ccc777888999', seq: 4, purpose: '策略规划', topic: 'AI新品发布会全案', pageType: '章节页', traits: '深蓝 科技 章节', bg: '深蓝底', imgSlots: 0, arch: 'hero_statement', stars: 4, tone: 'dark:frameless' });
  add({ cid: 'CP_C03', cluster: 'dk_ccc777888999', seq: 6, purpose: '洞察分析', topic: 'AI新品发布会全案', pageType: '正文页', traits: '深蓝 科技 漏斗转化', bg: '深蓝底', imgSlots: 0, arch: 'funnel_flow', diagram: 'funnel', stars: 4, tone: 'dark:frameless' });
  add({ cid: 'CP_C04', cluster: 'dk_ccc777888999', seq: 10, purpose: '致谢', topic: 'AI新品发布会全案', pageType: '封底', traits: '深蓝 科技 封底', bg: '深蓝底', imgSlots: 0, arch: 'hero_statement', stars: 4, tone: 'dark:frameless' });

  db.close();
}

test('ADR-048: syncPublicTrialIndex + createPublicTrialProvider enforce client header, ETag TTL, magic bytes & 429 fast-fail', async () => {
  assert.equal(DEFAULT_PUBLIC_TRIAL_BASE_URL, 'https://ppt-trial.resourcehub.dpdns.org');

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r14_trial_'));
  let server;
  try {
    const srcDb = path.join(tmp, 'src_trial.db');
    createAnonymizedTrialDb(srcDb, { withClusters: true });
    const gzBytes = gzipSync(readFileSync(srcDb));
    const pngBytes = Buffer.from((await generateWireframePlaceholderPng({ width: 320, height: 180, label: 'TRIAL' })).bytes);

    let etag = '"v22-etag-1"';
    let indexGetCount = 0;
    let indexHeadCount = 0;
    let previewHits = 0;
    let forceHtmlCorrupt = false;

    server = http.createServer((req, res) => {
      const hdr = req.headers[TRIAL_CLIENT_HEADER_NAME.toLowerCase()];
      if (hdr !== TRIAL_CLIENT_HEADER_VALUE) {
        res.writeHead(403, { 'Content-Type': 'text/html' });
        res.end('<html>WAF Blocked: missing X-Yuanmou-Client</html>');
        return;
      }
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/ppt-index-trial.db.gz') {
        if (req.method === 'HEAD') {
          indexHeadCount++;
          res.writeHead(200, { ETag: etag });
          res.end();
          return;
        }
        indexGetCount++;
        if (forceHtmlCorrupt) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<html>not a sqlite file</html>');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/gzip', ETag: etag });
        res.end(gzBytes);
        return;
      }
      if (u.pathname === '/previews/CP_429.png') {
        res.writeHead(429);
        res.end('rate limited');
        return;
      }
      if (u.pathname === '/previews/CP_HTML.png') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html>challenge</html>');
        return;
      }
      if (u.pathname.startsWith('/previews/CP_') && u.pathname.endsWith('.png')) {
        previewHits++;
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(pngBytes);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    const localDb = path.join(tmp, 'cache', 'ppt-index-trial.db');

    // 1. Initial sync downloads & gunzips valid SQLite
    const r1 = await syncPublicTrialIndex({ localDbPath: localDb, trialBaseUrl: baseUrl });
    assert.equal(r1.ok, true);
    assert.equal(r1.status, 'updated');
    assert.equal(indexGetCount, 1);
    assert.ok(existsSync(localDb));

    // 2. Second sync within TTL returns up-to-date with 0 HTTP hits
    const r2 = await syncPublicTrialIndex({ localDbPath: localDb, trialBaseUrl: baseUrl });
    assert.equal(r2.status, 'up-to-date');
    assert.equal(indexGetCount, 1);
    assert.equal(indexHeadCount, 0);

    // 3. Expired TTL with matching ETag uses HEAD revalidation only
    const r3 = await syncPublicTrialIndex({ localDbPath: localDb, trialBaseUrl: baseUrl, ttlMs: 0 });
    assert.equal(r3.status, 'up-to-date');
    assert.equal(r3.revalidated, true);
    assert.equal(indexHeadCount, 1);
    assert.equal(indexGetCount, 1);

    // 4. Corrupt HTML payload on force-sync is rejected and NEVER overwrites existing good DB
    forceHtmlCorrupt = true;
    await assert.rejects(
      () => syncPublicTrialIndex({ localDbPath: localDb, trialBaseUrl: baseUrl, force: true }),
      /not a valid SQLite database/i,
    );
    assert.ok(existsSync(localDb));
    forceHtmlCorrupt = false;

    // 5. Preview downloader sends client header, validates PNG magic bytes, and sets noRetry on 429/HTML
    const prov = createPublicTrialProvider({ trialBaseUrl: baseUrl });
    const dlOk = await prov.downloadPreview({ slideId: 'CP_A01', previewFile: 'CP_A01.png' });
    assert.equal(dlOk[0], 0x89);
    assert.equal(dlOk[1], 0x50);
    assert.equal(previewHits, 1);

    await assert.rejects(
      () => prov.downloadPreview({ slideId: 'CP_429', previewFile: 'CP_429.png' }),
      (err) => err.code === 'RATE_LIMITED' && err.noRetry === true,
    );
    await assert.rejects(
      () => prov.downloadPreview({ slideId: 'CP_HTML', previewFile: 'CP_HTML.png' }),
      (err) => err.noRetry === true && /Invalid image payload/i.test(err.message),
    );

    // 6. End-to-end provider_cli search-shells against mock public trial CDN (with preview_file download!)
    const prevTrialUrl = process.env.YUANMOU_TRIAL_URL;
    process.env.YUANMOU_TRIAL_URL = baseUrl;
    try {
      const shellsOut = path.join(tmp, 'shells', 'shells.json');
      const trioOut = path.join(tmp, 'shells', 'shell_trio.png');
      const shellCliRes = await runProviderCli([
        'search-shells',
        '--db', localDb,
        '--cache-dir', path.join(tmp, 'prev_cache'),
        '--scenario', 'event',
        '--style-query', '红金 国风 新春',
        '--limit', '3',
        '--out', shellsOut,
        '--trio', trioOut,
      ]);
      assert.equal(shellCliRes.ok, true);
      assert.equal(shellCliRes.shells.length, 3, 'Should return 3 shells including 2-piece anonymous cluster B');
      assert.equal(shellCliRes.shells[0].deckHash, 'dk_aaa111222333', 'Complete 3-piece festive cluster A must rank #1');
      assert.ok(shellCliRes.previewsReady >= 6, 'Should download previews via preview_file + X-Yuanmou-Client');
      assert.ok(existsSync(trioOut), 'Should stitch shell_trio.png from public trial previews');
    } finally {
      if (prevTrialUrl === undefined) delete process.env.YUANMOU_TRIAL_URL;
      else process.env.YUANMOU_TRIAL_URL = prevTrialUrl;
    }
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-048: 3-tier schema compatibility — Tier-2 anonymous clusters (M1+M2+companion pool) & Tier-3 legacy flat DB fallback', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r14_tiers_'));
  try {
    // --- Tier 2: Upgraded public trial DB (deck_cluster_id + page_seq + preview_file, ZERO file_name / full_sha256 / raw_title) ---
    const clusterDb = path.join(tmp, 'trial_clusters.db');
    createAnonymizedTrialDb(clusterDb, { withClusters: true });

    // M1 pure-text search works on anonymous clusters
    const refDecks = await searchReferenceDecksPureText(clusterDb, {
      query: '新春 年会 晚宴',
      scenario: 'event',
      minPages: 4,
      limit: 5,
    });
    assert.equal(refDecks.ok, true);
    assert.ok(refDecks.decks.length >= 2, 'M1 should discover anonymous clusters by business_topic');
    assert.equal(refDecks.decks[0].anonymousCluster, true);
    assert.match(refDecks.decks[0].fileName, /\[匿名结构案\]/);

    // M1 outline reconstructs page_seq order & chapters[] without raw_title
    const outline = await getReferenceDeckOutlinePureText(clusterDb, 'dk_aaa111222333');
    assert.equal(outline.ok, true);
    assert.equal(outline.slideCount, 6);
    assert.equal(outline.pages[0].physicalPage, 1);
    assert.equal(outline.pages[outline.pages.length - 1].physicalPage, 12);
    assert.ok(outline.chapters.length >= 1, 'Should reconstruct chapters[] from page_type=章节页');

    // M2 searchVisualShellsV2 finds both 3-piece (A, C) and 2-piece (B with tone-matched borrowed ending)
    const shells = searchVisualShellsV2(clusterDb, { scenario: 'event', styleQuery: '红金 新春', limit: 3 });
    assert.equal(shells.shells.length, 3);
    const shellB = shells.shells.find((s) => s.deckHash === 'dk_bbb444555666');
    assert.ok(shellB, '2-piece cluster B must be eligible in anonymous cluster mode');
    assert.equal(shellB.borrowedEndingFromTone, true);
    assert.ok(shellB.slides.ending?.slideId, '2-piece cluster B must receive a tone-matched ending slide');

    // M2 lookupDeckShellSlides also resolves 2-piece cluster B with an ending
    const lookedUpB = lookupDeckShellSlides(clusterDb, 'dk_bbb444555666');
    assert.ok(lookedUpB?.cover && lookedUpB?.section && lookedUpB?.ending);

    // ADR-045 Cohesive Companion Pool works on deck_cluster_id using business_topic fallback (zero file_name!)
    const pool = buildCohesiveCompanionPool(clusterDb, {
      contentPages: [
        { pageId: 'p04', pageType: 'content', archetype: 'matrix_grid', imageSlotsNeeded: 0 },
        { pageId: 'p05', pageType: 'content', archetype: 'event_rundown', topology: { usesTable: true }, imageSlotsNeeded: 0 },
        { pageId: 'p06', pageType: 'content', archetype: 'comparison_table', topology: { usesTable: true }, imageSlotsNeeded: 0 },
        { pageId: 'p07', pageType: 'content', archetype: 'evidence_showcase', imageSlotsNeeded: 2 },
        { pageId: 'p08', pageType: 'content', archetype: 'evidence_showcase', imageSlotsNeeded: 1 },
      ],
      anchorDeckHash: 'dk_aaa111222333',
      anchorShell: lookupDeckShellSlides(clusterDb, 'dk_aaa111222333'),
      explicitTone: 'light',
      styleQuery: '红金 暖白',
      scenario: 'event',
      mode: 'cohesive_pool',
    });
    assert.ok(pool.poolHashes.includes('dk_aaa111222333'));
    assert.ok(
      pool.companionDecks.some((d) => d.deckHash === 'dk_bbb444555666'),
      'Cohesive companion pool must recruit light warm-red table/photo specialist cluster B',
    );

    // --- Tier 3: Legacy flat trial DB (ZERO deck_cluster_id / full_sha256 / deck_hash) ---
    const flatDb = path.join(tmp, 'trial_flat.db');
    createAnonymizedTrialDb(flatDb, { withClusters: false });

    const flatDecks = await searchReferenceDecksPureText(flatDb, { query: '年会', scenario: 'event' });
    assert.equal(flatDecks.ok, true);
    assert.equal(flatDecks.deckGroupingSupported, false);
    assert.equal(flatDecks.reason, 'INDEX_WITHOUT_DECK_GROUPING');

    const flatShells = searchVisualShellsV2(flatDb, { scenario: 'event', styleQuery: '红金 新春', limit: 3 });
    assert.equal(flatShells.ok, true);
    assert.equal(flatShells.syntheticClusterFallback, true);
    assert.ok(flatShells.shells.length >= 2, 'Flat legacy trial DB must synthesize tone+hue virtual shells instead of returning []');
    assert.ok(flatShells.shells[0].deckHash.startsWith('cluster_'));

    const flatLookup = lookupDeckShellSlides(flatDb, flatShells.shells[0].deckHash);
    assert.ok(flatLookup?.cover && flatLookup?.section && flatLookup?.ending, 'lookupDeckShellSlides must resolve synthetic cluster_ tokens');

    // resolveDefaultDbPath respects explicit > local-dir > private-provider priority
    const explicitInfo = resolveDefaultDbPath({ explicitDb: clusterDb, hasCustomProvider: true });
    assert.equal(explicitInfo.source, 'explicit');
    const privInfo = resolveDefaultDbPath({ explicitDb: null, hasCustomProvider: true });
    assert.equal(privInfo.source, 'private-provider');
    assert.equal(privInfo.isPublicTrial, false);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
