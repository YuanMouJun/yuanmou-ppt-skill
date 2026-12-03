// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).

import {
  fontSizeToPx,
  normalizeInsetsPx,
  parseFontSizeToHundredthsPt,
  ptToEmu,
  pxToEmu,
} from "./units.mjs";
import {
  parseClassNameTokens,
  parseCompactTextStyleString,
  renderColorXml,
  renderFillXml,
  renderLineXml,
} from "./tokens.mjs";
import { attrs, escapeXmlAttr, escapeXmlText } from "./xml.mjs";

export const DEFAULT_FONT_FAMILY = "Microsoft YaHei";
export const DEFAULT_LATIN_FONT = "Calibri";
export const DEFAULT_EA_FONT = "Microsoft YaHei";

const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const LATIN_LETTER_RE = /[A-Za-z]/;

const CJK_FONT_HINT_RE =
  /[\u3400-\u9fff]|yahei|pingfang|heiti|songti|kaiti|fangsong|simhei|simsun|nsimsun|dengxian|harmonyos|alibaba|source\s*han|noto\s*(?:sans|serif)\s*(?:cjk|sc|tc|hk|jp|kr)|hiragino|meiryo|yu\s*gothic|malgun/i;

const LATIN_ONLY_FONT_FAMILIES = new Set([
  "calibri",
  "calibri light",
  "arial",
  "arial narrow",
  "arial black",
  "aptos",
  "aptos display",
  "aptos narrow",
  "segoe ui",
  "segoe ui light",
  "segoe ui semibold",
  "inter",
  "helvetica",
  "helvetica neue",
  "georgia",
  "times new roman",
  "times",
  "verdana",
  "tahoma",
  "trebuchet ms",
  "garamond",
  "cambria",
  "candara",
  "corbel",
  "franklin gothic",
  "franklin gothic medium",
  "century gothic",
  "futura",
  "gill sans",
  "optima",
  "palatino",
  "palatino linotype",
  "roboto",
  "open sans",
  "lato",
  "montserrat",
  "poppins",
  "dm sans",
  "plus jakarta sans",
  "manrope",
  "outfit",
  "work sans",
  "ibm plex sans",
  "source sans pro",
  "source sans 3",
  "avenir",
  "avenir next",
  "sf pro",
  "sf pro display",
  "sf pro text",
  "din",
  "bahnschrift",
  "consolas",
  "courier new",
  "menlo",
  "monaco",
  "sf mono",
  "fira code",
  "jetbrains mono",
]);

/**
 * Returns true when `fontName` is a known Western/Latin-only typeface lacking full CJK glyph coverage.
 */
export function isLatinOnlyFont(fontName) {
  if (!fontName || typeof fontName !== "string") return false;
  const clean = fontName.trim();
  if (!clean || clean.startsWith("+") || CJK_FONT_HINT_RE.test(clean)) return false;
  const low = clean.toLowerCase().replace(/\s+/g, " ");
  if (LATIN_ONLY_FONT_FAMILIES.has(low)) return true;
  const base = low.replace(/\s+(?:light|thin|regular|medium|semibold|bold|black|heavy|italic|narrow|condensed|display|text)$/i, "");
  return LATIN_ONLY_FONT_FAMILIES.has(base);
}

/**
 * Resolves dual-script `<a:latin>`, `<a:ea>`, and `<a:cs>` typefaces with 100% backward compatibility:
 * - Honors explicit `latinFont` / `eaFont` independently when supplied at run/shape/slide/presentation level.
 * - When only a single `fontFamily` / `defaultFont` is supplied and it is a Latin-only font (e.g. `Calibri`, `Aptos`, `Inter`),
 *   binds `<a:latin>` to that font and falls back `<a:ea>` to `Microsoft YaHei` (never letting CJK degrade to `SimSun`).
 * - When the single font is CJK (`Microsoft YaHei`, `PingFang SC`, etc.), honors `defaultLatinFont` if provided at
 *   theme/slide/deck level; otherwise preserves identical `<a:latin>` & `<a:ea>` bindings.
 */
export function resolveFontPair({
  typeface,
  fontFamily,
  latinFont,
  eaFont,
  csFont,
  defaultFont = DEFAULT_FONT_FAMILY,
  defaultLatinFont,
  defaultEaFont,
} = {}) {
  const safeDefault =
    typeof defaultFont === "string" && defaultFont.trim() ? defaultFont.trim() : DEFAULT_FONT_FAMILY;
  const explicitSingleRaw = typeface || fontFamily || "";
  const explicitSingle =
    typeof explicitSingleRaw === "string" ? explicitSingleRaw.trim() : "";
  const hasPerItemSingle = Boolean(explicitSingle && explicitSingle !== safeDefault);

  let latin;
  let ea;

  if (hasPerItemSingle) {
    if (isLatinOnlyFont(explicitSingle)) {
      latin = latinFont || explicitSingle;
      ea = eaFont || defaultEaFont || (isLatinOnlyFont(safeDefault) ? DEFAULT_EA_FONT : safeDefault);
    } else {
      latin = latinFont || defaultLatinFont || explicitSingle;
      ea = eaFont || explicitSingle;
    }
  } else if (isLatinOnlyFont(safeDefault)) {
    latin = latinFont || defaultLatinFont || safeDefault;
    ea = eaFont || defaultEaFont || DEFAULT_EA_FONT;
  } else {
    latin = latinFont || defaultLatinFont || safeDefault;
    ea = eaFont || defaultEaFont || safeDefault;
  }

  const cs = csFont || latin;
  return { latin, ea, cs };
}

/**
 * Normalizes BCP-47 proofing tags used by OOXML (`en` -> `en-US`, `zh` -> `zh-CN`).
 */
export function normalizeLangTag(lang) {
  if (!lang || typeof lang !== "string") return "";
  const clean = lang.trim();
  if (!clean) return "";
  const low = clean.toLowerCase();
  if (low === "en" || low === "en-us" || low === "en_us") return "en-US";
  if (low === "en-gb" || low === "en_gb") return "en-GB";
  if (low === "zh" || low === "zh-cn" || low === "zh_cn" || low === "zh-hans") return "zh-CN";
  if (low === "zh-tw" || low === "zh_tw" || low === "zh-hant") return "zh-TW";
  if (low === "zh-hk" || low === "zh_hk") return "zh-HK";
  return clean;
}

/**
 * Resolves OOXML proofing `lang` and `altLang`:
 * 1) Explicit `explicitLang` on run/paragraph/shape wins.
 * 2) Explicit presentation/slide `deckLang` wins next.
 * 3) Otherwise infers `"en-US"` when text contains `[A-Za-z]` and zero CJK characters, else `"zh-CN"`.
 */
export function resolveProofingLang({
  explicitLang,
  deckLang,
  runText = "",
  contextText = "",
} = {}) {
  const normExplicit = normalizeLangTag(explicitLang);
  if (normExplicit) {
    return {
      lang: normExplicit,
      altLang: normExplicit.toLowerCase().startsWith("en") ? "zh-CN" : "en-US",
    };
  }
  const normDeck = normalizeLangTag(deckLang);
  if (normDeck) {
    return {
      lang: normDeck,
      altLang: normDeck.toLowerCase().startsWith("en") ? "zh-CN" : "en-US",
    };
  }

  const rStr = String(runText || "");
  let resolved = "";
  if (CJK_CHAR_RE.test(rStr)) {
    resolved = "zh-CN";
  } else if (LATIN_LETTER_RE.test(rStr)) {
    resolved = "en-US";
  } else {
    const cStr = String(contextText || "");
    if (CJK_CHAR_RE.test(cStr)) resolved = "zh-CN";
    else if (LATIN_LETTER_RE.test(cStr)) resolved = "en-US";
    else resolved = "zh-CN";
  }

  return {
    lang: resolved,
    altLang: resolved === "en-US" ? "zh-CN" : "en-US",
  };
}

const ALIGN_MAP = Object.freeze({
  left: "l",
  l: "l",
  center: "ctr",
  ctr: "ctr",
  right: "r",
  r: "r",
  justify: "just",
  just: "just",
});

const VALIGN_MAP = Object.freeze({
  top: "t",
  t: "t",
  middle: "ctr",
  center: "ctr",
  ctr: "ctr",
  bottom: "b",
  b: "b",
});

/**
 * Helper matching Codex's `makeNativeBulletParagraphs` with optional bulletColor.
 * Paragraph indentation uses EMU (12,700 per pt); spacing uses 1/100 pt.
 */
export function makeBulletList(items, options = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("makeBulletList requires a non-empty array of items");
  }
  const {
    marginLeftPoints = options.indent ?? 14,
    hangingPoints = options.indent ? Math.min(10, options.indent) : 10,
    spaceAfterPoints = options.spaceAfter ?? 4,
    bulletCharacter = options.bulletChar || "•",
    bulletColor,
    fontFamily,
    latinFont,
    eaFont,
    lang,
    fontSize,
    color,
    bold,
    lineSpacing,
  } = options;

  const paraStyle = {};
  if (fontFamily !== undefined) paraStyle.fontFamily = fontFamily;
  if (latinFont !== undefined) paraStyle.latinFont = latinFont;
  if (eaFont !== undefined) paraStyle.eaFont = eaFont;
  if (lang !== undefined) paraStyle.lang = lang;
  if (fontSize !== undefined) paraStyle.fontSize = fontSize;
  if (color !== undefined) paraStyle.color = color;
  if (bold !== undefined) paraStyle.bold = bold;
  if (lineSpacing !== undefined) paraStyle.lineSpacing = lineSpacing;

  return items.map((item) => {
    const runs = Array.isArray(item)
      ? item
      : typeof item === "object" && item !== null && Array.isArray(item.runs)
        ? item.runs
        : typeof item === "object" && item !== null && ("text" in item || "run" in item)
          ? [item]
          : [String(item)];
    return {
      bulletCharacter,
      bulletColor,
      marginLeft: ptToEmu(marginLeftPoints),
      indent: -ptToEmu(hangingPoints),
      spaceAfter: Math.round(spaceAfterPoints * 100),
      style: Object.keys(paraStyle).length > 0 ? { ...paraStyle } : undefined,
      runs,
    };
  });
}

export const makeNativeBulletParagraphs = makeBulletList;

const FLAT_RUN_STYLE_KEYS = [
  "fontSize",
  "fontFamily",
  "typeface",
  "latinFont",
  "eaFont",
  "csFont",
  "lang",
  "color",
  "bold",
  "italic",
  "underline",
  "letterSpacing",
  "outline",
];

function extractFlatRunStyle(obj) {
  const out = {};
  for (const k of FLAT_RUN_STYLE_KEYS) {
    if (obj[k] !== undefined) out[k] = obj[k];
  }
  return out;
}

/**
 * Normalizes any supported `TextValue` (string, string[], run[][], structured paragraph[])
 * into a canonical array of paragraph objects.
 */
export function normalizeParagraphs(input) {
  if (input === undefined || input === null) return [];

  if (typeof input === "string" || typeof input === "number") {
    return String(input)
      .split(/\r?\n/)
      .map((line) => ({ runs: [{ run: line }] }));
  }

  if (Array.isArray(input)) {
    if (input.length === 0) return [];
    // Is `input` itself a single ParagraphRunsInput? (e.g. `[{ run: "A" }, { run: "B" }]`)
    const looksLikeSingleParagraphRuns = input.every(
      (el) =>
        typeof el === "string" ||
        typeof el === "number" ||
        (el && typeof el === "object" && !Array.isArray(el) && "run" in el && !("runs" in el))
    );
    // Careful: in Codex/shared_runtime, `["line 1", "line 2"]` is an array of paragraphs!
    // Whereas `[{ run: "A" }, { run: "B" }]` (with at least one `{ run }` object) is a single paragraph's runs,
    // AND `[[{ run: "A" }], [{ run: "B" }]]` is multiple paragraphs!
    const hasRunObjects = input.some((el) => el && typeof el === "object" && "run" in el);
    if (looksLikeSingleParagraphRuns && hasRunObjects) {
      return [{ runs: normalizeRuns(input) }];
    }

    return input.map((para) => {
      if (typeof para === "string" || typeof para === "number") {
        return { runs: [{ run: String(para) }] };
      }
      if (Array.isArray(para)) {
        return { runs: normalizeRuns(para) };
      }
      if (para && typeof para === "object") {
        const flatParaStyle = extractFlatRunStyle(para);
        const existingStyle =
          typeof para.style === "string"
            ? parseCompactTextStyleString(para.style)
            : para.style || {};
        const mergedParaStyle = { ...flatParaStyle, ...existingStyle };
        return {
          ...para,
          style: Object.keys(mergedParaStyle).length > 0 ? mergedParaStyle : para.style,
          runs: normalizeRuns(
            para.runs ?? (para.run !== undefined || para.text !== undefined ? [para] : [""])
          ),
        };
      }
      return { runs: [{ run: "" }] };
    });
  }

  if (typeof input === "object") {
    if (Array.isArray(input.paragraphs)) return normalizeParagraphs(input.paragraphs);
    if (Array.isArray(input.runs)) {
      const flatParaStyle = extractFlatRunStyle(input);
      const existingStyle =
        typeof input.style === "string"
          ? parseCompactTextStyleString(input.style)
          : input.style || {};
      const mergedStyle = { ...flatParaStyle, ...existingStyle };
      return [
        {
          ...input,
          style: Object.keys(mergedStyle).length > 0 ? mergedStyle : input.style,
          runs: normalizeRuns(input.runs),
        },
      ];
    }
    if ("text" in input) {
      const flatStyle = extractFlatRunStyle(input);
      if (Object.keys(flatStyle).length > 0 || input.style || input.textStyle) {
        return [{ ...input, runs: normalizeRuns([input]) }];
      }
      return normalizeParagraphs(input.text);
    }
  }

  return [];
}

function normalizeRuns(runsInput) {
  if (!Array.isArray(runsInput)) return [{ run: String(runsInput ?? "") }];
  return runsInput.map((r) => {
    if (typeof r === "string" || typeof r === "number") {
      return { run: String(r) };
    }
    if (r && typeof r === "object") {
      const classTokens = r.className ? parseClassNameTokens(r.className).text : {};
      const flatStyle = extractFlatRunStyle(r);
      const baseStyle =
        typeof r.style === "string"
          ? parseCompactTextStyleString(r.style)
          : r.style || r.textStyle || {};
      return {
        run: String(r.run ?? r.text ?? ""),
        style: { ...classTokens, ...flatStyle, ...baseStyle },
        link: r.link,
      };
    }
    return { run: "" };
  });
}

export function mergeTextStyle(baseStyle = {}, overrideStyle = {}) {
  const parsedOverride =
    typeof overrideStyle === "string"
      ? parseCompactTextStyleString(overrideStyle)
      : overrideStyle || {};
  const classOverride = parsedOverride.className
    ? parseClassNameTokens(parsedOverride.className).text
    : {};
  return {
    ...baseStyle,
    ...classOverride,
    ...parsedOverride,
  };
}

function parseSpaceToHundredthsPt(val) {
  if (val === undefined || val === null) return 0;
  if (typeof val === "string") {
    const s = val.trim().toLowerCase();
    const num = Number.parseFloat(s);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return s.endsWith("px") ? Math.round(num * 0.75 * 100) : Math.round(num * 100);
  }
  if (typeof val === "number" && Number.isFinite(val) && val > 0) {
    // < 100: typographic `pt` (`spaceAfter: 12` -> `12pt` = `1200`); >= 100: legacy OOXML hundredths-of-pt (`200` -> `2pt`, `800` -> `8pt`)
    return val < 100 ? Math.round(val * 100) : Math.round(val);
  }
  return 0;
}

/**
 * Estimates CJK + Latin wrapped text height in CSS pixels for `height="hug"` and overflow gates.
 */
export function estimateParagraphsHeightPx(paragraphs, shapeStyle = {}, availWidthPx = 400) {
  const normParas = normalizeParagraphs(paragraphs);
  const insets = normalizeInsetsPx(shapeStyle.insets, { top: 4, right: 8, bottom: 4, left: 8 });
  const innerW = Math.max(24, availWidthPx - insets.left - insets.right);
  const defaultSizePx = fontSizeToPx(shapeStyle.fontSize, 14);
  const lineSpacingMult =
    typeof shapeStyle.lineSpacing === "number" && shapeStyle.lineSpacing > 0
      ? shapeStyle.lineSpacing
      : 1.25;

  if (normParas.length === 0) {
    return Math.ceil(defaultSizePx * lineSpacingMult + insets.top + insets.bottom);
  }

  let totalH = insets.top + insets.bottom;

  for (let pIdx = 0; pIdx < normParas.length; pIdx++) {
    const para = normParas[pIdx];
    const marginLeftPx = para.marginLeft ? para.marginLeft / 9525 : 0;
    const paraAvailW = Math.max(20, innerW - marginLeftPx);

    let maxRunFontPx = defaultSizePx;
    let lineAdvancePx = 0;
    let explicitBreaks = 0;

    for (const r of para.runs || []) {
      const rStyle = { ...shapeStyle, ...(r.style || {}) };
      const fPx = fontSizeToPx(rStyle.fontSize, defaultSizePx);
      if (fPx > maxRunFontPx) maxRunFontPx = fPx;
      const boldFactor = rStyle.bold ? 1.06 : 1.0;

      const text = String(r.run || "");
      for (const ch of text) {
        if (ch === "\n") {
          explicitBreaks++;
          continue;
        }
        const code = ch.codePointAt(0) || 0;
        // CJK unified ideographs, fullwidth punctuation & emoji occupy ~1.02 em; ASCII ~0.56 em
        const isWide =
          (code >= 0x2e80 && code <= 0x9fff) ||
          (code >= 0xf900 && code <= 0xfaff) ||
          (code >= 0xff00 && code <= 0xffef) ||
          code >= 0x1f000;
        lineAdvancePx += fPx * (isWide ? 1.03 : 0.57) * boldFactor;
      }
    }

    const wrapDisabled = shapeStyle.wrap === "none";
    const wrappedLines = wrapDisabled
      ? 1 + explicitBreaks
      : Math.max(1, Math.ceil(lineAdvancePx / paraAvailW) + explicitBreaks);

    const rawLs = para.lineSpacing ?? shapeStyle.lineSpacing;
    if (typeof rawLs === "number" && rawLs > 0) {
      if (rawLs <= 6) {
        totalH += wrappedLines * maxRunFontPx * rawLs;
      } else {
        const lsPt = (rawLs <= 200 ? rawLs : rawLs / 100);
        totalH += wrappedLines * (lsPt / 0.75);
      }
    } else {
      totalH += wrappedLines * maxRunFontPx * lineSpacingMult;
    }

    const spBef = parseSpaceToHundredthsPt(para.spaceBefore ?? para.style?.spaceBefore ?? shapeStyle.spaceBefore);
    if (spBef > 0) {
      totalH += (spBef / 100) / 0.75;
    }
    const spAft = parseSpaceToHundredthsPt(para.spaceAfter ?? para.style?.spaceAfter ?? shapeStyle.spaceAfter);
    if (spAft > 0 && pIdx < normParas.length - 1) {
      totalH += (spAft / 100) / 0.75;
    }
  }

  return Math.ceil(totalH);
}

/**
 * Renders `<p:txBody>` in exact ECMA-376 element order:
 * bodyPr -> lstStyle -> p+
 * Inside `p`: pPr (lnSpc -> spcBef -> spcAft -> buClr -> buFont -> buChar/buAutoNum/buNone) -> r+ -> endParaRPr
 * Inside `rPr`: ln -> solidFill/gradFill -> latin -> ea -> cs -> hlinkClick
 */
export function renderTxBodyXml({
  paragraphs,
  baseStyle = {},
  defaultFont = DEFAULT_FONT_FAMILY,
  latinFont,
  eaFont,
  lang,
  isTextbox = false,
  shapeWidth,
  shapeHeight,
  geometry,
  borderRadius,
  registerHyperlink,
}) {
  const normParas = normalizeParagraphs(paragraphs);
  const wNum = Number(shapeWidth);
  const hNum = Number(shapeHeight);
  const hasDims = Number.isFinite(wNum) && wNum > 0 && Number.isFinite(hNum) && hNum > 0;
  const isCompactPillOrBadge =
    !isTextbox &&
    (geometry === "pill" ||
      (hasDims &&
        (hNum <= 44 ||
          wNum <= 130 ||
          ((geometry === "roundRect" || geometry === "rect") &&
            typeof borderRadius === "number" &&
            borderRadius >= Math.min(wNum, hNum) * 0.35 &&
            hNum <= 56))));
  const defaultInsets = isTextbox
    ? { top: 0, right: 0, bottom: 0, left: 0 }
    : isCompactPillOrBadge
      ? { top: 2, right: 4, bottom: 2, left: 4 }
      : { top: 6, right: 10, bottom: 6, left: 10 };
  const insets = normalizeInsetsPx(baseStyle.insets, defaultInsets);
  const wrap = baseStyle.wrap === "none" ? "none" : "square";
  const anchor =
    VALIGN_MAP[baseStyle.verticalAlignment ?? baseStyle.verticalAlign] || (isTextbox ? "t" : "ctr");

  let autoFitXml = "<a:noAutofit/>";
  if (baseStyle.autoFit === "shrink" || baseStyle.autoFit === "norm") {
    autoFitXml = "<a:normAutofit/>";
  } else if (baseStyle.autoFit === "resize" || baseStyle.autoFit === "shape") {
    autoFitXml = "<a:spAutoFit/>";
  }

  const bodyPrXml = `<a:bodyPr${attrs({
    vert: baseStyle.vert || baseStyle.verticalText || undefined,
    wrap,
    lIns: pxToEmu(insets.left),
    tIns: pxToEmu(insets.top),
    rIns: pxToEmu(insets.right),
    bIns: pxToEmu(insets.bottom),
    anchor,
    anchorCtr: "0",
  })}>${autoFitXml}</a:bodyPr>`;

  const effectiveParas = normParas.length > 0 ? normParas : [{ runs: [{ run: "" }] }];
  const shapeContextText = effectiveParas
    .map((p) => (p.runs || []).map((r) => r.run || "").join(""))
    .join("\n");
  const deckDefaultLatin = latinFont ?? baseStyle.latinFont;
  const deckDefaultEa = eaFont ?? baseStyle.eaFont;
  const deckDefaultLang = lang;

  const parasXml = effectiveParas
    .map((para) => {
      const pStyle = { ...baseStyle, ...(para.style || {}), ...(para.paragraphStyle || {}) };
      const algn = ALIGN_MAP[para.alignment ?? pStyle.alignment] || "l";
      const pPrAttrs = {
        marL: para.marginLeft !== undefined ? Math.round(para.marginLeft) : undefined,
        indent: para.indent !== undefined ? Math.round(para.indent) : undefined,
        algn,
      };

      const pPrChildren = [];
      const lineSpacing = para.lineSpacing ?? pStyle.lineSpacing;
      if (typeof lineSpacing === "number" && lineSpacing > 0) {
        if (lineSpacing <= 6) {
          pPrChildren.push(`<a:lnSpc><a:spcPct val="${Math.round(lineSpacing * 100000)}"/></a:lnSpc>`);
        } else {
          const lsHundredths = Math.round(lineSpacing <= 200 ? lineSpacing * 100 : lineSpacing);
          pPrChildren.push(`<a:lnSpc><a:spcPts val="${lsHundredths}"/></a:lnSpc>`);
        }
      }
      const spBeforeVal = parseSpaceToHundredthsPt(para.spaceBefore ?? pStyle.spaceBefore);
      if (spBeforeVal > 0) {
        pPrChildren.push(`<a:spcBef><a:spcPts val="${spBeforeVal}"/></a:spcBef>`);
      }
      const spAfterVal = parseSpaceToHundredthsPt(para.spaceAfter ?? pStyle.spaceAfter);
      if (spAfterVal > 0) {
        pPrChildren.push(`<a:spcAft><a:spcPts val="${spAfterVal}"/></a:spcAft>`);
      }

      if (para.bulletCharacter) {
        if (para.bulletColor) {
          pPrChildren.push(`<a:buClr>${renderColorXml(para.bulletColor)}</a:buClr>`);
        }
        const buPair = resolveFontPair({
          typeface: pStyle.typeface,
          fontFamily: pStyle.fontFamily,
          latinFont: pStyle.latinFont,
          eaFont: pStyle.eaFont,
          defaultFont,
          defaultLatinFont: deckDefaultLatin,
          defaultEaFont: deckDefaultEa,
        });
        pPrChildren.push(`<a:buFont typeface="${escapeXmlAttr(buPair.latin)}"/>`);
        pPrChildren.push(`<a:buChar char="${para.bulletCharacter}"/>`);
      } else if (para.autoNumber) {
        const numType = typeof para.autoNumber === "string" ? para.autoNumber : "arabicPeriod";
        pPrChildren.push(`<a:buAutoNum type="${numType}"/>`);
      } else {
        pPrChildren.push(`<a:buNone/>`);
      }

      const pPrXml = `<a:pPr${attrs(pPrAttrs)}>${pPrChildren.join("")}</a:pPr>`;

      const runs = para.runs && para.runs.length > 0 ? para.runs : [{ run: "" }];
      const paraPlainText = runs.map((r) => r.run || "").join("");
      const paraProofing = resolveProofingLang({
        explicitLang: para.lang ?? pStyle.lang,
        deckLang: deckDefaultLang,
        runText: paraPlainText,
        contextText: shapeContextText,
      });

      const runsXml = runs
        .map((r) => {
          const rStyle = mergeTextStyle(pStyle, r.style);
          const fontPair = resolveFontPair({
            typeface: rStyle.typeface,
            fontFamily: rStyle.fontFamily,
            latinFont: rStyle.latinFont,
            eaFont: rStyle.eaFont,
            csFont: rStyle.csFont,
            defaultFont,
            defaultLatinFont: deckDefaultLatin,
            defaultEaFont: deckDefaultEa,
          });
          const runProofing = resolveProofingLang({
            explicitLang: rStyle.lang ?? para.lang ?? pStyle.lang,
            deckLang: deckDefaultLang,
            runText: r.run,
            contextText: paraPlainText || shapeContextText,
          });
          const sz = parseFontSizeToHundredthsPt(rStyle.fontSize, 14);
          const letterSpc =
            typeof rStyle.letterSpacing === "number" ? Math.round(rStyle.letterSpacing * 100) : undefined;

          const rPrAttrs = {
            lang: runProofing.lang,
            altLang: runProofing.altLang,
            sz,
            b: rStyle.bold ? "1" : undefined,
            i: rStyle.italic ? "1" : undefined,
            u: rStyle.underline ? (rStyle.underline === true ? "sng" : rStyle.underline) : undefined,
            spc: letterSpc,
            dirty: "0",
          };

          const rPrChildren = [];
          if (rStyle.outline) {
            rPrChildren.push(renderLineXml(rStyle.outline));
          }
          const textFill = rStyle.color ?? (r.link ? "hlink" : "#0F172A");
          rPrChildren.push(renderFillXml(textFill));
          rPrChildren.push(`<a:latin typeface="${escapeXmlAttr(fontPair.latin)}"/>`);
          rPrChildren.push(`<a:ea typeface="${escapeXmlAttr(fontPair.ea)}"/>`);
          rPrChildren.push(`<a:cs typeface="${escapeXmlAttr(fontPair.cs)}"/>`);

          if (r.link?.uri && typeof registerHyperlink === "function") {
            const rId = registerHyperlink(r.link.uri);
            rPrChildren.push(`<a:hlinkClick r:id="${rId}"/>`);
          }

          if (r.run === "") {
            return `<a:endParaRPr${attrs(rPrAttrs)}>${rPrChildren.join("")}</a:endParaRPr>`;
          }
          return `<a:r><a:rPr${attrs(rPrAttrs)}>${rPrChildren.join("")}</a:rPr><a:t>${escapeXmlText(r.run)}</a:t></a:r>`;
        })
        .join("");

      const hasEndPara = runs.length === 1 && runs[0].run === "";
      const tailEndPara = hasEndPara
        ? ""
        : `<a:endParaRPr lang="${escapeXmlAttr(paraProofing.lang)}" altLang="${escapeXmlAttr(paraProofing.altLang)}" dirty="0"/>`;
      return `<a:p>${pPrXml}${runsXml}${tailEndPara}</a:p>`;
    })
    .join("");

  return `<p:txBody>${bodyPrXml}<a:lstStyle/>${parasXml}</p:txBody>`;
}
