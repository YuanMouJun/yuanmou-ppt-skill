import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { generateWireframePlaceholderPng, readZip } from '../packages/pptx-core/index.mjs';
import { runCli } from '../packages/pptx-cli/src/cli/deck.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/cli/provider.mjs';
import { inspectRefImage } from '../packages/pptx-cli/src/vision/compare.mjs';

test('v2.1 Agency Workflow: collect-assets -> audit-gaps -> plan-workers (cap<=4) -> build-slide -> pack --strict-final --pdf', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v21-agency-'));
  const assetsDir = path.join(tmp, 'assets');
  const workDir = path.join(tmp, 'work');
  const slidesDir = path.join(workDir, 'slides');
  mkdirSync(assetsDir, { recursive: true });
  mkdirSync(path.join(slidesDir, 'p01_cover'), { recursive: true });
  mkdirSync(path.join(slidesDir, 'p02_strategy'), { recursive: true });

  // Seed 3 visual assets: landscape, portrait, logo_cutout
  writeFileSync(path.join(assetsDir, 'hero_wide.png'), (await generateWireframePlaceholderPng({ width: 640, height: 360 })).bytes);
  writeFileSync(path.join(assetsDir, 'mobile_9x16.png'), (await generateWireframePlaceholderPng({ width: 270, height: 480 })).bytes);
  writeFileSync(path.join(assetsDir, 'brand_logo.png'), (await generateWireframePlaceholderPng({ width: 200, height: 200 })).bytes);

  // 1. collect-assets
  const assetManifestPath = path.join(workDir, 'asset_manifest.json');
  const assetRes = await runCli(['collect-assets', '--dir', assetsDir, '--out', assetManifestPath]);
  assert.equal(assetRes.totalCount, 3);
  assert.equal(assetRes.countsByCategory.landscape, 1);
  assert.equal(assetRes.countsByCategory.portrait, 1);
  assert.equal(assetRes.countsByCategory.logo_cutout, 1);

  // 2. pages.json + audit-gaps + plan-workers (request concurrency=9 -> hard-capped to 4)
  const pagesPath = path.join(workDir, 'pages.json');
  writeFileSync(pagesPath, JSON.stringify({
    schemaVersion: '2.1',
    authorizedGaps: ['Q2真实ROI'],
    pages: [
      { pageId: 'p01_cover', slideIndex: 1, pageType: 'cover', title: '2026品牌增长提案', imageSlotsNeeded: 1 },
      { pageId: 'p02_strategy', slideIndex: 2, pageType: 'content', title: '核心策略拆解', imageSlotsNeeded: 1, missingData: ['Q2真实ROI'] },
      { pageId: 'p03_plan', slideIndex: 3, pageType: 'content', title: '执行排期', imageSlotsNeeded: 0 },
      { pageId: 'p04_kpi', slideIndex: 4, pageType: 'content', title: '指标预期', imageSlotsNeeded: 0 },
      { pageId: 'p05_close', slideIndex: 5, pageType: 'closing', title: '致谢', imageSlotsNeeded: 0 },
    ],
  }, null, 2));

  const gapsRes = await runCli(['audit-gaps', '--plan', pagesPath, '--assets', assetManifestPath, '--out', path.join(workDir, 'gaps_report.json')]);
  assert.equal(gapsRes.dataGaps.length, 1);
  assert.equal(gapsRes.imageNeeds.length, 2);

  const workerPlan = await runCli(['plan-workers', '--plan', pagesPath, '--concurrency', '9', '--out', path.join(workDir, 'worker_plan.json')]);
  assert.equal(workerPlan.maxConcurrency, 4, 'plan-workers must hard-cap concurrency at <= 4');
  assert.equal(workerPlan.waveCount, 2);

  // 3. deck_contract.json + build-slide (p01_cover & p02_strategy with wireframe placeholder)
  const contractPath = path.join(workDir, 'deck_contract.json');
  writeFileSync(contractPath, JSON.stringify({
    schemaVersion: '2.1',
    brandLabel: 'YUANMOU AGENCY',
    canvas: { widthPx: 1280, heightPx: 720 },
    safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
    palette: { bg: '#F8FAFC', surface: '#FFFFFF', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#FF2442', accent2: '#2563EB', border: '#E2E8F0' },
    fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
  }, null, 2));

  const p01Layout = path.join(slidesDir, 'p01_cover', 'layout.json');
  const p01Data = path.join(slidesDir, 'p01_cover', 'data.json');
  writeFileSync(p01Layout, JSON.stringify({
    schemaVersion: '2.1',
    slideIndex: 1,
    pageType: 'cover',
    section: '封面',
    nodes: [
      { id: 't1', slot: 'slot:title', type: 'textbox', rect: { x: 64, y: 120, w: 960, h: 64 }, paragraphs: [{ runs: [{ text: '标题占位', fontSize: 36, bold: true, color: 'theme:textPrimary' }] }] },
    ],
  }, null, 2));
  writeFileSync(p01Data, JSON.stringify({
    schemaVersion: '2.1',
    slots: { 'slot:title': { text: '2026 全域增长年度提案' } },
  }, null, 2));

  const p02Layout = path.join(slidesDir, 'p02_strategy', 'layout.json');
  writeFileSync(p02Layout, JSON.stringify({
    schemaVersion: '2.1',
    slideIndex: 2,
    pageType: 'content',
    section: '核心策略',
    nodes: [
      { id: 't2', type: 'textbox', rect: { x: 64, y: 48, w: 960, h: 52 }, paragraphs: [{ runs: [{ text: '三大核心发力场景', fontSize: 26, bold: true, color: 'theme:textPrimary' }] }] },
      { id: 'ph2', type: 'image', placeholder: true, placeholderLabel: '门店陈列实拍横图', rect: { x: 64, y: 140, w: 520, h: 300 } },
    ],
  }, null, 2));

  const b1 = await runCli(['build-slide', '--contract', contractPath, '--layout', p01Layout, '--data', p01Data, '--page', 'p01_cover']);
  const b2 = await runCli(['build-slide', '--contract', contractPath, '--layout', p02Layout, '--page', 'p02_strategy']);
  assert.equal(b1.ok, true);
  assert.equal(b2.ok, true);
  assert.equal(b2.imagePlaceholdersGuide.length, 1);

  // 4. pack --strict-final --pdf
  const manifestPath = path.join(workDir, 'deck_manifest.json');
  writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: '2.1',
    contractPath: './deck_contract.json',
    slidesDir: './slides',
    pageOrder: ['p01_cover', 'p02_strategy'],
    sections: [
      { name: '封面', pageIds: ['p01_cover'] },
      { name: '核心策略', pageIds: ['p02_strategy'] },
    ],
  }, null, 2));

  const outPptx = path.join(tmp, 'output', 'final.pptx');
  const outPdf = path.join(tmp, 'output', 'compare.pdf');
  const packRes = await runCli(['pack', '--manifest', manifestPath, '--out', outPptx, '--strict-final', '--pdf', outPdf]);
  assert.equal(packRes.ok, true);
  assert.equal(packRes.slideCount, 2);
  assert.equal(packRes.imagePlaceholdersGuide.length, 1);
  assert.ok(existsSync(outPptx));
  assert.ok(existsSync(outPdf));

  // 5. CLI mount -> checkout -> move -> remove end-to-end
  const mountDir = path.join(workDir, 'mounted');
  const mRes = await runCli(['mount', '--in', outPptx, '--work', mountDir]);
  assert.equal(mRes.ok, true);
  assert.equal(mRes.slideOrder.length, 2);

  const coRes = await runCli(['checkout', '--work', mountDir, '--page', '2']);
  assert.equal(coRes.ok, true);
  assert.equal(coRes.slideIndex, 2);

  const mvOut = path.join(tmp, 'output', 'moved.pptx');
  const mvRes = await runCli(['move', '--work', mountDir, '--page', '2', '--to', '1', '--out', mvOut]);
  assert.equal(mvRes.ok, true);
  assert.ok(existsSync(mvOut));
  const mvZip = await readZip(new Uint8Array(readFileSync(mvOut)));
  assert.ok(mvZip.has('ppt/slides/slide1.xml'));
});

test('v2.1 Provider & inspect-ref: transferability, vectorOnly, --page/--exclude, board_assets/, search-decks/deck-outline & ruler ticks', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-v21-prov-'));
  const dbPath = path.join(tmp, 'pages.db');
  const previewPng = path.join(tmp, 'cp01_preview.png');
  writeFileSync(previewPng, (await generateWireframePlaceholderPng({ width: 320, height: 180, label: 'REF' })).bytes);

  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE pages (
      content_page_id TEXT PRIMARY KEY,
      aesthetic_tier REAL,
      full_sha256 TEXT,
      page_type TEXT,
      has_logic_structure INTEGER,
      capacity_tier TEXT,
      image_slots INTEGER,
      text_slots INTEGER,
      result_slots INTEGER,
      page_role TEXT,
      business_topic TEXT,
      business_purpose TEXT,
      archetype TEXT,
      diagram_family TEXT,
      tone_chrome TEXT,
      raw_layout TEXT,
      raw_visual TEXT,
      slot_v2 TEXT,
      preview_locator TEXT
    );
  `);
  const ins = db.prepare(`
    INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  ins.run('CP_VEC_01', 4.8, 'DECK_A', '正文页', 1, 'compact', 0, 5, 3, '策略规划', '小红书种草营销', '方案策略', 'matrix_grid', 'comparison', 'light_clean', '三栏卡片', '纯矢量干净', '3卡', previewPng);
  ins.run('CP_IMG_02', 4.6, 'DECK_B', '正文页', 1, 'rich', 3, 6, 4, '策略规划', '小红书种草营销', '方案策略', 'matrix_grid', 'comparison', 'light_clean', '三栏图文', '含3张配图', '3图', previewPng);
  ins.run('CP_COV_00', 4.9, 'DECK_A', '封面', 0, 'headline', 1, 2, 1, '策略规划', '小红书种草营销', '封面', 'hero_statement', null, 'light_clean', '大字封面', '干净封面', '封面', previewPng);
  ins.run('CP_END_03', 4.7, 'DECK_A', '封底', 0, 'headline', 0, 2, 1, '策略规划', '小红书种草营销', '封底', 'hero_statement', null, 'light_clean', '极简封底', '干净封底', '封底', previewPng);
  db.close();

  const planPath = path.join(tmp, 'pages.json');
  writeFileSync(planPath, JSON.stringify({
    schemaVersion: '2.1',
    pages: [
      { pageId: 'p01_strat', slideIndex: 1, pageType: 'content', pageRole: '策略规划', title: '小红书种草策略', archetype: 'matrix_grid', diagramFamily: 'comparison', hardEntities: ['种草', '投放', '截流'] },
    ],
  }, null, 2));

  const boardHtml = path.join(tmp, 'work', 'selection_board.html');
  const batchRes = await runProviderCli([
    'batch-search',
    '--plan', planPath,
    '--db', dbPath,
    '--out', path.join(tmp, 'work', 'candidates.json'),
    '--board', boardHtml,
    '--page', 'p01_strat',
  ]);
  assert.equal(batchRes.ok, true);
  assert.ok(batchRes.boardAssetsDir && existsSync(batchRes.boardAssetsDir), 'work/board_assets/ must be created');
  const html = readFileSync(boardHtml, 'utf8');
  assert.ok(html.includes('[纯矢量 0 图]'), 'board must render pure-vector badge');
  assert.ok(html.includes('缺图自动留可替换占位框'), 'board must render image-slot placeholder badge');
  assert.ok(html.includes('可迁移性'), 'board must render transferability badge');

  // search-decks & deck-outline
  const decksRes = await runProviderCli(['search-decks', '--db', dbPath, '--query', '小红书']);
  assert.equal(decksRes.ok, true);
  assert.ok(decksRes.decks.length >= 1);
  assert.equal(decksRes.decks[0].deckHash, 'DECK_A');

  const outlineRes = await runProviderCli(['deck-outline', '--db', dbPath, '--deck-hash', 'DECK_A']);
  assert.equal(outlineRes.ok, true);
  assert.equal(outlineRes.pages.length, 3);

  // inspect-ref emits 1280x720 ruler PNG with coordinate ticks
  const refOut = path.join(tmp, 'ref-inspect');
  const refReport = inspectRefImage(previewPng, refOut);
  assert.equal(refReport.hasCoordinateTicks, true);
  assert.ok(existsSync(refReport.rulerPngPath));
});
