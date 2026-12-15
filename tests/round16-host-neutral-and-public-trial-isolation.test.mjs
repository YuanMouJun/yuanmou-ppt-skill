// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';

import {
  TRIAL_CLIENT_HEADER_NAME,
  TRIAL_CLIENT_HEADER_VALUE,
  getDefaultTrialDbPath,
  resolveDefaultDbPath,
} from '../packages/pptx-cli/src/shared/public-trial.mjs';

const execFileAsync = promisify(execFile);
import { detectScenario, scoreScenarioAffinity } from '../packages/pptx-cli/src/shared/scenario-taxonomy.mjs';
import { searchVisualShellsV2 } from '../packages/pptx-cli/src/m2-provider/sqlite-v2.mjs';
import { runCollectAssets, runScreenAssets } from '../packages/pptx-cli/src/m0-intake/index.mjs';
import { runValidatePlan, runAuditGaps } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { generateWireframePlaceholderPng } from '../packages/pptx-core/index.mjs';

test('ADR-050: resolveDefaultDbPath isolates open-source runs from private ~/.yuanmou-ppt/index DB and honors forcePublicTrial', () => {
  const prevEnvDb = process.env.YUANMOU_PPT_INDEX_DB;
  const prevLocalDir = process.env.YUANMOU_LOCAL_DIR;
  delete process.env.YUANMOU_PPT_INDEX_DB;
  delete process.env.YUANMOU_LOCAL_DIR;
  try {
    // Open-source runtime (hasCustomProvider: false) MUST NEVER hijack ~/.yuanmou-ppt/index/ppt-index-v2.db
    const openSrc = resolveDefaultDbPath({ explicitDb: null, hasCustomProvider: false });
    assert.equal(openSrc.source, 'public-trial');
    assert.equal(openSrc.isPublicTrial, true);
    assert.equal(openSrc.dbPath, getDefaultTrialDbPath());

    // Mounted private provider (hasCustomProvider: true) resolves private-provider DB
    const priv = resolveDefaultDbPath({ explicitDb: null, hasCustomProvider: true });
    assert.equal(priv.source, 'private-provider');
    assert.equal(priv.isPublicTrial, false);

    // Explicit --public-trial overrides even a mounted private provider
    const forced = resolveDefaultDbPath({ explicitDb: null, hasCustomProvider: true, forcePublicTrial: true });
    assert.equal(forced.source, 'public-trial');
    assert.equal(forced.isPublicTrial, true);
    assert.equal(forced.dbPath, getDefaultTrialDbPath());
  } finally {
    if (prevEnvDb !== undefined) process.env.YUANMOU_PPT_INDEX_DB = prevEnvDb;
    if (prevLocalDir !== undefined) process.env.YUANMOU_LOCAL_DIR = prevLocalDir;
  }
});

test('ADR-050: detectScenario prioritizes concrete domain scenarios over generic pitch wrapper & penalizes 公司与资质 under seeding', () => {
  const seedingPitch = detectScenario('某国货护肤品牌胶原霜小红书种草竞标提案营销方案');
  assert.equal(seedingPitch?.id, 'seeding', 'Skincare Xiaohongshu seeding pitch must resolve to seeding, not pitch');

  const eventPitch = detectScenario('2027 新春迎新联欢晚会策划比稿方案');
  assert.equal(eventPitch?.id, 'event');

  const productPitch = detectScenario('AI 智能硬件新品发布会商业提案');
  assert.equal(productPitch?.id, 'product');

  const pureImcPitch = detectScenario('品牌年度整合营销全案比稿策略提案与增长战略规划');
  assert.equal(pureImcPitch?.id, 'pitch', 'Pure cross-channel IMC brand pitch still resolves to pitch');

  // Corporate topic label "公司与资质" must be detected as competing corporate scenario under seeding
  const corpVsSeeding = scoreScenarioAffinity('公司与资质 品牌简介 团队介绍', 'seeding');
  assert.equal(corpVsSeeding.competingScenario, 'corporate');
  assert.ok(corpVsSeeding.affinity < 0.4);
});

test('ADR-050: searchVisualShellsV2 scores deck-wide business_topic on anonymized clusters so seeding beats corporate', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r16_shells_'));
  try {
    const dbPath = path.join(tmp, 'anon_trial.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO metadata VALUES ('db_variant', 'curated_trial_v22_clusters');
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        preview_file TEXT NOT NULL,
        deck_cluster_id TEXT,
        page_seq INTEGER,
        page_status TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        page_type TEXT,
        visual_traits TEXT,
        background TEXT,
        raw_visual TEXT,
        archetype TEXT,
        aesthetic_tier INTEGER,
        tone_chrome TEXT
      );
    `);
    const ins = db.prepare(
      'INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    );
    // Cluster 1: Corporate profile with slightly higher cover star (5★) and generic visual traits
    ins.run('CP_CORP_1', 'CP_CORP_1.png', 'dk_corp00001111', 1, '正常', '封面', '公司与资质', '封面', '暖白 现代 高级', '浅白底', '暖白 现代 高级', 'hero_statement', 5, 'light:bordered');
    ins.run('CP_CORP_2', 'CP_CORP_2.png', 'dk_corp00001111', 2, '正常', '章节页', '公司与资质', '章节页', '暖白 现代', '浅白底', '暖白 现代', 'hero_statement', 4, 'light:bordered');
    ins.run('CP_CORP_3', 'CP_CORP_3.png', 'dk_corp00001111', 3, '正常', '正文页', '公司与资质', '正文页', '暖白 现代', '浅白底', '暖白 现代', 'matrix_grid', 4, 'light:bordered');
    ins.run('CP_CORP_4', 'CP_CORP_4.png', 'dk_corp00001111', 10, '正常', '封底', '公司与资质', '封底', '暖白 现代', '浅白底', '暖白 现代', 'hero_statement', 4, 'light:bordered');

    // Cluster 2: Genuine skincare seeding cluster whose cover has generic topic "品牌定位与主张",
    // while content pages carry "种草与KFS", "达人KOL/KOC", "内容选题与矩阵", "媒介与投流"!
    ins.run('CP_SEED_1', 'CP_SEED_1.png', 'dk_seed00002222', 1, '正常', '封面', '品牌定位与主张', '封面', '暖白 现代 高级', '浅白底', '暖白 现代 高级', 'hero_statement', 4, 'light:bordered');
    ins.run('CP_SEED_2', 'CP_SEED_2.png', 'dk_seed00002222', 2, '正常', '章节页', '种草与KFS；媒介与投流', '章节页', '暖白 现代', '浅白底', '暖白 现代', 'hero_statement', 4, 'light:bordered');
    ins.run('CP_SEED_3', 'CP_SEED_3.png', 'dk_seed00002222', 3, '正常', '策略规划', '达人KOL/KOC；内容选题与矩阵', '正文页', '暖白 现代', '浅白底', '暖白 现代', 'matrix_grid', 4, 'light:bordered');
    ins.run('CP_SEED_4', 'CP_SEED_4.png', 'dk_seed00002222', 4, '正常', '执行策略', '护肤单品达人矩阵爆发路径', '正文页', '暖白 现代', '浅白底', '暖白 现代', 'process_pipeline', 4, 'light:bordered');
    ins.run('CP_SEED_5', 'CP_SEED_5.png', 'dk_seed00002222', 10, '正常', '封底', '品牌定位与主张', '封底', '暖白 现代', '浅白底', '暖白 现代', 'hero_statement', 4, 'light:bordered');
    db.close();

    const res = searchVisualShellsV2(dbPath, {
      scenario: 'seeding',
      styleQuery: '暖白 现代 高级',
      limit: 2,
    });
    assert.equal(res.ok, true);
    assert.equal(res.shells.length, 2);
    assert.equal(
      res.shells[0].deckHash,
      'dk_seed00002222',
      'Seeding cluster must outrank corporate cluster via deck-wide business_topic aggregation',
    );
    assert.ok(
      res.shells[0].scoreBreakdown.scenario > res.shells[1].scoreBreakdown.scenario + 15,
      'Seeding cluster should receive strong scenario boost while corporate cluster receives competing penalty',
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-050: locale-aware --outline-out and --summary-out persist cleanly across M0 collect -> screen -> M1 audit-gaps', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r16_locale_'));
  try {
    const imgDir = path.join(tmp, 'inputs');
    const workDir = path.join(tmp, 'YuanMouPPT');
    await fs.mkdir(imgDir, { recursive: true });
    await fs.mkdir(workDir, { recursive: true });

    const png1 = (await generateWireframePlaceholderPng({ width: 320, height: 180, label: 'IMG1' })).bytes;
    const png2 = (await generateWireframePlaceholderPng({ width: 320, height: 180, label: 'IMG2' })).bytes;
    writeFileSync(path.join(imgDir, 'product_01.png'), png1);
    writeFileSync(path.join(imgDir, 'watermark_02.png'), png2);

    const manifestPath = path.join(workDir, 'asset_manifest.json');
    const zhSummaryPath = path.join(workDir, '可用素材清单.md');
    const col = await runCollectAssets({
      dirs: [imgDir],
      outPath: manifestPath,
      summaryOutPath: zhSummaryPath,
    });
    assert.equal(col.assetsSummaryPath, zhSummaryPath);
    assert.ok(existsSync(zhSummaryPath), 'Localized Chinese asset summary must be written');
    assert.equal(existsSync(path.join(workDir, 'assets_summary.md')), false, 'Should not create duplicate default assets_summary.md');

    // screen-assets automatically inherits manifest.assetsSummaryPath without re-passing --summary-out
    const scr = runScreenAssets({
      manifestPath,
      drop: 'watermark_02.png',
      reason: 'watermark',
      notes: 'product_01.png=品牌主视觉产品实拍',
    });
    assert.equal(scr.assetsSummaryPath, zhSummaryPath);
    assert.match(readFileSync(zhSummaryPath, 'utf8'), /品牌主视觉产品实拍/);

    // validate-plan writes localized 方案大纲.md via --outline-out
    const planPath = path.join(workDir, 'pages.json');
    const zhOutlinePath = path.join(workDir, '方案大纲.md');
    const zhGapsPath = path.join(workDir, '待确认缺口清单.md');
    writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'seeding',
      copyPolicy: 'distill',
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'cover', pageRole: '洞察诊断', title: '新品小红书种草提案', logicType: 'cover', hardEntities: ['核心单品'], topology: { nodeCount: 2, weightMode: 'balanced', verticalLayers: 1, maxNestingDepth: 1, usesTable: false } },
        { pageId: 'p02', slideIndex: 2, pageType: 'content', pageRole: '策略规划', title: '三层达人矩阵布局', logicType: 'parallel', archetype: 'matrix_grid', hardEntities: ['头部达人', '腰部达人', 'KOC'], imageSlotsNeeded: 1, topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 2, maxNestingDepth: 1, usesTable: false } },
      ],
    }, null, 2), 'utf8');

    const val = runValidatePlan({ planPath, allowFewRefs: true, outlineOutPath: zhOutlinePath });
    assert.equal(val.ok, true);
    assert.equal(val.outlineMdPath, zhOutlinePath);
    assert.ok(existsSync(zhOutlinePath));
    assert.equal(existsSync(path.join(workDir, 'outline.md')), false);

    // audit-gaps refreshes the same localized 可用素材清单.md and writes 待确认缺口清单.md
    const gaps = runAuditGaps({
      planPath,
      assetsPath: manifestPath,
      outPath: path.join(workDir, 'gaps_report.json'),
      mdOutPath: zhGapsPath,
    });
    assert.equal(gaps.assetsSummaryPath, zhSummaryPath);
    assert.ok(existsSync(zhGapsPath));
    assert.equal(existsSync(path.join(workDir, 'assets_summary.md')), false);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-050: open-source SKILL.md and references/*.md contain zero host-specific tool identifiers', async () => {
  const skillDir = path.resolve(import.meta.dirname, '..', 'skills', 'yuanmou-ppt');
  const hostLeakRe = /\b(?:ask_question|read_file|send_message|define_subagent|invoke_subagent|image-generator)\b|file:\/\//;
  const files = [
    path.join(skillDir, 'SKILL.md'),
    ...(await fs.readdir(path.join(skillDir, 'references')))
      .filter((f) => f.endsWith('.md'))
      .map((f) => path.join(skillDir, 'references', f)),
  ];
  for (const fp of files) {
    const content = await fs.readFile(fp, 'utf8');
    const hit = content.match(hostLeakRe);
    assert.equal(hit, null, `Host-specific identifier leaked in ${path.basename(fp)}: ${hit?.[0]}`);
  }
});

test('ADR-051: expired public-trial cache (>24h) auto-refreshes via ETag on normal search, then hits 0-HTTP cache within 24h', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r16_ttl_'));
  let server;
  try {
    const makeMiniDb = (dbPath, slideId, topic) => {
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE pages (
          content_page_id TEXT PRIMARY KEY,
          preview_file TEXT NOT NULL,
          deck_cluster_id TEXT,
          page_seq INTEGER,
          page_status TEXT,
          business_purpose TEXT,
          business_topic TEXT,
          page_type TEXT,
          visual_traits TEXT,
          background TEXT,
          raw_visual TEXT,
          archetype TEXT,
          aesthetic_tier INTEGER,
          tone_chrome TEXT
        );
      `);
      db.prepare('INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
        slideId, `${slideId}.png`, 'dk_ttl000111222', 1, '正常', '策略规划', topic,
        '正文页', '暖白 现代', '浅白底', '暖白 现代', 'matrix_grid', 4, 'light:bordered',
      );
      db.close();
    };

    const fakeHome = path.join(tmp, 'home');
    const trialDir = path.join(fakeHome, '.cache', 'yuanmou-ppt', 'trial');
    await fs.mkdir(trialDir, { recursive: true });
    const cachedDb = path.join(trialDir, 'ppt-index-trial.db');
    makeMiniDb(cachedDb, 'CP_OLD_V1', '旧版历史主题');
    writeFileSync(
      `${cachedDb}.meta.json`,
      JSON.stringify({ etag: '"v1-old"', lastCheckedAt: Date.now() - 48 * 3600 * 1000 }, null, 2),
      'utf8',
    );

    const v2Db = path.join(tmp, 'remote_v2.db');
    makeMiniDb(v2Db, 'CP_FRESH_V2', '新版热更新种草专题');
    const v2Gz = gzipSync(readFileSync(v2Db));

    let headHits = 0;
    let getHits = 0;
    server = http.createServer((req, res) => {
      if (req.headers[TRIAL_CLIENT_HEADER_NAME.toLowerCase()] !== TRIAL_CLIENT_HEADER_VALUE) {
        res.writeHead(403);
        res.end('forbidden');
        return;
      }
      if (req.url.startsWith('/ppt-index-trial.db.gz')) {
        if (req.method === 'HEAD') {
          headHits++;
          res.writeHead(200, { ETag: '"v2-fresh"' });
          res.end();
          return;
        }
        getHits++;
        res.writeHead(200, { 'Content-Type': 'application/gzip', ETag: '"v2-fresh"' });
        res.end(v2Gz);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    const providerCli = path.resolve(import.meta.dirname, '..', 'packages', 'pptx-cli', 'src', 'cli', 'provider.mjs');
    const env = {
      ...process.env,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      YUANMOU_TRIAL_URL: `http://127.0.0.1:${port}`,
    };
    delete env.YUANMOU_PPT_INDEX_DB;
    delete env.YUANMOU_LOCAL_DIR;
    delete env.YUANMOU_OFFLINE;

    // 1st normal search after >24h TTL MUST auto-check HEAD ETag, hot-swap DB, and return CP_FRESH_V2
    const r1 = await execFileAsync(process.execPath, [
      providerCli, 'search-slides', '--public-trial', '--keywords', '新版热更新', '--limit', '3',
    ], { env, encoding: 'utf8' });
    const j1 = JSON.parse(r1.stdout);
    assert.equal(headHits, 1, 'Expired cache should trigger 1 lightweight HEAD ETag check');
    assert.equal(getHits, 1, 'Changed ETag should auto-download new trial DB');
    const list1 = Array.isArray(j1) ? j1 : (j1.candidates || j1.results || []);
    assert.ok(list1.some((x) => x.slideId === 'CP_FRESH_V2'), 'Auto-refreshed v2 slide must appear immediately');

    // 2nd search within 24h TTL MUST perform 0 HTTP requests
    const r2 = await execFileAsync(process.execPath, [
      providerCli, 'search-slides', '--public-trial', '--keywords', '新版热更新', '--limit', '3',
    ], { env, encoding: 'utf8' });
    const j2 = JSON.parse(r2.stdout);
    const list2 = Array.isArray(j2) ? j2 : (j2.candidates || j2.results || []);
    assert.equal(headHits, 1, 'Second run within 24h TTL must make 0 HEAD calls');
    assert.equal(getHits, 1, 'Second run within 24h TTL must make 0 GET calls');
    assert.ok(list2.some((x) => x.slideId === 'CP_FRESH_V2'));
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
