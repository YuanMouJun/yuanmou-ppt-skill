// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * Pure Browser-Isomorphic Image Dimension & MIME Sniffer + `<a:srcRect>` Crop Math (v2.0.0-beta.1).
 * Uses only `Uint8Array` & `DataView` — zero `node:fs`, zero `Buffer`.
 */

import { base64ToBytes, crc32, sha256Hex, utf8Decode, utf8Encode } from './util/bytes.mjs';
import { deflateRaw, inflateRaw } from './zip/zip.mjs';

/**
 * Fix 5: Pure `Uint8Array` binary header sniffer (`PNG IHDR`, `JPEG SOF0/SOF2/SOF*`, `GIF`, `WebP VP8/VP8L/VP8X`, `SVG`).
 * Returns `{ width, height, ext, contentType }` or `null` if unrecognizable (never fabricates 200x200).
 * @param {Uint8Array} bytes
 */
export function probeImageDimensions(bytes) {
  if (!bytes || bytes.byteLength < 8) return null;
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
  if (b.byteLength >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width > 0 && height > 0) {
      return { width, height, ext: '.png', contentType: 'image/png' };
    }
  }

  // GIF: GIF87a / GIF89a
  if (b.byteLength >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    if (width > 0 && height > 0) {
      return { width, height, ext: '.gif', contentType: 'image/gif' };
    }
  }

  // JPEG: FF D8 ... SOF0..SOF15 (excl. DHT/DAC/JPG)
  if (b.byteLength >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 <= b.byteLength) {
      if (b[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = b[offset + 1];
      if (marker === 0xff) {
        offset++;
        continue;
      }
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        offset += 2;
        continue;
      }
      if (offset + 4 > b.byteLength) break;
      const segLen = view.getUint16(offset + 2, false);
      if (segLen < 2) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 9 <= b.byteLength) {
        const height = view.getUint16(offset + 5, false);
        const width = view.getUint16(offset + 7, false);
        if (width > 0 && height > 0) {
          return { width, height, ext: '.jpg', contentType: 'image/jpeg' };
        }
      }
      offset += 2 + segLen;
    }
  }

  // WebP: RIFF....WEBP (VP8X / VP8 / VP8L)
  if (
    b.byteLength >= 25 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    const chunk = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (chunk === 'VP8X' && b.byteLength >= 30) {
      const width = 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
      const height = 1 + (b[27] | (b[28] << 8) | (b[29] << 16));
      return { width, height, ext: '.webp', contentType: 'image/webp' };
    }
    if (chunk === 'VP8 ' && b.byteLength >= 30) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      if (width > 0 && height > 0) return { width, height, ext: '.webp', contentType: 'image/webp' };
    }
    if (chunk === 'VP8L' && b.byteLength >= 25) {
      const bits = view.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { width, height, ext: '.webp', contentType: 'image/webp' };
    }
  }

  // SVG XML payload
  const headText = utf8Decode(b.subarray(0, Math.min(512, b.byteLength))).trimStart();
  if (headText.startsWith('<svg') || headText.includes('<svg')) {
    const vb = headText.match(/viewBox=["']\s*[-+0-9.]+\s+[-+0-9.]+\s+([0-9.]+)\s+([0-9.]+)/i);
    const wMatch = headText.match(/\bwidth=["']([0-9.]+)/i);
    const hMatch = headText.match(/\bheight=["']([0-9.]+)/i);
    const width = vb ? Number.parseFloat(vb[1]) : wMatch ? Number.parseFloat(wMatch[1]) : null;
    const height = vb ? Number.parseFloat(vb[2]) : hMatch ? Number.parseFloat(hMatch[1]) : null;
    if (width && height) {
      return { width, height, ext: '.svg', contentType: 'image/svg+xml' };
    }
  }

  return null;
}

/**
 * Inspect raw image bytes and extract dimensions & MIME type.
 * @param {Uint8Array} bytes
 * @param {string} [hintExt]
 */
export function inspectImageBytes(bytes, hintExt = '.png') {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const hash = sha256Hex(b);
  const probed = probeImageDimensions(b);
  if (probed) {
    return { ...probed, hash, bytes: b };
  }
  throw new Error(
    `Unable to sniff image dimensions from binary header (len=${b.byteLength}, hint=${hintExt}). Corrupted or unsupported image format.`,
  );
}

/**
 * Decode an in-memory image input (Uint8Array, dataUrl, or inline SVG string).
 */
export function resolveInMemoryImage(input) {
  if (input.bytes) {
    return inspectImageBytes(input.bytes, input.hintExt || '.png');
  }
  if (input.dataUrl) {
    const m = String(input.dataUrl).match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
    if (!m) throw new Error('Invalid dataUrl passed to resolveInMemoryImage');
    const raw = m[2] ? base64ToBytes(m[3]) : utf8Encode(decodeURIComponent(m[3]));
    return inspectImageBytes(raw, input.hintExt || '.png');
  }
  if (input.svg) {
    return inspectImageBytes(utf8Encode(String(input.svg)), '.svg');
  }
  throw new Error('resolveInMemoryImage requires one of: bytes, dataUrl, or svg');
}

function parseCropEdgeFraction(edgeVal, sourceDimPx) {
  if (edgeVal === undefined || edgeVal === null) return 0;
  if (typeof edgeVal === 'number' && Number.isFinite(edgeVal)) {
    return Math.max(0, Math.min(0.95, edgeVal));
  }
  if (typeof edgeVal === 'string') {
    const s = edgeVal.trim().toLowerCase();
    if (s.endsWith('%')) return Math.max(0, Math.min(0.95, Number.parseFloat(s) / 100));
    if (s.endsWith('px') && sourceDimPx > 0) return Math.max(0, Math.min(0.95, Number.parseFloat(s) / sourceDimPx));
    const n = Number.parseFloat(s);
    if (Number.isFinite(n)) return Math.max(0, Math.min(0.95, n));
  }
  return 0;
}

/**
 * Fix 5: Compute final destination frame (px) and OpenXML `<a:srcRect>` (0..100000)
 * for `fit: "contain" | "cover" | "fill" | "stretch"`.
 * Strictly requires real source dimensions (or binary `bytes` header) for `cover`/`contain` —
 * NEVER fabricates 200x200!
 */
export function computeImagePlacementAndCrop({
  sourceWidth,
  sourceHeight,
  bytes,
  frame,
  fit = 'contain',
  crop,
  allowDistort = false,
}) {
  const mode = fit === 'fill' ? 'stretch' : fit;
  if (mode !== 'contain' && mode !== 'cover' && mode !== 'stretch') {
    throw new Error(`Invalid image fit "${fit}". Expected "contain", "cover", or "fill"/"stretch".`);
  }

  let srcW = Number(sourceWidth);
  let srcH = Number(sourceHeight);
  if ((!Number.isFinite(srcW) || srcW <= 0 || !Number.isFinite(srcH) || srcH <= 0) && bytes) {
    const probed = probeImageDimensions(bytes);
    if (probed) {
      srcW = probed.width;
      srcH = probed.height;
    }
  }

  if (mode === 'cover' || mode === 'contain') {
    if (!Number.isFinite(srcW) || srcW <= 0 || !Number.isFinite(srcH) || srcH <= 0) {
      throw new Error(
        `computeImagePlacementAndCrop(fit="${fit}") requires real sourceWidth/sourceHeight or valid image bytes header (refusing silent 200x200 fallback).`,
      );
    }
  } else {
    srcW = Number.isFinite(srcW) && srcW > 0 ? srcW : (frame.width ?? frame.w ?? 1);
    srcH = Number.isFinite(srcH) && srcH > 0 ? srcH : (frame.height ?? frame.h ?? 1);
  }

  const boxLeft = frame.left ?? frame.x ?? 0;
  const boxTop = frame.top ?? frame.y ?? 0;
  const boxW = Math.max(1, frame.width ?? frame.w ?? srcW);
  const boxH = Math.max(1, frame.height ?? frame.h ?? srcH);

  let cropL = parseCropEdgeFraction(crop?.left, srcW);
  let cropR = parseCropEdgeFraction(crop?.right, srcW);
  let cropT = parseCropEdgeFraction(crop?.top, srcH);
  let cropB = parseCropEdgeFraction(crop?.bottom, srcH);

  const effSrcW = Math.max(1, srcW * (1 - cropL - cropR));
  const effSrcH = Math.max(1, srcH * (1 - cropT - cropB));
  const srcAspect = effSrcW / effSrcH;
  const boxAspect = boxW / boxH;

  let drawLeft = boxLeft;
  let drawTop = boxTop;
  let drawWidth = boxW;
  let drawHeight = boxH;

  if (mode === 'contain') {
    const scale = Math.min(boxW / effSrcW, boxH / effSrcH);
    drawWidth = Math.max(1, effSrcW * scale);
    drawHeight = Math.max(1, effSrcH * scale);
    drawLeft = boxLeft + (boxW - drawWidth) / 2;
    drawTop = boxTop + (boxH - drawHeight) / 2;
  } else if (mode === 'cover') {
    if (srcAspect > boxAspect) {
      const keepRatio = boxAspect / srcAspect;
      const extraEach = ((1 - cropL - cropR) * (1 - keepRatio)) / 2;
      cropL += extraEach;
      cropR += extraEach;
    } else if (srcAspect < boxAspect) {
      const keepRatio = srcAspect / boxAspect;
      const extraEach = ((1 - cropT - cropB) * (1 - keepRatio)) / 2;
      cropT += extraEach;
      cropB += extraEach;
    }
  } else if (mode === 'stretch') {
    const distortion = Math.max(srcAspect / boxAspect, boxAspect / srcAspect);
    if (!allowDistort && Math.min(boxW, boxH) >= 24 && distortion > 1.25) {
      throw new Error(
        `Refusing silent ${distortion.toFixed(2)}x aspect distortion on fit="${fit}". Use "contain" or "cover", or allowDistort: true.`,
      );
    }
  }

  return {
    position: {
      left: Number(drawLeft.toFixed(2)),
      top: Number(drawTop.toFixed(2)),
      width: Number(drawWidth.toFixed(2)),
      height: Number(drawHeight.toFixed(2)),
    },
    srcRect: {
      l: Math.round(cropL * 100000),
      t: Math.round(cropT * 100000),
      r: Math.round(cropR * 100000),
      b: Math.round(cropB * 100000),
    },
  };
}

// ============================================================================
// v2.1.0: Pure Browser-Isomorphic PNG Encoder & First-Class Wireframe Placeholders
// Zero `node:zlib`, zero `Buffer`, 100% Web CompressionStream('deflate-raw').
// ============================================================================

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function adler32(bytes) {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function makePngChunk(typeStr, dataBytes) {
  const chunk = new Uint8Array(12 + dataBytes.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, dataBytes.length, false);
  for (let i = 0; i < 4; i++) chunk[4 + i] = typeStr.charCodeAt(i);
  chunk.set(dataBytes, 8);
  const crc = crc32(chunk.subarray(4, 8 + dataBytes.length));
  view.setUint32(8 + dataBytes.length, crc, false);
  return chunk;
}

/**
 * Encode raw RGBA pixel buffer (`Uint8Array` of length `width * height * 4`)
 * into a valid PNG `Uint8Array` using pure Web `CompressionStream('deflate-raw')`
 * + 2-byte zlib header (`0x78 0x01`) + 4-byte Adler-32 trailer.
 *
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba
 * @returns {Promise<Uint8Array>}
 */
export async function encodePngIsomorphic(width, height, rgba) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const rowStride = w * 4;
  const raw = new Uint8Array(h * (rowStride + 1));
  for (let y = 0; y < h; y++) {
    const dstOff = y * (rowStride + 1);
    raw[dstOff] = 0; // filter type 0 (None)
    raw.set(rgba.subarray(y * rowStride, (y + 1) * rowStride), dstOff + 1);
  }

  const deflated = await deflateRaw(raw);
  const zlibBuf = new Uint8Array(2 + deflated.length + 4);
  zlibBuf[0] = 0x78; // CMF: deflate, 32K window
  zlibBuf[1] = 0x01; // FLG: no dict, check bits valid (0x7801 % 31 === 0)
  zlibBuf.set(deflated, 2);
  new DataView(zlibBuf.buffer).setUint32(2 + deflated.length, adler32(raw), false);

  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, w, false);
  ihdrView.setUint32(4, h, false);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 6; // color type RGBA
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const ihdr = makePngChunk('IHDR', ihdrData);
  const idat = makePngChunk('IDAT', zlibBuf);
  const iend = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(PNG_SIG.length + ihdr.length + idat.length + iend.length);
  let off = 0;
  out.set(PNG_SIG, off); off += PNG_SIG.length;
  out.set(ihdr, off); off += ihdr.length;
  out.set(idat, off); off += idat.length;
  out.set(iend, off);
  return out;
}

const BITMAP_FONT_5X7 = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  'X': ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  'x': ['00000', '00000', '10001', '01010', '00100', '01010', '10001'],
  '.': ['00000', '00000', '00000', '00000', '00000', '00100', '00100'],
  '·': ['00000', '00000', '00000', '00100', '00000', '00000', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  'P': ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  'H': ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  'O': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  'T': ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  'I': ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  'M': ['10001', '11011', '10101', '10001', '10001', '10001', '10001'],
  'G': ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

function formatAspectRatioLabel(w, h) {
  const r = w / Math.max(1, h);
  const presets = [
    [16 / 9, '16:9'],
    [9 / 16, '9:16'],
    [4 / 3, '4:3'],
    [3 / 4, '3:4'],
    [3 / 2, '3:2'],
    [2 / 3, '2:3'],
    [1, '1:1'],
    [21 / 9, '21:9'],
  ];
  for (const [val, name] of presets) {
    if (Math.abs(r - val) / val < 0.08) return name;
  }
  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
  const iw = Math.round(w);
  const ih = Math.round(h);
  const g = gcd(iw, ih) || 1;
  const rw = Math.round(iw / g);
  const rh = Math.round(ih / g);
  return rw <= 24 && rh <= 24 ? `${rw}:${rh}` : `${r.toFixed(1)}:1`;
}

function setPixel(rgba, w, h, x, y, r, g, b, a = 255) {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || ix >= w || iy < 0 || iy >= h) return;
  const off = (iy * w + ix) * 4;
  rgba[off] = r;
  rgba[off + 1] = g;
  rgba[off + 2] = b;
  rgba[off + 3] = a;
}

function drawLine(rgba, w, h, x0, y0, x1, y1, color, thickness = 1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
  const half = Math.floor(thickness / 2);
  for (let i = 0; i <= steps; i++) {
    const px = x0 + (dx * i) / steps;
    const py = y0 + (dy * i) / steps;
    for (let oy = -half; oy <= half; oy++) {
      for (let ox = -half; ox <= half; ox++) {
        setPixel(rgba, w, h, px + ox, py + oy, color[0], color[1], color[2], 255);
      }
    }
  }
}

function drawDashedRect(rgba, w, h, x, y, rw, rh, color, dash = 8, gap = 6, thickness = 2) {
  const drawDashedSeg = (sx, sy, ex, ey) => {
    const len = Math.hypot(ex - sx, ey - sy);
    if (len <= 0) return;
    const ux = (ex - sx) / len;
    const uy = (ey - sy) / len;
    for (let d = 0; d < len; d += dash + gap) {
      const dEnd = Math.min(len, d + dash);
      drawLine(rgba, w, h, sx + ux * d, sy + uy * d, sx + ux * dEnd, sy + uy * dEnd, color, thickness);
    }
  };
  drawDashedSeg(x, y, x + rw, y);
  drawDashedSeg(x + rw, y, x + rw, y + rh);
  drawDashedSeg(x + rw, y + rh, x, y + rh);
  drawDashedSeg(x, y + rh, x, y);
}

function drawCircleOutline(rgba, w, h, cx, cy, r, color, thickness = 2) {
  const steps = Math.max(24, Math.round(2 * Math.PI * r));
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    for (let oy = -Math.floor(thickness / 2); oy <= Math.floor(thickness / 2); oy++) {
      for (let ox = -Math.floor(thickness / 2); ox <= Math.floor(thickness / 2); ox++) {
        setPixel(rgba, w, h, px + ox, py + oy, color[0], color[1], color[2], 255);
      }
    }
  }
}

function drawBitmapText(rgba, w, h, text, centerX, topY, scale, color) {
  const chars = String(text).split('');
  const charW = 5 * scale;
  const spacing = 1 * scale;
  const totalW = chars.length * charW + Math.max(0, chars.length - 1) * spacing;
  let curX = Math.round(centerX - totalW / 2);
  for (const ch of chars) {
    const glyph = BITMAP_FONT_5X7[ch] || BITMAP_FONT_5X7[ch.toUpperCase()] || BITMAP_FONT_5X7[' '];
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if (glyph[row][col] === '1') {
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              setPixel(rgba, w, h, curX + col * scale + sx, topY + row * scale + sy, color[0], color[1], color[2], 255);
            }
          }
        }
      }
    }
    curX += charW + spacing;
  }
}

function boxOverlapArea(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  return x2 > x1 && y2 > y1 ? (x2 - x1) * (y2 - y1) : 0;
}

function parseColorToRgbTuple(input) {
  if (!input) return null;
  if (Array.isArray(input) && input.length >= 3) {
    return [Number(input[0]) || 0, Number(input[1]) || 0, Number(input[2]) || 0];
  }
  if (typeof input === 'object' && typeof input.r === 'number' && typeof input.g === 'number' && typeof input.b === 'number') {
    return [Math.round(input.r), Math.round(input.g), Math.round(input.b)];
  }
  if (typeof input === 'string') {
    const m = input.trim().match(/^#?([0-9a-fA-F]{6})$/);
    if (m) {
      const n = parseInt(m[1], 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
  }
  return null;
}

function mixRgbTuple(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] * (1 - k) + b[0] * k),
    Math.round(a[1] * (1 - k) + b[1] * k),
    Math.round(a[2] * (1 - k) + b[2] * k),
  ];
}

/**
 * Generate a native palette-adaptive wireframe placeholder PNG (pure browser-isomorphic).
 * Adapts softly to slide background & deck accent color instead of hardcoded dark slate,
 * and omits noisy dimension ratio text unless explicitly requested.
 *
 * @param {{
 *   width?: number,
 *   height?: number,
 *   dark?: boolean,
 *   label?: string,
 *   showDimensions?: boolean,
 *   themeBgColor?: any,
 *   themeAccentColor?: any,
 *   avoidBoxes?: Array<{ x: number, y: number, w: number, h: number }>,
 * }} opts
 */
export async function generateWireframePlaceholderPng({
  width = 480,
  height = 270,
  dark = false,
  label = '',
  showDimensions = false,
  themeBgColor = null,
  themeAccentColor = null,
  avoidBoxes = [],
}) {
  const reqW = Math.max(48, Math.round(width));
  const reqH = Math.max(48, Math.round(height));
  const downScale = Math.min(1, 720 / Math.max(reqW, reqH));
  const w = Math.max(48, Math.round(reqW * downScale));
  const h = Math.max(48, Math.round(reqH * downScale));

  const bgTuple = parseColorToRgbTuple(themeBgColor);
  const accentTuple = parseColorToRgbTuple(themeAccentColor);
  const effectiveDark = bgTuple
    ? ((0.2126 * bgTuple[0] + 0.7152 * bgTuple[1] + 0.0722 * bgTuple[2]) / 255) < 0.45
    : Boolean(dark);

  let bg;
  let fg;
  let txt;
  if (bgTuple) {
    if (effectiveDark) {
      bg = mixRgbTuple(bgTuple, [255, 255, 255], 0.14);
      fg = accentTuple ? mixRgbTuple(accentTuple, [255, 255, 255], 0.35) : mixRgbTuple(bgTuple, [255, 255, 255], 0.55);
      txt = mixRgbTuple(fg, [255, 255, 255], 0.25);
    } else {
      bg = accentTuple ? mixRgbTuple(bgTuple, accentTuple, 0.06) : mixRgbTuple(bgTuple, [203, 213, 225], 0.18);
      fg = accentTuple ? mixRgbTuple(accentTuple, [148, 163, 184], 0.45) : [148, 163, 184];
      txt = accentTuple ? mixRgbTuple(accentTuple, [71, 85, 105], 0.55) : [100, 116, 139];
    }
  } else if (accentTuple) {
    bg = effectiveDark ? mixRgbTuple(accentTuple, [15, 23, 42], 0.72) : mixRgbTuple([255, 255, 255], accentTuple, 0.07);
    fg = effectiveDark ? mixRgbTuple(accentTuple, [255, 255, 255], 0.42) : mixRgbTuple(accentTuple, [148, 163, 184], 0.45);
    txt = effectiveDark ? mixRgbTuple(fg, [255, 255, 255], 0.25) : mixRgbTuple(accentTuple, [71, 85, 105], 0.55);
  } else {
    bg = effectiveDark ? [38, 44, 58] : [245, 247, 250];
    fg = effectiveDark ? [140, 152, 172] : [156, 168, 186];
    txt = effectiveDark ? [176, 188, 206] : [112, 126, 146];
  }

  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const off = i * 4;
    rgba[off] = bg[0];
    rgba[off + 1] = bg[1];
    rgba[off + 2] = bg[2];
    rgba[off + 3] = 255;
  }

  const margin = Math.max(1, Math.round(Math.min(w, h) * 0.015));
  const rx = margin;
  const ry = margin;
  const rw = Math.max(8, w - margin * 2 - 1);
  const rh = Math.max(8, h - margin * 2 - 1);
  const accentBar = accentTuple
    ? (effectiveDark ? mixRgbTuple(accentTuple, [255, 255, 255], 0.25) : mixRgbTuple(accentTuple, bg, 0.35))
    : fg;
  const borderCol = effectiveDark ? mixRgbTuple(fg, bg, 0.42) : mixRgbTuple(fg, bg, 0.48);

  // ADR-080: Cohesive VI Image Guidance Card — subtle 1px hairline border + 3px VI top accent bar (zero ugly thick dashed wireframes)
  drawLine(rgba, w, h, rx, ry, rx + rw, ry, borderCol, 1);
  drawLine(rgba, w, h, rx + rw, ry, rx + rw, ry + rh, borderCol, 1);
  drawLine(rgba, w, h, rx + rw, ry + rh, rx, ry + rh, borderCol, 1);
  drawLine(rgba, w, h, rx, ry + rh, rx, ry, borderCol, 1);
  const topBarH = Math.min(3, Math.max(2, Math.round(h * 0.022)));
  for (let by = ry; by < Math.min(h, ry + topBarH); by++) {
    drawLine(rgba, w, h, rx, by, rx + rw, by, accentBar, 1);
  }

  const ratioStr = formatAspectRatioLabel(reqW, reqH);
  const explicitAsciiLabel = label && /^[0-9A-Za-z:x·.\-/ ]+$/.test(label.trim()) ? label.trim() : '';
  const dimText = explicitAsciiLabel || (showDimensions ? `${ratioStr} · ${reqW}x${reqH}` : '');

  const iconH = Math.max(14, Math.min(30, Math.round(Math.min(w, h) * 0.16)));
  const textScale = Math.min(w, h) >= 200 ? 2 : 1;
  const blockH = dimText ? (iconH + 8 + 7 * textScale) : iconH;
  const blockW = Math.min(w - margin * 2, Math.max(iconH * 1.4, dimText ? 120 : iconH * 1.4));
  const blockX = (w - blockW) / 2;

  const defaultCenterY = (!dimText && h >= 72) ? h * 0.37 : h * 0.5;
  const candidateCentersY = [
    { name: 'center', cy: defaultCenterY, tieOrder: 0 },
    { name: 'top', cy: Math.max(margin + blockH / 2 + 6, h * 0.24), tieOrder: 1 },
    { name: 'bottom', cy: Math.min(h - margin - blockH / 2 - 6, h * 0.76), tieOrder: 2 },
  ];

  const scaledAvoid = (avoidBoxes || []).map((b) => ({
    x: (b.x ?? 0) * downScale,
    y: (b.y ?? 0) * downScale,
    w: (b.w ?? 0) * downScale,
    h: (b.h ?? 0) * downScale,
  }));

  let bestZone = candidateCentersY[0];
  let bestScore = Infinity;
  for (const cand of candidateCentersY) {
    const rect = { x: blockX, y: cand.cy - blockH / 2, w: blockW, h: blockH };
    let overlap = 0;
    for (const ab of scaledAvoid) overlap += boxOverlapArea(rect, ab);
    if (overlap < bestScore - 1 || (Math.abs(overlap - bestScore) <= 1 && cand.tieOrder < bestZone.tieOrder)) {
      bestScore = overlap;
      bestZone = cand;
    }
  }

  const cx = w / 2;
  const iconTop = Math.round(bestZone.cy - blockH / 2);
  const emblemCol = effectiveDark ? mixRgbTuple(fg, bg, 0.25) : mixRgbTuple(fg, bg, 0.30);
  const isPortraitPhone = reqW / Math.max(1, reqH) < 0.72;

  if (isPortraitPhone) {
    const phW = Math.max(12, Math.round(iconH * 0.58));
    const phH = iconH;
    const px = Math.round(cx - phW / 2);
    const py = iconTop;
    drawLine(rgba, w, h, px, py, px + phW, py, emblemCol, 1);
    drawLine(rgba, w, h, px + phW, py, px + phW, py + phH, emblemCol, 1);
    drawLine(rgba, w, h, px + phW, py + phH, px, py + phH, emblemCol, 1);
    drawLine(rgba, w, h, px, py + phH, px, py, emblemCol, 1);
    drawCircleOutline(rgba, w, h, cx, py + Math.round(phH * 0.5), Math.max(2, Math.round(phW * 0.2)), emblemCol, 1);
  } else {
    // Minimal editorial camera/lens emblem (replaces cartoon mountain wireframe)
    const camW = Math.max(18, Math.round(iconH * 1.28));
    const camH = Math.max(12, Math.round(iconH * 0.86));
    const fx = Math.round(cx - camW / 2);
    const fy = iconTop + Math.round((iconH - camH) / 2);
    drawLine(rgba, w, h, fx, fy, fx + camW, fy, emblemCol, 1);
    drawLine(rgba, w, h, fx + camW, fy, fx + camW, fy + camH, emblemCol, 1);
    drawLine(rgba, w, h, fx + camW, fy + camH, fx, fy + camH, emblemCol, 1);
    drawLine(rgba, w, h, fx, fy + camH, fx, fy, emblemCol, 1);
    drawCircleOutline(rgba, w, h, cx, fy + Math.round(camH * 0.52), Math.max(3, Math.round(camH * 0.24)), emblemCol, 1);
  }

  if (dimText) {
    drawBitmapText(rgba, w, h, dimText, cx, iconTop + iconH + 10, textScale, txt);
  }

  const pngBytes = await encodePngIsomorphic(w, h, rgba);
  return {
    bytes: pngBytes,
    width: w,
    height: h,
    requestedWidth: reqW,
    requestedHeight: reqH,
    aspectLabel: ratioStr,
    bgRgb: bg,
    fgRgb: fg,
    ext: '.png',
    contentType: 'image/png',
    hash: sha256Hex(pngBytes),
    zoneUsed: bestZone.name,
  };
}

/**
 * Sample average relative luminance (0..1) of a region inside an 8-bit RGB/RGBA PNG.
 * Used by `color: "auto"` to compute WCAG-safe foreground text over cover images.
 * Pure browser-isomorphic (uses Web `DecompressionStream('deflate-raw')`).
 *
 * @param {Uint8Array} pngBytes
 * @param {{ x: number, y: number, w: number, h: number }} [relRect] Normalized [0..1]
 * @returns {Promise<number | null>}
 */
export async function sampleImageRegionLuma(pngBytes, relRect = { x: 0, y: 0, w: 1, h: 1 }) {
  try {
    if (!pngBytes || pngBytes.byteLength < 33) return null;
    if (pngBytes[0] !== 0x89 || pngBytes[1] !== 0x50 || pngBytes[2] !== 0x4e || pngBytes[3] !== 0x47) return null;
    const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    const bitDepth = pngBytes[24];
    const colorType = pngBytes[25];
    if (bitDepth !== 8 || (colorType !== 2 && colorType !== 3 && colorType !== 6)) return null;
    const bpp = colorType === 6 ? 4 : (colorType === 2 ? 3 : 1);

    const idatChunks = [];
    let totalIdat = 0;
    let plte = null;
    let off = 8;
    while (off + 12 <= pngBytes.byteLength) {
      const len = view.getUint32(off, false);
      const type = String.fromCharCode(pngBytes[off + 4], pngBytes[off + 5], pngBytes[off + 6], pngBytes[off + 7]);
      if (type === 'IDAT') {
        const slice = pngBytes.subarray(off + 8, off + 8 + len);
        idatChunks.push(slice);
        totalIdat += slice.byteLength;
      } else if (type === 'PLTE') {
        plte = pngBytes.subarray(off + 8, off + 8 + len);
      } else if (type === 'IEND') {
        break;
      }
      off += 12 + len;
    }
    if (totalIdat < 6) return null;
    if (colorType === 3 && (!plte || plte.byteLength < 3)) return null;

    const zlib = new Uint8Array(totalIdat);
    let zOff = 0;
    for (const c of idatChunks) {
      zlib.set(c, zOff);
      zOff += c.byteLength;
    }
    const raw = await inflateRaw(zlib.subarray(2, zlib.byteLength - 4));
    const stride = width * bpp;
    const recon = new Uint8Array(height * stride);

    const paeth = (a, b, c) => {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      if (pa <= pb && pa <= pc) return a;
      if (pb <= pc) return b;
      return c;
    };

    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)];
      const rowIn = y * (stride + 1) + 1;
      const rowOut = y * stride;
      for (let x = 0; x < stride; x++) {
        const val = raw[rowIn + x];
        const left = x >= bpp ? recon[rowOut + x - bpp] : 0;
        const up = y > 0 ? recon[rowOut - stride + x] : 0;
        const upLeft = y > 0 && x >= bpp ? recon[rowOut - stride + x - bpp] : 0;
        let out = val;
        if (filter === 1) out = (val + left) & 0xff;
        else if (filter === 2) out = (val + up) & 0xff;
        else if (filter === 3) out = (val + ((left + up) >> 1)) & 0xff;
        else if (filter === 4) out = (val + paeth(left, up, upLeft)) & 0xff;
        recon[rowOut + x] = out;
      }
    }

    const x0 = Math.max(0, Math.min(width - 1, Math.floor((relRect.x ?? 0) * width)));
    const y0 = Math.max(0, Math.min(height - 1, Math.floor((relRect.y ?? 0) * height)));
    const x1 = Math.max(x0 + 1, Math.min(width, Math.ceil(((relRect.x ?? 0) + (relRect.w ?? 1)) * width)));
    const y1 = Math.max(y0 + 1, Math.min(height, Math.ceil(((relRect.y ?? 0) + (relRect.h ?? 1)) * height)));

    const stepX = Math.max(1, Math.floor((x1 - x0) / 24));
    const stepY = Math.max(1, Math.floor((y1 - y0) / 24));
    let sumLuma = 0;
    let samples = 0;
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    for (let y = y0; y < y1; y += stepY) {
      for (let x = x0; x < x1; x += stepX) {
        const idx = y * stride + x * bpp;
        let r, g, b;
        if (colorType === 3) {
          const pIdx = recon[idx] * 3;
          if (pIdx + 2 >= plte.byteLength) continue;
          r = plte[pIdx];
          g = plte[pIdx + 1];
          b = plte[pIdx + 2];
        } else {
          r = recon[idx];
          g = recon[idx + 1];
          b = recon[idx + 2];
        }
        sumLuma += 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
        samples++;
      }
    }
    return samples > 0 ? sumLuma / samples : null;
  } catch {
    return null;
  }
}
