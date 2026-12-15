import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT, runDevGate } from '../scripts/dev_gate.mjs';

test('Dev Gate: clean repository passes all G01-G11 & G13 architectural, laziness, mirror, privacy, anti-regression & anti-hairball gates', async () => {
  const report = await runDevGate({ full: false, pushCheck: false });
  assert.equal(
    report.ok,
    true,
    `Dev gate failed:\n${report.results.filter((r) => !r.passed).map((r) => `${r.id}: ${r.issues.join('; ')}`).join('\n')}`,
  );
  assert.equal(report.totalCount, 12);
  assert.equal(report.passedCount, 12);
});

test('Dev Gate (negative fault injection): catches mirror drift (G02), cross-role import (G03), SKILL_DEV leak (G06), host path leak (G09), PDF regression (G10) & hairball drift (G13)', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_devgate_neg_'));
  try {
    // Lightweight copy of repo files needed by G01-G11 (skipping .git/dist)
    for (const item of ['package.json', 'packages', 'skills', 'scripts', 'tests']) {
      await fs.cp(path.join(REPO_ROOT, item), path.join(tmp, item), {
        recursive: true,
        filter: (src) => !src.endsWith('.DS_Store') && !src.includes(`${path.sep}dist${path.sep}`),
      });
    }

    // 1. Inject G02 mirror drift (hand-edit mirror file)
    const mirrorFile = path.join(tmp, 'skills', 'yuanmou-ppt', 'packages', 'pptx-cli', 'src', 'm5-qa', 'index.mjs');
    await fs.appendFile(mirrorFile, '\n// illegal direct mirror edit\n', 'utf8');

    // 2. Inject G03 cross-role static import (m1-strategy importing m2-provider)
    const m1File = path.join(tmp, 'packages', 'pptx-cli', 'src', 'm1-strategy', 'index.mjs');
    const origM1 = await fs.readFile(m1File, 'utf8');
    await fs.writeFile(m1File, `import '../m2-provider/recsys.mjs';\n${origM1}`, 'utf8');

    // 3. Inject G06 internal dev doc leak into public repo root & skills/yuanmou-ppt/
    await fs.writeFile(path.join(tmp, 'SKILL_DEV.md'), '# leaked internal dev doc\n', 'utf8');
    await fs.writeFile(path.join(tmp, 'skills', 'yuanmou-ppt', 'SKILL_DEV.md'), '# leaked dev doc\n', 'utf8');

    // 4. Inject G09 host absolute path leak
    const m0File = path.join(tmp, 'packages', 'pptx-cli', 'src', 'm0-intake', 'index.mjs');
    await fs.appendFile(m0File, '\n// leaked path: /Users/someone/secret\n', 'utf8');

    // 5. Inject G10 vector-extractor regression to LibreOffice impress_pdf_import
    const vecFile = path.join(tmp, 'packages', 'pptx-cli', 'src', 'pdf', 'vector-extractor.mjs');
    await fs.appendFile(vecFile, '\nexport const __regression = "--infilter=impress_pdf_import";\n', 'utf8');

    // 6. Inject G13 anti-hairball violation (duplicate gradient sampler + test-case phrase leak)
    const m4Manual = path.join(tmp, 'skills', 'yuanmou-ppt', 'references', 'm4-copy-director.md');
    await fs.appendFile(m4Manual, '\n<!-- leaked test phrase: 三大策划铁律 -->\n', 'utf8');

    const report = await runDevGate({ root: tmp, full: false, pushCheck: false });
    assert.equal(report.ok, false, 'Fault-injected repo must be blocked by dev gate');

    const failedIds = new Set(report.results.filter((r) => !r.passed).map((r) => r.id));
    for (const expectedFail of ['G02', 'G03', 'G06', 'G09', 'G10', 'G13']) {
      assert.ok(failedIds.has(expectedFail), `Expected dev gate to block ${expectedFail}, got failed=${[...failedIds].join(',')}`);
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
