import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  normalizeShapePreset,
  resolveDeckToSceneGraph,
  compileSlideCapsule,
  linkCapsulesToPptx,
  renderSlideToSvg,
  readZip,
  parseXml,
  findAll,
} from '../packages/pptx-core/index.mjs';
import {
  materializeSlidenumForSinglePreview,
  renderSingleCapsuleMicroPptx,
} from '../packages/pptx-cli/src/shared/schematic-render.mjs';
import { checkEnvironment } from '../packages/pptx-cli/src/render/pipeline.mjs';

test('ADR-053: normalizeShapePreset resolves node.shape aliases and preserves filled hairline visibility', async () => {
  assert.equal(normalizeShapePreset('ellipse'), 'ellipse');
  assert.equal(normalizeShapePreset('circle'), 'ellipse');
  assert.equal(normalizeShapePreset('oval'), 'ellipse');
  assert.equal(normalizeShapePreset('pill'), 'roundRect');
  assert.equal(normalizeShapePreset('chevron'), 'chevron');
  assert.equal(normalizeShapePreset('homeplate'), 'homePlate');
  assert.equal(normalizeShapePreset('trapezoid'), 'trapezoid');
  assert.equal(normalizeShapePreset('triangle'), 'triangle');
  assert.equal(normalizeShapePreset('line'), 'line');
  assert.equal(normalizeShapePreset('custom'), 'rect');
  assert.equal(normalizeShapePreset('rect', { hasRadius: true }), 'roundRect');

  const deck = resolveDeckToSceneGraph({
    contract: {
      schemaVersion: '2.3',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', text: '#111827', accent: '#B23A2E' },
      chrome: { footer: { enabled: true, leftText: 'Demo Pitch', showPageNumber: true, zeroPad: true } },
    },
    slides: [
      {
        pageId: 'p09_shapes',
        slideIndex: 9,
        pageType: 'content',
        background: '#FDFBF7',
        nodes: [
          { id: 'c1', type: 'shape', shape: 'ellipse', rect: { x: 60, y: 100, w: 120, h: 120 }, fill: '#B23A2E', stroke: 'none' },
          { id: 'c2', type: 'shape', shape: 'circle', rect: { x: 200, y: 100, w: 80, h: 80 }, fill: '#C9A227', stroke: false },
          { id: 'arr', type: 'shape', shape: 'chevron', rect: { x: 300, y: 120, w: 90, h: 60 }, fill: '#B23A2E', stroke: 'none' },
          { id: 'fun', type: 'shape', shape: 'trapezoid', rect: { x: 420, y: 100, w: 200, h: 160 }, fill: '#F6F1EA', stroke: { color: '#B23A2E', width: 1.5 } },
          { id: 'pyr', type: 'shape', shape: 'triangle', rect: { x: 660, y: 100, w: 180, h: 160 }, fill: '#F6F1EA', stroke: { color: '#B23A2E', width: 1.5 } },
          { id: 'filledRule', type: 'shape', shape: 'line', rect: { x: 60, y: 340, w: 900, h: 2 }, fill: '#E6DED3', stroke: 'none' },
          { id: 'strokedRule', type: 'shape', shape: 'line', rect: { x: 60, y: 380, w: 900, h: 2 }, fill: 'none', stroke: { color: '#B23A2E', width: 2 } },
          { id: 'roundedCard', type: 'shape', shape: 'rect', radius: 12, rect: { x: 60, y: 420, w: 240, h: 80 }, fill: '#FFFFFF', stroke: 'none' },
          { id: 'arc', type: 'shape', shape: 'custom', svgPath: 'M 0 0 L 100 0 Q 120 50 100 100 L 0 100 Z', rect: { x: 900, y: 100, w: 120, h: 100 }, fill: '#B23A2E', stroke: 'none' },
        ],
      },
    ],
  });

  const slide = deck.slides[0];
  const byId = Object.fromEntries(slide.nodes.map((n) => [n.id, n]));

  assert.equal(byId.c1.preset, 'ellipse');
  assert.equal(byId.c1.inscribed.shapeClass, 'ellipse');
  assert.equal(byId.c1.stroke, undefined, '"stroke": "none" must not inject default #CBD5E1 border');
  assert.equal(byId.c2.preset, 'ellipse');
  assert.equal(byId.c2.stroke, undefined);
  assert.equal(byId.arr.preset, 'chevron');
  assert.equal(byId.arr.inscribed.shapeClass, 'chevron');
  assert.equal(byId.fun.preset, 'trapezoid');
  assert.equal(byId.fun.inscribed.shapeClass, 'trapezoid');
  assert.equal(byId.pyr.preset, 'triangle');
  assert.equal(byId.pyr.inscribed.shapeClass, 'triangle');
  assert.equal(byId.filledRule.preset, 'rect', 'filled line with stroke:"none" must stay visible rect');
  assert.equal(byId.filledRule.stroke, undefined);
  assert.equal(byId.strokedRule.preset, 'line', 'stroked line keeps native line preset');
  assert.ok(byId.strokedRule.stroke);
  assert.equal(byId.roundedCard.preset, 'roundRect');
  assert.equal(byId.roundedCard.stroke, undefined);
  assert.ok(Array.isArray(byId.arc.customPath) && byId.arc.customPath.length > 0);

  const cap = await compileSlideCapsule(slide, { pageId: 'p09_shapes', useContentLayout: false });
  assert.match(cap.slideXml, /prst="ellipse"/);
  assert.match(cap.slideXml, /prst="chevron"/);
  assert.match(cap.slideXml, /prst="trapezoid"/);
  assert.match(cap.slideXml, /prst="triangle"/);
  assert.match(cap.slideXml, /prst="line"/);
  assert.match(cap.slideXml, /prst="roundRect"/);
  assert.match(cap.slideXml, /<a:custGeom>/);
  assert.doesNotMatch(cap.slideXml, /prst="custom"/);
  assert.doesNotMatch(cap.slideXml, /CBD5E1/, 'strokeless shapes must not leak fallback gray border');

  const svg = renderSlideToSvg(slide, { widthPx: 1280, heightPx: 720 });
  assert.match(svg, /<ellipse\b/);
  assert.match(svg, /<polygon\b/);
  assert.match(svg, /<line\b/);
});

test('ADR-053: materializeSlidenumForSinglePreview keeps real PPTX dynamic while fixing 1-slide preview page numbers', async () => {
  const deck = resolveDeckToSceneGraph({
    contract: {
      schemaVersion: '2.3',
      canvas: { widthPx: 1280, heightPx: 720 },
      chrome: { footer: { enabled: true, leftText: 'Demo', showPageNumber: true, zeroPad: true } },
    },
    slides: [
      {
        pageId: 'p09_num',
        slideIndex: 9,
        pageType: 'content',
        background: '#FFFFFF',
        nodes: [
          {
            id: 'title',
            type: 'textbox',
            rect: { x: 60, y: 60, w: 600, h: 60 },
            paragraphs: [{ align: 'left', runs: [{ text: 'Slide Nine Title', fontSize: 28, bold: true, color: '#111827' }] }],
          },
        ],
      },
    ],
  });

  const cap = await compileSlideCapsule(deck.slides[0], { pageId: 'p09_num', useContentLayout: true });
  // Persisted capsule MUST keep dynamic slidenum field for real multi-slide PowerPoint/WPS decks
  assert.match(cap.slideXml, /<a:fld[^>]*type="slidenum"[^>]*>[\s\S]*?<a:t>09<\/a:t><\/a:fld>/);

  // Materialized preview replaces ONLY slidenum <a:fld> -> <a:r> via XML AST, preserving zero-padding & rPr
  const preview9 = materializeSlidenumForSinglePreview(cap.slideXml, 9);
  assert.doesNotMatch(preview9, /type="slidenum"/);
  assert.match(preview9, /<a:r><a:rPr[^>]*>[\s\S]*?<\/a:rPr><a:t>09<\/a:t><\/a:r>/);
  assert.equal((preview9.match(/<\?xml\b/g) || []).length, 1);

  // Reordering to slide 14 updates the preview label dynamically
  const preview14 = materializeSlidenumForSinglePreview(cap.slideXml, 14);
  assert.match(preview14, /<a:t>14<\/a:t>/);

  // Shipped deck keeps dynamic layout slidenum & omits firstSlideNum; single-slide preview sets both
  const realPptx = await linkCapsulesToPptx([cap], { brandLabel: 'Demo' });
  const realEntries = await readZip(realPptx);
  const realPres = new TextDecoder().decode(realEntries.get('ppt/presentation.xml'));
  const realLayout2 = new TextDecoder().decode(realEntries.get('ppt/slideLayouts/slideLayout2.xml'));
  assert.doesNotMatch(realPres, /firstSlideNum=/);
  assert.match(realLayout2, /type="slidenum"/);

  const microPptx = await linkCapsulesToPptx([cap], {
    brandLabel: 'Demo',
    firstSlideNum: 9,
    previewStaticSlideNum: 9,
  });
  const microEntries = await readZip(microPptx);
  const microPres = new TextDecoder().decode(microEntries.get('ppt/presentation.xml'));
  const microLayout2 = new TextDecoder().decode(microEntries.get('ppt/slideLayouts/slideLayout2.xml'));
  assert.match(microPres, /firstSlideNum="9"/);
  assert.doesNotMatch(microLayout2, /type="slidenum"/);
  assert.match(microLayout2, /<a:t>9<\/a:t>/);

  // Cache hash invalidates when slideIndex changes and renderSingleCapsuleMicroPptx preserves original capsule
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r18-'));
  try {
    const r9 = await renderSingleCapsuleMicroPptx(cap, {
      slideWorkDir: tmpDir,
      slideIndex: 9,
      resolvedSlide: deck.slides[0],
    });
    assert.ok(fs.existsSync(r9.pngPath));
    assert.match(cap.slideXml, /type="slidenum"/, 'caller capsule must not be mutated');

    const r9Cached = await renderSingleCapsuleMicroPptx(cap, {
      slideWorkDir: tmpDir,
      slideIndex: 9,
      resolvedSlide: deck.slides[0],
    });
    assert.equal(r9Cached.cached, true);
    assert.equal(r9Cached.sha256, r9.sha256);

    const r14 = await renderSingleCapsuleMicroPptx(cap, {
      slideWorkDir: tmpDir,
      slideIndex: 14,
      resolvedSlide: deck.slides[0],
    });
    assert.equal(r14.cached, false, 'slideIndex change must invalidate rendered preview cache');
    assert.notEqual(r14.sha256, r9.sha256);

    // Optional live Tier-1 LibreOffice verification when soffice + pdftotext are installed
    const env = checkEnvironment();
    if (env.renderTier === 'tier1-libreoffice' && env.tools.pdftotext) {
      const microOut = await linkCapsulesToPptx(
        [{ ...cap, slideXml: materializeSlidenumForSinglePreview(cap.slideXml, 9) }],
        { firstSlideNum: 9, previewStaticSlideNum: 9 },
      );
      const loDir = path.join(tmpDir, 'lo-verify');
      fs.mkdirSync(loDir, { recursive: true });
      const pFile = path.join(loDir, 'slide9.pptx');
      fs.writeFileSync(pFile, microOut);
      const { renderPptxToPngsTier1 } = await import('../packages/pptx-cli/src/render/pipeline.mjs');
      renderPptxToPngsTier1(pFile, loDir, { expectedSlideCount: 1 });
      const pdfFile = fs.readdirSync(loDir).find((f) => f.endsWith('.pdf'));
      assert.ok(pdfFile, 'LibreOffice must produce PDF');
      const extracted = execFileSync(env.tools.pdftotext, [path.join(loDir, pdfFile), '-'], { encoding: 'utf8' });
      assert.match(extracted, /\b09\b/, `Expected LibreOffice single-slide preview to render "09", got: ${JSON.stringify(extracted)}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ADR-053: pipeline.mjs uses random entropy for isolated LibreOffice UserInstallation profiles', () => {
  const src = fs.readFileSync(
    new URL('../packages/pptx-cli/src/render/pipeline.mjs', import.meta.url),
    'utf8',
  );
  assert.match(src, /yuanmou-lo-\$\{process\.pid\}-\$\{Date\.now\(\)\}-\$\{randomBytes\(/);
  // Ensure parseXml/findAll imports stay clean
  const doc = parseXml('<?xml version="1.0" encoding="UTF-8"?><root><item/></root>');
  assert.equal(findAll(doc.root, 'item').length, 1);
});
