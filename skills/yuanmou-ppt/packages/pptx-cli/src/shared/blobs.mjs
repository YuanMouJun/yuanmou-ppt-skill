/**
 * Content-Addressed `.blobs/` Pool & Slide Media Asset Collector (v1.0.0).
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { inspectImageBytes, base64ToBytes } from '../../../pptx-core/index.mjs';

export const IMAGE_EXT_RE = /\.(png|jpe?g|gif|svg|webp)$/i;

export function collectSlideMediaAssets(slideObj, baseDir, extraBaseDirs = []) {
  const mediaAssets = new Map();
  const baseCandidates = [baseDir, ...(Array.isArray(extraBaseDirs) ? extraBaseDirs : [])].filter(Boolean);
  const resolveMediaPath = (src) => {
    if (path.isAbsolute(src)) return existsSync(src) ? src : null;
    for (const dir of baseCandidates) {
      const candidate = path.resolve(dir, src);
      if (existsSync(candidate)) return candidate;
    }
    const fromCwd = path.resolve(process.cwd(), src);
    if (existsSync(fromCwd)) return fromCwd;
    return null;
  };
  const tryLoadMedia = (src) => {
    if (typeof src !== 'string') return;
    const key = src.trim();
    if (!key || mediaAssets.has(key)) return;
    const abs = resolveMediaPath(key);
    if (abs && statSync(abs).isFile()) {
      const raw = readFileSync(abs);
      mediaAssets.set(key, inspectImageBytes(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), path.extname(abs)));
    }
  };
  const scanAnyValue = (val) => {
    if (!val) return;
    if (typeof val === 'string') {
      if (IMAGE_EXT_RE.test(val.trim())) tryLoadMedia(val);
      return;
    }
    if (Array.isArray(val)) {
      val.forEach(scanAnyValue);
      return;
    }
    if (typeof val === 'object') {
      if (typeof val.imageSrc === 'string') tryLoadMedia(val.imageSrc);
      if (typeof val.src === 'string') tryLoadMedia(val.src);
      for (const v of Object.values(val)) scanAnyValue(v);
    }
  };
  const scan = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'image' && node.src) tryLoadMedia(node.src);
    if (node.type === 'repeat') {
      if (node.itemTemplate) scan(node.itemTemplate);
      if (Array.isArray(node.items)) scanAnyValue(node.items);
    }
    if (Array.isArray(node.children)) node.children.forEach(scan);
  };
  if (Array.isArray(slideObj.nodes)) slideObj.nodes.forEach(scan);
  if (slideObj.slotBindings && typeof slideObj.slotBindings === 'object') {
    scanAnyValue(slideObj.slotBindings);
  }
  return mediaAssets;
}

export function resolveRefPngForPage({ explicitRef, refDir, pageId, slideIndex }) {
  if (explicitRef && existsSync(explicitRef)) return path.resolve(explicitRef);
  if (refDir && existsSync(refDir)) {
    const byId = path.join(refDir, `${pageId}.png`);
    if (existsSync(byId)) return byId;
    if (typeof slideIndex === 'number') {
      const byIdx = path.join(refDir, `slide-${String(slideIndex).padStart(2, '0')}.png`);
      if (existsSync(byIdx)) return byIdx;
    }
  }
  return null;
}

export function writeBlobToPool(blobsDir, hash, ext, bytes) {
  mkdirSync(blobsDir, { recursive: true });
  const cleanExt = String(ext || 'bin').replace(/^\./, '');
  const filename = `${hash}.${cleanExt}`;
  const absPath = path.join(blobsDir, filename);
  if (!existsSync(absPath)) {
    writeFileSync(absPath, bytes);
  }
  return `.blobs/${filename}`;
}

export function resolveBlobBytes(baseDir, entry, legacyBase64Key = 'base64', extraDirs = []) {
  const roots = [baseDir, path.resolve(baseDir, '..'), path.resolve(baseDir, '..', '..'), ...extraDirs.filter(Boolean)];
  if (entry.blobPath) {
    const candidates = path.isAbsolute(entry.blobPath)
      ? [entry.blobPath]
      : roots.map((r) => path.resolve(r, entry.blobPath));
    for (const c of candidates) {
      if (existsSync(c)) {
        const raw = readFileSync(c);
        return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      }
    }
  }
  if (entry.hash && entry.ext) {
    const file = `${entry.hash}.${String(entry.ext).replace(/^\./, '')}`;
    for (const r of roots) {
      const byHash = path.join(r, '.blobs', file);
      if (existsSync(byHash)) {
        const raw = readFileSync(byHash);
        return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      }
    }
  }
  if (entry[legacyBase64Key]) {
    return base64ToBytes(entry[legacyBase64Key]);
  }
  throw new Error(`Unable to hydrate capsule blob (${entry.localName || entry.hash || 'unknown'})`);
}
