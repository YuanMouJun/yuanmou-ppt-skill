/**
 * Local Precompiled IR Cache Flywheel (v1.0.0).
 * Strictly zero static import of `m2-provider` or `node:sqlite` — only dynamically
 * imports `../m2-provider/sqlite-v2.mjs` when an explicit writable `dbPath` is passed.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isCacheableExtractedProvenance } from './governance-rules.mjs';

export function getIrCacheDir() {
  if (process.env.YUANMOU_IR_CACHE_DIR && process.env.YUANMOU_IR_CACHE_DIR.trim()) {
    return path.resolve(process.env.YUANMOU_IR_CACHE_DIR.trim());
  }
  return path.join(os.homedir(), '.yuanmou-ppt', 'ir-cache');
}

function safeCacheFileName(templateId) {
  return String(templateId || 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_');
}

/**
 * Strip business-specific absolute paths & volatile page fields before caching a layout IR.
 */
export function sanitizeLayoutForIrCache(layoutObj) {
  if (!layoutObj || typeof layoutObj !== 'object') return null;
  const clone = JSON.parse(JSON.stringify(layoutObj));
  delete clone.pageId;
  delete clone.slideIndex;
  delete clone.speakerNotes;
  delete clone.authorizedGaps;
  delete clone.dataPath;
  delete clone.capsulePath;

  const stripPaths = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(stripPaths);
      return;
    }
    if (typeof node.src === 'string' && (path.isAbsolute(node.src) || node.src.includes('YuanMouPPT/') || node.src.includes('work/') || node.src.includes('assets/'))) {
      delete node.src;
      if (node.type === 'image') node.placeholder = true;
    }
    if (typeof node.imageSrc === 'string' && (path.isAbsolute(node.imageSrc) || node.imageSrc.includes('YuanMouPPT/') || node.imageSrc.includes('work/') || node.imageSrc.includes('assets/'))) {
      delete node.imageSrc;
    }
    for (const v of Object.values(node)) stripPaths(v);
  };
  stripPaths(clone);
  return clone;
}

const GENERIC_PLACEHOLDER_RE = /^(标题|副标题|正文|内容|占位|示例|模块|卡片|阶段|步骤|层级|目录|结论|要点|标签|数据|来源|页眉|页脚|备注|章节|核心|图标|图片|案例|说明|概要|概览|总结|\s|[0-9A-Za-z._:/\-·•|（）()【】\[\]])+$/;
const GENERIC_EN_PLACEHOLDER_RE = /^(?:title|subtitle|heading|header|footer|body|content|placeholder|sample|example|lorem|ipsum|dolor|sit|amet|section|chapter|step|phase|stage|card|item|module|label|caption|metric|value|kpi|source|summary|overview|notes?|slide|page|agenda|toc|bullet|point|detail|description|text|copy|chart|table|image|photo|icon|logo|brand|date|year|a|an|the|and|or|of|to|for|in|on|with|here|goes|your|insert|add|edit|click|enter|\d+|[.,:;!?/\\\-–—·•|()\[\]{}&#%+]+|\s+)+$/i;

function extractNodePlainText(node) {
  if (!node || typeof node !== 'object') return '';
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.paragraphs)) {
    return node.paragraphs
      .map((p) => {
        if (typeof p === 'string') return p;
        if (typeof p?.text === 'string') return p.text;
        if (Array.isArray(p?.runs)) return p.runs.map((r) => (typeof r?.text === 'string' ? r.text : '')).join('');
        return '';
      })
      .join(' ')
      .trim();
  }
  return '';
}

/**
 * Guard against IR cache poisoning & unslotted hand-drawn slides: reject layouts containing
 * unslotted non-decor CJK or English business copy so skeletons stay 100% pure reusable slots.
 * @param {any} layoutObj
 * @returns {{ clean: boolean, offendingNodes: Array<{ id: string, sample: string }> }}
 */
export function detectUnslottedBusinessCopy(layoutObj) {
  const offendingNodes = [];
  const walk = (node, inheritedSlotted = false) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((n) => walk(n, inheritedSlotted));
      return;
    }
    const isSlotted = inheritedSlotted || Boolean(node.slot || node.slotId || node.type === 'repeat');
    const isDecor = Boolean(node.decor === true || node.isDecor === true || node.role === 'decor' || node.role === 'chrome');
    if (!isSlotted && !isDecor) {
      const txt = extractNodePlainText(node).trim();
      const hasCjkCopy = Boolean(txt && /[\u4e00-\u9fff]{4,}/.test(txt) && !GENERIC_PLACEHOLDER_RE.test(txt));
      const enWords = txt ? (txt.match(/[A-Za-z]{2,}/g) || []) : [];
      const hasEnCopy = Boolean(txt && txt.length >= 20 && enWords.length >= 4 && !GENERIC_EN_PLACEHOLDER_RE.test(txt));
      if (hasCjkCopy || hasEnCopy) {
        offendingNodes.push({ id: String(node.id || 'anonymous'), sample: txt.slice(0, 40) });
      }
    }
    if (Array.isArray(node.children)) {
      node.children.forEach((c) => walk(c, isSlotted));
    }
  };
  if (Array.isArray(layoutObj?.nodes)) walk(layoutObj.nodes, false);
  return { clean: offendingNodes.length === 0, offendingNodes };
}

export function hasLocalExtractedMediaDependency(layoutObj) {
  let found = false;
  const walk = (node) => {
    if (found || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node.type === 'image' && !node.slot && typeof node.src === 'string' && node.src.includes('extracted_media/')) {
      found = true;
      return;
    }
    if (Array.isArray(node.children)) node.children.forEach(walk);
    if (node.itemTemplate) walk(node.itemTemplate);
  };
  if (Array.isArray(layoutObj?.nodes)) walk(layoutObj.nodes);
  return found;
}

function hasCacheCorruption(layoutObj) {
  const rawJson = JSON.stringify(layoutObj);
  return /"id"\s*:\s*"[^"]*_enh_/.test(rawJson) || /"dash"\s*:\s*"\d+[\s,]+\d+"/.test(rawJson);
}

/**
 * ADR-075: Strict v2 cache compatibility guard.
 * Rejects stale pre-v2 files, cross-template overwrites, non-cacheable OCR layouts,
 * and sourceFormat <-> _provenance mismatches (e.g. pdf_vector cached for a .pptx template).
 */
export function isCachedIrCompatible(cached, { templateId = null, expectedSourceFormat = null } = {}) {
  if (!cached || typeof cached !== 'object') return false;
  if (Number(cached._irCacheMeta?.schemaVersion || 0) < 2) return false;
  if (templateId && String(cached._irCacheMeta?.templateId || '') !== String(templateId)) return false;
  if (!isCacheableExtractedProvenance(cached)) return false;
  if (expectedSourceFormat === 'pptx' && cached._provenance === 'pdf_vector') return false;
  if (expectedSourceFormat === 'pdf' && cached._provenance === 'pptx_native') return false;
  if (hasLocalExtractedMediaDependency(cached)) return false;
  if (hasCacheCorruption(cached)) return false;
  return true;
}

export function saveIrToLocalCache(templateId, layoutObj, { expectedSourceFormat = null, rawExtractedSha256 = null } = {}) {
  if (!templateId || !layoutObj) return null;
  if (!isCacheableExtractedProvenance(layoutObj)) return null;
  if (layoutObj.selectedTemplateId && String(layoutObj.selectedTemplateId) !== String(templateId)) return null;
  if (expectedSourceFormat === 'pptx' && layoutObj._provenance === 'pdf_vector') return null;
  if (expectedSourceFormat === 'pdf' && layoutObj._provenance === 'pptx_native') return null;
  if (hasLocalExtractedMediaDependency(layoutObj)) return null;
  // ADR-071 (B8): Reject mutated/hand-patched cache entries (e.g. `*_enh_*` nodes or invalid numeric dasharrays)
  if (hasCacheCorruption(layoutObj)) return null;
  const guard = detectUnslottedBusinessCopy(layoutObj);
  if (!guard.clean) return null;
  const sanitized = sanitizeLayoutForIrCache(layoutObj);
  if (!sanitized) return null;
  const dir = getIrCacheDir();
  mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${safeCacheFileName(templateId)}.layout.json`);
  const provenance = layoutObj._provenance || (layoutObj.extractedFromPptx ? 'pptx_native' : null);
  writeFileSync(filePath, JSON.stringify({
    ...sanitized,
    _irCacheMeta: {
      schemaVersion: 2,
      templateId: String(templateId),
      provenance,
      sourceFormat: expectedSourceFormat || (provenance === 'pdf_vector' ? 'pdf' : 'pptx'),
      ...(rawExtractedSha256 ? { rawExtractedSha256 } : {}),
      cachedAt: new Date().toISOString(),
    },
  }, null, 2), 'utf8');
  return filePath;
}

export function loadIrFromLocalCache(templateId, { expectedSourceFormat = null } = {}) {
  if (!templateId) return null;
  const filePath = path.join(getIrCacheDir(), `${safeCacheFileName(templateId)}.layout.json`);
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return isCachedIrCompatible(parsed, { templateId, expectedSourceFormat }) ? parsed : null;
  } catch {
    return null;
  }
}

export async function harvestTemplateIr({ templateId, layoutObj, dbPath = null, expectedSourceFormat = null, rawExtractedSha256 = null }) {
  if (!templateId || !layoutObj) return { harvested: false };
  if (hasLocalExtractedMediaDependency(layoutObj)) {
    return {
      harvested: false,
      templateId: String(templateId),
      reason: 'contains-local-extracted-media',
    };
  }
  const guard = detectUnslottedBusinessCopy(layoutObj);
  if (!guard.clean) {
    return {
      harvested: false,
      templateId: String(templateId),
      reason: 'unslotted-business-copy-rejected',
      offendingNodes: guard.offendingNodes,
    };
  }
  const cachePath = saveIrToLocalCache(templateId, layoutObj, { expectedSourceFormat, rawExtractedSha256 });
  if (!cachePath) {
    return {
      harvested: false,
      templateId: String(templateId),
      reason: 'not-cacheable',
    };
  }
  let dbHarvested = false;
  if (dbPath && existsSync(dbPath)) {
    try {
      const sanitized = sanitizeLayoutForIrCache(layoutObj);
      const { harvestPrecompiledIr } = await import('../m2-provider/sqlite-v2.mjs');
      harvestPrecompiledIr({ dbPath, slideId: String(templateId), slideIr: sanitized });
      dbHarvested = true;
    } catch {
      // Read-only or non-matching SQLite DB: silently skip without blocking delivery
      dbHarvested = false;
    }
  }
  return { harvested: Boolean(cachePath), templateId: String(templateId), cachePath, dbHarvested };
}
