import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { strokeEl } from '../packages/pptx-core/src/backends/ooxml.mjs';
import { resolveFillSpec } from '../packages/pptx-core/src/color/eval.mjs';
import { resolveDeckToSceneGraph } from '../packages/pptx-core/index.mjs';
import { isTrivialPageNumberOrMark, mergeTextLinesToParagraphBlocks } from '../packages/pptx-cli/src/pdf/vector-extractor.mjs';
import { runLockLayout } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import { runQaAudit } from '../packages/pptx-cli/src/m5-qa/index.mjs';
import { saveIrToLocalCache } from '../packages/pptx-cli/src/shared/ir-cache.mjs';

test('ADR-071 (1): ECMA-376 prstDash normalization & .opacity alias in fill/stroke', () => {
  const ln = strokeEl({ color: { r: 46, g: 123, b: 181, a: 1 }, widthEmu: 12700, dash: '6 5' });
  const dashNode = (ln.children || []).find((c) => c?.name === 'a:prstDash');
  assert.equal(dashNode?.attrs?.val, 'dash', 'numeric SVG dasharray "6 5" must map to valid ECMA-376 "dash"');

  const solid = resolveFillSpec({ type: 'solid', color: '#DCE8F5', opacity: 0.45 });
  assert.equal(solid.kind, 'solid');
  assert.equal(Math.round(solid.color.a * 100), 45, '.opacity alias must resolve alpha instead of becoming opaque 1.0');

  const deck = resolveDeckToSceneGraph({
    contract: {
      schemaVersion: '2.3', brandLabel: 'T', canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F4F9FC', textPrimary: '#1E2F42', textMuted: '#587098', accent1: '#2E7BB5', accent2: '#6898B8' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    },
    slides: [{
      pageId: 'P01', slideIndex: 1, pageType: 'content',
      nodes: [{ id: 'oval', type: 'shape', preset: 'ellipse', rect: { x: 100, y: 100, w: 300, h: 150 }, fill: { type: 'solid', color: '#DCE8F5', opacity: 0.45 }, stroke: { color: '#2E7BB5', width: 1.5, opacity: 0.5, dash: '6 5' } }],
    }],
  });
  const sNode = deck.slides[0].nodes[0];
  assert.equal(sNode.stroke.dash, 'dash');
  assert.equal(Math.round(sNode.stroke.color.a * 100), 50);
  assert.equal(Math.round(sNode.fill.color.a * 100), 45);
});

test('ADR-071 (2): isTrivialPageNumberOrMark keeps mid-canvas 01/02 badges & mergeTextLines respects color/pill boundaries', () => {
  assert.equal(isTrivialPageNumberOrMark('01', { x: 120, y: 180, w: 32, h: 24 }, 1280, 720), false, 'mid-canvas "01" badge must be kept');
  assert.equal(isTrivialPageNumberOrMark('02', { x: 350, y: 180, w: 32, h: 24 }, 1280, 720), false, 'mid-canvas "02" badge must be kept');
  assert.equal(isTrivialPageNumberOrMark('12', { x: 1210, y: 685, w: 28, h: 16 }, 1280, 720), true, 'bottom-right page number must still be stripped');
  assert.equal(isTrivialPageNumberOrMark('3', { x: 24, y: 685, w: 20, h: 16 }, 1280, 720), true, 'bottom-left page number must still be stripped');

  const merged = mergeTextLinesToParagraphBlocks([
    { xMin: 100, yMin: 300, xMax: 180, yMax: 324, fontSize: 14, color: '#15803D', plainText: '湿敷', runs: [{ text: '湿敷', fontSize: 14, color: '#15803D' }] },
    { xMin: 95, yMin: 332, xMax: 210, yMax: 354, fontSize: 13, color: '#334155', plainText: '功效热门场景', runs: [{ text: '功效热门场景', fontSize: 13, color: '#334155' }] },
  ], 'P07');
  assert.equal(merged.length, 2, 'distinct-color pill badge and caption must NOT merge into one slot');
});

test('ADR-071 (3): runLockLayout blocks 0-image skeleton mutilation (bloat, deletion, preset downgrade) & ir-cache blocks _enh_/bad dash', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr071_lock_'));
  const prevCache = process.env.YUANMOU_IR_CACHE_DIR;
  process.env.YUANMOU_IR_CACHE_DIR = path.join(tmp, 'ir-cache');
  try {
    const deckPath = path.join(tmp, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3', brandLabel: 'T', canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', surface: '#F4F9FC', textPrimary: '#1E2F42', textMuted: '#587098', accent1: '#2E7BB5', accent2: '#6898B8' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    }));

    // Case A: 0-image bloat (6 -> 20 nodes without repeat)
    const dA = path.join(tmp, 'slides', 'P41');
    fs.mkdirSync(dA, { recursive: true });
    fs.writeFileSync(path.join(dA, 'extract_report.json'), JSON.stringify({
      ok: true, sourceFormat: 'pptx', nodeCount: 6, imageSlotCount: 0,
      rawNodeManifest: Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, type: 'shape', preset: 'rect', hasSvgPath: false, isImage: false })),
    }));
    const bloatNodes = Array.from({ length: 20 }, (_, i) => ({ id: `b${i}`, type: 'shape', preset: 'rect', rect: { x: 40 + (i % 5) * 200, y: 120 + Math.floor(i / 5) * 80, w: 120, h: 40 }, fill: '#EAF1F8' }));
    fs.writeFileSync(path.join(dA, 'layout.json'), JSON.stringify({ schemaVersion: '2.3', pageId: 'P41', _provenance: 'pptx_native', nodes: bloatNodes }));
    const lockA = await runLockLayout({ contractPath: deckPath, layoutPath: path.join(dA, 'layout.json'), pageId: 'P41', renderPreview: false });
    assert.equal(lockA.ok, false);
    assert.equal(lockA.errorCode, 'EXTRACTED_SKELETON_MUTILATED');

    // Case B: Preset downgrade (trapezoids -> plain rect)
    const dB = path.join(tmp, 'slides', 'P34');
    fs.mkdirSync(dB, { recursive: true });
    fs.writeFileSync(path.join(dB, 'extract_report.json'), JSON.stringify({
      ok: true, sourceFormat: 'pptx', nodeCount: 4, imageSlotCount: 0,
      rawNodeManifest: [
        { id: 't1', type: 'shape', preset: 'trapezoid', hasSvgPath: false, isImage: false },
        { id: 't2', type: 'shape', preset: 'trapezoid', hasSvgPath: false, isImage: false },
        { id: 't3', type: 'shape', preset: 'trapezoid', hasSvgPath: false, isImage: false },
        { id: 'h1', type: 'textbox', preset: null, hasSvgPath: false, isImage: false },
      ],
    }));
    fs.writeFileSync(path.join(dB, 'layout.json'), JSON.stringify({
      schemaVersion: '2.3', pageId: 'P34', _provenance: 'pptx_native',
      nodes: [
        { id: 't1', type: 'shape', preset: 'rect', rect: { x: 100, y: 100, w: 300, h: 80 }, fill: '#2E7BB5' },
        { id: 't2', type: 'shape', preset: 'rect', rect: { x: 140, y: 200, w: 220, h: 80 }, fill: '#2E7BB5' },
        { id: 't3', type: 'shape', preset: 'rect', rect: { x: 180, y: 300, w: 140, h: 80 }, fill: '#2E7BB5' },
        { id: 'h1', type: 'textbox', slot: 'title', rect: { x: 100, y: 40, w: 400, h: 40 }, paragraphs: [{ runs: [{ text: '', fontSize: 20, color: '#1E2F42' }] }] },
      ],
    }));
    const lockB = await runLockLayout({ contractPath: deckPath, layoutPath: path.join(dB, 'layout.json'), pageId: 'P34', renderPreview: false });
    assert.equal(lockB.ok, false);
    assert.equal(lockB.errorCode, 'EXTRACTED_SKELETON_MUTILATED');

    // Case C: Poisoned ir-cache rejection
    assert.equal(saveIrToLocalCache('CP_bad_enh', { nodes: [{ id: 'p30_enh_curve2', type: 'connector', stroke: { dash: '6 5' } }] }), null);
  } finally {
    if (prevCache === undefined) delete process.env.YUANMOU_IR_CACHE_DIR;
    else process.env.YUANMOU_IR_CACHE_DIR = prevCache;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-071 (4): validate-copy catches INTERNAL_GOVERNANCE_ECHO_LEAK, M4_UNJUSTIFIED_TYPOGRAPHY_OVERRIDE, UNREQUESTED_FOOTER_TEXT & ENGLISH_4A_HEADER_LOST', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr071_m4_'));
  try {
    const pages = Array.from({ length: 6 }, (_, i) => ({ pageId: `P0${i + 1}`, slideIndex: i + 1, pageType: i === 0 ? 'cover' : 'content', title: `Page ${i + 1}` }));
    fs.writeFileSync(path.join(tmp, 'pages.json'), JSON.stringify({ schemaVersion: '2.3', copyPolicy: 'distill', pages }));
    fs.writeFileSync(path.join(tmp, 'deck.json'), JSON.stringify({
      schemaVersion: '2.3', chrome: { footer: { text: '未授权脏页脚' } }, forbiddenTerms: [],
    }));
    const p2Dir = path.join(tmp, 'slides', 'P02');
    fs.mkdirSync(p2Dir, { recursive: true });
    fs.writeFileSync(path.join(p2Dir, 'layout.json'), JSON.stringify({ schemaVersion: '2.3', _provenance: 'pptx_native', nodes: [] }));
    fs.writeFileSync(path.join(p2Dir, 'layout.lock.json'), JSON.stringify({
      allowedSlots: ['title', 'body'], requiredSlots: [], slotBudgets: [{ slot: 'title', fontSizePt: 24, maxLines: 2, maxCharsPerLine: 20 }],
    }));
    fs.writeFileSync(path.join(p2Dir, 'reference_slots.json'), JSON.stringify({
      slots: [{ slot: 'title', origText: 'BRIEF RECAP' }],
    }));
    fs.writeFileSync(path.join(p2Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      slots: {
        title: { text: '推广总览', color: '#000000', fontSize: 12 },
        body: '标准复盘框架（严禁虚构案例）核验归档前一律保留原生占位框',
      },
    }));

    const res = runValidateCopy({ planPath: path.join(tmp, 'pages.json'), slidesDir: path.join(tmp, 'slides') });
    assert.equal(res.ok, false);
    const errText = res.errors.join('\n');
    const warnText = res.warnings.join('\n');
    assert.ok(errText.includes('UNREQUESTED_FOOTER_TEXT'), `expected UNREQUESTED_FOOTER_TEXT, got: ${errText}`);
    assert.ok(errText.includes('INTERNAL_GOVERNANCE_ECHO_LEAK'), `expected INTERNAL_GOVERNANCE_ECHO_LEAK, got: ${errText}`);
    assert.ok(errText.includes('M4_UNJUSTIFIED_TYPOGRAPHY_OVERRIDE'), `expected M4_UNJUSTIFIED_TYPOGRAPHY_OVERRIDE, got: ${errText}`);
    assert.ok(warnText.includes('ENGLISH_4A_HEADER_LOST'), `expected ENGLISH_4A_HEADER_LOST, got: ${warnText}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-071 (5): runQaAudit mechanically blocks PASS when audit_telemetry.json reports mechanicalFidelityAudit blockers', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr071_m5_'));
  try {
    const qaDir = path.join(tmp, 'qa');
    fs.mkdirSync(qaDir, { recursive: true });
    const sha = 'a'.repeat(64);
    fs.writeFileSync(path.join(qaDir, 'audit_telemetry.json'), JSON.stringify({
      renderSha256: sha,
      mechanicalFidelityAudit: {
        extractedMutatedSlides: [{ pageId: 'P34', origNodes: 21, curNodes: 15 }],
        governanceEchoSlides: [{ pageId: 'P76', hit: '严禁虚构' }],
        unrequestedFooterText: true,
      },
    }));
    const fidPath = path.join(tmp, 'FIDELITY.md');
    fs.writeFileSync(fidPath, `# Visual Fidelity Blind Audit Report\n\nScore: 95/100\nP0: 0\nRound: 1\nRender-SHA256: ${sha}\n`);
    const qa = runQaAudit({ fidelityPath: fidPath, expectedRenderSha256: sha });
    assert.equal(qa.ok, false);
    assert.equal(qa.mechanicalBlockers.length, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
