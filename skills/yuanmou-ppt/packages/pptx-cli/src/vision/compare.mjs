/**
 * Zero-Python Pure-Node Visual Diff, Reference Image Inspector (`inspect-ref`),
 * 3-Band Obstacle-Avoiding Placeholder Generator (`make-placeholder`),
 * Tier-1 & Tier-2 Native PDF 1.4 Multi-Page `compare.pdf` Composer (v2.0.0-alpha.2).
 *
 * Permanently replaces `vision_kernel.py` (1,976L Python/Pillow) with zero npm deps.
 */

import { execFile, spawnSync } from 'node:child_process';
import { deflateSync, inflateSync } from 'node:zlib';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32 } from '../../../pptx-core/src/util/bytes.mjs';

// ---------------------------------------------------------------------------
// Minimal Pure-Node PNG Decoder & Encoder (RGB / RGBA, 8-bit)
// ---------------------------------------------------------------------------

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Decode an 8-bit RGB/RGBA/Grayscale/Palette PNG buffer into `{ width, height, rgba: Uint8Array }`.
 * @param {Uint8Array} buf
 * @returns {{ width: number, height: number, rgba: Uint8Array }}
 */
export function decodePng(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) {
    throw new Error('Not a valid PNG signature');
  }

  let width = 0, height = 0, bitDepth = 8, colorType = 6;
  /** @type {Uint8Array[]} */
  const idatChunks = [];
  /** @type {Uint8Array | null} */
  let palette = null;

  let pos = 8;
  while (pos + 8 <= b.byteLength) {
    const len = view.getUint32(pos, false);
    const type = String.fromCharCode(b[pos + 4], b[pos + 5], b[pos + 6], b[pos + 7]);
    const data = b.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = view.getUint32(pos + 8, false);
      height = view.getUint32(pos + 12, false);
      bitDepth = b[pos + 16];
      colorType = b[pos + 17];
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }

  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bitDepth=${bitDepth} (expected 8)`);
  }

  const totalIdat = idatChunks.reduce((s, c) => s + c.byteLength, 0);
  const joined = new Uint8Array(totalIdat);
  let off = 0;
  for (const c of idatChunks) {
    joined.set(c, off);
    off += c.byteLength;
  }
  const raw = inflateSync(joined);

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);

  let inOff = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[inOff++];
    const rowOff = y * stride;
    for (let x = 0; x < stride; x++) {
      const xVal = raw[inOff++];
      const a = x >= bpp ? recon[rowOff + x - bpp] : 0;
      const bVal = y > 0 ? recon[rowOff - stride + x] : 0;
      const c = x >= bpp && y > 0 ? recon[rowOff - stride + x - bpp] : 0;
      let val;
      if (filter === 0) val = xVal;
      else if (filter === 1) val = (xVal + a) & 0xff;
      else if (filter === 2) val = (xVal + bVal) & 0xff;
      else if (filter === 3) val = (xVal + ((a + bVal) >>> 1)) & 0xff;
      else val = (xVal + paeth(a, bVal, c)) & 0xff;
      recon[rowOff + x] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (colorType === 6) {
      rgba[o] = recon[o];
      rgba[o + 1] = recon[o + 1];
      rgba[o + 2] = recon[o + 2];
      rgba[o + 3] = recon[o + 3];
    } else if (colorType === 2) {
      const s = i * 3;
      rgba[o] = recon[s];
      rgba[o + 1] = recon[s + 1];
      rgba[o + 2] = recon[s + 2];
      rgba[o + 3] = 255;
    } else if (colorType === 0) {
      const v = recon[i];
      rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = 255;
    } else if (colorType === 4) {
      const v = recon[i * 2];
      rgba[o] = v; rgba[o + 1] = v; rgba[o + 2] = v; rgba[o + 3] = recon[i * 2 + 1];
    } else if (colorType === 3 && palette) {
      const idx = recon[i] * 3;
      rgba[o] = palette[idx];
      rgba[o + 1] = palette[idx + 1];
      rgba[o + 2] = palette[idx + 2];
      rgba[o + 3] = 255;
    }
  }

  return { width, height, rgba };
}

function pngChunk(typeStr, data) {
  const out = new Uint8Array(12 + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.byteLength, false);
  for (let i = 0; i < 4; i++) out[4 + i] = typeStr.charCodeAt(i);
  out.set(data, 8);
  const c = crc32(out.subarray(4, 8 + data.byteLength));
  view.setUint32(8 + data.byteLength, c, false);
  return out;
}

/**
 * Encode `{ width, height, rgba }` to a lossless RGBA PNG `Uint8Array`.
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array} rgba
 * @returns {Uint8Array}
 */
export function encodePng(width, height, rgba) {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const stride = width * 4;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (1 + stride) + 1);
  }
  const compressed = deflateSync(raw, { level: 6 });

  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IDAT', compressed);
  const c3 = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.byteLength + c1.byteLength + c2.byteLength + c3.byteLength);
  let p = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, p);
    p += part.byteLength;
  }
  return out;
}

function resizeRgba(img, dstW, dstH) {
  if (img.width === dstW && img.height === dstH) return img.rgba;
  const out = new Uint8Array(dstW * dstH * 4);
  const sx = img.width / dstW;
  const sy = img.height / dstH;
  for (let y = 0; y < dstH; y++) {
    const srcY = Math.min(img.height - 1, Math.floor(y * sy));
    for (let x = 0; x < dstW; x++) {
      const srcX = Math.min(img.width - 1, Math.floor(x * sx));
      const si = (srcY * img.width + srcX) * 4;
      const di = (y * dstW + x) * 4;
      out[di] = img.rgba[si];
      out[di + 1] = img.rgba[si + 1];
      out[di + 2] = img.rgba[si + 2];
      out[di + 3] = img.rgba[si + 3];
    }
  }
  return out;
}

function rgbToHex(r, g, b) {
  const h = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0').toUpperCase();
  return `#${h(r)}${h(g)}${h(b)}`;
}

function parseHexToRgb(hex) {
  const c = String(hex || '#F1F5F9').replace(/^#/, '');
  return {
    r: Number.parseInt(c.slice(0, 2), 16) || 241,
    g: Number.parseInt(c.slice(2, 4), 16) || 245,
    b: Number.parseInt(c.slice(4, 6), 16) || 249,
  };
}

function averagePatchHex(rgba, W, H, x0, y0, pw, ph) {
  let sr = 0, sg = 0, sb = 0, cnt = 0;
  const xEnd = Math.min(W, Math.max(0, Math.round(x0 + pw)));
  const yEnd = Math.min(H, Math.max(0, Math.round(y0 + ph)));
  for (let y = Math.max(0, Math.round(y0)); y < yEnd; y++) {
    for (let x = Math.max(0, Math.round(x0)); x < xEnd; x++) {
      const i = (y * W + x) * 4;
      sr += rgba[i]; sg += rgba[i + 1]; sb += rgba[i + 2]; cnt++;
    }
  }
  if (cnt === 0) return { r: 255, g: 255, b: 255, hex: '#FFFFFF' };
  const r = sr / cnt, g = sg / cnt, b = sb / cnt;
  return { r, g, b, hex: rgbToHex(r, g, b) };
}

const TICK_DIGITS_5X7 = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['01110', '10001', '00001', '00110', '00001', '10001', '01110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

function drawTickLabel(rgba, W, H, label, startX, startY) {
  const s = String(label);
  const pad = 2;
  const bw = s.length * 6 - 1 + pad * 2;
  const bh = 7 + pad * 2;
  for (let dy = 0; dy < bh; dy++) {
    const py = startY + dy;
    if (py < 0 || py >= H) continue;
    for (let dx = 0; dx < bw; dx++) {
      const px = startX + dx;
      if (px < 0 || px >= W) continue;
      const i = (py * W + px) * 4;
      rgba[i] = Math.round(rgba[i] * 0.25 + 15 * 0.75);
      rgba[i + 1] = Math.round(rgba[i + 1] * 0.25 + 23 * 0.75);
      rgba[i + 2] = Math.round(rgba[i + 2] * 0.25 + 42 * 0.75);
      rgba[i + 3] = 255;
    }
  }
  for (let ci = 0; ci < s.length; ci++) {
    const glyph = TICK_DIGITS_5X7[s[ci]];
    if (!glyph) continue;
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if (glyph[r][c] !== '1') continue;
        const px = startX + pad + ci * 6 + c;
        const py = startY + pad + r;
        if (px < 0 || px >= W || py < 0 || py >= H) continue;
        const i = (py * W + px) * 4;
        rgba[i] = 255;
        rgba[i + 1] = 255;
        rgba[i + 2] = 255;
        rgba[i + 3] = 255;
      }
    }
  }
}

/**
 * Decode PNG directly, or auto-transcode `.jpg/.jpeg/.webp/16-bit PNG` via macOS `sips`, `ffmpeg`, or `magick`.
 */
export function loadImageForInspect(imgPath, tmpDir) {
  const raw = readFileSync(imgPath);
  const ext = path.extname(imgPath).toLowerCase();
  let transcoded = false;
  let transcodeTool = null;

  if (ext === '.png') {
    try {
      return { img: decodePng(raw), transcoded, transcodeTool };
    } catch {
      // Fall through to 16-bit / exotic PNG transcode
    }
  }

  mkdirSync(tmpDir, { recursive: true });
  const tmpPng = path.join(tmpDir, `${path.basename(imgPath, ext)}_8bit.png`);
  const candidates = [
    { tool: 'sips', args: ['-s', 'format', 'png', '-s', 'bitsPerSample', '8', imgPath, '--out', tmpPng] },
    { tool: 'ffmpeg', args: ['-y', '-i', imgPath, '-pix_fmt', 'rgba', tmpPng] },
    { tool: 'magick', args: [imgPath, '-depth', '8', `PNG32:${tmpPng}`] },
  ];
  for (const c of candidates) {
    const res = spawnSync(c.tool, c.args, { stdio: 'ignore' });
    if (res.status === 0) {
      try {
        const decoded = decodePng(readFileSync(tmpPng));
        return { img: decoded, transcoded: true, transcodeTool: c.tool };
      } catch {
        // try next converter
      }
    }
  }
  throw new Error(`Unable to decode or transcode reference image (${imgPath}); tried native 8-bit PNG + sips/ffmpeg/magick.`);
}

/**
 * Fix 6 + v2.1.0: Pure-Node Reference Image Inspector (`inspect-ref`).
 *   - Supports `.png` (8-bit native + 16-bit auto-transcode) and `.jpg/.jpeg/.webp` auto-transcode
 *   - Samples 4 corners to derive `slideBgHex`
 *   - Draws `1280x720` 100px ruler grid + `100..1200` / `100..600` bitmap coordinate ticks (`<base>_ruler_1280x720.png`)
 *   - Samples optional `--crops "name:x,y,w,h;..."` regions for dominant hex & gradient hints
 *
 * @param {string} refPngPath
 * @param {string} outDir
 * @param {{ crops?: Array<{ name: string, x: number, y: number, w: number, h: number }> }} [opts]
 */
export function inspectRefImage(refPngPath, outDir, opts = {}) {
  mkdirSync(outDir, { recursive: true });
  const { img, transcoded, transcodeTool } = loadImageForInspect(refPngPath, outDir);
  const W = 1280;
  const H = 720;
  const rgba = resizeRgba(img, W, H);

  // 4-corner 12x12 patch median background sampling
  const corners = [
    averagePatchHex(rgba, W, H, 4, 4, 12, 12),
    averagePatchHex(rgba, W, H, W - 16, 4, 12, 12),
    averagePatchHex(rgba, W, H, 4, H - 16, 12, 12),
    averagePatchHex(rgba, W, H, W - 16, H - 16, 12, 12),
  ];
  const median = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    return (s[1] + s[2]) / 2;
  };
  const slideBgHex = rgbToHex(
    median(corners.map((c) => c.r)),
    median(corners.map((c) => c.g)),
    median(corners.map((c) => c.b)),
  );

  // Draw 100px ruler grid overlay + coordinate tick labels onto 1280x720 canvas
  const rulerRgba = new Uint8Array(rgba);
  const drawGridLine = (x, y, isMajor) => {
    const i = (y * W + x) * 4;
    const alpha = isMajor ? 0.45 : 0.22;
    const gr = isMajor ? 255 : 56;
    const gg = isMajor ? 59 : 189;
    const gb = isMajor ? 48 : 248;
    rulerRgba[i] = Math.round(rulerRgba[i] * (1 - alpha) + gr * alpha);
    rulerRgba[i + 1] = Math.round(rulerRgba[i + 1] * (1 - alpha) + gg * alpha);
    rulerRgba[i + 2] = Math.round(rulerRgba[i + 2] * (1 - alpha) + gb * alpha);
    rulerRgba[i + 3] = 255;
  };
  for (let x = 0; x < W; x += 50) {
    const isMajor = x % 100 === 0;
    for (let y = 0; y < H; y++) drawGridLine(x, y, isMajor);
  }
  for (let y = 0; y < H; y += 50) {
    const isMajor = y % 100 === 0;
    for (let x = 0; x < W; x++) drawGridLine(x, y, isMajor);
  }
  for (let x = 100; x <= 1200; x += 100) {
    drawTickLabel(rulerRgba, W, H, String(x), x + 2, 4);
  }
  for (let y = 100; y <= 600; y += 100) {
    drawTickLabel(rulerRgba, W, H, String(y), 4, y + 2);
  }

  const base = path.basename(refPngPath, path.extname(refPngPath));
  const rulerPngPath = path.join(outDir, `${base}_ruler_1280x720.png`);
  writeFileSync(rulerPngPath, encodePng(W, H, rulerRgba));

  // Optional crop color & gradient sampling
  const cropReports = (opts.crops || []).map((c) => {
    const avg = averagePatchHex(rgba, W, H, c.x, c.y, c.w, c.h);
    const topEdge = averagePatchHex(rgba, W, H, c.x, c.y, c.w, Math.max(4, c.h * 0.15));
    const botEdge = averagePatchHex(rgba, W, H, c.x, c.y + c.h * 0.85, c.w, Math.max(4, c.h * 0.15));
    const deltaV = Math.hypot(topEdge.r - botEdge.r, topEdge.g - botEdge.g, topEdge.b - botEdge.b);
    return {
      name: c.name,
      rect: { x: c.x, y: c.y, w: c.w, h: c.h },
      dominantHex: avg.hex,
      gradientHint: {
        isGradient: deltaV > 18,
        startHex: topEdge.hex,
        endHex: botEdge.hex,
        delta: Math.round(deltaV * 10) / 10,
      },
    };
  });

  return {
    sourcePath: path.resolve(refPngPath),
    originalSize: { width: img.width, height: img.height },
    normalizedSize: { width: W, height: H },
    transcoded,
    transcodeTool,
    hasCoordinateTicks: true,
    slideBgHex,
    cornerHexes: corners.map((c) => c.hex),
    rulerPngPath,
    crops: cropReports,
  };
}

/**
 * Fix 6: 3-Band Obstacle-Avoiding Placeholder PNG Generator (`make-placeholder`).
 * Picks the clearest vertical band among Top (6%..35%), Mid (32%..68%), Bottom (65%..94%)
 * against normalized `avoidBoxes` (`[{ x, y, w, h }]` in pixel coordinates).
 */
export function makePlaceholderPng({ width = 480, height = 320, outPath, bgHex = '#E2E8F0', accentHex = '#64748B', avoidBoxes = [] }) {
  const W = Math.max(32, Math.round(width));
  const H = Math.max(32, Math.round(height));
  const bg = parseHexToRgb(bgHex);
  const acc = parseHexToRgb(accentHex);

  const bands = [
    { name: 'top', y1: Math.round(H * 0.06), y2: Math.round(H * 0.35) },
    { name: 'mid', y1: Math.round(H * 0.32), y2: Math.round(H * 0.68) },
    { name: 'bottom', y1: Math.round(H * 0.65), y2: Math.round(H * 0.94) },
  ];

  const bandOverlap = (band) => {
    let total = 0;
    for (const b of avoidBoxes) {
      const oy = Math.max(0, Math.min(band.y2, b.y + b.h) - Math.max(band.y1, b.y));
      const ox = Math.max(0, Math.min(W, b.x + b.w) - Math.max(0, b.x));
      total += ox * oy;
    }
    return total;
  };

  let chosenBand = bands[1]; // default mid
  let minOverlap = Infinity;
  for (const band of bands) {
    const ov = bandOverlap(band);
    if (ov < minOverlap) {
      minOverlap = ov;
      chosenBand = band;
    }
  }

  const rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const isBorder = x < 2 || x >= W - 2 || y < 2 || y >= H - 2;
      const isFocalBar =
        y >= chosenBand.y1 + Math.round((chosenBand.y2 - chosenBand.y1) * 0.42) &&
        y <= chosenBand.y1 + Math.round((chosenBand.y2 - chosenBand.y1) * 0.58) &&
        x >= Math.round(W * 0.25) &&
        x <= Math.round(W * 0.75);
      if (isBorder || isFocalBar) {
        rgba[i] = acc.r; rgba[i + 1] = acc.g; rgba[i + 2] = acc.b; rgba[i + 3] = 255;
      } else {
        rgba[i] = bg.r; rgba[i + 1] = bg.g; rgba[i + 2] = bg.b; rgba[i + 3] = 255;
      }
    }
  }

  mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  writeFileSync(outPath, encodePng(W, H, rgba));
  return {
    outPath: path.resolve(outPath),
    width: W,
    height: H,
    chosenBand: chosenBand.name,
    bandBoundsY: [chosenBand.y1, chosenBand.y2],
    avoidBoxesCount: avoidBoxes.length,
  };
}

function sobelEdges(rgba, w, h) {
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    gray[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  }
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx =
        -gray[i - w - 1] + gray[i - w + 1] -
        2 * gray[i - 1] + 2 * gray[i + 1] -
        gray[i + w - 1] + gray[i + w + 1];
      const gy =
        -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1] +
        gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1];
      mag[i] = Math.min(255, Math.hypot(gx, gy) / 4);
    }
  }
  return mag;
}

/**
 * Compare reference PNG vs rendered PNG in pure Node.js.
 */
export function compareSlidePngs(refPngPath, outPngPath, artifactsDir) {
  const refImg = decodePng(readFileSync(refPngPath));
  const outImg = decodePng(readFileSync(outPngPath));
  const W = outImg.width;
  const H = outImg.height;
  const refRgba = resizeRgba(refImg, W, H);
  const outRgba = outImg.rgba;

  const eRef = sobelEdges(refRgba, W, H);
  const eOut = sobelEdges(outRgba, W, H);
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < W * H; i++) {
    dot += eRef[i] * eOut[i];
    normA += eRef[i] * eRef[i];
    normB += eOut[i] * eOut[i];
  }
  const edgeSimilarity = normA > 0 && normB > 0
    ? Math.round((dot / (Math.sqrt(normA) * Math.sqrt(normB))) * 10000) / 10000
    : 1;

  const GRID_COLS = 8;
  const GRID_ROWS = 6;
  const gridDiff = new Float64Array(GRID_COLS * GRID_ROWS);
  const gridCount = new Uint32Array(GRID_COLS * GRID_ROWS);

  const heatRgba = new Uint8Array(W * H * 4);
  const xrayRgba = new Uint8Array(W * H * 4);
  let totalDelta = 0;

  for (let y = 0; y < H; y++) {
    const gr = Math.min(GRID_ROWS - 1, Math.floor((y * GRID_ROWS) / H));
    for (let x = 0; x < W; x++) {
      const gc = Math.min(GRID_COLS - 1, Math.floor((x * GRID_COLS) / W));
      const i = (y * W + x) * 4;
      const dr = Math.abs(refRgba[i] - outRgba[i]);
      const dg = Math.abs(refRgba[i + 1] - outRgba[i + 1]);
      const db = Math.abs(refRgba[i + 2] - outRgba[i + 2]);
      const delta = (dr + dg + db) / 3;
      totalDelta += delta;

      const cellIdx = gr * GRID_COLS + gc;
      gridDiff[cellIdx] += delta;
      gridCount[cellIdx]++;

      const baseR = outRgba[i] * 0.35;
      const baseG = outRgba[i + 1] * 0.35;
      const baseB = outRgba[i + 2] * 0.35;
      const heat = Math.min(1, delta / 64);
      heatRgba[i] = Math.min(255, Math.round(baseR + 255 * heat));
      heatRgba[i + 1] = Math.min(255, Math.round(baseG + 80 * heat * (1 - heat)));
      heatRgba[i + 2] = Math.round(baseB);
      heatRgba[i + 3] = 255;

      xrayRgba[i] = (refRgba[i] + outRgba[i]) >>> 1;
      xrayRgba[i + 1] = (refRgba[i + 1] + outRgba[i + 1]) >>> 1;
      xrayRgba[i + 2] = (refRgba[i + 2] + outRgba[i + 2]) >>> 1;
      xrayRgba[i + 3] = 255;
    }
  }

  const meanPixelDelta = Math.round((totalDelta / (W * H)) * 100) / 100;

  const cells = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const idx = r * GRID_COLS + c;
      cells.push({
        row: r,
        col: c,
        meanDelta: gridCount[idx] > 0 ? Math.round((gridDiff[idx] / gridCount[idx]) * 100) / 100 : 0,
      });
    }
  }
  cells.sort((a, b) => b.meanDelta - a.meanDelta);
  const top2Hotspots = cells.slice(0, 2);

  const artifacts = {};
  if (artifactsDir) {
    mkdirSync(artifactsDir, { recursive: true });
    const base = path.basename(outPngPath, '.png');
    const heatPath = path.join(artifactsDir, `${base}_heatmap.png`);
    const xrayPath = path.join(artifactsDir, `${base}_xray50.png`);
    writeFileSync(heatPath, encodePng(W, H, heatRgba));
    writeFileSync(xrayPath, encodePng(W, H, xrayRgba));
    artifacts.heatmapPath = heatPath;
    artifacts.xrayPath = xrayPath;

    const cellW = Math.floor(W / GRID_COLS);
    const cellH = Math.floor(H / GRID_ROWS);
    artifacts.hotspotZoomPaths = top2Hotspots.map((hs, idx) => {
      const sx = hs.col * cellW;
      const sy = hs.row * cellH;
      const cropW = Math.min(cellW, W - sx);
      const cropH = Math.min(cellH, H - sy);
      const zoomW = cropW * 2;
      const zoomH = cropH * 2;
      const gap = 8;
      const canvasW = zoomW * 2 + gap;
      const canvas = new Uint8Array(canvasW * zoomH * 4);
      for (let y = 0; y < zoomH; y++) {
        const srcY = sy + Math.floor(y / 2);
        for (let x = 0; x < zoomW; x++) {
          const srcX = sx + Math.floor(x / 2);
          const si = (srcY * W + srcX) * 4;
          const li = (y * canvasW + x) * 4;
          const ri = (y * canvasW + (zoomW + gap + x)) * 4;
          canvas[li] = refRgba[si]; canvas[li + 1] = refRgba[si + 1]; canvas[li + 2] = refRgba[si + 2]; canvas[li + 3] = 255;
          canvas[ri] = outRgba[si]; canvas[ri + 1] = outRgba[si + 1]; canvas[ri + 2] = outRgba[si + 2]; canvas[ri + 3] = 255;
        }
      }
      const p = path.join(artifactsDir, `${base}_hotspot${idx + 1}_r${hs.row}c${hs.col}_2x.png`);
      writeFileSync(p, encodePng(canvasW, zoomH, canvas));
      return p;
    });
  }

  return { edgeSimilarity, meanPixelDelta, top2Hotspots, artifacts };
}

/**
 * Pure-Node Zero-Dependency PDF 1.4 Multi-Page Image Deck Composer (`compare.pdf`).
 */
export function buildComparePdf(pages, outPdfPath) {
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  const pageObjNums = [];
  const pagesObjPlaceholderIdx = addObj('') - 1;

  const embedPngAsXObj = (pngPath) => {
    const img = decodePng(readFileSync(pngPath));
    const targetW = Math.min(960, img.width);
    const targetH = Math.round((img.height * targetW) / img.width);
    const rgba = resizeRgba(img, targetW, targetH);
    const rgb = new Uint8Array(targetW * targetH * 3);
    for (let i = 0, j = 0; i < rgba.byteLength; i += 4, j += 3) {
      rgb[j] = rgba[i];
      rgb[j + 1] = rgba[i + 1];
      rgb[j + 2] = rgba[i + 2];
    }
    const flate = deflateSync(rgb, { level: 6 });
    const header = `<< /Type /XObject /Subtype /Image /Width ${targetW} /Height ${targetH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${flate.byteLength} >>\nstream\n`;
    const footer = '\nendstream';
    const objNum = addObj({ header, stream: flate, footer });
    return { objNum, width: targetW, height: targetH };
  };

  for (const page of pages) {
    const hasRef = Boolean(page.refPng);
    const pageW = hasRef ? 1190 : 842;
    const pageH = 520;
    const margin = 24;

    const xObjs = [];
    const drawOps = [];

    if (hasRef) {
      const colW = (pageW - margin * 3) / 2;
      const refX = embedPngAsXObj(page.refPng);
      const outX = embedPngAsXObj(page.renderedPng);
      const h1 = Math.min(pageH - margin * 2, (colW * refX.height) / refX.width);
      const h2 = Math.min(pageH - margin * 2, (colW * outX.height) / outX.width);
      xObjs.push(`/Im1 ${refX.objNum} 0 R`, `/Im2 ${outX.objNum} 0 R`);
      drawOps.push(`q ${colW.toFixed(1)} 0 0 ${h1.toFixed(1)} ${margin} ${(pageH - margin - h1).toFixed(1)} cm /Im1 Do Q`);
      drawOps.push(`q ${colW.toFixed(1)} 0 0 ${h2.toFixed(1)} ${(margin * 2 + colW).toFixed(1)} ${(pageH - margin - h2).toFixed(1)} cm /Im2 Do Q`);
    } else {
      const outX = embedPngAsXObj(page.renderedPng);
      const maxW = pageW - margin * 2;
      const maxH = pageH - margin * 2;
      const scale = Math.min(maxW / outX.width, maxH / outX.height);
      const dw = outX.width * scale;
      const dh = outX.height * scale;
      const dx = (pageW - dw) / 2;
      const dy = (pageH - dh) / 2;
      xObjs.push(`/Im1 ${outX.objNum} 0 R`);
      drawOps.push(`q ${dw.toFixed(1)} 0 0 ${dh.toFixed(1)} ${dx.toFixed(1)} ${dy.toFixed(1)} cm /Im1 Do Q`);
    }

    const contentStr = drawOps.join('\n');
    const contentNum = addObj(`<< /Length ${Buffer.byteLength(contentStr, 'ascii')} >>\nstream\n${contentStr}\nendstream`);
    const pageNum = addObj(
      `<< /Type /Page /Parent 1 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << ${xObjs.join(' ')} >> >> /Contents ${contentNum} 0 R >>`,
    );
    pageObjNums.push(pageNum);
  }

  objects[pagesObjPlaceholderIdx] = `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>`;
  const catalogNum = addObj(`<< /Type /Catalog /Pages 1 0 R >>`);

  return writePdfObjects(objects, catalogNum, outPdfPath, pages.length);
}

/**
 * ADR-058 (P0-4 Tier-2 Fallback): Build a clean full-bleed 16:9 client-deliverable PDF
 * (`960 x 540 pt`, zero compare margins) from per-slide rendered PNGs when LibreOffice is unavailable.
 */
export function buildClean16x9Pdf(renderedPngPaths, outPdfPath, opts = {}) {
  const validPngs = (renderedPngPaths || []).filter((p) => p && existsSync(p));
  if (validPngs.length === 0) {
    throw new Error('buildClean16x9Pdf requires at least one existing rendered PNG.');
  }
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };
  const pageObjNums = [];
  const pagesObjPlaceholderIdx = addObj('') - 1;
  const pageW = Number(opts.pageW) || 960;
  const pageH = Number(opts.pageH) || 540;
  const maxWidthPx = Number(opts.maxWidthPx) || 1280;

  for (const pngPath of validPngs) {
    const img = decodePng(readFileSync(pngPath));
    const targetW = Math.min(maxWidthPx, img.width);
    const targetH = Math.max(1, Math.round((img.height * targetW) / img.width));
    const rgba = resizeRgba(img, targetW, targetH);
    const rgb = new Uint8Array(targetW * targetH * 3);
    for (let i = 0, j = 0; i < rgba.byteLength; i += 4, j += 3) {
      rgb[j] = rgba[i];
      rgb[j + 1] = rgba[i + 1];
      rgb[j + 2] = rgba[i + 2];
    }
    const flate = deflateSync(rgb, { level: 6 });
    const header = `<< /Type /XObject /Subtype /Image /Width ${targetW} /Height ${targetH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${flate.byteLength} >>\nstream\n`;
    const objNum = addObj({ header, stream: flate, footer: '\nendstream' });

    const scale = Math.min(pageW / targetW, pageH / targetH);
    const dw = targetW * scale;
    const dh = targetH * scale;
    const dx = (pageW - dw) / 2;
    const dy = (pageH - dh) / 2;
    const contentStr = `q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${dx.toFixed(2)} ${dy.toFixed(2)} cm /Im1 Do Q`;
    const contentNum = addObj(`<< /Length ${Buffer.byteLength(contentStr, 'ascii')} >>\nstream\n${contentStr}\nendstream`);
    const pageNum = addObj(
      `<< /Type /Page /Parent 1 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im1 ${objNum} 0 R >> >> /Contents ${contentNum} 0 R >>`,
    );
    pageObjNums.push(pageNum);
  }

  objects[pagesObjPlaceholderIdx] = `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>`;
  const catalogNum = addObj(`<< /Type /Catalog /Pages 1 0 R >>`);
  return writePdfObjects(objects, catalogNum, outPdfPath, validPngs.length);
}

/**
 * Fix 8: Valid pure-JS PDF 1.4 fallback when Tier-1 LibreOffice is unavailable,
 * embedding `[Tier-2 APPROXIMATE-PREVIEW]` banner & per-slide vector bounding-box schematic
 * so `verify --pdf` never crashes or returns null.
 */
export function buildTier2FallbackComparePdf(resolvedDeck, outPdfPath, opts = {}) {
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };
  const pageObjNums = [];
  const pagesObjPlaceholderIdx = addObj('') - 1;
  const fontObjNum = addObj(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`);

  const pdfEsc = (s) => String(s || '').replace(/[^\x20-\x7E]/g, '?').replace(/[()\\]/g, '\\$&');
  const pageW = 842;
  const pageH = 520;
  const scale = Math.min((pageW - 60) / resolvedDeck.widthPx, (pageH - 90) / resolvedDeck.heightPx);
  const ox = (pageW - resolvedDeck.widthPx * scale) / 2;
  const oy = 30;

  for (const slide of resolvedDeck.slides) {
    const ops = [];
    // Header text
    ops.push(`BT /F1 11 Tf 30 ${pageH - 28} Td (Yuanmou PPT v2.0 [Tier-2 APPROXIMATE-PREVIEW] - Slide ${slide.slideIndex} / ${resolvedDeck.slides.length} - Nodes: ${slide.nodes.length}) Tj ET`);
    if (opts.tier1Reason) {
      ops.push(`BT /F1 8 Tf 30 ${pageH - 42} Td (Tier-1 fallback: ${pdfEsc(String(opts.tier1Reason).slice(0, 96))}) Tj ET`);
    }
    // Slide border
    ops.push(`0.8 0.84 0.9 RG 1 w ${ox.toFixed(1)} ${oy.toFixed(1)} ${(resolvedDeck.widthPx * scale).toFixed(1)} ${(resolvedDeck.heightPx * scale).toFixed(1)} re S`);
    // Vector node outlines
    for (const n of slide.nodes) {
      const rx = ox + n.box.xPx * scale;
      const ry = oy + (resolvedDeck.heightPx - n.box.yPx - n.box.hPx) * scale;
      const rw = Math.max(1, n.box.wPx * scale);
      const rh = Math.max(1, n.box.hPx * scale);
      if (n.fill?.kind === 'solid' && n.fill.color) {
        const c = n.fill.color;
        ops.push(`${(c.r / 255).toFixed(2)} ${(c.g / 255).toFixed(2)} ${(c.b / 255).toFixed(2)} rg ${rx.toFixed(1)} ${ry.toFixed(1)} ${rw.toFixed(1)} ${rh.toFixed(1)} re f`);
      } else {
        ops.push(`0.4 0.5 0.6 RG 0.5 w ${rx.toFixed(1)} ${ry.toFixed(1)} ${rw.toFixed(1)} ${rh.toFixed(1)} re S`);
      }
    }

    const contentStr = ops.join('\n');
    const contentNum = addObj(`<< /Length ${Buffer.byteLength(contentStr, 'ascii')} >>\nstream\n${contentStr}\nendstream`);
    const pageNum = addObj(
      `<< /Type /Page /Parent 1 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> /Contents ${contentNum} 0 R >>`,
    );
    pageObjNums.push(pageNum);
  }

  objects[pagesObjPlaceholderIdx] = `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>`;
  const catalogNum = addObj(`<< /Type /Catalog /Pages 1 0 R >>`);
  return writePdfObjects(objects, catalogNum, outPdfPath, resolvedDeck.slides.length);
}

function writePdfObjects(objects, catalogNum, outPdfPath, pageCount) {
  const chunks = [Buffer.from('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n', 'binary')];
  let byteOffset = chunks[0].byteLength;
  const offsets = [0];

  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteOffset);
    const head = Buffer.from(`${i + 1} 0 obj\n`, 'ascii');
    chunks.push(head);
    byteOffset += head.byteLength;

    const body = objects[i];
    if (typeof body === 'string') {
      const b = Buffer.from(`${body}\nendobj\n`, 'ascii');
      chunks.push(b);
      byteOffset += b.byteLength;
    } else {
      const h = Buffer.from(body.header, 'ascii');
      const s = Buffer.from(body.stream.buffer, body.stream.byteOffset, body.stream.byteLength);
      const f = Buffer.from(`${body.footer}\nendobj\n`, 'ascii');
      chunks.push(h, s, f);
      byteOffset += h.byteLength + s.byteLength + f.byteLength;
    }
  }

  const xrefOffset = byteOffset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i <= objects.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root ${catalogNum} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xrefLines.join('') + trailer, 'ascii'));

  mkdirSync(path.dirname(path.resolve(outPdfPath)), { recursive: true });
  writeFileSync(outPdfPath, Buffer.concat(chunks));
  return { outPdfPath: path.resolve(outPdfPath), pageCount };
}

/**
 * Arch 4: Compose a side-by-side PNG compare sheet (work/qa/compare_sheet_XX.png)
 * for cold-start multimodal blind evaluation (ref PNG on left + rendered PNG on right,
 * or standalone rendered PNG when no ref exists).
 */
export function buildCompareSheetPng({ refPngPath, renderedPngPath, outPath }) {
  const outImg = decodePng(readFileSync(renderedPngPath));
  const cellW = Math.min(960, outImg.width);
  const cellH = Math.max(1, Math.round((outImg.height * cellW) / outImg.width));
  const outRgba = resizeRgba(outImg, cellW, cellH);

  let finalW = cellW;
  let finalH = cellH;
  let canvas;

  if (refPngPath) {
    const refImg = decodePng(readFileSync(refPngPath));
    const refRgba = resizeRgba(refImg, cellW, cellH);
    const gap = 16;
    finalW = cellW * 2 + gap;
    finalH = cellH;
    canvas = new Uint8Array(finalW * finalH * 4);
    for (let i = 0; i < finalW * finalH; i++) {
      canvas[i * 4] = 15; canvas[i * 4 + 1] = 23; canvas[i * 4 + 2] = 42; canvas[i * 4 + 3] = 255;
    }
    for (let y = 0; y < cellH; y++) {
      canvas.set(refRgba.subarray(y * cellW * 4, (y + 1) * cellW * 4), y * finalW * 4);
      canvas.set(outRgba.subarray(y * cellW * 4, (y + 1) * cellW * 4), (y * finalW + cellW + gap) * 4);
    }
  } else {
    canvas = outRgba;
  }

  const pngBytes = encodePng(finalW, finalH, canvas);
  mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  writeFileSync(outPath, pngBytes);
  return { outPath: path.resolve(outPath), width: finalW, height: finalH, bytes: pngBytes };
}

function decodeAnyImageToRgba(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  const raw = readFileSync(filePath);
  if (raw.length >= 8 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47) {
    try {
      return decodePng(raw);
    } catch {
      return null;
    }
  }
  const tmpPng = path.join(os.tmpdir(), `ym_cs_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.png`);
  try {
    const sips = spawnSync('sips', ['-s', 'format', 'png', '-Z', '360', filePath, '--out', tmpPng], { stdio: 'pipe', timeout: 8000 });
    if (sips.status === 0 && existsSync(tmpPng)) {
      return decodePng(readFileSync(tmpPng));
    }
    const ff = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', filePath, '-vf', 'scale=360:-1', '-frames:v', '1', tmpPng], { stdio: 'pipe', timeout: 8000 });
    if (ff.status === 0 && existsSync(tmpPng)) {
      return decodePng(readFileSync(tmpPng));
    }
  } catch {
    // Graceful fallback
  } finally {
    if (existsSync(tmpPng)) {
      try { unlinkSync(tmpPng); } catch { /* ignore */ }
    }
  }
  return null;
}

/**
 * ADR-019 (M0 Intake): Compose 4x4 labeled PNG contact sheets (`work/asset_contact_sheet_N.png`)
 * so M0 can visually screen dirty/watermarked/subtitle images in 1-2 reads and tag `usable: false`.
 */
export function buildAssetContactSheets(assets = [], outDir, opts = {}) {
  if (!Array.isArray(assets) || assets.length === 0) return [];
  const count = assets.length;
  const autoCols = count <= 6 ? 2 : (count <= 18 ? 3 : 4);
  const autoRows = count <= 6 ? 2 : (count <= 18 ? 3 : 4);
  const cols = Math.max(1, Math.min(6, Number(opts.cols) || autoCols));
  const rows = Math.max(1, Math.min(6, Number(opts.rows) || autoRows));
  const perSheet = cols * rows;
  const autoCellW = cols <= 2 ? 540 : (cols === 3 ? 420 : 360);
  const autoCellH = cols <= 2 ? 360 : (cols === 3 ? 280 : 240);
  const cellW = Number(opts.cellW) || autoCellW;
  const cellH = Number(opts.cellH) || autoCellH;
  const headerH = 24;
  const gap = 12;
  const pad = 12;

  const filePrefix = String(opts.filePrefix || 'asset_contact_sheet').replace(/[^a-zA-Z0-9_-]/g, '_');
  const startIndex = Math.max(1, Number(opts.startIndex) || 1);
  mkdirSync(path.resolve(outDir), { recursive: true });
  const sheets = [];

  for (let start = 0; start < assets.length; start += perSheet) {
    const slice = assets.slice(start, start + perSheet);
    const sheetIdx = Math.floor(start / perSheet) + 1;
    const activeRows = Math.ceil(slice.length / cols);
    const W = pad * 2 + cols * cellW + (cols - 1) * gap;
    const H = pad * 2 + activeRows * (cellH + headerH) + (activeRows - 1) * gap;
    const canvas = new Uint8Array(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      canvas[i * 4] = 15; canvas[i * 4 + 1] = 23; canvas[i * 4 + 2] = 42; canvas[i * 4 + 3] = 255;
    }

    const assetIds = [];
    for (let idx = 0; idx < slice.length; idx++) {
      const a = slice[idx];
      assetIds.push(a.id);
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const x0 = pad + c * (cellW + gap);
      const y0 = pad + r * (cellH + headerH + gap);

      // Header bar for asset index
      for (let yy = y0; yy < y0 + headerH; yy++) {
        for (let xx = x0; xx < x0 + cellW; xx++) {
          const off = (yy * W + xx) * 4;
          canvas[off] = 30; canvas[off + 1] = 41; canvas[off + 2] = 59; canvas[off + 3] = 255;
        }
      }
      const numTag = String(a.id || idx + 1).replace(/[^0-9]/g, '') || String(start + idx + 1);
      drawTickLabel(canvas, W, H, numTag, x0 + 8, y0 + 7);

      // Image thumbnail area (aspect-preserving contain centered)
      const imgY0 = y0 + headerH;
      for (let yy = imgY0; yy < imgY0 + cellH; yy++) {
        for (let xx = x0; xx < x0 + cellW; xx++) {
          const off = (yy * W + xx) * 4;
          canvas[off] = 51; canvas[off + 1] = 65; canvas[off + 2] = 85; canvas[off + 3] = 255;
        }
      }
      const decoded = decodeAnyImageToRgba(a.path);
      if (decoded && decoded.width > 0 && decoded.height > 0) {
        const scale = Math.min(cellW / decoded.width, cellH / decoded.height);
        const tw = Math.max(1, Math.round(decoded.width * scale));
        const th = Math.max(1, Math.round(decoded.height * scale));
        const ox = x0 + Math.floor((cellW - tw) / 2);
        const oy = imgY0 + Math.floor((cellH - th) / 2);
        const resized = resizeRgba(decoded, tw, th);
        for (let yy = 0; yy < th; yy++) {
          const dstOff = ((oy + yy) * W + ox) * 4;
          canvas.set(resized.subarray(yy * tw * 4, (yy + 1) * tw * 4), dstOff);
        }
      }
    }

    const num = startIndex + sheetIdx - 1;
    const outPath = path.resolve(outDir, `${filePrefix}_${num}.png`);
    const bytes = encodePng(W, H, canvas);
    writeFileSync(outPath, bytes);
    sheets.push({
      sheetIndex: num,
      path: outPath,
      width: W,
      height: H,
      assetIds,
    });
  }
  return sheets;
}

/**
 * ADR-026: Generic pure-JS row-based thumbnail grid stitcher (zero npm deps, zero Python).
 * Powers BOTH:
 *   - 3-Style Cohesive Visual Shell Trio (`shell_A..C.png` & combined `shell_trio.png`: rows of [Cover | Section | Ending])
 *   - M2 Selection Board Pre-Audit Contact Sheets (`board_audit_sheet_N.png`: 4 pages × 3 candidate cards per sheet)
 *
 * @param {{
 *   rows: Array<{ rowLabel?: string, items: Array<{ label?: string, path?: string | null }> }>,
 *   outPath: string,
 *   cellW?: number,
 *   cellH?: number,
 * }} opts
 */
export function buildLabeledRowGridPng({ rows = [], outPath, cellW = 320, cellH = 180 }) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const maxCols = Math.max(1, ...rows.map((r) => (Array.isArray(r?.items) ? r.items.length : 0)));
  const cw = Math.max(80, Number(cellW) || 320);
  const ch = Math.max(45, Number(cellH) || 180);
  const headerH = 22;
  const gap = 10;
  const pad = 12;

  const W = pad * 2 + maxCols * cw + (maxCols - 1) * gap;
  const H = pad * 2 + rows.length * (ch + headerH) + (rows.length - 1) * gap;
  const canvas = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    canvas[i * 4] = 15; canvas[i * 4 + 1] = 23; canvas[i * 4 + 2] = 42; canvas[i * 4 + 3] = 255;
  }

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx];
    const items = Array.isArray(row?.items) ? row.items : [];
    const y0 = pad + rIdx * (ch + headerH + gap);

    for (let cIdx = 0; cIdx < items.length; cIdx++) {
      const it = items[cIdx];
      const x0 = pad + cIdx * (cw + gap);
      // Header bar
      for (let yy = y0; yy < y0 + headerH; yy++) {
        for (let xx = x0; xx < x0 + cw; xx++) {
          const off = (yy * W + xx) * 4;
          canvas[off] = cIdx === 0 ? 51 : 30;
          canvas[off + 1] = cIdx === 0 ? 65 : 41;
          canvas[off + 2] = cIdx === 0 ? 85 : 59;
          canvas[off + 3] = 255;
        }
      }
      const tagRaw = String(it?.label || (row?.rowLabel ? `${row.rowLabel}-${cIdx + 1}` : `${rIdx + 1}-${cIdx + 1}`));
      const digitsOnly = tagRaw.replace(/[^0-9.\-: ]/g, '').trim() || `${rIdx + 1}-${cIdx + 1}`;
      drawTickLabel(canvas, W, H, digitsOnly.slice(0, 14), x0 + 8, y0 + 7);

      // Cell canvas
      const imgY0 = y0 + headerH;
      for (let yy = imgY0; yy < imgY0 + ch; yy++) {
        for (let xx = x0; xx < x0 + cw; xx++) {
          const off = (yy * W + xx) * 4;
          canvas[off] = 38; canvas[off + 1] = 49; canvas[off + 2] = 66; canvas[off + 3] = 255;
        }
      }
      const decoded = it?.path ? decodeAnyImageToRgba(it.path) : null;
      if (decoded && decoded.width > 0 && decoded.height > 0) {
        const scale = Math.min(cw / decoded.width, ch / decoded.height);
        const tw = Math.max(1, Math.round(decoded.width * scale));
        const th = Math.max(1, Math.round(decoded.height * scale));
        const ox = x0 + Math.floor((cw - tw) / 2);
        const oy = imgY0 + Math.floor((ch - th) / 2);
        const resized = resizeRgba(decoded, tw, th);
        for (let yy = 0; yy < th; yy++) {
          const dstOff = ((oy + yy) * W + ox) * 4;
          canvas.set(resized.subarray(yy * tw * 4, (yy + 1) * tw * 4), dstOff);
        }
      }
    }
  }

  const absOut = path.resolve(outPath);
  mkdirSync(path.dirname(absOut), { recursive: true });
  writeFileSync(absOut, encodePng(W, H, canvas));
  return { outPath: absOut, width: W, height: H, rowCount: rows.length, cols: maxCols };
}

/**
 * ADR-047: Stitch 4 slides per HD QA overview contact sheet (`qa_overview_sheet_NN.png`, 640x360/cell)
 * reusing `buildLabeledRowGridPng`, cutting M5 image reads on 25-slide decks from 25-33 PNGs down to 7 sheets.
 */
export function buildQaOverviewSheets({ compareSheets = [], outDir, slidesPerSheet = 4, cellW = 640, cellH = 360, filePrefix = 'qa_overview_sheet' }) {
  if (!Array.isArray(compareSheets) || compareSheets.length === 0) return [];
  const perSheet = Math.max(1, Math.min(6, Number(slidesPerSheet) || 4));
  const sheets = [];
  for (let start = 0; start < compareSheets.length; start += perSheet) {
    const chunk = compareSheets.slice(start, start + perSheet);
    const sheetIdx = Math.floor(start / perSheet) + 1;
    const hasAnyRef = chunk.some((s) => Boolean(s?.refPngPath && existsSync(s.refPngPath)));
    const rows = hasAnyRef
      ? chunk.map((s) => {
          const n = String(s.slideIndex ?? '').padStart(2, '0');
          return {
            rowLabel: n,
            items: [
              { label: `${n}-1`, path: s.refPngPath && existsSync(s.refPngPath) ? s.refPngPath : null },
              { label: `${n}-2`, path: s.renderedPngPath && existsSync(s.renderedPngPath) ? s.renderedPngPath : null },
            ],
          };
        })
      : Array.from({ length: Math.ceil(chunk.length / 2) }, (_, r) => ({
          rowLabel: String(r + 1),
          items: chunk.slice(r * 2, r * 2 + 2).map((s) => ({
            label: String(s.slideIndex ?? '').padStart(2, '0'),
            path: s.renderedPngPath && existsSync(s.renderedPngPath) ? s.renderedPngPath : null,
          })),
        }));
    const outPath = path.resolve(outDir, `${filePrefix}_${String(sheetIdx).padStart(2, '0')}.png`);
    const built = buildLabeledRowGridPng({ rows, outPath, cellW, cellH });
    if (built) sheets.push({ sheetIndex: sheetIdx, path: built.outPath, width: built.width, height: built.height, mode: hasAnyRef ? 'ref_vs_rendered' : 'rendered_grid', pageIds: chunk.map((s) => s.pageId) });
  }
  return sheets;
}

// ---------------------------------------------------------------------------
// ADR-060: Progressive Single-File Selection Board Thumbnail Compressor
//   Tier 1: macOS single-process batch `sips` -> 640px JPEG q=72 (<1s for 74 imgs)
//   Tier 2: Cross-platform concurrent `ffmpeg` / `magick` -> 640px JPEG
//   Tier 3: 100% pure-Node box-filtered RGB-Sub PNG (<=45: 420x236; >45: 320x180)
// ---------------------------------------------------------------------------

function boxDownsampleRgbaToRgb(img, dstW, dstH) {
  const out = new Uint8Array(dstW * dstH * 3);
  const scaleX = img.width / dstW;
  const scaleY = img.height / dstH;
  for (let y = 0; y < dstH; y++) {
    const y0 = Math.floor(y * scaleY);
    const y1 = Math.min(img.height, Math.max(y0 + 1, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < dstW; x++) {
      const x0 = Math.floor(x * scaleX);
      const x1 = Math.min(img.width, Math.max(x0 + 1, Math.ceil((x + 1) * scaleX)));
      let r = 0;
      let g = 0;
      let b = 0;
      let cnt = 0;
      for (let sy = y0; sy < y1; sy++) {
        let idx = (sy * img.width + x0) * 4;
        for (let sx = x0; sx < x1; sx++) {
          const a = img.rgba[idx + 3] / 255;
          r += img.rgba[idx] * a + 255 * (1 - a);
          g += img.rgba[idx + 1] * a + 255 * (1 - a);
          b += img.rgba[idx + 2] * a + 255 * (1 - a);
          cnt++;
          idx += 4;
        }
      }
      const di = (y * dstW + x) * 3;
      out[di] = cnt > 0 ? Math.round(r / cnt) : 255;
      out[di + 1] = cnt > 0 ? Math.round(g / cnt) : 255;
      out[di + 2] = cnt > 0 ? Math.round(b / cnt) : 255;
    }
  }
  return out;
}

/** Encode RGB buffer (`width * height * 3`) to compact PNG using Sub scanline filter (`filterType=1`). */
export function encodeCompactRgbPng(width, height, rgb) {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB (no alpha channel)
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const stride = width * 3;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + stride);
    const srcOff = y * stride;
    raw[rowOff] = 1; // PNG Sub filter
    for (let i = 0; i < stride; i++) {
      const left = i >= 3 ? rgb[srcOff + i - 3] : 0;
      raw[rowOff + 1 + i] = (rgb[srcOff + i] - left) & 0xff;
    }
  }
  const compressed = deflateSync(raw, { level: 6 });
  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IDAT', compressed);
  const c3 = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.byteLength + c1.byteLength + c2.byteLength + c3.byteLength);
  let p = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, p);
    p += part.byteLength;
  }
  return out;
}

function detectMagicMime(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function compressSingleToPureNodeDataUri(filePath, targetW) {
  try {
    const raw = readFileSync(filePath);
    const mime = detectMagicMime(raw);
    if (!mime) return null;
    if (mime !== 'image/png') {
      // Already JPEG/WebP; inline directly without external re-encode
      return `data:${mime};base64,${raw.toString('base64')}`;
    }
    const decoded = decodePng(raw);
    if (!decoded?.width || !decoded?.height) return `data:image/png;base64,${raw.toString('base64')}`;
    const dstW = Math.min(decoded.width, targetW);
    const dstH = Math.max(1, Math.round((decoded.height / decoded.width) * dstW));
    const rgb = boxDownsampleRgbaToRgb(decoded, dstW, dstH);
    const pngBytes = encodeCompactRgbPng(dstW, dstH, rgb);
    return `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`;
  } catch {
    return null;
  }
}

function batchCompressViaSipsSync(validItems, maxDim = 640, quality = 72) {
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/sips') || validItems.length === 0) return null;
  const tmpRoot = path.join(os.tmpdir(), `ym_board_sips_${process.pid}_${Date.now()}`);
  const inDir = path.join(tmpRoot, 'in');
  const outDir = path.join(tmpRoot, 'out');
  try {
    mkdirSync(inDir, { recursive: true });
    mkdirSync(outDir, { recursive: true });
    const staged = [];
    const outMap = new Map();
    for (let i = 0; i < validItems.length; i++) {
      const it = validItems[i];
      const ext = path.extname(it.filePath) || '.png';
      const stem = `t_${String(i).padStart(4, '0')}`;
      const stagedPath = path.join(inDir, `${stem}${ext}`);
      copyFileSync(it.filePath, stagedPath);
      staged.push({ id: it.id, stem, stagedPath });
    }
    const res = spawnSync(
      '/usr/bin/sips',
      ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), '-Z', String(maxDim), ...staged.map((s) => s.stagedPath), '--out', outDir],
      { stdio: 'pipe', timeout: 30_000 },
    );
    if (res.status !== 0) return null;
    for (const s of staged) {
      const jpgPath = path.join(outDir, `${s.stem}.jpg`);
      if (existsSync(jpgPath)) {
        outMap.set(s.id, `data:image/jpeg;base64,${readFileSync(jpgPath).toString('base64')}`);
      }
    }
    return outMap.size > 0 ? outMap : null;
  } catch {
    return null;
  } finally {
    try { rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/**
 * Synchronously compress unique selection-board thumbnails into `Map<slideId, dataUri>`.
 * Uses macOS single-process batch `sips` (640px JPEG q=72) when available, falling back cleanly
 * to 100% pure-Node adaptive RGB-Sub PNG (`<=45` images: 420px; `>45`: 320px).
 */
export function encodeCompressedBoardThumbnailsSync(items, { maxDim = 640, jpegQuality = 72, forcePureNode = false } = {}) {
  const validItems = [];
  const seen = new Set();
  for (const it of items || []) {
    if (!it?.id || !it?.filePath || seen.has(it.id) || !existsSync(it.filePath)) continue;
    seen.add(it.id);
    validItems.push(it);
  }
  const result = new Map();
  if (validItems.length === 0) return result;

  if (!forcePureNode) {
    const sipsMap = batchCompressViaSipsSync(validItems, maxDim, jpegQuality);
    if (sipsMap) {
      for (const [k, v] of sipsMap.entries()) result.set(k, v);
    }
  }

  const pureTargetW = validItems.length <= 45 ? 420 : 320;
  for (const it of validItems) {
    if (result.has(it.id)) continue;
    const uri = compressSingleToPureNodeDataUri(it.filePath, pureTargetW);
    if (uri) result.set(it.id, uri);
  }
  return result;
}

function probeExecutable(bin) {
  try {
    const r = spawnSync(bin, ['-version'], { stdio: 'pipe', timeout: 3000 });
    return r.status === 0;
  } catch {
    return false;
  }
}

/**
 * Async progressive thumbnail compressor: macOS batch `sips` -> concurrent `ffmpeg`/`magick` -> pure-Node RGB-Sub PNG.
 */
export async function encodeCompressedBoardThumbnails(items, { maxDim = 640, jpegQuality = 72, concurrency = 6, forcePureNode = false } = {}) {
  const validItems = [];
  const seen = new Set();
  for (const it of items || []) {
    if (!it?.id || !it?.filePath || seen.has(it.id) || !existsSync(it.filePath)) continue;
    seen.add(it.id);
    validItems.push(it);
  }
  const result = new Map();
  if (validItems.length === 0) return result;

  if (!forcePureNode) {
    const sipsMap = batchCompressViaSipsSync(validItems, maxDim, jpegQuality);
    if (sipsMap && sipsMap.size === validItems.length) return sipsMap;
    if (sipsMap) for (const [k, v] of sipsMap.entries()) result.set(k, v);

    const remaining = validItems.filter((it) => !result.has(it.id));
    if (remaining.length > 0) {
      const hasFfmpeg = probeExecutable('ffmpeg');
      const hasMagick = !hasFfmpeg && probeExecutable('magick');
      if (hasFfmpeg || hasMagick) {
        const tmpDir = path.join(os.tmpdir(), `ym_board_ext_${process.pid}_${Date.now()}`);
        mkdirSync(tmpDir, { recursive: true });
        try {
          let cursor = 0;
          const worker = async () => {
            while (cursor < remaining.length) {
              const idx = cursor++;
              const it = remaining[idx];
              const outJpg = path.join(tmpDir, `t_${idx}.jpg`);
              await new Promise((resolve) => {
                const bin = hasFfmpeg ? 'ffmpeg' : 'magick';
                const args = hasFfmpeg
                  ? ['-y', '-loglevel', 'error', '-i', it.filePath, '-vf', `scale='min(${maxDim},iw)':-2`, '-q:v', '6', outJpg]
                  : [it.filePath, '-resize', `${maxDim}x${maxDim}>`, '-quality', String(jpegQuality), outJpg];
                execFile(bin, args, { timeout: 15_000 }, () => {
                  if (existsSync(outJpg)) {
                    try { result.set(it.id, `data:image/jpeg;base64,${readFileSync(outJpg).toString('base64')}`); } catch { /* ignore */ }
                  }
                  resolve();
                });
              });
            }
          };
          await Promise.all(Array.from({ length: Math.min(concurrency, remaining.length) }, () => worker()));
        } finally {
          try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
      }
    }
  }

  const pureTargetW = validItems.length <= 45 ? 420 : 320;
  for (const it of validItems) {
    if (result.has(it.id)) continue;
    const uri = compressSingleToPureNodeDataUri(it.filePath, pureTargetW);
    if (uri) result.set(it.id, uri);
  }
  return result;
}
