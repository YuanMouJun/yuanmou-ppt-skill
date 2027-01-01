/**
 * M5 QA Director / Independent Cold-Start Blind Audit Module (v1.0.0 — 4-Pillar Rubric + Upstream Attribution + Source-Leakage Guard).
 * Strictly isolated: zero imports from m0-intake, m1-strategy, m2-provider, m3-capsule, m4-copy, or node:sqlite.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readZip, utf8Decode } from '../../../pptx-core/index.mjs';
import {
  parseFidelityReport as parseBaseFidelityReport,
  evaluateBlindEvalTrigger as evaluateBaseBlindEvalTrigger,
} from '../shared/fidelity-helpers.mjs';
import { evaluateMechanicalAuditBlockers } from '../shared/skeleton-integrity.mjs';

export const BLIND_EVAL_STANDARD = Object.freeze({
  minScore: 80,
  maxP0Defects: 0,
  maxRepairRounds: 2,
  outputFile: 'FIDELITY.md',
  pillars: [
    'template_visual_fidelity',
    'deck_vi_coherence',
    'factual_numeric_integrity',
    'zero_source_deck_leakage',
  ],
});

/**
 * Parse upstream owner tags (`[M0]`, `[M1]`, `[M2]`, `[M3]`, `[M4]`, `[engine]` or `Owner: M3`) from `FIDELITY.md`
 * to drive ADR-015 Quality-Shift-Left accountability ("谁没做好就优化谁").
 */
export function parseUpstreamOwnerAttribution(mdText) {
  const counts = { M0: 0, M1: 0, M2: 0, M3: 0, M4: 0, engine: 0 };
  const lines = String(mdText || '').split('\n');
  for (const line of lines) {
    const m = line.match(/(?:[\[\|]\s*(M[0-4]|engine)\s*[\]\|]|(?:Owner|责任岗|归属)\s*[:：]\s*(M[0-4]|engine))/i);
    if (!m) continue;
    const raw = (m[1] || m[2] || '').toUpperCase();
    const key = raw === 'ENGINE' ? 'engine' : raw;
    if (Object.prototype.hasOwnProperty.call(counts, key)) counts[key]++;
  }
  return counts;
}

/**
 * Parse a structured cold-start `FIDELITY.md` blind audit report via single-source `shared/fidelity-helpers.mjs`
 * and attach ADR-015 upstream owner attribution (ADR-034).
 * @param {string} mdText
 * @param {{ expectedRenderSha256?: string, requirePriorHistoryForRound2?: boolean, hasPriorFailedReceipt?: boolean }} [opts]
 */
export function parseFidelityReport(mdText, opts = {}) {
  const base = parseBaseFidelityReport(mdText, { ...opts, minScore: BLIND_EVAL_STANDARD.minScore });
  const upstreamAttribution = parseUpstreamOwnerAttribution(mdText);
  return { ...base, upstreamAttribution };
}

/**
 * Determine whether an independent cold-start M5 QA Director blind audit is required.
 */
export function evaluateBlindEvalTrigger({ slideCount, isReplica, isPathALocalEdit }) {
  const base = evaluateBaseBlindEvalTrigger({ slideCount, isReplica, isPathALocalEdit });
  return {
    ...base,
    standard: base.trigger ? { ...BLIND_EVAL_STANDARD } : null,
  };
}

/**
 * Scan compiled `.pptx` slides and notes for accidental leakage of legacy brand names / copy
 * from borrowed reference decks (ADR-011).
 */
export async function scanPptxSourceTermLeakage(pptxPath, sourceTerms = []) {
  const cleanTerms = (Array.isArray(sourceTerms) ? sourceTerms : [])
    .map((t) => String(t || '').trim())
    .filter((t) => t.length >= 2);
  if (!pptxPath || !existsSync(pptxPath) || cleanTerms.length === 0) {
    return { checked: false, leaks: [] };
  }
  const raw = readFileSync(pptxPath);
  const zip = await readZip(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  const leaks = [];
  for (const [partName, bytes] of zip.entries()) {
    if (!/^ppt\/(?:slides\/slide|notesSlides\/notesSlide|charts\/chart)\d+\.xml$/i.test(partName)) continue;
    const text = utf8Decode(bytes);
    const low = text.toLowerCase();
    for (const term of cleanTerms) {
      if (low.includes(term.toLowerCase())) {
        leaks.push({ part: partName, term });
      }
    }
  }
  return { checked: true, leaks };
}

/**
 * Run standalone synchronous M5 QA Director verification on an existing `FIDELITY.md` report.
 */
export function runQaAudit({
  fidelityPath,
  expectedRenderSha256 = null,
  requirePriorHistory = false,
  hasPriorFailedReceipt = false,
}) {
  const absPath = path.resolve(String(fidelityPath || 'YuanMouPPT/FIDELITY.md'));
  if (!existsSync(absPath)) {
    return {
      ok: false,
      role: 'm5-qa-director',
      fidelityPath: absPath,
      error: `FIDELITY.md not found: ${absPath}`,
    };
  }
  const mdText = readFileSync(absPath, 'utf8');
  const parsed = parseFidelityReport(mdText, {
    expectedRenderSha256: expectedRenderSha256 || undefined,
    requirePriorHistoryForRound2: requirePriorHistory,
    hasPriorFailedReceipt,
  });
  // ADR-071 / ADR-076: Enforce single-source mechanical fidelity ceiling from sibling `qa/audit_telemetry.json`
  const mechanicalBlockers = [];
  const telemetryPath = path.join(path.dirname(absPath), 'qa', 'audit_telemetry.json');
  if (existsSync(telemetryPath)) {
    try {
      const tel = JSON.parse(readFileSync(telemetryPath, 'utf8'));
      const mfa = tel?.mechanicalFidelityAudit;
      if (mfa) {
        mechanicalBlockers.push(...evaluateMechanicalAuditBlockers(mfa));
      }
    } catch { /* ignore unparseable telemetry */ }
  }
  const finalReasons = [...(parsed.reasons || []), ...mechanicalBlockers];
  const finalPassed = parsed.passed && mechanicalBlockers.length === 0;
  // ADR-034: Record lightweight failed receipt when qa-audit rejects a round so legitimate Round 2 circuit-breaker flows close cleanly.
  if (!finalPassed && optsWriteReceiptSafe(absPath, { ...parsed, passed: finalPassed, reasons: finalReasons })) {
    // receipt written silently to qa/history/
  }
  return {
    ok: finalPassed,
    role: 'm5-qa-director',
    fidelityPath: absPath,
    ...parsed,
    passed: finalPassed,
    reasons: finalReasons,
    ...(mechanicalBlockers.length > 0 ? { mechanicalBlockers } : {}),
  };
}

function optsWriteReceiptSafe(fidelityAbsPath, parsed) {
  try {
    const qaHistoryDir = path.join(path.dirname(fidelityAbsPath), 'qa', 'history');
    mkdirSync(qaHistoryDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    writeFileSync(
      path.join(qaHistoryDir, `qa.${stamp}.failed.receipt.json`),
      JSON.stringify({ stage: 'qa-audit', recordedAt: new Date().toISOString(), ...parsed }, null, 2),
      'utf8',
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Full async M5 QA audit combining `FIDELITY.md` verification + optional compiled `.pptx`
 * legacy reference-deck term leakage scan (ADR-011).
 */
export async function runQaAuditFull({
  fidelityPath,
  expectedRenderSha256 = null,
  requirePriorHistory = false,
  hasPriorFailedReceipt = false,
  pptxPath = null,
  sourceTerms = [],
}) {
  const base = runQaAudit({
    fidelityPath,
    expectedRenderSha256,
    requirePriorHistory,
    hasPriorFailedReceipt,
  });
  if (base.error) return base;
  const leakage = await scanPptxSourceTermLeakage(pptxPath, sourceTerms);
  const reasons = [...(base.reasons || [])];
  if (leakage.leaks.length > 0) {
    for (const lk of leakage.leaks) {
      reasons.push(`SOURCE_DECK_LEAKAGE: "${lk.term}" found in ${lk.part}`);
    }
  }
  return {
    ...base,
    ok: base.ok && leakage.leaks.length === 0,
    reasons,
    ...(leakage.checked ? { sourceLeakage: leakage } : {}),
  };
}
