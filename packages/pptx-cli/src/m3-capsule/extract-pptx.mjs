// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * M3 CLI Adapter: Pure-JS Source `.pptx` 1:1 Slide Layout Extractor (`extract-pptx-layout`, ADR-037).
 * Strictly isolated: zero imports from m0-intake, m1-strategy, m2-provider, or static node:sqlite.
 */

import { existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, unlinkSync, closeSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { extractPptxSlideToLayoutIr } from '../../../pptx-core/index.mjs';
import { resolveDeckConfigPath } from '../shared/config-loader.mjs';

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
 * Extract a physical 1:1 `layout.json` skeleton from:
 *   1) A local `.pptx` file (`--pptx <file.pptx> --page <1-based>`), OR
 *   2) A library template ID (`--template-id <slideId> [--db <sqlite>]`), OR
 *   3) Batch mode from `worker_plan.json` (`--from-worker-plan <worker_plan.json>` — skips `layoutPreseeded`,
 *      dedupes source `.pptx` fetches by `sourceFileId`, runs up to 4 concurrent extractions, zero `deck_blueprint.json` read).
 */
export async function runExtractPptxLayout({
  pptxPath = null,
  templateId = null,
  workerPlanPath = null,
  dbPath = null,
  page = 1,
  outLayoutPath = null,
  deckPath = null,
  pageId = null,
  pageType = 'content',
  recolorAccent = false,
  refsSourceDir = 'YuanMouPPT/refs_source',
  concurrency = 4,
  forcePublicTrial = false,
  _inFlightFetches = null,
}) {
  if (workerPlanPath) {
    return runExtractPptxBatchFromWorkerPlan({
      workerPlanPath,
      dbPath,
      deckPath,
      recolorAccent,
      refsSourceDir,
      concurrency,
      forcePublicTrial,
    });
  }
  let effectivePptxPath = pptxPath ? path.resolve(pptxPath) : null;
  let effectivePage = Math.max(1, Number(page) || 1);
  let resolvedTemplateId = templateId ? String(templateId).trim() : null;
  let sourceMeta = null;

  if (!effectivePptxPath && resolvedTemplateId) {
    const { resolveSlideSourceMeta, loadOptionalLocalSourceFetcher } = await import('../shared/strategy-deck-search.mjs');
    sourceMeta = await resolveSlideSourceMeta(dbPath || '', resolvedTemplateId, { forcePublicTrial });
    if (!sourceMeta) {
      return {
        ok: false,
        reason: 'TEMPLATE_NOT_FOUND',
        templateId: resolvedTemplateId,
        message: `Template ID "${resolvedTemplateId}" not found in SQLite index.`,
      };
    }
    effectivePage = sourceMeta.physicalPage || effectivePage;
    if (sourceMeta.format === 'pdf') {
      return {
        ok: false,
        reason: 'SOURCE_IS_PDF',
        sourceFormat: 'pdf',
        templateId: resolvedTemplateId,
        fileName: sourceMeta.fileName,
        physicalPage: effectivePage,
        message: `Source deck "${sourceMeta.fileName}" is a PDF; use \`pdf-extract-layout\` or PNG reference inspection instead.`,
      };
    }
    if (!sourceMeta.sourceFileId) {
      return {
        ok: false,
        reason: 'NO_SOURCE_FILE_ID',
        templateId: resolvedTemplateId,
        fileName: sourceMeta.fileName,
        message: 'Template source deck has no sourceFileId in SQLite index; pass --pptx <local.pptx> directly.',
      };
    }
    const absRefsDir = path.resolve(refsSourceDir || 'YuanMouPPT/refs_source');
    mkdirSync(absRefsDir, { recursive: true });
    const safeName = path.basename(String(sourceMeta.fileName || `${sourceMeta.sourceFileId}.pptx`)).replace(/[\\/:*?"<>|]+/g, '_');
    const cachedCandidate = path.join(absRefsDir, safeName);
    if (existsSync(cachedCandidate)) {
      if (hasValidZipEocd(cachedCandidate)) {
        effectivePptxPath = cachedCandidate;
      } else {
        try { unlinkSync(cachedCandidate); } catch { /* ignore */ }
      }
    }
    if (!effectivePptxPath) {
      const fetcher = await loadOptionalLocalSourceFetcher();
      if (!fetcher) {
        return {
          ok: false,
          reason: 'NO_LOCAL_SOURCE_FETCHER',
          templateId: resolvedTemplateId,
          fileName: sourceMeta.fileName,
          message: 'No local source fetcher mounted; pass --pptx <local.pptx> directly.',
        };
      }
      const fetchKey = String(sourceMeta.sourceFileId);
      const doFetch = async () => {
        const dl = await fetcher({
          sourceFileId: sourceMeta.sourceFileId,
          fileName: sourceMeta.fileName,
          outDir: absRefsDir,
        });
        if (!dl?.filePath || !hasValidZipEocd(dl.filePath)) {
          if (dl?.filePath && existsSync(dl.filePath)) {
            try { unlinkSync(dl.filePath); } catch { /* ignore */ }
          }
          throw new Error(`Downloaded source "${sourceMeta.fileName}" failed ZIP EOCD integrity check`);
        }
        return dl.filePath;
      };
      if (_inFlightFetches instanceof Map) {
        if (!_inFlightFetches.has(fetchKey)) {
          _inFlightFetches.set(fetchKey, doFetch());
        }
        effectivePptxPath = await _inFlightFetches.get(fetchKey);
      } else {
        effectivePptxPath = await doFetch();
      }
    }
  }

  if (!effectivePptxPath || !existsSync(effectivePptxPath)) {
    throw new Error(`extract-pptx-layout requires an existing --pptx <file.pptx> (or --template-id <slideId>). Missing: ${effectivePptxPath || '(none)'}`);
  }
  if (path.extname(effectivePptxPath).toLowerCase() === '.pdf') {
    return {
      ok: false,
      reason: 'SOURCE_IS_PDF',
      sourceFormat: 'pdf',
      filePath: effectivePptxPath,
      message: 'Input is a PDF file; use `pdf-extract-layout` instead.',
    };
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
  });

  mkdirSync(slideDir, { recursive: true });
  if (extracted.extractedMedia.length > 0) {
    mkdirSync(mediaDir, { recursive: true });
    for (const m of extracted.extractedMedia) {
      writeFileSync(path.join(mediaDir, m.filename), m.bytes);
    }
  }

  writeFileSync(absOutLayout, JSON.stringify(extracted.layout, null, 2), 'utf8');
  const reportPath = path.join(slideDir, 'extract_report.json');
  writeFileSync(reportPath, JSON.stringify({
    ...extracted.report,
    sourcePptxPath: effectivePptxPath,
    layoutPath: absOutLayout,
    ...(sourceMeta ? { sourceFileName: sourceMeta.fileName, deckHash: sourceMeta.deckHash } : {}),
  }, null, 2), 'utf8');

  return {
    ok: true,
    pageId: effectivePageId,
    slideIndex: extracted.slideIndex,
    totalSlides: extracted.totalSlides,
    sourcePptxPath: effectivePptxPath,
    layoutPath: absOutLayout,
    reportPath,
    mediaDir: extracted.extractedMedia.length > 0 ? mediaDir : null,
    extractionConfidence: extracted.extractionConfidence,
    nodeCount: extracted.report.nodeCount,
    textSlotCount: extracted.report.textSlotCount,
    imageSlotCount: extracted.report.imageSlotCount,
    tableSlotCount: extracted.report.tableSlotCount,
    extractedMediaCount: extracted.report.extractedMediaCount,
    unsupportedGraphicFrames: extracted.report.unsupportedGraphicFrames,
    warnings: extracted.report.warnings,
    nextStep: `Inspect ${reportPath} + YuanMouPPT/refs/${effectivePageId}.png, optionally group repeated columns into type:"repeat", then run lock-layout --compare.`,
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
    });
  }

  const maxConc = Math.max(1, Math.min(4, Number(concurrency) || 4));
  const inFlightFetches = new Map();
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
          recolorAccent,
          refsSourceDir: effectiveRefsDir,
          forcePublicTrial,
          _inFlightFetches: inFlightFetches,
        });
      } catch (err) {
        results[idx] = {
          ok: false,
          pageId: t.pageId,
          templateId: t.templateId,
          reason: 'EXTRACT_FAILED',
          message: err instanceof Error ? err.message : String(err),
        };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(maxConc, tasks.length) }, () => workerFn()));
  const extractedCount = results.filter((r) => r?.ok).length;
  const pdfFallbackCount = results.filter((r) => r?.reason === 'SOURCE_IS_PDF').length;
  const failedCount = results.filter((r) => !r?.ok && r?.reason !== 'SOURCE_IS_PDF').length;

  return {
    ok: true,
    mode: 'batch-worker-plan',
    workerPlanPath: absWp,
    totalUniqueLayouts: tasks.length + skippedPreseeded.length,
    skippedPreseededCount: skippedPreseeded.length,
    extractedCount,
    pdfFallbackCount,
    failedCount,
    skippedPreseeded,
    results,
  };
}
