import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  normalizePdfSlideIrToSkeleton,
  remapFillSpecWithMapper,
} from '../packages/pptx-cli/src/pdf/vector-extractor.mjs';
import { encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';
import { runLockLayout } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import {
  resolveDeckToSceneGraph,
  runV21HealthChecks,
} from '../packages/pptx-core/index.mjs';

function writeTestPng(filePath, w, h, pixelFn) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [r, g, b, a = 255] = pixelFn(x, y, w, h);
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
    }
  }
  fs.writeFileSync(filePath, encodePng(w, h, rgba));
  return filePath;
}

test('ADR-070 (1): remapFillSpecWithMapper shifts entire linear gradient coherently (no half-yellow/half-blue)', () => {
  const onlyHighChromaMap = (hex) => (hex.toUpperCase() === '#E8B84A' ? '#4898C0' : hex);
  const fill = {
    type: 'linear',
    angle: 135,
    stops: [
      { offset: 0, color: '#E8B84A' }, // high chroma warm yellow -> remapped to ice blue
      { offset: 0.5, color: '#F5EBCC' }, // low chroma cream-yellow (chroma ~0.16 edge)
      { offset: 1, color: '#FBF7EA' }, // very low chroma warm gold tint (chroma ~0.07)
    ],
  };
  const out = remapFillSpecWithMapper(fill, onlyHighChromaMap, '#4898C0');
  assert.equal(out.stops.length, 3);
  for (const st of out.stops) {
    const r = parseInt(st.color.slice(1, 3), 16);
    const b = parseInt(st.color.slice(5, 7), 16);
    assert.ok(b >= r, `expected every gradient stop shifted cool/blue (b>=r), got ${st.color}`);
  }
  // Pure white / true neutral stop must remain neutral
  const whiteFill = remapFillSpecWithMapper(
    { type: 'linear', angle: 90, stops: [{ offset: 0, color: '#E8B84A' }, { offset: 1, color: '#FFFFFF' }] },
    onlyHighChromaMap,
    '#4898C0',
  );
  assert.equal(whiteFill.stops[1].color.toUpperCase(), '#FFFFFF');
});

test('ADR-070 (2): PDF SMask pixel filter keeps colorful rounded-corner photo while dropping monochrome shadow raster', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr070_smask_'));
  try {
    // Colorful rounded-corner photo card with soft-mask transparency at corners
    const photoPath = writeTestPng(path.join(tmp, 'note_card.png'), 80, 100, (x, y) => {
      const isCorner = (x < 8 && y < 8) || (x > 71 && y > 91);
      if (isCorner) return [255, 255, 255, 0];
      return [220 - (y % 80), 90 + (x % 60), 160 + ((x + y) % 50), 255];
    });
    // Low-variance monochrome soft shadow overlapping a vector card
    const shadowPath = writeTestPng(path.join(tmp, 'shadow.png'), 80, 100, (x, y) => {
      const alpha = (x < 10 || y > 90) ? 120 : 210;
      return [180, 180, 180, alpha];
    });

    const converted = {
      slideIr: {
        background: '#FFFFFF',
        nodes: [
          { type: 'shape', preset: 'roundRect', rect: { x: 100, y: 120, w: 220, h: 300 }, fill: '#FFFFFF' },
          { type: 'image', src: 'assets/note_card.png', rect: { x: 100, y: 120, w: 220, h: 300 }, hasSoftMask: true },
          { type: 'shape', preset: 'roundRect', rect: { x: 400, y: 120, w: 220, h: 300 }, fill: '#FFFFFF' },
          { type: 'image', src: 'assets/shadow.png', rect: { x: 400, y: 120, w: 220, h: 300 }, hasSoftMask: true },
          { type: 'textbox', rect: { x: 80, y: 40, w: 600, h: 50 }, paragraphs: [{ runs: [{ text: '标题样例', fontSize: 28, color: '#111827' }] }] },
        ],
      },
      extractedAssets: [
        { fileName: 'note_card.png', absPath: photoPath, relSrc: 'assets/note_card.png', hasSoftMask: true },
        { fileName: 'shadow.png', absPath: shadowPath, relSrc: 'assets/shadow.png', hasSoftMask: true },
      ],
    };

    const res = normalizePdfSlideIrToSkeleton(converted, {
      pageId: 'P34',
      pageType: 'content',
      targetWidthPx: 1280,
      targetHeightPx: 720,
      recolorAccent: false,
      relMediaPrefix: 'extracted_media',
    });
    assert.equal(res.ok, true);
    assert.equal(res.report.imageSlotCount, 1, 'colorful rounded photo MUST survive while monochrome shadow is dropped');
    assert.equal(res.report.droppedShadowRasterSlots, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-070 (3): runLockLayout blocks EXTRACTED_SKELETON_MUTILATED when extracted image slots are deleted or replaced by fake widgets', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr070_mut_'));
  try {
    const deckPath = path.join(tmp, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3',
      brandLabel: 'TestBrand',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F4F9FC', textPrimary: '#1E2F42', textMuted: '#587098', accent1: '#4898C0', accent2: '#2D5D8A' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    }));

    // Case A: deleted all 4 extracted image slots and stuffed 20 fake vector shapes -> BLOCKED
    const slideA = path.join(tmp, 'slides', 'P07');
    fs.mkdirSync(slideA, { recursive: true });
    fs.writeFileSync(path.join(slideA, 'extract_report.json'), JSON.stringify({
      sourceFormat: 'pdf',
      nodeCount: 13,
      imageSlotCount: 4,
    }));
    const fakeNodes = Array.from({ length: 24 }, (_, i) => ({
      id: `fake_${i}`, type: 'shape', preset: 'rect', rect: { x: 40 + (i % 6) * 180, y: 120 + Math.floor(i / 6) * 90, w: 120, h: 60 }, fill: '#E4F0F7',
    }));
    fakeNodes.push({ id: 't1', type: 'textbox', slot: 'title', rect: { x: 60, y: 40, w: 600, h: 50 }, paragraphs: [{ runs: [{ text: '', fontSize: 28, color: '#1E2F42' }] }] });
    const layoutA = path.join(slideA, 'layout.json');
    fs.writeFileSync(layoutA, JSON.stringify({
      schemaVersion: '2.3', pageId: 'P07', pageType: 'content', _provenance: 'pdf_vector', background: '#FFFFFF', nodes: fakeNodes,
    }));
    const lockA = await runLockLayout({ contractPath: deckPath, layoutPath: layoutA, pageId: 'P07', renderPreview: false });
    assert.equal(lockA.ok, false);
    assert.equal(lockA.errorCode, 'EXTRACTED_SKELETON_MUTILATED');

    // Case B: kept all 4 extracted image slots as placeholders -> PASSES
    const slideB = path.join(tmp, 'slides', 'P07_ok');
    fs.mkdirSync(slideB, { recursive: true });
    fs.writeFileSync(path.join(slideB, 'extract_report.json'), JSON.stringify({
      sourceFormat: 'pdf',
      nodeCount: 13,
      imageSlotCount: 4,
    }));
    const okNodes = [
      { id: 't1', type: 'textbox', slot: 'title', rect: { x: 60, y: 40, w: 600, h: 50 }, paragraphs: [{ runs: [{ text: '', fontSize: 28, color: '#1E2F42' }] }] },
      ...[0, 1, 2, 3].map((i) => ({ id: `pic_${i}`, type: 'image', slot: `img_${i + 1}`, placeholder: true, fit: 'cover', rect: { x: 60 + i * 290, y: 150, w: 260, h: 320 } })),
    ];
    const layoutB = path.join(slideB, 'layout.json');
    fs.writeFileSync(layoutB, JSON.stringify({
      schemaVersion: '2.3', pageId: 'P07_ok', pageType: 'content', _provenance: 'pdf_vector', background: '#FFFFFF', nodes: okNodes,
    }));
    const lockB = await runLockLayout({ contractPath: deckPath, layoutPath: layoutB, pageId: 'P07_ok', renderPreview: false });
    assert.equal(lockB.ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-070 (4): source-extracted 1:1 slide exempts artificial safeArea.bottom (40px) while non-extracted slide still triggers H01', async () => {
  const contract = {
    schemaVersion: '2.3',
    brandLabel: 'TestBrand',
    canvas: { widthPx: 1280, heightPx: 720 },
    safeArea: { top: 40, right: 40, bottom: 40, left: 40 },
    palette: { bg: '#FFFFFF', surface: '#F4F9FC', textPrimary: '#1E2F42', textMuted: '#587098', accent1: '#4898C0', accent2: '#2D5D8A' },
    fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
  };
  const baseNodes = [
    { id: 'near_bottom', type: 'textbox', rect: { x: 80, y: 655, w: 500, h: 40 }, paragraphs: [{ runs: [{ text: '源件原生底部说明', fontSize: 12, color: '#1E2F42' }] }] },
  ];

  const extractedDeck = resolveDeckToSceneGraph({
    contract,
    slides: [{ pageId: 'P01', slideIndex: 1, pageType: 'content', _provenance: 'pdf_vector', nodes: baseNodes }],
  });
  assert.equal(extractedDeck.slides[0].isSourceExtracted, true);
  const hExtracted = await runV21HealthChecks({ resolvedDeck: extractedDeck, dirtySlideIndices: [1], authorizedGaps: [] });
  assert.equal(hExtracted.failedChecks.filter((c) => c.check === 'H01_GEOMETRY' && String(c.message).includes('safeArea')).length, 0);

  const manualDeck = resolveDeckToSceneGraph({
    contract,
    slides: [{ pageId: 'P02', slideIndex: 1, pageType: 'content', nodes: baseNodes }],
  });
  assert.equal(manualDeck.slides[0].isSourceExtracted, false);
  const hManual = await runV21HealthChecks({ resolvedDeck: manualDeck, dirtySlideIndices: [1], authorizedGaps: [] });
  const hasBottomIssue = JSON.stringify(hManual).includes('safeArea');
  assert.equal(hasBottomIssue, true, 'non-extracted slide invading safeArea.bottom must still trigger H01');
});
