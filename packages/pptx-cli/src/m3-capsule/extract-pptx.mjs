// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * M3 CLI Adapter: Pure-JS Source `.pptx` 1:1 Slide Layout Extractor (`extract-pptx-layout`, ADR-037).
 * Strictly isolated: zero imports from m0-intake, m1-strategy, m2-provider, or static node:sqlite.
 */

import { existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, unlinkSync, closeSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { detectRepeatingGroups, extractPptxSlideToLayoutIr, liftStaticGroupToRepeat, sha256Hex } from '../../../pptx-core/index.mjs';
import { resolveDeckConfigPath } from '../shared/config-loader.mjs';
import { LEGIT_FALLBACK_REASONS } from '../shared/governance-rules.mjs';
import {
  applyContentMasterToForeignSlide,
  buildRawNodeManifest,
  extractContentMasterProfile,
} from '../shared/skeleton-integrity.mjs';

export function writeFailureExtractReport(absOutLayout, payload = {}) {
  if (!absOutLayout) return null;
  const slideDir = path.dirname(path.resolve(absOutLayout));
  mkdirSync(slideDir, { recursive: true });
  const reportPath = path.join(slideDir, 'extract_report.json');
  writeFileSync(reportPath, JSON.stringify({
    ok: false,
    reason: payload.reason || 'EXTRACT_FAILED',
    ...(payload.subReason ? { subReason: payload.subReason } : {}),
    ...(payload.ocrFallbackReason ? { ocrFallbackReason: payload.ocrFallbackReason } : {}),
    sourceFormat: payload.sourceFormat || null,
    pageId: payload.pageId || null,
    templateId: payload.templateId || null,
    message: payload.message || '',
    ...(payload.backdropPath ? { backdropPath: payload.backdropPath } : {}),
    recordedAt: new Date().toISOString(),
  }, null, 2), 'utf8');
  return reportPath;
}

/**
 * Fast ZIP End-of-Central-Directory signature (`0x50 0x4b 0x05 0x06`) integrity probe (ADR-042).
 * Prevents reusing truncated/corrupt cached `.pptx` files after network timeouts.
 */
export function hasValidZipEocd(filePath) {
  let fd = null;
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size < 22) return false;
    const tailLen = Math.min(st.size, 65557);
    const buf = Buffer.alloc(tailLen);
    fd = openSync(filePath, 'r');
    readSync(fd, buf, 0, tailLen, st.size - tailLen);
    for (let i = tailLen - 22; i >= 0; i--) {
      if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/**
 * Fast PDF integrity probe (ADR-060): requires `%PDF-` header within first 1024B
 * and `%%EOF` marker within last 2048B so truncated/HTML error pages are never cached.
 */
export function hasValidPdfIntegrity(filePath) {
  let fd = null;
  try {
    const st = statSync(filePath);
    if (!st.isFile() || st.size < 64) return false;
    fd = openSync(filePath, 'r');
    const headLen = Math.min(st.size, 1024);
    const headBuf = Buffer.alloc(headLen);
    readSync(fd, headBuf, 0, headLen, 0);
    if (!headBuf.toString('latin1').includes('%PDF-')) return false;
    const tailLen = Math.min(st.size, 2048);
    const tailBuf = Buffer.alloc(tailLen);
    readSync(fd, tailBuf, 0, tailLen, st.size - tailLen);
    return tailBuf.toString('latin1').includes('%%EOF');
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/**
 * Extract a physical 1:1 `layout.json` skeleton from:
 *   1) A local `.pptx` or `.pdf` file (`--pptx <file.pptx|file.pdf> --page <1-based>`), OR
 *   2) A library template ID (`--template-id <slideId> [--db <sqlite>]`) — auto-routes `.pptx` and vector `.pdf`, OR
 *   3) Batch mode from `worker_plan.json` (`--from-worker-plan <worker_plan.json>` — skips `layoutPreseeded`,
 *      dedupes source `.pptx`/`.pdf` fetches by `sourceFileId`, runs up to 4 concurrent extractions, zero `deck_blueprint.json` read).
 */
export async function runExtractPptxLayout({
  pptxPath = null,
  templateId = null,
  workerPlanPath = null,
  liftLayoutPath = null,
  liftRepeats = false,
  groupIndex = 0,
  dbPath = null,
  page = 1,
  outLayoutPath = null,
  deckPath = null,
  pageId = null,
  pageType = 'content',
  photoDependency = null,
  recolorAccent = false,
  refsSourceDir = 'YuanMouPPT/refs_source',
  concurrency = 4,
  forcePublicTrial = false,
  _inFlightFetches = null,
}) {
  // ADR-062 (P0-4): Standalone lossless lift-repeat on an existing static 1:1 extracted layout.json
  if (liftLayoutPath) {
    const absLift = path.resolve(liftLayoutPath);
    if (!existsSync(absLift)) throw new Error(`Layout file not found for --lift-layout: ${absLift}`);
    const origLayout = JSON.parse(readFileSync(absLift, 'utf8'));
    const lifted = liftStaticGroupToRepeat(origLayout, Number(groupIndex) || 0);
    if (!lifted.ok) return { ok: false, layoutPath: absLift, ...lifted };
    const dest = outLayoutPath ? path.resolve(outLayoutPath) : absLift;
    writeFileSync(dest, JSON.stringify(lifted.layout, null, 2), 'utf8');
    return {
      ok: true,
      mode: 'lift-repeat',
      layoutPath: dest,
      repeatSlot: lifted.repeatSlot,
      removedNodeIds: lifted.removedNodeIds,
      liftedGroup: lifted.liftedGroup,
    };
  }
  if (workerPlanPath) {
    return runExtractPptxBatchFromWorkerPlan({
      workerPlanPath,
      dbPath,
      deckPath,
      recolorAccent,
      liftRepeats,
      refsSourceDir,
      concurrency,
      forcePublicTrial,
    });
  }
  let effectivePptxPath = pptxPath ? path.resolve(pptxPath) : null;
  let effectivePage = Math.max(1, Number(page) || 1);
  let resolvedTemplateId = templateId ? String(templateId).trim() : null;
  let sourceMeta = null;
  const absOutLayoutHint = outLayoutPath ? path.resolve(outLayoutPath) : null;
  const hintPageId = pageId || (absOutLayoutHint ? path.basename(path.dirname(absOutLayoutHint)) : null);

  if (!effectivePptxPath && resolvedTemplateId) {
    const { resolveSlideSourceMeta, loadOptionalLocalSourceFetcher } = await import('../shared/strategy-deck-search.mjs');
    sourceMeta = await resolveSlideSourceMeta(dbPath || '', resolvedTemplateId, { forcePublicTrial });
    if (!sourceMeta) {
      const res = {
        ok: false,
        reason: 'TEMPLATE_NOT_FOUND',
        pageId: hintPageId,
        templateId: resolvedTemplateId,
        message: `Template ID "${resolvedTemplateId}" not found in SQLite index.`,
      };
      writeFailureExtractReport(absOutLayoutHint, res);
      return res;
    }
    effectivePage = sourceMeta.physicalPage || effectivePage;
    const isPdfSource = sourceMeta.format === 'pdf' || /\.pdf$/i.test(String(sourceMeta.fileName || ''));
    // ADR-080: Retire library `.pdf` source-file downloading & layer-guessing pipeline!
    // Library PDF templates use pre-split `refs/<pageId>.png` (`CP_*.png`) + SQLite `photoDependency` / `refImageSlots`
    // as the single visual truth for 1:1 native editable shape/table reconstruction (explicit `--pptx <local.pdf>` remains supported).
    if (isPdfSource) {
      const res = {
        ok: false,
        reason: 'SOURCE_IS_PDF',
        sourceFormat: 'pdf',
        pageId: hintPageId,
        templateId: resolvedTemplateId,
        fileName: sourceMeta.fileName,
        message: 'Library PDF source extraction retired (ADR-080): reconstruct 1:1 native editable shapes/tables directly against refs/<pageId>.png (CP_*.png) using skeleton_brief.json photoDependency & refImageSlots.',
      };
      writeFailureExtractReport(absOutLayoutHint, res);
      return res;
    }
    const verifySourceFile = (fp) => hasValidZipEocd(fp);
    if (!sourceMeta.sourceFileId) {
      const res = {
        ok: false,
        reason: 'NO_SOURCE_FILE_ID',
        sourceFormat: isPdfSource ? 'pdf' : 'pptx',
        pageId: hintPageId,
        templateId: resolvedTemplateId,
        fileName: sourceMeta.fileName,
        message: 'Template source deck has no sourceFileId in SQLite index; pass --pptx <local.pptx|local.pdf> directly.',
      };
      writeFailureExtractReport(absOutLayoutHint, res);
      return res;
    }
    const absRefsDir = path.resolve(refsSourceDir || 'YuanMouPPT/refs_source');
    mkdirSync(absRefsDir, { recursive: true });
    const defaultExt = isPdfSource ? '.pdf' : '.pptx';
    const safeName = path.basename(String(sourceMeta.fileName || `${sourceMeta.sourceFileId}${defaultExt}`)).replace(/[\\/:*?"<>|]+/g, '_');
    const cachedCandidate = path.join(absRefsDir, safeName);
    if (existsSync(cachedCandidate)) {
      if (verifySourceFile(cachedCandidate)) {
        effectivePptxPath = cachedCandidate;
      } else {
        try { unlinkSync(cachedCandidate); } catch { /* ignore */ }
      }
    }
    if (!effectivePptxPath) {
      const fetcher = await loadOptionalLocalSourceFetcher();
      if (!fetcher) {
        const res = {
          ok: false,
          reason: 'NO_LOCAL_SOURCE_FETCHER',
          sourceFormat: isPdfSource ? 'pdf' : 'pptx',
          pageId: hintPageId,
          templateId: resolvedTemplateId,
          fileName: sourceMeta.fileName,
          message: 'No local source fetcher mounted; pass --pptx <local.pptx|local.pdf> directly or use visual reference inspection.',
        };
        writeFailureExtractReport(absOutLayoutHint, res);
        return res;
      }
      const fetchKey = String(sourceMeta.sourceFileId);
      const doFetch = async () => {
        const dl = await fetcher({
          sourceFileId: sourceMeta.sourceFileId,
          fileName: sourceMeta.fileName,
          outDir: absRefsDir,
        });
        if (!dl?.filePath || !verifySourceFile(dl.filePath)) {
          if (dl?.filePath && existsSync(dl.filePath)) {
            try { unlinkSync(dl.filePath); } catch { /* ignore */ }
          }
          throw new Error(
            isPdfSource
              ? `Downloaded PDF source "${sourceMeta.fileName}" failed %PDF-/%%EOF integrity check`
              : `Downloaded source "${sourceMeta.fileName}" failed ZIP EOCD integrity check`,
          );
        }
        return dl.filePath;
      };
      if (_inFlightFetches instanceof Map) {
        if (!_inFlightFetches.has(fetchKey)) {
          // ADR-069: Evict rejected promises immediately so sibling slides can retry cleanly
          const fetchPromise = doFetch().catch((err) => {
            _inFlightFetches.delete(fetchKey);
            throw err;
          });
          _inFlightFetches.set(fetchKey, fetchPromise);
        }
        effectivePptxPath = await _inFlightFetches.get(fetchKey);
      } else {
        effectivePptxPath = await doFetch();
      }
    }
  }

  if (!effectivePptxPath || !existsSync(effectivePptxPath)) {
    throw new Error(`extract-pptx-layout requires an existing --pptx <file.pptx|file.pdf> (or --template-id <slideId>). Missing: ${effectivePptxPath || '(none)'}`);
  }

  // Load optional deck.json for target canvas & palette
  let deckContract = null;
  let deckBaseDir = null;
  if (deckPath) {
    const resolvedDeck = resolveDeckConfigPath(deckPath, path.dirname(path.resolve(deckPath)), false);
    if (existsSync(resolvedDeck)) {
      deckContract = JSON.parse(readFileSync(resolvedDeck, 'utf8'));
      deckBaseDir = path.dirname(path.resolve(resolvedDeck));
    }
  } else if (existsSync(path.resolve('YuanMouPPT/deck.json'))) {
    deckContract = JSON.parse(readFileSync(path.resolve('YuanMouPPT/deck.json'), 'utf8'));
    deckBaseDir = path.resolve('YuanMouPPT');
  }

  const effectivePageId = pageId
    || (outLayoutPath ? path.basename(path.dirname(path.resolve(outLayoutPath))) : `p${String(effectivePage).padStart(2, '0')}`);
  const absOutLayout = outLayoutPath
    ? path.resolve(outLayoutPath)
    : path.resolve('YuanMouPPT', 'slides', effectivePageId, 'layout.json');

  // ADR-072: Direct bitmap screenshot (.png/.jpg/.jpeg/.webp) 1:1 OCR + pixel-geometry extraction
  const srcExt = path.extname(effectivePptxPath).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(srcExt)) {
    const { extractRasterImageToLayout } = await import('../pdf/raster-extractor.mjs');
    const imgRes = extractRasterImageToLayout({
      imagePath: effectivePptxPath,
      outLayoutPath: absOutLayout,
      pageId: effectivePageId,
      pageType,
      selectedTemplateId: resolvedTemplateId,
      deckContract,
      recolorAccent: Boolean(recolorAccent && deckContract?.palette?.accent1),
      sourceFormat: 'image',
      provenance: 'bitmap_ocr',
      sourceRefPath: effectivePptxPath,
      physicalPage: effectivePage,
    });
    if (!imgRes?.ok) {
      writeFailureExtractReport(absOutLayout, { ...imgRes, pageId: effectivePageId, templateId: resolvedTemplateId, sourceFormat: 'image' });
    }
    return {
      ...imgRes,
      ...(sourceMeta ? { sourceFileName: sourceMeta.fileName, deckHash: sourceMeta.deckHash } : {}),
    };
  }

  // ADR-060 + ADR-072: Unified vector PDF 1:1 skeleton extraction with automatic bitmap 1:1 fallback
  if (srcExt === '.pdf') {
    if (!hasValidPdfIntegrity(effectivePptxPath)) {
      throw new Error(`Invalid/truncated PDF source file: ${effectivePptxPath}`);
    }
    const { extractPdfPageToSkeletonLayout } = await import('../pdf/vector-extractor.mjs');
    const pdfRes = await extractPdfPageToSkeletonLayout({
      pdfPath: effectivePptxPath,
      physicalPage: effectivePage,
      outLayoutPath: absOutLayout,
      deckContract,
      deckBaseDir,
      pageId: effectivePageId,
      pageType,
      selectedTemplateId: resolvedTemplateId,
      recolorAccent: Boolean(recolorAccent && deckContract?.palette?.accent1),
      liftRepeats: Boolean(liftRepeats),
    });
    if (!pdfRes?.ok && pdfRes?.reason === 'PDF_RASTER_OR_OUTLINED' && pdfRes?.subReason !== 'OVERFRAGMENTED_VECTOR') {
      const { extractRasterPdfPageToLayout } = await import('../pdf/raster-extractor.mjs');
      const rasterRes = extractRasterPdfPageToLayout({
        pdfPath: effectivePptxPath,
        physicalPage: effectivePage,
        outLayoutPath: absOutLayout,
        pageId: effectivePageId,
        pageType,
        selectedTemplateId: resolvedTemplateId,
        deckContract,
        recolorAccent: Boolean(recolorAccent && deckContract?.palette?.accent1),
        existingBackdropPath: pdfRes.backdropPath || null,
      });
      if (rasterRes?.ok) {
        return {
          ...rasterRes,
          ...(sourceMeta ? { sourceFileName: sourceMeta.fileName, deckHash: sourceMeta.deckHash } : {}),
        };
      }
      const failRes = {
        ...pdfRes,
        ocrFallbackReason: rasterRes?.reason || 'RASTER_OCR_FAILED',
        ...(sourceMeta ? { sourceFileName: sourceMeta.fileName, deckHash: sourceMeta.deckHash } : {}),
      };
      writeFailureExtractReport(absOutLayout, failRes);
      return failRes;
    }
    if (!pdfRes?.ok) {
      writeFailureExtractReport(absOutLayout, pdfRes);
    }
    return {
      ...pdfRes,
      ...(sourceMeta ? { sourceFileName: sourceMeta.fileName, deckHash: sourceMeta.deckHash } : {}),
    };
  }
  const slideDir = path.dirname(absOutLayout);
  const mediaDir = path.join(slideDir, 'extracted_media');

  const relMediaPrefix = deckBaseDir
    ? path.relative(deckBaseDir, mediaDir).split(path.sep).join('/')
    : 'extracted_media';

  const rawBuf = readFileSync(effectivePptxPath);
  const pptxBytes = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);

  const extracted = await extractPptxSlideToLayoutIr(pptxBytes, {
    slideIndex: effectivePage,
    targetWidthPx: deckContract?.canvas?.widthPx ?? 1280,
    targetHeightPx: deckContract?.canvas?.heightPx ?? 720,
    pageId: effectivePageId,
    pageType,
    selectedTemplateId: resolvedTemplateId,
    mediaPrefix: relMediaPrefix,
    recolorAccent: Boolean(recolorAccent && deckContract?.palette?.accent1),
    targetPalette: deckContract?.palette || null,
    photoDependency: photoDependency || null,
  });

  mkdirSync(slideDir, { recursive: true });
  if (extracted.extractedMedia.length > 0) {
    mkdirSync(mediaDir, { recursive: true });
    for (const m of extracted.extractedMedia) {
      writeFileSync(path.join(mediaDir, m.filename), m.bytes);
    }
  }

  let finalLayout = extracted.layout;
  let liftedInfo = null;
  if (liftRepeats && Array.isArray(extracted.report?.detectedRepeatGroups) && extracted.report.detectedRepeatGroups.length > 0) {
    const lifted = liftStaticGroupToRepeat(finalLayout, 0);
    if (lifted.ok) {
      finalLayout = lifted.layout;
      liftedInfo = { repeatSlot: lifted.repeatSlot, removedCount: lifted.removedNodeIds.length };
    }
  }

  const rawLayoutStr = JSON.stringify(finalLayout, null, 2);
  writeFileSync(absOutLayout, rawLayoutStr, 'utf8');
  const rawExtractedSha256 = sha256Hex(rawLayoutStr);
  const rawNodeManifest = buildRawNodeManifest(finalLayout.nodes || []);
  const reportPath = path.join(slideDir, 'extract_report.json');
  writeFileSync(reportPath, JSON.stringify({
    ok: true,
    sourceFormat: 'pptx',
    ...extracted.report,
    ...(liftedInfo ? { liftedRepeat: liftedInfo } : {}),
    rawExtractedSha256,
    rawNodeManifest,
    sourcePptxPath: effectivePptxPath,
    layoutPath: absOutLayout,
    ...(sourceMeta ? { sourceFileName: sourceMeta.fileName, deckHash: sourceMeta.deckHash } : {}),
  }, null, 2), 'utf8');

  // ADR-062 (P1-2): Persist sibling read-only `reference_slots.json` (NEVER inside layout.json)
  const referenceSlotsPath = path.join(slideDir, 'reference_slots.json');
  writeFileSync(referenceSlotsPath, JSON.stringify({
    schemaVersion: '2.3',
    pageId: effectivePageId,
    sourceFormat: 'pptx',
    sourcePath: effectivePptxPath,
    physicalPage: extracted.slideIndex,
    refTotalChars: extracted.report?.containerDna?.refTotalChars ?? 0,
    containerDna: extracted.report?.containerDna || null,
    slots: extracted.referenceSlots || [],
  }, null, 2), 'utf8');

  return {
    ok: true,
    sourceFormat: 'pptx',
    pageId: effectivePageId,
    slideIndex: extracted.slideIndex,
    totalSlides: extracted.totalSlides,
    sourcePptxPath: effectivePptxPath,
    layoutPath: absOutLayout,
    reportPath,
    referenceSlotsPath,
    mediaDir: extracted.extractedMedia.length > 0 ? mediaDir : null,
    extractionConfidence: extracted.extractionConfidence,
    nodeCount: extracted.report.nodeCount,
    textSlotCount: extracted.report.textSlotCount,
    imageSlotCount: extracted.report.imageSlotCount,
    tableSlotCount: extracted.report.tableSlotCount,
    extractedMediaCount: extracted.report.extractedMediaCount,
    containerDna: extracted.report.containerDna,
    detectedRepeatGroupsCount: (extracted.report.detectedRepeatGroups || []).length,
    ...(liftedInfo ? { liftedRepeat: liftedInfo } : {}),
    unsupportedGraphicFrames: extracted.report.unsupportedGraphicFrames,
    warnings: extracted.report.warnings,
    nextStep: `Inspect ${reportPath} + YuanMouPPT/refs/${effectivePageId}.png, optionally pass --lift-repeats to scale parallel columns, then run lock-layout --compare.`,
  };
}

/**
 * ADR-042: Batch 1:1 `.pptx` extraction driven solely by `worker_plan.json` (never reads `deck_blueprint.json`).
 * Skips `layoutPreseeded: true` slides, dedupes shared layouts & concurrent source `.pptx` downloads, runs up to `concurrency` (default 4) workers.
 */
export async function runExtractPptxBatchFromWorkerPlan({
  workerPlanPath,
  dbPath = null,
  deckPath = null,
  recolorAccent = false,
  liftRepeats = false,
  refsSourceDir = null,
  concurrency = 4,
  forcePublicTrial = false,
}) {
  const absWp = path.resolve(workerPlanPath);
  if (!existsSync(absWp)) {
    throw new Error(`worker_plan.json not found: ${absWp}`);
  }
  const wp = JSON.parse(readFileSync(absWp, 'utf8'));
  const wpDir = path.dirname(absWp);
  const effectiveDeckPath = deckPath || (existsSync(path.join(wpDir, 'deck.json')) ? path.join(wpDir, 'deck.json') : null);
  const effectiveRefsDir = refsSourceDir || path.join(wpDir, 'refs_source');

  const allPages = [];
  for (const wave of wp.waves || []) {
    for (const w of wave.workers || []) {
      for (const p of w.pages || []) allPages.push(p);
    }
  }
  if (allPages.length === 0 && Array.isArray(wp.pageTasks)) {
    allPages.push(...wp.pageTasks);
  }

  const seenLayouts = new Set();
  const tasks = [];
  const skippedPreseeded = [];
  for (const p of allPages) {
    if (!p?.layoutPath) continue;
    const absLayout = path.isAbsolute(p.layoutPath)
      ? p.layoutPath
      : (existsSync(path.resolve(p.layoutPath)) ? path.resolve(p.layoutPath) : path.resolve(path.dirname(wpDir), p.layoutPath));
    if (seenLayouts.has(absLayout)) continue;
    seenLayouts.add(absLayout);
    if (p.layoutPreseeded) {
      skippedPreseeded.push({ pageId: p.pageId, layoutPath: absLayout, templateId: p.selectedTemplateId || null });
      continue;
    }
    if (!p.selectedTemplateId) continue;
    tasks.push({
      pageId: p.pageId,
      templateId: String(p.selectedTemplateId),
      outLayoutPath: absLayout,
      pageType: p.pageType || 'content',
      photoDependency: p.photoDependency || null,
      sourceDeckHash: p.sourceDeckHash || null,
      sameAsAnchorDeck: p.sameAsAnchorDeck,
    });
  }

  // ADR-069 + ADR-080: Two-phase batch execution (downloads native `.pptx` sources only; library `.pdf` templates skip download & use `CP_*.png` replica)
  const maxConc = Math.max(1, Math.min(4, Number(concurrency) || 4));
  const inFlightFetches = new Map();
  const absRefsDirBatch = path.resolve(effectiveRefsDir);
  mkdirSync(absRefsDirBatch, { recursive: true });

  const { resolveSlideSourceMeta, loadOptionalLocalSourceFetcher } = await import('../shared/strategy-deck-search.mjs');
  const localFetcher = await loadOptionalLocalSourceFetcher();
  if (localFetcher && tasks.length > 0) {
    const uniqueSourceJobs = new Map();
    for (const t of tasks) {
      const meta = await resolveSlideSourceMeta(dbPath || '', t.templateId, { forcePublicTrial });
      if (!meta?.sourceFileId) continue;
      const isPdf = meta.format === 'pdf' || /\.pdf$/i.test(String(meta.fileName || ''));
      if (isPdf) continue;
      const key = String(meta.sourceFileId);
      if (uniqueSourceJobs.has(key)) continue;
      const safeName = path.basename(String(meta.fileName || `${meta.sourceFileId}.pptx`)).replace(/[\\/:*?"<>|]+/g, '_');
      const localPath = path.join(absRefsDirBatch, safeName);
      if (existsSync(localPath) && hasValidZipEocd(localPath)) continue;
      uniqueSourceJobs.set(key, {
        sourceFileId: meta.sourceFileId,
        fileName: meta.fileName,
        localPath,
        isPdf: false,
      });
    }
    const dlList = [...uniqueSourceJobs.values()];
    if (dlList.length > 0) {
      let dlCursor = 0;
      const dlConc = Math.min(2, dlList.length);
      const dlWorker = async () => {
        while (dlCursor < dlList.length) {
          const job = dlList[dlCursor++];
          const tryOnce = async () => {
            const dl = await localFetcher({
              sourceFileId: job.sourceFileId,
              fileName: job.fileName,
              outDir: absRefsDirBatch,
            });
            const okIntegrity = dl?.filePath && (job.isPdf ? hasValidPdfIntegrity(dl.filePath) : hasValidZipEocd(dl.filePath));
            if (!okIntegrity) {
              if (dl?.filePath && existsSync(dl.filePath)) {
                try { unlinkSync(dl.filePath); } catch { /* ignore */ }
              }
              throw new Error(`Integrity check failed for ${job.fileName}`);
            }
          };
          try {
            await tryOnce();
          } catch {
            // 1 retry after short backoff before letting Phase 2 surface the error cleanly
            await new Promise((r) => setTimeout(r, 1500));
            try { await tryOnce(); } catch { /* Phase 2 will record clean per-slide EXTRACT_FAILED */ }
          }
        }
      };
      await Promise.all(Array.from({ length: dlConc }, () => dlWorker()));
    }
  }

  const results = new Array(tasks.length);
  let cursor = 0;

  const workerFn = async () => {
    while (cursor < tasks.length) {
      const idx = cursor++;
      const t = tasks[idx];
      try {
        results[idx] = await runExtractPptxLayout({
          templateId: t.templateId,
          dbPath,
          outLayoutPath: t.outLayoutPath,
          deckPath: effectiveDeckPath,
          pageId: t.pageId,
          pageType: t.pageType,
          photoDependency: t.photoDependency || null,
          recolorAccent,
          liftRepeats,
          refsSourceDir: effectiveRefsDir,
          forcePublicTrial,
          _inFlightFetches: inFlightFetches,
        });
      } catch (err) {
        const failRes = {
          ok: false,
          pageId: t.pageId,
          templateId: t.templateId,
          reason: 'EXTRACT_FAILED',
          message: err instanceof Error ? err.message : String(err),
        };
        writeFailureExtractReport(path.resolve(t.outLayoutPath), failRes);
        results[idx] = failRes;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(maxConc, tasks.length) }, () => workerFn()));

  // ADR-077: Unified Content-Page Master alignment across multi-deck proposals.
  // Strip foreign header chrome/backdrop on grafted/reselected foreign content slides and snap their title & base background
  // onto the anchor reference deck's standard reading Content Master BEFORE lock-layout reads extract_report.json.
  let unifiedForeignMasterCount = 0;
  let deckContentObj = null;
  if (effectiveDeckPath && existsSync(effectiveDeckPath)) {
    try { deckContentObj = JSON.parse(readFileSync(effectiveDeckPath, 'utf8')); } catch { deckContentObj = null; }
  }
  const hasForeignContentTasks = Boolean(
    wp.anchorDeckHash
    && deckContentObj?.unifyContentMaster !== false
    && tasks.some((t, i) => results[i]?.ok && t.sameAsAnchorDeck === false && String(t.pageType || 'content').toLowerCase() === 'content'),
  );
  if (hasForeignContentTasks) {
    let masterProfile = null;
    const preferredMasterSlideId = wp.contentMaster?.slideId || null;
    const anchorCandidates = tasks
      .map((t, i) => ({ t, r: results[i] }))
      .filter((x) => x.r?.ok && x.t.sameAsAnchorDeck === true && String(x.t.pageType || 'content').toLowerCase() === 'content' && existsSync(x.t.outLayoutPath));
    if (preferredMasterSlideId) {
      anchorCandidates.sort((a, b) => (a.t.templateId === preferredMasterSlideId ? -1 : (b.t.templateId === preferredMasterSlideId ? 1 : 0)));
    }
    for (const cand of anchorCandidates) {
      try {
        const lay = JSON.parse(readFileSync(cand.t.outLayoutPath, 'utf8'));
        const prof = extractContentMasterProfile(lay, {
          canvasW: deckContentObj?.canvas?.widthPx ?? 1280,
          canvasH: deckContentObj?.canvas?.heightPx ?? 720,
        });
        if (prof) {
          masterProfile = { ...prof, sourcePageId: cand.t.pageId, sourceTemplateId: cand.t.templateId };
          break;
        }
      } catch { /* ignore */ }
    }
    // If none of the body slides came from the anchor deck (e.g. shell-only anchor deck with a DB contentMaster slide), extract that 1 slide transiently
    if (!masterProfile && preferredMasterSlideId) {
      const tmpMasterLayout = path.join(wpDir, '_master_probe', 'layout.json');
      try {
        const mRes = await runExtractPptxLayout({
          templateId: preferredMasterSlideId,
          dbPath,
          outLayoutPath: tmpMasterLayout,
          deckPath: effectiveDeckPath,
          pageId: '_master_probe',
          pageType: 'content',
          recolorAccent,
          refsSourceDir: effectiveRefsDir,
          forcePublicTrial,
          _inFlightFetches: inFlightFetches,
        });
        if (mRes?.ok && existsSync(tmpMasterLayout)) {
          const lay = JSON.parse(readFileSync(tmpMasterLayout, 'utf8'));
          const prof = extractContentMasterProfile(lay, {
            canvasW: deckContentObj?.canvas?.widthPx ?? 1280,
            canvasH: deckContentObj?.canvas?.heightPx ?? 720,
          });
          if (prof) masterProfile = { ...prof, sourceTemplateId: preferredMasterSlideId };
        }
      } catch { /* non-fatal */ }
    }
    if (masterProfile) {
      writeFileSync(path.join(wpDir, 'content_master.json'), JSON.stringify(masterProfile, null, 2), 'utf8');
      for (let i = 0; i < tasks.length; i++) {
        const t = tasks[i];
        const r = results[i];
        if (!r?.ok || t.sameAsAnchorDeck !== false || String(t.pageType || 'content').toLowerCase() !== 'content') continue;
        if (!existsSync(t.outLayoutPath)) continue;
        try {
          const foreignLay = JSON.parse(readFileSync(t.outLayoutPath, 'utf8'));
          const unified = applyContentMasterToForeignSlide(foreignLay, masterProfile, {
            canvasW: deckContentObj?.canvas?.widthPx ?? 1280,
            canvasH: deckContentObj?.canvas?.heightPx ?? 720,
          });
          if (!unified.applied) continue;
          const nextStr = JSON.stringify(unified.layout, null, 2);
          writeFileSync(t.outLayoutPath, nextStr, 'utf8');
          const slideDir = path.dirname(t.outLayoutPath);
          const repPath = path.join(slideDir, 'extract_report.json');
          if (existsSync(repPath)) {
            const rep = JSON.parse(readFileSync(repPath, 'utf8'));
            const prevGlyphSet = new Set(
              (rep.rawNodeManifest || []).filter((m) => m?.isGlyphCluster && m?.id).map((m) => m.id),
            );
            rep.rawExtractedSha256 = sha256Hex(nextStr);
            rep.nodeCount = (unified.layout.nodes || []).length;
            rep.rawNodeManifest = buildRawNodeManifest(unified.layout.nodes || [], { glyphClusterIds: prevGlyphSet });
            rep.unifiedWithAnchorMaster = true;
            writeFileSync(repPath, JSON.stringify(rep, null, 2), 'utf8');
          }
          const refSlotsFile = path.join(slideDir, 'reference_slots.json');
          if (existsSync(refSlotsFile)) {
            const rsDoc = JSON.parse(readFileSync(refSlotsFile, 'utf8'));
            const tSlot = (rsDoc.slots || []).find((s) => s?.slot === 'title');
            if (tSlot) {
              tSlot.rect = { ...masterProfile.titleRect };
              tSlot.align = masterProfile.titleAlign;
              tSlot.fontSize = masterProfile.titleRunStyle.fontSize;
            }
            writeFileSync(refSlotsFile, JSON.stringify(rsDoc, null, 2), 'utf8');
          }
          unifiedForeignMasterCount++;
        } catch { /* non-fatal */ }
      }
    }
  }

  const extractedCount = results.filter((r) => r?.ok).length;
  const extractedPptxCount = results.filter((r) => r?.ok && r?.sourceFormat !== 'pdf' && r?.extractionMode !== 'raster_ocr_geometry').length;
  const extractedPdfCount = results.filter((r) => r?.ok && r?.sourceFormat === 'pdf' && r?.extractionMode !== 'raster_ocr_geometry').length;
  const extractedRasterCount = results.filter((r) => r?.ok && r?.extractionMode === 'raster_ocr_geometry').length;
  const rasterPdfFallbackCount = results.filter((r) => !r?.ok && LEGIT_FALLBACK_REASONS.has(r?.reason)).length;
  const failedCount = results.filter((r) => !r?.ok && !LEGIT_FALLBACK_REASONS.has(r?.reason)).length;

  // ADR-069: Fail-closed — NEVER report ok: true when real extraction failures occurred!
  return {
    ok: failedCount === 0,
    mode: 'batch-worker-plan',
    workerPlanPath: absWp,
    totalUniqueLayouts: tasks.length + skippedPreseeded.length,
    skippedPreseededCount: skippedPreseeded.length,
    extractedCount,
    extractedPptxCount,
    extractedPdfCount,
    extractedRasterCount,
    rasterPdfFallbackCount,
    pdfFallbackCount: rasterPdfFallbackCount,
    ...(unifiedForeignMasterCount > 0 ? { unifiedForeignMasterCount } : {}),
    failedCount,
    skippedPreseeded,
    results,
  };
}
