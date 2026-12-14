/**
 * @yuanmou/pptx-kit v2.0.0-rc.1 Regression & Production Hardening Suite.
 * Covers all 8 production defects audited in v2.0.0-beta.1:
 *   1. Real 118k SQLite `pages` schema & `v3_rubric` 16/12 enums (+ nullable diagramFamily)
 *   2. Selection Board preview thumbnails, M2->M3 refs landing & bound customProvider hook
 *   3. txBodyEl native logical paragraphs, non-doubled triangle padding & compact pill wrap="none"
 *   4. 64 linear icons default stroke-only (no solid black fill) in PPTX & SVG
 *   5. Real `mode: "clone"` & `mode: "graft"` master template compilation
 *   6. Connectors flipH/flipV & zero-extent, 2D table merge Map, 26-base chart axes & Path A embedded .xlsx dual-write
 *   7. Table cells audited in G05/G08/G11 (direct + reverse-parse) & system font auto-mount
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import {
  validatePagesPlan,
  VALID_V3_ARCHETYPES,
  VALID_V3_DIAGRAM_FAMILIES,
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  renderSlideToSvg,
  compileDeckWithMasterTemplate,
  inspectPptxTemplate,
  applySurgeryPlan,
  parsePptxToResolvedDeck,
  runAll11HardGates,
  FontRegistry,
  readZip,
  parseXml,
  utf8Decode,
  findAll,
} from '../packages/pptx-core/index.mjs';

import {
  probeIndexCapabilities,
  searchSlidesV2,
  harvestPrecompiledIr,
} from '../packages/pptx-cli/src/providers/sqlite-v2.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/cli/provider.mjs';
import { loadSystemFontRegistry } from '../packages/pptx-cli/src/font/system-fonts.mjs';
import { encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';

const BASE_CONTRACT = {
  schemaVersion: '2.0',
  canvas: { widthPx: 1280, heightPx: 720 },
  safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
  surfaceGrammar: { cardRadiusPx: 12, borderWidthPx: 1, fillStyle: 'flat-card', shadowPreset: 'none' },
  palette: { bg: '#F8FAFC', surface: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB', accent2: '#0EA5E9' },
  fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
};

test('RC1-1: Real 118k SQLite `pages` table schema & strict v3_rubric 16/12 enums (+ nullable diagramFamily)', () => {
  assert.equal(VALID_V3_ARCHETYPES.size, 16);
  assert.equal(VALID_V3_DIAGRAM_FAMILIES.size, 12);

  // Nullable diagramFamily on cover & table pages is valid; fake enums are rejected
  const validPlan = {
    schemaVersion: '2.0',
    copyPolicy: 'distill',
    pages: [
      { slideIndex: 1, pageType: 'cover', pageRole: '策略规划', title: '2026 Q3 品牌全案', archetype: 'hero_statement', diagramFamily: null, topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, maxNestingDepth: 1, usesTable: false } },
      { slideIndex: 2, pageType: 'content', pageRole: '策略规划', title: '三栏矩阵', archetype: 'matrix_grid', diagramFamily: 'comparison', topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 2, maxNestingDepth: 2, usesTable: false } },
    ],
  };
  assert.equal(validatePagesPlan(validPlan).ok, true);

  const fakeEnumPlan = {
    schemaVersion: '2.0',
    pages: [
      { slideIndex: 1, pageType: 'content', pageRole: '策略规划', title: '假枚举测试', archetype: 'three_column_pillars', diagramFamily: 'parallel_pillars' },
    ],
  };
  const fakeRes = validatePagesPlan(fakeEnumPlan);
  assert.equal(fakeRes.ok, false);
  assert.ok(fakeRes.errors.some((e) => e.includes('archetype')));
  assert.ok(fakeRes.errors.some((e) => e.includes('diagramFamily')));

  // Build real `pages` schema SQLite DB
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-rc1-pages-'));
  try {
    const dbPath = path.join(tmpDir, 'ppt-index-lite.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        aesthetic_tier INTEGER,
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
        preview_locator TEXT,
        precompiled_ir TEXT
      );
      CREATE VIRTUAL TABLE pages_fts USING fts5(content_page_id, business_topic, raw_layout, raw_visual);
      INSERT INTO pages VALUES
        ('CP_REAL_01', 5, 'sha_deck_1', '正文页', 1, 'compact', 1, 3, 1, '策略规划', '小红书种草', '策略拆解', 'matrix_grid', 'comparison', 'light_clean', '三栏卡片', '白色极简', '{"columns":3}', 'thumbs/cp01.png', NULL),
        ('CP_REAL_02', 5, 'sha_deck_2', '正文页', 0, 'compact', 0, 1, 0, '策略规划', '纯装饰页', '过渡', 'hero_statement', NULL, 'light_clean', '空白过渡', '白色极简', '{"columns":1}', 'thumbs/cp02.png', NULL),
        ('CP_REAL_03', 5, 'sha_deck_3', '封面', 0, 'headline', 1, 2, 0, '策略规划', '品牌封面', '开篇', 'hero_statement', NULL, 'dark_chrome', '全出血大图封面', '深色科技', '{"columns":1}', 'thumbs/cp03.png', NULL);
      INSERT INTO pages_fts VALUES
        ('CP_REAL_01', '小红书种草', '三栏卡片', '白色极简'),
        ('CP_REAL_02', '纯装饰页', '空白过渡', '白色极简'),
        ('CP_REAL_03', '品牌封面', '全出血大图封面', '深色科技');
    `);
    db.close();

    const roDb = new DatabaseSync(dbPath, { open: true, readOnly: true });
    let caps;
    try { caps = probeIndexCapabilities(roDb); } finally { roDb.close(); }
    assert.equal(caps.tableName, 'pages');
    assert.equal(caps.idCol, 'content_page_id');
    assert.equal(caps.tierCol, 'aesthetic_tier');
    assert.equal(caps.deckHashCol, 'full_sha256');
    assert.equal(caps.hasFts5, true);
    assert.equal(caps.ftsTableName, 'pages_fts');

    // Content search must filter page_type='正文页' and has_logic_structure=1
    const contentRes = searchSlidesV2(dbPath, {
      pageType: 'content',
      pageRole: '策略规划',
      archetype: 'matrix_grid',
      capacityTier: 'compact',
      preferredTonePolarity: 'light',
      limit: 5,
    });
    assert.equal(contentRes.candidates.length, 1);
    assert.equal(contentRes.candidates[0].slideId, 'CP_REAL_01');
    assert.equal(contentRes.candidates[0].capacityTier, 'compact');
    assert.equal(contentRes.candidates[0].imageSlots, 1);

    // Cover search must match page_type='封面' without requiring has_logic_structure=1
    const coverRes = searchSlidesV2(dbPath, { pageType: 'cover', limit: 5 });
    assert.equal(coverRes.candidates.length, 1);
    assert.equal(coverRes.candidates[0].slideId, 'CP_REAL_03');

    // Harvest precompiled IR back to `pages` via `content_page_id`
    const harv = harvestPrecompiledIr({
      dbPath,
      slideId: 'CP_REAL_01',
      slideIr: { schemaVersion: '2.0', slideIndex: 1, mode: 'compose', nodes: [] },
    });
    assert.equal(harv.updated, 1);
    assert.equal(harv.tableName, 'pages');
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC1-2: Selection board preview thumbnails, M2->M3 refs landing & bound customProvider hook', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym-rc1-board-'));
  try {
    const dbPath = path.join(tmpDir, 'pages.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        aesthetic_tier INTEGER,
        full_sha256 TEXT,
        page_type TEXT,
        has_logic_structure INTEGER,
        capacity_tier TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        page_role TEXT,
        archetype TEXT,
        diagram_family TEXT,
        tone_chrome TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        slot_v2 TEXT,
        preview_locator TEXT
      );
      INSERT INTO pages VALUES
        ('CP_THUMB_01', 5, 'sha_thumb_1', '正文页', 1, 'compact', 1, 3, '策略规划', 'matrix_grid', 'comparison', 'light_clean', '三栏结构', '白底蓝标', '{"columns":3}', 'thumbs/CP_THUMB_01.png');
    `);
    db.close();

    const planPath = path.join(tmpDir, 'work/pages.json');
    mkdirSync(path.dirname(planPath), { recursive: true });
    writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.0',
      tonePolarity: 'light',
      pages: [{
        slideIndex: 1,
        pageType: 'content',
        pageRole: '策略规划',
        title: '缩略图与参考图落地验证',
        archetype: 'matrix_grid',
        diagramFamily: 'comparison',
        hardEntities: ['A', 'B', 'C'],
      }],
    }));

    // Write a `this`-dependent custom-providers.local.mjs to verify .bind(customProvider)
    const pngBytes = encodePng(32, 18, new Uint8Array(32 * 18 * 4).fill(180));
    const mockProviderPath = path.join(tmpDir, 'custom-provider.mjs');
    writeFileSync(mockProviderPath, `
      const PNG_B64 = ${JSON.stringify(Buffer.from(pngBytes).toString('base64'))};
      export default {
        tag: 'bound-ok',
        async downloadPreview(cand) {
          if (this.tag !== 'bound-ok') throw new Error('this binding lost!');
          return Buffer.from(PNG_B64, 'base64');
        },
      };
    `);

    const boardPath = path.join(tmpDir, 'work/selection_board.html');
    const candPath = path.join(tmpDir, 'work/batch_candidates.json');
    const cacheDir = path.join(tmpDir, 'work/preview-cache');
    const batchRes = await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--board', boardPath,
      '--out', candPath,
      '--cache-dir', cacheDir,
      '--custom-provider', mockProviderPath,
    ]);
    assert.equal(batchRes.ok, true);
    const html = readFileSync(boardPath, 'utf8');
    assert.ok(html.includes('<img '), 'selection_board.html must render <img> thumbnails');
    assert.ok(html.includes('loading="lazy"'), 'selection_board.html thumbnails must use loading="lazy"');

    const bpPath = path.join(tmpDir, 'work/deck_blueprint.json');
    const refsDir = path.join(tmpDir, 'work/refs');
    const bp = await runProviderCli([
      'build-blueprint',
      '--candidates', candPath,
      '--out', bpPath,
      '--refs-out', refsDir,
      '--cache-dir', cacheDir,
    ]);
    const landedRef = path.join(refsDir, 'slide-01.png');
    assert.equal(existsSync(landedRef), true, 'build-blueprint must copy selected preview to work/refs/slide-01.png');
    assert.equal(bp.slides[0].refPngPath, landedRef);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('RC1-3: txBodyEl emits 1 <a:p> per logical paragraph, non-doubled triangle padPx & compact pill wrap="none"', async () => {
  const slide = {
    schemaVersion: '2.0',
    phase: 'phase2',
    slideIndex: 1,
    mode: 'compose',
    nodes: [
      {
        id: 'multi_wrap_box',
        type: 'textbox',
        rect: { x: 60, y: 60, w: 240, h: 120 },
        paragraphs: [
          { runs: [{ text: '这是一段足够长会自动折成三行的单一逻辑段落文案用于验证原生自动换行能力。', fontSize: 14, color: '#0F172A' }] },
        ],
      },
      {
        id: 'tri_shape',
        type: 'shape',
        preset: 'triangle',
        rect: { x: 360, y: 60, w: 300, h: 240 },
        fill: '#EFF6FF',
        paragraphs: [{ align: 'center', runs: [{ text: '核心顶点', fontSize: 13, color: '#0F172A' }] }],
      },
      {
        id: 'compact_pill',
        type: 'shape',
        preset: 'roundRect',
        radius: 13,
        rect: { x: 700, y: 60, w: 120, h: 26 },
        fill: '#2563EB',
        paragraphs: [{ align: 'center', runs: [{ text: '核心指标', fontSize: 12, bold: true, color: '#FFFFFF' }] }],
      },
    ],
  };

  const deck = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [slide] });
  const wrapNode = deck.slides[0].nodes.find((n) => n.id === 'multi_wrap_box');
  assert.ok(wrapNode.text.lines.length >= 2, 'Paragraph should wrap into multiple visual lines');
  assert.equal(wrapNode.text.paragraphs.length, 1, 'Logical paragraph count must remain 1');

  const pptxBytes = await compileSceneGraphToPptx(deck);
  const files = await readZip(pptxBytes);
  const s1Ast = parseXml(utf8Decode(files.get('ppt/slides/slide1.xml')));
  const shapes = findAll(s1Ast, 'p:sp');

  const getSpByName = (name) => shapes.find((sp) => findAll(sp, 'p:cNvPr')[0]?.attrs?.name === name);

  // 1. Multi-line wrapped single paragraph -> 1 <a:p>
  const wrapSp = getSpByName('multi_wrap_box');
  const wrapPs = findAll(wrapSp, 'a:p');
  assert.equal(wrapPs.length, 1, 'Wrapped single logical paragraph must compile to exactly 1 <a:p>');

  // 2. Triangle padding uses padPx (<= 16px = 152400 EMU), NOT 0.48x inscribed offset
  const triSp = getSpByName('tri_shape');
  const triBodyPr = findAll(triSp, 'a:bodyPr')[0];
  const triLIns = Number(triBodyPr.attrs.lIns);
  assert.ok(triLIns <= 160000, `Triangle lIns (${triLIns}) must not double-deduct inscribed margin`);

  // 3. Compact 26px pill emits wrap="none"
  const pillSp = getSpByName('compact_pill');
  const pillBodyPr = findAll(pillSp, 'a:bodyPr')[0];
  assert.equal(pillBodyPr.attrs.wrap, 'none', 'Compact 26px single-line pill must emit wrap="none"');
});

test('RC1-4: 64 linear icons default to stroke-only (no solid black fill) in PPTX and SVG', async () => {
  const iconNames = ['bar-chart', 'plus', 'check', 'target'];
  const slide = {
    schemaVersion: '2.0',
    phase: 'phase2',
    slideIndex: 1,
    mode: 'compose',
    nodes: iconNames.map((name, idx) => ({
      id: `ico_${name}`,
      type: 'icon',
      name,
      color: '#2563EB',
      rect: { x: 80 + idx * 80, y: 120, w: 32, h: 32 },
    })),
  };

  const deck = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [slide] });
  const svg = renderSlideToSvg(deck.slides[0], { canvas: { widthPx: deck.widthPx, heightPx: deck.heightPx } });
  assert.ok(svg.includes('fill="none"'), 'SVG linear icon must render fill="none"');
  assert.ok(svg.includes('stroke-linecap="round"'), 'SVG linear icon must render stroke-linecap="round"');
  assert.ok(svg.includes('stroke-linejoin="round"'), 'SVG linear icon must render stroke-linejoin="round"');

  const pptxBytes = await compileSceneGraphToPptx(deck);
  const files = await readZip(pptxBytes);
  const s1Ast = parseXml(utf8Decode(files.get('ppt/slides/slide1.xml')));
  const shapes = findAll(s1Ast, 'p:sp');
  assert.equal(shapes.length, 4);

  for (const sp of shapes) {
    const spPr = findAll(sp, 'p:spPr')[0];
    assert.ok(findAll(spPr, 'a:noFill').length >= 1, 'Linear icon must emit <a:noFill/>');
    const ln = findAll(spPr, 'a:ln')[0];
    assert.ok(ln, 'Linear icon must emit <a:ln>');
    assert.equal(ln.attrs.cap, 'rnd', 'Linear icon stroke must set cap="rnd"');
    assert.ok(findAll(ln, 'a:round').length === 1, 'Linear icon stroke must emit <a:round/>');
  }
});

test('RC1-5: Real mode="clone" and mode="graft" master template compilation preserves brand chrome and passes 11 gates', async () => {
  // Build a 2-slide corporate master template PPTX
  const masterSlides = [
    {
      schemaVersion: '2.0',
      phase: 'phase2',
      slideIndex: 1,
      mode: 'compose',
      background: '#0F172A',
      nodes: [
        { id: 'MasterLogo', type: 'shape', preset: 'roundRect', radius: 6, rect: { x: 48, y: 24, w: 120, h: 28 }, fill: '#FF2442', paragraphs: [{ align: 'center', runs: [{ text: 'BRAND VI', fontSize: 12, bold: true, color: '#FFFFFF' }] }] },
        { id: 'CoverTitle', type: 'textbox', rect: { x: 80, y: 260, w: 960, h: 80 }, paragraphs: [{ runs: [{ text: '母版封面默认标题', fontSize: 36, bold: true, color: '#FFFFFF' }] }] },
      ],
    },
    {
      schemaVersion: '2.0',
      phase: 'phase2',
      slideIndex: 2,
      mode: 'compose',
      background: '#FFFFFF',
      nodes: [
        // Header chrome outside safeArea.top (y=12, h=24 => bottom=36 <= 48)
        { id: 'HeaderChrome', role: 'header', type: 'textbox', rect: { x: 48, y: 12, w: 400, h: 24 }, paragraphs: [{ runs: [{ text: 'YUANMOU CONFIDENTIAL', fontSize: 10, color: '#475569' }] }] },
        // Old body shape strictly inside safeArea (should be removed by graft)
        { id: 'OldBodyPlaceholder', type: 'shape', rect: { x: 80, y: 140, w: 600, h: 300 }, fill: '#E2E8F0', paragraphs: [{ runs: [{ text: '旧母版正文占位内容', fontSize: 16, color: '#0F172A' }] }] },
        // Footer chrome outside safeArea.bottom (y=688, h=22 => top=688 >= 680)
        { id: 'FooterChrome', role: 'footer', type: 'textbox', rect: { x: 48, y: 688, w: 300, h: 22 }, paragraphs: [{ runs: [{ text: '© 2026 Yuanmou Strategy', fontSize: 9, color: '#475569' }] }] },
      ],
    },
  ];
  const masterResolved = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: masterSlides });
  const masterPptxBytes = await compileSceneGraphToPptx(masterResolved);

  // Target Deck: Slide 1 = clone master slide 1 + patch CoverTitle; Slide 2 = graft master slide 2 + new shape/icon/table/chart
  const targetSlides = [
    {
      schemaVersion: '2.0',
      phase: 'phase2',
      slideIndex: 1,
      mode: 'clone',
      sourceSlideIndex: 1,
      textPatches: [
        { targetId: 'CoverTitle', paragraphs: [{ runs: [{ text: '2026 Q3 品牌全案战略提案', fontSize: 36, bold: true, color: '#FFFFFF' }] }] },
      ],
      nodes: [],
    },
    {
      schemaVersion: '2.0',
      phase: 'phase2',
      slideIndex: 2,
      mode: 'graft',
      sourceSlideIndex: 2,
      nodes: [
        { id: 'NewHeading', type: 'textbox', rect: { x: 64, y: 72, w: 800, h: 44 }, paragraphs: [{ runs: [{ text: 'Q3 增长策略拆解', fontSize: 24, bold: true, color: '#0F172A' }] }] },
        { id: 'NewIcon', type: 'icon', name: 'target', color: '#2563EB', rect: { x: 64, y: 136, w: 28, h: 28 } },
        {
          id: 'NewTable', type: 'table', rect: { x: 64, y: 180, w: 520, h: 160 },
          columns: ['1fr', '1fr'],
          rows: [
            { cells: [{ paragraphs: [{ runs: [{ text: '渠道', fontSize: 13, bold: true, color: '#0F172A' }] }] }, { paragraphs: [{ runs: [{ text: '目标 ROI', fontSize: 13, bold: true, color: '#0F172A' }] }] }] },
            { cells: [{ paragraphs: [{ runs: [{ text: '小红书', fontSize: 13, color: '#0F172A' }] }] }, { paragraphs: [{ runs: [{ text: '3.2x', fontSize: 13, color: '#0F172A' }] }] }] },
          ],
        },
        {
          id: 'NewChart', type: 'chart', chartType: 'bar', rect: { x: 620, y: 180, w: 560, h: 320 },
          categories: ['Q1', 'Q2', 'Q3'],
          series: [{ name: '营收', values: [120, 180, 260] }],
        },
      ],
    },
  ];
  const resolvedTarget = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: targetSlides });
  const compiled = await compileDeckWithMasterTemplate({
    resolvedDeck: resolvedTarget,
    masterPptxBytes,
    contract: BASE_CONTRACT,
  });

  assert.equal(compiled.audit.clonedCount, 1);
  assert.equal(compiled.audit.graftedCount, 1);

  const outMeta = await inspectPptxTemplate(compiled.pptxBytes);
  assert.equal(outMeta.slideCount, 2);
  const outZip = await readZip(compiled.pptxBytes);
  const s1Xml = utf8Decode(outZip.get(outMeta.slides[0].partPath));
  const s2Xml = utf8Decode(outZip.get(outMeta.slides[1].partPath));

  assert.ok(s1Xml.includes('BRAND VI'), 'Clone slide must preserve master logo');
  assert.ok(s1Xml.includes('2026 Q3 品牌全案战略提案'), 'Clone slide must patch title text');
  assert.ok(s2Xml.includes('YUANMOU CONFIDENTIAL'), 'Graft slide must preserve header chrome outside safeArea');
  assert.ok(s2Xml.includes('© 2026 Yuanmou Strategy'), 'Graft slide must preserve footer chrome outside safeArea');
  assert.equal(s2Xml.includes('旧母版正文占位内容'), false, 'Graft slide must clear old body inside safeArea');
  assert.ok(s2Xml.includes('Q3 增长策略拆解'), 'Graft slide must inject new heading');
  assert.ok(s2Xml.includes('小红书'), 'Graft slide must inject new table');
  assert.ok(outZip.has('ppt/charts/chart1.xml'), 'Graft slide must wire chart XML & rels');

  const qa = await runAll11HardGates({ resolvedDeck: compiled.resolvedDeck, pptxBytes: compiled.pptxBytes });
  assert.equal(qa.ok, true, `Master template compile failed 11 hard gates: ${JSON.stringify(qa.gates.filter((g) => g.status === 'fail'))}`);
});

test('RC1-6: Connector flipH/flipV & zero-extent, 2D table merge Map, 26-base chart axes & Path A embedded .xlsx dual-write', async () => {
  const manySeries = Array.from({ length: 28 }, (_, i) => ({ name: `S${i + 1}`, values: [10 + i, 20 + i] }));
  const slide = {
    schemaVersion: '2.0',
    phase: 'phase2',
    slideIndex: 1,
    mode: 'compose',
    nodes: [
      {
        id: 'rev_curved_conn',
        type: 'connector',
        connectorType: 'curved',
        from: { x: 400, y: 200 },
        to: { x: 120, y: 80 },
        tailEnd: 'triangle',
      },
      {
        id: 'horiz_conn',
        type: 'connector',
        from: { x: 100, y: 260 },
        to: { x: 360, y: 260 },
      },
      {
        id: 'merge_table',
        type: 'table',
        rect: { x: 60, y: 300, w: 600, h: 240 },
        columns: ['1fr', '1fr', '1fr'],
        rows: [
          { cells: [{ colSpan: 3, paragraphs: [{ runs: [{ text: '三列通栏表头', fontSize: 13, bold: true }] }] }] },
          { cells: [{ rowSpan: 2, colSpan: 2, paragraphs: [{ runs: [{ text: '2x2 合并区', fontSize: 13 }] }] }, { paragraphs: [{ runs: [{ text: 'R1C2', fontSize: 13 }] }] }] },
          { cells: [{ paragraphs: [{ runs: [{ text: 'R2C2', fontSize: 13 }] }] }] },
        ],
      },
      {
        id: 'wide_chart',
        type: 'chart',
        chartType: 'bar',
        rect: { x: 680, y: 120, w: 540, h: 360 },
        categories: ['Q1', 'Q2'],
        series: manySeries,
      },
    ],
  };

  const deck = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [slide] });
  const pptxBytes = await compileSceneGraphToPptx(deck);
  const files = await readZip(pptxBytes);
  const s1Ast = parseXml(utf8Decode(files.get('ppt/slides/slide1.xml')));

  // 1. Reverse curved connector -> flipH="1" flipV="1" + curvedConnector3
  const cxns = findAll(s1Ast, 'p:cxnSp');
  const revCxn = cxns.find((c) => findAll(c, 'p:cNvPr')[0]?.attrs?.name === 'rev_curved_conn');
  const revXfrm = findAll(revCxn, 'a:xfrm')[0];
  assert.equal(revXfrm.attrs.flipH, '1');
  assert.equal(revXfrm.attrs.flipV, '1');
  assert.equal(findAll(revCxn, 'a:prstGeom')[0].attrs.prst, 'curvedConnector3');

  // 2. Horizontal connector -> cy="0"
  const horizCxn = cxns.find((c) => findAll(c, 'p:cNvPr')[0]?.attrs?.name === 'horiz_conn');
  assert.equal(findAll(horizCxn, 'a:ext')[0].attrs.cy, '0');

  // 3. 3-col & 2x2 merged table
  const trs = findAll(s1Ast, 'a:tr');
  const r0Cells = findAll(trs[0], 'a:tc');
  assert.equal(r0Cells[0].attrs.gridSpan, '3');
  assert.equal(r0Cells[1].attrs.hMerge, '1');
  assert.equal(r0Cells[2].attrs.hMerge, '1');
  const r1Cells = findAll(trs[1], 'a:tc');
  assert.equal(r1Cells[0].attrs.rowSpan, '2');
  assert.equal(r1Cells[0].attrs.gridSpan, '2');
  assert.equal(r1Cells[1].attrs.hMerge, '1');
  const r2Cells = findAll(trs[2], 'a:tc');
  assert.equal(r2Cells[0].attrs.vMerge, '1');
  assert.equal(r2Cells[1].attrs.hMerge, '1');
  assert.equal(r2Cells[1].attrs.vMerge, '1');

  // 4. Chart 26-base column letters (series 27 => col index 27 => AB) + axis tick/cross elements
  const chartXml = utf8Decode(files.get('ppt/charts/chart1.xml'));
  assert.ok(chartXml.includes('$AB$1'), 'Chart formula must use 26-base Excel column letters (AB)');
  assert.ok(chartXml.includes('c:majorTickMark'), 'Chart axes must emit c:majorTickMark');
  assert.ok(chartXml.includes('c:crossAx'), 'Chart axes must emit c:crossAx');

  // 5. Path A chartPatches updates BOTH chart1.xml AND embedded chart1.xlsx
  const surgery = await applySurgeryPlan(pptxBytes, {
    chartPatches: [{
      slideIndex: 1,
      chartIndex: 0,
      categories: ['2025', '2026'],
      series: [{ name: 'UpdatedGMV', values: [555, 888] }],
    }],
  });
  const outFiles = await readZip(surgery.pptxBytes);
  const patchedChartXml = utf8Decode(outFiles.get('ppt/charts/chart1.xml'));
  assert.ok(patchedChartXml.includes('888'));
  const embXlsxBytes = outFiles.get('ppt/embeddings/chart1.xlsx');
  assert.ok(embXlsxBytes, 'Embedded chart1.xlsx must exist');
  const xlsxFiles = await readZip(embXlsxBytes);
  const sheet1Xml = utf8Decode(xlsxFiles.get('xl/worksheets/sheet1.xml'));
  assert.ok(sheet1Xml.includes('UpdatedGMV'), 'Embedded chart1.xlsx must sync updated series name');
  assert.ok(sheet1Xml.includes('888'), 'Embedded chart1.xlsx must sync updated numeric values');
});

test('RC1-7: Table cells audited in G05/G08/G11 (direct + reverse-parse) and system font auto-mount', async () => {
  // 1. System font auto-mount
  const sysReg = loadSystemFontRegistry(BASE_CONTRACT);
  const probe = sysReg.measureRun('广告策略提案 Strategy', { fontFamily: 'Inter', fontFamilyEA: 'PingFang SC', fontSizePt: 16, bold: false, italic: false });
  assert.ok(probe.widthPx > 40);
  if (process.platform === 'darwin') {
    assert.equal(probe.metricSource, 'ttf-exact', 'macOS system fonts should auto-mount as ttf-exact');
  }

  // 2. Table cell violations caught in G05 (<9pt), G08 (low contrast), and G11 (Anti-Slop + placeholder)
  const badTableSlide = {
    schemaVersion: '2.0',
    phase: 'phase2',
    slideIndex: 1,
    mode: 'compose',
    nodes: [
      {
        id: 'audit_tbl',
        type: 'table',
        rect: { x: 60, y: 100, w: 640, h: 160 },
        columns: ['1fr', '1fr'],
        rows: [
          {
            cells: [
              { fill: '#1E293B', paragraphs: [{ runs: [{ text: '深度赋能 [待补充]', fontSize: 7.5, color: '#334155' }] }] },
              { fill: '#FFFFFF', paragraphs: [{ runs: [{ text: '正常指标 120%', fontSize: 13, color: '#0F172A' }] }] },
            ],
          },
        ],
      },
    ],
  };

  const resolvedBad = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [badTableSlide] });
  const directQa = await runAll11HardGates({ resolvedDeck: resolvedBad });
  assert.ok(directQa.failedGates.includes('G05_TEXT_OVERFLOW'), 'Direct QA must catch <9pt table cell in G05');
  assert.ok(directQa.failedGates.includes('G08_WCAG_CONTRAST'), 'Direct QA must catch low-contrast table cell in G08');
  assert.ok(directQa.failedGates.includes('G11_TOPOLOGY_AND_EVIDENCE'), 'Direct QA must catch Anti-Slop/placeholder table cell in G11');

  // Compile to PPTX -> reverse-parse -> verify reverse-parsed table cells are ALSO audited!
  const pptxBytes = await compileSceneGraphToPptx(resolvedBad);
  const revDeck = await parsePptxToResolvedDeck(pptxBytes);
  const revQa = await runAll11HardGates({ resolvedDeck: revDeck, pptxBytes });
  assert.ok(revQa.failedGates.includes('G05_TEXT_OVERFLOW'), 'Reverse-parsed QA must catch <9pt table cell in G05');
  assert.ok(revQa.failedGates.includes('G08_WCAG_CONTRAST'), 'Reverse-parsed QA must catch low-contrast table cell in G08');
  assert.ok(revQa.failedGates.includes('G11_TOPOLOGY_AND_EVIDENCE'), 'Reverse-parsed QA must catch Anti-Slop/placeholder table cell in G11');
});
