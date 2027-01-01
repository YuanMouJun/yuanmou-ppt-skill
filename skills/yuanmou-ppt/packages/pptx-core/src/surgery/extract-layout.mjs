// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * Pure-JS Isomorphic Source `.pptx` 1:1 Slide Layout Extractor (ADR-037).
 *
 * Extracts a physical `.pptx` slide (via `<p:sldIdLst>` slide ordering) directly into
 * a pure blank-slot Deck IR `layout.json` skeleton + extracted decorative media binaries
 * + M3-only diagnostic report (`origTextPreview`, `unsupportedGraphicFrames`, `warnings`).
 *
 * Key guarantees:
 *   - 100% browser-isomorphic (0 `node:*`, 0 `Buffer`, 0 `process.*`, 0 npm deps).
 *   - Normalizes arbitrary source `p:sldSz` (`960x540`, `4:3`, `2560x1440`, etc.) to target `1280x720`.
 *   - Inherits `slideMaster` -> `slideLayout` -> `slide` non-placeholder visual chrome, `<p:bg>`/`<p:bgRef>`,
 *     `<p:style>`, `<a:defRPr>`/`<p:txStyles>`, `<p:sp><a:blipFill>`, and `<a:avLst>` adjustments.
 *   - Flattens nested `<p:grpSp>` transforms (`flattenGroupTransform`) and converts `<a:custGeom>` to `svgPath`.
 *   - Optional neutral-preserving accent recolor gated on RGB Chroma (`>= 0.16`), never tinting
 *     neutral black, gray, warm beige, cool slate, or white.
 *   - Assigns slot names in deterministic visual reading order (`title`/`subtitle`/`slot_01..NN`) while
 *     preserving original OOXML z-order in `nodes[]`.
 */

import {
  parseXml,
  findChild,
  findAll,
  childElements,
  getTextContent,
} from '../xml/ast.mjs';
import { readZip } from '../zip/zip.mjs';
import { emuToPx } from '../units.mjs';
import { utf8Decode } from '../util/bytes.mjs';
import {
  DEFAULT_THEME_COLORS,
  parseHexColor,
  rgbToHex6,
  rgbToHsl,
  hslToRgb,
  applyOoxmlColorTransforms,
} from '../color/eval.mjs';
import { PRESET_GEOMETRIES } from '../geometry.mjs';
import { inspectImageBytes } from '../media.mjs';
import {
  applyOoxmlColorTransformsHsl,
  extractThemeColorMapAst,
  flattenGroupTransform,
} from './engine.mjs';

const SUPPORTED_MEDIA_EXT_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function resolveOpcTarget(sourcePart, relTarget) {
  if (!relTarget || /^(https?:|mailto:|#)/i.test(relTarget)) return null;
  let clean = relTarget.split('#')[0];
  try { clean = decodeURIComponent(clean); } catch { /* preserve */ }
  if (clean.startsWith('/')) return clean.slice(1);
  const baseParts = sourcePart.split('/').slice(0, -1);
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') baseParts.pop();
    else baseParts.push(seg);
  }
  return baseParts.join('/');
}

function relsPathForPart(partPath) {
  const idx = partPath.lastIndexOf('/');
  return idx === -1 ? `_rels/${partPath}.rels` : `${partPath.slice(0, idx)}/_rels/${partPath.slice(idx + 1)}.rels`;
}

function readRelsMap(files, partPath) {
  const map = new Map();
  const relsBytes = files.get(relsPathForPart(partPath));
  if (!relsBytes) return map;
  const doc = parseXml(utf8Decode(relsBytes));
  if (!doc.root) return map;
  for (const rel of findAll(doc.root, 'Relationship')) {
    const id = rel.attrs?.Id;
    const target = rel.attrs?.Target;
    if (!id || !target) continue;
    map.set(id, {
      id,
      type: String(rel.attrs?.Type || ''),
      target: resolveOpcTarget(partPath, target),
      rawTarget: target,
    });
  }
  return map;
}

const hexToRgb = (hex6) => parseHexColor(hex6) || { r: 0, g: 0, b: 0, a: 1, hex6: '#000000' };

/**
 * RGB Chroma in [0..1]: reliably distinguishes neutral beige/slate (`< 0.20`) from chromatic accents.
 */
export function computeRgbChroma(hex6) {
  const { r, g, b } = hexToRgb(hex6);
  return (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
}

/**
 * ADR-082: True when a hex color is neutral black, white, charcoal, or cool/warm gray.
 * Neutral colors MUST NEVER be dyed into saturated brand theme colors during recoloring.
 */
export function isNeutralBlackWhiteGrayHex(hex6) {
  if (!hex6 || typeof hex6 !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(hex6)) return true;
  if (computeRgbChroma(hex6) < 0.20) return true;
  const { r, g, b } = hexToRgb(hex6);
  const { s, l } = rgbToHsl(r, g, b);
  return l <= 0.10 || l >= 0.93 || s < 0.20;
}

/**
 * Lightness-preserving hue/saturation transfer for chromatic literal `<a:srgbClr>` fills/strokes.
 * Never touches neutral black/white/gray colors (`isNeutralBlackWhiteGrayHex(srcHex)`).
 */
export function remapChromaticColorPreservingLightness(srcHex, targetAccentHex) {
  if (!srcHex || !targetAccentHex) return srcHex;
  if (isNeutralBlackWhiteGrayHex(srcHex)) return srcHex;
  const srcRgb = hexToRgb(srcHex);
  const tgtRgb = hexToRgb(targetAccentHex);
  const srcHsl = rgbToHsl(srcRgb.r, srcRgb.g, srcRgb.b);
  const tgtHsl = rgbToHsl(tgtRgb.r, tgtRgb.g, tgtRgb.b);
  const newS = Math.min(tgtHsl.s, Math.max(0.28, srcHsl.s));
  const out = hslToRgb(tgtHsl.h, newS, srcHsl.l);
  return rgbToHex6(out.r, out.g, out.b);
}

function applyTintShade(hex6, { tint, shade } = {}) {
  const base = hexToRgb(hex6);
  const mods = {};
  if (typeof tint === 'number' && Number.isFinite(tint)) mods.tint = tint / 100000;
  if (typeof shade === 'number' && Number.isFinite(shade)) mods.shade = shade / 100000;
  return applyOoxmlColorTransforms(base, mods).hex6;
}

function extractThemeColorMapFromPart(files, themePart) {
  const bytes = (themePart && files.get(themePart)) || files.get('ppt/theme/theme1.xml');
  if (!bytes) return extractThemeColorMapAst(files);
  const doc = parseXml(utf8Decode(bytes));
  if (!doc.root) return extractThemeColorMapAst(files);
  const map = {};
  const clrSchemes = findAll(doc.root, 'a:clrScheme');
  if (clrSchemes.length === 0) return map;
  for (const entry of childElements(clrSchemes[0])) {
    const key = entry.name.replace(/^a:/, '');
    const srgb = findChild(entry, 'a:srgbClr');
    const sys = findChild(entry, 'a:sysClr');
    const val = srgb?.attrs?.val || sys?.attrs?.lastClr;
    if (val) map[key] = `#${val.toUpperCase()}`;
  }
  return map;
}

function extractClrMap(root) {
  const map = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
  if (!root) return map;
  const cm = findAll(root, 'p:clrMap')[0] || findAll(root, 'a:overrideClrMapping')[0];
  if (cm?.attrs) {
    for (const [k, v] of Object.entries(cm.attrs)) {
      if (v) map[k] = v;
    }
  }
  return map;
}

/**
 * Resolve an OOXML color container (`<a:solidFill>`, `<a:gs>`, `<a:fillRef>`, `<a:lnRef>`, etc.)
 * into `{ hex: "#RRGGBB", alpha: 0..1 }` with optional neutral-preserving accent recolor.
 */
function resolveOoxmlColorNode(parentEl, colorCtx) {
  if (!parentEl) return null;
  const srgb = findChild(parentEl, 'a:srgbClr');
  const scheme = findChild(parentEl, 'a:schemeClr');
  const sys = findChild(parentEl, 'a:sysClr');
  const prst = findChild(parentEl, 'a:prstClr');
  const colorEl = srgb || scheme || sys || prst;
  if (!colorEl) return null;

  let hex = null;
  let fromSchemeAccent = false;

  if (srgb && srgb.attrs?.val) {
    hex = `#${srgb.attrs.val.toUpperCase()}`;
    if (colorCtx.recolorAccent && colorCtx.targetAccent1 && !isNeutralBlackWhiteGrayHex(hex)) {
      const targetAccent = colorCtx.pickAccentForHex(hex);
      hex = remapChromaticColorPreservingLightness(hex, targetAccent);
    }
  } else if (scheme && scheme.attrs?.val) {
    const rawKey = String(scheme.attrs.val);
    const mappedKey = colorCtx.clrMap[rawKey] || rawKey;
    const isAccentKey = /^accent[1-6]$/.test(mappedKey) || /^accent[1-6]$/.test(rawKey);
    if (isAccentKey && colorCtx.recolorAccent && colorCtx.targetAccent1) {
      const idx = Number((mappedKey.match(/accent([1-6])/) || rawKey.match(/accent([1-6])/))?.[1] || 1);
      const pickedTarget = (idx % 2 === 0 && colorCtx.targetAccent2) ? colorCtx.targetAccent2 : colorCtx.targetAccent1;
      const origThemeHex = colorCtx.themeColors[mappedKey] || colorCtx.themeColors[rawKey] || null;
      if (origThemeHex && isNeutralBlackWhiteGrayHex(origThemeHex)) {
        // ADR-082: Source theme defined this accent slot (e.g. Office accent3 = #A5A5A5) as neutral gray — keep neutral gray!
        hex = origThemeHex;
      } else {
        // ADR-069: Preserve source theme accent lightness when shifting chromatic accents toward target VIs
        hex = origThemeHex
          ? remapChromaticColorPreservingLightness(origThemeHex, pickedTarget)
          : pickedTarget;
        fromSchemeAccent = true;
      }
    } else {
      hex = colorCtx.themeColors[mappedKey] || colorCtx.themeColors[rawKey] || DEFAULT_THEME_COLORS[mappedKey] || '#111827';
    }
  } else if (sys && sys.attrs?.lastClr) {
    hex = `#${sys.attrs.lastClr.toUpperCase()}`;
  } else if (prst && prst.attrs?.val) {
    const PRST_MAP = { white: '#FFFFFF', black: '#000000', red: '#DC2626', blue: '#2563EB', gray: '#64748B', grey: '#64748B' };
    hex = PRST_MAP[String(prst.attrs.val).toLowerCase()] || '#111827';
  }

  if (!hex) return null;

  const lumModEl = findChild(colorEl, 'a:lumMod');
  const lumOffEl = findChild(colorEl, 'a:lumOff');
  const tintEl = findChild(colorEl, 'a:tint');
  const shadeEl = findChild(colorEl, 'a:shade');
  const alphaEl = findChild(colorEl, 'a:alpha');

  if (lumModEl || lumOffEl) {
    hex = applyOoxmlColorTransformsHsl(hex, {
      lumMod: lumModEl ? Number(lumModEl.attrs?.val) : undefined,
      lumOff: lumOffEl ? Number(lumOffEl.attrs?.val) : undefined,
    });
  }
  if (tintEl || shadeEl) {
    hex = applyTintShade(hex, {
      tint: tintEl ? Number(tintEl.attrs?.val) : undefined,
      shade: shadeEl ? Number(shadeEl.attrs?.val) : undefined,
    });
  }

  const alpha = alphaEl && alphaEl.attrs?.val !== undefined
    ? Math.max(0, Math.min(1, Number(alphaEl.attrs.val) / 100000))
    : 1;

  return { hex, alpha, fromSchemeAccent };
}

function parseFillFromContainer(containerEl, colorCtx, relsMap, fallbackStyleEl = null) {
  if (!containerEl && !fallbackStyleEl) return null;
  if (containerEl) {
    if (findChild(containerEl, 'a:noFill')) return 'none';
    const solid = findChild(containerEl, 'a:solidFill');
    if (solid) {
      const c = resolveOoxmlColorNode(solid, colorCtx);
      if (!c) return null;
      return c.alpha < 0.99 ? { type: 'solid', color: c.hex, alpha: r2(c.alpha) } : c.hex;
    }
    const grad = findChild(containerEl, 'a:gradFill');
    if (grad) {
      const gsLst = findChild(grad, 'a:gsLst');
      const stops = (gsLst ? childElements(gsLst, 'a:gs') : [])
        .map((gs) => {
          const pos = Math.max(0, Math.min(1, Number(gs.attrs?.pos || 0) / 100000));
          const c = resolveOoxmlColorNode(gs, colorCtx);
          if (!c) return null;
          return { pos: r2(pos), color: c.hex, ...(c.alpha < 0.99 ? { alpha: r2(c.alpha) } : {}) };
        })
        .filter(Boolean)
        .sort((a, b) => a.pos - b.pos);
      if (stops.length >= 2) {
        const lin = findChild(grad, 'a:lin');
        const pathEl = findChild(grad, 'a:path');
        if (pathEl && !lin) {
          return { type: 'radial', stops };
        }
        // OOXML lin/@ang is in 60,000ths of a degree clockwise from left->right (0deg = L->R = CSS 90deg)
        const ooxmlDeg = lin?.attrs?.ang ? Number(lin.attrs.ang) / 60000 : 0;
        const cssAngle = Math.round((ooxmlDeg + 90) % 360);
        return { type: 'linear', angle: cssAngle, stops };
      }
    }
    const blipFill = findChild(containerEl, 'a:blipFill');
    if (blipFill) {
      const blip = findChild(blipFill, 'a:blip');
      const rId = blip?.attrs?.['r:embed'];
      if (rId && relsMap?.has(rId)) {
        return { __blipTarget: relsMap.get(rId).target, __rId: rId };
      }
    }
  }
  if (fallbackStyleEl) {
    const fillRef = findChild(fallbackStyleEl, 'a:fillRef');
    const idx = Number(fillRef?.attrs?.idx || 0);
    if (fillRef && idx > 0) {
      const c = resolveOoxmlColorNode(fillRef, colorCtx);
      if (c) return c.alpha < 0.99 ? { type: 'solid', color: c.hex, alpha: r2(c.alpha) } : c.hex;
    }
  }
  return null;
}

const OOXML_DASH_MAP = {
  solid: 'solid',
  dash: 'dash',
  sysDash: 'sysDash',
  dot: 'dot',
  sysDot: 'sysDot',
  dashDot: 'dashDot',
  lgDash: 'lgDash',
  lgDashDot: 'dashDot',
  sysDashDot: 'dashDot',
};

function parseStrokeFromSpPr(spPr, styleEl, colorCtx, fontScale) {
  const ln = spPr ? findChild(spPr, 'a:ln') : null;
  if (ln) {
    if (findChild(ln, 'a:noFill')) return null;
    const solid = findChild(ln, 'a:solidFill');
    const grad = findChild(ln, 'a:gradFill');
    let col = solid ? resolveOoxmlColorNode(solid, colorCtx) : null;
    if (!col && grad) {
      const gs = findAll(grad, 'a:gs')[0];
      if (gs) col = resolveOoxmlColorNode(gs, colorCtx);
    }
    if (!col) return null;
    const rawW = ln.attrs?.w ? emuToPx(Number(ln.attrs.w)) * fontScale : 1;
    const dashEl = findChild(ln, 'a:prstDash');
    const dashVal = dashEl?.attrs?.val ? OOXML_DASH_MAP[dashEl.attrs.val] : undefined;
    return {
      color: col.hex,
      width: Math.max(0.5, r2(rawW)),
      ...(col.alpha < 0.99 ? { alpha: r2(col.alpha) } : {}),
      ...(dashVal && dashVal !== 'solid' ? { dash: dashVal } : {}),
    };
  }
  if (styleEl) {
    const lnRef = findChild(styleEl, 'a:lnRef');
    const idx = Number(lnRef?.attrs?.idx || 0);
    if (lnRef && idx > 0) {
      const c = resolveOoxmlColorNode(lnRef, colorCtx);
      if (c) return { color: c.hex, width: Math.max(0.75, r2(1 * fontScale)), ...(c.alpha < 0.99 ? { alpha: r2(c.alpha) } : {}) };
    }
  }
  return null;
}

/**
 * Convert `<a:custGeom>` into normalized local SVG path `d` (`0..wPx, 0..hPx`).
 */
function parseCustGeomToSvgPath(custGeomEl, wPx, hPx) {
  if (!custGeomEl || !(wPx > 0) || !(hPx > 0)) return null;
  const pathLst = findChild(custGeomEl, 'a:pathLst');
  if (!pathLst) return null;
  const paths = childElements(pathLst, 'a:path');
  if (paths.length === 0) return null;

  const dParts = [];
  for (const p of paths) {
    const pw = Number(p.attrs?.w || 0) || Math.max(1, wPx);
    const ph = Number(p.attrs?.h || 0) || Math.max(1, hPx);
    const sx = wPx / pw;
    const sy = hPx / ph;
    const mx = (v) => r2(Number(v || 0) * sx);
    const my = (v) => r2(Number(v || 0) * sy);

    for (const cmd of childElements(p)) {
      if (cmd.name === 'a:moveTo') {
        const pt = findChild(cmd, 'a:pt');
        if (pt) dParts.push(`M ${mx(pt.attrs?.x)} ${my(pt.attrs?.y)}`);
      } else if (cmd.name === 'a:lnTo') {
        const pt = findChild(cmd, 'a:pt');
        if (pt) dParts.push(`L ${mx(pt.attrs?.x)} ${my(pt.attrs?.y)}`);
      } else if (cmd.name === 'a:cubicBezTo') {
        const pts = childElements(cmd, 'a:pt');
        if (pts.length >= 3) {
          dParts.push(`C ${mx(pts[0].attrs?.x)} ${my(pts[0].attrs?.y)} ${mx(pts[1].attrs?.x)} ${my(pts[1].attrs?.y)} ${mx(pts[2].attrs?.x)} ${my(pts[2].attrs?.y)}`);
        }
      } else if (cmd.name === 'a:quadBezTo') {
        const pts = childElements(cmd, 'a:pt');
        if (pts.length >= 2) {
          dParts.push(`Q ${mx(pts[0].attrs?.x)} ${my(pts[0].attrs?.y)} ${mx(pts[1].attrs?.x)} ${my(pts[1].attrs?.y)}`);
        }
      } else if (cmd.name === 'a:close') {
        dParts.push('Z');
      }
    }
  }
  return dParts.length >= 2 ? dParts.join(' ') : null;
}

function parseXfrm(xfrmEl) {
  if (!xfrmEl) return null;
  const off = findChild(xfrmEl, 'a:off');
  const ext = findChild(xfrmEl, 'a:ext');
  if (!off || !ext) return null;
  const chOff = findChild(xfrmEl, 'a:chOff');
  const chExt = findChild(xfrmEl, 'a:chExt');
  return {
    x: emuToPx(Number(off.attrs?.x || 0)),
    y: emuToPx(Number(off.attrs?.y || 0)),
    w: emuToPx(Number(ext.attrs?.cx || 0)),
    h: emuToPx(Number(ext.attrs?.cy || 0)),
    rotDeg: xfrmEl.attrs?.rot ? Math.round((Number(xfrmEl.attrs.rot) / 60000) * 100) / 100 : 0,
    flipH: xfrmEl.attrs?.flipH === '1' || xfrmEl.attrs?.flipH === 'true',
    flipV: xfrmEl.attrs?.flipV === '1' || xfrmEl.attrs?.flipV === 'true',
    ...(chOff && chExt
      ? {
          chX: emuToPx(Number(chOff.attrs?.x || 0)),
          chY: emuToPx(Number(chOff.attrs?.y || 0)),
          chW: emuToPx(Number(chExt.attrs?.cx || 1)),
          chH: emuToPx(Number(chExt.attrs?.cy || 1)),
        }
      : {}),
  };
}

function applyParentGroupChain(localRect, groupChain) {
  let cur = { ...localRect };
  for (let i = groupChain.length - 1; i >= 0; i--) {
    const g = groupChain[i];
    const flat = flattenGroupTransform(g, cur);
    cur = {
      ...flat,
      flipH: Boolean(cur.flipH) !== Boolean(g.flipH),
      flipV: Boolean(cur.flipV) !== Boolean(g.flipV),
    };
  }
  return cur;
}

function extractMasterTxStyleDefaults(masterDoc, colorCtx) {
  const defaults = { title: {}, body: {}, other: {} };
  if (!masterDoc?.root) return defaults;
  const txStyles = findAll(masterDoc.root, 'p:txStyles')[0];
  if (!txStyles) return defaults;
  const readStyle = (tag) => {
    const st = findChild(txStyles, tag);
    const lvl1 = st ? findChild(st, 'a:lvl1pPr') : null;
    const defRPr = lvl1 ? findChild(lvl1, 'a:defRPr') : null;
    const out = {};
    if (lvl1?.attrs?.algn) {
      const am = { l: 'left', ctr: 'center', r: 'right', just: 'justify' };
      if (am[lvl1.attrs.algn]) out.align = am[lvl1.attrs.algn];
    }
    if (defRPr?.attrs?.sz) out.fontSize = Number(defRPr.attrs.sz) / 100;
    if (defRPr?.attrs?.b === '1') out.bold = true;
    const solid = defRPr ? findChild(defRPr, 'a:solidFill') : null;
    if (solid) {
      const c = resolveOoxmlColorNode(solid, colorCtx);
      if (c) out.color = c.hex;
    }
    return out;
  };
  defaults.title = readStyle('p:titleStyle');
  defaults.body = readStyle('p:bodyStyle');
  defaults.other = readStyle('p:otherStyle');
  return defaults;
}

function resolvePhType(spEl) {
  const nvPr = findAll(spEl, 'p:nvPr')[0];
  const ph = nvPr ? findChild(nvPr, 'p:ph') : null;
  if (!ph) return null;
  return ph.attrs?.type || 'body';
}

function parseRunStyle(rPr, fallbackRun, colorCtx, fontScale) {
  const out = { ...fallbackRun };
  if (rPr?.attrs) {
    if (rPr.attrs.sz) out.fontSize = Math.max(8, r2((Number(rPr.attrs.sz) / 100) * fontScale));
    if (rPr.attrs.b !== undefined) out.bold = rPr.attrs.b === '1' || rPr.attrs.b === 'true';
    if (rPr.attrs.i !== undefined) out.italic = rPr.attrs.i === '1' || rPr.attrs.i === 'true';
    if (rPr.attrs.u && rPr.attrs.u !== 'none') out.underline = true;
    if (rPr.attrs.strike && rPr.attrs.strike !== 'noStrike') {
      out.strike = rPr.attrs.strike === 'dblStrike' ? 'dblStrike' : true;
    }
    if (rPr.attrs.cap === 'all' || rPr.attrs.cap === 'small') out.cap = rPr.attrs.cap;
    if (rPr.attrs.spc) out.spcHundredthsPt = Math.round(Number(rPr.attrs.spc) * fontScale);
  }
  const solid = rPr ? findChild(rPr, 'a:solidFill') : null;
  if (solid) {
    const c = resolveOoxmlColorNode(solid, colorCtx);
    if (c) {
      out.color = c.hex;
      if (c.alpha < 0.99) out.alpha = r2(c.alpha);
    }
  }
  const hl = rPr ? findChild(rPr, 'a:highlight') : null;
  if (hl) {
    const hc = resolveOoxmlColorNode(hl, colorCtx);
    if (hc) out.highlight = hc.hex;
  }
  return out;
}

function parseTxBodyToBlankTemplate(txBody, { phType, styleEl, txStyleDefaults, colorCtx, fontScale }) {
  if (!txBody) return null;
  const pEls = childElements(txBody, 'a:p');
  if (pEls.length === 0) return null;

  // Skip pure dynamic slide-number fields
  const allFlds = findAll(txBody, 'a:fld');
  const fullTextRaw = pEls.map((p) => getTextContent(p).trim()).filter(Boolean).join('\n');
  if (!fullTextRaw) return null;
  if (allFlds.length > 0 && allFlds.every((f) => String(f.attrs?.type || '').toLowerCase() === 'slidenum') && /^\d{1,3}$/.test(fullTextRaw)) {
    return null;
  }

  const bodyPr = findChild(txBody, 'a:bodyPr');
  const vAlignMap = { t: 'top', ctr: 'middle', b: 'bottom' };
  const vAlign = bodyPr?.attrs?.anchor ? (vAlignMap[bodyPr.attrs.anchor] || 'top') : 'top';
  const padding = bodyPr?.attrs && (bodyPr.attrs.lIns || bodyPr.attrs.tIns || bodyPr.attrs.rIns || bodyPr.attrs.bIns)
    ? {
        left: r2(emuToPx(Number(bodyPr.attrs.lIns ?? 91440)) * fontScale),
        top: r2(emuToPx(Number(bodyPr.attrs.tIns ?? 45720)) * fontScale),
        right: r2(emuToPx(Number(bodyPr.attrs.rIns ?? 91440)) * fontScale),
        bottom: r2(emuToPx(Number(bodyPr.attrs.bIns ?? 45720)) * fontScale),
      }
    : undefined;

  const isTitlePh = phType === 'title' || phType === 'ctrTitle';
  const inheritedStyle = isTitlePh
    ? txStyleDefaults.title
    : (phType === 'subTitle' || phType === 'body' ? txStyleDefaults.body : txStyleDefaults.other);

  const fontRef = styleEl ? findChild(styleEl, 'a:fontRef') : null;
  const fontRefColor = fontRef ? resolveOoxmlColorNode(fontRef, colorCtx) : null;

  const lstStyle = findChild(txBody, 'a:lstStyle');
  const lvl1pPr = lstStyle ? findChild(lstStyle, 'a:lvl1pPr') : null;
  const lstDefRPr = lvl1pPr ? findChild(lvl1pPr, 'a:defRPr') : null;

  const baseFallbackRun = {
    fontSize: Math.max(8, r2((inheritedStyle.fontSize || 14) * fontScale)),
    ...(inheritedStyle.bold ? { bold: true } : {}),
    color: fontRefColor?.hex || inheritedStyle.color || colorCtx.defaultTextColor || '#111827',
  };
  const resolvedBaseRun = lstDefRPr ? parseRunStyle(lstDefRPr, baseFallbackRun, colorCtx, fontScale) : baseFallbackRun;

  const alignMap = { l: 'left', ctr: 'center', r: 'right', just: 'justify' };
  const nonEmptyParas = pEls.filter((p) => getTextContent(p).trim().length > 0);
  const firstPara = nonEmptyParas[0] || pEls[0];
  const pPr = findChild(firstPara, 'a:pPr');
  const pDefRPr = pPr ? findChild(pPr, 'a:defRPr') : null;
  const paraFallbackRun = pDefRPr ? parseRunStyle(pDefRPr, resolvedBaseRun, colorCtx, fontScale) : resolvedBaseRun;

  const align = (pPr?.attrs?.algn && alignMap[pPr.attrs.algn]) || inheritedStyle.align || 'left';
  let lineHeight;
  const lnSpc = pPr ? findChild(pPr, 'a:lnSpc') : null;
  const spcPct = lnSpc ? findChild(lnSpc, 'a:spcPct') : null;
  if (spcPct?.attrs?.val) {
    const pct = Number(spcPct.attrs.val) / 100000;
    if (pct >= 0.85 && pct <= 2.4) lineHeight = r2(pct);
  }
  const buChar = pPr ? findChild(pPr, 'a:buChar') : null;
  const buAuto = pPr ? findChild(pPr, 'a:buAutoNum') : null;
  const bullet = buAuto
    ? { kind: 'autoNum', type: buAuto.attrs?.type || 'arabicPeriod' }
    : (buChar?.attrs?.char ? { kind: 'char', char: buChar.attrs.char } : undefined);

  // Preserve primary run style (and secondary run style if first paragraph uses distinct lead + body styling)
  const rEls = childElements(firstPara, 'a:r').filter((r) => getTextContent(r).length > 0);
  let templateRuns;
  if (rEls.length >= 2) {
    const s0 = parseRunStyle(findChild(rEls[0], 'a:rPr'), paraFallbackRun, colorCtx, fontScale);
    const s1 = parseRunStyle(findChild(rEls[1], 'a:rPr'), paraFallbackRun, colorCtx, fontScale);
    const differs = Boolean(s0.bold) !== Boolean(s1.bold) || s0.color !== s1.color || s0.fontSize !== s1.fontSize;
    templateRuns = differs ? [{ ...s0, text: '' }, { ...s1, text: '' }] : [{ ...s0, text: '' }];
  } else if (rEls.length === 1) {
    const s0 = parseRunStyle(findChild(rEls[0], 'a:rPr'), paraFallbackRun, colorCtx, fontScale);
    templateRuns = [{ ...s0, text: '' }];
  } else {
    const endRPr = findChild(firstPara, 'a:endParaRPr');
    const s0 = parseRunStyle(endRPr, paraFallbackRun, colorCtx, fontScale);
    templateRuns = [{ ...s0, text: '' }];
  }

  const highlightHex = templateRuns.find((r) => r.highlight)?.highlight || null;
  const paragraphs = [{
    align,
    ...(lineHeight ? { lineHeight } : {}),
    ...(bullet ? { bullet } : {}),
    runs: templateRuns,
  }];

  // ADR-071 (B7): Preserve distinct 2nd paragraph styling (e.g. red bold KPI header + muted sub-bullet)
  if (nonEmptyParas.length >= 2) {
    const p2 = nonEmptyParas[1];
    const p2Pr = findChild(p2, 'a:pPr');
    const p2DefRPr = p2Pr ? findChild(p2Pr, 'a:defRPr') : null;
    const p2Fallback = p2DefRPr ? parseRunStyle(p2DefRPr, resolvedBaseRun, colorCtx, fontScale) : resolvedBaseRun;
    const p2REls = childElements(p2, 'a:r').filter((r) => getTextContent(r).length > 0);
    const p2Run = p2REls.length > 0
      ? parseRunStyle(findChild(p2REls[0], 'a:rPr'), p2Fallback, colorCtx, fontScale)
      : parseRunStyle(findChild(p2, 'a:endParaRPr'), p2Fallback, colorCtx, fontScale);
    const s0 = templateRuns[0] || {};
    const p2Differs = Boolean(p2Run.bold) !== Boolean(s0.bold)
      || String(p2Run.color || '').toUpperCase() !== String(s0.color || '').toUpperCase()
      || Math.abs((Number(p2Run.fontSize) || 14) - (Number(s0.fontSize) || 14)) >= 1.5;
    if (p2Differs) {
      const p2Align = (p2Pr?.attrs?.algn && alignMap[p2Pr.attrs.algn]) || align;
      paragraphs.push({
        align: p2Align,
        ...(lineHeight ? { lineHeight } : {}),
        runs: [{ ...p2Run, text: '' }],
      });
    }
  }

  return {
    vAlign,
    padding,
    paragraphs,
    highlightHex,
    origCharCount: fullTextRaw.replace(/\s+/g, '').length,
    origLineCount: nonEmptyParas.length,
    origTextPreview: fullTextRaw.slice(0, 80),
    origText: fullTextRaw,
    primaryFontSize: templateRuns[0]?.fontSize || 14,
  };
}

function computeSpatialZone(rect, W, H) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const row = cy < H * 0.28 ? 'top' : (cy > H * 0.72 ? 'bottom' : 'mid');
  const col = cx < W * 0.34 ? 'left' : (cx > W * 0.66 ? 'right' : 'center');
  return `${row}-${col}`;
}

function parseTableGraphicFrame(gf, rect, colorCtx, fontScale) {
  const tbl = findAll(gf, 'a:tbl')[0];
  if (!tbl) return null;
  const tblGrid = findChild(tbl, 'a:tblGrid');
  const gridCols = tblGrid ? childElements(tblGrid, 'a:gridCol') : [];
  const totalGridPx = gridCols.reduce((s, c) => s + emuToPx(Number(c.attrs?.w || 0)), 0) || 1;
  const columns = gridCols.length > 0
    ? gridCols.map((c) => Math.max(24, r2((emuToPx(Number(c.attrs?.w || 0)) / totalGridPx) * rect.w)))
    : ['1fr', '1fr', '1fr'];

  const trEls = childElements(tbl, 'a:tr');
  let headerFill;
  let stripeFill;
  let borderColor;
  let headerStyle;
  let cellStyle;
  const origPreviewRows = [];
  const origRows = [];

  for (let r = 0; r < trEls.length; r++) {
    const tcs = childElements(trEls[r], 'a:tc');
    const rowTxt = [];
    for (let c = 0; c < tcs.length; c++) {
      const tc = tcs[c];
      rowTxt.push(getTextContent(tc).replace(/\s+/g, ' ').trim());
      const tcPr = findChild(tc, 'a:tcPr');
      if (tcPr) {
        const fill = parseFillFromContainer(tcPr, colorCtx, null, null);
        if (fill && fill !== 'none' && typeof fill === 'string') {
          if (r === 0 && !headerFill) headerFill = fill;
          if (r === 2 && !stripeFill && fill !== headerFill) stripeFill = fill;
        }
        if (!borderColor) {
          for (const lnTag of ['a:lnB', 'a:lnT', 'a:lnL', 'a:lnR']) {
            const lnEl = findChild(tcPr, lnTag);
            const sol = lnEl ? findChild(lnEl, 'a:solidFill') : null;
            if (sol) {
              const bc = resolveOoxmlColorNode(sol, colorCtx);
              if (bc) { borderColor = bc.hex; break; }
            }
          }
        }
      }
      const rPr = findAll(tc, 'a:rPr')[0];
      if (rPr) {
        const st = parseRunStyle(rPr, { fontSize: r2(12 * fontScale), color: colorCtx.defaultTextColor }, colorCtx, fontScale);
        if (r === 0 && !headerStyle) headerStyle = st;
        if (r > 0 && !cellStyle) cellStyle = st;
      }
    }
    origRows.push(rowTxt);
    if (origPreviewRows.length < 3) origPreviewRows.push(rowTxt.join(' | ').slice(0, 70));
  }

  return {
    node: {
      type: 'table',
      rect,
      columns,
      ...(headerFill ? { headerFill } : {}),
      ...(stripeFill ? { stripeFill } : {}),
      borderColor: borderColor || '#CBD5E1',
      fontSize: cellStyle?.fontSize || Math.max(10, r2(12 * fontScale)),
      ...(headerStyle ? { headerStyle } : {}),
      ...(cellStyle ? { cellStyle } : {}),
      rows: [],
    },
    rowCount: trEls.length,
    colCount: columns.length,
    origRows,
    origTextPreview: origPreviewRows.join(' // '),
  };
}

/**
 * Extract one slide from a `.pptx` `Uint8Array` into a 1:1 Deck IR `layout.json` skeleton.
 *
 * @param {Uint8Array} pptxBytes
 * @param {{
 *   slideIndex?: number,
 *   targetWidthPx?: number,
 *   targetHeightPx?: number,
 *   pageId?: string,
 *   pageType?: string,
 *   selectedTemplateId?: string | null,
 *   mediaPrefix?: string,
 *   recolorAccent?: boolean,
 *   targetPalette?: { accent1?: string, accent2?: string, bg?: string, textPrimary?: string } | null,
 * }} [opts]
 */
export async function extractPptxSlideToLayoutIr(pptxBytes, opts = {}) {
  const {
    slideIndex = 1,
    targetWidthPx = 1280,
    targetHeightPx = 720,
    pageId = `p${String(slideIndex).padStart(2, '0')}`,
    pageType = 'content',
    selectedTemplateId = null,
    mediaPrefix = 'extracted_media',
    recolorAccent = false,
    targetPalette = null,
    photoDependency = null,
    stripCornerLogos = Boolean(selectedTemplateId || recolorAccent),
  } = opts;

  const files = await readZip(pptxBytes);
  const presBytes = files.get('ppt/presentation.xml');
  if (!presBytes) throw new Error('Invalid PPTX: missing ppt/presentation.xml');

  const presDoc = parseXml(utf8Decode(presBytes));
  const presRels = readRelsMap(files, 'ppt/presentation.xml');
  const sldSz = findAll(presDoc.root, 'p:sldSz')[0];
  const srcWidthPx = sldSz ? emuToPx(Number(sldSz.attrs?.cx || 0)) : 1280;
  const srcHeightPx = sldSz ? emuToPx(Number(sldSz.attrs?.cy || 0)) : 720;
  const scaleX = srcWidthPx > 0 ? targetWidthPx / srcWidthPx : 1;
  const scaleY = srcHeightPx > 0 ? targetHeightPx / srcHeightPx : 1;
  const fontScale = Math.min(scaleX, scaleY);

  const sldIds = findAll(presDoc.root, 'p:sldId');
  const targetIdx = Math.max(1, Math.min(sldIds.length, Number(slideIndex) || 1));
  const sldIdNode = sldIds[targetIdx - 1];
  if (!sldIdNode) throw new Error(`Slide index ${slideIndex} out of range (deck has ${sldIds.length} slides)`);
  const slidePart = presRels.get(sldIdNode.attrs?.['r:id'])?.target;
  if (!slidePart || !files.has(slidePart)) throw new Error(`Missing slide part "${slidePart}"`);

  const slideDoc = parseXml(utf8Decode(files.get(slidePart)));
  const slideRels = readRelsMap(files, slidePart);

  // Follow slide -> slideLayout -> slideMaster -> theme chain
  let layoutPart = null;
  for (const rel of slideRels.values()) {
    if (rel.type.endsWith('/slideLayout') || String(rel.target || '').includes('/slideLayouts/')) {
      layoutPart = rel.target;
      break;
    }
  }
  const layoutDoc = layoutPart && files.has(layoutPart) ? parseXml(utf8Decode(files.get(layoutPart))) : null;
  const layoutRels = layoutPart ? readRelsMap(files, layoutPart) : new Map();
  const layoutIdxMatch = String(layoutPart || '').match(/slideLayout(\d+)\.xml$/i);
  const sourceSlideLayoutIndex = layoutIdxMatch ? Number(layoutIdxMatch[1]) : null;

  let masterPart = null;
  for (const rel of layoutRels.values()) {
    if (rel.type.endsWith('/slideMaster') || String(rel.target || '').includes('/slideMasters/')) {
      masterPart = rel.target;
      break;
    }
  }
  const masterDoc = masterPart && files.has(masterPart) ? parseXml(utf8Decode(files.get(masterPart))) : null;
  const masterRels = masterPart ? readRelsMap(files, masterPart) : new Map();

  let themePart = null;
  for (const rel of masterRels.values()) {
    if (rel.type.endsWith('/theme') || String(rel.target || '').includes('/theme/')) {
      themePart = rel.target;
      break;
    }
  }
  const themeColors = extractThemeColorMapFromPart(files, themePart);
  const clrMap = {
    ...extractClrMap(masterDoc?.root),
    ...(layoutDoc?.root && findAll(layoutDoc.root, 'a:overrideClrMapping')[0] ? extractClrMap(layoutDoc.root) : {}),
    ...(findAll(slideDoc.root, 'a:overrideClrMapping')[0] ? extractClrMap(slideDoc.root) : {}),
  };

  // Pre-scan chromatic literal srgbClr hues to pick primary vs secondary accent cluster
  let dominantHue = null;
  if (recolorAccent && targetPalette?.accent1) {
    const hueBuckets = new Map();
    for (const srgb of findAll(slideDoc.root, 'a:srgbClr')) {
      const hex = srgb.attrs?.val ? `#${srgb.attrs.val.toUpperCase()}` : null;
      if (!hex || computeRgbChroma(hex) < 0.16) continue;
      const { r, g, b } = hexToRgb(hex);
      const { h } = rgbToHsl(r, g, b);
      const bucket = Math.round(h * 12) % 12;
      hueBuckets.set(bucket, (hueBuckets.get(bucket) || 0) + 1);
    }
    let bestCount = -1;
    for (const [b, cnt] of hueBuckets.entries()) {
      if (cnt > bestCount) { bestCount = cnt; dominantHue = b / 12; }
    }
  }

  const colorCtx = {
    themeColors,
    clrMap,
    recolorAccent: Boolean(recolorAccent && targetPalette?.accent1),
    targetAccent1: targetPalette?.accent1 || null,
    targetAccent2: targetPalette?.accent2 || null,
    defaultTextColor: themeColors[clrMap.tx1 || 'dk1'] || '#111827',
    pickAccentForHex(hex) {
      if (!this.targetAccent2 || dominantHue === null) return this.targetAccent1;
      const { r, g, b } = hexToRgb(hex);
      const { h } = rgbToHsl(r, g, b);
      const diff = Math.min(Math.abs(h - dominantHue), 1 - Math.abs(h - dominantHue));
      return diff > 0.14 ? this.targetAccent2 : this.targetAccent1;
    },
  };

  const txStyleDefaults = extractMasterTxStyleDefaults(masterDoc, colorCtx);
  const warnings = [];
  const unsupportedGraphicFrames = [];
  /** @type {Map<string, { filename: string, bytes: Uint8Array, contentType: string, width: number, height: number, role: string }>} */
  const extractedMediaByPart = new Map();
  let mediaCounter = 0;

  const extractMediaAsset = (mediaPart, role = 'decor') => {
    if (!mediaPart || !files.has(mediaPart)) return null;
    if (extractedMediaByPart.has(mediaPart)) return extractedMediaByPart.get(mediaPart);
    const bytes = files.get(mediaPart);
    const ext = (mediaPart.match(/(\.[^./]+)$/)?.[1] || '').toLowerCase();
    if (!SUPPORTED_MEDIA_EXT_RE.test(mediaPart)) {
      warnings.push(`SKIPPED_UNSUPPORTED_MEDIA: ${mediaPart} (${ext || 'unknown'} unsupported by Deck IR; vector/raster fallback skipped)`);
      return null;
    }
    try {
      const info = inspectImageBytes(bytes, ext);
      mediaCounter++;
      const cleanExt = ext || '.png';
      const filename = `media_${String(mediaCounter).padStart(2, '0')}${cleanExt}`;
      const entry = {
        filename,
        relSrc: mediaPrefix ? `${mediaPrefix.replace(/\/$/, '')}/${filename}` : filename,
        bytes,
        contentType: info.contentType,
        width: info.width,
        height: info.height,
        role,
      };
      extractedMediaByPart.set(mediaPart, entry);
      return entry;
    } catch (err) {
      warnings.push(`SKIPPED_UNSUPPORTED_MEDIA: ${mediaPart} (${err.message})`);
      return null;
    }
  };

  const nodes = [];
  const extractedHighlights = new Set();
  const slottedTextMeta = [];
  const reportEntries = [];
  const tableReferenceSlots = [];
  const extractedBackdrops = [];
  let nodeSeq = 0;
  let imgSlotCounter = 0;
  let tableSlotCounter = 0;

  // 1. Resolve slide background (slide -> slideLayout -> slideMaster)
  let background = themeColors[clrMap.bg1 || 'lt1'] || '#FFFFFF';
  const bgCandidates = [
    { doc: slideDoc, rels: slideRels },
    { doc: layoutDoc, rels: layoutRels },
    { doc: masterDoc, rels: masterRels },
  ];
  for (const cand of bgCandidates) {
    if (!cand.doc?.root) continue;
    const cSld = findChild(cand.doc.root, 'p:cSld');
    const bgEl = cSld ? findChild(cSld, 'p:bg') : null;
    if (!bgEl) continue;
    const bgPr = findChild(bgEl, 'p:bgPr');
    const bgRef = findChild(bgEl, 'p:bgRef');
    if (bgPr) {
      const parsed = parseFillFromContainer(bgPr, colorCtx, cand.rels, null);
      if (parsed && typeof parsed === 'object' && parsed.__blipTarget) {
        const media = extractMediaAsset(parsed.__blipTarget, 'backdrop');
        if (media) {
          nodeSeq++;
          const bgNodeId = `bg_backdrop_${nodeSeq}`;
          nodes.push({
            id: bgNodeId,
            type: 'image',
            role: 'decor',
            isBackdrop: true,
            allowFullBleed: true,
            fit: 'cover',
            src: media.relSrc,
            rect: { x: 0, y: 0, w: targetWidthPx, h: targetHeightPx },
          });
          extractedBackdrops.push({ nodeId: bgNodeId, src: media.relSrc, source: 'p:bg', width: media.width, height: media.height });
        }
        break;
      } else if (parsed && parsed !== 'none') {
        background = parsed;
        break;
      }
    } else if (bgRef) {
      const c = resolveOoxmlColorNode(bgRef, colorCtx);
      if (c) {
        background = c.hex;
        break;
      }
    }
  }

  const normalizeRect = (rawRect) => ({
    x: r2(rawRect.x * scaleX),
    y: r2(rawRect.y * scaleY),
    w: Math.max(0.5, r2(rawRect.w * scaleX)),
    h: Math.max(0.5, r2(rawRect.h * scaleY)),
  });

  // Clamp foreground textboxes & content image frames with slight PowerPoint edge overhang cleanly inside [0..W, 0..H]
  const clampForegroundRect = (rc) => {
    const x = Math.max(0, Math.min(targetWidthPx - 4, rc.x));
    const y = Math.max(0, Math.min(targetHeightPx - 4, rc.y));
    const w = Math.max(4, Math.min(rc.w - Math.max(0, -rc.x), targetWidthPx - x));
    const h = Math.max(4, Math.min(rc.h - Math.max(0, -rc.y), targetHeightPx - y));
    return { x: r2(x), y: r2(y), w: r2(w), h: r2(h) };
  };

  const canvasArea = targetWidthPx * targetHeightPx;

  const walkSpTree = (containerEl, relsMap, groupChain, isMasterOrLayout) => {
    if (!containerEl) return;
    for (const ch of childElements(containerEl)) {
      if (ch.name === 'p:grpSp') {
        const grpSpPr = findChild(ch, 'p:grpSpPr');
        const gXfrm = parseXfrm(grpSpPr ? findChild(grpSpPr, 'a:xfrm') : null);
        if (gXfrm) {
          walkSpTree(ch, relsMap, [...groupChain, gXfrm], isMasterOrLayout);
        } else {
          walkSpTree(ch, relsMap, groupChain, isMasterOrLayout);
        }
        continue;
      }

      if (ch.name === 'p:sp') {
        const phType = resolvePhType(ch);
        if (isMasterOrLayout && phType) continue; // Skip master/layout placeholders
        const spPr = findChild(ch, 'p:spPr');
        const styleEl = findChild(ch, 'p:style');
        const rawXfrm = parseXfrm(spPr ? findChild(spPr, 'a:xfrm') : null);
        if (!rawXfrm) continue;
        const flat = applyParentGroupChain(rawXfrm, groupChain);
        const rect = normalizeRect(flat);
        if (rect.w < 0.5 && rect.h < 0.5) continue;

        const fillParsed = parseFillFromContainer(spPr, colorCtx, relsMap, styleEl);
        const stroke = parseStrokeFromSpPr(spPr, styleEl, colorCtx, fontScale);
        const prstGeom = spPr ? findChild(spPr, 'a:prstGeom') : null;
        const custGeom = spPr ? findChild(spPr, 'a:custGeom') : null;
        const rawPrst = prstGeom?.attrs?.prst || 'rect';
        const preset = PRESET_GEOMETRIES.has(rawPrst) ? rawPrst : 'rect';

        // Image-filled shape (<p:sp><p:spPr><a:blipFill>)
        if (fillParsed && typeof fillParsed === 'object' && fillParsed.__blipTarget) {
          const areaRatio = (rect.w * rect.h) / canvasArea;
          const aspect = rect.w / Math.max(1, rect.h);
          const isDecorShapeImg = isMasterOrLayout || areaRatio >= 0.75 || areaRatio < 0.04 || aspect > 5 || aspect < 0.2;
          nodeSeq++;
          if (isDecorShapeImg) {
            const media = extractMediaAsset(fillParsed.__blipTarget, areaRatio >= 0.75 ? 'backdrop' : 'decor');
            if (media) {
              const nid = `decor_img_${nodeSeq}`;
              nodes.push({
                id: nid,
                type: 'image',
                role: 'decor',
                ...(areaRatio >= 0.7 ? { isBackdrop: true, allowFullBleed: true } : {}),
                fit: 'cover',
                src: media.relSrc,
                rect,
                ...(preset === 'ellipse' ? { cropPreset: 'ellipse' } : {}),
              });
              if (areaRatio >= 0.75) {
                extractedBackdrops.push({ nodeId: nid, src: media.relSrc, source: 'p:sp:blipFill', width: media.width, height: media.height });
              }
            }
          } else {
            imgSlotCounter++;
            nodes.push({
              id: `photo_${nodeSeq}`,
              type: 'image',
              slot: `img_${imgSlotCounter}`,
              placeholder: true,
              fit: 'cover',
              rect,
              ...(preset === 'ellipse' ? { cropPreset: 'ellipse' } : {}),
              ...(preset === 'roundRect' ? { radius: Math.max(4, r2(Math.min(rect.w, rect.h) * 0.08)) } : {}),
            });
          }
          continue;
        }

        const fill = fillParsed === 'none' ? undefined : fillParsed;
        const svgPath = custGeom ? parseCustGeomToSvgPath(custGeom, rect.w, rect.h) : null;
        let radius;
        let adjustmentList;
        const avLst = prstGeom ? findChild(prstGeom, 'a:avLst') : null;
        const gds = avLst ? childElements(avLst, 'a:gd') : [];
        if (gds.length > 0) {
          if (preset === 'roundRect') {
            const adjGd = gds.find((g) => g.attrs?.name === 'adj') || gds[0];
            const valMatch = String(adjGd?.attrs?.fmla || '').match(/val\s+(-?\d+)/);
            if (valMatch) {
              radius = r2((Number(valMatch[1]) / 100000) * Math.min(rect.w, rect.h));
            }
          } else {
            adjustmentList = gds
              .filter((g) => g.attrs?.name && g.attrs?.fmla)
              .map((g) => ({ name: g.attrs.name, fmla: g.attrs.fmla }));
          }
        }

        const txBody = findChild(ch, 'p:txBody');
        const parsedText = !isMasterOrLayout
          ? parseTxBodyToBlankTemplate(txBody, { phType, styleEl, txStyleDefaults, colorCtx, fontScale })
          : null;

        const hasVisualBox = Boolean(fill || stroke || svgPath || (preset !== 'rect' && !parsedText));
        if (!parsedText && !hasVisualBox) continue;

        nodeSeq++;
        const nodeId = `el_${String(nodeSeq).padStart(2, '0')}`;
        const areaRatio = (rect.w * rect.h) / canvasArea;
        const touchesBottom = rect.y + rect.h >= targetHeightPx - 28;
        const baseNode = {
          id: nodeId,
          type: hasVisualBox ? 'shape' : 'textbox',
          rect,
          ...(flat.rotDeg ? { rotation: flat.rotDeg } : {}),
          ...(flat.flipH ? { flipH: true } : {}),
          ...(flat.flipV ? { flipV: true } : {}),
        };

        if (hasVisualBox) {
          if (svgPath) {
            baseNode.geometry = 'custom';
            baseNode.svgPath = svgPath;
          } else if (preset && preset !== 'rect') {
            baseNode.preset = preset;
          }
          if (radius > 0) baseNode.radius = radius;
          if (adjustmentList?.length) baseNode.adjustmentList = adjustmentList;
          if (fill) baseNode.fill = fill;
          if (stroke) baseNode.stroke = stroke;
        }

        if (parsedText) {
          // ADR-080: When recolorAccent recolored a solid-filled shape, auto-flip any low-contrast text runs (<3.0:1 WCAG)
          if (colorCtx.recolorAccent && typeof fill === 'string' && /^#[0-9A-Fa-f]{6}$/.test(fill)) {
            const bgRgb = parseHexColor(fill);
            if (bgRgb) {
              const srgbLin = (v) => {
                const c = (v ?? 0) / 255;
                return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
              };
              const bgLum = 0.2126 * srgbLin(bgRgb.r) + 0.7152 * srgbLin(bgRgb.g) + 0.0722 * srgbLin(bgRgb.b);
              const contrastWith = (hexStr) => {
                const fg = parseHexColor(hexStr);
                if (!fg) return 21;
                const fgLum = 0.2126 * srgbLin(fg.r) + 0.7152 * srgbLin(fg.g) + 0.0722 * srgbLin(fg.b);
                const hi = Math.max(bgLum, fgLum);
                const lo = Math.min(bgLum, fgLum);
                return (hi + 0.05) / (lo + 0.05);
              };
              const bestFlip = contrastWith('#FFFFFF') >= contrastWith('#0F172A') ? '#FFFFFF' : '#0F172A';
              for (const para of parsedText.paragraphs || []) {
                for (const run of para?.runs || []) {
                  if (run && typeof run.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(run.color)) {
                    if (contrastWith(run.color) < 3.0) run.color = bestFlip;
                  }
                }
              }
            }
          }
          baseNode.rect = clampForegroundRect(rect);
          baseNode.vAlign = parsedText.vAlign;
          if (parsedText.padding) baseNode.padding = parsedText.padding;
          baseNode.paragraphs = parsedText.paragraphs;
          if (parsedText.highlightHex) extractedHighlights.add(parsedText.highlightHex);
          slottedTextMeta.push({
            node: baseNode,
            phType,
            rect: baseNode.rect,
            primaryFontSize: parsedText.primaryFontSize,
            origCharCount: parsedText.origCharCount,
            origLineCount: parsedText.origLineCount,
            origTextPreview: parsedText.origTextPreview,
            origText: parsedText.origText,
          });
        } else {
          baseNode.role = 'decor';
          if (areaRatio >= 0.45 || (touchesBottom && rect.w >= targetWidthPx * 0.5)) {
            baseNode.isBackdrop = true;
            baseNode.allowFullBleed = true;
          }
        }
        nodes.push(baseNode);
        continue;
      }

      if (ch.name === 'p:cxnSp') {
        const spPr = findChild(ch, 'p:spPr');
        const styleEl = findChild(ch, 'p:style');
        const rawXfrm = parseXfrm(spPr ? findChild(spPr, 'a:xfrm') : null);
        if (!rawXfrm) continue;
        const flat = applyParentGroupChain(rawXfrm, groupChain);
        const rect = normalizeRect(flat);
        const stroke = parseStrokeFromSpPr(spPr, styleEl, colorCtx, fontScale) || { color: colorCtx.defaultTextColor, width: 1 };
        const ln = spPr ? findChild(spPr, 'a:ln') : null;
        const headEnd = ln ? findChild(ln, 'a:headEnd')?.attrs?.type : undefined;
        const tailEnd = ln ? findChild(ln, 'a:tailEnd')?.attrs?.type : undefined;
        const x1 = flat.flipH ? rect.x + rect.w : rect.x;
        const y1 = flat.flipV ? rect.y + rect.h : rect.y;
        const x2 = flat.flipH ? rect.x : rect.x + rect.w;
        const y2 = flat.flipV ? rect.y : rect.y + rect.h;
        nodeSeq++;
        nodes.push({
          id: `line_${String(nodeSeq).padStart(2, '0')}`,
          type: 'connector',
          role: 'decor',
          from: { x: r2(x1), y: r2(y1) },
          to: { x: r2(x2), y: r2(y2) },
          stroke,
          ...(headEnd && headEnd !== 'none' ? { headEnd } : {}),
          ...(tailEnd && tailEnd !== 'none' ? { tailEnd } : {}),
        });
        continue;
      }

      if (ch.name === 'p:pic') {
        const spPr = findChild(ch, 'p:spPr');
        const rawXfrm = parseXfrm(spPr ? findChild(spPr, 'a:xfrm') : null);
        if (!rawXfrm) continue;
        const flat = applyParentGroupChain(rawXfrm, groupChain);
        const rect = normalizeRect(flat);
        if (rect.w < 1 || rect.h < 1) continue;
        const blipFill = findChild(ch, 'p:blipFill');
        const blip = blipFill ? findChild(blipFill, 'a:blip') : null;
        const rId = blip?.attrs?.['r:embed'];
        const targetPart = rId ? relsMap.get(rId)?.target : null;
        if (!targetPart || !files.has(targetPart)) continue;

        const prstGeom = spPr ? findChild(spPr, 'a:prstGeom') : null;
        const rawPrst = prstGeom?.attrs?.prst || 'rect';
        const areaRatio = (rect.w * rect.h) / canvasArea;
        const aspect = rect.w / Math.max(1, rect.h);

        // ADR-080: Automatically strip 4-corner small donor/agency logo watermarks (e.g. Nestlé / charm)
        const inExtremeCorner = (rect.x <= 150 || rect.x + rect.w >= targetWidthPx - 150)
          && (rect.y <= 88 || rect.y + rect.h >= targetHeightPx - 88);
        if (stripCornerLogos && areaRatio > 0 && areaRatio < 0.026 && inExtremeCorner && aspect >= 0.4 && aspect <= 8.5) {
          continue;
        }

        nodeSeq++;
        // ADR-043 + ADR-080: Copy full-bleed background images (areaRatio >= 0.75) as backdrops;
        // when `photoDependency === 'brand_product_photo'`, lower replaceable slot floor to 0.012 so former-brand product thumbnails never leak as decor_pic!
        const minPhotoSlotArea = photoDependency === 'brand_product_photo' ? 0.012 : 0.04;
        const isStaticDecor = (isMasterOrLayout && areaRatio >= 0.70)
          || (isMasterOrLayout && photoDependency !== 'brand_product_photo')
          || areaRatio >= 0.75
          || areaRatio < minPhotoSlotArea
          || aspect > 5
          || aspect < 0.2;
        if (isStaticDecor) {
          const media = extractMediaAsset(targetPart, areaRatio >= 0.75 ? 'backdrop' : 'decor');
          if (!media) continue;
          const nid = `decor_pic_${String(nodeSeq).padStart(2, '0')}`;
          nodes.push({
            id: nid,
            type: 'image',
            role: 'decor',
            ...(areaRatio >= 0.70 ? { isBackdrop: true, allowFullBleed: true } : {}),
            fit: 'cover',
            src: media.relSrc,
            rect,
            ...(flat.rotDeg ? { rotation: flat.rotDeg } : {}),
            ...(rawPrst === 'ellipse' ? { cropPreset: 'ellipse' } : {}),
          });
          if (areaRatio >= 0.75) {
            extractedBackdrops.push({ nodeId: nid, src: media.relSrc, source: 'p:pic:fullBleed', width: media.width, height: media.height });
          }
        } else {
          // Verify format is valid image before creating replaceable photo slot
          const probe = extractMediaAsset(targetPart, 'reference_photo');
          if (!probe) continue;
          imgSlotCounter++;
          const slotName = `img_${imgSlotCounter}`;
          const clampedPicRect = clampForegroundRect(rect);
          nodes.push({
            id: `pic_${String(nodeSeq).padStart(2, '0')}`,
            type: 'image',
            slot: slotName,
            placeholder: true,
            ...(clampedPicRect.w >= targetWidthPx * 0.95 ? { allowFullBleed: true } : {}),
            fit: 'cover',
            rect: clampedPicRect,
            ...(flat.rotDeg ? { rotation: flat.rotDeg } : {}),
            ...(rawPrst === 'ellipse' ? { cropPreset: 'ellipse' } : {}),
            ...(rawPrst === 'roundRect' ? { radius: Math.max(4, r2(Math.min(clampedPicRect.w, clampedPicRect.h) * 0.08)) } : {}),
          });
          reportEntries.push({
            slot: slotName,
            nodeId: `pic_${String(nodeSeq).padStart(2, '0')}`,
            kind: 'image',
            rect: clampedPicRect,
            spatialZone: computeSpatialZone(clampedPicRect, targetWidthPx, targetHeightPx),
          });
        }
        continue;
      }

      if (ch.name === 'p:graphicFrame' && !isMasterOrLayout) {
        const rawXfrm = parseXfrm(findChild(ch, 'p:xfrm'));
        if (!rawXfrm) continue;
        const flat = applyParentGroupChain(rawXfrm, groupChain);
        const rect = normalizeRect(flat);
        const tblRes = parseTableGraphicFrame(ch, rect, colorCtx, fontScale);
        if (tblRes) {
          nodeSeq++;
          tableSlotCounter++;
          const slotName = `table_${tableSlotCounter}`;
          const tNode = {
            id: `tbl_${String(nodeSeq).padStart(2, '0')}`,
            slot: slotName,
            ...tblRes.node,
          };
          nodes.push(tNode);
          reportEntries.push({
            slot: slotName,
            nodeId: tNode.id,
            kind: 'table',
            rect,
            spatialZone: computeSpatialZone(rect, targetWidthPx, targetHeightPx),
            rowCount: tblRes.rowCount,
            colCount: tblRes.colCount,
            origTextPreview: tblRes.origTextPreview,
          });
          const tblOrigChars = tblRes.origRows.flat().join('').replace(/\s+/g, '').length;
          tableReferenceSlots.push({
            slot: slotName,
            nodeId: tNode.id,
            kind: 'table',
            rect,
            spatialZone: computeSpatialZone(rect, targetWidthPx, targetHeightPx),
            rowCount: tblRes.rowCount,
            colCount: tblRes.colCount,
            origCharCount: tblOrigChars,
            origRows: tblRes.origRows,
            origText: tblRes.origRows.map((row) => row.join(' | ')).join('\n'),
          });
        } else {
          const cNvPr = findAll(ch, 'p:cNvPr')[0];
          const isChart = findAll(ch, 'c:chart').length > 0;
          const isSmartArt = findAll(ch, 'dgm:relIds').length > 0;
          unsupportedGraphicFrames.push({
            name: cNvPr?.attrs?.name || 'graphicFrame',
            kind: isChart ? 'chart' : (isSmartArt ? 'smartart' : 'ole/graphic'),
            rect,
          });
        }
      }
    }
  };

  // Walk master -> layout -> slide obeying showMasterSp
  const slideShowMaster = slideDoc.root?.attrs?.showMasterSp !== '0';
  const layoutShowMaster = layoutDoc?.root?.attrs?.showMasterSp !== '0';
  if (masterDoc?.root && slideShowMaster && layoutShowMaster) {
    const mTree = findAll(masterDoc.root, 'p:spTree')[0];
    walkSpTree(mTree, masterRels, [], true);
  }
  if (layoutDoc?.root && slideShowMaster) {
    const lTree = findAll(layoutDoc.root, 'p:spTree')[0];
    walkSpTree(lTree, layoutRels, [], true);
  }
  const sTree = findAll(slideDoc.root, 'p:spTree')[0];
  walkSpTree(sTree, slideRels, [], false);

  // Assign deterministic visual reading-order slot names (D2) while keeping z-order untouched!
  const sortedForNaming = [...slottedTextMeta].sort((a, b) => {
    const bandA = Math.round(a.rect.y / 36);
    const bandB = Math.round(b.rect.y / 36);
    if (bandA !== bandB) return bandA - bandB;
    return a.rect.x - b.rect.x;
  });

  let assignedTitle = false;
  let assignedSubtitle = false;
  let slotNum = 0;

  // First pass: honor explicit <p:ph> title/subTitle semantics
  for (const item of sortedForNaming) {
    if (!assignedTitle && (item.phType === 'title' || item.phType === 'ctrTitle')) {
      item.assignedSlot = 'title';
      assignedTitle = true;
    } else if (!assignedSubtitle && item.phType === 'subTitle') {
      item.assignedSlot = 'subtitle';
      assignedSubtitle = true;
    }
  }
  // Fallback title heuristic: largest text >= 20pt in top 35% of slide
  if (!assignedTitle) {
    const topHeading = sortedForNaming
      .filter((it) => !it.assignedSlot && it.rect.y < targetHeightPx * 0.35 && it.primaryFontSize >= 20)
      .sort((a, b) => b.primaryFontSize - a.primaryFontSize)[0];
    if (topHeading) {
      topHeading.assignedSlot = 'title';
      assignedTitle = true;
    }
  }
  const referenceSlots = [];
  let refTotalChars = 0;
  for (const item of sortedForNaming) {
    if (!item.assignedSlot) {
      slotNum++;
      item.assignedSlot = `slot_${String(slotNum).padStart(2, '0')}`;
    }
    const zone = computeSpatialZone(item.rect, targetWidthPx, targetHeightPx);
    item.node.slot = item.assignedSlot;
    item.node.slotMeta = {
      origCharCount: item.origCharCount,
      origLineCount: item.origLineCount,
      spatialZone: zone,
    };
    refTotalChars += Number(item.origCharCount || 0);
    const firstPara = item.node.paragraphs?.[0] || {};
    const firstRun = firstPara.runs?.[0] || {};
    reportEntries.push({
      slot: item.assignedSlot,
      nodeId: item.node.id,
      kind: item.node.type,
      rect: item.rect,
      spatialZone: zone,
      fontSizePt: item.primaryFontSize,
      origCharCount: item.origCharCount,
      origLineCount: item.origLineCount,
      origTextPreview: item.origTextPreview,
    });
    referenceSlots.push({
      slot: item.assignedSlot,
      nodeId: item.node.id,
      rect: item.rect,
      spatialZone: zone,
      fontSize: item.primaryFontSize,
      fontWeight: firstRun.bold || firstRun.fontWeight >= 600 ? 700 : 400,
      align: firstPara.align || 'left',
      origCharCount: item.origCharCount,
      origText: String(item.origText || item.origTextPreview || ''),
    });
  }
  for (const tr of tableReferenceSlots) {
    referenceSlots.push(tr);
    refTotalChars += Number(tr.origCharCount || 0);
  }

  // Only keep extractedMedia that is actually referenced by a static node in `nodes[]`
  const usedSrcs = new Set(nodes.filter((n) => n.type === 'image' && n.src).map((n) => n.src));
  const extractedMedia = [...extractedMediaByPart.values()].filter((m) => usedSrcs.has(m.relSrc));

  const inlineStyles = {};
  const firstHl = [...extractedHighlights][0];
  if (firstHl) inlineStyles.hl = { bold: true, highlight: firstHl };

  // ADR-077: If a full-bleed photo backdrop sits underneath a large translucent overlay shape/mask,
  // expose optional `slot: "bg_img"` (keeping default `src`) so M4 can replace client-specific underlying photos
  // while keeping the translucent dark/gradient overlay locked on top.
  const fullBleedPicIndices = [];
  for (let ni = 0; ni < nodes.length; ni++) {
    const n = nodes[ni];
    if (n?.type === 'image' && n.isBackdrop === true && n.src) fullBleedPicIndices.push(ni);
  }
  if (fullBleedPicIndices.length >= 1) {
    const baseIdx = fullBleedPicIndices[0];
    const hasTranslucentOverlayAbove = nodes.slice(baseIdx + 1).some((n) => {
      if (!n || !n.rect) return false;
      const ar = (n.rect.w * n.rect.h) / Math.max(1, canvasArea);
      if (ar < 0.40) return false;
      if (n.type === 'shape' && n.fill && typeof n.fill === 'object') {
        if (typeof n.fill.alpha === 'number' && n.fill.alpha > 0.04 && n.fill.alpha < 0.96) return true;
        if (Array.isArray(n.fill.stops) && n.fill.stops.some((st) => typeof st?.alpha === 'number' && st.alpha < 0.96)) return true;
      }
      return false;
    });
    if (hasTranslucentOverlayAbove && !nodes[baseIdx].slot) {
      nodes[baseIdx].slot = 'bg_img';
      nodes[baseIdx].optional = true;
      nodes[baseIdx].replaceableBackdrop = true;
    }
  }

  // ADR-080: Sibling-overlay WCAG >=3.0:1 contrast auto-flip after --recolor-accent
  // (covers floating textboxes sitting on top of separate recolored card shapes, not just inline shape text).
  if (colorCtx.recolorAccent) {
    const srgbLin = (v) => {
      const c = (v ?? 0) / 255;
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const hexLum = (hexStr) => {
      const rgb = parseHexColor(hexStr);
      if (!rgb) return null;
      return 0.2126 * srgbLin(rgb.r) + 0.7152 * srgbLin(rgb.g) + 0.0722 * srgbLin(rgb.b);
    };
    const extractFillHex = (f) => {
      if (typeof f === 'string' && /^#[0-9A-Fa-f]{6}$/.test(f)) return f;
      if (f && typeof f === 'object') {
        if (typeof f.alpha === 'number' && f.alpha < 0.7) return null;
        if (typeof f.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(f.color)) return f.color;
        if (Array.isArray(f.stops) && f.stops.length > 0 && typeof f.stops[0]?.color === 'string') return f.stops[0].color;
      }
      return null;
    };
    for (let ti = 0; ti < nodes.length; ti++) {
      const tn = nodes[ti];
      if (!tn?.rect || !Array.isArray(tn.paragraphs)) continue;
      const cx = tn.rect.x + tn.rect.w / 2;
      const cy = tn.rect.y + tn.rect.h / 2;
      let underHex = extractFillHex(tn.fill);
      let blockedByRaster = false;
      if (!underHex) {
        for (let si = ti - 1; si >= 0; si--) {
          const sn = nodes[si];
          if (!sn?.rect) continue;
          if (cx < sn.rect.x || cx > sn.rect.x + sn.rect.w || cy < sn.rect.y || cy > sn.rect.y + sn.rect.h) continue;
          if (sn.type === 'image') {
            blockedByRaster = true;
            break;
          }
          const shHex = extractFillHex(sn.fill);
          if (shHex) {
            underHex = shHex;
            break;
          }
        }
      }
      if (!underHex && !blockedByRaster && typeof background === 'string' && /^#[0-9A-Fa-f]{6}$/.test(background)) {
        underHex = background;
      }
      const bgLum = underHex ? hexLum(underHex) : null;
      if (bgLum === null) continue;
      const ratioWith = (fgHex) => {
        const fl = hexLum(fgHex);
        if (fl === null) return 21;
        return (Math.max(bgLum, fl) + 0.05) / (Math.min(bgLum, fl) + 0.05);
      };
      const bestFlip = ratioWith('#FFFFFF') >= ratioWith('#0F172A') ? '#FFFFFF' : '#0F172A';
      for (const para of tn.paragraphs) {
        for (const run of para?.runs || []) {
          if (run && typeof run.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(run.color)) {
            if (ratioWith(run.color) < 3.0) run.color = bestFlip;
          }
        }
      }
    }
  }

  const layout = {
    schemaVersion: '2.3',
    pageId,
    slideIndex: targetIdx,
    pageType,
    ...(selectedTemplateId ? { selectedTemplateId } : {}),
    ...(sourceSlideLayoutIndex ? { sourceSlideLayoutIndex } : {}),
    extractedFromPptx: true,
    _provenance: 'pptx_native',
    background,
    ...(Object.keys(inlineStyles).length > 0 ? { inlineStyles } : {}),
    nodes,
  };

  // ADR-062: Compute objective containerDna and detect static parallel repeating sibling groups
  let dnaRoundRectCount = 0;
  let dnaStrokedContainerCount = 0;
  let dnaShadowCount = 0;
  let dnaVectorShapes = 0;
  for (const n of nodes) {
    if (n.type !== 'shape' || !n.rect) continue;
    dnaVectorShapes++;
    if (n.rect.w < 40 || n.rect.h < 40 || (n.rect.w >= 1200 && n.rect.h >= 650)) continue;
    const pr = String(n.preset || n.shape || 'rect').toLowerCase();
    if (pr === 'roundrect' || (pr === 'rect' && Number(n.radius || 0) > 0)) dnaRoundRectCount++;
    if (n.stroke && n.stroke !== 'none' && n.stroke.color) dnaStrokedContainerCount++;
    if (n.shadow && n.shadow !== 'none') dnaShadowCount++;
  }
  const containerDna = {
    refTotalChars,
    totalVectorShapes: dnaVectorShapes,
    roundRectCount: dnaRoundRectCount,
    strokedContainerCount: dnaStrokedContainerCount,
    hasDropShadow: dnaShadowCount > 0,
    hasBoxedCards: dnaRoundRectCount >= 3 && dnaStrokedContainerCount >= 2,
  };
  const detectedRepeatGroups = detectRepeatingGroups(layout);

  const extractionConfidence = unsupportedGraphicFrames.length > 0
    ? 'low'
    : (warnings.length > 0 ? 'medium' : 'high');

  return {
    ok: true,
    slideIndex: targetIdx,
    totalSlides: sldIds.length,
    sourceCanvasPx: { w: r2(srcWidthPx), h: r2(srcHeightPx) },
    targetCanvasPx: { w: targetWidthPx, h: targetHeightPx },
    extractionConfidence,
    layout,
    extractedMedia,
    referenceSlots,
    report: {
      pageId,
      slideIndex: targetIdx,
      selectedTemplateId,
      extractionConfidence,
      nodeCount: nodes.length,
      textSlotCount: slottedTextMeta.length,
      imageSlotCount: imgSlotCounter,
      tableSlotCount: tableSlotCounter,
      extractedMediaCount: extractedMedia.length,
      containerDna,
      detectedRepeatGroups,
      backdrops: extractedBackdrops,
      unsupportedGraphicFrames,
      warnings,
      slots: reportEntries,
    },
  };
}

// ---------------------------------------------------------------------------
// ADR-062 (P0-4): Isomorphic Repeating-Group Detector & Lossless `lift-repeat`
// Enables safe ±1–2 parallel column/card scaling on 1:1 extracted static layouts
// without LLM coordinate guessing or hand-drawing bordered boxes.
// ---------------------------------------------------------------------------

function rectContainsCenter(outer, inner, pad = 8) {
  if (!outer || !inner) return false;
  const cx = inner.x + inner.w / 2;
  const cy = inner.y + inner.h / 2;
  return cx >= outer.x - pad && cx <= outer.x + outer.w + pad
    && cy >= outer.y - pad && cy <= outer.y + outer.h + pad
    && inner.w <= outer.w + pad * 2
    && inner.h <= outer.h + pad * 2;
}

/**
 * Detect 2..6 horizontally or vertically collinear sibling modules of matching dimensions
 * in a static 1:1 extracted `layout.json` (supports both framed containers and borderless columns).
 */
export function detectRepeatingGroups(layoutObj) {
  const nodes = Array.isArray(layoutObj?.nodes) ? layoutObj.nodes : [];
  if (nodes.length < 2) return [];

  const groups = [];
  const usedIds = new Set();

  const findCollinearChains = (candidates, kind) => {
    const sorted = [...candidates].sort((a, b) => (a.rect.y - b.rect.y) || (a.rect.x - b.rect.x));
    for (const axis of ['row', 'column']) {
      const visited = new Set();
      for (let i = 0; i < sorted.length; i++) {
        const seed = sorted[i];
        if (visited.has(seed.id) || usedIds.has(seed.id)) continue;
        const peers = sorted.filter((cand) => {
          if (visited.has(cand.id) || usedIds.has(cand.id)) return false;
          const wRatio = Math.abs(cand.rect.w - seed.rect.w) / Math.max(1, seed.rect.w);
          const hRatio = Math.abs(cand.rect.h - seed.rect.h) / Math.max(1, seed.rect.h);
          if (wRatio > 0.14 || hRatio > 0.16) return false;
          if (axis === 'row') {
            return Math.abs(cand.rect.y - seed.rect.y) <= 24;
          }
          return Math.abs(cand.rect.x - seed.rect.x) <= 24;
        });
        if (peers.length < 2 || peers.length > 6) continue;
        peers.sort((a, b) => (axis === 'row' ? a.rect.x - b.rect.x : a.rect.y - b.rect.y));

        // Ensure non-overlapping sibling spacing and consistent gaps
        const gaps = [];
        let validChain = true;
        for (let k = 1; k < peers.length; k++) {
          const prev = peers[k - 1].rect;
          const cur = peers[k].rect;
          const gap = axis === 'row' ? cur.x - (prev.x + prev.w) : cur.y - (prev.y + prev.h);
          if (gap < -6 || gap > 180) { validChain = false; break; }
          gaps.push(gap);
        }
        if (!validChain || gaps.length === 0) continue;
        const avgGap = gaps.reduce((s, g) => s + g, 0) / gaps.length;
        if (gaps.some((g) => Math.abs(g - avgGap) > Math.max(18, Math.abs(avgGap) * 0.4))) continue;

        // Collect all nodes contained inside each peer box (for container shapes)
        const itemSpecs = peers.map((peer) => {
          const members = kind === 'container'
            ? nodes.filter((n) =>
                n.id !== peer.id
                && !usedIds.has(n.id)
                && n.rect
                && n.isBackdrop !== true
                && rectContainsCenter(peer.rect, n.rect, 6),
              )
            : [];
          return {
            containerNodeId: peer.id,
            memberNodeIds: [peer.id, ...members.map((m) => m.id)],
            rect: peer.rect,
            variantFill: peer.fill,
            variantStroke: peer.stroke,
          };
        });

        // Verify members don't cross-collide across sibling items
        const flatMemberSet = new Set();
        let disjoint = true;
        for (const it of itemSpecs) {
          for (const mid of it.memberNodeIds) {
            if (flatMemberSet.has(mid)) { disjoint = false; break; }
            flatMemberSet.add(mid);
          }
          if (!disjoint) break;
        }
        if (!disjoint) continue;

        // Require at least one slotted node inside the items (so pure tiny decorative dots don't false-trigger)
        const hasAnySlot = itemSpecs.some((it) =>
          it.memberNodeIds.some((mid) => {
            const nd = nodes.find((x) => x.id === mid);
            return Boolean(nd?.slot);
          }),
        );
        if (!hasAnySlot) continue;

        const minX = Math.min(...peers.map((p) => p.rect.x));
        const minY = Math.min(...peers.map((p) => p.rect.y));
        const maxX = Math.max(...peers.map((p) => p.rect.x + p.rect.w));
        const maxY = Math.max(...peers.map((p) => p.rect.y + p.rect.h));

        for (const mid of flatMemberSet) {
          visited.add(mid);
          usedIds.add(mid);
        }
        groups.push({
          groupId: `rep_grp_${groups.length + 1}`,
          kind,
          layout: axis,
          count: peers.length,
          gapPx: Math.max(0, Math.round(avgGap)),
          envelopeRect: { x: r2(minX), y: r2(minY), w: r2(maxX - minX), h: r2(maxY - minY) },
          items: itemSpecs,
        });
      }
    }
  };

  // Pass 1: Container shape cards/panels (w>=120, h>=60, not full-canvas)
  const containerShapes = nodes.filter(
    (n) => n.type === 'shape' && n.rect && n.isBackdrop !== true && n.rect.w >= 120 && n.rect.h >= 60 && n.rect.w <= 640 && n.rect.h <= 560,
  );
  findCollinearChains(containerShapes, 'container');

  // Pass 2: Borderless text columns (w>=140, h>=36, slotted textbox)
  const borderlessCols = nodes.filter(
    (n) => n.type === 'textbox' && n.slot && !usedIds.has(n.id) && n.rect && n.rect.w >= 140 && n.rect.h >= 36 && n.rect.w <= 620,
  );
  findCollinearChains(borderlessCols, 'borderless_column');

  return groups;
}

/**
 * Losslessly lift one detected static repeating sibling group in `layoutObj` into a native
 * `type: "repeat"` node inheriting 100% of extracted styling (zero invented borders/shadows).
 * Enables safe `3 -> 4` or `4 -> 3` parallel scaling directly via `data.json` & `solveRepeatLayout()`.
 */
export function liftStaticGroupToRepeat(layoutObj, groupIndex = 0, { slotName = null } = {}) {
  const detected = detectRepeatingGroups(layoutObj);
  const grp = detected[groupIndex];
  if (!grp) {
    return { ok: false, reason: 'NO_REPEATING_GROUP_FOUND', detectedCount: detected.length, layout: layoutObj };
  }
  const origNodes = Array.isArray(layoutObj?.nodes) ? layoutObj.nodes : [];
  const byId = new Map(origNodes.map((n) => [n.id, n]));
  const removeSet = new Set();
  for (const it of grp.items) {
    for (const mid of it.memberNodeIds) removeSet.add(mid);
  }

  const firstItem = grp.items[0];
  const baseRect = firstItem.rect;
  const itemMembers = firstItem.memberNodeIds
    .map((id) => byId.get(id))
    .filter(Boolean);

  // Build relative itemTemplate inheriting exact fill/stroke/radius/typography (zero added chrome)
  let subTextIdx = 0;
  let subImgIdx = 0;
  const templateChildren = itemMembers.map((m, idx) => {
    const clone = JSON.parse(JSON.stringify(m));
    clone.id = `tpl_${idx + 1}`;
    clone.rect = {
      x: r2((m.rect?.x ?? 0) - baseRect.x),
      y: r2((m.rect?.y ?? 0) - baseRect.y),
      w: r2(m.rect?.w ?? baseRect.w),
      h: r2(m.rect?.h ?? baseRect.h),
    };
    if (clone.type === 'textbox' || (clone.type === 'shape' && clone.slot)) {
      subTextIdx++;
      clone.slot = subTextIdx === 1 ? 'heading' : (subTextIdx === 2 ? 'body' : `text_${subTextIdx}`);
    } else if (clone.type === 'image' && clone.slot) {
      subImgIdx++;
      clone.slot = subImgIdx === 1 ? 'image' : `image_${subImgIdx}`;
    }
    if (m.id === firstItem.containerNodeId && clone.type === 'shape') {
      // Allow variantCycle to apply per-item extracted fill variation without forcing borders (only when every item fill is a string token/hex)
      const distinctFills = new Set(grp.items.map((it) => JSON.stringify(it.variantFill ?? null)));
      const allStringFills = grp.items.every((it) => typeof it.variantFill === 'string' && it.variantFill.length > 0);
      if (distinctFills.size > 1 && allStringFills && typeof clone.fill === 'string') {
        clone.fill = 'variant:fill';
      }
    }
    return clone;
  });

  const variantCycle = grp.items.map((it) => ({
    ...(it.variantFill !== undefined ? { fill: it.variantFill } : {}),
    ...(it.variantStroke !== undefined ? { stroke: it.variantStroke } : {}),
  }));
  const hasVariantDiff = new Set(variantCycle.map((v) => JSON.stringify(v))).size > 1;

  const repeatSlotName = slotName || `repeat_group_${groupIndex + 1}`;
  const itemTemplate = templateChildren.length === 1
    ? templateChildren[0]
    : {
        id: 'tpl_root',
        type: 'group',
        rect: { x: 0, y: 0, w: r2(baseRect.w), h: r2(baseRect.h) },
        children: templateChildren,
      };
  const repeatNode = {
    id: `lifted_${grp.groupId}`,
    type: 'repeat',
    slot: repeatSlotName,
    layout: grp.layout,
    baseCount: grp.count,
    ...(grp.layout === 'row' ? { columns: grp.count } : {}),
    gap: grp.gapPx,
    rect: grp.envelopeRect,
    itemTemplate,
    ...(hasVariantDiff ? { variantCycle } : {}),
  };

  // Preserve exact z-order insertion position of the first removed member
  const firstIdx = origNodes.findIndex((n) => removeSet.has(n.id));
  const nextNodes = [];
  for (let i = 0; i < origNodes.length; i++) {
    if (i === firstIdx) nextNodes.push(repeatNode);
    if (!removeSet.has(origNodes[i].id)) nextNodes.push(origNodes[i]);
  }

  return {
    ok: true,
    layout: { ...layoutObj, nodes: nextNodes },
    liftedGroup: grp,
    repeatSlot: repeatSlotName,
    removedNodeIds: [...removeSet],
  };
}
