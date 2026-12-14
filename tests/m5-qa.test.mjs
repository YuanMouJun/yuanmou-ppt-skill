import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  evaluateBlindEvalTrigger,
  parseFidelityReport,
  parseUpstreamOwnerAttribution,
  runQaAudit,
} from '../packages/pptx-cli/src/m5-qa/index.mjs';

test('M5 QA Director: parseFidelityReport enforces Render-SHA256, Score >= 80, P0 == 0, Round 2 history guard & upstream attribution', () => {
  const sha = 'a'.repeat(64);
  const passMd = `# Visual Fidelity Blind Audit Report\n\nScore: 91/100\nP0: 0\nRound: 1\nRender-SHA256: ${sha}\n`;
  const ok = parseFidelityReport(passMd, { expectedRenderSha256: sha });
  assert.equal(ok.passed, true);
  assert.equal(ok.score, 91);
  assert.equal(ok.p0Count, 0);

  const forged = parseFidelityReport(passMd, { expectedRenderSha256: 'b'.repeat(64) });
  assert.equal(forged.passed, false);
  assert.ok(forged.reasons.some((r) => r.includes('Render-SHA256 mismatch')));

  const lowScoreMd = `Score: 72/100\nP0: 2\nRound: 1\nRender-SHA256: ${sha}\n- [p01 | P0 | engine] 占位图未适配主题色\n- [p09 | P0 | M0] 混入水印脏图\n- [p05 | P1 | M3] 错落高度偏差\n`;
  const lowScore = parseFidelityReport(lowScoreMd, { expectedRenderSha256: sha });
  assert.equal(lowScore.passed, false);
  assert.equal(lowScore.upstreamAttribution.engine, 1);
  assert.equal(lowScore.upstreamAttribution.M0, 1);
  assert.equal(lowScore.upstreamAttribution.M3, 1);
  assert.equal(parseUpstreamOwnerAttribution('Owner: M4\n[M1] 口径冲突').M4, 1);

  const r2NoHistory = parseFidelityReport(
    `Score: 76/100\nP0: 0\nRound: 2\nRender-SHA256: ${sha}\n`,
    { expectedRenderSha256: sha, requirePriorHistoryForRound2: true, hasPriorFailedReceipt: false }
  );
  assert.equal(r2NoHistory.passed, false);

  const r2WithHistory = parseFidelityReport(
    `Score: 76/100\nP0: 0\nRound: 2\nRender-SHA256: ${sha}\n`,
    { expectedRenderSha256: sha, requirePriorHistoryForRound2: true, hasPriorFailedReceipt: true }
  );
  assert.equal(r2WithHistory.passed, true);
});

test('M5 QA Director: evaluateBlindEvalTrigger and standalone runQaAudit work cleanly', async () => {
  assert.equal(evaluateBlindEvalTrigger({ slideCount: 4, isReplica: false, isPathALocalEdit: false }).trigger, false);
  assert.equal(evaluateBlindEvalTrigger({ slideCount: 8, isReplica: false, isPathALocalEdit: false }).trigger, true);
  assert.equal(evaluateBlindEvalTrigger({ slideCount: 10, isReplica: false, isPathALocalEdit: true }).trigger, false);

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m5_qa_'));
  try {
    const sha = 'c'.repeat(64);
    const fPath = path.join(tmp, 'FIDELITY.md');
    await fs.writeFile(fPath, `Score: 88/100\nP0: 0\nRound: 1\nRender-SHA256: ${sha}\n`, 'utf8');
    const res = runQaAudit({ fidelityPath: fPath, expectedRenderSha256: sha });
    assert.equal(res.ok, true);
    assert.equal(res.role, 'm5-qa-director');
    assert.equal(res.score, 88);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
