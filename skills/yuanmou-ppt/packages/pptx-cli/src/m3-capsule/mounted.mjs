/**
 * M3 Existing `.pptx` Zero-File Frozen Mount / Checkout / Apply / Insert / Remove / Move (v1.0.0).
 * Strictly isolated: zero imports from m0-intake, m1-strategy, m2-provider, or node:sqlite.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  resolveDeckToSceneGraph,
  mountPptxToCapsules,
  checkoutMountedSlide,
  applyCheckedOutSlidePatch,
  insertSlideIntoMountedPackage,
  removeSlideFromMountedPackage,
  moveSlideInMountedPackage,
  extractSingleMountedSlideMicroPptx,
  packMountedPackage,
  sha256Hex,
} from '../../../pptx-core/index.mjs';
import { loadSystemFontRegistry } from '../font/system-fonts.mjs';
import { checkEnvironment, renderPptxToPngsTier1 } from '../render/pipeline.mjs';
import { buildComparePdf, buildCompareSheetPng } from '../vision/compare.mjs';
import { collectSlideMediaAssets } from '../shared/blobs.mjs';
import { renderSlideXmlToSchematicPng } from '../shared/schematic-render.mjs';

export { applyCheckedOutSlidePatch };

function loadMountState(workDir) {
  const statePath = path.join(path.resolve(workDir), 'mount_state.json');
  if (!existsSync(statePath)) throw new Error(`No mounted PPTX state found at ${statePath}. Run \`mount\` first.`);
  return { statePath, state: JSON.parse(readFileSync(statePath, 'utf8')) };
}

async function hydrateMountedFromState(workDir) {
  const { statePath, state } = loadMountState(workDir);
  const raw = readFileSync(state.workingPptx);
  const mounted = await mountPptxToCapsules(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  const persistedBySldId = new Map();
  const persistedByPart = new Map();
  for (const s of state.slideOrder || []) {
    if (s?.sldId != null) persistedBySldId.set(String(s.sldId), s);
    if (s?.slidePart) persistedByPart.set(s.slidePart, s);
  }
  for (const entry of mounted.slideOrder || []) {
    const saved = (entry.sldId != null ? persistedBySldId.get(String(entry.sldId)) : null)
      || (entry.slidePart ? persistedByPart.get(entry.slidePart) : null);
    if (saved) {
      if (saved.pageId) entry.pageId = saved.pageId;
      if (typeof saved.dirty === 'boolean') entry.dirty = saved.dirty;
      if (typeof saved.checkedOut === 'boolean') entry.checkedOut = saved.checkedOut;
    }
  }
  return { statePath, state, mounted };
}

function computeHiddenSlideIndices(mounted) {
  const decoder = new TextDecoder();
  const hidden = [];
  const order = mounted.slideOrder || [];
  for (let i = 0; i < order.length; i++) {
    const bytes = mounted.files?.get(order[i].slidePart);
    if (!bytes) continue;
    const xml = typeof bytes === 'string' ? bytes : decoder.decode(bytes);
    if (/<p:sld\b[^>]*\bshow\s*=\s*"0"/i.test(xml)) {
      hidden.push(i + 1);
    }
  }
  return hidden;
}

export async function runMountPptx({ inPptx, workDir }) {
  const absIn = path.resolve(inPptx);
  const absWork = path.resolve(workDir);
  mkdirSync(absWork, { recursive: true });
  const frozenCopy = path.join(absWork, 'mounted.pptx');
  copyFileSync(absIn, frozenCopy);

  const raw = readFileSync(frozenCopy);
  const mounted = await mountPptxToCapsules(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  const state = {
    schemaVersion: '2.3',
    sourcePptx: absIn,
    workingPptx: frozenCopy,
    canvas: mounted.canvas,
    slideOrder: mounted.slideOrder,
    embeddedFonts: mounted.embeddedFonts,
    needsFontFallback: mounted.needsFontFallback,
    pageNumberAudit: mounted.pageNumberAudit,
    totalCommentsCount: mounted.totalCommentsCount ?? 0,
    hiddenSlides: mounted.hiddenSlides ?? [],
    needsGc: false,
  };
  const statePath = path.join(absWork, 'mount_state.json');
  writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  return { ok: true, statePath, ...state };
}

async function renderMountedSingleSlidePng(mounted, pageId, slideXml, outPngPath, tmpBaseDir) {
  let tier = 'tier2-schematic-png';
  const microPath = path.join(tmpBaseDir, `.mounted_${pageId}.micro.pptx`);
  const tmpRenderDir = path.join(tmpBaseDir, `.mounted_${pageId}_render`);
  try {
    const env = checkEnvironment();
    if (env.renderTier === 'tier1-libreoffice') {
      const microBytes = await extractSingleMountedSlideMicroPptx(mounted, pageId);
      writeFileSync(microPath, microBytes);
      const res = renderPptxToPngsTier1(microPath, tmpRenderDir, { expectedSlideCount: 1 });
      if (res.pngPaths?.[0] && existsSync(res.pngPaths[0])) {
        copyFileSync(res.pngPaths[0], outPngPath);
        tier = 'tier1-libreoffice';
      }
    }
  } catch {
    // fall back gracefully to schematic PNG
  } finally {
    try { rmSync(microPath, { force: true }); } catch { /* ignore */ }
    try { rmSync(tmpRenderDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  if (tier !== 'tier1-libreoffice') {
    writeFileSync(
      outPngPath,
      renderSlideXmlToSchematicPng(slideXml, mounted.canvas?.proportionalWidthPx ?? 1280, 720),
    );
  }
  return tier;
}

export async function runCheckoutPptx({ workDir, page, outPath }) {
  const { mounted } = await hydrateMountedFromState(workDir);
  const co = checkoutMountedSlide(mounted, page);

  const snapDir = path.join(path.resolve(workDir), 'snapshots');
  mkdirSync(snapDir, { recursive: true });
  const beforeSnapshotPath = path.join(snapDir, `${co.pageId}_before.png`);
  const renderTier = await renderMountedSingleSlidePng(mounted, co.pageId, co.slideXml, beforeSnapshotPath, snapDir);

  if (outPath) {
    mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    writeFileSync(outPath, JSON.stringify({ ...co, beforeSnapshotPath, renderTier }, null, 2), 'utf8');
  }
  return { ok: true, ...co, beforeSnapshotPath, renderTier };
}

export async function runApplyMountedSlide({
  workDir,
  page,
  patchPath,
  outPptx,
  compare = false,
  qaDir = null,
  comparePdfOut = null,
  sanitize = false,
  dropHidden = false,
  stripNotes = false,
  brandLabel = '',
  forbiddenTerms = [],
  strictFinal = false,
}) {
  const { statePath, state, mounted } = await hydrateMountedFromState(workDir);
  const patch = JSON.parse(readFileSync(patchPath, 'utf8'));

  const patchDir = path.dirname(path.resolve(patchPath));
  const imageBytesMap = new Map();
  for (const ip of patch.imagePatches || []) {
    const key = ip.imageKey || ip.src;
    if (!key || imageBytesMap.has(key)) continue;
    const abs = path.isAbsolute(key) ? key : path.resolve(patchDir, key);
    if (existsSync(abs)) {
      const b = readFileSync(abs);
      imageBytesMap.set(key, new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
    }
  }

  const coBefore = checkoutMountedSlide(mounted, page);
  const snapDir = path.join(path.resolve(workDir), 'snapshots');
  mkdirSync(snapDir, { recursive: true });
  const beforeSnap = path.join(snapDir, `${coBefore.pageId}_before.png`);
  if (!existsSync(beforeSnap)) {
    await renderMountedSingleSlidePng(mounted, coBefore.pageId, coBefore.slideXml, beforeSnap, snapDir);
  }

  const applied = await applyCheckedOutSlidePatch(mounted, coBefore.pageId, patch, imageBytesMap);
  const packed = await packMountedPackage(mounted, {
    runGc: Boolean(dropHidden),
    sanitize: Boolean(sanitize),
    dropHidden: Boolean(dropHidden),
    stripNotes: Boolean(stripNotes),
    brandLabel: brandLabel || 'Yuanmou PPT',
    forbiddenTerms,
    strictFinal: Boolean(strictFinal),
  });
  const targetOut = outPptx ? path.resolve(outPptx) : state.workingPptx;
  mkdirSync(path.dirname(targetOut), { recursive: true });
  writeFileSync(targetOut, packed.pptxBytes);
  if (targetOut !== state.workingPptx) {
    writeFileSync(state.workingPptx, packed.pptxBytes);
  }
  const droppedHidden = packed.sanitization?.hiddenSlidesDropped || [];
  const forbiddenMatches = packed.forbiddenScan?.matches || [];
  state.slideOrder = mounted.slideOrder;
  state.hiddenSlides = droppedHidden.length > 0 ? [] : state.hiddenSlides;
  writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');

  let compareArtifacts = null;
  if (compare) {
    const coAfter = checkoutMountedSlide(mounted, coBefore.pageId);
    const afterSnap = path.join(snapDir, `${coBefore.pageId}_after.png`);
    const afterRenderTier = await renderMountedSingleSlidePng(mounted, coBefore.pageId, coAfter.slideXml, afterSnap, snapDir);
    const effectiveQaDir = qaDir ? path.resolve(qaDir) : path.join(path.resolve(workDir), 'qa');
    mkdirSync(effectiveQaDir, { recursive: true });
    const comparePngPath = path.join(effectiveQaDir, `compare_${coBefore.pageId}.png`);
    const sheet = buildCompareSheetPng({
      refPngPath: beforeSnap,
      renderedPngPath: afterSnap,
      outPath: comparePngPath,
    });
    const pdfPath = comparePdfOut
      ? path.resolve(comparePdfOut)
      : path.join(effectiveQaDir, `compare_${coBefore.pageId}.pdf`);
    mkdirSync(path.dirname(pdfPath), { recursive: true });
    buildComparePdf([{ refPng: beforeSnap, renderedPng: afterSnap }], pdfPath);
    compareArtifacts = {
      beforePngPath: beforeSnap,
      afterPngPath: afterSnap,
      afterRenderTier,
      comparePngPath: sheet.outPath,
      comparePdfPath: pdfPath,
      renderSha256: sha256Hex(sheet.bytes),
    };
  }

  return {
    ok: true,
    outPath: targetOut,
    slideCount: packed.slideCount,
    ...applied,
    ...(packed.sanitization ? { sanitizeReport: packed.sanitization } : {}),
    ...(droppedHidden.length ? { droppedHiddenSlides: droppedHidden } : {}),
    ...(forbiddenMatches.length ? { forbiddenTermLeaks: forbiddenMatches } : {}),
    ...(compareArtifacts ? { compare: compareArtifacts } : {}),
  };
}

export async function runInsertMountedSlide({ workDir, slideJsonPath, atIndex = null, afterPageId, sectionName, contractPath, outPptx }) {
  const { statePath, state, mounted } = await hydrateMountedFromState(workDir);
  const slideSpec = JSON.parse(readFileSync(slideJsonPath, 'utf8'));
  const rawContract = contractPath && existsSync(contractPath)
    ? JSON.parse(readFileSync(contractPath, 'utf8'))
    : { schemaVersion: '2.3', canvas: { widthPx: mounted.canvas.proportionalWidthPx, heightPx: 720 } };
  const contract = {
    schemaVersion: '2.3',
    ...rawContract,
    canvas: rawContract.canvas || { widthPx: mounted.canvas.proportionalWidthPx, heightPx: 720 },
    fonts: rawContract.fonts || { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
    safeArea: rawContract.safeArea || { top: 44, right: 48, bottom: 36, left: 48 },
  };
  const fontRegistry = loadSystemFontRegistry(contract);
  const mediaAssets = collectSlideMediaAssets(slideSpec, path.dirname(path.resolve(slideJsonPath)));
  const resolvedDeck = resolveDeckToSceneGraph({ contract, slides: [{ ...slideSpec, schemaVersion: '2.3' }], fontRegistry, mediaAssets });

  const ins = await insertSlideIntoMountedPackage(mounted, {
    atIndex,
    afterPageId,
    resolvedSlide: resolvedDeck.slides[0],
    mediaAssets,
    sectionName,
  });
  const packed = await packMountedPackage(mounted, { runGc: false });
  const targetOut = outPptx ? path.resolve(outPptx) : state.workingPptx;
  mkdirSync(path.dirname(targetOut), { recursive: true });
  writeFileSync(targetOut, packed.pptxBytes);
  if (targetOut !== state.workingPptx) {
    writeFileSync(state.workingPptx, packed.pptxBytes);
  }
  state.slideOrder = mounted.slideOrder;
  state.pageNumberAudit = mounted.pageNumberAudit;
  state.hiddenSlides = computeHiddenSlideIndices(mounted);
  writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  return { ok: true, outPath: targetOut, ...ins, slideCount: packed.slideCount };
}

export async function runRemoveMountedSlide({ workDir, page, outPptx }) {
  const { statePath, state, mounted } = await hydrateMountedFromState(workDir);
  const rem = removeSlideFromMountedPackage(mounted, page);
  const packed = await packMountedPackage(mounted, { runGc: true });
  const targetOut = outPptx ? path.resolve(outPptx) : state.workingPptx;
  mkdirSync(path.dirname(targetOut), { recursive: true });
  writeFileSync(targetOut, packed.pptxBytes);
  if (targetOut !== state.workingPptx) {
    writeFileSync(state.workingPptx, packed.pptxBytes);
  }
  state.slideOrder = mounted.slideOrder;
  state.pageNumberAudit = mounted.pageNumberAudit;
  state.hiddenSlides = computeHiddenSlideIndices(mounted);
  writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  return { ok: true, outPath: targetOut, ...rem, gcRemoved: packed.gcRemoved };
}

export async function runMoveMountedSlide({ workDir, page, toIndex, outPptx }) {
  const { statePath, state, mounted } = await hydrateMountedFromState(workDir);
  const mv = moveSlideInMountedPackage(mounted, page, Number(toIndex));
  const packed = await packMountedPackage(mounted, { runGc: false });
  const targetOut = outPptx ? path.resolve(outPptx) : state.workingPptx;
  mkdirSync(path.dirname(targetOut), { recursive: true });
  writeFileSync(targetOut, packed.pptxBytes);
  if (targetOut !== state.workingPptx) {
    writeFileSync(state.workingPptx, packed.pptxBytes);
  }
  state.slideOrder = mounted.slideOrder;
  state.pageNumberAudit = mounted.pageNumberAudit;
  state.hiddenSlides = computeHiddenSlideIndices(mounted);
  writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  return { ok: true, outPath: targetOut, ...mv };
}

/**
 * Thin CLI adapter for `mount | checkout | apply | insert | remove | move`
 * so `cli/deck.mjs` stays strictly < 150 lines (G04).
 */
export async function runMountedCli(cmd, flags) {
  const workDir = String(flags.work || (cmd === 'mount' ? flags.out : '') || 'YuanMouPPT/mounted');
  if (cmd === 'mount') {
    const inPptx = String(flags.in || flags.pptx || '');
    if (!inPptx) throw new Error('mount requires --in <source.pptx> --work <dir>');
    return runMountPptx({ inPptx, workDir });
  }
  if (cmd === 'checkout') {
    return runCheckoutPptx({ workDir, page: flags.page ? String(flags.page) : '1', outPath: flags.out ? String(flags.out) : undefined });
  }
  if (cmd === 'apply') {
    const patchPath = String(flags.patch || flags.in || '');
    if (!patchPath) throw new Error('apply requires --work <dir> --page <pageId-or-1based> --patch <patch.json>');
    const deckFlagPath = flags.deck ? String(flags.deck) : (existsSync(path.join(path.resolve(workDir), '..', 'deck.json')) ? path.join(path.resolve(workDir), '..', 'deck.json') : null);
    let deckCfg = null;
    if (deckFlagPath && existsSync(deckFlagPath)) { try { deckCfg = JSON.parse(readFileSync(deckFlagPath, 'utf8')); } catch { /* ignore */ } }
    const cliForbidden = flags['forbidden-terms'] ? String(flags['forbidden-terms']).split(',').map((s) => s.trim()).filter(Boolean) : [];
    return runApplyMountedSlide({
      workDir,
      page: String(flags.page || '1'),
      patchPath,
      outPptx: flags.out ? String(flags.out) : undefined,
      compare: Boolean(flags.compare),
      qaDir: flags['qa-dir'] ? String(flags['qa-dir']) : null,
      comparePdfOut: flags['compare-pdf'] ? String(flags['compare-pdf']) : null,
      sanitize: Boolean(flags.sanitize),
      dropHidden: Boolean(flags['drop-hidden']),
      stripNotes: Boolean(flags['strip-notes']),
      brandLabel: flags['brand-label'] ? String(flags['brand-label']) : String(deckCfg?.brandLabel || ''),
      forbiddenTerms: [...new Set([...(Array.isArray(deckCfg?.forbiddenTerms) ? deckCfg.forbiddenTerms : []), ...cliForbidden])],
      strictFinal: Boolean(flags['strict-final']),
    });
  }
  if (cmd === 'insert') {
    const slideJsonPath = String(flags.slide || flags.in || '');
    if (!slideJsonPath) throw new Error('insert requires --work <dir> --slide <slide.json>');
    return runInsertMountedSlide({
      workDir,
      slideJsonPath,
      atIndex: flags.at !== undefined ? Number(flags.at) : undefined,
      afterPageId: flags.after ? String(flags.after) : undefined,
      sectionName: flags.section ? String(flags.section) : undefined,
      contractPath: flags.contract ? String(flags.contract) : undefined,
      outPptx: flags.out ? String(flags.out) : undefined,
    });
  }
  if (cmd === 'remove') {
    if (!flags.page) throw new Error('remove requires --work <dir> --page <pageId-or-1based>');
    return runRemoveMountedSlide({ workDir, page: String(flags.page), outPptx: flags.out ? String(flags.out) : undefined });
  }
  const toIndex = flags.to ?? flags['to-index'];
  if (!flags.page || toIndex === undefined) throw new Error('move requires --work <dir> --page <pageId-or-1based> --to <1basedIndex>');
  return runMoveMountedSlide({ workDir, page: String(flags.page), toIndex, outPptx: flags.out ? String(flags.out) : undefined });
}
