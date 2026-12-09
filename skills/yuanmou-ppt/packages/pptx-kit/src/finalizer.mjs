// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
// Milestone M3 (Weapons 14–19): 5-Gate Atomic Finalizer (`finalizeDeck`)

import fs from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { emuToPx } from "./units.mjs";
import { rotatedBoundingBox } from "./geometry.mjs";
import { buildPptxBuffer } from "./package-builder.mjs";
import { readZipBuffer } from "./xml.mjs";
import {
  computeSlideGeometryFingerprint,
  parseTplFingerprintsXml,
  TPL_FINGERPRINTS_PART,
} from "./deck-surgery.mjs";

// ============================================================================
// Weapon 19: Chinese & English Anti-AI-Slop Lexicon
// ============================================================================
export const CHINESE_AI_SLOP_PATTERNS = Object.freeze([
  { id: "slop_not_x_but_y_zh", re: /不是[^，。；\n]{1,24}[，,\s]+而是/g, label: "AI对比句式「不是…而是…」" },
  { id: "slop_not_x_but_y_en", re: /\bnot\s+(?:just|merely|only)\b[\s\S]{1,36}\bbut\s+(?:also|rather)\b/gi, label: "AI contrast cliché 'not just ... but'" },
  { id: "slop_jargon_funeng", re: /(?:深度赋能|全面赋能|双向赋能|生态闭环|闭环生态|核心抓手|打出组合拳|底层逻辑重构|开启新篇章|重塑新格局)/g, label: "空洞AI黑话套词" },
  {
    id: "slop_jargon_en",
    re: /\b(?:game[-\s]changer|paradigm\s+shift|synergistic\s+ecosystem|unlock\s+new\s+horizons|unlock\s+seamless|delve\s+into|rich\s+tapestry|testament\s+to\s+the|in\s+today['’]s\s+fast-paced\s+world)\b/gi,
    label: "Generic English AI buzzword cliché",
  },
  { id: "slop_emdash_abuse", re: /——[\s\S]{1,40}——/g, label: "单段重复破折号连接" },
  { id: "slop_bullet_chain", re: /[^\s•·]+[ \t]*[•·][ \t]*[^\s•·]+[ \t]*[•·][ \t]*[^\s•·]+/g, label: "行内假圆点串词(A • B • C)" },
  { id: "client_placeholder_leak", re: /\[待补充[^\]]*\]|【待补充[^】]*】|待补数据|\b(?:TBD|TODO|Lorem\s+ipsum)\b|XXX%/gi, label: "面向客户页内遗留待补占位符" },
]);

function decodeXml(str) {
  return String(str || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function getAttr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? decodeXml(m[1]) : undefined;
}

function resolvePosixTarget(basePart, relTarget) {
  if (!relTarget) return "";
  const cleanTarget = relTarget.split("#")[0];
  if (!cleanTarget) return basePart;
  if (cleanTarget.startsWith("/")) return cleanTarget.replace(/^\/+/, "");
  const dir = basePart ? path.posix.dirname(basePart) : "";
  return path.posix.normalize(path.posix.join(dir, cleanTarget));
}

/**
 * Extracts direct child tag names of balanced `<parentTag>...</parentTag>` blocks.
 */
function checkSequenceOrder(xml, parentTag, orderRanks, partName, issues) {
  const escapedParent = parentTag.replace(":", "\\:");
  const blockRe = new RegExp(`<${escapedParent}\\b[^>]*>([\\s\\S]*?)<\\/${escapedParent}>`, "g");
  let m;
  while ((m = blockRe.exec(xml)) !== null) {
    const inner = m[1];
    // Scan only depth-0 child tags inside `inner`
    const tokRe = /<(\/?)([a-zA-Z0-9]+:[a-zA-Z0-9]+)\b[^>]*?(\/?)>/g;
    let depth = 0;
    let maxRankSeen = -1;
    let maxTagSeen = "";
    let tm;
    while ((tm = tokRe.exec(inner)) !== null) {
      const isClose = tm[1] === "/";
      const tagName = tm[2];
      const selfClose = tm[3] === "/";
      if (isClose) {
        depth = Math.max(0, depth - 1);
        continue;
      }
      if (depth === 0) {
        const rank = orderRanks[tagName];
        if (rank !== undefined) {
          if (rank < maxRankSeen) {
            issues.push({
              gate: "package_integrity",
              severity: "fail",
              code: "ooxml_element_order_violation",
              part: partName,
              message: `In <${parentTag}> (${partName}), <${tagName}> appeared after <${maxTagSeen}> (violates ECMA-376 particle sequence)`,
            });
            break;
          }
          maxRankSeen = rank;
          maxTagSeen = tagName;
        }
      }
      if (!selfClose) depth++;
    }
  }
}

const DLBLS_ORDER = Object.freeze({
  "c:dLbl": 1,
  "c:delete": 2,
  "c:numFmt": 3,
  "c:spPr": 4,
  "c:txPr": 5,
  "c:dLblPos": 6,
  "c:showLegendKey": 7,
  "c:showVal": 8,
  "c:showCatName": 9,
  "c:showSerName": 10,
  "c:showPercent": 11,
  "c:showBubbleSize": 12,
  "c:separator": 13,
  "c:showLeaderLines": 14,
  "c:leaderLines": 15,
  "c:extLst": 16,
});

const SPPR_ORDER = Object.freeze({
  "a:xfrm": 1,
  "a:custGeom": 2,
  "a:prstGeom": 2,
  "a:noFill": 3,
  "a:solidFill": 3,
  "a:gradFill": 3,
  "a:blipFill": 3,
  "a:pattFill": 3,
  "a:grpFill": 3,
  "a:ln": 4,
  "a:effectLst": 5,
  "a:effectDag": 5,
  "a:scene3d": 6,
  "a:sp3d": 7,
  "a:extLst": 8,
});

// ============================================================================
// Gate 1: Package Safety, Relationships & ECMA-376 Child Sequence
// ============================================================================
function runGate1PackageIntegrity(zipMap) {
  const issues = [];
  for (const reqPart of ["[Content_Types].xml", "_rels/.rels", "ppt/presentation.xml"]) {
    if (!zipMap.has(reqPart)) {
      issues.push({
        gate: "package_integrity",
        severity: "fail",
        code: "missing_required_part",
        part: reqPart,
        message: `Missing mandatory OpenXML part: ${reqPart}`,
      });
    }
  }
  if (issues.length > 0) return issues;

  for (const [partName, buf] of zipMap.entries()) {
    if (!partName.endsWith(".xml") && !partName.endsWith(".rels")) continue;
    const xml = buf.toString("utf8");

    // DTD / XXE security gate
    if (/<!DOCTYPE\b|<!ENTITY\b/i.test(xml)) {
      issues.push({
        gate: "package_integrity",
        severity: "fail",
        code: "xxe_dtd_forbidden",
        part: partName,
        message: `Forbidden DTD/ENTITY declaration detected in ${partName}`,
      });
    }

    // Relationship target integrity & external scheme whitelist
    if (partName.endsWith(".rels")) {
      const ownerPart =
        partName === "_rels/.rels"
          ? ""
          : path.posix.join(
              path.posix.dirname(path.posix.dirname(partName)),
              path.posix.basename(partName, ".rels")
            );
      for (const rm of xml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
        const tag = rm[0];
        const target = getAttr(tag, "Target") || "";
        const mode = getAttr(tag, "TargetMode");
        if (mode === "External") {
          if (!/^(?:https?:|mailto:)/i.test(target)) {
            issues.push({
              gate: "package_integrity",
              severity: "fail",
              code: "unsafe_external_uri",
              part: partName,
              message: `Unsafe external relationship URI "${target}" in ${partName}`,
            });
          }
        } else if (target) {
          const resolved = resolvePosixTarget(ownerPart, target);
          if (!zipMap.has(resolved)) {
            issues.push({
              gate: "package_integrity",
              severity: "fail",
              code: "dangling_relationship_target",
              part: partName,
              message: `Relationship in ${partName} points to missing part "${resolved}"`,
            });
          }
        }
      }
    }

    // Strict ECMA-376 child sequence checks
    if (partName.startsWith("ppt/slides/slide") && partName.endsWith(".xml")) {
      checkSequenceOrder(xml, "p:spPr", SPPR_ORDER, partName, issues);
      // Verify `<p:spTree>` does not place shapes after `<p:extLst>`
      const spTreeInner = xml.match(/<p:spTree\b[^>]*>([\s\S]*?)<\/p:spTree>/)?.[1] || "";
      const topTags = [];
      const re = /<(\/?)(p:[a-zA-Z0-9]+|mc:AlternateContent)\b[^>]*?(\/?)>/g;
      let d = 0;
      let tm;
      while ((tm = re.exec(spTreeInner)) !== null) {
        if (tm[1] === "/") {
          d = Math.max(0, d - 1);
          continue;
        }
        if (d === 0) topTags.push(tm[2]);
        if (tm[3] !== "/") d++;
      }
      const extIdx = topTags.indexOf("p:extLst");
      if (extIdx >= 0 && extIdx < topTags.length - 1) {
        issues.push({
          gate: "package_integrity",
          severity: "fail",
          code: "sptree_after_extlst",
          part: partName,
          message: `${partName} has shape/frame elements placed after <p:extLst> inside <p:spTree>`,
        });
      }
    }

    if (partName.startsWith("ppt/charts/") && partName.endsWith(".xml")) {
      checkSequenceOrder(xml, "c:dLbls", DLBLS_ORDER, partName, issues);
    }
  }

  return issues;
}

// ============================================================================
// Gate 3: System Font & CJK Binding Scanner
// ============================================================================
const BUILTIN_SAFE_FONTS = new Set([
  "arial",
  "calibri",
  "calibri light",
  "segoe ui",
  "aptos",
  "aptos display",
  "inter",
  "helvetica",
  "helvetica neue",
  "times new roman",
  "georgia",
  "verdana",
  "tahoma",
  "courier new",
  "microsoft yahei",
  "pingfang sc",
  "hiragino sans gb",
  "heiti sc",
  "songti sc",
  "kaiti sc",
  "stheitisc-light",
  "stsong",
  "simhei",
  "simsun",
  "dengxian",
]);

let _cachedSystemFontTokens = null;

function discoverSystemFontTokens() {
  if (_cachedSystemFontTokens) return _cachedSystemFontTokens;
  const tokens = new Set(BUILTIN_SAFE_FONTS);
  const dirs = [
    "/System/Library/Fonts",
    "/System/Library/Fonts/Supplemental",
    "/Library/Fonts",
    path.join(os.homedir(), "Library/Fonts"),
    "C:\\Windows\\Fonts",
    "/usr/share/fonts",
    path.join(os.homedir(), ".local/share/fonts"),
  ];

  const walk = (dir, depth = 0) => {
    if (depth > 2 || !existsSync(dir)) return;
    try {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        if (ent.isDirectory()) walk(path.join(dir, ent.name), depth + 1);
        else if (/\.(?:ttf|ttc|otf)$/i.test(ent.name)) {
          const stem = ent.name.replace(/\.(?:ttf|ttc|otf)$/i, "").toLowerCase();
          tokens.add(stem);
          tokens.add(stem.replace(/[-_](?:regular|bold|medium|light|semibold)$/i, ""));
        }
      }
    } catch {
      // ignore unreadable dirs
    }
  };
  dirs.forEach((d) => walk(d));

  const fc = spawnSync("fc-list", [":", "family"], { encoding: "utf8", timeout: 4000 });
  if (fc.status === 0 && fc.stdout) {
    for (const ln of fc.stdout.split(/\r?\n/)) {
      for (const fam of ln.split(",")) {
        const clean = fam.trim().toLowerCase();
        if (clean) tokens.add(clean);
      }
    }
  }

  _cachedSystemFontTokens = tokens;
  return tokens;
}

function runGate3FontAvailability(zipMap, fontPolicy = "warn") {
  const issues = [];
  if (fontPolicy === "off") return issues;
  const installed = discoverSystemFontTokens();
  const missingFonts = new Set();

  for (const [partName, buf] of zipMap.entries()) {
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(partName)) continue;
    const xml = buf.toString("utf8");
    for (const m of xml.matchAll(/<(?:a:latin|a:ea)\b[^>]*\btypeface="([^"+][^"]*)"/g)) {
      const fam = decodeXml(m[1]).trim();
      const low = fam.toLowerCase();
      if (!fam || low.startsWith("+")) continue;
      const found =
        installed.has(low) ||
        installed.has(low.replace(/\s+/g, "")) ||
        [...installed].some((k) => k.includes(low) || low.includes(k));
      if (!found && !missingFonts.has(fam)) {
        missingFonts.add(fam);
        issues.push({
          gate: "font_availability",
          severity: fontPolicy === "strict" ? "fail" : "warn",
          code: "unverified_system_font",
          part: partName,
          font: fam,
          message: `Font "${fam}" referenced in ${partName} was not found in local OS font directories (may substitute during rendering)`,
        });
      }
    }
  }

  return issues;
}

// ============================================================================
// Gates 2 & 4: Layout Geometry (OOB / Overlap / Fake Bullets) + Text Overflow & Anti-Slop
// ============================================================================
function measureLinePx(str, fontPx) {
  let w = 0;
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (cp <= 0x7f) {
      if (ch === " ") w += fontPx * 0.3;
      else if ("ilI1|.,:;!'".includes(ch)) w += fontPx * 0.32;
      else if ("mwMW@%".includes(ch)) w += fontPx * 0.84;
      else if (ch >= "A" && ch <= "Z") w += fontPx * 0.66;
      else w += fontPx * 0.56;
    } else {
      w += fontPx * 1.02;
    }
  }
  return w;
}

/**
 * Greedy word-boundary line-wrapping & unbroken-word scanner for Latin/mixed runs.
 * CJK characters break freely; Latin words break only at whitespace or after hyphens/slashes.
 */
function measureLatinWordWrap(str, fontPx, wrapW) {
  const s = String(str || "").trim();
  if (!s) return { lines: 1, maxUnbrokenWordPx: 0, maxUnbrokenWord: "" };

  const safeWrapW = Math.max(12, wrapW);
  // Tokenize into spaces, individual CJK/fullwidth chars, hyphen/slash-terminated segments, or contiguous non-CJK tokens
  const tokens =
    s.match(/\s+|[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]|[A-Za-z0-9'’.,:%$€£¥]+[-/]?|./gu) || [s];

  let lines = 1;
  let curW = 0;
  let maxUnbrokenWordPx = 0;
  let maxUnbrokenWord = "";

  for (const tok of tokens) {
    if (/^\s+$/.test(tok)) {
      if (curW > 0) curW += measureLinePx(" ", fontPx);
      continue;
    }
    const tokW = measureLinePx(tok, fontPx);
    const cleanAlpha = tok.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9'’]+$/g, "");
    if (/^[A-Za-z0-9'’]{4,}$/.test(cleanAlpha) && /[A-Za-z]/.test(cleanAlpha)) {
      const alphaW = measureLinePx(cleanAlpha, fontPx);
      if (alphaW > maxUnbrokenWordPx) {
        maxUnbrokenWordPx = alphaW;
        maxUnbrokenWord = cleanAlpha;
      }
    }

    if (curW > 0 && curW + tokW > safeWrapW) {
      lines += 1;
      curW = 0;
    }
    if (tokW > safeWrapW) {
      const forcedChunks = Math.max(1, Math.ceil(tokW / safeWrapW));
      lines += forcedChunks - 1;
      curW = tokW - (forcedChunks - 1) * safeWrapW;
    } else {
      curW += tokW;
    }
  }

  return { lines: Math.max(1, lines), maxUnbrokenWordPx, maxUnbrokenWord, lastLineW: curW };
}

function parseHexRgb(hex) {
  const s = String(hex || "").replace(/^#/, "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return [
    Number.parseInt(s.slice(0, 2), 16),
    Number.parseInt(s.slice(2, 4), 16),
    Number.parseInt(s.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]) {
  const conv = (v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * conv(r) + 0.7152 * conv(g) + 0.0722 * conv(b);
}

function wcagContrastRatio(rgb1, rgb2) {
  const l1 = relativeLuminance(rgb1);
  const l2 = relativeLuminance(rgb2);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function extractTopLevelShapeBoxes(slideXml) {
  const spTree = slideXml.match(/<p:spTree\b[^>]*>([\s\S]*?)<\/p:spTree>/)?.[1] || "";
  const items = [];
  const tagRe = /<(p:sp|p:graphicFrame|p:pic)\b[^>]*>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = tagRe.exec(spTree)) !== null) {
    const tag = m[1];
    const blk = m[0];
    const cNv = blk.match(/<p:cNvPr\b[^>]*>/)?.[0] || "";
    const id = getAttr(cNv, "id") || "";
    const name = getAttr(cNv, "name") || tag;
    const xfrmTag = blk.match(/<(?:a|p):xfrm\b([^>]*)>/)?.[1] || "";
    const rotRaw = xfrmTag.match(/\brot="(-?\d+)"/)?.[1];
    let rotation = rotRaw ? (Number.parseInt(rotRaw, 10) || 0) / 60000 : 0;
    rotation = ((rotation % 360) + 360) % 360;
    if (rotation > 180) rotation -= 360;
    const flipH = /\bflipH="(?:1|true)"/i.test(xfrmTag);
    const flipV = /\bflipV="(?:1|true)"/i.test(xfrmTag);

    const xfrm = blk.match(/<(?:a|p):xfrm\b[^>]*>([\s\S]*?)<\/(?:a|p):xfrm>/)?.[1] || "";
    const off = xfrm.match(/<a:off\b[^>]*\bx="(-?\d+)"[^>]*\by="(-?\d+)"/);
    const ext = xfrm.match(/<a:ext\b[^>]*\bcx="(-?\d+)"[^>]*\bcy="(-?\d+)"/);
    if (!off || !ext) continue;

    const left = emuToPx(Number.parseInt(off[1], 10));
    const top = emuToPx(Number.parseInt(off[2], 10));
    const width = emuToPx(Number.parseInt(ext[1], 10));
    const height = emuToPx(Number.parseInt(ext[2], 10));
    const aabb = rotatedBoundingBox({ left, top, width, height, rotation });

    const isPic = tag === "p:pic";
    const blipEmbedId = isPic ? blk.match(/<a:blip\b[^>]*\br:embed="([^"]+)"/)?.[1] || null : null;
    let srcRect = { l: 0, t: 0, r: 0, b: 0 };
    if (isPic) {
      const srTag = blk.match(/<a:srcRect\b([^>]*)\/?>/)?.[1] || "";
      const parseSr = (k) => {
        const raw = srTag.match(new RegExp(`\\b${k}="(-?\\d+)"`))?.[1];
        return raw ? Math.max(0, Math.min(0.49, Number.parseInt(raw, 10) / 100000)) : 0;
      };
      srcRect = { l: parseSr("l"), t: parseSr("t"), r: parseSr("r"), b: parseSr("b") };
    }
    const isTable = tag === "p:graphicFrame" && blk.includes("<a:tbl");
    const isChart = tag === "p:graphicFrame" && blk.includes(":chart");
    const isTextbox = /<p:cNvSpPr\b[^>]*\btxBox="1"/.test(blk);
    const bodyPrTag = blk.match(/<a:bodyPr\b[^>]*>/)?.[0] || "";
    const noWrap = /\bwrap="none"/.test(bodyPrTag);
    const vertMode = getAttr(bodyPrTag, "vert") || "horz";
    const isVerticalText =
      vertMode === "vert" ||
      vertMode === "vert270" ||
      vertMode === "eaVert" ||
      vertMode === "wordArtVert";
    const hasNoAutofit = /<a:noAutofit\b/.test(blk);

    const spPr = blk.match(/<p:spPr\b[^>]*>([\s\S]*?)<\/p:spPr>/)?.[1] || "";
    const prstM = spPr.match(/<a:prstGeom\b[^>]*\bprst="([^"]+)"/);
    const prst = prstM ? prstM[1] : spPr.includes("<a:custGeom") ? "custom" : "rect";
    const adjM = spPr.match(/<a:gd\b[^>]*\bfmla="val\s+(\d+)"/);
    const adjVal = adjM ? Number.parseInt(adjM[1], 10) : 0;

    // Strip `<a:ln>...</a:ln>` before checking shape fill so border color isn't mistaken for fill
    const spPrNoLn = spPr.replace(/<a:ln\b[\s\S]*?<\/a:ln>/g, "");
    const hasGradOrBlipFill = /<a:(?:gradFill|blipFill|pattFill)\b/.test(spPrNoLn);
    const solidFillMatch = spPrNoLn.match(/<a:solidFill\b[^>]*>([\s\S]*?)<\/a:solidFill>/);
    const alphaRaw = solidFillMatch?.[1]?.match(/<a:alpha\b[^>]*\bval="(\d+)"/)?.[1];
    const fillOpacity = solidFillMatch
      ? alphaRaw !== undefined
        ? Number.parseInt(alphaRaw, 10) / 100000
        : 1.0
      : hasGradOrBlipFill
        ? 1.0
        : 0;
    const hasSolidFill = Boolean(solidFillMatch) && fillOpacity > 0;
    const solidFillHex =
      !hasGradOrBlipFill && solidFillMatch && !/<a:alpha\b/.test(solidFillMatch[1])
        ? solidFillMatch[1].match(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/)?.[1] || null
        : null;
    const lnMatch = spPr.match(/<a:ln\b([^>]*)>([\s\S]*?)<\/a:ln>/);
    const hasVisibleBorder =
      Boolean(lnMatch) &&
      !/<a:noFill\b/.test(lnMatch[2]) &&
      getAttr(`<a:ln${lnMatch[1]}>`, "w") !== "0" &&
      /<a:(?:solidFill|gradFill)\b/.test(lnMatch[2]);
    const hasVisibleFillOrBorder = hasSolidFill || hasGradOrBlipFill || hasVisibleBorder;

    const lIns = emuToPx(Number.parseInt(getAttr(bodyPrTag, "lIns") ?? "91440", 10));
    const rIns = emuToPx(Number.parseInt(getAttr(bodyPrTag, "rIns") ?? "91440", 10));
    const tIns = emuToPx(Number.parseInt(getAttr(bodyPrTag, "tIns") ?? "45720", 10));
    const bIns = emuToPx(Number.parseInt(getAttr(bodyPrTag, "bIns") ?? "45720", 10));
    const anchor = getAttr(bodyPrTag, "anchor") || "t";

    const paras = [];
    if (tag === "p:sp") {
      for (const pm of blk.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
        const pInner = pm[1];
        const pPrTag = pInner.match(/<a:pPr\b[^>]*>/)?.[0] || "";
        const algn = getAttr(pPrTag, "algn") || "l";
        const spcBefVal = pInner.match(/<a:spcBef>[\s\S]*?<a:spcPts\b[^>]*\bval="(\d+)"/)?.[1];
        const spcAftVal = pInner.match(/<a:spcAft>[\s\S]*?<a:spcPts\b[^>]*\bval="(\d+)"/)?.[1];
        const spcBefPx = spcBefVal ? (Number.parseInt(spcBefVal, 10) / 100) / 0.75 : 0;
        const spcAftPx = spcAftVal ? (Number.parseInt(spcAftVal, 10) / 100) / 0.75 : 0;
        const runs = [];
        for (const rm of pInner.matchAll(/<a:r\b[^>]*>([\s\S]*?)<\/a:r>/g)) {
          const rInner = rm[1];
          const rTxt = decodeXml(rInner.match(/<a:t>([\s\S]*?)<\/a:t>/)?.[1] || "");
          const rPr = rInner.match(/<a:rPr\b([^>]*)>([\s\S]*?)<\/a:rPr>/);
          const rSz = rPr?.[1]?.match(/\bsz="(\d+)"/)?.[1];
          const rClr =
            rPr?.[2] && !/<a:alpha\b/.test(rPr[2])
              ? rPr[2].match(/<a:solidFill\b[^>]*>[\s\S]*?<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/)?.[1] || null
              : null;
          runs.push({
            text: rTxt,
            fontPt: rSz ? Number.parseInt(rSz, 10) / 100 : null,
            colorHex: rClr,
          });
        }
        const text =
          runs.length > 0
            ? runs.map((r) => r.text).join("")
            : [...pInner.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((tm) => decodeXml(tm[1])).join("");
        const szAttr = pInner.match(/\bsz="(\d+)"/)?.[1];
        const fontPt = szAttr ? Number.parseInt(szAttr, 10) / 100 : 18;
        const spcPct = pInner.match(/<a:spcPct\b[^>]*\bval="(\d+)"/)?.[1];
        const lineMult = spcPct ? Number.parseInt(spcPct, 10) / 100000 : 1.22;
        const hasBuNone = /<a:buNone\b/.test(pInner);
        const hasNativeBullet = /<a:buChar\b|<a:buAutoNum\b/.test(pInner);
        paras.push({ text, fontPt, lineMult, algn, spcBefPx, spcAftPx, hasBuNone, hasNativeBullet, runs });
      }
    }

    const plainText = paras.map((p) => p.text).join("\n").trim();
    items.push({
      tag,
      id,
      name,
      left,
      top,
      width,
      height,
      rotation,
      flipH,
      flipV,
      aabb,
      blipEmbedId,
      srcRect,
      isPic,
      isTable,
      isChart,
      isTextbox,
      prst,
      adjVal,
      hasGradOrBlipFill,
      hasSolidFill,
      fillOpacity,
      solidFillHex,
      hasVisibleBorder,
      hasVisibleFillOrBorder,
      noWrap,
      vertMode,
      isVerticalText,
      hasNoAutofit,
      anchor,
      insets: isTextbox ? { l: 0, r: 0, t: 0, b: 0 } : { l: lIns, r: rIns, t: tIns, b: bIns },
      paras,
      plainText,
    });
  }
  return items;
}

function aabbIntersectionArea(boxA, boxB) {
  const ix = Math.max(0, Math.min(boxA.right, boxB.right) - Math.max(boxA.left, boxB.left));
  const iy = Math.max(0, Math.min(boxA.bottom, boxB.bottom) - Math.max(boxA.top, boxB.top));
  return { ix, iy, area: ix * iy };
}

function trueShapeArea(shape) {
  const w = Math.max(1, shape.width || 1);
  const h = Math.max(1, shape.height || 1);
  const prst = shape.prst || "rect";
  if (prst === "ellipse") return (Math.PI / 4) * w * h;
  if (prst === "diamond" || prst === "triangle" || prst === "rtTriangle") return 0.5 * w * h;
  return w * h;
}

function probeImageNaturalDims(buf, relTarget = "") {
  if (!buf || buf.length < 24) return { width: 0, height: 0 };
  const lower = String(relTarget || "").toLowerCase();
  if ((lower.endsWith(".png") || (buf[0] === 0x89 && buf[1] === 0x50)) && buf.length >= 24) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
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
        return { width: buf.readUInt16BE(off + 7), height: buf.readUInt16BE(off + 5) };
      }
      if (segLen < 2) break;
      off += 2 + segLen;
    }
  }
  return { width: 0, height: 0 };
}

function computeTextInkRect(tb, { includeOverflow = false } = {}) {
  if (Math.abs(tb.rotation || 0) >= 8 || tb.isVerticalText) {
    return tb.aabb;
  }
  const innerW = Math.max(12, tb.inscribed?.effW ?? tb.width - tb.insets.l - tb.insets.r);
  const innerH = Math.max(12, tb.inscribed?.effH ?? tb.height - tb.insets.t - tb.insets.b);
  const maxW = Math.min(innerW, Math.max(12, tb.maxRenderedLineW || innerW));
  const estH = tb.estTextH || innerH;
  const effH = includeOverflow && tb.hasNoAutofit ? Math.max(Math.min(innerH, estH), estH) : Math.min(innerH, estH);

  const nonEmptyParas = (tb.paras || []).filter((p) => (p.text || "").trim().length > 0);
  const algn = nonEmptyParas.length > 0 ? nonEmptyParas[0].algn || "l" : "l";
  const boxLeft = tb.left + tb.insets.l;
  let inkLeft = boxLeft;
  if (algn === "ctr") {
    inkLeft = tb.left + (tb.width - maxW) * 0.5;
  } else if (algn === "r") {
    inkLeft = tb.left + tb.width - tb.insets.r - maxW;
  }

  let inkTop = tb.top + tb.insets.t;
  if (tb.anchor === "ctr") {
    inkTop = tb.top + Math.max(0, (tb.height - effH) * 0.5);
  } else if (tb.anchor === "b") {
    inkTop = tb.top + Math.max(0, tb.height - tb.insets.b - effH);
  }

  return {
    left: inkLeft,
    top: inkTop,
    right: inkLeft + maxW,
    bottom: inkTop + effH,
    width: maxW,
    height: effH,
  };
}

const NON_RECT_COLLISION_GEOMS = new Set(["ellipse", "triangle", "rtTriangle", "diamond", "trapezoid"]);

function pointInShapeLocal(shape, px, py) {
  const w = Math.max(1e-3, shape.width);
  const h = Math.max(1e-3, shape.height);
  const cx = shape.left + w * 0.5;
  const cy = shape.top + h * 0.5;
  let dx = px - cx;
  let dy = py - cy;
  if (shape.rotation && Math.abs(shape.rotation) > 1e-4) {
    const rad = (-shape.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    dx = rx;
    dy = ry;
  }
  let u = dx / w; // [-0.5, 0.5]
  let v = dy / h; // [-0.5, 0.5]
  if (shape.flipH) u = -u;
  if (shape.flipV) v = -v;
  if (Math.abs(u) > 0.5 || Math.abs(v) > 0.5) return false;

  const prst = shape.prst || "rect";
  if (prst === "ellipse") {
    return 4 * u * u + 4 * v * v <= 1.0;
  }
  if (prst === "diamond") {
    return Math.abs(2 * u) + Math.abs(2 * v) <= 1.0;
  }
  if (prst === "triangle") {
    // Isosceles triangle: apex at (0, -0.5), base at v = +0.5
    return Math.abs(u) <= 0.5 * (v + 0.5);
  }
  if (prst === "rtTriangle") {
    // Right triangle: top-left (u=-0.5, v=-0.5) to bottom-right (u=0.5, v=0.5), filled lower-left
    return u + 0.5 <= v + 0.5;
  }
  if (prst === "trapezoid") {
    // Default ECMA-376 trapezoid top inset = adjVal/100000 (default 25000 = 0.25 of min(w,h))
    const adj = shape.adjVal > 0 ? Math.min(50000, shape.adjVal) / 100000 : 0.25;
    const topHalfSpan = Math.max(0.05, 0.5 - (adj * Math.min(w, h)) / w);
    const t = v + 0.5; // 0 at top, 1 at bottom
    const halfSpan = topHalfSpan + (0.5 - topHalfSpan) * t;
    return Math.abs(u) <= halfSpan;
  }
  return true;
}

/**
 * Exact non-rectangular geometry intersection area via fast 10x10 grid sampling over AABB overlap
 * whenever either shape is an ellipse/triangle/rtTriangle/diamond/trapezoid (zero naming backdoors).
 */
function estimateShapeIntersectionArea(shapeA, shapeB) {
  const { ix, iy, area: aabbArea } = aabbIntersectionArea(shapeA.aabb, shapeB.aabb);
  if (ix <= 4 || iy <= 4) return { ix, iy, area: 0 };
  const needsExact =
    NON_RECT_COLLISION_GEOMS.has(shapeA.prst) ||
    NON_RECT_COLLISION_GEOMS.has(shapeB.prst) ||
    Math.abs(shapeA.rotation || 0) >= 8 ||
    Math.abs(shapeB.rotation || 0) >= 8;
  if (!needsExact) return { ix, iy, area: aabbArea };

  const x0 = Math.max(shapeA.aabb.left, shapeB.aabb.left);
  const y0 = Math.max(shapeA.aabb.top, shapeB.aabb.top);
  const N = 10;
  let hits = 0;
  for (let r = 0; r < N; r++) {
    const py = y0 + ((r + 0.5) / N) * iy;
    for (let c = 0; c < N; c++) {
      const px = x0 + ((c + 0.5) / N) * ix;
      if (pointInShapeLocal(shapeA, px, py) && pointInShapeLocal(shapeB, px, py)) {
        hits++;
      }
    }
  }
  return { ix, iy, area: (hits / (N * N)) * aabbArea };
}

function measureParagraphWidthPx(p) {
  if (p.runs && p.runs.length > 0) {
    let w = 0;
    for (const r of p.runs) {
      const pt = r.fontPt ?? p.fontPt ?? 18;
      w += measureLinePx(r.text || "", pt / 0.75);
    }
    return w;
  }
  const cleanP = (p.text || "").trim();
  return measureLinePx(cleanP || " ", (p.fontPt || 18) / 0.75);
}

/**
 * Unified Slide Scene Model (v0.5.0):
 * Resolves painter's-algorithm z-order, semantic layer role (`decor` / `chrome` / `slot` / `content`),
 * true effective background RGB behind transparent textboxes, opaque occluder flags (with PNG IHDR
 * alpha detection), per-run paragraph metrics, and ECMA-376 inscribed text rects ONCE per slide
 * so all validation gates operate on a single consistent physical & semantic representation.
 */
function resolveThemeSchemeColorsFromZip(zipMap, masterPath = "") {
  let themeXml = "";
  if (masterPath) {
    const masterRelsPath = path.posix.join(
      path.posix.dirname(masterPath),
      "_rels",
      `${path.posix.basename(masterPath)}.rels`
    );
    const mRelsXml = zipMap.get(masterRelsPath)?.toString("utf8") || "";
    for (const rm of mRelsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
      if ((getAttr(rm[0], "Type") || "").endsWith("/theme")) {
        const tgt = getAttr(rm[0], "Target");
        if (tgt) {
          themeXml = zipMap.get(resolvePosixTarget(masterPath, tgt))?.toString("utf8") || "";
          break;
        }
      }
    }
  }
  if (!themeXml) themeXml = zipMap.get("ppt/theme/theme1.xml")?.toString("utf8") || "";
  const masterXml = (masterPath && zipMap.get(masterPath)?.toString("utf8")) || zipMap.get("ppt/slideMasters/slideMaster1.xml")?.toString("utf8") || "";
  const clrScheme = themeXml.match(/<a:clrScheme\b[^>]*>([\s\S]*?)<\/a:clrScheme>/)?.[1] || "";
  if (!clrScheme) return null;
  const base = {};
  for (const slot of ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"]) {
    const m = clrScheme.match(new RegExp(`<a:${slot}\\b[^>]*>([\\s\\S]*?)<\\/a:${slot}>`));
    if (!m) continue;
    const hex =
      m[1].match(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/)?.[1] ||
      m[1].match(/<a:sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/)?.[1];
    if (hex) base[slot] = hex.toUpperCase();
  }
  const clrMapTag = masterXml.match(/<p:clrMap\b[^>]*\/?>/)?.[0] || "";
  const mapAlias = (k, fb) => getAttr(clrMapTag, k) || fb;
  const out = { ...base };
  for (const [alias, fb] of [
    ["bg1", "lt1"],
    ["tx1", "dk1"],
    ["bg2", "lt2"],
    ["tx2", "dk2"],
    ["accent1", "accent1"],
    ["accent2", "accent2"],
    ["accent3", "accent3"],
    ["accent4", "accent4"],
    ["accent5", "accent5"],
    ["accent6", "accent6"],
  ]) {
    const tgt = mapAlias(alias, fb);
    if (base[tgt]) out[alias] = base[tgt];
  }
  return out;
}

function inspectBgTagHex(xmlStr, schemeMap) {
  const bgBlock = xmlStr.match(/<p:bg\b[^>]*>([\s\S]*?)<\/p:bg>/)?.[1] || "";
  if (!bgBlock) return { found: false, hex: null };
  if (/<a:(?:gradFill|blipFill|pattFill)\b/.test(bgBlock)) {
    return { found: true, hex: null };
  }
  const srgb = bgBlock.match(/<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/)?.[1];
  if (srgb) return { found: true, hex: srgb.toUpperCase() };
  const schemeM = bgBlock.match(/<a:schemeClr\b[^>]*\bval="([^"]+)"[^>]*>([\s\S]*?)<\/a:schemeClr>|<a:schemeClr\b[^>]*\bval="([^"]+)"[^>]*\/>/);
  if (schemeM) {
    const key = schemeM[1] || schemeM[3];
    const inner = schemeM[2] || "";
    // If color transforms (lumMod/tint/shade) modify the scheme bg, treat effective bg as unknown (null) rather than asserting false contrast
    if (/<a:(?:lumMod|lumOff|tint|shade|satMod|alpha)\b/.test(inner)) {
      return { found: true, hex: null };
    }
    const resolved = schemeMap && key ? schemeMap[key] || null : null;
    return { found: true, hex: resolved };
  }
  return { found: true, hex: null };
}

function hasFullBleedBgArtwork(xmlStr, slideW, slideH) {
  if (!xmlStr || !/<p:pic\b|<a:blipFill\b/.test(xmlStr)) return false;
  const slideArea = Math.max(1, slideW * slideH);
  const boxes = extractTopLevelShapeBoxes(xmlStr);
  for (const b of boxes) {
    if ((b.isPic || b.hasGradOrBlipFill) && b.width * b.height >= slideArea * 0.78) {
      return true;
    }
  }
  return false;
}

function resolveInheritedSlideBgHex(slideXml, slideNo, slideW, slideH, zipMap) {
  const slidePart = `ppt/slides/slide${slideNo}.xml`;
  const slideRelsXml = zipMap.get(`ppt/slides/_rels/slide${slideNo}.xml.rels`)?.toString("utf8") || "";
  let layoutPath = "";
  for (const rm of slideRelsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    if ((getAttr(rm[0], "Type") || "").endsWith("/slideLayout")) {
      const tgt = getAttr(rm[0], "Target");
      if (tgt) {
        layoutPath = resolvePosixTarget(slidePart, tgt);
        break;
      }
    }
  }
  let masterPath = "";
  if (layoutPath) {
    const layoutRelsPath = path.posix.join(
      path.posix.dirname(layoutPath),
      "_rels",
      `${path.posix.basename(layoutPath)}.rels`
    );
    const lRelsXml = zipMap.get(layoutRelsPath)?.toString("utf8") || "";
    for (const rm of lRelsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
      if ((getAttr(rm[0], "Type") || "").endsWith("/slideMaster")) {
        const tgt = getAttr(rm[0], "Target");
        if (tgt) {
          masterPath = resolvePosixTarget(layoutPath, tgt);
          break;
        }
      }
    }
  }
  const schemeMap = resolveThemeSchemeColorsFromZip(zipMap, masterPath);

  const ownBg = inspectBgTagHex(slideXml, schemeMap);
  if (ownBg.found) return ownBg.hex;

  if (layoutPath) {
    const layoutXml = zipMap.get(layoutPath)?.toString("utf8") || "";
    if (hasFullBleedBgArtwork(layoutXml, slideW, slideH)) return null;
    const layoutBg = inspectBgTagHex(layoutXml, schemeMap);
    if (layoutBg.found) return layoutBg.hex;
  }

  if (masterPath) {
    const masterXml = zipMap.get(masterPath)?.toString("utf8") || "";
    if (hasFullBleedBgArtwork(masterXml, slideW, slideH)) return null;
    const masterBg = inspectBgTagHex(masterXml, schemeMap);
    if (masterBg.found) return masterBg.hex;
  }

  return "FFFFFF";
}

function buildSlideSceneModel(slideXml, slideNo, slideW, slideH, zipMap) {
  const rawItems = extractTopLevelShapeBoxes(slideXml);

  // Resolve slide background color across slide -> slideLayout -> slideMaster (including full-bleed master/layout bg artwork)
  const slideBgHex = resolveInheritedSlideBgHex(slideXml, slideNo, slideW, slideH, zipMap);
  const slideBgRgb = slideBgHex ? parseHexRgb(slideBgHex) : null;

  // Map slide relationship IDs -> media targets for PNG IHDR alpha channel inspection
  const slideRelsXml = zipMap.get(`ppt/slides/_rels/slide${slideNo}.xml.rels`)?.toString("utf8") || "";
  const relTargetById = new Map();
  for (const rm of slideRelsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const rid = getAttr(rm[0], "Id");
    const tgt = getAttr(rm[0], "Target");
    if (rid && tgt) relTargetById.set(rid, tgt.toLowerCase());
  }

  const scene = rawItems.map((it, zIndex) => {
    const paraMetrics = (it.paras || []).map((p) => {
      const cleanText = (p.text || "").trim();
      const maxPt =
        p.runs && p.runs.length > 0
          ? Math.max(...p.runs.map((r) => r.fontPt ?? p.fontPt ?? 18))
          : p.fontPt || 18;
      const lineW = cleanText ? measureParagraphWidthPx(p) : measureLinePx(" ", maxPt / 0.75);
      return { p, cleanText, maxPt, lineW };
    });
    const maxRunPt = paraMetrics.reduce((mx, pm) => Math.max(mx, pm.maxPt), 0);

    // Semantic layer role (derived from explicit prefix or physical/structural role)
    // Hardened against `decor:body_1` gate-bypass abuse: text-bearing shapes only qualify as
    // exempt background decor when transparent (no fill) AND either a giant display glyph (<=2 chars, >=150pt)
    // or a short decorative watermark/accent label (<=16 chars unrotated, <=28 chars rotated >=30°).
    const nameStr = it.name || "";
    const isTransparentShape = !it.hasSolidFill && !it.hasGradOrBlipFill;
    const isGiantDisplayGlyph =
      it.tag === "p:sp" && isTransparentShape && it.plainText.length > 0 && it.plainText.length <= 2 && maxRunPt >= 150;
    const isExplicitDecor = /^(?:decor|bg|watermark)[:_-]/i.test(nameStr);
    const isDecorSlot = /^slot:(?:bg_|watermark)/i.test(nameStr);
    const isStrokeOnlyCustomPath = isTransparentShape && it.prst === "custom" && !it.plainText;
    const isEdgeChrome = it.aabb.top <= 48 || it.aabb.bottom >= slideH - 36;
    const maxDecorTextLen = Math.abs(it.rotation) >= 30 || it.isVerticalText ? 28 : 16;
    const isShortDecorText =
      it.plainText.length > 0 &&
      isTransparentShape &&
      (isGiantDisplayGlyph || ((isExplicitDecor || isDecorSlot) && it.plainText.length <= maxDecorTextLen));
    const isNonTextDecor = !it.plainText && (isExplicitDecor || isStrokeOnlyCustomPath);
    const role =
      isShortDecorText || isNonTextDecor
        ? "decor"
        : /^chrome[:_-]/i.test(nameStr) || isEdgeChrome
          ? "chrome"
          : /^slot[:_-]/i.test(nameStr)
            ? "slot"
            : "content";
    const isBackgroundDecor = role === "decor";

    // Opaque occluder classification (used by z-order occlusion gate)
    // Includes opaque filled `<p:sp>` whether empty OR carrying text (e.g. overlapping red circle nodes
    // drawn AFTER rotated labels or adjacent circles!), plus opaque/framed `<p:pic>`.
    let isOpaqueOccluder = false;
    let naturalWidth = 0;
    let naturalHeight = 0;
    let relTarget = "";
    if (it.tag === "p:sp" && it.fillOpacity >= 0.85) {
      isOpaqueOccluder = true;
    } else if (it.isPic) {
      relTarget = it.blipEmbedId ? relTargetById.get(it.blipEmbedId) || "" : "";
      const resolvedPic = relTarget ? resolvePosixTarget(`ppt/slides/slide${slideNo}.xml`, relTarget) : "";
      const pBuf = resolvedPic ? zipMap.get(resolvedPic) : null;
      if (pBuf) {
        const dims = probeImageNaturalDims(pBuf, relTarget);
        naturalWidth = dims.width;
        naturalHeight = dims.height;
      }
      const isOpaqueJpeg = /\.(?:jpe?g|bmp|webp)$/i.test(relTarget);
      const isFramedPic = it.hasVisibleBorder;
      let isOpaquePng = false;
      if (!isOpaqueJpeg && !isFramedPic && relTarget.endsWith(".png")) {
        // PNG IHDR byte 25 = colorType: 0 (Grayscale) or 2 (RGB) has NO alpha channel -> 100% opaque
        if (pBuf && pBuf.length > 26 && pBuf[0] === 0x89 && pBuf[1] === 0x50) {
          const colorType = pBuf[25];
          isOpaquePng = colorType === 0 || colorType === 2;
        }
      }
      isOpaqueOccluder = isOpaqueJpeg || isFramedPic || isOpaquePng;
    }

    // ECMA-376 presetShapeDefinitions.xml inscribed text rectangle
    const isNarrowGeom =
      it.prst === "diamond" ||
      it.prst === "triangle" ||
      it.prst === "trapezoid" ||
      it.prst === "ellipse" ||
      (it.prst === "roundRect" && it.adjVal >= 35000);
    let inscribedW;
    if (it.prst === "diamond") {
      inscribedW = it.noWrap ? it.width * 0.72 : it.width * 0.50 - it.insets.l - it.insets.r;
    } else if (it.prst === "triangle") {
      inscribedW = it.width * (it.noWrap ? 0.85 : 0.48);
    } else if (it.prst === "trapezoid") {
      inscribedW = it.width * (it.noWrap ? 0.9 : 0.68);
    } else if (it.prst === "ellipse") {
      // ECMA-376 inscribed text rect of an ellipse is cos(45°) = 0.7071 of outer width/height
      inscribedW = it.noWrap ? it.width * 0.90 : it.width * 0.707 - it.insets.l - it.insets.r;
    } else if (it.prst === "roundRect" && it.adjVal > 0) {
      const cornerR = (Math.min(50000, it.adjVal) / 100000) * Math.min(it.width, it.height);
      const roundInset = cornerR * 0.29289;
      inscribedW = it.noWrap ? it.width - 2 * roundInset : it.width - 2 * roundInset - it.insets.l - it.insets.r;
    } else {
      inscribedW = it.noWrap ? it.width * 0.98 : it.width - it.insets.l - it.insets.r;
    }
    const rawInscribedH =
      it.prst === "diamond"
        ? Math.max(12, it.height * 0.50 - it.insets.t - it.insets.b)
        : it.prst === "triangle"
          ? it.height * 0.62
          : it.prst === "ellipse"
            ? Math.max(12, it.height * 0.707 - it.insets.t - it.insets.b)
            : Math.max(12, it.height - it.insets.t - it.insets.b);
    const effLineW = it.isVerticalText ? Math.max(12, rawInscribedH) : Math.max(12, inscribedW);
    const effBlockH = it.isVerticalText ? Math.max(12, inscribedW) : rawInscribedH;

    return {
      ...it,
      zIndex,
      paraMetrics,
      maxRunPt,
      role,
      isBackgroundDecor,
      isStrokeOnlyCustomPath,
      isOpaqueOccluder,
      relTarget,
      naturalWidth,
      naturalHeight,
      inscribed: { isNarrowGeom, effW: effLineW, effH: effBlockH },
      effectiveBgRgb: null,
      estTextH: 0,
      maxRenderedLineW: 0,
    };
  });

  // Painter's-algorithm z-order pass: resolve true effective background behind every shape
  for (let ti = 0; ti < scene.length; ti++) {
    const it = scene[ti];
    if (it.isPic) continue;
    if (it.hasGradOrBlipFill) {
      it.effectiveBgRgb = null;
    } else if (it.solidFillHex) {
      it.effectiveBgRgb = parseHexRgb(it.solidFillHex);
    } else if (!it.hasSolidFill) {
      let bgRgb = slideBgRgb;
      const itArea = Math.max(1, it.aabb.width * it.aabb.height);
      for (let bi = ti - 1; bi >= 0; bi--) {
        const bg = scene[bi];
        if (!bg.isPic && !bg.hasSolidFill && !bg.hasGradOrBlipFill) continue;
        const { ix, iy, area } = aabbIntersectionArea(it.aabb, bg.aabb);
        if (ix <= 2 || iy <= 2 || area / itArea < 0.45) continue;
        if (bg.isPic || bg.hasGradOrBlipFill || (bg.hasSolidFill && !bg.solidFillHex)) {
          bgRgb = null;
        } else if (bg.solidFillHex) {
          bgRgb = parseHexRgb(bg.solidFillHex);
        }
        break;
      }
      it.effectiveBgRgb = bgRgb;
    }
  }

  return { items: scene, slideBgHex, slideBgRgb };
}

function runGates2And4GeometryAndText(
  zipMap,
  {
    antiSlop = "warn",
    checkTextOverflow = true,
    strictInShape = true,
    allowFullBgPic = false,
    masterMode = false,
    externalTplFingerprintMap = null,
  } = {}
) {
  const issues = [];
  const presXml = zipMap.get("ppt/presentation.xml")?.toString("utf8") || "";
  const szM = presXml.match(/<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/);
  const slideW = szM ? emuToPx(Number.parseInt(szM[1], 10)) : 1280;
  const slideH = szM ? emuToPx(Number.parseInt(szM[2], 10)) : 720;

  const embeddedTplFpMap = parseTplFingerprintsXml(zipMap.get(TPL_FINGERPRINTS_PART)?.toString("utf8") || "");

  for (const [partName, buf] of zipMap.entries()) {
    const sm = partName.match(/^ppt\/slides\/slide(\d+)\.xml$/);
    if (!sm) continue;
    const slideNo = Number.parseInt(sm[1], 10);
    const xml = buf.toString("utf8");
    const liveSlideFp =
      embeddedTplFpMap.size > 0 || (externalTplFingerprintMap && externalTplFingerprintMap.size > 0)
        ? computeSlideGeometryFingerprint(xml)
        : "";
    const embeddedRec = embeddedTplFpMap.get(slideNo);
    const externalRec = liveSlideFp && externalTplFingerprintMap ? externalTplFingerprintMap.get(liveSlideFp) : null;
    const tplCloneRec =
      liveSlideFp && embeddedRec && embeddedRec.fp === liveSlideFp
        ? embeddedRec
        : externalRec || null;
    const isVerifiedTplClone = Boolean(tplCloneRec);

    const { items } = buildSlideSceneModel(xml, slideNo, slideW, slideH, zipMap);

    // 1) Image Aspect Distortion, Out-of-bounds, Fake Bullets, Space-Padding, Overflow, Inscribed Width, Contrast & Anti-Slop
    for (const it of items) {
      if (it.isPic) {
        if (
          it.naturalWidth > 0 &&
          it.naturalHeight > 0 &&
          Math.min(it.width, it.height) >= 20 &&
          it.width * it.height < slideW * slideH * 0.85
        ) {
          const sr = it.srcRect || { l: 0, t: 0, r: 0, b: 0 };
          const effSrcW = it.naturalWidth * Math.max(0.05, 1 - sr.l - sr.r);
          const effSrcH = it.naturalHeight * Math.max(0.05, 1 - sr.t - sr.b);
          const srcAspect = effSrcW / effSrcH;
          const boxAspect = it.width / it.height;
          const distortion = Math.max(srcAspect / boxAspect, boxAspect / srcAspect);
          if (distortion > 1.32) {
            issues.push({
              gate: "layout_geometry",
              severity: "fail",
              code: "image_aspect_distortion",
              slide: slideNo,
              element: it.name,
              distortion: Number(distortion.toFixed(2)),
              message: `Slide ${slideNo} image "${it.name}" is distorted ${distortion.toFixed(2)}x (cropped source ratio ${srcAspect.toFixed(2)} vs frame ${Math.round(it.width)}x${Math.round(it.height)}px ratio ${boxAspect.toFixed(2)}) — use fit: "contain" or "cover" instead of stretching`,
            });
          }
        }
        continue;
      }
      const hasMeaningfulContent = Boolean(it.plainText) || it.isTable || it.isChart;
      if (hasMeaningfulContent && it.width > 4 && it.height > 4) {
        const tol = 12; // 12px tolerance for edge-hugging labels/page numbers
        const box = it.aabb || {
          left: it.left,
          top: it.top,
          right: it.left + it.width,
          bottom: it.top + it.height,
          width: it.width,
          height: it.height,
        };
        if (
          box.left < -tol ||
          box.top < -tol ||
          box.right > slideW + tol ||
          box.bottom > slideH + tol
        ) {
          issues.push({
            gate: "layout_geometry",
            severity: "fail",
            code: "element_out_of_bounds",
            slide: slideNo,
            element: it.name,
            bounds: {
              left: Math.round(box.left),
              top: Math.round(box.top),
              width: Math.round(box.width),
              height: Math.round(box.height),
              rotation: it.rotation || 0,
            },
            message: `Slide ${slideNo} element "${it.name}" (AABB ${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.width)}x${Math.round(box.height)}${it.rotation ? ` rot=${it.rotation}°` : ""}) overflows slide canvas ${Math.round(slideW)}x${Math.round(slideH)}`,
          });
        }
      }

      // Fake typed bullets + Space-padding alignment + WCAG contrast checks (using unified scene effectiveBgRgb & role)
      const shapeBgRgb = it.effectiveBgRgb;
      let contrastFlagged = it.isBackgroundDecor;

      for (const p of it.paras) {
        if (!p.hasNativeBullet && p.hasBuNone && /^\s*[•●▪▸]\s+\S/.test(p.text)) {
          issues.push({
            gate: "layout_geometry",
            severity: "warn",
            code: "fake_typed_bullet",
            slide: slideNo,
            element: it.name,
            message: `Slide ${slideNo} "${it.name}" uses literal bullet character in text instead of native <a:buChar> hanging indent`,
          });
        }
        if (/ {8,}/.test(p.text)) {
          issues.push({
            gate: "layout_geometry",
            severity: "fail",
            code: "space_padding_alignment",
            slide: slideNo,
            element: it.name,
            message: `Slide ${slideNo} "${it.name}" uses 8+ consecutive spaces for layout spacing ("${p.text.trim().slice(0, 32)}") — use native alignment, tabs, or table cells`,
          });
        } else if (/ {4,}/.test(p.text)) {
          issues.push({
            gate: "layout_geometry",
            severity: "warn",
            code: "space_padding_alignment",
            slide: slideNo,
            element: it.name,
            message: `Slide ${slideNo} "${it.name}" uses 4+ consecutive spaces ("${p.text.trim().slice(0, 32)}") which may drift across Office/WPS fonts`,
          });
        }

        if (shapeBgRgb && !contrastFlagged) {
          for (const r of p.runs || []) {
            if (!r.colorHex || !r.text.trim()) continue;
            const txtRgb = parseHexRgb(r.colorHex);
            if (!txtRgb) continue;
            const cr = wcagContrastRatio(txtRgb, shapeBgRgb);
            if (cr < 1.45) {
              contrastFlagged = true;
              issues.push({
                gate: "layout_geometry",
                severity: "fail",
                code: "low_contrast_text",
                slide: slideNo,
                element: it.name,
                contrastRatio: Number(cr.toFixed(2)),
                message: `Slide ${slideNo} "${it.name}" text (#${r.colorHex}) has unreadable contrast against background (${cr.toFixed(2)}:1): "${r.text.trim().slice(0, 20)}"`,
              });
              break;
            } else if (cr < 2.0) {
              contrastFlagged = true;
              issues.push({
                gate: "layout_geometry",
                severity: "warn",
                code: "low_contrast_text",
                slide: slideNo,
                element: it.name,
                contrastRatio: Number(cr.toFixed(2)),
                message: `Slide ${slideNo} "${it.name}" has low text/background contrast (${cr.toFixed(2)}:1) on "${r.text.trim().slice(0, 20)}"`,
              });
              break;
            }
          }
        }
      }

      const inlineDim = it.isVerticalText ? it.height : it.width;
      const blockDim = it.isVerticalText ? it.width : it.height;

      // Inscribed horizontal width overflow / orphan wrap check (uses unified scene `it.inscribed` & `it.paraMetrics`)
      if (checkTextOverflow && it.tag === "p:sp" && it.plainText && inlineDim >= 30 && blockDim >= 16) {
        const { isNarrowGeom, effW, effH: inscribedH } = it.inscribed;
        const nonEmptyMetrics = it.paraMetrics.filter((pm) => pm.cleanText.length > 0);
        if (nonEmptyMetrics.length === 1 && (it.noWrap || it.hasVisibleFillOrBorder)) {
          const pm0 = nonEmptyMetrics[0];
          const fontPx = pm0.maxPt / 0.75;
          const lineW = pm0.lineW;
          // Small circle/ellipse micro-badges (<=2 chars, e.g. "+", "VS", "01", "S级") sit along the full diameter,
          // NOT squeezed into the 0.707x corner-inscribed square meant for multi-line wrapped paragraphs.
          const isShortEllipseBadge = it.prst === "ellipse" && [...pm0.cleanText].length <= 2;
          const effWCheck = isShortEllipseBadge
            ? Math.max(effW, inlineDim * 0.92 - it.insets.l - it.insets.r)
            : effW;
          const effHCheck = isShortEllipseBadge
            ? Math.max(inscribedH, blockDim * 0.92 - it.insets.t - it.insets.b)
            : inscribedH;
          const ratio = lineW / Math.max(12, effWCheck);
          const hasMultiCharLatin0 = /[A-Za-z]{2,}/.test(pm0.cleanText);
          const wrappedLines = it.noWrap
            ? 1
            : hasMultiCharLatin0
              ? measureLatinWordWrap(pm0.cleanText, fontPx, effWCheck).lines
              : Math.max(1, Math.ceil(lineW / Math.max(12, effWCheck)));
          const estHInscribed = wrappedLines * fontPx * pm0.p.lineMult;

          const horizFail = (it.noWrap && ratio > 1.38) || (it.prst === "diamond" && ratio > 1.25);
          const vertFail =
            (it.prst === "diamond" && estHInscribed > effHCheck * 1.15) ||
            (isNarrowGeom &&
              estHInscribed > effHCheck * 1.25 &&
              !(it.prst === "roundRect" && wrappedLines === 1 && fontPx <= blockDim * 0.95));
          if (horizFail || vertFail) {
            const detailMsg =
              !horizFail && vertFail
                ? `text height (~${Math.round(estHInscribed)}px) overflows inscribed height (${Math.round(effHCheck)}px)`
                : `text width (~${Math.round(lineW)}px) overflows inscribed width (${Math.round(effWCheck)}px)`;
            issues.push({
              gate: "text_overflow",
              severity: "fail",
              code: "inscribed_width_overflow",
              slide: slideNo,
              element: it.name,
              bounds: { left: Math.round(it.left), top: Math.round(it.top), width: Math.round(it.width), height: Math.round(it.height) },
              message: `Slide ${slideNo} "${it.name}" (${it.prst}, ${Math.round(it.left)},${Math.round(it.top)} ${Math.round(it.width)}x${Math.round(it.height)}px) ${detailMsg}: "${pm0.cleanText.slice(0, 24)}"`,
            });
          } else if (
            (it.noWrap && ratio > 1.15) ||
            (isNarrowGeom && !isShortEllipseBadge && ratio > 1.12) ||
            (it.hasVisibleFillOrBorder && blockDim <= fontPx * 2.1 && ratio > 1.15)
          ) {
            issues.push({
              gate: "text_overflow",
              severity: "warn",
              code: "inscribed_width_overflow",
              slide: slideNo,
              element: it.name,
              message: `Slide ${slideNo} "${it.name}" (${it.prst}) label width (~${Math.round(lineW)}px) is tight for inscribed box (${Math.round(effWCheck)}px) — risk of orphan wrap across fonts`,
            });
          }
        } else if (nonEmptyMetrics.length > 1 && (it.prst === "diamond" || it.prst === "triangle")) {
          // Multi-paragraph text inside diamond/triangle tapers sharply toward top/bottom tips
          const multiEffW = Math.max(16, it.width * 0.50 - it.insets.l - it.insets.r);
          const multiEffH = Math.max(16, it.height * 0.56 - it.insets.t - it.insets.b);
          let totalH = 0;
          let maxRatio = 0;
          let worstLine = "";
          for (const pm of nonEmptyMetrics) {
            const fontPx = pm.maxPt / 0.75;
            const r = pm.lineW / multiEffW;
            if (r > maxRatio) {
              maxRatio = r;
              worstLine = pm.cleanText;
            }
            const lines = /[A-Za-z]{2,}/.test(pm.cleanText)
              ? measureLatinWordWrap(pm.cleanText, fontPx, multiEffW).lines
              : Math.max(1, Math.ceil(pm.lineW / multiEffW));
            totalH += lines * fontPx * pm.p.lineMult;
          }
          if (totalH > multiEffH * 1.15 || maxRatio > 1.35) {
            issues.push({
              gate: "text_overflow",
              severity: "fail",
              code: "inscribed_width_overflow",
              slide: slideNo,
              element: it.name,
              message: `Slide ${slideNo} "${it.name}" (${it.prst}, ${Math.round(it.width)}x${Math.round(it.height)}px) multi-line text clips narrow diamond/triangle tips (estH ~${Math.round(totalH)}px vs ${Math.round(multiEffH)}px, line "${worstLine.slice(0, 20)}") — shorten text or enlarge diamond`,
            });
          } else if (maxRatio > 1.08) {
            issues.push({
              gate: "text_overflow",
              severity: "warn",
              code: "inscribed_width_overflow",
              slide: slideNo,
              element: it.name,
              message: `Slide ${slideNo} "${it.name}" (${it.prst}) multi-line text ("${worstLine.slice(0, 20)}") risks orphan wrap near diamond/triangle edge`,
            });
          }
        }
      }

      // Unbroken Latin word clipping / mid-word split check inside narrow inscribed geometry
      if (
        checkTextOverflow &&
        !masterMode &&
        it.tag === "p:sp" &&
        it.plainText &&
        !it.isBackgroundDecor &&
        inlineDim >= 28 &&
        blockDim >= 16 &&
        (it.inscribed.isNarrowGeom || (it.hasVisibleFillOrBorder && it.inscribed.effW <= 175))
      ) {
        const effW = it.inscribed.effW;
        for (const pm of it.paraMetrics) {
          if (!pm.cleanText || !/[A-Za-z]{4,}/.test(pm.cleanText)) continue;
          const fontPx = pm.maxPt / 0.75;
          const wrapInfo = measureLatinWordWrap(pm.cleanText, fontPx, effW);
          if (wrapInfo.maxUnbrokenWord.length >= 4 && wrapInfo.maxUnbrokenWordPx > effW * 1.12) {
            issues.push({
              gate: "text_overflow",
              severity: "fail",
              code: "narrow_shape_word_clip",
              slide: slideNo,
              element: it.name,
              word: wrapInfo.maxUnbrokenWord,
              message: `Slide ${slideNo} "${it.name}" (${it.prst}, effW ${Math.round(effW)}px) clips or mid-word splits unbroken Latin word "${wrapInfo.maxUnbrokenWord}" (~${Math.round(wrapInfo.maxUnbrokenWordPx)}px at ${pm.maxPt}pt) — widen shape, reduce fontSize, or shorten label`,
            });
            break;
          }
        }
      }

      // Dirty system emoji/symbol bullet hacks & fake-form bracket strings
      if (it.tag === "p:sp" && it.plainText) {
        const fakeFormM = it.plainText.match(/\[\s*[\u4e00-\u9fffA-Za-z0-9\s/]{2,18}\s*\]\s*[|｜]\s*\[\s*[\u4e00-\u9fffA-Za-z0-9\s/]{2,18}\s*\]/);
        if (fakeFormM) {
          issues.push({
            gate: "layout_geometry",
            severity: "fail",
            code: "fake_form_brackets",
            slide: slideNo,
            element: it.name,
            message: `Slide ${slideNo} "${it.name}" uses plain-text bracket strings ("${fakeFormM[0].slice(0, 32)}") to fake a form UI — build real separate input box shapes and submit button instead`,
          });
        }
        // Standard Unicode pictographic emoji + triangular fake-bullet scanner (exempts corporate ©®™ & trend arrows)
        const emojiScanText = it.plainText.replace(/[©®™↔↕↖↗↘↙↩↪]/g, "");
        const emojiM = emojiScanText.match(/[\p{Extended_Pictographic}▶◀▸◂►◄]/u);
        if (emojiM) {
          const isLeadPrefix = /^\s*[\p{Extended_Pictographic}▶▸►]/u.test(emojiScanText);
          issues.push({
            gate: "layout_geometry",
            severity: isLeadPrefix ? "fail" : "warn",
            code: "dirty_emoji_symbol",
            slide: slideNo,
            element: it.name,
            message: `Slide ${slideNo} "${it.name}" contains system emoji/symbol "${emojiM[0]}" which renders as an ugly monochrome/gray box in LibreOffice/WPS — draw a native vector shape or use makeBulletList()`,
          });
        }
        // Unmatched Chinese guillemet `《` used as fake crescent-moon/arrow icon (e.g. "DAY 50 《 标题")
        if (it.plainText.includes("《") && !it.plainText.includes("》")) {
          issues.push({
            gate: "layout_geometry",
            severity: "fail",
            code: "dirty_emoji_symbol",
            slide: slideNo,
            element: it.name,
            message: `Slide ${slideNo} "${it.name}" uses unmatched "《" as a fake decorative icon ("${it.plainText.slice(0, 28)}") — draw a native vector shape instead`,
          });
        }
        // Tiny non-footer body text check (<9pt fail, 9–11.9pt warn; ignores <=5-char micro-badges like "01"/"Q1")
        const isEdgeFooterOrHeader = it.top <= 48 || it.top + it.height >= slideH - 36;
        if (!isEdgeFooterOrHeader && it.plainText.length >= 6) {
          const runPts = [];
          for (const p of it.paras) {
            if (!p.text.trim()) continue;
            if (p.runs && p.runs.length > 0) {
              for (const r of p.runs) {
                if (r.text.trim()) runPts.push(r.fontPt ?? p.fontPt ?? 14);
              }
            } else {
              runPts.push(p.fontPt || 14);
            }
          }
          const minRunPt = runPts.length > 0 ? Math.min(...runPts) : 14;
          if (minRunPt < 9) {
            issues.push({
              gate: "layout_geometry",
              severity: "fail",
              code: "tiny_body_font_size",
              slide: slideNo,
              element: it.name,
              message: `Slide ${slideNo} "${it.name}" uses unreadable ${minRunPt}pt body text ("${it.plainText.slice(0, 24)}") — body text must be >=9pt (recommended >=12pt)`,
            });
          } else if (minRunPt < 12 && !(minRunPt >= 10 && it.plainText.length <= 14)) {
            issues.push({
              gate: "layout_geometry",
              severity: "warn",
              code: "tiny_body_font_size",
              slide: slideNo,
              element: it.name,
              message: `Slide ${slideNo} "${it.name}" uses ${minRunPt}pt body text ("${it.plainText.slice(0, 24)}") — below the 12pt body guideline`,
            });
          }
        }
      }

      // Vertical text overflow & single-character widow/orphan wrap check (uses unified scene `it.inscribed` & `it.paraMetrics`)
      if (it.plainText) {
        it.maxRenderedLineW = it.paraMetrics.reduce((mx, pm) => Math.max(mx, pm.lineW), 0);
      }
      if (checkTextOverflow && it.plainText && !it.noWrap && inlineDim >= 40 && blockDim >= 24) {
        const isNarrowGeom = Boolean(it.inscribed?.isNarrowGeom);
        const isCompactFilledBox = Boolean(it.hasVisibleFillOrBorder) && blockDim <= 84;
        const innerW = Math.max(16, it.inscribed ? it.inscribed.effW : inlineDim - it.insets.l - it.insets.r);
        const innerH = Math.max(12, it.inscribed ? it.inscribed.effH : blockDim - it.insets.t - it.insets.b);
        const wrapW = isNarrowGeom ? innerW : innerW * 1.06;
        let estH = 0;
        let widowFlagged = false;
        let narrowOrphanFlagged = false;
        const nonEmptyCount = it.paraMetrics.filter((pm) => pm.cleanText.length > 0).length;
        let seenNonEmpty = 0;
        for (const pm of it.paraMetrics) {
          const fontPx = pm.maxPt / 0.75;
          const charCount = Math.max(1, [...pm.cleanText].length);
          const hasMultiCharLatin = /[A-Za-z]{2,}/.test(pm.cleanText);
          const latinWrap = hasMultiCharLatin ? measureLatinWordWrap(pm.cleanText, fontPx, wrapW) : null;
          const lines = hasMultiCharLatin
            ? latinWrap.lines
            : Math.min(charCount, Math.max(1, Math.ceil(pm.lineW / wrapW)));
          if (pm.cleanText.length > 0) {
            if (seenNonEmpty > 0) estH += pm.p.spcBefPx || 0;
            seenNonEmpty++;
            estH += lines * fontPx * pm.p.lineMult;
            if (seenNonEmpty < nonEmptyCount) estH += pm.p.spcAftPx || 0;
          } else {
            estH += fontPx * pm.p.lineMult * 0.6;
          }
          const cleanNoSpace = pm.cleanText.replace(/\s+/g, "");
          const cjkCount = (cleanNoSpace.match(/[\u4e00-\u9fff]/g) || []).length;
          if (!masterMode && lines >= 2 && cleanNoSpace.length >= 3) {
            const remainderPx = pm.lineW - (lines - 1) * innerW;
            const lastLinePx = hasMultiCharLatin ? latinWrap.lastLineW : pm.lineW - (lines - 1) * wrapW;
            if (
              !narrowOrphanFlagged &&
              isNarrowGeom &&
              cjkCount >= 3 &&
              cleanNoSpace.length <= 10 &&
              remainderPx > 0 &&
              remainderPx <= fontPx * 1.38 &&
              /[\u4e00-\u9fff]/.test(cleanNoSpace.slice(-1))
            ) {
              narrowOrphanFlagged = true;
              widowFlagged = true;
              issues.push({
                gate: "text_overflow",
                severity: "fail",
                code: "narrow_shape_orphan_wrap",
                slide: slideNo,
                element: it.name,
                message: `Slide ${slideNo} "${it.name}" (${it.prst}) breaks short CJK phrase "${pm.cleanText}" into a 1-char orphan wrap inside inscribed width (${Math.round(innerW)}px) — shorten to 2–3 chars, lower fontSize, or widen shape`,
              });
            } else if (
              !widowFlagged &&
              !isVerifiedTplClone &&
              pm.maxPt >= 20 &&
              innerW >= fontPx * 2.2 &&
              lastLinePx > fontPx * 0.35 &&
              lastLinePx <= fontPx * 1.15 &&
              /[\u4e00-\u9fff%％万亿+＋倍]$/.test(cleanNoSpace)
            ) {
              widowFlagged = true;
              issues.push({
                gate: "text_overflow",
                severity: "fail",
                code: "headline_orphan_wrap",
                slide: slideNo,
                element: it.name,
                bounds: { left: Math.round(it.left), top: Math.round(it.top), width: Math.round(it.width), height: Math.round(it.height) },
                message: `Slide ${slideNo} "${it.name}" (${Math.round(pm.maxPt)}pt at ${Math.round(it.left)},${Math.round(it.top)} ${Math.round(it.width)}x${Math.round(it.height)}) wraps trailing single char/unit onto a new line ("...${pm.cleanText.slice(-8)}") — widen box, reduce fontSize slightly, or tighten copy`,
              });
            } else if (
              !widowFlagged &&
              pm.cleanText.length >= 4 &&
              innerW >= fontPx * 2.5 &&
              remainderPx > 0 &&
              remainderPx <= fontPx * 1.55
            ) {
              const tail = pm.cleanText.slice(-2);
              if (/[\u4e00-\u9fff]/.test(tail)) {
                widowFlagged = true;
                issues.push({
                  gate: "text_overflow",
                  severity: "warn",
                  code: "widow_orphan_line",
                  slide: slideNo,
                  element: it.name,
                  message: `Slide ${slideNo} "${it.name}" risks single-character widow wrap ("...${pm.cleanText.slice(-6)}") — widen box slightly or trim 1–2 chars`,
                });
              }
            }
          }
        }
        it.estTextH = estH;
        const overCompact = isCompactFilledBox && estH > innerH * 1.2 && estH - innerH >= 8;
        const overStandard = estH > innerH * 1.32 && estH - innerH > 18;
        if (it.hasNoAutofit && (overCompact || overStandard)) {
          issues.push({
            gate: "text_overflow",
            severity: "fail",
            code: "vertical_text_overflow",
            slide: slideNo,
            element: it.name,
            bounds: { left: Math.round(it.left), top: Math.round(it.top), width: Math.round(it.width), height: Math.round(it.height) },
            message: `Slide ${slideNo} "${it.name}" at (${Math.round(it.left)},${Math.round(it.top)} ${Math.round(it.width)}x${Math.round(it.height)}) text height (~${Math.round(estH)}px) overflows box height (${Math.round(innerH)}px): "${it.plainText.slice(0, 36)}..."`,
          });
        }
      }

      // Anti-AI-Slop & Client Placeholder Leak check (exempt in Phase-1 `masterMode` skeleton builds!)
      if (!masterMode && antiSlop !== "off" && it.plainText) {
        for (const rule of CHINESE_AI_SLOP_PATTERNS) {
          rule.re.lastIndex = 0;
          const hit = rule.re.exec(it.plainText);
          if (hit) {
            // Exempt concise single-line Chinese title/nav/pill middot separators (`趋势 · 人群 · 打法`, <=28 chars, no `•`)
            if (
              rule.id === "slop_bullet_chain" &&
              !hit[0].includes("•") &&
              !it.plainText.includes("\n") &&
              it.plainText.trim().length <= 28
            ) {
              continue;
            }
            issues.push({
              gate: "anti_slop",
              severity: antiSlop === "fail" ? "fail" : "warn",
              code: rule.id,
              slide: slideNo,
              element: it.name,
              message: `Slide ${slideNo} "${it.name}" triggered ${rule.label}: "${hit[0]}"`,
            });
          }
        }
      }
    }

    // 2) Nested-Textbox-Inside-Colored-Shape Detector (uses unified scene zIndex & isStrokeOnlyCustomPath)
    // Exempt slides whose untouched geometry matches a cryptographically fingerprinted external `.pptx` template clone.
    if (!isVerifiedTplClone) {
      const emptyPaintedShapes = items.filter((x) => {
        if (x.tag !== "p:sp" || x.plainText || !x.hasVisibleFillOrBorder || x.width < 24 || x.height < 16) return false;
        const isHollowDecorFrame = !x.hasSolidFill && !x.hasGradOrBlipFill && (x.width >= 300 || x.height >= 180);
        const isHollowRingGeom = x.prst === "donut" || x.prst === "blockArc" || x.prst === "arc";
        const isLargeZonePanel = x.width * x.height >= slideW * slideH * 0.26;
        return !x.isStrokeOnlyCustomPath && !isHollowDecorFrame && !isHollowRingGeom && !isLargeZonePanel;
      });
      const transparentTextShapes = items.filter(
        (x) => x.tag === "p:sp" && x.plainText.length >= 1 && (x.isTextbox || !x.hasVisibleFillOrBorder) && x.width >= 16 && x.height >= 12
      );
      for (const bg of emptyPaintedShapes) {
        const bgArea = Math.max(1, bg.aabb.width * bg.aabb.height);
        const containedCandidates = [];
        for (const tb of transparentTextShapes) {
          if (bg.zIndex > tb.zIndex) continue; // Only flag painted container drawn BEHIND textbox
          const tbArea = Math.max(1, tb.aabb.width * tb.aabb.height);
          const { ix, iy, area: interArea } = aabbIntersectionArea(bg.aabb, tb.aabb);
          if (ix <= 4 || iy <= 4) continue;
          const tbContainedRatio = interArea / tbArea;
          if (tbContainedRatio >= 0.7) {
            containedCandidates.push({ tb, tbArea, tbContainedRatio });
          }
        }
        // Exempt genuine multi-textbox design cards (>=2 independent transparent textboxes inside one painted card,
        // e.g. giant KPI number + small caption, which physically cannot merge into a single `<p:sp>`).
        if (containedCandidates.length !== 1) continue;
        const { tb, tbArea } = containedCandidates[0];
        const areaRatio = Math.max(bgArea, tbArea) / Math.min(bgArea, tbArea);
        // Only flag when the textbox is actually nested inside a container large enough to host it (exempts shorter editorial highlighter strips behind giant display titles)
        const containerCanHoldText = bg.aabb.height >= tb.aabb.height * 0.78 && bg.aabb.width >= tb.aabb.width * 0.78;
        if (areaRatio <= 2.4 && containerCanHoldText) {
          issues.push({
            gate: "layout_geometry",
            severity: strictInShape ? "fail" : "warn",
            code: "nested_textbox_in_shape",
            slide: slideNo,
            elements: [bg.name, tb.name],
            message: `Slide ${slideNo} overlays textbox "${tb.name}" ("${tb.plainText.slice(0, 18)}") on empty colored shape "${bg.name}" — put fill + text on a single <p:sp> instead`,
          });
        }
      }
    }

    // 3) Full-bleed & multi-tile sliced bitmap imposter check (严禁整页贴图或切块拼图冒充可编辑重绘；允许“全出血氛围底图 + 真实可编辑标题”与多图画册/笔记墙)
    // Pure-graphic slides cloned untouched from an external `.pptx` template (where the original template itself had no editable text, e.g. official THANKS back cover) are exempted via cryptographic geometry fingerprint.
    if (!allowFullBgPic && !(isVerifiedTplClone && !tplCloneRec.hadEditableText)) {
      const slideArea = slideW * slideH;
      const allPics = items.filter((x) => x.isPic && x.width > 8 && x.height > 8);
      const fullPics = allPics.filter((x) => x.width * x.height >= slideArea * 0.88);
      const editableTextShapes = items.filter((x) => x.tag === "p:sp" && x.plainText.length >= 2);
      const totalEditableChars = editableTextShapes.reduce((acc, x) => acc + x.plainText.trim().length, 0);
      const dataObjCount = items.filter((x) => x.isTable || x.isChart).length;
      if (
        fullPics.length > 0 &&
        dataObjCount === 0 &&
        (editableTextShapes.length === 0 || (editableTextShapes.length === 1 && totalEditableChars <= 6))
      ) {
        issues.push({
          gate: "layout_geometry",
          severity: "fail",
          code: "full_bleed_pic_imposter",
          slide: slideNo,
          element: fullPics[0].name,
          message: `Slide ${slideNo} contains a full-bleed bitmap "${fullPics[0].name}" with almost no native editable shapes/text — rebuild natively instead of pasting a flat slide image`,
        });
      } else if (allPics.length >= 2 && dataObjCount === 0 && totalEditableChars <= 15) {
        // Compute non-double-counted bitmap union coverage on a 64x36 grid to catch sliced-screenshot cheats
        // without false-failing KOL walls / lookbooks that carry real native titles, tags, and commentary (>15 chars).
        const GW = 64;
        const GH = 36;
        let coveredCells = 0;
        for (let gy = 0; gy < GH; gy++) {
          const py = ((gy + 0.5) / GH) * slideH;
          for (let gx = 0; gx < GW; gx++) {
            const px = ((gx + 0.5) / GW) * slideW;
            if (allPics.some((p) => px >= p.aabb.left && px <= p.aabb.right && py >= p.aabb.top && py <= p.aabb.bottom)) {
              coveredCells++;
            }
          }
        }
        const unionCov = coveredCells / (GW * GH);
        if (unionCov >= 0.8) {
          issues.push({
            gate: "layout_geometry",
            severity: "fail",
            code: "sliced_pic_imposter",
            slide: slideNo,
            picCount: allPics.length,
            coveragePct: Math.round(unionCov * 100),
            message: `Slide ${slideNo} tiles ${allPics.length} bitmaps covering ${Math.round(unionCov * 100)}% of canvas with almost no editable text (${totalEditableChars} chars) — rebuild layout natively instead of slicing a reference image into tiles`,
          });
        }
      }
    }

    // 3b) Opaque solid shape covering a large underlying background image (严禁100%不透明色块把全出血底图完全遮死)
    {
      const slideArea = slideW * slideH;
      for (let pi = 0; pi < items.length; pi++) {
        const pic = items[pi];
        if (!pic.isPic) continue;
        const picArea = pic.width * pic.height;
        if (picArea < slideArea * 0.45) continue;
        for (let si = pi + 1; si < items.length; si++) {
          const sp = items[si];
          if (sp.tag !== "p:sp" || !sp.solidFillHex) continue; // solidFillHex is non-null ONLY when 100% opaque (no <a:alpha>)
          const ix = Math.max(0, Math.min(pic.left + pic.width, sp.left + sp.width) - Math.max(pic.left, sp.left));
          const iy = Math.max(0, Math.min(pic.top + pic.height, sp.top + sp.height) - Math.max(pic.top, sp.top));
          if (ix <= 4 || iy <= 4) continue;
          const covRatio = (ix * iy) / picArea;
          if (covRatio >= 0.65) {
            issues.push({
              gate: "layout_geometry",
              severity: "fail",
              code: "opaque_overlay_hides_bg_image",
              slide: slideNo,
              elements: [pic.name, sp.name],
              message: `Slide ${slideNo} 100% opaque shape "${sp.name}" (#${sp.solidFillHex}, no <a:alpha>) buries ${Math.round(covRatio * 100)}% of background image "${pic.name}" — use semi-transparent fill (e.g. "#${sp.solidFillHex}/65%" or { color, opacity: 0.65 }) or fill: "none"`,
            });
          } else if (covRatio >= 0.35 && sp.width * sp.height >= slideArea * 0.25 && sp.plainText.length > 0) {
            issues.push({
              gate: "layout_geometry",
              severity: "warn",
              code: "opaque_overlay_hides_bg_image",
              slide: slideNo,
              elements: [pic.name, sp.name],
              message: `Slide ${slideNo} opaque box "${sp.name}" (#${sp.solidFillHex}) blocks ${Math.round(covRatio * 100)}% of background photo "${pic.name}" — consider fill: "none" or translucent fill for glass/frame overlays`,
            });
          }
        }
      }
    }

    // 3c) Z-order Occlusion Check (unified scene: exact rotated/non-rect area + text ink rect occlusion)
    for (let ti = 0; ti < items.length; ti++) {
      const tb = items[ti];
      if (tb.tag !== "p:sp" || tb.plainText.length < 2 || tb.width <= 12 || tb.height <= 12) continue;
      if (tb.isBackgroundDecor) continue;
      const tbArea = trueShapeArea(tb);
      const tbInk = computeTextInkRect(tb, { includeOverflow: true });
      const tbInkShape = {
        left: tbInk.left,
        top: tbInk.top,
        width: tbInk.width,
        height: tbInk.height,
        rotation: 0,
        flipH: false,
        flipV: false,
        prst: "rect",
        adjVal: 0,
        aabb: tbInk,
      };
      const tbInkArea = Math.max(1, tbInk.width * tbInk.height);
      const isUnrotatedFreeText = !tb.hasVisibleFillOrBorder && Math.abs(tb.rotation || 0) < 8 && !tb.isVerticalText;
      const tbEvalShape = isUnrotatedFreeText ? tbInkShape : tb;
      const tbEvalArea = isUnrotatedFreeText ? tbInkArea : tbArea;

      for (let oi = ti + 1; oi < items.length; oi++) {
        const ov = items[oi];
        if (!ov.isOpaqueOccluder) continue;
        const ovArea = trueShapeArea(ov);
        // Exempt intentional small nested badge inside a huge filled container card
        if (ov.plainText && tb.hasVisibleFillOrBorder && tb.height >= 96 && tbArea / ovArea > 4.5) continue;

        const { ix, iy, area } = estimateShapeIntersectionArea(tbEvalShape, ov);
        const covRatio = area / tbEvalArea;
        let inkHit = false;
        let inkPct = 0;
        if (!isUnrotatedFreeText && Math.abs(tb.rotation || 0) < 8 && !tb.isVerticalText && (tb.prst === "ellipse" || tb.height <= 130)) {
          const inkRes = estimateShapeIntersectionArea(tbInkShape, ov);
          inkPct = inkRes.area / tbInkArea;
          if (inkRes.ix >= 6 && inkRes.iy >= 8 && inkPct >= 0.08) {
            inkHit = true;
          }
        }
        const isRotatedOrFreeTextOccluded =
          (!tb.hasVisibleFillOrBorder || Math.abs(tb.rotation || 0) >= 8) &&
          area >= 650 &&
          covRatio >= 0.10;
        if ((ix > 6 && iy > 6 && (covRatio >= 0.16 || isRotatedOrFreeTextOccluded)) || inkHit) {
          const pct = Math.round(Math.max(covRatio, inkPct) * 100);
          issues.push({
            gate: "layout_geometry",
            severity: "fail",
            code: "z_order_text_occluded",
            slide: slideNo,
            elements: [tb.name, ov.name],
            overlapPct: pct,
            message: `Slide ${slideNo} foreground "${ov.name}" (drawn after "${tb.name}") occludes ${pct}% of text "${tb.plainText.slice(0, 24)}" — separate coordinates or adjust z-order`,
          });
          break;
        }
      }
    }

    // 3d) Unified Text-vs-Image Collision Check (both Z-orders: catches title crashing into corner logo OR overflowing body spilling into photo below)
    {
      const slideArea = slideW * slideH;
      // Check opaque photos/thumbnails + compact chrome/logos; exempt large transparent RGBA hero artwork (e.g. cover petals)
      const nonBgPics = items.filter((x) => {
        if (!x.isPic || x.width < 16 || x.height < 16) return false;
        const pArea = x.width * x.height;
        if (pArea >= slideArea * 0.45) return false;
        if (pArea >= slideArea * 0.22 && !x.isOpaqueOccluder) return false;
        return true;
      });
      if (nonBgPics.length > 0) {
        for (const tb of items) {
          if (tb.tag !== "p:sp" || tb.plainText.length < 2 || tb.width <= 12 || tb.height <= 12) continue;
          if (tb.isBackgroundDecor) continue;
          const tbInk = computeTextInkRect(tb, { includeOverflow: true });
          const tbInkShape = {
            left: tbInk.left,
            top: tbInk.top,
            width: tbInk.width,
            height: tbInk.height,
            rotation: 0,
            flipH: false,
            flipV: false,
            prst: "rect",
            adjVal: 0,
            aabb: tbInk,
          };
          const inkArea = Math.max(1, tbInk.width * tbInk.height);
          for (const pic of nonBgPics) {
            // Use exact non-rect geometry so circular (`ellipse`) avatars do not false-trigger on transparent bounding corners
            const { ix, iy, area } = estimateShapeIntersectionArea(tbInkShape, pic);
            if (ix < 8 || iy < 6 || area <= 0) continue;
            const picArea = trueShapeArea(pic);
            const inkCovRatio = area / inkArea;
            const picCovRatio = area / picArea;
            // Exempt intentional hero/overlay text centered cleanly INSIDE a larger background photo card
            // (contrast/clutter on intentional text-over-photo cards is audited by L3 pixel audit).
            if (inkCovRatio >= 0.78 && pic.width >= tbInk.width * 0.88 && pic.height >= tbInk.height * 0.88) {
              continue;
            }
            const isOverflowSpill = tb.estTextH > tb.height && iy >= 6 && ix >= 32 && picCovRatio >= 0.08;
            if (picCovRatio >= 0.14 || (inkCovRatio >= 0.10 && iy >= 8 && ix >= 16) || isOverflowSpill) {
              issues.push({
                gate: "layout_geometry",
                severity: "fail",
                code: "text_pic_collision",
                slide: slideNo,
                elements: [tb.name, pic.name],
                overlapPct: Math.round(Math.max(picCovRatio, inkCovRatio) * 100),
                bounds: [
                  { element: tb.name, left: Math.round(tb.left), top: Math.round(tb.top), width: Math.round(tb.width), height: Math.round(tb.height) },
                  { element: pic.name, left: Math.round(pic.left), top: Math.round(pic.top), width: Math.round(pic.width), height: Math.round(pic.height) },
                ],
                message: `Slide ${slideNo} text "${tb.name}" (${Math.round(tb.left)},${Math.round(tb.top)} ${Math.round(tb.width)}x${Math.round(tb.height)}, "${tb.plainText.slice(0, 22)}") collides with image "${pic.name}" (${Math.round(pic.left)},${Math.round(pic.top)} ${Math.round(pic.width)}x${Math.round(pic.height)}) — shorten/narrow text, move image, or increase gap`,
              });
              break;
            }
          }
        }
      }
    }

    // 3b) Z-Order Image-Slot Occlusion Check: a replaceable `slot:*` <p:pic> must not be buried (>=55%) under a later opaque shape
    // (Translucent scrims have `isOpaqueOccluder === false`, and corner badges cover <45%; catches e.g. burying icon/photo slots under opaque header bars!)
    for (let pi = 0; pi < items.length; pi++) {
      const pic = items[pi];
      if (!pic.isPic || pic.isBackgroundDecor || pic.width <= 12 || pic.height <= 12) continue;
      if (!/^slot[:_-]/i.test(pic.name || "")) continue;
      const picArea = Math.max(1, pic.aabb.width * pic.aabb.height);
      if (picArea >= slideW * slideH * 0.55) continue; // Full-bleed background hero photos intentionally hold content cards above them
      for (let oi = pi + 1; oi < items.length; oi++) {
        const ov = items[oi];
        if (!ov.isOpaqueOccluder) continue;
        const { ix, iy, area } = estimateShapeIntersectionArea(pic, ov);
        if (ix <= 6 || iy <= 6 || area <= 0) continue;
        const covRatio = area / picArea;
        if (covRatio >= 0.55) {
          issues.push({
            gate: "layout_geometry",
            severity: "fail",
            code: "z_order_image_occluded",
            slide: slideNo,
            elements: [pic.name, ov.name],
            overlapPct: Math.round(covRatio * 100),
            message: `Slide ${slideNo} foreground "${ov.name}" (drawn after "${pic.name}") buries ${Math.round(covRatio * 100)}% of image slot "${pic.name}" — separate coordinates or adjust z-order`,
          });
          break;
        }
      }
    }

    // 4) Substantive Text-on-Text Collision Check (exact geometry & true shape area for ellipse/triangle/diamond/trapezoid/rotated boxes)
    const textBoxes = items.filter(
      (x) => !x.isPic && x.plainText.length >= 2 && x.width > 12 && x.height > 12 && !x.isBackgroundDecor
    );
    for (let i = 0; i < textBoxes.length; i++) {
      for (let j = i + 1; j < textBoxes.length; j++) {
        const a = textBoxes[i];
        const b = textBoxes[j];
        const { ix, iy, area: interArea } = estimateShapeIntersectionArea(a, b);
        if (ix <= 4 || iy <= 4 || interArea <= 0) continue;
        const aArea = trueShapeArea(a);
        const bArea = trueShapeArea(b);
        const minArea = Math.min(aArea, bArea);
        // Ignore painted multi-line container card vs inner label ONLY when the larger shape actually has a visible fill/border
        // and card-like height (>=96px); never exempt a flat title textbox crashing into a top-right chrome/logo pill!
        const larger = aArea >= bArea ? a : b;
        const maxArea = Math.max(aArea, bArea);
        if (maxArea / minArea > 4.5 && larger.hasVisibleFillOrBorder && larger.height >= 96) continue;

        const minH = Math.min(a.height, b.height);
        const isSevereLineCrash =
          ix >= 24 &&
          iy >= 12 &&
          iy >= minH * 0.28 &&
          interArea / minArea >= 0.08 &&
          !larger.hasVisibleFillOrBorder;
        if (interArea / minArea > 0.22 || isSevereLineCrash) {
          issues.push({
            gate: "layout_geometry",
            severity: "fail",
            code: "text_box_collision",
            slide: slideNo,
            elements: [a.name, b.name],
            bounds: [
              { element: a.name, left: Math.round(a.left), top: Math.round(a.top), width: Math.round(a.width), height: Math.round(a.height) },
              { element: b.name, left: Math.round(b.left), top: Math.round(b.top), width: Math.round(b.width), height: Math.round(b.height) },
            ],
            message: `Slide ${slideNo} text elements "${a.name}" (${Math.round(a.left)},${Math.round(a.top)} ${Math.round(a.width)}x${Math.round(a.height)}) and "${b.name}" (${Math.round(b.left)},${Math.round(b.top)} ${Math.round(b.width)}x${Math.round(b.height)}) collide (${Math.round((interArea / minArea) * 100)}% overlap)`,
          });
        }
      }
    }

    // 5) Native `<a:tbl>` Table Cell Minimum Font Size, Narrow Column Word Clip & Row Vertical Overflow
    for (const tblMatch of xml.matchAll(/<a:tbl>([\s\S]*?)<\/a:tbl>/g)) {
      const tblInner = tblMatch[1];
      const colWidthsPx = [];
      for (const gcMatch of tblInner.matchAll(/<a:gridCol\b[^>]*\bw="(\d+)"/g)) {
        colWidthsPx.push(emuToPx(Number.parseInt(gcMatch[1], 10)));
      }
      let minTblPt = Infinity;
      let sampleCellText = "";
      let tblWordClipFlagged = false;
      let tblRowOverflowCount = 0;
      let rowIdx = 0;
      for (const trMatch of tblInner.matchAll(/<a:tr\b([^>]*)>([\s\S]*?)<\/a:tr>/g)) {
        rowIdx++;
        const trAttrs = trMatch[1] || "";
        const trHAttr = trAttrs.match(/\bh="(\d+)"/)?.[1];
        const rowHPx = trHAttr ? emuToPx(Number.parseInt(trHAttr, 10)) : 0;
        let colIdx = 0;
        for (const tcMatch of trMatch[2].matchAll(/<a:tc\b([^>]*)>([\s\S]*?)<\/a:tc>/g)) {
          const tcAttrs = tcMatch[1] || "";
          const tcInner = tcMatch[2];
          const isMergedFollower = /\b(?:hMerge|vMerge)="(?:1|true)"/i.test(tcAttrs);
          const rowSpan = Math.max(1, Number.parseInt(tcAttrs.match(/\browSpan="(\d+)"/)?.[1] || "1", 10));
          const gridSpan = Math.max(1, Number.parseInt(tcAttrs.match(/\bgridSpan="(\d+)"/)?.[1] || "1", 10));
          const cellSpanW =
            colWidthsPx.length > 0
              ? colWidthsPx.slice(colIdx, colIdx + gridSpan).reduce((sum, w) => sum + w, 0)
              : 0;
          colIdx += 1;

          const tcPrXml = tcInner.match(/<a:tcPr\b[^>]*>/)?.[0] || "";
          const marLAttr = tcPrXml.match(/\bmarL="(\d+)"/)?.[1];
          const marRAttr = tcPrXml.match(/\bmarR="(\d+)"/)?.[1];
          const marTAttr = tcPrXml.match(/\bmarT="(\d+)"/)?.[1];
          const marBAttr = tcPrXml.match(/\bmarB="(\d+)"/)?.[1];
          const marLPx = marLAttr !== undefined ? emuToPx(Number.parseInt(marLAttr, 10)) : 8;
          const marRPx = marRAttr !== undefined ? emuToPx(Number.parseInt(marRAttr, 10)) : 8;
          const marTPx = marTAttr !== undefined ? emuToPx(Number.parseInt(marTAttr, 10)) : 4.8;
          const marBPx = marBAttr !== undefined ? emuToPx(Number.parseInt(marBAttr, 10)) : 4.8;
          const effCellW = Math.max(16, cellSpanW - marLPx - marRPx);

          let cellMaxPt = 12;
          const cellTexts = [];
          const cellParas = [];
          for (const pm of tcInner.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
            const pInner = pm[1];
            const runs = [];
            for (const rMatch of pInner.matchAll(/<a:r\b[^>]*>([\s\S]*?)<\/a:r>/g)) {
              const rInner = rMatch[1];
              const rTxt = decodeXml(rInner.match(/<a:t>([\s\S]*?)<\/a:t>/)?.[1] || "");
              if (!rTxt.trim()) continue;
              cellTexts.push(rTxt);
              const szAttr = rInner.match(/<a:rPr\b[^>]*\bsz="(\d+)"/)?.[1];
              const pt = szAttr ? Number.parseInt(szAttr, 10) / 100 : 12;
              if (pt > cellMaxPt) cellMaxPt = pt;
              if (szAttr && pt < minTblPt) {
                minTblPt = pt;
                sampleCellText = rTxt.trim();
              }
              runs.push({ text: rTxt, fontPt: pt });
            }
            const pText = runs.map((r) => r.text).join("").trim();
            if (pText) {
              const spcPct = pInner.match(/<a:spcPct\b[^>]*\bval="(\d+)"/)?.[1];
              const lineMult = spcPct ? Number.parseInt(spcPct, 10) / 100000 : 1.18;
              const spcBefVal = pInner.match(/<a:spcBef>[\s\S]*?<a:spcPts\b[^>]*\bval="(\d+)"/)?.[1];
              const spcAftVal = pInner.match(/<a:spcAft>[\s\S]*?<a:spcPts\b[^>]*\bval="(\d+)"/)?.[1];
              const maxPt = runs.reduce((mx, r) => Math.max(mx, r.fontPt), 12);
              cellParas.push({
                text: pText,
                runs,
                maxPt,
                lineMult,
                spcBefPx: spcBefVal ? (Number.parseInt(spcBefVal, 10) / 100) / 0.75 : 0,
                spcAftPx: spcAftVal ? (Number.parseInt(spcAftVal, 10) / 100) / 0.75 : 0,
              });
            }
          }

          // Table row vertical overflow check (catches cells spilling into next row, e.g. 2+ wrapped lines inside 34px row)
          if (
            checkTextOverflow &&
            !isMergedFollower &&
            rowSpan === 1 &&
            rowHPx >= 16 &&
            cellSpanW > 0 &&
            cellParas.length > 0 &&
            tblRowOverflowCount < 3
          ) {
            const effRowH = Math.max(10, rowHPx - marTPx - marBPx);
            let estCellH = 0;
            for (let pi = 0; pi < cellParas.length; pi++) {
              const cp = cellParas[pi];
              const fontPx = cp.maxPt / 0.75;
              const lineW = measureParagraphWidthPx({ text: cp.text, fontPt: cp.maxPt, runs: cp.runs });
              const lines = /[A-Za-z]{2,}/.test(cp.text)
                ? measureLatinWordWrap(cp.text, fontPx, effCellW * 1.08).lines
                : Math.max(1, Math.ceil(lineW / (effCellW * 1.08)));
              if (pi > 0) estCellH += cp.spcBefPx;
              estCellH += lines * fontPx * cp.lineMult;
              if (pi < cellParas.length - 1) estCellH += cp.spcAftPx;
            }
            if (estCellH > effRowH * 1.2 && estCellH - effRowH >= 8) {
              tblRowOverflowCount++;
              issues.push({
                gate: "text_overflow",
                severity: "fail",
                code: "table_row_vertical_overflow",
                slide: slideNo,
                element: `table_r${rowIdx}_c${colIdx}`,
                message: `Slide ${slideNo} table row ${rowIdx} col ${colIdx} text height (~${Math.round(estCellH)}px) overflows row inner height (${Math.round(effRowH)}px): "${cellParas[0].text.slice(0, 26)}" — increase rowHeight, widen column, or tighten copy`,
              });
            }
          }

          if (
            checkTextOverflow &&
            !masterMode &&
            !tblWordClipFlagged &&
            !isMergedFollower &&
            cellSpanW > 0 &&
            effCellW <= 175 &&
            cellTexts.length > 0
          ) {
            const joinedCell = cellTexts.join("").trim();
            if (/[A-Za-z]{4,}/.test(joinedCell)) {
              const fontPx = cellMaxPt / 0.75;
              const wrapInfo = measureLatinWordWrap(joinedCell, fontPx, effCellW);
              if (wrapInfo.maxUnbrokenWord.length >= 4 && wrapInfo.maxUnbrokenWordPx > effCellW * 1.12) {
                tblWordClipFlagged = true;
                issues.push({
                  gate: "text_overflow",
                  severity: "fail",
                  code: "narrow_shape_word_clip",
                  slide: slideNo,
                  element: "table",
                  word: wrapInfo.maxUnbrokenWord,
                  message: `Slide ${slideNo} narrow table column (effW ${Math.round(effCellW)}px) mid-word splits unbroken Latin word "${wrapInfo.maxUnbrokenWord}" (~${Math.round(wrapInfo.maxUnbrokenWordPx)}px at ${cellMaxPt}pt) — widen column, reduce fontSize, or abbreviate header`,
                });
              }
            }
          }
        }
      }
      if (minTblPt < 9) {
        issues.push({
          gate: "layout_geometry",
          severity: "fail",
          code: "tiny_table_font_size",
          slide: slideNo,
          message: `Slide ${slideNo} table uses unreadable ${minTblPt}pt cell text ("${sampleCellText.slice(0, 20)}") — table text must be >=9pt (recommended >=12pt)`,
        });
      } else if (minTblPt < 12) {
        issues.push({
          gate: "layout_geometry",
          severity: "warn",
          code: "tiny_table_font_size",
          slide: slideNo,
          message: `Slide ${slideNo} table uses ${minTblPt}pt cell text ("${sampleCellText.slice(0, 20)}") — below the 12pt readability guideline`,
        });
      }
    }
  }

  return issues;
}

// ============================================================================
// Gate 5: Native Chart Integrity (`.xlsx` Sync + Title) & Table Arithmetic Auditor
// ============================================================================
function parseBusinessNumber(raw) {
  const s = String(raw || "").trim();
  if (!s || s === "-" || s === "—" || s === "N/A") return null;
  // Skip time ranges or pure ratios like `12:00 - 14:00`, `4.2x`, `2026年`
  if (/\d+:\d+|[xX×]$|^\d{4}年$/.test(s)) return null;

  const isPercent = s.endsWith("%");
  let mult = 1;
  if (s.includes("亿")) mult = 1e8;
  else if (s.includes("万")) mult = 1e4;

  const cleaned = s.replace(/[¥￥$,，%亿万+\s]/g, "");
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const val = Number.parseFloat(cleaned) * mult;
  return Number.isFinite(val) ? { value: val, isPercent } : null;
}

function runGate5DataEvidence(zipMap) {
  const issues = [];

  // 5A: Chart Title, CJK Font Binding & Embedded `.xlsx` Sync Check
  for (const [partName, buf] of zipMap.entries()) {
    if (!/^ppt\/charts\/.*\.xml$/.test(partName)) continue;
    const xml = buf.toString("utf8");

    // Default placeholder chart title check
    const titleTexts = [...xml.matchAll(/<c:title\b[\s\S]*?<\/c:title>/g)]
      .map((m) =>
        [...m[0].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((t) => decodeXml(t[1])).join("")
      )
      .join(" ")
      .trim();

    if (/^(?:chart title|图表标题)$/i.test(titleTexts)) {
      issues.push({
        gate: "data_evidence",
        severity: "fail",
        code: "placeholder_chart_title",
        part: partName,
        message: `Chart ${partName} still contains default placeholder title "${titleTexts}"`,
      });
    }
    if (!titleTexts && !/<c:autoTitleDeleted\b[^>]*\bval="1"/.test(xml)) {
      issues.push({
        gate: "data_evidence",
        severity: "warn",
        code: "missing_auto_title_deleted",
        part: partName,
        message: `Chart ${partName} has no title text and lacks <c:autoTitleDeleted val="1"/>`,
      });
    }

    // Blind pie/doughnut chart check: slices with neither category labels (`showCatName="1"`) nor `<c:legend>` are unreadable
    if (/<c:(?:pieChart|doughnutChart)\b/.test(xml)) {
      const hasLegend = /<c:legend\b/.test(xml);
      const hasCatLabels = /<c:showCatName\b[^>]*\bval="1"/.test(xml);
      if (!hasLegend && !hasCatLabels) {
        issues.push({
          gate: "data_evidence",
          severity: "fail",
          code: "blind_pie_chart",
          part: partName,
          message: `Pie/doughnut chart ${partName} has neither category labels (showCatName="1") nor a legend — readers cannot tell what each slice represents`,
        });
      }
    }

    // Verify embedded `.xlsx` workbook exists & matches `<c:numCache>` values
    const relsPath = path.posix.join(
      path.posix.dirname(partName),
      "_rels",
      `${path.posix.basename(partName)}.rels`
    );
    const extDataId = xml.match(/<c:externalData\b[^>]*\br:id="([^"]+)"/)?.[1];
    if (extDataId && zipMap.has(relsPath)) {
      const relsXml = zipMap.get(relsPath).toString("utf8");
      const targetMatch = relsXml.match(
        new RegExp(`<Relationship\\b[^>]*\\bId="${extDataId}"[^>]*\\bTarget="([^"]+)"`)
      );
      if (targetMatch) {
        const wbPart = resolvePosixTarget(partName, targetMatch[1]);
        if (wbPart.endsWith(".xlsx") && zipMap.has(wbPart)) {
          const wbZip = readZipBuffer(zipMap.get(wbPart));
          const sheetXml = wbZip.get("xl/worksheets/sheet1.xml")?.toString("utf8") || "";
          const sheetNums = [...sheetXml.matchAll(/<c\b[^>]*><v>(-?\d+(?:\.\d+)?)<\/v><\/c>/g)].map((m) =>
            Number.parseFloat(m[1])
          );
          const cacheNums = [
            ...xml.matchAll(/<c:numCache>[\s\S]*?<\/c:numCache>/g),
          ].flatMap((cm) =>
            [...cm[0].matchAll(/<c:pt\b[^>]*><c:v>(-?\d+(?:\.\d+)?)<\/c:v><\/c:pt>/g)].map((pm) =>
              Number.parseFloat(pm[1])
            )
          );
          if (sheetNums.length > 0 && cacheNums.length > 0) {
            // In workbook rows are by category, in chart cache grouped by series -> compare sorted multisets!
            const sSorted = [...sheetNums].sort((a, b) => a - b);
            const cSorted = [...cacheNums].sort((a, b) => a - b);
            const mismatch =
              sSorted.length !== cSorted.length ||
              sSorted.some((v, idx) => Math.abs(v - cSorted[idx]) > 1e-6);
            if (mismatch) {
              issues.push({
                gate: "data_evidence",
                severity: "fail",
                code: "chart_workbook_cache_desync",
                part: partName,
                workbook: wbPart,
                message: `Chart ${partName} <c:numCache> values do not match embedded workbook ${wbPart}`,
              });
            }
          }
        }
      }
    }
  }

  // 5B: Native `<a:tbl>` Total / Subtotal Arithmetic Check
  const NON_ADDITIVE_HEADER_RE =
    /(?:roi|roas|ctr|cvr|cpc|cpm|cpa|arpu|ltv|yoy|mom|率|增速|同比|环比|单价|均价|客单价|平均|均值|排名|编号|指数|评分|得分|占比变化)/i;
  const ADDITIVE_PERCENT_HEADER_RE = /(?:占比|份额|权重|比例|分配|构成|share|weight|mix)/i;
  const TOTAL_LABEL_RE = /^(?:合计|总计|全天合计|年度合计|汇总|小计|total|grand total)$/i;

  for (const [partName, buf] of zipMap.entries()) {
    const sm = partName.match(/^ppt\/slides\/slide(\d+)\.xml$/);
    if (!sm) continue;
    const slideNo = Number.parseInt(sm[1], 10);
    const xml = buf.toString("utf8");

    for (const tblMatch of xml.matchAll(/<a:tbl>([\s\S]*?)<\/a:tbl>/g)) {
      const rows = [...tblMatch[1].matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)].map((rm) =>
        [...rm[1].matchAll(/<a:tc\b([^>]*)>([\s\S]*?)<\/a:tc>/g)].map((cm) => ({
          vMerge: /\bvMerge="1"/.test(cm[1]),
          hMerge: /\bhMerge="1"/.test(cm[1]),
          text: [...cm[2].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
            .map((tm) => decodeXml(tm[1]))
            .join("")
            .trim(),
        }))
      );
      if (rows.length < 3) continue;

      const headers = rows[0].map((c) => c.text);
      const lastRow = rows[rows.length - 1];
      const firstCellLabel = lastRow[0]?.text || "";
      if (!TOTAL_LABEL_RE.test(firstCellLabel)) continue;

      const colCount = headers.length;
      for (let c = 1; c < colCount; c++) {
        if (NON_ADDITIVE_HEADER_RE.test(headers[c] || "")) continue;
        const totalParsed = parseBusinessNumber(lastRow[c]?.text);
        if (!totalParsed) continue;
        // Percentage columns are only additive when they represent share/proportion (e.g. 预算占比), not rates/targets (e.g. 3.8%, 3.5%, avg 3.6%)
        if (totalParsed.isPercent && !ADDITIVE_PERCENT_HEADER_RE.test(headers[c] || "")) continue;

        const bodyNums = [];
        let allBodyParseable = true;
        for (let r = 1; r < rows.length - 1; r++) {
          const cell = rows[r]?.[c];
          if (!cell || cell.vMerge || cell.hMerge) continue;
          const pn = parseBusinessNumber(cell.text);
          if (!pn) {
            allBodyParseable = false;
            break;
          }
          bodyNums.push(pn.value);
        }
        if (!allBodyParseable || bodyNums.length < 2) continue;

        const sum = bodyNums.reduce((acc, v) => acc + v, 0);
        const tolerance = Math.max(0.51, Math.abs(totalParsed.value) * 0.01);
        if (Math.abs(sum - totalParsed.value) > tolerance) {
          issues.push({
            gate: "data_evidence",
            severity: "fail",
            code: "table_total_arithmetic_mismatch",
            slide: slideNo,
            column: headers[c] || `Col ${c + 1}`,
            expectedSum: Number(sum.toFixed(4)),
            declaredTotal: totalParsed.value,
            message: `Slide ${slideNo} table column "${headers[c] || c + 1}" sums to ${Number(sum.toFixed(2))}, but total row "${firstCellLabel}" states ${lastRow[c].text}`,
          });
        }
      }
    }
  }

  return issues;
}

const WARN_CODE_PRIORITY = Object.freeze({
  widow_orphan_line: 100,
  inscribed_width_overflow: 95,
  low_contrast_text: 90,
  nested_textbox_in_shape: 85,
  space_padding_alignment: 80,
  fake_typed_bullet: 75,
  client_placeholder_leak: 72,
  slop_not_x_but_y_zh: 65,
  slop_not_x_but_y_en: 65,
  slop_jargon_funeng: 60,
  slop_jargon_en: 60,
  slop_emdash_abuse: 55,
  slop_bullet_chain: 55,
  missing_system_font: 40,
  tiny_body_font_size: 10,
});

/**
 * Prioritizes warnings by risk severity (layout/overflow/contrast/widow first, `tiny_body_font_size` last)
 * and computes exact per-code totals (`warnByCode`) so high-risk issues are never truncated out of sight.
 */
export function summarizePrioritizedWarnings(issues = [], limit = 12) {
  const warns = (Array.isArray(issues) ? issues : []).filter((i) => i && i.severity === "warn");
  const warnByCode = {};
  for (const w of warns) {
    const code = w.code || "unknown";
    warnByCode[code] = (warnByCode[code] || 0) + 1;
  }
  const sorted = [...warns].sort((a, b) => {
    const pa = WARN_CODE_PRIORITY[a.code] ?? 50;
    const pb = WARN_CODE_PRIORITY[b.code] ?? 50;
    if (pb !== pa) return pb - pa;
    return (a.slide || 0) - (b.slide || 0);
  });
  return {
    warnByCode,
    warnings: sorted.slice(0, Math.max(0, limit)),
  };
}

/**
 * Runs all 5 validation gates on a `.pptx` Buffer or file path without publishing.
 */
export async function validateDeckBuffer(pptxBuffer, options = {}) {
  const buf = Buffer.isBuffer(pptxBuffer) ? pptxBuffer : Buffer.from(pptxBuffer);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const zipMap = readZipBuffer(buf);

  let externalTplFingerprintMap = null;
  if (options.tplPptxPath && existsSync(path.resolve(options.tplPptxPath))) {
    try {
      const tplBuf = await fs.readFile(path.resolve(options.tplPptxPath));
      const tplZip = readZipBuffer(tplBuf);
      externalTplFingerprintMap = new Map();
      for (const [k, v] of tplZip.entries()) {
        const sm = k.match(/^ppt\/slides\/slide(\d+)\.xml$/);
        if (!sm) continue;
        const sx = v.toString("utf8");
        const fp = computeSlideGeometryFingerprint(sx);
        if (fp) {
          const plain = sx.replace(/<[^>]+>/g, "").replace(/\s+/g, "");
          externalTplFingerprintMap.set(fp, {
            slide: Number.parseInt(sm[1], 10),
            fp,
            hadEditableText: plain.length >= 7,
          });
        }
      }
    } catch {
      externalTplFingerprintMap = null;
    }
  }

  const gate1 = runGate1PackageIntegrity(zipMap);
  const gate2And4 = runGates2And4GeometryAndText(zipMap, {
    antiSlop: options.antiSlop ?? "warn",
    checkTextOverflow: options.checkTextOverflow !== false,
    strictInShape: options.strictInShape !== false,
    allowFullBgPic: Boolean(options.allowFullBgPic),
    masterMode: Boolean(options.masterMode),
    externalTplFingerprintMap,
  });
  const gate3 = runGate3FontAvailability(zipMap, options.fontPolicy ?? "warn");
  const gate5 = runGate5DataEvidence(zipMap);

  const issues = [...gate1, ...gate2And4, ...gate3, ...gate5];
  const failCount = issues.filter((i) => i.severity === "fail").length;
  const warnCount = issues.filter((i) => i.severity === "warn").length;

  const gates = {
    package_integrity: gate1.filter((x) => x.severity === "fail").length === 0 ? "pass" : "fail",
    layout_geometry:
      gate2And4.filter((x) => x.gate === "layout_geometry" && x.severity === "fail").length === 0
        ? "pass"
        : "fail",
    font_availability: gate3.filter((x) => x.severity === "fail").length === 0 ? "pass" : "fail",
    text_overflow:
      gate2And4.filter((x) => x.gate === "text_overflow" && x.severity === "fail").length === 0
        ? "pass"
        : "fail",
    anti_slop:
      gate2And4.filter((x) => x.gate === "anti_slop" && x.severity === "fail").length === 0
        ? "pass"
        : "fail",
    data_evidence: gate5.filter((x) => x.severity === "fail").length === 0 ? "pass" : "fail",
  };
  const slideEntries = [...zipMap.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k));
  let gradientShapeCount = 0;
  let shadowShapeCount = 0;
  for (const sk of slideEntries) {
    const sx = zipMap.get(sk)?.toString("utf8") || "";
    gradientShapeCount += (sx.match(/<a:gradFill\b/g) || []).length;
    shadowShapeCount += (sx.match(/<a:outerShdw\b/g) || []).length;
  }
  const styleRichness = {
    totalSlides: slideEntries.length,
    gradientShapeCount,
    shadowShapeCount,
    visualFlatteningSuspected: slideEntries.length >= 4 && gradientShapeCount === 0 && shadowShapeCount === 0,
  };
  const receiptDigest = createHash("sha256")
    .update(JSON.stringify({ sha256, bytes: buf.length, failCount, warnCount, gates, issuesCount: issues.length }))
    .digest("hex")
    .slice(0, 16);

  return {
    schema: "yuanmou.deck.validation/v1",
    passed: failCount === 0,
    sha256,
    bytes: buf.length,
    failCount,
    warnCount,
    gates,
    styleRichness,
    receiptDigest,
    issues,
  };
}

/**
 * Non-destructive history preservation helper:
 * If `targetPath` already exists and differs from `incomingSha256` (when supplied),
 * archives the previous delivered file into `<dir>/history/<stem>_vN_<YYYYMMDD_HHMMSS><ext>`
 * so users can always roll back to any prior delivered version without cluttering the project root.
 */
export async function archivePreviousDeliveredFile(targetPath, incomingSha256 = null) {
  const absTarget = path.resolve(targetPath);
  if (!existsSync(absTarget)) return null;
  if (incomingSha256) {
    const prevBuf = await fs.readFile(absTarget);
    const prevSha = createHash("sha256").update(prevBuf).digest("hex");
    if (prevSha === incomingSha256) return null;
  }

  const dir = path.dirname(absTarget);
  const ext = path.extname(absTarget);
  const stem = path.basename(absTarget, ext);
  const historyDir = path.join(dir, "history");
  await fs.mkdir(historyDir, { recursive: true });

  const escapedStem = stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const verRe = new RegExp(`^${escapedStem}_v(\\d+)(?:_\\d{8}_\\d{6})?${ext.replace(".", "\\.")}$`);
  let maxVer = 0;
  try {
    for (const f of readdirSync(historyDir)) {
      const m = f.match(verRe);
      if (m) maxVer = Math.max(maxVer, Number.parseInt(m[1], 10));
    }
  } catch {
    // ignore
  }

  const st = await fs.stat(absTarget).catch(() => null);
  const d = st ? new Date(st.mtimeMs) : new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const archivedPath = path.join(historyDir, `${stem}_v${maxVer + 1}_${stamp}${ext}`);
  await fs.copyFile(absTarget, archivedPath);
  return archivedPath;
}

/**
 * Weapon 18: Atomic Staging-to-Final Publisher (`finalizeDeck`).
 * Accepts a `Presentation`, `ImportedPresentation`, `Buffer`, or candidate `.pptx` path,
 * runs all 6 quality gate groups, writes an isolated `.validation.json` receipt into `.yuanmou-finalizer/`,
 * automatically archives any differing prior delivered file into `<dir>/history/` (when `preserveHistory !== false`),
 * and atomically publishes `outputPath` ONLY if all gates pass!
 */
export async function finalizeDeck({
  deck,
  candidatePptxPath,
  outputPath,
  receiptDir,
  antiSlop = "warn",
  fontPolicy = "warn",
  checkTextOverflow = true,
  strictInShape = true,
  allowFullBgPic = false,
  masterMode = false,
  preserveHistory = true,
  tplPptxPath = null,
}) {
  if (!outputPath) {
    throw new Error("finalizeDeck requires `outputPath`");
  }
  const absOut = path.resolve(outputPath);
  const stagingRoot = path.resolve(
    receiptDir || path.join(path.dirname(absOut), ".yuanmou-finalizer")
  );
  await fs.mkdir(stagingRoot, { recursive: true });

  let buf;
  if (candidatePptxPath) {
    buf = await fs.readFile(path.resolve(candidatePptxPath));
  } else if (Buffer.isBuffer(deck) || deck instanceof Uint8Array) {
    buf = Buffer.from(deck);
  } else if (typeof deck?.toPptxBuffer === "function") {
    buf = deck.toPptxBuffer();
  } else if (deck) {
    buf = buildPptxBuffer(deck);
  } else {
    throw new Error("finalizeDeck requires `deck` or `candidatePptxPath`");
  }

  const report = await validateDeckBuffer(buf, {
    antiSlop,
    fontPolicy,
    checkTextOverflow,
    strictInShape,
    allowFullBgPic,
    masterMode,
    tplPptxPath,
  });
  const shortHash = report.sha256.slice(0, 8);
  const stem = path.basename(absOut, path.extname(absOut));
  const receiptPath = path.join(stagingRoot, `${stem}.${shortHash}.validation.json`);
  await fs.writeFile(receiptPath, JSON.stringify(report, null, 2) + "\n", "utf8");

  if (!report.passed) {
    const summary = report.issues
      .filter((i) => i.severity === "fail")
      .map((i) => `  - [${i.gate}/${i.code}] ${i.message}`)
      .join("\n");
    const err = new Error(`finalizeDeck blocked delivery (${report.failCount} failure(s)):\n${summary}`);
    err.validationReport = report;
    err.receiptPath = receiptPath;
    throw err;
  }

  // Verify buffer SHA-256 unchanged & atomically publish to `absOut`
  const verifySha = createHash("sha256").update(buf).digest("hex");
  if (verifySha !== report.sha256) {
    throw new Error("Candidate buffer mutated during validation; aborting publish");
  }

  await fs.mkdir(path.dirname(absOut), { recursive: true });
  const archivedPreviousPath =
    preserveHistory !== false
      ? await archivePreviousDeliveredFile(absOut, report.sha256)
      : null;

  const tmpPublish = path.join(path.dirname(absOut), `.${stem}.${randomUUID().slice(0, 8)}.tmp.pptx`);
  await fs.writeFile(tmpPublish, buf);
  try {
    await fs.rename(tmpPublish, absOut);
  } catch {
    await fs.rm(absOut, { force: true });
    await fs.rename(tmpPublish, absOut);
  }

  const warnings = report.issues.filter((i) => i.severity === "warn");
  return {
    ok: report.passed,
    passed: report.passed,
    issues: report.issues,
    warnings,
    failCount: report.failCount,
    warnCount: report.warnCount,
    gates: report.gates,
    outputPath: absOut,
    archivedPreviousPath,
    receiptPath,
    sha256: report.sha256,
    bytes: report.bytes,
    validation: report,
  };
}

/**
 * Pure-OOXML Cross-Slide Structural Collapse Auditor (`auditStructuralCollapse`).
 * Works identically in BOTH full-visual and `code-gates-only` (no LibreOffice) environments!
 * Enforces a strict 4-guardrail Red-Blue contract so it NEVER misfires on short 3–4 slide pilots
 * or uniform corporate templates, while decisively blocking flattening diverse diagram decks
 * into cookie-cutter `rect`/`roundRect` cards + tables:
 *   1) At least 6 substantive content slides (excludes cover/TOC/divider/closing chrome slides).
 *   2) Reference visual diversity metadata (`refDiversity` from Pillow) confirms diverse reference slides.
 *   3) Reference deck contains >=30% non-orthogonal diagram contours (funnels, triangles, circles, arrows, arcs).
 *   4) Generated content slides exhibit severe geometric flattening (<18% slides with any connector/custGeom/non-rect shape).
 */
export function auditStructuralCollapse(pptxBuffer, { refDiversity = null } = {}) {
  const buf = Buffer.isBuffer(pptxBuffer) ? pptxBuffer : Buffer.from(pptxBuffer);
  const zipMap = readZipBuffer(buf);
  const presXml = zipMap.get("ppt/presentation.xml")?.toString("utf8") || "";
  const szM = presXml.match(/<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/);
  const slideW = szM ? emuToPx(Number.parseInt(szM[1], 10)) : 1280;
  const slideH = szM ? emuToPx(Number.parseInt(szM[2], 10)) : 720;

  const slideParts = [...zipMap.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));

  const GW = 16;
  const GH = 9;
  const bodyTop = slideH * 0.15;
  const bodyBot = slideH * 0.94;
  const contentSlides = [];

  // Pass 1: Fingerprint diagram-like geometries across all slides so repeating master-template chrome
  // (e.g. a background curve `<a:custGeom>` or footer divider `<p:cxnSp>` cloned across >=60% of slides)
  // is NEVER falsely credited as per-slide diagram geometry!
  const extractDiagramGeomEntries = (xml) => {
    const entries = [];
    const blockRe = /<(p:cxnSp|p:sp)\b[\s\S]*?<\/\1>/g;
    for (const bm of xml.matchAll(blockRe)) {
      const tag = bm[1];
      const blk = bm[0];
      let geomKind = null;
      if (tag === "p:cxnSp") {
        geomKind = "cxnSp";
      } else if (/<a:custGeom\b/.test(blk)) {
        geomKind = "custGeom";
      } else {
        const pm = blk.match(/<a:prstGeom\b[^>]*\bprst="([^"]+)"/);
        if (pm && pm[1] !== "rect" && pm[1] !== "roundRect") {
          geomKind = `prst:${pm[1]}`;
        }
      }
      if (!geomKind) continue;
      const offM = blk.match(/<a:off\b[^>]*\bx="(-?\d+)"[^>]*\by="(-?\d+)"/);
      const extM = blk.match(/<a:ext\b[^>]*\bcx="(-?\d+)"[^>]*\bcy="(-?\d+)"/);
      const qx = offM ? Math.round(emuToPx(Number.parseInt(offM[1], 10)) / 8) : 0;
      const qy = offM ? Math.round(emuToPx(Number.parseInt(offM[2], 10)) / 8) : 0;
      const qw = extM ? Math.round(emuToPx(Number.parseInt(extM[1], 10)) / 8) : 0;
      const qh = extM ? Math.round(emuToPx(Number.parseInt(extM[2], 10)) / 8) : 0;
      entries.push({
        geomKind,
        sig: `${geomKind}@${qx},${qy},${qw},${qh}`,
      });
    }
    return entries;
  };

  const slideParsed = slideParts.map((partName) => {
    const slideNo = Number(partName.match(/\d+/)[0]);
    const xml = zipMap.get(partName).toString("utf8");
    return { partName, slideNo, xml, geomEntries: extractDiagramGeomEntries(xml) };
  });

  const sigSlideCounts = new Map();
  for (const sp of slideParsed) {
    const seen = new Set();
    for (const g of sp.geomEntries) {
      if (seen.has(g.sig)) continue;
      seen.add(g.sig);
      sigSlideCounts.set(g.sig, (sigSlideCounts.get(g.sig) || 0) + 1);
    }
  }
  const repeatedChromeSigs = new Set();
  const chromeThreshold = Math.max(4, Math.ceil(slideParsed.length * 0.6));
  if (slideParsed.length >= 4) {
    for (const [sig, count] of sigSlideCounts.entries()) {
      if (count >= chromeThreshold) repeatedChromeSigs.add(sig);
    }
  }

  let excludedMasterChromeCount = 0;

  for (const { slideNo, xml, geomEntries } of slideParsed) {
    const items = extractTopLevelShapeBoxes(xml);
    const tableCount = (xml.match(/<a:tbl\b/g) || []).length;
    const chartCount = items.filter((it) => it.isChart).length;

    let connectorCount = 0;
    let customGeomCount = 0;
    let nonRectPresetCount = 0;
    for (const g of geomEntries) {
      if (repeatedChromeSigs.has(g.sig)) {
        excludedMasterChromeCount++;
        continue;
      }
      if (g.geomKind === "cxnSp") connectorCount++;
      else if (g.geomKind === "custGeom") customGeomCount++;
      else nonRectPresetCount++;
    }

    const namedSlots = items.filter((it) => /^slot[:_-]/i.test(it.name || ""));
    const nonChromeShapes = items.filter(
      (it) => !it.isPic && !/^(?:chrome|decor|bg|watermark)[:_-]/i.test(it.name || "")
    );
    // Exclude cover / TOC / section divider / closing slides from content-slide collapse statistics
    const isChromeOnly = items.length > 0 && namedSlots.length === 0 && nonChromeShapes.length <= 2 && tableCount === 0 && chartCount === 0;
    const isContentSlide =
      !isChromeOnly && (namedSlots.length >= 3 || tableCount > 0 || chartCount > 0 || nonChromeShapes.length >= 6);
    if (!isContentSlide) continue;

    // Build 16x9 body-zone occupancy grid of painted containers & tables
    const grid = new Uint8Array(GW * GH);
    const bodyContainers = items.filter(
      (it) =>
        !it.isPic &&
        (it.hasVisibleFillOrBorder || it.isTable || it.isChart) &&
        it.width >= 36 &&
        it.height >= 20 &&
        it.aabb.bottom > bodyTop &&
        it.aabb.top < bodyBot
    );
    for (let gy = 0; gy < GH; gy++) {
      const py = bodyTop + ((gy + 0.5) / GH) * (bodyBot - bodyTop);
      for (let gx = 0; gx < GW; gx++) {
        const px = ((gx + 0.5) / GW) * slideW;
        if (
          bodyContainers.some(
            (b) => px >= b.aabb.left && px <= b.aabb.right && py >= b.aabb.top && py <= b.aabb.bottom
          )
        ) {
          grid[gy * GW + gx] = 1;
        }
      }
    }

    contentSlides.push({
      slide: slideNo,
      connectorCount,
      customGeomCount,
      nonRectPresetCount,
      diagramGeomCount: connectorCount + customGeomCount + nonRectPresetCount,
      tableCount,
      chartCount,
      grid,
    });
  }

  const n = contentSlides.length;
  let totalDiagramGeom = 0;
  let slidesWithDiagramGeom = 0;
  let rectOnlySlides = 0;
  for (const cs of contentSlides) {
    totalDiagramGeom += cs.diagramGeomCount;
    if (cs.diagramGeomCount >= 1) slidesWithDiagramGeom++;
    else rectOnlySlides++;
  }

  // Pairwise body occupancy IoU across content slides (sampled evenly when n > 20)
  let pairCount = 0;
  let iouSum = 0;
  const step = n > 20 ? Math.max(1, Math.floor(n / 18)) : 1;
  for (let i = 0; i < n; i += step) {
    for (let j = i + step; j < n; j += step) {
      let inter = 0;
      let union = 0;
      const gA = contentSlides[i].grid;
      const gB = contentSlides[j].grid;
      for (let k = 0; k < gA.length; k++) {
        if (gA[k] && gB[k]) inter++;
        if (gA[k] || gB[k]) union++;
      }
      iouSum += union > 0 ? inter / union : 0;
      pairCount++;
    }
  }
  const avgBodyGridIoU = pairCount > 0 ? Number((iouSum / pairCount).toFixed(3)) : 0;
  const diagramGeomSlideRatio = n > 0 ? Number((slidesWithDiagramGeom / n).toFixed(3)) : 0;
  const avgDiagramGeomPerSlide = n > 0 ? Number((totalDiagramGeom / n).toFixed(2)) : 0;
  const rectOnlySlideRatio = n > 0 ? Number((rectOnlySlides / n).toFixed(3)) : 0;

  const metrics = {
    totalSlides: slideParts.length,
    contentSlideCount: n,
    slidesWithDiagramGeom,
    diagramGeomSlideRatio,
    totalDiagramGeom,
    avgDiagramGeomPerSlide,
    rectOnlySlideRatio,
    avgBodyGridIoU,
    excludedMasterChromeCount,
    repeatedChromePatterns: repeatedChromeSigs.size,
    refDiversity: refDiversity || null,
  };

  const issues = [];
  const hasDiverseNonOrthoRefs = Boolean(
    refDiversity &&
      Number(refDiversity.refCount || 0) >= 6 &&
      refDiversity.diverseRefs === true &&
      Number(refDiversity.nonOrthoRefCount || 0) >= Math.ceil(Number(refDiversity.refCount) * 0.3)
  );

  const severeGeometricCollapse =
    diagramGeomSlideRatio < 0.18 &&
    avgDiagramGeomPerSlide < 0.35 &&
    (rectOnlySlideRatio >= 0.82 || avgBodyGridIoU >= 0.45);
  const severeCookieCutterCollapse =
    (avgBodyGridIoU >= 0.72 && rectOnlySlideRatio >= 0.6) ||
    (avgBodyGridIoU >= 0.8 && rectOnlySlideRatio >= 0.5);

  if (n >= 6 && hasDiverseNonOrthoRefs && (severeGeometricCollapse || severeCookieCutterCollapse)) {
    issues.push({
      gate: "structural_fidelity",
      severity: "fail",
      code: "template_collapse_detected",
      metrics,
      message: `Structural collapse detected across ${n} content slides: reference deck has diverse non-rectangular diagrams (${refDiversity.nonOrthoRefCount}/${refDiversity.refCount} slides, pairwise ref edge sim ${refDiversity.avgPairwiseEdgeSimPct}%), but generated OOXML flattened ${Math.round(rectOnlySlideRatio * 100)}% of slides into plain rect/roundRect/table blocks with ${Math.round(avgBodyGridIoU * 100)}% body-grid uniformity (only ${slidesWithDiagramGeom}/${n} slides use non-chrome connectors/arrows/non-rect/custom geometries; total=${totalDiagramGeom}, excludedMasterChrome=${excludedMasterChromeCount}) — rebuild each page's actual visual components (arrows, funnels, triangles, ellipses, connectors, custom paths) in 3–4 slide batches instead of a generic card wrapper`,
    });
  }

  return {
    passed: !issues.some((i) => i.severity === "fail"),
    enforced: hasDiverseNonOrthoRefs && n >= 6,
    metrics,
    issues,
  };
}
