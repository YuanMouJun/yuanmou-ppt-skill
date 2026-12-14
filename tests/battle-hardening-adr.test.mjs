import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  compileSlideCapsule,
  linkCapsulesToPptx,
  resolveDeckToSceneGraph,
  resolveInMemoryImage,
  readZip,
  utf8Decode,
} from '../packages/pptx-core/index.mjs';
import { resolveLibreOfficeEnv } from '../packages/pptx-cli/src/render/pipeline.mjs';
import { runCollectAssets } from '../packages/pptx-cli/src/m0-intake/index.mjs';
import { runSearchRefDecks, runRefDeckOutline, runAuditGaps, runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { buildSelectionBoardHtml, runProviderCli, deckOutline } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runQaAuditFull } from '../packages/pptx-cli/src/m4-qa/index.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const DECK_CLI = path.join(REPO_ROOT, 'packages', 'pptx-cli', 'src', 'cli', 'deck.mjs');
const PROVIDER_CLI = path.join(REPO_ROOT, 'skills', 'yuanmou-ppt', 'scripts', 'provider_cli.mjs');

// Minimal valid 1x1 red PNG (68 bytes)
const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function compileTestSlide(slideIr, mediaAssetsObj = {}) {
  const mediaAssets = new Map();
  for (const [k, v] of Object.entries(mediaAssetsObj)) {
    mediaAssets.set(k, v?.hash ? v : resolveInMemoryImage({ bytes: v.bytes, ext: v.ext || '.png' }));
  }
  const contract = {
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    safeArea: { top: 40, right: 40, bottom: 40, left: 40 },
    palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#C8102E', accent2: '#2563EB', border: '#E2E8F0' },
    fonts: { latin: ['Arial'], ea: ['Microsoft YaHei', 'PingFang SC'] },
  };
  const resolved = resolveDeckToSceneGraph({
    contract,
    slides: [slideIr],
    mediaAssets,
  });
  const cap = await compileSlideCapsule(resolved.slides[0], { mediaAssets });
  cap.isAppendix = Boolean(slideIr.isAppendix);
  return cap;
}

test('ADR-005 (B1): linkCapsulesToPptx emits strictly ONE <?xml?> declaration across all XML/rels parts including images, notes & appendix', async () => {
  const slideIr = {
    schemaVersion: '2.3',
    pageId: 'p01_img_notes',
    slideIndex: 1,
    pageType: 'content',
    isAppendix: true,
    background: '#FFFFFF',
    speakerNotes: 'Speaker note verifying notesSlide rels integrity.',
    nodes: [
      {
        id: 't1',
        type: 'textbox',
        rect: { x: 48, y: 40, w: 600, h: 60 },
        paragraphs: [{ runs: [{ text: '标题校验', fontSize: 28, bold: true, color: '#0F172A' }] }],
      },
      {
        id: 'img1',
        type: 'image',
        src: 'fixture.png',
        rect: { x: 700, y: 80, w: 480, h: 360 },
        fit: 'cover',
      },
    ],
  };

  const mediaAssets = {
    'fixture.png': { bytes: new Uint8Array(VALID_1X1_PNG), width: 1, height: 1, ext: '.png', contentType: 'image/png' },
  };
  const cap = await compileTestSlide(slideIr, mediaAssets);
  const pptxBytes = await linkCapsulesToPptx([cap], {
    brandLabel: 'TEST',
    appendixNumbering: true,
  });

  const zip = await readZip(pptxBytes);
  let checkedXmlParts = 0;
  for (const [partName, bytes] of zip.entries()) {
    if (!/\.(xml|rels)$/i.test(partName)) continue;
    checkedXmlParts++;
    const text = utf8Decode(bytes);
    const declMatches = text.match(/<\?xml\b/g) || [];
    assert.ok(
      declMatches.length <= 1,
      `Duplicate XML declaration (${declMatches.length}) found in ${partName}: ${text.slice(0, 140)}`,
    );
  }
  assert.ok(checkedXmlParts >= 5, 'Expected compiled PPTX to contain XML/rels parts');

  const slideRels = utf8Decode(zip.get('ppt/slides/_rels/slide1.xml.rels'));
  assert.equal((slideRels.match(/<\?xml\b/g) || []).length, 1);
  assert.ok(slideRels.includes('../media/'), 'slide1.xml.rels must retain valid media relationship target');
  assert.ok(slideRels.includes('../notesSlides/'), 'slide1.xml.rels must retain valid notesSlide relationship target');
});

test('ADR-006 (B2): resolveLibreOfficeEnv honors caller FONTCONFIG_FILE and auto-detects fallback path when unset', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_adr006_'));
  try {
    const fakeConf = path.join(tmp, 'fonts.conf');
    await fs.writeFile(fakeConf, '<fontconfig/>', 'utf8');

    const preserved = resolveLibreOfficeEnv({ FONTCONFIG_FILE: '/custom/fonts.conf' }, [fakeConf]);
    assert.equal(preserved.FONTCONFIG_FILE, '/custom/fonts.conf');

    const detected = resolveLibreOfficeEnv({ PATH: '/usr/bin' }, ['/nonexistent/fonts.conf', fakeConf]);
    assert.equal(detected.FONTCONFIG_FILE, fakeConf);

    const noneFound = resolveLibreOfficeEnv({ PATH: '/usr/bin' }, ['/nonexistent/a.conf']);
    assert.equal(noneFound.FONTCONFIG_FILE, undefined);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-007 (B3): CLI subcommands intercept --help / -h cleanly with exit 0 and ZERO disk writes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_adr007_help_'));
  try {
    for (const sub of ['plan-workers', 'collect-assets', 'search-ref-decks', 'build-slide', 'pack', 'qa-audit']) {
      const r = spawnSync(process.execPath, [DECK_CLI, sub, '--help'], { cwd: tmp, encoding: 'utf8' });
      assert.equal(r.status, 0, `${sub} --help exited with ${r.status}: ${r.stderr}`);
      assert.ok(r.stdout.includes('Usage:'), `${sub} --help missing Usage block`);
      assert.ok(r.stdout.includes('Example:'), `${sub} --help missing Example block`);
    }
    const pr = spawnSync(process.execPath, [PROVIDER_CLI, 'batch-search', '--help'], { cwd: tmp, encoding: 'utf8' });
    assert.equal(pr.status, 0, `provider batch-search --help failed: ${pr.stderr}`);
    assert.ok(pr.stdout.includes('--limit'), 'provider batch-search --help must document --limit');

    const createdFiles = await fs.readdir(tmp);
    assert.deepEqual(createdFiles, [], `Running --help must never write files, found: ${createdFiles.join(', ')}`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-008 & ADR-009 & ADR-007(B4): M1 pure-text reference deck borrowing, gap feedback, M2 Top-3 default & deck-outline transferability', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_adr008_009_'));
  try {
    const dbPath = path.join(tmp, 'test_index.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        physical_page INTEGER,
        file_name TEXT,
        page_type TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        raw_title TEXT,
        logic TEXT,
        archetype TEXT,
        diagram_family TEXT,
        aesthetic_tier INTEGER,
        transferability TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        capacity_tier TEXT,
        tone_chrome TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        preview_status TEXT,
        page_status TEXT
      );
    `);

    const ins = db.prepare(`
      INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const deckA = 'a'.repeat(64);
    for (let i = 1; i <= 5; i++) {
      ins.run(
        `CP_deckA_0${i}`, deckA, i, '2026小红书美妆种草策略比稿通案.pdf',
        i === 1 ? '封面' : '正文页',
        i === 1 ? '' : '策略规划',
        '美妆个护；种草与KFS',
        i === 1 ? '2026美妆种草全案' : `步骤${i}：精准人群分层与内容种草破局`,
        i === 1 ? '' : '层层递进逻辑推导',
        i === 1 ? 'hero_statement' : 'process_pipeline',
        i === 1 ? null : 'flow',
        5, 'universal', 0, 4, 'compact', 'light:frameless',
        `清爽四栏结构${i}`, '高端极简视觉', 'ok', '可核',
      );
    }
    // Add 8 distinct non-deckA content slides so wide recall > 3 and default board caps at 3
    for (let j = 1; j <= 8; j++) {
      const dh = String(j).repeat(64);
      ins.run(
        `CP_pool_${j}`, dh, 2, `参考方案_${j}.pdf`,
        '正文页', '策略规划', '快消品牌', `通用策略页_${j}`, '对比分析',
        'process_pipeline', 'flow', 4, 'adaptable', 0, 4, 'compact', 'light:bordered',
        `三栏卡片结构_${j}`, '简洁商业风', 'ok', '可核',
      );
    }
    db.close();

    // 1. M1 pure-text reference deck search (zero visual fields!)
    const deckSearch = await runSearchRefDecks({ dbPath, query: '美妆 种草 策略', limit: 5 });
    assert.equal(deckSearch.ok, true);
    assert.equal(deckSearch.mode, 'pure-text-strategy');
    assert.ok(deckSearch.decks.length >= 1);
    assert.equal(deckSearch.decks[0].deckHash, deckA);
    assert.equal('avgStars' in deckSearch.decks[0], false, 'M1 search must never leak visual aesthetic scores');

    // 2. M1 pure-text deck outline
    const m1Outline = await runRefDeckOutline({ dbPath, deckHash: deckA.slice(0, 12) });
    assert.equal(m1Outline.slideCount, 5);
    assert.equal(m1Outline.pages[0].physicalPage, 1);
    assert.equal('stars' in m1Outline.pages[0], false, 'M1 outline must stay strictly pure-text');
    assert.equal('rawVisual' in m1Outline.pages[0], false);

    // 3. B4: M2 deckOutline exposes transferability & transferabilityLabel
    const m2Outline = deckOutline(dbPath, deckA.slice(0, 12));
    assert.equal(m2Outline.slides.length, 5);
    assert.equal(m2Outline.slides[0].transferability, 5);
    assert.equal(m2Outline.slides[0].transferabilityLabel, 'universal');

    // 4. M1 audit-gaps data + image gap feedback Markdown
    const planPath = path.join(tmp, 'pages.json');
    const assetsPath = path.join(tmp, 'asset_manifest.json');
    const gapsPath = path.join(tmp, 'gaps_report.json');
    const gapsMdPath = path.join(tmp, 'gaps_feedback.md');
    writeFileSync(assetsPath, JSON.stringify({ assets: [] }), 'utf8');
    writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: '品牌种草策划',
      borrowedDecks: [{ deckHash: deckA, fileName: '2026小红书美妆种草策略比稿通案.pdf' }],
      pages: [
        {
          pageId: 'p01_cover',
          slideIndex: 1,
          pageType: 'cover',
          pageRole: null,
          title: '封面标题',
          visualRelation: '左红弧大字主标题与右满出血海报',
          hardEntities: ['主标题', '副标题', '主办方', '时间', '地点'],
          missingImages: [{ description: '品牌透明底主 Logo', count: 1, orientation: 'logo_cutout' }],
          borrowedFrom: { deckHash: deckA, fileName: '2026小红书美妆种草策略比稿通案.pdf', physicalPage: 1, contentPageId: 'CP_deckA_01', borrowMode: 'whole_deck' },
          topology: { nodeCount: 2, weightMode: 'asymmetric', verticalLayers: 2, maxNestingDepth: 1, usesTable: false },
        },
        {
          pageId: 'p02_strategy',
          slideIndex: 2,
          pageType: 'content',
          pageRole: '策略规划',
          title: '以三步分层拉升核心人群转化',
          logicType: 'flow',
          hardEntities: ['人群分层', '内容种草'],
          missingData: ['近90天基准转化率'],
          borrowedFrom: { deckHash: deckA, fileName: '2026小红书美妆种草策略比稿通案.pdf', physicalPage: 2, contentPageId: 'CP_deckA_02', borrowMode: 'frame_and_logic' },
          topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 2, maxNestingDepth: 1, usesTable: false },
        },
      ],
    }), 'utf8');

    const valRes = runValidatePlan({ planPath });
    assert.equal(valRes.ok, true);
    const gapRes = runAuditGaps({ planPath, assetsPath, outPath: gapsPath, mdOutPath: gapsMdPath });
    assert.equal(gapRes.dataGaps.length, 1);
    assert.equal(gapRes.imageGaps.length, 1);
    assert.ok(gapRes.gapFeedbackMarkdown.includes('近90天基准转化率'));
    assert.ok(gapRes.gapFeedbackMarkdown.includes('品牌透明底主 Logo'));
    assert.ok(existsSync(gapsMdPath));

    // 5. ADR-009: M2 batch-search defaults to Top-3 board, elevates M1 borrowedFrom, clean empty pageRole tag
    const candPath = path.join(tmp, 'batch_candidates.json');
    const boardPath = path.join(tmp, 'selection_board.html');
    const bpPath = path.join(tmp, 'deck_blueprint.json');
    const batchSummary = await runProviderCli([
      'batch-search',
      '--plan', planPath,
      '--db', dbPath,
      '--style', 'consulting',
      '--tone', 'light',
      '--no-previews',
      '--out', candPath,
      '--board', boardPath,
    ]);
    assert.equal(batchSummary.boardLimitPerPage, 3);
    assert.equal(batchSummary.recallPoolPerPage, 10);

    const batchData = JSON.parse(await fs.readFile(candPath, 'utf8'));
    const p2 = batchData.pages.find((p) => p.pageId === 'p02_strategy');
    assert.ok(p2.candidates.length <= 3, `Expected <=3 board candidates, got ${p2.candidates.length}`);
    assert.equal(p2.candidates[0].slideId, 'CP_deckA_02');
    assert.equal(p2.candidates[0].fromM1Reference, true);

    const boardHtml = await fs.readFile(boardPath, 'utf8');
    assert.ok(boardHtml.includes('M1参考原页'), 'Selection board should badge M1 borrowed reference slide');
    assert.ok(!boardHtml.includes('<div class="tag">cover · </div>'), 'B4: empty pageRole must not render orphan separator');

    // Minimalist cover must NOT force columnExpansionRequired even when hardEntities > slot capacity
    const bp = await runProviderCli(['build-blueprint', '--candidates', candPath, '--out', bpPath]);
    const bpCover = bp.slides.find((s) => s.pageId === 'p01_cover');
    assert.equal(bpCover.columnExpansionRequired, false);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-011 (A4): M4 runQaAuditFull detects legacy borrowed-deck term leakage in compiled PPTX', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_adr011_'));
  try {
    const sha = 'd'.repeat(64);
    const fidPath = path.join(tmp, 'FIDELITY.md');
    await fs.writeFile(fidPath, `Score: 90/100\nP0: 0\nRound: 1\nRender-SHA256: ${sha}\n`, 'utf8');

    const cap = await compileTestSlide({
      schemaVersion: '2.3',
      pageId: 'p01',
      slideIndex: 1,
      pageType: 'content',
      nodes: [{
        id: 't1',
        type: 'textbox',
        rect: { x: 40, y: 40, w: 600, h: 60 },
        paragraphs: [{ runs: [{ text: '不小心残留了西门子旧方案文案', fontSize: 24, color: '#0F172A' }] }],
      }],
    });
    const pptxPath = path.join(tmp, 'leaked.pptx');
    await fs.writeFile(pptxPath, await linkCapsulesToPptx([cap], {}));

    const leaked = await runQaAuditFull({
      fidelityPath: fidPath,
      expectedRenderSha256: sha,
      pptxPath,
      sourceTerms: ['西门子', '伊利安慕希'],
    });
    assert.equal(leaked.ok, false);
    assert.ok(leaked.reasons.some((r) => r.includes('SOURCE_DECK_LEAKAGE')));

    const clean = await runQaAuditFull({
      fidelityPath: fidPath,
      expectedRenderSha256: sha,
      pptxPath,
      sourceTerms: ['无关品牌XYZ'],
    });
    assert.equal(clean.ok, true);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-013 (P3): M0 collect-assets supports multi-source merge, SHA-256 dedupe, magic-byte integrity & PPTX sourceSlideIndex', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_adr013_m0_'));
  try {
    const dir1 = path.join(tmp, 'dir1');
    const dir2 = path.join(tmp, 'dir2');
    mkdirSync(dir1, { recursive: true });
    mkdirSync(dir2, { recursive: true });
    writeFileSync(path.join(dir1, 'valid_a.png'), VALID_1X1_PNG);
    writeFileSync(path.join(dir1, 'empty.png'), Buffer.alloc(0));
    writeFileSync(path.join(dir2, 'dup_a.png'), VALID_1X1_PNG);
    writeFileSync(path.join(dir2, 'corrupt.jpg'), Buffer.from('NOT_A_REAL_JPEG_BYTES'));

    // Build a real 1-slide PPTX embedding a different PNG so we test PPTX sourceSlideIndex extraction
    const slidePptxPath = path.join(tmp, 'deck.pptx');
    const cap = await compileTestSlide({
      schemaVersion: '2.3',
      pageId: 'p01',
      slideIndex: 1,
      pageType: 'content',
      nodes: [{ id: 'img', type: 'image', src: 'slide_photo.png', rect: { x: 40, y: 40, w: 200, h: 200 } }],
    }, { 'slide_photo.png': { bytes: new Uint8Array(VALID_1X1_PNG), width: 1, height: 1, ext: '.png', contentType: 'image/png' } });
    await fs.writeFile(slidePptxPath, await linkCapsulesToPptx([cap], {}));

    const outPath = path.join(tmp, 'work', 'asset_manifest.json');
    const res = await runCollectAssets({
      dirs: [dir1, dir2],
      pptxFiles: [slidePptxPath],
      outPath,
    });
    assert.equal(res.totalCount, 1, 'Identical PNG across dir1, dir2 & pptx should deduplicate to 1');
    assert.equal(res.duplicatesSkipped, 2);
    assert.equal(res.corruptCount, 2, 'Empty PNG and corrupt JPG must be quarantined in corruptAssets');
    assert.deepEqual(res.assets[0].sourceSlideNumbers, [1]);
    assert.equal(res.assets[0].sourceSlideIndex, 1);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
