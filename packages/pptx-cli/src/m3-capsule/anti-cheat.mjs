/**
 * M3 Zero-Heuristic Anti-Cheat Gates (ADR-058):
 *   - Gate A (`COOKIE_CUTTER_LAYOUT_CLONE`): Detects loop-cloned identical card molds across >=6 independent content slides.
 *   - Gate B (`ALL_PLANNED_IMAGES_DROPPED`): Detects full drop of all planned images when usable assets exist.
 *   - Gate C (`REF_PNG_USED_AS_SLIDE_IMAGE`): Blocks embedding `YuanMouPPT/refs/*.png` blueprints as slide images/backdrops.
 *
 * Strictly inside `m3-capsule/`: zero imports from other role modules or node:sqlite.
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const HETEROGENEOUS_NODE_TYPES = new Set(['table', 'chart', 'macro', 'image', 'connector']);
const WRAPPER_NODE_TYPES = new Set(['flex', 'grid', 'stack', 'group', 'container', 'repeat']);

function normColorToken(val) {
  if (!val) return 'none';
  if (typeof val === 'string') return val.trim().toLowerCase();
  if (typeof val === 'object') {
    if (val.color) return normColorToken(val.color);
    if (val.kind) return String(val.kind).trim().toLowerCase();
    if (Array.isArray(val.stops) && val.stops.length > 0) {
      return `grad:${val.stops.map((s) => normColorToken(s?.color || s)).join(',')}`;
    }
  }
  return 'obj';
}

function normNumBucket(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '0';
  return String(Math.round(n));
}

function isDecorNode(n, type) {
  if (!n || typeof n !== 'object') return false;
  if (n.decor === true || n.role === 'decor' || type === 'line') return true;
  if (type === 'shape') {
    const w = Number(n.w ?? n.width ?? n.rect?.w ?? n.box?.w ?? NaN);
    const h = Number(n.h ?? n.height ?? n.rect?.h ?? n.box?.h ?? NaN);
    if ((Number.isFinite(w) && w > 0 && w <= 12) || (Number.isFinite(h) && h > 0 && h <= 12)) {
      return true;
    }
  }
  return false;
}

/**
 * Computes a normalized structural mold fingerprint for a layout.json object,
 * intentionally ignoring grid cols×rows and total card count so 2×2 / 3×1 / 3×2
 * clones of the exact same card template collapse to one identical mold.
 */
export function computeLayoutMoldFingerprint(layoutObj) {
  const nonDecorTypes = new Set();
  const decorKinds = new Set();
  const bodyCardStyleCounts = new Map();
  let heteroCount = 0;
  let hasRepeatedShapeTemplate = false;

  const walk = (nodes, insideRepeat = false) => {
    for (const n of nodes || []) {
      if (!n || typeof n !== 'object') continue;
      const type = String(n.type || n.kind || '').trim().toLowerCase();
      if (HETEROGENEOUS_NODE_TYPES.has(type)) {
        heteroCount++;
      }
      if (type === 'repeat') {
        if (n.itemTemplate) {
          const tplNodes = Array.isArray(n.itemTemplate) ? n.itemTemplate : [n.itemTemplate];
          walk(tplNodes, true);
        }
        if (Array.isArray(n.children)) walk(n.children, true);
        continue;
      }
      if (isDecorNode(n, type)) {
        const w = Number(n.w ?? n.width ?? n.rect?.w ?? n.box?.w ?? NaN);
        const h = Number(n.h ?? n.height ?? n.rect?.h ?? n.box?.h ?? NaN);
        const dTag = type === 'shape' && ((Number.isFinite(w) && w > 0 && w <= 12) || (Number.isFinite(h) && h > 0 && h <= 12))
          ? 'shape:bar'
          : `decor:${type || 'unknown'}`;
        decorKinds.add(dTag);
      } else if (type && !WRAPPER_NODE_TYPES.has(type)) {
        nonDecorTypes.add(type);
        if (type === 'shape') {
          const shapePreset = String(n.preset || n.shape || 'rect').trim().toLowerCase();
          const radius = normNumBucket(n.radius ?? n.borderRadius ?? 0);
          const fill = normColorToken(n.fill ?? n.background ?? 'none');
          const stroke = normColorToken(n.stroke ?? n.borderColor ?? n.border?.color ?? 'none');
          const styleKey = `${shapePreset}:r${radius}:f(${fill}):s(${stroke})`;
          bodyCardStyleCounts.set(styleKey, (bodyCardStyleCounts.get(styleKey) || 0) + 1);
          if (insideRepeat) hasRepeatedShapeTemplate = true;
        }
      }
      if (Array.isArray(n.children)) walk(n.children, insideRepeat);
      if (Array.isArray(n.items)) walk(n.items, insideRepeat);
    }
  };

  walk(Array.isArray(layoutObj?.nodes) ? layoutObj.nodes : []);

  const sortedTypes = [...nonDecorTypes].sort();
  const sortedDecor = [...decorKinds].sort();
  const sortedCardStyles = [...bodyCardStyleCounts.keys()].sort();
  let maxIdenticalShapeBoxCount = 0;
  for (const cnt of bodyCardStyleCounts.values()) {
    if (cnt > maxIdenticalShapeBoxCount) maxIdenticalShapeBoxCount = cnt;
  }
  if (hasRepeatedShapeTemplate && maxIdenticalShapeBoxCount < 2) {
    maxIdenticalShapeBoxCount = 2;
  }

  const fingerprint = [
    `types[${sortedTypes.join(',')}]`,
    `decor[${sortedDecor.join(',')}]`,
    `cards[${sortedCardStyles.join('|')}]`,
  ].join(';');

  return {
    fingerprint,
    heteroCount,
    maxIdenticalShapeBoxCount,
    nonDecorTypes: sortedTypes,
    decorKinds: sortedDecor,
    bodyCardStyles: sortedCardStyles,
  };
}

/**
 * Gate A (`COOKIE_CUTTER_LAYOUT_CLONE`):
 * Hard-blocks ONLY when ALL 4 conditions hold (AND):
 *   1. Independent non-shared content units >= 6;
 *   2. Dominant mold fingerprint share >= 75% AND count >= 6;
 *   3. Total heterogeneous elements (table + chart + macro + image + connector) across those units === 0;
 *   4. deck_blueprint.json declares >= 4 distinct selectedTemplateIds OR dominant mold repeats >= 2 identical non-decor shape boxes per slide.
 */
export function auditCookieCutterLayouts({ rawCapsulesMeta, pagesMetaById, baseDir }) {
  const seenSharedGroups = new Set();
  const independentUnits = [];

  for (const meta of rawCapsulesMeta || []) {
    const pagePlanMeta = pagesMetaById?.get(meta.pageId) || {};
    const pageType = String(meta.pageType || pagePlanMeta.pageType || 'content').trim().toLowerCase();
    if (pageType !== 'content') continue;
    if (!meta.layoutPath || !existsSync(meta.layoutPath)) continue;

    let layoutObj;
    try {
      layoutObj = JSON.parse(readFileSync(meta.layoutPath, 'utf8'));
    } catch {
      continue;
    }

    const sharedGroup = String(pagePlanMeta.sharedLayoutGroup || layoutObj.sharedLayoutGroup || '').trim();
    if (sharedGroup) {
      if (seenSharedGroups.has(sharedGroup)) continue;
      seenSharedGroups.add(sharedGroup);
    }

    const mold = computeLayoutMoldFingerprint(layoutObj);
    independentUnits.push({
      pageId: meta.pageId,
      sharedLayoutGroup: sharedGroup || null,
      selectedTemplateId: meta.selectedTemplateId || pagePlanMeta.selectedTemplateId || layoutObj.selectedTemplateId || null,
      ...mold,
    });
  }

  const unitCount = independentUnits.length;
  if (unitCount < 6) {
    return { ok: true, checkedUnits: unitCount, triggered: false };
  }

  const totalHetero = independentUnits.reduce((acc, u) => acc + u.heteroCount, 0);
  const byFp = new Map();
  for (const u of independentUnits) {
    const arr = byFp.get(u.fingerprint) || [];
    arr.push(u);
    byFp.set(u.fingerprint, arr);
  }

  let dominantFp = null;
  let dominantUnits = [];
  for (const [fp, arr] of byFp.entries()) {
    if (arr.length > dominantUnits.length) {
      dominantFp = fp;
      dominantUnits = arr;
    }
  }
  const dominantCount = dominantUnits.length;
  const dominantShare = dominantCount / unitCount;

  // Condition 4a: distinct selectedTemplateIds declared in deck_blueprint.json (or capsules)
  const distinctTemplates = new Set();
  const bpPath = baseDir ? path.join(baseDir, 'deck_blueprint.json') : null;
  if (bpPath && existsSync(bpPath)) {
    try {
      const bp = JSON.parse(readFileSync(bpPath, 'utf8'));
      const bpPages = Array.isArray(bp?.pages) ? bp.pages : (Array.isArray(bp?.slides) ? bp.slides : []);
      for (const p of bpPages) {
        if (p?.selectedTemplateId) distinctTemplates.add(String(p.selectedTemplateId));
      }
    } catch { /* ignore */ }
  }
  for (const u of independentUnits) {
    if (u.selectedTemplateId) distinctTemplates.add(String(u.selectedTemplateId));
  }

  // Condition 4b: dominant mold repeats >= 2 identical non-decor shape boxes per slide
  const repeatedBoxSlides = dominantUnits.filter((u) => u.maxIdenticalShapeBoxCount >= 2).length;
  const dominantRepeatsBoxes = dominantUnits.length > 0 && (repeatedBoxSlides / dominantUnits.length) >= 0.6;

  const triggered = (
    unitCount >= 6
    && dominantCount >= 6
    && dominantShare >= 0.75
    && totalHetero === 0
    && (distinctTemplates.size >= 4 || dominantRepeatsBoxes)
  );

  return {
    ok: !triggered,
    triggered,
    ...(triggered ? { errorCode: 'COOKIE_CUTTER_LAYOUT_CLONE' } : {}),
    checkedUnits: unitCount,
    dominantCount,
    dominantShare: Number(dominantShare.toFixed(3)),
    dominantFingerprint: dominantFp,
    dominantPageIds: dominantUnits.map((u) => u.pageId),
    totalHeteroElements: totalHetero,
    distinctBlueprintTemplates: distinctTemplates.size,
    dominantRepeatsBoxes,
    ...(triggered
      ? {
          error: `COOKIE_CUTTER_LAYOUT_CLONE: ${dominantCount}/${unitCount} (${Math.round(dominantShare * 100)}%) independent content slides collapsed into one identical plain card mold (${dominantFp}) with 0 heterogeneous elements (table/chart/macro/image/connector) despite ${distinctTemplates.size} selected template(s). Replicate each selected ref PNG faithfully instead of loop-cloning generic cards.`,
        }
      : {}),
  };
}

/**
 * Gate B (`ALL_PLANNED_IMAGES_DROPPED`):
 * Hard-blocks when asset_manifest.json has >= 1 usable asset AND pages.json has >= 2 pages
 * declaring imageSlotsNeeded >= 1, yet compiled capsules contain 0 real media AND 0 placeholders.
 */
export function auditPlannedImagesDropped({ baseDir, pagesDoc, resolvedPagesPath, capsules, allPlaceholdersGuide }) {
  if (!pagesDoc || !Array.isArray(pagesDoc.pages)) {
    return { ok: true, triggered: false, reason: 'no-pages-doc' };
  }
  const manifestCandidates = [
    resolvedPagesPath ? path.join(path.dirname(resolvedPagesPath), 'asset_manifest.json') : null,
    baseDir ? path.join(baseDir, 'asset_manifest.json') : null,
  ].filter(Boolean);
  const manifestPath = manifestCandidates.find((p) => existsSync(p));
  if (!manifestPath) {
    return { ok: true, triggered: false, reason: 'no-asset-manifest' };
  }

  let usableCount = 0;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    usableCount = (manifest.assets || []).filter((a) => a && a.usable !== false).length;
  } catch {
    return { ok: true, triggered: false, reason: 'unreadable-asset-manifest' };
  }

  const plannedImagePageIds = [];
  for (const p of pagesDoc.pages) {
    const needed = Array.isArray(p?.imageSlotsNeeded)
      ? p.imageSlotsNeeded.length
      : Number(p?.imageSlotsNeeded || 0);
    if (needed >= 1) {
      plannedImagePageIds.push(p.pageId || `p${String(p.slideIndex || 0).padStart(2, '0')}`);
    }
  }

  const totalMediaCount = (capsules || []).reduce((acc, c) => acc + (Array.isArray(c?.media) ? c.media.length : 0), 0);
  const totalPlaceholderCount = Array.isArray(allPlaceholdersGuide) ? allPlaceholdersGuide.length : 0;
  const triggered = usableCount >= 1 && plannedImagePageIds.length >= 2 && (totalMediaCount + totalPlaceholderCount === 0);

  return {
    ok: !triggered,
    triggered,
    ...(triggered ? { errorCode: 'ALL_PLANNED_IMAGES_DROPPED' } : {}),
    usableAssetCount: usableCount,
    plannedImagePageCount: plannedImagePageIds.length,
    plannedImagePageIds,
    totalMediaCount,
    totalPlaceholderCount,
    ...(triggered
      ? {
          error: `ALL_PLANNED_IMAGES_DROPPED: asset_manifest.json provides ${usableCount} usable asset(s) and ${plannedImagePageIds.length} page(s) in pages.json declare imageSlotsNeeded >= 1 (${plannedImagePageIds.slice(0, 6).join(', ')}), yet compiled slides contain 0 embedded images and 0 image placeholders. Bind real client assets from content_brief.json into image slots instead of dropping all visuals.`,
        }
      : {}),
  };
}

function isRefPngPath(rawSrc, baseDir, refDir = null) {
  const s = String(rawSrc || '').trim();
  if (!s || /^https?:\/\//i.test(s) || s.startsWith('data:')) return false;
  const norm = s.replace(/\\/g, '/');
  if (/(?:^|\/)YuanMouPPT\/refs\//i.test(norm)) return true;
  if (/(?:^|\/)refs\/p\d+[^/]*\.png$/i.test(norm)) return true;
  if (baseDir || refDir) {
    const absRefs = path.resolve(refDir || path.join(baseDir, 'refs'));
    const candidates = [
      path.isAbsolute(s) ? path.resolve(s) : null,
      baseDir ? path.resolve(baseDir, s) : null,
    ].filter(Boolean);
    for (const cand of candidates) {
      const rel = path.relative(absRefs, cand);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return true;
    }
  }
  return false;
}

/**
 * Gate C (`REF_PNG_USED_AS_SLIDE_IMAGE`):
 * Scans layout.json / bound slideObj / slotBindings for any image or background referencing `YuanMouPPT/refs/*.png`.
 */
export function findRefPngSlideImageViolations(slideObj, { baseDir = null, refDir = null, slideDir = null } = {}) {
  const violations = [];
  const checkSrc = (src, nodeId) => {
    if (!src || typeof src !== 'string') return;
    if (isRefPngPath(src, baseDir, refDir) || (slideDir && isRefPngPath(src, slideDir, refDir))) {
      violations.push({ nodeId: String(nodeId || 'unknown'), src });
    }
  };

  if (slideObj?.background && typeof slideObj.background === 'object') {
    checkSrc(slideObj.background.src || slideObj.background.imageSrc, 'slide.background');
  }

  const walkNodes = (nodes) => {
    for (const n of nodes || []) {
      if (!n || typeof n !== 'object') continue;
      const nid = n.id || n.slot || n.type || 'node';
      checkSrc(n.src, nid);
      checkSrc(n.imageSrc, nid);
      if (n.fill && typeof n.fill === 'object') checkSrc(n.fill.src || n.fill.imageSrc, `${nid}.fill`);
      if (Array.isArray(n.children)) walkNodes(n.children);
      if (Array.isArray(n.items)) walkNodes(n.items);
      if (n.itemTemplate) walkNodes(Array.isArray(n.itemTemplate) ? n.itemTemplate : [n.itemTemplate]);
    }
  };
  walkNodes(Array.isArray(slideObj?.nodes) ? slideObj.nodes : []);

  const walkBindings = (val, keyPath) => {
    if (!val) return;
    if (typeof val === 'string') {
      checkSrc(val, keyPath);
      return;
    }
    if (Array.isArray(val)) {
      val.forEach((item, idx) => walkBindings(item, `${keyPath}[${idx}]`));
      return;
    }
    if (typeof val === 'object') {
      if (typeof val.src === 'string') checkSrc(val.src, `${keyPath}.src`);
      if (typeof val.imageSrc === 'string') checkSrc(val.imageSrc, `${keyPath}.imageSrc`);
      if (Array.isArray(val.items)) walkBindings(val.items, `${keyPath}.items`);
    }
  };
  if (slideObj?.slotBindings && typeof slideObj.slotBindings === 'object') {
    for (const [k, v] of Object.entries(slideObj.slotBindings)) {
      walkBindings(v, `slotBindings.${k}`);
    }
  }
  if (slideObj?.slots && typeof slideObj.slots === 'object') {
    for (const [k, v] of Object.entries(slideObj.slots)) {
      walkBindings(v, `slots.${k}`);
    }
  }

  return violations;
}
