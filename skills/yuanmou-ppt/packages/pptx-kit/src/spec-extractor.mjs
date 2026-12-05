// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).

import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { emuToPx } from "./units.mjs";
import { ImportedPresentation, extractThemeColorMap } from "./deck-surgery.mjs";
import { parsePageSelectionSpec } from "./pdf-master.mjs";
import { readZipBuffer } from "./xml.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VISION_KERNEL_PATH = path.resolve(__dirname, "../../../scripts/vision_kernel.py");

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function getAttr(tagXml, attrName) {
  const m = String(tagXml || "").match(new RegExp(`\\b${attrName}="([^"]*)"`));
  return m ? decodeXmlEntities(m[1]) : undefined;
}

function normalizeHex(raw) {
  const clean = String(raw || "")
    .replace(/^#/, "")
    .trim()
    .toUpperCase();
  return /^[0-9A-F]{6}$/.test(clean) ? `#${clean}` : null;
}

function isNeutralGrayHex(hex) {
  const clean = normalizeHex(hex);
  if (!clean) return true;
  const r = Number.parseInt(clean.slice(1, 3), 16);
  const g = Number.parseInt(clean.slice(3, 5), 16);
  const b = Number.parseInt(clean.slice(5, 7), 16);
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  return spread <= 18;
}

function hexBrightness(hex) {
  const clean = normalizeHex(hex);
  if (!clean) return 255;
  const r = Number.parseInt(clean.slice(1, 3), 16);
  const g = Number.parseInt(clean.slice(3, 5), 16);
  const b = Number.parseInt(clean.slice(5, 7), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function topCountedHexes(counterMap, limit = 8) {
  return [...counterMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([hex]) => hex);
}

function bumpHex(map, rawHex, weight = 1) {
  const h = normalizeHex(rawHex);
  if (!h) return;
  map.set(h, (map.get(h) || 0) + weight);
}

function resolveColorFromXmlFragment(xmlFragment, colorMap) {
  if (!xmlFragment) return null;
  const srgb = xmlFragment.match(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/)?.[1];
  if (srgb) return `#${srgb.toUpperCase()}`;
  const sch = xmlFragment.match(/<a:schemeClr\b[^>]*\bval="([^"]+)"/)?.[1];
  if (sch && colorMap?.[sch]) return `#${String(colorMap[sch]).replace(/^#/, "").toUpperCase()}`;
  return null;
}

function computeInscribedBoxPx({ width, height, prst = "rect", insets = { l: 7, r: 7, t: 4, b: 4 }, isVertical = false }) {
  let factorW = 1.0;
  let factorH = 1.0;
  if (prst === "ellipse" || prst === "donut") {
    factorW = 0.68;
    factorH = 0.68;
  } else if (prst === "diamond" || prst === "triangle" || prst === "rtTriangle") {
    factorW = 0.56;
    factorH = 0.56;
  } else if (prst === "hexagon" || prst === "pentagon" || prst === "octagon") {
    factorW = 0.76;
    factorH = 0.78;
  } else if (prst === "chevron" || prst === "homePlate" || prst === "rightArrow") {
    factorW = 0.72;
    factorH = 0.84;
  } else if (prst === "roundRect" && height <= 64 && width <= height * 3.2) {
    factorW = 0.84;
  }
  const isNarrowGeom = factorW < 0.99 || (width <= 165 && height <= 64);
  const physW = Math.max(12, width * factorW - (insets.l || 0) - (insets.r || 0));
  const physH = Math.max(12, height * factorH - (insets.t || 0) - (insets.b || 0));
  return {
    effInlinePx: Math.round(isVertical ? physH : physW),
    effBlockPx: Math.round(isVertical ? physW : physH),
    isNarrowGeom,
  };
}

function computeTargetPt(sourcePt, { scaleFactor = 1, isMicro = false } = {}) {
  const pt = Math.max(8, Number(sourcePt) || 14);
  if (scaleFactor === 1) return Math.round(pt * 2) / 2;
  if (scaleFactor < 1) {
    if (pt <= 10.5) return Math.round(pt * 2) / 2;
    if (isMicro && pt <= 14) return Math.max(pt >= 12 ? 12 : 10, Math.round(pt * Math.max(scaleFactor, 0.9) * 2) / 2);
    return Math.max(12, Math.round(pt * scaleFactor * 2) / 2);
  }
  return Math.min(56, Math.round(pt * scaleFactor * 2) / 2);
}

function classifyTextRole({ slideNo, slideCount, top, height, slideH, fontPt, textLen, isVertical, hasFill }) {
  if (isVertical) return "spine";
  if (top + height >= slideH - 48 || (top <= 44 && fontPt <= 11.5)) return "caption";
  if (slideNo === 1 && fontPt >= 28) return "coverTitle";
  if (slideNo === slideCount && slideCount >= 3 && fontPt >= 28) return "coverTitle";
  if (top <= 135 && fontPt >= 20) return "actionTitle";
  if (top <= 135 && fontPt < 20 && textLen <= 36) return "eyebrow";
  if (hasFill && height <= 56 && textLen <= 22) return "chip";
  if (fontPt >= 16.5 && textLen <= 42) return "cardTitle";
  if (fontPt <= 11.5) return "caption";
  return "body";
}

function inferSlideArchetype({
  slideNo,
  slideCount,
  maxTitlePt,
  textCount,
  imageCount,
  hasChart,
  hasTable,
  cardCount,
  kpiNumberCount,
  totalTextChars,
}) {
  if (slideNo === 1 && (maxTitlePt >= 28 || (textCount <= 5 && totalTextChars <= 80))) {
    return "cover_hero";
  }
  if (slideNo === slideCount && slideCount >= 4 && textCount <= 4 && totalTextChars <= 60) {
    return "closing_thankyou";
  }
  if (textCount <= 3 && maxTitlePt >= 28 && totalTextChars <= 45 && !hasChart && !hasTable) {
    return "section_divider";
  }
  if (hasChart) return "chart_insight";
  if (hasTable) return "comparison_matrix";
  if (kpiNumberCount >= 3) return "kpi_dashboard";
  if (imageCount >= 3) return "gallery_showcase";
  if (cardCount >= 4) return "bento_grid";
  if (cardCount === 2 && textCount >= 4) return "comparison_matrix";
  if (cardCount === 3) return "message_house";
  if (imageCount >= 1 && textCount >= 2) return "split_media_story";
  return "message_house";
}

function classifyImageSlot({
  slideNo,
  id,
  name,
  alt,
  mediaPart,
  position,
  slideW,
  slideH,
  editableTextCount,
  totalEditableChars,
}) {
  const w = Math.max(1, Number(position?.width) || 1);
  const h = Math.max(1, Number(position?.height) || 1);
  const aspect = Number((w / h).toFixed(2));
  const area = w * h;
  const slideArea = Math.max(1, slideW * slideH);
  const labelBlob = `${name || ""} ${alt || ""} ${mediaPart || ""}`;
  const reasons = [];

  if (/(?:screen|shot|ui|app|mock|kv|poster|banner|sticker|qrcode|qr_code|二维码|截图|界面|海报|贴纸|主视觉)/i.test(labelBlob)) {
    reasons.push("element_name_or_alt_indicates_ui_or_kv");
  }
  if (aspect >= 0.40 && aspect <= 0.65 && h >= 210) {
    reasons.push(`mobile_portrait_aspect_ratio_${aspect}`);
  }
  if (area >= slideArea * 0.78 && (editableTextCount <= 2 || totalEditableChars <= 16)) {
    reasons.push("full_bleed_visual_with_minimal_native_text_possible_baked_kv");
  }
  if (w <= 170 && h <= 170 && area <= slideArea * 0.035 && !/^slot:img_/i.test(name || "")) {
    reasons.push("small_badge_logo_or_sticker_overlay");
  }

  return {
    slide: slideNo,
    id,
    name: name || id,
    ...(mediaPart ? { mediaPart } : {}),
    position: {
      left: Math.round(position?.left || 0),
      top: Math.round(position?.top || 0),
      width: Math.round(w),
      height: Math.round(h),
      aspectRatio: aspect,
    },
    classification: reasons.length > 0 ? "possible_ui_screenshot_or_baked_kv_review" : "photo_or_asset_keep",
    reasons,
  };
}

function buildRoleTypographySummary(roleSamples, { scaleFactor, isEn, effLatinFont, effEaFont, sourceFonts }) {
  const median = (arr, fallback) => {
    if (!arr || arr.length === 0) return fallback;
    const sorted = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 2) / 2;
  };

  const defaults = {
    coverTitle: 40,
    actionTitle: 24,
    eyebrow: 13,
    cardTitle: 18,
    body: 14,
    caption: 11,
  };

  const roles = {};
  for (const [role, defPt] of Object.entries(defaults)) {
    const srcPt = median(roleSamples[role], defPt);
    const isMicro = role === "caption" || role === "eyebrow";
    const targetPt = computeTargetPt(srcPt, { scaleFactor, isMicro });
    roles[role] = {
      sourcePt: srcPt,
      targetPt,
      bold: role === "coverTitle" || role === "actionTitle" || role === "eyebrow" || role === "cardTitle",
    };
  }

  return {
    sourceFonts: [...sourceFonts].sort(),
    fontPair: {
      latinFont: effLatinFont,
      eaFont: effEaFont,
      defaultFont: isEn ? effLatinFont : effEaFont,
    },
    lang: isEn ? "en-US" : "zh-CN",
    scaleFactorApplied: scaleFactor,
    lineSpacing: {
      recommended: isEn ? 1.18 : 1.35,
      min: isEn ? 1.12 : 1.24,
      max: isEn ? 1.28 : 1.48,
    },
    roles,
  };
}

function buildSlotContractEntry({
  slideNo,
  id,
  name,
  role,
  geometry,
  position,
  rotation = 0,
  inscribed,
  sourceFontPt,
  targetFontPt,
  verticalReflow,
  lineSpacing,
  sampleText,
}) {
  const targetFontPx = Math.max(10, targetFontPt / 0.75);
  const sourceFontPx = Math.max(10, sourceFontPt / 0.75);
  const singleLineRole = role === "spine" || role === "chip" || role === "eyebrow";
  const rawMaxLines = Math.max(1, Math.floor((inscribed.effBlockPx * 1.06) / (targetFontPx * lineSpacing)));
  const maxLines = singleLineRole ? 1 : Math.min(12, rawMaxLines);

  // Average English word + space (~5.8 chars * 0.56 * fontPx ~= 3.25 * fontPx)
  const wordsPerLine = Math.max(1, Math.floor(inscribed.effInlinePx / Math.max(18, 3.22 * targetFontPx)));
  const maxWordsEn = Math.max(1, wordsPerLine * maxLines);

  const charsPerLineZh = Math.max(1, Math.floor(inscribed.effInlinePx / Math.max(11, sourceFontPx * 1.02)));
  const maxCharsZh = Math.max(1, charsPerLineZh * maxLines);

  const maxUnbrokenWordCharsEn = Math.max(
    3,
    Math.floor((inscribed.effInlinePx * 1.10) / Math.max(5, 0.56 * targetFontPx))
  );

  return {
    slide: slideNo,
    id,
    name: name || id,
    role,
    geometry,
    position: {
      left: Math.round(position.left || 0),
      top: Math.round(position.top || 0),
      width: Math.round(position.width || 0),
      height: Math.round(position.height || 0),
      ...(Math.abs(rotation) >= 1 ? { rotation: Number(rotation.toFixed(1)) } : {}),
    },
    inscribed,
    sourceFontPt,
    targetFontPt,
    verticalReflow,
    maxLines,
    maxWordsEn,
    maxCharsZh,
    maxUnbrokenWordCharsEn,
    sampleSourceText: String(sampleText || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 48),
  };
}

function findPythonBin() {
  const candidates = process.platform === "win32" ? ["python", "python3"] : ["python3", "python"];
  for (const cmd of candidates) {
    const res = spawnSync(cmd, ["--version"], { encoding: "utf8" });
    if (res.status === 0) return cmd;
  }
  return null;
}

async function extractSpecFromPdfFile(absPdf, { pages, isEn, isZh, effLatinFont, effEaFont, forceFontScale }) {
  const py = findPythonBin();
  if (!py) {
    throw new Error("extractDesignSpec on a .pdf source requires python3 with PyMuPDF (`pip install pymupdf pillow`).");
  }
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym-pdf-spec-"));
  try {
    const pageList = pages ? (Array.isArray(pages) ? pages : parsePageSelectionSpec(String(pages))) : [];
    const res = spawnSync(
      py,
      [VISION_KERNEL_PATH, "pdf-extract-master", "-"],
      {
        input: JSON.stringify({ pdfPath: absPdf, pages: pageList, refsDir: path.join(tmpDir, "refs") }),
        encoding: "utf8",
        maxBuffer: 25 * 1024 * 1024,
      }
    );
    if (res.status !== 0) {
      throw new Error(`PDF extraction kernel failed:\n${res.stderr || res.stdout}`);
    }
    const extracted = JSON.parse(res.stdout.trim());
    if (!extracted.available) {
      throw new Error(extracted.error || "PyMuPDF not available for PDF design spec extraction.");
    }

    const pdfPages = extracted.pages || [];
    const bgCounts = new Map();
    const surfaceCounts = new Map();
    const textCounts = new Map();
    const accentCounts = new Map();
    const strokeCounts = new Map();
    const sourceFonts = new Set();
    const roleSamples = { coverTitle: [], actionTitle: [], eyebrow: [], cardTitle: [], body: [], caption: [] };

    let totalCjk = 0;
    let totalLatin = 0;
    for (const pg of pdfPages) {
      for (const t of pg.texts || []) {
        const s = String(t.text || "");
        totalCjk += (s.match(/[\u4e00-\u9fff]/g) || []).length;
        totalLatin += (s.match(/[A-Za-z]/g) || []).length;
      }
    }
    const sourceDominantScript = totalCjk > 0 && totalCjk * 2 >= totalLatin ? "zh" : totalLatin > 0 ? "en" : "mixed";
    const scaleFactor =
      isEn && (sourceDominantScript === "zh" || forceFontScale)
        ? 0.85
        : isZh && sourceDominantScript === "en"
          ? 1.12
          : 1;
    const lineSpacing = isEn ? 1.18 : 1.35;

    const slotContracts = [];
    const imageAudit = [];
    const slideSummaries = [];
    const contentLefts = [];
    const contentRights = [];
    let headerElements = 0;
    let maxHeaderBottom = 0;
    let footerElements = 0;
    let minFooterTop = 720;

    pdfPages.forEach((pg, idx) => {
      const slideNo = idx + 1;
      bumpHex(bgCounts, pg.slideBgHex || "#FFFFFF", 3);
      let cardCount = 0;
      for (const dr of pg.drawings || []) {
        const area = (Number(dr.w) || 0) * (Number(dr.h) || 0);
        if (dr.fill) {
          if (area >= 4800 && area <= 1280 * 720 * 0.78) {
            bumpHex(surfaceCounts, dr.fill, 2);
            cardCount++;
          }
          if (!isNeutralGrayHex(dr.fill)) bumpHex(accentCounts, dr.fill, 2);
        }
        if (dr.stroke) {
          bumpHex(strokeCounts, dr.stroke, 1);
          if (!isNeutralGrayHex(dr.stroke)) bumpHex(accentCounts, dr.stroke, 1);
        }
      }

      const rawTexts = pg.texts || [];
      let maxTitlePt = 0;
      let kpiCount = 0;
      let totalChars = 0;

      rawTexts.forEach((t, tIdx) => {
        const txt = String(t.text || "").trim();
        if (!txt) return;
        totalChars += txt.length;
        if (t.font) sourceFonts.add(String(t.font));
        const pt = Math.max(8, Number(t.fontPt) || 14);
        if (pt > maxTitlePt) maxTitlePt = pt;
        if (/^\+?[\d,.]+(?:\s*(?:%|x|倍|万|亿|M|B|K))?$/i.test(txt) && pt >= 22) kpiCount++;

        if (t.color) {
          if (!isNeutralGrayHex(t.color)) bumpHex(accentCounts, t.color, 1);
          else bumpHex(textCounts, t.color, 2);
        }

        const x = Number(t.x) || 0;
        const y = Number(t.y) || 0;
        const w = Math.max(20, Number(t.w) || pt * 2);
        const h = Math.max(16, Number(t.h) || pt * 1.4);
        const dx = Number(t.dir?.[0] ?? 1);
        const dy = Number(t.dir?.[1] ?? 0);
        const rotDeg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
        const isRot90 = Math.abs(Math.abs(rotDeg) - 90) <= 15 && pt <= 30 && w <= 64 && (t.alpha ?? 1) >= 0.45;
        const cjkLen = (txt.match(/[\u4e00-\u9fff]/g) || []).length;
        const isVertCjkStack = Math.abs(rotDeg) < 15 && cjkLen >= 2 && w <= (pt / 0.75) * 2.15 && h >= Math.max(54, w * 2.0);
        const isVertical = isRot90 || isVertCjkStack;

        if (y <= 68 && h <= 56) {
          headerElements++;
          maxHeaderBottom = Math.max(maxHeaderBottom, Math.round(y + h));
        } else if (y + h >= 668) {
          footerElements++;
          minFooterTop = Math.min(minFooterTop, Math.round(y));
        } else {
          contentLefts.push(x);
          contentRights.push(1280 - (x + w));
        }

        const role = classifyTextRole({
          slideNo,
          slideCount: pdfPages.length,
          top: y,
          height: h,
          slideH: 720,
          fontPt: pt,
          textLen: txt.length,
          isVertical,
          hasFill: false,
        });
        if (roleSamples[role]) roleSamples[role].push(pt);

        const isMicro = txt.replace(/\s+/g, "").length <= 5;
        const targetPt = computeTargetPt(pt, { scaleFactor: isEn && cjkLen === 0 && !forceFontScale ? 1 : scaleFactor, isMicro });
        let verticalReflow = "none";
        if (isRot90) verticalReflow = "already_vert270";
        else if (isVertCjkStack) verticalReflow = h < 96 ? "stack_to_horizontal_pill" : "eaVert_to_vert270";

        const inscribed = computeInscribedBoxPx({
          width: w,
          height: h,
          prst: "textbox",
          insets: { l: 4, r: 4, t: 2, b: 2 },
          isVertical: verticalReflow === "already_vert270" || verticalReflow === "eaVert_to_vert270",
        });

        slotContracts.push(
          buildSlotContractEntry({
            slideNo,
            id: `pdf_p${String(pg.page || slideNo).padStart(2, "0")}_t${String(tIdx + 1).padStart(2, "0")}`,
            name: isVertical ? `slot:spine_${tIdx + 1}` : `slot:text_${tIdx + 1}`,
            role,
            geometry: "textbox",
            position: { left: x, top: y, width: w, height: h },
            rotation: isRot90 ? 0 : rotDeg,
            inscribed,
            sourceFontPt: pt,
            targetFontPt: targetPt,
            verticalReflow,
            lineSpacing,
            sampleText: txt,
          })
        );
      });

      const rawImages = pg.images || [];
      rawImages.forEach((im, imIdx) => {
        imageAudit.push(
          classifyImageSlot({
            slideNo,
            id: `pdf_p${String(pg.page || slideNo).padStart(2, "0")}_im${String(imIdx + 1).padStart(2, "0")}`,
            name: `slot:img_${imIdx + 1}`,
            alt: "",
            mediaPart: undefined,
            position: { left: im.x, top: im.y, width: im.w, height: im.h },
            slideW: 1280,
            slideH: 720,
            editableTextCount: rawTexts.length,
            totalEditableChars: totalChars,
          })
        );
      });

      slideSummaries.push({
        slide: slideNo,
        pdfPage: pg.page || slideNo,
        pdfKind: pg.pdfKind || "vector",
        archetype: inferSlideArchetype({
          slideNo,
          slideCount: pdfPages.length,
          maxTitlePt,
          textCount: rawTexts.length,
          imageCount: rawImages.length,
          hasChart: false,
          hasTable: false,
          cardCount,
          kpiNumberCount: kpiCount,
          totalTextChars: totalChars,
        }),
        elementCount: (pg.drawings?.length || 0) + rawTexts.length + rawImages.length,
        textSlotCount: rawTexts.length,
        imageSlotCount: rawImages.length,
        hasChart: false,
        hasTable: false,
      });
    });

    const medianMargin = (arr, defVal) => {
      if (arr.length === 0) return defVal;
      const sorted = [...arr].filter((v) => v >= 0 && v <= 420).sort((a, b) => a - b);
      if (sorted.length === 0) return defVal;
      return Math.round(sorted[Math.floor(sorted.length * 0.2)]);
    };

    return {
      schema: "yuanmou.design.spec/v1",
      source: {
        format: "pdf",
        fileName: path.basename(absPdf),
        slideCount: pdfPages.length,
        sourceDominantScript,
        targetLang: isEn ? "en-US" : "zh-CN",
        slideSize: { width: 1280, height: 720, aspectRatio: "16:9" },
      },
      palette: {
        themeScheme: {},
        backgrounds: topCountedHexes(bgCounts, 4),
        cardSurfaces: topCountedHexes(surfaceCounts, 6),
        primaryText: topCountedHexes(textCounts, 4),
        accentColors: topCountedHexes(accentCounts, 6),
        strokes: topCountedHexes(strokeCounts, 4),
        chartSeries: topCountedHexes(accentCounts, 6),
      },
      typography: buildRoleTypographySummary(roleSamples, {
        scaleFactor,
        isEn,
        effLatinFont,
        effEaFont,
        sourceFonts,
      }),
      chromeAndGrid: {
        slideSize: { width: 1280, height: 720 },
        margins: {
          left: medianMargin(contentLefts, 64),
          right: medianMargin(contentRights, 64),
          top: headerElements > 0 ? Math.max(72, maxHeaderBottom + 16) : 64,
          bottom: footerElements > 0 ? Math.max(48, 720 - minFooterTop + 12) : 48,
        },
        headerBand: {
          detected: headerElements > 0,
          maxBottomPx: headerElements > 0 ? maxHeaderBottom : 0,
          elementsCount: headerElements,
        },
        footerBand: {
          detected: footerElements > 0,
          minTopPx: footerElements > 0 ? minFooterTop : 720,
          elementsCount: footerElements,
        },
        slides: slideSummaries,
      },
      slotContracts,
      imageAudit,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Extracts a deterministic cross-lingual `design_spec.json` (`yuanmou.design.spec/v1`)
 * from a `.pptx` file (or `ImportedPresentation` / `Presentation` / `Buffer`) or a `.pdf` file.
 */
export async function extractDesignSpec(sourceOrOptions, maybeOptions = {}) {
  let source = sourceOrOptions;
  let options = maybeOptions || {};
  if (
    sourceOrOptions &&
    typeof sourceOrOptions === "object" &&
    !Buffer.isBuffer(sourceOrOptions) &&
    !(sourceOrOptions instanceof Uint8Array) &&
    !(sourceOrOptions instanceof ImportedPresentation) &&
    typeof sourceOrOptions.toPptxBuffer !== "function" &&
    ("source" in sourceOrOptions || "sourcePath" in sourceOrOptions || "pptxPath" in sourceOrOptions || "pdfPath" in sourceOrOptions)
  ) {
    options = sourceOrOptions;
    source = options.source || options.sourcePath || options.pptxPath || options.pdfPath;
  }

  if (!source) {
    throw new Error("extractDesignSpec requires a `source` (.pptx/.pdf path, Presentation, or Buffer)");
  }

  const targetLangRaw = String(options.targetLang || "en").trim().toLowerCase();
  const isEn = targetLangRaw.startsWith("en");
  const isZh = targetLangRaw.startsWith("zh");
  const effLatinFont = options.latinFont || "Calibri";
  const effEaFont = options.eaFont || "PingFang SC";
  const forceFontScale = Boolean(options.forceFontScale);
  const outFile = options.outPath || options.outSpecPath || options.out;

  let specResult;
  if (typeof source === "string" && path.extname(source).toLowerCase() === ".pdf") {
    const absPdf = path.resolve(source);
    if (!existsSync(absPdf)) {
      throw new Error(`PDF source file not found: ${absPdf}`);
    }
    specResult = await extractSpecFromPdfFile(absPdf, {
      pages: options.pages,
      isEn,
      isZh,
      effLatinFont,
      effEaFont,
      forceFontScale,
    });
  } else {
    let deck;
    let fileName = "memory.pptx";
    if (typeof source === "string") {
      const absPptx = path.resolve(source);
      if (!existsSync(absPptx)) {
        throw new Error(`PPTX source file not found: ${absPptx}`);
      }
      fileName = path.basename(absPptx);
      deck = await ImportedPresentation.load(absPptx);
    } else if (source instanceof ImportedPresentation) {
      fileName = source.sourcePath ? path.basename(source.sourcePath) : "imported.pptx";
      deck = source;
    } else if (typeof source.toPptxBuffer === "function") {
      deck = await ImportedPresentation.load(source.toPptxBuffer());
    } else {
      deck = await ImportedPresentation.load(source);
    }

    const slideW = deck.slideSize.width || 1280;
    const slideH = deck.slideSize.height || 720;
    const slideArea = Math.max(1, slideW * slideH);
    const ratioNum = slideW / Math.max(1, slideH);
    const aspectRatio =
      Math.abs(ratioNum - 16 / 9) <= 0.04
        ? "16:9"
        : Math.abs(ratioNum - 4 / 3) <= 0.04
          ? "4:3"
          : `${Number(ratioNum.toFixed(2))}:1`;

    const themeColorMap = extractThemeColorMap(deck, deck._slides[0]) || {};
    const themeScheme = {};
    for (const [k, v] of Object.entries(themeColorMap)) {
      const h = normalizeHex(v);
      if (h) themeScheme[k] = h;
    }

    const bgCounts = new Map();
    const surfaceCounts = new Map();
    const textCounts = new Map();
    const accentCounts = new Map();
    const strokeCounts = new Map();
    const chartCounts = new Map();
    const sourceFonts = new Set();

    // Collect fonts & chart series colors from package parts
    for (const [partName, buf] of deck._files.entries()) {
      if (/^ppt\/(slides|slideMasters|slideLayouts|theme)\/.*\.xml$/.test(partName)) {
        const xml = buf.toString("utf8");
        for (const fm of xml.matchAll(/\btypeface="([^"+][^"]*)"/g)) {
          const tf = decodeXmlEntities(fm[1]).trim();
          if (tf) sourceFonts.add(tf);
        }
      } else if (/^ppt\/charts\/.*\.xml$/.test(partName)) {
        const cXml = buf.toString("utf8");
        for (const serM of cXml.matchAll(/<c:ser>([\s\S]*?)<\/c:ser>/g)) {
          const spPr = serM[1].match(/<c:spPr>([\s\S]*?)<\/c:spPr>/)?.[1] || "";
          const hex = resolveColorFromXmlFragment(spPr, themeColorMap);
          if (hex) bumpHex(chartCounts, hex, 3);
        }
      }
    }
    if (chartCounts.size === 0) {
      for (const accKey of ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"]) {
        if (themeScheme[accKey]) bumpHex(chartCounts, themeScheme[accKey], 1);
      }
    }

    // First pass: detect dominant script (`zh` vs `en`) across slides
    let totalCjk = 0;
    let totalLatin = 0;
    for (const sl of deck._slides) {
      for (const el of sl._elements) {
        const txt = el.text.toPlainString();
        if (!txt) continue;
        totalCjk += (txt.match(/[\u4e00-\u9fff]/g) || []).length;
        totalLatin += (txt.match(/[A-Za-z]/g) || []).length;
      }
    }
    const sourceDominantScript = totalCjk > 0 && totalCjk * 2 >= totalLatin ? "zh" : totalLatin > 0 ? "en" : "mixed";
    const scaleFactor =
      isEn && (sourceDominantScript === "zh" || forceFontScale)
        ? 0.85
        : isZh && sourceDominantScript === "en"
          ? 1.12
          : 1;
    const lineSpacing = isEn ? 1.18 : 1.35;

    const roleSamples = { coverTitle: [], actionTitle: [], eyebrow: [], cardTitle: [], body: [], caption: [] };
    const slotContracts = [];
    const imageAudit = [];
    const slideSummaries = [];
    const contentLefts = [];
    const contentRights = [];
    let headerElements = 0;
    let maxHeaderBottom = 0;
    let footerElements = 0;
    let minFooterTop = slideH;

    for (const sl of deck._slides) {
      const slideNo = sl.slideNumber;
      const slideColorMap = extractThemeColorMap(deck, sl) || themeColorMap;

      const bgXml = sl._xml.match(/<p:bg\b[\s\S]*?<\/p:bg>/)?.[0] || "";
      const slideBgHex = resolveColorFromXmlFragment(bgXml, slideColorMap) || themeScheme.bg1 || "#FFFFFF";
      bumpHex(bgCounts, slideBgHex, 3);

      let cardCount = 0;
      let maxTitlePt = 0;
      let kpiCount = 0;
      let editableTextCount = 0;
      let totalEditableChars = 0;
      let hasChart = false;
      let hasTable = false;

      // Pre-count editable text for image KV classification
      for (const el of sl._elements) {
        if (el.kind === "chart") hasChart = true;
        if (el.kind === "table") hasTable = true;
        if (el.kind === "shape" || el.kind === "textbox") {
          const t = el.text.toPlainString().trim();
          if (t.length >= 2 && !/^decor:/i.test(el.name || "")) {
            editableTextCount++;
            totalEditableChars += t.length;
          }
        }
      }

      for (const el of sl._elements) {
        const pos = el.position || { left: 0, top: 0, width: 0, height: 0 };
        const rawXml = el._rawXml || "";

        if (el.kind === "image" || el.hasImageFill) {
          const embedId = rawXml.match(/<a:blip\b[^>]*\br:embed="([^"]+)"/)?.[1];
          const rel = embedId ? sl._rels.find((r) => r.id === embedId) : null;
          imageAudit.push(
            classifyImageSlot({
              slideNo,
              id: el.id,
              name: el.name,
              alt: el.alt,
              mediaPart: rel?.target ? path.posix.basename(rel.target) : undefined,
              position: pos,
              slideW,
              slideH,
              editableTextCount,
              totalEditableChars,
            })
          );
          if (!el.hasImageFill) continue;
        }

        if (el.kind !== "shape" && el.kind !== "textbox") continue;

        const spPrXml = rawXml.match(/<p:spPr\b[\s\S]*?<\/p:spPr>/)?.[0] || "";
        const lnMatch = spPrXml.match(/<a:ln\b[\s\S]*?<\/a:ln>/);
        const spPrNoLn = lnMatch ? spPrXml.replace(lnMatch[0], "") : spPrXml;
        const fillHex = resolveColorFromXmlFragment(spPrNoLn, slideColorMap);
        const lnHex = lnMatch ? resolveColorFromXmlFragment(lnMatch[0], slideColorMap) : null;
        const area = (pos.width || 0) * (pos.height || 0);

        if (fillHex) {
          if (area >= slideArea * 0.82) {
            bumpHex(bgCounts, fillHex, 2);
          } else if (area >= 4800) {
            bumpHex(surfaceCounts, fillHex, 2);
            cardCount++;
          }
          if (!isNeutralGrayHex(fillHex)) bumpHex(accentCounts, fillHex, 2);
        }
        if (lnHex) {
          bumpHex(strokeCounts, lnHex, 1);
          if (!isNeutralGrayHex(lnHex)) bumpHex(accentCounts, lnHex, 1);
        }

        const plainText = el.text.toPlainString().trim();
        if (!plainText) continue;
        if (/^decor:/i.test(el.name || "")) continue;

        let maxPt = 14;
        for (const rMatch of rawXml.matchAll(/<a:(?:rPr|defRPr)\b([\s\S]*?)(?:\/>|<\/a:(?:rPr|defRPr)>)/g)) {
          const rChunk = rMatch[0];
          const sz = rChunk.match(/\bsz="(\d+)"/)?.[1];
          if (sz) {
            const pt = Number.parseInt(sz, 10) / 100;
            if (pt > maxPt) maxPt = pt;
          }
          const rHex = resolveColorFromXmlFragment(rChunk, slideColorMap);
          if (rHex) {
            if (!isNeutralGrayHex(rHex)) bumpHex(accentCounts, rHex, 1);
            else if (hexBrightness(rHex) < 120 || hexBrightness(slideBgHex) < 110) bumpHex(textCounts, rHex, 2);
          }
        }
        if (maxPt > maxTitlePt) maxTitlePt = maxPt;
        if (/^\+?[\d,.]+(?:\s*(?:%|x|倍|万|亿|M|B|K))?$/i.test(plainText) && maxPt >= 22) kpiCount++;

        const xfrmTag = spPrXml.match(/<a:xfrm\b[^>]*>/)?.[0] || "";
        const rotRaw = getAttr(xfrmTag, "rot");
        let rotDeg = rotRaw ? (Number.parseInt(rotRaw, 10) || 0) / 60000 : 0;
        rotDeg = ((rotDeg % 360) + 360) % 360;
        if (rotDeg > 180) rotDeg -= 360;

        const prst = spPrXml.match(/<a:prstGeom\b[^>]*\bprst="([^"]+)"/)?.[1] || (el.kind === "textbox" ? "textbox" : "rect");
        const bodyPrTag = rawXml.match(/<a:bodyPr\b[^>]*>/)?.[0] || "";
        const vertAttr = getAttr(bodyPrTag, "vert") || "horz";
        const lInsAttr = getAttr(bodyPrTag, "lIns");
        const rInsAttr = getAttr(bodyPrTag, "rIns");
        const tInsAttr = getAttr(bodyPrTag, "tIns");
        const bInsAttr = getAttr(bodyPrTag, "bIns");
        const insets = {
          l: lInsAttr !== undefined ? emuToPx(Number(lInsAttr)) : 7.2,
          r: rInsAttr !== undefined ? emuToPx(Number(rInsAttr)) : 7.2,
          t: tInsAttr !== undefined ? emuToPx(Number(tInsAttr)) : 3.6,
          b: bInsAttr !== undefined ? emuToPx(Number(bInsAttr)) : 3.6,
        };

        const cjkLen = (plainText.match(/[\u4e00-\u9fff]/g) || []).length;
        const fontPx = maxPt / 0.75;
        const hasEaVert = vertAttr === "eaVert" || vertAttr === "wordArtVert";
        const isAlreadyVert270 = vertAttr === "vert" || vertAttr === "vert270";
        const isImplicitVertStack =
          !hasEaVert &&
          !isAlreadyVert270 &&
          Math.abs(rotDeg) < 5 &&
          cjkLen >= 2 &&
          pos.width <= Math.max(44, fontPx * 2.15) &&
          pos.height >= Math.max(54, pos.width * 2.0);

        let verticalReflow = "none";
        if (isAlreadyVert270) {
          verticalReflow = "already_vert270";
        } else if (hasEaVert || isImplicitVertStack) {
          verticalReflow = pos.height < 96 && pos.width < 64 ? "stack_to_horizontal_pill" : "eaVert_to_vert270";
        }

        const isVerticalTarget = verticalReflow === "already_vert270" || verticalReflow === "eaVert_to_vert270";
        const effBox =
          verticalReflow === "stack_to_horizontal_pill"
            ? { width: Math.min(Math.max(pos.height * 1.15, 88), 160), height: Math.max(24, Math.min(40, pos.width)) }
            : pos;

        const inscribed = computeInscribedBoxPx({
          width: effBox.width || 40,
          height: effBox.height || 24,
          prst,
          insets: isVerticalTarget && (pos.width || 40) <= 48 ? { ...insets, l: 4, r: 4 } : insets,
          isVertical: isVerticalTarget,
        });

        if (pos.top <= 68 && pos.height <= 56) {
          headerElements++;
          maxHeaderBottom = Math.max(maxHeaderBottom, Math.round(pos.top + pos.height));
        } else if (pos.top + pos.height >= slideH - 52) {
          footerElements++;
          minFooterTop = Math.min(minFooterTop, Math.round(pos.top));
        } else if (!el.inGroup) {
          contentLefts.push(pos.left);
          contentRights.push(slideW - (pos.left + pos.width));
        }

        const role = classifyTextRole({
          slideNo,
          slideCount: deck._slides.length,
          top: pos.top,
          height: pos.height,
          slideH,
          fontPt: maxPt,
          textLen: plainText.length,
          isVertical: isVerticalTarget,
          hasFill: Boolean(fillHex),
        });
        if (roleSamples[role]) roleSamples[role].push(maxPt);

        const isMicro = plainText.replace(/\s+/g, "").length <= 5;
        const elScale = isEn && cjkLen === 0 && !forceFontScale ? 1 : scaleFactor;
        const targetPt = computeTargetPt(maxPt, { scaleFactor: elScale, isMicro });

        slotContracts.push(
          buildSlotContractEntry({
            slideNo,
            id: el.id,
            name: el.name,
            role,
            geometry: prst,
            position: pos,
            rotation: rotDeg,
            inscribed,
            sourceFontPt: maxPt,
            targetFontPt: targetPt,
            verticalReflow,
            lineSpacing,
            sampleText: plainText,
          })
        );
      }

      slideSummaries.push({
        slide: slideNo,
        archetype: inferSlideArchetype({
          slideNo,
          slideCount: deck._slides.length,
          maxTitlePt,
          textCount: editableTextCount,
          imageCount: sl._elements.filter((e) => e.kind === "image" || e.hasImageFill).length,
          hasChart,
          hasTable,
          cardCount,
          kpiNumberCount: kpiCount,
          totalTextChars: totalEditableChars,
        }),
        elementCount: sl._elements.length,
        textSlotCount: editableTextCount,
        imageSlotCount: sl._elements.filter((e) => e.kind === "image" || e.hasImageFill).length,
        hasChart,
        hasTable,
      });
    }

    if (textCounts.size === 0 && themeScheme.tx1) {
      bumpHex(textCounts, themeScheme.tx1, 1);
    }
    if (accentCounts.size === 0 && themeScheme.accent1) {
      bumpHex(accentCounts, themeScheme.accent1, 1);
    }

    const medianMargin = (arr, defVal) => {
      if (arr.length === 0) return defVal;
      const sorted = [...arr].filter((v) => v >= 0 && v <= slideW * 0.35).sort((a, b) => a - b);
      if (sorted.length === 0) return defVal;
      return Math.round(sorted[Math.floor(sorted.length * 0.2)]);
    };

    specResult = {
      schema: "yuanmou.design.spec/v1",
      source: {
        format: "pptx",
        fileName,
        slideCount: deck._slides.length,
        sourceDominantScript,
        targetLang: isEn ? "en-US" : "zh-CN",
        slideSize: { width: slideW, height: slideH, aspectRatio },
      },
      palette: {
        themeScheme,
        backgrounds: topCountedHexes(bgCounts, 4),
        cardSurfaces: topCountedHexes(surfaceCounts, 6),
        primaryText: topCountedHexes(textCounts, 4),
        accentColors: topCountedHexes(accentCounts, 6),
        strokes: topCountedHexes(strokeCounts, 4),
        chartSeries: topCountedHexes(chartCounts, 6),
      },
      typography: buildRoleTypographySummary(roleSamples, {
        scaleFactor,
        isEn,
        effLatinFont,
        effEaFont,
        sourceFonts,
      }),
      chromeAndGrid: {
        slideSize: { width: slideW, height: slideH },
        margins: {
          left: medianMargin(contentLefts, 64),
          right: medianMargin(contentRights, 64),
          top: headerElements > 0 ? Math.max(72, maxHeaderBottom + 16) : 64,
          bottom: footerElements > 0 ? Math.max(48, slideH - minFooterTop + 12) : 48,
        },
        headerBand: {
          detected: headerElements > 0,
          maxBottomPx: headerElements > 0 ? maxHeaderBottom : 0,
          elementsCount: headerElements,
        },
        footerBand: {
          detected: footerElements > 0,
          minTopPx: footerElements > 0 ? minFooterTop : slideH,
          elementsCount: footerElements,
        },
        slides: slideSummaries,
      },
      slotContracts,
      imageAudit,
    };
  }

  if (outFile) {
    const absOut = path.resolve(outFile);
    await fs.mkdir(path.dirname(absOut), { recursive: true });
    await fs.writeFile(absOut, JSON.stringify(specResult, null, 2) + "\n", "utf8");
  }

  return specResult;
}

function probeMediaDimensions(buf, ext) {
  if (!buf || buf.length < 16) return { width: null, height: null, aspectRatio: null };
  const e = String(ext || "").toLowerCase().replace(/^\./, "");
  if (e === "png" && buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return { width, height, aspectRatio: height > 0 ? Number((width / height).toFixed(3)) : null };
  }
  if ((e === "jpg" || e === "jpeg") && buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) {
        off++;
        continue;
      }
      const marker = buf[off + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      const segLen = buf.readUInt16BE(off + 2);
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = buf.readUInt16BE(off + 5);
        const width = buf.readUInt16BE(off + 7);
        return { width, height, aspectRatio: height > 0 ? Number((width / height).toFixed(3)) : null };
      }
      if (segLen < 2) break;
      off += 2 + segLen;
    }
  }
  if (e === "emf" && buf.length >= 40 && buf.readUInt32LE(0) === 1) {
    const fl = buf.readInt32LE(24);
    const ft = buf.readInt32LE(28);
    const fr = buf.readInt32LE(32);
    const fb = buf.readInt32LE(36);
    const fw = Math.abs(fr - fl);
    const fh = Math.abs(fb - ft);
    if (fw > 0 && fh > 0) {
      return {
        width: Math.round((fw / 2540) * 96),
        height: Math.round((fh / 2540) * 96),
        aspectRatio: Number((fw / fh).toFixed(3)),
      };
    }
  }
  return { width: null, height: null, aspectRatio: null };
}

/**
 * Extracts deduplicated verbatim native media assets (vector EMF/SVG logos, background photos,
 * master/layout chrome) from a `.pptx` template so builders reuse exact original assets instead
 * of hand-cropping screenshots.
 */
export async function extractTemplateAssets(source, outDir, options = {}) {
  let rawBuf;
  let sourceName = "memory.pptx";
  if (typeof source === "string") {
    const absPath = path.resolve(source);
    if (!existsSync(absPath)) throw new Error(`PPTX source file not found: ${absPath}`);
    sourceName = path.basename(absPath);
    rawBuf = await fs.readFile(absPath);
  } else if (Buffer.isBuffer(source) || source instanceof Uint8Array) {
    rawBuf = Buffer.from(source);
  } else if (typeof source?.toPptxBuffer === "function") {
    rawBuf = source.toPptxBuffer();
  } else {
    throw new Error("extractTemplateAssets requires a .pptx file path, Buffer, or Presentation");
  }

  const zipMap = readZipBuffer(rawBuf);
  const presXml = zipMap.get("ppt/presentation.xml")?.toString("utf8") || "";
  const szM = presXml.match(/<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/);
  const slideW = szM ? emuToPx(Number.parseInt(szM[1], 10)) : 1280;
  const slideH = szM ? emuToPx(Number.parseInt(szM[2], 10)) : 720;
  const slideArea = Math.max(1, slideW * slideH);

  // Map every media part -> usage metadata across slides, layouts, and masters
  const usageByPart = new Map();
  const xmlParts = [...zipMap.keys()].filter((p) =>
    /^ppt\/(slides\/slide\d+|slideLayouts\/slideLayout\d+|slideMasters\/slideMaster\d+)\.xml$/.test(p)
  );
  for (const xmlPart of xmlParts) {
    const dir = path.posix.dirname(xmlPart);
    const base = path.posix.basename(xmlPart);
    const relsPart = `${dir}/_rels/${base}.rels`;
    const relsXml = zipMap.get(relsPart)?.toString("utf8") || "";
    const ridToTarget = new Map();
    for (const rm of relsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
      const rid = getAttr(rm[0], "Id");
      const tgt = getAttr(rm[0], "Target");
      if (rid && tgt) {
        const resolved = path.posix.normalize(path.posix.join(dir, tgt));
        ridToTarget.set(rid, resolved);
      }
    }
    const xml = zipMap.get(xmlPart)?.toString("utf8") || "";
    const isMasterOrLayout = xmlPart.includes("slideMasters/") || xmlPart.includes("slideLayouts/");
    const slideNoMatch = xmlPart.match(/slide(\d+)\.xml$/);
    const slideNo = !isMasterOrLayout && slideNoMatch ? Number.parseInt(slideNoMatch[1], 10) : null;

    for (const pm of xml.matchAll(/<p:pic\b[^>]*>([\s\S]*?)<\/p:pic>/g)) {
      const blk = pm[0];
      const rid = blk.match(/<a:blip\b[^>]*\br:embed="([^"]+)"/)?.[1];
      const targetPart = rid ? ridToTarget.get(rid) : null;
      if (!targetPart || !zipMap.has(targetPart)) continue;
      const off = blk.match(/<a:off\b[^>]*\bx="(-?\d+)"[^>]*\by="(-?\d+)"/);
      const ext = blk.match(/<a:ext\b[^>]*\bcx="(-?\d+)"[^>]*\bcy="(-?\d+)"/);
      const pos =
        off && ext
          ? {
              left: Math.round(emuToPx(Number.parseInt(off[1], 10))),
              top: Math.round(emuToPx(Number.parseInt(off[2], 10))),
              width: Math.round(emuToPx(Number.parseInt(ext[1], 10))),
              height: Math.round(emuToPx(Number.parseInt(ext[2], 10))),
            }
          : null;
      if (!usageByPart.has(targetPart)) {
        usageByPart.set(targetPart, { slides: new Set(), inMasterOrLayout: false, positions: [] });
      }
      const u = usageByPart.get(targetPart);
      if (slideNo !== null) u.slides.add(slideNo);
      if (isMasterOrLayout) u.inMasterOrLayout = true;
      if (pos && u.positions.length < 6) u.positions.push(pos);
    }
  }

  const absOutDir = outDir ? path.resolve(outDir) : null;
  if (absOutDir) await fs.mkdir(absOutDir, { recursive: true });

  const byHash = new Map();
  const mediaParts = [...zipMap.keys()].filter((p) => p.startsWith("ppt/media/")).sort();
  let assetCounter = 0;

  for (const part of mediaParts) {
    const buf = zipMap.get(part);
    if (!buf || buf.length === 0) continue;
    const sha256 = createHash("sha256").update(buf).digest("hex");
    const ext = path.posix.extname(part).toLowerCase() || ".bin";
    const usage = usageByPart.get(part) || { slides: new Set(), inMasterOrLayout: false, positions: [] };

    if (byHash.has(sha256)) {
      const existing = byHash.get(sha256);
      existing.mediaParts.push(part);
      for (const s of usage.slides) existing._slidesSet.add(s);
      existing.usedInMasterOrLayout = existing.usedInMasterOrLayout || usage.inMasterOrLayout;
      for (const p of usage.positions) {
        if (existing.samplePositions.length < 6) existing.samplePositions.push(p);
      }
      continue;
    }

    assetCounter++;
    const dims = probeMediaDimensions(buf, ext);
    const isVector = ext === ".emf" || ext === ".wmf" || ext === ".svg";
    const origStem = path.posix.basename(part, ext).replace(/[^A-Za-z0-9_-]/g, "_");
    const outFileName = `asset_${String(assetCounter).padStart(2, "0")}_${origStem}${ext}`;
    const outPath = absOutDir ? path.join(absOutDir, outFileName) : null;
    if (outPath && options.writeFiles !== false) {
      await fs.writeFile(outPath, buf);
    }

    byHash.set(sha256, {
      id: `asset_${String(assetCounter).padStart(2, "0")}`,
      fileName: outFileName,
      extractedPath: outPath,
      mediaParts: [part],
      ext: ext.replace(/^\./, ""),
      isVector,
      bytes: buf.length,
      sha256: sha256.slice(0, 16),
      naturalWidth: dims.width,
      naturalHeight: dims.height,
      aspectRatio: dims.aspectRatio,
      usedInMasterOrLayout: usage.inMasterOrLayout,
      _slidesSet: new Set(usage.slides),
      samplePositions: [...usage.positions],
    });
  }

  const assets = [...byHash.values()].map((a) => {
    const usedOnSlides = [...a._slidesSet].sort((x, y) => x - y);
    const pos0 = a.samplePositions[0] || null;
    const isCornerChrome =
      pos0 &&
      (pos0.top <= 80 || pos0.top + pos0.height >= slideH - 88) &&
      pos0.width * pos0.height <= slideArea * 0.14 &&
      ((a.aspectRatio && a.aspectRatio >= 1.6) || Math.max(pos0.width, pos0.height) <= 140 || a.isVector);
    const isFullBg = Boolean(pos0 && pos0.width * pos0.height >= slideArea * 0.72);
    const role =
      a.usedInMasterOrLayout || (usedOnSlides.length >= 2 && isCornerChrome) || isCornerChrome
        ? "brand_logo_or_chrome"
        : isFullBg
          ? "full_bleed_bg"
          : "content_media";
    return {
      id: a.id,
      role,
      reuseVerbatim: true,
      fileName: a.fileName,
      extractedPath: a.extractedPath,
      mediaParts: a.mediaParts,
      ext: a.ext,
      isVector: a.isVector,
      bytes: a.bytes,
      sha256: a.sha256,
      naturalWidth: a.naturalWidth,
      naturalHeight: a.naturalHeight,
      aspectRatio: a.aspectRatio,
      usedInMasterOrLayout: a.usedInMasterOrLayout,
      usedOnSlides,
      samplePosition: pos0,
    };
  });

  const recommendedLogos = assets
    .filter((a) => a.role === "brand_logo_or_chrome")
    .sort((a, b) => Number(b.isVector) - Number(a.isVector) || b.usedOnSlides.length - a.usedOnSlides.length);

  const manifest = {
    schema: "yuanmou.template.assets/v1",
    source: sourceName,
    slideSize: { width: slideW, height: slideH },
    assetCount: assets.length,
    vectorCount: assets.filter((a) => a.isVector).length,
    recommendedLogos,
    assets,
  };

  if (absOutDir && options.writeFiles !== false) {
    await fs.writeFile(path.join(absOutDir, "assets_manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  }

  return manifest;
}
