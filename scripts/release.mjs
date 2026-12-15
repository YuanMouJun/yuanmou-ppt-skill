#!/usr/bin/env node
// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
// Atomic Release & Dual-ZIP Verification Pipeline (v2.0):
// Prevents stale `.zip` bundles, version drift, Python/Node-leak regressions, privacy leaks, or missing GitHub Release assets.
//
// Usage:
//   1) Full release (bump + sync + manifest + test + dual zip + audit + commit/tag/push + GH release + CDN purge):
//      npm run release -- --version 2.0.0 --highlights "本次更新亮点..."
//   2) Rebuild, cryptographically verify both ZIPs & sync current GitHub Release asset:
//      npm run release:sync
//   3) Pre-push / CI verification gate (no git commit or remote push):
//      npm run release:verify

import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { generateSkillManifest } from "./sync_skill_manifest.mjs";
import { syncSkillPackages } from "./sync_skill_packages.mjs";
import { runDevGate } from "./dev_gate.mjs";
import { readZip } from "../packages/pptx-core/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const UTF8_DECODER = new TextDecoder("utf-8");

function sha256Bytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function decodeText(bytes) {
  return bytes ? UTF8_DECODER.decode(bytes) : "";
}

function splitBilingualHighlights(rawHighlights) {
  const trimmed = String(rawHighlights || "").trim();
  if (!trimmed) {
    return {
      en: "Engine, layout fidelity, and cross-lingual workflow improvements.",
      zh: "引擎能力、版式还原精度与跨语言工作流升级。",
    };
  }
  if (trimmed.includes(" | ")) {
    const [enPart, ...zhRest] = trimmed.split(" | ");
    return {
      en: enPart.trim() || trimmed,
      zh: zhRest.join(" | ").trim() || enPart.trim(),
    };
  }
  return { en: trimmed, zh: trimmed };
}

function buildReleaseTitle(tag, rawHighlights) {
  const { en } = splitBilingualHighlights(rawHighlights);
  const headline = en.length > 96 ? `${en.slice(0, 93).trimEnd()}...` : en;
  return `${tag} — ${headline}`;
}

function buildReleaseNotes(targetVersion, rawHighlights) {
  const { en, zh } = splitBilingualHighlights(rawHighlights);
  return [
    `## What's New in v${targetVersion}`,
    "",
    `- ${en}`,
    "",
    "### Quick Install & Bundle Assets",
    "- **CLI (Claude Code / Cursor / Codex / Antigravity / OpenClaw)**: `npx skills add YuanMouJun/yuanmou-ppt-skill`",
    "- **`yuanmou-ppt-skill.zip`**: Self-contained universal v2.0 skill bundle (pure Node.js >=22.5 ESM, 0 npm deps, 0 Python, browser-isomorphic `@yuanmou/pptx-core`).",
    "- **`yuanmou-ppt-gemini-skill.zip`**: Lightweight (~20 KB) bundle specifically for **Gemini Desktop** & resource-injected sandbox clients (zero context compaction; 1-step persistent runtime cache bootstrap).",
    "",
    "---",
    "",
    `## v${targetVersion} 更新内容（简体中文）`,
    "",
    `- ${zh}`,
    "",
    "### 安装与附件说明",
    "- **命令行一键安装**：`npx skills add YuanMouJun/yuanmou-ppt-skill`",
    "- **`yuanmou-ppt-skill.zip`**：全端自包含 v2.0 技能包（纯 Node.js >=22.5 原生 ESM、0 第三方 npm 依赖、0 Python、`@yuanmou/pptx-core` 100% 浏览器同构）。",
    "- **`yuanmou-ppt-gemini-skill.zip`**：**Gemini 桌面端专用轻量技能包（~20 KB）**，仅含核心路由与参考手册，首次运行自动一键拉取官方引擎到本地持久缓存。",
  ].join("\n");
}

function runChecked(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: opts.capture ? "pipe" : "inherit",
    ...opts,
  });
  if (res.status !== 0) {
    const detail = opts.capture ? `\n${res.stderr || res.stdout}` : "";
    throw new Error(`Command failed (${cmd} ${args.join(" ")}): exit ${res.status}${detail}`);
  }
  return res;
}

async function walkFiles(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
    if (ent.name === ".git" || ent.name === "node_modules" || ent.name === "dist" || ent.name === ".DS_Store") {
      continue;
    }
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) await walkFiles(full, acc);
    else if (ent.isFile()) acc.push(full);
  }
  return acc;
}

async function runArchitectureIntegrityGate(expectedVersion) {
  // 1) Zero Python files across active v2.0 directories
  const scanDirs = ["packages/pptx-core", "packages/pptx-cli", "skills/yuanmou-ppt", "scripts", "tests"];
  const pyFiles = [];
  for (const rel of scanDirs) {
    const files = await walkFiles(path.join(REPO_ROOT, rel));
    for (const f of files) {
      if (f.endsWith(".py") || f.endsWith(".pyc")) {
        pyFiles.push(path.relative(REPO_ROOT, f));
      }
    }
  }
  if (pyFiles.length > 0) {
    throw new Error(`[ARCHITECTURE GATE BLOCKED] Zero-Python red line violated:\n${pyFiles.join("\n")}`);
  }

  // 2) @yuanmou/pptx-core 100% browser-isomorphic check
  const coreFiles = await walkFiles(path.join(REPO_ROOT, "packages", "pptx-core"));
  const coreViolations = [];
  for (const f of coreFiles) {
    if (!f.endsWith(".mjs") && !f.endsWith(".js")) continue;
    const src = await fs.readFile(f, "utf8");
    const rel = path.relative(REPO_ROOT, f);
    if (/\bfrom\s+["']node:/.test(src) || /\bimport\s*\(\s*["']node:/.test(src)) {
      coreViolations.push(`${rel}: forbidden node:* import`);
    }
    if (/\bBuffer\s*\./.test(src) || /\bnew\s+Buffer\b/.test(src)) {
      coreViolations.push(`${rel}: forbidden Node Buffer usage`);
    }
    if (/\bprocess\.(?:env|argv|cwd|exit|platform|versions)\b/.test(src)) {
      coreViolations.push(`${rel}: forbidden process.* usage`);
    }
  }
  if (coreViolations.length > 0) {
    throw new Error(`[ISOMORPHIC GATE BLOCKED] packages/pptx-core must be 100% browser-isomorphic:\n${coreViolations.join("\n")}`);
  }

  // 3) Version consistency across root + dual packages + SKILL.md
  for (const sub of ["pptx-core", "pptx-cli"]) {
    const subPkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, "packages", sub, "package.json"), "utf8"));
    if (subPkg.version !== expectedVersion) {
      throw new Error(`packages/${sub}/package.json version mismatch: expected ${expectedVersion}, got ${subPkg.version}`);
    }
  }
}

async function runPrivacyGate() {
  const res = spawnSync(
    "git",
    [
      "grep",
      "--untracked",
      "-n",
      "-iE",
      "gdrive|google.?drive|Nelson-zhou|/Users/",
      "--",
      "packages/pptx-core",
      "packages/pptx-cli",
      "skills/yuanmou-ppt",
      "scripts",
      ":(exclude)scripts/release.mjs",
      ":(exclude)scripts/dev_gate.mjs",
    ],
    { cwd: REPO_ROOT, encoding: "utf8" }
  );
  if (res.status === 0 && res.stdout.trim()) {
    throw new Error(`[PRIVACY GATE BLOCKED] Sensitive or hardcoded local path detected:\n${res.stdout}`);
  }
}

async function verifyUniversalSkillZip(zipPath, expectedVersion) {
  if (!existsSync(zipPath)) {
    throw new Error(`Missing universal skill ZIP: ${zipPath}`);
  }
  const rawZip = await fs.readFile(zipPath);
  if (rawZip.length < 50 * 1024) {
    throw new Error(`Universal skill ZIP suspiciously small (${rawZip.length} bytes)`);
  }
  const entries = await readZip(new Uint8Array(rawZip.buffer, rawZip.byteOffset, rawZip.byteLength));

  for (const name of entries.keys()) {
    if (name.endsWith(".py") || name.endsWith(".pyc") || name.endsWith(".local.mjs") || /(^|\/)SKILL_DEV\.md$/i.test(name)) {
      throw new Error(`yuanmou-ppt-skill.zip contains forbidden file: ${name}`);
    }
  }

  const manifestBytes = entries.get("yuanmou-ppt/skill-manifest.json");
  if (!manifestBytes) {
    throw new Error("yuanmou-ppt-skill.zip missing yuanmou-ppt/skill-manifest.json");
  }
  const manifest = JSON.parse(decodeText(manifestBytes));
  if (manifest.version !== expectedVersion) {
    throw new Error(
      `yuanmou-ppt-skill.zip manifest version mismatch: expected ${expectedVersion}, got ${manifest.version}`
    );
  }

  const skillMd = decodeText(entries.get("yuanmou-ppt/SKILL.md"));
  const fmVer = skillMd.match(/^version:\s*([^\r\n]+)/m)?.[1]?.trim();
  if (fmVer !== expectedVersion) {
    throw new Error(`yuanmou-ppt-skill.zip SKILL.md version mismatch: expected ${expectedVersion}, got ${fmVer}`);
  }

  for (const sub of ["pptx-core", "pptx-cli"]) {
    const subPkgText = decodeText(entries.get(`yuanmou-ppt/packages/${sub}/package.json`));
    if (!subPkgText) {
      throw new Error(`yuanmou-ppt-skill.zip missing yuanmou-ppt/packages/${sub}/package.json`);
    }
    const subPkg = JSON.parse(subPkgText);
    if (subPkg.version !== expectedVersion) {
      throw new Error(`yuanmou-ppt-skill.zip packages/${sub} version mismatch: expected ${expectedVersion}, got ${subPkg.version}`);
    }
  }

  for (const [relPath, expectedSha] of Object.entries(manifest.files || {})) {
    const fileBytes = entries.get(`yuanmou-ppt/${relPath}`);
    if (!fileBytes) {
      throw new Error(`yuanmou-ppt-skill.zip missing file listed in skill-manifest: ${relPath}`);
    }
    const actualSha = sha256Bytes(fileBytes);
    if (actualSha !== expectedSha) {
      throw new Error(`yuanmou-ppt-skill.zip SHA-256 mismatch on ${relPath}`);
    }
  }

  return {
    zipPath,
    bytes: rawZip.length,
    sha256: sha256Bytes(rawZip),
    entryCount: entries.size,
  };
}

async function verifyGeminiSkillZip(zipPath, expectedVersion) {
  if (!existsSync(zipPath)) {
    throw new Error(`Missing Gemini lightweight skill ZIP: ${zipPath}`);
  }
  const rawZip = await fs.readFile(zipPath);
  if (rawZip.length < 5 * 1024 || rawZip.length > 96 * 1024) {
    throw new Error(`Gemini ZIP size (${rawZip.length} bytes) out of expected lightweight range (5KB..96KB)`);
  }
  const entries = await readZip(new Uint8Array(rawZip.buffer, rawZip.byteOffset, rawZip.byteLength));
  const fileNames = [...entries.keys()].filter((k) => !k.endsWith("/"));
  for (const name of fileNames) {
    if (!name.startsWith("yuanmou-ppt/") || !name.endsWith(".md")) {
      throw new Error(`Gemini lightweight ZIP must contain ONLY yuanmou-ppt/*.md docs, found: ${name}`);
    }
    if (/custom-providers/i.test(name) || /(^|\/)SKILL_DEV\.md$/i.test(name)) {
      throw new Error(`Gemini public ZIP must not contain forbidden/private file: ${name}`);
    }
  }
  const skillMd = decodeText(entries.get("yuanmou-ppt/SKILL.md"));
  const fmVer = skillMd.match(/^version:\s*([^\r\n]+)/m)?.[1]?.trim();
  if (fmVer !== expectedVersion) {
    throw new Error(`Gemini ZIP SKILL.md version mismatch: expected ${expectedVersion}, got ${fmVer}`);
  }
  if (!skillMd.includes(`/releases/download/v${expectedVersion}/yuanmou-ppt-skill.zip`)) {
    throw new Error(`Gemini ZIP SKILL.md bootstrap URL missing v${expectedVersion}`);
  }
  if (/gdrive|google.?drive|\/Users\//i.test(skillMd)) {
    throw new Error("Gemini public ZIP SKILL.md failed privacy check");
  }
  return {
    zipPath,
    bytes: rawZip.length,
    sha256: sha256Bytes(rawZip),
    entryCount: fileNames.length,
  };
}

async function installGitHooks() {
  const hooksDir = path.join(REPO_ROOT, ".git", "hooks");
  if (!existsSync(hooksDir)) return { preCommit: false, prePush: false };

  const preCommitPath = path.join(hooksDir, "pre-commit");
  const preCommitScript = `#!/usr/bin/env sh
# Auto-generated by scripts/release.mjs: enforces SKILL_DEV.md G01-G11 dev gate before every commit.
set -e
if [ "$YUANMOU_SKIP_DEVGATE" = "1" ]; then
  exit 0
fi
echo "[yuanmou-ppt pre-commit] Running SKILL_DEV.md G01-G11 dev gate..."
node scripts/dev_gate.mjs
`;
  await fs.writeFile(preCommitPath, preCommitScript, { encoding: "utf8", mode: 0o755 });
  await fs.chmod(preCommitPath, 0o755);

  const prePushPath = path.join(hooksDir, "pre-push");
  const prePushScript = `#!/usr/bin/env sh
# Auto-generated by scripts/release.mjs: enforces G01-G12 (incl. YuanMouJun account lock), manifest sync & dual-ZIP verification.
set -e
if [ "$YUANMOU_SKIP_PREPUSH" = "1" ]; then
  exit 0
fi
echo "[yuanmou-ppt pre-push] Running SKILL_DEV.md G01-G12 dev gate + dual-ZIP verification..."
node scripts/dev_gate.mjs --push-check
node scripts/release.mjs --verify-only --skip-tests
if ! git diff --quiet -- skills/yuanmou-ppt/skill-manifest.json skills/yuanmou-ppt/SKILL.md; then
  echo "[PRE-PUSH BLOCKED] skill-manifest.json or version metadata was out of sync and has just been refreshed."
  echo 'Please commit the updated manifest (or use npm run release -- --version X.Y.Z --highlights "...") and push again.'
  exit 1
fi
`;
  await fs.writeFile(prePushPath, prePushScript, { encoding: "utf8", mode: 0o755 });
  await fs.chmod(prePushPath, 0o755);
  return { preCommit: preCommitPath, prePush: prePushPath };
}

async function main() {
  const { values } = parseArgs({
    allowNegative: true,
    options: {
      version: { type: "string" },
      highlights: { type: "string" },
      notes: { type: "string" },
      "verify-only": { type: "boolean", default: false },
      "sync-gh-release": { type: "boolean", default: false },
      "install-hooks": { type: "boolean", default: false },
      "skip-tests": { type: "boolean", default: false },
    },
  });

  if (values["install-hooks"]) {
    const installed = await installGitHooks();
    console.log(JSON.stringify({ ok: true, installedHooks: installed }, null, 2));
    return;
  }

  const pkgPath = path.join(REPO_ROOT, "package.json");
  const pkg = JSON.parse(await fs.readFile(pkgPath, "utf8"));

  const isFullPublish = Boolean(values.version && !values["verify-only"]);
  if (values.version) {
    const cleanVer = values.version.trim().replace(/^[vV]/, "");
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(cleanVer)) {
      throw new Error(`Invalid --version "${values.version}". Expected semver X.Y.Z`);
    }
    pkg.version = cleanVer;
  }
  if (values.highlights !== undefined) {
    pkg.latestHighlights = values.highlights.trim();
  }
  if (values.version || values.highlights !== undefined) {
    await fs.writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  }

  const targetVersion = pkg.version;

  // 1) Sync sub-package versions first, mirror dual packages into `skills/yuanmou-ppt/packages/`, then seal `skill-manifest.json`
  for (const subPkg of ["pptx-core", "pptx-cli"]) {
    const subPkgPath = path.join(REPO_ROOT, "packages", subPkg, "package.json");
    if (existsSync(subPkgPath)) {
      const subPkgJson = JSON.parse(await fs.readFile(subPkgPath, "utf8"));
      if (subPkgJson.version !== targetVersion) {
        subPkgJson.version = targetVersion;
        await fs.writeFile(subPkgPath, `${JSON.stringify(subPkgJson, null, 2)}\n`, "utf8");
      }
    }
  }
  await syncSkillPackages();
  await generateSkillManifest({ purgeCdn: false });

  // 2) Full Executable Dev Gate (G01-G11, + G12 YuanMouJun account lock on publish) + Legacy Integrity & Privacy gates
  const gateReport = await runDevGate({ full: false, pushCheck: isFullPublish });
  if (!gateReport.ok) {
    const details = gateReport.results
      .filter((r) => !r.passed)
      .map((r) => `${r.id} (${r.name}):\n  - ${r.issues.join("\n  - ")}`)
      .join("\n");
    throw new Error(`[DEV GATE BLOCKED]\n${details}`);
  }
  await runArchitectureIntegrityGate(targetVersion);
  await runPrivacyGate();

  // 3) Run full native node:test suite (unless `--verify-only --skip-tests`)
  if (!values["skip-tests"]) {
    const testDir = path.join(REPO_ROOT, "tests");
    const testFiles = (await fs.readdir(testDir))
      .filter((f) => f.endsWith(".test.mjs"))
      .sort()
      .map((f) => path.join("tests", f));
    if (testFiles.length === 0) {
      throw new Error("No tests/*.test.mjs files found");
    }
    runChecked(process.execPath, ["--test", ...testFiles]);
  }

  // 4) Rebuild BOTH v2.0 ZIP bundles (`yuanmou-ppt-skill.zip` + `yuanmou-ppt-gemini-skill.zip`)
  runChecked(process.execPath, ["scripts/pack_zip.mjs"], { capture: true });
  runChecked(process.execPath, ["scripts/pack_gemini_skill.mjs"], { capture: true });

  // 5) Cryptographically & structurally audit BOTH ZIP bundles in memory via @yuanmou/pptx-core
  const universalZipPath = path.join(REPO_ROOT, "dist", "yuanmou-ppt-skill.zip");
  const geminiZipPath = path.join(REPO_ROOT, "dist", "yuanmou-ppt-gemini-skill.zip");
  const universalInfo = await verifyUniversalSkillZip(universalZipPath, targetVersion);
  const geminiInfo = await verifyGeminiSkillZip(geminiZipPath, targetVersion);

  // 6) Optional: upload/refresh `yuanmou-ppt-skill.zip` + `yuanmou-ppt-gemini-skill.zip` onto existing GitHub Release `vX.Y.Z` + purge CDN
  if (values["sync-gh-release"]) {
    const dirtyCheck = spawnSync("git", ["status", "--porcelain"], { cwd: REPO_ROOT, encoding: "utf8" });
    if (dirtyCheck.status !== 0 || dirtyCheck.stdout.trim()) {
      throw new Error(
        `[RELEASE SYNC BLOCKED] Working tree has uncommitted changes:\n${dirtyCheck.stdout}\n` +
          `Commit & push first, or use \`npm run release -- --version X.Y.Z --highlights "..."\`.`
      );
    }
    const authCheck = runChecked("gh", ["api", "user", "--jq", ".login"], { capture: true });
    if (authCheck.stdout.trim() !== "YuanMouJun") {
      throw new Error(`Expected active gh account "YuanMouJun", got "${authCheck.stdout.trim()}"`);
    }
    const tag = `v${targetVersion}`;
    runChecked("gh", [
      "release",
      "upload",
      tag,
      universalZipPath,
      geminiZipPath,
      "--clobber",
      "--repo",
      "YuanMouJun/yuanmou-ppt-skill",
    ]);
    await generateSkillManifest({ purgeCdn: true });
  }

  // 7) Full atomic release (`--version X.Y.Z`): commit -> push -> GitHub Release with ZIPs -> CDN purge
  let publishedReleaseUrl = null;
  if (isFullPublish) {
    const authCheck = runChecked("gh", ["api", "user", "--jq", ".login"], { capture: true });
    if (authCheck.stdout.trim() !== "YuanMouJun") {
      throw new Error(`Expected active gh account "YuanMouJun", got "${authCheck.stdout.trim()}"`);
    }
    const tag = `v${targetVersion}`;
    runChecked("git", ["add", "-A"]);
    const diffCached = spawnSync("git", ["diff", "--cached", "--quiet"], { cwd: REPO_ROOT });
    if (diffCached.status !== 0) {
      runChecked("git", ["commit", "-m", `chore(release): v${targetVersion} — ${pkg.latestHighlights || "release"}`]);
    }
    runChecked("git", ["push", "origin", "main"], { env: { ...process.env, YUANMOU_SKIP_PREPUSH: "1" } });

    const releaseNotes = values.notes || buildReleaseNotes(targetVersion, pkg.latestHighlights);

    const existingRel = spawnSync("gh", ["release", "view", tag, "--repo", "YuanMouJun/yuanmou-ppt-skill"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    if (existingRel.status === 0) {
      runChecked("gh", [
        "release",
        "upload",
        tag,
        universalZipPath,
        geminiZipPath,
        "--clobber",
        "--repo",
        "YuanMouJun/yuanmou-ppt-skill",
      ]);
    } else {
      runChecked("gh", [
        "release",
        "create",
        tag,
        universalZipPath,
        geminiZipPath,
        "--repo",
        "YuanMouJun/yuanmou-ppt-skill",
        "--target",
        "main",
        "--title",
        buildReleaseTitle(tag, pkg.latestHighlights),
        "--notes",
        releaseNotes,
        "--latest",
      ]);
    }
    publishedReleaseUrl = `https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/tag/${tag}`;
    await generateSkillManifest({ purgeCdn: true });
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        version: targetVersion,
        universalZip: {
          kb: Number((universalInfo.bytes / 1024).toFixed(1)),
          sha256: universalInfo.sha256.slice(0, 16),
          entries: universalInfo.entryCount,
        },
        geminiLightweightZip: {
          kb: Number((geminiInfo.bytes / 1024).toFixed(1)),
          sha256: geminiInfo.sha256.slice(0, 16),
          entries: geminiInfo.entryCount,
        },
        publishedReleaseUrl,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
