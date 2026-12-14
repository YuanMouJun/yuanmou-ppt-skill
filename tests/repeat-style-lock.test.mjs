import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validatePagesPlan,
  validateSlideIR,
  solveRepeatLayout,
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  renderSlideToSvg,
  runAll11HardGates,
} from '../packages/pptx-core/index.mjs';

const CONTRACT = {
  schemaVersion: '2.0',
  canvas: { widthPx: 1280, heightPx: 720 },
  safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
  palette: {
    bg: '#F8FAFC',
    surface: '#FFFFFF',
    textPrimary: '#0F172A',
    textMuted: '#475569',
    accent1: '#2563EB',
    accent2: '#E11D48',
    border: '#CBD5E1',
  },
  fonts: {
    latin: ['Inter', 'Arial'],
    ea: ['PingFang SC', 'Microsoft YaHei'],
  },
};

function makeRepeatSlide({
  phase = 'phase1',
  layout = 'grid',
  columns = 4,
  gap = 16,
  rect = { x: 48, y: 140, w: 1184, h: 480 },
  items = [],
  variantCycle = [
    { fill: '#EFF6FF', stroke: { color: '#BFDBFE', width: 1 }, accent: '#2563EB' },
    { fill: '#FFF1F2', stroke: { color: '#FECDD3', width: 1 }, accent: '#E11D48' },
  ],
  isTimeline = false,
  cardRadius = 12,
  titleFontSize = 15,
  titleAlign = 'left',
}) {
  return {
    schemaVersion: '2.0',
    phase,
    slideIndex: 1,
    mode: 'compose',
    nodes: [
      {
        id: 'hdr_title',
        slot: 'slot:title',
        type: 'textbox',
        rect: { x: 48, y: 40, w: 1184, h: 52 },
        paragraphs: [
          { align: 'left', runs: [{ text: '核心渠道矩阵规划', fontSize: 24, bold: true, color: '#0F172A' }] },
        ],
      },
      {
        id: 'channel_cards',
        slot: 'slot:items',
        type: 'repeat',
        layout,
        columns,
        gap,
        isTimeline,
        rect,
        variantCycle,
        itemTemplate: {
          id: 'card_tpl',
          type: 'stack',
          fill: '#FFFFFF',
          stroke: { color: '#CBD5E1', width: 1 },
          radius: cardRadius,
          padding: { top: 22, right: 14, bottom: 14, left: 14 },
          gap: 8,
          children: [
            {
              id: 'badge',
              subSlot: 'badge',
              type: 'shape',
              preset: 'roundRect',
              radius: 10,
              anchorTo: { targetId: 'card_tpl', position: 'top-left-straddle' },
              rect: { w: 44, h: 22 },
              fill: 'variant:accent',
              paragraphs: [
                { align: 'center', runs: [{ text: '01', fontSize: 11, bold: true, color: '#FFFFFF' }] },
              ],
            },
            {
              id: 'ico',
              subSlot: 'icon',
              type: 'icon',
              name: 'target',
              color: 'variant:accent',
              width: 24,
              height: 24,
            },
            {
              id: 'title',
              subSlot: 'title',
              type: 'textbox',
              height: 28,
              paragraphs: [
                { align: titleAlign, runs: [{ text: '渠道占位', fontSize: titleFontSize, bold: true, color: '#0F172A' }] },
              ],
            },
            {
              id: 'body',
              subSlot: 'body',
              type: 'textbox',
              flex: 1,
              paragraphs: [
                { align: 'left', runs: [{ text: '核心触达说明', fontSize: 12, color: '#334155' }] },
              ],
            },
          ],
        },
        items,
      },
    ],
  };
}

function makeItems(n) {
  const icons = ['target', 'megaphone', 'sparkles', 'funnel', 'users', 'shield', 'search', 'trending-up'];
  return Array.from({ length: n }, (_, i) => ({
    badge: String(i + 1).padStart(2, '0'),
    icon: icons[i % icons.length],
    title: `实体${i + 1}`,
    body: `覆盖第${i + 1}阶段核心场景`,
  }));
}

test('Calibrated validator.mjs & G11 parallel topology thresholds', async () => {
  const mkPlan = (page) => ({
    schemaVersion: '2.0',
    copyPolicy: 'distill',
    pages: [{ slideIndex: 1, pageType: 'content', pageRole: '策略规划', diagramFamily: 'matrix', ...page }],
  });

  // 1. Multi-row grid (nodeCount=8 or 9, verticalLayers>=2) -> ALLOWED
  assert.equal(
    validatePagesPlan(mkPlan({ archetype: 'matrix_grid', topology: { nodeCount: 8, verticalLayers: 2, maxNestingDepth: 2, usesTable: false } })).ok,
    true,
  );
  assert.equal(
    validatePagesPlan(mkPlan({ archetype: 'matrix_grid', topology: { nodeCount: 9, verticalLayers: 3, maxNestingDepth: 2, usesTable: false } })).ok,
    true,
  );

  // 2. Timeline / roadmap (nodeCount=8, verticalLayers=1) -> ALLOWED
  assert.equal(
    validatePagesPlan(mkPlan({ archetype: 'milestone_roadmap', diagramFamily: 'timeline', topology: { nodeCount: 8, verticalLayers: 1, maxNestingDepth: 2, usesTable: false } })).ok,
    true,
  );
  assert.equal(
    validatePagesPlan(mkPlan({ archetype: 'process_pipeline', diagramFamily: 'flow', topology: { nodeCount: 8, verticalLayers: 1, maxNestingDepth: 2, usesTable: false } })).ok,
    true,
  );

  // 3. Single-row heavy parallel cards (nodeCount=7, verticalLayers=1, matrix_grid) -> BLOCKED
  const singleRow7 = validatePagesPlan(mkPlan({
    archetype: 'matrix_grid',
    topology: { nodeCount: 7, verticalLayers: 1, maxNestingDepth: 2, usesTable: false },
  }));
  assert.equal(singleRow7.ok, false);
  assert.match(singleRow7.errors.join(' '), /single-row heavy parallel cards/);

  // 4. Full-slide parallel items >= 10 without table -> BLOCKED even with verticalLayers >= 2
  const full10 = validatePagesPlan(mkPlan({
    archetype: 'matrix_grid',
    topology: { nodeCount: 10, verticalLayers: 2, maxNestingDepth: 2, usesTable: false },
  }));
  assert.equal(full10.ok, false);
  assert.match(full10.errors.join(' '), />=10/);

  // 5. >= 10 with usesTable: true -> ALLOWED
  assert.equal(
    validatePagesPlan(mkPlan({ archetype: 'comparison_table', diagramFamily: null, topology: { nodeCount: 12, verticalLayers: 2, maxNestingDepth: 2, usesTable: true } })).ok,
    true,
  );
});

test('solveRepeatLayout deterministic expansion: 4+3->4x2, 1x7->1x8 tightened gap, and <115px auto-fold to 2x4', () => {
  // Case A: 4+3 (7 items) -> 4x2 (8 items): exact same card size, zero compression
  const rectGrid = { x: 48, y: 140, w: 1184, h: 480 };
  const g7 = solveRepeatLayout({ rect: rectGrid, layout: 'grid', columns: 4, gap: 16, baseCount: 7, count: 7 });
  const g8 = solveRepeatLayout({ rect: rectGrid, layout: 'grid', columns: 4, gap: 16, baseCount: 7, count: 8 });
  assert.equal(g7.numCols, 4);
  assert.equal(g7.numRows, 2);
  assert.equal(g8.numCols, 4);
  assert.equal(g8.numRows, 2);
  assert.equal(g8.cellW, g7.cellW);
  assert.equal(g8.cellH, g7.cellH);
  assert.equal(g8.cells.length, 8);
  assert.equal(g8.cells[7].row, 1);
  assert.equal(g8.cells[7].col, 3);

  // Case B: Single-row 1x7 -> 1x8 on wide rect (w=1184, gap=16): gap tightens proportionally (>=8px), stays 1x8
  const r8Wide = solveRepeatLayout({ rect: { x: 48, y: 200, w: 1184, h: 320 }, layout: 'row', gap: 16, baseCount: 7, count: 8 });
  assert.equal(r8Wide.foldedToTwoRows, false);
  assert.equal(r8Wide.numRows, 1);
  assert.equal(r8Wide.numCols, 8);
  assert.ok(r8Wide.colGap < 16 && r8Wide.colGap >= 8, `expected tightened gap in [8, 16), got ${r8Wide.colGap}`);
  assert.ok(r8Wide.cellW >= 115);
  // Outer right edge matches rect.x + rect.w within 0.1px
  const lastCell = r8Wide.cells[7];
  assert.ok(Math.abs((lastCell.x + lastCell.w) - (48 + 1184)) <= 0.1);

  // Case C: Single-row 1x7 -> 1x8 on narrower rect (w=900, gap=16) -> single-col width < 115px -> auto-folds to 2x4
  const r8Fold = solveRepeatLayout({ rect: { x: 48, y: 200, w: 900, h: 360 }, layout: 'row', gap: 16, baseCount: 7, count: 8, isTimeline: false });
  assert.equal(r8Fold.foldedToTwoRows, true);
  assert.equal(r8Fold.numRows, 2);
  assert.equal(r8Fold.numCols, 4);
  assert.ok(r8Fold.cellW > 200);

  // Case D: Same narrow rect with isTimeline: true -> stays 1x8 (no auto-fold)
  const r8Timeline = solveRepeatLayout({ rect: { x: 48, y: 200, w: 900, h: 360 }, layout: 'row', gap: 16, baseCount: 7, count: 8, isTimeline: true });
  assert.equal(r8Timeline.foldedToTwoRows, false);
  assert.equal(r8Timeline.numRows, 1);
  assert.equal(r8Timeline.numCols, 8);

  // Case E: Aggressive expansion clamps gap at 8px floor
  const r8Floor = solveRepeatLayout({ rect: { x: 48, y: 200, w: 1184, h: 320 }, layout: 'row', gap: 10, baseCount: 4, count: 8 });
  assert.equal(r8Floor.colGap, 8);
});

test('Hard code-level rejection of fill/stroke/radius/borderWidth/rect overrides inside repeat items', () => {
  const phase1 = makeRepeatSlide({ phase: 'phase1', items: makeItems(7) });
  assert.equal(validateSlideIR(phase1).ok, true);

  for (const forbidden of [
    { fill: '#000000' },
    { stroke: { color: '#000000', width: 2 } },
    { radius: 0 },
    { borderWidth: 3 },
    { rect: { x: 0, y: 0, w: 100, h: 100 } },
  ]) {
    const badPhase2 = {
      schemaVersion: '2.0',
      phase: 'phase2',
      slideIndex: 1,
      mode: 'compose',
      _skeletonNodes: phase1.nodes,
      slotBindings: {
        'slot:items': {
          items: [
            ...makeItems(7),
            { badge: '08', icon: 'trend', title: '篡改卡', body: '非法覆写样式', ...forbidden },
          ],
        },
      },
    };
    const vRes = validateSlideIR(badPhase2);
    assert.equal(vRes.ok, false, `validateSlideIR must reject ${Object.keys(forbidden)[0]}`);
    assert.match(vRes.errors.join(' '), /REPEAT_STYLE_LOCK_VIOLATION/);

    assert.throws(
      () => resolveDeckToSceneGraph({ contract: CONTRACT, slides: [badPhase2] }),
      /REPEAT_STYLE_LOCK_VIOLATION/,
      `resolveDeckToSceneGraph must throw on ${Object.keys(forbidden)[0]}`,
    );
  }
});

test('End-to-end 7->8 repeat expansion passes all 11 gates + G10 outer envelope & styleFingerprint lock', async () => {
  const phase1Slide = makeRepeatSlide({ phase: 'phase1', items: makeItems(7) });
  const phase1Resolved = resolveDeckToSceneGraph({ contract: CONTRACT, slides: [phase1Slide] });
  const phase1Pptx = await compileSceneGraphToPptx(phase1Resolved);
  const qa1 = await runAll11HardGates({ resolvedDeck: phase1Resolved, pptxBytes: phase1Pptx });
  assert.equal(qa1.ok, true, `Phase 1 failed: ${JSON.stringify(qa1.gates.filter((g) => g.status === 'fail'))}`);

  const lockedSnapshots = { 1: phase1Resolved.slides[0].geometryLockSnapshot };
  assert.ok(lockedSnapshots[1].repeatContainers['slot:items'], 'master_lock snapshot must record repeatContainers');
  assert.equal(lockedSnapshots[1].repeatContainers['slot:items'].instances.length, 7);

  // Phase 2 expands 7 -> 8 with pure content + uniform -1pt micro-adjustment (<= 1.5pt allowed)
  const phase2Slide = {
    schemaVersion: '2.0',
    phase: 'phase2',
    slideIndex: 1,
    mode: 'compose',
    _skeletonNodes: phase1Slide.nodes,
    slotBindings: {
      'slot:title': {
        paragraphs: [{ align: 'left', runs: [{ text: '八大核心渠道矩阵全面落地', fontSize: 24, bold: true, color: '#0F172A' }] }],
      },
      'slot:items': {
        fontSizeDeltaPt: -1,
        items: makeItems(8),
      },
    },
  };
  assert.equal(validateSlideIR(phase2Slide).ok, true);

  const phase2Resolved = resolveDeckToSceneGraph({ contract: CONTRACT, slides: [phase2Slide] });
  const phase2Pptx = await compileSceneGraphToPptx(phase2Resolved);
  const svg = renderSlideToSvg(phase2Resolved.slides[0], { widthPx: 1280, heightPx: 720 });
  assert.match(svg, /实体8/);

  // Verify variantCycle[7 % 2 === 1] applied to 8th card (#FFF1F2)
  const rep2 = phase2Resolved.slides[0].geometryLockSnapshot.repeatContainers['slot:items'];
  assert.equal(rep2.instances.length, 8);
  assert.equal(rep2.instances[7].subSlots.__root__.fillSig, 'solid:#FFF1F2:1');

  const qa2 = await runAll11HardGates({
    resolvedDeck: phase2Resolved,
    pptxBytes: phase2Pptx,
    lockedMasterSnapshots: lockedSnapshots,
  });
  assert.equal(qa2.ok, true, `Phase 2 failed: ${JSON.stringify(qa2.gates.filter((g) => g.status === 'fail'))}`);
});

test('G10 blocks repeat outer envelope drift, styleFingerprint fill/radius/align mutation, and >1.5pt font delta', async () => {
  const phase1Slide = makeRepeatSlide({ phase: 'phase1', items: makeItems(7) });
  const phase1Resolved = resolveDeckToSceneGraph({ contract: CONTRACT, slides: [phase1Slide] });
  const lockedSnapshots = { 1: phase1Resolved.slides[0].geometryLockSnapshot };

  // 1. Envelope rect drifted by 4px (> 0.5px) -> G10 fail
  const driftedEnv = makeRepeatSlide({ phase: 'phase2', rect: { x: 52, y: 140, w: 1184, h: 480 }, items: makeItems(8) });
  const qaEnv = await runAll11HardGates({
    resolvedDeck: resolveDeckToSceneGraph({ contract: CONTRACT, slides: [driftedEnv] }),
    lockedMasterSnapshots: lockedSnapshots,
  });
  assert.equal(qaEnv.ok, false);
  assert.ok(qaEnv.failedGates.includes('G10_SKELETON_GEOMETRY_LOCK'));

  // 2. Radius mutated (12 -> 4) -> G10 fail
  const mutatedRadius = makeRepeatSlide({ phase: 'phase2', cardRadius: 4, items: makeItems(8) });
  const qaRad = await runAll11HardGates({
    resolvedDeck: resolveDeckToSceneGraph({ contract: CONTRACT, slides: [mutatedRadius] }),
    lockedMasterSnapshots: lockedSnapshots,
  });
  assert.equal(qaRad.ok, false);
  assert.ok(qaRad.failedGates.includes('G10_SKELETON_GEOMETRY_LOCK'));

  // 3. Variant fill mutated -> G10 fail
  const mutatedFill = makeRepeatSlide({
    phase: 'phase2',
    items: makeItems(8),
    variantCycle: [
      { fill: '#DCFCE7', stroke: { color: '#BFDBFE', width: 1 }, accent: '#2563EB' },
      { fill: '#FFF1F2', stroke: { color: '#FECDD3', width: 1 }, accent: '#E11D48' },
    ],
  });
  const qaFill = await runAll11HardGates({
    resolvedDeck: resolveDeckToSceneGraph({ contract: CONTRACT, slides: [mutatedFill] }),
    lockedMasterSnapshots: lockedSnapshots,
  });
  assert.equal(qaFill.ok, false);
  assert.ok(qaFill.failedGates.includes('G10_SKELETON_GEOMETRY_LOCK'));

  // 4. Align mutated (left -> center) -> G10 fail
  const mutatedAlign = makeRepeatSlide({ phase: 'phase2', titleAlign: 'center', items: makeItems(8) });
  const qaAlign = await runAll11HardGates({
    resolvedDeck: resolveDeckToSceneGraph({ contract: CONTRACT, slides: [mutatedAlign] }),
    lockedMasterSnapshots: lockedSnapshots,
  });
  assert.equal(qaAlign.ok, false);
  assert.ok(qaAlign.failedGates.includes('G10_SKELETON_GEOMETRY_LOCK'));

  // 5. Font size delta -2pt (exceeds +-1.5pt limit) -> G10 fail
  const overShrink = {
    schemaVersion: '2.0',
    phase: 'phase2',
    slideIndex: 1,
    mode: 'compose',
    _skeletonNodes: phase1Slide.nodes,
    slotBindings: {
      'slot:items': {
        fontSizeDeltaPt: -2,
        items: makeItems(8),
      },
    },
  };
  const qaFont = await runAll11HardGates({
    resolvedDeck: resolveDeckToSceneGraph({ contract: CONTRACT, slides: [overShrink] }),
    lockedMasterSnapshots: lockedSnapshots,
  });
  assert.equal(qaFont.ok, false);
  assert.ok(qaFont.failedGates.includes('G10_SKELETON_GEOMETRY_LOCK'));
});
