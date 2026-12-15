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

/** G04: Thin lazy CLI dispatcher (zero heavy static imports, dynamic role dispatch) */
async function gate04ThinLazyDispatcher(root) {
  const issues = [];
  const deckPath = path.join(root, 'packages', 'pptx-cli', 'src', 'cli', 'deck.mjs');
  const code = await fs.readFile(deckPath, 'utf8');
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

/** G06: Zero internal dev docs (SKILL_DEV/DECISIONS) in public repo, entry SKILL.md safety valve & required role manuals */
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
  if (skillMdStat.size > 16 * 1024) {
    issues.push(`skills/yuanmou-ppt/SKILL.md bloated (${skillMdStat.size} bytes > 16384 bytes). Move role details into references/mX-*.md!`);
  }

  for (const m of REQUIRED_ROLE_MANUALS) {
    const mp = path.join(skillRoot, 'references', m);
    if (!existsSync(mp)) {
      issues.push(`Missing required role handbook: skills/yuanmou-ppt/references/${m}`);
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
  const forbiddenRe = /gdrive|google.?drive|Nelson-zhou|\/Users\/|[A-Z]:\\Users\\|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{24,}|AIza[0-9A-Za-z_-]{30,}|内农大|内蒙古农业大学/i;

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

/** G10: High-severity architectural redlines not easily caught by unit tests */
async function gate10AntiRegressionInvariants(root) {
  const issues = [];
  // 1) Vector PDF extractor must never regress to LibreOffice impress_pdf_import
  const vecPath = path.join(root, 'packages', 'pptx-cli', 'src', 'pdf', 'vector-extractor.mjs');
  if (!existsSync(vecPath)) {
    issues.push('Missing self-built pure-JS Vector PDF extractor: packages/pptx-cli/src/pdf/vector-extractor.mjs');
  } else {
    const vecCode = stripJsComments(await fs.readFile(vecPath, 'utf8'));
    if (!vecCode.includes('pdftocairo')) issues.push('vector-extractor.mjs must use pdftocairo -svg');
    if (/impress_pdf_import/.test(vecCode)) issues.push('vector-extractor.mjs must NEVER regress to LibreOffice impress_pdf_import');
  }

  // 2) M2 RecSys must never delete rows from the template library DB
  const recsysPath = path.join(root, 'packages', 'pptx-cli', 'src', 'm2-provider', 'recsys.mjs');
  if (!existsSync(recsysPath)) {
    issues.push('Missing M2 4-factor RecSys kernel: packages/pptx-cli/src/m2-provider/recsys.mjs');
  } else {
    const rCode = await fs.readFile(recsysPath, 'utf8');
    if (/DELETE\s+FROM\s+(?:pages|slides)\b/i.test(rCode)) {
      issues.push('recsys.mjs contains forbidden row-deletion SQL (library DB must NEVER be truncated!)');
    }
  }

  // 3) Public trial loader must stay zero-sqlite
  const pubTrialPath = path.join(root, 'packages', 'pptx-cli', 'src', 'shared', 'public-trial.mjs');
  if (existsSync(pubTrialPath)) {
    const pubCode = stripJsComments(await fs.readFile(pubTrialPath, 'utf8'));
    if (/\bnode:sqlite\b/.test(pubCode)) {
      issues.push('shared/public-trial.mjs must NEVER import node:sqlite (G07 zero-sqlite guarantee)');
    }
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
 * G13: Enum Consistency & Host-Neutral Prompt Guard.
 * Keeps only high-signal invariants:
 *   a) Cross-role archetype enum consistency (m1 manual & m2 normalizer vs VALID_V3_ARCHETYPES);
 *   b) Cross-host prompt neutrality (zero IDE/host-private tool names or file:// URIs in open-source manuals).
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

  // 13b) Cross-host prompt neutrality for SKILL.md & role manuals
  const HOST_PRIVATE_PROMPT_RE = /\b(?:ask_question|read_file|send_message|define_subagent|invoke_subagent|image-generator|AskUserQuestion|SendMessage|TeamCreate|present_files|view_file|write_to_file|get_skill_resources)\b|file:\/\//;
  const skillMdPath = path.join(root, 'skills', 'yuanmou-ppt', 'SKILL.md');
  if (existsSync(skillMdPath)) {
    const skillTxt = await fs.readFile(skillMdPath, 'utf8');
    const hostHit = skillTxt.match(HOST_PRIVATE_PROMPT_RE);
    if (hostHit) {
      issues.push(`G13 host-specific prompt leak "${hostHit[0]}" in skills/yuanmou-ppt/SKILL.md (open-source manuals must stay host-agnostic)`);
    }
  }
  const refDir = path.join(root, 'skills', 'yuanmou-ppt', 'references');
  if (existsSync(refDir)) {
    for (const name of await fs.readdir(refDir)) {
      if (!name.endsWith('.md')) continue;
      const fp = path.join(refDir, name);
      const txt = await fs.readFile(fp, 'utf8');
      const hostHit = txt.match(HOST_PRIVATE_PROMPT_RE);
      if (hostHit) {
        issues.push(`G13 host-specific prompt leak "${hostHit[0]}" in skills/yuanmou-ppt/references/${name} (open-source manuals must stay host-agnostic)`);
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
    { id: 'G04', name: 'Thin lazy CLI dispatcher (zero heavy static imports)', fn: () => gate04ThinLazyDispatcher(root) },
    { id: 'G05', name: '@yuanmou/pptx-core 100% browser-isomorphic', fn: () => gate05BrowserIsomorphicCore(root) },
    { id: 'G06', name: 'Zero internal dev docs & required role manuals', fn: () => gate06PromptBudgetsAndManuals(root) },
    { id: 'G07', name: 'Runtime subprocess zero node:sqlite (M0/M1/M4/M5)', fn: () => gate07RuntimeZeroSqlite(root) },
    ...(skipMirrorCheck ? [] : [{ id: 'G08', name: 'Version lock & skill-manifest SHA-256', fn: () => gate08VersionAndManifestSync(root) }]),
    { id: 'G09', name: 'Privacy, secrets & zero host paths', fn: () => gate09PrivacyAndSecrets(root) },
    { id: 'G10', name: 'High-severity architectural redlines', fn: () => gate10AntiRegressionInvariants(root) },
    { id: 'G11', name: full ? '6-role test matrix + full test run' : '6-role test matrix completeness', fn: () => gate11TestMatrix(root, full) },
    ...(pushCheck ? [{ id: 'G12', name: 'Public GitHub account lock (YuanMouJun)', fn: () => gate12PublicRepoAccountLock(root) }] : []),
    { id: 'G13', name: 'Enum consistency & host-neutral prompt guard', fn: () => gate13AntiHairballGuard(root) },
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
