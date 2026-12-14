#!/usr/bin/env node
// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
// Builds `dist/yuanmou-ppt-workbuddy-marketplace.zip` for Tencent WorkBuddy Open Platform (`open.workbuddy.cn`)
// powered by the v1.0.0 dual-package pure-ESM kernel (`@yuanmou/pptx-core` + `@yuanmou/pptx-cli`),
// 100% zero Python, zero npm dependencies, zero private provider hooks.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { writeZip } from "../packages/pptx-core/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const WORKBUDDY_SKILL_MD = `---
name: yuanmou-ppt
display_name: 渊眸商业与营销提案PPT
display_name_en: Yuanmou Marketing & Business PPT
description: 面向广告营销策划、品牌传播、新品发布与商业汇报的全能可编辑PPT技能（v1.0.0）！纯 Node.js >=22.5 原生 ESM 零依赖零 Python；阿康母 Agent + 4A 六岗物理隔离与双层真懒加载、内置免费公共商业版式体验库与 4 因子门控推荐算法、自研矢量 PDF 图形提取、6 类商业矢量宏、客户 VI 母版嫁接与既有 PPTX 零文件冻结挂载精修。
description_zh: 专为广告营销策划（IMC整合营销/品牌策略/新品发布/种草投流/Agency比稿提案）与职场商业汇报打造！采用 v1.0.0 阿康总控 + 4A 六岗物理分家与双层真懒加载架构（M0 实习生支持目录/.pptx/.docx 提图 → M1 策略总监纯文本方案骨架与数字账本 → M2 美术指导同源三套壳、4 因子门控同系选版与统一 deck.json → M3 视觉设计师 3A 锁骨、矢量 PDF 提取、6 类商业宏与 VI 母版嫁接 → M4 文案指导 3B 干净填词精排 → M5 质检总监零历史冷启动独立盲审），内置只读免费公共体验版式库（YUANMOU_OFFLINE=1 纯离线）与既有 .pptx 冻结挂载原位精修。
description_en: Editable PPTX compiler, 1:1 screenshot/PDF layout replica, and 4A agency 6-role deck engine (v1.0.0) — pure Node.js >=22.5 native ESM, zero npm dependencies, zero Python, browser-isomorphic @yuanmou/pptx-core, Mother AE + 6 physically-isolated roles (M0-M5), zero-login read-only public trial layout index (offline-ready via YUANMOU_OFFLINE=1), full-library CJK Bigram + 4-factor gated RecSys, pure-JS vector PDF extractor, 6 commercial vector macros, VI master grafting, and zero-file frozen PPTX mount.
version: 1.0.0
author: "渊眸策略"
examples_zh:
  - "帮我策划一套新品上市整合营销传播（IMC）比稿提案 PPT，盘点素材并生成可视化选版看板，输出含可编辑真图表的 .pptx"
  - "挂载我上传的客户汇报 client.pptx，原位修改第 3 页文案与图表数据并输出单页修改前后对照图，其他页逐字节不动"
  - "把我上传的参考排版截图 1:1 复刻成原生可编辑 PPTX 胶囊，并替换成我的季度复盘数据"
examples_en:
  - "Plan a 6-slide product launch & IMC pitch deck (.pptx) with native .xlsx-backed charts, tables, and wireframe image placeholders"
  - "Mount client.pptx, patch slide 3 text and chart data with before/after compare while keeping all other slides byte-identical"
  - "Redraw this reference slide screenshot 1:1 into native editable PPTX vectors and bind my quarterly metrics"
---

# 渊眸商业与营销提案可编辑 PPT 引擎（\`@yuanmou/pptx-kit\` v1.0.0）

> **核心工程与数据安全契约**：100% 纯 Node.js \`>=22.5\` 原生 ESM、运行时 **0 npm 依赖**、**100% 零 Python**、\`@yuanmou/pptx-core\` **100% 浏览器同构**。所有 PPT 构建、改版与质检均在本地完成，绝不上传任何用户本地文件或文稿内容；仅在需要商业版式选版时按需**只读**访问免费公共版式参考库 \`https://ppt-trial.resourcehub.dpdns.org\`（15,000+ 精选 4–5★ 脱敏索引与缩略图，零源文件，单 IP 200 张/日限额；断网或设 \`YUANMOU_OFFLINE=1\` 自动无损降级离线模式）。

## 快速命令入口
- 素材盘点（支持目录与 \`.pptx\` 抽图、白底与低清预警）：\`node "<SKILL_DIR>/scripts/deck_cli.mjs" collect-assets --dir ./assets --out work/asset_manifest.json\`
- 分镜校验与缺口审计：\`node "<SKILL_DIR>/scripts/deck_cli.mjs" validate-plan --plan work/pages.json\`
- 选版看板（含 \`--vector-only\` 与连续 Demo 共版）：\`node "<SKILL_DIR>/scripts/provider_cli.mjs" batch-search --plan work/pages.json --out work/batch_candidates.json --board work/selection_board.html\`
- 单页胶囊编译与单页微包对照：\`node "<SKILL_DIR>/scripts/deck_cli.mjs" build-slide --deck work/deck.json --layout work/slides/p01/layout.json --data work/slides/p01/data.json --compare\`
- O(N) 字节链接打包、VI 母版嫁接与发标脱敏：\`node "<SKILL_DIR>/scripts/deck_cli.mjs" pack --deck work/deck.json --out output/final.pptx --strict-final --sanitize --pdf output/compare.pdf\`
- 既有 \`.pptx\` 零文件冻结挂载精修：\`mount\` → \`checkout\` → \`apply --compare --sanitize --drop-hidden --deck work/deck.json\` / \`insert\` / \`move\` / \`remove\`
`;

async function copyClean(src, dest) {
  await fs.cp(src, dest, {
    recursive: true,
    filter: (p) => {
      const base = path.basename(p);
      return (
        base !== ".DS_Store" &&
        base !== "__pycache__" &&
        !base.endsWith(".pyc") &&
        !base.endsWith(".py") &&
        !base.endsWith(".local.mjs") &&
        base !== "custom-providers-local.txt"
      );
    },
  });
}

async function main() {
  const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
  const distDir = path.join(REPO_ROOT, "dist");
  await fs.mkdir(distDir, { recursive: true });
  const outZip = path.join(distDir, "yuanmou-ppt-workbuddy-marketplace.zip");

  const stageRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ym_wb_mkt_v230_"));
  const bundleDir = path.join(stageRoot, "yuanmou-ppt");
  try {
    await fs.mkdir(bundleDir, { recursive: true });
    const renderedWbSkillMd = WORKBUDDY_SKILL_MD.replace(/^version:\s*.+$/m, `version: ${pkg.version}`);
    await fs.writeFile(path.join(bundleDir, "SKILL.md"), renderedWbSkillMd, "utf8");
    await copyClean(path.join(REPO_ROOT, "skills", "yuanmou-ppt", "references"), path.join(bundleDir, "references"));
    await copyClean(path.join(REPO_ROOT, "skills", "yuanmou-ppt", "scripts"), path.join(bundleDir, "scripts"));
    await copyClean(path.join(REPO_ROOT, "packages", "pptx-core"), path.join(bundleDir, "packages", "pptx-core"));
    await copyClean(path.join(REPO_ROOT, "packages", "pptx-cli"), path.join(bundleDir, "packages", "pptx-cli"));

    // Automated smoke test against the staged v1.0.0 dual-package bundle
    const envRes = spawnSync(process.execPath, [path.join(bundleDir, "scripts", "deck_cli.mjs"), "check-env"], {
      encoding: "utf8",
    });
    if (envRes.status !== 0) {
      throw new Error(`Smoke test failed: deck_cli.mjs check-env exited ${envRes.status}: ${envRes.stderr}`);
    }

    const entries = new Map();
    const walk = async (curDir) => {
      for (const ent of await fs.readdir(curDir, { withFileTypes: true })) {
        const full = path.join(curDir, ent.name);
        if (ent.isDirectory()) await walk(full);
        else if (ent.isFile()) {
          const rel = path.relative(stageRoot, full).split(path.sep).join("/");
          entries.set(rel, new Uint8Array(await fs.readFile(full)));
        }
      }
    };
    await walk(bundleDir);
    const zipBytes = await writeZip(entries);
    await fs.rm(outZip, { force: true });
    await fs.writeFile(outZip, zipBytes);

    const st = await fs.stat(outZip);
    console.log(
      JSON.stringify(
        {
          ok: true,
          variant: "workbuddy-marketplace-v230",
          version: pkg.version,
          zipPath: outZip,
          bytes: st.size,
          kb: Number((st.size / 1024).toFixed(1)),
          entries: entries.size,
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
