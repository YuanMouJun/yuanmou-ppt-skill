#!/usr/bin/env node
// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
// Builds a clean, lightweight (~20 KB) `dist/yuanmou-ppt-gemini-skill.zip` specifically for
// Gemini Desktop and resource-injected sandbox clients whose skill uploader dumps all files into
// context as text. Holds ONLY `SKILL.md` + `references/*.md` (zero source bloat, zero private hooks),
// and bootstraps the official release runtime in 1 single `curl + unzip` command into a persistent cache.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { buildZipBuffer } from "../packages/pptx-kit/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

async function writeZipCrossPlatform(stageRoot, rootFolderName, outZip) {
  await fs.rm(outZip, { force: true });
  const zipRes = spawnSync("zip", ["-rq", outZip, rootFolderName], {
    cwd: stageRoot,
    encoding: "utf8",
  });
  if (zipRes.status === 0) return;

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
  await fs.writeFile(outZip, buildZipBuffer(entries));
}

function buildGeminiBootstrapBlock(version) {
  const verTag = `v${version}`;
  const zipTmp = `/tmp/ym_${version.replace(/\./g, "")}.zip`;
  const ghUrl = `https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/${verTag}/yuanmou-ppt-skill.zip`;
  const cnUrl = `https://ghfast.top/${ghUrl}`;
  return [
    `> **Gemini Desktop 1-Step Zero-Bloat Runtime Bootstrap (EXECUTE FIRST — NEVER unpack 35 files via \`write_to_file\`!)**:`,
    `> This lightweight Skill bundle intentionally holds ONLY \`SKILL.md\` + \`references/*.md\` (~20 KB) so \`get_skill_resources\` never triggers context compaction.`,
    `> Run this **single shell command** once per sandbox (cached persistently under \`$HOME/.yuanmou-ppt-runtime/${verTag}/\` and reused in 0s on future tasks):`,
    `> \`\`\`bash`,
    `> SKILL_DIR="$HOME/.yuanmou-ppt-runtime/${verTag}/yuanmou-ppt"`,
    `> if [ ! -f "$SKILL_DIR/scripts/deck_cli.mjs" ]; then`,
    `>   mkdir -p "$HOME/.yuanmou-ppt-runtime/${verTag}"`,
    `>   (curl -fsSL "${ghUrl}" -o ${zipTmp} || curl -fsSL "${cnUrl}" -o ${zipTmp}) && unzip -qo ${zipTmp} -d "$HOME/.yuanmou-ppt-runtime/${verTag}" && rm -f ${zipTmp}`,
    `> fi`,
    `> \`\`\``,
    `> From then on, use \`"$SKILL_DIR"\` as \`<SKILL_DIR>\` directly (\`node "$SKILL_DIR/scripts/deck_cli.mjs" check-env\`). If network download is blocked by sandbox, ask the user to connect an unpacked local \`yuanmou-ppt/\` folder (from \`yuanmou-ppt-skill.zip\`)—**NEVER** rewrite or stub \`kit.mjs\`, \`deck_cli.mjs\`, \`finalizer.mjs\`, or \`ooxml_renderer.py\`.`,
  ].join("\n");
}

async function main() {
  const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
  const version = pkg.version;
  const distDir = path.join(REPO_ROOT, "dist");
  await fs.mkdir(distDir, { recursive: true });
  const outZip = path.join(distDir, "yuanmou-ppt-gemini-skill.zip");

  const srcSkillDir = path.join(REPO_ROOT, "skills", "yuanmou-ppt");
  const rawSkillMd = await fs.readFile(path.join(srcSkillDir, "SKILL.md"), "utf8");
  const marker = "> **Core Contract**:";
  if (!rawSkillMd.includes(marker)) {
    throw new Error(`skills/yuanmou-ppt/SKILL.md missing expected marker "${marker}"`);
  }
  const geminiSkillMd = rawSkillMd.replace(marker, `${buildGeminiBootstrapBlock(version)}\n\n${marker}`);

  const stageRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ym_pack_gemini_"));
  const bundleDir = path.join(stageRoot, "yuanmou-ppt");
  try {
    await fs.mkdir(path.join(bundleDir, "references"), { recursive: true });
    await fs.writeFile(path.join(bundleDir, "SKILL.md"), geminiSkillMd, "utf8");
    const refDir = path.join(srcSkillDir, "references");
    for (const ent of await fs.readdir(refDir, { withFileTypes: true })) {
      if (ent.isFile() && ent.name.endsWith(".md")) {
        await fs.copyFile(path.join(refDir, ent.name), path.join(bundleDir, "references", ent.name));
      }
    }

    await writeZipCrossPlatform(stageRoot, "yuanmou-ppt", outZip);
    const st = await fs.stat(outZip);
    console.log(
      JSON.stringify(
        {
          ok: true,
          version,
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
