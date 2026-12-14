/**
 * Shared fidelity report parser, blind-eval trigger & cross-platform CLI helpers (v1.0.0).
 */

import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function isDirectCliRun(importMetaUrl, argv1 = process.argv[1]) {
  if (!importMetaUrl || !argv1) return false;
  try {
    const selfPath = fileURLToPath(importMetaUrl);
    const targetPath = path.resolve(argv1);
    if (selfPath === targetPath) return true;
    if (existsSync(selfPath) && existsSync(targetPath)) {
      return realpathSync(selfPath) === realpathSync(targetPath);
    }
    return false;
  } catch {
    return false;
  }
}

export const BLIND_EVAL_MIN_SCORE = 80;
export const CIRCUIT_BREAKER_MIN_SCORE = 70;

export function parseFidelityReport(mdText, opts = {}) {
  const text = String(mdText || '');
  const scoreMatch = text.match(/(?:^|\n)\s*[-*]?\s*(?:Score|Total\s*Score|总分)\s*[:：]\s*(\d+(?:\.\d+)?)/i);
  const p0Match = text.match(/(?:^|\n)\s*[-*]?\s*(?:P0|P0\s*Defects|P0\s*缺陷)\s*[:：]\s*(\d+)/i);
  const roundMatch = text.match(/(?:^|\n)\s*[-*]?\s*(?:Round|轮次)\s*[:：]\s*(\d+)/i);
  const shaMatch = text.match(/(?:^|\n)\s*[-*]?\s*Render-SHA256\s*[:：]\s*([0-9a-fA-F]{64})/i);
  const score = scoreMatch ? Number(scoreMatch[1]) : null;
  const p0Count = p0Match ? Number(p0Match[1]) : null;
  const round = roundMatch ? Number(roundMatch[1]) : 1;
  const renderSha256 = shaMatch ? shaMatch[1].toLowerCase() : null;
  const reasons = [];
  const warnings = [];

  if (score === null) reasons.push('Missing Score field in FIDELITY.md');
  if (p0Count === null) reasons.push('Missing P0 field in FIDELITY.md');
  if (opts.expectedRenderSha256) {
    if (!renderSha256) reasons.push('Missing Render-SHA256 header in FIDELITY.md (anti-forgery lock)');
    else if (renderSha256 !== String(opts.expectedRenderSha256).toLowerCase()) {
      reasons.push(`Render-SHA256 mismatch: FIDELITY.md=${renderSha256.slice(0, 12)} != expected=${String(opts.expectedRenderSha256).slice(0, 12)}`);
    }
  }

  // Non-blocking rubric arithmetic check: detect top Score vs 4-pillar table sum discrepancy
  if (score !== null) {
    const pillarRows = [...text.matchAll(/^\|\s*[^|\n]*(?:还原|视觉|风格|文案|口径|脱敏|忠实|一致|Fidelity|Coherence|Integrity|Leakage)[^|\n]*\|\s*(?:\d+(?:\.\d+)?\s*(?:分|pts?)?\s*\|\s*)?(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+))?/gim)];
    if (pillarRows.length === 4) {
      const sum = pillarRows.reduce((acc, m) => acc + Number(m[1] || 0), 0);
      if (Math.abs(sum - score) >= 0.5) {
        warnings.push(`Rubric breakdown sum (${sum}) != declared Score (${score}) in FIDELITY.md`);
      }
    }
  }

  // ADR-034: Evaluate cleanPass FIRST so legitimate Round >= 2 passes (>=80, P0=0) NEVER get blocked by history checks.
  const minScore = typeof opts.minScore === 'number' ? opts.minScore : BLIND_EVAL_MIN_SCORE;
  const cleanPass = score !== null && p0Count !== null && score >= minScore && p0Count === 0;
  let circuitBreakerAllowed = false;

  if (reasons.length === 0 && !cleanPass) {
    if (p0Count !== null && p0Count > 0) {
      // Circuit breaker NEVER waives P0 defects
      reasons.push(`P0 defects (${p0Count}) must be 0 — Round ${round} circuit breaker never waives P0 defects`);
    } else if (round >= 2 && p0Count === 0 && score !== null && score >= CIRCUIT_BREAKER_MIN_SCORE) {
      if (opts.requirePriorHistoryForRound2 && !opts.hasPriorFailedReceipt) {
        reasons.push('Round >= 2 circuit breaker rejected: no prior failed receipt found in output/history/');
      } else {
        circuitBreakerAllowed = true;
        warnings.push(`Round ${round} circuit breaker applied (Score ${score}/100 >= ${CIRCUIT_BREAKER_MIN_SCORE}, P0: 0)`);
      }
    } else if (score !== null && score < minScore) {
      reasons.push(`Score ${score} is below pass threshold ${minScore}${round >= 2 ? ` (and below Round >= 2 circuit-breaker floor ${CIRCUIT_BREAKER_MIN_SCORE})` : ''}`);
    }
  }

  const passed = reasons.length === 0 && (cleanPass || circuitBreakerAllowed);
  return {
    score,
    p0Count,
    round,
    renderSha256,
    passed,
    ...(circuitBreakerAllowed ? { circuitBreakerUsed: true } : {}),
    reasons,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export function evaluateBlindEvalTrigger({ slideCount, isReplica, isPathALocalEdit }) {
  const trigger = Boolean(isReplica || (slideCount >= 6 && !isPathALocalEdit));
  return {
    trigger,
    reason: trigger
      ? (isReplica ? '1:1 replica requires independent cold-start FIDELITY.md' : `${slideCount} slides (>=6) full delivery requires independent cold-start FIDELITY.md`)
      : (isPathALocalEdit ? 'Path A local edit exempt from blind eval' : `${slideCount} slides (<6) draft exempt from blind eval`),
    standard: trigger ? { minScore: 80, maxP0Defects: 0, maxRepairRounds: 2, outputFile: 'FIDELITY.md' } : null,
  };
}

export function resolveAutoMasterLockPath({ explicitLockPath, contractPath, slidesDir, slides }) {
  if (explicitLockPath) return explicitLockPath;
  const hasSkeletonFrom = Array.isArray(slides) && slides.some((s) => Boolean(s?.skeletonFrom));
  if (Array.isArray(slides) && slides.length > 0 && slides.every((s) => s?.phase === 'phase1') && !hasSkeletonFrom) return undefined;
  const candidates = [];
  if (hasSkeletonFrom) {
    for (const s of slides) {
      if (s?.skeletonFrom) {
        const skelAbs = path.resolve(path.dirname(path.resolve(slidesDir, 'slide-01.json')), s.skeletonFrom);
        candidates.push(path.resolve(path.dirname(skelAbs), '..', 'master_lock.json'));
      }
    }
  }
  if (contractPath) candidates.push(path.resolve(path.dirname(path.resolve(contractPath)), 'phase1', 'master_lock.json'));
  if (slidesDir) candidates.push(path.resolve(path.resolve(slidesDir), '..', '..', 'phase1', 'master_lock.json'));
  candidates.push(path.resolve('YuanMouPPT/phase1/master_lock.json'));
  candidates.push(path.resolve('work/phase1/master_lock.json'));
  return candidates.find((c) => existsSync(c));
}
