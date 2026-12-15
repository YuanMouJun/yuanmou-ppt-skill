import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_SRC = path.join(REPO_ROOT, 'packages', 'pptx-cli', 'src');
const CORE_SRC = path.join(REPO_ROOT, 'packages', 'pptx-core');

async function walkMjs(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...(await walkMjs(full)));
    else if (ent.isFile() && ent.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

function extractStaticImports(code) {
  const specs = [];
  const sideEffectRe = /^\s*import\s+['"]([^'"]+)['"]/gm;
  const fromRe = /^\s*(?:import|export)\s+[^;'"]*\bfrom\s+['"]([^'"]+)['"]/gm;
  let m;
  while ((m = sideEffectRe.exec(code)) !== null) specs.push(m[1]);
  while ((m = fromRe.exec(code)) !== null) specs.push(m[1]);
  return specs;
}

function extractDynamicImports(code) {
  const specs = [];
  const re = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(code)) !== null) specs.push(m[1]);
  return specs;
}

test('Arch 1: Six stage modules (m0-intake/m1-strategy/m2-provider/m3-capsule/m4-copy/m5-qa) have ZERO static cross-imports', async () => {
  const modules = ['m0-intake', 'm1-strategy', 'm2-provider', 'm3-capsule', 'm4-copy', 'm5-qa'];
  for (const mod of modules) {
    const files = await walkMjs(path.join(CLI_SRC, mod));
    assert.ok(files.length > 0, `${mod} must contain at least one .mjs file`);
    for (const f of files) {
      const code = await fs.readFile(f, 'utf8');
      const staticSpecs = extractStaticImports(code);
      const rel = path.relative(REPO_ROOT, f);
      for (const spec of staticSpecs) {
        for (const other of modules) {
          if (other === mod) continue;
          assert.ok(
            !spec.includes(`/${other}/`) && !spec.endsWith(`/${other}`),
            `${rel} statically cross-imports ${other} via "${spec}"`
          );
        }
        if (mod !== 'm2-provider') {
          assert.notEqual(spec, 'node:sqlite', `${rel} must NEVER statically import node:sqlite`);
        }
      }
      // Also forbid dynamic cross-imports among m0/m1/m2; only m3-capsule/legacy-v20.mjs may dynamically import m2-provider/sqlite-v2.mjs
      const dynSpecs = extractDynamicImports(code);
      for (const spec of dynSpecs) {
        for (const other of modules) {
          if (other === mod) continue;
          const allowedLegacySqlite =
            mod === 'm3-capsule' &&
            path.basename(f) === 'legacy-v20.mjs' &&
            spec === '../m2-provider/sqlite-v2.mjs';
          if (!allowedLegacySqlite) {
            assert.ok(
              !spec.includes(`/${other}/`) && !spec.endsWith(`/${other}`),
              `${rel} dynamically cross-imports ${other} via "${spec}"`
            );
          }
        }
      }
    }
  }
});

test('Arch 2: cli/deck.mjs is a thin lazy dispatcher (<150 lines) with zero heavy static imports', async () => {
  const deckPath = path.join(CLI_SRC, 'cli', 'deck.mjs');
  const code = await fs.readFile(deckPath, 'utf8');
  const lineCount = code.split('\n').length;
  assert.ok(lineCount < 150, `cli/deck.mjs must be < 150 lines, got ${lineCount}`);
  const staticSpecs = extractStaticImports(code);
  for (const spec of staticSpecs) {
    assert.ok(
      spec === 'node:fs' || spec === 'node:path' || spec === '../shared/fidelity-helpers.mjs',
      `cli/deck.mjs has disallowed heavy static import: "${spec}"`
    );
  }
});

test('Arch 3: Internal dev docs (SKILL_DEV.md / DECISIONS.md) NEVER exist in public repo and ir-contracts.md < 7.5 KB', async () => {
  assert.equal(existsSync(path.join(REPO_ROOT, 'SKILL_DEV.md')), false, 'SKILL_DEV.md must NEVER exist in public repo root');
  assert.equal(existsSync(path.join(REPO_ROOT, 'DECISIONS.md')), false, 'DECISIONS.md must NEVER exist in public repo root');
  const skillRoot = path.join(REPO_ROOT, 'skills', 'yuanmou-ppt');
  const findForbiddenDevDoc = async (dir) => {
    for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) await findForbiddenDevDoc(full);
      else {
        assert.notEqual(ent.name, 'SKILL_DEV.md', `SKILL_DEV.md must NEVER exist inside skills/yuanmou-ppt/: ${full}`);
        assert.notEqual(ent.name, 'DECISIONS.md', `DECISIONS.md must NEVER exist inside skills/yuanmou-ppt/: ${full}`);
      }
    }
  };
  await findForbiddenDevDoc(skillRoot);

  const irStat = await fs.stat(path.join(skillRoot, 'references', 'ir-contracts.md'));
  assert.ok(irStat.size < 7680, `ir-contracts.md must be < 7.5 KB (7680 bytes), got ${irStat.size} bytes`);
});

test('Arch 4: packages/pptx-core/ remains 100% browser-isomorphic (zero node:*, zero Buffer, zero process.*)', async () => {
  const coreFiles = await walkMjs(CORE_SRC);
  assert.ok(coreFiles.length > 0);
  for (const f of coreFiles) {
    const code = await fs.readFile(f, 'utf8');
    const rel = path.relative(REPO_ROOT, f);
    assert.ok(!/['"]node:[a-z]+['"]/.test(code), `${rel} must not import node:*`);
    assert.ok(!/\bBuffer\./.test(code), `${rel} must not reference Buffer`);
    assert.ok(!/\bprocess\.(?:env|argv|cwd|exit)\b/.test(code), `${rel} must not reference process.*`);
  }
});

test('Arch 5: Runtime subprocess verification — M0, M1, M3 (without --db), and M4 NEVER load node:sqlite', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_lazy_rt_'));
  try {
    const hookPath = path.join(tmp, 'sqlite_guard.mjs');
    await fs.writeFile(
      hookPath,
      `import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'node:sqlite' || specifier.includes('sqlite-v2.mjs')) {
      throw new Error('LAZY_VIOLATION: loaded ' + specifier);
    }
    return nextResolve(specifier, context);
  },
});
`,
      'utf8'
    );

    const deckCli = path.join(CLI_SRC, 'cli', 'deck.mjs');

    // M0: collect-assets
    const assetsDir = path.join(tmp, 'assets');
    await fs.mkdir(assetsDir, { recursive: true });
    const assetsJsonPath = path.join(tmp, 'assets.json');
    const m0Res = spawnSync(
      process.execPath,
      ['--import', hookPath, deckCli, 'collect-assets', '--dir', assetsDir, '--out', assetsJsonPath],
      { encoding: 'utf8' }
    );
    assert.equal(m0Res.status, 0, `M0 collect-assets failed or loaded sqlite: ${m0Res.stderr}`);
    assert.ok(existsSync(assetsJsonPath), 'M0 collect-assets must actually write assets.json');

    // M1: validate-plan
    const planPath = path.join(tmp, 'pages.json');
    await fs.writeFile(
      planPath,
      JSON.stringify({
        schemaVersion: '2.3',
        copyPolicy: 'distill',
        tonePolarity: 'light',
        pages: [
          {
            pageId: 'p01_cover',
            slideIndex: 1,
            pageType: 'cover',
            pageRole: '策略规划',
            title: '2026 年度整合营销方案',
            archetype: 'hero_statement',
            diagramFamily: null,
            hardEntities: ['品牌增长'],
            topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, maxNestingDepth: 1, usesTable: false },
          },
        ],
      }),
      'utf8'
    );
    const m1Res = spawnSync(
      process.execPath,
      ['--import', hookPath, deckCli, 'validate-plan', '--plan', planPath],
      { encoding: 'utf8' }
    );
    assert.equal(m1Res.status, 0, `M1 validate-plan failed or loaded sqlite: ${m1Res.stderr}`);
    assert.equal(JSON.parse(m1Res.stdout).ok, true, 'M1 validate-plan stdout must report ok: true');

    // M3: build-slide (without --db)
    const deckJsonPath = path.join(tmp, 'deck.json');
    const layoutPath = path.join(tmp, 'layout.json');
    const dataPath = path.join(tmp, 'data.json');
    await fs.writeFile(
      deckJsonPath,
      JSON.stringify({
        schemaVersion: '2.3',
        brandLabel: 'TEST',
        canvas: { widthPx: 1280, heightPx: 720 },
        palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#2563EB', border: '#E2E8F0' },
        slidesDir: '.',
        pageOrder: ['p01_cover'],
      }),
      'utf8'
    );
    await fs.writeFile(
      layoutPath,
      JSON.stringify({
        id: 'p01_cover',
        pageType: 'cover',
        nodes: [{ id: 't1', slot: 'slot:title', type: 'textbox', rect: { x: 80, y: 200, w: 800, h: 100 }, text: 'Title', fontSize: 32, color: '#0F172A' }],
      }),
      'utf8'
    );
    await fs.writeFile(
      dataPath,
      JSON.stringify({ pageId: 'p01_cover', slotBindings: { 'slot:title': '2026 年度整合营销方案' } }),
      'utf8'
    );
    const capsuleOutPath = path.join(tmp, 'capsule.json');
    const m3Res = spawnSync(
      process.execPath,
      [
        '--import',
        hookPath,
        deckCli,
        'build-slide',
        '--deck',
        deckJsonPath,
        '--layout',
        layoutPath,
        '--data',
        dataPath,
        '--page',
        'p01_cover',
        '--out',
        capsuleOutPath,
      ],
      { encoding: 'utf8' }
    );
    assert.equal(m3Res.status, 0, `M3 build-slide failed or loaded sqlite: ${m3Res.stderr}`);
    assert.ok(existsSync(capsuleOutPath), 'M3 build-slide must actually write capsule.json');
    assert.equal(JSON.parse(m3Res.stdout).ok, true, 'M3 build-slide stdout must report ok: true');

    // M4 Copy Director: plan-copy-batches (zero sqlite)
    const m4CopyRes = spawnSync(
      process.execPath,
      ['--import', hookPath, deckCli, 'plan-copy-batches', '--plan', planPath, '--out', path.join(tmp, 'copy_batches')],
      { encoding: 'utf8' }
    );
    assert.equal(m4CopyRes.status, 0, `M4 plan-copy-batches failed or loaded sqlite: ${m4CopyRes.stderr}`);
    assert.equal(JSON.parse(m4CopyRes.stdout).ok, true, 'M4 plan-copy-batches stdout must report ok: true');

    // M5 QA Director: qa-audit (zero sqlite)
    const fidelityPath = path.join(tmp, 'FIDELITY.md');
    const sha = 'f'.repeat(64);
    await fs.writeFile(fidelityPath, `Score: 90/100\nP0: 0\nRound: 1\nRender-SHA256: ${sha}\n`, 'utf8');
    const m5Res = spawnSync(
      process.execPath,
      ['--import', hookPath, deckCli, 'qa-audit', '--fidelity', fidelityPath, '--render-sha', sha],
      { encoding: 'utf8' }
    );
    assert.equal(m5Res.status, 0, `M5 qa-audit failed or loaded sqlite: ${m5Res.stderr}`);
    assert.equal(JSON.parse(m5Res.stdout).ok, true, 'M5 qa-audit stdout must report ok: true');

    const spacedDir = path.join(tmp, 'dir with spaces');
    await fs.mkdir(spacedDir, { recursive: true });
    const spacedOut = path.join(spacedDir, 'assets.json');
    const spacedRes = spawnSync(
      process.execPath,
      [deckCli, 'collect-assets', '--dir', assetsDir, '--out', spacedOut],
      { encoding: 'utf8', cwd: spacedDir }
    );
    assert.equal(spacedRes.status, 0, `Spaced-path CLI failed: ${spacedRes.stderr}`);
    assert.ok(existsSync(spacedOut), 'Spaced-path CLI must produce output file');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
