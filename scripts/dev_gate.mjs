#!/usr/bin/env node
// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * Executable Development Spec Gate (`scripts/dev_gate.mjs`, v1.0.0).
 * Turns every architectural, isolation, laziness, privacy, anti-regression, and account rule
 * from `SKILL_DEV.md` into an automated, non-bypassable machine gate (G01–G12).
 *
 * Usage:
 *   node scripts/dev_gate.mjs               # Fast structural + runtime lazy + privacy gate (G01–G11, ~1s)
 *   node scripts/dev_gate.mjs --full        # G01–G11 + full `npm test` suite
 *   node scripts/dev_gate.mjs --push-check  # G01–G12 (adds YuanMouJun GitHub account & remote lock)
 *   node scripts/dev_gate.mjs --json        # Emit structured JSON summary
 */

import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

const REQUIRED_ROLE_MODULES = ['m0-intake', 'm1-strategy', 'm2-provider', 'm3-capsule', 'm4-copy', 'm5-qa'];
const REQUIRED_ROLE_MANUALS = [
  'm0-intake-assets.md',
  'm1-strategy-flatplan.md',
  'm2-art-direction.md',
  'm3-capsule-worker.md',
  'm4-copy-director.md',
  'm5-qa-director.md',
  'ir-contracts.md',
];
const REQUIRED_NPM_SCRIPTS = [
  'test',
  'test:arch',
  'test:core',
  'test:m0',
  'test:m1',
  'test:m2',
  'test:m3',
  'test:m4',
  'test:m5',
  'gate:dev',
];

function sha256Buf(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function walkFiles(dir, opts = {}) {
  const { excludeNames = new Set(['.git', '.DS_Store', 'dist']), excludeSuffixes = [] } = opts;
  const out = [];
  if (!existsSync(dir)) return out;
  for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
    if (excludeNames.has(ent.name)) continue;
    if (excludeSuffixes.some((sfx) => ent.name.endsWith(sfx))) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...(await walkFiles(full, opts)));
    else if (ent.isFile()) out.push(full);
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

// ---------------------------------------------------------------------------
// Individual Gates (G01 – G12)
// ---------------------------------------------------------------------------

/** G01: Zero npm dependencies, zero node_modules, zero Python (.py/.pyc) */
async function gate01ZeroDepsZeroPython(root) {
  const issues = [];
  const pkgPaths = [
    path.join(root, 'package.json'),
    path.join(root, 'packages', 'pptx-core', 'package.json'),
    path.join(root, 'packages', 'pptx-cli', 'package.json'),
  ];
  for (const p of pkgPaths) {
    if (!existsSync(p)) {
      issues.push(`Missing ${path.relative(root, p)}`);
      continue;
    }
    const pkg = JSON.parse(await fs.readFile(p, 'utf8'));
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      if (pkg[field] && Object.keys(pkg[field]).length > 0) {
        issues.push(`${path.relative(root, p)} has forbidden non-empty ${field}: ${Object.keys(pkg[field]).join(', ')}`);
      }
    }
  }
  if (existsSync(path.join(root, 'node_modules'))) {
    issues.push('Forbidden node_modules/ directory present at repo root');
  }
  for (const rel of ['packages/pptx-core', 'packages/pptx-cli', 'skills/yuanmou-ppt', 'scripts', 'tests']) {
    const files = await walkFiles(path.join(root, rel));
    for (const f of files) {
      if (f.endsWith('.py') || f.endsWith('.pyc')) {
        issues.push(`Forbidden Python artifact: ${path.relative(root, f)}`);
      }
    }
  }
  return issues;
}

/** G02: Dual-package single source of truth — packages/* <-> skills/yuanmou-ppt/packages/* zero byte drift */
async function gate02PackageMirrorSync(root) {
  const issues = [];
  for (const pkgName of ['pptx-core', 'pptx-cli']) {
    const srcRoot = path.join(root, 'packages', pkgName);
    const dstRoot = path.join(root, 'skills', 'yuanmou-ppt', 'packages', pkgName);
    const filterOpts = {
      excludeNames: new Set(['.DS_Store', '__pycache__']),
      excludeSuffixes: ['.local.mjs', '.pyc'],
    };
    const srcFiles = await walkFiles(srcRoot, filterOpts);
    const dstFiles = await walkFiles(dstRoot, filterOpts);
    const srcMap = new Map();
    for (const f of srcFiles) srcMap.set(path.relative(srcRoot, f).split(path.sep).join('/'), f);
    const dstMap = new Map();
    for (const f of dstFiles) dstMap.set(path.relative(dstRoot, f).split(path.sep).join('/'), f);

    for (const [rel, srcAbs] of srcMap) {
      const dstAbs = dstMap.get(rel);
      if (!dstAbs) {
        issues.push(`Mirror missing skills/yuanmou-ppt/packages/${pkgName}/${rel} (run: node scripts/sync_skill_packages.mjs)`);
        continue;
      }
      const h1 = sha256Buf(await fs.readFile(srcAbs));
      const h2 = sha256Buf(await fs.readFile(dstAbs));
      if (h1 !== h2) {
        issues.push(`Mirror drift on packages/${pkgName}/${rel} vs skills/yuanmou-ppt/packages/${pkgName}/${rel} (run: node scripts/sync_skill_packages.mjs)`);
      }
    }
    for (const rel of dstMap.keys()) {
      if (!srcMap.has(rel)) {
        issues.push(`Stale/hand-edited file in mirror only: skills/yuanmou-ppt/packages/${pkgName}/${rel} (never edit mirror directly!)`);
      }
    }
  }
  return issues;
}

/** G03: Five 4A role modules strictly physically isolated + only m2-provider may statically import node:sqlite */
async function gate03FiveRolePhysicalIsolation(root) {
  const issues = [];
  const cliSrc = path.join(root, 'packages', 'pptx-cli', 'src');
  for (const mod of REQUIRED_ROLE_MODULES) {
    const modDir = path.join(cliSrc, mod);
    const files = (await walkFiles(modDir)).filter((f) => f.endsWith('.mjs'));
    if (files.length === 0) {
      issues.push(`Role module ${mod} has no .mjs files`);
      continue;
    }
    for (const f of files) {
      const code = await fs.readFile(f, 'utf8');
      const rel = path.relative(root, f);
      for (const spec of extractStaticImports(code)) {
        for (const other of REQUIRED_ROLE_MODULES) {
          if (other !== mod && (spec.includes(`/${other}/`) || spec.endsWith(`/${other}`))) {
            issues.push(`${rel} statically cross-imports ${other} via "${spec}"`);
          }
        }
        if (mod !== 'm2-provider' && spec === 'node:sqlite') {
          issues.push(`${rel} statically imports node:sqlite (allowed ONLY inside m2-provider/)`);
        }
      }
      for (const spec of extractDynamicImports(code)) {
        for (const other of REQUIRED_ROLE_MODULES) {
          if (other === mod) continue;
          const allowedLegacy = mod === 'm3-capsule' && path.basename(f) === 'legacy-v20.mjs' && spec === '../m2-provider/sqlite-v2.mjs';
          if (!allowedLegacy && (spec.includes(`/${other}/`) || spec.endsWith(`/${other}`))) {
            issues.push(`${rel} dynamically cross-imports ${other} via "${spec}"`);
          }
        }
      }
    }
  }
  return issues;
}

/** G04: Thin lazy CLI dispatcher (cli/deck.mjs < 150 lines, zero heavy static imports, dynamic role dispatch) */
async function gate04ThinLazyDispatcher(root) {
  const issues = [];
  const deckPath = path.join(root, 'packages', 'pptx-cli', 'src', 'cli', 'deck.mjs');
  const code = await fs.readFile(deckPath, 'utf8');
  const lines = code.split('\n').length;
  if (lines >= 150) {
    issues.push(`cli/deck.mjs exceeds 150-line budget (${lines} lines)`);
  }
  for (const spec of extractStaticImports(code)) {
    if (spec !== 'node:fs' && spec !== 'node:path' && spec !== '../shared/fidelity-helpers.mjs') {
      issues.push(`cli/deck.mjs has forbidden static import: "${spec}"`);
    }
  }
  for (const requiredRoute of [
    '../m0-intake/index.mjs',
    '../m1-strategy/index.mjs',
    '../m3-capsule/build-and-pack.mjs',
    '../m4-copy/index.mjs',
    '../m5-qa/index.mjs',
    '../pdf/vector-extractor.mjs',
  ]) {
    if (!code.includes(requiredRoute)) {
      issues.push(`cli/deck.mjs missing lazy dynamic route: ${requiredRoute}`);
    }
  }
  return issues;
}

/** G05: @yuanmou/pptx-core 100% browser-isomorphic */
async function gate05BrowserIsomorphicCore(root) {
  const issues = [];
  const files = (await walkFiles(path.join(root, 'packages', 'pptx-core'))).filter((f) => f.endsWith('.mjs') || f.endsWith('.js'));
  for (const f of files) {
    const code = await fs.readFile(f, 'utf8');
    const rel = path.relative(root, f);
    if (/\bfrom\s+['"]node:/.test(code) || /\bimport\s*\(\s*['"]node:/.test(code)) {
      issues.push(`${rel}: forbidden node:* import`);
    }
    if (/\bBuffer\s*\./.test(code) || /\bnew\s+Buffer\b/.test(code)) {
      issues.push(`${rel}: forbidden Node Buffer usage`);
    }
    if (/\bprocess\.(?:env|argv|cwd|exit|platform|versions)\b/.test(code)) {
      issues.push(`${rel}: forbidden process.* usage`);
    }
    if (/\b__dirname\b|\b__filename\b|\brequire\s*\(/.test(code)) {
      issues.push(`${rel}: forbidden CommonJS global (__dirname/__filename/require)`);
    }
  }
  return issues;
}

/** G06: Prompt lazy-loading budgets, zero internal dev docs (SKILL_DEV/DECISIONS) in public repo, 5 role manuals & zero stale CLI docs */
async function gate06PromptBudgetsAndManuals(root) {
  const issues = [];
  for (const forbiddenRootDoc of ['SKILL_DEV.md', 'DECISIONS.md']) {
    if (existsSync(path.join(root, forbiddenRootDoc))) {
      issues.push(`Forbidden internal dev doc ${forbiddenRootDoc} in public repository root (keep strictly in private workspace .agents/)`);
    }
  }
  const skillRoot = path.join(root, 'skills', 'yuanmou-ppt');
  const allSkillFiles = await walkFiles(skillRoot);
  for (const f of allSkillFiles) {
    const base = path.basename(f);
    if (base === 'SKILL_DEV.md' || base === 'DECISIONS.md') {
      issues.push(`Forbidden internal dev doc ${base} inside terminal skill bundle: ${path.relative(root, f)}`);
    }
  }

  const skillMdPath = path.join(skillRoot, 'SKILL.md');
  const skillMdStat = await fs.stat(skillMdPath);
  if (skillMdStat.size > 10 * 1024) {
    issues.push(`skills/yuanmou-ppt/SKILL.md bloated (${skillMdStat.size} bytes > 10240 bytes). Move role details into references/mX-*.md!`);
  }

  const irStat = await fs.stat(path.join(skillRoot, 'references', 'ir-contracts.md'));
  if (irStat.size >= 7680) {
    issues.push(`references/ir-contracts.md exceeds 7.5 KB cap (${irStat.size} bytes >= 7680 bytes)`);
  }

  for (const m of REQUIRED_ROLE_MANUALS) {
    const mp = path.join(skillRoot, 'references', m);
    if (!existsSync(mp)) {
      issues.push(`Missing required role handbook: skills/yuanmou-ppt/references/${m}`);
    }
  }

  // Ensure no stale `deck_cli.mjs verify --fidelity` instructions remain in active role manuals
  for (const m of ['SKILL.md', 'references/m4-copy-director.md', 'references/m5-qa-director.md', 'references/fidelity-rubric.md', 'references/m3-capsule-worker.md']) {
    const p = path.join(skillRoot, m);
    if (!existsSync(p)) continue;
    const text = await fs.readFile(p, 'utf8');
    if (/deck_cli\.mjs\s+verify\s+--fidelity/.test(text)) {
      issues.push(`Stale command "deck_cli.mjs verify --fidelity" found in skills/yuanmou-ppt/${m} (use qa-audit / pack --fidelity)`);
    }
  }
  return issues;
}

/** G07: Runtime subprocess proof that M0, M1, M3 (no --db), M4 NEVER load node:sqlite */
async function gate07RuntimeZeroSqlite(root) {
  const issues = [];
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_devgate_lazy_'));
  try {
    const hookPath = path.join(tmp, 'no_sqlite_hook.mjs');
    await fs.writeFile(
      hookPath,
      `import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'node:sqlite' || specifier.includes('sqlite-v2.mjs')) {
      throw new Error('LAZY_GATE_VIOLATION: loaded ' + specifier);
    }
    return nextResolve(specifier, context);
  },
});
`,
      'utf8',
    );
    const deckCli = path.join(root, 'packages', 'pptx-cli', 'src', 'cli', 'deck.mjs');

    // M0
    const assetsDir = path.join(tmp, 'assets');
    await fs.mkdir(assetsDir, { recursive: true });
    const r0 = spawnSync(process.execPath, ['--import', hookPath, deckCli, 'collect-assets', '--dir', assetsDir, '--out', path.join(tmp, 'a.json')], { encoding: 'utf8' });
    if (r0.status !== 0) issues.push(`M0 collect-assets failed zero-sqlite runtime check: ${r0.stderr.trim()}`);

    // M1
    const pJson = path.join(tmp, 'pages.json');
    await fs.writeFile(pJson, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      pages: [{ pageId: 'p01', slideIndex: 1, pageType: 'content', pageRole: '策略规划', title: '结论测试', logicType: 'funnel', hardEntities: ['指标'], topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 2, maxNestingDepth: 1, usesTable: false } }],
    }), 'utf8');
    const r1 = spawnSync(process.execPath, ['--import', hookPath, deckCli, 'validate-plan', '--plan', pJson], { encoding: 'utf8' });
    if (r1.status !== 0) issues.push(`M1 validate-plan failed zero-sqlite runtime check: ${r1.stderr.trim()}`);

    // M4 Copy Director (zero sqlite)
    const r4Copy = spawnSync(process.execPath, ['--import', hookPath, deckCli, 'plan-copy-batches', '--plan', pJson, '--out', path.join(tmp, 'copy_batches')], { encoding: 'utf8' });
    if (r4Copy.status !== 0) issues.push(`M4 plan-copy-batches failed zero-sqlite runtime check: ${r4Copy.stderr.trim()}`);

    // M5 QA Director (zero sqlite)
    const sha = 'a'.repeat(64);
    const fid = path.join(tmp, 'FIDELITY.md');
    await fs.writeFile(fid, `Score: 90/100\nP0: 0\nRound: 1\nRender-SHA256: ${sha}\n`, 'utf8');
    const r5 = spawnSync(process.execPath, ['--import', hookPath, deckCli, 'qa-audit', '--fidelity', fid, '--render-sha', sha], { encoding: 'utf8' });
    if (r5.status !== 0) issues.push(`M5 qa-audit failed zero-sqlite runtime check: ${r5.stderr.trim()}`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
  return issues;
}

/** G08: Version lock & cryptographic skill-manifest.json integrity */
async function gate08VersionAndManifestSync(root) {
  const issues = [];
  const rootPkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const ver = rootPkg.version;
  for (const sub of ['pptx-core', 'pptx-cli']) {
    const sp = JSON.parse(await fs.readFile(path.join(root, 'packages', sub, 'package.json'), 'utf8'));
    if (sp.version !== ver) issues.push(`packages/${sub}/package.json version (${sp.version}) != root (${ver})`);
  }
  const skillRoot = path.join(root, 'skills', 'yuanmou-ppt');
  const skillMd = await fs.readFile(path.join(skillRoot, 'SKILL.md'), 'utf8');
  const fmVer = skillMd.match(/^version:\s*([^\r\n]+)/m)?.[1]?.trim();
  if (fmVer !== ver) issues.push(`skills/yuanmou-ppt/SKILL.md version (${fmVer}) != root (${ver})`);

  const manifestPath = path.join(skillRoot, 'skill-manifest.json');
  if (!existsSync(manifestPath)) {
    issues.push('Missing skills/yuanmou-ppt/skill-manifest.json (run: node scripts/sync_skill_manifest.mjs)');
    return issues;
  }
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  if (manifest.version !== ver) {
    issues.push(`skill-manifest.json version (${manifest.version}) != root (${ver}) (run: node scripts/sync_skill_manifest.mjs)`);
  }
  const filesMap = manifest.files || {};
  for (const [rel, expectedSha] of Object.entries(filesMap)) {
    const abs = path.join(skillRoot, rel);
    if (!existsSync(abs)) {
      issues.push(`skill-manifest.json lists missing file: ${rel} (run: node scripts/sync_skill_manifest.mjs)`);
      continue;
    }
    const actualSha = sha256Buf(await fs.readFile(abs));
    if (actualSha !== expectedSha) {
      issues.push(`skill-manifest.json SHA-256 stale for ${rel} (run: node scripts/sync_skill_manifest.mjs)`);
    }
  }
  return issues;
}

/** G09: Privacy, hardcoded host paths, secrets, and forbidden local files */
async function gate09PrivacyAndSecrets(root) {
  const issues = [];
  const scanRoots = ['packages/pptx-core', 'packages/pptx-cli', 'skills/yuanmou-ppt', 'scripts'];
  const ignoreFiles = new Set([
    'scripts/dev_gate.mjs',
    'scripts/release.mjs',
  ]);
  const forbiddenRe = /gdrive|google.?drive|Nelson-zhou|\/Users\/|[A-Z]:\\Users\\|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{24,}|AIza[0-9A-Za-z_-]{30,}/i;

  for (const relDir of scanRoots) {
    const files = await walkFiles(path.join(root, relDir));
    for (const f of files) {
      const rel = path.relative(root, f).split(path.sep).join('/');
      if (f.endsWith('.local.mjs') || path.basename(f) === '.env') {
        issues.push(`Forbidden local/secret file inside public repo: ${rel}`);
        continue;
      }
      if (ignoreFiles.has(rel)) continue;
      if (!/\.(mjs|js|json|md|txt|yml|yaml|sh)$/.test(f)) continue;
      const content = await fs.readFile(f, 'utf8');
      const m = content.match(forbiddenRe);
      if (m) {
        issues.push(`Privacy/secret violation in ${rel}: matched "${m[0]}"`);
      }
    }
  }
  return issues;
}

function stripJsComments(src) {
  return String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

/** G10: Core business/architecture anti-regression invariants */
async function gate10AntiRegressionInvariants(root) {
  const issues = [];
  // 1) Vector PDF extractor must use pdftocairo-svg (NOT LibreOffice impress_pdf_import)
  const vecPath = path.join(root, 'packages', 'pptx-cli', 'src', 'pdf', 'vector-extractor.mjs');
  if (!existsSync(vecPath)) {
    issues.push('Missing self-built pure-JS Vector PDF extractor: packages/pptx-cli/src/pdf/vector-extractor.mjs');
  } else {
    const vecCode = stripJsComments(await fs.readFile(vecPath, 'utf8'));
    if (!vecCode.includes('pdftocairo')) issues.push('vector-extractor.mjs must use pdftocairo -svg');
    if (/impress_pdf_import/.test(vecCode)) issues.push('vector-extractor.mjs must NEVER regress to LibreOffice impress_pdf_import');
  }

  // 2) M2 RecSys must keep full-library CJK Bigram FTS5 + 4-factor gate (zero row deletion & zero global taste store)
  const recsysPath = path.join(root, 'packages', 'pptx-cli', 'src', 'm2-provider', 'recsys.mjs');
  if (!existsSync(recsysPath)) {
    issues.push('Missing M2 4-factor RecSys kernel: packages/pptx-cli/src/m2-provider/recsys.mjs');
  } else {
    const rCode = await fs.readFile(recsysPath, 'utf8');
    if (!rCode.includes('buildCjkBigramFtsIndex') || !rCode.includes('scoreCandidateRecSys') || !rCode.includes('rerankWithMmr')) {
      issues.push('recsys.mjs missing core full-library RecSys exports');
    }
    if (/DELETE\s+FROM\s+(?:pages|slides)\b/i.test(rCode)) {
      issues.push('recsys.mjs contains forbidden row-deletion SQL (127K full library must NEVER be truncated!)');
    }
  }

  // 3) IR cache anti-poisoning guard
  const irCacheCode = await fs.readFile(path.join(root, 'packages', 'pptx-cli', 'src', 'shared', 'ir-cache.mjs'), 'utf8');
  if (!irCacheCode.includes('detectUnslottedBusinessCopy')) {
    issues.push('shared/ir-cache.mjs missing anti-poisoning guard detectUnslottedBusinessCopy');
  }

  // 4) Zero escape hatches in cli/deck.mjs
  const deckCode = await fs.readFile(path.join(root, 'packages', 'pptx-cli', 'src', 'cli', 'deck.mjs'), 'utf8');
  if (!deckCode.includes('allow-single-stage') || !deckCode.includes('allow-unverified-master')) {
    issues.push('cli/deck.mjs must keep permanent rejection of --allow-single-stage and --allow-unverified-master');
  }

  // 5) Commercial vector macros completeness (flywheel, concentric, quadrant, pyramid, funnel)
  const macrosCode = await fs.readFile(path.join(root, 'packages', 'pptx-core', 'src', 'compiler', 'macros.mjs'), 'utf8');
  for (const fn of ['expandFlywheelNode', 'expandConcentricNode', 'expandQuadrantNode', 'expandPyramidNode', 'expandFunnelNode']) {
    if (!macrosCode.includes(fn)) issues.push(`pptx-core macros.mjs missing required commercial vector macro: ${fn}`);
  }

  // 6) ADR-005: ooxml.mjs must guard against double <?xml?> declaration on Document ASTs
  const ooxmlCode = await fs.readFile(path.join(root, 'packages', 'pptx-core', 'src', 'backends', 'ooxml.mjs'), 'utf8');
  if (/docXml\(\s*(?:relsDoc|sldDoc)\s*\)/.test(ooxmlCode)) {
    issues.push('ooxml.mjs regressed to wrapping parsed Document AST in docXml() (causes double <?xml?> declaration!)');
  }

  // 7) ADR-006: LibreOffice renderer must keep FONTCONFIG_FILE auto-injection
  const renderCode = await fs.readFile(path.join(root, 'packages', 'pptx-cli', 'src', 'render', 'pipeline.mjs'), 'utf8');
  if (!renderCode.includes('resolveLibreOfficeEnv') || !renderCode.includes('FONTCONFIG_FILE')) {
    issues.push('render/pipeline.mjs missing resolveLibreOfficeEnv FONTCONFIG_FILE CJK guard (ADR-006)');
  }

  // 8) ADR-007 / ADR-008 / ADR-020 / ADR-048: shared cli-help, strategy-deck-search, scenario-taxonomy & public-trial must exist
  for (const relShared of [
    'packages/pptx-cli/src/shared/cli-help.mjs',
    'packages/pptx-cli/src/shared/strategy-deck-search.mjs',
    'packages/pptx-cli/src/shared/scenario-taxonomy.mjs',
    'packages/pptx-cli/src/shared/public-trial.mjs',
  ]) {
    if (!existsSync(path.join(root, relShared))) {
      issues.push(`Missing required shared module: ${relShared}`);
    }
  }
  const pubTrialPath = path.join(root, 'packages', 'pptx-cli', 'src', 'shared', 'public-trial.mjs');
  if (existsSync(pubTrialPath)) {
    const pubCode = stripJsComments(await fs.readFile(pubTrialPath, 'utf8'));
    if (!pubCode.includes('https://ppt-trial.resourcehub.dpdns.org') || !pubCode.includes('X-Yuanmou-Client')) {
      issues.push('shared/public-trial.mjs missing zero-login public trial URL or X-Yuanmou-Client header (ADR-048)');
    }
    if (/\bnode:sqlite\b/.test(pubCode)) {
      issues.push('shared/public-trial.mjs must NEVER import node:sqlite (G07 zero-sqlite guarantee)');
    }
  }

  // 9) ADR-017 & ADR-020: cryptographic layout lock, typography immunity lock & >=3 ref decks gate
  const buildCode = await fs.readFile(path.join(root, 'packages', 'pptx-cli', 'src', 'm3-capsule', 'build-and-pack.mjs'), 'utf8');
  if (!buildCode.includes('LAYOUT_LOCK_TAMPERED') || !buildCode.includes('runLockLayout')) {
    issues.push('m3-capsule/build-and-pack.mjs missing cryptographic layout lock guard (ADR-017)');
  }
  const valCode = await fs.readFile(path.join(root, 'packages', 'pptx-core', 'src', 'ir', 'validator.mjs'), 'utf8');
  if (!valCode.includes('FORBIDDEN_DATA_GEOMETRY_KEYS') || !valCode.includes('UNLOCKED_DATA_TYPOGRAPHY_KEYS')) {
    issues.push('pptx-core validator.mjs missing Option-1 outer-box geometry lock (FORBIDDEN_DATA_GEOMETRY_KEYS / UNLOCKED_DATA_TYPOGRAPHY_KEYS, ADR-038)');
  }
  const coreIdxCode = await fs.readFile(path.join(root, 'packages', 'pptx-core', 'index.mjs'), 'utf8');
  if (!coreIdxCode.includes('extract-layout.mjs')) {
    issues.push('pptx-core/index.mjs missing pure-JS source .pptx layout extractor export (ADR-037)');
  }
  const m1Code = await fs.readFile(path.join(root, 'packages', 'pptx-cli', 'src', 'm1-strategy', 'index.mjs'), 'utf8');
  if (!m1Code.includes('INSUFFICIENT_REF_DECKS')) {
    issues.push('m1-strategy/index.mjs missing >=3 reference decks hard gate (ADR-020)');
  }
  const m4Code = await fs.readFile(path.join(root, 'packages', 'pptx-cli', 'src', 'm4-copy', 'index.mjs'), 'utf8');
  if (!buildCode.includes('supportedInlineRoles') || !buildCode.includes('slotGuides') || !m4Code.includes('UNSUPPORTED_INLINE_MARKUP') || !m4Code.includes('LEAD_COLON_MISMATCH')) {
    issues.push('Stage 3A/3B missing ADR-023 template-guided copy mapping guards (supportedInlineRoles / slotGuides / UNSUPPORTED_INLINE_MARKUP / LEAD_COLON_MISMATCH)');
  }
  const m2IdxCode = await fs.readFile(path.join(root, 'packages', 'pptx-cli', 'src', 'm2-provider', 'index.mjs'), 'utf8');
  if (!m2IdxCode.includes('normalizePageStructuralIntent') || !m2IdxCode.includes('search-shells') || !m2IdxCode.includes('board_audit_sheet_')) {
    issues.push('m2-provider/index.mjs missing ADR-025/026 structural normalizer, search-shells, or board_audit_sheet pre-audit generator');
  }
  return issues;
}

/** G11: Per-role test matrix completeness (and optional full test run) */
async function gate11TestMatrix(root, runFullTests = false) {
  const issues = [];
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const scripts = pkg.scripts || {};
  for (const s of REQUIRED_NPM_SCRIPTS) {
    if (!scripts[s]) issues.push(`package.json missing required gate/role script: "${s}"`);
  }
  for (const tf of [
    'tests/module-isolation.test.mjs',
    'tests/m0-intake.test.mjs',
    'tests/m1-strategy.test.mjs',
    'tests/m2-provider.test.mjs',
    'tests/m3-capsule.test.mjs',
    'tests/m4-copy.test.mjs',
    'tests/m5-qa.test.mjs',
  ]) {
    if (!existsSync(path.join(root, tf))) issues.push(`Missing required test file: ${tf}`);
  }

  if (runFullTests && issues.length === 0) {
    const res = spawnSync(process.execPath, ['--test', ...(await fs.readdir(path.join(root, 'tests'))).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => path.join('tests', f))], {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
    });
    if (res.status !== 0) {
      issues.push(`Full test suite failed (exit ${res.status}):\n${(res.stderr || res.stdout).slice(-1200)}`);
    }
  }
  return issues;
}

/** G12: Public GitHub push identity guard (MUST be YuanMouJun on YuanMouJun/yuanmou-ppt-skill) */
async function gate12PublicRepoAccountLock(root) {
  const issues = [];
  // Skip gh CLI check inside GitHub Actions CI (where GITHUB_TOKEN is used)
  if (process.env.GITHUB_ACTIONS === 'true') return issues;

  const remoteRes = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' });
  if (remoteRes.status === 0) {
    const remoteUrl = remoteRes.stdout.trim();
    if (remoteUrl && !/YuanMouJun\/yuanmou-ppt-skill/i.test(remoteUrl)) {
      issues.push(`Origin remote "${remoteUrl}" does not point to YuanMouJun/yuanmou-ppt-skill`);
    }
  }
  const ghRes = spawnSync('gh', ['api', 'user', '--jq', '.login'], { cwd: root, encoding: 'utf8' });
  if (ghRes.status === 0) {
    const login = ghRes.stdout.trim();
    if (login && login !== 'YuanMouJun') {
      issues.push(`Active GitHub CLI account is "${login}" — MUST switch to "YuanMouJun" (run: gh auth switch -u YuanMouJun) before pushing public repo!`);
    }
  }
  return issues;
}

/**
 * G13: Anti-Hairball / Anti-Tech-Debt Gate (ADR-042).
 * Prevents:
 *   a) Cross-role ghost enum drift (m1 manual & m2 normalizer archetypes MUST exist in VALID_V3_ARCHETYPES);
 *   b) Copy-pasted core utility drift (sampleFillAtPoint, writeAssetsSummaryMarkdown, parseFidelityReport);
 *   c) Unbounded per-file / per-manual bloat ratchet;
 *   d) Known dead-field traps & real test-case phrase leaks into open-source manuals/code.
 */
async function gate13AntiHairballGuard(root) {
  const issues = [];

  // 13a) Cross-role archetype enum consistency: m1 manual + m2 normalizer MUST be valid in VALID_V3_ARCHETYPES
  const valCode = await fs.readFile(path.join(root, 'packages', 'pptx-core', 'src', 'ir', 'validator.mjs'), 'utf8');
  const validMatch = valCode.match(/VALID_V3_ARCHETYPES\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
  if (validMatch) {
    const validSet = new Set([...validMatch[1].matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]));
    const m1Manual = await fs.readFile(path.join(root, 'skills', 'yuanmou-ppt', 'references', 'm1-strategy-flatplan.md'), 'utf8');
    const m1ArchLine = m1Manual.match(/`archetype`（`([^`]+)`）/);
    if (m1ArchLine) {
      for (const a of m1ArchLine[1].split('|').map((s) => s.trim()).filter(Boolean)) {
        if (!validSet.has(a)) {
          issues.push(`G13a ghost archetype "${a}" in m1-strategy-flatplan.md is missing from VALID_V3_ARCHETYPES`);
        }
      }
    }
    const m2Code = await fs.readFile(path.join(root, 'packages', 'pptx-cli', 'src', 'm2-provider', 'index.mjs'), 'utf8');
    for (const m of m2Code.matchAll(/\barchetype\s*=\s*'([a-z0-9_]+)'/g)) {
      if (!validSet.has(m[1])) {
        issues.push(`G13a ghost archetype "${m[1]}" assigned in m2-provider/index.mjs is missing from VALID_V3_ARCHETYPES`);
      }
    }
  }

  // 13b) Single-source helper guards (zero copy-pasted gradient samplers, summary writers, or fidelity parsers)
  const singleSourceChecks = [
    {
      symbol: 'function sampleFillAtPoint',
      allowedRel: 'packages/pptx-core/src/color/eval.mjs',
      scanDirs: ['packages/pptx-core/src', 'packages/pptx-cli/src'],
    },
    {
      symbol: 'function sampleFillAtCanvasPoint',
      allowedRel: null,
      scanDirs: ['packages/pptx-core/src', 'packages/pptx-cli/src'],
    },
    {
      symbol: 'function writeAssetsSummaryMarkdown',
      allowedRel: 'packages/pptx-cli/src/shared/assets-summary.mjs',
      scanDirs: ['packages/pptx-cli/src'],
    },
    {
      symbol: 'function parseFidelityReport',
      allowedRels: new Set([
        'packages/pptx-cli/src/shared/fidelity-helpers.mjs',
        'packages/pptx-cli/src/m5-qa/index.mjs', // thin upstreamAttribution wrapper delegating to fidelity-helpers
      ]),
      scanDirs: ['packages/pptx-cli/src'],
    },
  ];
  const allSrcFiles = [];
  for (const relDir of ['packages/pptx-core/src', 'packages/pptx-cli/src']) {
    const absDir = path.join(root, relDir);
    if (existsSync(absDir)) allSrcFiles.push(...(await walkFiles(absDir)));
  }
  const srcJsFiles = allSrcFiles.filter((f) => f.endsWith('.mjs'));

  // 13c) Per-file line-count ratchet (frozen v1.0.0 baseline ceilings + 900L cap for all other/new files)
  const BASELINE_LINE_CAPS = {
    'packages/pptx-core/src/compiler/resolve.mjs': 2980,
    'packages/pptx-core/src/surgery/engine.mjs': 1840,
    'packages/pptx-core/src/backends/ooxml.mjs': 1780,
    'packages/pptx-core/src/surgery/mount.mjs': 1620,
    'packages/pptx-cli/src/m2-provider/sqlite-v2.mjs': 1600,
    'packages/pptx-core/src/surgery/extract-layout.mjs': 1350,
    'packages/pptx-cli/src/m2-provider/index.mjs': 1350,
    'packages/pptx-cli/src/m3-capsule/build-and-pack.mjs': 1350,
    'packages/pptx-core/src/compiler/macros.mjs': 1320,
    'packages/pptx-core/src/qa/gates.mjs': 1220,
    'packages/pptx-core/src/compiler/autofix.mjs': 1120,
    'packages/pptx-cli/src/vision/compare.mjs': 1080,
    'packages/pptx-cli/src/pdf/vector-extractor.mjs': 1000,
    'packages/pptx-cli/src/m2-provider/recsys.mjs': 920,
  };
  const DEAD_TRAP_RE = /caps\.hasHasLogic|lastLine\.heightPx\b|skeletonBrief\?\.parallelItemHint/;
  const TEST_CASE_LEAK_RE = /三大策划铁律|零折腾纯享快乐|跨学院混编分桌|内农大/;

  for (const f of srcJsFiles) {
    const rel = path.relative(root, f).replace(/\\/g, '/');
    const txt = await fs.readFile(f, 'utf8');
    const lineCount = txt.split('\n').length;
    const maxLines = BASELINE_LINE_CAPS[rel] ?? 900;
    if (lineCount > maxLines) {
      issues.push(`G13c bloat ratchet: ${rel} has ${lineCount} lines (cap: ${maxLines}L) — extract or simplify instead of piling on`);
    }
    for (const sc of singleSourceChecks) {
      const allowed = sc.allowedRels ? sc.allowedRels.has(rel) : (rel === sc.allowedRel);
      if (sc.scanDirs.some((d) => rel.startsWith(`${d}/`)) && txt.includes(sc.symbol) && !allowed) {
        issues.push(`G13b duplicate utility: "${sc.symbol}" defined in ${rel} (single source: ${sc.allowedRel || [...(sc.allowedRels || [])].join(', ') || 'FORBIDDEN'})`);
      }
    }
    const trapHit = txt.match(DEAD_TRAP_RE);
    if (trapHit) {
      issues.push(`G13d dead-field trap "${trapHit[0]}" detected in ${rel}`);
    }
    const leakHit = txt.match(TEST_CASE_LEAK_RE);
    if (leakHit) {
      issues.push(`G13d real test-case phrase "${leakHit[0]}" leaked into ${rel}`);
    }
  }

  // 13c/d/e for role manuals & SKILL.md: byte caps, zero real test-case leaks & cross-host neutrality (ADR-050 / ADR-052)
  const HOST_PRIVATE_PROMPT_RE = /\b(?:ask_question|read_file|send_message|define_subagent|invoke_subagent|image-generator|AskUserQuestion|SendMessage|TeamCreate|present_files|view_file|write_to_file|get_skill_resources)\b|file:\/\//;
  const skillMdPath = path.join(root, 'skills', 'yuanmou-ppt', 'SKILL.md');
  if (existsSync(skillMdPath)) {
    const skillTxt = await fs.readFile(skillMdPath, 'utf8');
    const hostHit = skillTxt.match(HOST_PRIVATE_PROMPT_RE);
    if (hostHit) {
      issues.push(`G13e host-specific prompt leak "${hostHit[0]}" in skills/yuanmou-ppt/SKILL.md (open-source manuals must stay host-agnostic)`);
    }
  }
  const refDir = path.join(root, 'skills', 'yuanmou-ppt', 'references');
  if (existsSync(refDir)) {
    for (const name of await fs.readdir(refDir)) {
      if (!name.endsWith('.md')) continue;
      const fp = path.join(refDir, name);
      const txt = await fs.readFile(fp, 'utf8');
      const bytes = Buffer.byteLength(txt, 'utf8');
      if (bytes > 9500) {
        issues.push(`G13c manual bloat: skills/yuanmou-ppt/references/${name} is ${bytes}B (> 9500B cap)`);
      }
      const leakHit = txt.match(TEST_CASE_LEAK_RE);
      if (leakHit) {
        issues.push(`G13d real test-case phrase "${leakHit[0]}" leaked into skills/yuanmou-ppt/references/${name}`);
      }
      const hostHit = txt.match(HOST_PRIVATE_PROMPT_RE);
      if (hostHit) {
        issues.push(`G13e host-specific prompt leak "${hostHit[0]}" in skills/yuanmou-ppt/references/${name} (open-source manuals must stay host-agnostic)`);
      }
    }
  }

  return issues;
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export async function runDevGate(opts = {}) {
  const root = opts.root ? path.resolve(opts.root) : REPO_ROOT;
  const full = Boolean(opts.full);
  const pushCheck = Boolean(opts.pushCheck);
  const skipMirrorCheck = Boolean(opts.skipMirrorCheck);

  const checks = [
    { id: 'G01', name: 'Zero npm deps & zero Python', fn: () => gate01ZeroDepsZeroPython(root) },
    ...(skipMirrorCheck ? [] : [{ id: 'G02', name: 'Dual-package mirror zero drift', fn: () => gate02PackageMirrorSync(root) }]),
    { id: 'G03', name: '6-role physical isolation & sqlite lock', fn: () => gate03FiveRolePhysicalIsolation(root) },
    { id: 'G04', name: 'Thin lazy CLI dispatcher (<150L)', fn: () => gate04ThinLazyDispatcher(root) },
    { id: 'G05', name: '@yuanmou/pptx-core 100% browser-isomorphic', fn: () => gate05BrowserIsomorphicCore(root) },
    { id: 'G06', name: 'Prompt lazy budgets & SKILL_DEV isolation', fn: () => gate06PromptBudgetsAndManuals(root) },
    { id: 'G07', name: 'Runtime subprocess zero node:sqlite (M0/M1/M4/M5)', fn: () => gate07RuntimeZeroSqlite(root) },
    ...(skipMirrorCheck ? [] : [{ id: 'G08', name: 'Version lock & skill-manifest SHA-256', fn: () => gate08VersionAndManifestSync(root) }]),
    { id: 'G09', name: 'Privacy, secrets & zero host paths', fn: () => gate09PrivacyAndSecrets(root) },
    { id: 'G10', name: 'Core anti-regression architectural invariants', fn: () => gate10AntiRegressionInvariants(root) },
    { id: 'G11', name: full ? '6-role test matrix + full test run' : '6-role test matrix completeness', fn: () => gate11TestMatrix(root, full) },
    ...(pushCheck ? [{ id: 'G12', name: 'Public GitHub account lock (YuanMouJun)', fn: () => gate12PublicRepoAccountLock(root) }] : []),
    { id: 'G13', name: 'Anti-hairball guard (enums, single-source, bloat ratchet, leaks)', fn: () => gate13AntiHairballGuard(root) },
  ];

  const t0 = Date.now();
  const results = [];
  for (const c of checks) {
    const ct0 = Date.now();
    const issues = await c.fn();
    results.push({
      id: c.id,
      name: c.name,
      passed: issues.length === 0,
      ms: Date.now() - ct0,
      issues,
    });
  }

  const failed = results.filter((r) => !r.passed);
  return {
    ok: failed.length === 0,
    passedCount: results.length - failed.length,
    totalCount: results.length,
    elapsedMs: Date.now() - t0,
    results,
  };
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  const { values } = parseArgs({
    options: {
      full: { type: 'boolean', default: false },
      'push-check': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  runDevGate({ full: values.full, pushCheck: values['push-check'] })
    .then((report) => {
      if (values.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`\n[yuanmou-ppt DEV GATE v1.0.0] ${report.passedCount}/${report.totalCount} gates passed (${report.elapsedMs}ms)`);
        for (const r of report.results) {
          const icon = r.passed ? '✔' : '✖';
          console.log(`  ${icon} ${r.id} ${r.name} (${r.ms}ms)`);
          for (const iss of r.issues) {
            console.log(`      → ${iss}`);
          }
        }
        if (!report.ok) {
          console.error('\n[DEV GATE BLOCKED] Fix the violations above before committing, pushing, or releasing.\n');
        }
      }
      if (!report.ok) process.exit(1);
    })
    .catch((err) => {
      console.error(`[DEV GATE ERROR] ${err.message}`);
      process.exit(1);
    });
}
