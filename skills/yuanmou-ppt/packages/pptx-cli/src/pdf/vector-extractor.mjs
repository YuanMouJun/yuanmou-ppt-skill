/**
 * Self-Built Pure-JS Vector PDF Graphics Extractor (`pdf-extract-layout`, v1.0.0).
 *
 * Replaces lossy LibreOffice `impress_pdf_import` with a direct lossless vector pipeline:
 *   1. `pdftocairo -svg -f <p> -l <p>` decodes the PDF content stream into clean SVG geometry.
 *   2. `@yuanmou/pptx-core` XML AST (`parseXml`) + `parseSvgPathToCommands` flattens all 2D
 *      affine transforms (`matrix`, `translate`, `scale`, `rotate`) directly onto the `1280×720`
 *      PPTX canvas, resolving `<defs>` linear gradients and embedded base64 raster `<image>` nodes.
 *   3. Classifies vector primitives into clean editable native Deck IR nodes:
 *      - Full-canvas fill -> `slide.background`
 *      - Axis-aligned 4-corner rect -> `type: "shape", preset: "rect"`
 *      - 4-edge rounded rect -> `type: "shape", preset: "roundRect", radius`
 *      - 2-point stroke line -> `type: "connector"`
 *      - Complex vector geometry (arrows, curves, trapezoids, icons) -> `type: "svgPath"`
 *      - Merges identical-bbox fill+stroke twin paths emitted by Cairo into one editable shape
 *      - Embedded raster images -> saved to `assets/` + `type: "image"` with exact coordinates
 *   4. Merges crisp real UTF-8 CJK/Latin text blocks from `pdftotext -bbox-layout` and matches
 *      each line's true fill hex from Cairo's glyph `<use>` color table.
 *
 * Zero LibreOffice `impress_pdf_import`, zero Python, zero npm dependencies, zero `node:sqlite`.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  compileSlideCapsule,
  detectRepeatingGroups,
  findAll,
  hslToRgb,
  liftStaticGroupToRepeat,
  linkCapsulesToPptx,
  parseHexColor,
  parseSvgPathToCommands,
  parseXml,
  resolveDeckToSceneGraph,
  rgbToHex6,
  rgbToHsl,
  sha256Hex,
} from '../../../pptx-core/index.mjs';
import { checkEnvironment } from '../render/pipeline.mjs';
import { loadSystemFontRegistry } from '../font/system-fonts.mjs';
import { decodePng, encodePng, hueShiftImageFilePreservingLightness, loadImageForInspect } from '../vision/compare.mjs';
import {
  buildRawNodeManifest,
  expandTextboxesBreathingRoom,
  findTightestHostContainer,
} from '../shared/skeleton-integrity.mjs';
import { parsePdfBboxLayoutXml, parsePdfToHtmlXml } from './poppler.mjs';

const TARGET_W = 1280;
const TARGET_H = 720;

function round2(n) {
  return Math.round(n * 100) / 100;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

// ---------------------------------------------------------------------------
// 2D Affine Matrix Math [a, b, c, d, e, f]
//   x' = a*x + c*y + e
//   y' = b*x + d*y + f
// ---------------------------------------------------------------------------

const IDENTITY_MAT = [1, 0, 0, 1, 0, 0];

function mulMat(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMat(m, x, y) {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

function matScaleAvg(m) {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  return (sx + sy) / 2 || 1;
}

export function parseSvgTransform(str) {
  if (!str || typeof str !== 'string') return IDENTITY_MAT;
  let mat = IDENTITY_MAT;
  const re = /(matrix|translate|scale|rotate)\s*\(([^)]+)\)/gi;
  let m;
  while ((m = re.exec(str)) !== null) {
    const fn = m[1].toLowerCase();
    const nums = m[2]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    let next = IDENTITY_MAT;
    if (fn === 'matrix' && nums.length >= 6) {
      next = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else if (fn === 'translate' && nums.length >= 1) {
      next = [1, 0, 0, 1, nums[0], nums[1] || 0];
    } else if (fn === 'scale' && nums.length >= 1) {
      next = [nums[0], 0, 0, nums.length >= 2 ? nums[1] : nums[0], 0, 0];
    } else if (fn === 'rotate' && nums.length >= 1) {
      const rad = (nums[0] * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      if (nums.length >= 3) {
        const cx = nums[1];
        const cy = nums[2];
        next = mulMat([1, 0, 0, 1, cx, cy], mulMat([c, s, -s, c, 0, 0], [1, 0, 0, 1, -cx, -cy]));
      } else {
        next = [c, s, -s, c, 0, 0];
      }
    }
    mat = mulMat(mat, next);
  }
  return mat;
}

// ---------------------------------------------------------------------------
// SVG Color & Style Parsing
// ---------------------------------------------------------------------------

function toHex2(v) {
  return clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0').toUpperCase();
}

export function parseSvgColor(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s || s === 'none' || s === 'transparent') return null;
  if (/^url\(#([^)]+)\)$/i.test(s)) {
    return { urlId: s.match(/^url\(#([^)]+)\)$/i)[1] };
  }
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toUpperCase();
  }
  const rgbPct = s.match(/^rgb\(\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/i);
  if (rgbPct) {
    const r = (Number(rgbPct[1]) / 100) * 255;
    const g = (Number(rgbPct[2]) / 100) * 255;
    const b = (Number(rgbPct[3]) / 100) * 255;
    return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
  }
  const rgbInt = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgbInt) {
    return `#${toHex2(Number(rgbInt[1]))}${toHex2(Number(rgbInt[2]))}${toHex2(Number(rgbInt[3]))}`;
  }
  const named = { black: '#000000', white: '#FFFFFF', red: '#FF0000', blue: '#0000FF', green: '#008000', gray: '#808080' };
  return named[s.toLowerCase()] || null;
}

function parseStyleMap(attrs = {}) {
  const out = {};
  if (attrs.style) {
    for (const part of String(attrs.style).split(';')) {
      const idx = part.indexOf(':');
      if (idx > 0) {
        out[part.slice(0, idx).trim().toLowerCase()] = part.slice(idx + 1).trim();
      }
    }
  }
  for (const k of ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'opacity']) {
    if (attrs[k] !== undefined) out[k] = String(attrs[k]).trim();
  }
  return out;
}

function mergeStyle(parent, ownAttrs) {
  return { ...parent, ...parseStyleMap(ownAttrs) };
}

function resolveFillSpec(rawFill, fillOpacity, gradients) {
  const parsed = parseSvgColor(rawFill);
  if (!parsed) return null;
  const op = fillOpacity !== undefined ? clamp(Number(fillOpacity), 0, 1) : 1;
  if (op <= 0.01) return null;
  if (typeof parsed === 'string') {
    if (op < 0.99) return { type: 'solid', color: parsed, alpha: round2(op) };
    return parsed;
  }
  if (parsed.urlId && gradients.has(parsed.urlId)) {
    return gradients.get(parsed.urlId);
  }
  return null;
}

function resolveStrokeSpec(style, mat) {
  const parsed = parseSvgColor(style.stroke);
  if (!parsed || typeof parsed !== 'string') return null;
  const op = style['stroke-opacity'] !== undefined ? clamp(Number(style['stroke-opacity']), 0, 1) : 1;
  if (op <= 0.01) return null;
  const rawW = Number(style['stroke-width'] ?? 1);
  if (!Number.isFinite(rawW) || rawW <= 0) return null;
  const width = Math.max(0.5, round2(rawW * matScaleAvg(mat)));
  const dashRaw = style['stroke-dasharray'];
  const dash = dashRaw && dashRaw !== 'none' ? 'dash' : undefined;
  return {
    color: parsed,
    width,
    ...(op < 0.99 ? { alpha: round2(op) } : {}),
    ...(dash ? { dash } : {}),
  };
}

// ---------------------------------------------------------------------------
// Path Transformation, Bounding Box & Geometric Classification
// ---------------------------------------------------------------------------

function transformCommands(cmds, mat) {
  const out = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const track = (p) => {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  };

  for (const c of cmds) {
    if (c.moveTo) {
      const p = applyMat(mat, c.moveTo.x, c.moveTo.y);
      track(p);
      out.push({ moveTo: p });
    } else if (c.lineTo) {
      const p = applyMat(mat, c.lineTo.x, c.lineTo.y);
      track(p);
      out.push({ lineTo: p });
    } else if (c.quadBezTo) {
      const p1 = applyMat(mat, c.quadBezTo.x1, c.quadBezTo.y1);
      const p = applyMat(mat, c.quadBezTo.x, c.quadBezTo.y);
      track(p1);
      track(p);
      out.push({ quadBezTo: { x1: p1.x, y1: p1.y, x: p.x, y: p.y } });
    } else if (c.cubicBezTo) {
      const p1 = applyMat(mat, c.cubicBezTo.x1, c.cubicBezTo.y1);
      const p2 = applyMat(mat, c.cubicBezTo.x2, c.cubicBezTo.y2);
      const p = applyMat(mat, c.cubicBezTo.x, c.cubicBezTo.y);
      track(p1);
      track(p2);
      track(p);
      out.push({ cubicBezTo: { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, x: p.x, y: p.y } });
    } else if (c.close) {
      out.push({ close: {} });
    }
  }

  if (!Number.isFinite(minX)) return null;
  return {
    commands: out,
    bbox: {
      x: round2(minX),
      y: round2(minY),
      w: round2(Math.max(0, maxX - minX)),
      h: round2(Math.max(0, maxY - minY)),
    },
  };
}

function serializeLocalCommandsToSvgD(cmds, ox, oy) {
  const parts = [];
  for (const c of cmds) {
    if (c.moveTo) parts.push(`M ${round2(c.moveTo.x - ox)} ${round2(c.moveTo.y - oy)}`);
    else if (c.lineTo) parts.push(`L ${round2(c.lineTo.x - ox)} ${round2(c.lineTo.y - oy)}`);
    else if (c.quadBezTo) {
      parts.push(
        `Q ${round2(c.quadBezTo.x1 - ox)} ${round2(c.quadBezTo.y1 - oy)} ${round2(c.quadBezTo.x - ox)} ${round2(c.quadBezTo.y - oy)}`,
      );
    } else if (c.cubicBezTo) {
      parts.push(
        `C ${round2(c.cubicBezTo.x1 - ox)} ${round2(c.cubicBezTo.y1 - oy)} ${round2(c.cubicBezTo.x2 - ox)} ${round2(c.cubicBezTo.y2 - oy)} ${round2(c.cubicBezTo.x - ox)} ${round2(c.cubicBezTo.y - oy)}`,
      );
    } else if (c.close) {
      parts.push('Z');
    }
  }
  return parts.join(' ');
}

function classifyVectorPrimitive(transformed, fill, stroke, nodeId) {
  const { commands, bbox } = transformed;
  const eps = 1.5;

  // Strip trailing redundant moveTo emitted by Cairo after Z (e.g. `... Z M x0 y0`)
  const trimmed = [...commands];
  while (trimmed.length > 1 && trimmed[trimmed.length - 1].moveTo) {
    trimmed.pop();
  }

  // 1. 2-point straight stroke-only line -> native `connector`
  if (!fill && stroke && trimmed.length === 2 && trimmed[0].moveTo && trimmed[1].lineTo) {
    const p1 = trimmed[0].moveTo;
    const p2 = trimmed[1].lineTo;
    if (Math.hypot(p2.x - p1.x, p2.y - p1.y) >= 2) {
      return {
        id: nodeId,
        type: 'connector',
        from: { x: round2(p1.x), y: round2(p1.y) },
        to: { x: round2(p2.x), y: round2(p2.y) },
        stroke,
      };
    }
  }

  if (bbox.w < 1.5 && bbox.h < 1.5) return null;

  // 2. Axis-aligned rectangle: M + 3 or 4 L + optional Z, all vertices on bbox corners
  const hasCurve = trimmed.some((c) => c.cubicBezTo || c.quadBezTo);
  const moveCount = trimmed.filter((c) => c.moveTo).length;
  if (!hasCurve && moveCount === 1) {
    const pts = [];
    for (const c of trimmed) {
      const pt = c.moveTo || c.lineTo;
      if (pt) {
        const prev = pts[pts.length - 1];
        if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > eps) pts.push(pt);
      }
    }
    if (pts.length >= 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) <= eps) {
      pts.pop();
    }
    if (pts.length === 4) {
      const onCorner = pts.every(
        (p) =>
          (Math.abs(p.x - bbox.x) <= eps || Math.abs(p.x - (bbox.x + bbox.w)) <= eps) &&
          (Math.abs(p.y - bbox.y) <= eps || Math.abs(p.y - (bbox.y + bbox.h)) <= eps),
      );
      if (onCorner) {
        return {
          id: nodeId,
          type: 'shape',
          preset: 'rect',
          rect: bbox,
          ...(fill ? { fill } : {}),
          ...(stroke ? { stroke } : {}),
        };
      }
    }
  }

  // 3. Rounded rectangle: 4 straight segments on outer bbox edges + cubic/quad corner arcs
  if (hasCurve && moveCount === 1 && bbox.w >= 8 && bbox.h >= 8) {
    const lineSegs = [];
    let cur = null;
    let startPt = null;
    for (const c of trimmed) {
      if (c.moveTo) {
        cur = c.moveTo;
        startPt = c.moveTo;
      } else if (c.lineTo && cur) {
        lineSegs.push({ a: cur, b: c.lineTo });
        cur = c.lineTo;
      } else if (c.cubicBezTo) {
        cur = { x: c.cubicBezTo.x, y: c.cubicBezTo.y };
      } else if (c.quadBezTo) {
        cur = { x: c.quadBezTo.x, y: c.quadBezTo.y };
      } else if (c.close && cur && startPt) {
        if (Math.hypot(startPt.x - cur.x, startPt.y - cur.y) > eps) {
          lineSegs.push({ a: cur, b: startPt });
        }
        cur = startPt;
      }
    }
    const horizEdges = lineSegs.filter((s) => Math.abs(s.a.y - s.b.y) <= eps && Math.abs(s.b.x - s.a.x) >= 2);
    const vertEdges = lineSegs.filter((s) => Math.abs(s.a.x - s.b.x) <= eps && Math.abs(s.b.y - s.a.y) >= 2);
    if (horizEdges.length === 2 && vertEdges.length === 2 && lineSegs.length === 4) {
      const onTopBot = horizEdges.every(
        (s) => Math.abs(s.a.y - bbox.y) <= eps || Math.abs(s.a.y - (bbox.y + bbox.h)) <= eps,
      );
      const onLeftRight = vertEdges.every(
        (s) => Math.abs(s.a.x - bbox.x) <= eps || Math.abs(s.a.x - (bbox.x + bbox.w)) <= eps,
      );
      if (onTopBot && onLeftRight) {
        const rx = Math.max(0, (bbox.w - Math.abs(horizEdges[0].b.x - horizEdges[0].a.x)) / 2);
        const ry = Math.max(0, (bbox.h - Math.abs(vertEdges[0].b.y - vertEdges[0].a.y)) / 2);
        if (Math.abs(rx - ry) <= Math.max(3, Math.max(rx, ry) * 0.25)) {
          const radius = round2(clamp((rx + ry) / 2, 1, Math.min(bbox.w, bbox.h) / 2));
          return {
            id: nodeId,
            type: 'shape',
            preset: 'roundRect',
            radius,
            rect: bbox,
            ...(fill ? { fill } : {}),
            ...(stroke ? { stroke } : {}),
          };
        }
      }
    }
  }

  // 4. General lossless editable custom vector path (`svgPath`)
  const safeW = Math.max(1, bbox.w);
  const safeH = Math.max(1, bbox.h);
  const localD = serializeLocalCommandsToSvgD(trimmed, bbox.x, bbox.y);
  if (!localD) return null;
  return {
    id: nodeId,
    type: 'svgPath',
    rect: { x: bbox.x, y: bbox.y, w: safeW, h: safeH },
    viewBox: [0, 0, safeW, safeH],
    d: localD,
    ...(fill ? { fill } : {}),
    ...(stroke ? { stroke } : {}),
  };
}

function sameBbox(a, b, tol = 2.0) {
  if (!a || !b) return false;
  return (
    Math.abs(a.x - b.x) <= tol &&
    Math.abs(a.y - b.y) <= tol &&
    Math.abs(a.w - b.w) <= tol &&
    Math.abs(a.h - b.h) <= tol
  );
}

// ---------------------------------------------------------------------------
// Core Pure-JS Cairo SVG -> Deck IR Converter
// ---------------------------------------------------------------------------

/**
 * Parse a `pdftocairo -svg` XML document (and optional `pdftotext -bbox-layout` page)
 * into a clean, native-editable `1280×720` Deck IR v2.3 slide object.
 *
 * @param {string} svgXml
 * @param {{
 *   slideIndex?: number,
 *   pageId?: string,
 *   textPage?: any,
 *   assetsOutDir?: string | null,
 *   assetRelPrefix?: string,
 * }} [opts]
 */
export function parseCairoSvgToSlideIr(svgXml, opts = {}) {
  const slideIndex = opts.slideIndex ?? 1;
  const pageId = opts.pageId || `p${String(slideIndex).padStart(2, '0')}`;
  const cleaned = String(svgXml || '').replace(/<!DOCTYPE[^>]*>/i, '');
  const rootDoc = parseXml(cleaned);
  const svgEl = rootDoc?.root?.name === 'svg' ? rootDoc.root : findAll(rootDoc, 'svg')[0];
  if (!svgEl) throw new Error('Invalid SVG document: missing <svg> root');

  let vbX = 0;
  let vbY = 0;
  let vbW = 960;
  let vbH = 540;
  if (svgEl.attrs?.viewBox) {
    const nums = String(svgEl.attrs.viewBox).trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums[2] > 0 && nums[3] > 0) {
      [vbX, vbY, vbW, vbH] = nums;
    }
  } else {
    const pw = parseFloat(svgEl.attrs?.width || '960');
    const ph = parseFloat(svgEl.attrs?.height || '540');
    if (Number.isFinite(pw) && pw > 0) vbW = pw;
    if (Number.isFinite(ph) && ph > 0) vbH = ph;
  }

  const sx = TARGET_W / vbW;
  const sy = TARGET_H / vbH;
  const rootMat = [sx, 0, 0, sy, -vbX * sx, -vbY * sy];

  // 1. Index `<defs>` linear/radial gradients (with stop-opacity), `<mask>`, `<clipPath>`, and embedded raster `<image>` definitions
  const gradients = new Map();
  const defImages = new Map();
  const defMasks = new Map();
  const defClips = new Map();
  const defsEls = findAll(svgEl, 'defs');

  const parseGradientStops = (gradEl) => findAll(gradEl, 'stop')
    .map((st) => {
      const stMap = parseStyleMap(st.attrs);
      const rawOff = String(st.attrs?.offset ?? '0').trim();
      const pos = rawOff.endsWith('%') ? parseFloat(rawOff) / 100 : parseFloat(rawOff);
      const color = parseSvgColor(st.attrs?.['stop-color'] || stMap['stop-color']);
      if (!color || typeof color !== 'string') return null;
      const rawOp = st.attrs?.['stop-opacity'] ?? stMap['stop-opacity'];
      const alpha = rawOp !== undefined ? clamp(parseFloat(rawOp), 0, 1) : 1;
      return {
        pos: round2(clamp(Number.isFinite(pos) ? pos : 0, 0, 1)),
        color,
        ...(Number.isFinite(alpha) && alpha < 0.999 ? { alpha: round2(alpha) } : {}),
      };
    })
    .filter(Boolean);

  for (const defs of defsEls) {
    for (const lg of findAll(defs, 'linearGradient')) {
      const id = lg.attrs?.id;
      if (!id) continue;
      const gMat = parseSvgTransform(lg.attrs?.gradientTransform);
      const x1 = Number(lg.attrs?.x1 ?? 0);
      const y1 = Number(lg.attrs?.y1 ?? 0);
      const x2 = Number(lg.attrs?.x2 ?? 1);
      const y2 = Number(lg.attrs?.y2 ?? 0);
      const p1 = applyMat(mulMat(rootMat, gMat), x1, y1);
      const p2 = applyMat(mulMat(rootMat, gMat), x2, y2);
      const angleRad = Math.atan2(p2.y - p1.y, p2.x - p1.x);
      const angle = ((Math.round((angleRad * 180) / Math.PI) % 360) + 360) % 360;
      const stops = parseGradientStops(lg);
      if (stops.length >= 2) {
        gradients.set(id, { type: 'linear', angle, stops });
      }
    }

    for (const rg of findAll(defs, 'radialGradient')) {
      const id = rg.attrs?.id;
      if (!id) continue;
      const stops = parseGradientStops(rg);
      if (stops.length >= 2) {
        gradients.set(id, { type: 'radial', stops });
      }
    }

    for (const imgEl of findAll(defs, 'image')) {
      const id = imgEl.attrs?.id;
      const href = imgEl.attrs?.['xlink:href'] || imgEl.attrs?.href || '';
      if (id && href.startsWith('data:image/')) {
        defImages.set(id, {
          width: Number(imgEl.attrs?.width || 1),
          height: Number(imgEl.attrs?.height || 1),
          href,
        });
      }
    }
  }

  // Second pass over `<defs>` to resolve `<mask>` (pointing to defImages or inline `<image>`) and `<clipPath>`
  for (const defs of defsEls) {
    for (const maskEl of findAll(defs, 'mask')) {
      const id = maskEl.attrs?.id;
      if (!id) continue;
      const inlineImg = findAll(maskEl, 'image')[0];
      const useEl = findAll(maskEl, 'use')[0];
      const maskTypeAttr = String(maskEl.attrs?.['mask-type'] || maskEl.attrs?.style || '').toLowerCase();
      const maskMode = maskTypeAttr.includes('alpha') ? 'alpha' : 'auto';
      if (inlineImg) {
        const href = inlineImg.attrs?.['xlink:href'] || inlineImg.attrs?.href || '';
        if (href.startsWith('data:image/')) {
          defMasks.set(id, {
            href,
            width: Number(inlineImg.attrs?.width || 1),
            height: Number(inlineImg.attrs?.height || 1),
            maskMode,
          });
        }
      } else if (useEl) {
        const href = String(useEl.attrs?.['xlink:href'] || useEl.attrs?.href || '');
        const refId = href.startsWith('#') ? href.slice(1) : href;
        if (defImages.has(refId)) {
          defMasks.set(id, { ...defImages.get(refId), maskMode });
        }
      }
    }

    for (const clipEl of findAll(defs, 'clipPath')) {
      const id = clipEl.attrs?.id;
      if (!id) continue;
      const pathEl = findAll(clipEl, 'path')[0];
      const rectEl = findAll(clipEl, 'rect')[0];
      let dStr = '';
      if (pathEl?.attrs?.d) dStr = String(pathEl.attrs.d);
      else if (rectEl) {
        const rx = Number(rectEl.attrs?.x || 0);
        const ry = Number(rectEl.attrs?.y || 0);
        const rw = Number(rectEl.attrs?.width || 0);
        const rh = Number(rectEl.attrs?.height || 0);
        if (rw > 0 && rh > 0) dStr = `M ${rx} ${ry} L ${rx + rw} ${ry} L ${rx + rw} ${ry + rh} L ${rx} ${ry + rh} Z`;
      }
      if (!dStr.trim()) continue;
      try {
        const cmds = parseSvgPathToCommands(dStr);
        const clipMat = clipEl.attrs?.transform ? mulMat(rootMat, parseSvgTransform(clipEl.attrs.transform)) : rootMat;
        const transformed = transformCommands(cmds, clipMat);
        if (transformed?.bbox && transformed.bbox.w > 2 && transformed.bbox.h > 2) {
          const classified = classifyVectorPrimitive(transformed, '#000000', null, `clip_${id}`);
          const radius = classified?.preset === 'roundRect' ? Number(classified.radius || 0) : 0;
          // ADR-076 (Bug E2): Detect hollow border frames & complex glyph outlines inside `<clipPath>`
          const subpaths = [];
          let curSub = [];
          let hasCurves = false;
          for (const c of transformed.commands || []) {
            if (c.moveTo) {
              if (curSub.length > 0) subpaths.push(curSub);
              curSub = [c];
            } else {
              if (c.quadBezTo || c.cubicBezTo) hasCurves = true;
              curSub.push(c);
            }
          }
          if (curSub.length > 0) subpaths.push(curSub);
          let isHollowFrame = false;
          let frameStrokeWidth = 1.5;
          if (subpaths.length >= 2) {
            const subEntries = subpaths.map((sp) => {
              let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
              const trackPt = (px, py) => {
                if (!Number.isFinite(px) || !Number.isFinite(py)) return;
                if (px < x0) x0 = px;
                if (px > x1) x1 = px;
                if (py < y0) y0 = py;
                if (py > y1) y1 = py;
              };
              for (const c of sp) {
                if (c.moveTo) trackPt(c.moveTo.x, c.moveTo.y);
                else if (c.lineTo) trackPt(c.lineTo.x, c.lineTo.y);
                else if (c.quadBezTo) {
                  trackPt(c.quadBezTo.x1, c.quadBezTo.y1);
                  trackPt(c.quadBezTo.x, c.quadBezTo.y);
                } else if (c.cubicBezTo) {
                  trackPt(c.cubicBezTo.x1, c.cubicBezTo.y1);
                  trackPt(c.cubicBezTo.x2, c.cubicBezTo.y2);
                  trackPt(c.cubicBezTo.x, c.cubicBezTo.y);
                }
              }
              return { cmdCount: sp.length, bbox: { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) } };
            }).filter((e) => Number.isFinite(e.bbox.x) && e.bbox.w > 4 && e.bbox.h > 4);
            subEntries.sort((a, b) => (b.bbox.w * b.bbox.h) - (a.bbox.w * a.bbox.h));
            if (subEntries.length === 2 && subEntries[0].cmdCount <= 20 && subEntries[1].cmdCount <= 20) {
              const outer = subEntries[0].bbox;
              const inner = subEntries[1].bbox;
              const dl = inner.x - outer.x;
              const dt = inner.y - outer.y;
              const dr = (outer.x + outer.w) - (inner.x + inner.w);
              const db = (outer.y + outer.h) - (inner.y + inner.h);
              const maxInset = Math.max(dl, dt, dr, db);
              const minInset = Math.min(dl, dt, dr, db);
              if (minInset >= 0.4 && maxInset <= 24 && outer.w >= 60 && outer.h >= 60 && Math.max(outer.w, outer.h) >= 120) {
                isHollowFrame = true;
                frameStrokeWidth = round2((dl + dt + dr + db) / 4);
              }
            }
          }
          const isSimpleRect = classified?.type === 'shape' && (classified.preset === 'rect' || classified.preset === 'roundRect');
          const isComplexOutline = !isHollowFrame && !isSimpleRect && (hasCurves || (transformed.commands?.length || 0) >= 8);
          defClips.set(id, { bbox: transformed.bbox, radius, isHollowFrame, frameStrokeWidth, isComplexOutline });
        }
      } catch {
        // Ignore unparseable clip path
      }
    }
  }

  // 2. Walk render tree outside `<defs>`
  let background = '#FFFFFF';
  const vectorNodes = [];
  const imageNodes = [];
  const glyphColorSamples = [];
  const extractedAssets = [];
  let vecSeq = 0;
  let imgSeq = 0;
  let drawSeq = 0;
  let softMasksComposited = 0;

  const extractUrlRefId = (val) => {
    const m = String(val || '').match(/url\(\s*#([^)\s'"]+)\s*\)/i);
    return m ? m[1] : null;
  };

  const applyClipToBox = (box, clipInfo) => {
    if (!clipInfo?.bbox) return { box, radius: 0 };
    const cb = clipInfo.bbox;
    const x1 = Math.max(box.x, cb.x);
    const y1 = Math.max(box.y, cb.y);
    const x2 = Math.min(box.x + box.w, cb.x + cb.w);
    const y2 = Math.min(box.y + box.h, cb.y + cb.h);
    if (x2 - x1 < 4 || y2 - y1 < 4) return { box, radius: 0 };
    return {
      box: { x: round2(x1), y: round2(y1), w: round2(x2 - x1), h: round2(y2 - y1) },
      radius: clipInfo.radius || 0,
    };
  };

  const saveEmbeddedImage = (href, rawBox, { maskId = null, clipInfo = null } = {}) => {
    const m = String(href || '').match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
    if (!m) return null;
    const { box, radius } = applyClipToBox(rawBox, clipInfo);
    let ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
    let bytes = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
    if (bytes.byteLength < 32 || box.w < 4 || box.h < 4) return null;

    // ADR-062 (P0-2): Pure-Node SoftMask compositing (0 Swift, 0 Python, 0 npm deps)
    let hasSoftMask = false;
    if (maskId && defMasks.has(maskId)) {
      const maskSpec = defMasks.get(maskId);
      const composited = compositeSoftMaskPngBytes(href, maskSpec.href, {
        maskMode: maskSpec.maskMode || 'auto',
        tmpDir: opts.assetsOutDir ? path.join(opts.assetsOutDir, '_mask_tmp') : null,
      });
      if (composited) {
        bytes = Buffer.from(composited.buffer, composited.byteOffset, composited.byteLength);
        ext = 'png';
        hasSoftMask = true;
        softMasksComposited++;
      }
    }

    imgSeq++;
    const fileName = `${pageId}_img_${String(imgSeq).padStart(2, '0')}.${ext}`;
    let srcVal = fileName;
    if (opts.assetsOutDir) {
      mkdirSync(opts.assetsOutDir, { recursive: true });
      const absFile = path.join(opts.assetsOutDir, fileName);
      writeFileSync(absFile, bytes);
      srcVal = opts.assetRelPrefix ? path.posix.join(opts.assetRelPrefix, fileName) : absFile;
      extractedAssets.push({ fileName, absPath: absFile, relSrc: srcVal, rect: box, bytes: bytes.byteLength, hasSoftMask });
    }
    return {
      id: `${pageId}_img_${imgSeq}`,
      type: 'image',
      rect: box,
      src: srcVal,
      fit: 'cover',
      ...(radius > 0 ? { radius: round2(radius) } : {}),
      ...(hasSoftMask ? { hasSoftMask: true } : {}),
    };
  };

  const walk = (el, mat, inheritedStyle, activeMaskId = null, activeClip = null) => {
    if (!el || el.type !== 'element') return;
    const tag = el.name;
    if (tag === 'defs' || tag === 'clipPath' || tag === 'mask' || tag === 'metadata' || tag === 'title') return;

    const localMat = el.attrs?.transform ? mulMat(mat, parseSvgTransform(el.attrs.transform)) : mat;
    const style = mergeStyle(inheritedStyle, el.attrs);
    const localMaskId = extractUrlRefId(el.attrs?.mask || style.mask) || activeMaskId;
    const localClipId = extractUrlRefId(el.attrs?.['clip-path'] || style['clip-path']);
    const localClip = (localClipId && defClips.has(localClipId)) ? defClips.get(localClipId) : activeClip;

    if (tag === 'use') {
      const href = String(el.attrs?.['xlink:href'] || el.attrs?.href || '');
      const refId = href.startsWith('#') ? href.slice(1) : href;
      if (refId.startsWith('glyph-')) {
        const gx = Number(el.attrs?.x || 0);
        const gy = Number(el.attrs?.y || 0);
        const pt = applyMat(localMat, gx, gy);
        const col = parseSvgColor(style.fill);
        if (col && typeof col === 'string') {
          glyphColorSamples.push({ x: pt.x, y: pt.y, color: col });
        }
        return;
      }
      if (defImages.has(refId)) {
        const defImg = defImages.get(refId);
        const x0 = Number(el.attrs?.x || 0);
        const y0 = Number(el.attrs?.y || 0);
        const corners = [
          applyMat(localMat, x0, y0),
          applyMat(localMat, x0 + defImg.width, y0),
          applyMat(localMat, x0 + defImg.width, y0 + defImg.height),
          applyMat(localMat, x0, y0 + defImg.height),
        ];
        const minX = Math.min(...corners.map((c) => c.x));
        const minY = Math.min(...corners.map((c) => c.y));
        const maxX = Math.max(...corners.map((c) => c.x));
        const maxY = Math.max(...corners.map((c) => c.y));
        const imgNode = saveEmbeddedImage(defImg.href, {
          x: round2(minX),
          y: round2(minY),
          w: round2(maxX - minX),
          h: round2(maxY - minY),
        }, { maskId: localMaskId, clipInfo: localClip });
        if (imgNode) {
          imgNode._drawOrder = ++drawSeq;
          imageNodes.push(imgNode);
        }
        return;
      }
    }

    if (tag === 'image') {
      const href = el.attrs?.['xlink:href'] || el.attrs?.href || '';
      const x0 = Number(el.attrs?.x || 0);
      const y0 = Number(el.attrs?.y || 0);
      const iw = Number(el.attrs?.width || 0);
      const ih = Number(el.attrs?.height || 0);
      if (href.startsWith('data:image/') && iw > 0 && ih > 0) {
        const corners = [
          applyMat(localMat, x0, y0),
          applyMat(localMat, x0 + iw, y0),
          applyMat(localMat, x0 + iw, y0 + ih),
          applyMat(localMat, x0, y0 + ih),
        ];
        const minX = Math.min(...corners.map((c) => c.x));
        const minY = Math.min(...corners.map((c) => c.y));
        const maxX = Math.max(...corners.map((c) => c.x));
        const maxY = Math.max(...corners.map((c) => c.y));
        const imgNode = saveEmbeddedImage(href, {
          x: round2(minX),
          y: round2(minY),
          w: round2(maxX - minX),
          h: round2(maxY - minY),
        }, { maskId: localMaskId, clipInfo: localClip });
        if (imgNode) {
          imgNode._drawOrder = ++drawSeq;
          imageNodes.push(imgNode);
        }
      }
      return;
    }

    if (tag === 'path' || tag === 'rect' || tag === 'line') {
      let dStr = '';
      if (tag === 'path') {
        dStr = String(el.attrs?.d || '');
      } else if (tag === 'rect') {
        const rx = Number(el.attrs?.x || 0);
        const ry = Number(el.attrs?.y || 0);
        const rw = Number(el.attrs?.width || 0);
        const rh = Number(el.attrs?.height || 0);
        if (rw > 0 && rh > 0) dStr = `M ${rx} ${ry} L ${rx + rw} ${ry} L ${rx + rw} ${ry + rh} L ${rx} ${ry + rh} Z`;
      } else if (tag === 'line') {
        dStr = `M ${Number(el.attrs?.x1 || 0)} ${Number(el.attrs?.y1 || 0)} L ${Number(el.attrs?.x2 || 0)} ${Number(el.attrs?.y2 || 0)}`;
      }

      if (dStr.trim()) {
        const fill = resolveFillSpec(style.fill, style['fill-opacity'], gradients);
        const stroke = resolveStrokeSpec(style, localMat);
        if (fill || stroke) {
          try {
            const cmds = parseSvgPathToCommands(dStr);
            const transformed = transformCommands(cmds, localMat);
            if (transformed) {
              const { bbox } = transformed;
              // Detect full-canvas background fill
              if (
                vectorNodes.length === 0 &&
                !stroke &&
                typeof fill === 'string' &&
                bbox.x <= 4 &&
                bbox.y <= 4 &&
                bbox.w >= TARGET_W - 8 &&
                bbox.h >= TARGET_H - 8
              ) {
                background = fill;
                return;
              }

              vecSeq++;
              // ADR-076 (Bug E2): Respect active `<clipPath>` on `<path>`/`<rect>` (fixes Cairo hollow gradient frames & clipped outlined glyphs)
              const extractPrimaryFillHex = (f) => {
                if (typeof f === 'string') return f;
                if (f && typeof f === 'object') {
                  if (typeof f.color === 'string') return f.color;
                  if (Array.isArray(f.stops) && f.stops.length > 0) {
                    let best = f.stops[Math.floor(f.stops.length / 2)]?.color || f.stops[0]?.color;
                    let bestSat = -1;
                    for (const st of f.stops) {
                      const rgb = parseHexColor(st?.color);
                      if (!rgb) continue;
                      const sat = (Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b)) / 255;
                      if (sat > bestSat) { bestSat = sat; best = st.color; }
                    }
                    return best || '#4A7BC8';
                  }
                }
                return '#4A7BC8';
              };

              if (localClip?.isHollowFrame && fill && !stroke) {
                const frameNode = {
                  id: `${pageId}_vec_${vecSeq}`,
                  type: 'shape',
                  preset: localClip.radius > 0 ? 'roundRect' : 'rect',
                  ...(localClip.radius > 0 ? { radius: round2(localClip.radius) } : {}),
                  rect: { ...localClip.bbox },
                  fill: 'none',
                  stroke: {
                    color: extractPrimaryFillHex(fill),
                    width: round2(clamp(localClip.frameStrokeWidth || 1.5, 1, 5)),
                  },
                };
                frameNode._drawOrder = ++drawSeq;
                vectorNodes.push(frameNode);
                return;
              }

              let node = classifyVectorPrimitive(transformed, fill, stroke, `${pageId}_vec_${vecSeq}`);
              if (node && localClip?.bbox) {
                if (localClip.isComplexOutline && localClip.bbox.w <= 120 && localClip.bbox.h <= 120) {
                  const clipped = applyClipToBox(node.rect || bbox, localClip);
                  node.rect = clipped.box;
                  node._isClippedGlyph = true;
                } else if (
                  node.type === 'shape'
                  && node.rect
                  && (node.rect.w * node.rect.h) > (localClip.bbox.w * localClip.bbox.h) * 1.35
                ) {
                  const clipped = applyClipToBox(node.rect, localClip);
                  node.rect = clipped.box;
                  if (clipped.radius > 0 && node.preset === 'rect') {
                    node.preset = 'roundRect';
                    node.radius = round2(clipped.radius);
                  }
                }
              }
              if (node) {
                // Merge Cairo fill-only + stroke-only twin paths sharing identical geometry/bbox
                const prev = vectorNodes[vectorNodes.length - 1];
                if (
                  prev &&
                  prev.type === node.type &&
                  prev.preset === node.preset &&
                  prev.fill &&
                  !prev.stroke &&
                  !node.fill &&
                  node.stroke &&
                  sameBbox(prev.rect, node.rect, 2.5)
                ) {
                  prev.stroke = node.stroke;
                } else {
                  node._drawOrder = ++drawSeq;
                  vectorNodes.push(node);
                }
              }
            }
          } catch {
            // Skip malformed path gracefully
          }
        }
      }
      return;
    }

    for (const child of el.children || []) {
      walk(child, localMat, style, localMaskId, localClip);
    }
  };

  walk(svgEl, rootMat, {}, null, null);

  // 3. Merge real editable UTF-8 textboxes from `pdftohtml -xml` (preferred) or `pdftotext -bbox-layout`,
  //    with cross-line paragraph merging so wrapped sentences stay intact in one editable textbox (ADR-062 P0-2).
  const textNodes = buildMergedTextNodes({
    htmlPage: opts.htmlPage || null,
    textPage: opts.textPage || null,
    vbW,
    vbH,
    glyphColorSamples,
    pageId,
    containerShapes: vectorNodes,
  });

  // Preserve exact SVG paint Z-order between vectors and images (so foreground overlays/badges stay above photos)
  const orderedGraphics = [...vectorNodes, ...imageNodes]
    .sort((a, b) => (a._drawOrder || 0) - (b._drawOrder || 0))
    .map((n) => {
      const { _drawOrder: _d, ...clean } = n;
      return clean;
    });

  return {
    slideIr: {
      schemaVersion: '2.3',
      slideIndex,
      pageId,
      background,
      nodes: [...orderedGraphics, ...textNodes],
    },
    stats: {
      vectorShapes: vectorNodes.filter((n) => n.type === 'shape').length,
      connectors: vectorNodes.filter((n) => n.type === 'connector').length,
      svgPaths: vectorNodes.filter((n) => n.type === 'svgPath').length,
      images: imageNodes.length,
      softMasksComposited,
      textboxes: textNodes.length,
      glyphColorSamples: glyphColorSamples.length,
    },
    extractedAssets,
  };
}

// ---------------------------------------------------------------------------
// ADR-062 (P0-2): Pure-Node SoftMask Compositor, Styled Paragraph Merger,
// Overlapping Image/Shadow Deduplicator & Multi-Hue Semantic Recolor Mapper
// ---------------------------------------------------------------------------

function decodeDataUriToRgba(dataUri, tmpDir = null) {
  const m = String(dataUri || '').match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
  if (!m) return null;
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (ext === 'png') {
    try {
      return decodePng(buf);
    } catch {
      // Fall through to 16-bit PNG transcode if tmpDir available
    }
  }
  if (!tmpDir) return null;
  try {
    mkdirSync(tmpDir, { recursive: true });
    const tmpFile = path.join(tmpDir, `m_${process.pid}_${Math.random().toString(36).slice(2, 8)}.${ext}`);
    writeFileSync(tmpFile, buf);
    const loaded = loadImageForInspect(tmpFile, tmpDir);
    return loaded?.img || null;
  } catch {
    return null;
  }
}

/**
 * Pure-Node SoftMask compositor (0 Swift, 0 Python, 0 npm deps).
 * Multiplies an RGB image's alpha channel by a luminance or alpha mask image (with bilinear resize),
 * emitting a lossless RGBA PNG buffer.
 */
export function compositeSoftMaskPngBytes(rgbDataUri, maskDataUri, { maskMode = 'auto', tmpDir = null } = {}) {
  const rgb = decodeDataUriToRgba(rgbDataUri, tmpDir);
  const mask = decodeDataUriToRgba(maskDataUri, tmpDir);
  if (!rgb || !mask || rgb.width <= 0 || rgb.height <= 0 || mask.width <= 0 || mask.height <= 0) {
    return null;
  }

  let effectiveMode = maskMode;
  if (effectiveMode === 'auto') {
    let minA = 255;
    const step = Math.max(1, Math.floor((mask.width * mask.height) / 512));
    for (let i = 0; i < mask.width * mask.height; i += step) {
      const a = mask.rgba[i * 4 + 3];
      if (a < minA) minA = a;
    }
    effectiveMode = minA < 250 ? 'alpha' : 'luminance';
  }

  const out = new Uint8Array(rgb.rgba);
  const rw = rgb.width;
  const rh = rgb.height;
  const mw = mask.width;
  const mh = mask.height;

  const sampleMaskWeight = (mx, my) => {
    const x0 = clamp(Math.floor(mx), 0, mw - 1);
    const y0 = clamp(Math.floor(my), 0, mh - 1);
    const x1 = clamp(x0 + 1, 0, mw - 1);
    const y1 = clamp(y0 + 1, 0, mh - 1);
    const fx = mx - x0;
    const fy = my - y0;

    const valAt = (px, py) => {
      const idx = (py * mw + px) * 4;
      if (effectiveMode === 'alpha') return mask.rgba[idx + 3] / 255;
      const lum = (0.2126 * mask.rgba[idx] + 0.7152 * mask.rgba[idx + 1] + 0.0722 * mask.rgba[idx + 2]) / 255;
      return lum * (mask.rgba[idx + 3] / 255);
    };

    const v00 = valAt(x0, y0);
    const v10 = valAt(x1, y0);
    const v01 = valAt(x0, y1);
    const v11 = valAt(x1, y1);
    return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
  };

  for (let y = 0; y < rh; y++) {
    const my = mh === rh ? y : ((y + 0.5) * mh) / rh - 0.5;
    for (let x = 0; x < rw; x++) {
      const mx = mw === rw ? x : ((x + 0.5) * mw) / rw - 0.5;
      const wVal = clamp(sampleMaskWeight(mx, my), 0, 1);
      const idx = (y * rw + x) * 4;
      out[idx + 3] = Math.round(out[idx + 3] * wVal);
    }
  }

  return encodePng(rw, rh, out);
}

function collapseCjkSpaces(str) {
  return String(str || '')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .trim();
}

function isSentenceStartBullet(str) {
  return /^(?:[•·●▪■▸►▶➤◆◇★☆✓✔\-–—]|\d+[.、)）]|[（(]\d+[)）]|[①②③④⑤⑥⑦⑧⑨⑩])/.test(String(str || '').trim());
}

function spliceInteriorRunsIntoLine(ln, sp) {
  const totalTxt = ln.runs.map((r) => r.text).join('');
  if (!totalTxt) {
    ln.runs.push(...sp.runs.map((r) => ({ ...r })));
    ln.plainText = ln.runs.map((r) => r.text).join('');
    return;
  }
  const lnW = Math.max(1, ln.xMax - ln.xMin);
  const spCenterRatio = clamp(((sp.xMin + sp.xMax) / 2 - ln.xMin) / lnW, 0, 1);
  let targetIdx = Math.round(spCenterRatio * totalTxt.length);
  // Snap to explicit dug-out whitespace hole if present near targetIdx
  let bestSpaceStart = -1;
  let bestSpaceEnd = -1;
  let bestDist = Infinity;
  const wsRe = /\s+/g;
  let wm;
  while ((wm = wsRe.exec(totalTxt)) !== null) {
    const mid = wm.index + wm[0].length / 2;
    const d = Math.abs(mid - targetIdx);
    if (d <= Math.max(4, totalTxt.length * 0.35) && d < bestDist) {
      bestDist = d;
      bestSpaceStart = wm.index;
      bestSpaceEnd = wm.index + wm[0].length;
    }
  }
  const cutStart = bestSpaceStart >= 0 ? bestSpaceStart : targetIdx;
  const cutEnd = bestSpaceEnd >= 0 ? bestSpaceEnd : targetIdx;

  const nextRuns = [];
  let pos = 0;
  let inserted = false;
  for (const r of ln.runs) {
    const rLen = r.text.length;
    const rStart = pos;
    const rEnd = pos + rLen;
    pos = rEnd;
    if (!inserted && cutStart <= rEnd) {
      const leftLen = Math.max(0, cutStart - rStart);
      if (leftLen > 0) {
        nextRuns.push({ ...r, text: r.text.slice(0, leftLen) });
      }
      for (const sr of sp.runs) {
        nextRuns.push({ ...sr });
      }
      inserted = true;
      const rightStart = Math.max(leftLen, cutEnd - rStart);
      if (rightStart < rLen) {
        nextRuns.push({ ...r, text: r.text.slice(rightStart) });
      }
      continue;
    }
    if (inserted && rStart < cutEnd) {
      const skip = Math.min(rLen, cutEnd - rStart);
      if (skip < rLen) nextRuns.push({ ...r, text: r.text.slice(skip) });
      continue;
    }
    nextRuns.push({ ...r });
  }
  if (!inserted) {
    for (const sr of sp.runs) nextRuns.push({ ...sr });
  }
  ln.runs = nextRuns.filter((r) => r.text.length > 0);
  ln.xMin = Math.min(ln.xMin, sp.xMin);
  ln.yMin = Math.min(ln.yMin, sp.yMin);
  ln.xMax = Math.max(ln.xMax, sp.xMax);
  ln.yMax = Math.max(ln.yMax, sp.yMax);
  ln.maxH = Math.max(ln.maxH, sp.h);
  ln.fontSize = Math.max(ln.fontSize, sp.fontSize);
  ln.plainText = ln.runs.map((r) => r.text).join('');
}

/**
 * Merge styled horizontal text lines into coherent multi-line paragraph textboxes,
 * preventing WPS/PPT-exported PDFs from shattering one paragraph into 3–5 single-line boxes.
 */
export function mergeTextLinesToParagraphBlocks(lines, pageId = 'p01', containerShapes = []) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const withHost = lines.map((ln) => {
    if (ln.hostId !== undefined) return ln;
    const host = findTightestHostContainer(
      { x: ln.xMin, y: ln.yMin, w: Math.max(4, ln.xMax - ln.xMin), h: Math.max(8, ln.yMax - ln.yMin) },
      containerShapes,
    );
    return { ...ln, hostId: host?.id || null };
  });
  const sorted = [...withHost].sort((a, b) => (Math.abs(a.yMin - b.yMin) <= 3 ? a.xMin - b.xMin : a.yMin - b.yMin));

  /** @type {Array<{ xMin: number, yMin: number, xMax: number, yMax: number, lines: any[], avgFs: number, align: string, hostId: string | null }>} */
  const groups = [];

  for (const ln of sorted) {
    let bestGroup = null;
    let bestScore = Infinity;

    for (const g of groups) {
      // ADR-077: Never merge text across distinct background shapes / colored pill badges
      if ((g.hostId || null) !== (ln.hostId || null)) continue;

      const prev = g.lines[g.lines.length - 1];
      const prevH = Math.max(8, prev.yMax - prev.yMin);
      const curH = Math.max(8, ln.yMax - ln.yMin);
      const gapY = ln.yMin - prev.yMax;
      if (gapY < -4 || gapY > Math.max(Math.max(prevH, curH) * 0.95, 16)) continue;

      // Require compatible font size (don't fuse a 26pt section heading with a 12pt body line)
      const fsDiff = Math.abs(ln.fontSize - prev.fontSize);
      if (fsDiff > Math.max(3, prev.fontSize * 0.24)) continue;

      // Require horizontal overlap (prevent merging separate adjacent columns)
      const overlapX = Math.min(g.xMax, ln.xMax) - Math.max(g.xMin, ln.xMin);
      const minW = Math.max(1, Math.min(g.xMax - g.xMin, ln.xMax - ln.xMin));
      if (overlapX < minW * 0.25) continue;

      const leftDiff = Math.abs(ln.xMin - g.xMin);
      const prevCx = (g.xMin + g.xMax) / 2;
      const curCx = (ln.xMin + ln.xMax) / 2;
      const centerDiff = Math.abs(curCx - prevCx);
      const rightDiff = Math.abs(ln.xMax - g.xMax);
      const hasLeadColon = /^[^：:\n]{1,10}[：:]/.test(String(g.lines[0]?.plainText || '').trim());
      const hangingIndentOk = hasLeadColon && ln.xMin >= g.xMin - 4 && (ln.xMin - g.xMin) <= prev.fontSize * 7.5;

      // Allow small indent on wrapped lines (<= 22px), lead-colon hanging indent, or clear center/right alignment
      const aligned = leftDiff <= 22 || hangingIndentOk || centerDiff <= 18 || rightDiff <= 18;
      if (!aligned) continue;

      // ADR-071 (B6) + ADR-077: Do not fuse distinct text colors unless line 1 had an accent lead phrase and its tail run matches line 2
      const prevFirstColor = String(prev.color || prev.runs?.[0]?.color || '').toUpperCase();
      const prevTailColor = String(prev.runs?.[prev.runs.length - 1]?.color || prevFirstColor).toUpperCase();
      const curColor = String(ln.color || ln.runs?.[0]?.color || '').toUpperCase();
      if (curColor && prevFirstColor && curColor !== prevFirstColor && curColor !== prevTailColor) continue;
      if (gapY > Math.max(prevH, curH) * 0.65 && String(prev.plainText || '').trim().length <= 6 && g.lines.length === 1) {
        continue;
      }

      // Do not merge into a single-line heading if current line starts a brand new bullet item at large gap
      if (gapY > Math.max(prevH, curH) * 0.72 && isSentenceStartBullet(ln.plainText) && !isSentenceStartBullet(prev.plainText) && g.lines.length === 1) {
        continue;
      }

      const alignPenalty = hangingIndentOk ? Math.min(leftDiff, 16) : Math.min(leftDiff, centerDiff, rightDiff);
      const score = gapY + alignPenalty * 0.5;
      if (score < bestScore) {
        bestScore = score;
        bestGroup = g;
      }
    }

    if (bestGroup) {
      bestGroup.lines.push(ln);
      bestGroup.xMin = Math.min(bestGroup.xMin, ln.xMin);
      bestGroup.yMin = Math.min(bestGroup.yMin, ln.yMin);
      bestGroup.xMax = Math.max(bestGroup.xMax, ln.xMax);
      bestGroup.yMax = Math.max(bestGroup.yMax, ln.yMax);
    } else {
      groups.push({
        xMin: ln.xMin,
        yMin: ln.yMin,
        xMax: ln.xMax,
        yMax: ln.yMax,
        lines: [ln],
        avgFs: ln.fontSize,
        align: 'left',
        hostId: ln.hostId || null,
      });
    }
  }

  return groups.map((g, idx) => {
    // Infer alignment from multi-line geometry when >=2 lines exist
    let align = 'left';
    if (g.lines.length >= 2) {
      const leftSpread = Math.max(...g.lines.map((l) => l.xMin)) - Math.min(...g.lines.map((l) => l.xMin));
      const cxs = g.lines.map((l) => (l.xMin + l.xMax) / 2);
      const centerSpread = Math.max(...cxs) - Math.min(...cxs);
      const rightSpread = Math.max(...g.lines.map((l) => l.xMax)) - Math.min(...g.lines.map((l) => l.xMax));
      if (centerSpread + 6 < leftSpread && centerSpread <= 18) align = 'center';
      else if (rightSpread + 6 < leftSpread && rightSpread <= 18) align = 'right';
    } else {
      const cx = (g.xMin + g.xMax) / 2;
      if (Math.abs(cx - TARGET_W / 2) <= 24 && (g.xMax - g.xMin) >= 120) align = 'center';
    }

    // Join wrapped lines that belong to the same continuous sentence vs explicit bullet/newline breaks
    const hasGroupLeadColon = /^[^：:\n]{1,10}[：:]/.test(String(g.lines[0]?.plainText || '').trim());
    const paragraphs = [];
    for (let li = 0; li < g.lines.length; li++) {
      const ln = g.lines[li];
      const prevLn = li > 0 ? g.lines[li - 1] : null;
      const shouldJoinPrev = prevLn
        && !isSentenceStartBullet(ln.plainText)
        && !/[。！？!?.：:]$/.test(prevLn.plainText.trim())
        && ((prevLn.xMax - prevLn.xMin) >= (g.xMax - g.xMin) * 0.58 || hasGroupLeadColon)
        && Math.abs(ln.fontSize - prevLn.fontSize) <= 1.5;

      if (shouldJoinPrev && paragraphs.length > 0) {
        const lastPara = paragraphs[paragraphs.length - 1];
        const prevRun = lastPara.runs[lastPara.runs.length - 1];
        const firstNewRun = ln.runs[0];
        const needsSpace = prevRun && firstNewRun && /[A-Za-z0-9]$/.test(prevRun.text) && /^[A-Za-z0-9]/.test(firstNewRun.text);
        if (needsSpace) prevRun.text += ' ';
        for (const r of ln.runs) {
          const tail = lastPara.runs[lastPara.runs.length - 1];
          if (
            tail
            && tail.color === r.color
            && Boolean(tail.bold) === Boolean(r.bold)
            && Boolean(tail.italic) === Boolean(r.italic)
            && Math.abs((tail.fontSize || 12) - (r.fontSize || 12)) <= 0.5
          ) {
            tail.text += r.text;
          } else {
            lastPara.runs.push({ ...r });
          }
        }
      } else {
        paragraphs.push({
          align,
          runs: ln.runs.map((r) => ({ ...r })),
        });
      }
    }

    return {
      id: `${pageId}_txt_${idx + 1}`,
      type: 'textbox',
      rect: {
        x: round2(Math.max(0, g.xMin - 2)),
        y: round2(Math.max(0, g.yMin - 2)),
        w: round2(Math.max(24, (g.xMax - g.xMin) + 8)),
        h: round2(Math.max(16, (g.yMax - g.yMin) + 6)),
      },
      padding: [0, 2, 0, 2],
      paragraphs,
    };
  });
}

function buildMergedTextNodes({ htmlPage, textPage, vbW, vbH, glyphColorSamples, pageId, containerShapes = [] }) {
  // Preferred: `pdftohtml -xml` with exact fontSize, bold, italic, and inline span colors
  if (htmlPage && Array.isArray(htmlPage.spans) && htmlPage.spans.length > 0 && htmlPage.width > 0 && htmlPage.height > 0) {
    const hsx = TARGET_W / htmlPage.width;
    const hsy = TARGET_H / htmlPage.height;
    const ptScale = 540 / htmlPage.height;

    const scaledSpans = htmlPage.spans
      .map((sp) => {
        const xMin = sp.xMin * hsx;
        const yMin = sp.yMin * hsy;
        const xMax = sp.xMax * hsx;
        const yMax = sp.yMax * hsy;
        const fontSize = round2(clamp((sp.fontSizeRaw || 12) * ptScale, 7, 72));
        const runs = (sp.runs && sp.runs.length > 0 ? sp.runs : [{ text: sp.text, bold: sp.bold, italic: sp.italic, color: sp.color }])
          .map((r) => ({
            text: collapseCjkSpaces(r.text),
            fontSize,
            color: r.color || sp.color || '#0F172A',
            ...(r.bold ? { bold: true, fontWeight: 700 } : {}),
            ...(r.italic ? { italic: true } : {}),
          }))
          .filter((r) => r.text.length > 0);
        if (runs.length === 0) return null;
        const h = Math.max(6, yMax - yMin);
        const host = findTightestHostContainer({ x: xMin, y: yMin, w: Math.max(4, xMax - xMin), h }, containerShapes);
        return {
          xMin,
          yMin,
          xMax,
          yMax,
          midY: (yMin + yMax) / 2,
          h,
          fontSize,
          runs,
          hostId: host?.id || null,
        };
      })
      .filter(Boolean)
      .sort((a, b) => {
        if (Math.abs(a.midY - b.midY) >= 4) return a.midY - b.midY;
        // When an interior dug-out span sits inside a wider span on the same line, process the wide outer span first
        const aContainsB = a.xMin <= b.xMin + 2 && a.xMax >= b.xMax - 2 && (a.xMax - a.xMin) > (b.xMax - b.xMin) + 12;
        const bContainsA = b.xMin <= a.xMin + 2 && b.xMax >= a.xMax - 2 && (b.xMax - b.xMin) > (a.xMax - a.xMin) + 12;
        if (aContainsB) return -1;
        if (bContainsA) return 1;
        return a.xMin - b.xMin;
      });

    // Group horizontal spans sharing the same baseline & same host container into inline multi-run lines
    const hLines = [];
    for (const sp of scaledSpans) {
      let bestLine = null;
      let bestGap = Infinity;
      let isInteriorSplice = false;
      const spLeadTxt = String(sp.runs[0]?.text || '').trim();
      for (const ln of hLines) {
        if ((ln.hostId || null) !== (sp.hostId || null)) continue;
        const tolY = Math.max(ln.maxH, sp.h) * 0.52;
        if (Math.abs(sp.midY - ln.midY) > tolY) continue;
        // ADR-077: Interior dug-out span (e.g. "9" embedded inside "引领  号电动车消费新风尚")
        if (sp.xMin >= ln.xMin - 4 && sp.xMax <= ln.xMax + 6 && (ln.xMax - ln.xMin) > (sp.xMax - sp.xMin) + 8) {
          bestLine = ln;
          isInteriorSplice = true;
          break;
        }
        const gap = sp.xMin - ln.xMax;
        const hasEnumPunct = /[、，,：:+/｜|·•(（]$/.test(String(ln.plainText || '').trim()) || /^[、，,：:+/｜|·•)）]/.test(spLeadTxt);
        const maxInlineGap = hasEnumPunct
          ? Math.max(28, Math.max(ln.fontSize, sp.fontSize) * 2.4)
          : Math.max(22, Math.max(ln.fontSize, sp.fontSize) * 1.45);
        if (gap >= -8 && gap <= maxInlineGap && gap < bestGap) {
          bestGap = gap;
          bestLine = ln;
        }
      }
      if (bestLine && isInteriorSplice) {
        spliceInteriorRunsIntoLine(bestLine, sp);
      } else if (bestLine) {
        const prevRun = bestLine.runs[bestLine.runs.length - 1];
        const firstNew = sp.runs[0];
        if (bestGap > 4 && prevRun && firstNew && /[A-Za-z0-9]$/.test(prevRun.text) && /^[A-Za-z0-9]/.test(firstNew.text)) {
          prevRun.text += ' ';
        }
        for (const r of sp.runs) {
          const tail = bestLine.runs[bestLine.runs.length - 1];
          if (
            tail
            && tail.color === r.color
            && Boolean(tail.bold) === Boolean(r.bold)
            && Boolean(tail.italic) === Boolean(r.italic)
            && Math.abs(tail.fontSize - r.fontSize) <= 0.5
          ) {
            tail.text += r.text;
          } else {
            bestLine.runs.push({ ...r });
          }
        }
        bestLine.xMin = Math.min(bestLine.xMin, sp.xMin);
        bestLine.yMin = Math.min(bestLine.yMin, sp.yMin);
        bestLine.xMax = Math.max(bestLine.xMax, sp.xMax);
        bestLine.yMax = Math.max(bestLine.yMax, sp.yMax);
        bestLine.maxH = Math.max(bestLine.maxH, sp.h);
        bestLine.fontSize = Math.max(bestLine.fontSize, sp.fontSize);
        bestLine.plainText = bestLine.runs.map((r) => r.text).join('');
      } else {
        hLines.push({
          xMin: sp.xMin,
          yMin: sp.yMin,
          xMax: sp.xMax,
          yMax: sp.yMax,
          midY: sp.midY,
          maxH: sp.h,
          fontSize: sp.fontSize,
          hostId: sp.hostId || null,
          runs: sp.runs.map((r) => ({ ...r })),
          plainText: sp.runs.map((r) => r.text).join(''),
        });
      }
    }

    return mergeTextLinesToParagraphBlocks(hLines, pageId, containerShapes);
  }

  // Fallback: `pdftotext -bbox-layout` + Cairo glyph colors + cross-line paragraph merging
  if (!textPage || !Array.isArray(textPage.blocks)) return [];
  const tW = textPage.width > 0 ? textPage.width : vbW;
  const tH = textPage.height > 0 ? textPage.height : vbH;
  const tsx = TARGET_W / tW;
  const tsy = TARGET_H / tH;
  const flatLines = [];

  for (const blk of textPage.blocks) {
    for (const ln of blk.lines || []) {
      const cleanText = collapseCjkSpaces(ln.text);
      if (!cleanText) continue;
      const xMin = ln.xMin * tsx;
      const yMin = ln.yMin * tsy;
      const xMax = ln.xMax * tsx;
      const yMax = ln.yMax * tsy;
      const lineH = Math.max(8, yMax - yMin);
      const fontSize = round2(clamp(lineH * 0.72, 8, 56));
      let color = '#0F172A';
      const matched = (glyphColorSamples || []).filter(
        (g) => g.x >= xMin - 6 && g.x <= xMax + 6 && g.y >= yMin - 6 && g.y <= yMax + 10,
      );
      if (matched.length > 0) {
        const counts = new Map();
        for (const g of matched) counts.set(g.color, (counts.get(g.color) || 0) + 1);
        color = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      }
      flatLines.push({
        xMin,
        yMin,
        xMax,
        yMax,
        fontSize,
        plainText: cleanText,
        runs: [{ text: cleanText, fontSize, color }],
      });
    }
  }
  return mergeTextLinesToParagraphBlocks(flatLines, pageId, containerShapes);
}

/**
 * Deduplicate overlapping raster images (e.g., Cairo chart + drop-shadow twin pairs).
 * Keeps the later-drawn foreground image when overlap ratio >= 0.78.
 */
export function dedupeOverlappingImages(images, overlapThreshold = 0.78) {
  if (!Array.isArray(images) || images.length <= 1) return images || [];
  const dropped = new Set();
  for (let i = 0; i < images.length; i++) {
    if (dropped.has(i)) continue;
    const a = images[i]?.rect;
    if (!a) continue;
    const areaA = Math.max(1, a.w * a.h);
    for (let j = i + 1; j < images.length; j++) {
      if (dropped.has(j)) continue;
      const b = images[j]?.rect;
      if (!b) continue;
      const areaB = Math.max(1, b.w * b.h);
      const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
      const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
      const inter = ix * iy;
      const ratio = inter / Math.min(areaA, areaB);
      if (ratio >= overlapThreshold) {
        // Later-drawn image (j) sits on top of shadow/underlay (i); keep foreground unless i is dramatically sharper/larger (>3x)
        if (areaA > areaB * 3) {
          dropped.add(j);
        } else {
          dropped.add(i);
          break;
        }
      }
    }
  }
  return images.filter((_, idx) => !dropped.has(idx));
}

function circularHueDist(h1, h2) {
  const d = Math.abs(h1 - h2) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * ADR-062 (P0-2): Multi-hue semantic clustering recolor mapper.
 * Maps distinct chromatic hue clusters on the source slide onto distinct brand-harmonious hues
 * (`palette.chartPalette[]` or synthesized multi-hue semantic spectrum avoiding `forbiddenColors`),
 * preventing 4-color diagrams/charts from collapsing into flat monochrome blue.
 */
export function buildMultiHueRecolorMapper(targetPalette, sourceHexSamples = []) {
  if (!targetPalette || typeof targetPalette !== 'object' || !targetPalette.accent1) {
    return (hex) => hex;
  }
  const forbiddenHues = [];
  for (const fh of targetPalette.forbiddenColors || []) {
    const rgb = parseHexColor(fh);
    if (rgb && computeRgbChroma(fh) >= 0.14) forbiddenHues.push(rgbToHsl(rgb.r, rgb.g, rgb.b).h);
  }
  const isForbiddenHue = (h) => forbiddenHues.some((fh) => circularHueDist(h, fh) < 28);

  const targetHues = [];
  const tryPushHex = (hex, minDist = 22) => {
    if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return;
    if (computeRgbChroma(hex) < 0.12) return;
    const rgb = parseHexColor(hex);
    if (!rgb) return;
    const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
    if (targetHues.some((t) => circularHueDist(t.h, hsl.h) < minDist)) return;
    targetHues.push(hsl);
  };

  // Priority 1: Explicit deck.json `palette.chartPalette[]`
  if (Array.isArray(targetPalette.chartPalette)) {
    for (const c of targetPalette.chartPalette) tryPushHex(c, 18);
  }
  // Priority 2: Brand accents
  tryPushHex(targetPalette.accent1, 20);
  tryPushHex(targetPalette.accent2, 22);
  tryPushHex(targetPalette.accent3, 22);

  // Priority 3: If accents are monochromatic (<3 distinct hues), synthesize harmonious semantic offsets avoiding forbiddenColors
  const baseHsl = targetHues[0] || (() => {
    const rgb = parseHexColor(targetPalette.accent1);
    return rgb ? rgbToHsl(rgb.r, rgb.g, rgb.b) : { h: 220, s: 0.72, l: 0.35 };
  })();
  const candidateOffsets = [-38, 36, -72, 74, 148, -130, 180];
  for (const off of candidateOffsets) {
    if (targetHues.length >= 5) break;
    const candH = ((baseHsl.h + off) % 360 + 360) % 360;
    if (isForbiddenHue(candH)) continue;
    if (targetHues.some((t) => circularHueDist(t.h, candH) < 26)) continue;
    targetHues.push({ h: candH, s: clamp(baseHsl.s * 0.85, 0.32, 0.78), l: baseHsl.l });
  }
  if (targetHues.length === 0) targetHues.push(baseHsl);

  // Cluster source chromatic colors into hue buckets (±25°) sorted by frequency (strictly excluding neutral B/W/Gray)
  const clusters = [];
  for (const hex of sourceHexSamples || []) {
    if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) continue;
    if (computeRgbChroma(hex) < 0.20) continue;
    const rgb = parseHexColor(hex);
    if (!rgb) continue;
    const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
    if (hsl.l <= 0.10 || hsl.l >= 0.93 || hsl.s < 0.20) continue;
    const match = clusters.find((c) => circularHueDist(c.centerH, hsl.h) <= 25);
    if (match) match.count++;
    else clusters.push({ centerH: hsl.h, count: 1 });
  }
  clusters.sort((a, b) => b.count - a.count);

  return (hex) => {
    if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
    if (computeRgbChroma(hex) < 0.20) return hex;
    const srcRgb = parseHexColor(hex);
    if (!srcRgb) return hex;
    const sHsl = rgbToHsl(srcRgb.r, srcRgb.g, srcRgb.b);
    // ADR-082: Preserve neutral dark charcoal, light gray surfaces, and cool slate grays untouched
    if (sHsl.l <= 0.10 || sHsl.l >= 0.93 || sHsl.s < 0.20) return hex;
    let clusterIdx = clusters.findIndex((c) => circularHueDist(c.centerH, sHsl.h) <= 25);
    if (clusterIdx < 0) clusterIdx = 0;
    const dstHsl = targetHues[clusterIdx % targetHues.length];
    const remapped = hslToRgb(dstHsl.h, clamp(sHsl.s * 0.65 + dstHsl.s * 0.35, 0.14, 0.90), clamp(sHsl.l, 0.14, 0.90));
    return rgbToHex6(remapped.r, remapped.g, remapped.b);
  };
}

function tryExtractPdftohtmlPages(absPdf, firstP, lastP, env) {
  const byPage = new Map();
  if (!env?.tools?.pdftohtml) return byPage;
  try {
    const xmlOut = execFileSync(
      env.tools.pdftohtml,
      ['-xml', '-nodrm', '-i', '-stdout', '-f', String(firstP), '-l', String(lastP), absPdf],
      { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const parsed = parsePdfToHtmlXml(xmlOut);
    for (const pg of parsed) {
      byPage.set(pg.pageIndex, pg);
    }
  } catch {
    // Graceful fallback to `pdftotext -bbox-layout`
  }
  return byPage;
}

// ---------------------------------------------------------------------------
// End-to-End Vector PDF Extraction CLI Pipeline
// ---------------------------------------------------------------------------

function parsePageRangeSpec(spec, maxPages) {
  if (!spec || String(spec).trim().toLowerCase() === 'all') {
    return Array.from({ length: maxPages }, (_, i) => i + 1);
  }
  const set = new Set();
  for (const part of String(spec).split(',')) {
    const trimmed = part.trim();
    const rangeM = trimmed.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeM) {
      const a = Math.max(1, Number(rangeM[1]));
      const b = Math.min(maxPages, Number(rangeM[2]));
      for (let p = a; p <= b; p++) set.add(p);
    } else if (/^\d+$/.test(trimmed)) {
      const p = Number(trimmed);
      if (p >= 1 && p <= maxPages) set.add(p);
    }
  }
  return [...set].sort((a, b) => a - b);
}

function detectPdfPageCount(pdfPath, env) {
  if (env.tools.pdfinfo) {
    try {
      const out = execFileSync(env.tools.pdfinfo, [pdfPath], { encoding: 'utf8', timeout: 30_000 });
      const m = out.match(/^Pages:\s*(\d+)/mi);
      if (m) return Number(m[1]);
    } catch {
      // fall through
    }
  }
  if (env.tools.pdftotext) {
    try {
      const xhtml = execFileSync(env.tools.pdftotext, ['-bbox-layout', pdfPath, '-'], { encoding: 'utf8', timeout: 60_000 });
      const pages = parsePdfBboxLayoutXml(xhtml);
      if (pages.length > 0) return pages.length;
    } catch {
      // fall through
    }
  }
  return 1;
}

/**
 * Extract vector graphics, gradients, embedded raster images, and real CJK text from a PDF
 * into native editable `layout.json` files (and optional compiled `.pptx`) without LibreOffice.
 *
 * @param {{
 *   pdfPath: string,
 *   outDir: string,
 *   pages?: string,
 *   compilePptx?: boolean,
 * }} opts
 */
export async function extractVectorPdfToLayout({ pdfPath, outDir, pages, compilePptx = false }) {
  const absPdf = path.resolve(pdfPath);
  if (!existsSync(absPdf)) throw new Error(`PDF file not found: ${absPdf}`);
  const env = checkEnvironment();
  if (!env.tools.pdftocairo) {
    throw new Error('Poppler `pdftocairo` not found. Install poppler (e.g. `brew install poppler`).');
  }

  const absOutDir = path.resolve(outDir);
  const assetsDir = path.join(absOutDir, 'assets');
  const svgCacheDir = path.join(absOutDir, '_svg');
  mkdirSync(absOutDir, { recursive: true });
  mkdirSync(svgCacheDir, { recursive: true });

  const totalPages = detectPdfPageCount(absPdf, env);
  const targetPages = parsePageRangeSpec(pages, totalPages);
  if (targetPages.length === 0) {
    throw new Error(`No valid pages matched "${pages}" in PDF with ${totalPages} pages.`);
  }

  // Extract structured text layout once for all requested pages (`pdftohtml -xml` preferred + `pdftotext -bbox-layout` fallback)
  const firstP = targetPages[0];
  const lastP = targetPages[targetPages.length - 1];
  const htmlByPage = tryExtractPdftohtmlPages(absPdf, firstP, lastP, env);
  const textByPage = new Map();
  if (env.tools.pdftotext) {
    try {
      const xhtml = execFileSync(
        env.tools.pdftotext,
        ['-bbox-layout', '-f', String(firstP), '-l', String(lastP), absPdf, '-'],
        { encoding: 'utf8', timeout: 60_000 },
      );
      const parsedPages = parsePdfBboxLayoutXml(xhtml);
      for (let i = 0; i < parsedPages.length; i++) {
        textByPage.set(firstP + i, parsedPages[i]);
      }
    } catch {
      // Non-fatal: scanned/outlined PDF with no text stream
    }
  }

  const extractedPages = [];
  const allSlidesIr = [];
  const mediaAssets = new Map();
  const maskTmpDir = path.join(assetsDir, '_mask_tmp');

  try {
    for (let idx = 0; idx < targetPages.length; idx++) {
      const pNum = targetPages[idx];
      const pageId = `p${String(pNum).padStart(2, '0')}`;
      const svgOut = path.join(svgCacheDir, `${pageId}.svg`);
      execFileSync(env.tools.pdftocairo, ['-svg', '-f', String(pNum), '-l', String(pNum), absPdf, svgOut], {
        timeout: 60_000,
        stdio: 'pipe',
      });

      const svgXml = readFileSync(svgOut, 'utf8');
      const converted = parseCairoSvgToSlideIr(svgXml, {
        slideIndex: idx + 1,
        pageId,
        htmlPage: htmlByPage.get(pNum) || null,
        textPage: textByPage.get(pNum) || null,
        assetsOutDir: assetsDir,
        assetRelPrefix: 'assets',
      });

      const slideDir = path.join(absOutDir, pageId);
      mkdirSync(slideDir, { recursive: true });
      const layoutPath = path.join(slideDir, 'layout.json');
      writeFileSync(layoutPath, JSON.stringify(converted.slideIr, null, 2), 'utf8');

      for (const a of converted.extractedAssets) {
        const raw = readFileSync(a.absPath);
        mediaAssets.set(a.relSrc, {
          bytes: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
          ext: path.extname(a.fileName).slice(1).toLowerCase(),
        });
      }

      allSlidesIr.push(converted.slideIr);
      extractedPages.push({
        pdfPage: pNum,
        pageId,
        layoutPath,
        svgPath: svgOut,
        stats: converted.stats,
        assetsCount: converted.extractedAssets.length,
      });
    }
  } finally {
    if (existsSync(maskTmpDir)) {
      try { rmSync(maskTmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  let compiledPptxPath = null;
  if (compilePptx && allSlidesIr.length > 0) {
    const contract = {
      schemaVersion: '2.3',
      canvas: { widthPx: TARGET_W, heightPx: TARGET_H },
      fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
    };
    const fontRegistry = loadSystemFontRegistry(contract);
    const resolvedDeck = resolveDeckToSceneGraph({
      contract,
      slides: allSlidesIr.map((s) => ({ ...s, autoFix: false })),
      fontRegistry,
      mediaAssets,
    });
    const capsules = [];
    for (const rs of resolvedDeck.slides) {
      capsules.push(await compileSlideCapsule(rs, { mediaAssets, pageId: rs.pageId || `p${rs.slideIndex}` }));
    }
    const pptxBytes = await linkCapsulesToPptx(capsules, {
      widthPx: TARGET_W,
      heightPx: TARGET_H,
      fonts: contract.fonts,
    });
    compiledPptxPath = path.join(absOutDir, 'extracted.pptx');
    writeFileSync(compiledPptxPath, pptxBytes);
  }

  return {
    ok: true,
    extractor: 'pdftocairo-svg-pure-js-v1',
    pdfPath: absPdf,
    totalPdfPages: totalPages,
    extractedPageCount: extractedPages.length,
    outDir: absOutDir,
    pages: extractedPages,
    ...(compiledPptxPath ? { compiledPptxPath } : {}),
  };
}

// ---------------------------------------------------------------------------
// ADR-060: Stage 3A Skeleton Normalizer & Single-Page PDF Extractor
// ---------------------------------------------------------------------------

function computeRgbChroma(hex) {
  const rgb = parseHexColor(hex);
  if (!rgb) return 0;
  return (Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b)) / 255;
}

function remapHexToTargetAccent(hex, targetAccentHex) {
  if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
  if (!targetAccentHex || typeof targetAccentHex !== 'string') return hex;
  if (computeRgbChroma(hex) < 0.16) return hex; // preserve neutrals/grays/white/black
  const srcRgb = parseHexColor(hex);
  const dstRgb = parseHexColor(targetAccentHex);
  if (!srcRgb || !dstRgb) return hex;
  const sHsl = rgbToHsl(srcRgb.r, srcRgb.g, srcRgb.b);
  const dHsl = rgbToHsl(dstRgb.r, dstRgb.g, dstRgb.b);
  const remapped = hslToRgb(dHsl.h, clamp(sHsl.s * 0.65 + dHsl.s * 0.35, 0.12, 0.92), clamp(sHsl.l, 0.14, 0.90));
  return rgbToHex6(remapped.r, remapped.g, remapped.b);
}

function remapHexKeepLightnessLowChroma(hex, targetAccentHex, minChroma = 0.04) {
  if (typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return hex;
  if (!targetAccentHex || typeof targetAccentHex !== 'string') return hex;
  const c = computeRgbChroma(hex);
  if (c < minChroma) return hex;
  const srcRgb = parseHexColor(hex);
  const dstRgb = parseHexColor(targetAccentHex);
  if (!srcRgb || !dstRgb) return hex;
  const sHsl = rgbToHsl(srcRgb.r, srcRgb.g, srcRgb.b);
  const dHsl = rgbToHsl(dstRgb.r, dstRgb.g, dstRgb.b);
  const newS = clamp(sHsl.s * 0.7 + dHsl.s * 0.3, 0.06, 0.90);
  const remapped = hslToRgb(dHsl.h, newS, clamp(sHsl.l, 0.14, 0.96));
  return rgbToHex6(remapped.r, remapped.g, remapped.b);
}

/**
 * ADR-070: Coherent fill recoloring — for linear/radial gradients, if any stop changes hue,
 * propagate that target hue to all remaining non-neutral stops (chroma >= 0.04) while preserving
 * each stop's lightness so banners never render half-yellow / half-blue.
 */
export function remapFillSpecWithMapper(fill, mapHex, fallbackTargetHex = null) {
  if (!fill || typeof mapHex !== 'function') return fill;
  if (typeof fill === 'string') return mapHex(fill);
  if (typeof fill === 'object') {
    if (fill.type === 'solid' && typeof fill.color === 'string') {
      return { ...fill, color: mapHex(fill.color) };
    }
    if ((fill.type === 'linear' || fill.type === 'radial') && Array.isArray(fill.stops)) {
      const mappedStops = fill.stops.map((st) => {
        if (!st?.color) return st;
        const nextColor = mapHex(st.color);
        return { st, nextColor, changed: nextColor.toUpperCase() !== String(st.color).toUpperCase() };
      });
      const firstChanged = mappedStops.find((x) => x?.changed);
      const anyChanged = Boolean(firstChanged);
      const coherentTarget = firstChanged?.nextColor || fallbackTargetHex;
      return {
        ...fill,
        stops: mappedStops.map((entry) => {
          if (!entry?.st?.color) return entry?.st || entry;
          if (!entry.changed && anyChanged && coherentTarget && computeRgbChroma(entry.st.color) >= 0.04) {
            return { ...entry.st, color: remapHexKeepLightnessLowChroma(entry.st.color, coherentTarget, 0.04) };
          }
          return { ...entry.st, color: entry.nextColor };
        }),
      };
    }
  }
  return fill;
}

function collectChromaticHexSamples(vectorNodes, textItems, bg) {
  const samples = [];
  const pushFill = (fill) => {
    if (!fill) return;
    if (typeof fill === 'string') samples.push(fill);
    else if (fill.color) samples.push(fill.color);
    else if (Array.isArray(fill.stops)) {
      for (const st of fill.stops) if (st?.color) samples.push(st.color);
    }
  };
  if (typeof bg === 'string') samples.push(bg);
  for (const vn of vectorNodes || []) {
    pushFill(vn.fill);
    if (vn.stroke?.color) samples.push(vn.stroke.color);
  }
  for (const item of textItems || []) {
    for (const p of item.node?.paragraphs || []) {
      for (const r of p.runs || []) if (r?.color) samples.push(r.color);
    }
  }
  return samples;
}

export function detectOutlinedGlyphClusterIds(nodes) {
  const candidates = (nodes || []).filter((n) => {
    if (!n || !n.id || !n.rect || !(n.svgPath || n.type === 'svgPath' || n._isClippedGlyph === true)) return false;
    const { w, h } = n.rect;
    const maxDim = n._isClippedGlyph === true ? 120 : 72;
    if (h < 6 || h > maxDim || w < 3 || w > maxDim) return false;
    const aspect = w / Math.max(1, h);
    return aspect >= 0.15 && aspect <= 3.5;
  });
  const fillKey = (n) => {
    if (typeof n.fill === 'string') return n.fill.toLowerCase();
    if (n.fill && typeof n.fill.color === 'string') return n.fill.color.toLowerCase();
    if (n.fill && Array.isArray(n.fill.stops) && n.fill.stops.length > 0) return 'grad';
    return '';
  };
  const visited = new Uint8Array(candidates.length);
  const clustered = new Set();
  for (let i = 0; i < candidates.length; i++) {
    if (visited[i]) continue;
    const stack = [i];
    visited[i] = 1;
    const group = [];
    while (stack.length > 0) {
      const ci = stack.pop();
      const a = candidates[ci];
      group.push(a);
      const amid = a.rect.y + a.rect.h / 2;
      const af = fillKey(a);
      for (let j = 0; j < candidates.length; j++) {
        if (visited[j]) continue;
        const b = candidates[j];
        if (fillKey(b) !== af) continue;
        const maxH = Math.max(a.rect.h, b.rect.h);
        const bmid = b.rect.y + b.rect.h / 2;
        if (Math.abs(amid - bmid) > maxH * 0.45) continue;
        const hGap = Math.max(b.rect.x - (a.rect.x + a.rect.w), a.rect.x - (b.rect.x + b.rect.w));
        if (hGap <= maxH * 0.9) {
          visited[j] = 1;
          stack.push(j);
        }
      }
    }
    const allClippedGlyphs = group.length >= 2 && group.every((n) => n._isClippedGlyph === true);
    if (group.length >= 4 || allClippedGlyphs) {
      for (const n of group) clustered.add(n.id);
    }
  }
  return clustered;
}

export function isTrivialPageNumberOrMark(text, rect = null, wPx = TARGET_W, hPx = TARGET_H) {
  const s = String(text || '').trim();
  if (!s) return true;
  // ADR-073 + ADR-077: Strip third-party document-aggregator & WeChat/Planet promo watermarks during 3A skeleton extraction
  if (/(?:userid\s*[:：]\s*\d+|docid\s*[:：]\s*\d+|sgpjbg\.com|fxbaogao\.com|wk\.baidu\.com|doc88\.com|book118\.com|更多(?:方案|干货|报告|资料)[^。\n]{0,18}(?:关注|微信|公众号|星球)|关注(?:微信)?公众号\s*[:：]\s*\S+|微信公众号\s*[:：]\s*\S+|知识星球\s*[:：]\s*\S+)/i.test(s)) {
    return true;
  }
  if (/^(?:p\.?\s*)?\d{1,3}(?:\s*\/\s*\d{1,3})?$/i.test(s)) {
    // ADR-071 (B2): Only drop standalone 1-3 digit numbers when positioned in margin/corner chrome.
    // Preserves mid-canvas section/step badges like "01" / "02"!
    if (!rect) return true;
    const inCornerOrMargin =
      rect.y > hPx * 0.86
      || rect.y < hPx * 0.06
      || rect.x > wPx - 110
      || rect.x < 70;
    return inCornerOrMargin;
  }
  // Ignore pure punctuation/symbols/digits without semantic words
  const meaningful = s.replace(/[\s\d\p{P}\p{S}]+/gu, '');
  return meaningful.length === 0;
}

function computeSpatialZone(rect, wPx = TARGET_W, hPx = TARGET_H) {
  const cx = (rect.x + rect.w / 2) / Math.max(1, wPx);
  const cy = (rect.y + rect.h / 2) / Math.max(1, hPx);
  const v = cy < 0.25 ? 'top' : (cy > 0.78 ? 'bottom' : 'mid');
  const h = cx < 0.33 ? 'left' : (cx > 0.67 ? 'right' : 'center');
  return `${v}-${h}`;
}

/**
 * Convert raw `parseCairoSvgToSlideIr()` output into a clean Stage 3A Skeleton `layout.json`
 * (zero legacy business copy, semantic `slot` bindings, graded `isBackdrop` vs `placeholder: true`
 * photo slots, micro-fragment noise filter, optional Chroma `--recolor-accent`, and scanned/outlined
 * PDF circuit breaker).
 */
export function normalizePdfSlideIrToSkeleton(converted, {
  pageId = 'p01',
  pageType = 'content',
  selectedTemplateId = null,
  targetWidthPx = TARGET_W,
  targetHeightPx = TARGET_H,
  recolorAccent = false,
  targetPalette = null,
  relMediaPrefix = 'extracted_media',
} = {}) {
  const rawNodes = converted?.slideIr?.nodes || [];
  const rawAssetsBySrc = new Map();
  for (const a of converted?.extractedAssets || []) {
    if (a?.relSrc) rawAssetsBySrc.set(a.relSrc, a);
    if (a?.fileName) rawAssetsBySrc.set(a.fileName, a);
  }

  const canvasArea = targetWidthPx * targetHeightPx;
  const warnings = [];

  // 1. Partition nodes & filter micro-path noise (< 8x8px outlined punctuation fragments)
  const rawVectorNodes = [];
  const rawImageNodes = [];
  const rawTextNodes = [];
  let droppedMicroPaths = 0;

  for (const n of rawNodes) {
    if (!n || !n.rect) continue;
    if (n.type === 'textbox') {
      rawTextNodes.push(n);
    } else if (n.type === 'image') {
      rawImageNodes.push(n);
    } else {
      if (n.type === 'svgPath' && n.rect.w < 8 && n.rect.h < 8) {
        droppedMicroPaths++;
        continue;
      }
      rawVectorNodes.push(n);
    }
  }

  // 2. Guardrail A: Detect scanned / outlined / raster-only dead PDF pages
  const validTextItems = [];
  let totalNonWsChars = 0;
  for (const tn of rawTextNodes) {
    const joined = (tn.paragraphs || [])
      .flatMap((p) => (p.runs || []).map((r) => String(r.text || '')))
      .join(' ')
      .trim();
    if (isTrivialPageNumberOrMark(joined, tn.rect, targetWidthPx, targetHeightPx)) continue;
    const nonWsLen = joined.replace(/\s+/g, '').length;
    totalNonWsChars += nonWsLen;
    validTextItems.push({ node: tn, joined, nonWsLen });
  }

  // ADR-075 / ADR-076: Drop glyph-sized svgPaths & clipped gradient glyph boxes heavily overlapping live textboxes
  let droppedOverlappingGlyphPaths = 0;
  const filteredVectorNodes = rawVectorNodes.filter((vn) => {
    if ((vn.type !== 'svgPath' && vn._isClippedGlyph !== true) || !vn.rect) return true;
    const vr = vn.rect;
    if (vr.w > 64 || vr.h > 64) return true;
    const vArea = Math.max(1, vr.w * vr.h);
    const overlapsLiveText = validTextItems.some((ti) => {
      const tr = ti.node?.rect;
      if (!tr || vr.h > tr.h * 1.25) return false;
      const ix = Math.max(0, Math.min(vr.x + vr.w, tr.x + tr.w) - Math.max(vr.x, tr.x));
      const iy = Math.max(0, Math.min(vr.y + vr.h, tr.y + tr.h) - Math.max(vr.y, tr.y));
      return (ix * iy) / vArea >= 0.75;
    });
    if (overlapsLiveText) {
      droppedOverlappingGlyphPaths++;
      return false;
    }
    return true;
  });
  rawVectorNodes.length = 0;
  rawVectorNodes.push(...filteredVectorNodes);

  const bigSvgPaths = rawVectorNodes.filter((n) => n.type === 'svgPath' && Math.max(n.rect.w, n.rect.h) >= 16).length;
  const shapesAndBigPaths = rawVectorNodes.filter(
    (n) => n.type === 'shape' || n.type === 'connector' || (n.type === 'svgPath' && Math.max(n.rect.w, n.rect.h) >= 16),
  ).length;
  const fullBleedCandidates = rawImageNodes.filter((n) => ((n.rect.w * n.rect.h) / canvasArea) >= 0.75);

  const isDeadRasterOrOutlined = validTextItems.length === 0
    || (totalNonWsChars < 12 && shapesAndBigPaths < 2 && fullBleedCandidates.length >= 1)
    || bigSvgPaths > 400;

  if (isDeadRasterOrOutlined) {
    const topBackdrop = fullBleedCandidates[0] ? rawAssetsBySrc.get(fullBleedCandidates[0].src) : null;
    return {
      ok: false,
      reason: 'PDF_RASTER_OR_OUTLINED',
      subReason: bigSvgPaths > 400 ? 'OVERFRAGMENTED_VECTOR' : 'SCANNED_RASTER',
      stats: {
        validTextboxes: validTextItems.length,
        totalNonWsChars,
        shapesAndBigPaths,
        bigSvgPaths,
        fullBleedImages: fullBleedCandidates.length,
        droppedMicroPaths,
      },
      backdropCandidate: topBackdrop ? { fileName: topBackdrop.fileName, absPath: topBackdrop.absPath } : null,
      message: `PDF page "${pageId}" is raster/scanned or over-fragmented (validTextboxes=${validTextItems.length}, chars=${totalNonWsChars}, bigSvgPaths=${bigSvgPaths}); fall back to inspect-ref / clean-plate backdrop.`,
    };
  }

  // 3. Vector decor nodes + Multi-Hue semantic clustering `--recolor-accent` + containerDna measurement
  const effectivePalette = recolorAccent && targetPalette?.accent1 ? targetPalette : null;
  const sourceHexSamples = effectivePalette
    ? collectChromaticHexSamples(rawVectorNodes, validTextItems, converted?.slideIr?.background)
    : [];
  const mapAccentHex = effectivePalette
    ? buildMultiHueRecolorMapper(effectivePalette, sourceHexSamples)
    : (hex) => hex;
  const outNodes = [];
  const reportSlots = [];
  const referenceSlots = [];
  const extractedBackdrops = [];
  const mediaToPersist = []; // { sourceAbsPath, destFileName, relSrc }
  let nodeSeq = 0;

  const rawNodeOrder = new Map();
  (converted?.slideIr?.nodes || []).forEach((n, idx) => rawNodeOrder.set(n, idx));
  const orderedGraphicEntries = [];
  let dnaRoundRectCount = 0;
  let dnaStrokedContainerCount = 0;
  for (const vn of rawVectorNodes) {
    nodeSeq++;
    const isContainerShape = vn.type === 'shape' && vn.rect && vn.rect.w >= 40 && vn.rect.h >= 40 && !(vn.rect.w >= 1200 && vn.rect.h >= 650);
    if (isContainerShape) {
      const preset = String(vn.preset || vn.shape || 'rect').toLowerCase();
      if (preset === 'roundrect' || (preset === 'rect' && Number(vn.radius || 0) > 0)) dnaRoundRectCount++;
      if (vn.stroke && vn.stroke !== 'none' && vn.stroke.color) dnaStrokedContainerCount++;
    }
    const cloned = {
      ...vn,
      id: `vec_${String(nodeSeq).padStart(2, '0')}`,
      role: 'decor',
      ...(vn.fill !== undefined ? { fill: remapFillSpecWithMapper(vn.fill, mapAccentHex, effectivePalette?.accent1 || null) } : {}),
      ...(vn.stroke?.color ? { stroke: { ...vn.stroke, color: mapAccentHex(vn.stroke.color) } } : {}),
    };
    orderedGraphicEntries.push({ z: rawNodeOrder.get(vn) ?? nodeSeq, node: cloned });
  }

  // 4. Guardrail B: Image grading + overlapping shadow/image deduplication (ADR-062 P0-2 / ADR-076 Bug E1 & E3)
  const rawMidImages = [];
  const tinyImages = [];
  const droppedShadowRasterSlots = [];
  const fullBleedLayers = [];

  const rectIoU = (a, b) => {
    if (!a || !b) return 0;
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    const inter = ix * iy;
    if (inter <= 0) return 0;
    const u = a.w * a.h + b.w * b.h - inter;
    return u > 0 ? inter / u : 0;
  };

  // ADR-070 / ADR-076 (Bug E1): Pixel-verified SMask drop-shadow / glow / extreme banner filter.
  // NEVER drop wide data line charts (aspect 4.5-6.5) or thin colored lines on crisp white chart backgrounds!
  const isLikelyShadowOrGlowRaster = (im) => {
    const minDim = Math.min(im.rect.w, im.rect.h);
    const aspect = Math.max(im.rect.w / Math.max(1, im.rect.h), im.rect.h / Math.max(1, im.rect.w));
    if (aspect > 6.5 || (aspect > 4.5 && minDim < 56)) return { drop: true, reason: `banner-aspect:${aspect.toFixed(2)}` };
    const overlapsVector = rawVectorNodes.some(
      (vn) => vn.type === 'shape' && vn.rect && rectIoU(im.rect, vn.rect) >= 0.45,
    );
    const assetMeta = rawAssetsBySrc.get(im.src);
    if (!assetMeta?.absPath || !existsSync(assetMeta.absPath)) return { drop: false };
    const tmpInspect = path.join(path.dirname(assetMeta.absPath), `_shadow_chk_${process.pid}_${Math.random().toString(36).slice(2, 6)}`);
    try {
      const { img } = loadImageForInspect(assetMeta.absPath, tmpInspect);
      const { width, height, rgba } = img;
      const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 1600)));
      let sumL = 0, sumL2 = 0, sumChroma = 0, count = 0;
      let transparentCount = 0;
      let sharpEdgeCount = 0;
      let colorfulCount = 0;
      for (let y = 0; y < height; y += step) {
        for (let x = 0; x < width; x += step) {
          const i = (y * width + x) * 4;
          const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3];
          count++;
          if (a < 230) transparentCount++;
          const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
          const ch = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
          sumL += lum;
          sumL2 += lum * lum;
          sumChroma += ch;
          if (ch > 0.15) colorfulCount++;
          if (x + step < width) {
            const j = (y * width + (x + step)) * 4;
            const lumR = (0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]) / 255;
            if (Math.abs(lum - lumR) > 0.12) sharpEdgeCount++;
          }
          if (y + step < height) {
            const k = ((y + step) * width + x) * 4;
            const lumD = (0.299 * rgba[k] + 0.587 * rgba[k + 1] + 0.114 * rgba[k + 2]) / 255;
            if (Math.abs(lum - lumD) > 0.12) sharpEdgeCount++;
          }
        }
      }
      if (count === 0) return { drop: false };
      const meanL = sumL / count;
      const variance = Math.max(0, sumL2 / count - meanL * meanL);
      const stdL = Math.sqrt(variance);
      const meanChroma = sumChroma / count;
      const transparentRatio = transparentCount / count;
      const sharpEdgeRatio = sharpEdgeCount / Math.max(1, count * 2);
      const colorfulRatio = colorfulCount / count;
      // Low-variance monochrome or soft-alpha glow/shadow raster ONLY
      if (im.hasSoftMask && meanChroma < 0.08 && stdL < 0.16 && (overlapsVector || transparentRatio > 0.15)) {
        return { drop: true, reason: `smask-monochrome-shadow(std=${stdL.toFixed(2)},c=${meanChroma.toFixed(2)})` };
      }
      if (overlapsVector && meanChroma < 0.06 && stdL < 0.12 && (im.hasSoftMask || (stdL < 0.045 && sharpEdgeRatio < 0.008 && colorfulRatio < 0.005))) {
        return { drop: true, reason: `low-var-mono-overlap(std=${stdL.toFixed(2)},c=${meanChroma.toFixed(2)})` };
      }
    } catch {
      return { drop: false };
    } finally {
      if (existsSync(tmpInspect)) {
        try { rmSync(tmpInspect, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    }
    return { drop: false };
  };

  for (const im of rawImageNodes) {
    const areaRatio = (im.rect.w * im.rect.h) / canvasArea;
    const minDim = Math.min(im.rect.w, im.rect.h);
    const maxDim = Math.max(im.rect.w, im.rect.h);
    const aspect = Math.max(im.rect.w / Math.max(1, im.rect.h), im.rect.h / Math.max(1, im.rect.w));
    if (areaRatio >= 0.75) {
      fullBleedLayers.push(im);
    } else if (
      (areaRatio >= 0.04 && minDim >= 48 && aspect <= 6.5)
      || (areaRatio >= 0.015 && minDim >= 48 && maxDim >= 120 && aspect <= 6.5)
    ) {
      const shadowCheck = isLikelyShadowOrGlowRaster(im);
      if (shadowCheck.drop) {
        droppedShadowRasterSlots.push({ rect: im.rect, reason: shadowCheck.reason });
      } else {
        rawMidImages.push(im);
      }
    } else if (minDim >= 16 && im.rect.w >= 16 && im.rect.h >= 16) {
      tinyImages.push(im);
    }
  }

  // ADR-077: Detect real photographic raster images (products, people, scenery) vs flat/gradient graphics.
  // Real photos must NEVER be purple/blue hue-shifted, and when paired with a translucent overlay layer above them,
  // are split into replaceable `slot: "bg_img"` (bottom photo) + locked translucent overlay (`decor`) on top!
  const isPhotographicRgba = (img) => {
    if (!img?.rgba || img.width < 160 || img.height < 120) return false;
    const { width, height, rgba } = img;
    const cols = 18;
    const rows = 12;
    const buckets = new Set();
    let texturedCount = 0;
    let opaqueSamples = 0;
    for (let gy = 1; gy < rows - 1; gy++) {
      const y = Math.min(height - 3, Math.floor((gy * height) / rows));
      for (let gx = 1; gx < cols - 1; gx++) {
        const x = Math.min(width - 3, Math.floor((gx * width) / cols));
        const i = (y * width + x) * 4;
        if (rgba[i + 3] < 200) continue;
        opaqueSamples++;
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        buckets.add(((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5));
        const iR = (y * width + (x + 2)) * 4;
        const iD = ((y + 2) * width + x) * 4;
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        const lumR = (0.299 * rgba[iR] + 0.587 * rgba[iR + 1] + 0.114 * rgba[iR + 2]) / 255;
        const lumD = (0.299 * rgba[iD] + 0.587 * rgba[iD + 1] + 0.114 * rgba[iD + 2]) / 255;
        if (Math.abs(lum - lumR) + Math.abs(lum - lumD) > 0.065) texturedCount++;
      }
    }
    if (opaqueSamples < 40) return false;
    return buckets.size >= 16 && (texturedCount / opaqueSamples) >= 0.16;
  };

  const compositeDecodedRgbaLayers = (decodedLayers) => {
    let W = 0;
    let H = 0;
    for (const d of decodedLayers) {
      if (d.img.width * d.img.height > W * H) {
        W = d.img.width;
        H = d.img.height;
      }
    }
    W = Math.min(1920, Math.max(1, W));
    H = Math.min(1080, Math.max(1, H));
    const outRgba = new Uint8Array(W * H * 4);
    for (let li = 0; li < decodedLayers.length; li++) {
      const over = decodedLayers[li].img;
      const ow = over.width, oh = over.height, oRgba = over.rgba;
      for (let y = 0; y < H; y++) {
        const sy = oh === H ? y : Math.min(oh - 1, Math.floor((y * oh) / H));
        for (let x = 0; x < W; x++) {
          const sx = ow === W ? x : Math.min(ow - 1, Math.floor((x * ow) / W));
          const oi = (sy * ow + sx) * 4;
          const oa = oRgba[oi + 3] / 255;
          if (oa <= 0) continue;
          const di = (y * W + x) * 4;
          if (li === 0 && oa >= 0.999) {
            outRgba[di] = oRgba[oi];
            outRgba[di + 1] = oRgba[oi + 1];
            outRgba[di + 2] = oRgba[oi + 2];
            outRgba[di + 3] = oRgba[oi + 3];
          } else if (outRgba[di + 3] === 0) {
            outRgba[di] = oRgba[oi];
            outRgba[di + 1] = oRgba[oi + 1];
            outRgba[di + 2] = oRgba[oi + 2];
            outRgba[di + 3] = Math.round(oa * 255);
          } else if (oa >= 0.999) {
            outRgba[di] = oRgba[oi];
            outRgba[di + 1] = oRgba[oi + 1];
            outRgba[di + 2] = oRgba[oi + 2];
            outRgba[di + 3] = 255;
          } else {
            const dstA = outRgba[di + 3] / 255;
            const outA = oa + dstA * (1 - oa);
            if (outA > 0) {
              outRgba[di] = Math.round((oRgba[oi] * oa + outRgba[di] * dstA * (1 - oa)) / outA);
              outRgba[di + 1] = Math.round((oRgba[oi + 1] * oa + outRgba[di + 1] * dstA * (1 - oa)) / outA);
              outRgba[di + 2] = Math.round((oRgba[oi + 2] * oa + outRgba[di + 2] * dstA * (1 - oa)) / outA);
              outRgba[di + 3] = Math.min(255, Math.round(outA * 255));
            }
          }
        }
      }
    }
    return { W, H, outRgba };
  };

  // ADR-076 (Bug E3) + ADR-077: Preserve multi-layer full-bleed backdrops; split photographic base + translucent overlay!
  fullBleedLayers.sort((a, b) => (a._drawOrder ?? 0) - (b._drawOrder ?? 0));
  let keptBackdropNode = null;
  let compositedBackdropAbsPath = null;
  let splitOverlayAbsPath = null;
  let splitOverlayRect = null;
  let isPhotographicBackdrop = false;

  if (fullBleedLayers.length === 1) {
    keptBackdropNode = fullBleedLayers[0];
    const singleMeta = rawAssetsBySrc.get(keptBackdropNode.src);
    if (singleMeta?.absPath && existsSync(singleMeta.absPath)) {
      const tmpPhotoChk = path.join(path.dirname(singleMeta.absPath), `_ph_chk_${process.pid}_${Math.random().toString(36).slice(2, 6)}`);
      try {
        const loaded = loadImageForInspect(singleMeta.absPath, tmpPhotoChk);
        if (loaded?.img && isPhotographicRgba(loaded.img)) isPhotographicBackdrop = true;
      } catch { /* ignore */ } finally {
        if (existsSync(tmpPhotoChk)) {
          try { rmSync(tmpPhotoChk, { recursive: true, force: true }); } catch { /* ignore */ }
        }
      }
    }
  } else if (fullBleedLayers.length >= 2) {
    const opaqueLayers = fullBleedLayers.filter((im) => !im.hasSoftMask);
    const baseLayer = opaqueLayers.length > 0
      ? opaqueLayers.reduce((best, cur) => ((cur.rect.w * cur.rect.h) > (best.rect.w * best.rect.h) ? cur : best))
      : fullBleedLayers[0];
    keptBackdropNode = baseLayer;
    const baseMeta = rawAssetsBySrc.get(baseLayer.src);
    if (baseMeta?.absPath && existsSync(baseMeta.absPath)) {
      const tmpCompDir = path.join(path.dirname(baseMeta.absPath), `_comp_bg_${process.pid}_${Math.random().toString(36).slice(2, 6)}`);
      try {
        const decodedLayers = [];
        for (const layer of fullBleedLayers) {
          const meta = rawAssetsBySrc.get(layer.src);
          if (!meta?.absPath || !existsSync(meta.absPath)) continue;
          const loaded = loadImageForInspect(meta.absPath, tmpCompDir);
          if (loaded?.img?.rgba && loaded.img.width > 0 && loaded.img.height > 0) {
            decodedLayers.push({ layer, img: loaded.img });
          }
        }
        const baseDecoded = decodedLayers.find((d) => d.layer === baseLayer) || decodedLayers[0];
        const overDecoded = decodedLayers.filter((d) => d !== baseDecoded);
        if (baseDecoded && isPhotographicRgba(baseDecoded.img) && overDecoded.length >= 1) {
          // ADR-077: Photographic base + translucent mask -> keep photo separate (unshifted, replaceable `bg_img`) + separate top overlay PNG!
          isPhotographicBackdrop = true;
          const { W, H, outRgba } = compositeDecodedRgbaLayers(overDecoded);
          const ovPath = path.join(path.dirname(baseMeta.absPath), 'backdrop_overlay_01_raw.png');
          writeFileSync(ovPath, encodePng(W, H, outRgba));
          splitOverlayAbsPath = ovPath;
          splitOverlayRect = overDecoded[overDecoded.length - 1].layer.rect || baseLayer.rect;
        } else if (decodedLayers.length >= 2) {
          if (baseDecoded && isPhotographicRgba(baseDecoded.img)) isPhotographicBackdrop = true;
          const { W, H, outRgba } = compositeDecodedRgbaLayers(decodedLayers);
          const compPath = path.join(path.dirname(baseMeta.absPath), 'backdrop_01_composited.png');
          writeFileSync(compPath, encodePng(W, H, outRgba));
          compositedBackdropAbsPath = compPath;
        }
      } catch {
        // Fallback to opaque baseLayer automatically
      } finally {
        if (existsSync(tmpCompDir)) {
          try { rmSync(tmpCompDir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
      }
    }
  }

  if (droppedShadowRasterSlots.length > 0) {
    warnings.push(`DROPPED_SHADOW_RASTER_SLOTS: filtered ${droppedShadowRasterSlots.length} SMask/shadow/glow/banner raster(s) from placeholder photo slots (${droppedShadowRasterSlots.map((d) => d.reason).slice(0, 4).join(', ')})`);
  }

  const midImages = dedupeOverlappingImages(rawMidImages, 0.78);
  const overlappingImagesMerged = rawMidImages.length - midImages.length;
  if (overlappingImagesMerged > 0) {
    warnings.push(`MERGED_OVERLAPPING_SHADOW_IMAGES: collapsed ${rawMidImages.length} overlapping PDF raster layers into ${midImages.length} clean image slot(s)`);
  }

  let backdropOutNode = null;
  let splitOverlayOutNode = null;
  let backdropHueShifted = false;
  const hasLargeTranslucentVectorOverlay = orderedGraphicEntries.some((e) => {
    const vn = e?.node;
    if (!vn || vn.type !== 'shape' || !vn.rect || !vn.fill || typeof vn.fill !== 'object') return false;
    if ((vn.rect.w * vn.rect.h) / canvasArea < 0.40) return false;
    if (typeof vn.fill.alpha === 'number' && vn.fill.alpha > 0.04 && vn.fill.alpha < 0.96) return true;
    return Array.isArray(vn.fill.stops) && vn.fill.stops.some((st) => typeof st?.alpha === 'number' && st.alpha < 0.96);
  });
  if (keptBackdropNode) {
    const assetMeta = rawAssetsBySrc.get(keptBackdropNode.src);
    const effectiveBackdropSrc = compositedBackdropAbsPath && existsSync(compositedBackdropAbsPath)
      ? compositedBackdropAbsPath
      : assetMeta?.absPath;
    if (effectiveBackdropSrc && existsSync(effectiveBackdropSrc)) {
      nodeSeq++;
      const ext = compositedBackdropAbsPath ? '.png' : (path.extname(assetMeta.fileName) || '.png');
      let srcAbsToPersist = effectiveBackdropSrc;
      let destFileName = `backdrop_01${ext}`;
      // ADR-069 + ADR-077: Hue-shift abstract/gradient backdrops toward target VI accent1,
      // NEVER hue-shifting real photographic rasters (prevents purple/blue skin & product distortion)!
      if (effectivePalette?.accent1 && !isPhotographicBackdrop) {
        const shiftedPath = path.join(path.dirname(effectiveBackdropSrc), 'backdrop_01_hueshifted.png');
        const shiftRes = hueShiftImageFilePreservingLightness(effectiveBackdropSrc, shiftedPath, effectivePalette.accent1);
        if (shiftRes?.ok && existsSync(shiftedPath)) {
          srcAbsToPersist = shiftedPath;
          destFileName = 'backdrop_01.png';
          backdropHueShifted = true;
        }
      }
      const relSrc = path.posix.join(relMediaPrefix, destFileName);
      const nid = `decor_bg_${String(nodeSeq).padStart(2, '0')}`;
      const isReplaceablePhotoBase = Boolean(isPhotographicBackdrop && (splitOverlayAbsPath || hasLargeTranslucentVectorOverlay));
      mediaToPersist.push({ sourceAbsPath: srcAbsToPersist, destFileName, relSrc });
      backdropOutNode = {
        id: nid,
        type: 'image',
        role: 'decor',
        isBackdrop: true,
        allowFullBleed: true,
        ...(isReplaceablePhotoBase ? { slot: 'bg_img', optional: true, replaceableBackdrop: true } : {}),
        fit: 'cover',
        src: relSrc,
        rect: keptBackdropNode.rect,
      };
      extractedBackdrops.push({
        nodeId: nid,
        src: relSrc,
        source: 'pdf:fullBleed',
        hueShifted: backdropHueShifted,
        isPhotographic: isPhotographicBackdrop,
        ...(isReplaceablePhotoBase ? { replaceableSlot: 'bg_img' } : {}),
        rect: keptBackdropNode.rect,
      });

      if (splitOverlayAbsPath && existsSync(splitOverlayAbsPath)) {
        nodeSeq++;
        let ovSrcToPersist = splitOverlayAbsPath;
        if (effectivePalette?.accent1) {
          const shiftedOv = path.join(path.dirname(splitOverlayAbsPath), 'backdrop_overlay_01_shifted.png');
          const ovShiftRes = hueShiftImageFilePreservingLightness(splitOverlayAbsPath, shiftedOv, effectivePalette.accent1);
          if (ovShiftRes?.ok && existsSync(shiftedOv)) ovSrcToPersist = shiftedOv;
        }
        const ovDestFile = 'backdrop_overlay_01.png';
        const ovRelSrc = path.posix.join(relMediaPrefix, ovDestFile);
        mediaToPersist.push({ sourceAbsPath: ovSrcToPersist, destFileName: ovDestFile, relSrc: ovRelSrc });
        splitOverlayOutNode = {
          id: `decor_overlay_${String(nodeSeq).padStart(2, '0')}`,
          type: 'image',
          role: 'decor',
          allowFullBleed: true,
          fit: 'cover',
          src: ovRelSrc,
          rect: splitOverlayRect || keptBackdropNode.rect,
        };
      }
    }
  }

  let imgSlotCounter = 0;
  for (const im of midImages) {
    nodeSeq++;
    imgSlotCounter++;
    const slotName = `img_${imgSlotCounter}`;
    const nid = `pic_${String(nodeSeq).padStart(2, '0')}`;
    const clampedRect = {
      x: round2(clamp(im.rect.x, 0, targetWidthPx - 16)),
      y: round2(clamp(im.rect.y, 0, targetHeightPx - 16)),
      w: round2(clamp(im.rect.w, 16, targetWidthPx - Math.max(0, im.rect.x))),
      h: round2(clamp(im.rect.h, 16, targetHeightPx - Math.max(0, im.rect.y))),
    };
    orderedGraphicEntries.push({
      z: rawNodeOrder.get(im) ?? nodeSeq,
      node: {
        id: nid,
        type: 'image',
        slot: slotName,
        placeholder: true,
        ...(clampedRect.w >= targetWidthPx * 0.95 ? { allowFullBleed: true } : {}),
        fit: 'cover',
        rect: clampedRect,
      },
    });
    reportSlots.push({
      slot: slotName,
      nodeId: nid,
      kind: 'image',
      rect: clampedRect,
      spatialZone: computeSpatialZone(clampedRect, targetWidthPx, targetHeightPx),
    });
  }

  let droppedLegacyDecorCount = 0;
  if (tinyImages.length > 28) {
    warnings.push(`SKIPPED_EXCESS_TINY_RASTERS: dropped ${tinyImages.length} tiny PDF raster fragments (<4% canvas area)`);
    droppedLegacyDecorCount = tinyImages.length;
  } else {
    // ADR-071 (B5): During --recolor-accent, keep crisp small UI icons (16-96px, capped at 12)
    // instead of wiping out pill icons & trend markers wholesale.
    let keptIconSeq = 0;
    let skippedLegacy = 0;
    for (const im of tinyImages) {
      const assetMeta = rawAssetsBySrc.get(im.src);
      if (!assetMeta?.absPath || !existsSync(assetMeta.absPath)) continue;
      const maxDim = Math.max(im.rect.w, im.rect.h);
      const minDim = Math.min(im.rect.w, im.rect.h);
      const keepDuringRecolor = !effectivePalette || (minDim >= 16 && maxDim <= 96 && keptIconSeq < 12);
      if (!keepDuringRecolor) {
        skippedLegacy++;
        continue;
      }
      nodeSeq++;
      keptIconSeq++;
      const ext = path.extname(assetMeta.fileName) || '.png';
      const destFileName = `decor_${String(keptIconSeq).padStart(2, '0')}${ext}`;
      const relSrc = path.posix.join(relMediaPrefix, destFileName);
      mediaToPersist.push({ sourceAbsPath: assetMeta.absPath, destFileName, relSrc });
      orderedGraphicEntries.push({
        z: rawNodeOrder.get(im) ?? nodeSeq,
        node: {
          id: `decor_pic_${String(nodeSeq).padStart(2, '0')}`,
          type: 'image',
          role: 'decor',
          fit: 'contain',
          src: relSrc,
          rect: im.rect,
        },
      });
    }
    if (skippedLegacy > 0) {
      droppedLegacyDecorCount = skippedLegacy;
      warnings.push(`STRIPPED_LEGACY_BRAND_DECOR: dropped ${skippedLegacy} tiny source-brand raster ornament(s) during --recolor-accent re-skinning`);
    }
  }

  if (backdropOutNode) outNodes.push(backdropOutNode);
  if (splitOverlayOutNode) outNodes.push(splitOverlayOutNode);
  orderedGraphicEntries.sort((a, b) => a.z - b.z);
  for (const entry of orderedGraphicEntries) outNodes.push(entry.node);

  // 5. Textbox slotization in reading order (strip ALL legacy PDF business text -> empty skeleton runs)
  validTextItems.sort((a, b) => {
    const bandA = Math.floor((a.node.rect.y || 0) / 24);
    const bandB = Math.floor((b.node.rect.y || 0) / 24);
    if (bandA !== bandB) return bandA - bandB;
    return (a.node.rect.x || 0) - (b.node.rect.x || 0);
  });

  let hasTitleSlot = false;
  let hasSubtitleSlot = false;
  let genericSlotSeq = 0;

  for (const item of validTextItems) {
    const tn = item.node;
    const maxFontPt = Math.max(
      10,
      ...(tn.paragraphs || []).flatMap((p) => (p.runs || []).map((r) => Number(r.fontSize) || 12)),
    );
    let slotName;
    if (!hasTitleSlot && maxFontPt >= 20 && (tn.rect.y || 0) < 220) {
      slotName = 'title';
      hasTitleSlot = true;
    } else if (hasTitleSlot && !hasSubtitleSlot && (tn.rect.y || 0) < 260 && maxFontPt >= 12) {
      slotName = 'subtitle';
      hasSubtitleSlot = true;
    } else {
      genericSlotSeq++;
      slotName = `slot_${String(genericSlotSeq).padStart(2, '0')}`;
    }

    nodeSeq++;
    const nid = `txt_${String(nodeSeq).padStart(2, '0')}`;
    const allRuns = (tn.paragraphs || []).flatMap((p) => p.runs || []);
    const firstPara = tn.paragraphs?.[0] || { align: 'left', runs: [{ fontSize: maxFontPt, color: '#0F172A' }] };
    // Pick dominant text color by character count; expose distinct inline highlight color as `inlineStyles.hl`!
    const colorWeights = new Map();
    for (const r of allRuns) {
      const c = String(r.color || '#0F172A').toUpperCase();
      colorWeights.set(c, (colorWeights.get(c) || 0) + Math.max(1, String(r.text || '').length));
    }
    const sortedColors = [...colorWeights.entries()].sort((a, b) => b[1] - a[1]);
    const domOrigColor = sortedColors[0]?.[0] || firstPara.runs?.[0]?.color || '#0F172A';
    const secOrigColor = sortedColors.find(([c]) => c !== domOrigColor && computeRgbChroma(c) >= 0.16)?.[0] || null;
    const firstRun = firstPara.runs?.[0] || { fontSize: maxFontPt, color: domOrigColor };
    const runColor = mapAccentHex(domOrigColor);
    const hlColor = secOrigColor ? mapAccentHex(secOrigColor) : null;
    const hasLeadColon = allRuns.length >= 2 && /^[^：:\n]{1,12}[：:]/.test(
      (tn.paragraphs?.[0]?.runs || []).map((r) => String(r.text || '')).join('').trim(),
    ) && String(tn.paragraphs?.[0]?.runs?.[0]?.color || '').toUpperCase() !== domOrigColor;
    const isBold = Boolean(firstRun.bold || firstRun.fontWeight >= 600 || slotName === 'title' || maxFontPt >= 20);
    const zone = computeSpatialZone(tn.rect, targetWidthPx, targetHeightPx);
    const fullOrigText = (tn.paragraphs || [])
      .map((p) => (p.runs || []).map((r) => String(r.text || '')).join(''))
      .filter(Boolean)
      .join('\n')
      .trim();

    outNodes.push({
      id: nid,
      type: 'textbox',
      slot: slotName,
      rect: { ...tn.rect },
      padding: tn.padding || [0, 2, 0, 2],
      ...(hlColor && hlColor !== runColor ? { inlineStyles: { hl: { color: hlColor, bold: true } } } : {}),
      ...(hasLeadColon ? { slotGuide: { expectsLeadColon: true } } : {}),
      slotMeta: {
        origCharCount: item.nonWsLen,
        lineCount: Math.max(1, (tn.paragraphs || []).length),
      },
      paragraphs: [
        {
          align: firstPara.align || 'left',
          runs: [
            {
              text: '',
              fontSize: round2(Number(firstRun.fontSize) || maxFontPt),
              ...(isBold ? { fontWeight: 700 } : {}),
              ...(firstRun.italic ? { italic: true } : {}),
              color: runColor,
            },
          ],
        },
      ],
    });
    reportSlots.push({
      slot: slotName,
      nodeId: nid,
      kind: 'text',
      rect: tn.rect,
      spatialZone: zone,
      origCharCount: item.nonWsLen,
      origTextPreview: fullOrigText.slice(0, 60),
    });
    referenceSlots.push({
      slot: slotName,
      nodeId: nid,
      rect: tn.rect,
      spatialZone: zone,
      fontSize: round2(Number(firstRun.fontSize) || maxFontPt),
      fontWeight: isBold ? 700 : 400,
      align: firstPara.align || 'left',
      origCharCount: item.nonWsLen,
      origText: fullOrigText,
    });
  }

  // ADR-077: Expand ink-tight PDF textboxes into unobstructed whitespace before locking rawNodeManifest
  expandTextboxesBreathingRoom(outNodes, {
    canvasW: targetWidthPx,
    canvasH: targetHeightPx,
    referenceSlots,
  });
  for (const rs of reportSlots) {
    if (rs.kind !== 'text' || !rs.nodeId) continue;
    const hit = outNodes.find((n) => n.id === rs.nodeId);
    if (hit?.rect) rs.rect = { ...hit.rect };
  }

  let bg = converted?.slideIr?.background || '#FFFFFF';
  if (effectivePalette && typeof bg === 'string') {
    bg = mapAccentHex(bg);
  }

  // ADR-080: Auto-flip overlaid textboxes whose contrast dropped below 3.0:1 after --recolor-accent
  if (effectivePalette) {
    const parseHex6 = (h) => {
      const m = String(h || '').trim().match(/^#([0-9A-Fa-f]{6})$/);
      if (!m) return null;
      const n = parseInt(m[1], 16);
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
    };
    const srgbLin = (v) => {
      const c = (v ?? 0) / 255;
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    const hexLum = (h) => {
      const rgb = parseHex6(h);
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
    for (let ti = 0; ti < outNodes.length; ti++) {
      const tn = outNodes[ti];
      if (!tn?.rect || !Array.isArray(tn.paragraphs)) continue;
      const cx = tn.rect.x + tn.rect.w / 2;
      const cy = tn.rect.y + tn.rect.h / 2;
      let underHex = extractFillHex(tn.fill);
      let blockedByRaster = false;
      if (!underHex) {
        for (let si = ti - 1; si >= 0; si--) {
          const sn = outNodes[si];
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
      if (!underHex && !blockedByRaster && typeof bg === 'string' && /^#[0-9A-Fa-f]{6}$/.test(bg)) {
        underHex = bg;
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

  const containerDna = {
    refTotalChars: totalNonWsChars,
    totalVectorShapes: rawVectorNodes.filter((n) => n.type === 'shape').length,
    roundRectCount: dnaRoundRectCount,
    strokedContainerCount: dnaStrokedContainerCount,
    hasDropShadow: false,
    hasBoxedCards: dnaRoundRectCount >= 3 && dnaStrokedContainerCount >= 2,
  };

  const layout = {
    schemaVersion: '2.3',
    phase: 'phase1',
    pageId,
    pageType,
    ...(selectedTemplateId ? { selectedTemplateId } : {}),
    _provenance: 'pdf_vector',
    background: bg,
    nodes: outNodes,
  };

  const detectedRepeatGroups = detectRepeatingGroups(layout);

  return {
    ok: true,
    layout,
    mediaToPersist,
    referenceSlots,
    report: {
      sourceFormat: 'pdf',
      extractor: 'pdftocairo-svg-skeleton-v2',
      nodeCount: outNodes.length,
      vectorDecorCount: rawVectorNodes.length,
      textSlotCount: validTextItems.length,
      imageSlotCount: imgSlotCounter,
      tableSlotCount: 0,
      extractedMediaCount: mediaToPersist.length,
      softMasksComposited: converted?.stats?.softMasksComposited || 0,
      overlappingImagesMerged,
      droppedShadowRasterSlots: droppedShadowRasterSlots.length,
      backdropHueShifted,
      droppedLegacyDecorCount,
      containerDna,
      detectedRepeatGroups,
      backdrops: extractedBackdrops,
      slots: reportSlots,
      droppedMicroPaths,
      warnings,
    },
  };
}

/**
 * ADR-060: Extract a single PDF page (`physicalPage`) directly into a Stage 3A Skeleton
 * `slides/<pageId>/layout.json` + `extract_report.json` + `extracted_media/`.
 */
export async function extractPdfPageToSkeletonLayout({
  pdfPath,
  physicalPage = 1,
  outLayoutPath,
  deckContract = null,
  deckBaseDir = null,
  pageId = null,
  pageType = 'content',
  selectedTemplateId = null,
  recolorAccent = false,
  liftRepeats = false,
}) {
  const absPdf = path.resolve(pdfPath);
  if (!existsSync(absPdf)) throw new Error(`PDF file not found: ${absPdf}`);
  const env = checkEnvironment();
  if (!env.tools.pdftocairo) {
    throw new Error('Poppler `pdftocairo` not found. Install poppler (e.g. `brew install poppler`).');
  }

  const pNum = Math.max(1, Number(physicalPage) || 1);
  const effectivePageId = pageId || (outLayoutPath ? path.basename(path.dirname(path.resolve(outLayoutPath))) : `p${String(pNum).padStart(2, '0')}`);
  const absOutLayout = outLayoutPath
    ? path.resolve(outLayoutPath)
    : path.resolve('YuanMouPPT', 'slides', effectivePageId, 'layout.json');
  const slideDir = path.dirname(absOutLayout);
  const mediaDir = path.join(slideDir, 'extracted_media');
  const tmpDir = path.join(slideDir, `_pdf_tmp_${process.pid}_${Date.now()}`);
  const tmpAssetsDir = path.join(tmpDir, 'assets');
  mkdirSync(tmpAssetsDir, { recursive: true });

  const relMediaPrefix = deckBaseDir
    ? path.relative(deckBaseDir, mediaDir).split(path.sep).join('/')
    : 'extracted_media';

  try {
    const svgOut = path.join(tmpDir, `p${pNum}.svg`);
    execFileSync(env.tools.pdftocairo, ['-svg', '-f', String(pNum), '-l', String(pNum), absPdf, svgOut], {
      timeout: 60_000,
      stdio: 'pipe',
    });

    const htmlByPage = tryExtractPdftohtmlPages(absPdf, pNum, pNum, env);
    const htmlPage = htmlByPage.get(pNum) || null;

    let textPage = null;
    if (!htmlPage && env.tools.pdftotext) {
      try {
        const xhtml = execFileSync(
          env.tools.pdftotext,
          ['-bbox-layout', '-f', String(pNum), '-l', String(pNum), absPdf, '-'],
          { encoding: 'utf8', timeout: 60_000 },
        );
        const parsed = parsePdfBboxLayoutXml(xhtml);
        textPage = parsed[0] || null;
      } catch {
        // Non-fatal: raster/outlined PDF with no text stream
      }
    }

    const svgXml = readFileSync(svgOut, 'utf8');
    const converted = parseCairoSvgToSlideIr(svgXml, {
      slideIndex: pNum,
      pageId: effectivePageId,
      htmlPage,
      textPage,
      assetsOutDir: tmpAssetsDir,
      assetRelPrefix: 'assets',
    });

    const normalized = normalizePdfSlideIrToSkeleton(converted, {
      pageId: effectivePageId,
      pageType,
      selectedTemplateId,
      targetWidthPx: deckContract?.canvas?.widthPx ?? TARGET_W,
      targetHeightPx: deckContract?.canvas?.heightPx ?? TARGET_H,
      recolorAccent: Boolean(recolorAccent && deckContract?.palette?.accent1),
      targetPalette: deckContract?.palette || null,
      relMediaPrefix,
    });

    if (!normalized.ok) {
      // Preserve full-bleed backdrop candidate if available for clean-plate fallback
      let savedBackdropPath = null;
      if (normalized.backdropCandidate?.absPath && existsSync(normalized.backdropCandidate.absPath)) {
        mkdirSync(mediaDir, { recursive: true });
        const ext = path.extname(normalized.backdropCandidate.fileName) || '.png';
        savedBackdropPath = path.join(mediaDir, `raster_backdrop_01${ext}`);
        copyFileSync(normalized.backdropCandidate.absPath, savedBackdropPath);
      }
      return {
        ok: false,
        reason: normalized.reason,
        ...(normalized.subReason ? { subReason: normalized.subReason } : {}),
        sourceFormat: 'pdf',
        pageId: effectivePageId,
        templateId: selectedTemplateId,
        physicalPage: pNum,
        sourcePdfPath: absPdf,
        ...(savedBackdropPath ? { backdropPath: savedBackdropPath } : {}),
        stats: normalized.stats,
        message: normalized.message,
      };
    }

    mkdirSync(slideDir, { recursive: true });
    if (normalized.mediaToPersist.length > 0) {
      mkdirSync(mediaDir, { recursive: true });
      for (const m of normalized.mediaToPersist) {
        copyFileSync(m.sourceAbsPath, path.join(mediaDir, m.destFileName));
      }
    }

    let finalLayout = normalized.layout;
    let liftedInfo = null;
    if (liftRepeats && Array.isArray(normalized.report?.detectedRepeatGroups) && normalized.report.detectedRepeatGroups.length > 0) {
      const lifted = liftStaticGroupToRepeat(finalLayout, 0);
      if (lifted.ok) {
        finalLayout = lifted.layout;
        liftedInfo = { repeatSlot: lifted.repeatSlot, removedCount: lifted.removedNodeIds.length };
      }
    }

    const glyphClusterIds = detectOutlinedGlyphClusterIds(finalLayout.nodes || []);
    // Strip internal private markers before persisting layout.json (glyph clusters captured in rawNodeManifest.isGlyphCluster)
    for (const n of finalLayout.nodes || []) {
      if (n && '_isClippedGlyph' in n) delete n._isClippedGlyph;
      if (n && '_drawOrder' in n) delete n._drawOrder;
    }
    const rawLayoutStr = JSON.stringify(finalLayout, null, 2);
    writeFileSync(absOutLayout, rawLayoutStr, 'utf8');
    const rawExtractedSha256 = sha256Hex(rawLayoutStr);
    const rawNodeManifest = buildRawNodeManifest(finalLayout.nodes || [], { glyphClusterIds });
    const reportWarnings = Array.isArray(normalized.report?.warnings) ? [...normalized.report.warnings] : [];
    if (glyphClusterIds.size > 0) {
      reportWarnings.push(`OUTLINED_GLYPH_CLUSTERS_DETECTED: ${glyphClusterIds.size} horizontal outlined-text svgPath node(s) tagged isGlyphCluster=true (may be cleaned safely without tripping EXTRACTED_SKELETON_MUTILATED).`);
    }
    const reportPath = path.join(slideDir, 'extract_report.json');
    writeFileSync(reportPath, JSON.stringify({
      ok: true,
      sourceFormat: 'pdf',
      ...normalized.report,
      warnings: reportWarnings,
      ...(glyphClusterIds.size > 0 ? { outlinedGlyphClusterCount: glyphClusterIds.size } : {}),
      ...(liftedInfo ? { liftedRepeat: liftedInfo } : {}),
      rawExtractedSha256,
      rawNodeManifest,
      sourcePdfPath: absPdf,
      physicalPage: pNum,
      layoutPath: absOutLayout,
    }, null, 2), 'utf8');

    // ADR-062 (P1-2): Persist read-only `reference_slots.json` alongside layout.json (NEVER inside layout.json)
    // so downstream lock-layout / plan-copy-batches / validate-copy receive full template logic & origText.
    const referenceSlotsPath = path.join(slideDir, 'reference_slots.json');
    writeFileSync(referenceSlotsPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: effectivePageId,
      sourceFormat: 'pdf',
      sourcePath: absPdf,
      physicalPage: pNum,
      refTotalChars: normalized.report.containerDna?.refTotalChars ?? 0,
      containerDna: normalized.report.containerDna || null,
      slots: normalized.referenceSlots || [],
    }, null, 2), 'utf8');

    return {
      ok: true,
      sourceFormat: 'pdf',
      pageId: effectivePageId,
      slideIndex: pNum,
      sourcePdfPath: absPdf,
      layoutPath: absOutLayout,
      reportPath,
      referenceSlotsPath,
      mediaDir: normalized.mediaToPersist.length > 0 ? mediaDir : null,
      nodeCount: normalized.report.nodeCount,
      textSlotCount: normalized.report.textSlotCount,
      imageSlotCount: normalized.report.imageSlotCount,
      tableSlotCount: 0,
      extractedMediaCount: normalized.report.extractedMediaCount,
      containerDna: normalized.report.containerDna,
      warnings: normalized.report.warnings,
      nextStep: `Inspect ${reportPath} + YuanMouPPT/refs/${effectivePageId}.png, optionally lift repeated columns via --lift-repeats, then run lock-layout --compare.`,
    };
  } finally {
    if (existsSync(tmpDir)) {
      try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}
