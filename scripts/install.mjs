#!/usr/bin/env node
// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
// Multi-Agent Skill Installer for Claude Code, Codex, Cursor, and Antigravity

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { checkEnvironment as probeV2Env } from "../packages/pptx-cli/src/render/pipeline.mjs";
import { syncSkillPackages } from "./sync_skill_packages.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

async function getKitVersion() {
  const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
  return pkg.version;
}

function checkEnvironment() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 5)) {
    throw new Error(`Node.js >= 22.5 is required (current: v${process.versions.node}).`);
  }
  const env = probeV2Env();
  const missing = [];
  if (!env.tools.soffice) missing.push("LibreOffice (soffice)");
  if (!env.tools.pdftoppm) missing.push("Poppler (pdftoppm)");
  if (missing.length > 0) {
    console.warn(
      `[INFO] 未检测到可选 Tier-1 真机渲染依赖：${missing.join("、")}。\n` +
        `Skill 仍可正常安装并自动使用 Tier-2 纯同构 SVG 近似预览 + 11 道代码硬门禁运行；\n` +
        `如需开启 Tier-1 高保真渲染与 PDF 对照验收，建议安装：\n` +
        `  • macOS:   brew install --cask libreoffice && brew install poppler\n` +
        `  • Ubuntu:  sudo apt update && sudo apt install -y libreoffice poppler-utils\n` +
        `  • Windows: winget install TheDocumentFoundation.LibreOffice`
    );
  }
  return { toolchain: env.tools, missingRenderDeps: missing, mode: env.renderTier };
}

const AGENT_TARGETS = {
  claude: () => path.join(os.homedir(), ".claude", "skills", "yuanmou-ppt"),
  codex: () => path.join(os.homedir(), ".codex", "skills", "yuanmou-ppt"),
  cursor: () => path.join(os.homedir(), ".cursor", "skills", "yuanmou-ppt"),
  antigravity: () => path.join(os.homedir(), ".gemini", "config", "plugins", "yuanmou-ppt", "skills", "yuanmou-ppt"),
  trae: () => path.join(os.homedir(), ".trae", "skills", "yuanmou-ppt"),
  qoder: () => path.join(os.homedir(), ".qoder", "skills", "yuanmou-ppt"),
  codebuddy: () => path.join(os.homedir(), ".codebuddy", "skills", "yuanmou-ppt"),
  workbuddy: () => path.join(os.homedir(), ".workbuddy", "skills", "yuanmou-ppt"),
  openclaw: () => path.join(os.homedir(), ".openclaw", "skills", "yuanmou-ppt"),
  agents: () => path.join(os.homedir(), ".agents", "skills", "yuanmou-ppt"),
};

async function installToTarget(name, destDir, mode = "symlink") {
  await fs.mkdir(path.dirname(destDir), { recursive: true });
  await fs.rm(destDir, { recursive: true, force: true });

  const copySelfContained = async () => {
    await fs.cp(path.join(REPO_ROOT, "skills", "yuanmou-ppt"), destDir, {
      recursive: true,
      filter: (p) => {
        const base = path.basename(p);
        return base !== ".DS_Store" && base !== "__pycache__" && !base.endsWith(".pyc") && !base.endsWith(".local.mjs");
      },
    });
  };

  let effectiveMode = mode;
  if (mode === "copy") {
    // `skills/yuanmou-ppt` is already 100% self-contained (`SKILL.md` + `scripts/` + `packages/pptx-kit/`)
    await copySelfContained();
  } else {
    // Use `"junction"` on Windows (works without Administrator / Developer Mode privileges),
    // falling back seamlessly to `"copy"` if symlinks/junctions are restricted by OS policy.
    const symlinkType = process.platform === "win32" ? "junction" : "dir";
    try {
      await fs.symlink(path.join(REPO_ROOT, "skills", "yuanmou-ppt"), destDir, symlinkType);
    } catch {
      effectiveMode = "copy";
      await copySelfContained();
    }
  }

  if (name === "antigravity") {
    const pluginRoot = path.resolve(destDir, "..", "..");
    const pluginJsonPath = path.join(pluginRoot, "plugin.json");
    const pluginManifest = {
      name: "yuanmou-ppt",
      displayName: "渊眸 PPT 全能生成与复刻",
      description:
        "v1.0.0 四岗物理分家与双层真懒加载商业 PPT 编译器（100% 浏览器同构内核、零 Python、零 npm 依赖、客户 VI 母版嫁接、商业矢量宏、真 .xlsx 图表、冻结挂载精修）。",
      version: await getKitVersion(),
      author: "渊眸策略 (Yuanmou Strategy)",
      suggestedPrompts: [
        "帮我策划并生成一份 10 页的品牌 Q3 营销增长方案 PPT，先出大纲和选版看板",
        "把这张参考图/PDF 1:1 复刻成可编辑的原生 PPTX，并替换成我的项目文案",
        "保留这份 PPTX 母本样式不动，原位无损替换第 3～5 页的数据与图表",
      ],
    };
    await fs.writeFile(pluginJsonPath, `${JSON.stringify(pluginManifest, null, 2)}\n`, "utf8");
  }

  return { agent: name, path: destDir, mode: effectiveMode };
}

async function main() {
  await syncSkillPackages();
  const { values } = parseArgs({
    options: {
      target: { type: "string", default: "all" },
      copy: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });

  const envReport = checkEnvironment();

  const requested =
    values.target === "all"
      ? Object.keys(AGENT_TARGETS)
      : values.target.split(",").map((s) => s.trim().toLowerCase());

  const mode = values.copy ? "copy" : "symlink";
  const results = [];

  for (const t of requested) {
    if (!AGENT_TARGETS[t]) {
      throw new Error(`Unsupported target "${t}". Supported: ${Object.keys(AGENT_TARGETS).join(", ")}, all`);
    }
    const dest = AGENT_TARGETS[t]();
    if (values["dry-run"]) {
      results.push({ agent: t, path: dest, mode, dryRun: true });
    } else {
      results.push(await installToTarget(t, dest, mode));
    }
  }

  console.log(
    JSON.stringify(
      {
        environment: "ok",
        verificationMode: envReport.mode,
        missingRenderDeps: envReport.missingRenderDeps,
        toolchain: envReport.toolchain,
        installed: results,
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
