#!/usr/bin/env node
// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
// Builds a 100% compliant `dist/yuanmou-ppt-workbuddy-marketplace.zip`
// tailored for Tencent WorkBuddy Open Platform (`open.workbuddy.cn`) public Skill Marketplace review:
// - Strictly conforms to WorkBuddy YAML frontmatter (`display_name`, `display_name_en`, `description_zh`, `description_en`, `version`, `author`, `examples_zh`, `examples_en`)
// - Strictly conforms to WorkBuddy folder layout (`SKILL.md`, `scripts/`, `references/` only)
// - Enables read-only zero-login free public 4-5★ layout preview library (`https://ppt-trial.resourcehub.dpdns.org`) with transparent disclosure & graceful offline fallback
// - Strips self-updater external URLs (`kit-updater.mjs` offline stub) and external VIP promotional copy

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const WORKBUDDY_SKILL_MD = `---
name: yuanmou-ppt
display_name: 渊眸商业与营销提案PPT
display_name_en: Yuanmou Marketing & Business PPT
description: 面向广告营销策划、品牌传播、新品发布与商业汇报的全能可编辑PPT技能！内置1.3万+免费4-5星商业与营销版式参考库（可视化选版与离线降级）、中英跨语言同风格重构（ZH↔EN）、截图/PDF两阶段1:1矢量复刻、既有PPTX无损改版与内嵌.xlsx真图表
description_zh: 专为广告营销策划（IMC整合营销/品牌策略/新品发布/种草投流/Agency比稿提案）与职场商业汇报打造！内置13,000+页免费4-5星商业与营销版式参考库（只读下载公开版式索引与缩略图、零上传用户文件，断网自动降级纯离线高定语法卡）；支持一句话策划大纲与可视化选版看板、提取中文PPT设计规范生成风格一致的英文PPT（ZH↔EN跨语言重构）、截图或PDF两阶段硬解耦1:1矢量复刻、既有.pptx母本无损合页改版、演讲者备注原生写入，以及双击可改数的内嵌.xlsx电子表格真图表与6大门禁组全链路自动质检。
description_en: Editable PPTX generator, 1:1 screenshot/PDF layout compiler, and cross-lingual (ZH-EN) deck adaptation skill built for marketing campaigns, brand strategy, product launches, agency pitch decks, and business presentations. Includes a zero-login free 13,000+ 4-5 star commercial layout library (read-only public thumbnails, zero user data upload, offline fallback), two-stage 1:1 vector redraw, lossless .pptx editing, native speaker notes, and .xlsx-backed editable charts verified by 6 static QA gate groups.
version: 0.1.2
author: "渊眸策略"
examples_zh:
  - "帮我策划一套新品上市整合营销传播（IMC）比稿提案 PPT，先从免费商业版式库出选版看板，再生成含可编辑真图表的 .pptx"
  - "提取这份中文品牌方案 template_zh.pptx 的配色、字阶与版式规范，填入英文内容生成一套风格一致的海外发布英文 .pptx"
  - "把我上传的这张参考排版截图 1:1 复刻成 PPTX 原生可编辑形状，并替换成我的季度复盘数据"
examples_en:
  - "Plan a 6-slide product launch & IMC pitch deck (.pptx) using the 13,000+ commercial layout library with native .xlsx-backed charts and tables"
  - "Extract design specs from this Chinese brand deck (.pptx) and generate a style-consistent English pitch deck without text overflow"
  - "Redraw this reference slide screenshot 1:1 into native editable PPTX vectors and swap in my campaign metrics"
---

# 渊眸商业与营销提案可编辑 PPT 引擎（\`@yuanmou/pptx-kit\`）

> **核心工程契约**：
> - **100% 原生可编辑 OOXML**：所有文字、矢量图形、蒙版图片、原生表格、演讲者备注（\`slide.setNotes()\`）与内嵌 \`.xlsx\` 工作簿真图表一律通过 \`<SKILL_DIR>/scripts/{deck_cli,provider_cli,kit}.mjs\` 原生生成（**严禁修改技能目录本体脚本**，严禁用 HTML 网页截图或整页扁平死图冒充可编辑幻灯片）。
> - **分路由视觉与中英零串语防线**：模板改版、参考图复刻与跨语言重构严格 **1:1 保留 \`L3\` 结构几何与有效 \`decor:*\` 装饰层**（彻底清除 \`L1\` 异源水印/旧 Logo）；从零策划时，营销比稿/品牌发布匹配高表现力主视觉与传播矩阵，严肃经营/科研汇报启用 \`crossDomain: true\` 通用分析骨架（绝不无故强加未要求的水墨笔刷/印章）。输出文案、备注与阶段一中性占位符严格匹配用户目标语种，并配置中西文双字体槽（\`{ latinFont: "Calibri", eaFont: "Microsoft YaHei" }\`）。
> - **联网与数据安全边界声明**：所有 PPT 构建、改版、规范提取与质检 **100% 在本地零依赖完成，严禁且不会上传任何用户本地文件、文稿或对话内容**。仅在需要商业版式选版时按需**只读**请求公开免费版式参考库 \`https://ppt-trial.resourcehub.dpdns.org\`（13,000+ 精选 4–5 星商业与营销版式索引与缩略图，单 IP 200 张/24 小时防滥用限额）；断网或设置 \`YUANMOU_OFFLINE=1\` 时自动无损降级纯离线高定语法卡（\`@references/offline-layout-patterns.md\`）。基础运行仅需 **Node.js \`>=22.5\`**。

## 0. 任务分流路由（先定路线再动手）

| 用户需求 | 唯一正确路线 |
| :--- | :--- |
| **只要 Markdown（\`.md\`）/ 纯文本逐页大纲与要点**（未要求生成 \`.pptx\`） | 直接按咨询与营销提案逻辑（MECE / 结论前置）与第 4 节去 AI 腔规范写出最终 \`.md\` 到目标目录（如 \`./output/\`），**不启动 \`.pptx\` 构建与渲染** |
| **既有 \`.pptx\` 母本原位改版（或局部保留原页 + 其余页重排）** | 全套原位改版走 **通道 A**（\`inspectTemplateDeck → prepareStarterDeck → 原位换字换图 → auditTemplateFidelity\`）；**局部保留原页（如保留原封面/封底，重排中间页）必须用 \`assembleDeck()\` 无损合页**，严禁凭记忆重画原页 |
| **跨语言 PPT 规范提取与同风格重构（\`ZH ↔ EN\`）** | 走 **通道 C**：先跑 \`deck_cli.mjs extract-spec --source ./zh.pptx --target-lang en --out ./work/design_spec.json\` 提取色板、字阶、每槽词数上限与图片审计；同版中译英在阶段一调用 \`prepareStarterDeck(..., { targetLang: "en", latinFont: "Calibri" })\`（或 \`pdf-to-master --target-lang en\`）前置完成字阶微缩与 \`eaVert → vert270\` 侧脊重流后再填词；新主题跨语言迁移则复用 \`design_spec.json\` + \`assembleDeck()\` 生成同风格英文提案 |
| **复用整套成熟模板**（如“找一套完整发布会/提案模板直接套用”） | 先跑 **\`search-decks\`** 毫秒级查整套目录 → **\`deck-outline --fetch-previews\`** 按页看图确认；若公开脱敏库返回 \`supported: false\` 或无匹配整套，如实说明并转单页同构 \`batch-search\`，严禁偷换品类硬塞 |
| **已给参考图 / 截图 / PDF 1:1 复刻** | 跳过选版海选，严格走 **通道 B · 两阶段硬解耦流水线（Phase 1 纯骨架母版 + 左右对照验收 → Phase 2 锁死母版原位填槽）** |
| **一句话主题 / 纯文稿生成整套 \`.pptx\`**（若同时要 \`.md\` 则先落盘 \`.md\`） | **默认走第 2 节策划 → 调用内置 13,000+ 免费版式库跑 \`batch-search --out ./work/selection_board.html\` 出选版看板（带左侧原文/原图对照）确认 → 缺图先问图源 → 通道 B 重绘**；仅用户显式要求跳过选版时用 \`--auto-pick\`；仅断网 / \`YUANMOU_OFFLINE=1\` / 用户不用模板时降级 \`@references/offline-layout-patterns.md\` |

## 1. 核心工程铁律

1. **纯原生 OOXML（禁止简化或贴图）**：所有 \`.pptx\` 构建、改版、表格、演讲者备注（\`Presentation\` 与 \`ImportedSlide\` 均原生支持 \`slide.setNotes()\`）与图表均调用 \`<SKILL_DIR>/scripts/kit.mjs\`；图表必须内嵌 \`.xlsx\` 工作簿支持双击改数（英文稿自动生成 \`Category / Series\` 表头）。
2. **小节点单框合一 vs 大装饰框内独立定位**：按钮、标签或单段卡片必须在同一 \`<p:sp>\` 上直设 \`fill / line / text / textStyle\`（\`runs\` 支持 \`{ text, bold, fontSize, color }\` 平层写法）；图文绘制顺序遵守「底卡 → 图片 → 前景字/页眉页脚」防遮挡；**大尺寸 \`fill: "none"\` 装饰外框内不同方位元素按真实坐标独立放置**；表格文字直写单元格；列表用 \`makeBulletList()\`（直接返回段落数组 \`[...]\`）；禁 Emoji/方括号冒充图标与表单 UI；窄图形（菱形/圆形/胶囊）短词防断词腰斩（\`narrow_shape_orphan_wrap\` / \`narrow_shape_word_clip\`）。
3. **只读保护、中间产物隔离与历史版本自动归档**：要求原稿不动时严格只读（\`verify --readonly-source\`）；中间脚本与候选包一律放 \`./work/\`，由 \`deck_cli.mjs verify --final ./output/final.pptx --pdf ./output/compare.pdf\` 原子落盘并自动将旧版归档至 \`<输出目录>/history/\`。
4. **零 LibreOffice 内置高清自检、4–5 页分片构建与禁绕过红线**：\`>=8\` 页长方案严禁一口气写整套大脚本，必须先锁全局视觉与口径契约、按 **4–5 页分片**（支持子 Agent 时并行分派，否则逐片串行过门禁）再用 \`deck_cli.mjs assemble\` 无损合稿；严禁私造 \`.validation.json\` 或跳过 \`deck_cli.mjs verify\` 直出对比 PDF。默认启用内置纯 Python OOXML 高清渲染引擎（\`ooxml_renderer.py\`，仅需 Pillow，无需 LibreOffice）；无 Pillow 时降级纯 Node 空间校验 + 6 大静态门禁并在交付首行如实标注验证范围。

## 2. 营销/商业策划与 13,000+ 版式选版

1. **策略定调与正交枚举检索**：无现成文稿时按 MECE 与结论前置拆出逐页大纲。先定 \`deliveryMode\`、解耦 \`coverTone\` 与 \`bodyTone\`、区分 \`copyPolicy\`（\`distill\` 提案随版精炼 vs \`preserve\` 执行表/消融表保真拆页）。优先传英文 \`ortho_v3\` 标准结构枚举（\`archetype\`、\`capacityTier\`、\`tone\`、\`hasChart\`、\`hasTable\`，详查 \`@references/selection-rules.md\`，同时兼容中英文 \`--purpose\` 与 \`--keywords\`）。营销种草/画册可设 \`crossDomain: false\` 或 \`allowSceneSpecific: true\`；B2B/高管/科研设 \`crossDomain: true\`。
2. **交互选版看板（必传左侧原文/原图对照）**：跑 \`node "<SKILL_DIR>/scripts/provider_cli.mjs" batch-search --plan ./pages.json --out ./work/selection_board.html --limit 3\`（原稿为 PPT/PDF 必传 \`sourceImagePath\`，纯文档/大纲必传 \`sourceMarkdown\` 或 \`sourceMarkdownFile\`；大纲未定图数时省略 \`targetImages\` 放飞选版）。确认版式后若缺图，**必须先询问用户图源（本地实拍 / 明示示意的 AI 图 / 指定图库 / 留 \`makeNeutralPlaceholderPng()\` 显眼占位 \`<p:pic>\`）**，严禁盲爬或擅自偷换。

## 3. 三大执行通道（原位改版 · 两阶段 1:1 复刻 · 跨语言重构）

- **通道 A（既有 \`.pptx\` 无损改版与 \`assembleDeck\` 跨包合页）**：\`inspectTemplateDeck\` → \`validateTemplatePlan\` → \`prepareStarterDeck\` → \`.text.set()\` / \`.replace({ path, fit: "cover" })\` / \`.recolor()\` / \`.setNotes()\` → \`auditTemplateFidelity\`。
- **通道 B（两阶段硬解耦 1:1 复刻，严禁合并直出）**：
  - **Phase 1 纯骨架母版与验收（0 业务文案、0 混入客户壳/换色）**：PDF 优先跑 \`deck_cli.mjs pdf-to-master --pdf ./template.pdf [--target-lang en|zh] --out ./work/phase1\`（位图/伪矢量 PDF 自动导出 \`rebuild_grids/\` 1280×720 坐标标尺网格）；可替换槽统一命名 \`slot:*\` 并填目标语种纯中性占位词，装饰层命名 \`decor:*\`，旋转子元素用 \`placeInRotatedFrame()\`（\`+deg\` 顺时针右倾 \`\\\`，\`-deg\` 逆时针左倾 \`/\`）；按 3–4 页分批跑 \`deck_cli.mjs verify-master --pptx ... --ref-dir ...\`（硬门禁：单页边缘结构 \`>=32%\`、批次均值 \`>=38%\`、图片槽面积与原图成比例、页数与参考图严格 1:1）签发 \`master_verified.json\` 并审阅左右二联图（仅 \`lowestPages < 38%\` 或倾斜/蒙版异常时手动加 \`--xray\`）。
  - **Phase 2 用户母版套壳、品牌换色与原位填槽**：用 \`assembleDeck()\` 克隆客户模板原封面/目录/过渡/封底，内页支持 \`bodyFrom: { from, slide, stripShellNames, bodyTop, bodyBottom, recolor }\` 将锁死骨架嫁接至客户母版壳并统一品牌色；仅通过 \`slide.getSlot("slot:...")\` 原位填字、换图与写 \`setNotes()\` 演讲备注；终检传 \`--master\` 强制核验视觉签收 SHA-256 与 \`auditMasterSlotIntegrity\`。
- **通道 C（\`ZH ↔ EN\` 跨语言规范提取与同风格生成）**：跑 \`deck_cli.mjs extract-spec --source ./zh.pptx --target-lang en --out ./work/design_spec.json\`；同版中译英在阶段一通过 \`prepareStarterDeck(..., { targetLang: "en", latinFont: "Calibri" })\` 自动完成字号 \`0.85x\` 微缩、行距收紧与中式竖排 \`eaVert → vert270\` 侧脊重流，按 \`slotContracts[].maxWordsEn\` 控词，并根据 \`imageAudit[]\` 提示用户处理含中文花字/国内界面截图的 \`<p:pic>\` 位图。

## 4. 文案保真与中英双语去 AI 腔规范

- 严禁编造数据或把目标写成实绩；**待补数据放交付说明，严禁把 \`[待补充]\` / \`TBD\` / \`Lorem ipsum\` 写进页内**。
- 禁用空洞套词（中文：\`不是…而是…\`、\`深度赋能\`、\`全面赋能\`、\`双向赋能\`、\`生态闭环\`、\`闭环生态\`、\`核心抓手\`、\`打出组合拳\`、\`底层逻辑重构\`、\`开启新篇章\`、\`重塑新格局\`；英文：\`not just X, but also Y\` 等）、单段重复 \`——\` 与假圆点 \`A • B • C\`。正文与表格 \`>=12pt\`。

## 5. 一条龙终检与双模式验收

\`\`\`bash
node "<SKILL_DIR>/scripts/deck_cli.mjs" extract-spec --source ./zh_brand.pptx --target-lang en --out ./work/design_spec.json
node "<SKILL_DIR>/scripts/deck_cli.mjs" verify --pptx ./work/candidate.pptx --final ./output/final.pptx \\
  --out ./work/qa --pdf ./output/qa_compare.pdf --anti-slop fail
\`\`\`

1. \`visualVerified: true\` 时分批审阅 \`compare_batch_*.jpg\`（每轮最多读 2 张 = 8 页，核对倾角、Z 序遮挡、前后数字一致性与窄框断词），失真项返工重验（旧版自动归档 \`history/\`）；
2. \`visualVerified: false\`（\`code-gates-only\`）时在交付首行如实标注验证范围与 \`warnings\`。

## 6. \`@yuanmou/pptx-kit\` API 速查（坐标 \`px\` 1280×720 · \`fontSize\` 默认 \`pt\`）

\`\`\`js
import path from "node:path";
import { pathToFileURL } from "node:url";
const {
  Presentation, assembleDeck, extractDesignSpec, prepareStarterDeck,
  finalizeDeck, makeBulletList, makeNeutralPlaceholderPng, fr, fixed,
  placeInRotatedFrame, buildRoundedTrapezoidPath, buildPolylineStrokeCommands,
  createBrushPng, applyAlphaMaskToImage,
} = await import(pathToFileURL(path.resolve("<SKILL_DIR>/scripts/kit.mjs")).href);

const deck = Presentation.create({ title: "新品整合营销提案", latinFont: "Calibri", eaFont: "Microsoft YaHei", lang: "zh-CN" });
const s = deck.slides.add({ background: "#FFFFFF" });
s.shapes.add({
  name: "slot:card_title", geometry: "roundRect", borderRadius: 8,
  position: { left: 64, top: 120, width: 360, height: 56 },
  fill: "#0F3A7D", line: { fill: "#0F3A7D", width: 1 },
  text: [{ runs: [{ text: "核心结论：", bold: true, fontSize: 16, color: "#FDE68A" }, { text: "Q3 全域曝光提升 68%", fontSize: 16, color: "#FFFFFF" }] }],
  textStyle: { alignment: "center", verticalAlignment: "middle", insets: { left: 10, right: 10, top: 6, bottom: 6 } },
});
// 注意：createBrushPng / applyAlphaMaskToImage 仅用于参考图有机蒙版复刻或明确要求的创意主视觉，常规科技/商务页勿强加笔刷印章
s.images.add({ name: "slot:hero_img", path: "./shot.png", position: { left: 64, top: 200, width: 420, height: 280 }, fit: "cover", borderRadius: 8 });
s.tables.add({ position: { left: 520, top: 200, width: 696, height: 280 }, columnTracks: [fixed(120), fr(1), fr(1)], values: [["渠道","现状","目标"], ["达人种草","2.1%","3.8%"]], totalRow: false });
s.charts.add("bar", { position: { left: 64, top: 200, width: 560, height: 340 }, title: "季度对比", categories: ["Q1","Q2","Q3"], series: [{ name: "曝光", values: [120, 185, 240], fill: "#0F3A7D" }] });
s.setNotes("【提案讲稿】先抛出全域 ROI 核心结论，再展开各波段投放配比。");
await deck.save("./work/candidate.pptx"); // 配合 deck_cli.mjs verify --final ./output/final.pptx 完成终检与自动归档
\`\`\`
`;

async function copyClean(src, dest) {
  await fs.cp(src, dest, {
    recursive: true,
    filter: (p) => {
      const base = path.basename(p);
      return base !== ".DS_Store" && base !== "__pycache__" && !base.endsWith(".pyc");
    },
  });
}

async function main() {
  const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
  const distDir = path.join(REPO_ROOT, "dist");
  await fs.mkdir(distDir, { recursive: true });
  const outZip = path.join(distDir, "yuanmou-ppt-workbuddy-marketplace.zip");

  const stageRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ym_wb_mkt_"));
  const bundleDir = path.join(stageRoot, "yuanmou-ppt");
  try {
    await fs.mkdir(bundleDir, { recursive: true });

    // 1) Strictly copy ONLY WorkBuddy-documented directories: SKILL.md, scripts/, references/
    const renderedWbSkillMd = WORKBUDDY_SKILL_MD.replace(/^version:\s*.+$/m, `version: ${pkg.version}`);
    await fs.writeFile(path.join(bundleDir, "SKILL.md"), renderedWbSkillMd, "utf8");
    await copyClean(path.join(REPO_ROOT, "skills", "yuanmou-ppt", "references"), path.join(bundleDir, "references"));
    await copyClean(path.join(REPO_ROOT, "skills", "yuanmou-ppt", "scripts"), path.join(bundleDir, "scripts"));

    // 2) Flatten zero-dep `pptx-kit` directly into `scripts/` so the zip strictly satisfies
    // WorkBuddy's 2-level directory depth limit (`yuanmou-ppt/{scripts,references}/<file>`).
    const kitSrcRoot = path.join(REPO_ROOT, "skills", "yuanmou-ppt", "packages", "pptx-kit");
    const scriptsDir = path.join(bundleDir, "scripts");

    const fileMap = new Map(); // posix relPath from kitSrcRoot -> flat filename in scripts/
    fileMap.set("index.mjs", "kit-index.mjs");
    for (const f of await fs.readdir(path.join(kitSrcRoot, "src"))) {
      if (f.endsWith(".mjs") && !f.endsWith(".local.mjs")) fileMap.set(`src/${f}`, `kit-${f}`);
    }
    for (const f of await fs.readdir(path.join(kitSrcRoot, "src", "providers"))) {
      if (f.endsWith(".mjs") && !f.endsWith(".local.mjs")) fileMap.set(`src/providers/${f}`, `kit-provider-${f}`);
    }

    for (const [relPosix, flatName] of fileMap.entries()) {
      const srcPath = path.join(kitSrcRoot, ...relPosix.split("/"));
      let src = await fs.readFile(srcPath, "utf8");
      const origDir = path.posix.dirname(relPosix);
      // Rewrite BOTH static `from "./..."` AND dynamic `import("./...")` relative imports
      src = src.replace(/((?:from\s+|import\s*\(\s*)["'])(\.\.?\/[^"']+)(["'])/g, (full, pre, spec, post) => {
        const resolved = path.posix.normalize(origDir === "." ? spec : path.posix.join(origDir, spec));
        const mapped = fileMap.get(resolved);
        if (!mapped) {
          throw new Error(`Unmapped relative import ${spec} (resolved: ${resolved}) in ${relPosix}`);
        }
        return `${pre}./${mapped}${post}`;
      });
      await fs.writeFile(path.join(scriptsDir, flatName), src, "utf8");
    }

    // 3) Rewrite imports in `scripts/{kit,provider_cli,deck_cli}.mjs` -> `./kit-index.mjs`
    for (const cliFile of ["kit.mjs", "provider_cli.mjs", "deck_cli.mjs"]) {
      const p = path.join(scriptsDir, cliFile);
      const src = await fs.readFile(p, "utf8");
      await fs.writeFile(
        p,
        src.replace("../packages/pptx-kit/index.mjs", "./kit-index.mjs"),
        "utf8"
      );
    }

    // 3b) Replace `kit-updater.mjs` with a pure offline stub so marketplace builds contain
    // zero external CDN/GitHub update URLs and delegate version upgrades strictly to WorkBuddy Marketplace.
    await fs.writeFile(
      path.join(scriptsDir, "kit-updater.mjs"),
      `// Pure offline WorkBuddy Marketplace version stub\n` +
        `export const KIT_VERSION = ${JSON.stringify(pkg.version)};\n` +
        `export const GITHUB_REPO = "";\n` +
        `export function compareSemver() { return 0; }\n` +
        `export async function checkSkillUpdate() { return null; }\n` +
        `export async function selfUpdateSkill() { return { ok: false, updated: false, reason: "marketplace_managed", message: "当前为开放平台市场托管版本，请直接在客户端技能市场中检查并升级版本。" }; }\n`,
      "utf8"
    );

    // 4) Keep read-only zero-login free public 4-5★ trial library enabled, but strip
    // any external VIP / third-party platform promotional steering copy for Marketplace compliance.
    const lpPath = path.join(scriptsDir, "kit-provider-local-provider.mjs");
    let lpSrc = await fs.readFile(lpPath, "utf8");
    const rateLimitRe = /function buildTrialRateLimitError\(\)\s*\{[\s\S]*?\n\}/;
    if (!rateLimitRe.test(lpSrc)) {
      throw new Error("Expected buildTrialRateLimitError() in kit-provider-local-provider.mjs");
    }
    lpSrc = lpSrc
      .replace(
        rateLimitRe,
        `function buildTrialRateLimitError() {\n` +
          `  return new Error(\n` +
          `    "[RATE_LIMITED] 为防止公共免费体验图库滥用，当前已触发频率限制（每 IP 200 张预览图/24 小时或高频突发限流）。\\n" +\n` +
          `      "请稍后重试，或设置环境变量 YUANMOU_OFFLINE=1 切换为纯本地离线高定排版语法卡模式。"\n` +
          `  );\n` +
          `}`
      )
      .replace(
        /"Local & Zero-Login Public Trial Library \([0-9,]+\+ Slides\)"/,
        '"Local & Zero-Login Free Public Layout Library (13,000+ 4-5★ Slides)"'
      );
    await fs.writeFile(lpPath, lpSrc, "utf8");

    // 5) Automated smoke test on the flattened bundle BEFORE zipping (prevents broken imports / API drift!)
    const smokeOut = path.join(stageRoot, "smoke_out.pptx");
    const kitMod = await import(pathToFileURL(path.join(scriptsDir, "kit.mjs")).href);
    const smokeDeck = kitMod.Presentation.create({ title: "WorkBuddy Smoke Test" });
    const smokeSlide = smokeDeck.slides.add({ background: "#FFFFFF" });
    smokeSlide.shapes.add({
      name: "标题",
      position: { left: 64, top: 60, width: 1000, height: 64 },
      text: [{ runs: [{ text: "核心结论：", bold: true, fontSize: 32, color: "#0F3A7D" }, { text: "季度营收稳定增长", fontSize: 14, color: "#1E293B" }] }],
    });
    const rawBuf = smokeDeck.toPptxBuffer();
    if (!Buffer.isBuffer(rawBuf) || rawBuf.length < 1000) {
      throw new Error("Smoke test failed: deck.toPptxBuffer() returned invalid buffer");
    }
    const zEntries = kitMod.readZipBuffer(rawBuf);
    const s1Xml = zEntries.get("ppt/slides/slide1.xml")?.toString("utf8") || "";
    if (!s1Xml.includes('sz="3200"') || !s1Xml.includes('b="1"') || !s1Xml.includes('sz="1400"')) {
      throw new Error("Smoke test failed: flat run bold or pt fontSize (32pt->3200, 14pt->1400) missing in slide1.xml");
    }
    const finSmoke = await kitMod.finalizeDeck({ deck: smokeDeck, outputPath: smokeOut, antiSlop: "fail" });
    if (!finSmoke.validation.passed) {
      throw new Error("Smoke test failed: finalizeDeck({ deck }) did not pass on flattened bundle");
    }
    const envRes = spawnSync(process.execPath, [path.join(scriptsDir, "deck_cli.mjs"), "check-env"], {
      encoding: "utf8",
    });
    if (envRes.status !== 0) {
      throw new Error(`Smoke test failed: deck_cli.mjs check-env exited ${envRes.status}: ${envRes.stderr}`);
    }

    await fs.rm(outZip, { force: true });
    const zipRes = spawnSync("zip", ["-rq", outZip, "yuanmou-ppt"], {
      cwd: stageRoot,
      encoding: "utf8",
    });
    if (zipRes.status !== 0) {
      const entries = [];
      const walk = async (curDir) => {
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
      };
      await walk(bundleDir);
      await fs.writeFile(outZip, kitMod.buildZipBuffer(entries));
    }

    const st = await fs.stat(outZip);
    console.log(
      JSON.stringify(
        {
          ok: true,
          variant: "workbuddy-marketplace-free-trial",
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
