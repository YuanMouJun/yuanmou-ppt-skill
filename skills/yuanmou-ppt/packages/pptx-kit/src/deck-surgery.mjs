// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).

import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { emuToPx, pxToEmu } from "./units.mjs";
import { computeImagePlacementAndCrop, resolveImageSource } from "./media.mjs";
import { ShapeElement, ConnectorElement, ImageElement } from "./slide.mjs";
import { TableElement } from "./tables.mjs";
import { ChartElement } from "./charts.mjs";
import { normalizeParagraphs } from "./richtext.mjs";
import { composeIntoSlide } from "./compose.mjs";
import { buildNotesSlideXml } from "./package-builder.mjs";
import {
  buildZipBuffer,
  escapeXmlAttr,
  escapeXmlText,
  readZipBuffer,
} from "./xml.mjs";

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_PR = "http://schemas.openxmlformats.org/package/2006/relationships";
const NS_C = "http://schemas.openxmlformats.org/drawingml/2006/chart";

export const PLACEHOLDER_TEXT_PATTERNS = [
  /^slide number$/i,
  /^date$/i,
  /^footer$/i,
  /^click to add (title|subtitle|text|content)$/i,
  /^(title|subtitle|name|text|body) goes here$/i,
  /^lorem ipsum\b/i,
  /\btemplate instruction\b/i,
  /^单击此处添加(标题|副标题|文本|正文)$/,
  /^点击(此处)?(添加|输入)(标题|副标题|文本|正文|内容)$/,
  /^在此(处)?输入(标题|副标题|文本|正文|文字)$/,
  /^请输入(标题|副标题|文本|正文|内容)$/,
  /fill in the text of the document/i,
  /enter the relevant content you need here/i,
  /✘✘✘/,
];

export function isPlaceholderText(text) {
  if (!text || typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  return PLACEHOLDER_TEXT_PATTERNS.some((re) => re.test(trimmed));
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function getAttr(tagXml, attrName) {
  const m = tagXml.match(new RegExp(`\\b${attrName}="([^"]*)"`));
  return m ? decodeXmlEntities(m[1]) : undefined;
}

/**
 * Finds balanced top-level blocks matching `<tagName ...>...</tagName>` inside `xml`
 * (handles nested groups `<p:grpSp>` accurately without regex greediness bugs!).
 */
function findTopLevelTagBlocks(xml, tagNames) {
  const results = [];
  const tagPattern = new RegExp(
    `<(?:(${tagNames.map((t) => t.replace(":", "\\:")).join("|")}))\\b[^>]*>`,
    "g"
  );

  let match;
  while ((match = tagPattern.exec(xml)) !== null) {
    const tagName = match[1];
    const startIdx = match.index;
    const openToken = match[0];
    if (openToken.endsWith("/>")) {
      results.push({ tagName, start: startIdx, end: startIdx + openToken.length, xml: openToken });
      continue;
    }

    const stepRe = new RegExp(`<(\\/)?${tagName.replace(":", "\\:")}\\b[^>]*>`, "g");
    stepRe.lastIndex = startIdx + openToken.length;
    let depth = 1;
    let stepMatch;
    while ((stepMatch = stepRe.exec(xml)) !== null) {
      const tok = stepMatch[0];
      if (stepMatch[1] === "/") {
        depth--;
        if (depth === 0) {
          const endIdx = stepMatch.index + tok.length;
          results.push({ tagName, start: startIdx, end: endIdx, xml: xml.slice(startIdx, endIdx) });
          tagPattern.lastIndex = endIdx;
          break;
        }
      } else if (!tok.endsWith("/>")) {
        depth++;
      }
    }
  }
  return results;
}

function extractInnerSpTreeContent(containerXml, openTagPrefix) {
  const openMatch = containerXml.match(new RegExp(`^<${openTagPrefix}\\b[^>]*>`));
  const closeSuffix = `</${openTagPrefix}>`;
  if (!openMatch || !containerXml.endsWith(closeSuffix)) return { header: "", body: containerXml, footer: "" };
  const inner = containerXml.slice(openMatch[0].length, containerXml.length - closeSuffix.length);
  // Skip nvGrpSpPr & grpSpPr at start of spTree / grpSp
  const grpPrEnd = inner.indexOf("</p:grpSpPr>");
  if (grpPrEnd >= 0) {
    const splitPos = grpPrEnd + "</p:grpSpPr>".length;
    return {
      header: openMatch[0] + inner.slice(0, splitPos),
      body: inner.slice(splitPos),
      footer: closeSuffix,
    };
  }
  return { header: openMatch[0], body: inner, footer: closeSuffix };
}

export const TPL_FINGERPRINTS_PART = "ppt/yuanmou_tpl_fingerprints.xml";

export function isExternalTemplateZip(zipMap) {
  if (!zipMap || typeof zipMap.get !== "function") return false;
  const appXml = zipMap.get("docProps/app.xml")?.toString("utf8") || "";
  if (/@yuanmou\/pptx-kit/i.test(appXml)) return false;
  const coreXml = zipMap.get("docProps/core.xml")?.toString("utf8") || "";
  if (/@yuanmou\/pptx-kit/i.test(coreXml)) return false;
  const themeXml = zipMap.get("ppt/theme/theme1.xml")?.toString("utf8") || "";
  if (/name="Yuanmou Clean Theme"/i.test(themeXml)) return false;
  return true;
}

function summarizeGeometryTree(treeBodyXml, depth = 0) {
  const blocks = findTopLevelTagBlocks(treeBodyXml, ["p:sp", "p:pic", "p:graphicFrame", "p:cxnSp", "p:grpSp"]);
  const sigs = [];
  const roundPt = (emuStr) => Math.round((Number.parseInt(emuStr || "0", 10) || 0) / 12700);
  for (const blk of blocks) {
    const xfrmMatch = blk.xml.match(/<(?:a|p):xfrm\b([^>]*)>([\s\S]*?)<\/(?:a|p):xfrm>/);
    let xfrmSig = null;
    if (xfrmMatch) {
      const xfrmAttrs = xfrmMatch[1] || "";
      const xfrmInner = xfrmMatch[2] || "";
      const offTag = xfrmInner.match(/<a:off\b[^>]*\/?>/)?.[0] || "";
      const extTag = xfrmInner.match(/<a:ext\b[^>]*\/?>/)?.[0] || "";
      xfrmSig = [
        roundPt(getAttr(offTag, "x")),
        roundPt(getAttr(offTag, "y")),
        roundPt(getAttr(extTag, "cx")),
        roundPt(getAttr(extTag, "cy")),
        Math.round((Number.parseInt(getAttr(xfrmAttrs, "rot") || "0", 10) || 0) / 60000),
        getAttr(xfrmAttrs, "flipH") === "1" ? 1 : 0,
        getAttr(xfrmAttrs, "flipV") === "1" ? 1 : 0,
      ];
    }
    const prstTag = blk.xml.match(/<a:prstGeom\b[^>]*>/)?.[0] || "";
    const prst = prstTag ? getAttr(prstTag, "prst") || "" : /<a:custGeom\b/.test(blk.xml) ? "cust" : "";
    const spPr = blk.xml.match(/<p:spPr\b[^>]*>([\s\S]*?)<\/p:spPr>/)?.[1] || "";
    const hasFill = /<a:(?:solidFill|gradFill|blipFill|pattFill)\b/.test(spPr) ? 1 : 0;
    const hasTx = /<p:txBody\b/.test(blk.xml) ? 1 : 0;
    if (blk.tagName === "p:grpSp" && depth < 3) {
      const inner = extractInnerSpTreeContent(blk.xml, "p:grpSp").body;
      sigs.push([blk.tagName, xfrmSig, summarizeGeometryTree(inner, depth + 1)]);
    } else {
      sigs.push([blk.tagName, xfrmSig, prst, hasFill, hasTx]);
    }
  }
  return sigs;
}

/**
 * Cryptographic read-only geometry fingerprint for a slide (`computeSlideGeometryFingerprint`).
 * Captures structural tags, rounded coordinates/rotations, geometry presets, fill flags, and txBody presence,
 * intentionally excluding `<a:t>` text content and shape id/name so pure in-place `.text.set()` preserves
 * the fingerprint while any shape addition/move/resize/deletion immediately invalidates it.
 */
export function computeSlideGeometryFingerprint(slideXml) {
  const spTrees = findTopLevelTagBlocks(String(slideXml || ""), ["p:spTree"]);
  if (spTrees.length === 0) return "";
  const { body } = extractInnerSpTreeContent(spTrees[0].xml, "p:spTree");
  const sig = summarizeGeometryTree(body, 0);
  return createHash("sha256").update(JSON.stringify(sig)).digest("hex").slice(0, 24);
}

function slideHasEditableTextChars(slideXml) {
  const plain = extractPlainTextFromXml(String(slideXml || "")).replace(/\s+/g, "");
  return plain.length >= 7;
}

export function parseTplFingerprintsXml(xmlStr) {
  const map = new Map();
  if (!xmlStr) return map;
  for (const m of String(xmlStr).matchAll(/<slide\b([^>]*)\/>/g)) {
    const attrs = m[1] || "";
    const no = Number.parseInt(getAttr(`<s${attrs}>`, "no") || "0", 10);
    const fp = getAttr(`<s${attrs}>`, "fp") || "";
    const hadEditableText = getAttr(`<s${attrs}>`, "hadEditableText") === "1";
    const from = getAttr(`<s${attrs}>`, "from") || "";
    const srcSlide = Number.parseInt(getAttr(`<s${attrs}>`, "srcSlide") || "0", 10) || 0;
    if (no >= 1 && /^[0-9a-f]{16,64}$/i.test(fp)) {
      map.set(no, { slide: no, fp, hadEditableText, from, srcSlide });
    }
  }
  return map;
}

export function serializeTplFingerprintsXml(entries) {
  const rows = entries
    .filter((e) => e && e.slide >= 1 && e.fp)
    .sort((a, b) => a.slide - b.slide)
    .map(
      (e) =>
        `<slide no="${e.slide}" fp="${escapeXmlAttr(e.fp)}" hadEditableText="${e.hadEditableText ? "1" : "0"}"${
          e.from ? ` from="${escapeXmlAttr(e.from)}"` : ""
        }${e.srcSlide ? ` srcSlide="${e.srcSlide}"` : ""}/>`
    )
    .join("");
  return `${XML_HEADER}<ymTplFingerprints version="1">${rows}</ymTplFingerprints>`;
}

function parseXfrmEmu(blockXml) {
  const xfrmMatch = blockXml.match(/<(?:a|p):xfrm\b[^>]*>([\s\S]*?)<\/(?:a|p):xfrm>/);
  if (!xfrmMatch) return null;
  const inner = xfrmMatch[1];
  const offM = inner.match(/<a:off\b[^>]*\bx="(-?\d+)"[^>]*\by="(-?\d+)"/);
  const extM = inner.match(/<a:ext\b[^>]*\bcx="(-?\d+)"[^>]*\bcy="(-?\d+)"/);
  if (!offM || !extM) return null;
  return {
    x: Number.parseInt(offM[1], 10),
    y: Number.parseInt(offM[2], 10),
    cx: Number.parseInt(extM[1], 10),
    cy: Number.parseInt(extM[2], 10),
  };
}

function parseGroupTransform(grpPrXml) {
  const xfrmMatch = grpPrXml.match(/<a:xfrm\b[^>]*>([\s\S]*?)<\/a:xfrm>/);
  if (!xfrmMatch) return null;
  const s = xfrmMatch[1];
  const off = s.match(/<a:off\b[^>]*\bx="(-?\d+)"[^>]*\by="(-?\d+)"/);
  const ext = s.match(/<a:ext\b[^>]*\bcx="(-?\d+)"[^>]*\bcy="(-?\d+)"/);
  const chOff = s.match(/<a:chOff\b[^>]*\bx="(-?\d+)"[^>]*\by="(-?\d+)"/);
  const chExt = s.match(/<a:chExt\b[^>]*\bcx="(-?\d+)"[^>]*\bcy="(-?\d+)"/);
  if (!off || !ext || !chOff || !chExt) return null;
  return {
    offX: Number.parseInt(off[1], 10),
    offY: Number.parseInt(off[2], 10),
    extCx: Number.parseInt(ext[1], 10),
    extCy: Number.parseInt(ext[2], 10),
    chOffX: Number.parseInt(chOff[1], 10),
    chOffY: Number.parseInt(chOff[2], 10),
    chExtCx: Math.max(1, Number.parseInt(chExt[1], 10)),
    chExtCy: Math.max(1, Number.parseInt(chExt[2], 10)),
  };
}

function applyParentMatrix(emuBox, transformStack) {
  if (!emuBox) return null;
  let { x, y, cx, cy } = emuBox;
  for (let i = transformStack.length - 1; i >= 0; i--) {
    const g = transformStack[i];
    if (!g) continue;
    const scaleX = g.extCx / g.chExtCx;
    const scaleY = g.extCy / g.chExtCy;
    x = g.offX + (x - g.chOffX) * scaleX;
    y = g.offY + (y - g.chOffY) * scaleY;
    cx = cx * scaleX;
    cy = cy * scaleY;
  }
  return {
    left: emuToPx(x),
    top: emuToPx(y),
    width: emuToPx(cx),
    height: emuToPx(cy),
  };
}

function extractPlainTextFromXml(blockXml) {
  const paras = [...blockXml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)];
  if (paras.length === 0) return "";
  return paras
    .map((pm) =>
      [...pm[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
        .map((tm) => decodeXmlEntities(tm[1]))
        .join("")
    )
    .join("\n");
}

function inferRunLangFromText(str) {
  const s = String(str || "");
  if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(s)) return "zh-CN";
  if (/[A-Za-z]/.test(s)) return "en-US";
  return null;
}

function patchRPrLangAttr(rPrXml, langCode) {
  if (!langCode || !rPrXml) return rPrXml;
  if (/\blang="[^"]*"/.test(rPrXml)) {
    return rPrXml.replace(/\blang="[^"]*"/, `lang="${escapeXmlAttr(langCode)}"`);
  }
  return rPrXml.replace(/^<a:(rPr|endParaRPr|defRPr)\b/, `<a:$1 lang="${escapeXmlAttr(langCode)}"`);
}

/**
 * Injects or updates `<a:latin typeface="..."/>` and `<a:ea typeface="..."/>` inside
 * `<a:rPr>`, `<a:defRPr>`, or `<a:endParaRPr>` while respecting strict ECMA-376 child sequence
 * (after ln/fill/effect/highlight/underline, before cs/sym/hlinkClick/hlinkMouseOver/rtl/extLst).
 */
export function patchRPrDualScriptFonts(rPrXml, { latinFont, eaFont, lang, scaleFactor, minPt = 12, maxPt = 96, isMicro = false } = {}) {
  if (!rPrXml) return rPrXml;
  let updated = rPrXml;
  if (lang) {
    updated = patchRPrLangAttr(updated, lang);
  }
  if (typeof scaleFactor === "number" && Number.isFinite(scaleFactor) && scaleFactor !== 1) {
    updated = updated.replace(/\bsz="(\d+)"/, (_m, rawSz) => {
      const origPt = Number.parseInt(rawSz, 10) / 100;
      if (origPt <= 0) return _m;
      let nextPt = origPt;
      if (scaleFactor < 1) {
        if (origPt <= 10.5) {
          nextPt = origPt;
        } else if (isMicro && origPt <= 14) {
          nextPt = Math.max(origPt >= 12 ? 12 : 10, Math.round(origPt * Math.max(scaleFactor, 0.9) * 2) / 2);
        } else {
          nextPt = Math.max(minPt, Math.round(origPt * scaleFactor * 2) / 2);
        }
      } else {
        nextPt = Math.min(maxPt, Math.round(origPt * scaleFactor * 2) / 2);
      }
      return `sz="${Math.round(nextPt * 100)}"`;
    });
  }
  if (!latinFont && !eaFont) return updated;

  const fontNodes =
    (latinFont ? `<a:latin typeface="${escapeXmlAttr(latinFont)}"/>` : "") +
    (eaFont ? `<a:ea typeface="${escapeXmlAttr(eaFont)}"/>` : "");

  const selfClosingMatch = updated.match(/^<a:(rPr|defRPr|endParaRPr)\b([^>]*)\/>$/);
  if (selfClosingMatch) {
    return `<a:${selfClosingMatch[1]}${selfClosingMatch[2]}>${fontNodes}</a:${selfClosingMatch[1]}>`;
  }

  const openCloseMatch = updated.match(/^<a:(rPr|defRPr|endParaRPr)\b([^>]*)>([\s\S]*?)<\/a:\1>$/);
  if (!openCloseMatch) return updated;
  const tag = openCloseMatch[1];
  const attrs = openCloseMatch[2];
  let inner = openCloseMatch[3];
  if (latinFont) inner = inner.replace(/<a:latin\b[^>]*\/>|<a:latin\b[^>]*>[\s\S]*?<\/a:latin>/g, "");
  if (eaFont) inner = inner.replace(/<a:ea\b[^>]*\/>|<a:ea\b[^>]*>[\s\S]*?<\/a:ea>/g, "");

  const tailMatch = inner.match(/<a:(?:cs|sym|hlinkClick|hlinkMouseOver|rtl|extLst)\b/);
  if (tailMatch && tailMatch.index !== undefined) {
    inner = inner.slice(0, tailMatch.index) + fontNodes + inner.slice(tailMatch.index);
  } else {
    inner = inner + fontNodes;
  }
  return `<a:${tag}${attrs}>${inner}</a:${tag}>`;
}

/**
 * Replaces `searchStr` -> `newStr` inside `<p:txBody>` / `<a:txBody>` even when PowerPoint
 * split a Chinese phrase across multiple `<a:r>` runs inside the same `<a:p>`!
 */
function replaceTextInXmlPreservingStyle(xml, searchStr, newStr) {
  if (!searchStr) return xml;
  return xml.replace(/<a:p\b([^>]*)>([\s\S]*?)<\/a:p>/g, (fullPara, pAttrs, pInner) => {
    const runTexts = [...pInner.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) =>
      decodeXmlEntities(m[1])
    );
    const joined = runTexts.join("");
    if (!joined.includes(searchStr)) return fullPara;

    // Fast path: `searchStr` exists intact inside individual `<a:t>` run(s)
    const escapedSearch = escapeXmlText(searchStr);
    if (pInner.includes(`<a:t>${escapedSearch}`) || runTexts.some((t) => t.includes(searchStr))) {
      const updatedInner = pInner.replace(/<a:r\b([^>]*)>([\s\S]*?)<\/a:r>/g, (fullRun, rAttrs, rInner) => {
        let changed = false;
        let finalDec = "";
        const nextRInner = rInner.replace(/<a:t>([\s\S]*?)<\/a:t>/g, (_m, rawT) => {
          const dec = decodeXmlEntities(rawT);
          if (!dec.includes(searchStr)) return _m;
          changed = true;
          finalDec = dec.split(searchStr).join(newStr);
          return `<a:t>${escapeXmlText(finalDec)}</a:t>`;
        });
        if (!changed) return fullRun;
        const nextLang = inferRunLangFromText(finalDec);
        if (!nextLang) return `<a:r${rAttrs}>${nextRInner}</a:r>`;
        const langPatched = nextRInner.replace(
          /<a:rPr\b[\s\S]*?<\/a:rPr>|<a:rPr\b[^>]*\/>/,
          (rPrTag) => patchRPrLangAttr(rPrTag, nextLang)
        );
        return `<a:r${rAttrs}>${langPatched}</a:r>`;
      });
      return `<a:p${pAttrs}>${updatedInner}</a:p>`;
    }

    // Cross-run split word path: preserve `<a:pPr>` and first `<a:rPr>`!
    const pPrMatch = pInner.match(/<a:pPr\b[\s\S]*?<\/a:pPr>|<a:pPr\b[^>]*\/>/);
    const firstRPrMatch = pInner.match(/<a:rPr\b[\s\S]*?<\/a:rPr>|<a:rPr\b[^>]*\/>/);
    const endParaMatch = pInner.match(/<a:endParaRPr\b[\s\S]*?<\/a:endParaRPr>|<a:endParaRPr\b[^>]*\/>/);
    const pPr = pPrMatch ? pPrMatch[0] : "";
    const replacedText = joined.split(searchStr).join(newStr);
    const inferredLang = inferRunLangFromText(replacedText) || "zh-CN";
    const baseRPr = firstRPrMatch ? firstRPrMatch[0] : `<a:rPr lang="${inferredLang}" dirty="0"/>`;
    const rPr = patchRPrLangAttr(baseRPr, inferRunLangFromText(replacedText));
    const endPara = endParaMatch ? endParaMatch[0] : "";
    return `<a:p${pAttrs}>${pPr}<a:r>${rPr}<a:t>${escapeXmlText(replacedText)}</a:t></a:r>${endPara}</a:p>`;
  });
}

/**
 * Full text rewrite on an imported `<p:sp>` while preserving its original `<a:bodyPr>`,
 * `<a:lstStyle>`, `<a:pPr>` (alignment, spacing, bullets), and first `<a:rPr>` (font, size, color, bold)!
 */
function rewriteFullShapeTextPreservingTemplateStyle(shapeXml, newText) {
  const lines = String(newText ?? "").split(/\r?\n/);
  const overallLang = inferRunLangFromText(newText) || "zh-CN";
  const txMatch = shapeXml.match(/<(p|a):txBody\b[^>]*>([\s\S]*?)<\/\1:txBody>/);
  if (!txMatch) {
    // Shape had no txBody yet -> append a clean `<p:txBody>` before `</p:sp>`
    const paras = lines
      .map(
        (ln) =>
          `<a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="${inferRunLangFromText(ln) || overallLang}" sz="1800"/><a:t>${escapeXmlText(ln)}</a:t></a:r></a:p>`
      )
      .join("");
    return shapeXml.replace(/<\/p:sp>$/, `<p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/>${paras}</p:txBody></p:sp>`);
  }

  const nsPrefix = txMatch[1];
  const txInner = txMatch[2];
  const bodyPr = txInner.match(/<a:bodyPr\b[\s\S]*?<\/a:bodyPr>|<a:bodyPr\b[^>]*\/>/)?.[0] || "<a:bodyPr/>";
  const lstStyle = txInner.match(/<a:lstStyle\b[\s\S]*?<\/a:lstStyle>|<a:lstStyle\b[^>]*\/>/)?.[0] || "<a:lstStyle/>";

  // Extract per-paragraph style templates so multi-paragraph shapes (e.g. Title + Body) keep each paragraph's own pPr & rPr!
  const paraMatches = [...txInner.matchAll(/<a:p\b([^>]*)>([\s\S]*?)<\/a:p>/g)];
  const paraTemplates =
    paraMatches.length > 0
      ? paraMatches.map((pm) => {
          const pAttrs = pm[1] || "";
          const pInner = pm[2] || "";
          const pPr = pInner.match(/<a:pPr\b[\s\S]*?<\/a:pPr>|<a:pPr\b[^>]*\/>/)?.[0] || "";
          const rPr =
            pInner.match(/<a:rPr\b[\s\S]*?<\/a:rPr>|<a:rPr\b[^>]*\/>/)?.[0] ||
            pInner
              .match(/<a:endParaRPr\b[\s\S]*?<\/a:endParaRPr>|<a:endParaRPr\b[^>]*\/>/)?.[0]
              ?.replace(/endParaRPr/g, "rPr") ||
            `<a:rPr lang="${overallLang}" dirty="0"/>`;
          return { pAttrs, pPr, rPr };
        })
      : [{ pAttrs: "", pPr: "", rPr: `<a:rPr lang="${overallLang}" dirty="0"/>` }];

  const newParasXml = lines
    .map((ln, idx) => {
      const tpl = paraTemplates[Math.min(idx, paraTemplates.length - 1)];
      const lineLang = inferRunLangFromText(ln) || inferRunLangFromText(newText);
      const patchedRPr = lineLang ? patchRPrLangAttr(tpl.rPr, lineLang) : tpl.rPr;
      return `<a:p${tpl.pAttrs}>${tpl.pPr}<a:r>${patchedRPr}<a:t>${escapeXmlText(ln)}</a:t></a:r></a:p>`;
    })
    .join("");

  const rebuiltTx = `<${nsPrefix}:txBody>${bodyPr}${lstStyle}${newParasXml}</${nsPrefix}:txBody>`;
  return shapeXml.replace(/<(p|a):txBody\b[^>]*>[\s\S]*?<\/\1:txBody>/, () => rebuiltTx);
}

function parseRelsMap(relsXml) {
  if (!relsXml) return [];
  const out = [];
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const tag = m[0];
    out.push({
      id: getAttr(tag, "Id"),
      type: getAttr(tag, "Type"),
      target: getAttr(tag, "Target"),
      targetMode: getAttr(tag, "TargetMode"),
    });
  }
  return out;
}

function serializeRelsMap(rels) {
  const items = rels
    .map((r) => {
      const tm = r.targetMode ? ` TargetMode="${escapeXmlAttr(r.targetMode)}"` : "";
      return `<Relationship Id="${escapeXmlAttr(r.id)}" Type="${escapeXmlAttr(r.type)}" Target="${escapeXmlAttr(r.target)}"${tm}/>`;
    })
    .join("");
  return XML_HEADER + `<Relationships xmlns="${NS_PR}">${items}</Relationships>`;
}

function resolvePosixPart(basePart, relTarget) {
  if (!relTarget) return "";
  if (relTarget.startsWith("/")) return relTarget.replace(/^\/+/, "");
  const dir = path.posix.dirname(basePart);
  return path.posix.normalize(path.posix.join(dir, relTarget));
}

function coerceSurgicalPlainText(val) {
  if (val === undefined || val === null) return "";
  if (typeof val === "string" || typeof val === "number") return String(val);
  if (Array.isArray(val) && val.every((x) => typeof x === "string" || typeof x === "number")) {
    return val.map(String).join("\n");
  }
  const paras = normalizeParagraphs(val);
  return paras.map((p) => (p.runs || []).map((r) => r.run || "").join("")).join("\n");
}

class ImportedElementFacade {
  constructor(slide, meta) {
    this.slide = slide;
    this.id = meta.id;
    this.ooxmlId = meta.ooxmlId;
    this.kind = meta.kind;
    this.name = meta.name;
    this.alt = meta.alt;
    this.hasImageFill = Boolean(meta.hasImageFill);
    this._position = meta.position;
    this._inGroup = Boolean(meta.inGroup);
    this.placeholder = meta.placeholder;
    this._pathKey = meta.pathKey; // unique node key inside slide XML tree
    this._rawXml = meta.xml;

    const self = this;
    this._textApi = {
      toPlainString() {
        return extractPlainTextFromXml(self._rawXml);
      },
      toString() {
        return this.toPlainString();
      },
      set(val) {
        const str = coerceSurgicalPlainText(val);
        const nextXml = rewriteFullShapeTextPreservingTemplateStyle(self._rawXml, str);
        self.slide._applyElementXmlMutation(self._pathKey, self._rawXml, nextXml);
        self._rawXml = nextXml;
        return this;
      },
      replace(searchStr, nextStr) {
        const nextXml = replaceTextInXmlPreservingStyle(
          self._rawXml,
          String(searchStr),
          String(nextStr)
        );
        self.slide._applyElementXmlMutation(self._pathKey, self._rawXml, nextXml);
        self._rawXml = nextXml;
        return this;
      },
    };

    if (this.kind === "table") {
      this.cells = {
        set(rowIdx, colIdx, newVal) {
          let curRow = -1;
          const nextXml = self._rawXml.replace(/<a:tr\b([^>]*)>([\s\S]*?)<\/a:tr>/g, (fullTr, trA, trBody) => {
            curRow++;
            if (curRow !== rowIdx) return fullTr;
            let curCol = -1;
            const nextRowBody = trBody.replace(/<a:tc\b([^>]*)>([\s\S]*?)<\/a:tc>/g, (fullTc) => {
              curCol++;
              if (curCol !== colIdx) return fullTc;
              return rewriteFullShapeTextPreservingTemplateStyle(fullTc, coerceSurgicalPlainText(newVal));
            });
            return `<a:tr${trA}>${nextRowBody}</a:tr>`;
          });
          self.slide._applyElementXmlMutation(self._pathKey, self._rawXml, nextXml);
          self._rawXml = nextXml;
        },
      };
    }
  }

  get text() {
    return this._textApi;
  }

  set text(val) {
    this._textApi.set(val);
  }

  get position() {
    return this._position ? { ...this._position } : undefined;
  }

  set position(nextPos) {
    this.reposition(nextPos);
  }

  reposition(nextPos = {}) {
    if (!this._position) return this;
    if (this._inGroup) {
      throw new Error(`Cannot directly reposition grouped child element ${this.id}; edit top-level shape or ungroup`);
    }
    const merged = {
      left: nextPos.left ?? this._position.left,
      top: nextPos.top ?? this._position.top,
      width: nextPos.width ?? this._position.width,
      height: nextPos.height ?? this._position.height,
    };
    const nextXml = this._rawXml.replace(
      /(<(?:a|p):xfrm\b[^>]*>[\s\S]*?<a:off\b[^>]*?\bx=")-?\d+("[^>]*?\by=")-?\d+("[\s\S]*?<a:ext\b[^>]*?\bcx=")-?\d+("[^>]*?\bcy=")-?\d+(")/,
      `$1${pxToEmu(merged.left)}$2${pxToEmu(merged.top)}$3${pxToEmu(merged.width)}$4${pxToEmu(merged.height)}$5`
    );
    this.slide._applyElementXmlMutation(this._pathKey, this._rawXml, nextXml);
    this._rawXml = nextXml;
    this._position = merged;
    return this;
  }

  get frame() {
    return this.position ? { ...this.position } : undefined;
  }

  /**
   * In-place image replacement preserving 100% of original mask geometry, border, shadow,
   * rotation, and recalculating center-crop `<a:srcRect>` for `fit="cover"`!
   * Supports both `<p:pic>` elements AND `<p:sp>` picture-filled shapes (`<a:blipFill>`).
   */
  replace(options = {}) {
    if (this.kind !== "image" && !this.hasImageFill) {
      throw new Error(`replace() requires an image or blipFill element (got ${this.kind} on ${this.id})`);
    }
    const src = resolveImageSource(options);
    const newRelId = this.slide._addIsolatedSlideMedia(src);

    let nextXml = this._rawXml;
    // Strip any embedded SVG extension (`<a:extLst>...asvg:svgBlip...</a:extLst>`) inside `<a:blip>` so PowerPoint uses the new raster/image!
    nextXml = nextXml.replace(
      /<a:blip\b([^>]*?)\br:embed="[^"]*"([^>]*?)(?:\/>|>[\s\S]*?<\/a:blip>)/,
      `<a:blip$1r:embed="${newRelId}"$2/>`
    );

    const fit = options.fit || "cover";
    if (this.position && this.position.width > 0 && this.position.height > 0 && fit === "cover") {
      const { srcRect } = computeImagePlacementAndCrop({
        sourceWidth: src.width,
        sourceHeight: src.height,
        frame: this.position,
        fit: "cover",
        crop: options.crop,
      });
      const srcRectTag = srcRect
        ? `<a:srcRect l="${srcRect.l}" t="${srcRect.t}" r="${srcRect.r}" b="${srcRect.b}"/>`
        : `<a:srcRect/>`;
      if (/<a:srcRect\b[^>]*\/>/.test(nextXml)) {
        nextXml = nextXml.replace(/<a:srcRect\b[^>]*\/>/, srcRectTag);
      } else {
        // ECMA-376 CT_BlipFillProperties: `<a:srcRect/>` immediately follows `<a:blip .../>`!
        nextXml = nextXml.replace(/(<a:blip\b[^>]*\/>)/, `$1${srcRectTag}`);
      }
      if (!/<a:stretch\b/.test(nextXml)) {
        nextXml = nextXml.replace(
          /<a:tile\b[^>]*\/>|<a:tile\b[\s\S]*?<\/a:tile>/,
          "<a:stretch><a:fillRect/></a:stretch>"
        );
      }
    }

    if (options.alt) {
      nextXml = nextXml.replace(
        /(<p:cNvPr\b[^>]*?\bdescr=")[^"]*(")/,
        `$1${escapeXmlAttr(options.alt)}$2`
      );
    }

    this.slide._applyElementXmlMutation(this._pathKey, this._rawXml, nextXml);
    this._rawXml = nextXml;
    return this;
  }

  delete() {
    this.slide._applyElementXmlMutation(this._pathKey, this._rawXml, "");
    this.slide._elements = this.slide._elements.filter((e) => e !== this);
  }
}

export class ImportedSlide {
  constructor(deck, slideIndex0, slidePartPath) {
    this.presentation = deck;
    this.index = slideIndex0;
    this.slideNumber = slideIndex0 + 1;
    this.partPath = slidePartPath;
    this.relsPath = path.posix.join(
      path.posix.dirname(slidePartPath),
      "_rels",
      `${path.posix.basename(slidePartPath)}.rels`
    );
    this.id = `sl/s${String(this.slideNumber).padStart(2, "0")}`;

    this._xml = deck._readText(slidePartPath);
    this._rels = parseRelsMap(deck._readText(this.relsPath));
    this._elements = [];
    this._injectedElements = [];
    this._notesText = this._readNotesFromPackage();
    this._notesDirty = false;

    const slideRef = this;
    this.notes = {
      get text() {
        return slideRef._notesText;
      },
      set text(val) {
        slideRef._notesText = val === undefined || val === null ? "" : String(val);
        slideRef._notesDirty = true;
      },
    };

    this._parseElements();
    this._setupHybridAuthoringApis();
  }

  _readNotesFromPackage() {
    const notesRel = this._rels.find((r) => String(r.type || "").endsWith("/notesSlide"));
    if (!notesRel || !notesRel.target) return "";
    const notesPartPath = resolvePosixPart(this.partPath, notesRel.target);
    const notesXml = this.presentation._readText(notesPartPath);
    if (!notesXml) return "";
    const spBlocks = findTopLevelTagBlocks(notesXml, ["p:sp"]);
    const bodySp =
      spBlocks.find((b) => /<p:ph\b[^>]*\btype="body"/.test(b.xml)) ||
      spBlocks.find((b) => !/<p:ph\b[^>]*\btype="(?:sldImg|sldNum|hdr|ftr|dt)"/.test(b.xml) && /<a:t>/.test(b.xml));
    return bodySp ? extractPlainTextFromXml(bodySp.xml) : "";
  }

  setNotes(text) {
    this.notes.text = text;
    return this;
  }

  _setupHybridAuthoringApis() {
    const self = this;
    this.shapes = {
      get items() {
        return [
          ...self._elements.filter((e) => e.kind === "shape" || e.kind === "textbox"),
          ...self._injectedElements.filter((e) => e instanceof ShapeElement || e instanceof ConnectorElement),
        ];
      },
      getByName(name) {
        return this.items.find((e) => e.name === name || e.id === name) || null;
      },
      add(config = {}) {
        if (config.geometry === "connector") {
          const fromShape = self._resolveShapeRef(config.from);
          const toShape = self._resolveShapeRef(config.to);
          const el = new ConnectorElement(self, self.presentation._nextOoxmlId(), {
            ...config,
            fromShape,
            toShape,
          });
          self._injectedElements.push(el);
          return el;
        }
        const el = new ShapeElement(self, self.presentation._nextOoxmlId(), config);
        self._injectedElements.push(el);
        return el;
      },
      connect(fromRef, toRef, options = {}) {
        const fromShape = self._resolveShapeRef(fromRef);
        const toShape = self._resolveShapeRef(toRef);
        if (!fromShape || !toShape) {
          throw new Error("slide.shapes.connect requires valid source and target shapes");
        }
        const el = new ConnectorElement(self, self.presentation._nextOoxmlId(), {
          ...options,
          fromShape,
          toShape,
        });
        self._injectedElements.push(el);
        return el;
      },
    };

    this.images = {
      get items() {
        return [
          ...self._elements.filter((e) => e.kind === "image"),
          ...self._injectedElements.filter((e) => e instanceof ImageElement),
        ];
      },
      getByName(name) {
        return this.items.find((e) => e.name === name || e.id === name) || null;
      },
      add(options = {}) {
        const el = new ImageElement(self, self.presentation._nextOoxmlId(), options);
        self._injectedElements.push(el);
        return el;
      },
    };

    this.tables = {
      get items() {
        return [
          ...self._elements.filter((e) => e.kind === "table"),
          ...self._injectedElements.filter((e) => e instanceof TableElement),
        ];
      },
      add(options = {}) {
        const el = new TableElement(self, self.presentation._nextOoxmlId(), options);
        self._injectedElements.push(el);
        return el;
      },
    };

    this.charts = {
      get items() {
        return [
          ...self._elements.filter((e) => e.kind === "chart"),
          ...self._injectedElements.filter((e) => e instanceof ChartElement),
        ];
      },
      add(chartTypeOrOptions = "bar", options = {}) {
        const isObjFirst = chartTypeOrOptions && typeof chartTypeOrOptions === "object";
        const resolvedType = isObjFirst
          ? chartTypeOrOptions.type || chartTypeOrOptions.chartType || "bar"
          : chartTypeOrOptions || "bar";
        const resolvedOpts = isObjFirst ? chartTypeOrOptions : options;
        const el = new ChartElement(self, self.presentation._nextOoxmlId(), resolvedType, resolvedOpts);
        self._injectedElements.push(el);
        return el;
      },
    };
  }

  _resolveShapeRef(ref) {
    if (!ref) return null;
    if (typeof ref === "object" && ref.ooxmlId) return ref;
    if (typeof ref === "string") {
      return (
        this._elements.find((e) => e.id === ref || e.name === ref) ||
        this._injectedElements.find((e) => e.id === ref || e.name === ref) ||
        null
      );
    }
    return null;
  }

  getSlot(nameOrId) {
    if (!nameOrId) return null;
    return (
      this._elements.find((e) => e.name === nameOrId || e.id === nameOrId) ||
      this._injectedElements.find((e) => e.name === nameOrId || e.id === nameOrId) ||
      null
    );
  }

  /**
   * In-place theme recoloring for Phase-2 slot filling on a locked master slide.
   * Swaps `<a:srgbClr val="OLD">` -> `<a:srgbClr val="NEW">` while preserving alpha,
   * gradients, geometry, rotations, and keeping all element handles synced.
   */
  recolor(colorMap = {}) {
    const entries = Object.entries(colorMap)
      .map(([fromHex, toHex]) => [
        String(fromHex || "").replace(/^#/, "").trim().toUpperCase(),
        String(toHex || "").replace(/^#/, "").trim().toUpperCase(),
      ])
      .filter(([a, b]) => /^[0-9A-F]{6}$/.test(a) && /^[0-9A-F]{6}$/.test(b) && a !== b);
    if (entries.length === 0) return this;

    // Two-pass replacement via temporary sentinel avoids A->B + B->C collisions
    const applyMap = (xmlStr) => {
      let out = xmlStr;
      entries.forEach(([fromHex], idx) => {
        out = out.replace(
          new RegExp(`(<a:srgbClr\\b[^>]*\\bval=")${fromHex}(")`, "gi"),
          `$1__YM_CLR_${idx}__$2`
        );
      });
      entries.forEach(([, toHex], idx) => {
        out = out.replace(
          new RegExp(`__YM_CLR_${idx}__`, "g"),
          toHex
        );
      });
      return out;
    };

    this._xml = applyMap(this._xml);
    for (const el of this._elements) {
      if (typeof el._rawXml === "string") {
        el._rawXml = applyMap(el._rawXml);
      }
    }
    return this;
  }

  compose(nodeTree, options = {}) {
    return composeIntoSlide(this, nodeTree, options);
  }

  _removeElement(el) {
    this._injectedElements = this._injectedElements.filter((x) => x !== el);
  }

  _moveElement() {}

  _parseElements() {
    this._elements = [];
    const spTreeBlocks = findTopLevelTagBlocks(this._xml, ["p:spTree"]);
    if (spTreeBlocks.length === 0) return;

    let seq = 0;
    const walkContainer = (containerXml, openTag, transformStack) => {
      const { body } = extractInnerSpTreeContent(containerXml, openTag);
      const blocks = findTopLevelTagBlocks(body, [
        "p:sp",
        "p:pic",
        "p:graphicFrame",
        "p:cxnSp",
        "p:grpSp",
      ]);

      for (const blk of blocks) {
        seq++;
        if (blk.tagName === "p:grpSp") {
          const grpPr = blk.xml.match(/<p:grpSpPr\b[\s\S]*?<\/p:grpSpPr>/)?.[0] || "";
          const gTransform = parseGroupTransform(grpPr);
          walkContainer(blk.xml, "p:grpSp", [...transformStack, gTransform]);
          continue;
        }

        const cNvPrTag = blk.xml.match(/<p:cNvPr\b[^>]*>/)?.[0] || "";
        const ooxmlId = Number.parseInt(getAttr(cNvPrTag, "id") || String(seq), 10);
        const name = getAttr(cNvPrTag, "name") || `${blk.tagName}-${ooxmlId}`;
        const descr = getAttr(cNvPrTag, "descr") || "";
        const phTag = blk.xml.match(/<p:ph\b[^>]*\/?>/)?.[0];
        const placeholder = phTag
          ? { type: getAttr(phTag, "type") || "body", idx: getAttr(phTag, "idx") || "" }
          : undefined;

        const emuBox = parseXfrmEmu(blk.xml);
        const position = applyParentMatrix(emuBox, transformStack);

        let kind = "shape";
        let prefix = "sh";
        if (blk.tagName === "p:pic") {
          kind = "image";
          prefix = "im";
        } else if (blk.tagName === "p:graphicFrame") {
          if (blk.xml.includes("<a:tbl")) {
            kind = "table";
            prefix = "tb";
          } else if (blk.xml.includes(":chart")) {
            kind = "chart";
            prefix = "ch";
          } else {
            kind = "graphicFrame";
            prefix = "sh";
          }
        } else if (blk.tagName === "p:sp") {
          const isTx = /<p:cNvSpPr\b[^>]*\btxBox="1"/.test(blk.xml);
          kind = isTx ? "textbox" : "shape";
          prefix = "sh";
        }

        const id = `${prefix}/s${String(this.slideNumber).padStart(2, "0")}_${ooxmlId}_${seq}`;
        const hasImageFill = /<a:blip\b[^>]*\br:embed="[^"]+"/.test(blk.xml);
        const facade = new ImportedElementFacade(this, {
          id,
          ooxmlId,
          kind,
          name,
          alt: descr,
          hasImageFill,
          inGroup: transformStack.length > 0,
          position,
          placeholder,
          pathKey: id,
          xml: blk.xml,
        });
        this._elements.push(facade);
      }
    };

    walkContainer(spTreeBlocks[0].xml, "p:spTree", []);
  }

  _nextRelId() {
    let maxN = 0;
    for (const r of this._rels) {
      const m = String(r.id || "").match(/^rId(\d+)$/);
      if (m) maxN = Math.max(maxN, Number.parseInt(m[1], 10));
    }
    return `rId${maxN + 1}`;
  }

  _addIsolatedSlideMedia({ bytes, ext, contentType }) {
    const mediaRelTarget = this.presentation._allocatePackageMedia({ bytes, ext, contentType });
    const rId = this._nextRelId();
    this._rels.push({
      id: rId,
      type: `${NS_R}/image`,
      target: `../media/${mediaRelTarget}`,
    });
    return rId;
  }

  _applyElementXmlMutation(_key, prevXml, nextXml) {
    const idx = this._xml.indexOf(prevXml);
    if (idx < 0) {
      throw new Error(`Could not locate exact XML block in ${this.partPath} during surgical edit`);
    }
    this._xml = this._xml.slice(0, idx) + nextXml + this._xml.slice(idx + prevXml.length);
  }

  _flushToPackage() {
    let finalSlideXml = this._xml;

    if (this._injectedElements.length > 0) {
      const ctx = {
        registerMedia: (spec) => this._addIsolatedSlideMedia(spec),
        registerHyperlink: (uri) => {
          const rId = this._nextRelId();
          this._rels.push({
            id: rId,
            type: `${NS_R}/hyperlink`,
            target: String(uri),
            targetMode: "External",
          });
          return rId;
        },
        registerChart: ({ chartXml, workbookBuf }) => {
          const chartTarget = this.presentation._allocatePackageChart({ chartXml, workbookBuf });
          const rId = this._nextRelId();
          this._rels.push({
            id: rId,
            type: `${NS_R}/chart`,
            target: `../charts/${chartTarget}`,
          });
          return rId;
        },
      };

      const injectedXml = this._injectedElements.map((el) => el.toXml(ctx)).join("");
      // Keep ECMA-376 CT_GroupShape child order: insert before any top-level `<p:extLst>` inside `<p:spTree>`!
      const spTreeBlocks = findTopLevelTagBlocks(finalSlideXml, ["p:spTree"]);
      if (spTreeBlocks.length > 0) {
        const spTreeBlk = spTreeBlocks[0];
        const { header, body, footer } = extractInnerSpTreeContent(spTreeBlk.xml, "p:spTree");
        const topChildren = findTopLevelTagBlocks(body, [
          "p:sp",
          "p:grpSp",
          "p:graphicFrame",
          "p:cxnSp",
          "p:pic",
          "p:contentPart",
          "mc:AlternateContent",
          "p:extLst",
        ]);
        const extBlk = topChildren.find((b) => b.tagName === "p:extLst");
        const nextBody = extBlk
          ? body.slice(0, extBlk.start) + injectedXml + body.slice(extBlk.start)
          : body + injectedXml;
        const rebuiltSpTree = header + nextBody + footer;
        finalSlideXml =
          finalSlideXml.slice(0, spTreeBlk.start) +
          rebuiltSpTree +
          finalSlideXml.slice(spTreeBlk.end);
      } else {
        finalSlideXml = finalSlideXml.replace(/<\/p:spTree>/, () => `${injectedXml}</p:spTree>`);
      }
    }

    // Flush speaker notes (`ppt/notesSlides/notesSlideN.xml`) if modified on this ImportedSlide
    if (this._notesDirty) {
      const existingNotesRel = this._rels.find((r) => String(r.type || "").endsWith("/notesSlide"));
      const notesPartPath =
        existingNotesRel && existingNotesRel.target
          ? resolvePosixPart(this.partPath, existingNotesRel.target)
          : `ppt/notesSlides/notesSlide${this.slideNumber}.xml`;
      const notesBaseName = path.posix.basename(notesPartPath);
      const notesRelsPath = path.posix.join(
        path.posix.dirname(notesPartPath),
        "_rels",
        `${notesBaseName}.rels`
      );
      const slideBaseName = path.posix.basename(this.partPath);

      if (String(this._notesText || "").trim()) {
        this.presentation._writeText(notesPartPath, buildNotesSlideXml(this._notesText, { lang: this.presentation.lang }));
        this.presentation._writeText(
          notesRelsPath,
          serializeRelsMap([
            { id: "rId1", type: `${NS_R}/slide`, target: `../slides/${slideBaseName}` },
          ])
        );
        if (!existingNotesRel) {
          this._rels.push({
            id: this._nextRelId(),
            type: `${NS_R}/notesSlide`,
            target: `../notesSlides/${notesBaseName}`,
          });
        }
        this.presentation._ensureContentTypeOverride(
          `/${notesPartPath}`,
          "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"
        );
      } else {
        this._rels = this._rels.filter((r) => !String(r.type || "").endsWith("/notesSlide"));
        this.presentation._files.delete(notesPartPath);
        this.presentation._files.delete(notesRelsPath);
        this.presentation._removeContentTypeOverride(`/${notesPartPath}`);
      }
      this._notesDirty = false;
    }

    // Prune orphaned image/chart relationships whose rId was deleted or replaced in `finalSlideXml`
    const prunedRels = this._rels.filter((r) => {
      const t = String(r.type || "");
      if (t.endsWith("/image") || t.endsWith("/chart")) {
        return finalSlideXml.includes(`"${r.id}"`);
      }
      return true;
    });

    this.presentation._writeText(this.partPath, finalSlideXml);
    this.presentation._writeText(this.relsPath, serializeRelsMap(prunedRels));
  }
}

export class ImportedPresentation {
  constructor(zipFilesMap, sourcePath = "") {
    this.id = `pr/imp_${createHash("sha1").update(sourcePath || String(Date.now())).digest("hex").slice(0, 8)}`;
    this.sourcePath = sourcePath;
    this._files = new Map(zipFilesMap);
    this.defaultFont = "Microsoft YaHei";
    this._ooxmlSeq = 9000;
    this._mediaCounter = 500;
    this._chartCounter = 500;

    // Discover slide size & logical slide order from `ppt/presentation.xml`
    const presXml = this._readText("ppt/presentation.xml");
    const presRels = parseRelsMap(this._readText("ppt/_rels/presentation.xml.rels"));
    const relById = new Map(presRels.map((r) => [r.id, r]));

    const szMatch = presXml.match(/<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/);
    this.slideSize = szMatch
      ? {
          width: Math.round(emuToPx(Number.parseInt(szMatch[1], 10))),
          height: Math.round(emuToPx(Number.parseInt(szMatch[2], 10))),
          cxEmu: Number.parseInt(szMatch[1], 10),
          cyEmu: Number.parseInt(szMatch[2], 10),
        }
      : { width: 1280, height: 720, cxEmu: pxToEmu(1280), cyEmu: pxToEmu(720) };

    const sldIdMatches = [...presXml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)];
    this._slides = sldIdMatches
      .map((m, idx) => {
        const rel = relById.get(m[1]);
        if (!rel) return null;
        const partPath = resolvePosixPart("ppt/presentation.xml", rel.target);
        return new ImportedSlide(this, idx, partPath);
      })
      .filter(Boolean);

    // Snapshot untouched-geometry template fingerprints when loading an external corporate `.pptx` template
    // (or inherit already-verified fingerprints stored inside `ppt/yuanmou_tpl_fingerprints.xml`).
    this._isExternalTemplate = isExternalTemplateZip(this._files);
    this._initialTplFingerprints = new Map();
    const existingFpXml = this._readText(TPL_FINGERPRINTS_PART);
    if (existingFpXml) {
      const parsed = parseTplFingerprintsXml(existingFpXml);
      for (const sl of this._slides) {
        const rec = parsed.get(sl.slideNumber);
        if (rec && rec.fp === computeSlideGeometryFingerprint(sl._xml)) {
          this._initialTplFingerprints.set(sl.slideNumber, rec);
        }
      }
    } else if (this._isExternalTemplate) {
      for (const sl of this._slides) {
        const fp = computeSlideGeometryFingerprint(sl._xml);
        if (fp) {
          this._initialTplFingerprints.set(sl.slideNumber, {
            slide: sl.slideNumber,
            fp,
            hadEditableText: slideHasEditableTextChars(sl._xml),
            from: "tpl",
            srcSlide: sl.slideNumber,
          });
        }
      }
    }

    const self = this;
    this.slides = {
      get items() {
        return [...self._slides];
      },
      get count() {
        return self._slides.length;
      },
      getItem(idx) {
        return self._slides[idx];
      },
    };
  }

  static async load(pptxPathOrBlob) {
    if (typeof pptxPathOrBlob === "string") {
      const abs = path.resolve(pptxPathOrBlob);
      const buf = await fs.readFile(abs);
      return new ImportedPresentation(readZipBuffer(buf), abs);
    }
    if (pptxPathOrBlob?.bytes) {
      return new ImportedPresentation(readZipBuffer(pptxPathOrBlob.bytes), pptxPathOrBlob.path || "");
    }
    if (Buffer.isBuffer(pptxPathOrBlob) || pptxPathOrBlob instanceof Uint8Array) {
      return new ImportedPresentation(readZipBuffer(pptxPathOrBlob), "");
    }
    throw new Error("Presentation.load expects a file path, FileBlob, or Uint8Array");
  }

  _nextOoxmlId() {
    return ++this._ooxmlSeq;
  }

  _readText(partPath) {
    const buf = this._files.get(partPath);
    return buf ? buf.toString("utf8") : "";
  }

  _writeText(partPath, xmlString) {
    this._files.set(partPath, Buffer.from(xmlString, "utf8"));
  }

  _ensureContentTypeDefault(ext, mime) {
    const cleanExt = ext.replace(/^\./, "").toLowerCase();
    let ct = this._readText("[Content_Types].xml");
    if (!new RegExp(`<Default\\b[^>]*\\bExtension="${cleanExt}"`, "i").test(ct)) {
      ct = ct.replace(
        /<Types\b([^>]*)>/,
        `<Types$1><Default Extension="${escapeXmlAttr(cleanExt)}" ContentType="${escapeXmlAttr(mime)}"/>`
      );
      this._writeText("[Content_Types].xml", ct);
    }
  }

  _ensureContentTypeOverride(partNameWithLeadingSlash, mime) {
    let ct = this._readText("[Content_Types].xml");
    if (!ct.includes(`PartName="${partNameWithLeadingSlash}"`)) {
      ct = ct.replace(
        /<\/Types>/,
        `<Override PartName="${escapeXmlAttr(partNameWithLeadingSlash)}" ContentType="${escapeXmlAttr(mime)}"/></Types>`
      );
      this._writeText("[Content_Types].xml", ct);
    }
  }

  _removeContentTypeOverride(partNameWithLeadingSlash) {
    let ct = this._readText("[Content_Types].xml");
    const escaped = partNameWithLeadingSlash.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const nextCt = ct.replace(new RegExp(`<Override\\b[^>]*\\bPartName="${escaped}"[^>]*\\/>`, "g"), "");
    if (nextCt !== ct) {
      this._writeText("[Content_Types].xml", nextCt);
    }
  }

  _allocatePackageMedia({ bytes, ext, contentType }) {
    const cleanExt = (ext || ".png").replace(/^\./, "").toLowerCase();
    while (this._files.has(`ppt/media/ym_media_${this._mediaCounter}.${cleanExt}`)) {
      this._mediaCounter++;
    }
    const filename = `ym_media_${this._mediaCounter++}.${cleanExt}`;
    this._files.set(`ppt/media/${filename}`, Buffer.from(bytes));
    this._ensureContentTypeDefault(cleanExt, contentType || "image/png");
    return filename;
  }

  _allocatePackageChart({ chartXml, workbookBuf }) {
    while (this._files.has(`ppt/charts/ym_chart_${this._chartCounter}.xml`)) {
      this._chartCounter++;
    }
    const idx = this._chartCounter++;
    const chartFile = `ym_chart_${idx}.xml`;
    const wbFile = `ym_workbook_${idx}.xlsx`;

    this._writeText(`ppt/charts/${chartFile}`, chartXml);
    this._files.set(`ppt/embeddings/${wbFile}`, Buffer.from(workbookBuf));
    this._writeText(
      `ppt/charts/_rels/${chartFile}.rels`,
      serializeRelsMap([
        { id: "rId1", type: `${NS_R}/package`, target: `../embeddings/${wbFile}` },
      ])
    );
    this._ensureContentTypeDefault(
      "xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    this._ensureContentTypeOverride(
      `/ppt/charts/${chartFile}`,
      "application/vnd.openxmlformats-officedocument.drawingml.chart+xml"
    );
    return chartFile;
  }

  resolve(anchorId) {
    for (const sl of this._slides) {
      if (sl.id === anchorId) return sl;
      for (const el of sl._elements) {
        if (el.id === anchorId || el.name === anchorId) return el;
      }
      for (const el of sl._injectedElements) {
        if (el.id === anchorId || el.name === anchorId) return el;
      }
    }
    return null;
  }

  async inspect(options = {}) {
    const search = options.search ? String(options.search).toLowerCase() : null;
    const kindSet = options.kind
      ? new Set(String(options.kind).split(",").map((s) => s.trim()))
      : null;
    const slideFilter = Array.isArray(options.slideNumbers)
      ? new Set(options.slideNumbers)
      : null;

    const records = [];
    for (const sl of this._slides) {
      if (slideFilter && !slideFilter.has(sl.slideNumber)) continue;
      const elements = sl._elements
        .map((el) => {
          const text = el.text.toPlainString();
          return {
            id: el.id,
            kind: el.kind,
            name: el.name,
            hasImageFill: el.hasImageFill || undefined,
            position: el.position,
            placeholder: el.placeholder,
            text: text || undefined,
          };
        })
        .filter((item) => {
          if (kindSet && !kindSet.has(item.kind) && !kindSet.has("slide")) return false;
          if (!search) return true;
          return (
            (item.text && item.text.toLowerCase().includes(search)) ||
            (item.name && item.name.toLowerCase().includes(search))
          );
        });

      records.push({
        id: sl.id,
        kind: "slide",
        index: sl.index,
        slide: sl.slideNumber,
        partPath: sl.partPath,
        elements,
      });
    }

    const ndjson = records.map((r) => JSON.stringify(r)).join("\n");
    return {
      schema: "yuanmou.presentation.inspection/v1",
      unit: "px",
      slideSize: this.slideSize,
      records,
      recordCount: records.length,
      ndjson,
    };
  }

  _gcUnreferencedPackageParts() {
    const reachable = new Set(["[Content_Types].xml", "_rels/.rels"]);
    if (this._files.has(TPL_FINGERPRINTS_PART)) {
      reachable.add(TPL_FINGERPRINTS_PART);
    }
    const queue = [""];
    const relsPathFor = (part) =>
      part === ""
        ? "_rels/.rels"
        : path.posix.join(path.posix.dirname(part), "_rels", `${path.posix.basename(part)}.rels`);

    while (queue.length > 0) {
      const curPart = queue.shift();
      const rPath = relsPathFor(curPart);
      if (!this._files.has(rPath)) continue;
      reachable.add(rPath);
      const rels = parseRelsMap(this._readText(rPath));
      for (const r of rels) {
        if (r.targetMode === "External" || !r.target) continue;
        const targetPart =
          curPart === ""
            ? r.target.replace(/^\/+/, "")
            : resolvePosixPart(curPart, r.target);
        if (this._files.has(targetPart) && !reachable.has(targetPart)) {
          reachable.add(targetPart);
          queue.push(targetPart);
        }
      }
    }

    const removedParts = new Set();
    for (const partName of [...this._files.keys()]) {
      if (!reachable.has(partName)) {
        this._files.delete(partName);
        removedParts.add(`/${partName}`);
      }
    }

    if (removedParts.size > 0 && this._files.has("[Content_Types].xml")) {
      let ct = this._readText("[Content_Types].xml");
      ct = ct.replace(/<Override\b[^>]*\bPartName="([^"]+)"[^>]*\/>/g, (full, pName) =>
        removedParts.has(pName) ? "" : full
      );
      this._writeText("[Content_Types].xml", ct);
    }
  }

  adaptForLanguage({
    targetLang = "en",
    latinFont = "Calibri",
    eaFont = "PingFang SC",
    forceFontScale = false,
  } = {}) {
    const norm = String(targetLang || "en").trim().toLowerCase();
    const isEn = norm.startsWith("en");
    const isZh = norm.startsWith("zh");
    const langCode = isEn ? "en-US" : isZh ? "zh-CN" : String(targetLang);
    const latin = latinFont || "Calibri";
    const ea = eaFont || "PingFang SC";

    this.defaultFont = isEn ? latin : ea;
    this.latinFont = latin;
    this.eaFont = ea;
    this.lang = langCode;

    // 1) Sync `<a:fontScheme>` in `ppt/theme/theme*.xml`
    for (const partName of this._files.keys()) {
      if (!/^ppt\/theme\/theme\d+\.xml$/.test(partName)) continue;
      let themeXml = this._readText(partName);
      themeXml = themeXml.replace(
        /<a:(majorFont|minorFont)>([\s\S]*?)<\/a:\1>/g,
        (_m, tag, inner) => {
          let nextInner = inner.replace(
            /<a:latin\b([^>]*)\btypeface="[^"]*"([^>]*)\/>/,
            `<a:latin$1typeface="${escapeXmlAttr(latin)}"$2/>`
          );
          nextInner = nextInner.replace(
            /<a:ea\b([^>]*)\btypeface="[^"]*"([^>]*)\/>/,
            `<a:ea$1typeface="${escapeXmlAttr(ea)}"$2/>`
          );
          return `<a:${tag}>${nextInner}</a:${tag}>`;
        }
      );
      this._writeText(partName, themeXml);
    }

    const patchBodyPrVert = (shapeXml, vertVal, compactSideInsets = false) =>
      shapeXml.replace(/<a:bodyPr\b([^>]*?)(\/?)>/, (_m, attrs, selfClose) => {
        let nextAttrs = attrs;
        if (/\bvert="[^"]*"/.test(nextAttrs)) {
          nextAttrs = nextAttrs.replace(/\bvert="[^"]*"/, `vert="${escapeXmlAttr(vertVal)}"`);
        } else {
          nextAttrs = ` vert="${escapeXmlAttr(vertVal)}"${nextAttrs}`;
        }
        if (compactSideInsets) {
          if (/\blIns="[^"]*"/.test(nextAttrs)) nextAttrs = nextAttrs.replace(/\blIns="[^"]*"/, 'lIns="38100"');
          else nextAttrs += ' lIns="38100"';
          if (/\brIns="[^"]*"/.test(nextAttrs)) nextAttrs = nextAttrs.replace(/\brIns="[^"]*"/, 'rIns="38100"');
          else nextAttrs += ' rIns="38100"';
        }
        return `<a:bodyPr${nextAttrs}${selfClose}>`;
      });

    const patchShapeXfrmBoxPx = (shapeXml, { left, top, width, height }) =>
      shapeXml.replace(/<(p|a):xfrm\b([^>]*)>([\s\S]*?)<\/\1:xfrm>/, (_f, ns, attrs, inner) => {
        let nextInner = inner;
        if (left !== undefined || top !== undefined) {
          nextInner = nextInner.replace(/<a:off\b([^>]*?)\/>/, (_o, offAttrs) => {
            let a = offAttrs;
            if (left !== undefined) a = a.replace(/\bx="-?\d+"/, `x="${Math.round(pxToEmu(left))}"`);
            if (top !== undefined) a = a.replace(/\by="-?\d+"/, `y="${Math.round(pxToEmu(top))}"`);
            return `<a:off${a}/>`;
          });
        }
        if (width !== undefined || height !== undefined) {
          nextInner = nextInner.replace(/<a:ext\b([^>]*?)\/>/, (_e, extAttrs) => {
            let a = extAttrs;
            if (width !== undefined) a = a.replace(/\bcx="-?\d+"/, `cx="${Math.max(1, Math.round(pxToEmu(width)))}"`);
            if (height !== undefined) a = a.replace(/\bcy="-?\d+"/, `cy="${Math.max(1, Math.round(pxToEmu(height)))}"`);
            return `<a:ext${a}/>`;
          });
        }
        return `<${ns}:xfrm${attrs}>${nextInner}</${ns}:xfrm>`;
      });

    let adaptedShapes = 0;
    let verticalSpinesConverted = 0;
    let horizontalPillsFlipped = 0;
    let chipsWidened = 0;
    const slideW = this.slideSize.width || 1280;
    const slideH = this.slideSize.height || 720;

    for (const sl of this._slides) {
      const siblingBoxes = new Map();
      for (const e of sl._elements) {
        if (!e.inGroup && e.position) {
          siblingBoxes.set(e.id, { ...e.position });
        }
      }

      const intersectsAnySibling = (selfId, cand, pad = 4) => {
        if (cand.left < 10 || cand.top < 8 || cand.left + cand.width > slideW - 10 || cand.top + cand.height > slideH - 8) {
          return true;
        }
        for (const [otherId, b] of siblingBoxes.entries()) {
          if (otherId === selfId) continue;
          const overlapX = Math.min(cand.left + cand.width + pad, b.left + b.width) - Math.max(cand.left - pad, b.left);
          const overlapY = Math.min(cand.top + cand.height + pad, b.top + b.height) - Math.max(cand.top - pad, b.top);
          if (overlapX > 0 && overlapY > 0) return true;
        }
        return false;
      };

      for (const el of sl._elements) {
        if (el.kind === "table") {
          const tblText = extractPlainTextFromXml(el._rawXml);
          if (!tblText.trim()) continue;
          const tblCjk = (tblText.match(/[\u4e00-\u9fff]/g) || []).length;
          const tblScale = isEn && (tblCjk >= 1 || forceFontScale) ? 0.9 : 1;
          const nextTblXml = el._rawXml.replace(
            /<a:(?:rPr|defRPr|endParaRPr)\b[\s\S]*?<\/a:(?:rPr|defRPr|endParaRPr)>|<a:(?:rPr|defRPr|endParaRPr)\b[^>]*\/>/g,
            (rTag) =>
              patchRPrDualScriptFonts(rTag, {
                latinFont: latin,
                eaFont: ea,
                lang: langCode,
                scaleFactor: tblScale,
                minPt: 11,
                maxPt: 36,
                isMicro: true,
              })
          );
          if (nextTblXml !== el._rawXml) {
            sl._applyElementXmlMutation(el.id, el._rawXml, nextTblXml);
            el._rawXml = nextTblXml;
            adaptedShapes++;
          }
          continue;
        }

        if (el.kind !== "shape" && el.kind !== "textbox") continue;
        const plainText = extractPlainTextFromXml(el._rawXml);
        if (!plainText.trim()) continue;

        const cjkCount = (plainText.match(/[\u4e00-\u9fff]/g) || []).length;
        const latinCount = (plainText.match(/[A-Za-z]/g) || []).length;

        let maxPt = 14;
        for (const sm of el._rawXml.matchAll(/<a:(?:rPr|defRPr)\b[^>]*\bsz="(\d+)"/g)) {
          const pt = Number.parseInt(sm[1], 10) / 100;
          if (pt > maxPt) maxPt = pt;
        }
        const fontPx = maxPt / 0.75;
        const bodyPrTag = el._rawXml.match(/<a:bodyPr\b[^>]*>/)?.[0] || "";
        const vertAttr = getAttr(bodyPrTag, "vert") || "horz";
        const rotDeg = parseRotationDegFromXml(el._rawXml);
        const pos = siblingBoxes.get(el.id) || el.position;

        const hasExplicitEaVert = vertAttr === "eaVert" || vertAttr === "wordArtVert";
        const paraLines = plainText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        const isStackedSingleCharCjk =
          cjkCount >= 2 && paraLines.length >= 2 && paraLines.every((l) => [...l].length <= 2);
        const isImplicitVerticalCjkStack =
          !el.inGroup &&
          Math.abs(rotDeg) < 5 &&
          cjkCount >= 2 &&
          pos &&
          pos.width <= Math.max(44, fontPx * 2.15) &&
          pos.height >= Math.max(54, pos.width * 2.0);

        let nextXml = el._rawXml;

        // 2a) Vertical CJK Spine / Tag Reflow (`eaVert` or 1-char vertical stack -> `vert270` or horizontal pill)
        if (isEn && (hasExplicitEaVert || isImplicitVerticalCjkStack)) {
          if (isStackedSingleCharCjk) {
            nextXml = rewriteFullShapeTextPreservingTemplateStyle(nextXml, paraLines.join(""));
          }
          const canTryPill = !el.inGroup && pos && pos.height < 96 && pos.width < 64;
          let flippedToPill = false;
          if (canTryPill) {
            const pillW = Math.min(Math.max(Math.round(pos.height * 1.48), 118), 180);
            const pillH = Math.max(28, Math.min(40, Math.round(pos.width)));
            const pillLeft = Math.max(12, Math.min(pos.left, slideW - 12 - pillW));
            const pillTop = Math.max(10, Math.round(pos.top + (pos.height - pillH) * 0.5));
            const cand = { left: pillLeft, top: pillTop, width: pillW, height: pillH };
            if (!intersectsAnySibling(el.id, cand, 4)) {
              nextXml = patchShapeXfrmBoxPx(nextXml, cand);
              nextXml = patchBodyPrVert(nextXml, "horz", false);
              siblingBoxes.set(el.id, cand);
              horizontalPillsFlipped++;
              flippedToPill = true;
            }
          }
          if (!flippedToPill) {
            const narrowSpine = Boolean(pos && pos.width <= 48);
            nextXml = patchBodyPrVert(nextXml, "vert270", narrowSpine);
            verticalSpinesConverted++;
          }
        } else if (
          isEn &&
          !el.inGroup &&
          Math.abs(rotDeg) < 5 &&
          pos &&
          cjkCount >= 2 &&
          plainText.trim().length <= 8 &&
          pos.height <= 58 &&
          pos.width <= 165
        ) {
          // 2b) Modest collision-free horizontal chip/label widening
          let rightLimit = slideW - 20;
          for (const [otherId, b] of siblingBoxes.entries()) {
            if (otherId === el.id) continue;
            if (b.left < pos.left + pos.width * 0.5) continue;
            const vOverlap = Math.min(pos.top + pos.height + 4, b.top + b.height) - Math.max(pos.top - 4, b.top);
            if (vOverlap > 0) {
              rightLimit = Math.min(rightLimit, b.left - 8);
            }
          }
          const rightClearance = rightLimit - (pos.left + pos.width);
          const spPrBlock = nextXml.match(/<p:spPr\b[\s\S]*?<\/p:spPr>/)?.[0] || "";
          const hasVisFill = /<a:solidFill|<a:gradFill|<a:blipFill/.test(spPrBlock);
          const hasVisLn = /<a:ln\b/.test(spPrBlock) && !/<a:ln\b[^>]*>[\s\S]*?<a:noFill/.test(spPrBlock);
          let extraW = 0;
          if (!hasVisFill && !hasVisLn && rightClearance >= 20) {
            extraW = Math.min(Math.round(pos.width * 0.5), Math.round(rightClearance));
          } else if ((hasVisFill || hasVisLn) && pos.width <= 115 && rightClearance >= 36) {
            extraW = Math.min(36, Math.round(pos.width * 0.32), Math.round(rightClearance - 12));
          }
          if (extraW >= 12) {
            const nextBox = { ...pos, width: pos.width + extraW };
            nextXml = patchShapeXfrmBoxPx(nextXml, { width: nextBox.width });
            siblingBoxes.set(el.id, nextBox);
            chipsWidened++;
          }
        }

        // 2c) Font size step-down (`0.85x` CJK->EN clamped >=12pt body / >=10pt micro, or `1.12x` EN->ZH),
        //     dual-script `<a:latin>` + `<a:ea>`, `lang` tag, and `<a:spcPct>` line-height adjustment
        const scaleFactor =
          isEn && (cjkCount >= 1 || forceFontScale)
            ? 0.85
            : isZh && (cjkCount === 0 && latinCount >= 3)
              ? 1.12
              : 1;
        const isMicro = plainText.replace(/\s+/g, "").length <= 5;

        nextXml = nextXml.replace(/<(p|a):txBody\b([^>]*)>([\s\S]*?)<\/\1:txBody>/, (_tx, ns, txAttrs, txInner) => {
          let updatedTx = txInner.replace(
            /<a:(?:rPr|defRPr|endParaRPr)\b[\s\S]*?<\/a:(?:rPr|defRPr|endParaRPr)>|<a:(?:rPr|defRPr|endParaRPr)\b[^>]*\/>/g,
            (rTag) =>
              patchRPrDualScriptFonts(rTag, {
                latinFont: latin,
                eaFont: ea,
                lang: langCode,
                scaleFactor,
                minPt: 12,
                maxPt: 56,
                isMicro,
              })
          );
          updatedTx = updatedTx.replace(/<a:spcPct\b([^>]*)\bval="(\d+)"([^>]*)\/>/g, (spTag, pre, rawVal, post) => {
            const v = Number.parseInt(rawVal, 10);
            if (isEn && v > 128000) {
              return `<a:spcPct${pre}val="118000"${post}/>`;
            }
            if (isZh && v > 0 && v < 122000) {
              return `<a:spcPct${pre}val="132000"${post}/>`;
            }
            return spTag;
          });
          return `<${ns}:txBody${txAttrs}>${updatedTx}</${ns}:txBody>`;
        });

        if (nextXml !== el._rawXml) {
          sl._applyElementXmlMutation(el.id, el._rawXml, nextXml);
          el._rawXml = nextXml;
          adaptedShapes++;
        }
      }

      sl._parseElements();
      sl._flushToPackage();
    }

    const summary = {
      targetLang: langCode,
      latinFont: latin,
      eaFont: ea,
      adaptedShapes,
      verticalSpinesConverted,
      horizontalPillsFlipped,
      chipsWidened,
      deck: this,
    };
    this.lastLanguageAdaptation = summary;
    return summary;
  }

  toPptxBuffer() {
    for (const sl of this._slides) {
      sl._flushToPackage();
    }
    if (this._initialTplFingerprints && this._initialTplFingerprints.size > 0) {
      const stillValid = [];
      for (const sl of this._slides) {
        const rec = this._initialTplFingerprints.get(sl.slideNumber);
        if (!rec) continue;
        const liveFp = computeSlideGeometryFingerprint(this._readText(sl.partPath));
        if (liveFp && liveFp === rec.fp) {
          stillValid.push({ ...rec, slide: sl.slideNumber });
        }
      }
      if (stillValid.length > 0) {
        this._writeText(TPL_FINGERPRINTS_PART, serializeTplFingerprintsXml(stillValid));
        this._ensureContentTypeDefault("xml", "application/xml");
      } else {
        this._files.delete(TPL_FINGERPRINTS_PART);
      }
    }
    this._gcUnreferencedPackageParts();
    const orderedEntries = [];
    if (this._files.has("[Content_Types].xml")) {
      orderedEntries.push({
        name: "[Content_Types].xml",
        data: this._files.get("[Content_Types].xml"),
      });
    }
    for (const [name, data] of this._files.entries()) {
      if (name === "[Content_Types].xml") continue;
      orderedEntries.push({ name, data });
    }
    return buildZipBuffer(orderedEntries);
  }

  async save(outputPath) {
    const abs = path.resolve(outputPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, this.toPptxBuffer());
    return abs;
  }
}

// ============================================================================
// Template-Following 5-Piece Surgical Pipeline (武器 08 ~ 11)
// ============================================================================

const ALLOWED_PLAN_ACTIONS = new Set([
  "rewrite",
  "rewrite-and-reposition",
  "replace",
  "delete",
  "keep",
  "fill-placeholder",
]);

/**
 * 武器 08: Full template deck inspection (fonts, media, slide dimensions, element anchors).
 * Accepts either `inspectTemplateDeck({ pptxPath, outDir })` or `inspectTemplateDeck("path/to/deck.pptx", { outDir })`.
 */
export async function inspectTemplateDeck(arg, extraOpts = {}) {
  const { pptxPath, outDir } =
    typeof arg === "string"
      ? { pptxPath: arg, outDir: extraOpts?.outDir }
      : { pptxPath: arg?.pptxPath || arg?.path, outDir: arg?.outDir };
  if (!pptxPath) {
    throw new Error("inspectTemplateDeck requires a `pptxPath` string or `{ pptxPath, outDir }` object");
  }
  const absPptx = path.resolve(pptxPath);
  const deck = await ImportedPresentation.load(absPptx);
  const inspection = await deck.inspect();

  const fonts = new Set();
  const media = [];
  for (const [partName, buf] of deck._files.entries()) {
    if (partName.startsWith("ppt/media/")) {
      media.push({ partName, bytes: buf.length });
    } else if (/^ppt\/(slides|slideMasters|slideLayouts|theme)\/.*\.xml$/.test(partName)) {
      const xml = buf.toString("utf8");
      for (const m of xml.matchAll(/\btypeface="([^"+][^"]*)"/g)) {
        fonts.add(m[1]);
      }
    }
  }

  const manifest = {
    sourcePptx: path.basename(absPptx),
    slideSize: deck.slideSize,
    slideCount: deck.slides.count,
    fonts: [...fonts].sort(),
    mediaCount: media.length,
    media,
  };

  if (outDir) {
    const absOut = path.resolve(outDir);
    await fs.mkdir(absOut, { recursive: true });
    await fs.writeFile(
      path.join(absOut, "template-inspect.ndjson"),
      inspection.ndjson + "\n",
      "utf8"
    );
    await fs.writeFile(
      path.join(absOut, "template-manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
      "utf8"
    );
  }

  return { deck, manifest, inspection };
}

/**
 * 武器 09: Validates a `template-frame-map.json` BEFORE creating starter deck or editing.
 */
export function validateTemplatePlan({ map, inspection }) {
  const issues = [];
  if (!map || !Array.isArray(map.outputSlides) || map.outputSlides.length === 0) {
    return {
      status: "fail",
      issues: [{ severity: "fail", id: "empty-output-slides", message: "outputSlides must be a non-empty array" }],
    };
  }

  const slideByNo = new Map((inspection?.records || []).map((r) => [r.slide, r]));

  map.outputSlides.forEach((entry, idx) => {
    const expectedNo = idx + 1;
    if (entry.outputSlide !== expectedNo) {
      issues.push({
        severity: "fail",
        id: "non-sequential-output-slide",
        message: `Expected outputSlide ${expectedNo}, got ${entry.outputSlide}`,
      });
    }
    const srcRecord = slideByNo.get(entry.sourceSlide);
    if (!srcRecord) {
      issues.push({
        severity: "fail",
        id: "invalid-source-slide",
        message: `outputSlide ${entry.outputSlide} references nonexistent sourceSlide ${entry.sourceSlide}`,
      });
      return;
    }
    if (!entry.narrativeRole || !String(entry.narrativeRole).trim()) {
      issues.push({
        severity: "fail",
        id: "missing-narrative-role",
        message: `outputSlide ${entry.outputSlide} is missing narrativeRole`,
      });
    }

    const targets = Array.isArray(entry.editTargets) ? entry.editTargets : [];
    const targetedIds = new Set();
    for (const t of targets) {
      if (!ALLOWED_PLAN_ACTIONS.has(t.action)) {
        issues.push({
          severity: "fail",
          id: "invalid-edit-action",
          message: `Invalid action "${t.action}" on outputSlide ${entry.outputSlide}`,
        });
      }
      if (t.targetId) targetedIds.add(t.targetId);
    }

    // Check if source slide has placeholder-like text that wasn't planned in editTargets!
    for (const el of srcRecord.elements || []) {
      if (el.text && isPlaceholderText(el.text) && !targetedIds.has(el.id)) {
        issues.push({
          severity: "fail",
          id: "unhandled-placeholder",
          message: `Source slide ${entry.sourceSlide} element ${el.id} has placeholder "${el.text}" not covered in editTargets`,
        });
      }
    }
  });

  return {
    status: issues.some((i) => i.severity === "fail") ? "fail" : "pass",
    issues,
  };
}

/**
 * 武器 10: Losslessly clones & reorders selected `sourceSlide`s from a source `.pptx`
 * into a clean editable starter `.pptx` (preserving all masters, layouts, themes, media, and gradients!).
 */
export async function prepareStarterDeck({
  pptxPath,
  map,
  outPptxPath,
  targetLang,
  latinFont,
  eaFont,
}) {
  const { deck, inspection } = await inspectTemplateDeck({ pptxPath });
  const planCheck = validateTemplatePlan({ map, inspection });
  if (planCheck.status === "fail") {
    throw new Error(
      `Template plan validation failed:\n` +
        planCheck.issues.map((x) => `  - [${x.id}] ${x.message}`).join("\n")
    );
  }

  // Snapshot original slide XML & rels by 1-based sourceSlide number
  const origSlideSnapshots = new Map();
  for (const sl of deck._slides) {
    // Strip notesSlide relationship on cloned slides to avoid two duplicated slides sharing one notesSlide!
    const cleanRels = sl._rels.filter((r) => !String(r.type || "").endsWith("/notesSlide"));
    origSlideSnapshots.set(sl.slideNumber, {
      xml: sl._xml,
      rels: cleanRels,
    });
  }

  // Remove all old `ppt/slides/slide*.xml`, `ppt/slides/_rels/slide*.xml.rels`, and `ppt/notesSlides/*`
  for (const key of [...deck._files.keys()]) {
    if (
      /^ppt\/slides\/slide\d+\.xml$/.test(key) ||
      /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(key) ||
      key.startsWith("ppt/notesSlides/")
    ) {
      deck._files.delete(key);
    }
  }

  // Write newly cloned sequential slides `slide1.xml .. slideK.xml`
  const sortedPlan = [...map.outputSlides].sort((a, b) => a.outputSlide - b.outputSlide);
  sortedPlan.forEach((entry, idx) => {
    const newNo = idx + 1;
    const snap = origSlideSnapshots.get(entry.sourceSlide);
    deck._writeText(`ppt/slides/slide${newNo}.xml`, snap.xml);
    deck._writeText(
      `ppt/slides/_rels/slide${newNo}.xml.rels`,
      serializeRelsMap(snap.rels)
    );
  });

  // Update `ppt/_rels/presentation.xml.rels`
  const presRels = parseRelsMap(deck._readText("ppt/_rels/presentation.xml.rels")).filter(
    (r) => !String(r.type || "").endsWith("/slide")
  );
  let maxRelNum = 0;
  for (const r of presRels) {
    const m = String(r.id || "").match(/^rId(\d+)$/);
    if (m) maxRelNum = Math.max(maxRelNum, Number.parseInt(m[1], 10));
  }

  const newSldIdsXml = sortedPlan
    .map((_, idx) => {
      const newNo = idx + 1;
      const rId = `rId${++maxRelNum}`;
      presRels.push({
        id: rId,
        type: `${NS_R}/slide`,
        target: `slides/slide${newNo}.xml`,
      });
      return `<p:sldId id="${256 + idx}" r:id="${rId}"/>`;
    })
    .join("");

  deck._writeText("ppt/_rels/presentation.xml.rels", serializeRelsMap(presRels));

  // Update `ppt/presentation.xml` `<p:sldIdLst>`
  let presXml = deck._readText("ppt/presentation.xml");
  presXml = presXml.replace(
    /<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/,
    `<p:sldIdLst>${newSldIdsXml}</p:sldIdLst>`
  );
  deck._writeText("ppt/presentation.xml", presXml);

  // Update `[Content_Types].xml` slide & notes overrides
  let ctXml = deck._readText("[Content_Types].xml");
  ctXml = ctXml.replace(
    /<Override\b[^>]*\bPartName="\/ppt\/(?:slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml"[^>]*\/>/g,
    ""
  );
  const slideOverrides = sortedPlan
    .map(
      (_, idx) =>
        `<Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
    .join("");
  ctXml = ctXml.replace(/<\/Types>/, `${slideOverrides}</Types>`);
  deck._writeText("[Content_Types].xml", ctXml);

  // Garbage-collect unreferenced media/charts/tags from removed source slides!
  deck._gcUnreferencedPackageParts();

  // Rebuild clean ZIP buffer & reload as an `ImportedPresentation` ready for surgical in-place edits!
  const outEntries = [{ name: "[Content_Types].xml", data: deck._files.get("[Content_Types].xml") }];
  for (const [name, data] of deck._files.entries()) {
    if (name !== "[Content_Types].xml") outEntries.push({ name, data });
  }
  const starterBuf = buildZipBuffer(outEntries);
  const starterDeck = await ImportedPresentation.load(starterBuf);
  if (targetLang) {
    starterDeck.adaptForLanguage({ targetLang, latinFont, eaFont });
  }

  if (outPptxPath) {
    await starterDeck.save(outPptxPath);
  }

  return starterDeck;
}

/**
 * 武器 11: Anti-cheat template fidelity auditor.
 * Verifies slide dimensions match source, zero unresolved placeholders remain,
 * master/layout relationships are intact, and authoring scripts didn't use banned tools (`python-pptx`).
 */
export async function auditTemplateFidelity({
  sourcePptxPath,
  finalPptxPath,
  expectedSlideCount,
  authoringScriptPaths = [],
}) {
  const issues = [];
  const srcDeck = await ImportedPresentation.load(sourcePptxPath);
  const finDeck = await ImportedPresentation.load(finalPptxPath);

  if (
    srcDeck.slideSize.cxEmu !== finDeck.slideSize.cxEmu ||
    srcDeck.slideSize.cyEmu !== finDeck.slideSize.cyEmu
  ) {
    issues.push({
      severity: "fail",
      code: "slide_dimension_mismatch",
      message: `Slide EMU size changed from ${srcDeck.slideSize.cxEmu}x${srcDeck.slideSize.cyEmu} to ${finDeck.slideSize.cxEmu}x${finDeck.slideSize.cyEmu}`,
    });
  }

  if (expectedSlideCount !== undefined && finDeck.slides.count !== expectedSlideCount) {
    issues.push({
      severity: "fail",
      code: "slide_count_mismatch",
      message: `Expected ${expectedSlideCount} slides, found ${finDeck.slides.count}`,
    });
  }

  const finInspect = await finDeck.inspect();
  for (const sl of finInspect.records) {
    for (const el of sl.elements) {
      if (el.text && isPlaceholderText(el.text)) {
        issues.push({
          severity: "fail",
          code: "unresolved_placeholder",
          slide: sl.slide,
          elementId: el.id,
          message: `Slide ${sl.slide} (${el.id}) still contains unresolved placeholder: "${el.text}"`,
        });
      }
    }
  }

  for (const scriptPath of authoringScriptPaths) {
    const code = await fs.readFile(scriptPath, "utf8").catch(() => "");
    if (/\bfrom\s+pptx\s+import\b|\bimport\s+pptx\b/.test(code)) {
      issues.push({
        severity: "fail",
        code: "banned_python_pptx",
        file: scriptPath,
        message: `Banned python-pptx usage detected in ${scriptPath}`,
      });
    }
    if (/\bsoffice\b[\s\S]{0,100}--convert-to\s+pptx/i.test(code)) {
      issues.push({
        severity: "fail",
        code: "banned_libreoffice_pptx_mutation",
        file: scriptPath,
        message: `Banned LibreOffice PPTX mutation detected in ${scriptPath}`,
      });
    }
  }

  return {
    passed: !issues.some((i) => i.severity === "fail"),
    slideCount: finDeck.slides.count,
    slideSize: finDeck.slideSize,
    issues,
  };
}

function guessMimeFromExt(ext) {
  const e = String(ext || "").replace(/^\./, "").toLowerCase();
  if (e === "png") return "image/png";
  if (e === "jpg" || e === "jpeg") return "image/jpeg";
  if (e === "gif") return "image/gif";
  if (e === "webp") return "image/webp";
  if (e === "svg") return "image/svg+xml";
  if (e === "emf") return "image/x-emf";
  if (e === "wmf") return "image/x-wmf";
  if (e === "xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (e === "mp4") return "video/mp4";
  if (e === "mp3") return "audio/mpeg";
  return "application/octet-stream";
}

async function loadAnyDeckSource(src) {
  if (!src) throw new Error("assembleDeck received an empty source");
  if (src instanceof ImportedPresentation) {
    return ImportedPresentation.load(src.toPptxBuffer());
  }
  if (typeof src.toPptxBuffer === "function") {
    return ImportedPresentation.load(src.toPptxBuffer());
  }
  return ImportedPresentation.load(src);
}

function pickDefaultSlideLayoutTarget(baseDeck) {
  const layoutParts = [...baseDeck._files.keys()]
    .filter((k) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(k))
    .sort((a, b) => {
      const na = Number.parseInt(a.match(/(\d+)\.xml$/)?.[1] || "999", 10);
      const nb = Number.parseInt(b.match(/(\d+)\.xml$/)?.[1] || "999", 10);
      return na - nb;
    });
  if (layoutParts.length === 0) return "../slideLayouts/slideLayout1.xml";

  // Prefer a blank layout (name contains "Blank"/"空白" or zero `<p:ph`) so imported slides don't inherit unwanted master placeholders
  let bestPart = layoutParts[0];
  let bestScore = -1;
  for (const lp of layoutParts) {
    const xml = baseDeck._readText(lp);
    const cSldName = getAttr(xml.match(/<p:cSld\b[^>]*>/)?.[0] || "", "name") || "";
    const phCount = (xml.match(/<p:ph\b/g) || []).length;
    let score = 0;
    if (/blank|空白/i.test(cSldName)) score += 100;
    if (phCount === 0) score += 50;
    else score += Math.max(0, 20 - phCount * 5);
    if (score > bestScore) {
      bestScore = score;
      bestPart = lp;
    }
  }
  return `../slideLayouts/${path.posix.basename(bestPart)}`;
}

export function extractThemeColorMap(srcDeck, srcSlide) {
  let themeXml = "";
  let masterXml = "";

  const layoutRel = (srcSlide?._rels || []).find((r) => String(r.type || "").endsWith("/slideLayout"));
  if (layoutRel) {
    const layoutPath = resolvePosixPart(srcSlide.partPath, layoutRel.target);
    const layoutRelsPath = path.posix.join(
      path.posix.dirname(layoutPath),
      "_rels",
      `${path.posix.basename(layoutPath)}.rels`
    );
    const masterRel = parseRelsMap(srcDeck._readText(layoutRelsPath)).find((r) =>
      String(r.type || "").endsWith("/slideMaster")
    );
    if (masterRel) {
      const masterPath = resolvePosixPart(layoutPath, masterRel.target);
      masterXml = srcDeck._readText(masterPath);
      const masterRelsPath = path.posix.join(
        path.posix.dirname(masterPath),
        "_rels",
        `${path.posix.basename(masterPath)}.rels`
      );
      const themeRel = parseRelsMap(srcDeck._readText(masterRelsPath)).find((r) =>
        String(r.type || "").endsWith("/theme")
      );
      if (themeRel) {
        themeXml = srcDeck._readText(resolvePosixPart(masterPath, themeRel.target));
      }
    }
  }
  if (!themeXml) themeXml = srcDeck._readText("ppt/theme/theme1.xml");
  if (!masterXml) masterXml = srcDeck._readText("ppt/slideMasters/slideMaster1.xml");

  const clrScheme = themeXml.match(/<a:clrScheme\b[^>]*>([\s\S]*?)<\/a:clrScheme>/)?.[1] || "";
  const DEFAULT_OFFICE_SCHEME = {
    dk1: "000000",
    lt1: "FFFFFF",
    dk2: "1F497D",
    lt2: "EEECE1",
    accent1: "4F81BD",
    accent2: "C0504D",
    accent3: "9BBB59",
    accent4: "8064A2",
    accent5: "4BACC6",
    accent6: "F79646",
    hlink: "0000FF",
    folHlink: "800080",
  };

  const baseColors = { ...DEFAULT_OFFICE_SCHEME };
  const schemeSlots = [
    "dk1", "lt1", "dk2", "lt2",
    "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
    "hlink", "folHlink",
  ];
  let parsedCount = 0;
  for (const slot of schemeSlots) {
    const m = clrScheme.match(new RegExp(`<a:${slot}\\b[^>]*>([\\s\\S]*?)<\\/a:${slot}>`));
    if (!m) continue;
    const hex =
      m[1].match(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/)?.[1] ||
      m[1].match(/<a:sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/)?.[1];
    if (hex) {
      baseColors[slot] = hex.toUpperCase();
      parsedCount++;
    }
  }
  if (parsedCount === 0 && !clrScheme && !masterXml) {
    // Still return standard Office fallback scheme map so `<a:schemeClr>` recolor never silently no-ops
  }

  const clrMapTag = masterXml.match(/<p:clrMap\b[^>]*\/?>/)?.[0] || "";
  const mapAlias = (k, fallback) => getAttr(clrMapTag, k) || fallback;
  const resolved = { ...baseColors };
  const aliases = {
    bg1: mapAlias("bg1", "lt1"),
    tx1: mapAlias("tx1", "dk1"),
    bg2: mapAlias("bg2", "lt2"),
    tx2: mapAlias("tx2", "dk2"),
    accent1: mapAlias("accent1", "accent1"),
    accent2: mapAlias("accent2", "accent2"),
    accent3: mapAlias("accent3", "accent3"),
    accent4: mapAlias("accent4", "accent4"),
    accent5: mapAlias("accent5", "accent5"),
    accent6: mapAlias("accent6", "accent6"),
    hlink: mapAlias("hlink", "hlink"),
    folHlink: mapAlias("folHlink", "folHlink"),
  };
  for (const [alias, target] of Object.entries(aliases)) {
    if (baseColors[target]) resolved[alias] = baseColors[target];
  }
  return resolved;
}

function resolveForeignSchemeColors(slideXml, colorMap) {
  if (!colorMap) return slideXml;
  let out = slideXml.replace(
    /<a:schemeClr\b[^>]*\bval="([^"]+)"[^>]*\/>/g,
    (full, key) => (colorMap[key] ? `<a:srgbClr val="${colorMap[key]}"/>` : full)
  );
  out = out.replace(
    /<a:schemeClr\b[^>]*\bval="([^"]+)"[^>]*>([\s\S]*?)<\/a:schemeClr>/g,
    (full, key, inner) => (colorMap[key] ? `<a:srgbClr val="${colorMap[key]}">${inner}</a:srgbClr>` : full)
  );
  return out;
}

function scaleTagIntAttr(tagStr, attrName, factor, minVal = -Infinity) {
  return tagStr.replace(new RegExp(`(\\b${attrName}=")(-?\\d+)(")`), (_m, pre, num, post) => {
    const scaled = Math.round(Number.parseInt(num, 10) * factor);
    return `${pre}${Math.max(minVal, scaled)}${post}`;
  });
}

function scaleSlideXmlCoordinates(slideXml, scaleX, scaleY) {
  const scaleFont = (scaleX + scaleY) * 0.5;
  let out = slideXml;
  out = out.replace(/<a:(?:off|chOff)\b[^>]*>/g, (tag) => {
    let t = scaleTagIntAttr(tag, "x", scaleX);
    t = scaleTagIntAttr(t, "y", scaleY);
    return t;
  });
  out = out.replace(/<a:(?:ext|chExt)\b[^>]*>/g, (tag) => {
    let t = scaleTagIntAttr(tag, "cx", scaleX, 0);
    t = scaleTagIntAttr(t, "cy", scaleY, 0);
    return t;
  });
  out = out.replace(/<a:gridCol\b[^>]*>/g, (tag) => scaleTagIntAttr(tag, "w", scaleX, 0));
  out = out.replace(/<a:tr\b[^>]*>/g, (tag) => scaleTagIntAttr(tag, "h", scaleY, 0));
  out = out.replace(/<a:ln\b[^>]*>/g, (tag) => scaleTagIntAttr(tag, "w", scaleFont, 0));
  out = out.replace(/<a:(?:rPr|defRPr|endParaRPr)\b[^>]*>/g, (tag) => scaleTagIntAttr(tag, "sz", scaleFont, 100));
  out = out.replace(/<a:spcPts\b[^>]*>/g, (tag) => scaleTagIntAttr(tag, "val", scaleFont, 0));
  return out;
}

/**
 * Cross-PPTX Lossless Slide Assembler & Master Cloner (`assembleDeck`).
 *
 * Bridges Channel A (preserve untouched original slides XML) and Phase 1 -> Phase 2
 * (clone verified `masters.pptx` slides for strict in-place slot filling):
 * - Keeps slides from `base` 100% XML-lossless (e.g., untouched P01 cover & P20 back cover).
 * - Imports/clones slides from any other `.pptx` source (e.g., Phase-1 verified `masters.pptx`
 *   or newly built `Presentation`), validating aspect-ratio compatibility, auto-scaling mismatched
 *   same-aspect canvas dimensions (e.g., 10in -> 13.333in), materializing foreign `<a:schemeClr>`
 *   theme tokens into concrete `<a:srgbClr>` values, deduplicating media by SHA-256, and remapping
 *   charts/workbooks and `[Content_Types].xml` cleanly with zero dangling relationships.
 * - Returns a live `ImportedPresentation` ready for pure in-place slot filling (`getSlot`, `.text.set`, `.replace`, `.recolor`).
 */
export async function assembleDeck({
  base,
  sources = {},
  slides = [],
  outPptxPath,
  templateSources = null,
}) {
  if (!Array.isArray(slides) || slides.length === 0) {
    throw new Error("assembleDeck requires a non-empty `slides` array of `{ from, slide }` specs");
  }

  const loadedSources = new Map();
  for (const [key, src] of Object.entries(sources)) {
    loadedSources.set(key, await loadAnyDeckSource(src));
  }

  let baseKey = null;
  let baseDeck = null;
  if (typeof base === "string" && loadedSources.has(base)) {
    baseKey = base;
    baseDeck = await loadAnyDeckSource(sources[base]);
  } else if (base) {
    baseKey = "__base__";
    baseDeck = await loadAnyDeckSource(base);
    loadedSources.set(baseKey, baseDeck);
  } else {
    const firstKey = slides[0]?.from || Object.keys(sources)[0];
    if (!firstKey || !loadedSources.has(firstKey)) {
      throw new Error("assembleDeck could not resolve a base deck from `base` or `sources`");
    }
    baseKey = firstKey;
    baseDeck = await loadAnyDeckSource(sources[firstKey]);
  }

  const defaultLayoutTarget = pickDefaultSlideLayoutTarget(baseDeck);

  // Snapshot base slides BEFORE replacing `ppt/slides/slide*.xml`
  const baseSlideSnapshots = new Map();
  for (const sl of baseDeck._slides) {
    baseSlideSnapshots.set(sl.slideNumber, {
      xml: sl._xml,
      rels: sl._rels.filter((r) => !String(r.type || "").endsWith("/notesSlide") && !String(r.type || "").endsWith("/comments")),
    });
  }

  // Clear old slide parts & notes from base package
  for (const key of [...baseDeck._files.keys()]) {
    if (
      /^ppt\/slides\/slide\d+\.xml$/.test(key) ||
      /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(key) ||
      key.startsWith("ppt/notesSlides/")
    ) {
      baseDeck._files.delete(key);
    }
  }

  // Deduplicate imported media by SHA-256 so cloning a master 6 times does not bloat the ZIP 6x
  const importedMediaBySha = new Map();
  let foreignPartSeq = 1;

  const importForeignChart = (srcDeck, chartPartPath) => {
    const rawChartBuf = srcDeck._files.get(chartPartPath);
    if (!rawChartBuf) return null;
    while (baseDeck._files.has(`ppt/charts/ym_chart_${baseDeck._chartCounter}.xml`)) {
      baseDeck._chartCounter++;
    }
    const idx = baseDeck._chartCounter++;
    const newChartFile = `ym_chart_${idx}.xml`;
    const newChartPath = `ppt/charts/${newChartFile}`;
    baseDeck._files.set(newChartPath, Buffer.from(rawChartBuf));
    baseDeck._ensureContentTypeOverride(
      `/${newChartPath}`,
      "application/vnd.openxmlformats-officedocument.drawingml.chart+xml"
    );

    const srcChartRelsPath = path.posix.join(
      path.posix.dirname(chartPartPath),
      "_rels",
      `${path.posix.basename(chartPartPath)}.rels`
    );
    if (srcDeck._files.has(srcChartRelsPath)) {
      const srcChartRels = parseRelsMap(srcDeck._readText(srcChartRelsPath));
      const newChartRels = [];
      for (const cr of srcChartRels) {
        if (cr.targetMode === "External") {
          newChartRels.push(cr);
          continue;
        }
        const resolved = resolvePosixPart(chartPartPath, cr.target);
        const subBuf = srcDeck._files.get(resolved);
        if (!subBuf) continue;
        const ext = path.posix.extname(resolved).replace(/^\./, "").toLowerCase() || "bin";
        if (resolved.startsWith("ppt/embeddings/") || ext === "xlsx") {
          const wbFile = `ym_asm_wb_${idx}_${foreignPartSeq++}.${ext}`;
          baseDeck._files.set(`ppt/embeddings/${wbFile}`, Buffer.from(subBuf));
          baseDeck._ensureContentTypeDefault(ext, guessMimeFromExt(ext));
          newChartRels.push({ ...cr, target: `../embeddings/${wbFile}` });
        } else if (resolved.startsWith("ppt/charts/")) {
          const auxFile = `ym_asm_chartaux_${idx}_${foreignPartSeq++}.${ext}`;
          baseDeck._files.set(`ppt/charts/${auxFile}`, Buffer.from(subBuf));
          const ctMatch = srcDeck
            ._readText("[Content_Types].xml")
            .match(new RegExp(`<Override\\b[^>]*\\bPartName="/${resolved.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*\\bContentType="([^"]+)"`));
          if (ctMatch) {
            baseDeck._ensureContentTypeOverride(`/ppt/charts/${auxFile}`, ctMatch[1]);
          }
          newChartRels.push({ ...cr, target: auxFile });
        }
      }
      if (newChartRels.length > 0) {
        baseDeck._writeText(`ppt/charts/_rels/${newChartFile}.rels`, serializeRelsMap(newChartRels));
      }
    }
    return `../charts/${newChartFile}`;
  };

  const extractInheritedBgXml = (srcDeck, srcSlide) => {
    if (/<p:bg\b/.test(srcSlide._xml)) return "";
    const layoutRel = srcSlide._rels.find((r) => String(r.type || "").endsWith("/slideLayout"));
    if (!layoutRel) return "";
    const layoutPath = resolvePosixPart(srcSlide.partPath, layoutRel.target);
    const layoutXml = srcDeck._readText(layoutPath);
    const layoutBg = layoutXml.match(/<p:bg\b[\s\S]*?<\/p:bg>/)?.[0];
    if (layoutBg) return layoutBg;

    const layoutRelsPath = path.posix.join(
      path.posix.dirname(layoutPath),
      "_rels",
      `${path.posix.basename(layoutPath)}.rels`
    );
    const masterRel = parseRelsMap(srcDeck._readText(layoutRelsPath)).find((r) =>
      String(r.type || "").endsWith("/slideMaster")
    );
    if (!masterRel) return "";
    const masterPath = resolvePosixPart(layoutPath, masterRel.target);
    return srcDeck._readText(masterPath).match(/<p:bg\b[\s\S]*?<\/p:bg>/)?.[0] || "";
  };

  const applySrgbRecolorMap = (xmlStr, colorMap) => {
    if (!colorMap || typeof colorMap !== "object") return xmlStr;
    const hexEntries = [];
    const schemeMap = new Map();
    for (const [rawFrom, rawTo] of Object.entries(colorMap)) {
      const toHex = String(rawTo || "").replace(/^#/, "").trim().toUpperCase();
      if (!/^[0-9A-F]{6}$/.test(toHex)) continue;
      const fromKey = String(rawFrom || "").trim();
      const fromHex = fromKey.replace(/^#/, "").toUpperCase();
      if (/^[0-9A-F]{6}$/.test(fromHex)) {
        if (fromHex !== toHex) hexEntries.push([fromHex, toHex]);
      } else if (/^(?:dk1|lt1|dk2|lt2|bg1|bg2|tx1|tx2|accent[1-6]|hlink|folHlink|phClr)$/i.test(fromKey)) {
        schemeMap.set(fromKey.toLowerCase(), toHex);
      }
    }
    let out = xmlStr;
    if (schemeMap.size > 0) {
      out = out.replace(/<a:schemeClr\b[^>]*\bval="([^"]+)"[^>]*\/>/g, (full, key) => {
        const rep = schemeMap.get(String(key).toLowerCase());
        return rep ? `<a:srgbClr val="${rep}"/>` : full;
      });
      out = out.replace(/<a:schemeClr\b[^>]*\bval="([^"]+)"[^>]*>([\s\S]*?)<\/a:schemeClr>/g, (full, key, inner) => {
        const rep = schemeMap.get(String(key).toLowerCase());
        return rep ? `<a:srgbClr val="${rep}">${inner}</a:srgbClr>` : full;
      });
    }
    if (hexEntries.length > 0) {
      hexEntries.forEach(([fromHex], i) => {
        out = out.replace(new RegExp(`(<a:srgbClr\\b[^>]*\\bval=")${fromHex}(")`, "gi"), `$1__YM_BCLR_${i}__$2`);
      });
      hexEntries.forEach(([, toHex], i) => {
        out = out.replace(new RegExp(`__YM_BCLR_${i}__`, "g"), toHex);
      });
    }
    return out;
  };

  /**
   * Phase-2 Shell-Body Graft (`bodyFrom`):
   * Transplants interior elements from an already-verified Phase-1 master slide onto a
   * user-provided `.pptx` template slide (shell), stripping optional dummy shell placeholders
   * and optional foreign chrome outside `[bodyTop, bodyBottom]`, remapping all media/chart
   * relationships and OOXML shape IDs collision-free, while keeping every grafted `slot:*`
   * name, coordinate, and rotation 1:1 intact for `auditMasterSlotIntegrity`.
   */
  const graftBodyIntoShell = ({ shellXml, shellRels, bodyFrom, newNo }) => {
    const bFromKey = bodyFrom.from;
    const bSlideNo = Number(bodyFrom.slide);
    if (!bFromKey || !Number.isInteger(bSlideNo) || bSlideNo < 1) {
      throw new Error(`assembleDeck slide #${newNo} bodyFrom requires \`{ from, slide }\``);
    }
    const bDeck = loadedSources.get(bFromKey);
    if (!bDeck) throw new Error(`assembleDeck bodyFrom: unknown source key "${bFromKey}"`);
    const bSlide = bDeck._slides[bSlideNo - 1];
    if (!bSlide) {
      throw new Error(`assembleDeck bodyFrom: source "${bFromKey}" has no slide ${bSlideNo}`);
    }

    const baseCx = baseDeck.slideSize.cxEmu;
    const baseCy = baseDeck.slideSize.cyEmu;
    const bCx = bDeck.slideSize.cxEmu;
    const bCy = bDeck.slideSize.cyEmu;
    const baseAspect = baseCx / Math.max(1, baseCy);
    const bAspect = bCx / Math.max(1, bCy);
    if (Math.abs(bAspect - baseAspect) / baseAspect > 0.03) {
      throw new Error(
        `assembleDeck bodyFrom: incompatible aspect ratio between base (${baseAspect.toFixed(2)}:1) and "${bFromKey}" (${bAspect.toFixed(2)}:1)`
      );
    }

    // 1) Optionally strip named dummy placeholders from the template shell
    let nextShellXml = shellXml;
    const stripSet = new Set(Array.isArray(bodyFrom.stripShellNames) ? bodyFrom.stripShellNames : []);
    if (stripSet.size > 0) {
      const shellSpTrees = findTopLevelTagBlocks(nextShellXml, ["p:spTree"]);
      if (shellSpTrees.length > 0) {
        const spTree = shellSpTrees[0];
        const { header, body, footer } = extractInnerSpTreeContent(spTree.xml, "p:spTree");
        const shellBlocks = findTopLevelTagBlocks(body, ["p:sp", "p:pic", "p:graphicFrame", "p:cxnSp", "p:grpSp"]);
        const keptShellBlocks = shellBlocks.filter((blk) => {
          const cNvPr = blk.xml.match(/<p:cNvPr\b[^>]*>/)?.[0] || "";
          const nm = getAttr(cNvPr, "name") || "";
          return !stripSet.has(nm);
        });
        const rebuiltSpTree = `${header}${keptShellBlocks.map((b) => b.xml).join("")}${footer}`;
        nextShellXml = nextShellXml.slice(0, spTree.start) + rebuiltSpTree + nextShellXml.slice(spTree.end);
      }
    }

    // 2) Prepare normalized body source XML (scale to base canvas + apply explicit scheme-key recolor + materialize remaining scheme colors + hex recolor)
    let bXml = bSlide._xml;
    if (Math.abs(bCx - baseCx) / baseCx > 0.01 || Math.abs(bCy - baseCy) / baseCy > 0.01) {
      bXml = scaleSlideXmlCoordinates(bXml, baseCx / bCx, baseCy / bCy);
    }
    if (bodyFrom.recolor) {
      // Apply explicit scheme-key overrides (e.g. `{ accent1: "#FF2442" }`) BEFORE resolving schemeClr -> srgbClr
      const schemeOnly = {};
      for (const [k, v] of Object.entries(bodyFrom.recolor)) {
        if (/^(?:dk1|lt1|dk2|lt2|bg1|bg2|tx1|tx2|accent[1-6]|hlink|folHlink|phClr)$/i.test(String(k).trim())) {
          schemeOnly[k] = v;
        }
      }
      if (Object.keys(schemeOnly).length > 0) {
        bXml = applySrgbRecolorMap(bXml, schemeOnly);
      }
    }
    const bThemeColors = extractThemeColorMap(bDeck, bSlide);
    if (bThemeColors) {
      bXml = resolveForeignSchemeColors(bXml, bThemeColors);
    }
    if (bodyFrom.recolor) {
      bXml = applySrgbRecolorMap(bXml, bodyFrom.recolor);
    }

    const bSpTrees = findTopLevelTagBlocks(bXml, ["p:spTree"]);
    if (bSpTrees.length === 0) return { xml: nextShellXml, rels: shellRels };
    const { body: bTreeBody } = extractInnerSpTreeContent(bSpTrees[0].xml, "p:spTree");
    const bBlocks = findTopLevelTagBlocks(bTreeBody, ["p:sp", "p:pic", "p:graphicFrame", "p:cxnSp", "p:grpSp"]);

    const excludeSet = new Set(Array.isArray(bodyFrom.excludeNames) ? bodyFrom.excludeNames : []);
    const hasTopFilter = typeof bodyFrom.bodyTop === "number" && Number.isFinite(bodyFrom.bodyTop);
    const hasBotFilter = typeof bodyFrom.bodyBottom === "number" && Number.isFinite(bodyFrom.bodyBottom);
    const keptBodyBlocks = [];
    for (const blk of bBlocks) {
      const cNvPr = blk.xml.match(/<p:cNvPr\b[^>]*>/)?.[0] || "";
      const nm = getAttr(cNvPr, "name") || "";
      if (excludeSet.has(nm) || /^decor:(?:chrome|header|footer|logo|bg_chrome)(?:[:_-]|$)/i.test(nm)) {
        continue;
      }
      if (hasTopFilter || hasBotFilter) {
        const box = parseXfrmEmu(blk.xml);
        if (box) {
          const cyPx = emuToPx(box.y + box.cy * 0.5);
          if (hasTopFilter && cyPx < bodyFrom.bodyTop) continue;
          if (hasBotFilter && cyPx > bodyFrom.bodyBottom) continue;
        }
      }
      keptBodyBlocks.push(blk.xml);
    }
    if (keptBodyBlocks.length === 0) return { xml: nextShellXml, rels: shellRels };

    let graftedXml = keptBodyBlocks.join("");

    // 3) Find max existing shape id & rel id on shell so grafted shapes & rels never collide
    let maxShapeId = 1;
    for (const m of nextShellXml.matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)) {
      maxShapeId = Math.max(maxShapeId, Number.parseInt(m[1], 10) || 1);
    }
    graftedXml = graftedXml.replace(/(<p:cNvPr\b[^>]*\bid=")(\d+)(")/g, (_, pre, _oldId, post) => {
      maxShapeId += 1;
      return `${pre}${maxShapeId}${post}`;
    });

    const nextRels = shellRels.map((r) => ({ ...r }));
    let maxRelId = 0;
    for (const r of nextRels) {
      const m = String(r.id || "").match(/^rId(\d+)$/);
      if (m) maxRelId = Math.max(maxRelId, Number.parseInt(m[1], 10));
    }

    // Collect only relationship IDs actually referenced inside the grafted body blocks
    const referencedRids = new Set();
    for (const rm of graftedXml.matchAll(/\br:(?:embed|id|link)="(rId\d+)"/g)) {
      referencedRids.add(rm[1]);
    }
    const bRelById = new Map(bSlide._rels.map((r) => [r.id, r]));
    const ridRemap = [];
    for (const oldRid of referencedRids) {
      const r = bRelById.get(oldRid);
      if (!r) continue;
      const type = String(r.type || "");
      if (type.endsWith("/slideLayout") || type.endsWith("/notesSlide") || type.endsWith("/comments")) continue;
      const newRid = `rId${++maxRelId}`;
      if (r.targetMode === "External") {
        nextRels.push({ ...r, id: newRid });
        ridRemap.push([oldRid, newRid]);
        continue;
      }
      const resolvedPart = resolvePosixPart(bSlide.partPath, r.target);
      if (type.endsWith("/image") || type.endsWith("/media") || type.endsWith("/audio") || type.endsWith("/video")) {
        const mediaBuf = bDeck._files.get(resolvedPart);
        if (!mediaBuf) continue;
        const ext = path.posix.extname(resolvedPart).replace(/^\./, "").toLowerCase() || "png";
        const sha = `${ext}:${createHash("sha256").update(mediaBuf).digest("hex")}`;
        let newMediaFile = importedMediaBySha.get(sha);
        if (!newMediaFile) {
          newMediaFile = baseDeck._allocatePackageMedia({
            bytes: mediaBuf,
            ext: `.${ext}`,
            contentType: guessMimeFromExt(ext),
          });
          importedMediaBySha.set(sha, newMediaFile);
        }
        nextRels.push({ ...r, id: newRid, target: `../media/${newMediaFile}` });
        ridRemap.push([oldRid, newRid]);
      } else if (type.endsWith("/chart")) {
        const newChartTarget = importForeignChart(bDeck, resolvedPart);
        if (newChartTarget) {
          nextRels.push({ ...r, id: newRid, target: newChartTarget });
          ridRemap.push([oldRid, newRid]);
        }
      } else {
        const otherBuf = bDeck._files.get(resolvedPart);
        if (otherBuf) {
          const ext = path.posix.extname(resolvedPart).replace(/^\./, "").toLowerCase() || "xml";
          const dirName = path.posix.dirname(resolvedPart);
          const auxName = `ym_asm_b_${newNo}_${foreignPartSeq++}.${ext}`;
          const newPart = path.posix.join(dirName, auxName);
          baseDeck._files.set(newPart, Buffer.from(otherBuf));
          nextRels.push({ ...r, id: newRid, target: path.posix.relative("ppt/slides", newPart) });
          ridRemap.push([oldRid, newRid]);
        }
      }
    }

    // Two-pass sentinel rId replacement avoids `rId2 -> rId5` colliding with `rId5 -> rId8`
    ridRemap.forEach(([oldRid], i) => {
      graftedXml = graftedXml.replace(
        new RegExp(`(\\br:(?:embed|id|link)=")${oldRid}(")`, "g"),
        `$1__YM_BRID_${i}__$2`
      );
    });
    ridRemap.forEach(([, newRid], i) => {
      graftedXml = graftedXml.replace(new RegExp(`__YM_BRID_${i}__`, "g"), newRid);
    });

    const closeIdx = nextShellXml.lastIndexOf("</p:spTree>");
    if (closeIdx >= 0) {
      nextShellXml = nextShellXml.slice(0, closeIdx) + graftedXml + nextShellXml.slice(closeIdx);
    }
    return { xml: nextShellXml, rels: nextRels };
  };

  const explicitTplSourceSet = Array.isArray(templateSources) ? new Set(templateSources) : null;
  const assembledTplFingerprints = [];
  const baseIsExternalTpl = isExternalTemplateZip(baseDeck._files);

  // Build sequential slides `slide1.xml .. slideN.xml`
  slides.forEach((spec, idx) => {
    const newNo = idx + 1;
    const fromKey = spec.from || baseKey;
    const srcSlideNo = Number(spec.slide);
    if (!Number.isInteger(srcSlideNo) || srcSlideNo < 1) {
      throw new Error(`assembleDeck slide entry #${newNo} requires a positive integer \`slide\` (got ${spec.slide})`);
    }

    let slideXml = "";
    let remappedRels = [];

    if (fromKey === baseKey) {
      const snap = baseSlideSnapshots.get(srcSlideNo);
      if (!snap) {
        throw new Error(`assembleDeck: base source "${baseKey}" has no slide ${srcSlideNo}`);
      }
      slideXml = snap.xml;
      remappedRels = snap.rels.map((r) => ({ ...r }));
    } else {
      const srcDeck = loadedSources.get(fromKey);
      if (!srcDeck) {
        throw new Error(`assembleDeck: unknown source key "${fromKey}"`);
      }
      const srcSlide = srcDeck._slides[srcSlideNo - 1];
      if (!srcSlide) {
        throw new Error(`assembleDeck: source "${fromKey}" has no slide ${srcSlideNo} (has ${srcDeck._slides.length})`);
      }

      // Aspect-ratio guard & automatic same-aspect canvas scaling (e.g. legacy 10x5.625in -> 13.333x7.5in)
      const baseCx = baseDeck.slideSize.cxEmu;
      const baseCy = baseDeck.slideSize.cyEmu;
      const srcCx = srcDeck.slideSize.cxEmu;
      const srcCy = srcDeck.slideSize.cyEmu;
      const baseAspect = baseCx / Math.max(1, baseCy);
      const srcAspect = srcCx / Math.max(1, srcCy);
      if (Math.abs(srcAspect - baseAspect) / baseAspect > 0.03) {
        throw new Error(
          `assembleDeck: incompatible slide aspect ratio between base (${baseDeck.slideSize.width}x${baseDeck.slideSize.height}, ${baseAspect.toFixed(2)}:1) and source "${fromKey}" (${srcDeck.slideSize.width}x${srcDeck.slideSize.height}, ${srcAspect.toFixed(2)}:1)`
        );
      }

      slideXml = srcSlide._xml;
      const inheritedBg = extractInheritedBgXml(srcDeck, srcSlide);
      if (inheritedBg && !/<p:bg\b/.test(slideXml)) {
        slideXml = slideXml.replace(/<p:cSld\b([^>]*)>/, `<p:cSld$1>${inheritedBg}`);
      }
      if (Math.abs(srcCx - baseCx) / baseCx > 0.01 || Math.abs(srcCy - baseCy) / baseCy > 0.01) {
        slideXml = scaleSlideXmlCoordinates(slideXml, baseCx / srcCx, baseCy / srcCy);
      }
      // Materialize foreign theme `<a:schemeClr>` into concrete `<a:srgbClr>` so cross-theme merges never shift colors
      const foreignColorMap = extractThemeColorMap(srcDeck, srcSlide);
      if (foreignColorMap) {
        slideXml = resolveForeignSchemeColors(slideXml, foreignColorMap);
      }

      let hasLayoutRel = false;
      for (const r of srcSlide._rels) {
        const type = String(r.type || "");
        if (type.endsWith("/notesSlide") || type.endsWith("/comments")) continue;
        if (type.endsWith("/slideLayout")) {
          remappedRels.push({ ...r, target: defaultLayoutTarget });
          hasLayoutRel = true;
          continue;
        }
        if (r.targetMode === "External") {
          remappedRels.push({ ...r });
          continue;
        }

        const resolvedPart = resolvePosixPart(srcSlide.partPath, r.target);
        if (type.endsWith("/image") || type.endsWith("/media") || type.endsWith("/audio") || type.endsWith("/video")) {
          const mediaBuf = srcDeck._files.get(resolvedPart);
          if (!mediaBuf) continue;
          const ext = path.posix.extname(resolvedPart).replace(/^\./, "").toLowerCase() || "png";
          const sha = `${ext}:${createHash("sha256").update(mediaBuf).digest("hex")}`;
          let newMediaFile = importedMediaBySha.get(sha);
          if (!newMediaFile) {
            newMediaFile = baseDeck._allocatePackageMedia({
              bytes: mediaBuf,
              ext: `.${ext}`,
              contentType: guessMimeFromExt(ext),
            });
            importedMediaBySha.set(sha, newMediaFile);
          }
          remappedRels.push({ ...r, target: `../media/${newMediaFile}` });
          continue;
        }

        if (type.endsWith("/chart")) {
          const newChartTarget = importForeignChart(srcDeck, resolvedPart);
          if (newChartTarget) {
            remappedRels.push({ ...r, target: newChartTarget });
          }
          continue;
        }

        // Copy any other referenced internal binary/xml part cleanly to prevent dangling rels
        const otherBuf = srcDeck._files.get(resolvedPart);
        if (otherBuf) {
          const ext = path.posix.extname(resolvedPart).replace(/^\./, "").toLowerCase() || "xml";
          const dirName = path.posix.dirname(resolvedPart);
          const auxName = `ym_asm_${newNo}_${foreignPartSeq++}.${ext}`;
          const newPart = path.posix.join(dirName, auxName);
          baseDeck._files.set(newPart, Buffer.from(otherBuf));
          const relTarget = path.posix.relative("ppt/slides", newPart);
          remappedRels.push({ ...r, target: relTarget });
        }
      }

      if (!hasLayoutRel) {
        let maxR = 0;
        for (const rr of remappedRels) {
          const mm = String(rr.id || "").match(/^rId(\d+)$/);
          if (mm) maxR = Math.max(maxR, Number.parseInt(mm[1], 10));
        }
        remappedRels.push({
          id: `rId${maxR + 1}`,
          type: `${NS_R}/slideLayout`,
          target: defaultLayoutTarget,
        });
      }
    }

    if (spec.bodyFrom) {
      const grafted = graftBodyIntoShell({
        shellXml: slideXml,
        shellRels: remappedRels,
        bodyFrom: spec.bodyFrom,
        newNo,
      });
      slideXml = grafted.xml;
      remappedRels = grafted.rels;
    } else {
      const srcDeckObj = fromKey === baseKey ? baseDeck : loadedSources.get(fromKey);
      const isTplSource = explicitTplSourceSet
        ? explicitTplSourceSet.has(fromKey)
        : fromKey === baseKey
          ? baseIsExternalTpl
          : Boolean(srcDeckObj && isExternalTemplateZip(srcDeckObj._files));
      const inheritedRec = srcDeckObj?._initialTplFingerprints?.get(srcSlideNo) || null;
      if (isTplSource || inheritedRec) {
        const fp = computeSlideGeometryFingerprint(slideXml);
        if (fp) {
          assembledTplFingerprints.push({
            slide: newNo,
            fp,
            hadEditableText: inheritedRec ? inheritedRec.hadEditableText : slideHasEditableTextChars(slideXml),
            from: fromKey,
            srcSlide: srcSlideNo,
          });
        }
      }
    }

    baseDeck._writeText(`ppt/slides/slide${newNo}.xml`, slideXml);
    baseDeck._writeText(`ppt/slides/_rels/slide${newNo}.xml.rels`, serializeRelsMap(remappedRels));
  });

  // Update `ppt/_rels/presentation.xml.rels`
  const presRels = parseRelsMap(baseDeck._readText("ppt/_rels/presentation.xml.rels")).filter(
    (r) => !String(r.type || "").endsWith("/slide")
  );
  let maxRelNum = 0;
  for (const r of presRels) {
    const m = String(r.id || "").match(/^rId(\d+)$/);
    if (m) maxRelNum = Math.max(maxRelNum, Number.parseInt(m[1], 10));
  }

  const newSldIdsXml = slides
    .map((_, idx) => {
      const newNo = idx + 1;
      const rId = `rId${++maxRelNum}`;
      presRels.push({
        id: rId,
        type: `${NS_R}/slide`,
        target: `slides/slide${newNo}.xml`,
      });
      return `<p:sldId id="${256 + idx}" r:id="${rId}"/>`;
    })
    .join("");

  baseDeck._writeText("ppt/_rels/presentation.xml.rels", serializeRelsMap(presRels));

  let presXml = baseDeck._readText("ppt/presentation.xml");
  presXml = presXml.replace(
    /<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/,
    `<p:sldIdLst>${newSldIdsXml}</p:sldIdLst>`
  );
  baseDeck._writeText("ppt/presentation.xml", presXml);

  let ctXml = baseDeck._readText("[Content_Types].xml");
  ctXml = ctXml.replace(
    /<Override\b[^>]*\bPartName="\/ppt\/(?:slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml"[^>]*\/>/g,
    ""
  );
  const slideOverrides = slides
    .map(
      (_, idx) =>
        `<Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
    .join("");
  ctXml = ctXml.replace(/<\/Types>/, `${slideOverrides}</Types>`);
  baseDeck._writeText("[Content_Types].xml", ctXml);

  if (assembledTplFingerprints.length > 0) {
    baseDeck._writeText(TPL_FINGERPRINTS_PART, serializeTplFingerprintsXml(assembledTplFingerprints));
    baseDeck._ensureContentTypeDefault("xml", "application/xml");
  } else {
    baseDeck._files.delete(TPL_FINGERPRINTS_PART);
  }

  baseDeck._gcUnreferencedPackageParts();

  const outEntries = [{ name: "[Content_Types].xml", data: baseDeck._files.get("[Content_Types].xml") }];
  for (const [name, data] of baseDeck._files.entries()) {
    if (name !== "[Content_Types].xml") outEntries.push({ name, data });
  }
  const assembledBuf = buildZipBuffer(outEntries);

  if (outPptxPath) {
    const absOut = path.resolve(outPptxPath);
    await fs.mkdir(path.dirname(absOut), { recursive: true });
    await fs.writeFile(absOut, assembledBuf);
  }

  return ImportedPresentation.load(assembledBuf);
}

function parseRotationDegFromXml(blockXml) {
  const xfrmTag = blockXml.match(/<(?:a|p):xfrm\b[^>]*>/)?.[0] || "";
  const rotRaw = getAttr(xfrmTag, "rot");
  if (!rotRaw) return 0;
  let deg = (Number.parseInt(rotRaw, 10) || 0) / 60000;
  deg = ((deg % 360) + 360) % 360;
  if (deg > 180) deg -= 360;
  return Number(deg.toFixed(2));
}

/**
 * Phase-1 -> Phase-2 Structural Immutability Auditor (`auditMasterSlotIntegrity`).
 * Enforces that Phase-2 content filling did NOT destroy Phase-1 verified master structure:
 * - Image slot count must NOT drop below master's image slot count (blocks silently replacing photos with text boxes!).
 * - All semantic `slot:*` named nodes from the master must remain intact.
 * - Rotated `slot:*` or image frames (`|rot| >= 2 deg`) must NOT flip sign or drift beyond tolerance.
 */
export async function auditMasterSlotIntegrity({
  masterPptxPath,
  finalPptxPath,
  slideMap = [],
  angleToleranceDeg = 3,
}) {
  const masterDeck = await loadAnyDeckSource(masterPptxPath);
  const finalDeck = await loadAnyDeckSource(finalPptxPath);

  const mappings = Array.isArray(slideMap)
    ? slideMap
    : Object.entries(slideMap || {}).map(([s, m]) => ({ slide: Number(s), masterSlide: Number(m) }));

  // Block silent partial audit bypass when slideMap is omitted on mismatched slide counts (e.g. 5 masters vs 18 final slides)
  if (mappings.length === 0 && masterDeck._slides.length !== finalDeck._slides.length) {
    return {
      passed: false,
      checkedSlides: 0,
      issues: [
        {
          severity: "fail",
          code: "missing_master_slide_map",
          masterSlideCount: masterDeck._slides.length,
          finalSlideCount: finalDeck._slides.length,
          message: `Final deck has ${finalDeck._slides.length} slide(s) while master has ${masterDeck._slides.length} — pass explicit \`slideMap\` (--master-map) so no slides bypass master slot audit`,
        },
      ],
    };
  }

  // Default 1:1 mapping ONLY when slideMap omitted and slide counts strictly match
  const effectiveMap =
    mappings.length > 0
      ? mappings
      : masterDeck._slides.map((_, i) => ({ slide: i + 1, masterSlide: i + 1 }));

  const issues = [];
  for (const { slide, masterSlide } of effectiveMap) {
    const mSlide = masterDeck._slides[masterSlide - 1];
    const fSlide = finalDeck._slides[slide - 1];
    if (!mSlide) {
      issues.push({
        severity: "fail",
        code: "invalid_master_slide_ref",
        slide,
        masterSlide,
        message: `Slide ${slide} references nonexistent masterSlide ${masterSlide}`,
      });
      continue;
    }
    if (!fSlide) {
      issues.push({
        severity: "fail",
        code: "missing_final_slide",
        slide,
        masterSlide,
        message: `Final deck is missing slide ${slide} mapped from masterSlide ${masterSlide}`,
      });
      continue;
    }

    const mPics = mSlide._elements.filter((e) => e.kind === "image" || e.hasImageFill);
    const fPics = fSlide._elements.filter((e) => e.kind === "image" || e.hasImageFill);
    if (fPics.length < mPics.length) {
      issues.push({
        severity: "fail",
        code: "master_image_slot_dropped",
        slide,
        masterSlide,
        masterImageCount: mPics.length,
        finalImageCount: fPics.length,
        message: `Slide ${slide} dropped image slot(s) from verified master #${masterSlide} (${fPics.length} < ${mPics.length}); Phase 2 must NOT replace photo slots with text boxes`,
      });
    }

    const fByName = new Map(fSlide._elements.map((e) => [e.name, e]));
    for (const mEl of mSlide._elements) {
      const mRot = parseRotationDegFromXml(mEl._rawXml || "");
      const isNamedSlot = /^slot[:_-]/i.test(mEl.name || "");
      if (isNamedSlot && !fByName.has(mEl.name)) {
        issues.push({
          severity: "fail",
          code: "master_named_slot_missing",
          slide,
          masterSlide,
          slot: mEl.name,
          message: `Slide ${slide} is missing required master slot "${mEl.name}" from master #${masterSlide}`,
        });
        continue;
      }
      const fMatch = fByName.get(mEl.name);
      if (fMatch && Math.abs(mRot) >= 2) {
        const fRot = parseRotationDegFromXml(fMatch._rawXml || "");
        const diff = Math.abs(mRot - fRot);
        if (diff > angleToleranceDeg) {
          issues.push({
            severity: "fail",
            code: "master_rotation_drifted",
            slide,
            masterSlide,
            slot: mEl.name,
            masterRotationDeg: mRot,
            finalRotationDeg: fRot,
            message: `Slide ${slide} element "${mEl.name}" rotation drifted from master #${masterSlide} (${mRot}° -> ${fRot}°)`,
          });
        }
      }
      // Enforce slot geometry invariance (blocks shrinking a hero photo slot to a tiny 20x20 corner stamp or collapsing/dragging text slots)
      if (isNamedSlot && fMatch && mEl.position && fMatch.position) {
        const mp = mEl.position;
        const fp = fMatch.position;
        const mCx = mp.left + mp.width * 0.5;
        const mCy = mp.top + mp.height * 0.5;
        const fCx = fp.left + fp.width * 0.5;
        const fCy = fp.top + fp.height * 0.5;
        const centerDrift = Math.hypot(fCx - mCx, fCy - mCy);
        if (mEl.kind === "image" || mEl.hasImageFill) {
          const wRatio = fp.width / Math.max(1, mp.width);
          const hRatio = fp.height / Math.max(1, mp.height);
          if (wRatio < 0.75 || wRatio > 1.35 || hRatio < 0.75 || hRatio > 1.35 || centerDrift > 40) {
            issues.push({
              severity: "fail",
              code: "master_image_slot_geometry_drifted",
              slide,
              masterSlide,
              slot: mEl.name,
              wRatio: Number(wRatio.toFixed(2)),
              hRatio: Number(hRatio.toFixed(2)),
              centerDriftPx: Math.round(centerDrift),
              message: `Slide ${slide} image slot "${mEl.name}" drifted from master #${masterSlide} geometry (scale ${wRatio.toFixed(2)}x/${hRatio.toFixed(2)}x, center drift ${Math.round(centerDrift)}px)`,
            });
          }
        } else {
          const areaRatio = (fp.width * fp.height) / Math.max(1, mp.width * mp.height);
          if (areaRatio < 0.4 || centerDrift > 120) {
            issues.push({
              severity: "fail",
              code: "master_text_slot_geometry_drifted",
              slide,
              masterSlide,
              slot: mEl.name,
              areaRatio: Number(areaRatio.toFixed(2)),
              centerDriftPx: Math.round(centerDrift),
              message: `Slide ${slide} text slot "${mEl.name}" drifted from master #${masterSlide} geometry (area ratio ${areaRatio.toFixed(2)}, center drift ${Math.round(centerDrift)}px)`,
            });
          }
        }
      }

      // Guard against Phase-2 forgetting to replace a Phase-1 text slot (`unchanged_slot_leak`).
      // Excludes short structural labels ("01", "VS", "Q1", "STEP 1") and explicit `slot:fixed_*` slots to avoid false positives.
      if (
        isNamedSlot &&
        fMatch &&
        mEl.kind !== "image" &&
        !mEl.hasImageFill &&
        !/^slot[:_-]fixed(?:[:_-]|$)/i.test(mEl.name || "")
      ) {
        const mText = extractPlainTextFromXml(mEl._rawXml || "").replace(/\s+/g, " ").trim();
        const fText = extractPlainTextFromXml(fMatch._rawXml || "").replace(/\s+/g, " ").trim();
        if (mText && fText && mText === fText) {
          const compact = mText.replace(/\s+/g, "");
          const cjkCount = (compact.match(/[\u4e00-\u9fff]/g) || []).length;
          const looksPlaceholder =
            isPlaceholderText(mText) ||
            /(?:占位|待填|示例文案|主标题|副标题|核心结论一句话|正文内容|Sample Title|Sample Subtitle|Placeholder Copy|Slot Copy|Key Takeaway Copy|Lorem|TBD|XXX)/i.test(mText);
          if (looksPlaceholder || cjkCount >= 6 || compact.length >= 14) {
            issues.push({
              severity: "fail",
              code: "unchanged_slot_leak",
              slide,
              masterSlide,
              slot: mEl.name,
              text: mText.slice(0, 48),
              message: `Slide ${slide} text slot "${mEl.name}" is still identical to Phase-1 master #${masterSlide} ("${mText.slice(0, 36)}") — replace it in Phase 2 or rename to slot:fixed_* if intentionally constant`,
            });
          }
        }
      }
    }
  }

  return {
    passed: !issues.some((i) => i.severity === "fail"),
    checkedSlides: effectiveMap.length,
    issues,
  };
}
