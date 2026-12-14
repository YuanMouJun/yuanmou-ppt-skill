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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  compileSlideCapsule,
  findAll,
  linkCapsulesToPptx,
  parseSvgPathToCommands,
  parseXml,
  resolveDeckToSceneGraph,
} from '../../../pptx-core/index.mjs';
import { checkEnvironment } from '../render/pipeline.mjs';
import { loadSystemFontRegistry } from '../font/system-fonts.mjs';
import { parsePdfBboxLayoutXml } from './poppler.mjs';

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
    if (op < 0.99) return { color: parsed, opacity: round2(op) };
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
    ...(op < 0.99 ? { opacity: round2(op) } : {}),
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

  // 1. Index `<defs>` gradients and embedded raster `<image>` definitions
  const gradients = new Map();
  const defImages = new Map();
  const defsEls = findAll(svgEl, 'defs');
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
      const stops = findAll(lg, 'stop')
        .map((st) => {
          const stMap = parseStyleMap(st.attrs);
          const rawOff = String(st.attrs?.offset ?? '0').trim();
          const pos = rawOff.endsWith('%') ? parseFloat(rawOff) / 100 : parseFloat(rawOff);
          const color = parseSvgColor(st.attrs?.['stop-color'] || stMap['stop-color']);
          if (!color || typeof color !== 'string') return null;
          return { pos: round2(clamp(Number.isFinite(pos) ? pos : 0, 0, 1)), color };
        })
        .filter(Boolean);
      if (stops.length >= 2) {
        gradients.set(id, { type: 'linearGradient', angle, stops });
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

  // 2. Walk render tree outside `<defs>`
  let background = '#FFFFFF';
  const vectorNodes = [];
  const imageNodes = [];
  const glyphColorSamples = [];
  const extractedAssets = [];
  let vecSeq = 0;
  let imgSeq = 0;

  const saveEmbeddedImage = (href, box) => {
    const m = String(href || '').match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
    if (!m) return null;
    const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
    const bytes = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
    if (bytes.byteLength < 32 || box.w < 4 || box.h < 4) return null;
    imgSeq++;
    const fileName = `${pageId}_img_${String(imgSeq).padStart(2, '0')}.${ext}`;
    let srcVal = fileName;
    if (opts.assetsOutDir) {
      mkdirSync(opts.assetsOutDir, { recursive: true });
      const absFile = path.join(opts.assetsOutDir, fileName);
      writeFileSync(absFile, bytes);
      srcVal = opts.assetRelPrefix ? path.posix.join(opts.assetRelPrefix, fileName) : absFile;
      extractedAssets.push({ fileName, absPath: absFile, relSrc: srcVal, rect: box, bytes: bytes.byteLength });
    }
    return {
      id: `${pageId}_img_${imgSeq}`,
      type: 'image',
      rect: box,
      src: srcVal,
      fit: 'cover',
    };
  };

  const walk = (el, mat, inheritedStyle) => {
    if (!el || el.type !== 'element') return;
    const tag = el.name;
    if (tag === 'defs' || tag === 'clipPath' || tag === 'mask' || tag === 'metadata' || tag === 'title') return;

    const localMat = el.attrs?.transform ? mulMat(mat, parseSvgTransform(el.attrs.transform)) : mat;
    const style = mergeStyle(inheritedStyle, el.attrs);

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
        });
        if (imgNode) imageNodes.push(imgNode);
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
        });
        if (imgNode) imageNodes.push(imgNode);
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
              const node = classifyVectorPrimitive(transformed, fill, stroke, `${pageId}_vec_${vecSeq}`);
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
      walk(child, localMat, style);
    }
  };

  walk(svgEl, rootMat, {});

  // 3. Merge real editable UTF-8 textboxes from `pdftotext -bbox-layout` + matched Cairo glyph colors
  const textNodes = [];
  if (opts.textPage && Array.isArray(opts.textPage.blocks)) {
    const tW = opts.textPage.width > 0 ? opts.textPage.width : vbW;
    const tH = opts.textPage.height > 0 ? opts.textPage.height : vbH;
    const tsx = TARGET_W / tW;
    const tsy = TARGET_H / tH;
    let txtSeq = 0;

    for (const blk of opts.textPage.blocks) {
      const lines = (blk.lines || []).filter((l) => String(l.text || '').trim().length > 0);
      if (lines.length === 0) continue;

      const x = round2(Math.max(0, blk.xMin * tsx - 2));
      const y = round2(Math.max(0, blk.yMin * tsy - 2));
      const w = round2(Math.max(24, (blk.xMax - blk.xMin) * tsx + 8));
      const h = round2(Math.max(16, (blk.yMax - blk.yMin) * tsy + 6));

      const paragraphs = lines.map((ln) => {
        const lineH = Math.max(8, (ln.yMax - ln.yMin) * tsy);
        const fontSize = round2(clamp(lineH * 0.72, 8, 56));
        const lMinX = ln.xMin * tsx - 6;
        const lMaxX = ln.xMax * tsx + 6;
        const lMinY = ln.yMin * tsy - 6;
        const lMaxY = ln.yMax * tsy + 10;

        // Match true text fill color from Cairo glyph samples inside this line's bbox
        let color = '#0F172A';
        const matched = glyphColorSamples.filter(
          (g) => g.x >= lMinX && g.x <= lMaxX && g.y >= lMinY && g.y <= lMaxY,
        );
        if (matched.length > 0) {
          const counts = new Map();
          for (const g of matched) counts.set(g.color, (counts.get(g.color) || 0) + 1);
          color = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
        }

        // Collapse artificial inter-CJK spaces inserted by `pdftotext`
        const cleanText = String(ln.text || '')
          .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
          .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
          .trim();

        return {
          align: 'left',
          runs: [{ text: cleanText, fontSize, color }],
        };
      });

      txtSeq++;
      textNodes.push({
        id: `${pageId}_txt_${txtSeq}`,
        type: 'textbox',
        rect: { x, y, w, h },
        padding: [0, 2, 0, 2],
        paragraphs,
      });
    }
  }

  return {
    slideIr: {
      schemaVersion: '2.3',
      slideIndex,
      pageId,
      background,
      nodes: [...vectorNodes, ...imageNodes, ...textNodes],
    },
    stats: {
      vectorShapes: vectorNodes.filter((n) => n.type === 'shape').length,
      connectors: vectorNodes.filter((n) => n.type === 'connector').length,
      svgPaths: vectorNodes.filter((n) => n.type === 'svgPath').length,
      images: imageNodes.length,
      textboxes: textNodes.length,
      glyphColorSamples: glyphColorSamples.length,
    },
    extractedAssets,
  };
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

  // Extract structured text layout once for all requested pages
  const textByPage = new Map();
  if (env.tools.pdftotext) {
    const firstP = targetPages[0];
    const lastP = targetPages[targetPages.length - 1];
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
