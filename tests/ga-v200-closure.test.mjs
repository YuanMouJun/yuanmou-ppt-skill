import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import {
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  compileDeckWithMasterTemplate,
  computeDeckSlotBudgets,
  mergeSlotBindingParagraphs,
  parsePptxToResolvedDeck,
  inspectPptxTemplate,
  runAll11HardGates,
  inspectImageBytes,
  FontRegistry,
  listCommercialIcons,
  VALID_V3_DIAGRAM_FAMILIES,
  parseXml,
  readZip,
} from '../packages/pptx-core/index.mjs';

import { searchSlidesV2 } from '../packages/pptx-cli/src/providers/sqlite-v2.mjs';
import { estimateSlotCapacity } from '../packages/pptx-cli/src/cli/provider.mjs';
import { resolveAutoMasterLockPath } from '../packages/pptx-cli/src/cli/deck.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const BASE_CONTRACT = {
  schemaVersion: '2.0',
  canvas: { widthPx: 1280, heightPx: 720 },
  safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
  surfaceGrammar: { cardRadiusPx: 12, borderWidthPx: 1, fillStyle: 'flat-card', shadowPreset: 'none' },
  palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', accent1: '#0F3A7D', accent2: '#2563EB' },
  fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
};

function make1x1Png(r = 20, g = 90, b = 180) {
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
    0x54, 0x78, 0x9c, 0x63, r, g, b, 0xff, 0x00, 0x00,
    0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4,
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
    0xae, 0x42, 0x60, 0x82,
  ]);
}

function makeRepeatSlide(itemCount = 7, layout = 'row', slideIndex = 1) {
  return {
    schemaVersion: '2.0',
    phase: 'phase1',
    slideIndex,
    mode: 'compose',
    background: '#FFFFFF',
    nodes: [
      {
        id: 'title',
        slot: 'slot:title',
        type: 'shape',
        preset: 'rect',
        rect: { x: 64, y: 36, w: 1152, h: 48 },
        fill: 'none',
        paragraphs: [
          {
            align: 'left',
            runs: [{ text: '七大核心业务模块全景', fontSize: 24, bold: true, color: '#0F172A' }],
          },
        ],
      },
      {
        id: 'cards',
        slot: 'slot:items',
        type: 'repeat',
        layout,
        columns: layout === 'row' ? itemCount : 4,
        gap: 12,
        rect: { x: 64, y: 120, w: 1152, h: 360 },
        itemTemplate: {
          id: 'card_tpl',
          type: 'stack',
          fill: '#F8FAFC',
          stroke: { color: '#CBD5E1', width: 1 },
          radius: 8,
          padding: { top: 14, right: 12, bottom: 14, left: 12 },
          gap: 8,
          children: [
            {
              id: 'card_head',
              subSlot: 'head',
              type: 'textbox',
              height: 28,
              paragraphs: [
                { align: 'center', runs: [{ text: '模块', fontSize: 16, bold: true, color: '#0F3A7D' }] },
              ],
            },
            {
              id: 'card_body',
              subSlot: 'body',
              type: 'textbox',
              flex: 1,
              paragraphs: [
                { align: 'left', runs: [{ text: '说明文案', fontSize: 13, color: '#334155' }] },
              ],
            },
          ],
        },
        items: Array.from({ length: itemCount }, (_, i) => ({
          head: `模块${i + 1}`,
          body: `核心说明${i + 1}`,
        })),
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Item 1: repeat slot_budgets rehearsal + graft snapshot preservation + clone patchImage cover crop
// ---------------------------------------------------------------------------
test('GA Item 1: computeDeckSlotBudgets rehearses expanded repeat (7 -> 8) width & char budgets', () => {
  const resolved = resolveDeckToSceneGraph({
    contract: BASE_CONTRACT,
    slides: [makeRepeatSlide(7, 'row', 1)],
  });
  const reg = new FontRegistry();

  const budgetsBase = computeDeckSlotBudgets(resolved, reg);
  const baseBody = budgetsBase.slides[0].slots.find((s) => s.slot === 'slot:items.body');
  assert.ok(baseBody, 'Expected repeat sub-slot budget slot:items.body');
  assert.equal(baseBody.templateItemCount, 7);
  assert.equal(baseBody.targetItemCount, 7);
  assert.equal(baseBody.rehearsedExpanded, false);

  const pagesPlan = {
    pages: [
      {
        slideIndex: 1,
        hardEntities: ['E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'E7', 'E8'],
        topology: { nodeCount: 8 },
      },
    ],
  };
  const budgetsExpanded = computeDeckSlotBudgets(resolved, reg, pagesPlan);
  const expBody = budgetsExpanded.slides[0].slots.find((s) => s.slot === 'slot:items.body');
  assert.ok(expBody, 'Expected rehearsed repeat sub-slot budget');
  assert.equal(expBody.templateItemCount, 7);
  assert.equal(expBody.targetItemCount, 8);
  assert.equal(expBody.rehearsedExpanded, true);
  assert.ok(
    expBody.maxCharsPerLine < baseBody.maxCharsPerLine || expBody.maxCjkChars < baseBody.maxCjkChars || expBody.rehearsedLayout?.numRows > 1,
    `Expected tighter char budget or multi-row wrap on 7->8 expansion (base=${JSON.stringify(baseBody)}, exp=${JSON.stringify(expBody)})`
  );
});

test('GA Item 1: parsePptxSlideAstToResolvedSlide extracts clean id/slot & graft preserves repeatContainers snapshot', async () => {
  const masterSlide = {
    schemaVersion: '2.0',
    phase: 'phase2',
    slideIndex: 1,
    mode: 'compose',
    background: '#FFFFFF',
    nodes: [
      {
        id: 'shell_logo',
        slot: 'slot:header_logo',
        type: 'shape',
        preset: 'rect',
        rect: { x: 24, y: 12, w: 160, h: 24 },
        fill: '#0F3A7D',
        paragraphs: [{ align: 'left', runs: [{ text: 'BRAND', fontSize: 12, color: '#FFFFFF' }] }],
      },
      {
        id: 'hero_img',
        slot: 'slot:hero',
        type: 'image',
        src: 'hero.png',
        fit: 'cover',
        rect: { x: 64, y: 100, w: 400, h: 200 },
      },
    ],
  };
  const pngBytes = make1x1Png();
  const heroMeta = inspectImageBytes(pngBytes, '.png');
  const masterMedia = new Map([['hero.png', heroMeta]]);
  const masterResolved = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [masterSlide], mediaAssets: masterMedia });
  const masterPptxBytes = await compileSceneGraphToPptx(masterResolved, {
    mediaAssets: masterMedia,
  });

  // 1) Verify reverse-parser cleans id & slot from `<p:cNvPr name="id [slot:xxx]">`
  const parsedDeck = await parsePptxToResolvedDeck(masterPptxBytes);
  const parsed = parsedDeck.slides[0];
  const logoNode = parsed.nodes.find((n) => n.id === 'shell_logo');
  assert.ok(logoNode, 'Expected clean id "shell_logo"');
  assert.equal(logoNode.slot, 'slot:header_logo');

  // 2) Test graft preserving geometryLockSnapshot (with repeatContainers) + clone patchImage writing srcRect
  const targetSlides = [
    {
      schemaVersion: '2.0',
      phase: 'phase2',
      slideIndex: 1,
      mode: 'clone',
      sourceSlideIndex: 1,
      imagePatches: [{ targetId: 'hero_img', src: 'new_hero.png', fit: 'cover' }],
      nodes: [],
    },
    {
      ...makeRepeatSlide(7, 'grid', 2),
      phase: 'phase2',
      mode: 'graft',
      sourceSlideIndex: 1,
    },
  ];
  const targetMedia = new Map([['new_hero.png', heroMeta]]);
  const resolvedTarget = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: targetSlides, mediaAssets: targetMedia });
  const out = await compileDeckWithMasterTemplate({
    resolvedDeck: resolvedTarget,
    masterPptxBytes,
    contract: BASE_CONTRACT,
    mediaAssets: targetMedia,
  });

  // Cloned slide image patch must write real `a:srcRect` cover crop attributes
  const outMeta = await inspectPptxTemplate(out.pptxBytes);
  const outEntries = await readZip(out.pptxBytes);
  const clonedXml = new TextDecoder().decode(outEntries.get(outMeta.slides[0].partPath));
  assert.match(clonedXml, /<a:srcRect\b/, 'Expected clone patchImage to write <a:srcRect> cover crop');

  // Grafted slide must preserve pre-compile geometryLockSnapshot with repeatContainers
  const graftedResolved = out.resolvedDeck.slides[1];
  assert.ok(graftedResolved.geometryLockSnapshot, 'Expected grafted slide to preserve geometryLockSnapshot');
  const repeatKeys = Object.keys(graftedResolved.geometryLockSnapshot.repeatContainers || {});
  assert.equal(repeatKeys.length, 1, 'Expected grafted slide geometryLockSnapshot to preserve repeatContainers');
  assert.equal(repeatKeys[0], 'slot:items');
});

// ---------------------------------------------------------------------------
// Item 2: Normal-slot style inheritance, fill/stroke lock, G10 bidirectional check & auto master_lock
// ---------------------------------------------------------------------------
test('GA Item 2: mergeSlotBindingParagraphs inherits 100% Phase-1 style & normal shape ignores fill/stroke override', () => {
  const baseParagraphs = [
    {
      align: 'right',
      lineHeight: 1.35,
      runs: [
        { text: '旧标题', fontFamily: 'Inter', fontFamilyEA: 'Microsoft YaHei', fontSize: 22, bold: true, color: '#1E3A8A' },
      ],
    },
  ];
  const merged = mergeSlotBindingParagraphs(baseParagraphs, '新业务核心结论');
  assert.equal(merged.length, 1);
  assert.equal(merged[0].align, 'right');
  assert.equal(merged[0].lineHeight, 1.35);
  assert.equal(merged[0].runs[0].text, '新业务核心结论');
  assert.equal(merged[0].runs[0].fontSize, 22);
  assert.equal(merged[0].runs[0].bold, true);
  assert.equal(merged[0].runs[0].color, '#1E3A8A');

  const slide = {
    schemaVersion: '2.0',
    phase: 'phase2',
    slideIndex: 1,
    mode: 'compose',
    background: '#FFFFFF',
    slotBindings: {
      'slot:kpi': {
        text: '增长 42%',
        fill: '#FF0000',
        stroke: { color: '#00FF00', widthPx: 5 },
      },
    },
    nodes: [
      {
        id: 'kpi_box',
        slot: 'slot:kpi',
        type: 'shape',
        preset: 'roundRect',
        rect: { x: 80, y: 120, w: 320, h: 120 },
        fill: '#F1F5F9',
        stroke: { color: '#CBD5E1', widthPx: 1 },
        paragraphs: [
          { align: 'center', runs: [{ text: '占位', fontSize: 20, bold: true, color: '#0F172A' }] },
        ],
      },
    ],
  };
  const resolved = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [slide] });
  const kpi = resolved.slides[0].nodes[0];
  assert.equal(kpi.fill.color.hex6, '#F1F5F9', 'Normal shape fill must NOT be overridden by slotBindings');
  assert.equal(kpi.stroke.color.hex6, '#CBD5E1', 'Normal shape stroke must NOT be overridden by slotBindings');
  assert.equal(kpi.text.paragraphs[0].runs[0].text, '增长 42%');
  assert.equal(kpi.text.paragraphs[0].align, 'center');
});

test('GA Item 2: G10 rejects Phase-2 extra unapproved nodes and normal-slot align/fontSize drift', async () => {
  const phase1Slide = {
    schemaVersion: '2.0',
    phase: 'phase1',
    slideIndex: 1,
    mode: 'compose',
    background: '#FFFFFF',
    nodes: [
      {
        id: 'headline',
        slot: 'slot:headline',
        type: 'shape',
        preset: 'rect',
        rect: { x: 64, y: 48, w: 960, h: 60 },
        fill: 'none',
        paragraphs: [{ align: 'left', runs: [{ text: '母版标题', fontSize: 24, bold: true, color: '#0F172A' }] }],
      },
    ],
  };
  const resolvedP1 = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [phase1Slide] });
  const lockedMasterSnapshots = {
    1: resolvedP1.slides[0].geometryLockSnapshot,
  };

  // Phase 2 adds an extra unauthorized shape AND changes align + fontSize
  const phase2Bad = structuredClone(phase1Slide);
  phase2Bad.phase = 'phase2';
  phase2Bad.nodes[0].paragraphs[0].align = 'center';
  phase2Bad.nodes[0].paragraphs[0].runs[0].fontSize = 36;
  phase2Bad.nodes.push({
    id: 'sneaky_extra_box',
    type: 'shape',
    preset: 'rect',
    rect: { x: 64, y: 200, w: 300, h: 100 },
    fill: '#E2E8F0',
    paragraphs: [{ align: 'left', runs: [{ text: '偷加的框', fontSize: 14, color: '#0F172A' }] }],
  });

  const resolvedP2 = resolveDeckToSceneGraph({ contract: BASE_CONTRACT, slides: [phase2Bad] });
  const qa = await runAll11HardGates({ resolvedDeck: resolvedP2, lockedMasterSnapshots });
  const g10 = qa.gates.find((g) => g.gate === 'G10_SKELETON_GEOMETRY_LOCK');
  assert.equal(g10.status, 'fail', 'G10 must fail on extra node + align/fontSize drift');
  const msgs = g10.issues.join('\n');
  assert.match(msgs, /unexpected|not locked/i, `Expected extra-node violation in G10, got:\n${msgs}`);
  assert.match(msgs, /align/i, `Expected align drift violation in G10, got:\n${msgs}`);
  assert.match(msgs, /fontSize|font/i, `Expected fontSize drift violation in G10, got:\n${msgs}`);
});

test('GA Item 2: resolveAutoMasterLockPath auto-mounts work/phase1/master_lock.json when present', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_autolock_'));
  try {
    const p1Dir = path.join(tmpDir, 'phase1');
    const p2SlidesDir = path.join(tmpDir, 'phase2', 'slides');
    await fs.mkdir(p1Dir, { recursive: true });
    await fs.mkdir(p2SlidesDir, { recursive: true });
    const lockPath = path.join(p1Dir, 'master_lock.json');
    await fs.writeFile(lockPath, JSON.stringify({ snapshots: {} }), 'utf8');

    const resolved = resolveAutoMasterLockPath({
      explicitLockPath: null,
      slidesDir: p2SlidesDir,
      slides: [{ slideIndex: 1, skeletonFrom: '../../phase1/slides/slide-01.json' }],
    });
    assert.equal(resolved, lockPath, 'Expected auto-mount of sibling phase1/master_lock.json');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Item 3: SQLite FTS5 soft BM25 reranking + 3-tier fallback + dual-track capacity_tier
// ---------------------------------------------------------------------------
test('GA Item 3: SQLite FTS5 soft BM25 preserves 100% recall on 0 FTS hits, 3-tier fallback & dual-track capacity', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_sqlite_ga_'));
  const dbPath = path.join(tmpDir, 'ppt-index-lite.db');
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        aesthetic_tier INTEGER,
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
        slot_v2 TEXT
      );
      CREATE VIRTUAL TABLE pages_fts USING fts5(content_page_id, business_topic, raw_layout, raw_visual);
    `);

    const ins = db.prepare(`
      INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insFts = db.prepare(`INSERT INTO pages_fts VALUES (?, ?, ?, ?)`);

    const rows = [
      ['CP_101', 'hash_A', 5, '正文页', 1, 'compact', 0, 8, 0, '策略规划', '品牌策略', '展示框架', 'matrix_grid', 'matrix', 'light_clean', '四列卡片', '蓝白', 'slots=4'],
      ['CP_102', 'hash_B', 4, '正文页', 1, 'rich', 0, 12, 0, '实操执行', '渠道投放', '拆解细节', 'matrix_grid', 'comparison', 'light_clean', '四列对比', '灰白', 'slots=4'],
      ['CP_103', 'hash_C', 5, '封面', 0, 'headline', 1, 2, 0, null, '发布会', '开场', 'hero_statement', null, 'dark_editorial', '居中大标题', '深蓝', 'slots=2'],
    ];
    for (const r of rows) {
      ins.run(...r);
      insFts.run(r[0], r[10], r[15], r[16]);
    }
    db.close();

    // 1) Unmatched FTS keyword must NOT zero out recall (soft BM25 only)
    const resSoft = searchSlidesV2(dbPath, {
      pageType: '正文页',
      archetype: 'matrix_grid',
      diagramFamily: 'matrix',
      pageRole: '策略规划',
      capacityTier: 'medium', // dual-track equivalent to DB 'compact'
      visualQuery: '完全不存在的生僻词XYZ999',
      minStars: 4,
      limit: 5,
    });
    assert.equal(resSoft.candidates.length, 2);
    assert.equal(resSoft.candidates[0].fallbackTier, 1);
    assert.equal(resSoft.candidates[0].slideId, 'CP_101');
    assert.ok(resSoft.candidates[0].score > 0);

    // 2) Tier 2 fallback: relax diagram_family when exact diagram_family has 0 hits
    const resTier2 = searchSlidesV2(dbPath, {
      pageType: '正文页',
      archetype: 'matrix_grid',
      diagramFamily: 'funnel',
      pageRole: '策略规划',
      minStars: 4,
      limit: 5,
    });
    assert.ok(resTier2.candidates.length >= 1);
    assert.equal(resTier2.candidates[0].fallbackTier, 2);

    // 3) Tier 3 fallback: relax both diagram_family & page_role
    const resTier3 = searchSlidesV2(dbPath, {
      pageType: '正文页',
      archetype: 'matrix_grid',
      diagramFamily: 'funnel',
      pageRole: '不存在的角色',
      minStars: 4,
      limit: 5,
    });
    assert.equal(resTier3.candidates.length, 2);
    assert.equal(resTier3.candidates[0].fallbackTier, 3);

    // 4) Cover page (封面) must NOT force has_logic_structure=1 or page_role
    const resCover = searchSlidesV2(dbPath, {
      pageType: '封面',
      archetype: 'hero_statement',
      pageRole: '策略规划',
      minStars: 4,
      limit: 5,
    });
    assert.equal(resCover.candidates.length, 1);
    assert.equal(resCover.candidates[0].slideId, 'CP_103');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Item 4: estimateSlotCapacity priority (slotV2 -> rawLayout CN regex -> textSlots - 2)
// ---------------------------------------------------------------------------
test('GA Item 4: estimateSlotCapacity prioritizes slotV2 -> rawLayout CN regex -> textSlots - 2', () => {
  assert.equal(
    estimateSlotCapacity({ textSlots: 16, slotV2: 'columns: 7, cards: 7', rawLayout: '七栏架构图' }),
    7
  );
  assert.equal(
    estimateSlotCapacity({ textSlots: 16, slotV2: '', rawLayout: '上方主标题 + 下方七栏并列卡片' }),
    7
  );
  assert.equal(
    estimateSlotCapacity({ textSlots: 16, slotV2: '', rawLayout: '4阶段漏斗拆解' }),
    4
  );
  assert.equal(
    estimateSlotCapacity({ textSlots: 10, slotV2: '', rawLayout: '自由排版' }),
    8
  );
});

// ---------------------------------------------------------------------------
// Item 5: ir-contracts.md aligned with 12 diagramFamily enums & 64 valid icon names
// ---------------------------------------------------------------------------
test('GA Item 5: ir-contracts.md matches exact 12 diagramFamily enums and all 64 icon names', async () => {
  const md = await fs.readFile(path.join(REPO_ROOT, 'skills', 'yuanmou-ppt', 'references', 'ir-contracts.md'), 'utf8');

  assert.equal(VALID_V3_DIAGRAM_FAMILIES.size, 12);
  for (const fam of VALID_V3_DIAGRAM_FAMILIES) {
    assert.ok(md.includes(fam), `ir-contracts.md missing diagramFamily enum "${fam}"`);
  }
  assert.ok(!md.includes('`visual_canvas`'), 'ir-contracts.md must not list deprecated diagramFamily visual_canvas');

  const icons = listCommercialIcons();
  assert.ok(icons.length >= 64, `Expected >=64 built-in icons, got ${icons.length}`);
  for (const name of icons) {
    assert.ok(md.includes(`\`${name}\``) || md.includes(name), `ir-contracts.md missing icon name "${name}"`);
  }
});

// ---------------------------------------------------------------------------
// Item 6: Public repo strictly excludes private cloud provider files
// ---------------------------------------------------------------------------
test('GA Item 6: Public skill bundle strictly excludes private custom-providers-local.txt and *.local.mjs', async () => {
  const exists = (p) => fs.access(p).then(() => true, () => false);
  assert.equal(
    await exists(path.join(REPO_ROOT, 'skills', 'yuanmou-ppt', 'references', 'custom-providers-local.txt')),
    false,
    'Private custom-providers-local.txt must NEVER exist inside public open-source repo',
  );
  assert.equal(
    await exists(path.join(REPO_ROOT, 'packages', 'pptx-cli', 'src', 'm2-provider', 'custom-providers.local.mjs')),
    false,
    'Private custom-providers.local.mjs must NEVER exist inside public open-source repo',
  );
});
