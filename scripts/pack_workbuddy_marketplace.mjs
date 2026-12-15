#!/usr/bin/env node
// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
// Builds `dist/yuanmou-ppt-workbuddy-marketplace.zip` for Tencent WorkBuddy Open Platform (`open.workbuddy.cn`):
//   - Strictly <= 2 directory levels: `yuanmou-ppt/{SKILL.md, references/*.md, scripts/*.mjs}`
//   - Full v1.0+ 6-role workflow SKILL.md + plain-language bilingual WorkBuddy frontmatter
//   - Zero npm dependencies, zero Python, zero private provider hooks, < 3 MB, offline-ready
//   - Flattens all `@yuanmou/pptx-core` & `@yuanmou/pptx-cli` pure-ESM modules into `scripts/`
//     and runs 4 live smoke tests (check-env, offline provider status, CLI help, real PPTX compile)

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { readZip, writeZip } from "../packages/pptx-core/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const REL_IMPORT_RE = /((?:from\s+|import\s*\(\s*|import\s+))(["'])(\.\.?\/[^"']+)\2/g;

function buildWorkbuddyFrontmatter(version) {
  return `---
name: yuanmou-ppt
display_name: 渊眸商业与营销提案PPT
display_name_en: Yuanmou Marketing & Business PPT
description: 面向品牌策略、营销策划、新品发布与商业汇报的可编辑 PPT 生成与改版技能（v${version}）。支持先定大纲与可视化选版、参考图或矢量 PDF 1:1 复刻、既有 .pptx 原位无损精修，输出含原生动态页码与可编辑图表的 .pptx；内置 13,400+ 免登录公共商业版式库，纯本地零依赖零 Python 运行。
description_zh: 专为广告营销提案、品牌策略、新品发布、活动策划与正式商业汇报打造的可编辑 PPT 技能（v${version}）。像 4A 策划团队一样先盘点素材、出大纲与可视化选版看板，确认后再 1:1 还原版式、精修可独立阅读的商业文案并完成独立视觉质检；内置 13,400+ 免登录免费商业版式参考库（只读缩略图，零源文件、零上传用户文档，断网或设 YUANMOU_OFFLINE=1 可纯离线运行），同时支持参考图/矢量 PDF 1:1 复刻、客户 VI 母版嫁接与既有 .pptx 原位无损改版。
description_en: Editable PPTX generator, 1:1 screenshot/PDF layout replica, and existing .pptx in-place editor (v${version}) built for marketing campaigns, brand strategy, product launches, event proposals, and business decks. Plans outlines and visual selection boards before generating native editable slides with dynamic slide numbers and .xlsx-backed charts. Includes a zero-login 13,400+ public layout reference library (read-only thumbnails, zero user file upload, 100% offline fallback via YUANMOU_OFFLINE=1) on pure Node.js >=22.5 with zero npm dependencies and zero Python.
version: ${version}
author: "渊眸策略"
examples_zh:
  - "帮我策划一套新品上市营销提案 PPT，先出大纲和可视化选版看板，再生成含可编辑图表的 .pptx"
  - "保留这份客户汇报 client.pptx 的其他页不动，原位修改第 3 页文案与图表数据并输出修改前后对照图"
  - "把我上传的参考排版截图 1:1 复刻成原生可编辑 PPTX，并替换成我的季度复盘内容"
examples_en:
  - "Plan a 10-slide product launch pitch deck (.pptx) with outline approval, visual layout selection, and editable native charts"
  - "Edit slide 3 copy and chart data inside client.pptx in place while keeping every other slide byte-identical"
  - "Recreate this reference slide screenshot 1:1 as native editable PPTX shapes and bind my quarterly metrics"
---`;
}

function buildWorkbuddySkillMd(rawSkillMd, version) {
  const bodyMatch = rawSkillMd.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n([\s\S]*)$/);
  if (!bodyMatch) {
    throw new Error("skills/yuanmou-ppt/SKILL.md is missing valid YAML frontmatter");
  }
  let body = bodyMatch[1]
    .replace(/v1\.0\.0/g, `v${version}`)
    .replace(/翻阅\s*`packages\/`\s*源码/g, "翻阅 `scripts/` 源码")
    .replace(
      /- \*\*版式库通道\*\*：[^\n]+/,
      "- **版式库通道**：默认免登录只读连接免费公共商业版式体验库（`https://ppt-trial.resourcehub.dpdns.org`，13,400+ 精选版式索引与缩略图，零源文件、零上传任何用户文件，自动缓存至 `~/.cache/yuanmou-ppt/trial/`；断网或设 `YUANMOU_OFFLINE=1` 自动无损纯离线运行）。"
    )
    .replace(
      /- \*\*延迟环境检查与无感版本提醒\*\*：[^\n]+/,
      "- **延迟环境检查**：启动阶段不空跑 `check-env`；推迟到 Luna 首次编译渲染前按需检测（本市场托管包由平台统一管理版本）。"
    );

  return `${buildWorkbuddyFrontmatter(version)}\n\n${body.trimStart()}`;
}

async function collectEsmFiles(dir, prefix, out) {
  const walk = async (cur) => {
    for (const ent of await fs.readdir(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === "__pycache__" || ent.name === "node_modules") continue;
        await walk(full);
      } else if (ent.isFile()) {
        if (!ent.name.endsWith(".mjs")) continue;
        if (ent.name.endsWith(".local.mjs") || ent.name.endsWith(".test.mjs")) continue;
        const rel = path.relative(dir, full).split(path.sep).join("/");
        const flatName = `ym_${prefix}_${rel.replace(/\//g, "_")}`;
        out.push({ abs: path.resolve(full), flatName });
      }
    }
  };
  await walk(dir);
}

function rewriteEsmImports(code, srcAbs, absToFlat) {
  return code.replace(REL_IMPORT_RE, (full, prefix, quote, spec) => {
    const dir = path.dirname(srcAbs);
    const candidates = [
      path.resolve(dir, spec),
      path.resolve(dir, `${spec}.mjs`),
      path.resolve(dir, spec, "index.mjs"),
    ];
    const hit = candidates.find((c) => absToFlat.has(c));
    if (!hit) {
      throw new Error(`Unresolved relative ESM import "${spec}" in ${path.relative(REPO_ROOT, srcAbs)}`);
    }
    return `${prefix}${quote}./${absToFlat.get(hit)}${quote}`;
  });
}

async function main() {
  const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
  const rawSkillMd = await fs.readFile(path.join(REPO_ROOT, "skills", "yuanmou-ppt", "SKILL.md"), "utf8");
  const distDir = path.join(REPO_ROOT, "dist");
  await fs.mkdir(distDir, { recursive: true });
  const outZip = path.join(distDir, "yuanmou-ppt-workbuddy-marketplace.zip");

  const stageRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ym_wb_mkt_flat_"));
  const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), "ym_wb_mkt_home_"));
  const bundleDir = path.join(stageRoot, "yuanmou-ppt");
  const scriptsDir = path.join(bundleDir, "scripts");
  const refsDir = path.join(bundleDir, "references");

  try {
    await fs.mkdir(scriptsDir, { recursive: true });
    await fs.mkdir(refsDir, { recursive: true });

    // 1) Write full-workflow SKILL.md with WorkBuddy plain-language bilingual frontmatter
    await fs.writeFile(path.join(bundleDir, "SKILL.md"), buildWorkbuddySkillMd(rawSkillMd, pkg.version), "utf8");

    // 2) Copy flat `references/*.md` (strictly depth 2; exclude private files & rewrite packages/ -> scripts/)
    for (const ent of await fs.readdir(path.join(REPO_ROOT, "skills", "yuanmou-ppt", "references"), { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith(".md")) continue;
      if (ent.name === "SKILL_DEV.md" || ent.name.includes("local")) continue;
      const rawRef = await fs.readFile(path.join(REPO_ROOT, "skills", "yuanmou-ppt", "references", ent.name), "utf8");
      const patchedRef = rawRef.replace(/`packages\/([^`]*)`/g, "`scripts/$1`");
      await fs.writeFile(path.join(refsDir, ent.name), patchedRef, "utf8");
    }

    // 3) Collect & flatten all pure-ESM modules from `packages/pptx-core` + `packages/pptx-cli` into `scripts/`
    const esmFiles = [];
    await collectEsmFiles(path.join(REPO_ROOT, "packages", "pptx-core"), "core", esmFiles);
    await collectEsmFiles(path.join(REPO_ROOT, "packages", "pptx-cli"), "cli", esmFiles);

    const absToFlat = new Map();
    const usedNames = new Set(["deck_cli.mjs", "provider_cli.mjs"]);
    for (const item of esmFiles) {
      if (usedNames.has(item.flatName)) {
        throw new Error(`Flattened filename collision: ${item.flatName}`);
      }
      usedNames.add(item.flatName);
      absToFlat.set(item.abs, item.flatName);
    }

    for (const item of esmFiles) {
      const raw = await fs.readFile(item.abs, "utf8");
      const rewritten = rewriteEsmImports(raw, item.abs, absToFlat);
      await fs.writeFile(path.join(scriptsDir, item.flatName), rewritten, "utf8");
    }

    // 3b) Replace flattened `updater.mjs` with a pure offline WorkBuddy Marketplace stub
    // so platform-hosted bundles contain ZERO external CDN/GitHub self-update URLs.
    const updaterFlat = absToFlat.get(path.resolve(REPO_ROOT, "packages", "pptx-cli", "src", "shared", "updater.mjs"));
    if (updaterFlat) {
      await fs.writeFile(
        path.join(scriptsDir, updaterFlat),
        `// Pure offline WorkBuddy Marketplace version stub (ADR-059)\n` +
          `export const GITHUB_REPO = "";\n` +
          `export function resolveDefaultSkillDir() { return ""; }\n` +
          `export function resolveInstalledSkillVersion() { return ${JSON.stringify(pkg.version)}; }\n` +
          `export function compareSemver() { return 0; }\n` +
          `export async function checkSkillUpdate() { return null; }\n` +
          `export async function selfUpdateSkill() {\n` +
          `  return { ok: false, updated: false, reason: "marketplace_managed", message: "当前为开放平台市场托管版本，请直接在客户端技能市场中检查并升级版本。" };\n` +
          `}\n`,
        "utf8"
      );
    }

    // 4) Emit clean flat entrypoints `scripts/deck_cli.mjs` and `scripts/provider_cli.mjs`
    const deckFlat = absToFlat.get(path.resolve(REPO_ROOT, "packages", "pptx-cli", "src", "cli", "deck.mjs"));
    const providerFlat = absToFlat.get(path.resolve(REPO_ROOT, "packages", "pptx-cli", "src", "cli", "provider.mjs"));
    if (!deckFlat || !providerFlat) {
      throw new Error("Missing flattened deck.mjs or provider.mjs entrypoint");
    }
    await fs.writeFile(
      path.join(scriptsDir, "deck_cli.mjs"),
      `#!/usr/bin/env node\nimport { runCli } from './${deckFlat}';\nrunCli(process.argv.slice(2)).catch((err) => {\n  console.error(\`[deck_cli] ERROR: \${err.message}\`);\n  process.exit(1);\n});\n`,
      "utf8"
    );
    await fs.writeFile(
      path.join(scriptsDir, "provider_cli.mjs"),
      `#!/usr/bin/env node\nimport { runProviderCli } from './${providerFlat}';\nrunProviderCli(process.argv.slice(2)).catch((err) => {\n  console.error(\`[provider_cli] ERROR: \${err.message}\`);\n  process.exit(1);\n});\n`,
      "utf8"
    );

    // 5) Live smoke tests against the staged 2-level flattened bundle (isolated HOME, offline-safe)
    const isolatedEnv = { ...process.env, HOME: fakeHome, YUANMOU_OFFLINE: "1" };
    const envRes = spawnSync(process.execPath, [path.join(scriptsDir, "deck_cli.mjs"), "check-env"], {
      encoding: "utf8",
      env: isolatedEnv,
    });
    if (envRes.status !== 0) {
      throw new Error(`Smoke test 1 failed (deck_cli check-env): ${envRes.stderr || envRes.stdout}`);
    }
    const provRes = spawnSync(process.execPath, [path.join(scriptsDir, "provider_cli.mjs"), "status"], {
      encoding: "utf8",
      env: isolatedEnv,
    });
    if (provRes.status !== 0) {
      throw new Error(`Smoke test 2 failed (provider_cli status): ${provRes.stderr || provRes.stdout}`);
    }
    const helpRes = spawnSync(process.execPath, [path.join(scriptsDir, "deck_cli.mjs"), "--help"], {
      encoding: "utf8",
      env: isolatedEnv,
    });
    if (helpRes.status !== 0) {
      throw new Error(`Smoke test 3 failed (deck_cli --help): ${helpRes.stderr || helpRes.stdout}`);
    }
    const coreFlat = absToFlat.get(path.resolve(REPO_ROOT, "packages", "pptx-core", "index.mjs"));
    const flatCore = await import(pathToFileURL(path.join(scriptsDir, coreFlat)).href);
    const resolved = flatCore.resolveDeckToSceneGraph({
      contract: {
        schemaVersion: "2.3",
        canvas: { widthPx: 1280, heightPx: 720 },
        palette: { bg: "#FFFFFF", textPrimary: "#111827", accent1: "#2563EB" },
        chrome: { footer: { text: "", showPageNumber: true, color: "auto" } },
      },
      slides: [
        {
          schemaVersion: "2.3",
          pageId: "p01_smoke",
          pageType: "content",
          slideIndex: 1,
          nodes: [
            { id: "h", type: "textbox", rect: { x: 48, y: 48, w: 600, h: 60 }, paragraphs: [{ runs: [{ text: "WorkBuddy Flat Smoke", fontSize: 24 }] }] },
          ],
        },
      ],
      fontRegistry: new flatCore.FontRegistry(),
    });
    const smokePptx = await flatCore.compileSceneGraphToPptx(resolved, { suppressMasterFooter: true });
    const smokeZip = await readZip(smokePptx);
    const smokeS1 = new TextDecoder().decode(smokeZip.get("ppt/slides/slide1.xml"));
    if (!smokeS1.includes('type="slidenum"')) {
      throw new Error("Smoke test 4 failed: flattened core did not emit native dynamic <a:fld type=\"slidenum\">");
    }

    // 6) Package & hard-verify WorkBuddy compliance (<= 2 levels, < 3 MB, 0 .py / .local.mjs / host paths)
    const entries = new Map();
    let maxDepth = 0;
    const walk = async (curDir) => {
      for (const ent of await fs.readdir(curDir, { withFileTypes: true })) {
        const full = path.join(curDir, ent.name);
        if (ent.isDirectory()) await walk(full);
        else if (ent.isFile()) {
          const rel = path.relative(stageRoot, full).split(path.sep).join("/");
          const depth = rel.split("/").length - 1; // yuanmou-ppt/SKILL.md => 1, yuanmou-ppt/scripts/x.mjs => 2
          if (depth > maxDepth) maxDepth = depth;
          if (depth > 2) {
            throw new Error(`WorkBuddy depth violation (${depth} > 2): ${rel}`);
          }
          if (rel.endsWith(".py") || rel.endsWith(".local.mjs") || rel.includes("SKILL_DEV") || rel.includes("custom-providers-local")) {
            throw new Error(`WorkBuddy compliance violation: forbidden file ${rel}`);
          }
          const rawBytes = new Uint8Array(await fs.readFile(full));
          if (rel.endsWith(".md") || rel.endsWith(".mjs")) {
            const txt = new TextDecoder().decode(rawBytes);
            if (/\/Users\/[a-zA-Z0-9._-]+\//.test(txt)) {
              throw new Error(`WorkBuddy privacy violation: host path leaked in ${rel}`);
            }
          }
          entries.set(rel, rawBytes);
        }
      }
    };
    await walk(bundleDir);

    const zipBytes = await writeZip(entries);
    if (zipBytes.length >= 3 * 1024 * 1024) {
      throw new Error(`WorkBuddy size limit exceeded: ${zipBytes.length} bytes >= 3 MB`);
    }
    await fs.rm(outZip, { force: true });
    await fs.writeFile(outZip, zipBytes);

    const st = await fs.stat(outZip);
    console.log(
      JSON.stringify(
        {
          ok: true,
          variant: "workbuddy-marketplace-flat-2level",
          version: pkg.version,
          zipPath: outZip,
          bytes: st.size,
          kb: Number((st.size / 1024).toFixed(1)),
          entries: entries.size,
          maxDepth,
          flattenedEsmModules: esmFiles.length,
          smokeTestsPassed: 4,
        },
        null,
        2
      )
    );
  } finally {
    await fs.rm(stageRoot, { recursive: true, force: true });
    await fs.rm(fakeHome, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
