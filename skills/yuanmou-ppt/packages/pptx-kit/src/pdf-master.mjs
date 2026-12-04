// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).

import fs from "node:fs/promises";
import path from "node:path";
import { Presentation } from "./presentation.mjs";
import { encodeRgbaPng } from "./brush-mask.mjs";
import { patchRPrDualScriptFonts } from "./deck-surgery.mjs";
import { buildZipBuffer, escapeXmlAttr, readZipBuffer } from "./xml.mjs";

/**
 * Parses a 1-based page selection spec like `"1-8,13,42,56"` into an ordered, deduplicated list of page numbers.
 */
export function parsePageSelectionSpec(spec, maxPages = Infinity) {
  if (!spec || typeof spec !== "string") {
    const cap = Number.isFinite(maxPages) ? maxPages : 1;
    return Array.from({ length: Math.max(1, cap) }, (_, i) => i + 1);
  }
  const seen = new Set();
  const out = [];
  for (const rawTok of spec.split(/[,;\s]+/)) {
    const tok = rawTok.trim();
    if (!tok) continue;
    const rangeM = tok.match(/^(\d+)\s*[-–—~]\s*(\d+)$/);
    if (rangeM) {
      const start = Number.parseInt(rangeM[1], 10);
      const end = Number.parseInt(rangeM[2], 10);
      const step = start <= end ? 1 : -1;
      for (let p = start; step > 0 ? p <= end : p >= end; p += step) {
        if (p >= 1 && p <= maxPages && !seen.has(p)) {
          seen.add(p);
          out.push(p);
        }
      }
    } else if (/^\d+$/.test(tok)) {
      const p = Number.parseInt(tok, 10);
      if (p >= 1 && p <= maxPages && !seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    } else {
      throw new Error(`Invalid page selection token "${tok}". Expected e.g. "1-8,13,42,56".`);
    }
  }
  if (out.length === 0) {
    throw new Error(`Page selection "${spec}" matched 0 pages (valid range: 1..${maxPages}).`);
  }
  return out;
}

const NEUTRAL_CJK_CYCLE = "文字占位示例版式标题内容要点说明核心主题结构";

function buildEnglishNeutralLine(rawLine, maxWidthPx, fontPt) {
  const trimmed = String(rawLine || "").trim();
  if (!trimmed) return "";
  if (/^[\d\s.%+\-/:QSV#A-Z]{1,5}$/.test(trimmed)) {
    return trimmed
      .replace(/[A-Z]/g, (c) => (c === "Q" || c === "V" || c === "S" ? c : "A"))
      .replace(/\d/g, "0");
  }
  const cjkLen = (trimmed.match(/[\u4e00-\u9fff]/g) || []).length;
  const approxUnits = cjkLen > 0 ? cjkLen : Math.max(1, Math.round(trimmed.length * 0.55));
  let phrase = "Slot Copy";
  if (approxUnits >= 18) {
    phrase = "Sample Body Placeholder Copy With Key Insight";
  } else if (approxUnits >= 10) {
    phrase = "Sample Headline Placeholder Copy";
  } else if (approxUnits >= 5) {
    phrase = "Sample Title Copy";
  }
  if (typeof maxWidthPx === "number" && maxWidthPx > 0 && typeof fontPt === "number" && fontPt > 0) {
    const fontPx = fontPt / 0.75;
    const maxChars = Math.max(4, Math.floor((maxWidthPx - 10) / Math.max(4, fontPx * 0.56)));
    if (phrase.length > maxChars) {
      if (maxChars >= 17) phrase = "Sample Title Copy";
      else if (maxChars >= 9) phrase = "Slot Copy";
      else phrase = "Slot".slice(0, maxChars);
    }
  }
  return phrase;
}

/**
 * Converts business text into a same-length, same-script, zero-business-leak neutral placeholder string
 * preserving punctuation, line breaks, and character density for Phase-1 master X-Ray verification.
 * When `options.targetLang` starts with `"en"`, emits English-proportioned neutral placeholder words.
 */
export function toNeutralPlaceholderText(rawText, options = {}) {
  const src = String(rawText || "");
  if (!src.trim()) return src;
  const targetLang = options?.targetLang ? String(options.targetLang).trim().toLowerCase() : "";
  if (targetLang.startsWith("en")) {
    return src
      .split(/\r?\n/)
      .map((ln) => buildEnglishNeutralLine(ln, options?.maxWidthPx, options?.fontPt))
      .join("\n");
  }
  let cjkIdx = 0;
  let out = "";
  for (const ch of src) {
    const code = ch.codePointAt(0);
    if (code >= 0x4e00 && code <= 0x9fff) {
      out += NEUTRAL_CJK_CYCLE[cjkIdx % NEUTRAL_CJK_CYCLE.length];
      cjkIdx++;
    } else if (code >= 0x41 && code <= 0x5a) {
      out += "T";
    } else if (code >= 0x61 && code <= 0x7a) {
      out += "x";
    } else if (code >= 0x30 && code <= 0x39) {
      out += "0";
    } else {
      out += ch;
    }
  }
  if (options?.clampToMaxWidth && options?.maxWidthPx && options?.fontPt && !out.includes("\n")) {
    const charPx = (Number(options.fontPt) / 0.75) * 1.06;
    const maxUnits = Math.max(4, Math.floor(Number(options.maxWidthPx) / Math.max(8, charPx)));
    let units = 0;
    let trimmed = "";
    for (const ch of out) {
      const u = ch.codePointAt(0) > 0xff ? 1.0 : 0.56;
      if (units + u > maxUnits) break;
      trimmed += ch;
      units += u;
    }
    if (trimmed.length >= 2) out = trimmed;
  }
  return out;
}

function blendPixelRgba(rgba, w, h, x, y, fg, alpha) {
  if (x < 0 || y < 0 || x >= w || y >= h || alpha <= 0) return;
  const a = Math.min(1, alpha);
  const off = (y * w + x) * 4;
  rgba[off] = Math.round(rgba[off] * (1 - a) + fg[0] * a);
  rgba[off + 1] = Math.round(rgba[off + 1] * (1 - a) + fg[1] * a);
  rgba[off + 2] = Math.round(rgba[off + 2] * (1 - a) + fg[2] * a);
}

function sdRoundedRect(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function drawPictureIcon(rgba, w, h, cx0, cy0, iconH, fg, iconAlpha, tintAlpha) {
  const iconW = Math.round(iconH * 1.24);
  const halfW = iconW / 2;
  const halfH = iconH / 2;
  const rad = Math.max(3, iconH * 0.16);
  const stroke = Math.max(1.8, Math.min(4.2, iconH * 0.075));
  const innerHalfW = Math.max(2, halfW - stroke);
  const innerHalfH = Math.max(2, halfH - stroke);

  const sunX = -innerHalfW * 0.42;
  const sunY = -innerHalfH * 0.34;
  const sunR = Math.max(2.0, iconH * 0.105);

  const y0 = Math.max(0, Math.floor(cy0 - halfH - 2));
  const y1 = Math.min(h - 1, Math.ceil(cy0 + halfH + 2));
  const x0 = Math.max(0, Math.floor(cx0 - halfW - 2));
  const x1 = Math.min(w - 1, Math.ceil(cx0 + halfW + 2));

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const px = x - cx0;
      const py = y - cy0;
      const dOuter = sdRoundedRect(px, py, halfW, halfH, rad);
      const dInner = sdRoundedRect(px, py, innerHalfW, innerHalfH, Math.max(1.5, rad - stroke * 0.6));

      if (dInner < 0 && tintAlpha > 0) {
        blendPixelRgba(rgba, w, h, x, y, fg, tintAlpha);
      }

      const frameCov = Math.min(1, Math.max(0, 0.5 - dOuter)) * Math.min(1, Math.max(0, dInner + 0.5));
      if (frameCov > 0) {
        blendPixelRgba(rgba, w, h, x, y, fg, frameCov * iconAlpha);
      }

      if (dInner < -0.5) {
        const dSun = Math.hypot(px - sunX, py - sunY) - sunR;
        const sunCov = Math.min(1, Math.max(0, 0.5 - dSun));
        if (sunCov > 0) {
          blendPixelRgba(rgba, w, h, x, y, fg, sunCov * iconAlpha);
        }

        const nx = px / innerHalfW;
        const ny = py / innerHalfH;
        const m1Top = -0.18 + Math.abs(nx - 0.24) * 1.25;
        const m2Top = 0.16 + Math.abs(nx + 0.42) * 1.15;
        const mTop = Math.min(m1Top, m2Top);
        const mCov = Math.min(1, Math.max(0, (ny - mTop) * innerHalfH + 0.5));
        if (mCov > 0) {
          blendPixelRgba(rgba, w, h, x, y, fg, mCov * (iconAlpha * 0.82));
        }
      }
    }
  }
}

/**
 * Generates a crisp, unmistakable editorial image placeholder PNG (zero baked text, zero dependencies).
 * - Standard content slots: smooth gradient + symmetric dashed inset border + centered mountain-sun picture icon.
 * - Masked/clipped slots (`options.masked = true`): omits rectangular dashed border so organic/rounded masks stay clean.
 * - Full-bleed background/wide banner slots (`options.isBackground` or auto-detected): keeps slide center unobstructed
 *   for foreground titles and places a subtle replaceable-photo icon in the bottom-right corner instead.
 */
export async function makeNeutralPlaceholderPng(
  outPath,
  width,
  height,
  topRgbOrOpts = [226, 232, 240],
  botRgbArg = [203, 213, 225],
  optionsArg = {}
) {
  const isOpts4th =
    topRgbOrOpts && !Array.isArray(topRgbOrOpts) && typeof topRgbOrOpts === "object";
  const opts = isOpts4th ? topRgbOrOpts : optionsArg || {};
  const topRgb = Array.isArray(opts.topRgb)
    ? opts.topRgb
    : Array.isArray(topRgbOrOpts)
      ? topRgbOrOpts
      : [226, 232, 240];
  const botRgb = Array.isArray(opts.botRgb)
    ? opts.botRgb
    : Array.isArray(botRgbArg)
      ? botRgbArg
      : [203, 213, 225];

  const w = Math.max(16, Math.min(1280, Math.round(width)));
  const h = Math.max(16, Math.min(720, Math.round(height)));
  const rgba = new Uint8Array(w * h * 4);

  const avgLum =
    0.299 * ((topRgb[0] + botRgb[0]) / 2) +
    0.587 * ((topRgb[1] + botRgb[1]) / 2) +
    0.114 * ((topRgb[2] + botRgb[2]) / 2);
  const isLight = avgLum >= 145;
  const fg = isLight ? [51, 65, 85] : [255, 255, 255];

  for (let y = 0; y < h; y++) {
    const t = y / Math.max(1, h - 1);
    const r = Math.round(topRgb[0] * (1 - t) + botRgb[0] * t);
    const g = Math.round(topRgb[1] * (1 - t) + botRgb[1] * t);
    const b = Math.round(topRgb[2] * (1 - t) + botRgb[2] * t);
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      rgba[off] = r;
      rgba[off + 1] = g;
      rgba[off + 2] = b;
      rgba[off + 3] = 255;
    }
  }

  const minSide = Math.min(w, h);
  const isBackground =
    opts.isBackground === true ||
    (opts.isBackground !== false && (w >= 1100 || w * h >= 1280 * 720 * 0.45));
  const masked = Boolean(opts.masked);

  // Symmetric dashed inset frame for unmasked slots >= 64px
  const showBorder =
    opts.showBorder !== undefined
      ? Boolean(opts.showBorder)
      : !masked && minSide >= 64;
  if (showBorder) {
    const inset = Math.max(6, Math.min(16, Math.round(minSide * 0.05)));
    const bw = Math.max(1.5, Math.min(2.4, minSide * 0.008));
    const dash = Math.max(6, Math.min(12, Math.round(minSide * 0.045)));
    const gap = Math.max(4, Math.round(dash * 0.7));
    const period = dash + gap;
    const borderAlpha = isBackground
      ? (isLight ? 0.22 : 0.28)
      : (isLight ? 0.42 : 0.50);

    const spanX = Math.max(1, w - 1 - 2 * inset);
    const spanY = Math.max(1, h - 1 - 2 * inset);
    const isSymDash = (pos, span) => {
      const dEdge = Math.min(pos, span - pos);
      return (dEdge % period) < dash;
    };

    for (let y = inset; y <= h - 1 - inset; y++) {
      for (let x = inset; x <= w - 1 - inset; x++) {
        const dTop = y - inset;
        const dBot = h - 1 - inset - y;
        const dLeft = x - inset;
        const dRight = w - 1 - inset - x;
        const onH = dTop < bw || dBot < bw;
        const onV = dLeft < bw || dRight < bw;
        if (onH && onV) {
          blendPixelRgba(rgba, w, h, x, y, fg, borderAlpha);
        } else if (onH) {
          if (isSymDash(x - inset, spanX)) blendPixelRgba(rgba, w, h, x, y, fg, borderAlpha);
        } else if (onV) {
          if (isSymDash(y - inset, spanY)) blendPixelRgba(rgba, w, h, x, y, fg, borderAlpha);
        }
      }
    }
  }

  // Picture icon: corner badge for full-bleed background/wide banners (avoids colliding with headlines);
  // centered icon for regular & masked photo slots.
  const showIcon = opts.showIcon !== undefined ? Boolean(opts.showIcon) : minSide >= 32;
  if (showIcon) {
    const iconAlpha = isBackground
      ? (isLight ? 0.46 : 0.56)
      : (isLight ? 0.72 : 0.88);
    const tintAlpha = isBackground ? 0.04 : (isLight ? 0.07 : 0.10);
    if (isBackground) {
      const cornerH = Math.max(20, Math.min(34, Math.round(minSide * 0.10)));
      const cornerW = Math.round(cornerH * 1.24);
      const pad = Math.max(20, Math.min(36, Math.round(minSide * 0.08)));
      drawPictureIcon(rgba, w, h, w - pad - cornerW / 2, h - pad - cornerH / 2, cornerH, fg, iconAlpha, tintAlpha);
    } else {
      const iconH = Math.max(18, Math.min(82, Math.round(minSide * 0.30)));
      drawPictureIcon(rgba, w, h, w / 2, h / 2, iconH, fg, iconAlpha, tintAlpha);
    }
  }

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, encodeRgbaPng(w, h, rgba));
  return outPath;
}

function inferFontStyle(pdfFontName = "", { isEn = false, latinFont = "Calibri", eaFont = "PingFang SC", spanBold = false, spanItalic = false } = {}) {
  const f = String(pdfFontName || "");
  const isSerif = /song|serif|ming|kai|fangsong|times|georgia|garamond/i.test(f);
  const bold = Boolean(spanBold) || /bold|semibold|heavy|black|ees|zhonghei|zhongjianhei|zhongcu|cuhei|dahei|zch|chjw|dhjw|demi|medium|w[6-9]/i.test(f);
  const italic = Boolean(spanItalic) || /italic|oblique|slant/i.test(f);
  if (isEn) {
    return {
      fontFamily: isSerif ? "Georgia" : latinFont || "Calibri",
      bold,
      italic,
    };
  }
  return {
    fontFamily: isSerif ? "Songti SC" : eaFont || "PingFang SC",
    bold,
    italic,
  };
}

function parseHexRgbSimple(hex) {
  const clean = String(hex || "").replace(/^#/, "").trim();
  if (!/^[0-9A-Fa-f]{6}$/.test(clean)) return [255, 255, 255];
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function relLumSimple([r, g, b]) {
  const chan = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

function wcagContrastHex(hexA, hexB) {
  const l1 = relLumSimple(parseHexRgbSimple(hexA));
  const l2 = relLumSimple(parseHexRgbSimple(hexB));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function scaleFontPtForTargetLang(rawPt, rawTxt, isEn) {
  const pt = Math.max(9, Math.min(560, Number(rawPt) || 16));
  if (!isEn) return pt;
  const cjkCount = (String(rawTxt || "").match(/[\u4e00-\u9fff]/g) || []).length;
  if (cjkCount === 0) return pt;
  if (pt <= 10.5) return pt;
  const isMicro = String(rawTxt || "").replace(/\s+/g, "").length <= 5;
  if (isMicro && pt <= 14) {
    return Math.max(pt >= 12 ? 12 : 10, Math.round(pt * 0.9 * 2) / 2);
  }
  return Math.max(12, Math.round(pt * 0.85 * 2) / 2);
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Compiles a structured PDF vector specification (extracted by PyMuPDF) into a pure Phase-1
 * editable `masters.pptx` with neutral placeholder `<p:pic>` slots, native `<a:custGeom>` masks,
 * vector geometry, and `slot:*` / `decor:*` semantic names.
 */
export async function compilePdfVectorSpecToMasterPptx({
  pages = [],
  outPptxPath,
  placeholdersDir,
  keepText = false,
  targetLang,
  latinFont = "Calibri",
  eaFont = "PingFang SC",
  title = "Pure Phase-1 Layout Masters (Compiled from Vector PDF)",
} = {}) {
  if (!outPptxPath) throw new Error("compilePdfVectorSpecToMasterPptx requires `outPptxPath`");
  const phDir = path.resolve(placeholdersDir || path.join(path.dirname(path.resolve(outPptxPath)), "placeholders"));
  await fs.mkdir(phDir, { recursive: true });

  const normLang = targetLang ? String(targetLang).trim().toLowerCase() : "";
  const isEn = normLang.startsWith("en");
  const isZh = normLang.startsWith("zh");
  const langCode = isEn ? "en-US" : isZh ? "zh-CN" : undefined;
  const effLatinFont = latinFont || "Calibri";
  const effEaFont = eaFont || "PingFang SC";

  const deck = Presentation.create({
    title,
    defaultFont: isEn ? effLatinFont : effEaFont,
    latinFont: effLatinFont,
    eaFont: effEaFont,
    lang: langCode || "zh-CN",
  });
  const pageSummary = [];
  let totalImageSlots = 0;
  let totalTextSlots = 0;
  let hasAnyVerticalSpineSlot = false;

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const pg = pages[pIdx];
    const s = deck.slides.add({ background: pg.slideBgHex || "#FFFFFF" });
    let imgCount = 0;
    let textCount = 0;
    let vecCount = 0;
    let spineCount = 0;

    if (pg.pdfKind === "raster" || pg.pdfKind === "png_heavy_diagram") {
      // Raster or PNG-heavy pseudo-vector diagram page: emit non-slot decor guide so verify-master flags it for native rebuild
      const stubPh = path.join(phDir, `m${String(pIdx + 1).padStart(2, "0")}_raster_stub.png`);
      await makeNeutralPlaceholderPng(stubPh, 1280, 720, [215, 220, 228], [185, 192, 202]);
      s.images.add({ name: "decor:raster_rebuild_guide", path: stubPh, left: 0, top: 0, width: 1280, height: 720, fit: "cover" });
      const isPngDiagram = pg.pdfKind === "png_heavy_diagram";
      s.shapes.add({
        name: "decor:raster_notice",
        geometry: "roundRect",
        borderRadius: 12,
        left: 260,
        top: 300,
        width: 760,
        height: 112,
        fill: { color: "#0F172A", opacity: 0.85 },
        line: { fill: "none" },
        text: isEn
          ? isPngDiagram
            ? `PDF Page ${pg.page} uses overlapping decorative PNG diagram layers — use pdf_master_spec.json coords/colors as ruler and rebuild natively`
            : `PDF Page ${pg.page} is raster-only — rebuild layout skeleton via the bitmap replica workflow`
          : isPngDiagram
            ? `PDF 第 ${pg.page} 页为 PNG 叠层伪矢量图示，请以 pdf_master_spec.json 坐标/配色为标尺原生精绘骨架`
            : `PDF 第 ${pg.page} 页为纯光栅位图，请按位图复刻路线手工精绘纯骨架母版`,
        textStyle: {
          fontFamily: isEn ? effLatinFont : effEaFont,
          fontSize: isEn ? 15 : 17,
          bold: true,
          color: "#FFFFFF",
          alignment: "center",
          verticalAlignment: "middle",
        },
      });
      pageSummary.push({
        masterSlide: pIdx + 1,
        pdfPage: pg.page,
        pdfKind: pg.pdfKind,
        needsVisualRebuild: true,
        expectedImageCount: pg.expectedImageCount ?? 0,
        emittedImageSlots: 0,
        emittedTextSlots: 0,
        emittedVectors: 0,
      });
      continue;
    }

    // 0) Container + Text Fusion: merge small painted buttons/pills/highlight bars with their enclosed text into ONE <p:sp>
    const SLIDE_AREA = 1280 * 720;
    const rawDrawings = (pg.drawings || []).map((dr, idx) => ({ dr, idx }));
    const rawTexts = (pg.texts || []).map((t, idx) => ({ t, idx }));
    const rawImages = (pg.images || []).map((im, idx) => ({ im, idx }));

    const resolveEffectiveBgHex = (x, y, w, h, itemZ) => {
      const cx = x + w * 0.5;
      const cy = y + h * 0.5;
      let bg = pg.slideBgHex || "#FFFFFF";
      for (const { im, idx } of rawImages) {
        const imZ = typeof im.zOrder === "number" ? im.zOrder : 1000 + idx;
        if (imZ > itemZ) continue;
        if (cx >= (im.x || 0) && cx <= (im.x || 0) + (im.w || 0) && cy >= (im.y || 0) && cy <= (im.y || 0) + (im.h || 0)) {
          if (Array.isArray(im.topRgb) && im.topRgb.length === 3) {
            bg = "#" + im.topRgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");
          }
        }
      }
      for (const { dr, idx } of rawDrawings) {
        const drZ = typeof dr.zOrder === "number" ? dr.zOrder : idx;
        if (drZ > itemZ || dr.isStrokePath || !dr.fill || (dr.fillOpacity ?? 1) < 0.45) continue;
        if (cx >= (dr.x || 0) && cx <= (dr.x || 0) + (dr.w || 0) && cy >= (dr.y || 0) && cy <= (dr.y || 0) + (dr.h || 0)) {
          bg = dr.fill;
        }
      }
      return bg;
    };

    const isReadableVerticalSpineText = (t, tIdx) => {
      const rawTxt = String(t.text || "").trim();
      if (!rawTxt) return false;
      const fontPt = Number(t.fontPt) || 16;
      if (fontPt > 30 || (t.alpha !== undefined && Number(t.alpha) < 0.45)) return false;
      const dx = Number(t.dir?.[0] ?? 1);
      const dy = Number(t.dir?.[1] ?? 0);
      const rotDeg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
      const tw = Math.max(12, Number(t.w) || 24);
      const th = Math.max(12, Number(t.h) || 20);
      if (tw > 64) return false;
      const tZ = typeof t.zOrder === "number" ? t.zOrder : 2000 + tIdx;
      const bgHex = resolveEffectiveBgHex(Number(t.x) || 0, Number(t.y) || 0, tw, th, tZ);
      const cr = wcagContrastHex(t.color || "#111827", bgHex);
      if (cr < 1.8) return false;

      if (Math.abs(Math.abs(rotDeg) - 90) <= 15 && th >= Math.max(44, tw * 1.35)) {
        return true;
      }
      const cjkCount = (rawTxt.match(/[\u4e00-\u9fff]/g) || []).length;
      if (isEn && Math.abs(rotDeg) < 15 && cjkCount >= 2 && tw <= (fontPt / 0.75) * 2.15 && th >= Math.max(88, tw * 2.2)) {
        return true;
      }
      return false;
    };

    const computeRightClearancePx = (left, top, width, height, selfTextIdx = -1, selfDrawIdx = -1) => {
      let rightLimit = 1260;
      for (const { t, idx } of rawTexts) {
        if (idx === selfTextIdx) continue;
        const tx = Number(t.x) || 0;
        const ty = Number(t.y) || 0;
        const tw = Math.max(16, Number(t.w) || 24);
        const th = Math.max(14, Number(t.h) || 20);
        if (tx < left + width * 0.5) continue;
        if (Math.min(top + height + 4, ty + th) - Math.max(top - 4, ty) > 0) {
          rightLimit = Math.min(rightLimit, tx - 8);
        }
      }
      for (const { dr, idx } of rawDrawings) {
        if (idx === selfDrawIdx || dr.isStrokePath) continue;
        const dw = Number(dr.w) || 0;
        const dh = Number(dr.h) || 0;
        if (dw * dh >= SLIDE_AREA * 0.22) continue;
        if ((dr.x || 0) < left + width * 0.5) continue;
        if (Math.min(top + height + 4, (dr.y || 0) + dh) - Math.max(top - 4, dr.y || 0) > 0) {
          rightLimit = Math.min(rightLimit, (dr.x || 0) - 8);
        }
      }
      for (const { im } of rawImages) {
        const iw = Number(im.w) || 0;
        const ih = Number(im.h) || 0;
        if (iw * ih >= SLIDE_AREA * 0.35) continue;
        if ((im.x || 0) < left + width * 0.5) continue;
        if (Math.min(top + height + 4, (im.y || 0) + ih) - Math.max(top - 4, im.y || 0) > 0) {
          rightLimit = Math.min(rightLimit, (im.x || 0) - 8);
        }
      }
      return Math.max(0, rightLimit - (left + width));
    };

    const claimedDrawingIdx = new Set();
    const claimedTextIdx = new Set();
    const fusedChips = [];

    const isEligibleFusionDrawing = (dr) => {
      const w = Number(dr.w) || 0;
      const h = Number(dr.h) || 0;
      if (w < 20 || h < 16 || dr.isStrokePath) return false;
      if (dr.isHollowFrame) {
        // Allow small single-card hollow frames to fuse with their sole interior text (avoids nested_textbox_in_shape),
        // while keeping large structural frames (>=260px wide or >=130px tall) independent.
        return w < 260 && h < 130;
      }
      if (dr.x <= 2 && dr.y <= 2 && w >= 1270 && h >= 712 && dr.fill && (dr.fillOpacity ?? 1) >= 0.98 && !dr.stroke) {
        return false;
      }
      const hasVisible = Boolean(dr.fill && (dr.fillOpacity ?? 1) > 0) || Boolean(dr.stroke && (dr.strokeW || 0) > 0);
      if (!hasVisible) return false;
      const isHollowDecorFrame = !dr.fill && (w >= 300 || h >= 180);
      const area = w * h;
      if (isHollowDecorFrame || area >= SLIDE_AREA * 0.25) return false;
      return true;
    };

    const isHorizontalRegularText = (t, tIdx) => {
      const rawTxt = String(t.text || "").trim();
      if (!rawTxt) return false;
      if (isReadableVerticalSpineText(t, tIdx)) return false;
      const fontPt = Number(t.fontPt) || 16;
      const dx = Number(t.dir?.[0] ?? 1);
      const dy = Number(t.dir?.[1] ?? 0);
      const rotDeg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
      return Math.abs(rotDeg) < 30 && fontPt < 140;
    };

    // Match smallest-area containers first so inner pills claim their text before enclosing panels
    const fusionCandidates = rawDrawings
      .filter(({ dr }) => isEligibleFusionDrawing(dr))
      .sort((a, b) => a.dr.w * a.dr.h - b.dr.w * b.dr.h);

    for (const { dr, idx: dIdx } of fusionCandidates) {
      const drArea = Math.max(1, dr.w * dr.h);
      const drZ = typeof dr.zOrder === "number" ? dr.zOrder : dIdx;
      const isVerticalRibbon = dr.h >= dr.w * 1.8 && dr.w <= 96;
      const matched = [];
      for (const { t, idx: tIdx } of rawTexts) {
        if (claimedTextIdx.has(tIdx)) continue;
        const asSpine = isVerticalRibbon && isReadableVerticalSpineText(t, tIdx);
        const asHoriz = isHorizontalRegularText(t, tIdx);
        if (!asSpine && !asHoriz) continue;
        const tZ = typeof t.zOrder === "number" ? t.zOrder : 2000 + tIdx;
        if (!dr.isEllipse && tZ < drZ - 1) continue;
        const tw = Math.max(12, Number(t.w) || 24);
        const th = Math.max(12, Number(t.h) || 20);
        const ix = Math.max(0, Math.min(dr.x + dr.w, t.x + tw) - Math.max(dr.x, t.x));
        const iy = Math.max(0, Math.min(dr.y + dr.h, t.y + th) - Math.max(dr.y, t.y));
        if (ix <= 4 || iy <= 4) continue;
        const tArea = Math.max(1, tw * th);
        const overlapMin = (ix * iy) / Math.min(drArea, tArea);
        const areaRatio = Math.max(drArea, tArea) / Math.min(drArea, tArea);
        const maxAreaRatio = asSpine || (drArea <= SLIDE_AREA * 0.16 && dr.h <= 150) ? 6.5 : 2.6;
        if (overlapMin >= 0.6 && areaRatio <= maxAreaRatio && tw <= dr.w * 1.4 && th <= dr.h * 1.4) {
          matched.push({ t, tIdx, tZ, asSpine });
        }
      }
      if (matched.length >= 1 && matched.length <= 2) {
        // Never fuse a background banner/panel if another unclaimed text sits inside it — otherwise elevating
        // dr's zOrder to matched's max zOrder steals the background out from under earlier sibling texts!
        // (Exempt tiny recovered scatter bubbles <=44px, which fuse directly with their own centered label.)
        const matchedIdxSet = new Set(matched.map((m) => m.tIdx));
        const hasOtherInteriorText =
          !(dr.isEllipse && dr.w <= 48 && dr.h <= 48) &&
          rawTexts.some(({ t: ot, idx: oIdx }) => {
            if (claimedTextIdx.has(oIdx) || matchedIdxSet.has(oIdx)) return false;
            const otZ = typeof ot.zOrder === "number" ? ot.zOrder : 2000 + oIdx;
            if (otZ < drZ - 1) return false;
            const otw = Math.max(12, Number(ot.w) || 24);
            const oth = Math.max(12, Number(ot.h) || 20);
            const oix = Math.max(0, Math.min(dr.x + dr.w, ot.x + otw) - Math.max(dr.x, ot.x));
            const oiy = Math.max(0, Math.min(dr.y + dr.h, ot.y + oth) - Math.max(dr.y, ot.y));
            return (oix * oiy) / Math.max(1, otw * oth) >= 0.3;
          });
        if (hasOtherInteriorText) continue;

        matched.sort((a, b) => (Math.abs(a.t.y - b.t.y) > 8 ? a.t.y - b.t.y : a.t.x - b.t.x));
        claimedDrawingIdx.add(dIdx);
        for (const m of matched) claimedTextIdx.add(m.tIdx);
        fusedChips.push({
          dr,
          dIdx,
          texts: matched.map((m) => m.t),
          isVerticalSpine: matched.some((m) => m.asSpine),
          zOrder: Math.max(drZ, ...matched.map((m) => m.tZ)),
        });
      }
    }

    // Build unified painter's z-order queue across drawings, fused chips, images, and remaining texts
    const renderQueue = [];
    for (const { dr, idx } of rawDrawings) {
      if (claimedDrawingIdx.has(idx)) continue;
      renderQueue.push({
        kind: "drawing",
        zOrder: typeof dr.zOrder === "number" ? dr.zOrder : idx,
        kindRank: 0,
        order: idx,
        data: dr,
      });
    }
    for (let ci = 0; ci < fusedChips.length; ci++) {
      const chip = fusedChips[ci];
      renderQueue.push({
        kind: "chip",
        zOrder: chip.zOrder,
        kindRank: 2,
        order: chip.dIdx,
        data: chip,
      });
    }
    for (const { im, idx } of rawImages) {
      renderQueue.push({
        kind: "image",
        zOrder: typeof im.zOrder === "number" ? im.zOrder : 1000 + idx,
        kindRank: 1,
        order: idx,
        data: im,
      });
    }
    for (const { t, idx } of rawTexts) {
      if (claimedTextIdx.has(idx)) continue;
      renderQueue.push({
        kind: "text",
        zOrder: typeof t.zOrder === "number" ? t.zOrder : 2000 + idx,
        kindRank: 3,
        order: idx,
        data: t,
      });
    }
    renderQueue.sort((a, b) => a.zOrder - b.zOrder || a.kindRank - b.kindRank || a.order - b.order);

    let chipCount = 0;
    for (const item of renderQueue) {
      if (item.kind === "drawing") {
        const dr = item.data;
        const w = Number(dr.w) || 0;
        const h = Number(dr.h) || 0;
        if (w < 1 && h < 1) continue;
        // Skip full-canvas solid background rect
        if (dr.x <= 2 && dr.y <= 2 && w >= 1270 && h >= 712 && dr.fill && (dr.fillOpacity ?? 1) >= 0.98 && !dr.stroke) {
          continue;
        }
        const x = clamp(dr.x, -40, 1280);
        const y = clamp(dr.y, -40, 720);
        const cw = Math.max(1, Math.min(1360, w));
        const ch = Math.max(1, Math.min(760, h));

        if (dr.isHollowFrame) {
          vecCount++;
          const borderRadius = dr.isRounded ? Math.min(16, Math.max(4, Math.round(Math.min(cw, ch) * 0.22))) : undefined;
          s.shapes.add({
            name: `decor:frame_${vecCount}`,
            geometry: dr.isRounded ? "roundRect" : "rect",
            borderRadius,
            left: x,
            top: y,
            width: cw,
            height: ch,
            fill: "none",
            line: {
              fill: dr.frameStroke || dr.stroke || "#CBD5E1",
              width: Math.max(1.0, Number(dr.frameStrokeW) || 1.5),
              style: dr.frameStyle === "dashed" ? "dashed" : "solid",
            },
          });
          continue;
        }

        if (dr.isStrokePath && dr.svgPath) {
          vecCount++;
          s.shapes.add({
            name: `decor:stroke_${vecCount}`,
            svgPath: dr.svgPath,
            viewBox: dr.viewBox || [dr.x, dr.y, w, h],
            left: dr.x,
            top: dr.y,
            width: w,
            height: h,
            fill: "none",
            line: { fill: dr.fill || dr.stroke || "#FF0036", width: Math.max(2, Number(dr.strokeW) || 5) },
          });
          continue;
        }

        const fillSpec = dr.fill
          ? (dr.fillOpacity ?? 1) < 0.99
            ? { color: dr.fill, opacity: dr.fillOpacity }
            : dr.fill
          : "none";
        const lineSpec =
          dr.stroke && (dr.strokeW || 0) > 0
            ? {
                fill: dr.stroke,
                width: Math.max(0.8, dr.strokeW),
                ...(dr.lineStyle === "dashed" ? { style: "dashed" } : {}),
              }
            : { fill: "none" };
        if (fillSpec === "none" && lineSpec.fill === "none") continue;

        vecCount++;
        const name = `decor:vec_${vecCount}`;
        if (dr.opCount > 48 && !dr.svgPath && cw >= 40 && ch >= 40 && Math.abs(cw / ch - 1) <= 0.25) {
          // High-segment PDF-flattened circular ring -> crisp native ellipse outline
          s.shapes.add({
            name,
            geometry: "ellipse",
            left: x,
            top: y,
            width: cw,
            height: ch,
            fill: "none",
            line: { fill: dr.fill || dr.stroke || "#CBD5E1", width: 1.5 },
          });
        } else if (dr.svgPath) {
          s.shapes.add({
            name,
            svgPath: dr.svgPath,
            viewBox: dr.viewBox || [dr.x, dr.y, w, h],
            left: dr.x,
            top: dr.y,
            width: w,
            height: h,
            fill: fillSpec,
            line: lineSpec,
          });
        } else {
          s.shapes.add({
            name,
            geometry: dr.isEllipse ? "ellipse" : dr.isCapsule ? "roundRect" : "rect",
            borderRadius: !dr.isEllipse && dr.isCapsule ? Math.round(Math.min(cw, ch) / 2) : undefined,
            left: x,
            top: y,
            width: cw,
            height: ch,
            fill: fillSpec,
            line: lineSpec,
          });
        }
        continue;
      }

      if (item.kind === "chip") {
        const { dr, dIdx, texts: chipTexts, isVerticalSpine } = item.data;
        let w = Math.max(20, Math.min(1280, Number(dr.w) || 24));
        let h = Math.max(16, Math.min(720, Number(dr.h) || 16));
        let left = clamp(dr.x, 0, Math.max(0, 1280 - w));
        let top = clamp(dr.y, 0, Math.max(0, 720 - h));
        const isTinyBubble = Boolean(dr.isEllipse && w <= 46 && h <= 46);
        const fillSpec = dr.isHollowFrame
          ? "none"
          : dr.fill
            ? (dr.fillOpacity ?? 1) < 0.99
              ? { color: dr.fill, opacity: dr.fillOpacity }
              : dr.fill
            : "none";
        const lineSpec = dr.isHollowFrame
          ? {
              fill: dr.frameStroke || dr.stroke || "#CBD5E1",
              width: Math.max(1.0, Number(dr.frameStrokeW) || 1.5),
              style: dr.frameStyle === "dashed" ? "dashed" : "solid",
            }
          : dr.stroke && (dr.strokeW || 0) > 0
            ? { fill: dr.stroke, width: Math.max(0.8, dr.strokeW) }
            : { fill: "none" };
        const joinedRaw = chipTexts
          .map((ct) => String(ct.text || "").trim())
          .join(isVerticalSpine ? " " : chipTexts.length === 2 && Math.abs(chipTexts[0].y - chipTexts[1].y) <= 8 ? " " : "\n");
        const domT = chipTexts.reduce((best, cur) => (String(cur.text || "").length > String(best.text || "").length ? cur : best), chipTexts[0]);
        const fontPt = Math.min(120, scaleFontPtForTargetLang(domT.fontPt, joinedRaw, isEn));
        const { fontFamily, bold, italic } = inferFontStyle(domT.font, { isEn, latinFont: effLatinFont, eaFont: effEaFont, spanBold: domT.bold, spanItalic: domT.italic });

        if (!isVerticalSpine && isEn && w <= 115 && (joinedRaw.match(/[\u4e00-\u9fff]/g) || []).length >= 2 && !(dr.svgPath && !dr.isCapsule)) {
          const rightClear = computeRightClearancePx(left, top, w, h, -1, dIdx);
          if (rightClear >= 32) {
            w = Math.min(1280 - left, w + Math.min(36, Math.round(w * 0.32), Math.round(rightClear - 12)));
          }
        }

        const inlineMaxPx = isVerticalSpine ? h : isTinyBubble ? Math.max(16, w * 0.72) : w;
        if (isTinyBubble) {
          // Preserve tiny scatter bubble center while ensuring inscribed box fits 9pt short labels without colliding adjacent bubbles
          const minDim = Math.max(w, h, 32);
          left = clamp(left - (minDim - w) / 2, 0, 1280 - minDim);
          top = clamp(top - (minDim - h) / 2, 0, 720 - minDim);
          w = minDim;
          h = minDim;
        }
        const effFontPt = isTinyBubble ? Math.min(fontPt, 9) : fontPt;
        const content = keepText
          ? isVerticalSpine
            ? joinedRaw.replace(/\r?\n/g, " ")
            : joinedRaw
          : toNeutralPlaceholderText(isVerticalSpine ? joinedRaw.replace(/\r?\n/g, "") : joinedRaw, {
              targetLang: normLang,
              maxWidthPx: isTinyBubble ? Math.max(16, w * 0.68) : inlineMaxPx,
              fontPt: effFontPt,
              clampToMaxWidth: isTinyBubble,
            });
        const tMidX = domT.x + (Number(domT.w) || 0) / 2;
        const drMidX = dr.x + w / 2;
        const alignment = isVerticalSpine || Math.abs(tMidX - drMidX) <= w * 0.22 ? "center" : "left";

        textCount++;
        let slotName;
        if (isVerticalSpine) {
          spineCount++;
          hasAnyVerticalSpineSlot = true;
          slotName = `slot:spine_${spineCount}`;
        } else {
          chipCount++;
          slotName = `slot:chip_${chipCount}`;
        }
        const chipCfg = {
          name: slotName,
          left,
          top,
          width: w,
          height: h,
          fill: fillSpec,
          line: lineSpec,
          insets: isVerticalSpine
            ? { left: 4, right: 4, top: 4, bottom: 4 }
            : isTinyBubble
              ? { left: 0, right: 0, top: 0, bottom: 0 }
              : { left: 3, right: 3, top: 1, bottom: 1 },
          text: content,
          textStyle: {
            fontFamily,
            fontSize: effFontPt,
            bold,
            italic,
            color: domT.color || "#FFFFFF",
            alignment,
            verticalAlignment: "middle",
            lineSpacing: 1.12,
          },
        };
        if (!dr.isHollowFrame && dr.svgPath && !dr.isCapsule && dr.opCount >= 2 && dr.opCount <= 48) {
          chipCfg.svgPath = dr.svgPath;
          chipCfg.viewBox = dr.viewBox || [dr.x, dr.y, w, h];
        } else {
          chipCfg.geometry = dr.isEllipse ? "ellipse" : dr.isCapsule || dr.isRounded ? "roundRect" : "rect";
          if (!dr.isEllipse && dr.isCapsule) {
            chipCfg.borderRadius = Math.round(Math.min(w, h) / 2);
          } else if (dr.isHollowFrame && dr.isRounded) {
            chipCfg.borderRadius = Math.max(6, Math.min(18, Math.round(Math.min(w, h) * 0.16)));
          }
        }
        s.shapes.add(chipCfg);
        continue;
      }

      if (item.kind === "image") {
        const im = item.data;
        const rawX = Number(im.x) || 0;
        const rawY = Number(im.y) || 0;
        const rawW = Number(im.w) || 0;
        const rawH = Number(im.h) || 0;
        if (rawW < 12 || rawH < 12) continue;

        // Keep exact unclamped clipViewBox when organic vector clip exists (prevents custGeom distortion on edge-bleeding masks!)
        const left = im.clipViewBox ? im.clipViewBox[0] : clamp(rawX, 0, 1276);
        const top = im.clipViewBox ? im.clipViewBox[1] : clamp(rawY, 0, 716);
        const right = im.clipViewBox ? im.clipViewBox[0] + im.clipViewBox[2] : clamp(rawX + rawW, left + 12, 1280);
        const bottom = im.clipViewBox ? im.clipViewBox[1] + im.clipViewBox[3] : clamp(rawY + rawH, top + 12, 720);
        const width = Math.max(12, right - left);
        const height = Math.max(12, bottom - top);

        imgCount++;
        const phPath = path.join(phDir, `m${String(pIdx + 1).padStart(2, "0")}_img_${String(imgCount).padStart(2, "0")}.png`);
        await makeNeutralPlaceholderPng(
          phPath,
          width,
          height,
          im.topRgb || [136, 144, 154],
          im.botRgb || [74, 80, 90],
          { masked: Boolean(im.clipSvgPath && im.clipViewBox) }
        );

        const imgCfg = {
          name: `slot:img_${imgCount}`,
          path: phPath,
          left,
          top,
          width,
          height,
          fit: "cover",
        };
        if (im.clipSvgPath && im.clipViewBox) {
          imgCfg.svgPath = im.clipSvgPath;
          imgCfg.viewBox = im.clipViewBox;
        }
        s.images.add(imgCfg);
        continue;
      }

      if (item.kind === "text") {
        const t = item.data;
        const rawTxt = String(t.text || "").trim();
        if (!rawTxt) continue;
        const rawFontPt = Math.max(9, Math.min(560, Number(t.fontPt) || 16));
        const isSpineSlot = isReadableVerticalSpineText(t, item.order);
        const dx = Number(t.dir?.[0] ?? 1);
        const dy = Number(t.dir?.[1] ?? 0);
        const rotDeg = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
        const isRotated = Math.abs(rotDeg) >= 30;
        const isBackgroundWatermark = !isSpineSlot && (isRotated || rawFontPt >= 140);
        const fontPt = isBackgroundWatermark ? rawFontPt : scaleFontPtForTargetLang(rawFontPt, rawTxt, isEn);
        const { fontFamily, bold, italic } = inferFontStyle(t.font, { isEn, latinFont: effLatinFont, eaFont: effEaFont, spanBold: t.bold, spanItalic: t.italic });
        const textColor =
          t.alpha !== undefined && Number(t.alpha) < 0.99
            ? { color: t.color || "#111827", opacity: Math.max(0.05, Number(t.alpha)) }
            : t.color || "#111827";

        let left = Number(t.x) || 0;
        let top = Number(t.y) || 0;
        let width = Math.max(24, Number(t.w) || fontPt * 2);
        let height = Math.max(20, Number(t.h) || fontPt * 1.45);

        if (isSpineSlot) {
          width = Math.max(28, Math.round((Number(t.w) || fontPt * 1.5) + 8));
          height = Math.max(72, Math.round((Number(t.h) || fontPt * 4) + 16));
          left = clamp(left - 4, 0, Math.max(0, 1280 - width));
          top = clamp(top - 8, 0, Math.max(0, 720 - height));
        } else if (isRotated && Math.abs(Math.abs(rotDeg) - 90) <= 15) {
          const cx = left + width / 2;
          const cy = top + height / 2;
          const unrotW = Math.max(40, height + 16);
          const unrotH = Math.max(30, width);
          left = cx - unrotW / 2;
          top = cy - unrotH / 2;
          width = unrotW;
          height = unrotH;
        } else {
          // Guard against inflated PDF ascent/descent bboxes on single-line horizontal spans
          if (!rawTxt.includes("\n") && height > fontPt * 1.85) {
            height = Math.round(fontPt * 1.48);
          }
          const padW = Math.min(28, Math.max(8, Math.round(fontPt * 0.4)));
          const baseRightClear = computeRightClearancePx(left, top, width, height, item.order, -1);
          const safePadW = Math.min(padW, baseRightClear);
          width = Math.min(1280, Math.min(1280 - Math.max(0, left), width + safePadW));
          // Also clamp PDF trailing-glyph bbox overshoot against an adjacent same-row fused chip
          let clampedAgainstChip = false;
          for (const fc of fusedChips) {
            const fdr = fc.dr;
            if (fdr.x > left + 40 && fdr.x < left + width) {
              const yOv = Math.min(top + height, fdr.y + fdr.h) - Math.max(top, fdr.y);
              if (yOv > Math.min(height, fdr.h) * 0.45) {
                width = Math.max(24, Math.floor(fdr.x - left - 4));
                clampedAgainstChip = true;
              }
            }
          }
          height = Math.min(720, Math.max(height, Math.round(fontPt * 1.38)));
          left = clamp(left, 0, Math.max(0, 1280 - width));
          top = clamp(top, 0, Math.max(0, 720 - height));
          if (isEn && !isBackgroundWatermark && (rawTxt.match(/[\u4e00-\u9fff]/g) || []).length >= 2 && width <= 220) {
            const rightClear = computeRightClearancePx(left, top, width, height, item.order, -1);
            if (rightClear >= 18) {
              width = Math.min(1280 - left, width + Math.min(Math.round(width * 0.45), Math.round(rightClear)));
            }
          }
          t._clampedAgainstChip = clampedAgainstChip;
        }

        const cleanedRaw = isSpineSlot ? rawTxt.replace(/\r?\n/g, "") : rawTxt;
        const content = keepText
          ? isSpineSlot
            ? rawTxt.replace(/\r?\n/g, " ")
            : rawTxt
          : toNeutralPlaceholderText(cleanedRaw, {
              targetLang: isBackgroundWatermark ? "" : normLang,
              maxWidthPx: isSpineSlot ? height : t._clampedAgainstChip ? Math.max(24, width - 16) : width,
              fontPt,
              clampToMaxWidth: Boolean(t._clampedAgainstChip),
            });

        textCount++;
        let name;
        if (isSpineSlot) {
          spineCount++;
          hasAnyVerticalSpineSlot = true;
          name = `slot:spine_${spineCount}`;
        } else {
          name = isBackgroundWatermark ? `decor:text_${textCount}` : `slot:text_${textCount}`;
        }
        s.shapes.add({
          name,
          geometry: "textbox",
          left,
          top,
          width,
          height,
          rotation: isSpineSlot ? 0 : isRotated ? rotDeg : 0,
          insets: isSpineSlot ? { left: 4, right: 4, top: 4, bottom: 4 } : undefined,
          text: content,
          textStyle: {
            fontFamily,
            fontSize: fontPt,
            bold,
            italic,
            color: textColor,
            alignment: isSpineSlot ? "center" : undefined,
            verticalAlignment: "middle",
            lineSpacing: isEn && !isBackgroundWatermark ? 1.18 : 1.15,
          },
        });
      }
    }

    totalImageSlots += imgCount;
    totalTextSlots += textCount;
    pageSummary.push({
      masterSlide: pIdx + 1,
      pdfPage: pg.page,
      pdfKind: pg.pdfKind || "vector",
      needsVisualRebuild: false,
      expectedImageCount: pg.expectedImageCount ?? imgCount,
      emittedImageSlots: imgCount,
      emittedTextSlots: textCount,
      emittedSpineSlots: spineCount,
      emittedVectors: vecCount,
    });
  }

  const absOut = path.resolve(outPptxPath);
  await fs.mkdir(path.dirname(absOut), { recursive: true });

  let outBuf = deck.toPptxBuffer();
  if (hasAnyVerticalSpineSlot || langCode) {
    const zipMap = readZipBuffer(outBuf);
    if (langCode) {
      for (const [partName, buf] of zipMap.entries()) {
        if (!/^ppt\/theme\/theme\d+\.xml$/.test(partName)) continue;
        let themeXml = buf.toString("utf8");
        themeXml = themeXml.replace(
          /<a:(majorFont|minorFont)>([\s\S]*?)<\/a:\1>/g,
          (_m, tag, inner) => {
            let nextInner = inner.replace(
              /<a:latin\b([^>]*)\btypeface="[^"]*"([^>]*)\/>/,
              `<a:latin$1typeface="${escapeXmlAttr(effLatinFont)}"$2/>`
            );
            nextInner = nextInner.replace(
              /<a:ea\b([^>]*)\btypeface="[^"]*"([^>]*)\/>/,
              `<a:ea$1typeface="${escapeXmlAttr(effEaFont)}"$2/>`
            );
            return `<a:${tag}>${nextInner}</a:${tag}>`;
          }
        );
        zipMap.set(partName, Buffer.from(themeXml, "utf8"));
      }
    }
    for (const [partName, buf] of zipMap.entries()) {
      if (!/^ppt\/slides\/slide\d+\.xml$/.test(partName)) continue;
      let slideXml = buf.toString("utf8");
      if (hasAnyVerticalSpineSlot && slideXml.includes('name="slot:spine_')) {
        slideXml = slideXml.replace(/<p:sp\b[\s\S]*?<\/p:sp>/g, (spBlock) => {
          if (!/<p:cNvPr\b[^>]*\bname="slot:spine_[^"]*"/.test(spBlock)) return spBlock;
          return spBlock.replace(/<a:bodyPr\b([^>]*?)(\/?)>/, (_b, attrs, selfClose) => {
            if (/\bvert="[^"]*"/.test(attrs)) {
              return `<a:bodyPr${attrs.replace(/\bvert="[^"]*"/, 'vert="vert270"')}${selfClose}>`;
            }
            return `<a:bodyPr vert="vert270"${attrs}${selfClose}>`;
          });
        });
      }
      if (langCode) {
        slideXml = slideXml.replace(
          /<a:(?:rPr|defRPr|endParaRPr)\b[\s\S]*?<\/a:(?:rPr|defRPr|endParaRPr)>|<a:(?:rPr|defRPr|endParaRPr)\b[^>]*\/>/g,
          (rTag) =>
            patchRPrDualScriptFonts(rTag, {
              latinFont: effLatinFont,
              eaFont: effEaFont,
              lang: langCode,
            })
        );
      }
      zipMap.set(partName, Buffer.from(slideXml, "utf8"));
    }
    const ordered = [];
    if (zipMap.has("[Content_Types].xml")) {
      ordered.push({ name: "[Content_Types].xml", data: zipMap.get("[Content_Types].xml") });
    }
    for (const [name, data] of zipMap.entries()) {
      if (name !== "[Content_Types].xml") ordered.push({ name, data });
    }
    outBuf = buildZipBuffer(ordered);
  }

  await fs.writeFile(absOut, outBuf);
  return {
    outPptxPath: absOut,
    placeholdersDir: phDir,
    slideCount: pages.length,
    totalImageSlots,
    totalTextSlots,
    targetLang: langCode || undefined,
    pageSummary,
  };
}
