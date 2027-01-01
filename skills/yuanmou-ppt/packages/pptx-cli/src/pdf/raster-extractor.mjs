// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * ADR-072 / ADR-073: Pure-JS + Optional Native-OCR Bitmap / Scanned-PDF 1:1 Layout Replica Engine (v2).
 *
 * Zero Python, zero npm deps, zero SQLite.
 * Structural architecture:
 *   1. Bilateral-like edge-preserving 3x3 smoothing on a 320x180 analysis grid (eliminates JPEG ringing)
 *   2. Two-level recursive containment tree:
 *      - Depth 0: strong + subtle edge-confirmed UI panels/cards against slide bg (catches #F2F2F2 on #FFFFFF)
 *      - Depth 1: recursive nested cards/panels against each parent container's own local fill color
 *      - Shadow-fringe suppression + overlapping fragment merging
 *   3. Semantic OCR pipeline:
 *      - Watermark & margin page-number removal (shared with `vector-extractor.mjs`)
 *      - Rotated product-label filtering
 *      - Word-cloud / dense multi-color embedded-graphic cluster collapse -> single `image` placeholder slot
 *      - Same-container paragraph line merging (matching color/size/alignment/gap)
 *   4. Local-background-relative photo / cutout / icon region detection (suppressing bloated card-wrapping blobs)
 *   5. Real multi-hue `recolorAccent` reusing `buildMultiHueRecolorMapper` & `remapFillSpecWithMapper`
 *   6. Honest `extractionConfidence` (`high | medium | low`) + anti-deadlock `allowSkeletonEdit` contract
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../../../pptx-core/index.mjs';
import { decodePng, loadImageForInspect } from '../vision/compare.mjs';
import {
  buildMultiHueRecolorMapper,
  isTrivialPageNumberOrMark,
  remapFillSpecWithMapper,
} from './vector-extractor.mjs';
import { buildRawNodeManifest, expandTextboxesBreathingRoom } from '../shared/skeleton-integrity.mjs';

const TARGET_W = 1280;
const TARGET_H = 720;
const GRID_W = 320;
const GRID_H = 180;
const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/;
const LATIN_LABEL_RE = /^[A-Za-z0-9\s/.\-_:&|]+$/;

const MACOS_VISION_SWIFT_SRC = `
import Foundation
import Vision
import AppKit

guard CommandLine.arguments.count >= 2 else {
    fputs("{\\"ok\\":false,\\"error\\":\\"missing path\\"}\\n", stderr)
    exit(1)
}
let path = CommandLine.arguments[1]
guard let img = NSImage(contentsOfFile: path),
      let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("{\\"ok\\":false,\\"error\\":\\"load failed\\"}\\n", stderr)
    exit(1)
}
let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
req.usesLanguageCorrection = true
let handler = VNImageRequestHandler(cgImage: cg, options: [:])
try handler.perform([req])
var items: [[String: Any]] = []
for o in (req.results ?? []) {
    if let top = o.topCandidates(1).first {
        let b = o.boundingBox
        items.append([
            "text": top.string,
            "confidence": round(Double(top.confidence) * 1000.0) / 1000.0,
            "x": round(Double(b.minX) * 10000.0) / 10000.0,
            "y": round(Double(1.0 - b.maxY) * 10000.0) / 10000.0,
            "w": round(Double(b.width) * 10000.0) / 10000.0,
            "h": round(Double(b.height) * 10000.0) / 10000.0
        ])
    }
}
let payload: [String: Any] = ["ok": true, "width": cg.width, "height": cg.height, "items": items]
let data = try JSONSerialization.data(withJSONObject: payload, options: [])
print(String(data: data, encoding: .utf8)!)
`.trim();

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function rgbToHex(r, g, b) {
  const h = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

function hexToRgb(hex) {
  const m = String(hex || '').replace('#', '');
  if (m.length !== 6) return [255, 255, 255];
  return [parseInt(m.slice(0, 2), 16), parseInt(m.slice(2, 4), 16), parseInt(m.slice(4, 6), 16)];
}

function colorDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function perceptualDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(2 * dr * dr + 4 * dg * dg + 3 * db * db);
}

function rectInterArea(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

function rectContainsPoint(r, px, py) {
  return px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
}

function medianChannel(values) {
  if (!values.length) return 0;
  const s = values.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function medianRgb(pixels) {
  if (!pixels.length) return { r: 255, g: 255, b: 255, hex: '#FFFFFF' };
  const r = medianChannel(pixels.map((p) => p[0]));
  const g = medianChannel(pixels.map((p) => p[1]));
  const b = medianChannel(pixels.map((p) => p[2]));
  return { r, g, b, hex: rgbToHex(r, g, b) };
}

function downsampleRgba(rgba, srcW, srcH, dstW, dstH) {
  const out = new Uint8Array(dstW * dstH * 4);
  const sx = srcW / dstW;
  const sy = srcH / dstH;
  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = Math.min(srcH - 1, Math.floor(dy * sy));
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = Math.min(srcW - 1, Math.floor(dx * sx));
      const si = (sy0 * srcW + sx0) * 4;
      const di = (dy * dstW + dx) * 4;
      out[di] = rgba[si];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si + 2];
      out[di + 3] = 255;
    }
  }
  return out;
}

/** Edge-preserving bilateral-lite 3x3 smoothing to eliminate JPEG ringing while keeping crisp card edges. */
function smoothGridEdgePreserving(src, w, h, rangeTol = 14) {
  const out = new Uint8Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ci = (y * w + x) * 4;
      const cr = src[ci];
      const cg = src[ci + 1];
      const cb = src[ci + 2];
      let sr = cr;
      let sg = cg;
      let sb = cb;
      let cnt = 1;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const ni = (ny * w + nx) * 4;
          if (colorDist(src[ni], src[ni + 1], src[ni + 2], cr, cg, cb) <= rangeTol) {
            sr += src[ni];
            sg += src[ni + 1];
            sb += src[ni + 2];
            cnt++;
          }
        }
      }
      out[ci] = Math.round(sr / cnt);
      out[ci + 1] = Math.round(sg / cnt);
      out[ci + 2] = Math.round(sb / cnt);
      out[ci + 3] = 255;
    }
  }
  return out;
}

function sampleRegionMedian(rgba, w, h, x0, y0, x1, y1, step = 1) {
  const pixels = [];
  const xs = clamp(Math.floor(x0), 0, w - 1);
  const xe = clamp(Math.ceil(x1), xs + 1, w);
  const ys = clamp(Math.floor(y0), 0, h - 1);
  const ye = clamp(Math.ceil(y1), ys + 1, h);
  for (let y = ys; y < ye; y += step) {
    for (let x = xs; x < xe; x += step) {
      const i = (y * w + x) * 4;
      pixels.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
    }
  }
  return medianRgb(pixels);
}

function detectBackground(grid, w, h) {
  const top = sampleRegionMedian(grid, w, h, 0, 0, w, 3, 2);
  const bot = sampleRegionMedian(grid, w, h, 0, h - 3, w, h, 2);
  const left = sampleRegionMedian(grid, w, h, 0, 0, 3, h, 2);
  const right = sampleRegionMedian(grid, w, h, w - 3, 0, w, h, 2);
  const all = medianRgb([
    [top.r, top.g, top.b],
    [bot.r, bot.g, bot.b],
    [left.r, left.g, left.b],
    [right.r, right.g, right.b],
  ]);
  const vDelta = colorDist(top.r, top.g, top.b, bot.r, bot.g, bot.b);
  const hDelta = colorDist(left.r, left.g, left.b, right.r, right.g, right.b);
  let gradient = null;
  if (vDelta >= 26 && vDelta >= hDelta * 1.15) {
    gradient = { type: 'linear', angle: 90, stops: [{ pos: 0, color: top.hex }, { pos: 1, color: bot.hex }] };
  } else if (hDelta >= 26 && hDelta > vDelta * 1.15) {
    gradient = { type: 'linear', angle: 0, stops: [{ pos: 0, color: left.hex }, { pos: 1, color: right.hex }] };
  }
  return {
    solid: all,
    top,
    bot,
    left,
    right,
    gradient,
    evalAt(gx, gy) {
      if (!gradient) return all;
      const t = gradient.angle === 90 ? gy / Math.max(1, h - 1) : gx / Math.max(1, w - 1);
      const a = gradient.angle === 90 ? top : left;
      const b = gradient.angle === 90 ? bot : right;
      return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t };
    },
  };
}

function isRotatedProductLabel(item, targetW, targetH) {
  const txt = String(item.text || '').trim();
  if (!txt) return true;
  const pxW = item.w * targetW;
  const pxH = item.h * targetH;
  if (pxH > pxW * 1.35 && LATIN_LABEL_RE.test(txt) && txt.replace(/\s+/g, '').length >= 3) {
    return true;
  }
  return false;
}

function buildTextMask(w, h, items, pad = 2) {
  const mask = new Uint8Array(w * h);
  for (const it of items) {
    const x0 = clamp(Math.floor(it.x * w) - pad, 0, w - 1);
    const y0 = clamp(Math.floor(it.y * h) - pad, 0, h - 1);
    const x1 = clamp(Math.ceil((it.x + it.w) * w) + pad, 0, w - 1);
    const y1 = clamp(Math.ceil((it.y + it.h) * h) + pad, 0, h - 1);
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) mask[row + x] = 1;
    }
  }
  return mask;
}

function countConfirmedEdges(grid, w, h, bounds, minX, minY, maxX, maxY, fillRgb, evalBg) {
  let confirmed = 0;
  // Top edge
  if (minY > bounds.y0) {
    let hits = 0; let tot = 0;
    for (let x = minX + 2; x <= maxX - 2; x += 2) {
      const outP = ((minY - 1) * w + x) * 4;
      const inP = (Math.min(h - 1, minY + 1) * w + x) * 4;
      const bg = evalBg(x, minY - 1);
      if (colorDist(grid[outP], grid[outP + 1], grid[outP + 2], bg.r, bg.g, bg.b) <= 10
          && colorDist(grid[inP], grid[inP + 1], grid[inP + 2], fillRgb[0], fillRgb[1], fillRgb[2]) <= 10) hits++;
      tot++;
    }
    if (tot > 0 && hits / tot >= 0.45) confirmed++;
  }
  // Bottom edge
  if (maxY < bounds.y1 - 1) {
    let hits = 0; let tot = 0;
    for (let x = minX + 2; x <= maxX - 2; x += 2) {
      const outP = ((maxY + 1) * w + x) * 4;
      const inP = (Math.max(0, maxY - 1) * w + x) * 4;
      const bg = evalBg(x, maxY + 1);
      if (colorDist(grid[outP], grid[outP + 1], grid[outP + 2], bg.r, bg.g, bg.b) <= 10
          && colorDist(grid[inP], grid[inP + 1], grid[inP + 2], fillRgb[0], fillRgb[1], fillRgb[2]) <= 10) hits++;
      tot++;
    }
    if (tot > 0 && hits / tot >= 0.45) confirmed++;
  }
  // Left edge
  if (minX > bounds.x0) {
    let hits = 0; let tot = 0;
    for (let y = minY + 2; y <= maxY - 2; y += 2) {
      const outP = (y * w + (minX - 1)) * 4;
      const inP = (y * w + Math.min(w - 1, minX + 1)) * 4;
      const bg = evalBg(minX - 1, y);
      if (colorDist(grid[outP], grid[outP + 1], grid[outP + 2], bg.r, bg.g, bg.b) <= 10
          && colorDist(grid[inP], grid[inP + 1], grid[inP + 2], fillRgb[0], fillRgb[1], fillRgb[2]) <= 10) hits++;
      tot++;
    }
    if (tot > 0 && hits / tot >= 0.45) confirmed++;
  }
  // Right edge
  if (maxX < bounds.x1 - 1) {
    let hits = 0; let tot = 0;
    for (let y = minY + 2; y <= maxY - 2; y += 2) {
      const outP = (y * w + (maxX + 1)) * 4;
      const inP = (y * w + Math.max(0, maxX - 1)) * 4;
      const bg = evalBg(maxX + 1, y);
      if (colorDist(grid[outP], grid[outP + 1], grid[outP + 2], bg.r, bg.g, bg.b) <= 10
          && colorDist(grid[inP], grid[inP + 1], grid[inP + 2], fillRgb[0], fillRgb[1], fillRgb[2]) <= 10) hits++;
      tot++;
    }
    if (tot > 0 && hits / tot >= 0.45) confirmed++;
  }
  return confirmed;
}

/**
 * Detect axis-aligned solid panels/cards/bars inside `bounds` relative to `evalBg`.
 * Supports BOTH strong-contrast panels (delta >= 24) AND subtle UI cards (delta >= 8,
 * e.g. #F2F2F2 on #FFFFFF) verified by crisp straight-edge contrast confirmation.
 */
function detectRectPanelsInRegion({
  grid, w, h, bounds, evalBg, textMask, targetW, targetH, depth = 0, parentId = null,
}) {
  const regionW = bounds.x1 - bounds.x0;
  const regionH = bounds.y1 - bounds.y0;
  if (regionW < 16 || regionH < 12) return [];
  const scaleX = targetW / w;
  const scaleY = targetH / h;
  const visited = new Uint8Array(w * h);
  const bgTol = depth === 0 ? 8 : 10;
  const shapes = [];

  const isLocalBg = (gx, gy) => {
    const i = (gy * w + gx) * 4;
    const b = evalBg(gx, gy);
    return colorDist(grid[i], grid[i + 1], grid[i + 2], b.r, b.g, b.b) <= bgTol;
  };

  for (let sy = bounds.y0; sy < bounds.y1; sy++) {
    for (let sx = bounds.x0; sx < bounds.x1; sx++) {
      const si = sy * w + sx;
      if (visited[si] || textMask[si] || isLocalBg(sx, sy)) continue;
      const sp = si * 4;
      const seedR = grid[sp];
      const seedG = grid[sp + 1];
      const seedB = grid[sp + 2];

      const stack = [si];
      visited[si] = 1;
      let count = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let minX = sx;
      let maxX = sx;
      let minY = sy;
      let maxY = sy;
      const members = [];

      while (stack.length > 0) {
        const cur = stack.pop();
        const cx = cur % w;
        const cy = (cur - cx) / w;
        const pi = cur * 4;
        count++;
        sumR += grid[pi];
        sumG += grid[pi + 1];
        sumB += grid[pi + 2];
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        members.push(cur);

        const meanR = sumR / count;
        const meanG = sumG / count;
        const meanB = sumB / count;
        const nbrs = [];
        if (cx > bounds.x0) nbrs.push(cur - 1);
        if (cx < bounds.x1 - 1) nbrs.push(cur + 1);
        if (cy > bounds.y0) nbrs.push(cur - w);
        if (cy < bounds.y1 - 1) nbrs.push(cur + w);
        for (const ni of nbrs) {
          if (visited[ni] || textMask[ni]) continue;
          const np = ni * 4;
          const dMean = colorDist(grid[np], grid[np + 1], grid[np + 2], meanR, meanG, meanB);
          const dSeed = colorDist(grid[np], grid[np + 1], grid[np + 2], seedR, seedG, seedB);
          if (dMean <= 10 && dSeed <= 14) {
            visited[ni] = 1;
            stack.push(ni);
          }
        }
      }

      if (count < 30) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const bboxArea = bw * bh;
      const regionArea = regionW * regionH;
      if (bboxArea / regionArea > 0.94) continue;

      const pxW = bw * scaleX;
      const pxH = bh * scaleY;
      const minPanelW = depth === 0 ? targetW * 0.06 : targetW * 0.05;
      const minPanelH = depth === 0 ? targetH * 0.05 : targetH * 0.05;
      const isThinHBar = depth === 0 && pxW >= targetW * 0.1 && pxH >= 2 && pxH <= 14;
      const isThinVBar = depth === 0 && pxH >= targetH * 0.1 && pxW >= 2 && pxW <= 14;
      const isPanel = pxW >= minPanelW && pxH >= minPanelH;
      if (!isPanel && !isThinHBar && !isThinVBar) continue;

      // Drop razor-thin border/letterbox fringes hugging outer edges
      if ((minY <= 1 || maxY >= h - 2) && pxH <= 8) continue;
      if ((minX <= 1 || maxX >= w - 2) && pxW <= 8) continue;

      const meanR = sumR / count;
      const meanG = sumG / count;
      const meanB = sumB / count;
      const bgCenter = evalBg((minX + maxX) / 2, (minY + maxY) / 2);
      const bgDelta = colorDist(meanR, meanG, meanB, bgCenter.r, bgCenter.g, bgCenter.b);
      if (bgDelta < 9) continue;

      // For a parent panel at depth=0 (which might contain nested child cards!), measure
      // outer rectangularity & straightness rather than rejecting it because children punch holes inside.
      let maskedInside = 0;
      let matchingInside = 0;
      for (let y = minY; y <= maxY; y++) {
        const row = y * w;
        for (let x = minX; x <= maxX; x++) {
          const idx = row + x;
          if (textMask[idx]) maskedInside++;
          else {
            const p = idx * 4;
            if (colorDist(grid[p], grid[p + 1], grid[p + 2], meanR, meanG, meanB) <= 14) matchingInside++;
          }
        }
      }
      const effectiveFill = (matchingInside + maskedInside) / bboxArea;
      const canHaveChildren = depth === 0 && pxW >= targetW * 0.35 && pxH >= targetH * 0.35 && bgDelta >= 28;
      if (effectiveFill < (canHaveChildren ? 0.32 : (isPanel ? 0.68 : 0.65))) continue;

      // Reject irregular shadows / soft halos around cards via straight-edge confirmation
      const confirmedEdges = countConfirmedEdges(grid, w, h, bounds, minX, minY, maxX, maxY, [meanR, meanG, meanB], evalBg);
      if (bgDelta < 26 && confirmedEdges < 3) continue;
      if (isPanel && confirmedEdges < 2 && effectiveFill < 0.85) continue;

      // Low internal color variance on the uniform surface itself
      let varSum = 0;
      const step = Math.max(1, Math.floor(members.length / 500));
      let sampled = 0;
      for (let k = 0; k < members.length; k += step) {
        const p = members[k] * 4;
        const d = colorDist(grid[p], grid[p + 1], grid[p + 2], meanR, meanG, meanB);
        varSum += d * d;
        sampled++;
      }
      const stdDev = Math.sqrt(varSum / Math.max(1, sampled));
      if (stdDev > 14) continue;

      // Rounded-corner probe
      let preset = 'rect';
      if (isPanel && bw >= 12 && bh >= 12) {
        const outer = [[minX, minY], [maxX, minY], [minX, maxY], [maxX, maxY]];
        const inner = [[minX + 1, minY + 1], [maxX - 1, minY + 1], [minX + 1, maxY - 1], [maxX - 1, maxY - 1]];
        let bgHits = 0;
        for (let ci = 0; ci < 4; ci++) {
          const [ox, oy] = outer[ci];
          const [ix, iy] = inner[ci];
          const op = (oy * w + ox) * 4;
          const ip = (iy * w + ix) * 4;
          const bAt = evalBg(ox, oy);
          const dOutBg = colorDist(grid[op], grid[op + 1], grid[op + 2], bAt.r, bAt.g, bAt.b);
          const dOutFill = colorDist(grid[op], grid[op + 1], grid[op + 2], meanR, meanG, meanB);
          const dInFill = colorDist(grid[ip], grid[ip + 1], grid[ip + 2], meanR, meanG, meanB);
          if (dOutBg + 5 < dOutFill && dInFill <= 16) bgHits++;
        }
        if (bgHits >= 3) preset = 'roundRect';
      }

      const rect = {
        x: Math.round(minX * scaleX),
        y: Math.round(minY * scaleY),
        w: Math.max(2, Math.round(pxW)),
        h: Math.max(2, Math.round(pxH)),
      };
      shapes.push({
        _area: rect.w * rect.h,
        _depth: depth,
        _parentId: parentId,
        _gridBbox: { minX, minY, maxX, maxY },
        _kind: isPanel ? 'panel' : 'bar',
        type: 'shape',
        preset,
        ...(preset === 'roundRect' ? { radius: Math.max(6, Math.min(18, Math.round(Math.min(rect.w, rect.h) * 0.08))) } : {}),
        rect,
        fill: rgbToHex(meanR, meanG, meanB),
      });
    }
  }

  // Sort largest first, dedupe near-identical overlaps
  shapes.sort((a, b) => b._area - a._area);
  const deduped = [];
  for (const s of shapes) {
    const dup = deduped.some((e) => {
      const inter = rectInterArea(s.rect, e.rect);
      const minA = Math.max(1, Math.min(s._area, e._area));
      return (inter / minA) >= 0.80 && colorDist(...hexToRgb(s.fill), ...hexToRgb(e.fill)) < 16;
    });
    if (!dup) deduped.push(s);
  }
  return deduped;
}

/** Build a clean 2-level recursive panel containment tree (Depth 0 -> Depth 1 inside large containers). */
function extractContainerTree(grid, w, h, bg, textMask, targetW, targetH) {
  const depth0 = detectRectPanelsInRegion({
    grid,
    w,
    h,
    bounds: { x0: 0, y0: 0, x1: w, y1: h },
    evalBg: (x, y) => bg.evalAt(x, y),
    textMask,
    targetW,
    targetH,
    depth: 0,
    parentId: null,
  });

  const all = [];
  let seq = 0;
  for (const p0 of depth0) {
    seq++;
    p0.id = `panel_${String(seq).padStart(2, '0')}`;
    all.push(p0);

    // Recurse into large containers (e.g. laneige_p20 purple block holding gray + 5 white cards)
    if (p0._kind === 'panel' && p0.rect.w >= targetW * 0.25 && p0.rect.h >= targetH * 0.25) {
      const [pr, pg, pb] = hexToRgb(p0.fill);
      const gb = p0._gridBbox;
      const children = detectRectPanelsInRegion({
        grid,
        w,
        h,
        bounds: {
          x0: clamp(gb.minX + 2, 0, w - 1),
          y0: clamp(gb.minY + 2, 0, h - 1),
          x1: clamp(gb.maxX - 1, 0, w),
          y1: clamp(gb.maxY - 1, 0, h),
        },
        evalBg: () => ({ r: pr, g: pg, b: pb }),
        textMask,
        targetW,
        targetH,
        depth: 1,
        parentId: p0.id,
      });
      for (const ch of children) {
        seq++;
        ch.id = `panel_${String(seq).padStart(2, '0')}`;
        all.push(ch);
      }
    }
  }

  // Drop thin edge/shadow strips hugging the perimeter of a much larger parent panel
  const filtered = all.filter((s) => {
    if (s._kind !== 'bar') return true;
    const isShadowH = s.rect.h <= 10 && all.some((p) => p._kind === 'panel' && p.id !== s.id && Math.abs(s.rect.y - (p.rect.y + p.rect.h)) <= 6 && s.rect.w <= p.rect.w + 16);
    const isShadowV = s.rect.w <= 10 && all.some((p) => p._kind === 'panel' && p.id !== s.id && Math.abs(s.rect.x - (p.rect.x + p.rect.w)) <= 6 && s.rect.h <= p.rect.h + 16);
    return !isShadowH && !isShadowV;
  });

  // Back-to-front z-order: Depth 0 largest first, then Depth 1 largest first
  filtered.sort((a, b) => (a._depth - b._depth) || (b._area - a._area));
  return filtered;
}

function findDeepestPanelForRect(panels, rect) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  let best = null;
  for (const p of panels) {
    if (p._kind !== 'panel') continue;
    if (rectContainsPoint(p.rect, cx, cy)) {
      if (!best || p._depth > best._depth || (p._depth === best._depth && p._area < best._area)) {
        best = p;
      }
    }
  }
  return best;
}

function sampleTextStyleFromPixels(rgba, imgW, imgH, boxNorm, fallbackBg) {
  const x0 = clamp(Math.floor(boxNorm.x * imgW), 0, imgW - 1);
  const y0 = clamp(Math.floor(boxNorm.y * imgH), 0, imgH - 1);
  const x1 = clamp(Math.ceil((boxNorm.x + boxNorm.w) * imgW), x0 + 2, imgW);
  const y1 = clamp(Math.ceil((boxNorm.y + boxNorm.h) * imgH), y0 + 2, imgH);

  const ringPixels = [];
  const pad = Math.max(2, Math.min(8, Math.round((y1 - y0) * 0.14)));
  const rx0 = clamp(x0 - pad, 0, imgW - 1);
  const ry0 = clamp(y0 - pad, 0, imgH - 1);
  const rx1 = clamp(x1 + pad, 0, imgW);
  const ry1 = clamp(y1 + pad, 0, imgH);
  const ringStep = Math.max(1, Math.floor((rx1 - rx0) / 40));
  for (let x = rx0; x < rx1; x += ringStep) {
    for (const y of [ry0, Math.min(imgH - 1, ry1 - 1)]) {
      const i = (y * imgW + x) * 4;
      ringPixels.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
    }
  }
  for (let y = ry0; y < ry1; y += Math.max(1, Math.floor((ry1 - ry0) / 16))) {
    for (const x of [rx0, Math.min(imgW - 1, rx1 - 1)]) {
      const i = (y * imgW + x) * 4;
      ringPixels.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
    }
  }
  const localBg = ringPixels.length >= 6 ? medianRgb(ringPixels) : fallbackBg;

  const stepX = Math.max(1, Math.floor((x1 - x0) / 80));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 28));
  const samples = [];
  let maxDist = 0;
  for (let y = y0; y < y1; y += stepY) {
    for (let x = x0; x < x1; x += stepX) {
      const i = (y * imgW + x) * 4;
      const d = perceptualDist(rgba[i], rgba[i + 1], rgba[i + 2], localBg.r, localBg.g, localBg.b);
      if (d > maxDist) maxDist = d;
      samples.push({ r: rgba[i], g: rgba[i + 1], b: rgba[i + 2], d });
    }
  }

  let fgHex = '#1E293B';
  let inkRatio = 0.18;
  if (samples.length > 0 && maxDist >= 42) {
    samples.sort((a, b) => b.d - a.d);
    const topN = Math.max(1, Math.floor(samples.length * 0.16));
    fgHex = medianRgb(samples.slice(0, topN).map((s) => [s.r, s.g, s.b])).hex;
    const inkThresh = maxDist * 0.45;
    let inkCount = 0;
    for (const s of samples) {
      if (s.d >= inkThresh) inkCount++;
    }
    inkRatio = inkCount / samples.length;
  } else {
    const lum = (localBg.r * 299 + localBg.g * 587 + localBg.b * 114) / 1000;
    fgHex = lum < 128 ? '#FFFFFF' : '#1E293B';
  }
  return { color: fgHex, localBgHex: localBg.hex, inkRatio };
}

/**
 * Collapse dense overlapping/low-confidence/multi-color embedded graphic clusters
 * (word clouds, messy raster charts) into single clean `image` placeholder slots.
 */
function collapseEmbeddedGraphicClusters(items, panels) {
  const n = items.length;
  if (n < 7) return { kept: items, collapsedSlots: [] };

  const isProseSentence = (it) => String(it.text || '').trim().length >= 16 && it.confidence >= 0.5 && it.fontSize >= 14;
  const near = (a, b) => {
    const pad = 16;
    const ax0 = a.rect.x - pad; const ay0 = a.rect.y - pad;
    const ax1 = a.rect.x + a.rect.w + pad; const ay1 = a.rect.y + a.rect.h + pad;
    const bx0 = b.rect.x; const by0 = b.rect.y;
    const bx1 = b.rect.x + b.rect.w; const by1 = b.rect.y + b.rect.h;
    return ax0 < bx1 && ax1 > bx0 && ay0 < by1 && ay1 > by0;
  };
  const overlaps = (a, b) => rectInterArea(a.rect, b.rect) > 0;

  const adj = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    if (isProseSentence(items[i])) continue;
    const pi = findDeepestPanelForRect(panels, items[i].rect)?.id || '__root__';
    for (let j = i + 1; j < n; j++) {
      if (isProseSentence(items[j])) continue;
      const pj = findDeepestPanelForRect(panels, items[j].rect)?.id || '__root__';
      if (pi !== pj) continue;
      if (near(items[i], items[j])) {
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }

  const visited = new Uint8Array(n);
  const droppedIndices = new Set();
  const collapsedSlots = [];

  for (let i = 0; i < n; i++) {
    if (visited[i] || adj[i].length === 0) continue;
    const stack = [i];
    visited[i] = 1;
    const comp = [];
    while (stack.length > 0) {
      const c = stack.pop();
      comp.push(c);
      for (const nb of adj[c]) {
        if (!visited[nb]) { visited[nb] = 1; stack.push(nb); }
      }
    }
    if (comp.length < 7) continue;

    // Never collapse a clean structured card of crisp uniform lines
    const members = comp.map((idx) => items[idx]);
    const lowConfCount = members.filter((m) => m.confidence < 0.55).length;
    const lowConfRatio = lowConfCount / members.length;
    const sizes = members.map((m) => m.fontSize);
    const sizeRatio = Math.max(...sizes) / Math.max(1, Math.min(...sizes));
    let overlapPairs = 0;
    for (let a = 0; a < members.length; a++) {
      for (let b = a + 1; b < members.length; b++) {
        if (overlaps(members[a], members[b])) overlapPairs++;
      }
    }
    const colorBuckets = new Set(members.map((m) => {
      const [r, g, b] = hexToRgb(m.color);
      return `${Math.round(r / 48)}_${Math.round(g / 48)}_${Math.round(b / 48)}`;
    }));

    const isWordCloudOrDenseGraphic =
      overlapPairs >= 2
      || (lowConfRatio >= 0.45 && (colorBuckets.size >= 3 || sizeRatio >= 1.9))
      || (comp.length >= 10 && lowConfRatio >= 0.38);

    if (!isWordCloudOrDenseGraphic) continue;

    const x0 = Math.min(...members.map((m) => m.rect.x));
    const y0 = Math.min(...members.map((m) => m.rect.y));
    const x1 = Math.max(...members.map((m) => m.rect.x + m.rect.w));
    const y1 = Math.max(...members.map((m) => m.rect.y + m.rect.h));
    collapsedSlots.push({
      id: `graphic_${String(collapsedSlots.length + 1).padStart(2, '0')}`,
      slot: `graphic_${String(collapsedSlots.length + 1).padStart(2, '0')}`,
      type: 'image',
      placeholder: true,
      placeholderLabel: '词云/图表占位',
      fit: 'contain',
      rect: { x: x0, y: y0, w: Math.max(40, x1 - x0), h: Math.max(40, y1 - y0) },
      _collapsedCount: comp.length,
    });
    for (const idx of comp) droppedIndices.add(idx);
  }

  return {
    kept: items.filter((_, idx) => !droppedIndices.has(idx)),
    collapsedSlots,
  };
}

/** Merge vertically stacked OCR lines inside the same container into crisp multi-line paragraphs. */
function mergeOcrLinesIntoParagraphs(items, panels) {
  const groupsByPanel = new Map();
  for (const it of items) {
    const pid = findDeepestPanelForRect(panels, it.rect)?.id || '__root__';
    if (!groupsByPanel.has(pid)) groupsByPanel.set(pid, []);
    groupsByPanel.get(pid).push(it);
  }

  const out = [];
  for (const list of groupsByPanel.values()) {
    list.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
    const used = new Uint8Array(list.length);
    for (let i = 0; i < list.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const cur = { ...list[i], lines: [list[i]] };
      const isShortNum = (t) => /^\d{1,2}$/.test(String(t || '').trim());
      if (!isShortNum(cur.text)) {
        let extended = true;
        while (extended) {
          extended = false;
          for (let j = i + 1; j < list.length; j++) {
            if (used[j]) continue;
            const cand = list[j];
            if (isShortNum(cand.text)) continue;
            const last = cur.lines[cur.lines.length - 1];
            const gap = cand.rect.y - (last.rect.y + last.rect.h);
            const avgLineH = (last.lineHeight + cand.rect.h) / 2;
            if (gap < -avgLineH * 0.25 || gap > avgLineH * 1.15) continue;
            const fsRatio = Math.max(cur.fontSize, cand.fontSize) / Math.max(1, Math.min(cur.fontSize, cand.fontSize));
            if (fsRatio > 1.25) continue;
            if (Boolean(cur.bold) !== Boolean(cand.bold) && cand.text.length <= 8) continue;
            const cDist = colorDist(...hexToRgb(cur.color), ...hexToRgb(cand.color));
            if (cDist > 38) continue;
            const leftAligned = Math.abs(cand.rect.x - cur.rect.x) <= 20;
            const centerAligned = Math.abs((cand.rect.x + cand.rect.w / 2) - (cur.rect.x + cur.rect.w / 2)) <= 24;
            const xOverlap = Math.min(cand.rect.x + cand.rect.w, cur.rect.x + cur.rect.w) - Math.max(cand.rect.x, cur.rect.x);
            if (!leftAligned && !centerAligned && xOverlap < Math.min(cand.rect.w, cur.rect.w) * 0.45) continue;

            used[j] = 1;
            cur.lines.push(cand);
            const nx0 = Math.min(cur.rect.x, cand.rect.x);
            const ny0 = Math.min(cur.rect.y, cand.rect.y);
            const nx1 = Math.max(cur.rect.x + cur.rect.w, cand.rect.x + cand.rect.w);
            const ny1 = Math.max(cur.rect.y + cur.rect.h, cand.rect.y + cand.rect.h);
            cur.rect = { x: nx0, y: ny0, w: nx1 - nx0, h: ny1 - ny0 };
            cur.text = `${cur.text}\n${cand.text}`;
            cur.confidence = Math.min(cur.confidence, cand.confidence);
            extended = true;
          }
        }
      }
      out.push(cur);
    }
  }
  return out;
}

/** Detect photos / product cutouts / card icons relative to each enclosing container's fill color. */
function detectVisualRegionsInContainers(grid, w, h, bg, textMask, panels, collapsedSlots, targetW, targetH) {
  const B = 5;
  const bw = Math.floor(w / B);
  const bh = Math.floor(h / B);
  const active = new Uint8Array(bw * bh);
  const scaleX = targetW / w;
  const scaleY = targetH / h;

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const boxRect = {
        x: Math.round(bx * B * scaleX),
        y: Math.round(by * B * scaleY),
        w: Math.round(B * scaleX),
        h: Math.round(B * scaleY),
      };
      // Skip cells already covered by collapsed word-cloud/chart placeholder slots
      if (collapsedSlots.some((c) => rectInterArea(c.rect, boxRect) > 0)) continue;

      const host = findDeepestPanelForRect(panels, boxRect);
      const refRgb = host ? hexToRgb(host.fill) : null;
      let textPx = 0;
      let nonLocalBg = 0;
      let sumR = 0; let sumG = 0; let sumB = 0;
      const pxVals = [];
      const total = B * B;

      for (let oy = 0; oy < B; oy++) {
        const gy = by * B + oy;
        for (let ox = 0; ox < B; ox++) {
          const gx = bx * B + ox;
          const idx = gy * w + gx;
          if (textMask[idx]) textPx++;
          const pi = idx * 4;
          const r = grid[pi]; const g = grid[pi + 1]; const b = grid[pi + 2];
          sumR += r; sumG += g; sumB += b;
          pxVals.push([r, g, b]);
          const bgAt = refRgb ? { r: refRgb[0], g: refRgb[1], b: refRgb[2] } : bg.evalAt(gx, gy);
          if (colorDist(r, g, b, bgAt.r, bgAt.g, bgAt.b) > 20) nonLocalBg++;
        }
      }
      if (textPx / total >= 0.45) continue;
      const mr = sumR / total; const mg = sumG / total; const mb = sumB / total;
      let varSum = 0;
      for (const [r, g, b] of pxVals) {
        const d = colorDist(r, g, b, mr, mg, mb);
        varSum += d * d;
      }
      const stdDev = Math.sqrt(varSum / total);
      // Avoid firing on flat panel borders/shadows by requiring real visual texture/detail
      if (nonLocalBg >= 9 && stdDev >= 16) {
        active[by * bw + bx] = 1;
      }
    }
  }

  const visited = new Uint8Array(bw * bh);
  const rawRegions = [];
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const si = by * bw + bx;
      if (!active[si] || visited[si]) continue;
      const stack = [si];
      visited[si] = 1;
      let count = 0;
      let minX = bx; let maxX = bx; let minY = by; let maxY = by;
      while (stack.length > 0) {
        const cur = stack.pop();
        const cx = cur % bw;
        const cy = (cur - cx) / bw;
        count++;
        if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx; const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
            const ni = ny * bw + nx;
            if (active[ni] && !visited[ni]) { visited[ni] = 1; stack.push(ni); }
          }
        }
      }
      if (count < 4) continue;
      const rw = maxX - minX + 1;
      const rh = maxY - minY + 1;
      if (rw < 2 || rh < 2) continue;
      const rect = {
        x: Math.round((minX / bw) * targetW),
        y: Math.round((minY / bh) * targetH),
        w: Math.round((rw / bw) * targetW),
        h: Math.round((rh / bh) * targetH),
      };
      const areaFrac = (rect.w * rect.h) / (targetW * targetH);
      // Ignore giant blobs wrapping nested cards/text
      if (areaFrac > 0.48) continue;
      // Small clusters (< 10 blocks) only kept as icons if they sit cleanly inside a card
      const host = findDeepestPanelForRect(panels, rect);
      if (count < 9 && !(host && host._kind === 'panel')) continue;
      const density = count / (rw * rh);
      if (density < 0.30) continue;
      rawRegions.push({ rect, count, isIcon: count < 10 });
    }
  }

  rawRegions.sort((a, b) => b.count - a.count);
  return rawRegions.slice(0, 12).map((r, idx) => ({
    id: `img_${String(idx + 1).padStart(2, '0')}`,
    slot: `img_${String(idx + 1).padStart(2, '0')}`,
    type: 'image',
    placeholder: true,
    placeholderLabel: r.isIcon ? '图标占位' : '主视觉/配图占位',
    fit: r.isIcon ? 'contain' : 'cover',
    rect: r.rect,
  }));
}

function assignColumnAlignment(textItems) {
  for (const it of textItems) it.align = 'left';
  for (let i = 0; i < textItems.length; i++) {
    const a = textItems[i];
    const acx = a.rect.x + a.rect.w / 2;
    const group = [a];
    for (let j = 0; j < textItems.length; j++) {
      if (i === j) continue;
      const b = textItems[j];
      const bcx = b.rect.x + b.rect.w / 2;
      const dy = Math.abs((b.rect.y + b.rect.h / 2) - (a.rect.y + a.rect.h / 2));
      const minW = Math.min(a.rect.w, b.rect.w);
      const maxW = Math.max(a.rect.w, b.rect.w);
      const aIsNum = /^\d{1,2}$/.test(String(a.text || '').trim());
      const bIsNum = /^\d{1,2}$/.test(String(b.text || '').trim());
      const isValidNumPair = (aIsNum && b.rect.y > a.rect.y) || (bIsNum && a.rect.y > b.rect.y);
      if (Math.abs(bcx - acx) <= 28 && dy <= 140 && (isValidNumPair || maxW / Math.max(1, minW) <= 3.0)) {
        group.push(b);
      }
    }
    if (group.length < 2) continue;
    const lefts = group.map((g) => g.rect.x);
    const centers = group.map((g) => g.rect.x + g.rect.w / 2);
    const rights = group.map((g) => g.rect.x + g.rect.w);
    const spread = (arr) => Math.max(...arr) - Math.min(...arr);
    const sl = spread(lefts);
    const sc = spread(centers);
    const sr = spread(rights);
    if (sl <= 14 && sc > sl) continue;
    if (sc + 4 < sl && sc <= sr) {
      for (const g of group) g.align = 'center';
    } else if (sr + 6 < sl && sr < sc) {
      for (const g of group) g.align = 'right';
    }
  }
}

/**
 * Pure-JS deterministic bitmap -> 1:1 Layout IR skeleton builder (v2).
 * Fully unit-testable without invoking any OS OCR binary.
 */
export function analyzeBitmapLayoutFromRgba({
  width,
  height,
  rgba,
  ocrItems = [],
  pageId = 'P01',
  pageType = 'content',
  selectedTemplateId = null,
  sourceFormat = 'pdf',
  provenance = 'pdf_raster_ocr',
  targetWidthPx = TARGET_W,
  targetHeightPx = TARGET_H,
  recolorAccent = false,
  targetPalette = null,
}) {
  const rawGrid = downsampleRgba(rgba, width, height, GRID_W, GRID_H);
  const grid = smoothGridEdgePreserving(rawGrid, GRID_W, GRID_H, 14);
  const bg = detectBackground(grid, GRID_W, GRID_H);

  // 1. Filter OCR noise, watermarks, margin page numbers, and rotated bottle labels
  const validOcr = [];
  const droppedProductLabels = [];
  for (const raw of ocrItems || []) {
    const text = String(raw?.text || '').trim();
    const conf = Number(raw?.confidence ?? 0);
    if (!text || conf < 0.25) continue;
    const nx = clamp(Number(raw.x) || 0, 0, 1);
    const ny = clamp(Number(raw.y) || 0, 0, 1);
    const nw = clamp(Number(raw.w) || 0, 0, 1 - nx);
    const nh = clamp(Number(raw.h) || 0, 0, 1 - ny);
    if (nw <= 0.004 || nh <= 0.006) continue;
    const rectPx = {
      x: Math.round(nx * targetWidthPx),
      y: Math.round(ny * targetHeightPx),
      w: Math.max(12, Math.round(nw * targetWidthPx)),
      h: Math.max(12, Math.round(nh * targetHeightPx)),
    };
    if (isTrivialPageNumberOrMark(text, rectPx, targetWidthPx, targetHeightPx)) continue;
    const item = { text, confidence: conf, x: nx, y: ny, w: nw, h: nh, rect: rectPx };
    if (isRotatedProductLabel(item, targetWidthPx, targetHeightPx)) {
      droppedProductLabels.push(text);
      continue;
    }
    validOcr.push(item);
  }

  // 2. Two-level recursive panel containment tree (uses OCR mask to prevent letters splitting flat cards)
  const textMask = buildTextMask(GRID_W, GRID_H, validOcr, 2);
  const panels = extractContainerTree(grid, GRID_W, GRID_H, bg, textMask, targetWidthPx, targetHeightPx);

  // 3. Extract pixel-accurate typography for each kept OCR box BEFORE clustering/merging
  const styledRaw = validOcr.map((it) => {
    const style = sampleTextStyleFromPixels(rgba, width, height, it, bg.solid);
    const hasCjk = CJK_RE.test(it.text);
    const isShortNum = /^\d{1,2}$/.test(it.text.trim());
    const hPx = it.h * targetHeightPx;
    const sizeScale = isShortNum ? 0.85 : (hasCjk ? 0.65 : 0.82);
    const fontSize = clamp(Math.round(hPx * sizeScale), 10, 96);
    const bold = isShortNum || style.inkRatio >= 0.25 || (fontSize >= 24 && !hasCjk) || (fontSize >= 22 && it.text.length <= 10);
    const padX = Math.max(4, Math.round(fontSize * 0.2));
    const rect = {
      x: Math.max(0, it.rect.x - padX),
      y: Math.max(0, it.rect.y - 2),
      w: Math.min(targetWidthPx - Math.max(0, it.rect.x - padX), it.rect.w + padX * 2),
      h: Math.min(targetHeightPx - Math.max(0, it.rect.y - 2), it.rect.h + 4),
    };
    return {
      ...it,
      rect,
      lineHeight: it.rect.h,
      fontSize,
      bold,
      color: style.color,
      inkRatio: Math.round(style.inkRatio * 1000) / 1000,
    };
  });

  // 4. Collapse word clouds / messy embedded graphic clusters into single clean `image` slots
  const { kept: cleanItems, collapsedSlots } = collapseEmbeddedGraphicClusters(styledRaw, panels);

  // 5. Merge vertically adjacent OCR lines inside each container into clean multi-line paragraphs
  const mergedTexts = mergeOcrLinesIntoParagraphs(cleanItems, panels);
  assignColumnAlignment(mergedTexts);

  // 6. Detect photo / cutout / icon regions relative to local enclosing containers
  const visualSlots = detectVisualRegionsInContainers(grid, GRID_W, GRID_H, bg, textMask, panels, collapsedSlots, targetWidthPx, targetHeightPx);
  const imageSlots = [...collapsedSlots, ...visualSlots];

  // 7. Sort reading order & pick genuine primary title (never let tiny top-corner brand logos hijack `title`)
  mergedTexts.sort((a, b) => {
    const rowA = Math.floor(a.rect.y / 28);
    const rowB = Math.floor(b.rect.y / 28);
    if (rowA !== rowB) return rowA - rowB;
    return a.rect.x - b.rect.x;
  });

  // 8. Real multi-hue `recolorAccent` reusing `vector-extractor.mjs`
  const effectivePalette = recolorAccent && targetPalette?.accent1 ? targetPalette : null;
  const chromaticSamples = [];
  if (bg.gradient) {
    for (const s of bg.gradient.stops) chromaticSamples.push(s.color);
  } else {
    chromaticSamples.push(bg.solid.hex);
  }
  for (const p of panels) chromaticSamples.push(p.fill);
  for (const t of mergedTexts) chromaticSamples.push(t.color);
  const mapHex = effectivePalette ? buildMultiHueRecolorMapper(effectivePalette, chromaticSamples) : (h) => h;

  const bgVal = bg.gradient
    ? (effectivePalette ? remapFillSpecWithMapper(bg.gradient, mapHex, effectivePalette.accent1) : bg.gradient)
    : (effectivePalette ? mapHex(bg.solid.hex) : bg.solid.hex);

  // 9. Build final IR nodes (back-to-front: Depth 0 panels -> Depth 1 nested cards -> images -> textboxes)
  const nodes = [];
  const referenceSlots = [];
  let roundRectCount = 0;
  let strokedContainerCount = 0;

  for (const p of panels) {
    const { _area, _depth, _parentId, _gridBbox, _kind, ...cleanShape } = p;
    cleanShape.fill = effectivePalette ? mapHex(cleanShape.fill) : cleanShape.fill;
    if (cleanShape.preset === 'roundRect') roundRectCount++;
    if (cleanShape.stroke) strokedContainerCount++;
    nodes.push({ role: 'decor', ...cleanShape });
  }

  for (const img of imageSlots) {
    nodes.push(img);
  }

  // Pick best `title` index: topmost text with fontSize >= 22 (and width/chars > 3 unless heading)
  let titleIdx = mergedTexts.findIndex((t) => t.fontSize >= 22 && t.rect.y <= targetHeightPx * 0.45 && t.text.replace(/\s+/g, '').length >= 2);
  if (titleIdx < 0 && mergedTexts.length > 0 && mergedTexts[0].fontSize >= 20) titleIdx = 0;

  mergedTexts.forEach((t, idx) => {
    const slotName = idx === titleIdx ? 'title' : `t_${String(idx + 1).padStart(2, '0')}`;
    const mappedColor = effectivePalette ? mapHex(t.color) : t.color;
    const firstLineLen = String(t.text || '').split('\n')[0].length;
    const finalW = t.align === 'center'
      ? Math.min(targetWidthPx, Math.max(t.rect.w, Math.round(t.fontSize * Math.max(1.5, firstLineLen * 0.9) + 16)))
      : t.rect.w;
    const finalX = t.align === 'center'
      ? clamp(Math.round((t.rect.x + t.rect.w / 2) - finalW / 2), 0, targetWidthPx - finalW)
      : t.rect.x;
    nodes.push({
      id: `txt_${String(idx + 1).padStart(2, '0')}`,
      type: 'textbox',
      slot: slotName,
      rect: { x: finalX, y: t.rect.y, w: finalW, h: Math.max(t.rect.h, t.lineHeight + 4) },
      valign: 'middle',
      paragraphs: [{
        align: t.align,
        runs: [{
          text: '',
          fontSize: t.fontSize,
          bold: t.bold,
          color: mappedColor,
        }],
      }],
    });
    referenceSlots.push({
      slot: slotName,
      origText: t.text,
      fontSize: t.fontSize,
      bold: t.bold,
      color: mappedColor,
      align: t.align,
      confidence: t.confidence,
      rect: { x: finalX, y: t.rect.y, w: finalW, h: t.rect.h },
    });
  });

  // 10. Honest extraction quality & anti-deadlock confidence rating
  const avgConfidence = styledRaw.length > 0
    ? Math.round((styledRaw.reduce((s, x) => s + x.confidence, 0) / styledRaw.length) * 1000) / 1000
    : 1;
  const lowConfRatio = styledRaw.length > 0
    ? Math.round((styledRaw.filter((x) => x.confidence < 0.5).length / styledRaw.length) * 1000) / 1000
    : 0;
  const tinyTextRatio = mergedTexts.length > 0
    ? Math.round((mergedTexts.filter((x) => x.fontSize <= 11).length / mergedTexts.length) * 1000) / 1000
    : 0;

  let extractionConfidence = 'high';
  if (avgConfidence < 0.50 || lowConfRatio > 0.42 || tinyTextRatio > 0.45 || panels.length > 24 || collapsedSlots.length >= 1) {
    extractionConfidence = 'low';
  } else if (avgConfidence < 0.68 || lowConfRatio > 0.25 || tinyTextRatio > 0.30 || panels.length > 16) {
    extractionConfidence = 'medium';
  }

  expandTextboxesBreathingRoom(nodes, {
    canvasW: targetWidthPx,
    canvasH: targetHeightPx,
    referenceSlots,
  });

  const layout = {
    schemaVersion: '2.3',
    pageId,
    pageType,
    ...(selectedTemplateId ? { selectedTemplateId } : {}),
    _provenance: provenance,
    extractionMode: 'raster_ocr_geometry',
    extractionConfidence,
    ...(extractionConfidence !== 'high' ? { allowSkeletonEdit: true } : {}),
    background: bgVal,
    nodes,
  };

  const refTotalChars = mergedTexts.reduce((s, t) => s + t.text.replace(/\s+/g, '').length, 0);
  const rawNodeManifest = buildRawNodeManifest(nodes);

  return {
    ok: mergedTexts.length > 0 || imageSlots.length > 0 || panels.length > 0,
    layout,
    referenceSlots,
    rawNodeManifest,
    extractionConfidence,
    qualityMetrics: {
      avgConfidence,
      lowConfRatio,
      tinyTextRatio,
      collapsedGraphicClusters: collapsedSlots.length,
      rawOcrLineCount: validOcr.length,
      mergedTextSlotCount: mergedTexts.length,
      nestedPanelCount: panels.filter((p) => p._depth > 0).length,
    },
    stats: {
      nodeCount: nodes.length,
      shapeCount: panels.length,
      textSlotCount: mergedTexts.length,
      imageSlotCount: imageSlots.length,
      collapsedGraphicClusters: collapsedSlots.length,
      droppedProductLabelsCount: droppedProductLabels.length,
      refTotalChars,
    },
    containerDna: {
      refTotalChars,
      totalVectorShapes: panels.length,
      roundRectCount,
      strokedContainerCount,
      hasDropShadow: false,
      hasBoxedCards: roundRectCount > 0 || strokedContainerCount > 0,
    },
    droppedProductLabels,
  };
}

function getOrCompileMacVisionOcrBin() {
  if (process.platform !== 'darwin') return null;
  const binPath = process.env.YUANMOU_OCR_BIN || path.join(os.homedir(), '.yuanmou-ppt', 'bin', 'ym-vision-ocr');
  if (existsSync(binPath)) return binPath;
  try {
    mkdirSync(path.dirname(binPath), { recursive: true });
    const tmpSwift = path.join(os.tmpdir(), `ym_vision_ocr_${process.pid}.swift`);
    writeFileSync(tmpSwift, MACOS_VISION_SWIFT_SRC, 'utf8');
    try {
      execFileSync('swiftc', ['-O', tmpSwift, '-o', binPath], { timeout: 60_000, stdio: 'pipe' });
    } finally {
      try { rmSync(tmpSwift, { force: true }); } catch { /* ignore */ }
    }
    return existsSync(binPath) ? binPath : null;
  } catch {
    return null;
  }
}

function parseTesseractTsv(tsvText, imgW, imgH) {
  const lines = String(tsvText || '').split(/\r?\n/);
  if (lines.length < 2) return [];
  const groups = new Map();
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    if (cols.length < 12) continue;
    const level = Number(cols[0]);
    if (level !== 5) continue;
    const conf = Number(cols[10]);
    const word = String(cols[11] || '').trim();
    if (!word || conf < 20) continue;
    const key = `${cols[2]}_${cols[3]}_${cols[4]}`;
    const x = Number(cols[6]);
    const y = Number(cols[7]);
    const w = Number(cols[8]);
    const h = Number(cols[9]);
    if (!groups.has(key)) {
      groups.set(key, { words: [], x0: x, y0: y, x1: x + w, y1: y + h, confSum: 0, n: 0 });
    }
    const g = groups.get(key);
    g.words.push(word);
    g.x0 = Math.min(g.x0, x);
    g.y0 = Math.min(g.y0, y);
    g.x1 = Math.max(g.x1, x + w);
    g.y1 = Math.max(g.y1, y + h);
    g.confSum += conf / 100;
    g.n++;
  }
  return Array.from(groups.values()).map((g) => ({
    text: g.words.join(' '),
    confidence: Math.round((g.confSum / Math.max(1, g.n)) * 1000) / 1000,
    x: g.x0 / Math.max(1, imgW),
    y: g.y0 / Math.max(1, imgH),
    w: (g.x1 - g.x0) / Math.max(1, imgW),
    h: (g.y1 - g.y0) / Math.max(1, imgH),
  }));
}

/**
 * Run offline OCR on an image file using macOS Vision (preferred) or Tesseract TSV fallback.
 * On non-macOS hosts without `chi_sim`, refuses low-confidence Latin gibberish cleanly.
 */
export function recognizeBitmapText(imagePath, imgWidth = 1280, imgHeight = 720) {
  const absImg = path.resolve(imagePath);
  const macBin = getOrCompileMacVisionOcrBin();
  if (macBin) {
    try {
      const out = execFileSync(macBin, [absImg], { encoding: 'utf8', timeout: 90_000, maxBuffer: 16 * 1024 * 1024 });
      const parsed = JSON.parse(out);
      if (parsed?.ok && Array.isArray(parsed.items)) {
        return { ok: true, engine: 'macos-vision', width: parsed.width || imgWidth, height: parsed.height || imgHeight, items: parsed.items };
      }
    } catch {
      // Fall through to Tesseract if available
    }
  }

  try {
    const langsOut = execFileSync('tesseract', ['--list-langs'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const hasChiSim = /\bchi_sim\b/.test(langsOut);
    const lang = hasChiSim ? 'chi_sim+eng' : 'eng';
    const tsv = execFileSync('tesseract', [absImg, 'stdout', '-l', lang, '--psm', '11', 'tsv'], { encoding: 'utf8', timeout: 45_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    const items = parseTesseractTsv(tsv, imgWidth, imgHeight);
    if (!hasChiSim && items.length > 0) {
      const avgConf = items.reduce((s, x) => s + x.confidence, 0) / items.length;
      if (avgConf < 0.55) {
        return { ok: false, reason: 'NO_CJK_OCR_ENGINE', items: [] };
      }
    }
    return { ok: true, engine: `tesseract:${lang}`, width: imgWidth, height: imgHeight, items };
  } catch {
    return { ok: false, reason: 'NO_OCR_ENGINE', items: [] };
  }
}

/**
 * Extract a 1:1 editable `layout.json` skeleton from a raster image (PNG/JPG/WEBP).
 */
export function extractRasterImageToLayout({
  imagePath,
  outLayoutPath,
  pageId = 'P01',
  pageType = 'content',
  selectedTemplateId = null,
  deckContract = null,
  recolorAccent = true,
  sourceFormat = 'image',
  provenance = 'bitmap_ocr',
  sourceRefPath = null,
  physicalPage = 1,
}) {
  const absImg = path.resolve(imagePath);
  if (!existsSync(absImg)) {
    return { ok: false, reason: 'IMAGE_NOT_FOUND', message: `Image not found: ${absImg}` };
  }
  const absOutLayout = path.resolve(outLayoutPath);
  const slideDir = path.dirname(absOutLayout);
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym_raster_load_'));
  try {
    const { img } = loadImageForInspect(absImg, tmpDir);
    const ocr = recognizeBitmapText(absImg, img.width, img.height);
    if (!ocr.ok) {
      return {
        ok: false,
        reason: ocr.reason || 'NO_OCR_ENGINE',
        sourceFormat,
        pageId,
        templateId: selectedTemplateId,
        message: `Offline OCR unavailable (${ocr.reason || 'NO_OCR_ENGINE'}) for ${pageId}; fall back to inspect-ref.`,
      };
    }

    const analysis = analyzeBitmapLayoutFromRgba({
      width: img.width,
      height: img.height,
      rgba: img.rgba,
      ocrItems: ocr.items,
      pageId,
      pageType,
      selectedTemplateId,
      sourceFormat,
      provenance,
      targetWidthPx: deckContract?.canvas?.widthPx ?? TARGET_W,
      targetHeightPx: deckContract?.canvas?.heightPx ?? TARGET_H,
      recolorAccent: Boolean(recolorAccent && deckContract?.palette?.accent1),
      targetPalette: deckContract?.palette || null,
    });
    if (!analysis.ok) {
      return {
        ok: false,
        reason: 'RASTER_EMPTY_EXTRACTION',
        sourceFormat,
        pageId,
        templateId: selectedTemplateId,
        ocrEngine: ocr.engine,
        message: `Bitmap analysis found zero text, shapes, or photo regions on ${pageId}.`,
      };
    }

    mkdirSync(slideDir, { recursive: true });
    const rawLayoutStr = JSON.stringify(analysis.layout, null, 2);
    writeFileSync(absOutLayout, rawLayoutStr, 'utf8');
    const rawExtractedSha256 = sha256Hex(rawLayoutStr);

    const warnings = [
      'RASTER_OCR_GEOMETRY_RECONSTRUCTED: Verify exact wording & photo crops against YuanMouPPT/refs/<pageId>.png.',
    ];
    if (analysis.extractionConfidence !== 'high') {
      warnings.push(`RASTER_CONFIDENCE_${analysis.extractionConfidence.toUpperCase()}: Skeleton editing is permitted (allowSkeletonEdit=true) — clean up dense charts/icons against YuanMouPPT/refs/${pageId}.png.`);
    }

    const reportPath = path.join(slideDir, 'extract_report.json');
    const reportObj = {
      ok: true,
      sourceFormat,
      extractionMode: 'raster_ocr_geometry',
      extractionConfidence: analysis.extractionConfidence,
      qualityMetrics: analysis.qualityMetrics,
      ocrEngine: ocr.engine,
      pageId,
      templateId: selectedTemplateId,
      physicalPage,
      sourcePath: sourceRefPath || absImg,
      rawExtractedSha256,
      rawNodeManifest: analysis.rawNodeManifest,
      nodeCount: analysis.stats.nodeCount,
      shapeCount: analysis.stats.shapeCount,
      textSlotCount: analysis.stats.textSlotCount,
      imageSlotCount: analysis.stats.imageSlotCount,
      collapsedGraphicClusters: analysis.stats.collapsedGraphicClusters,
      tableSlotCount: 0,
      extractedMediaCount: 0,
      droppedProductLabelsCount: analysis.stats.droppedProductLabelsCount,
      containerDna: analysis.containerDna,
      warnings,
    };
    writeFileSync(reportPath, JSON.stringify(reportObj, null, 2), 'utf8');

    const referenceSlotsPath = path.join(slideDir, 'reference_slots.json');
    writeFileSync(referenceSlotsPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId,
      sourceFormat,
      extractionMode: 'raster_ocr_geometry',
      extractionConfidence: analysis.extractionConfidence,
      sourcePath: sourceRefPath || absImg,
      physicalPage,
      refTotalChars: analysis.stats.refTotalChars,
      containerDna: analysis.containerDna,
      slots: analysis.referenceSlots,
    }, null, 2), 'utf8');

    return {
      ok: true,
      sourceFormat,
      extractionMode: 'raster_ocr_geometry',
      extractionConfidence: analysis.extractionConfidence,
      qualityMetrics: analysis.qualityMetrics,
      ocrEngine: ocr.engine,
      pageId,
      templateId: selectedTemplateId,
      slideIndex: physicalPage,
      layoutPath: absOutLayout,
      reportPath,
      referenceSlotsPath,
      rawExtractedSha256,
      nodeCount: analysis.stats.nodeCount,
      shapeCount: analysis.stats.shapeCount,
      textSlotCount: analysis.stats.textSlotCount,
      imageSlotCount: analysis.stats.imageSlotCount,
      collapsedGraphicClusters: analysis.stats.collapsedGraphicClusters,
      containerDna: analysis.containerDna,
      warnings,
      nextStep: `Inspect ${reportPath} + YuanMouPPT/refs/${pageId}.png, then run lock-layout --compare.`,
    };
  } finally {
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/**
 * Render a single raster/scanned PDF page at high resolution (optimal for CJK OCR accuracy)
 * and run `extractRasterImageToLayout`.
 */
export function extractRasterPdfPageToLayout({
  pdfPath,
  physicalPage = 1,
  outLayoutPath,
  pageId = 'P01',
  pageType = 'content',
  selectedTemplateId = null,
  deckContract = null,
  recolorAccent = false,
  existingBackdropPath = null,
}) {
  const absPdf = path.resolve(pdfPath);
  const pNum = Math.max(1, Number(physicalPage) || 1);
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ym_raster_pdf_'));
  try {
    const outPrefix = path.join(tmpDir, `page_${pNum}`);
    execFileSync('pdftoppm', ['-png', '-singlefile', '-r', '150', '-f', String(pNum), '-l', String(pNum), absPdf, outPrefix], {
      timeout: 60_000,
      stdio: 'pipe',
    });
    const renderedPng = `${outPrefix}.png`;
    if (!existsSync(renderedPng)) {
      return { ok: false, reason: 'RASTER_RENDER_FAILED', sourceFormat: 'pdf', pageId, templateId: selectedTemplateId, message: `pdftoppm failed to render page ${pNum} of ${absPdf}` };
    }
    const res = extractRasterImageToLayout({
      imagePath: renderedPng,
      outLayoutPath,
      pageId,
      pageType,
      selectedTemplateId,
      deckContract,
      recolorAccent,
      sourceFormat: 'pdf',
      provenance: 'pdf_raster_ocr',
      sourceRefPath: absPdf,
      physicalPage: pNum,
    });
    if (res.ok && existingBackdropPath && existsSync(existingBackdropPath)) {
      res.backdropPath = existingBackdropPath;
    }
    return res;
  } catch (err) {
    return {
      ok: false,
      reason: 'RASTER_RENDER_FAILED',
      sourceFormat: 'pdf',
      pageId,
      templateId: selectedTemplateId,
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

export { decodePng, copyFileSync };
