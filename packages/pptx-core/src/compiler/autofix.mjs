// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * v2.1.0 Mechanism-Immune Unidirectional Data Projection (`bindDataToLayout`)
 * & 4 Built-in Compiler Auto-Fix Passes:
 *   1. `autoFuseOverlayText` — fuses floating unfilled textbox overlapping >=65% of a filled non-text shape.
 *   2. `balanceHeadlineWidows` — eliminates 1-char widow on >=20pt headlines via spc="-25" or 2–3 char rebalance.
 *   3. `boundedMicroFit` — silently fits <=18% overflow via lineHeight tightening (1.25->1.15) then uniform 0.5..1.5pt shrink (10.5pt floor, synced across repeat groups).
 *   4. `resolveAutoContrastColors` — resolves `color: "auto"` to `#FFFFFF` or `#0F172A` from underlying card/mask/image luma.
 *
 * Plus `materializeSlidePlaceholdersAndAutoContrast` for first-class native `<p:pic>` wireframe placeholders.
 * 100% browser-isomorphic: zero `node:*`, zero `Buffer`.
 */

import { FontRegistry, layoutParagraphs } from '../font/metrics.mjs';
import { wcagContrastRatio, resolveColorToRGBA, sampleFillAtPoint, compositeRgbaOver } from '../color/eval.mjs';
import { generateWireframePlaceholderPng, sampleImageRegionLuma } from '../media.mjs';
import { validateSlideData } from '../ir/validator.mjs';

export const DEFAULT_TYPE_SCALE = Object.freeze({
  pageTitle: 26,
  title: 26,
  h1: 22,
  sectionLead: 18,
  h2: 18,
  cardTitle: 15,
  h3: 15,
  body: 13,
  badge: 11.5,
  caption: 10.5,
});

const TYPE_SCALE_ALIASES = Object.freeze({
  pageTitle: 'title',
  title: 'pageTitle',
  sectionLead: 'h2',
  h2: 'sectionLead',
  cardTitle: 'h3',
  h3: 'cardTitle',
});

const SCHEME_CLR_MAP = {
  bg: 'bg1',
  bg1: 'bg1',
  bg2: 'bg2',
  surface: 'bg2',
  surfaceAlt: 'bg2',
  textPrimary: 'tx1',
  textSecondary: 'tx2',
  tx1: 'tx1',
  tx2: 'tx2',
  dk1: 'dk1',
  dk2: 'dk2',
  lt1: 'lt1',
  lt2: 'lt2',
  accent1: 'accent1',
  accent2: 'accent2',
  accent3: 'accent3',
  accent4: 'accent4',
  accent5: 'accent5',
  accent6: 'accent6',
  hlink: 'hlink',
  folHlink: 'folHlink',
};

/**
 * Extract native OOXML `<a:schemeClr val="..."/>` token from a `"theme:*"` string.
 * @param {any} rawColor
 * @returns {string | undefined}
 */
export function extractSchemeClr(rawColor) {
  if (typeof rawColor !== 'string') return undefined;
  const s = rawColor.trim();
  if (!s.startsWith('theme:')) return undefined;
  const key = s.slice(6).trim();
  return SCHEME_CLR_MAP[key] || undefined;
}

/**
 * Resolve a fontSize specification (number or typeScale token name) to points.
 * @param {number | string | undefined} rawSize
 * @param {Record<string, number>} [typeScale]
 * @param {number} [fallback]
 */
export function resolveFontSizePt(rawSize, typeScale = DEFAULT_TYPE_SCALE, fallback = 14) {
  if (typeof rawSize === 'number' && Number.isFinite(rawSize)) return rawSize;
  if (typeof rawSize === 'string') {
    const key = rawSize.trim();
    if (typeScale && typeof typeScale[key] === 'number') return typeScale[key];
    const alias = TYPE_SCALE_ALIASES[key];
    if (alias && typeScale && typeof typeScale[alias] === 'number') return typeScale[alias];
    if (typeof DEFAULT_TYPE_SCALE[key] === 'number') return DEFAULT_TYPE_SCALE[key];
    const parsed = Number.parseFloat(key);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/**
 * Deep-freeze an object graph so layout geometry/chrome cannot be mutated in-place.
 * @template T
 * @param {T} obj
 * @returns {T}
 */
export function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (!Object.isFrozen(obj)) Object.freeze(obj);
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}

function extractTextFromBindingValue(val) {
  if (typeof val === 'string' || typeof val === 'number') return String(val);
  if (Array.isArray(val)) return val.map(extractTextFromBindingValue).join(' ');
  if (val && typeof val === 'object') {
    if (val.text !== undefined) return String(val.text);
    if (Array.isArray(val.runs)) {
      return val.runs.map((r) => (typeof r === 'string' ? r : String(r?.text ?? ''))).join('');
    }
    if (Array.isArray(val.paragraphs)) {
      return val.paragraphs.map((p) => (
        typeof p === 'string'
          ? p
          : (Array.isArray(p?.runs) ? p.runs.map((r) => (typeof r === 'string' ? r : String(r?.text ?? ''))).join('') : String(p?.text ?? ''))
      )).join(' ');
    }
  }
  return '';
}

function extractStaticTextFromNode(node) {
  if (Array.isArray(node?.paragraphs) && node.paragraphs.length > 0) {
    return node.paragraphs.map((p) => (
      typeof p === 'string'
        ? p
        : (Array.isArray(p?.runs) ? p.runs.map((r) => String(r?.text ?? '')).join('') : String(p?.text ?? ''))
    )).join('').trim();
  }
  if (typeof node?.text === 'string') return node.text.trim();
  return '';
}

/**
 * v2.1.1 Unidirectional Read-Only Projection: `bindDataToLayout(frozenLayout, slideData)`.
 * - Deep-freezes `frozenLayout` so layout geometry & chrome are strictly immutable.
 * - Validates `slideData` with `validateSlideData` (physically rejects `rect/fill/stroke/radius/borderWidth`).
 * - Anti-hallucination compile-time guards when `slideData` is supplied:
 *   1. Cuts off template placeholder fallback (`MISSING_REQUIRED_SLOT`); `optional: true` + `null`/omitted prunes the node.
 *   2. `valueKind: "metric_number"` rejects non-numeric text unless in `authorizedGaps` or `[待补充：...]`.
 *   3. `UNSLOTTED_STATIC_TEXT_LEAK` rejects unslotted non-decor CJK text leaking from template skeletons.
 *
 * @param {any} frozenLayout
 * @param {any} [slideData]
 */
export function bindDataToLayout(frozenLayout, slideData = null) {
  if (!frozenLayout || typeof frozenLayout !== 'object') {
    throw new Error('bindDataToLayout requires a valid layout object');
  }
  deepFreeze(frozenLayout);

  const hasExplicitData = slideData !== null && slideData !== undefined && typeof slideData === 'object';
  const data = hasExplicitData ? slideData : { slots: {} };
  const validation = validateSlideData(data);
  if (!validation.ok) {
    throw new Error(`Invalid slide data: ${validation.errors.join('; ')}`);
  }

  const layoutClone = JSON.parse(JSON.stringify(frozenLayout));
  const rawSlots = {
    ...(data.slotBindings && typeof data.slotBindings === 'object' && !Array.isArray(data.slotBindings) ? data.slotBindings : {}),
    ...(data.slots && typeof data.slots === 'object' && !Array.isArray(data.slots) ? data.slots : {}),
  };
  const slidePageId = data.pageId || data.slideId || layoutClone.pageId || layoutClone.id || null;
  const slideIdxStr = layoutClone.slideIndex != null ? String(layoutClone.slideIndex) : null;
  const rawGapList = [
    ...(Array.isArray(layoutClone.authorizedGaps) ? layoutClone.authorizedGaps : []),
    ...(Array.isArray(data.authorizedGaps) ? data.authorizedGaps : []),
  ];
  const authorizedGapSlots = new Set();
  const authorizedGapTokens = new Set();
  for (const g of rawGapList) {
    if (typeof g === 'string') {
      const s = g.trim();
      if (!s) continue;
      authorizedGapTokens.add(s);
      authorizedGapSlots.add(s.startsWith('slot:') ? s : `slot:${s}`);
      authorizedGapSlots.add(s.startsWith('slot:') ? s.slice(5) : s);
    } else if (g && typeof g === 'object') {
      const targetSlide = g.pageId ?? g.slideId;
      if (targetSlide != null && slidePageId != null && String(targetSlide) !== String(slidePageId) && String(targetSlide) !== slideIdxStr) {
        continue;
      }
      if (typeof g.slot === 'string' && g.slot.trim()) {
        const gs = g.slot.trim();
        authorizedGapSlots.add(gs.startsWith('slot:') ? gs : `slot:${gs}`);
        authorizedGapSlots.add(gs.startsWith('slot:') ? gs.slice(5) : gs);
      }
      for (const fieldKey of ['token', 'marker', 'field', 'text']) {
        if (typeof g[fieldKey] === 'string' && g[fieldKey].trim()) {
          authorizedGapTokens.add(g[fieldKey].trim());
        }
      }
    }
  }
  const isGapAuthorized = (slotKeys, txt) => {
    for (const sk of slotKeys) {
      if (sk && authorizedGapSlots.has(sk)) return true;
    }
    if (txt) {
      for (const tok of authorizedGapTokens) {
        if (tok && txt.includes(tok)) return true;
      }
    }
    return false;
  };

  /** @type {Record<string, any>} */
  const normalizedBindings = {};

  for (const [rawKey, rawVal] of Object.entries(rawSlots)) {
    const slotKey = rawKey.startsWith('slot:') ? rawKey : `slot:${rawKey}`;
    if (rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal)) {
      // Normalize image shorthand `{ src: "..." }` -> `{ imageSrc: "..." }`
      if (typeof rawVal.src === 'string' && rawVal.imageSrc === undefined) {
        normalizedBindings[slotKey] = { ...rawVal, imageSrc: rawVal.src };
      } else if (Array.isArray(rawVal.rows) && rawVal.table === undefined) {
        normalizedBindings[slotKey] = { table: rawVal };
      } else if (Array.isArray(rawVal.series) && rawVal.chart === undefined) {
        normalizedBindings[slotKey] = { chart: rawVal };
      } else {
        normalizedBindings[slotKey] = rawVal;
      }
    } else {
      normalizedBindings[slotKey] = rawVal;
    }
  }

  const cascadePruneByIds = (nodeList, prunedIds) => {
    if (!Array.isArray(nodeList) || prunedIds.size === 0) return nodeList;
    let changed = true;
    let current = nodeList;
    const filterTree = (list) => {
      const out = [];
      for (const n of list) {
        if (!n || typeof n !== 'object') continue;
        const anchorRef = typeof n.anchorTo === 'string'
          ? n.anchorTo
          : (n.anchorTo?.targetId || n.anchorTo?.nodeId || null);
        const anchorDead = typeof anchorRef === 'string' && prunedIds.has(anchorRef);
        const fromRef = typeof n.from === 'string' ? n.from : (n.from?.nodeId || null);
        const toRef = typeof n.to === 'string' ? n.to : (n.to?.nodeId || null);
        const connDead = n.type === 'connector' && (
          (typeof fromRef === 'string' && prunedIds.has(fromRef)) ||
          (typeof toRef === 'string' && prunedIds.has(toRef))
        );
        if (anchorDead || connDead) {
          if (n.id) prunedIds.add(n.id);
          changed = true;
          continue;
        }
        if (Array.isArray(n.children)) {
          n.children = filterTree(n.children);
        }
        out.push(n);
      }
      return out;
    };
    while (changed) {
      changed = false;
      current = filterTree(current);
    }
    return current;
  };

  if (hasExplicitData && Array.isArray(layoutClone.nodes)) {
    const mergedBindings = { ...(layoutClone.slotBindings || {}), ...normalizedBindings };
    const prunedNodeIds = new Set();
    const collectSubtreeIds = (n, set) => {
      if (!n || typeof n !== 'object') return;
      if (n.id) set.add(n.id);
      if (Array.isArray(n.children)) n.children.forEach((c) => collectSubtreeIds(c, set));
    };

    const guardRepeatTemplate = (repeatNode, slotKey, items) => {
      if (!repeatNode.itemTemplate || typeof repeatNode.itemTemplate !== 'object') return;
      const tplPrunedIds = new Set();
      const inspectTplNode = (tn) => {
        if (!tn || typeof tn !== 'object') return tn;
        const subSlotName = tn.subSlot || (typeof tn.slot === 'string' && tn.slot.trim() ? (tn.slot.startsWith('slot:') ? tn.slot.slice(5) : tn.slot.trim()) : null);
        if (subSlotName) {
          let allNullOrMissing = items.length > 0;
          for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const hasProp = it && typeof it === 'object' && (
              Object.prototype.hasOwnProperty.call(it, subSlotName) ||
              (tn.id && Object.prototype.hasOwnProperty.call(it, tn.id))
            );
            const val = hasProp
              ? (Object.prototype.hasOwnProperty.call(it, subSlotName) ? it[subSlotName] : it[tn.id])
              : undefined;
            if (val === null || val === undefined) {
              if (tn.optional !== true) {
                throw new Error(
                  `MISSING_REQUIRED_SLOT: required repeat subSlot "${slotKey}.${subSlotName}" on item[${i}] is missing or null`,
                );
              }
            } else {
              allNullOrMissing = false;
              if (tn.valueKind === 'metric_number') {
                const txt = extractTextFromBindingValue(val).trim();
                const gapOk = isGapAuthorized([`${slotKey}.${subSlotName}`, subSlotName, `slot:${subSlotName}`, slotKey], txt);
                if (!gapOk && !/\d/.test(txt)) {
                  throw new Error(
                    `METRIC_NUMBER_REQUIRED: repeat subSlot "${slotKey}.${subSlotName}" item[${i}] (valueKind="metric_number") requires a numeric value or authorized gap, got ${JSON.stringify(txt)}`,
                  );
                }
              }
            }
          }
          if (tn.optional === true && allNullOrMissing) {
            collectSubtreeIds(tn, tplPrunedIds);
            return null;
          }
        }
        if (Array.isArray(tn.children)) {
          tn.children = tn.children.map(inspectTplNode).filter(Boolean);
        }
        return tn;
      };
      repeatNode.itemTemplate = inspectTplNode(repeatNode.itemTemplate);
      if (tplPrunedIds.size > 0 && Array.isArray(repeatNode.itemTemplate?.children)) {
        repeatNode.itemTemplate.children = cascadePruneByIds(repeatNode.itemTemplate.children, tplPrunedIds);
      }
    };

    const guardAndPrune = (nodeList) => {
      const kept = [];
      for (const node of nodeList) {
        if (!node || typeof node !== 'object') continue;
        if (typeof node.slot === 'string' && node.slot.trim()) {
          const slotKey = node.slot.startsWith('slot:') ? node.slot : `slot:${node.slot}`;
          const hasKey = Object.prototype.hasOwnProperty.call(mergedBindings, slotKey);
          const boundVal = hasKey ? mergedBindings[slotKey] : undefined;
          if (!hasKey || boundVal === null || boundVal === undefined) {
            if (node.optional === true) {
              // ADR-077: Replaceable backdrop with default extracted `src` stays intact when omitted from `data.json`
              // (only explicit `null` prunes it; passing a file path replaces `src` cleanly).
              if (!hasKey && node.type === 'image' && node.src && (node.isBackdrop === true || node.replaceableBackdrop === true)) {
                delete node.slot;
                kept.push(node);
                continue;
              }
              delete normalizedBindings[slotKey];
              collectSubtreeIds(node, prunedNodeIds);
              continue;
            }
            throw new Error(
              `MISSING_REQUIRED_SLOT: required slot "${slotKey}" on node "${node.id || 'unnamed'}" is missing or null in slideData.slots`,
            );
          }
          if (node.type === 'repeat') {
            const items = Array.isArray(boundVal) ? boundVal : (Array.isArray(boundVal?.items) ? boundVal.items : null);
            if (!items) {
              if (node.optional === true) {
                delete normalizedBindings[slotKey];
                collectSubtreeIds(node, prunedNodeIds);
                continue;
              }
              throw new Error(
                `MISSING_REQUIRED_SLOT: repeat slot "${slotKey}" on node "${node.id || 'unnamed'}" must provide an items array`,
              );
            }
            guardRepeatTemplate(node, slotKey, items);
          } else if (node.valueKind === 'metric_number') {
            const txt = extractTextFromBindingValue(boundVal).trim();
            const isGapAllowed = isGapAuthorized([slotKey, slotKey.slice(5)], txt);
            if (!isGapAllowed && !/\d/.test(txt)) {
              throw new Error(
                `METRIC_NUMBER_REQUIRED: slot "${slotKey}" (valueKind="metric_number") requires a numeric value or authorized gap, got ${JSON.stringify(txt)}`,
              );
            }
          }
        } else if (
          (node.type === 'textbox' || node.type === 'shape') &&
          node.role !== 'decor' &&
          node.staticAllowed !== true
        ) {
          const staticTxt = extractStaticTextFromNode(node);
          if (/[\u4e00-\u9fff]{2,}/.test(staticTxt)) {
            throw new Error(
              `UNSLOTTED_STATIC_TEXT_LEAK: non-decor node "${node.id || 'unnamed'}" has static CJK text ${JSON.stringify(staticTxt)} outside a slot:* binding`,
            );
          }
        }

        if (Array.isArray(node.children)) {
          node.children = guardAndPrune(node.children);
        }
        kept.push(node);
      }
      return kept;
    };
    layoutClone.nodes = guardAndPrune(layoutClone.nodes);
    if (prunedNodeIds.size > 0) {
      layoutClone.nodes = cascadePruneByIds(layoutClone.nodes, prunedNodeIds);
    }
  }

  return {
    ...layoutClone,
    schemaVersion: layoutClone.schemaVersion || '2.1',
    phase: 'phase2',
    mode: layoutClone.mode || 'compose',
    slideIndex: layoutClone.slideIndex ?? 1,
    slotBindings: {
      ...(layoutClone.slotBindings || {}),
      ...normalizedBindings,
    },
    ...(data.recolor ? { recolor: { ...(layoutClone.recolor || {}), ...data.recolor } } : {}),
    speakerNotes: data.speakerNotes !== undefined ? String(data.speakerNotes) : (layoutClone.speakerNotes || ''),
  };
}

function boxInterArea(a, b) {
  const x1 = Math.max(a.minX, b.minX);
  const y1 = Math.max(a.minY, b.minY);
  const x2 = Math.min(a.maxX, b.maxX);
  const y2 = Math.min(a.maxY, b.maxY);
  return x2 > x1 && y2 > y1 ? (x2 - x1) * (y2 - y1) : 0;
}

function hasVisibleFill(node) {
  return Boolean(
    node.fill && (
      (node.fill.kind === 'solid' && node.fill.color?.a > 0.05) ||
      node.fill.kind === 'linear' ||
      node.fill.kind === 'radial'
    ),
  );
}

/**
 * Compiler Auto-Fix Pass 1: `autoFuseOverlayText`.
 * Automatically fuses any floating unfilled `textbox` overlapping >=65% of a filled non-text `shape`
 * (<45% canvas area, non-backdrop) directly into that shape's `text` (`<p:txBody>`), eliminating
 * double-layer capsule drift at compile time.
 *
 * @param {any[]} nodes
 * @param {number} [canvasArea]
 * @returns {{ nodes: any[], fusedCount: number, fusedPairs: Array<{ shapeId: string, textboxId: string }> }}
 */
export function autoFuseOverlayText(nodes, canvasArea = 1280 * 720, fontRegistry = new FontRegistry()) {
  const fusedTextboxIds = new Set();
  const shapeUpdates = new Map();
  const fusedPairs = [];

  const candidateShapes = nodes.filter(
    (n) =>
      n.kind === 'shape' &&
      !n.text &&
      hasVisibleFill(n) &&
      !n.isBackdrop &&
      n.role !== 'decor' &&
      !n.box?.rotationDeg &&
      !n.flipH &&
      !n.flipV &&
      n.geometry !== 'custom' &&
      (n.box.wPx * n.box.hPx) < canvasArea * 0.45,
  );
  const textboxes = nodes.filter((n) => n.kind === 'textbox' && n.text && n.text.lines?.length > 0);

  const shapeInscribedFactors = (shape) => {
    if (shape.inscribed && typeof shape.inscribed.wFactor === 'number') return shape.inscribed;
    const g = String(shape.geometry || shape.preset || shape.shape || 'rect');
    if (g === 'ellipse' || g === 'oval' || g === 'circle') return { wFactor: 0.78, hFactor: 0.78 };
    if (g === 'diamond' || g === 'triangle' || g === 'hexagon' || g === 'chevron' || g === 'homePlate') {
      return { wFactor: 0.80, hFactor: 0.85 };
    }
    return { wFactor: 1.0, hFactor: 1.0 };
  };

  for (const shape of candidateShapes) {
    // Only fuse if exactly one textbox sits predominantly inside this shape
    const matchingTbs = [];
    for (const tb of textboxes) {
      if (fusedTextboxIds.has(tb.id)) continue;
      const tbArea = tb.box.wPx * tb.box.hPx;
      if (tbArea <= 0) continue;
      const inter = boxInterArea(shape.box.aabbPx, tb.box.aabbPx);
      if (inter / tbArea >= 0.65) {
        matchingTbs.push({ tb, ratio: inter / tbArea });
      }
    }
    if (matchingTbs.length === 1) {
      const { tb } = matchingTbs[0];
      fusedTextboxIds.add(tb.id);
      const tbPad = tb.text.padPx || { top: 0, right: 0, bottom: 0, left: 0 };
      const plainText = tb.text.lines.map((l) => (l.runs || []).map((r) => r.text || '').join('')).join('').trim();
      const isCompactBadge = plainText.length > 0 && plainText.length <= 4 && shape.box.hPx <= 56 && shape.box.wPx <= 80;
      const rawLeft = Math.max(0, Math.round(tb.box.xPx - shape.box.xPx));
      const rawRight = Math.max(0, Math.round((shape.box.xPx + shape.box.wPx) - (tb.box.xPx + tb.box.wPx)));
      const rawTop = Math.max(0, Math.round(tb.box.yPx - shape.box.yPx));
      const rawBottom = Math.max(0, Math.round((shape.box.yPx + shape.box.hPx) - (tb.box.yPx + tb.box.hPx)));
      const fusedPad = isCompactBadge
        ? {
            top: Math.min(rawTop + (tbPad.top ?? 0), 1),
            left: Math.min(rawLeft + (tbPad.left ?? 0), 1),
            right: Math.min(rawRight + (tbPad.right ?? 0), 1),
            bottom: Math.min(rawBottom + (tbPad.bottom ?? 0), 1),
          }
        : {
            top: rawTop + (tbPad.top ?? 0),
            left: rawLeft + (tbPad.left ?? 0),
            right: rawRight + (tbPad.right ?? 0),
            bottom: rawBottom + (tbPad.bottom ?? 0),
          };

      let mergedText = { ...tb.text, padPx: fusedPad };
      const srcParas = tb.text.sourceParagraphs || tb.text.paragraphs;
      if (Array.isArray(srcParas) && srcParas.length > 0) {
        const insc = shapeInscribedFactors(shape);
        const effWFactor = isCompactBadge ? Math.max(insc.wFactor, 0.90) : insc.wFactor;
        const effHFactor = isCompactBadge ? Math.max(insc.hFactor, 0.90) : insc.hFactor;
        const innerW = Math.max(4, (shape.box.wPx - fusedPad.left - fusedPad.right) * effWFactor);
        const innerH = Math.max(4, (shape.box.hPx - fusedPad.top - fusedPad.bottom) * effHFactor);
        const insetX = (shape.box.wPx - innerW) / 2;
        const insetY = (shape.box.hPx - innerH) / 2;
        const contentBoxPx = { x: shape.box.xPx + insetX, y: shape.box.yPx + insetY, w: innerW, h: innerH };
        const relaid = layoutParagraphs(srcParas, contentBoxPx, tb.text.vAlign || 'middle', fontRegistry);
        mergedText = {
          ...tb.text,
          ...relaid,
          padPx: fusedPad,
          vAlign: tb.text.vAlign || 'middle',
          sourceParagraphs: srcParas,
        };
      }

      shapeUpdates.set(shape.id, Object.freeze({
        ...shape,
        slot: shape.slot || tb.slot,
        text: mergedText,
        _autoFusedFromTextbox: tb.id,
      }));
      fusedPairs.push({ shapeId: shape.id, textboxId: tb.id });
    }
  }

  if (fusedPairs.length === 0) {
    return { nodes, fusedCount: 0, fusedPairs };
  }

  const nextNodes = [];
  for (const n of nodes) {
    if (fusedTextboxIds.has(n.id)) continue;
    nextNodes.push(shapeUpdates.get(n.id) || n);
  }
  return { nodes: nextNodes, fusedCount: fusedPairs.length, fusedPairs };
}

/**
 * Rebuild `ResolvedText` from a node's existing `text.lines` with modified paragraph/run properties.
 */
function relayoutNodeText(node, paragraphs, fontRegistry, vAlignOverride) {
  const text = node.text;
  const contentBoxPx = text.contentBoxPx || {
    x: node.box.xPx + (text.padPx?.left || 0),
    y: node.box.yPx + (text.padPx?.top || 0),
    w: Math.max(4, node.box.wPx - (text.padPx?.left || 0) - (text.padPx?.right || 0)),
    h: Math.max(4, node.box.hPx - (text.padPx?.top || 0) - (text.padPx?.bottom || 0)),
  };
  const vAlign = vAlignOverride || text.vAlign || (node.kind === 'shape' ? 'middle' : 'top');
  const next = layoutParagraphs(paragraphs, contentBoxPx, vAlign, fontRegistry);
  return {
    ...next,
    padPx: text.padPx,
    shapeClass: text.shapeClass,
    isAngledShape: text.isAngledShape,
    contentBoxPx,
    vAlign,
    sourceParagraphs: paragraphs,
  };
}

/**
 * Extract logical paragraphs from a `ResolvedText` (prefers stored `sourceParagraphs`, falls back to lines).
 */
function extractParagraphsFromResolvedText(text) {
  if (Array.isArray(text.sourceParagraphs) && text.sourceParagraphs.length > 0) {
    return text.sourceParagraphs.map((p) => ({
      ...p,
      runs: (p.runs || []).map((r) => ({ ...r })),
    }));
  }
  return (text.lines || []).map((l) => ({
    align: l.align || 'left',
    lineHeight: l.lineHeight || 1.25,
    spaceBefore: 0,
    spaceAfter: 0,
    bullet: l.bullet,
    runs: (l.runs || []).map((r) => ({ ...r })),
  }));
}

/**
 * Compiler Auto-Fix Pass 2: `balanceHeadlineWidows`.
 * For `>=20pt` headlines with `>=2` lines where the last line has 1 char (single-char orphan):
 * - First tries tightening `letterSpacingPx` (`-0.25`, emitting `<a:rPr spc="-25"/>`); if it fits in fewer lines, keeps it.
 * - Otherwise pulls the last 2 chars from the penultimate line onto the last line so no 1-char widow remains.
 *
 * @param {any[]} nodes
 * @param {FontRegistry} [fontRegistry]
 */
export function balanceHeadlineWidows(nodes, fontRegistry = new FontRegistry()) {
  let fixedCount = 0;
  const nextNodes = nodes.map((node) => {
    const text = node.text;
    if (!text || !Array.isArray(text.lines) || text.lines.length < 2) return node;
    const firstRun = text.lines[0]?.runs?.[0];
    if (!firstRun || firstRun.fontSizePt < 20) return node;
    const lastLine = text.lines[text.lines.length - 1];
    const lastText = (lastLine.runs || []).map((r) => r.text).join('').trim();
    if (lastText.length !== 1) return node;

    const origLineCount = text.lines.length;
    const paras = extractParagraphsFromResolvedText(text);

    // Strategy A: try slight negative tracking spc="-25" (-0.25pt ≈ -0.33px)
    const tightenedParas = paras.map((p) => ({
      ...p,
      runs: p.runs.map((r) => ({ ...r, letterSpacingPx: -0.33, spcHundredthsPt: -25 })),
    }));
    const triedTight = relayoutNodeText(node, tightenedParas, fontRegistry);
    if (triedTight.lines.length < origLineCount) {
      fixedCount++;
      return Object.freeze({ ...node, text: triedTight, _autoBalancedWidow: 'tracking' });
    }

    // Strategy B: insert explicit \n before the last 3 chars (2 moved + 1 orphan) in logical paragraphs
    // and re-run relayoutNodeText so OOXML emits native <a:br/> and visual lines stay 100% synced.
    const penLine = text.lines[origLineCount - 2];
    const penText = (penLine.runs || []).map((r) => r.text).join('');
    if (penText.length >= 4 && paras.length > 0) {
      const rebalParas = paras.map((p) => ({
        ...p,
        runs: (p.runs || []).map((r) => ({ ...r })),
      }));
      let targetPara = null;
      for (let pi = rebalParas.length - 1; pi >= 0; pi--) {
        const pTxt = rebalParas[pi].runs.map((r) => r.text || '').join('').trim();
        if (pTxt.length >= 5) {
          targetPara = rebalParas[pi];
          break;
        }
      }
      if (targetPara) {
        const tailChars = 2 + lastText.length;
        let remaining = tailChars;
        let inserted = false;
        for (let ri = targetPara.runs.length - 1; ri >= 0; ri--) {
          const run = targetPara.runs[ri];
          const t = String(run.text || '');
          if (!t) continue;
          if (t.length > remaining) {
            const cut = t.length - remaining;
            run.text = `${t.slice(0, cut)}\n${t.slice(cut)}`;
            inserted = true;
            break;
          }
          remaining -= t.length;
        }
        if (inserted) {
          const rebalLayout = relayoutNodeText(node, rebalParas, fontRegistry);
          fixedCount++;
          return Object.freeze({
            ...node,
            text: rebalLayout,
            _autoBalancedWidow: 'rebalance',
          });
        }
      }
    }

    return node;
  });

  return { nodes: nextNodes, fixedCount };
}

/**
 * Compiler Auto-Fix Pass 3: `boundedMicroFit`.
 * For text nodes overflowing by `<=18%` of box height (within micro-fit budget):
 * 1. First tightens `lineHeight` (`1.25 -> 1.15`).
 * 2. If still overflowing, uniformly shrinks `fontSizePt` in `0.5pt` steps up to `1.5pt`
 *    (never dropping below `10.5pt` body floor; synchronized across all cards in a `repeat` group).
 *
 * @param {any[]} nodes
 * @param {FontRegistry} [fontRegistry]
 */
export function boundedMicroFit(nodes, fontRegistry = new FontRegistry()) {
  const MIN_BODY_PT = 10.5;
  let fittedCount = 0;

  // Group repeat nodes by (groupId + subSlot) so font-size adjustments stay 100% uniform across cards
  /** @type {Map<string, number>} */
  const repeatGroupDelta = new Map();
  /** @type {Map<string, number>} */
  const repeatGroupLineHeight = new Map();

  const tryFitNode = (node) => {
    const text = node.text;
    if (!text || text.overflowPx <= 2) return null;
    const boxH = Math.max(1, node.box.hPx);
    if (text.overflowPx / boxH > 0.18) return null; // Beyond 18% -> leave for Spatial Fit error

    const paras = extractParagraphsFromResolvedText(text);
    // Step 1: tighten lineHeight to 1.15
    const lhTightParas = paras.map((p) => ({
      ...p,
      lineHeight: Math.min(p.lineHeight || 1.25, 1.15),
    }));
    const lhRes = relayoutNodeText(node, lhTightParas, fontRegistry);
    if (lhRes.overflowPx <= 2) {
      return { text: lhRes, deltaPt: 0, lineHeight: 1.15 };
    }

    // Step 2: shrink fontSizePt by 0.5pt, 1.0pt, 1.5pt (floor 10.5pt)
    for (const delta of [0.5, 1.0, 1.5]) {
      const shrunkParas = lhTightParas.map((p) => ({
        ...p,
        runs: p.runs.map((r) => ({
          ...r,
          fontSizePt: Math.max(MIN_BODY_PT, Math.round((r.fontSizePt - delta) * 100) / 100),
        })),
      }));
      const res = relayoutNodeText(node, shrunkParas, fontRegistry);
      if (res.overflowPx <= 2) {
        return { text: res, deltaPt: -delta, lineHeight: 1.15 };
      }
    }
    return null;
  };

  const getSyncGroupKey = (node) => {
    if (node.repeatMeta) return `repeat::${node.repeatMeta.groupId}::${node.repeatMeta.subSlot}`;
    if (typeof node.peerSyncGroup === 'string' && node.peerSyncGroup.trim()) return `peer::${node.peerSyncGroup.trim()}`;
    return null;
  };

  // Pass 1: discover required uniform delta for repeat subSlots & peerSyncGroup peers
  for (const node of nodes) {
    const key = getSyncGroupKey(node);
    if (!key || !node.text || node.text.overflowPx <= 2) continue;
    const fit = tryFitNode(node);
    if (fit) {
      const prevDelta = repeatGroupDelta.get(key) ?? 0;
      if (fit.deltaPt < prevDelta) repeatGroupDelta.set(key, fit.deltaPt);
      repeatGroupLineHeight.set(key, Math.min(repeatGroupLineHeight.get(key) ?? 1.25, fit.lineHeight));
    }
  }

  // Pass 2: apply fits
  const nextNodes = nodes.map((node) => {
    if (!node.text) return node;
    const key = getSyncGroupKey(node);
    if (key) {
      if (repeatGroupDelta.has(key) || repeatGroupLineHeight.has(key)) {
        const delta = repeatGroupDelta.get(key) ?? 0;
        const lh = repeatGroupLineHeight.get(key) ?? 1.15;
        const paras = extractParagraphsFromResolvedText(node.text).map((p) => ({
          ...p,
          lineHeight: Math.min(p.lineHeight || 1.25, lh),
          runs: p.runs.map((r) => ({
            ...r,
            fontSizePt: delta < 0 ? Math.max(MIN_BODY_PT, Math.round((r.fontSizePt + delta) * 100) / 100) : r.fontSizePt,
          })),
        }));
        fittedCount++;
        return Object.freeze({ ...node, text: relayoutNodeText(node, paras, fontRegistry), _autoMicroFitted: true });
      }
      return node;
    }

    const fit = tryFitNode(node);
    if (fit) {
      fittedCount++;
      return Object.freeze({ ...node, text: fit.text, _autoMicroFitted: true });
    }
    return node;
  });

  return { nodes: nextNodes, fittedCount };
}

function compositeFillOverBg(fill, bgColor, bgBox = null, pt = null) {
  if (!fill || fill.kind === 'none') return bgColor;
  const sampled = sampleFillAtPoint(fill, bgBox, pt?.x ?? 0, pt?.y ?? 0);
  if (sampled && (sampled.a ?? 1) > 0.05) {
    return compositeRgbaOver(sampled, bgColor);
  }
  return bgColor;
}

/**
 * Compiler Auto-Fix Pass 4: `resolveAutoContrastColors`.
 * For any text run marked `autoColor: true` (from `color: "auto"`), computes the effective
 * surface color underneath (shape fill, underlying filled backdrop/mask, or sampled cover image luma)
 * and assigns `#FFFFFF` or `#0F172A` with the higher WCAG contrast ratio.
 *
 * @param {any[]} nodes
 * @param {{ r: number, g: number, b: number, a: number, hex6: string }} slideBgColor
 * @param {Map<string, number>} [imageLumaMap] Optional map of `node.id -> sampled luma (0..1)` or `${textNodeId}::${imgNodeId} -> luma`
 * @param {any} [slideBgFill]
 * @param {{ xPx: number, yPx: number, wPx: number, hPx: number } | null} [canvasBox]
 */
export function resolveAutoContrastColors(nodes, slideBgColor, imageLumaMap = new Map(), slideBgFill = null, canvasBox = null) {
  const WHITE = resolveColorToRGBA('#FFFFFF', {});
  const DARK_SLATE = resolveColorToRGBA('#0F172A', {});
  let resolvedCount = 0;

  const findEffectiveSurface = (node) => {
    const pt = { x: node.box.xPx + node.box.wPx / 2, y: node.box.yPx + node.box.hPx / 2 };
    let surface = (slideBgFill && canvasBox)
      ? (sampleFillAtPoint(slideBgFill, canvasBox, pt.x, pt.y) || slideBgColor)
      : slideBgColor;
    // Scan lower z-index nodes overlapping this node
    const nodeArea = Math.max(1, node.box.wPx * node.box.hPx);
    for (const bg of nodes) {
      if (bg.id === node.id || bg.zIndex >= node.zIndex) continue;
      const inter = boxInterArea(bg.box.aabbPx, node.box.aabbPx);
      if (inter / nodeArea < 0.45) continue;
      const localKey = `${node.id}::${bg.id}`;
      if (bg.kind === 'image' && (imageLumaMap.has(localKey) || imageLumaMap.has(bg.id))) {
        const luma = imageLumaMap.has(localKey) ? imageLumaMap.get(localKey) : imageLumaMap.get(bg.id);
        const v = Math.round(Math.max(0, Math.min(1, luma)) * 255);
        surface = { r: v, g: v, b: v, a: 1, hex6: luma > 0.5 ? '#FFFFFF' : '#000000' };
      } else if ((bg.kind === 'shape' || bg.kind === 'svgPath') && hasVisibleFill(bg)) {
        surface = compositeFillOverBg(bg.fill, surface, bg.box, pt);
      }
    }
    if (node.kind === 'shape' && hasVisibleFill(node)) {
      surface = compositeFillOverBg(node.fill, surface, node.box, pt);
    }
    return surface;
  };

  const nextNodes = nodes.map((node) => {
    if (!node.text || !Array.isArray(node.text.lines)) return node;
    if (node.role === 'decor') return node;
    const hasAuto = node.text.lines.some((l) => (l.runs || []).some((r) => r.autoColor));
    if (!hasAuto) return node;

    const surface = findEffectiveSurface(node);
    const whiteRatio = wcagContrastRatio(WHITE, surface);
    const darkRatio = wcagContrastRatio(DARK_SLATE, surface);
    const chosen = whiteRatio >= darkRatio ? WHITE : DARK_SLATE;
    resolvedCount++;

    const nextLines = node.text.lines.map((l) => ({
      ...l,
      runs: (l.runs || []).map((r) => (r.autoColor ? { ...r, color: chosen } : r)),
    }));
    const nextParagraphs = Array.isArray(node.text.paragraphs)
      ? node.text.paragraphs.map((p) => ({
          ...p,
          runs: (p.runs || []).map((r) => (r.autoColor ? { ...r, color: chosen } : r)),
        }))
      : undefined;
    const nextSourceParas = Array.isArray(node.text.sourceParagraphs)
      ? node.text.sourceParagraphs.map((p) => ({
          ...p,
          runs: (p.runs || []).map((r) => (r.autoColor ? { ...r, color: chosen } : r)),
        }))
      : undefined;

    return Object.freeze({
      ...node,
      text: {
        ...node.text,
        lines: nextLines,
        ...(nextParagraphs ? { paragraphs: nextParagraphs } : {}),
        ...(nextSourceParas ? { sourceParagraphs: nextSourceParas } : {}),
      },
      _autoContrastResolved: chosen.hex6,
    });
  });

  return { nodes: nextNodes, resolvedCount };
}

/**
 * Run all 4 built-in compiler auto-fix passes on a slide's resolved nodes.
 */
export function applyCompilerAutoFixPasses(nodes, {
  slideBgColor,
  slideBgFill = null,
  canvasBox = null,
  canvasArea = 1280 * 720,
  fontRegistry = new FontRegistry(),
  imageLumaMap = new Map(),
}) {
  const pass1 = autoFuseOverlayText(nodes, canvasArea, fontRegistry);
  const pass2 = balanceHeadlineWidows(pass1.nodes, fontRegistry);
  const pass3 = boundedMicroFit(pass2.nodes, fontRegistry);
  const pass4 = resolveAutoContrastColors(pass3.nodes, slideBgColor, imageLumaMap, slideBgFill, canvasBox);
  return {
    nodes: pass4.nodes,
    report: {
      fusedOverlayCount: pass1.fusedCount,
      balancedWidowCount: pass2.fixedCount,
      microFittedCount: pass3.fittedCount,
      autoContrastCount: pass4.resolvedCount,
    },
  };
}

/**
 * Async post-pass for a single `ResolvedSlide`:
 * 1. Generates crisp theme-adaptive wireframe PNGs for any `isPlaceholder: true` image nodes
 *    (with 3-zone obstacle avoidance from overlapping text/shapes) and stores them in `mediaAssets`.
 * 2. Samples cover PNG luminance for any `color: "auto"` text nodes sitting over images and
 *    re-evaluates `resolveAutoContrastColors`.
 *
 * @param {any} resolvedSlide
 * @param {{ contract?: any, mediaAssets: Map<string, any> }} ctx
 */
export async function materializeSlidePlaceholdersAndAutoContrast(resolvedSlide, { contract, mediaAssets }) {
  const bgColor = resolvedSlide.background?.kind === 'solid'
    ? resolvedSlide.background.color
    : resolvedSlide.background?.stops?.[0]?.color || resolvedSlide.background?.fallbackColor || { r: 255, g: 255, b: 255, a: 1, hex6: '#FFFFFF' };
  const bgLuma = (0.2126 * bgColor.r + 0.7152 * bgColor.g + 0.0722 * bgColor.b) / 255;
  const isDarkTheme = bgLuma < 0.45;

  const placeholderGuide = [];
  const nextNodes = [];
  const imageLumaMap = new Map();

  for (const node of resolvedSlide.nodes) {
    if (node.kind === 'image' && node.isPlaceholder) {
      // Collect overlapping foreground nodes as obstacle avoidBoxes (relative to this image box)
      const avoidBoxes = [];
      for (const other of resolvedSlide.nodes) {
        if (other.id === node.id || other.zIndex <= node.zIndex) continue;
        const inter = boxInterArea(node.box.aabbPx, other.box.aabbPx);
        if (inter > 0) {
          avoidBoxes.push({
            x: Math.max(0, other.box.xPx - node.box.xPx),
            y: Math.max(0, other.box.yPx - node.box.yPx),
            w: other.box.wPx,
            h: other.box.hPx,
          });
        }
      }

      const generated = await generateWireframePlaceholderPng({
        width: Math.round(node.box.wPx),
        height: Math.round(node.box.hPx),
        dark: isDarkTheme,
        themeBgColor: bgColor,
        themeAccentColor: contract?.palette?.accent1 || resolvedSlide.themeAccentColor || null,
        label: node.placeholderBitmapLabel || '',
        avoidBoxes,
      });

      mediaAssets.set(generated.hash, {
        bytes: generated.bytes,
        width: generated.width,
        height: generated.height,
        ext: '.png',
        contentType: 'image/png',
        hash: generated.hash,
      });

      placeholderGuide.push({
        slideIndex: resolvedSlide.slideIndex,
        pageId: resolvedSlide.pageId || null,
        nodeId: node.id,
        slot: node.slot || null,
        displayName: node.displayName,
        recommendedSizePx: `${Math.round(node.box.wPx)}x${Math.round(node.box.hPx)}`,
        aspectRatio: generated.aspectLabel,
        description: node.placeholderLabel || node.id,
      });

      nextNodes.push(Object.freeze({
        ...node,
        mediaHash: generated.hash,
        mimeType: 'image/png',
        naturalWidthPx: generated.width,
        naturalHeightPx: generated.height,
        srcRect: { l: 0, t: 0, r: 0, b: 0 },
      }));
    } else {
      nextNodes.push(node);
    }
  }

  // Sample image luma for any image nodes with PNG bytes when any text node uses `color: "auto"`
  const autoTextNodes = nextNodes.filter((n) => n.text?.lines?.some((l) => l.runs?.some((r) => r.autoColor)));
  if (autoTextNodes.length > 0) {
    const mediaByHash = new Map();
    if (mediaAssets instanceof Map) {
      for (const [k, asset] of mediaAssets.entries()) {
        if (asset?.hash) mediaByHash.set(asset.hash, asset);
        mediaByHash.set(k, asset);
      }
    }
    for (const img of nextNodes) {
      if (img.kind !== 'image') continue;
      const asset = mediaByHash.get(img.mediaHash);
      if (!asset?.bytes || asset.contentType !== 'image/png') continue;
      let sampledSpecific = false;
      for (const tn of autoTextNodes) {
        if (tn.zIndex <= img.zIndex) continue;
        const inter = boxInterArea(img.box.aabbPx, tn.box.aabbPx);
        const tnArea = Math.max(1, tn.box.wPx * tn.box.hPx);
        if (inter / tnArea < 0.45) continue;
        const ix0 = Math.max(img.box.xPx, tn.box.xPx);
        const iy0 = Math.max(img.box.yPx, tn.box.yPx);
        const ix1 = Math.min(img.box.xPx + img.box.wPx, tn.box.xPx + tn.box.wPx);
        const iy1 = Math.min(img.box.yPx + img.box.hPx, tn.box.yPx + tn.box.hPx);
        const relRect = {
          x: Math.max(0, Math.min(1, (ix0 - img.box.xPx) / Math.max(1, img.box.wPx))),
          y: Math.max(0, Math.min(1, (iy0 - img.box.yPx) / Math.max(1, img.box.hPx))),
          w: Math.max(0.02, Math.min(1, (ix1 - ix0) / Math.max(1, img.box.wPx))),
          h: Math.max(0.02, Math.min(1, (iy1 - iy0) / Math.max(1, img.box.hPx))),
        };
        const localLuma = await sampleImageRegionLuma(asset.bytes, relRect);
        if (typeof localLuma === 'number') {
          imageLumaMap.set(`${tn.id}::${img.id}`, localLuma);
          sampledSpecific = true;
        }
      }
      if (!sampledSpecific) {
        const luma = await sampleImageRegionLuma(asset.bytes);
        if (typeof luma === 'number') imageLumaMap.set(img.id, luma);
      }
    }
  }

  const canvasBox = { xPx: 0, yPx: 0, wPx: contract?.canvas?.widthPx ?? 1280, hPx: contract?.canvas?.heightPx ?? 720 };
  const contrastPass = imageLumaMap.size > 0
    ? resolveAutoContrastColors(nextNodes, bgColor, imageLumaMap, resolvedSlide.background, canvasBox)
    : { nodes: nextNodes };

  return {
    slide: Object.freeze({
      ...resolvedSlide,
      nodes: Object.freeze(contrastPass.nodes),
    }),
    placeholderGuide,
  };
}
