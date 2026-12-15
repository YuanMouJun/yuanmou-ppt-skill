// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';

import {
  TRIAL_CLIENT_HEADER_NAME,
  TRIAL_CLIENT_HEADER_VALUE,
  readTrialCacheInfo,
  resolveCustomProviderPaths,
  syncPublicTrialIndex,
} from '../packages/pptx-cli/src/shared/public-trial.mjs';
import {
  detectScenario,
  scoreDeckScenarioDominance,
  scoreScenarioAffinity,
} from '../packages/pptx-cli/src/shared/scenario-taxonomy.mjs';
import { runCollectAssets } from '../packages/pptx-cli/src/m0-intake/index.mjs';
import { runValidatePlan, runAuditGaps } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { buildSelectionBoardHtml, runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runPlanWorkers } from '../packages/pptx-cli/src/m3-capsule/workers.mjs';
import { runPlanCopyBatches } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import { generateWireframePlaceholderPng } from '../packages/pptx-core/index.mjs';

test('ADR-052 P0: localized M0 asset summary propagates cleanly into M3 content_brief.json and M4 copy_batches', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r17_assets_'));
  try {
    const imgDir = path.join(tmp, 'inputs');
    const workDir = path.join(tmp, 'YuanMouPPT');
    await fs.mkdir(imgDir, { recursive: true });
    await fs.mkdir(workDir, { recursive: true });

    const png = (await generateWireframePlaceholderPng({ width: 320, height: 180, label: 'SKU' })).bytes;
    writeFileSync(path.join(imgDir, 'hero.png'), png);

    const manifestPath = path.join(workDir, 'asset_manifest.json');
    const zhSummary = path.join(workDir, '可用素材清单.md');
    await runCollectAssets({ dirs: [imgDir], outPath: manifestPath, summaryOutPath: zhSummary });
    assert.ok(existsSync(zhSummary));
    assert.equal(existsSync(path.join(workDir, 'assets_summary.md')), false);

    const planPath = path.join(workDir, 'pages.json');
    writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'seeding',
      copyPolicy: 'distill',
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'content', pageRole: '策略规划', title: '达人种草三层矩阵', logicType: 'parallel', archetype: 'matrix_grid', hardEntities: ['头部达人'], imageSlotsNeeded: 1, topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 2, maxNestingDepth: 1, usesTable: false } },
      ],
    }, null, 2), 'utf8');
    writeFileSync(path.join(workDir, 'deck_blueprint.json'), JSON.stringify({
      schemaVersion: '2.3',
      slides: [{ pageId: 'p01', slideIndex: 1, selectedTemplateId: 'CP_TEST_1' }],
    }, null, 2), 'utf8');

    const wpOut = path.join(workDir, 'worker_plan.json');
    runPlanWorkers({ planPath, assetsPath: manifestPath, outPath: wpOut });
    const contentBrief = JSON.parse(readFileSync(path.join(workDir, 'slides', 'p01', 'content_brief.json'), 'utf8'));
    assert.equal(contentBrief.assetsSummaryPath, 'YuanMouPPT/可用素材清单.md', 'M3 content_brief.json MUST inherit localized asset summary path');

    const batches = runPlanCopyBatches({ planPath, workerPlanPath: wpOut, outDir: path.join(workDir, 'copy_batches') });
    assert.equal(batches.ok, true);
    const batch1 = JSON.parse(readFileSync(batches.batches[0].batchPath, 'utf8'));
    assert.equal(batch1.assetsSummaryPath, zhSummary, 'M4 copy batch MUST inherit localized asset summary path');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-052 P0: syncPublicTrialIndex deduplicates 4-way in-process concurrency, honors offline backoff, and sync-index refuses overwriting explicit --db', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r17_sync_'));
  let server;
  try {
    const makeDb = (p, tag) => {
      const db = new DatabaseSync(p);
      db.exec(`CREATE TABLE pages (content_page_id TEXT PRIMARY KEY); INSERT INTO pages VALUES ('${tag}');`);
      db.close();
    };
    const localDb = path.join(tmp, 'trial', 'ppt-index-trial.db');
    await fs.mkdir(path.dirname(localDb), { recursive: true });
    makeDb(localDb, 'CP_V1');
    writeFileSync(
      `${localDb}.meta.json`,
      JSON.stringify({ etag: '"v1"', lastCheckedAt: Date.now() - 48 * 3600 * 1000 }, null, 2),
      'utf8',
    );
    const remoteDb = path.join(tmp, 'remote_v2.db');
    makeDb(remoteDb, 'CP_V2');
    const gz = gzipSync(readFileSync(remoteDb));

    let headHits = 0;
    let getHits = 0;
    let failOffline = false;
    server = http.createServer((req, res) => {
      if (req.headers[TRIAL_CLIENT_HEADER_NAME.toLowerCase()] !== TRIAL_CLIENT_HEADER_VALUE) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (failOffline) {
        res.writeHead(503);
        res.end('down');
        return;
      }
      if (req.method === 'HEAD') {
        headHits++;
        res.writeHead(200, { ETag: '"v2"' });
        res.end();
        return;
      }
      getHits++;
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/gzip', ETag: '"v2"' });
        res.end(gz);
      }, 60);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // 4-way simultaneous in-process sync must collapse into 1 HEAD + 1 GET (zero temp-file collision)
    const results = await Promise.all([
      syncPublicTrialIndex({ localDbPath: localDb, trialBaseUrl: baseUrl }),
      syncPublicTrialIndex({ localDbPath: localDb, trialBaseUrl: baseUrl }),
      syncPublicTrialIndex({ localDbPath: localDb, trialBaseUrl: baseUrl }),
      syncPublicTrialIndex({ localDbPath: localDb, trialBaseUrl: baseUrl }),
    ]);
    assert.equal(headHits, 1, '4-way concurrent sync must issue only 1 HEAD');
    assert.equal(getHits, 1, '4-way concurrent sync must issue only 1 GET');
    assert.ok(results.every((r) => r.ok && r.status === 'updated'));
    const info = readTrialCacheInfo(localDb);
    assert.equal(info?.etag, '"v2"');
    assert.equal(info?.stale, false);

    // Offline backoff: expire cache + fail HEAD -> 1st call records backoff, 2nd call makes 0 HEAD hits
    failOffline = true;
    writeFileSync(
      `${localDb}.meta.json`,
      JSON.stringify({ etag: '"v2"', lastCheckedAt: Date.now() - 48 * 3600 * 1000 }, null, 2),
      'utf8',
    );
    const off1 = await syncPublicTrialIndex({ localDbPath: localDb, trialBaseUrl: baseUrl });
    assert.equal(off1.status, 'offline-fallback');
    const hitsAfterFirstFail = headHits;
    const off2 = await syncPublicTrialIndex({ localDbPath: localDb, trialBaseUrl: baseUrl });
    assert.equal(off2.status, 'up-to-date');
    assert.equal(headHits, hitsAfterFirstFail, 'Offline backoff must prevent repeated 2.5s HEAD stalls');

    // sync-index MUST refuse to overwrite an explicit non-trial --db
    const userCustomDb = path.join(tmp, 'my_custom_private.db');
    makeDb(userCustomDb, 'USER_OWNED');
    const beforeBytes = readFileSync(userCustomDb);
    await assert.rejects(
      () => runProviderCli(['sync-index', '--db', userCustomDb]),
      /refuses to overwrite non-trial --db/i,
    );
    assert.deepEqual(readFileSync(userCustomDb), beforeBytes, 'Explicit user --db must remain untouched');
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-052 P0/P1: unified provider env resolution, ASCII word boundaries & deck-level slide-proportion dominance', () => {
  const prevA = process.env.YUANMOU_CUSTOM_PROVIDER;
  const prevB = process.env.YUANMOU_LOCAL_PROVIDER_PATH;
  try {
    process.env.YUANMOU_CUSTOM_PROVIDER = '/tmp/prov_a.mjs';
    process.env.YUANMOU_LOCAL_PROVIDER_PATH = '/tmp/prov_b.mjs';
    const paths = resolveCustomProviderPaths(import.meta.url);
    assert.ok(paths.some((p) => p.endsWith('prov_a.mjs')));
    assert.ok(paths.some((p) => p.endsWith('prov_b.mjs')));
  } finally {
    if (prevA === undefined) delete process.env.YUANMOU_CUSTOM_PROVIDER;
    else process.env.YUANMOU_CUSTOM_PROVIDER = prevA;
    if (prevB === undefined) delete process.env.YUANMOU_LOCAL_PROVIDER_PATH;
    else process.env.YUANMOU_LOCAL_PROVIDER_PATH = prevB;
  }

  // Industry nouns must not hijack product launch into seeding
  assert.equal(detectScenario('某高端美妆护肤彩妆品牌新品发布会提案')?.id, 'product');
  assert.equal(detectScenario('某国货品牌胶原霜小红书种草竞标提案营销方案')?.id, 'seeding');

  // Short ASCII 'ai' must not match 'detail'/'campaign'/'main'/'retail'
  const noFalseAi = scoreScenarioAffinity('detail main campaign daily retail portrait', 'product');
  assert.equal(noFalseAi.targetHits, 0);

  // 56%-corporate deck with 6 stray seeding pages must be penalized under seeding and boosted under corporate
  const corpDominantTopics = [
    ...Array(24).fill('公司与资质'),
    ...Array(3).fill('内容选题与矩阵'),
    ...Array(3).fill('私域与会员'),
  ].join('||');
  const underSeeding = scoreDeckScenarioDominance(corpDominantTopics, '', 'seeding');
  assert.equal(underSeeding.competingScenario, 'corporate');
  assert.ok(underSeeding.affinity < 0.45);

  const underCorporate = scoreDeckScenarioDominance(corpDominantTopics, '', 'corporate');
  assert.equal(underCorporate.competingScenario, null);
  assert.ok(underCorporate.affinity > 0.78);

  // Pure seeding deck beats diluted mixed mega-deck
  const pureSeedingTopics = [
    ...Array(16).fill('种草与KFS；达人KOL/KOC'),
    ...Array(10).fill('媒介与投流'),
    ...Array(4).fill('内容选题与矩阵'),
  ].join('||');
  const mixedMegaTopics = [
    ...Array(12).fill('产品卖点与GTM'),
    ...Array(10).fill('线下活动与发布会'),
    ...Array(8).fill('媒介与投流'),
    ...Array(4).fill('公司与资质'),
  ].join('||');
  const pureScore = scoreDeckScenarioDominance(pureSeedingTopics, '', 'seeding');
  const megaScore = scoreDeckScenarioDominance(mixedMegaTopics, '', 'seeding');
  assert.equal(pureScore.competingScenario, null);
  assert.ok(pureScore.affinity > megaScore.affinity + 0.25);
});

test('ADR-052 P2: English deliverables render genuine English Markdown and Selection Board UI (not Chinese content in English filenames)', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r17_en_'));
  try {
    const imgDir = path.join(tmp, 'inputs');
    const workDir = path.join(tmp, 'YuanMouPPT');
    await fs.mkdir(imgDir, { recursive: true });
    await fs.mkdir(workDir, { recursive: true });
    writeFileSync(path.join(imgDir, 'bottle.png'), (await generateWireframePlaceholderPng({ width: 320, height: 180, label: 'EN' })).bytes);

    const manifestPath = path.join(workDir, 'asset_manifest.json');
    const enAssetsMd = path.join(workDir, 'Usable_Assets.md');
    await runCollectAssets({ dirs: [imgDir], outPath: manifestPath, summaryOutPath: enAssetsMd });
    const assetsText = readFileSync(enAssetsMd, 'utf8');
    assert.match(assetsText, /# Usable Image Assets/);
    assert.doesNotMatch(assetsText, /可用图片素材速查表/);

    const planPath = path.join(workDir, 'pages.json');
    const enOutlineMd = path.join(workDir, 'Proposal_Outline.md');
    const enGapsMd = path.join(workDir, 'Open_Questions.md');
    writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'product',
      copyPolicy: 'distill',
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'cover', pageRole: '策略规划', title: 'Q3 Global Product Launch Strategy', logicType: 'cover', hardEntities: ['Series X'], topology: { nodeCount: 2, weightMode: 'balanced', verticalLayers: 1, maxNestingDepth: 1, usesTable: false } },
        { pageId: 'p02', slideIndex: 2, pageType: 'content', pageRole: '策略规划', title: 'Three-Tier Go-To-Market Roadmap', logicType: 'parallel', archetype: 'matrix_grid', hardEntities: ['EMEA', 'APAC'], missingData: ['Regional MSRP'], topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 2, maxNestingDepth: 1, usesTable: false } },
      ],
    }, null, 2), 'utf8');

    const val = runValidatePlan({ planPath, allowFewRefs: true, outlineOutPath: enOutlineMd });
    assert.equal(val.ok, true);
    const outlineText = readFileSync(enOutlineMd, 'utf8');
    assert.match(outlineText, /# Proposal Outline \(2 Slides\)/);
    assert.doesNotMatch(outlineText, /全案策略大纲/);

    runAuditGaps({ planPath, assetsPath: manifestPath, outPath: path.join(workDir, 'gaps_report.json'), mdOutPath: enGapsMd });
    const gapsText = readFileSync(enGapsMd, 'utf8');
    assert.match(gapsText, /## Open Questions & Asset Gaps Checklist/);
    assert.doesNotMatch(gapsText, /策略大纲缺口反哺清单/);

    const boardHtml = buildSelectionBoardHtml([
      {
        pageId: 'p02',
        slideIndex: 2,
        pageType: 'content',
        title: 'Three-Tier Go-To-Market Roadmap',
        archetype: 'matrix_grid',
        hardEntities: ['EMEA'],
        candidates: [{ slideId: 'CP_EN1', stars: 4, imageSlots: 0, archetype: 'matrix_grid', rawLayout: '3-column cards' }],
      },
    ], { boardOut: path.join(workDir, 'Layout_Selection_Board.html') });
    assert.match(boardHtml, /<html lang="en">/);
    assert.match(boardHtml, /Layout Selection Board/);
    assert.match(boardHtml, /Copy Selections JSON/);
    assert.doesNotMatch(boardHtml, /美术指导选版看板/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
