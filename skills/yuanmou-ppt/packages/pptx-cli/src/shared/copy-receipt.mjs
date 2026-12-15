/**
 * Shared Stage 3B Copy Validation Receipt (`copy_validation.json`) & `--draft` Output Path Whitelist (ADR-058).
 * Strictly isolated in `shared/`: zero imports from m0..m5 or node:sqlite (G03/G07 compliant).
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../../../pptx-core/index.mjs';

export const COPY_VALIDATION_FILENAME = 'copy_validation.json';

function normalizePathSafe(p) {
  const abs = path.resolve(p);
  try {
    return existsSync(abs) ? realpathSync(abs) : abs;
  } catch {
    return abs;
  }
}

function isInsideDir(targetAbs, dirAbs) {
  if (!dirAbs) return false;
  const rel = path.relative(dirAbs, targetAbs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Computes a deterministic SHA-256 over all `slides/<pageId>/data.json` files in `pages.json` order.
 */
export function computeCopyDataSha256({ plan, slidesDir }) {
  const pages = Array.isArray(plan?.pages) ? plan.pages : [];
  const absSlidesDir = path.resolve(slidesDir);
  const parts = [];
  let presentDataCount = 0;
  for (const p of pages) {
    const pageId = p?.pageId || `p${String(p?.slideIndex || 0).padStart(2, '0')}`;
    const dataPath = path.join(absSlidesDir, pageId, 'data.json');
    if (existsSync(dataPath)) {
      presentDataCount++;
      parts.push(`${pageId}:${sha256Hex(readFileSync(dataPath, 'utf8'))}`);
    } else {
      parts.push(`${pageId}:MISSING`);
    }
  }
  return {
    dataSha256: sha256Hex(parts.join('\n')),
    presentDataCount,
    totalPages: pages.length,
  };
}

/**
 * Writes `copy_validation.json` alongside `pages.json` / `copy_deck.md` after M4 `validate-copy`.
 */
export function writeCopyValidationReceipt({
  planDir,
  plan,
  slidesDir,
  ok,
  validatedSlides,
  totalPages,
  errorCount = 0,
  warningCount = 0,
}) {
  const absPlanDir = path.resolve(planDir);
  const { dataSha256, presentDataCount } = computeCopyDataSha256({ plan, slidesDir });
  const receiptPath = path.join(absPlanDir, COPY_VALIDATION_FILENAME);
  const receipt = {
    schemaVersion: '1.0',
    ok: Boolean(ok),
    validatedSlides: Number(validatedSlides || 0),
    presentDataCount,
    totalPages: Number(totalPages || 0),
    errorCount: Number(errorCount || 0),
    warningCount: Number(warningCount || 0),
    dataSha256,
    validatedAt: new Date().toISOString(),
  };
  mkdirSync(absPlanDir, { recursive: true });
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  return { receiptPath, receipt };
}

/**
 * Verifies `copy_validation.json` exists, passed (`ok: true`), and matches current `slides/<pid>/data.json` SHA-256.
 */
export function verifyCopyValidationReceipt({ planDir, plan, slidesDir }) {
  const absPlanDir = path.resolve(planDir);
  const receiptPath = path.join(absPlanDir, COPY_VALIDATION_FILENAME);
  if (!existsSync(receiptPath)) {
    return {
      ok: false,
      reason: 'missing',
      receiptPath,
      error: `Missing ${COPY_VALIDATION_FILENAME} (${receiptPath}). Run M4 "validate-copy" before packing a full deck.`,
    };
  }
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      reason: 'corrupt',
      receiptPath,
      error: `Corrupt ${COPY_VALIDATION_FILENAME}: ${err?.message || err}. Re-run M4 "validate-copy".`,
    };
  }
  if (!receipt || receipt.ok !== true) {
    return {
      ok: false,
      reason: 'failed',
      receiptPath,
      receipt,
      error: `Latest validate-copy did not pass (ok: ${String(receipt?.ok)}, errors: ${receipt?.errorCount ?? '?'}). Fix copy errors and re-run "validate-copy".`,
    };
  }
  const { dataSha256: currentDataSha256 } = computeCopyDataSha256({ plan, slidesDir });
  if (!receipt.dataSha256 || receipt.dataSha256 !== currentDataSha256) {
    return {
      ok: false,
      reason: 'stale',
      receiptPath,
      receipt,
      currentDataSha256,
      error: `Stale ${COPY_VALIDATION_FILENAME}: slides/*/data.json changed after validate-copy (receipt=${String(receipt.dataSha256 || '').slice(0, 12)} != current=${currentDataSha256.slice(0, 12)}). Re-run M4 "validate-copy".`,
    };
  }
  return {
    ok: true,
    reason: 'valid',
    receiptPath,
    receipt,
    currentDataSha256,
  };
}

/**
 * Whitelist check for `pack --draft --out <path>` when whole-deck Fail-Closed would otherwise apply (ADR-058).
 * Never silently rewrites `--out`; explicitly rejects final-looking output paths (`output/final.pptx`, repo root, etc.).
 */
export function validateDraftOutputPath({ outPptx, baseDir = null }) {
  const absOut = path.resolve(String(outPptx || ''));
  const baseName = path.basename(absOut);
  const hasDraftName = /(?:^|[._-])draft(?:[._-].*)?\.pptx$/i.test(baseName);
  if (hasDraftName) {
    return { ok: true, reason: 'draft-filename', absOut };
  }

  const parentSegs = path.dirname(absOut).split(path.sep).map((s) => s.toLowerCase());
  const inWorkDir = (parentSegs.includes('yuanmouppt') || parentSegs.includes('work') || parentSegs.includes('scratch'))
    && !parentSegs.includes('output')
    && !parentSegs.includes('outputs');
  if (inWorkDir) {
    return { ok: true, reason: 'work-directory', absOut };
  }

  // Allow writing directly into os.tmpdir() only when outside the project root (so /tmp-hosted projects/tests still enforce the rule)
  let projectRoot = null;
  if (baseDir) {
    const absBase = path.resolve(baseDir);
    const bLow = path.basename(absBase).toLowerCase();
    const pLow = path.basename(path.dirname(absBase)).toLowerCase();
    if (bLow === 'mounted' && (pLow === 'yuanmouppt' || pLow === 'work')) {
      projectRoot = path.dirname(path.dirname(absBase));
    } else if (bLow === 'yuanmouppt' || bLow === 'work') {
      projectRoot = path.dirname(absBase);
    } else {
      projectRoot = path.dirname(absBase);
    }
  }
  const normOut = normalizePathSafe(path.dirname(absOut));
  const normTmp = normalizePathSafe(os.tmpdir());
  const normProj = projectRoot ? normalizePathSafe(projectRoot) : null;
  const inTmpOutsideProject = isInsideDir(normOut, normTmp) && (!normProj || !isInsideDir(normOut, normProj));
  if (inTmpOutsideProject && !parentSegs.includes('output') && !parentSegs.includes('outputs')) {
    return { ok: true, reason: 'tmp-directory', absOut };
  }

  return {
    ok: false,
    reason: 'forbidden-final-path',
    absOut,
    error: `DRAFT_OUT_PATH_FORBIDDEN: "--draft" cannot write to final-looking path "${absOut}". Either run full M5 blind audit ("pack --prepare-audit" -> cold-start FIDELITY.md -> "pack --fidelity ...") for final delivery, or write drafts to "*_draft.pptx", "YuanMouPPT/", "work/", or system tmpdir.`,
  };
}
