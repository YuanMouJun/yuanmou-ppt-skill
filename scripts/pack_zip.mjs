#!/usr/bin/env node
// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
// Builds a self-contained `dist/yuanmou-ppt-skill.zip` for one-click drag-and-drop import into
// OpenClaw, ClawHub, Trae, Qoder, CodeBuddy, Claude Code, Codex, and Cursor.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { generateSkillManifest } from "./sync_skill_manifest.mjs";
import { syncSkillPackages } from "./sync_skill_packages.mjs";
import { writeZip } from "../packages/pptx-core/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

async function writeZipCrossPlatform(stageRoot, rootFolderName, outZip) {
  await fs.rm(outZip, { force: true });
  const zipRes = spawnSync("zip", ["-rq", outZip, rootFolderName], {
    cwd: stageRoot,
    encoding: "utf8",
  });
  if (zipRes.status === 0) return;

  // Fallback for Windows / environments without `zip` CLI: pure Node.js PKZIP builder
  const entries = [];
  async function walk(curDir) {
    for (const ent of await fs.readdir(curDir, { withFileTypes: true })) {
      const full = path.join(curDir, ent.name);
      if (ent.isDirectory()) await walk(full);
      else if (ent.isFile()) {
        entries.push({
          name: path.relative(stageRoot, full).split(path.sep).join("/"),
          data: await fs.readFile(full),
        });
      }
    }
  }
  await walk(path.join(stageRoot, rootFolderName));
  await fs.writeFile(outZip, await writeZip(entries));
}

async function copyClean(src, dest) {
  await fs.cp(src, dest, {
    recursive: true,
    filter: (p) => {
      const base = path.basename(p);
      return base !== ".DS_Store" && base !== "__pycache__" && !base.endsWith(".pyc") && !base.endsWith(".py") && !base.endsWith(".local.mjs");
    },
  });
}

async function main() {
  await syncSkillPackages();
  await generateSkillManifest();
  const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
  const distDir = path.join(REPO_ROOT, "dist");
  await fs.mkdir(distDir, { recursive: true });
  const outZip = path.join(distDir, "yuanmou-ppt-skill.zip");

  const stageRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ym_pack_zip_"));
  const bundleDir = path.join(stageRoot, "yuanmou-ppt");
  try {
    await copyClean(path.join(REPO_ROOT, "skills", "yuanmou-ppt"), bundleDir);
    await writeZipCrossPlatform(stageRoot, "yuanmou-ppt", outZip);

    const st = await fs.stat(outZip);
    console.log(
      JSON.stringify(
        {
          ok: true,
          version: pkg.version,
          zipPath: outZip,
          bytes: st.size,
          kb: Number((st.size / 1024).toFixed(1)),
        },
        null,
        2
      )
    );
  } finally {
    await fs.rm(stageRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
