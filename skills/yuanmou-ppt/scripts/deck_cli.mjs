#!/usr/bin/env node
// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
// Deck Engineering CLI: Verify (One-Shot QA), Inspect-Ref (PNG/JPG/PDF), Diff (Auto-Crops), Render, Finalize & Surgery

import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import {
  KIT_VERSION,
  inspectTemplateDeck,
  validateTemplatePlan,
  prepareStarterDeck,
  auditTemplateFidelity,
  assembleDeck,
  auditMasterSlotIntegrity,
  validateDeckBuffer,
  finalizeDeck,
  archivePreviousDeliveredFile,
  auditStructuralCollapse,
  summarizePrioritizedWarnings,
  renderDeckToPngs,
  buildShowcaseGalleryHtml,
  discoverRenderToolchain,
  decodePngToRgba,
  createBrushPng,
  applyAlphaMaskToImage,
  parsePageSelectionSpec,
  compilePdfVectorSpecToMasterPptx,
  extractDesignSpec,
  extractTemplateAssets,
  readZipBuffer,
  checkSkillUpdate,
  selfUpdateSkill,
} from "../packages/pptx-kit/index.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(SCRIPT_DIR, "..");
const VISION_KERNEL_PATH = path.join(SCRIPT_DIR, "vision_kernel.py");
const PROVIDER_CLI_PATH = path.join(SCRIPT_DIR, "provider_cli.mjs");

const INSTALL_RENDER_HINT = [
  "默认内置引擎（零 LibreOffice 依赖）：pip install pillow",
  "可选 LibreOffice 引擎（仅 --engine libreoffice 需要）：macOS `brew install --cask libreoffice && brew install poppler` / Ubuntu `sudo apt install -y libreoffice poppler-utils`",
].join("\n  • ");

function inspectRenderDeps({ engine = "", requireRender = false } = {}) {
  const toolchain = discoverRenderToolchain();
  const optionalLibreOfficeDeps = [];
  if (!toolchain.soffice) optionalLibreOfficeDeps.push("LibreOffice (soffice)");
  if (!toolchain.pdftoppm && !toolchain.hasPypdfium2) optionalLibreOfficeDeps.push("Poppler (pdftoppm) 或 pypdfium2");
  const canRenderLibreOffice = Boolean(toolchain.soffice && (toolchain.pdftoppm || toolchain.hasPypdfium2));
  const canOoxmlPreview = Boolean(toolchain.python3 && toolchain.hasPillow);
  const requested = (engine || process.env.YUANMOU_FORCE_PREVIEW_ENGINE || "").trim().toLowerCase();

  let previewEngine;
  if (requested === "libreoffice" || requireRender) {
    previewEngine = "libreoffice";
  } else if (requested === "ooxml" || requested === "ooxml-preview") {
    previewEngine = canOoxmlPreview ? "ooxml-preview" : "node-layout-audit";
  } else if (requested === "node" || requested === "node-layout-audit") {
    previewEngine = "node-layout-audit";
  } else if (canOoxmlPreview) {
    // v0.9.0 Option A: Zero-LibreOffice native OOXML preview engine is the default Tier-1 visual renderer
    previewEngine = "ooxml-preview";
  } else if (canRenderLibreOffice) {
    previewEngine = "libreoffice";
  } else {
    previewEngine = "node-layout-audit";
  }

  const canRender = previewEngine === "libreoffice" && canRenderLibreOffice;
  const canVisualPreview =
    (previewEngine === "ooxml-preview" && canOoxmlPreview) ||
    (previewEngine === "libreoffice" && canRenderLibreOffice);
  const missing = canVisualPreview
    ? []
    : previewEngine === "libreoffice"
      ? optionalLibreOfficeDeps
      : ["Python 3 + Pillow (pip install pillow)"];

  return {
    toolchain,
    missing,
    optionalLibreOfficeDeps,
    canRenderLibreOffice,
    canRender,
    canOoxmlPreview,
    canVisualPreview,
    previewEngine,
    installHint: missing.length > 0 ? INSTALL_RENDER_HINT : null,
  };
}

function assertRenderDeps(depInfo = inspectRenderDeps()) {
  if (depInfo.previewEngine === "libreoffice" && !depInfo.canRenderLibreOffice) {
    throw new Error(
      `[ENV GATE BLOCKED] 已显式指定 LibreOffice 渲染（--engine libreoffice / --require-render），但缺少可选依赖：${depInfo.optionalLibreOfficeDeps.join("、")}。\n` +
        `请安装 LibreOffice，或移除 --engine libreoffice / --require-render 以使用内置零依赖 ooxml-preview 引擎。\n  • ${INSTALL_RENDER_HINT}`
    );
  }
  if (!depInfo.canVisualPreview) {
    throw new Error(
      `[ENV GATE BLOCKED] 缺少视觉渲染依赖：${depInfo.missing.join("、")}。\n` +
        `请先安装 Pillow 即可零 LibreOffice 启用内置高清预览引擎：\n  • ${INSTALL_RENDER_HINT}`
    );
  }
  return depInfo.toolchain;
}

const OOXML_PREVIEW_NOTICE =
  "Rendered via zero-LibreOffice native OOXML preview engine (ooxml_renderer.py: EMF vectors, 3-layer slideMaster/slideLayout inheritance, cached installed fonts, combo/stacked/pie charts, drop shadows). Pass --engine libreoffice for optional LibreOffice rendering.";

async function renderSlidesForPreview(pptxPath, outDir, depInfo, dpi = 220, { pixelAudit = false } = {}) {
  if (depInfo.previewEngine === "libreoffice") {
    const renderRes = await renderDeckToPngs(pptxPath, { outDir, dpi });
    return {
      engine: "libreoffice",
      pngFiles: numericSortPaths(renderRes.pngFiles || renderRes.pngPaths || []),
      pixelAudit: null,
      raw: renderRes,
    };
  }
  if (depInfo.previewEngine === "ooxml-preview") {
    await fs.mkdir(outDir, { recursive: true });
    const res = runVisionKernel(
      "render-ooxml-preview",
      {
        pptxPath: path.resolve(pptxPath),
        outDir: path.resolve(outDir),
        width: 1280,
        height: 720,
        pixelAudit: Boolean(pixelAudit),
      },
      depInfo.toolchain.python3
    );
    return {
      engine: "ooxml-preview",
      pngFiles: numericSortPaths(res.pngFiles || []),
      pixelAudit: res.pixelAudit || null,
      raw: res,
    };
  }
  return null;
}

/**
 * Tier-3 zero-Python/zero-LibreOffice fallback: projects reference PNG foreground mass and
 * OOXML element bounding boxes onto a 64x36 spatial grid to block blank/abandoned layouts
 * and giant table-imposter substitutions even in pure-Node sandboxes.
 */
async function runNodeCoarseLayoutAudit(inspection, refFiles) {
  const GW = 64;
  const GH = 36;
  const slideW = Math.max(1, inspection.slideSize?.width || 1280);
  const slideH = Math.max(1, inspection.slideSize?.height || 720);
  const slideArea = slideW * slideH;
  const count = Math.min(inspection.records.length, refFiles.length);
  const pairs = [];
  const issues = [];

  for (let i = 0; i < count; i++) {
    const rec = inspection.records[i];
    const refPath = refFiles[i];
    const refName = path.basename(refPath);
    let raw;
    try {
      raw = await fs.readFile(refPath);
    } catch {
      continue;
    }
    // Pure-Node decoder handles PNG natively (89 50 4E 47)
    if (raw.length < 8 || raw[0] !== 0x89 || raw[1] !== 0x50 || raw[2] !== 0x4e || raw[3] !== 0x47) {
      continue;
    }
    let img;
    try {
      img = decodePngToRgba(raw);
    } catch {
      continue;
    }
    const { width, height, rgba: data } = img;
    if (!data || width < 16 || height < 16) continue;

    // Estimate canvas background RGB from border ring samples
    let bgR = 0, bgG = 0, bgB = 0, bgN = 0;
    const samplePx = (px, py) => {
      const idx = (Math.min(height - 1, Math.max(0, py)) * width + Math.min(width - 1, Math.max(0, px))) * 4;
      bgR += data[idx];
      bgG += data[idx + 1];
      bgB += data[idx + 2];
      bgN++;
    };
    for (let s = 0; s < 12; s++) {
      const rx = Math.round(((s + 0.5) / 12) * (width - 1));
      const ry = Math.round(((s + 0.5) / 12) * (height - 1));
      samplePx(rx, 2);
      samplePx(rx, height - 3);
      samplePx(2, ry);
      samplePx(width - 3, ry);
    }
    bgR /= Math.max(1, bgN);
    bgG /= Math.max(1, bgN);
    bgB /= Math.max(1, bgN);

    const refGrid = new Uint8Array(GW * GH);
    let refActive = 0;
    for (let gy = 0; gy < GH; gy++) {
      const y0 = Math.floor((gy * height) / GH);
      const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / GH));
      for (let gx = 0; gx < GW; gx++) {
        const x0 = Math.floor((gx * width) / GW);
        const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / GW));
        let distSum = 0;
        let minL = 255;
        let maxL = 0;
        let samples = 0;
        const stepY = Math.max(1, Math.floor((y1 - y0) / 3));
        const stepX = Math.max(1, Math.floor((x1 - x0) / 3));
        for (let py = y0; py < y1; py += stepY) {
          for (let px = x0; px < x1; px += stepX) {
            const idx = (py * width + px) * 4;
            const r = data[idx], g = data[idx + 1], b = data[idx + 2];
            distSum += (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB)) / 3;
            const l = 0.299 * r + 0.587 * g + 0.114 * b;
            if (l < minL) minL = l;
            if (l > maxL) maxL = l;
            samples++;
          }
        }
        const meanDist = distSum / Math.max(1, samples);
        if (meanDist >= 24 || maxL - minL >= 28) {
          refGrid[gy * GW + gx] = 1;
          refActive++;
        }
      }
    }

    const genGrid = new Uint8Array(GW * GH);
    let tableArea = 0;
    let nonTableVisuals = 0;
    for (const el of rec.elements || []) {
      const pos = el.position;
      if (!pos || pos.width <= 0 || pos.height <= 0) continue;
      const area = pos.width * pos.height;
      if (area >= slideArea * 0.88 && el.kind !== "table") continue;
      if (el.kind === "table") {
        tableArea += area;
      } else {
        nonTableVisuals++;
      }
      const ex = pos.left ?? pos.x ?? 0;
      const ey = pos.top ?? pos.y ?? 0;
      const gx0 = Math.max(0, Math.floor((ex / slideW) * GW));
      const gy0 = Math.max(0, Math.floor((ey / slideH) * GH));
      const gx1 = Math.min(GW - 1, Math.floor(((ex + pos.width) / slideW) * GW));
      const gy1 = Math.min(GH - 1, Math.floor(((ey + pos.height) / slideH) * GH));
      for (let gy = gy0; gy <= gy1; gy++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          genGrid[gy * GW + gx] = 1;
        }
      }
    }

    let inter = 0, union = 0, genActive = 0;
    for (let k = 0; k < GW * GH; k++) {
      const r = refGrid[k], g = genGrid[k];
      if (g) genActive++;
      if (r && g) inter++;
      if (r || g) union++;
    }
    const refMassPct = Number(((refActive * 100) / (GW * GH)).toFixed(1));
    const genMassPct = Number(((genActive * 100) / (GW * GH)).toFixed(1));
    const coarseIoUPct = union > 0 ? Number(((inter * 100) / union).toFixed(1)) : 100.0;
    const tableAreaPct = Number(((tableArea * 100) / slideArea).toFixed(1));
    pairs.push({ slide: rec.slide, refName, coarseIoUPct, refMassPct, genMassPct, tableAreaPct });

    if (refMassPct >= 10.0 && coarseIoUPct < 22.0) {
      issues.push({
        code: "node_coarse_layout_drift",
        slide: rec.slide,
        refName,
        coarseIoUPct,
        refMassPct,
        genMassPct,
        message: `Slide ${rec.slide} ("${refName}") pure-Node 64x36 spatial block-mass IoU is ${coarseIoUPct}% (<22% floor; ref mass ${refMassPct}%, gen mass ${genMassPct}%) — layout topology abandoned or severely drifted`,
      });
    } else if (tableAreaPct >= 35.0 && (coarseIoUPct < 36.0 || nonTableVisuals <= 3)) {
      issues.push({
        code: "node_table_imposter",
        slide: rec.slide,
        refName,
        tableAreaPct,
        coarseIoUPct,
        message: `Slide ${rec.slide} ("${refName}") replaced layout with a giant ${tableAreaPct}% table (coarse IoU ${coarseIoUPct}%) — rebuild the reference visual diagram instead of substituting a generic table`,
      });
    }
  }

  const avgCoarseIoUPct = pairs.length
    ? Number((pairs.reduce((a, p) => a + p.coarseIoUPct, 0) / pairs.length).toFixed(1))
    : null;
  return { comparedCount: pairs.length, avgCoarseIoUPct, pairs, issues };
}

async function sha256File(filePath) {
  const buf = await fs.readFile(path.resolve(filePath));
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * If `inputPath` is a `.pdf`, renders `pageNo` (1-based) to PNG via `pdftoppm` (with `pypdfium2` / `fitz` fallback).
 */
async function ensureReferenceImagePath(inputPath, outDir, pageNo = 1, toolchain = discoverRenderToolchain()) {
  const abs = path.resolve(inputPath);
  if (!existsSync(abs)) {
    throw new Error(`Reference file not found: ${abs}`);
  }
  if (path.extname(abs).toLowerCase() !== ".pdf") {
    return abs;
  }
  await fs.mkdir(outDir, { recursive: true });
  const prefix = path.join(outDir, `pdf_p${pageNo}`);
  const outPng = `${prefix}.png`;
  if (toolchain.pdftoppm) {
    const res = spawnSync(
      toolchain.pdftoppm,
      ["-png", "-r", "220", "-f", String(pageNo), "-l", String(pageNo), "-singlefile", abs, prefix],
      { encoding: "utf8" }
    );
    if (res.status === 0 && existsSync(outPng)) return outPng;
  }
  if (toolchain.python3) {
    try {
      runVisionKernel("render-pdf-page", { pdfPath: abs, outPng, pageNo, dpi: 220 }, toolchain.python3);
      if (existsSync(outPng)) return outPng;
    } catch {
      // fall through to clear error below
    }
  }
  throw new Error(
    `Failed to render PDF page ${pageNo}: neither Poppler (pdftoppm) nor Python (pypdfium2 / pymupdf) is available. Convert PDF page to PNG or install Poppler.`
  );
}

function runVisionKernel(subcmd, argsJson, pythonBin) {
  const py = pythonBin || discoverRenderToolchain().python3 || (process.platform === "win32" ? "python" : "python3");
  const res = spawnSync(py, [VISION_KERNEL_PATH, subcmd, "-"], {
    input: JSON.stringify(argsJson),
    encoding: "utf8",
    maxBuffer: 25 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(
      `Python/Pillow vision kernel (${subcmd}) failed (install Pillow via \`pip install pillow\` if missing):\n${res.stderr || res.stdout}`
    );
  }
  return JSON.parse(res.stdout.trim());
}

function parseStrokeSpecs(raw) {
  if (!raw || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    return JSON.parse(trimmed);
  }
  // Semicolon-separated `x1,y1,x2,y2[,width[,fray]]`
  return trimmed
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const nums = entry.split(",").map((v) => Number(v.trim()));
      if (nums.length < 4 || nums.some((v) => !Number.isFinite(v))) {
        throw new Error(`Invalid --strokes entry "${entry}". Expected "x1,y1,x2,y2[,width]" or JSON array.`);
      }
      return {
        from: [nums[0], nums[1]],
        to: [nums[2], nums[3]],
        ...(nums[4] !== undefined ? { width: nums[4] } : {}),
        ...(nums[5] !== undefined ? { fray: nums[5] } : {}),
      };
    });
}

function parseCropSpecs(raw) {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry, idx) => {
      let name = `zone${idx + 1}`;
      let coordsStr = entry;
      if (entry.includes(":")) {
        const [n, c] = entry.split(":");
        name = n.trim().replace(/[^a-zA-Z0-9_-]/g, "_") || name;
        coordsStr = c.trim();
      }
      const nums = coordsStr.split(",").map((v) => Number(v.trim()));
      if (nums.length !== 4 || nums.some((v) => !Number.isFinite(v))) {
        throw new Error(`Invalid crop spec "${entry}". Expected "name:x,y,w,h" on 1280x720 canvas.`);
      }
      return { name, x: Math.round(nums[0]), y: Math.round(nums[1]), w: Math.round(nums[2]), h: Math.round(nums[3]) };
    });
}


function numericSortPaths(paths) {
  return [...paths].sort((a, b) =>
    path.basename(a).localeCompare(path.basename(b), undefined, { numeric: true, sensitivity: "base" })
  );
}

async function main() {
  // Normalize `--flag -12` negative numbers into `--flag=-12` so Node's parseArgs accepts negative angles/values naturally
  const rawArgs = process.argv.slice(2);
  const normalizedArgs = [];
  for (let i = 0; i < rawArgs.length; i++) {
    const cur = rawArgs[i];
    const next = rawArgs[i + 1];
    if (cur.startsWith("--") && !cur.includes("=") && next !== undefined && /^-\d+(\.\d+)?$/.test(next)) {
      normalizedArgs.push(`${cur}=${next}`);
      i++;
    } else {
      normalizedArgs.push(cur);
    }
  }

  const { values, positionals } = parseArgs({
    args: normalizedArgs,
    allowPositionals: true,
    options: {
      pptx: { type: "string" },
      final: { type: "string" },
      source: { type: "string" },
      "readonly-source": { type: "string" },
      "source-sha256": { type: "string" },
      map: { type: "string" },
      plan: { type: "string" },
      master: { type: "string" },
      "master-map": { type: "string" },
      "master-receipt": { type: "string" },
      "require-master-receipt": { type: "boolean" },
      "allow-unverified-master": { type: "boolean" },
      "allow-single-stage": { type: "boolean" },
      "pdf-spec": { type: "string" },
      pages: { type: "string" },
      "target-lang": { type: "string" },
      "latin-font": { type: "string" },
      "ea-font": { type: "string" },
      "keep-text": { type: "boolean" },
      "allow-unslotted": { type: "boolean" },
      "no-preserve-history": { type: "boolean" },
      out: { type: "string" },
      dpi: { type: "string" },
      page: { type: "string" },
      "anti-slop": { type: "string" },
      "font-policy": { type: "string" },
      "allow-full-bg-pic": { type: "boolean" },
      "require-render": { type: "boolean" },
      engine: { type: "string" },
      xray: { type: "boolean" },
      ref: { type: "string" },
      "ref-dir": { type: "string" },
      gen: { type: "string" },
      crops: { type: "string" },
      pdf: { type: "string" },
      gallery: { type: "string" },
      title: { type: "string" },
      preset: { type: "string" },
      strokes: { type: "string" },
      color: { type: "string" },
      opacity: { type: "string" },
      width: { type: "string" },
      height: { type: "string" },
      angle: { type: "string" },
      seed: { type: "string" },
      image: { type: "string" },
      mask: { type: "string" },
      "ref-crop": { type: "string" },
      "bg-color": { type: "string" },
      tolerance: { type: "string" },
      feather: { type: "string" },
      "left-depth": { type: "string" },
      "right-depth": { type: "string" },
      "flip-y": { type: "boolean" },
      "dry-run": { type: "boolean" },
      force: { type: "boolean" },
      "no-update-check": { type: "boolean" },
      "pixel-audit": { type: "boolean" },
      "no-pixel-audit": { type: "boolean" },
      "assets-dir": { type: "string" },
      outline: { type: "string" },
      "batch-size": { type: "string" },
      tpl: { type: "string" },
      portable: { type: "boolean" },
      lang: { type: "string" },
      "chrome-policy": { type: "string" },
    },
  });

  const cmd = positionals[0];

  if (cmd === "make-brush") {
    if (!values.out) {
      throw new Error("make-brush requires --out <path.png>");
    }
    const res = await createBrushPng({
      preset: values.preset || "ink-band",
      strokes: parseStrokeSpecs(values.strokes),
      color: values.color || "#C82829",
      opacity: values.opacity !== undefined ? Number(values.opacity) : 1,
      width: values.width ? Number(values.width) : 800,
      height: values.height ? Number(values.height) : 360,
      angle: values.angle !== undefined ? Number(values.angle) : undefined,
      seed: values.seed ? Number(values.seed) : 42,
      leftDepth: values["left-depth"] !== undefined ? Number(values["left-depth"]) : 0.62,
      rightDepth: values["right-depth"] !== undefined ? Number(values["right-depth"]) : 0.86,
      flipY: Boolean(values["flip-y"]),
      outPath: values.out,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "mask-image") {
    const imagePath = values.image || positionals[1];
    if (!imagePath || !values.out) {
      throw new Error("mask-image requires --image <src> and --out <out.png>");
    }
    const refCrop = values["ref-crop"]
      ? values["ref-crop"].split(",").map((v) => Number(v.trim()))
      : undefined;
    if (refCrop && (refCrop.length !== 4 || refCrop.some((v) => !Number.isFinite(v)))) {
      throw new Error(`Invalid --ref-crop "${values["ref-crop"]}". Expected 4 comma-separated numbers: x,y,w,h`);
    }
    const res = await applyAlphaMaskToImage({
      imagePath,
      strokes: parseStrokeSpecs(values.strokes),
      maskPreset: values.preset,
      maskPngPath: values.mask,
      refMaskPath: values.ref,
      refCrop,
      bgColor: values["bg-color"],
      bgTolerance: values.tolerance !== undefined ? Number(values.tolerance) : 28,
      feather: values.feather !== undefined ? Number(values.feather) : 0.8,
      width: values.width ? Number(values.width) : 600,
      height: values.height ? Number(values.height) : 800,
      angle: values.angle !== undefined ? Number(values.angle) : undefined,
      seed: values.seed ? Number(values.seed) : 42,
      leftDepth: values["left-depth"] !== undefined ? Number(values["left-depth"]) : 0.62,
      rightDepth: values["right-depth"] !== undefined ? Number(values["right-depth"]) : 0.86,
      flipY: Boolean(values["flip-y"]),
      outPath: values.out,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const depInfo = inspectRenderDeps({
    engine: values.engine || "",
    requireRender: Boolean(values["require-render"]),
  });
  const toolchain = depInfo.toolchain;
  if (cmd === "check-env") {
    const updateInfo = values["no-update-check"]
      ? null
      : await checkSkillUpdate({ force: false, skillDir: SKILL_DIR }).catch(() => null);
    console.log(
      JSON.stringify(
        {
          ok: true,
          version: KIT_VERSION,
          node: process.versions.node,
          mode: depInfo.canRender
            ? "full-visual"
            : depInfo.canVisualPreview
              ? "ooxml-preview"
              : "code-gates-only",
          previewEngine: depInfo.previewEngine,
          libreofficeAvailable: depInfo.canRenderLibreOffice,
          toolchain,
          missingRenderDeps: depInfo.missing,
          optionalLibreOfficeDeps: depInfo.optionalLibreOfficeDeps,
          installHint: depInfo.installHint,
          update: updateInfo?.available ? updateInfo : null,
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "check-update") {
    const res = await checkSkillUpdate({ force: true, skillDir: SKILL_DIR });
    console.log(
      JSON.stringify(
        res || { available: false, currentVersion: KIT_VERSION, reason: "disabled_or_offline" },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "update" || cmd === "self-update") {
    const res = await selfUpdateSkill({
      skillDir: SKILL_DIR,
      force: Boolean(values.force),
      dryRun: Boolean(values["dry-run"]),
    });
    console.log(JSON.stringify(res, null, 2));
    if (res && res.ok === false) process.exit(1);
    return;
  }

  if (cmd === "extract-assets") {
    const rawSource = values.source || values.pptx || positionals[1] || "";
    if (!rawSource) {
      throw new Error("extract-assets requires --source <template.pptx> [--out ./work/template_assets]");
    }
    const outDir = path.resolve(values.out || "./work/template_assets");
    const manifest = await extractTemplateAssets(rawSource, outDir);
    console.log(JSON.stringify({ ok: true, outDir, ...manifest }, null, 2));
    return;
  }

  if (cmd === "extract-spec") {
    const rawSource = values.source || values.pptx || values.pdf || values.ref || positionals[1] || "";
    if (!rawSource) {
      throw new Error(
        "extract-spec requires --source <path.pptx|path.pdf> [--target-lang en|zh] [--out ./work/design_spec.json] [--assets-dir ./work/template_assets]"
      );
    }
    const spec = await extractDesignSpec(rawSource, {
      targetLang: values["target-lang"] || "en",
      latinFont: values["latin-font"],
      eaFont: values["ea-font"],
      pages: values.pages,
      outPath: values.out,
    });
    let assetsSummary = null;
    if (values["assets-dir"] && path.extname(rawSource).toLowerCase() === ".pptx") {
      const assetsManifest = await extractTemplateAssets(rawSource, path.resolve(values["assets-dir"]));
      assetsSummary = {
        outDir: path.resolve(values["assets-dir"]),
        assetCount: assetsManifest.assetCount,
        vectorCount: assetsManifest.vectorCount,
        recommendedLogos: assetsManifest.recommendedLogos.slice(0, 4),
      };
    }
    if (values.out) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            schema: spec.schema,
            specPath: path.resolve(values.out),
            source: spec.source,
            typography: spec.typography,
            slotCount: spec.slotContracts.length,
            imageCount: spec.imageAudit.length,
            reviewImageCount: spec.imageAudit.filter((x) => x.classification !== "photo_or_asset_keep").length,
            ...(assetsSummary ? { extractedAssets: assetsSummary } : {}),
          },
          null,
          2
        )
      );
    } else {
      console.log(JSON.stringify(assetsSummary ? { ...spec, extractedAssets: assetsSummary } : spec, null, 2));
    }
    return;
  }

  if (cmd === "inspect") {
    const { manifest } = await inspectTemplateDeck({
      pptxPath: values.pptx || positionals[1],
      outDir: values.out,
    });
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }

  if (cmd === "validate-plan") {
    const { inspection } = await inspectTemplateDeck({ pptxPath: values.source || values.pptx });
    const map = JSON.parse(await fs.readFile(path.resolve(values.map), "utf8"));
    const res = validateTemplatePlan({ map, inspection });
    console.log(JSON.stringify(res, null, 2));
    if (res.status !== "pass") process.exit(1);
    return;
  }

  if (cmd === "prepare-starter") {
    const map = JSON.parse(await fs.readFile(path.resolve(values.map), "utf8"));
    const starter = await prepareStarterDeck({
      pptxPath: values.source || values.pptx,
      map,
      outPptxPath: values.out,
      targetLang: values["target-lang"],
      latinFont: values["latin-font"],
      eaFont: values["ea-font"],
    });
    console.log(
      JSON.stringify(
        {
          ok: true,
          starterPptx: path.resolve(values.out),
          ...(starter.lastLanguageAdaptation
            ? {
                languageAdaptation: {
                  targetLang: starter.lastLanguageAdaptation.targetLang,
                  latinFont: starter.lastLanguageAdaptation.latinFont,
                  eaFont: starter.lastLanguageAdaptation.eaFont,
                  adaptedShapes: starter.lastLanguageAdaptation.adaptedShapes,
                  verticalSpinesConverted: starter.lastLanguageAdaptation.verticalSpinesConverted,
                  horizontalPillsFlipped: starter.lastLanguageAdaptation.horizontalPillsFlipped,
                  chipsWidened: starter.lastLanguageAdaptation.chipsWidened,
                },
              }
            : {}),
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "assemble") {
    if (!values.plan || !values.out) {
      throw new Error("assemble requires --plan <assemble.json> --out <starter.pptx>");
    }
    const planPath = path.resolve(values.plan);
    const planDir = path.dirname(planPath);
    const rawPlan = JSON.parse(await fs.readFile(planPath, "utf8"));
    const resolvedSources = {};
    for (const [k, v] of Object.entries(rawPlan.sources || {})) {
      resolvedSources[k] = path.isAbsolute(v) ? v : path.resolve(planDir, v);
    }
    const baseSpec =
      rawPlan.base && !resolvedSources[rawPlan.base] && !path.isAbsolute(rawPlan.base)
        ? path.resolve(planDir, rawPlan.base)
        : rawPlan.base;
    const assembledOutPath = path.resolve(values.out);
    const assembled = await assembleDeck({
      base: baseSpec,
      sources: resolvedSources,
      slides: rawPlan.slides || [],
      outPptxPath: assembledOutPath,
      templateSources: Array.isArray(rawPlan.templateSources) ? rawPlan.templateSources : null,
    });
    const assembledSha256 = await sha256File(assembledOutPath);

    // Cryptographic Shard Receipt Aggregation & Auto-Derived Master Map:
    // 1) Pure Phase-1 shard merge (no bodyFrom): if EVERY referenced source carries a valid, SHA-256-matched
    //    `master_verified.json` (`passed: true`), emit an aggregated `master_verified.json` beside `assembledOutPath`
    //    so Phase-2 `verify --master <assembled.pptx>` works seamlessly without re-verifying every shard!
    // 2) Phase-2 shell+body graft (`bodyFrom`): auto-derive `assembled_master_map.json` mapping final slides -> master slides.
    const slideSpecs = Array.isArray(rawPlan.slides) ? rawPlan.slides : [];
    const usesBodyFrom = slideSpecs.some((s) => Boolean(s?.bodyFrom));
    let aggregatedReceiptPath = null;
    let shardReceiptStatus = "not_applicable";
    let autoMasterMapPath = null;
    let autoMasterMap = [];

    if (usesBodyFrom) {
      const bodySources = new Set();
      for (let i = 0; i < slideSpecs.length; i++) {
        const bf = slideSpecs[i]?.bodyFrom;
        if (bf && Number.isInteger(Number(bf.slide)) && Number(bf.slide) >= 1) {
          bodySources.add(bf.from);
          autoMasterMap.push({ slide: i + 1, masterSlide: Number(bf.slide), source: bf.from });
        }
      }
      if (autoMasterMap.length > 0 && bodySources.size === 1) {
        const cleanMap = autoMasterMap.map(({ slide, masterSlide }) => ({ slide, masterSlide }));
        autoMasterMapPath = path.join(path.dirname(assembledOutPath), "assembled_master_map.json");
        await fs.writeFile(autoMasterMapPath, JSON.stringify(cleanMap, null, 2) + "\n", "utf8");
        autoMasterMap = cleanMap;
      }
    } else if (slideSpecs.length > 0) {
      const defaultKey = typeof rawPlan.base === "string" && resolvedSources[rawPlan.base] ? rawPlan.base : null;
      const usedKeys = [...new Set(slideSpecs.map((s) => s.from || defaultKey).filter(Boolean))];
      const verifiedShards = [];
      let allShardsVerified = usedKeys.length > 0;
      let totalCompared = 0;
      let totalRefs = 0;
      const shardSlideUsage = new Map();
      for (const s of slideSpecs) {
        const k = s.from || defaultKey;
        shardSlideUsage.set(k, (shardSlideUsage.get(k) || 0) + 1);
      }

      for (const k of usedKeys) {
        const srcPath = resolvedSources[k];
        if (!srcPath || !existsSync(srcPath)) {
          allShardsVerified = false;
          continue;
        }
        const srcSha = await sha256File(srcPath);
        const srcDir = path.dirname(srcPath);
        const candidates = [
          path.join(srcDir, "master_verified.json"),
          path.join(srcDir, "qa_master", "master_verified.json"),
        ];
        const foundR = candidates.find((p) => existsSync(p)) || null;
        if (!foundR) {
          allShardsVerified = false;
          continue;
        }
        try {
          const parsed = JSON.parse(await fs.readFile(foundR, "utf8"));
          const shaOk =
            parsed?.schema === "yuanmou.master.verified/v1" &&
            parsed?.passed === true &&
            typeof parsed.masterSha256 === "string" &&
            parsed.masterSha256.toLowerCase() === srcSha.toLowerCase();
          if (!shaOk) {
            allShardsVerified = false;
            continue;
          }
          const usedCount = shardSlideUsage.get(k) || 0;
          const shardCompared = Number(parsed.comparedSlideCount ?? 0);
          totalCompared += Math.min(usedCount, shardCompared);
          totalRefs += Math.min(usedCount, Number(parsed.refCount ?? shardCompared));
          verifiedShards.push({
            key: k,
            masterPptx: srcPath,
            masterSha256: srcSha,
            receiptPath: foundR,
            verificationMode: parsed.verificationMode || "ooxml-preview",
            usedSlides: usedCount,
            avgEdgeSimilarityPct: parsed.avgEdgeSimilarityPct ?? null,
          });
        } catch {
          allShardsVerified = false;
        }
      }

      if (allShardsVerified && verifiedShards.length > 0) {
        const nonVisualShard = verifiedShards.some(
          (sh) => sh.verificationMode === "code-gates-only" || sh.verificationMode === "node-layout-audit"
        );
        const aggregatedReceipt = {
          schema: "yuanmou.master.verified/v1",
          passed: true,
          aggregatedFromShards: true,
          verificationMode: nonVisualShard ? "node-layout-audit" : "aggregated-shards",
          masterPptx: assembledOutPath,
          masterSha256: assembledSha256,
          masterCount: assembled.slides.count,
          refCount: totalRefs,
          comparedSlideCount: totalCompared,
          shards: verifiedShards,
          autoMasterMap: slideSpecs.map((_, idx) => ({ slide: idx + 1, masterSlide: idx + 1 })),
        };
        aggregatedReceiptPath = path.join(path.dirname(assembledOutPath), "master_verified.json");
        await fs.writeFile(aggregatedReceiptPath, JSON.stringify(aggregatedReceipt, null, 2) + "\n", "utf8");
        shardReceiptStatus = "verified_aggregated";
      } else if (verifiedShards.length > 0) {
        shardReceiptStatus = "incomplete_unverified_shards";
      }
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          assembledPptx: assembledOutPath,
          assembledSha256,
          slideCount: assembled.slides.count,
          slideSize: assembled.slideSize,
          shardReceiptStatus,
          aggregatedReceiptPath,
          autoMasterMapPath,
          autoMasterMapCount: autoMasterMap.length,
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "audit-fidelity") {
    const res = await auditTemplateFidelity({
      sourcePptxPath: values.source,
      finalPptxPath: values.pptx,
    });
    console.log(JSON.stringify(res, null, 2));
    if (!res.passed) process.exit(1);
    return;
  }

  if (cmd === "audit-receipt") {
    const target = path.resolve(values.pptx || positionals[1] || "");
    if (!existsSync(target)) {
      throw new Error(`audit-receipt requires an existing --pptx path (got: ${target})`);
    }
    const buf = await fs.readFile(target);
    const live = await validateDeckBuffer(buf, {
      antiSlop: values["anti-slop"] || "warn",
      fontPolicy: values["font-policy"] || "warn",
      allowFullBgPic: Boolean(values["allow-full-bg-pic"]),
    });
    const stem = path.basename(target, path.extname(target));
    const receiptPath = path.join(path.dirname(target), ".yuanmou-finalizer", `${stem}.${live.sha256.slice(0, 8)}.validation.json`);
    let receiptOnDisk = null;
    let receiptTampered = false;
    if (existsSync(receiptPath)) {
      receiptOnDisk = JSON.parse(await fs.readFile(receiptPath, "utf8"));
      if (
        receiptOnDisk.sha256 !== live.sha256 ||
        receiptOnDisk.failCount !== live.failCount ||
        (receiptOnDisk.receiptDigest && receiptOnDisk.receiptDigest !== live.receiptDigest)
      ) {
        receiptTampered = true;
      }
    }
    const authentic = Boolean(live.passed && receiptOnDisk && !receiptTampered);
    console.log(
      JSON.stringify(
        {
          authentic,
          receiptFound: Boolean(receiptOnDisk),
          receiptTampered,
          receiptPath,
          livePassed: live.passed,
          liveFailCount: live.failCount,
          liveWarnCount: live.warnCount,
          diskFailCount: receiptOnDisk?.failCount ?? null,
          diskWarnCount: receiptOnDisk?.warnCount ?? null,
          styleRichness: live.styleRichness,
          topFails: live.issues.filter((i) => i.severity === "fail").slice(0, 12),
        },
        null,
        2
      )
    );
    if (!authentic) process.exitCode = 1;
    return;
  }

  if (cmd === "finalize") {
    const res = await finalizeDeck({
      candidatePptxPath: values.pptx || positionals[1],
      outputPath: values.out,
      antiSlop: values["anti-slop"] || "warn",
      fontPolicy: values["font-policy"] || "warn",
      allowFullBgPic: Boolean(values["allow-full-bg-pic"]),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "critic-pack") {
    const pptxTarget = path.resolve(values.pptx || positionals[1] || "");
    if (!existsSync(pptxTarget)) {
      throw new Error(`critic-pack requires an existing --pptx <deck.pptx> (got: ${pptxTarget})`);
    }
    const outDir = path.resolve(values.out || path.join(path.dirname(pptxTarget), "critic_pack"));
    const batchSize = Math.max(1, Math.min(8, Number(values["batch-size"] || 5)));
    await fs.mkdir(outDir, { recursive: true });

    const buf = await fs.readFile(pptxTarget);
    const validation = await validateDeckBuffer(buf, {
      antiSlop: values["anti-slop"] || "warn",
      fontPolicy: values["font-policy"] || "warn",
      allowFullBgPic: Boolean(values["allow-full-bg-pic"]),
    });

    // Extract per-slide text digest directly from the PPTX so the cold-start critic catches semantic/count mismatches (e.g. "4 deliverables" listing only 3)
    const zipMap = readZipBuffer(buf);
    const slideXmlParts = [...zipMap.keys()]
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
      .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
    const slideDigests = slideXmlParts.map((partName, idx) => {
      const slideNo = idx + 1;
      const xml = zipMap.get(partName).toString("utf8");
      const texts = [...xml.matchAll(/<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/g)]
        .map((m) =>
          [...m[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
            .map((t) => t[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&quot;/g, '"'))
            .join("")
            .trim()
        )
        .filter(Boolean);
      const picCount = (xml.match(/<p:pic\b/g) || []).length;
      return {
        slide: slideNo,
        headline: texts[0]?.slice(0, 80) || "",
        textBlockCount: texts.length,
        picCount,
        snippets: texts.slice(0, 10).map((t) => t.slice(0, 72)),
      };
    });

    // Render high-res slides + run L3 real-pixel audit when visual renderer is available
    let renderedPngs = [];
    let pixelAudit = null;
    let comparePairs = null;
    if (depInfo.canVisualPreview) {
      const renderRes = await renderSlidesForPreview(pptxTarget, path.join(outDir, "slides_png"), depInfo, 180, {
        pixelAudit: !Boolean(values["no-pixel-audit"]),
      });
      renderedPngs = renderRes?.pngFiles || [];
      pixelAudit = renderRes?.pixelAudit || null;
      if (values["ref-dir"] && renderedPngs.length > 0 && toolchain.hasPillow) {
        const refDirAbs = path.resolve(values["ref-dir"]);
        const refFiles = numericSortPaths(
          (await fs.readdir(refDirAbs))
            .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
            .map((f) => path.join(refDirAbs, f))
        );
        if (refFiles.length > 0) {
          const multi = runVisionKernel(
            "multi-compare",
            { refs: refFiles, gens: renderedPngs, outDir: path.join(outDir, "compare"), batchSize: 4, xrayMode: "none" },
            toolchain.python3
          );
          comparePairs = multi.pairs || null;
        }
      }
    }

    const allIssues = [...(validation.issues || []), ...(pixelAudit?.issues || [])];
    const batches = [];
    const totalSlides = Math.max(slideDigests.length, renderedPngs.length);
    for (let start = 1; start <= totalSlides; start += batchSize) {
      const end = Math.min(totalSlides, start + batchSize - 1);
      const slideNums = [];
      for (let s = start; s <= end; s++) slideNums.push(s);
      const batchIssues = allIssues.filter((i) => i.slide >= start && i.slide <= end);
      batches.push({
        batchIndex: batches.length + 1,
        slides: slideNums,
        imagePaths: slideNums.map((s) => {
          const pair = comparePairs?.find((p) => p.slide === s);
          return pair?.pairJpg || renderedPngs[s - 1] || null;
        }).filter(Boolean),
        digests: slideDigests.filter((d) => d.slide >= start && d.slide <= end),
        failCount: batchIssues.filter((i) => i.severity === "fail").length,
        warnCount: batchIssues.filter((i) => i.severity === "warn").length,
        issues: batchIssues.slice(0, 20),
      });
    }

    const outlinePath = values.outline ? path.resolve(values.outline) : null;
    const criticPrompt = [
      "# Cold-Start Red-Team Visual Critic Protocol (Zero Author Bias)",
      "",
      `Target Deck: ${path.basename(pptxTarget)} (${totalSlides} slides, L2 fails=${validation.failCount}, L3 pixel fails=${pixelAudit?.failCount ?? 0}, warns=${validation.warnCount})`,
      ...(outlinePath ? [`Reference Outline: ${outlinePath}`] : []),
      "",
      "## Strict Role Rules",
      "- You are an **independent Red-Team visual critic** with ZERO sunk cost in this deck. Do NOT read build scripts.",
      "- Inspect EVERY slide image in each 5-slide batch at high resolution (`read_file` / image view).",
      "- Reject aggressively on ANY client-embarrassing P0 defect:",
      "  1. **Cropped / distorted visuals**: half-cut logos/characters, stretched/squashed screenshots, or unresolved grey placeholder icons.",
      "  2. **Semantic & count integrity**: heading claims N items (e.g. '4 deliverables') while slide lists fewer/more, broken numbers across lines, or missing chart legends/units.",
      "  3. **Collision & overflow**: text touching/crossing logos, photos, circles, borders, or table rows smashing into adjacent rows.",
      "  4. **Background clutter & contrast**: busy photos/handwritten text bleeding behind foreground text, or unreadable light-on-light banners.",
      "  5. **Visual fidelity**: stripped gradients/shadows or obvious visual drift vs reference (when side-by-side compare images are present).",
      "",
      "## Output Format (Concise & Actionable)",
      "- Verdict: `PASS` (zero P0 defects) or `REJECT` (list exact `Slide XX | P0 category | exact coordinate/fix`).",
      "- Circuit breaker: max **2** critic→repair rounds total.",
      "",
      "## Batches to Inspect",
      ...batches.map(
        (b) =>
          `- **Batch ${b.batchIndex} (Slides ${b.slides[0]}–${b.slides[b.slides.length - 1]})** [fails=${b.failCount}, warns=${b.warnCount}]:\n` +
          b.imagePaths.map((p) => `  - ${p}`).join("\n")
      ),
    ].join("\n");

    const promptPath = path.join(outDir, "CRITIC_PROMPT.md");
    const manifestPath = path.join(outDir, "critic_manifest.json");
    const manifest = {
      schema: "yuanmou.critic.pack/v1",
      pptx: pptxTarget,
      totalSlides,
      batchSize,
      recommendedSubagentCritic: totalSlides >= 6,
      maxCriticRounds: 2,
      l2FailCount: validation.failCount,
      l2WarnCount: validation.warnCount,
      l3PixelFailCount: pixelAudit?.failCount ?? 0,
      l3PixelWarnCount: pixelAudit?.warnCount ?? 0,
      outlinePath,
      promptPath,
      manifestPath,
      batches,
    };
    await fs.writeFile(promptPath, criticPrompt + "\n", "utf8");
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

    console.log(JSON.stringify({ ok: true, ...manifest }, null, 2));
    return;
  }

  if (cmd === "render") {
    if (values["require-render"] || !depInfo.canVisualPreview) {
      assertRenderDeps(depInfo);
    }
    const pptxTarget = path.resolve(values.pptx || positionals[1] || "");
    const outDir = path.resolve(values.out || path.join(path.dirname(pptxTarget), "slides_png"));
    const res = await renderSlidesForPreview(pptxTarget, outDir, depInfo, values.dpi ? Number(values.dpi) : 220, {
      pixelAudit: Boolean(values["pixel-audit"]),
    });
    if (res.engine === "libreoffice") {
      console.log(JSON.stringify({ renderer: "libreoffice", ...res.raw }, null, 2));
    } else {
      console.log(
        JSON.stringify(
          {
            renderer: "ooxml-preview",
            outDir,
            slideCount: res.pngFiles.length,
            pngFiles: res.pngFiles,
            ...(res.pixelAudit ? { pixelAudit: res.pixelAudit } : {}),
            notice: OOXML_PREVIEW_NOTICE,
          },
          null,
          2
        )
      );
    }
    return;
  }

  if (cmd === "inspect-ref") {
    const outDir = path.resolve(values.out || "./ref_inspect");
    if (values["ref-dir"]) {
      const refDirAbs = path.resolve(values["ref-dir"]);
      const refFiles = numericSortPaths(
        (await fs.readdir(refDirAbs))
          .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
          .map((f) => path.join(refDirAbs, f))
      );
      await fs.mkdir(outDir, { recursive: true });
      const items = refFiles.map((rf) => {
        const stem = path.basename(rf, path.extname(rf));
        return { refPath: rf, gridOut: path.join(outDir, `${stem}_grid.png`) };
      });
      const res = runVisionKernel("render-grids", { items }, toolchain.python3);
      console.log(JSON.stringify({ mode: "batch-grid", outDir, ...res }, null, 2));
      return;
    }
    const rawRef = values.ref || positionals[1] || "";
    const pageNo = values.page ? Number(values.page) : 1;
    let pdfProbe = null;
    if (path.extname(rawRef).toLowerCase() === ".pdf" && toolchain.python3) {
      try {
        pdfProbe = runVisionKernel("pdf-probe", { pdfPath: path.resolve(rawRef), pageNo }, toolchain.python3);
      } catch {
        pdfProbe = { available: false, pdfKind: "unknown" };
      }
    }
    const refPath = await ensureReferenceImagePath(rawRef, outDir, pageNo, toolchain);
    const crops = parseCropSpecs(values.crops);
    const res = runVisionKernel("inspect-ref", { refPath, outDir, crops, pdfProbe }, toolchain.python3);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  // Phase 1 First-Class Compiler: Vector/Hybrid PDF -> Pure Phase-1 Editable Master PPTX + Master Refs + Spec JSON
  if (cmd === "pdf-to-master") {
    const rawPdf = values.pdf || values.ref || positionals[1] || "";
    const absPdf = path.resolve(rawPdf);
    if (!rawPdf || !existsSync(absPdf)) {
      throw new Error(`pdf-to-master requires an existing --pdf <file.pdf> (got: ${rawPdf})`);
    }
    if (!toolchain.python3) {
      throw new Error("pdf-to-master requires python3 with PyMuPDF (`pip install pymupdf pillow`).");
    }
    const outDir = path.resolve(values.out || path.join(path.dirname(absPdf), "phase1_masters"));
    const refsDir = path.join(outDir, "master_refs");
    const placeholdersDir = path.join(outDir, "placeholders");
    const outPptx = path.resolve(values.pptx || path.join(outDir, "masters.pptx"));
    await fs.mkdir(outDir, { recursive: true });

    const pageList = values.pages ? parsePageSelectionSpec(values.pages) : [];
    const extracted = runVisionKernel(
      "pdf-extract-master",
      { pdfPath: absPdf, pages: pageList, refsDir },
      toolchain.python3
    );
    if (!extracted.available) {
      throw new Error(extracted.error || "PyMuPDF not available for pdf-to-master");
    }

    const pdfSpecPath = path.join(outDir, "pdf_master_spec.json");
    await fs.writeFile(pdfSpecPath, JSON.stringify(extracted, null, 2) + "\n", "utf8");

    const extractedPages = extracted.pages || [];
    const needsRebuild = (p) => p.pdfKind === "raster" || p.pdfKind === "png_heavy_diagram";
    const initialVectorPages = extractedPages.filter((p) => !needsRebuild(p));
    const demoteReasonByPage = new Map();

    // Lightweight static self-check & fragmentation triage on compiled vector pages:
    // Automatically demotes complex/fragmented vector PDFs that fail master-mode static checks into `rebuildPages`
    // so broken compiled pages never trap downstream Phase-1 workflows.
    let preflightCompiled = null;
    if (initialVectorPages.length > 0) {
      const probePptx = path.join(outDir, "_vector_preflight_probe.pptx");
      try {
        preflightCompiled = await compilePdfVectorSpecToMasterPptx({
          pages: initialVectorPages,
          outPptxPath: probePptx,
          placeholdersDir,
          keepText: Boolean(values["keep-text"]),
          targetLang: values["target-lang"],
          latinFont: values["latin-font"],
          eaFont: values["ea-font"],
          title: values.title || `Phase-1 Preflight (${path.basename(absPdf)})`,
        });
        const probeBuf = await fs.readFile(probePptx);
        const probeVal = await validateDeckBuffer(probeBuf, {
          antiSlop: "off",
          fontPolicy: "off",
          masterMode: true,
        });
        const failCodesBySlide = new Map();
        for (const iss of probeVal.issues || []) {
          if (iss.severity === "fail" && iss.slide >= 1) {
            if (!failCodesBySlide.has(iss.slide)) failCodesBySlide.set(iss.slide, []);
            failCodesBySlide.get(iss.slide).push(iss.code);
          }
        }
        initialVectorPages.forEach((vp, idx) => {
          const slideNo = idx + 1;
          const failCodes = failCodesBySlide.get(slideNo) || [];
          const fragmentedImages = (vp.rawImageCount || 0) >= 18 && (vp.overlappingImagePairs || 0) >= 1;
          const hyperFragmentedDrawings = (vp.texts?.length || 0) > 0 && (vp.drawings?.length || 0) > 180;
          if (failCodes.length > 0) {
            demoteReasonByPage.set(vp.page, `static_preflight_fail:${[...new Set(failCodes)].join(",")}`);
          } else if (fragmentedImages) {
            demoteReasonByPage.set(
              vp.page,
              `fragmented_overlapping_images:raw=${vp.rawImageCount},overlap=${vp.overlappingImagePairs}`
            );
          } else if (hyperFragmentedDrawings) {
            demoteReasonByPage.set(vp.page, `hyper_fragmented_drawings:${vp.drawings.length}`);
          }
        });
      } catch {
        // Non-fatal: keep initial classification if preflight cannot run
      } finally {
        await fs.rm(probePptx, { force: true }).catch(() => {});
      }
    }

    const vectorPages = extractedPages.filter((p) => !needsRebuild(p) && !demoteReasonByPage.has(p.page));
    const rebuildPages = extractedPages.filter((p) => needsRebuild(p) || demoteReasonByPage.has(p.page));
    const demotedPages = extractedPages
      .filter((p) => demoteReasonByPage.has(p.page))
      .map((p) => ({ page: p.page, originalKind: p.pdfKind, reason: demoteReasonByPage.get(p.page) }));

    // Automatically extract lossless RGBA embedded decorative assets (xref + smask) for all pages routed to visual rebuild
    let rebuildAssetsRes = null;
    const rebuildAssetsDir = path.join(outDir, "rebuild_assets");
    if (rebuildPages.length > 0 && toolchain.python3) {
      try {
        const resAssets = runVisionKernel(
          "pdf-extract-assets",
          {
            pdfPath: absPdf,
            pages: rebuildPages.map((p) => p.page),
            outDir: rebuildAssetsDir,
          },
          toolchain.python3
        );
        if (resAssets?.available) {
          rebuildAssetsRes = resAssets;
        }
      } catch {
        rebuildAssetsRes = null;
      }
    }

    if (extractedPages.length > 0 && vectorPages.length === 0) {
      await fs.rm(outPptx, { force: true });
      const rasterPages = rebuildPages.filter((p) => p.pdfKind === "raster").map((p) => p.page);
      const pngHeavyPages = rebuildPages.filter((p) => p.pdfKind === "png_heavy_diagram").map((p) => p.page);
      const rebuildGridsDir = path.join(outDir, "rebuild_grids");
      const gridPathByPage = new Map();
      if (toolchain.hasPillow) {
        const gridItems = extractedPages
          .filter((p) => p.refPath && existsSync(p.refPath))
          .map((p, idx) => {
            const gOut = path.join(
              rebuildGridsDir,
              `r${String(idx + 1).padStart(2, "0")}_p${String(p.page).padStart(2, "0")}_grid.png`
            );
            gridPathByPage.set(p.page, gOut);
            return { refPath: p.refPath, gridOut: gOut };
          });
        if (gridItems.length > 0) {
          try {
            runVisionKernel("render-grids", { items: gridItems }, toolchain.python3);
          } catch {
            gridPathByPage.clear();
          }
        }
      }
      console.log(
        JSON.stringify(
          {
            schema: "yuanmou.pdf.master.compiled/v1",
            mode: "fallback_to_bitmap",
            pdfPath: absPdf,
            pdfPageCount: extracted.pageCount,
            outDir,
            mastersPptx: null,
            pdfMasterSpecPath: pdfSpecPath,
            refDir: refsDir,
            rebuildGridDir: gridPathByPage.size > 0 ? rebuildGridsDir : null,
            rebuildAssetsDir: rebuildAssetsRes ? rebuildAssetsRes.outDir : null,
            rebuildAssetsManifest: rebuildAssetsRes ? rebuildAssetsRes.manifestPath : null,
            rebuildAssetCount: rebuildAssetsRes ? rebuildAssetsRes.totalPlacements : 0,
            slideCount: extractedPages.length,
            rasterPages,
            pngHeavyPages,
            demotedPages,
            pageSummary: extractedPages.map((p, idx) => ({
              masterSlide: idx + 1,
              pdfPage: p.page,
              pdfKind: demoteReasonByPage.has(p.page) ? "demoted_complex_vector" : p.pdfKind,
              demoteReason: demoteReasonByPage.get(p.page) || null,
              needsVisualRebuild: true,
              refPath: p.refPath,
              gridPath: gridPathByPage.get(p.page) || null,
            })),
            nextStepHint:
              pngHeavyPages.length > 0 && rasterPages.length === 0
                ? `PNG 叠层伪矢量图示 PDF（第 ${pngHeavyPages.join(",")} 页）：已导出高清参考图至 "${refsDir}"、1280×720 坐标标尺网格至 "${rebuildGridsDir}"、无损 RGBA 嵌入素材至 "${rebuildAssetsRes ? rebuildAssetsRes.outDir : "(none)"}" 及精确文字/配色坐标尺 "${pdfSpecPath}"，请以 3–4 页/批原生精绘骨架后执行 verify-master。`
                : `光栅/PNG 图示/自检降级主导 PDF：已导出高清参考图至 "${refsDir}"、1280×720 坐标标尺网格至 "${rebuildGridsDir}" 及无损 RGBA 素材清单 "${rebuildAssetsRes ? rebuildAssetsRes.manifestPath : "(none)"}"，请以 3–4 页/批按位图复刻路线精绘纯骨架母版并逐批 verify-master。`,
          },
          null,
          2
        )
      );
      return;
    }

    // Mixed PDF (both clean vector/hybrid pages AND raster / png_heavy_diagram / demoted pages):
    // Compile ONLY clean vector pages into `masters_vector.pptx` + emit split ref dirs, ruler grids, rebuild_assets, rebuild manifest & assembleDeck plan!
    if (vectorPages.length > 0 && rebuildPages.length > 0) {
      const mastersVectorPath = path.resolve(values.pptx || path.join(outDir, "masters_vector.pptx"));
      const vectorRefsDir = path.join(outDir, "vector_refs");
      const rebuildRefsDir = path.join(outDir, "rebuild_refs");
      const rebuildGridsDir = path.join(outDir, "rebuild_grids");
      await fs.mkdir(vectorRefsDir, { recursive: true });
      await fs.mkdir(rebuildRefsDir, { recursive: true });

      const vectorIdxByPage = new Map();
      for (let vi = 0; vi < vectorPages.length; vi++) {
        const vp = vectorPages[vi];
        vectorIdxByPage.set(vp.page, vi + 1);
        const dst = path.join(vectorRefsDir, `v${String(vi + 1).padStart(2, "0")}_p${String(vp.page).padStart(2, "0")}.png`);
        if (vp.refPath && existsSync(vp.refPath)) await fs.copyFile(vp.refPath, dst);
      }

      const rebuildIdxByPage = new Map();
      const rebuildEntries = [];
      const gridItems = [];
      for (let ri = 0; ri < rebuildPages.length; ri++) {
        const rp = rebuildPages[ri];
        rebuildIdxByPage.set(rp.page, ri + 1);
        const dst = path.join(rebuildRefsDir, `r${String(ri + 1).padStart(2, "0")}_p${String(rp.page).padStart(2, "0")}.png`);
        const gOut = path.join(rebuildGridsDir, `r${String(ri + 1).padStart(2, "0")}_p${String(rp.page).padStart(2, "0")}_grid.png`);
        if (rp.refPath && existsSync(rp.refPath)) {
          await fs.copyFile(rp.refPath, dst);
          gridItems.push({ refPath: dst, gridOut: gOut });
        }
        rebuildEntries.push({
          rebuiltSlide: ri + 1,
          pdfPage: rp.page,
          pdfKind: demoteReasonByPage.has(rp.page) ? "demoted_complex_vector" : rp.pdfKind,
          demoteReason: demoteReasonByPage.get(rp.page) || null,
          refPath: dst,
          gridPath: toolchain.hasPillow ? gOut : null,
          batch: Math.floor(ri / 4) + 1,
          hasTextRuler: (rp.texts?.length || 0) > 0,
        });
      }
      let hasRebuildGrids = false;
      if (toolchain.hasPillow && gridItems.length > 0) {
        try {
          runVisionKernel("render-grids", { items: gridItems }, toolchain.python3);
          hasRebuildGrids = true;
        } catch {
          for (const e of rebuildEntries) e.gridPath = null;
        }
      }

      const compiledVec = await compilePdfVectorSpecToMasterPptx({
        pages: vectorPages,
        outPptxPath: mastersVectorPath,
        placeholdersDir,
        keepText: Boolean(values["keep-text"]),
        targetLang: values["target-lang"],
        latinFont: values["latin-font"],
        eaFont: values["ea-font"],
        title: values.title || `Phase-1 Vector Masters (${path.basename(absPdf)})`,
      });

      const rebuildManifestPath = path.join(outDir, "rebuild_manifest.json");
      await fs.writeFile(
        rebuildManifestPath,
        JSON.stringify(
          {
            schema: "yuanmou.pdf.rebuild.manifest/v1",
            pdfPath: absPdf,
            pdfMasterSpecPath: pdfSpecPath,
            rebuildAssetsDir: rebuildAssetsRes ? rebuildAssetsRes.outDir : null,
            rebuildAssetsManifest: rebuildAssetsRes ? rebuildAssetsRes.manifestPath : null,
            batchSizeRecommendation: 4,
            rebuildPages: rebuildEntries,
          },
          null,
          2
        ) + "\n",
        "utf8"
      );

      const assemblePlanPath = path.join(outDir, "assemble_plan.json");
      await fs.writeFile(
        assemblePlanPath,
        JSON.stringify(
          {
            base: "vector",
            sources: {
              vector: path.basename(mastersVectorPath),
              rebuilt: "masters_rebuilt.pptx",
            },
            slides: extractedPages.map((p) =>
              vectorIdxByPage.has(p.page)
                ? { from: "vector", slide: vectorIdxByPage.get(p.page), pdfPage: p.page }
                : { from: "rebuilt", slide: rebuildIdxByPage.get(p.page), pdfPage: p.page }
            ),
          },
          null,
          2
        ) + "\n",
        "utf8"
      );

      console.log(
        JSON.stringify(
          {
            schema: "yuanmou.pdf.master.compiled/v1",
            mode: "mixed_split",
            pdfPath: absPdf,
            pdfPageCount: extracted.pageCount,
            outDir,
            mastersPptx: compiledVec.outPptxPath,
            mastersVectorPptx: compiledVec.outPptxPath,
            pdfMasterSpecPath: pdfSpecPath,
            refDir: refsDir,
            vectorRefDir: vectorRefsDir,
            rebuildRefDir: rebuildRefsDir,
            rebuildGridDir: hasRebuildGrids ? rebuildGridsDir : null,
            rebuildAssetsDir: rebuildAssetsRes ? rebuildAssetsRes.outDir : null,
            rebuildAssetsManifest: rebuildAssetsRes ? rebuildAssetsRes.manifestPath : null,
            rebuildAssetCount: rebuildAssetsRes ? rebuildAssetsRes.totalPlacements : 0,
            rebuildManifestPath,
            assemblePlanPath,
            placeholdersDir: compiledVec.placeholdersDir,
            slideCount: extractedPages.length,
            vectorSlideCount: vectorPages.length,
            rebuildPageCount: rebuildPages.length,
            vectorPages: vectorPages.map((p) => p.page),
            rasterPages: rebuildPages.filter((p) => p.pdfKind === "raster").map((p) => p.page),
            pngHeavyPages: rebuildPages.filter((p) => p.pdfKind === "png_heavy_diagram").map((p) => p.page),
            demotedPages,
            totalImageSlots: compiledVec.totalImageSlots,
            totalTextSlots: compiledVec.totalTextSlots,
            pageSummary: extractedPages.map((p, idx) => {
              const vSlide = vectorIdxByPage.get(p.page);
              if (vSlide) {
                const summary = compiledVec.pageSummary[vSlide - 1];
                return { ...summary, originalOrder: idx + 1, vectorSlide: vSlide };
              }
              return {
                originalOrder: idx + 1,
                rebuiltSlide: rebuildIdxByPage.get(p.page),
                pdfPage: p.page,
                pdfKind: demoteReasonByPage.has(p.page) ? "demoted_complex_vector" : p.pdfKind,
                demoteReason: demoteReasonByPage.get(p.page) || null,
                needsVisualRebuild: true,
                refPath: p.refPath,
              };
            }),
            nextStepHint: `Mixed PDF split: 1) Keep ${vectorPages.length} compiled vector slide(s) in "${compiledVec.outPptxPath}" (verify with --ref-dir "${vectorRefsDir}"); 2) Rebuild ONLY the ${rebuildPages.length} page(s) in "${rebuildManifestPath}" (with RGBA assets in "${rebuildAssetsRes ? rebuildAssetsRes.outDir : "(none)"}") in 3–4 slide batches into "${path.join(outDir, "masters_rebuilt.pptx")}"; 3) Merge via \`deck_cli.mjs assemble --plan "${assemblePlanPath}" --out "${path.join(outDir, "masters.pptx")}"\`.`,
          },
          null,
          2
        )
      );
      return;
    }

    const compiled = await compilePdfVectorSpecToMasterPptx({
      pages: extractedPages,
      outPptxPath: outPptx,
      placeholdersDir,
      keepText: Boolean(values["keep-text"]),
      targetLang: values["target-lang"],
      latinFont: values["latin-font"],
      eaFont: values["ea-font"],
      title: values.title || `Phase-1 Pure Masters (${path.basename(absPdf)})`,
    });

    console.log(
      JSON.stringify(
        {
          schema: "yuanmou.pdf.master.compiled/v1",
          mode: "vector_compiled",
          pdfPath: absPdf,
          pdfPageCount: extracted.pageCount,
          outDir,
          mastersPptx: compiled.outPptxPath,
          pdfMasterSpecPath: pdfSpecPath,
          refDir: refsDir,
          placeholdersDir: compiled.placeholdersDir,
          slideCount: compiled.slideCount,
          totalImageSlots: compiled.totalImageSlots,
          totalTextSlots: compiled.totalTextSlots,
          pageSummary: compiled.pageSummary,
          nextStepHint: `Run: node deck_cli.mjs verify-master --pptx "${compiled.outPptxPath}" --ref-dir "${refsDir}" --pdf-spec "${pdfSpecPath}" --out "${path.join(outDir, "qa_master")}"`,
        },
        null,
        2
      )
    );
    return;
  }

  // Phase 1 Hard Gate: Verify Pure Layout Masters (`masters.pptx`) against references with 50% X-Ray Overlays,
  // Edge Structure Similarity, and Dominant Tilt Angle Delta BEFORE Phase-2 content filling begins!
  if (cmd === "verify-master") {
    const masterPath = path.resolve(values.pptx || positionals[1] || "");
    if (!existsSync(masterPath)) {
      throw new Error(`verify-master requires an existing --pptx <masters.pptx> (got: ${masterPath})`);
    }
    const outDir = path.resolve(values.out || path.join(path.dirname(masterPath), "qa_master"));
    const siblingReceiptPath = path.join(path.dirname(masterPath), "master_verified.json");
    await fs.mkdir(outDir, { recursive: true });

    const buf = await fs.readFile(masterPath);
    const validation = await validateDeckBuffer(buf, {
      antiSlop: "off",
      fontPolicy: values["font-policy"] || "warn",
      allowFullBgPic: Boolean(values["allow-full-bg-pic"]),
      masterMode: true,
    });
    if (!validation.passed) {
      if (existsSync(siblingReceiptPath)) {
        await fs.rm(siblingReceiptPath, { force: true }).catch(() => {});
      }
      const summary = validation.issues
        .filter((i) => i.severity === "fail")
        .map((i) => `  - [${i.gate}/${i.code}] ${i.message}`)
        .join("\n");
      throw new Error(`verify-master blocked by static gates (${validation.failCount} failure(s)):\n${summary}`);
    }

    // Extract per-master slot inventory (with total <p:pic> area % + normalized photo mask boxes for structure edge audit)
    const { inspection } = await inspectTemplateDeck({ pptxPath: masterPath });
    const slideW = Math.max(1, inspection.slideSize?.width || 1280);
    const slideH = Math.max(1, inspection.slideSize?.height || 720);
    const slideArea = slideW * slideH;
    const picMaskBoxesPerSlide = [];
    const masterInventory = inspection.records.map((rec) => {
      const imgEls = rec.elements.filter((e) => e.kind === "image" || e.hasImageFill);
      const maskBoxes = [];
      for (const e of imgEls) {
        const pos = e.position;
        if (!pos || pos.width <= 8 || pos.height <= 8) continue;
        const x0 = Math.max(0, Math.min(1, (pos.left ?? 0) / slideW));
        const y0 = Math.max(0, Math.min(1, (pos.top ?? 0) / slideH));
        const x1 = Math.max(0, Math.min(1, ((pos.left ?? 0) + pos.width) / slideW));
        const y1 = Math.max(0, Math.min(1, ((pos.top ?? 0) + pos.height) / slideH));
        if (x1 > x0 && y1 > y0) maskBoxes.push([x0, y0, x1, y1]);
      }
      picMaskBoxesPerSlide.push(maskBoxes);
      const imgArea = imgEls.reduce(
        (acc, e) => acc + Math.max(0, e.position?.width || 0) * Math.max(0, e.position?.height || 0),
        0
      );
      return {
        masterSlide: rec.slide,
        imageCount: imgEls.length,
        imageAreaPct: Number(Math.min(100, (imgArea * 100) / slideArea).toFixed(1)),
        textCount: rec.elements.filter((e) => e.kind === "shape" || e.kind === "textbox").length,
        namedSlots: rec.elements.filter((e) => /^slot[:_-]/i.test(e.name || "")).map((e) => ({ name: e.name, kind: e.kind })),
      };
    });

    // Resolve reference image files upfront so Pillow-only reference diversity + pure-OOXML collapse audit
    // runs identically in BOTH `full-visual` AND `code-gates-only` (no LibreOffice) environments!
    let refFiles = [];
    if (values["ref-dir"]) {
      const refDirAbs = path.resolve(values["ref-dir"]);
      refFiles = numericSortPaths(
        (await fs.readdir(refDirAbs))
          .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
          .map((f) => path.join(refDirAbs, f))
      );
    } else if (values.ref) {
      const pageNo = values.page ? Number(values.page) : 1;
      refFiles = [await ensureReferenceImagePath(values.ref, outDir, pageNo, toolchain)];
    }

    let refDiversity = null;
    if (refFiles.length >= 6 && toolchain.hasPillow) {
      try {
        refDiversity = runVisionKernel("ref-diversity", { refs: refFiles }, toolchain.python3);
      } catch {
        refDiversity = null;
      }
    }
    const structuralCollapseAudit = auditStructuralCollapse(buf, { refDiversity });

    const refCountMismatch =
      Boolean(values["ref-dir"]) && refFiles.length !== masterInventory.length
        ? {
            code: "ref_count_mismatch",
            masterCount: masterInventory.length,
            refCount: refFiles.length,
            message: `verify-master --ref-dir has ${refFiles.length} reference image(s) for ${masterInventory.length} master slide(s) — every master slide must be compared 1:1 (no partial-ref cherry-picking)`,
          }
        : null;
    const refCountAuditPassed = !refCountMismatch;

    const wantStrictLibreOffice =
      Boolean(values["require-render"]) || (values.engine || "").trim().toLowerCase() === "libreoffice";
    if (!depInfo.canVisualPreview) {
      if (wantStrictLibreOffice) assertRenderDeps(depInfo);
      const unslottedSlides = masterInventory.filter((m) => m.namedSlots.length === 0).map((m) => m.masterSlide);
      const enforceSlots = !Boolean(values["allow-unslotted"]);
      const slotContractPassed = unslottedSlides.length === 0;
      const nodeAudit = refFiles.length > 0 ? await runNodeCoarseLayoutAudit(inspection, refFiles) : null;
      const lowFidelityIssues = nodeAudit?.issues || [];
      const fidelityAuditPassed = lowFidelityIssues.length === 0;
      const passed =
        validation.passed &&
        refCountAuditPassed &&
        fidelityAuditPassed &&
        (!enforceSlots || slotContractPassed) &&
        structuralCollapseAudit.passed;
      const manifestPath = path.join(outDir, "master_verified.json");
      const receipt = {
        schema: "yuanmou.master.verified/v1",
        passed,
        verificationMode: nodeAudit && nodeAudit.comparedCount > 0 ? "node-layout-audit" : "code-gates-only",
        visualRenderer: "node-layout-audit",
        masterPptx: masterPath,
        masterSha256: validation.sha256,
        masterCount: masterInventory.length,
        refCount: refFiles.length,
        comparedSlideCount: nodeAudit?.comparedCount || 0,
        refCountAuditPassed,
        refCountMismatch,
        masterInventory,
        slotContractPassed,
        unslottedSlides,
        structuralCollapsePassed: structuralCollapseAudit.passed,
        structuralCollapseAudit,
        nodeLayoutAudit: nodeAudit,
        fidelityAuditPassed,
        lowFidelityIssues,
        angleAuditPassed: true,
        angleMismatches: [],
      };
      await fs.writeFile(manifestPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
      if (siblingReceiptPath !== manifestPath) {
        if (passed) {
          await fs.writeFile(siblingReceiptPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
        } else if (existsSync(siblingReceiptPath)) {
          await fs.rm(siblingReceiptPath, { force: true }).catch(() => {});
        }
      }
      console.log(JSON.stringify({ ...receipt, manifestPath, siblingReceiptPath: passed ? siblingReceiptPath : null }, null, 2));
      if (!passed) process.exitCode = 1;
      return;
    }

    if (values["require-render"] && !depInfo.canRender) {
      assertRenderDeps(depInfo);
    }
    const renderRes = await renderSlidesForPreview(
      masterPath,
      path.join(outDir, "master_slides_png"),
      depInfo,
      values.dpi ? Number(values.dpi) : 220
    );
    const renderedPngs = renderRes.pngFiles;

    let multi = null;
    let comparePdf = null;
    const enableXray = Boolean(values.xray);
    const pdfOut = values.pdf ? path.resolve(values.pdf) : path.join(outDir, "master_compare.pdf");
    if (refFiles.length > 0 && renderedPngs.length > 0 && toolchain.hasPillow) {
      multi = runVisionKernel(
        "multi-compare",
        {
          refs: refFiles,
          gens: renderedPngs,
          outDir,
          batchSize: 4,
          xrayMode: enableXray ? "all" : "none",
          picMaskBoxes: picMaskBoxesPerSlide,
        },
        toolchain.python3
      );
      comparePdf = runVisionKernel(
        "build-pdf",
        {
          outPdf: pdfOut,
          pages: multi.pairs.map((p) => ({
            label: enableXray
              ? `Master ${String(p.slide).padStart(2, "0")}  |  左：原图 (${p.refName}) ｜ 中：50% 叠图 ｜ 右：纯骨架母版  |  边缘结构 ${p.edgeSimilarityPct}%`
              : `Master ${String(p.slide).padStart(2, "0")}  |  左：原图 (${p.refName})   vs   右：纯骨架母版  |  边缘结构 ${p.edgeSimilarityPct}%`,
            imgPath: enableXray ? p.xrayJpg || p.pairJpg : p.pairJpg,
          })),
        },
        toolchain.python3
      );
    }

    const angleMismatches = multi?.angleMismatches || [];
    const missingPhotoSlotIssues = [];

    // Optional vector PDF spec cross-check (auto-discovered beside masters.pptx or passed via `--pdf-spec`)
    let pdfSpecPages = null;
    const candidateSpecPath = values["pdf-spec"]
      ? path.resolve(values["pdf-spec"])
      : path.join(path.dirname(masterPath), "pdf_master_spec.json");
    if (existsSync(candidateSpecPath)) {
      try {
        const parsedSpec = JSON.parse(await fs.readFile(candidateSpecPath, "utf8"));
        if (Array.isArray(parsedSpec?.pages)) pdfSpecPages = parsedSpec.pages;
      } catch {
        pdfSpecPages = null;
      }
    }

    const lowFidelityIssues = [];
    if (multi?.pairs?.length) {
      for (const p of multi.pairs) {
        const inv = masterInventory.find((m) => m.masterSlide === p.slide);
        if (inv && typeof p.refPhotoTilePct === "number" && p.refPhotoTilePct >= 20.0) {
          const minPhotoAreaPct = Number(Math.max(4.0, p.refPhotoTilePct * 0.22).toFixed(1));
          if (inv.imageCount === 0) {
            missingPhotoSlotIssues.push({
              code: "missing_photo_slot_on_photo_ref",
              slide: p.slide,
              refName: p.refName,
              refPhotoTilePct: p.refPhotoTilePct,
              masterImageCount: inv.imageCount,
              message: `Master slide ${p.slide} has 0 <p:pic> image slots while reference "${p.refName}" has ${p.refPhotoTilePct}% photographic content — keep a real replaceable photo slot (using a clean neutral placeholder if needed) instead of solid color blocks or text cards`,
            });
          } else if (inv.imageAreaPct < minPhotoAreaPct) {
            missingPhotoSlotIssues.push({
              code: "tiny_dummy_photo_slot",
              slide: p.slide,
              refName: p.refName,
              refPhotoTilePct: p.refPhotoTilePct,
              masterImageCount: inv.imageCount,
              masterImageAreaPct: inv.imageAreaPct,
              minRequiredAreaPct: minPhotoAreaPct,
              message: `Master slide ${p.slide} only has ${inv.imageAreaPct}% total <p:pic> area (required >=${minPhotoAreaPct}%) while reference "${p.refName}" has ${p.refPhotoTilePct}% photographic content — do not bypass photo-slot checks with tiny dummy images`,
            });
          }
        }

        // Structural fidelity hard floor (border-artifact-free edge IoU; principled allowance to 28% ONLY when >=40% photo ref keeps >=18% real photo placeholders)
        const hasHeavyPhotoPlaceholders =
          typeof p.refPhotoTilePct === "number" &&
          p.refPhotoTilePct >= 40.0 &&
          inv &&
          inv.imageAreaPct >= 18.0;
        const minSlideEdge = hasHeavyPhotoPlaceholders ? 28.0 : 32.0;
        if (typeof p.edgeSimilarityPct === "number" && p.edgeSimilarityPct < minSlideEdge) {
          lowFidelityIssues.push({
            code: "low_edge_fidelity_slide",
            slide: p.slide,
            refName: p.refName,
            edgeSimilarityPct: p.edgeSimilarityPct,
            similarityPct: p.similarityPct,
            minRequiredEdgePct: minSlideEdge,
            message: `Master slide ${p.slide} ("${p.refName}") edge similarity is ${p.edgeSimilarityPct}% (<${minSlideEdge}% floor; pixel sim ${p.similarityPct}%) — layout topology drifted from reference; re-inspect grid/compare_batch (add --xray if needed) and rebuild geometry 1:1`,
          });
        } else if (
          typeof p.similarityPct === "number" &&
          typeof p.edgeSimilarityPct === "number" &&
          p.similarityPct < 75.0 &&
          p.edgeSimilarityPct < 42.0
        ) {
          lowFidelityIssues.push({
            code: "low_pixel_fidelity_slide",
            slide: p.slide,
            refName: p.refName,
            edgeSimilarityPct: p.edgeSimilarityPct,
            similarityPct: p.similarityPct,
            minRequiredSimilarityPct: 75.0,
            message: `Master slide ${p.slide} ("${p.refName}") pixel similarity is ${p.similarityPct}% (<75% with edge ${p.edgeSimilarityPct}%) — canvas color/fill mass diverged severely from reference`,
          });
        }
      }
    }

    // Vector PDF expected image-slot count check (catches dropping e.g. 6 photo slots down to 2!)
    if (pdfSpecPages && pdfSpecPages.length > 0) {
      for (let idx = 0; idx < Math.min(pdfSpecPages.length, masterInventory.length); idx++) {
        const pgSpec = pdfSpecPages[idx];
        const inv = masterInventory[idx];
        if (!pgSpec || !inv || pgSpec.pdfKind === "raster" || pgSpec.pdfKind === "png_heavy_diagram") continue;
        const expectedImgs = Number(pgSpec.expectedImageCount ?? pgSpec.images?.length ?? 0);
        const minRequired = expectedImgs >= 2 ? Math.ceil(expectedImgs * 0.5) : expectedImgs;
        if (expectedImgs >= 1 && inv.imageCount < minRequired) {
          if (!missingPhotoSlotIssues.some((x) => x.slide === inv.masterSlide)) {
            missingPhotoSlotIssues.push({
              code: "vector_pdf_image_slots_dropped",
              slide: inv.masterSlide,
              pdfPage: pgSpec.page,
              expectedImageCount: expectedImgs,
              masterImageCount: inv.imageCount,
              message: `Master slide ${inv.masterSlide} (PDF P${pgSpec.page}) only has ${inv.imageCount} <p:pic> slot(s), but the vector PDF contains ${expectedImgs} embedded images — keep replaceable photo placeholders instead of dropping photo slots`,
            });
          }
        }
      }
    }

    const unslottedSlides = masterInventory.filter((m) => m.namedSlots.length === 0).map((m) => m.masterSlide);
    const enforceSlots = !Boolean(values["allow-unslotted"]);
    const slotContractPassed = unslottedSlides.length === 0;
    const avgEdgeSimilarityPct = multi?.pairs?.length
      ? Number((multi.pairs.reduce((acc, x) => acc + x.edgeSimilarityPct, 0) / multi.pairs.length).toFixed(1))
      : null;
    if (multi?.pairs?.length >= 2 && avgEdgeSimilarityPct !== null && avgEdgeSimilarityPct < 38.0) {
      lowFidelityIssues.push({
        code: "low_edge_fidelity_batch",
        slideCount: multi.pairs.length,
        avgEdgeSimilarityPct,
        minRequiredAvgEdgePct: 38.0,
        message: `Batch average edge similarity is ${avgEdgeSimilarityPct}% across ${multi.pairs.length} slides (<38% hard floor) — fix lowestPages geometry before moving to the next batch or Phase 2`,
      });
    }
    const fidelityAuditPassed = lowFidelityIssues.length === 0;
    const lowestPages = multi?.pairs?.length
      ? [...multi.pairs]
          .sort((a, b) => a.edgeSimilarityPct - b.edgeSimilarityPct)
          .slice(0, 5)
          .map((x) => ({
            slide: x.slide,
            ref: x.refName,
            edgeSimilarityPct: x.edgeSimilarityPct,
            rawEdgeSimilarityPct: x.rawEdgeSimilarityPct ?? x.edgeSimilarityPct,
            structureEdgeSimilarityPct: x.structureEdgeSimilarityPct ?? x.edgeSimilarityPct,
            picMaskAreaPct: x.picMaskAreaPct ?? 0,
            structureMaskCapped: Boolean(x.structureMaskCapped),
            similarityPct: x.similarityPct,
          }))
      : [];
    const manifestPath = path.join(outDir, "master_verified.json");
    const passed =
      validation.passed &&
      refCountAuditPassed &&
      fidelityAuditPassed &&
      angleMismatches.length === 0 &&
      missingPhotoSlotIssues.length === 0 &&
      (!enforceSlots || slotContractPassed) &&
      structuralCollapseAudit.passed;
    const verificationMode =
      renderRes.engine === "libreoffice"
        ? enableXray
          ? "full-visual-xray"
          : "full-visual"
        : enableXray
          ? "ooxml-preview-xray"
          : "ooxml-preview";
    const receipt = {
      schema: "yuanmou.master.verified/v1",
      passed,
      verificationMode,
      visualRenderer: renderRes.engine,
      ...(renderRes.engine === "ooxml-preview" ? { previewNotice: OOXML_PREVIEW_NOTICE } : {}),
      masterPptx: masterPath,
      masterSha256: validation.sha256,
      masterCount: renderedPngs.length,
      refCount: refFiles.length,
      comparedSlideCount: multi?.pairs?.length || 0,
      refCountAuditPassed,
      refCountMismatch,
      avgEdgeSimilarityPct,
      lowestPages,
      localHotspots: multi?.localHotspots || [],
      fidelityAuditPassed,
      lowFidelityIssues,
      angleAuditPassed: angleMismatches.length === 0,
      angleMismatches,
      photoSlotAuditPassed: missingPhotoSlotIssues.length === 0,
      missingPhotoSlotIssues,
      slotContractPassed,
      unslottedSlides,
      structuralCollapsePassed: structuralCollapseAudit.passed,
      structuralCollapseAudit,
      styleRichness: validation.styleRichness,
      ...(renderedPngs.length > 8
        ? {
            batchingWarning: `verify-master received ${renderedPngs.length} slides at once (>8). For >=8-slide decks, split into 4-5 slide shards (subagents when available, or sequential batch_0k.pptx verified shard-by-shard + deck_cli.mjs assemble) to prevent context dilution and visual flattening.`,
          }
        : {}),
      ...(validation.styleRichness?.visualFlatteningSuspected
        ? {
            visualFlatteningWarning: `Detected 0 gradients and 0 drop shadows across ${validation.styleRichness.totalSlides} slides — check whether reference gradients/shadows/diagrams were lazily flattened into plain solid boxes.`,
          }
        : {}),
      compareBatches: multi?.compareBatches || [],
      xrayBatches: multi?.xrayBatches || [],
      masterComparePdf: comparePdf,
      masterInventory,
      manifestPath,
      siblingReceiptPath: passed ? siblingReceiptPath : null,
    };
    await fs.writeFile(manifestPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
    if (siblingReceiptPath !== manifestPath) {
      if (passed) {
        await fs.writeFile(siblingReceiptPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
      } else if (existsSync(siblingReceiptPath)) {
        await fs.rm(siblingReceiptPath, { force: true }).catch(() => {});
      }
    }
    console.log(JSON.stringify(receipt, null, 2));
    if (!passed) {
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === "diff") {
    const outDir = path.resolve(values.out || "./visual_diff");
    const pageNo = values.page ? Number(values.page) : 1;
    const refPath = await ensureReferenceImagePath(values.ref || "", outDir, pageNo, toolchain);
    const genPath = path.resolve(values.gen || "");
    const crops = parseCropSpecs(values.crops);
    const res = runVisionKernel("diff", { refPath, genPath, outDir, crops, autoCrops: true }, toolchain.python3);

    if (values.gallery) {
      const slides = [
        {
          title: values.title || "全页并排对比（左：参考模板原图 ｜ 右：最终成稿）",
          caption: `整页像素相似度 ${res.fullSimilarityPct}%（MAE=${res.fullMae}）`,
          pngPath: res.sideBySidePng,
          weapons: ["左原图 vs 右成稿", "Base64 内联防裂图"],
        },
        {
          title: "三联 50% 半透明 X 光叠图校准（左原图 ｜ 中叠图 ｜ 右成稿）",
          caption: "用于核查形状边界、梯形斜率、弧边曲率与文字对齐重合度",
          pngPath: res.overlay3PanelPng,
          weapons: ["50% Alpha 叠图校准"],
        },
        ...res.zoomCrops.map((z) => ({
          title: `局部 2× 放大精检：${z.name}`,
          caption: `区域 [${z.box.join(", ")}] · 局部相似度 ${z.similarityPct}%`,
          pngPath: z.zoomPng2x,
          weapons: ["2× 局部放大精检"],
        })),
      ];
      res.galleryHtml = await buildShowcaseGalleryHtml({
        title: values.title || "渊眸 PPT 引擎 · 参考原图 vs 成稿视觉精检画廊",
        subtitle: "左：参考模板原图 ｜ 右：@yuanmou/pptx-kit 零依赖原生可编辑成稿",
        pptxPath: values.pptx ? path.resolve(values.pptx) : "",
        slides,
        outHtmlPath: path.resolve(values.gallery),
      });
    }

    console.log(JSON.stringify(res, null, 2));
    return;
  }

  // One-Shot Verification Pipeline: Optional Read-Only Source Hash + 6-Group (15-Check) Finalizer + Optional Render + Multi-Page QA PDF & Batch JPGs
  if (cmd === "verify") {
    const candidatePath = path.resolve(values.pptx || positionals[1] || "");
    if (!existsSync(candidatePath)) {
      throw new Error(`verify requires an existing --pptx path (got: ${candidatePath})`);
    }
    const outDir = path.resolve(values.out || path.join(path.dirname(candidatePath), "qa_verify"));
    await fs.mkdir(outDir, { recursive: true });

    // 1) Optional read-only source file integrity check
    let sourceIntegrity = null;
    if (values["readonly-source"]) {
      const actualSha = await sha256File(values["readonly-source"]);
      if (values["source-sha256"] && values["source-sha256"].toLowerCase() !== actualSha.toLowerCase()) {
        throw new Error(
          `[READONLY VIOLATION] Source file "${values["readonly-source"]}" SHA-256 changed (expected ${values["source-sha256"]}, got ${actualSha})`
        );
      }
      sourceIntegrity = { path: path.resolve(values["readonly-source"]), sha256: actualSha, intact: true };
    }

    // 1b) Phase-1 -> Phase-2 Master Receipt SHA-256 + Slot Integrity audit (receipt enforced BY DEFAULT whenever `--master` is supplied)
    let masterAudit = null;
    let masterReceipt = null;
    let twoStageAudit =
      values["ref-dir"] || values.ref
        ? { enforced: false, reason: "no_master_flag" }
        : null;
    if (values.master) {
      const masterAbs = path.resolve(values.master);
      const actualMasterSha = await sha256File(masterAbs);
      const receiptCandidates = [
        values["master-receipt"] ? path.resolve(values["master-receipt"]) : null,
        path.join(path.dirname(masterAbs), "master_verified.json"),
        path.join(path.dirname(masterAbs), "qa_master", "master_verified.json"),
      ].filter(Boolean);
      const foundReceiptPath = receiptCandidates.find((p) => existsSync(p)) || null;
      let parsedMasterReceipt = null;
      if (foundReceiptPath) {
        const parsed = JSON.parse(await fs.readFile(foundReceiptPath, "utf8"));
        parsedMasterReceipt = parsed;
        if (parsed.schema !== "yuanmou.master.verified/v1" || parsed.passed !== true) {
          throw new Error(
            `[MASTER_RECEIPT_INVALID] Phase-1 receipt "${foundReceiptPath}" has schema=${parsed.schema}, passed=${parsed.passed} — fix Phase-1 masters and re-run \`verify-master\` before Phase 2!`
          );
        }
        if (typeof parsed.masterSha256 !== "string" || !/^[0-9a-f]{64}$/i.test(parsed.masterSha256)) {
          throw new Error(
            `[MASTER_RECEIPT_INVALID] Phase-1 receipt "${foundReceiptPath}" is missing a valid 64-hex masterSha256 digest — re-run \`verify-master\` to issue an authentic receipt!`
          );
        }
        if (parsed.masterSha256.toLowerCase() !== actualMasterSha.toLowerCase()) {
          throw new Error(
            `[MASTER_RECEIPT_STALE] Master "${masterAbs}" SHA-256 (${actualMasterSha.slice(0, 12)}) does not match verified receipt "${foundReceiptPath}" (${parsed.masterSha256.slice(0, 12)}) — re-run \`verify-master\` after editing masters!`
          );
        }
        if (
          !values["allow-unverified-master"] &&
          depInfo.canVisualPreview &&
          (values["ref-dir"] || values.ref)
        ) {
          const expectedCompared = Math.max(1, Number(parsed.masterCount || 1));
          const actualCompared = Number(parsed.comparedSlideCount ?? 0);
          const uncomparedMode =
            parsed.verificationMode === "code-gates-only" || parsed.verificationMode === "node-layout-audit";
          if (uncomparedMode || actualCompared < expectedCompared) {
            throw new Error(
              `[MASTER_RECEIPT_UNCOMPARED] Phase-1 receipt "${foundReceiptPath}" was NOT visually compared against references (mode=${parsed.verificationMode}, comparedSlideCount=${actualCompared}/${expectedCompared}) — re-run \`verify-master --pptx ... --ref-dir ...\` before Phase 2!`
            );
          }
        }
        masterReceipt = { status: "verified", path: foundReceiptPath, masterSha256: actualMasterSha };
      } else if (!values["allow-unverified-master"]) {
        throw new Error(
          `[MASTER_RECEIPT_MISSING] Phase-2 \`verify --master\` requires a verified \`master_verified.json\` receipt for "${masterAbs}" — run \`deck_cli.mjs verify-master\` in Phase 1 first (or pass --allow-unverified-master for explicit override)!`
        );
      } else {
        masterReceipt = { status: "bypassed_explicitly", masterSha256: actualMasterSha };
      }

      let slideMap = [];
      if (values["master-map"]) {
        const rawMap = values["master-map"].trim();
        if (existsSync(path.resolve(rawMap))) {
          slideMap = JSON.parse(await fs.readFile(path.resolve(rawMap), "utf8"));
        } else {
          slideMap = rawMap
            .split(/[,;\s]+/)
            .filter(Boolean)
            .map((tok) => {
              const [s, m] = tok.split(":").map((n) => Number(n.trim()));
              return { slide: s, masterSlide: m };
            })
            .filter((x) => Number.isInteger(x.slide) && Number.isInteger(x.masterSlide));
        }
      } else {
        const autoMapCandidate = path.join(path.dirname(candidatePath), "assembled_master_map.json");
        if (existsSync(autoMapCandidate)) {
          try {
            const autoParsed = JSON.parse(await fs.readFile(autoMapCandidate, "utf8"));
            if (Array.isArray(autoParsed) && autoParsed.length > 0) slideMap = autoParsed;
          } catch {
            // ignore
          }
        } else if (Array.isArray(parsedMasterReceipt?.autoMasterMap) && parsedMasterReceipt.autoMasterMap.length > 0) {
          slideMap = parsedMasterReceipt.autoMasterMap;
        }
      }
      masterAudit = await auditMasterSlotIntegrity({
        masterPptxPath: values.master,
        finalPptxPath: candidatePath,
        slideMap,
      });
      if (!masterAudit.passed) {
        const msg = masterAudit.issues
          .filter((i) => i.severity === "fail")
          .map((i) => `  - [${i.code}] ${i.message}`)
          .join("\n");
        throw new Error(`verify blocked by Phase-1/Phase-2 master slot integrity audit:\n${msg}`);
      }
      twoStageAudit = {
        enforced: true,
        receiptStatus: masterReceipt.status,
        masterAuditPassed: masterAudit.passed,
      };
    } else if (values["ref-dir"] && !values.source && !values["allow-single-stage"]) {
      throw new Error(
        `[TWO_STAGE_BYPASS_BLOCKED] \`verify --ref-dir\` requires a verified Phase-1 \`--master <masters.pptx>\` (or Channel-A \`--source <orig.pptx>\`) — never merge Phase 1 & Phase 2 into one step! Run \`deck_cli.mjs verify-master\` first, or pass \`--allow-single-stage\` only for explicit diagnostics.`
      );
    }

    // 1c) Pure-OOXML cross-slide structural collapse guard (works even without LibreOffice whenever `--ref-dir` is supplied)
    let structuralCollapseAudit = null;
    if (values["ref-dir"] && toolchain.hasPillow) {
      const refDirAbs = path.resolve(values["ref-dir"]);
      if (existsSync(refDirAbs)) {
        const refFilesForCollapse = numericSortPaths(
          (await fs.readdir(refDirAbs))
            .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
            .map((f) => path.join(refDirAbs, f))
        );
        if (refFilesForCollapse.length >= 6) {
          let refDiversity = null;
          try {
            refDiversity = runVisionKernel("ref-diversity", { refs: refFilesForCollapse }, toolchain.python3);
          } catch {
            refDiversity = null;
          }
          if (refDiversity) {
            const candBuf = await fs.readFile(candidatePath);
            structuralCollapseAudit = auditStructuralCollapse(candBuf, { refDiversity });
            if (!structuralCollapseAudit.passed) {
              const cMsg = structuralCollapseAudit.issues
                .filter((i) => i.severity === "fail")
                .map((i) => `  - [${i.gate}/${i.code}] ${i.message}`)
                .join("\n");
              throw new Error(`verify blocked by structural collapse audit:\n${cMsg}`);
            }
          }
        }
      }
    }

    // 2) Atomic 6-group validation (publish `--final` with automatic history archival if supplied, else validate candidate)
    const preserveHistory = !Boolean(values["no-preserve-history"]);
    let validation;
    let targetPptx = candidatePath;
    let archivedPreviousPptx = null;
    if (values.final) {
      const finRes = await finalizeDeck({
        candidatePptxPath: candidatePath,
        outputPath: values.final,
        antiSlop: values["anti-slop"] || "fail",
        fontPolicy: values["font-policy"] || "warn",
        allowFullBgPic: Boolean(values["allow-full-bg-pic"]),
        preserveHistory,
        tplPptxPath: values.source || null,
      });
      validation = finRes.validation;
      targetPptx = finRes.outputPath;
      archivedPreviousPptx = finRes.archivedPreviousPath || null;
    } else {
      const buf = await fs.readFile(candidatePath);
      validation = await validateDeckBuffer(buf, {
        antiSlop: values["anti-slop"] || "fail",
        fontPolicy: values["font-policy"] || "warn",
        allowFullBgPic: Boolean(values["allow-full-bg-pic"]),
        tplPptxPath: values.source || null,
      });
      if (!validation.passed) {
        const summary = validation.issues
          .filter((i) => i.severity === "fail")
          .map((i) => `  - [${i.gate}/${i.code}] ${i.message}`)
          .join("\n");
        throw new Error(`verify blocked (${validation.failCount} failure(s)):\n${summary}`);
      }
    }
    const prioritizedWarnSummary = summarizePrioritizedWarnings(validation.issues, 12);

    // 3) Render all slides via default zero-LibreOffice native OOXML preview OR optional LibreOffice (Tier-3 pure-Node fallback if neither exists)
    const wantStrictLibreOffice =
      Boolean(values["require-render"]) || (values.engine || "").trim().toLowerCase() === "libreoffice";
    if (!depInfo.canVisualPreview) {
      if (wantStrictLibreOffice) {
        assertRenderDeps(depInfo);
      }
      let nodeLayoutAudit = null;
      if (values["ref-dir"]) {
        const refDirAbs = path.resolve(values["ref-dir"]);
        if (existsSync(refDirAbs)) {
          const refFilesNode = numericSortPaths(
            (await fs.readdir(refDirAbs))
              .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
              .map((f) => path.join(refDirAbs, f))
          );
          if (refFilesNode.length > 0) {
            const { inspection } = await inspectTemplateDeck({ pptxPath: targetPptx });
            nodeLayoutAudit = await runNodeCoarseLayoutAudit(inspection, refFilesNode);
          }
        }
      }
      console.log(
        JSON.stringify(
          {
            passed: validation.passed,
            verificationMode:
              nodeLayoutAudit && nodeLayoutAudit.comparedCount > 0 ? "node-layout-audit" : "code-gates-only",
            visualVerified: false,
            visualRenderer: "node-layout-audit",
            pptx: targetPptx,
            archivedPreviousPptx,
            masterReceipt,
            masterAudit,
            twoStageAudit,
            structuralCollapseAudit,
            nodeLayoutAudit,
            gates: validation.gates,
            failCount: validation.failCount,
            warnCount: validation.warnCount,
            warnByCode: prioritizedWarnSummary.warnByCode,
            warnings: prioritizedWarnSummary.warnings,
            sourceIntegrity,
            visualVerification: {
              status: "skipped_missing_deps",
              missingDeps: depInfo.missing,
              installHint: depInfo.installHint,
              notice:
                "All 6 static gate groups passed and PPTX was published, but visual rendering was skipped due to missing LibreOffice and Python Pillow. Report this truthfully and do NOT fabricate visual previews.",
            },
            renderedSlides: [],
            qaSheetPng: null,
            compareBatches: [],
            xrayBatches: [],
            comparePdf: null,
            diff: null,
          },
          null,
          2
        )
      );
      return;
    }

    if (values["require-render"] && !depInfo.canRender) {
      assertRenderDeps(depInfo);
    }

    const renderDir = path.join(outDir, "slides_png");
    const renderRes = await renderSlidesForPreview(targetPptx, renderDir, depInfo, values.dpi ? Number(values.dpi) : 220, {
      pixelAudit: !Boolean(values["no-pixel-audit"]),
    });
    const pixelAudit = renderRes.pixelAudit || null;
    const pixelAuditPassed = !pixelAudit || pixelAudit.failCount === 0;

    // 4) Stitch 1-image QA contact sheet ONLY when no `--ref-dir` compare batches exist (avoids redundant postage-stamp renders & token waste)
    const renderedPngs = renderRes.pngFiles;
    let qaSheet = null;
    if (renderedPngs.length > 0 && toolchain.hasPillow && !values["ref-dir"]) {
      qaSheet = runVisionKernel(
        "contact-sheet",
        {
          pngs: renderedPngs,
          outPng: path.join(outDir, "qa_sheet.png"),
        },
        toolchain.python3
      );
    }

    // 5) Optional reference diff (single --ref OR multi-page --ref-dir) + multi-page QA PDF & compare_batch/xray_batch JPGs (zero HTML)
    let diffRes = null;
    let compareBatches = [];
    let xrayBatches = [];
    let comparePdf = null;
    let archivedPreviousPdf = null;
    const pdfOut = values.pdf
      ? path.resolve(values.pdf)
      : values.gallery
        ? path.resolve(values.gallery.replace(/\.html?$/i, ".pdf"))
        : path.join(outDir, "qa_compare.pdf");

    if (preserveHistory && values.pdf && existsSync(pdfOut)) {
      archivedPreviousPdf = await archivePreviousDeliveredFile(pdfOut);
    }

    if (values["ref-dir"] && renderedPngs.length > 0 && toolchain.hasPillow) {
      const refDirAbs = path.resolve(values["ref-dir"]);
      const refFiles = numericSortPaths(
        (await fs.readdir(refDirAbs))
          .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
          .map((f) => path.join(refDirAbs, f))
      );
      const genFiles = numericSortPaths(renderedPngs);
      if (refFiles.length === 0) {
        throw new Error(`--ref-dir "${refDirAbs}" contains no image files (.png/.jpg/.webp)`);
      }
      const multi = runVisionKernel(
        "multi-compare",
        {
          refs: refFiles,
          gens: genFiles,
          outDir,
          batchSize: 4,
          xrayMode: values.xray ? "flagged" : "none",
        },
        toolchain.python3
      );
      diffRes = {
        mode: "multi-page",
        pairCount: multi.pairs.length,
        avgSimilarityPct: Number(
          (multi.pairs.reduce((acc, x) => acc + x.similarityPct, 0) / Math.max(1, multi.pairs.length)).toFixed(1)
        ),
        avgEdgeSimilarityPct: Number(
          (multi.pairs.reduce((acc, x) => acc + x.edgeSimilarityPct, 0) / Math.max(1, multi.pairs.length)).toFixed(1)
        ),
        angleMismatches: multi.angleMismatches || [],
        localHotspots: multi.localHotspots || [],
        lowestPages: [...multi.pairs]
          .sort((a, b) => a.edgeSimilarityPct - b.edgeSimilarityPct)
          .slice(0, 5)
          .map((x) => ({
            slide: x.slide,
            ref: x.refName,
            edgeSimilarityPct: x.edgeSimilarityPct,
            similarityPct: x.similarityPct,
          })),
      };
      compareBatches = multi.compareBatches;
      xrayBatches = multi.xrayBatches || [];
      comparePdf = runVisionKernel(
        "build-pdf",
        {
          outPdf: pdfOut,
          pages: multi.pairs.map((p) => ({
            label: `Slide ${String(p.slide).padStart(2, "0")}  |  左：原模板 (${p.refName})   vs   右：原生可编辑成稿  |  边缘结构 ${p.edgeSimilarityPct}%`,
            imgPath: p.pairJpg,
          })),
        },
        toolchain.python3
      );
    } else if (values.ref && renderedPngs.length > 0 && toolchain.hasPillow) {
      const pageNo = values.page ? Number(values.page) : 1;
      const refPng = await ensureReferenceImagePath(values.ref, outDir, pageNo, toolchain);
      const genPng = renderedPngs[Math.min(Math.max(0, pageNo - 1), renderedPngs.length - 1)];
      const crops = parseCropSpecs(values.crops);
      diffRes = runVisionKernel("diff", { refPath: refPng, genPath: genPng, outDir, crops, autoCrops: true }, toolchain.python3);
      comparePdf = runVisionKernel(
        "build-pdf",
        {
          outPdf: pdfOut,
          pages: [
            {
              label: `全页并排对比（左：参考原图 ｜ 右：最终成稿）· 相似度 ${diffRes.fullSimilarityPct}%`,
              imgPath: diffRes.sideBySidePng,
            },
            ...(values.xray
              ? [
                  {
                    label: "三联 50% 半透明叠图校准",
                    imgPath: diffRes.overlay3PanelPng,
                  },
                ]
              : []),
            ...diffRes.zoomCrops.map((z) => ({
              label: `局部 2x 放大精检：${z.name} [${z.box.join(", ")}] · 局部相似度 ${z.similarityPct}%`,
              imgPath: z.zoomPng2x,
            })),
          ],
        },
        toolchain.python3
      );
    } else if (renderedPngs.length > 0 && toolchain.hasPillow) {
      const sorted = numericSortPaths(renderedPngs);
      comparePdf = runVisionKernel(
        "build-pdf",
        {
          outPdf: pdfOut,
          pages: sorted.map((p, idx) => ({
            label: `Slide ${String(idx + 1).padStart(2, "0")}  |  @yuanmou/pptx-kit 原生可编辑成稿（fail=0, warn=${validation.warnCount}）`,
            imgPath: p,
          })),
        },
        toolchain.python3
      );
    }

    const overallPassed = Boolean(validation.passed && pixelAuditPassed);
    if (!overallPassed) {
      process.exitCode = 1;
    }

    console.log(
      JSON.stringify(
        {
          passed: overallPassed,
          verificationMode: renderRes.engine === "libreoffice" ? "full-visual" : "ooxml-preview",
          visualVerified: true,
          visualRenderer: renderRes.engine,
          ...(renderRes.engine === "ooxml-preview"
            ? {
                visualVerification: {
                  status: "ooxml_preview",
                  renderer: "ooxml-preview",
                  missingDeps: depInfo.missing,
                  installHint: depInfo.installHint,
                  notice: OOXML_PREVIEW_NOTICE,
                },
              }
            : {}),
          pptx: targetPptx,
          archivedPreviousPptx,
          archivedPreviousPdf,
          masterReceipt,
          masterAudit,
          twoStageAudit,
          structuralCollapseAudit,
          styleRichness: validation.styleRichness,
          ...(validation.styleRichness?.visualFlatteningSuspected
            ? {
                visualFlatteningWarning: `Detected 0 gradients and 0 drop shadows across ${validation.styleRichness.totalSlides} slides — verify reference visual depth was not stripped into flat boxes.`,
              }
            : {}),
          gates: validation.gates,
          failCount: validation.failCount,
          warnCount: validation.warnCount,
          ...(pixelAudit
            ? {
                pixelAuditPassed,
                pixelAudit: {
                  failCount: pixelAudit.failCount,
                  warnCount: pixelAudit.warnCount,
                  issues: pixelAudit.issues.slice(0, 20),
                },
              }
            : {}),
          ...(renderedPngs.length >= 6
            ? {
                recommendedNextStep:
                  "Deck has >=6 slides — run `deck_cli.mjs critic-pack` and invoke an independent cold-start Red-Team Visual Critic subagent (5 slides/batch, max 2 rounds) before final delivery.",
              }
            : {}),
          warnByCode: prioritizedWarnSummary.warnByCode,
          warnings: prioritizedWarnSummary.warnings,
          sourceIntegrity,
          renderedSlides: renderedPngs,
          qaSheetPng: qaSheet?.qaSheetPng || null,
          compareBatches,
          xrayBatches,
          comparePdf,
          diff: diffRes,
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === "local-board") {
    if (!values.out) {
      throw new Error("local-board requires --out <selection_board.html> and --plan <local_plan.json> (or --tpl <template.pptx>)");
    }
    const outHtmlPath = path.resolve(values.out);
    const cacheDir = path.join(path.dirname(outHtmlPath), "_local_board_cache");
    await fs.mkdir(cacheDir, { recursive: true });

    let planDir = process.cwd();
    let rawPlan = {};
    if (values.plan) {
      const planPath = path.resolve(values.plan);
      planDir = path.dirname(planPath);
      rawPlan = JSON.parse(await fs.readFile(planPath, "utf8"));
    }

    const resolveRel = (p) => (!p ? null : path.isAbsolute(p) ? p : path.resolve(planDir, p));
    const tplPath = resolveRel(values.tpl || rawPlan.template || rawPlan.tpl || null);
    if (!values.plan && !tplPath) {
      throw new Error("local-board requires --plan <local_plan.json> or --tpl <template.pptx>");
    }

    const pptxRenderCache = new Map();
    const renderPptxCached = async (pPath, tag) => {
      const abs = path.resolve(pPath);
      if (pptxRenderCache.has(abs)) return pptxRenderCache.get(abs);
      if (!existsSync(abs)) throw new Error(`local-board PPTX not found: ${abs}`);
      const h = createHash("sha1").update(abs).digest("hex").slice(0, 8);
      const subDir = path.join(cacheDir, `${tag}_${h}`);
      const res = await renderSlidesForPreview(abs, subDir, depInfo, 150);
      const pngs = res?.pngFiles || [];
      pptxRenderCache.set(abs, pngs);
      return pngs;
    };

    const pdfRenderCache = new Map();
    const renderPdfPageCached = async (pPath, pageNo) => {
      const abs = path.resolve(pPath);
      const key = `${abs}#${pageNo}`;
      if (pdfRenderCache.has(key)) return pdfRenderCache.get(key);
      if (!existsSync(abs)) throw new Error(`local-board PDF not found: ${abs}`);
      const h = createHash("sha1").update(abs).digest("hex").slice(0, 8);
      const outDirPdf = path.join(cacheDir, `pdf_${h}`);
      const png = await ensureReferenceImagePath(abs, outDirPdf, pageNo, toolchain);
      pdfRenderCache.set(key, png);
      return png;
    };

    let tplPngs = [];
    if (tplPath) {
      tplPngs = await renderPptxCached(tplPath, "tpl");
    }

    const ANCHOR_ROLES = new Set(["cover", "toc", "divider", "closing"]);
    const defaultTplSlideForRole = (role) => {
      if (tplPngs.length === 0) return null;
      if (role === "cover") return 1;
      if (role === "closing") return tplPngs.length;
      if (role === "toc") return Math.min(2, tplPngs.length);
      if (role === "divider") return Math.min(3, tplPngs.length);
      return null;
    };

    const rawPages = Array.isArray(rawPlan.pages)
      ? rawPlan.pages
      : Array.isArray(rawPlan.sections)
        ? rawPlan.sections
        : tplPngs.map((_, i) => ({
            pageId: `p${i + 1}`,
            pageBadge: `P${i + 1}`,
            pageTitle: `Template Slide ${i + 1}`,
            role: i === 0 ? "cover" : i === tplPngs.length - 1 ? "closing" : "body",
            tplSlide: i + 1,
          }));

    const lockedAnchorPages = [];
    const boardSections = [];
    for (let idx = 0; idx < rawPages.length; idx++) {
      const pg = rawPages[idx];
      const pageId = pg.pageId || `p${idx + 1}`;
      const pageBadge = pg.pageBadge || `P${idx + 1}`;
      const pageTitle = pg.pageTitle || pg.title || `Slide ${idx + 1}`;
      const role = String(pg.role || pg.pageRole || "body").toLowerCase();
      const candidates = [];

      // Auto-lock anchor pages (cover/toc/divider/closing) to untouched official `.pptx` template slides
      if (tplPngs.length > 0 && (ANCHOR_ROLES.has(role) || Number.isInteger(pg.tplSlide))) {
        const sNo = Number.isInteger(pg.tplSlide) ? pg.tplSlide : defaultTplSlideForRole(role);
        if (sNo && sNo >= 1 && sNo <= tplPngs.length) {
          const isAnchor = ANCHOR_ROLES.has(role);
          if (isAnchor) lockedAnchorPages.push({ pageId, role, tplSlide: sNo });
          candidates.push({
            contentPageId: `tpl:slide${sNo}`,
            localPreviewPath: tplPngs[sNo - 1],
            archetype: role,
            deckTitle: path.basename(tplPath),
            layoutSummary: isAnchor
              ? `🔒 官方模板锚点直拷锁版（assembleDeck { from: "tpl", slide: ${sNo} }，严禁重画）`
              : `官方模板内页参考（slide ${sNo}）`,
            selectionSlotRole: "exact_intent",
            matchReasons: [
              isAnchor ? `🔒 官方 .pptx 模板锚点直拷 (slide ${sNo})` : `官方 .pptx 模板页 (slide ${sNo})`,
            ],
          });
        }
      }

      const rawCands = Array.isArray(pg.candidates) ? pg.candidates : [];
      for (let ci = 0; ci < rawCands.length; ci++) {
        const c = rawCands[ci];
        let localPreviewPath = null;
        let cid = c.id || c.contentPageId || `${pageId}_c${ci + 1}`;
        let srcLabel = c.label || "";
        if (c.image || c.localPreviewPath) {
          localPreviewPath = resolveRel(c.image || c.localPreviewPath);
          srcLabel = srcLabel || path.basename(localPreviewPath);
        } else if (c.source) {
          const srcAbs = resolveRel(c.source);
          const ext = path.extname(srcAbs).toLowerCase();
          if (ext === ".pdf") {
            const pNo = Number(c.page || 1);
            localPreviewPath = await renderPdfPageCached(srcAbs, pNo);
            cid = c.id || `${path.basename(srcAbs, ext)}:p${pNo}`;
            srcLabel = srcLabel || `${path.basename(srcAbs)} P${pNo}`;
          } else if (ext === ".pptx") {
            const sNo = Number(c.slide || c.page || 1);
            const pngs = await renderPptxCached(srcAbs, "ref");
            if (sNo >= 1 && sNo <= pngs.length) {
              localPreviewPath = pngs[sNo - 1];
            }
            cid = c.id || `${path.basename(srcAbs, ext)}:s${sNo}`;
            srcLabel = srcLabel || `${path.basename(srcAbs)} S${sNo}`;
          } else {
            localPreviewPath = srcAbs;
            srcLabel = srcLabel || path.basename(srcAbs);
          }
        }
        candidates.push({
          contentPageId: cid,
          localPreviewPath,
          archetype: c.archetype || role,
          deckTitle: srcLabel || cid,
          layoutSummary: c.summary || c.layoutSummary || srcLabel,
          matchReasons: Array.isArray(c.matchReasons) ? c.matchReasons : c.reason ? [c.reason] : [srcLabel],
        });
      }

      boardSections.push({
        pageId,
        pageBadge,
        pageTitle,
        brief: pg.brief || (ANCHOR_ROLES.has(role) && tplPath ? `官方模板 ${role} 锚点锁版` : ""),
        copyPolicy: pg.copyPolicy || "distill",
        sourceImagePath: resolveRel(pg.sourceImagePath || null),
        sourceMarkdown: pg.sourceMarkdown || undefined,
        candidates,
      });
    }

    const boardPlanPath = path.join(cacheDir, "board_plan.json");
    await fs.writeFile(
      boardPlanPath,
      JSON.stringify({ deck: rawPlan.deck || {}, sections: boardSections }, null, 2) + "\n",
      "utf8"
    );

    const buildArgs = [
      PROVIDER_CLI_PATH,
      "build-board",
      "--plan",
      boardPlanPath,
      "--out",
      outHtmlPath,
    ];
    if (values.portable) buildArgs.push("--portable");
    if (values.lang) buildArgs.push("--lang", values.lang);
    if (values["chrome-policy"]) buildArgs.push("--chrome-policy", values["chrome-policy"]);

    const buildRes = spawnSync(process.execPath, buildArgs, { encoding: "utf8" });
    if (buildRes.status !== 0) {
      throw new Error(`local-board failed while calling provider_cli.mjs build-board:\n${buildRes.stderr || buildRes.stdout}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          selectionBoardHtml: outHtmlPath,
          boardPlanPath,
          sectionCount: boardSections.length,
          templatePptx: tplPath,
          templateSlideCount: tplPngs.length,
          lockedAnchorPages,
        },
        null,
        2
      )
    );
    return;
  }

  throw new Error(
    `Unknown command "${cmd}". Expected: check-env | check-update | update | extract-spec | extract-assets | critic-pack | audit-receipt | pdf-to-master | verify-master | verify | assemble | local-board | make-brush | mask-image | inspect | validate-plan | prepare-starter | audit-fidelity | finalize | render | inspect-ref | diff`
  );
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
