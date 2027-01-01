import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';
import {
  detectOutlinedGlyphClusterIds,
  normalizePdfSlideIrToSkeleton,
  parseCairoSvgToSlideIr,
} from '../packages/pptx-cli/src/pdf/vector-extractor.mjs';
import {
  buildRawNodeManifest,
  computeDeckPlaceholderSummary,
  evaluateMechanicalAuditBlockers,
  evaluateSkeletonIntegrity,
} from '../packages/pptx-cli/src/shared/skeleton-integrity.mjs';
import { runLockLayout, runBuildSlide, runPackCapsules } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runQaAudit } from '../packages/pptx-cli/src/m5-qa/index.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { searchVisualShellsV2 } from '../packages/pptx-cli/src/m2-provider/sqlite-v2.mjs';
import { resolveStyleProfile, scoreCandidateRecSys } from '../packages/pptx-cli/src/m2-provider/recsys.mjs';
import { sha256Hex } from '../packages/pptx-core/index.mjs';

function makeSolidPngBase64(w, h, r, g, b, a = 255, stripeFn = null) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (stripeFn) {
        const px = stripeFn(x, y);
        rgba[i] = px[0]; rgba[i + 1] = px[1]; rgba[i + 2] = px[2]; rgba[i + 3] = px[3];
      } else {
        rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
      }
    }
  }
  return `data:image/png;base64,${Buffer.from(encodePng(w, h, rgba)).toString('base64')}`;
}

test('ADR-076 (1): vector-extractor fixes Bug E1 (charts/wordclouds), Bug E2 (clipPath hollow frame & glyph clusters), and Bug E3 (multi-layer backdrop composite)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-adr076-ext-'));
  try {
    // Bug E3: opaque photo (1280x719) + slightly larger translucent overlay (1280x720)
    const photoHref = makeSolidPngBase64(32, 18, 30, 60, 120, 255);
    const overlayHref = makeSolidPngBase64(32, 18, 220, 235, 255, 100);
    // Bug E1: wide line chart (aspect 4.53) on white background with crisp colored line
    const lineChartHref = makeSolidPngBase64(120, 26, 255, 255, 255, 255, (x, y) => {
      if (Math.abs(y - Math.round(13 + 7 * Math.sin(x / 10))) <= 1) return [220, 40, 60, 255];
      return [255, 255, 255, 255];
    });
    // Bug E1: small trend chart (280x65 = 1.97% of canvas, minDim 65 >= 48, maxDim 280 >= 120)
    const smallChartHref = makeSolidPngBase64(60, 16, 240, 245, 255, 255, (x, y) => (y === 8 ? [20, 90, 200, 255] : [245, 248, 255, 255]));

    // Bug E2: hollow gradient border frame in clipPath + 4 curved clipped glyph outlines
    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1280pt" height="720pt" viewBox="0 0 1280 720">
  <defs>
    <linearGradient id="lg1" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#3B82F6"/>
      <stop offset="1" stop-color="#1D4ED8"/>
    </linearGradient>
    <clipPath id="clip-frame">
      <path d="M 350 40 L 930 40 L 930 680 L 350 680 Z M 354 44 L 926 44 L 926 676 L 354 676 Z"/>
    </clipPath>
    <clipPath id="clip-g1"><path d="M 40 120 C 40 110 60 110 60 120 C 60 140 40 140 40 120 Z"/></clipPath>
    <clipPath id="clip-g2"><path d="M 70 120 C 70 110 90 110 90 120 C 90 140 70 140 70 120 Z"/></clipPath>
    <clipPath id="clip-g3"><path d="M 100 120 C 100 110 120 110 120 120 C 120 140 100 140 100 120 Z"/></clipPath>
    <clipPath id="clip-g4"><path d="M 130 120 C 130 110 150 110 150 120 C 150 140 130 140 130 120 Z"/></clipPath>
  </defs>
  <image x="0" y="0" width="1280" height="719" xlink:href="${photoHref}"/>
  <image x="0" y="0" width="1280" height="720" xlink:href="${overlayHref}"/>
  <rect x="140" y="200" width="964" height="213" fill="#FFFFFF"/>
  <image x="140" y="200" width="964" height="213" xlink:href="${lineChartHref}"/>
  <image x="140" y="460" width="280" height="65" xlink:href="${smallChartHref}"/>
  <g clip-path="url(#clip-frame)"><rect x="350" y="40" width="580" height="640" fill="url(#lg1)"/></g>
  <g clip-path="url(#clip-g1)"><rect x="40" y="110" width="20" height="30" fill="url(#lg1)"/></g>
  <g clip-path="url(#clip-g2)"><rect x="70" y="110" width="20" height="30" fill="url(#lg1)"/></g>
  <g clip-path="url(#clip-g3)"><rect x="100" y="110" width="20" height="30" fill="url(#lg1)"/></g>
  <g clip-path="url(#clip-g4)"><rect x="130" y="110" width="20" height="30" fill="url(#lg1)"/></g>
</svg>`;

    const textPage = {
      width: 1280,
      height: 720,
      blocks: [
        {
          lines: [{ xMin: 400, yMin: 60, xMax: 800, yMax: 95, text: '核心趋势与竞争格局分析' }],
        },
      ],
    };
    const assetsDir = path.join(tmp, 'raw_assets');
    const converted = parseCairoSvgToSlideIr(svg, {
      pageId: 'p_test',
      assetsOutDir: assetsDir,
      textPage,
    });
    const norm = normalizePdfSlideIrToSkeleton(converted, {
      pageId: 'p_test',
      pageType: 'content',
      recolorAccent: true,
      targetPalette: { accent1: '#1D4E9E', accent2: '#166E8E', bg: '#F4F8FC', surface: '#FFFFFF', ink: '#0F1E3A', muted: '#5A6B82' },
    });

    assert.equal(norm.ok, true);
    // Bug E1: Both wide line chart (aspect 4.53 overlapping white rect) AND 1.97% small chart survive as image slots!
    assert.equal(norm.report.imageSlotCount, 2, 'Both wide line chart and small trend chart must survive into midImages');
    // Bug E2: Hollow frame converted to stroked hollow rect (fill === "none"), ZERO giant solid gradient rectangles!
    const giantSolidGrad = norm.layout.nodes.filter(
      (n) => n.type === 'shape' && n.fill && typeof n.fill === 'object' && Array.isArray(n.fill.stops) && n.rect?.w > 400 && n.rect?.h > 500,
    );
    assert.equal(giantSolidGrad.length, 0, 'Hollow clipPath border must NOT expand into a giant solid gradient rectangle');
    const hollowFrame = norm.layout.nodes.find((n) => n.type === 'shape' && n.fill === 'none' && n.stroke && n.rect?.w > 500);
    assert.ok(hollowFrame, 'Hollow clipPath border should become a stroked hollow frame');
    // Bug E2: Clipped gradient glyphs recognized by detectOutlinedGlyphClusterIds!
    const glyphIds = detectOutlinedGlyphClusterIds(norm.layout.nodes);
    assert.equal(glyphIds.size, 4, 'All 4 clipped gradient glyph outlines should be tagged as glyph clusters');
    // Bug E3: Backdrop persisted from multi-layer composite!
    assert.equal(norm.report.backdrops.length, 1);
    assert.ok(norm.mediaToPersist.some((m) => m.destFileName === 'backdrop_01.png'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-076 (2): 5-invariant skeleton integrity gate blocks ghost invisibility, geometry hijack, ID replacement, optional:true smuggling, and content backdrop deletion while allowing valid exemptions', () => {
  const origNodes = [
    { id: 'decor_bg_01', type: 'image', isBackdrop: true, src: 'extracted_media/backdrop_01.png', rect: { x: 0, y: 0, w: 1280, h: 720 } },
    { id: 'vec_01', type: 'shape', preset: 'roundRect', fill: '#E8F0FA', stroke: { color: '#1D4E9E', widthPt: 1 }, rect: { x: 60, y: 120, w: 360, h: 420 } },
    { id: 'vec_02', type: 'shape', preset: 'roundRect', fill: '#E8F0FA', stroke: { color: '#1D4E9E', widthPt: 1 }, rect: { x: 460, y: 120, w: 360, h: 420 } },
    { id: 'vec_03', type: 'svgPath', svgPath: 'M 0 0 L 100 0 L 100 100 Z', fill: '#1D4E9E', rect: { x: 860, y: 120, w: 360, h: 420 } },
    { id: 'pic_04', type: 'image', slot: 'img_1', placeholder: true, rect: { x: 80, y: 160, w: 320, h: 240 } },
    { id: 'txt_05', type: 'textbox', slot: 'title', rect: { x: 60, y: 36, w: 800, h: 48 } },
    { id: 'txt_06', type: 'textbox', slot: 'body_1', rect: { x: 480, y: 160, w: 300, h: 120 } },
    { id: 'glyph_01', type: 'svgPath', svgPath: 'M 0 0 L 10 0 L 10 10 Z', fill: '#999999', rect: { x: 20, y: 20, w: 16, h: 16 } },
  ];
  const manifest = buildRawNodeManifest(origNodes, { glyphClusterIds: new Set(['glyph_01']) });
  const extractReport = {
    ok: true,
    sourceFormat: 'pdf',
    nodeCount: origNodes.length,
    imageSlotCount: 1,
    rawNodeManifest: manifest,
  };

  // Baseline unmodified (+ removing isGlyphCluster) PASSES cleanly!
  const cleanLayout = {
    pageType: 'content',
    nodes: origNodes.filter((n) => n.id !== 'glyph_01'),
  };
  assert.equal(evaluateSkeletonIntegrity(cleanLayout, extractReport, { pageType: 'content', metaImageSlotsCount: 1 }).ok, true);

  // Attack A (P29-style ghost invisibility): keep IDs & svgPath, strip fill & stroke to "none"
  const ghostLayout = {
    pageType: 'content',
    nodes: origNodes.map((n) => (n.id === 'vec_01' || n.id === 'vec_02' ? { ...n, fill: 'none', stroke: 'none' } : n)),
  };
  const ghostRes = evaluateSkeletonIntegrity(ghostLayout, extractReport, { pageType: 'content', metaImageSlotsCount: 1 });
  assert.equal(ghostRes.ok, false);
  assert.ok(ghostRes.reasons.some((r) => r.includes('GHOST_INVISIBLE_NODES')));

  // Attack B (P29-style geometry hijack): keep IDs, rewrite major container rects into completely different coordinates
  const hijackLayout = {
    pageType: 'content',
    nodes: origNodes.map((n) => {
      if (n.id === 'vec_01') return { ...n, rect: { x: 60, y: 500, w: 1160, h: 160 } };
      if (n.id === 'vec_02') return { ...n, rect: { x: 60, y: 120, w: 1160, h: 120 } };
      return n;
    }),
  };
  const hijackRes = evaluateSkeletonIntegrity(hijackLayout, extractReport, { pageType: 'content', metaImageSlotsCount: 1 });
  assert.equal(hijackRes.ok, false);
  assert.ok(hijackRes.reasons.some((r) => r.includes('CONTAINER_GEOMETRY_HIJACKED')));

  // Attack C (P01/P38-style ID replacement rewrite)
  const replacedLayout = {
    pageType: 'content',
    nodes: [
      origNodes[0],
      origNodes[4],
      { id: 'fake_1', type: 'shape', preset: 'rect', fill: '#1D4E9E', rect: { x: 40, y: 40, w: 200, h: 200 } },
      { id: 'fake_2', type: 'shape', preset: 'rect', fill: '#1D4E9E', rect: { x: 260, y: 40, w: 200, h: 200 } },
      { id: 'fake_3', type: 'textbox', slot: 'title', rect: { x: 60, y: 36, w: 800, h: 48 } },
      { id: 'fake_4', type: 'textbox', slot: 'body_1', rect: { x: 480, y: 160, w: 300, h: 120 } },
      { id: 'fake_5', type: 'shape', preset: 'rect', fill: '#FFFFFF', rect: { x: 500, y: 300, w: 200, h: 200 } },
    ],
  };
  const replacedRes = evaluateSkeletonIntegrity(replacedLayout, extractReport, { pageType: 'content', metaImageSlotsCount: 1 });
  assert.equal(replacedRes.ok, false);
  assert.ok(replacedRes.reasons.some((r) => r.includes('NODE_IDENTITY_REPLACED')));

  // Attack D (optional:true smuggling & 36x30px mini-slot shrinkage)
  const optSmuggleLayout = {
    pageType: 'content',
    nodes: origNodes.map((n) => (n.id === 'pic_04' ? { ...n, optional: true } : n)),
  };
  const optRes = evaluateSkeletonIntegrity(optSmuggleLayout, extractReport, { pageType: 'content', metaImageSlotsCount: 1 });
  assert.equal(optRes.ok, false);
  assert.ok(optRes.reasons.some((r) => r.includes('REQUIRED_IMAGE_SLOT_TAMPERED') && r.includes('optional:true')));

  const shrinkLayout = {
    pageType: 'content',
    nodes: origNodes.map((n) => (n.id === 'pic_04' ? { ...n, rect: { x: 80, y: 160, w: 36, h: 30 } } : n)),
  };
  const shrinkRes = evaluateSkeletonIntegrity(shrinkLayout, extractReport, { pageType: 'content', metaImageSlotsCount: 1 });
  assert.equal(shrinkRes.ok, false);
  assert.ok(shrinkRes.reasons.some((r) => r.includes('REQUIRED_IMAGE_SLOT_TAMPERED')));

  // Attack E (content page backdrop deletion)
  const noBgContentLayout = {
    pageType: 'content',
    nodes: origNodes.filter((n) => !n.isBackdrop),
  };
  const noBgRes = evaluateSkeletonIntegrity(noBgContentLayout, extractReport, { pageType: 'content', metaImageSlotsCount: 1 });
  assert.equal(noBgRes.ok, false);
  assert.ok(noBgRes.reasons.some((r) => r.includes('CONTENT_BACKDROP_DELETED')));

  // Valid Exemption 1: shell cover clean-plate backdrop replacement passes cleanly
  const shellCleanPlate = {
    pageType: 'cover',
    nodes: [
      { id: 'new_bg', type: 'image', isBackdrop: true, src: 'assets/lumistar_clean_plate.png', rect: { x: 0, y: 0, w: 1280, h: 720 } },
      { id: 'pic_04', type: 'image', slot: 'img_1', placeholder: true, rect: { x: 80, y: 160, w: 320, h: 240 } },
      { id: 'txt_05', type: 'textbox', slot: 'title', rect: { x: 60, y: 36, w: 800, h: 48 } },
    ],
  };
  assert.equal(evaluateSkeletonIntegrity(shellCleanPlate, extractReport, { pageType: 'cover', metaImageSlotsCount: 1 }).ok, true);

  // Valid Exemption 2: low-confidence raster OCR remains editable
  const lowConfRes = evaluateSkeletonIntegrity(replacedLayout, {
    ...extractReport,
    extractionMode: 'raster_ocr_geometry',
    extractionConfidence: 'low',
  }, { pageType: 'content', metaImageSlotsCount: 1 });
  assert.equal(lowConfRes.ok, true);
});

test('ADR-076 (3): placeholder ceiling + 3-segment mechanical closure block prepare-audit, qa-audit, and pack --strict-final (even with 90/100 FIDELITY.md) & mark draft non-deliverable', async () => {
  // Unit test placeholder summary ceiling (>=6 slides, >8 unapproved placeholders)
  const slidesMeta = Array.from({ length: 6 }, (_, i) => ({
    pageId: `P0${i + 1}`,
    layoutObj: {
      nodes: [
        { id: 'img_a', type: 'image', slot: 'img_1', placeholder: true, rect: { x: 60, y: 140, w: 500, h: 420 } },
        { id: 'img_b', type: 'image', slot: 'img_2', placeholder: true, rect: { x: 620, y: 140, w: 500, h: 420 } },
      ],
    },
    dataObj: {
      slots: {
        img_1: { placeholder: true, placeholderLabel: '待补图1' },
        img_2: { placeholder: true, placeholderLabel: '待补图2' },
      },
    },
  }));
  const phSummary = computeDeckPlaceholderSummary(slidesMeta);
  assert.equal(phSummary.totalRenderedPlaceholders, 12);
  assert.equal(phSummary.unapprovedPlaceholderCount, 12);
  // ADR-080: Full proposals (>=6 slides) default to `guided` (VI Image Guidance Cards) and NEVER fail-block on placeholder count
  assert.equal(phSummary.imageSlotPolicy, 'guided');
  assert.equal(phSummary.excessiveBlocker, false);

  // Explicit `imageSlotPolicy: "strict"` still blocks unapproved placeholders
  const strictSummary = computeDeckPlaceholderSummary(slidesMeta, {
    pagesDoc: { imageSlotPolicy: 'strict', pages: [] },
  });
  assert.equal(strictSummary.excessiveBlocker, true);

  // Approved pages via pages.json `allowPlaceholders: true` are exempted cleanly even under strict policy
  const approvedSummary = computeDeckPlaceholderSummary(slidesMeta, {
    pagesDoc: { imageSlotPolicy: 'strict', pages: slidesMeta.map((s) => ({ pageId: s.pageId, allowPlaceholders: true })) },
  });
  assert.equal(approvedSummary.unapprovedPlaceholderCount, 0);
  assert.equal(approvedSummary.excessiveBlocker, false);

  const blockers = evaluateMechanicalAuditBlockers({
    extractedMutatedSlides: [],
    governanceEchoSlides: [],
    unrequestedFooterText: false,
    placeholderSummary: strictSummary,
  });
  assert.equal(blockers.length, 1);
  assert.match(blockers[0], /EXCESSIVE_PLACEHOLDER_BLOAT/);
  assert.match(blockers[0], /\[M2\]/);

  // End-to-end pack test: mutated extracted slide must block BOTH prepare-audit AND strict-final (even if FIDELITY.md says 90/100!)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-adr076-pack-'));
  try {
    const ymDir = path.join(tmp, 'YuanMouPPT');
    const s1Dir = path.join(ymDir, 'slides', 'p01');
    fs.mkdirSync(s1Dir, { recursive: true });
    const deckPath = path.join(ymDir, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3',
      brandLabel: 'TestBrand',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F4F8FC', textPrimary: '#111827', ink: '#111827', muted: '#64748B', accent1: '#1D4E9E', accent2: '#0EA5E9' },
      pageOrder: ['p01'],
      slides: [{ pageId: 'p01', slideIndex: 1, pageType: 'content', capsulePath: 'slides/p01/capsule.json' }],
    }, null, 2));

    const origNodes = [
      { id: 'vec_01', type: 'shape', preset: 'roundRect', fill: '#E8F0FA', rect: { x: 60, y: 120, w: 500, h: 420 } },
      { id: 'vec_02', type: 'shape', preset: 'roundRect', fill: '#E8F0FA', rect: { x: 600, y: 120, w: 500, h: 420 } },
      { id: 'txt_01', type: 'textbox', slot: 'title', rect: { x: 60, y: 36, w: 800, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSizePt: 24, bold: true, color: '#111827' }] }] },
      { id: 'txt_02', type: 'textbox', slot: 'body', rect: { x: 80, y: 150, w: 460, h: 120 }, paragraphs: [{ runs: [{ text: '', fontSizePt: 14, color: '#111827' }] }] },
    ];
    const origLayout = { schemaVersion: '2.3', pageId: 'p01', pageType: 'content', _provenance: 'pdf_vector', background: '#FFFFFF', nodes: origNodes };
    const origStr = JSON.stringify(origLayout, null, 2);
    const layoutPath = path.join(s1Dir, 'layout.json');
    fs.writeFileSync(layoutPath, origStr);
    fs.writeFileSync(path.join(s1Dir, 'extract_report.json'), JSON.stringify({
      ok: true,
      sourceFormat: 'pdf',
      nodeCount: origNodes.length,
      imageSlotCount: 0,
      rawExtractedSha256: sha256Hex(origStr),
      rawNodeManifest: buildRawNodeManifest(origNodes),
    }, null, 2));

    const lockOk = await runLockLayout({ contractPath: deckPath, layoutPath, pageId: 'p01', renderPreview: false });
    assert.equal(lockOk.ok, true);

    const dataPath = path.join(s1Dir, 'data.json');
    fs.writeFileSync(dataPath, JSON.stringify({ slots: { title: '干净测试标题', body: '真实业务测试正文内容' } }, null, 2));
    const buildOk = await runBuildSlide({ contractPath: deckPath, layoutPath, dataPath, outPath: path.join(s1Dir, 'capsule.json'), pageId: 'p01', requireLock: true });
    assert.equal(buildOk.ok, true);

    // Now secretly tamper layout.json AFTER locking (simulating post-lock script tampering: ghost-hiding both shapes)
    const tamperedLayout = {
      ...origLayout,
      nodes: origNodes.map((n) => (n.type === 'shape' ? { ...n, fill: 'none', stroke: 'none' } : n)),
    };
    fs.writeFileSync(layoutPath, JSON.stringify(tamperedLayout, null, 2));

    // 1) prepare-audit must block BEFORE M5
    const prep = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: path.join(tmp, 'work', 'draft.pptx'),
      prepareAudit: true,
      qaDir: path.join(ymDir, 'qa'),
    });
    assert.equal(prep.ok, false);
    assert.equal(prep.stage, 'audit-prepare-blocked');
    assert.ok(prep.preAuditBlockers.some((b) => b.includes('MECHANICAL_AUDIT_BLOCKER')));

    // 2) qa-audit must block even with a fake 90/100 FIDELITY.md
    const fidPath = path.join(ymDir, 'FIDELITY.md');
    fs.writeFileSync(fidPath, `# Visual Fidelity Blind Audit Report\n\nScore: 90/100\nP0: 0\nRound: 1\nRender-SHA256: ${prep.renderSha256}\n`);
    const qaRes = runQaAudit({ fidelityPath: fidPath, expectedRenderSha256: prep.renderSha256 });
    assert.equal(qaRes.ok, false);
    assert.ok(qaRes.mechanicalBlockers.some((b) => b.includes('GHOST_INVISIBLE_NODES')));

    // 3) pack --strict-final must ALSO hard-block with MECHANICAL_AUDIT_BLOCKER!
    const strictRes = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: path.join(tmp, 'output', 'final.pptx'),
      strictFinal: true,
      fidelityPath: fidPath,
      qaDir: path.join(ymDir, 'qa'),
    });
    assert.equal(strictRes.ok, false);
    assert.equal(strictRes.errorCode, 'MECHANICAL_AUDIT_BLOCKER');

    // 4) pack --draft must mark deliverable: false and expose unresolvedBlockers
    const draftPath = path.join(tmp, 'work', 'preview_draft.pptx');
    const draftRes = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: draftPath,
      allowDraft: true,
      qaDir: path.join(ymDir, 'qa'),
    });
    assert.equal(draftRes.ok, true);
    assert.equal(draftRes.deliverable, false);
    assert.ok(Array.isArray(draftRes.unresolvedBlockers) && draftRes.unresolvedBlockers.length >= 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-076 (4): M0->M2 asset scarcity penalizes >=3-image layouts, soft-replaces locked multi-photo mother slides inside cohesive pool, flags hero-cutout shells, and passes refImageSlots', async () => {
  // RecSys penalty when targetImages === 0 vs candImgs >= 4
  const baseRow = {
    page_type: '正文页',
    page_role: 'strategy',
    archetype: 'matrix_grid',
    stars: 4,
    text_slots: 6,
    tone_chrome: '浅底蓝',
    background: '#F4F8FC',
  };
  const profile = resolveStyleProfile({ style: '科技蓝' });
  const scoreCtx = {
    profile,
    query: { archetype: 'matrix_grid', targetImages: 0 },
    mappedArchetype: 'matrix_grid',
    roleAliasesSet: new Set(['strategy']),
    pageNature: 'logic',
  };
  const sZero = scoreCandidateRecSys({ ...baseRow, image_slots: 0 }, scoreCtx);
  const sFive = scoreCandidateRecSys({ ...baseRow, image_slots: 5 }, scoreCtx);
  assert.ok(sZero.finalScore > sFive.finalScore + 12, `0-image template (${sZero.finalScore}) should decisively outscore 5-image template (${sFive.finalScore}) when targetImages=0`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-adr076-m2-'));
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
        page_status TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        raw_title TEXT,
        logic TEXT,
        archetype TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        tone_chrome TEXT,
        background TEXT,
        visual_traits TEXT,
        diagram_family TEXT,
        text_slots INTEGER,
        image_slots INTEGER,
        aesthetic_tier INTEGER,
        transferability INTEGER,
        capacity_tier TEXT,
        search_text TEXT,
        preview_locator TEXT,
        preview_status TEXT
      );
    `);
    const ins = db.prepare(`INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const deckA = 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111';
    const deckB = 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222';
    // Deck A: beauty deck with bottle-cutout section shell + 5-image mother page + 0-image vector substitute in SAME deck
    ins.run('A_cov', deckA, '2024美妆精华全案.pdf', 1, '封面', '正常', '封面', '美妆护肤', '护肤全案', null, 'hero_statement', '蓝色背景 瓶身产品特写', '科技蓝', 'light:blue', '#F4F8FC', '科技蓝 瓶身特写', null, 2, 1, 5, 5, 'compact', '护肤 封面 科技蓝 瓶身', 'p/A_cov.png', 'ok');
    ins.run('A_sec', deckA, '2024美妆精华全案.pdf', 2, '章节页', '正常', '章节', '美妆护肤', '市场洞察', null, 'section_divider', '左侧巨型产品瓶身实拍', '科技蓝', 'light:blue', '#F4F8FC', '科技蓝 产品瓶身实拍', null, 2, 1, 5, 5, 'compact', '章节 科技蓝 瓶身', 'p/A_sec.png', 'ok');
    ins.run('A_end', deckA, '2024美妆精华全案.pdf', 3, '封底', '正常', '封底', '美妆护肤', 'THANK YOU', null, 'ending_thanks', '简洁居中', '科技蓝', 'light:blue', '#F4F8FC', '科技蓝 简洁', null, 1, 0, 5, 5, 'compact', '封底 科技蓝', 'p/A_end.png', 'ok');
    ins.run('A_p08_multi', deckA, '2024美妆精华全案.pdf', 8, '正文页', '正常', '洞察诊断', '美妆护肤', '价格带洞察', 'parallel', 'matrix_grid', '多图网格展示', '科技蓝', 'light:blue', '#F4F8FC', '科技蓝 多图网格', 'matrix', 6, 5, 5, 5, 'standard', '价格带 洞察 市场 美妆 矩阵', 'p/A_p08.png', 'ok');
    ins.run('A_p12_clean', deckA, '2024美妆精华全案.pdf', 12, '正文页', '正常', '洞察诊断', '美妆护肤', '价格带矩阵分析', 'parallel', 'matrix_grid', '三列纯矢量结构卡片', '科技蓝', 'light:blue', '#F4F8FC', '科技蓝 纯矢量卡片', 'matrix', 8, 0, 5, 5, 'standard', '价格带 洞察 市场 美妆 矩阵 纯矢量', 'p/A_p12.png', 'ok');
    // Deck B: clean abstract shell (no bottle cutout)
    ins.run('B_cov', deckB, '2024极简科技蓝方案.pdf', 1, '封面', '正常', '封面', '美妆护肤', '年度方案', null, 'hero_statement', '极简抽象光影网格', '科技蓝', 'light:blue', '#F4F8FC', '极简科技蓝 抽象光影', null, 2, 0, 5, 5, 'compact', '封面 科技蓝 极简', 'p/B_cov.png', 'ok');
    ins.run('B_sec', deckB, '2024极简科技蓝方案.pdf', 2, '章节页', '正常', '章节', '美妆护肤', '核心策略', null, 'section_divider', '极简几何排版', '科技蓝', 'light:blue', '#F4F8FC', '极简科技蓝 几何排版', null, 2, 0, 5, 5, 'compact', '章节 科技蓝 极简', 'p/B_sec.png', 'ok');
    ins.run('B_end', deckB, '2024极简科技蓝方案.pdf', 3, '封底', '正常', '封底', '美妆护肤', 'THANKS', null, 'ending_thanks', '极简居中', '科技蓝', 'light:blue', '#F4F8FC', '极简科技蓝 居中', null, 1, 0, 5, 5, 'compact', '封底 科技蓝 极简', 'p/B_end.png', 'ok');
    db.close();

    // 1) searchVisualShellsV2 flags hero-cutout shell & ranks clean shell ahead when hasHdHeroAssets=false
    const shellsRes = searchVisualShellsV2(dbPath, { styleQuery: '科技蓝', limit: 3, hasHdHeroAssets: false, requirePreviewLocator: false });
    const shellA = shellsRes.shells.find((s) => s.deckHash === deckA || String(s.deckHash).startsWith(deckA.slice(0, 12)));
    const shellB = shellsRes.shells.find((s) => s.deckHash === deckB || String(s.deckHash).startsWith(deckB.slice(0, 12)));
    assert.equal(shellA?.requiresHdHeroAsset, true);
    assert.equal(shellB?.requiresHdHeroAsset, undefined);
    assert.ok(shellB.score > shellA.score, 'Clean shell should outrank bottle-cutout shell when client lacks HD hero assets');

    // 2) ADR-080: batch-search --lock-borrowed NEVER silently blind-swaps M1's chosen `A_p08_multi` behind the scenes,
    //    and on a <6-page partial deck with scarce assets prompts AE to ask user about imageSlotPolicy!
    const ymDir = path.join(tmp, 'YuanMouPPT');
    fs.mkdirSync(ymDir, { recursive: true });
    fs.writeFileSync(path.join(ymDir, 'asset_manifest.json'), JSON.stringify({
      assets: [{ id: 'a1', path: '/tmp/tiny.png', usable: true, width: 300, height: 300 }],
    }));
    const planPath = path.join(ymDir, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify({
      deckScenario: 'seeding',
      pages: [
        {
          pageId: 'P08',
          slideIndex: 1,
          title: '价格带洞察',
          pageType: 'content',
          pageRole: '洞察诊断',
          archetype: 'matrix_grid',
          borrowedFrom: { deckHash: deckA.slice(0, 12), contentPageId: 'A_p08_multi', borrowMode: 'recolor' },
        },
      ],
    }));
    const candPath = path.join(ymDir, 'batch_candidates.json');
    const boardPath = path.join(ymDir, 'selection_board.html');
    const batchRes = await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--plan', planPath,
      '--lock-borrowed',
      '--no-previews',
      '--out', candPath,
      '--board', boardPath,
    ]);
    assert.equal(batchRes.imageSlotPolicyPromptRequired, true);
    const candDoc = JSON.parse(fs.readFileSync(candPath, 'utf8'));
    assert.equal(candDoc.pages[0].borrowedLocked, true);
    assert.equal(candDoc.pages[0].candidates[0].slideId, 'A_p08_multi');

    // 3) build-blueprint propagates refImageSlots & photoDependency cleanly
    const bpPath = path.join(ymDir, 'deck_blueprint.json');
    const bp = await runProviderCli([
      'build-blueprint',
      '--db', dbPath,
      '--candidates', candPath,
      '--out', bpPath,
    ]);
    assert.equal(bp.slides[0].selectedTemplateId, 'A_p08_multi');
    assert.equal(bp.slides[0].refImageSlots, 5);
    assert.equal(bp.slides[0].photoDependency, 'brand_product_photo');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
