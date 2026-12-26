/**
 * Existing `.pptx` Frozen Mount / Checkout / Apply / Insert-Capsule / Remove / Move / Mounted-Pack (ADR-055).
 * Strictly isolated: zero imports from m0-intake, m1-strategy, m2-provider, m5-qa, or node:sqlite.
 */

import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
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
  extractMountedSkin,
  applyMountedDeckPatchAst,
  insertCapsuleIntoMountedPackage,
  runV21HealthChecks,
  sha256Hex,
} from '../../../pptx-core/index.mjs';
import { loadSystemFontRegistry, verifyHostFontRenderability } from '../font/system-fonts.mjs';
import { checkEnvironment, exportPptxToCleanPdf, renderPptxToPngsTier1 } from '../render/pipeline.mjs';
import { buildComparePdf, buildCompareSheetPng, buildQaOverviewSheets } from '../vision/compare.mjs';
import { collectSlideMediaAssets, resolveBlobBytes } from '../shared/blobs.mjs';
import { renderSlideXmlToSchematicPng } from '../shared/schematic-render.mjs';
import { validateDraftOutputPath } from '../shared/copy-receipt.mjs';

export { applyCheckedOutSlidePatch };

const LOCK_STALE_MS = 60_000;

async function withMountLock(workDir, fn) {
  const absWork = path.resolve(workDir);
  mkdirSync(absWork, { recursive: true });
  const lockFile = path.join(absWork, '.mount.lock');
  let fd = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fd = openSync(lockFile, 'wx');
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), 'utf8');
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        const st = statSync(lockFile);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          unlinkSync(lockFile);
          continue;
        }
      } catch { /* raced unlink */ continue; }
      throw new Error(`MOUNT_LOCK_BUSY: another process is writing ${absWork} (${lockFile}). Serialize mounted commits through Nelson.`);
    }
  }
  try {
    return await fn();
  } finally {
    try { if (fd !== null) closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(lockFile); } catch { /* ignore */ }
  }
}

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
    if (/<p:sld\b[^>]*\bshow\s*=\s*"0"/i.test(xml)) hidden.push(i + 1);
  }
  return hidden;
}

function extractFontsToVerify(patch) {
  const out = new Set();
  if (typeof patch?.fontSwap === 'string' && patch.fontSwap.trim()) out.add(patch.fontSwap.trim());
  else if (patch?.fontSwap && typeof patch.fontSwap === 'object') {
    for (const k of ['all', 'fontFamily', 'ea', 'latin', 'cs']) {
      if (typeof patch.fontSwap[k] === 'string' && patch.fontSwap[k].trim()) out.add(patch.fontSwap[k].trim());
    }
  }
  for (const tp of patch?.textPatches || []) {
    for (const p of tp?.paragraphs || []) {
      for (const r of p?.runs || []) {
        if (typeof r?.fontFamily === 'string' && r.fontFamily.trim()) out.add(r.fontFamily.trim());
      }
    }
  }
  return [...out];
}

function writeMountedDeckOutlineMarkdown(mounted, outPath, sourcePptx) {
  const slideMetaByPart = new Map((mounted.meta?.slides || []).map((s) => [s.partPath, s]));
  const lines = [
    `# Mounted Deck Full-Text & Visual Inventory (${mounted.slideOrder.length} slides)`,
    '',
    `> Source: \`${path.basename(sourcePptx)}\` · Canvas: ${mounted.canvas?.proportionalWidthPx ?? 1280}×720 · Read this full outline + \`snapshots/before_overview_sheet_*.png\` before editing ANY slide so narrative, timestamps, figures & photos stay 100% coherent across the whole deck.`,
    '',
  ];
  for (const entry of mounted.slideOrder || []) {
    const meta = slideMetaByPart.get(entry.slidePart) || { textAnchors: [], tableAnchors: [], imageAnchors: [], comments: [], hidden: false };
    const texts = (meta.textAnchors || []).map((t) => String(t.text || '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const title = texts[0] ? texts[0].slice(0, 70) : '(Untitled / Visual Slide)';
    lines.push(`## ${entry.pageId} (Slide ${String(entry.slideIndex).padStart(2, '0')})${meta.hidden ? ' [HIDDEN]' : ''} — ${title}`);
    for (const t of texts.slice(1, 7)) lines.push(`- ${t.length > 140 ? `${t.slice(0, 140)}…` : t}`);
    for (const tbl of meta.tableAnchors || []) {
      const hdr = Array.isArray(tbl.cells?.[0]) ? tbl.cells[0].join(' | ') : '';
      lines.push(`- [Table #${tbl.id} ${tbl.rowCount}×${tbl.colCount}] ${hdr}`);
      for (const row of (tbl.cells || []).slice(1, 4)) lines.push(`  - ${row.join(' | ')}`);
    }
    if ((meta.imageAnchors || []).length > 0) {
      const imgDesc = meta.imageAnchors.map((im) => `#${im.id}${im.rect ? `(${im.rect.w}×${im.rect.h}@${im.rect.x},${im.rect.y})` : ''}`).join(', ');
      lines.push(`- [Images (${meta.imageAnchors.length})] ${imgDesc}`);
    }
    for (const cm of meta.comments || []) lines.push(`- [Comment · ${cm.author}] ${cm.text}`);
    lines.push('');
  }
  writeFileSync(outPath, lines.join('\n'), 'utf8');
  return outPath;
}

export async function runMountPptx({ inPptx, workDir, renderOverview = true }) {
  const absIn = path.resolve(inPptx);
  const absWork = path.resolve(workDir);
  return withMountLock(absWork, async () => {
    const frozenCopy = path.join(absWork, 'mounted.pptx');
    copyFileSync(absIn, frozenCopy);

    const raw = readFileSync(frozenCopy);
    const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const sourceSha256 = sha256Hex(bytes);
    const mounted = await mountPptxToCapsules(bytes);

    // ADR-055 / ADR-056: Extract visual skin (`skin_deck.json`) + full-deck outline (`deck_outline.md`)
    const skinInfo = extractMountedSkin(mounted);
    let sharedBackdropPath = null;
    if (skinInfo.sharedBackdrop?.bytes) {
      sharedBackdropPath = path.join(absWork, `skin_backdrop${skinInfo.sharedBackdrop.ext || '.png'}`);
      writeFileSync(sharedBackdropPath, skinInfo.sharedBackdrop.bytes);
      skinInfo.skinDeck.mountedSkin.sharedBackdropPath = sharedBackdropPath;
    }
    const skinDeckPath = path.join(absWork, 'skin_deck.json');
    writeFileSync(skinDeckPath, JSON.stringify(skinInfo.skinDeck, null, 2), 'utf8');
    const deckOutlinePath = writeMountedDeckOutlineMarkdown(mounted, path.join(absWork, 'deck_outline.md'), absIn);

    // ADR-056: Single-pass whole-deck render -> `snapshots/<pageId>_before.png` + 4-slides/sheet `before_overview_sheet_*.png`
    let beforeOverviewSheets = [];
    let beforeRenderTier = 'skipped';
    if (renderOverview && mounted.slideOrder.length > 0) {
      const snapDir = path.join(absWork, 'snapshots');
      const tmpRenderDir = path.join(snapDir, '.mount_render_tmp');
      mkdirSync(snapDir, { recursive: true });
      const slidePngPaths = new Array(mounted.slideOrder.length);
      beforeRenderTier = 'tier2-schematic-png';
      try {
        const env = checkEnvironment();
        if (env.renderTier === 'tier1-libreoffice') {
          const res = renderPptxToPngsTier1(frozenCopy, tmpRenderDir, { expectedSlideCount: mounted.slideOrder.length });
          if (res.pngPaths?.length === mounted.slideOrder.length) {
            for (let i = 0; i < res.pngPaths.length; i++) slidePngPaths[i] = res.pngPaths[i];
            beforeRenderTier = 'tier1-libreoffice';
          }
        }
      } catch { /* fallback to schematic PNGs below */ }
      const overviewInputs = [];
      for (let i = 0; i < mounted.slideOrder.length; i++) {
        const entry = mounted.slideOrder[i];
        const dstPng = path.join(snapDir, `${entry.pageId}_before.png`);
        if (slidePngPaths[i] && existsSync(slidePngPaths[i])) {
          copyFileSync(slidePngPaths[i], dstPng);
        } else {
          const xmlBytes = mounted.files.get(entry.slidePart);
          const xmlStr = xmlBytes ? new TextDecoder().decode(xmlBytes) : '';
          writeFileSync(dstPng, renderSlideXmlToSchematicPng(xmlStr, mounted.canvas?.proportionalWidthPx ?? 1280, 720));
        }
        overviewInputs.push({ pageId: entry.pageId, slideIndex: i + 1, renderedPngPath: dstPng, refPngPath: null });
      }
      try { rmSync(tmpRenderDir, { recursive: true, force: true }); } catch { /* ignore */ }
      beforeOverviewSheets = buildQaOverviewSheets({
        compareSheets: overviewInputs,
        outDir: snapDir,
        filePrefix: 'before_overview_sheet',
      });
    }

    const state = {
      schemaVersion: '2.3',
      sourcePptx: absIn,
      sourceSha256,
      workingPptx: frozenCopy,
      skinDeckPath,
      deckOutlinePath,
      sharedBackdropPath,
      transparentOverMaster: skinInfo.transparentOverMaster,
      beforeRenderTier,
      beforeOverviewSheets,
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
  });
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

export async function runCheckoutPptx({ workDir, page, outPath, forceRender = false, noRender = false }) {
  const { state, mounted } = await hydrateMountedFromState(workDir);
  const co = checkoutMountedSlide(mounted, page);

  const snapDir = path.join(path.resolve(workDir), 'snapshots');
  mkdirSync(snapDir, { recursive: true });
  const beforeSnapshotPath = path.join(snapDir, `${co.pageId}_before.png`);
  let renderTier = state.beforeRenderTier || 'reused';
  let reusedBeforeSnapshot = false;
  if (!noRender && (forceRender || !existsSync(beforeSnapshotPath))) {
    renderTier = await renderMountedSingleSlidePng(mounted, co.pageId, co.slideXml, beforeSnapshotPath, snapDir);
  } else if (existsSync(beforeSnapshotPath)) {
    reusedBeforeSnapshot = true;
  } else {
    renderTier = 'skipped';
  }

  if (outPath) {
    mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    writeFileSync(outPath, JSON.stringify({ ...co, beforeSnapshotPath: existsSync(beforeSnapshotPath) ? beforeSnapshotPath : null, renderTier, reusedBeforeSnapshot }, null, 2), 'utf8');
  }
  return { ok: true, ...co, beforeSnapshotPath: existsSync(beforeSnapshotPath) ? beforeSnapshotPath : null, renderTier, reusedBeforeSnapshot };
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
  allowRiskyFont = false,
  _fontVerifyFn = verifyHostFontRenderability,
}) {
  return withMountLock(workDir, async () => {
    const { statePath, state, mounted } = await hydrateMountedFromState(workDir);
    const patch = JSON.parse(readFileSync(patchPath, 'utf8'));

    // ADR-055: Pre-flight font renderability verification before mutating XML
    const requestedFonts = extractFontsToVerify(patch);
    const fontWarnings = [];
    for (const fam of requestedFonts) {
      const check = _fontVerifyFn(fam, { allowRiskyFont });
      if (!check.ok) {
        return {
          ok: false,
          stage: 'font-verify-gate',
          errorCode: check.code || 'FONT_VERIFICATION_FAILED',
          fontFamily: fam,
          resolvedFiles: check.resolvedFiles || [],
          recommendedSafeFonts: check.recommendedSafeFonts || [],
          error: check.error,
        };
      }
      if (check.warning) fontWarnings.push({ fontFamily: fam, warning: check.warning });
    }

    const isDeckWide = String(page || '').trim().toLowerCase() === 'all';
    if (isDeckWide) {
      const deckReport = applyMountedDeckPatchAst(mounted, patch);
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
      if (targetOut !== state.workingPptx) writeFileSync(state.workingPptx, packed.pptxBytes);
      state.slideOrder = mounted.slideOrder;
      state.pageNumberAudit = mounted.pageNumberAudit;
      state.hiddenSlides = computeHiddenSlideIndices(mounted);
      writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
      return {
        ok: true,
        scope: 'all',
        outPath: targetOut,
        slideCount: packed.slideCount,
        ...deckReport,
        pageNumberAudit: mounted.pageNumberAudit,
        ...(fontWarnings.length ? { fontWarnings } : {}),
      };
    }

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
    if (patch.fontSwap || (Array.isArray(patch.textReplacements) && patch.textReplacements.length > 0)) {
      const extra = applyMountedDeckPatchAst(mounted, {
        fontSwap: patch.fontSwap,
        textReplacements: patch.textReplacements,
        includePageIds: [coBefore.pageId],
        updateTheme: false,
      });
      applied.fontRunsUpdated = extra.fontRunsUpdated;
      applied.textReplacementsApplied = extra.textReplacementsApplied;
    }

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
    if (targetOut !== state.workingPptx) writeFileSync(state.workingPptx, packed.pptxBytes);
    const droppedHidden = packed.sanitization?.hiddenSlidesDropped || [];
    const forbiddenMatches = packed.forbiddenScan?.matches || [];
    state.slideOrder = mounted.slideOrder;
    state.pageNumberAudit = mounted.pageNumberAudit;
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
      const sheet = buildCompareSheetPng({ refPngPath: beforeSnap, renderedPngPath: afterSnap, outPath: comparePngPath });
      const pdfPath = comparePdfOut ? path.resolve(comparePdfOut) : path.join(effectiveQaDir, `compare_${coBefore.pageId}.pdf`);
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
      ...(fontWarnings.length ? { fontWarnings } : {}),
      ...(packed.sanitization ? { sanitizeReport: packed.sanitization } : {}),
      ...(droppedHidden.length ? { droppedHiddenSlides: droppedHidden } : {}),
      ...(forbiddenMatches.length ? { forbiddenTermLeaks: forbiddenMatches } : {}),
      ...(compareArtifacts ? { compare: compareArtifacts } : {}),
    };
  });
}

export async function runInsertMountedSlide({
  workDir,
  slideJsonPath = null,
  capsulePath = null,
  replacePageId = null,
  atIndex = null,
  afterPageId = null,
  sectionName = null,
  contractPath = null,
  outPptx = null,
  allowRaw = true,
}) {
  return withMountLock(workDir, async () => {
    const { statePath, state, mounted } = await hydrateMountedFromState(workDir);

    if (capsulePath) {
      const absCap = path.resolve(capsulePath);
      const capDir = path.dirname(absCap);
      const rawCap = JSON.parse(readFileSync(absCap, 'utf8'));
      if (rawCap.lockVerified !== true || rawCap.health?.ok !== true) {
        return {
          ok: false,
          stage: 'capsule-insert-gate',
          errorCode: 'UNVERIFIED_CAPSULE_INSERT',
          capsulePath: absCap,
          lockVerified: Boolean(rawCap.lockVerified),
          healthOk: Boolean(rawCap.health?.ok),
          error: 'UNVERIFIED_CAPSULE_INSERT: --capsule requires a lock-verified, health-clean capsule (lockVerified === true && health.ok === true). Run M2 selection -> M3 lock-layout -> M4 data.json -> build-slide --require-lock first.',
        };
      }
      const absWork = path.resolve(workDir);
      const extraDirs = [absWork, path.dirname(absWork), rawCap.layoutPath ? path.dirname(path.resolve(rawCap.layoutPath)) : null];
      const hydratedCapsule = {
        ...rawCap,
        media: (rawCap.media || []).map((m) => ({ ...m, bytes: resolveBlobBytes(capDir, m, 'base64', extraDirs) })),
        charts: (rawCap.charts || []).map((ch) => ({ ...ch, xlsxBytes: resolveBlobBytes(capDir, ch, 'xlsxBase64', extraDirs) })),
      };
      const ins = await insertCapsuleIntoMountedPackage(mounted, {
        capsule: hydratedCapsule,
        replacePageId,
        atIndex,
        afterPageId,
        sectionName,
      });
      const packed = await packMountedPackage(mounted, { runGc: Boolean(replacePageId || mounted.needsGc) });
      const targetOut = outPptx ? path.resolve(outPptx) : state.workingPptx;
      mkdirSync(path.dirname(targetOut), { recursive: true });
      writeFileSync(targetOut, packed.pptxBytes);
      if (targetOut !== state.workingPptx) writeFileSync(state.workingPptx, packed.pptxBytes);
      state.slideOrder = mounted.slideOrder;
      state.pageNumberAudit = mounted.pageNumberAudit;
      state.hiddenSlides = computeHiddenSlideIndices(mounted);
      writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
      return { ok: true, mode: replacePageId ? 'capsule-replace' : 'capsule-insert', outPath: targetOut, ...ins, slideCount: packed.slideCount, gcRemoved: packed.gcRemoved || [] };
    }

    if (!allowRaw) {
      return {
        ok: false,
        stage: 'raw-insert-gate',
        errorCode: 'RAW_SLIDE_INSERT_BLOCKED',
        error: 'RAW_SLIDE_INSERT_BLOCKED: raw `--slide <slide.json>` bypasses layout lock and template selection. Redo slides via M2 selection -> M3 lock-layout -> M4 data.json -> build-slide --require-lock -> `insert --capsule <capsule.json> [--replace <pageId>]` (pass --allow-raw ONLY in low-level tests).',
      };
    }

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
    const health = await runV21HealthChecks({ resolvedDeck, dirtySlideIndices: [resolvedDeck.slides[0].slideIndex] });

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
    if (targetOut !== state.workingPptx) writeFileSync(state.workingPptx, packed.pptxBytes);
    state.slideOrder = mounted.slideOrder;
    state.pageNumberAudit = mounted.pageNumberAudit;
    state.hiddenSlides = computeHiddenSlideIndices(mounted);
    writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
    return { ok: true, outPath: targetOut, ...ins, slideCount: packed.slideCount, health };
  });
}

export async function runRemoveMountedSlide({ workDir, page, outPptx }) {
  return withMountLock(workDir, async () => {
    const { statePath, state, mounted } = await hydrateMountedFromState(workDir);
    const rem = removeSlideFromMountedPackage(mounted, page);
    const packed = await packMountedPackage(mounted, { runGc: true });
    const targetOut = outPptx ? path.resolve(outPptx) : state.workingPptx;
    mkdirSync(path.dirname(targetOut), { recursive: true });
    writeFileSync(targetOut, packed.pptxBytes);
    if (targetOut !== state.workingPptx) writeFileSync(state.workingPptx, packed.pptxBytes);
    state.slideOrder = mounted.slideOrder;
    state.pageNumberAudit = mounted.pageNumberAudit;
    state.hiddenSlides = computeHiddenSlideIndices(mounted);
    writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
    return { ok: true, outPath: targetOut, ...rem, gcRemoved: packed.gcRemoved };
  });
}

export async function runMoveMountedSlide({ workDir, page, toIndex, outPptx }) {
  return withMountLock(workDir, async () => {
    const { statePath, state, mounted } = await hydrateMountedFromState(workDir);
    const mv = moveSlideInMountedPackage(mounted, page, Number(toIndex));
    const packed = await packMountedPackage(mounted, { runGc: false });
    const targetOut = outPptx ? path.resolve(outPptx) : state.workingPptx;
    mkdirSync(path.dirname(targetOut), { recursive: true });
    writeFileSync(targetOut, packed.pptxBytes);
    if (targetOut !== state.workingPptx) writeFileSync(state.workingPptx, packed.pptxBytes);
    state.slideOrder = mounted.slideOrder;
    state.pageNumberAudit = mounted.pageNumberAudit;
    state.hiddenSlides = computeHiddenSlideIndices(mounted);
    writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
    return { ok: true, outPath: targetOut, ...mv };
  });
}

/**
 * ADR-055: Route-B M5 blind-audit preparation & strict-final release for mounted `.pptx`.
 * Renders the full mounted `.pptx` once via Tier-1 LibreOffice (auto FONTCONFIG_FILE),
 * emits 4-slides/sheet `qa_overview_sheet_NN.png` + deterministic `renderSha256`,
 * verifies cold-start `FIDELITY.md` on `--strict-final`, and writes `<out>.receipt.json`.
 */
export async function runPackMountedPptx({
  workDir,
  outPptx = 'output/final.pptx',
  prepareAudit = false,
  strictFinal = false,
  allowDraft = false,
  pdfOut = null,
  cleanPdfOut = null,
  qaDir = null,
  fidelityPath = null,
  parseFidelityReportFn = null,
  evaluateBlindEvalTriggerFn = null,
  blindAuditHostUnsupported = false,
  sanitize = false,
  dropHidden = false,
  stripNotes = false,
  brandLabel = '',
  forbiddenTerms = [],
}) {
  // ADR-060: Fail-fast guard preventing `--clean-pdf` from silently overwriting `--pdf`
  if (pdfOut && cleanPdfOut && path.resolve(pdfOut) === path.resolve(cleanPdfOut)) {
    return {
      ok: false,
      stage: 'pdf-output-path-gate',
      errorCode: 'PDF_OUTPUT_PATH_COLLISION',
      pdfPath: path.resolve(pdfOut),
      cleanPdfPath: path.resolve(cleanPdfOut),
      error: `--pdf (side-by-side comparison PDF) and --clean-pdf (clean 16:9 presentation PDF) must not target the same path: "${path.resolve(pdfOut)}". Use distinct names (e.g. <Project>_Compare.pdf vs <Project>_Deck.pdf).`,
    };
  }
  return withMountLock(workDir, async () => {
    const absWork = path.resolve(workDir);
    const { state, mounted } = await hydrateMountedFromState(absWork);
    const dirtyPages = (mounted.slideOrder || []).filter((s) => s.dirty).map((s) => s.pageId);
    const defaultStrictTriggered = !prepareAudit && dirtyPages.length >= 3;
    const effectiveStrictFinal = Boolean(strictFinal || (defaultStrictTriggered && !allowDraft));
    if (!prepareAudit && !strictFinal && allowDraft && defaultStrictTriggered) {
      const draftCheck = validateDraftOutputPath({ outPptx, baseDir: absWork });
      if (!draftCheck.ok) {
        return {
          ok: false,
          stage: 'draft-output-path-gate',
          errorCode: 'DRAFT_OUT_PATH_FORBIDDEN',
          outPath: draftCheck.absOut,
          error: draftCheck.error,
        };
      }
    }
    const packed = await packMountedPackage(mounted, {
      runGc: Boolean(dropHidden || mounted.needsGc),
      sanitize: Boolean(sanitize),
      dropHidden: Boolean(dropHidden),
      stripNotes: Boolean(stripNotes),
      brandLabel: brandLabel || 'Yuanmou PPT',
      forbiddenTerms,
      strictFinal: effectiveStrictFinal,
    });
    const absOut = path.resolve(outPptx);
    const effectiveQaDir = qaDir ? path.resolve(qaDir) : path.join(absWork, 'qa');
    mkdirSync(effectiveQaDir, { recursive: true });
    const renderDir = path.join(effectiveQaDir, 'rendered_slides');
    const auditCachePath = path.join(absWork, 'mounted_audit_cache.json');

    const workingBytes = readFileSync(state.workingPptx);
    const workingSha = sha256Hex(new Uint8Array(workingBytes.buffer, workingBytes.byteOffset, workingBytes.byteLength));

    let compareSheets = null;
    let qaOverviewSheets = null;
    let renderSha256 = null;
    let pdfPath = null;
    let renderTier = 'tier2-schematic-png';

    if (!prepareAudit && existsSync(auditCachePath)) {
      try {
        const cached = JSON.parse(readFileSync(auditCachePath, 'utf8'));
        if (cached?.workingSha === workingSha && cached?.renderSha256 && Array.isArray(cached.compareSheets)) {
          compareSheets = cached.compareSheets;
          qaOverviewSheets = cached.qaOverviewSheets || [];
          renderSha256 = cached.renderSha256;
          pdfPath = cached.pdfPath || null;
          renderTier = cached.renderTier || renderTier;
        }
      } catch { /* rebuild cache */ }
    }

    if (!renderSha256) {
      mkdirSync(renderDir, { recursive: true });
      const slidePngPaths = new Array(mounted.slideOrder.length);
      try {
        const env = checkEnvironment();
        if (env.renderTier === 'tier1-libreoffice') {
          const res = renderPptxToPngsTier1(state.workingPptx, renderDir, { expectedSlideCount: mounted.slideOrder.length });
          if (res.pngPaths?.length === mounted.slideOrder.length) {
            for (let i = 0; i < res.pngPaths.length; i++) slidePngPaths[i] = res.pngPaths[i];
            renderTier = 'tier1-libreoffice';
          }
        }
      } catch { /* fallback per slide below */ }

      compareSheets = [];
      const pdfPages = [];
      for (let i = 0; i < mounted.slideOrder.length; i++) {
        const entry = mounted.slideOrder[i];
        let pngPath = slidePngPaths[i];
        if (!pngPath || !existsSync(pngPath)) {
          pngPath = path.join(renderDir, `slide-${String(i + 1).padStart(2, '0')}.png`);
          const xmlBytes = mounted.files.get(entry.slidePart);
          const xmlStr = xmlBytes ? new TextDecoder().decode(xmlBytes) : '';
          writeFileSync(pngPath, renderSlideXmlToSchematicPng(xmlStr, mounted.canvas?.proportionalWidthPx ?? 1280, 720));
        }
        const beforeSnap = path.join(absWork, 'snapshots', `${entry.pageId}_before.png`);
        const refPngPath = existsSync(beforeSnap) ? beforeSnap : null;
        const sheet = buildCompareSheetPng({ refPngPath, renderedPngPath: pngPath, outPath: path.join(effectiveQaDir, `compare_sheet_${entry.pageId}.png`) });
        compareSheets.push({ pageId: entry.pageId, slideIndex: i + 1, dirty: Boolean(entry.dirty), path: sheet.outPath, renderedPngPath: pngPath, refPngPath, tier: renderTier, sha256: sha256Hex(sheet.bytes) });
        pdfPages.push({ renderedPng: pngPath, refPng: refPngPath || undefined });
      }
      qaOverviewSheets = buildQaOverviewSheets({ compareSheets, outDir: effectiveQaDir });
      const effectivePdf = pdfOut ? path.resolve(pdfOut) : path.join(effectiveQaDir, 'mounted_compare.pdf');
      mkdirSync(path.dirname(effectivePdf), { recursive: true });
      buildComparePdf(pdfPages, effectivePdf);
      pdfPath = effectivePdf;
      renderSha256 = sha256Hex(compareSheets.map((s) => `${s.pageId}:${s.sha256}`).join('|'));
      writeFileSync(auditCachePath, JSON.stringify({ workingSha, renderSha256, renderTier, pdfPath, compareSheets, qaOverviewSheets }, null, 2), 'utf8');
    }

    const needAudit = dirtyPages.length >= 3 || (typeof evaluateBlindEvalTriggerFn === 'function'
      ? evaluateBlindEvalTriggerFn({ slideCount: dirtyPages.length || mounted.slideOrder.length, isReplica: false, isPathALocalEdit: dirtyPages.length < 3 }).trigger
      : dirtyPages.length >= 3);

    if (prepareAudit) {
      return {
        ok: true,
        stage: 'audit-prepared',
        mode: 'mounted',
        outPath: absOut,
        slideCount: packed.slideCount,
        dirtyPages,
        renderTier,
        pdfPath,
        renderSha256,
        compareSheets,
        qaOverviewSheets,
        pageNumberAudit: mounted.pageNumberAudit,
        blindEval: { trigger: needAudit, reason: needAudit ? `${dirtyPages.length} revised slide(s) require cold-start M5 FIDELITY.md` : 'small local edit (<3 slides)' },
      };
    }

    let fidelityAudit = null;
    const requireFidelity = Boolean(fidelityPath || (effectiveStrictFinal && needAudit));
    if (requireFidelity) {
      if (effectiveStrictFinal && needAudit && blindAuditHostUnsupported && !fidelityPath) {
        fidelityAudit = { required: true, status: 'host-unsupported-waiver', expectedRenderSha256: renderSha256, passed: true };
      } else {
        const effFid = fidelityPath ? path.resolve(fidelityPath) : path.join(path.dirname(absWork), 'FIDELITY.md');
        if (!existsSync(effFid)) {
          return {
            ok: false,
            stage: 'fidelity-gate',
            renderSha256,
            qaOverviewSheets,
            error: `Mounted revision blind audit required. Supply --fidelity <FIDELITY.md> containing "Render-SHA256: ${renderSha256}" or pass --blind-audit-host-unsupported.`,
          };
        }
        const md = readFileSync(effFid, 'utf8');
        const parsed = typeof parseFidelityReportFn === 'function'
          ? parseFidelityReportFn(md, { expectedRenderSha256: renderSha256 })
          : { passed: md.includes(renderSha256), reasons: md.includes(renderSha256) ? [] : ['Render-SHA256 mismatch'] };
        if (!parsed.passed) {
          const parsedErrors = parsed.reasons || parsed.errors || [];
          return {
            ok: false,
            stage: 'fidelity-gate',
            renderSha256,
            fidelityPath: effFid,
            errors: parsedErrors,
            error: `Mounted revision FIDELITY.md failed verification: ${parsedErrors.join('; ')}`,
          };
        }
        fidelityAudit = { required: true, fidelityPath: effFid, expectedRenderSha256: renderSha256, passed: true, score: parsed.score ?? null };
      }
    }

    mkdirSync(path.dirname(absOut), { recursive: true });
    writeFileSync(absOut, packed.pptxBytes);

    let cleanPdfPath = null;
    let cleanPdfExport = null;
    if (cleanPdfOut) {
      cleanPdfExport = exportPptxToCleanPdf(absOut, cleanPdfOut, {
        renderedPngs: (compareSheets || []).map((s) => s?.renderedPngPath).filter(Boolean),
      });
      cleanPdfPath = cleanPdfExport.outPdfPath;
    }

    const outSha256 = sha256Hex(packed.pptxBytes);
    const receiptPath = `${absOut}.receipt.json`;
    writeFileSync(receiptPath, JSON.stringify({
      schemaVersion: '2.3',
      mode: 'mounted',
      outPath: absOut,
      sha256: outSha256,
      sourcePptx: state.sourcePptx,
      sourceSha256: state.sourceSha256 || null,
      slideCount: packed.slideCount,
      strictFinal: effectiveStrictFinal,
      ...(allowDraft ? { allowDraft: true } : {}),
      dirtyPages,
      renderSha256,
      pdfPath,
      ...(cleanPdfPath ? { cleanPdfPath, cleanPdfExport } : {}),
      fidelityAudit,
      writtenAt: new Date().toISOString(),
    }, null, 2), 'utf8');

    return {
      ok: true,
      mode: 'mounted',
      outPath: absOut,
      sha256: outSha256,
      receiptPath,
      slideCount: packed.slideCount,
      dirtyPages,
      pdfPath,
      ...(cleanPdfPath ? { cleanPdfPath, cleanPdfExport } : {}),
      renderSha256,
      qaOverviewSheets,
      fidelityAudit,
      pageNumberAudit: mounted.pageNumberAudit,
    };
  });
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
    return runMountPptx({ inPptx, workDir, renderOverview: !flags['no-render'] });
  }
  if (cmd === 'checkout') {
    return runCheckoutPptx({ workDir, page: flags.page ? String(flags.page) : '1', outPath: flags.out ? String(flags.out) : undefined, forceRender: Boolean(flags['force-render']), noRender: Boolean(flags['no-render']) });
  }
  if (cmd === 'apply') {
    const patchPath = String(flags.patch || flags.in || '');
    if (!patchPath) throw new Error('apply requires --work <dir> --page <pageId|all> --patch <patch.json>');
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
      allowRiskyFont: Boolean(flags['allow-risky-font']),
    });
  }
  if (cmd === 'insert') {
    const capsulePath = flags.capsule ? String(flags.capsule) : null;
    const slideJsonPath = flags.slide || flags.in ? String(flags.slide || flags.in) : null;
    if (!capsulePath && !slideJsonPath) {
      throw new Error('insert requires --work <dir> --capsule <capsule.json> [--replace <pageId> | --after <pageId> | --at <n>]');
    }
    return runInsertMountedSlide({
      workDir,
      capsulePath,
      slideJsonPath,
      replacePageId: flags.replace ? String(flags.replace) : null,
      atIndex: flags.at !== undefined ? Number(flags.at) : undefined,
      afterPageId: flags.after ? String(flags.after) : undefined,
      sectionName: flags.section ? String(flags.section) : undefined,
      contractPath: flags.contract ? String(flags.contract) : undefined,
      outPptx: flags.out ? String(flags.out) : undefined,
      allowRaw: Boolean(flags['allow-raw']),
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
