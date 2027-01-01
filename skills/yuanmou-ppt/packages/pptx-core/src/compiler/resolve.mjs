/**
 * Stage 1 Declarative Compiler: `Deck IR v2 -> Resolved SceneGraph` (v2.0.0-beta.1).
 *
 * Solves local Flex / Grid / Stack / Layers containers into flattened absolute
 * `px` & `emu` boxes, evaluates theme colors & gradients, computes rotated AABBs
 * (Bug 1 fixed), applies real geometric inscribed boxes & compact badge padding
 * (Bug 3 fixed), supports `anchorTo` relative snapping, node-port `connector`
 * endpoints, and `{ type: "icon", name, color }` native vector icons (Arch 3),
 * wraps multi-run text via pure-JS `.ttf/.otf/.ttc` FontRegistry, normalizes
 * `svgPath` & rounded trapezoids, applies Phase-2 `skeletonFrom` + `slotBindings`
 * + `recolor` onto Phase-1 skeletons without mutating locked rigid geometry,
 * computes `slot_budgets.json` with inscribed-width factors, and emits hierarchical
 * elastic geometry lock snapshots (rigid vs elastic text layers).
 *
 * 100% browser-isomorphic: zero `node:*`, zero `Buffer`.
 */

import { pxToEmu, normalizeInsetsPx } from '../units.mjs';
import { sha256Hex } from '../util/bytes.mjs';
import {
  DEFAULT_THEME_COLORS,
  rgbToHex6,
  rgbToHsl,
  hslToRgb,
  resolveColorToRGBA,
  resolveFillSpec,
  relativeLuminance,
  wcagContrastRatio,
  sampleFillAtPoint,
  compositeRgbaOver,
  pickRestrainedContrastColor,
} from '../color/eval.mjs';
import { FontRegistry, layoutParagraphs } from '../font/metrics.mjs';
import { parseSvgPathToCommands, buildRoundedTrapezoidPath, rotatedBoundingBox, normalizeShapePreset } from '../geometry.mjs';
import { computeImagePlacementAndCrop } from '../media.mjs';
import { getCommercialIconPath } from '../icons/catalog.mjs';
import { FORBIDDEN_REPEAT_STYLE_KEYS, validateRepeatItemPayload } from '../ir/validator.mjs';
import {
  DEFAULT_TYPE_SCALE,
  extractSchemeClr,
  resolveFontSizePt,
  applyCompilerAutoFixPasses,
} from './autofix.mjs';
import { expandMacroNodes } from './macros.mjs';

const FORBIDDEN_REPEAT_BINDING_KEYS = new Set([
  ...FORBIDDEN_REPEAT_STYLE_KEYS,
  'itemTemplate', 'variantCycle', 'layout', 'columns', 'gap', 'rowGap', 'colGap',
  'staggerY', 'staggerMode', 'staggerHeightDelta',
]);

/**
 * Deterministic expansion geometry solver for `type: "repeat"` containers.
 * - Keeps outer envelope `rect` strictly locked (0px drift).
 * - Multi-row grid (e.g. `4+3` = 7 items -> `4×2` = 8 items): keeps exact `columns` & `numRows`,
 *   auto-filling the 8th cell with zero card-size or font-size compression.
 * - Single-row (`layout: "row"`, e.g. `1×7` -> `1×8`): first tightens `gap` proportionally
 *   (floor `8px`), then divides column width equally; if single-column width drops below `115px`
 *   and the container is not a pure timeline node, automatically folds into a `2×ceil(N/2)` grid
 *   (e.g., `2×4` for 8 items).
 *
 * @param {{
 *   rect: { x: number, y: number, w: number, h: number },
 *   layout?: 'grid' | 'row',
 *   columns?: number,
 *   gap?: number,
 *   colGap?: number,
 *   rowGap?: number,
 *   baseCount?: number,
 *   count: number,
 *   isTimeline?: boolean,
 * }} spec
 */
export function solveRepeatLayout(spec) {
  const { rect, count } = spec;
  const layout = spec.layout || 'grid';
  const baseGap = typeof spec.gap === 'number' ? spec.gap : 12;
  const baseColGap = typeof spec.colGap === 'number' ? spec.colGap : baseGap;
  const baseRowGap = typeof spec.rowGap === 'number' ? spec.rowGap : baseGap;
  const baseCount = typeof spec.baseCount === 'number' ? spec.baseCount : 0;
  const isTimeline = Boolean(spec.isTimeline);
  const rawStaggerY = typeof spec.staggerY === 'number' && Number.isFinite(spec.staggerY) ? spec.staggerY : 0;
  const staggerMode = spec.staggerMode === 'grow-up' || (typeof spec.staggerHeightDelta === 'number' && spec.staggerHeightDelta !== 0)
    ? 'grow-up'
    : 'step';

  if (!count || count <= 0) {
    return {
      numCols: 0,
      numRows: 0,
      colGap: baseColGap,
      rowGap: baseRowGap,
      cellW: 0,
      cellH: 0,
      foldedToTwoRows: false,
      cells: [],
    };
  }

  let numCols;
  let numRows;
  let effColGap = baseColGap;
  let effRowGap = baseRowGap;
  let cellW;
  let cellH;
  let foldedToTwoRows = false;

  if (layout === 'row') {
    const refCount = baseCount > 1 ? baseCount : (typeof spec.columns === 'number' && spec.columns > 1 ? spec.columns : count);
    if (count > refCount && refCount > 1) {
      const scaled = (baseColGap * (refCount - 1)) / Math.max(1, count - 1);
      effColGap = Math.max(8, Math.min(baseColGap, Math.round(scaled * 100) / 100));
    } else {
      effColGap = baseColGap;
    }

    const singleRowCellW = (rect.w - effColGap * Math.max(0, count - 1)) / count;
    const allowFold = !(rawStaggerY !== 0 && count <= 6);
    if (singleRowCellW < 115 && !isTimeline && allowFold && count >= 4) {
      // Auto-fold into 2-row grid (e.g. 8 items -> 2x4)
      numRows = 2;
      numCols = Math.ceil(count / 2);
      effColGap = Math.max(8, baseColGap);
      effRowGap = Math.max(8, baseRowGap);
      cellW = (rect.w - effColGap * Math.max(0, numCols - 1)) / numCols;
      cellH = (rect.h - effRowGap * (numRows - 1)) / numRows;
      foldedToTwoRows = true;
    } else {
      numRows = 1;
      numCols = count;
      effRowGap = 0;
      cellW = singleRowCellW;
      cellH = rect.h;
    }
  } else if (layout === 'column') {
    numCols = 1;
    numRows = count;
    effColGap = 0;
    const refCount = baseCount > 1 ? baseCount : count;
    if (count > refCount && refCount > 1) {
      const scaled = (baseRowGap * (refCount - 1)) / Math.max(1, count - 1);
      effRowGap = Math.max(6, Math.min(baseRowGap, Math.round(scaled * 100) / 100));
    } else {
      effRowGap = baseRowGap;
    }
    cellW = rect.w;
    cellH = (rect.h - effRowGap * Math.max(0, count - 1)) / count;
  } else {
    numCols = typeof spec.columns === 'number' && spec.columns > 0
      ? spec.columns
      : Math.max(1, Math.ceil(Math.sqrt(Math.max(count, baseCount || 1))));
    numRows = Math.max(1, Math.ceil(count / numCols));
    effColGap = baseColGap;
    effRowGap = baseRowGap;
    cellW = (rect.w - effColGap * Math.max(0, numCols - 1)) / numCols;
    cellH = (rect.h - effRowGap * Math.max(0, numRows - 1)) / numRows;
  }

  // ADR-039: Envelope-clamped staircase staggerY (single-row only; strictly inside rect.y..rect.y+rect.h)
  const useStagger = rawStaggerY !== 0 && numRows === 1 && numCols > 1 && rect.h > 24;
  let stepSpan = 0;
  let effStep = 0;
  if (useStagger) {
    stepSpan = Math.min(Math.abs(rawStaggerY) * (numCols - 1), rect.h * 0.65);
    effStep = Math.sign(rawStaggerY) * (stepSpan / (numCols - 1));
    cellH = rect.h - stepSpan;
  }

  const cells = [];
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / numCols);
    const col = i % numCols;
    let cy = rect.y + row * (cellH + effRowGap);
    let ch = cellH;
    if (useStagger) {
      if (staggerMode === 'grow-up') {
        const absStep = Math.abs(effStep);
        const topOffset = effStep < 0
          ? stepSpan - col * absStep
          : col * absStep;
        cy = rect.y + topOffset;
        ch = rect.h - topOffset;
      } else {
        cy = effStep < 0
          ? rect.y + stepSpan + col * effStep
          : rect.y + col * effStep;
        ch = rect.h - stepSpan;
      }
    }
    cells.push({
      x: Math.round((rect.x + col * (cellW + effColGap)) * 100) / 100,
      y: Math.round(cy * 100) / 100,
      w: Math.round(cellW * 100) / 100,
      h: Math.round(ch * 100) / 100,
      row,
      col,
    });
  }

  return {
    numCols,
    numRows,
    colGap: effColGap,
    rowGap: effRowGap,
    cellW: Math.round(cellW * 100) / 100,
    cellH: Math.round(cellH * 100) / 100,
    foldedToTwoRows,
    cells,
  };
}

function replaceVariantToken(val, variant) {
  if (!variant || typeof val !== 'string') return val;
  if (val === 'variant:accent' && (variant.accent || variant.accentColor)) {
    return variant.accent || variant.accentColor;
  }
  if (val === 'variant:fill' && typeof variant.fill === 'string') return variant.fill;
  if (val === 'variant:stroke') {
    if (typeof variant.stroke === 'string') return variant.stroke;
    if (variant.stroke && typeof variant.stroke.color === 'string') return variant.stroke.color;
  }
  return val;
}

/**
 * Transform child `rect`s inside `repeat` `group`/`layers` items from local item coordinates
 * into the assigned `solvedLayout.cells[i]` bounds without mutating global `group` macro semantics (ADR-031).
 */
function transformRepeatItemCoords(clone, cell) {
  if (!clone || typeof clone !== 'object' || !cell) return;
  let refX = 0;
  let refY = 0;
  let refW = cell.w;
  let refH = cell.h;
  const hasRootRect = clone.rect && typeof clone.rect.w === 'number' && clone.rect.w > 0 && typeof clone.rect.h === 'number' && clone.rect.h > 0;
  if (hasRootRect) {
    refX = Number(clone.rect.x) || 0;
    refY = Number(clone.rect.y) || 0;
    refW = clone.rect.w;
    refH = clone.rect.h;
  } else if ((clone.type === 'group' || clone.type === 'layers') && Array.isArray(clone.children)) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const collectBounds = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node.rect && typeof node.rect.x === 'number' && typeof node.rect.y === 'number') {
        const w = Number(node.rect.w) || 0;
        const h = Number(node.rect.h) || 0;
        if (node.rect.x < minX) minX = node.rect.x;
        if (node.rect.y < minY) minY = node.rect.y;
        if (node.rect.x + w > maxX) maxX = node.rect.x + w;
        if (node.rect.y + h > maxY) maxY = node.rect.y + h;
      }
      if ((node.type === 'group' || node.type === 'layers') && Array.isArray(node.children)) {
        node.children.forEach(collectBounds);
      }
    };
    clone.children.forEach(collectBounds);
    if (Number.isFinite(minX) && Number.isFinite(maxX)) {
      if (maxX > cell.w * 1.05 || maxY > cell.h * 1.05) {
        refX = minX > cell.w * 0.5 ? minX : 0;
        refY = minY > cell.h * 0.5 ? minY : 0;
        refW = Math.max(cell.w, maxX - refX);
        refH = Math.max(cell.h, maxY - refY);
      }
    }
  }

  // Always strip root `clone.rect` so `solveNode` binds the item strictly to `solvedLayout.cells[i]`
  delete clone.rect;

  if (clone.type !== 'group' && clone.type !== 'layers') return;

  const sx = refW > 0 ? cell.w / refW : 1;
  const sy = refH > 0 ? cell.h / refH : 1;
  const r2 = (v) => Math.round(v * 100) / 100;

  const mapContainerChildren = (container) => {
    if (!container || !Array.isArray(container.children)) return;
    for (const ch of container.children) {
      if (!ch || typeof ch !== 'object') continue;
      if (ch.rect && typeof ch.rect.x === 'number' && typeof ch.rect.y === 'number') {
        const origW = Number(ch.rect.w) || 0;
        const origH = Number(ch.rect.h) || 0;
        let nx = cell.x + (ch.rect.x - refX) * sx;
        let ny = cell.y + (ch.rect.y - refY) * sy;
        let nw = origW * sx;
        let nh = origH * sy;
        const isCircularOrIcon =
          (ch.type === 'icon' ||
            (ch.type === 'shape' && (ch.preset === 'ellipse' || ch.geometry === 'ellipse' || ch.shape === 'ellipse'))) &&
          Math.abs(origW - origH) <= 1.5 &&
          origW > 0;
        if (isCircularOrIcon && Math.abs(sx - sy) > 0.01) {
          const sUniform = Math.min(sx, sy);
          const uw = origW * sUniform;
          const uh = origH * sUniform;
          nx += (nw - uw) / 2;
          ny += (nh - uh) / 2;
          nw = uw;
          nh = uh;
        }
        ch.rect = { x: r2(nx), y: r2(ny), w: r2(nw), h: r2(nh) };
      }
      if (ch.type === 'group' || ch.type === 'layers') {
        mapContainerChildren(ch);
      }
    }
  };
  mapContainerChildren(clone);
}

/**
 * Clone `itemTemplate` for a single repeat instance, apply `variantCycle[i % len]`,
 * hydrate pure content from `itemData`, rewrite local `id`/`anchorTo`/`connector` refs,
 * map local `group`/`layers` coords into `cell`, and attach `_repeatMeta` for `G10` auditing.
 */
function instantiateRepeatItem(repeatNode, itemIndex, itemData, variantCycle, fontSizeDeltaPt = 0, inheritedInlineStyles = {}, cell = null) {
  const clone = JSON.parse(JSON.stringify(repeatNode.itemTemplate));
  const idMap = new Map();
  const variantLen = Array.isArray(variantCycle) ? variantCycle.length : 0;
  const rawVariant = variantLen > 0 ? variantCycle[itemIndex % variantLen] : null;
  const variant = typeof rawVariant === 'string'
    ? { fill: rawVariant, accent: rawVariant }
    : (rawVariant && typeof rawVariant === 'object' ? rawVariant : null);

  const collectIds = (n, isRoot) => {
    if (!n || typeof n !== 'object') return;
    const origId = n.id || (isRoot ? 'root' : 'child');
    const newId = isRoot
      ? `${repeatNode.id}__item_${itemIndex}`
      : `${repeatNode.id}__item_${itemIndex}__${origId}`;
    idMap.set(origId, newId);
    if (Array.isArray(n.children)) {
      n.children.forEach((ch) => collectIds(ch, false));
    }
  };
  collectIds(clone, true);

  const transformNode = (n, isRoot) => {
    if (!n || typeof n !== 'object') return;
    const origId = n.id || (isRoot ? 'root' : 'child');
    const origSubSlot = n.subSlot || (typeof n.slot === 'string' && n.slot.trim() ? (n.slot.startsWith('slot:') ? n.slot.slice(5) : n.slot.trim()) : null);
    const subSlotKey = isRoot ? '__root__' : (origSubSlot || origId);

    n.id = idMap.get(origId) || `${repeatNode.id}__item_${itemIndex}__${origId}`;
    delete n.slot; // Prevent top-level slotBindings from colliding with cloned internals

    if (n.anchorTo && typeof n.anchorTo.targetId === 'string' && idMap.has(n.anchorTo.targetId)) {
      n.anchorTo = { ...n.anchorTo, targetId: idMap.get(n.anchorTo.targetId) };
    }
    if (n.type === 'connector') {
      if (n.from && typeof n.from.nodeId === 'string' && idMap.has(n.from.nodeId)) {
        n.from = { ...n.from, nodeId: idMap.get(n.from.nodeId) };
      }
      if (n.to && typeof n.to.nodeId === 'string' && idMap.has(n.to.nodeId)) {
        n.to = { ...n.to, nodeId: idMap.get(n.to.nodeId) };
      }
    }

    // Apply variantCycle styling
    if (variant) {
      if (isRoot) {
        if (variant.fill !== undefined) n.fill = variant.fill;
        if (variant.stroke !== undefined) {
          n.stroke = typeof variant.stroke === 'string'
            ? { ...(n.stroke || { width: 1 }), color: variant.stroke }
            : { ...(n.stroke || {}), ...variant.stroke };
        }
      }
      if (typeof n.fill === 'string') n.fill = replaceVariantToken(n.fill, variant);
      else if (n.fill && typeof n.fill === 'object') {
        if (typeof n.fill.color === 'string') n.fill.color = replaceVariantToken(n.fill.color, variant);
        if (Array.isArray(n.fill.stops)) {
          n.fill.stops = n.fill.stops.map((s) => ({
            ...s,
            color: replaceVariantToken(s.color, variant),
          }));
        }
      }
      if (n.stroke && typeof n.stroke.color === 'string') {
        n.stroke = { ...n.stroke, color: replaceVariantToken(n.stroke.color, variant) };
      }
      if (typeof n.color === 'string') n.color = replaceVariantToken(n.color, variant);
      if (Array.isArray(n.paragraphs)) {
        for (const p of n.paragraphs) {
          if (Array.isArray(p.runs)) {
            for (const r of p.runs) {
              if (typeof r.color === 'string') r.color = replaceVariantToken(r.color, variant);
            }
          }
        }
      }
      if (variant.subSlots && origSubSlot && variant.subSlots[origSubSlot]) {
        const sv = variant.subSlots[origSubSlot];
        if (sv.fill !== undefined) n.fill = sv.fill;
        if (sv.stroke !== undefined) {
          n.stroke = typeof sv.stroke === 'string'
            ? { ...(n.stroke || { width: 1 }), color: sv.stroke }
            : { ...(n.stroke || {}), ...sv.stroke };
        }
        if (sv.color !== undefined) n.color = sv.color;
      }
    }

    // Hydrate pure content from itemData
    const contentVal = itemData && typeof itemData === 'object'
      ? (origSubSlot && Object.prototype.hasOwnProperty.call(itemData, origSubSlot)
        ? itemData[origSubSlot]
        : (Object.prototype.hasOwnProperty.call(itemData, origId) ? itemData[origId] : undefined))
      : undefined;

    if (contentVal === null) {
      if (n.type === 'textbox' || n.type === 'shape') {
        n.paragraphs = [];
      }
    } else if (contentVal !== undefined) {
      if (n.type === 'icon') {
        const iconName = typeof contentVal === 'string'
          ? contentVal
          : (contentVal && typeof contentVal === 'object' ? (contentVal.iconName || contentVal.name) : null);
        if (typeof iconName === 'string' && iconName.trim()) {
          n.name = iconName.trim();
        }
      } else if (n.type === 'image') {
        const imgSrc = typeof contentVal === 'string'
          ? contentVal
          : (contentVal && typeof contentVal === 'object' ? (contentVal.src || contentVal.imageSrc) : null);
        if (typeof imgSrc === 'string' && imgSrc.trim()) {
          n.src = imgSrc.trim();
          delete n.placeholder;
        }
      } else if (n.type === 'textbox' || n.type === 'shape') {
        const baseParas = normalizeInlineTextShorthand(n);
        const mergedInline = {
          ...(inheritedInlineStyles || {}),
          ...(repeatNode.inlineStyles || {}),
          ...(n.inlineStyles || {}),
        };
        n.paragraphs = mergeSlotBindingParagraphs(baseParas, contentVal, mergedInline);
        if (contentVal && typeof contentVal === 'object' && !Array.isArray(contentVal)) {
          if (contentVal.vAlign !== undefined || contentVal.valign !== undefined) {
            n.vAlign = contentVal.vAlign ?? contentVal.valign;
          }
        }
      }
    }

    // Apply uniform group adaptive font-size micro-adjustment if specified
    if (fontSizeDeltaPt && Array.isArray(n.paragraphs)) {
      for (const p of n.paragraphs) {
        if (Array.isArray(p.runs)) {
          for (const r of p.runs) {
            const basePt = typeof r.fontSize === 'number' ? r.fontSize : 14;
            r.fontSize = Math.round((basePt + fontSizeDeltaPt) * 100) / 100;
          }
        }
      }
    }

    n._repeatMeta = Object.freeze({
      groupId: repeatNode.id,
      groupSlot: repeatNode.slot || null,
      itemIndex,
      subSlot: subSlotKey,
      variantIndex: variantLen > 0 ? (itemIndex % variantLen) : 0,
    });

    if (Array.isArray(n.children)) {
      n.children.forEach((ch) => transformNode(ch, false));
    }
  };

  transformNode(clone, true);
  if (cell) transformRepeatItemCoords(clone, cell);
  return clone;
}

/**
 * Inscribed-text-box width, height, and vertical centroid shift factors for non-rectangular shapes.
 * @param {{
 *   kind?: string,
 *   preset?: string,
 *   geometry?: string,
 *   radiusPx?: number,
 *   borderRadius?: number,
 *   adjustmentList?: any[],
 *   hasTrapezoid?: boolean,
 *   box?: { wPx: number, hPx: number },
 * }} node
 * @returns {{ wFactor: number, hFactor: number, yShiftRatio: number, shapeClass: string, isAngled: boolean }}
 */
export function getInscribedShapeFactors(node) {
  const preset = normalizeShapePreset(node.geometry || node.preset || node.shape, {
    hasRadius: (node.radiusPx ?? node.borderRadius ?? 0) > 0,
  }).toLowerCase();
  if (preset.includes('triangle')) {
    return { wFactor: 0.48, hFactor: 0.62, yShiftRatio: 0.14, shapeClass: 'triangle', isAngled: true };
  }
  if (
    node.hasTrapezoid ||
    preset.includes('trapezoid') ||
    preset === 'nonisoscelestrapezoid' ||
    preset.includes('parallelogram')
  ) {
    return { wFactor: 0.68, hFactor: 0.85, yShiftRatio: 0, shapeClass: 'trapezoid', isAngled: true };
  }
  if (
    preset.includes('chevron') ||
    preset.includes('homeplate') ||
    preset.includes('diamond') ||
    preset.includes('pentagon') ||
    preset.includes('hexagon')
  ) {
    return { wFactor: 0.72, hFactor: 0.82, yShiftRatio: 0, shapeClass: preset, isAngled: true };
  }
  if (preset === 'ellipse' || preset === 'oval' || preset === 'pill') {
    return { wFactor: 0.78, hFactor: 0.82, yShiftRatio: 0, shapeClass: 'ellipse', isAngled: false };
  }
  const radius = node.radiusPx ?? node.borderRadius ?? 0;
  if ((preset === 'roundrect' || radius > 0) && node.box && radius > 0) {
    const minSide = Math.min(node.box.wPx, node.box.hPx);
    if (minSide > 0 && radius / minSide >= 0.35) {
      return { wFactor: 0.78, hFactor: 0.88, yShiftRatio: 0, shapeClass: 'pill', isAngled: false };
    }
  }
  return { wFactor: 1.0, hFactor: 1.0, yShiftRatio: 0, shapeClass: 'rect', isAngled: false };
}

/**
 * Compute default text padding (in px) calibrated for compact badges and angled shapes.
 * Prevents false G05_TEXT_OVERFLOW on 22~36px pills/badges and syncs directly with OOXML `<a:bodyPr>`.
 *
 * @param {{ wPx: number, hPx: number }} box
 * @param {{ isAngled?: boolean, shapeClass?: string } | null} shapeInscribed
 * @param {boolean} isTextbox
 */
export function getDefaultTextPaddingPx(box, shapeInscribed, isTextbox = false) {
  if (isTextbox) return { top: 0, right: 0, bottom: 0, left: 0 };
  const isCompact = box.hPx <= 36 || box.wPx <= 96;
  if (isCompact) {
    return { top: 1, right: 5, bottom: 1, left: 5 };
  }
  if (shapeInscribed?.isAngled) {
    return { top: 2, right: 6, bottom: 2, left: 6 };
  }
  return { top: 6, right: 10, bottom: 6, left: 10 };
}

/**
 * Build an immutable `ResolvedBox` with both px and EMU coordinates plus rotated AABB.
 * Bug 1 fixed: passes `rotation: rotationDeg` inside the box object AND as explicit 2nd arg.
 *
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} [rotationDeg]
 */
export function makeResolvedBox(x, y, w, h, rotationDeg = 0, opts = null) {
  const xPx = Math.round(x * 100) / 100;
  const yPx = Math.round(y * 100) / 100;
  const wPx = Math.max(0, Math.round(w * 100) / 100);
  const hPx = Math.max(0, Math.round(h * 100) / 100);
  const flipH = Boolean(opts?.flipH);
  const flipV = Boolean(opts?.flipV);

  let aabbPx;
  if (rotationDeg && Math.abs(rotationDeg % 360) > 0.01) {
    const rb = rotatedBoundingBox(
      { left: xPx, top: yPx, width: wPx, height: hPx, rotation: rotationDeg },
      rotationDeg,
    );
    aabbPx = {
      minX: Math.round(rb.left * 100) / 100,
      minY: Math.round(rb.top * 100) / 100,
      maxX: Math.round((rb.left + rb.width) * 100) / 100,
      maxY: Math.round((rb.top + rb.height) * 100) / 100,
    };
  } else {
    aabbPx = { minX: xPx, minY: yPx, maxX: xPx + wPx, maxY: yPx + hPx };
  }

  return Object.freeze({
    xPx,
    yPx,
    wPx,
    hPx,
    xEmu: pxToEmu(xPx),
    yEmu: pxToEmu(yPx),
    wEmu: pxToEmu(wPx),
    hEmu: pxToEmu(hPx),
    rotationDeg,
    ...(flipH ? { flipH: true } : {}),
    ...(flipV ? { flipV: true } : {}),
    aabbPx: Object.freeze(aabbPx),
  });
}

/**
 * Resolve `fr` / fixed track definitions into exact pixel sizes.
 * @param {Array<number | string>} tracks
 * @param {number} totalPx
 * @param {number} gapPx
 * @returns {number[]}
 */
export function resolveTrackSizes(tracks, totalPx, gapPx = 0) {
  const count = tracks.length;
  if (count === 0) return [];
  const usable = Math.max(0, totalPx - gapPx * Math.max(0, count - 1));
  let fixedSum = 0;
  let frSum = 0;
  const parseOne = (t) => {
    if (t && typeof t === 'object') {
      if (typeof t.fr === 'number' && Number.isFinite(t.fr) && t.fr > 0) {
        frSum += t.fr;
        return { kind: 'fr', val: t.fr };
      }
      if (typeof t.width === 'number' && Number.isFinite(t.width) && t.width > 0) {
        fixedSum += t.width;
        return { kind: 'px', val: t.width };
      }
      if (typeof t.px === 'number' && Number.isFinite(t.px) && t.px > 0) {
        fixedSum += t.px;
        return { kind: 'px', val: t.px };
      }
      if (typeof t.width === 'string') return parseOne(t.width);
      if (typeof t.size === 'number' || typeof t.size === 'string') return parseOne(t.size);
    }
    if (typeof t === 'number' && Number.isFinite(t)) {
      fixedSum += t;
      return { kind: 'px', val: t };
    }
    const s = String(t ?? '').trim();
    const m = s.match(/^([0-9.]+)fr$/i);
    if (m) {
      const f = Number.parseFloat(m[1]) || 1;
      frSum += f;
      return { kind: 'fr', val: f };
    }
    const pct = s.match(/^([0-9.]+)%$/);
    if (pct) {
      const px = (usable * Number.parseFloat(pct[1])) / 100;
      fixedSum += px;
      return { kind: 'px', val: px };
    }
    const num = Number.parseFloat(s);
    if (Number.isFinite(num)) {
      fixedSum += num;
      return { kind: 'px', val: num };
    }
    frSum += 1;
    return { kind: 'fr', val: 1 };
  };
  const parsed = tracks.map(parseOne);

  const rem = Math.max(0, usable - fixedSum);
  return parsed.map((p) => {
    if (p.kind === 'px') return p.val;
    return frSum > 0 ? (rem * p.val) / frSum : 0;
  });
}

/**
 * Apply slide-level `recolor` map (hex-to-hex or theme key remap) to a color string.
 */
function remapColorString(colorStr, recolorMap) {
  if (!colorStr || typeof colorStr !== 'string' || !recolorMap) return colorStr;
  if (Object.prototype.hasOwnProperty.call(recolorMap, colorStr)) return recolorMap[colorStr];
  const upper = colorStr.toUpperCase();
  for (const [k, v] of Object.entries(recolorMap)) {
    if (k.toUpperCase() === upper) return v;
  }
  return colorStr;
}

function applyRecolorToFillSpec(fillSpec, recolorMap) {
  if (!fillSpec || !recolorMap) return fillSpec;
  if (typeof fillSpec === 'string') return remapColorString(fillSpec, recolorMap);
  if (typeof fillSpec === 'object') {
    const out = { ...fillSpec };
    if (typeof out.color === 'string') out.color = remapColorString(out.color, recolorMap);
    if (Array.isArray(out.stops)) {
      out.stops = out.stops.map((s) => ({
        ...s,
        color: typeof s.color === 'string' ? remapColorString(s.color, recolorMap) : s.color,
      }));
    }
    return out;
  }
  return fillSpec;
}

/**
 * Normalize `contract.surfaceGrammar` into canonical `{ radiusPx, stroke, shadow }`.
 */
function normalizeSurfaceGrammar(rawSg) {
  if (!rawSg || typeof rawSg !== 'object') return null;
  const radiusPx = typeof rawSg.cardRadiusPx === 'number'
    ? rawSg.cardRadiusPx
    : (typeof rawSg.radiusPx === 'number' ? rawSg.radiusPx : (typeof rawSg.borderRadius === 'number' ? rawSg.borderRadius : 0));
  const stroke = rawSg.stroke !== undefined
    ? rawSg.stroke
    : (typeof rawSg.borderWidthPx === 'number' && rawSg.borderWidthPx > 0
      ? { width: rawSg.borderWidthPx, color: rawSg.borderColor || '#CBD5E1' }
      : undefined);
  const rawShadow = rawSg.shadow !== undefined ? rawSg.shadow : rawSg.shadowPreset;
  let shadow = undefined;
  if (rawShadow === 'none' || rawShadow === false || rawShadow?.preset === 'none') {
    shadow = null;
  } else if (rawShadow === 'soft') {
    shadow = { blurPx: 12, distPx: 4, angleDeg: 90, alpha: 0.12, color: { hex6: '#0F172A' } };
  } else if (rawShadow === 'elevated') {
    shadow = { blurPx: 20, distPx: 8, angleDeg: 90, alpha: 0.2, color: { hex6: '#0F172A' } };
  } else if (rawShadow && typeof rawShadow === 'object') {
    shadow = rawShadow;
  }
  return { radiusPx, stroke, shadow };
}

/**
 * Convert Deck IR stroke spec into `ResolvedStroke`.
 */
const VALID_PRST_DASH_SET = new Set(['solid', 'dot', 'dash', 'lgDash', 'dashDot', 'lgDashDot', 'lgDashDotDot', 'sysDash', 'sysDot', 'sysDashDot', 'sysDashDotDot']);

function normalizeStrokeDash(raw) {
  if (!raw || raw === 'none' || raw === 'solid') return 'solid';
  const s = String(raw).trim();
  if (VALID_PRST_DASH_SET.has(s)) return s;
  const nums = s.split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (nums.length >= 2) {
    if (nums[0] <= 2.5) return 'dot';
    if (nums[0] >= 9) return 'lgDash';
    if (nums.length >= 4) return 'dashDot';
    return 'dash';
  }
  if (/dot/i.test(s) && /dash/i.test(s)) return 'dashDot';
  if (/dot/i.test(s)) return 'dot';
  if (/dash/i.test(s)) return 'dash';
  return 'solid';
}

function resolveStroke(stroke, themeMap, recolorMap, useThemeScheme = false) {
  if (!stroke || stroke === 'none' || stroke === false || stroke.width === 0) return undefined;
  const rawColor = remapColorString(stroke.color || '#CBD5E1', recolorMap);
  const schemeClr = useThemeScheme ? extractSchemeClr(rawColor) : undefined;
  const color = resolveColorToRGBA(rawColor, themeMap, stroke.alpha ?? stroke.opacity);
  if (color.a === 0) return undefined;
  const widthPx = typeof stroke.width === 'number' ? stroke.width : 1;
  return Object.freeze({
    color,
    ...(schemeClr ? { schemeClr } : {}),
    widthPx,
    widthEmu: pxToEmu(widthPx),
    dash: normalizeStrokeDash(stroke.dash),
    lineCap: stroke.lineCap || undefined,
    lineJoin: stroke.lineJoin || undefined,
  });
}

/**
 * Normalize Deck IR paragraphs into styled runs and run exact font layout.
 * Bug 3 fixed: respects real geometric inscribed bounds (including lowered triangle centroid)
 * and compact default padding for badges/angled shapes.
 */
/**
 * Merge Phase-2 `slotBindings` text/paragraphs onto a Phase-1 node's original `paragraphs`
 * with 100% style inheritance (never falling back to default 14pt black when omitted).
 * Supports pure-text shorthands: `"..."`, `{ text: "..." }`, `{ paragraphs: ["..."] }`,
 * and rich `{ paragraphs: [{ runs: [{ text: "..." }] }] }`.
 */
function normalizeInlineTextShorthand(node) {
  if (Array.isArray(node?.paragraphs) && node.paragraphs.length > 0) return node.paragraphs;
  if (typeof node?.text === 'string' || typeof node?.text === 'number') {
    const run = { text: String(node.text) };
    if (node.fontSize !== undefined) run.fontSize = node.fontSize;
    if (node.fontWeight !== undefined) run.fontWeight = node.fontWeight;
    if (node.bold !== undefined) run.bold = node.bold;
    if (node.italic !== undefined) run.italic = node.italic;
    if (node.underline !== undefined) run.underline = node.underline;
    if (node.strike !== undefined) run.strike = node.strike;
    if (node.cap !== undefined) run.cap = node.cap;
    if (node.color !== undefined) run.color = node.color;
    if (node.highlight !== undefined) run.highlight = node.highlight;
    if (node.fontFamily !== undefined) run.fontFamily = node.fontFamily;
    if (node.fontFamilyEA !== undefined) run.fontFamilyEA = node.fontFamilyEA;
    if (node.letterSpacing !== undefined) run.letterSpacing = node.letterSpacing;
    if (node.letterSpacingPt !== undefined) run.letterSpacingPt = node.letterSpacingPt;
    const para = { runs: [run] };
    if (node.align !== undefined) para.align = node.align;
    if (node.lineHeight !== undefined) para.lineHeight = node.lineHeight;
    if (node.spaceBefore !== undefined) para.spaceBefore = node.spaceBefore;
    if (node.spaceAfter !== undefined) para.spaceAfter = node.spaceAfter;
    if (node.bullet !== undefined) para.bullet = node.bullet;
    return [para];
  }
  return node?.paragraphs;
}

function runStyleSignatureDiffers(a, b) {
  if (!a || !b) return false;
  return Boolean(a.bold) !== Boolean(b.bold)
    || (a.fontWeight ?? null) !== (b.fontWeight ?? null)
    || Boolean(a.italic) !== Boolean(b.italic)
    || (a.color ?? null) !== (b.color ?? null)
    || (a.highlight ?? null) !== (b.highlight ?? null)
    || (a.fontSize ?? null) !== (b.fontSize ?? null);
}

function pickTemplateRunStyle(r) {
  if (!r || typeof r !== 'object') return {};
  return {
    ...(r.fontFamily !== undefined ? { fontFamily: r.fontFamily } : {}),
    ...(r.fontFamilyEA !== undefined ? { fontFamilyEA: r.fontFamilyEA } : {}),
    ...(r.fontSize !== undefined ? { fontSize: r.fontSize } : {}),
    ...(r.fontWeight !== undefined ? { fontWeight: r.fontWeight } : {}),
    ...(r.bold !== undefined ? { bold: r.bold } : {}),
    ...(r.italic !== undefined ? { italic: r.italic } : {}),
    ...(r.underline !== undefined ? { underline: r.underline } : {}),
    ...(r.strike !== undefined ? { strike: r.strike } : {}),
    ...(r.cap !== undefined ? { cap: r.cap } : {}),
    ...(r.color !== undefined ? { color: r.color } : {}),
    ...(r.alpha !== undefined ? { alpha: r.alpha } : {}),
    ...(r.highlight !== undefined ? { highlight: r.highlight } : {}),
    ...(r.letterSpacing !== undefined ? { letterSpacing: r.letterSpacing } : {}),
    ...(r.letterSpacingPt !== undefined ? { letterSpacingPt: r.letterSpacingPt } : {}),
    ...(r.spc !== undefined ? { spc: r.spc } : {}),
    ...(r.spcHundredthsPt !== undefined ? { spcHundredthsPt: r.spcHundredthsPt } : {}),
  };
}

function resolveSemanticRoleStyle(role, inlineStyles = null) {
  const styles = inlineStyles && typeof inlineStyles === 'object' ? inlineStyles : {};
  const r = String(role || '').trim().toLowerCase();
  if (!r || r === 'base') return {};
  if (r === 'em' || r === 'strong' || r === 'bold') {
    return styles.em ? pickTemplateRunStyle(styles.em) : { bold: true };
  }
  if (r === 'hl' || r === 'highlight' || r === 'mark') {
    // Minimalist template guard: never invent neon yellow if template didn't define `hl`
    if (styles.hl) return pickTemplateRunStyle(styles.hl);
    if (styles.em) return pickTemplateRunStyle(styles.em);
    return { bold: true };
  }
  if (r === 'it' || r === 'italic' || r === 'note') {
    return styles.it ? pickTemplateRunStyle(styles.it) : { italic: true };
  }
  if (r === 'num' || r === 'metric') {
    if (styles.num) return pickTemplateRunStyle(styles.num);
    if (styles.em) return pickTemplateRunStyle(styles.em);
    return { bold: true };
  }
  if (r === 'lead' && styles.lead) {
    return pickTemplateRunStyle(styles.lead);
  }
  if (styles[r]) return pickTemplateRunStyle(styles[r]);
  return {};
}

// Strict non-whitespace boundary semantic inline markup: **em**, ==hl==, *it*
// Avoids matching arithmetic/code expressions like "3 * 4" or "a == b".
const SEMANTIC_INLINE_RE = /\*\*([^\s*](?:[^*]*[^\s*])?)\*\*|==([^\s=](?:[^=]*[^\s=])?)==|(?<!\*)\*([^\s*](?:[^*]*[^\s*])?)\*(?!\*)/g;

function expandSemanticTextToRuns(rawText, baseRun, refRuns, inlineStyles) {
  const text = String(rawText ?? '');
  const baseStyle = pickTemplateRunStyle(baseRun);
  if (!text) return [{ ...baseStyle, text: '' }];

  SEMANTIC_INLINE_RE.lastIndex = 0;
  let hasMarkup = false;
  const out = [];
  let cursor = 0;
  let m;
  while ((m = SEMANTIC_INLINE_RE.exec(text)) !== null) {
    hasMarkup = true;
    if (m.index > cursor) {
      out.push({ ...baseStyle, text: text.slice(cursor, m.index) });
    }
    if (m[1] !== undefined) {
      out.push({ ...baseStyle, ...resolveSemanticRoleStyle('em', inlineStyles), text: m[1] });
    } else if (m[2] !== undefined) {
      out.push({ ...baseStyle, ...resolveSemanticRoleStyle('hl', inlineStyles), text: m[2] });
    } else if (m[3] !== undefined) {
      out.push({ ...baseStyle, ...resolveSemanticRoleStyle('it', inlineStyles), text: m[3] });
    }
    cursor = m.index + m[0].length;
  }
  if (hasMarkup) {
    if (cursor < text.length) out.push({ ...baseStyle, text: text.slice(cursor) });
    return out;
  }

  // Auto-colon lead-in inheritance when template paragraph defines a 2-run lead + body structure
  if (Array.isArray(refRuns) && refRuns.length >= 2 && runStyleSignatureDiffers(refRuns[0], refRuns[1])) {
    const colonMatch = text.match(/^([^：:\n]{1,24}(?:：|:\s))/);
    if (colonMatch && colonMatch[1].length < text.length) {
      const leadText = colonMatch[1];
      const restText = text.slice(leadText.length);
      return [
        { ...pickTemplateRunStyle(refRuns[0]), text: leadText },
        { ...pickTemplateRunStyle(refRuns[1]), text: restText },
      ];
    }
  }

  return [{ ...baseStyle, text }];
}

const BINDING_RUN_STYLE_KEYS = [
  'fontFamily', 'fontFamilyEA', 'fontSize', 'fontWeight', 'bold', 'italic',
  'underline', 'strike', 'cap', 'color', 'alpha', 'highlight',
  'letterSpacing', 'letterSpacingPt', 'spc', 'spcHundredthsPt',
];
const BINDING_PARA_STYLE_KEYS = ['align', 'lineHeight', 'spaceBefore', 'spaceAfter', 'bullet'];

function pickStyleOverrides(obj, keys) {
  const out = {};
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const k of keys) {
    if (obj[k] !== undefined) out[k] = obj[k];
  }
  return out;
}

export function mergeSlotBindingParagraphs(baseParagraphs, binding, inlineStyles = null) {
  if (binding === undefined || binding === null) return baseParagraphs;
  const baseList = Array.isArray(baseParagraphs) ? baseParagraphs : [];
  const p0 = baseList[0] || {};
  const r0 = (Array.isArray(p0.runs) && p0.runs[0]) ? p0.runs[0] : {};

  // Auto-infer `lead` inlineStyle if template p0 has 2 differently styled runs and inlineStyles.lead is absent
  const effInlineStyles = { ...(inlineStyles && typeof inlineStyles === 'object' ? inlineStyles : {}) };
  if (!effInlineStyles.lead && Array.isArray(p0.runs) && p0.runs.length >= 2 && runStyleSignatureDiffers(p0.runs[0], p0.runs[1])) {
    effInlineStyles.lead = pickTemplateRunStyle(p0.runs[0]);
  }

  const slotRunOverrides = (binding && typeof binding === 'object' && !Array.isArray(binding))
    ? pickStyleOverrides(binding, BINDING_RUN_STYLE_KEYS)
    : {};
  const slotParaOverrides = (binding && typeof binding === 'object' && !Array.isArray(binding))
    ? pickStyleOverrides(binding, BINDING_PARA_STYLE_KEYS)
    : {};

  const inheritRun = (run, refRun, refRuns, extraRunOverrides = null) => {
    const baseR = refRun || r0;
    const inheritedWithSlot = {
      ...pickTemplateRunStyle(baseR),
      ...slotRunOverrides,
      ...(extraRunOverrides || {}),
    };
    if (typeof run === 'string' || typeof run === 'number') {
      return expandSemanticTextToRuns(String(run), inheritedWithSlot, refRuns, effInlineStyles);
    }
    const roleOverlay = run?.role ? resolveSemanticRoleStyle(run.role, effInlineStyles) : {};
    const explicitStyleOverrides = pickStyleOverrides(run, BINDING_RUN_STYLE_KEYS);
    const finalBase = {
      ...inheritedWithSlot,
      ...roleOverlay,
      ...explicitStyleOverrides,
    };
    const txt = String(run?.text ?? '');
    if (!run?.role) {
      return expandSemanticTextToRuns(txt, finalBase, Object.keys(explicitStyleOverrides).length === 0 && Object.keys(slotRunOverrides).length === 0 ? refRuns : null, effInlineStyles);
    }
    return [{ ...finalBase, text: txt }];
  };

  const inheritPara = (p, idx) => {
    const refP = baseList[idx] || p0;
    const refRuns = Array.isArray(refP.runs) && refP.runs.length > 0 ? refP.runs : (Array.isArray(p0.runs) ? p0.runs : [r0]);
    const refR0 = refRuns[0] || r0;
    const baseParaProps = {
      ...(refP.align !== undefined ? { align: refP.align } : {}),
      ...(refP.lineHeight !== undefined ? { lineHeight: refP.lineHeight } : {}),
      ...(refP.spaceBefore !== undefined ? { spaceBefore: refP.spaceBefore } : {}),
      ...(refP.spaceAfter !== undefined ? { spaceAfter: refP.spaceAfter } : {}),
      ...(refP.bullet !== undefined ? { bullet: refP.bullet } : {}),
      ...slotParaOverrides,
    };
    if (typeof p === 'string' || typeof p === 'number') {
      const effBaseRun = { ...pickTemplateRunStyle(refR0), ...slotRunOverrides };
      const allowAutoLead = Object.keys(slotRunOverrides).length === 0 ? refRuns : null;
      return { ...baseParaProps, runs: expandSemanticTextToRuns(String(p), effBaseRun, allowAutoLead, effInlineStyles) };
    }
    const paraRunOverrides = pickStyleOverrides(p, BINDING_RUN_STYLE_KEYS);
    const rawRuns = Array.isArray(p?.runs)
      ? p.runs
      : (p?.text !== undefined ? [{ text: String(p.text), ...(p.role ? { role: p.role } : {}), ...paraRunOverrides }] : []);
    const expandedRuns = [];
    for (let rIdx = 0; rIdx < rawRuns.length; rIdx++) {
      const r = rawRuns[rIdx];
      const fallbackRef = rawRuns.length === 1 ? refRuns : null;
      expandedRuns.push(...inheritRun(r, refRuns[rIdx] || refR0, fallbackRef, Array.isArray(p?.runs) ? paraRunOverrides : null));
    }
    return {
      ...baseParaProps,
      ...pickStyleOverrides(p, BINDING_PARA_STYLE_KEYS),
      runs: expandedRuns,
    };
  };

  if (typeof binding === 'string' || typeof binding === 'number') {
    return String(binding).split('\n').map((line, i) => inheritPara(line, i));
  }
  if (Array.isArray(binding)) {
    return binding.map((p, i) => inheritPara(p, i));
  }
  if (typeof binding === 'object') {
    if (binding.text !== undefined) {
      return String(binding.text).split('\n').map((line, i) => inheritPara(line, i));
    }
    if (Array.isArray(binding.paragraphs)) {
      return binding.paragraphs.map((p, i) => inheritPara(p, i));
    }
    if (Array.isArray(binding.runs)) {
      return [inheritPara({ runs: binding.runs }, 0)];
    }
  }
  return baseParagraphs;
}

function resolveText(paragraphs, box, paddingInput, vAlign, ctx, shapeInscribed = null, isTextbox = false) {
  if (!Array.isArray(paragraphs) || paragraphs.length === 0) return undefined;
  const defaultPad = getDefaultTextPaddingPx(box, shapeInscribed, isTextbox);
  const pad = normalizeInsetsPx(paddingInput, defaultPad);
  const wFactor = shapeInscribed ? shapeInscribed.wFactor : 1.0;
  const hFactor = shapeInscribed ? shapeInscribed.hFactor : 1.0;
  const yShiftRatio = shapeInscribed ? (shapeInscribed.yShiftRatio || 0) : 0;

  const availW = Math.max(4, box.wPx - pad.left - pad.right);
  const availH = Math.max(4, box.hPx - pad.top - pad.bottom);
  const effW = Math.max(4, availW * wFactor);
  const effH = Math.max(4, availH * hFactor);

  const centeredX = box.xPx + pad.left + (availW - effW) / 2;
  const baseY = box.yPx + pad.top + (availH - effH) / 2;
  const shiftedY = Math.min(
    box.yPx + box.hPx - pad.bottom - effH,
    Math.max(box.yPx + pad.top, baseY + box.hPx * yShiftRatio),
  );

  const contentBoxPx = {
    x: Math.round(centeredX * 100) / 100,
    y: Math.round(shiftedY * 100) / 100,
    w: Math.round(effW * 100) / 100,
    h: Math.round(effH * 100) / 100,
  };

  const defaultLatin = ctx.contract.fonts?.latin?.[0] || 'Inter';
  const defaultEA = ctx.contract.fonts?.ea?.[0] || 'PingFang SC';
  const defaultColor = ctx.themeMap.textPrimary || ctx.themeMap.tx1 || '#111827';

  const typeScale = ctx.contract?.typeScale || DEFAULT_TYPE_SCALE;
  const normalized = paragraphs.map((p) => ({
    align: p.align || 'left',
    lineHeight: p.lineHeight || 1.25,
    spaceBefore: p.spaceBefore || 0,
    spaceAfter: p.spaceAfter || 0,
    ...(p.bullet ? { bullet: p.bullet } : {}),
    runs: (p.runs || []).map((r) => {
      const rawCol = r.color || defaultColor;
      const isAutoToken = typeof rawCol === 'string' && rawCol.trim().toLowerCase() === 'auto';
      const isAuto = Boolean(r.autoColor) || isAutoToken;
      const remapped = isAutoToken ? defaultColor : remapColorString(rawCol, ctx.recolorMap);
      const schemeClr = (!isAuto && ctx.useThemeScheme) ? extractSchemeClr(remapped) : undefined;
      const spcVal = typeof r.spcHundredthsPt === 'number'
        ? r.spcHundredthsPt
        : (typeof r.spc === 'number'
          ? r.spc
          : (typeof r.letterSpacingPt === 'number' ? Math.round(r.letterSpacingPt * 100) : (typeof r.letterSpacing === 'number' && r.letterSpacing !== 0 ? Math.round(r.letterSpacing * 75) : undefined)));
      const rawHighlight = r.highlight && r.highlight !== 'none' ? remapColorString(r.highlight, ctx.recolorMap) : null;
      const highlightColor = rawHighlight ? resolveColorToRGBA(rawHighlight, ctx.themeMap) : undefined;
      const numericWeight = typeof r.fontWeight === 'number' && Number.isFinite(r.fontWeight)
        ? Math.round(r.fontWeight)
        : (r.fontWeight === 'light' ? 300 : r.fontWeight === 'medium' ? 500 : r.fontWeight === 'semibold' ? 600 : r.fontWeight === 'bold' ? 700 : r.fontWeight === 'heavy' || r.fontWeight === 'black' ? 900 : undefined);
      const effectiveBold = r.bold !== undefined ? Boolean(r.bold) : (numericWeight !== undefined ? numericWeight >= 600 : false);
      const effectiveStrike = r.strike === 'dblStrike' ? 'dblStrike' : (r.strike === true || r.strike === 'sngStrike' ? 'sngStrike' : undefined);
      const effectiveCap = (r.cap === 'all' || r.cap === 'small') ? r.cap : undefined;
      return {
        text: String(r.text ?? ''),
        fontFamily: r.fontFamily || defaultLatin,
        fontFamilyEA: r.fontFamilyEA || defaultEA,
        fontSizePt: resolveFontSizePt(r.fontSize ?? p.textStyle, typeScale, 14),
        bold: effectiveBold,
        ...(numericWeight !== undefined ? { fontWeight: numericWeight } : {}),
        italic: Boolean(r.italic),
        underline: Boolean(r.underline),
        ...(effectiveStrike ? { strike: effectiveStrike } : {}),
        ...(effectiveCap ? { cap: effectiveCap } : {}),
        color: resolveColorToRGBA(remapped, ctx.themeMap, r.alpha),
        ...(highlightColor && highlightColor.a > 0 ? { highlight: highlightColor } : {}),
        ...(schemeClr ? { schemeClr } : {}),
        ...(isAuto ? { autoColor: true } : {}),
        letterSpacingPx: typeof r.letterSpacing === 'number' ? r.letterSpacing : 0,
        ...(spcVal !== undefined ? { spcHundredthsPt: spcVal } : {}),
        ...(r.fieldType ? { fieldType: r.fieldType } : {}),
      };
    }),
  }));

  const layout = layoutParagraphs(normalized, contentBoxPx, vAlign || 'top', ctx.fontRegistry);
  return {
    ...layout,
    padPx: { top: pad.top, right: pad.right, bottom: pad.bottom, left: pad.left },
    shapeClass: shapeInscribed?.shapeClass || 'rect',
    isAngledShape: Boolean(shapeInscribed?.isAngled),
    contentBoxPx,
    vAlign: vAlign || 'top',
    sourceParagraphs: normalized,
  };
}

/**
 * Convert parsed path commands (from `parseSvgPathToCommands` or `buildRoundedTrapezoidPath`)
 * from `viewBox` into local node px coordinates `[0..wPx, 0..hPx]`.
 */
function normalizeCommandsFromRaw(rawCmds, viewBox, wPx, hPx) {
  const [vx, vy, vw, vh] = viewBox || [0, 0, Math.max(1, wPx), Math.max(1, hPx)];
  const sx = vw > 0 ? wPx / vw : 1;
  const sy = vh > 0 ? hPx / vh : 1;
  /** @type {Array<{ op: 'M'|'L'|'C'|'Q'|'Z', coords: number[] }>} */
  const out = [];

  const tx = (x) => Math.round((x - vx) * sx * 100) / 100;
  const ty = (y) => Math.round((y - vy) * sy * 100) / 100;

  for (const cmd of rawCmds) {
    if (cmd.op === 'moveTo' || cmd.moveTo) {
      const p = cmd.moveTo || cmd;
      out.push({ op: 'M', coords: [tx(p.x), ty(p.y)] });
    } else if (cmd.op === 'lnTo' || cmd.op === 'lineTo' || cmd.lineTo || cmd.lnTo) {
      const p = cmd.lineTo || cmd.lnTo || cmd;
      out.push({ op: 'L', coords: [tx(p.x), ty(p.y)] });
    } else if (cmd.op === 'cubicBezTo' || cmd.cubicBezTo) {
      const p = cmd.cubicBezTo || cmd;
      out.push({
        op: 'C',
        coords: [tx(p.x1), ty(p.y1), tx(p.x2), ty(p.y2), tx(p.x), ty(p.y)],
      });
    } else if (cmd.op === 'quadBezTo' || cmd.quadBezTo) {
      const p = cmd.quadBezTo || cmd;
      out.push({
        op: 'Q',
        coords: [tx(p.x1), ty(p.y1), tx(p.x), ty(p.y)],
      });
    } else if (cmd.op === 'close' || cmd.close !== undefined) {
      out.push({ op: 'Z', coords: [] });
    }
  }
  return out;
}

function normalizeSvgCommands(d, viewBox, wPx, hPx) {
  return normalizeCommandsFromRaw(parseSvgPathToCommands(d), viewBox, wPx, hPx);
}

/**
 * Compute snapped `{ x, y }` for a node declaring `anchorTo: { targetId, position, offsetX, offsetY }`.
 */
function computeAnchoredPosition(targetBox, wPx, hPx, anchorTo) {
  const pos = anchorTo.position || 'top-left-straddle';
  const ox = typeof anchorTo.offsetX === 'number' ? anchorTo.offsetX : 0;
  const oy = typeof anchorTo.offsetY === 'number' ? anchorTo.offsetY : 0;
  const tx = targetBox.xPx;
  const ty = targetBox.yPx;
  const tw = targetBox.wPx;
  const th = targetBox.hPx;

  let x = tx;
  let y = ty;
  switch (pos) {
    case 'top-left-straddle':
      x = tx + 16;
      y = ty - hPx / 2;
      break;
    case 'top-center-straddle':
      x = tx + (tw - wPx) / 2;
      y = ty - hPx / 2;
      break;
    case 'top-right-badge':
      x = tx + tw - wPx - 12;
      y = ty + 10;
      break;
    case 'right-center':
      x = tx + tw + 8;
      y = ty + (th - hPx) / 2;
      break;
    case 'left-center':
      x = tx - wPx - 8;
      y = ty + (th - hPx) / 2;
      break;
    case 'top-left':
      x = tx;
      y = ty;
      break;
    case 'top-center':
      x = tx + (tw - wPx) / 2;
      y = ty;
      break;
    case 'top-right':
      x = tx + tw - wPx;
      y = ty;
      break;
    case 'bottom-left':
      x = tx;
      y = ty + th - hPx;
      break;
    case 'bottom-center':
      x = tx + (tw - wPx) / 2;
      y = ty + th - hPx;
      break;
    case 'bottom-right':
      x = tx + tw - wPx;
      y = ty + th - hPx;
      break;
    case 'center':
      x = tx + (tw - wPx) / 2;
      y = ty + (th - hPx) / 2;
      break;
    default:
      x = tx;
      y = ty;
  }
  return { x: x + ox, y: y + oy };
}

/**
 * Resolve a connector endpoint `{ nodeId, port }` or `{ x, y }` against the resolved node map.
 */
function resolveConnectorEndpoint(end, nodeBoxById) {
  if (end && typeof end.nodeId === 'string') {
    const target = nodeBoxById.get(end.nodeId) || nodeBoxById.get(`${end.nodeId}__bg`);
    if (!target) {
      throw new Error(`Connector references unknown nodeId "${end.nodeId}"`);
    }
    const port = end.port || 'center';
    const ox = typeof end.offsetX === 'number' ? end.offsetX : 0;
    const oy = typeof end.offsetY === 'number' ? end.offsetY : 0;
    let x = target.xPx + target.wPx / 2;
    let y = target.yPx + target.hPx / 2;
    if (port === 'top') {
      y = target.yPx;
    } else if (port === 'bottom') {
      y = target.yPx + target.hPx;
    } else if (port === 'left') {
      x = target.xPx;
    } else if (port === 'right') {
      x = target.xPx + target.wPx;
    }
    return { x: Math.round((x + ox) * 100) / 100, y: Math.round((y + oy) * 100) / 100 };
  }
  return { x: end.x, y: end.y };
}

/**
 * Recursively solve a Deck IR node tree into flat `ResolvedNode[]`.
 */
function solveNode(node, parentRect, ctx, outNodes, zCounter, deferredAnchors, deferredConnectors) {
  // Defer nodes with `anchorTo` until all layout containers/targets are resolved
  if (node.anchorTo && !ctx._resolvingDeferredAnchor) {
    deferredAnchors.push({ node, parentRect, zIndex: typeof node.zIndex === 'number' ? node.zIndex : zCounter.value++ });
    return;
  }
  // Defer connectors that reference `{ nodeId, port }` until all targets exist
  if (
    node.type === 'connector' &&
    !ctx._resolvingDeferredConnector &&
    ((node.from && typeof node.from.nodeId === 'string') || (node.to && typeof node.to.nodeId === 'string'))
  ) {
    deferredConnectors.push({ node, parentRect, zIndex: typeof node.zIndex === 'number' ? node.zIndex : zCounter.value++ });
    return;
  }

  const rect = node.rect || parentRect;
  const zIndex = ctx._overrideZIndex !== undefined
    ? ctx._overrideZIndex
    : (typeof node.zIndex === 'number' ? node.zIndex : zCounter.value++);

  // Apply Phase 2 slot binding override if present (supports both "slot:foo" and bare "foo" keys)
  const binding = node.slot && ctx.slotBindings
    ? (Object.prototype.hasOwnProperty.call(ctx.slotBindings, node.slot)
      ? ctx.slotBindings[node.slot]
      : ctx.slotBindings[node.slot.startsWith('slot:') ? node.slot.slice(5) : `slot:${node.slot}`])
    : undefined;
  const repeatMeta = node._repeatMeta || undefined;

  if (node.type === 'repeat') {
    const baseItems = Array.isArray(node.items) ? node.items : [];
    let effectiveItems = baseItems;
    let fontSizeDeltaPt = 0;

    if (binding !== undefined) {
      if (Array.isArray(binding)) {
        effectiveItems = binding;
      } else if (binding && typeof binding === 'object') {
        for (const k of Object.keys(binding)) {
          if (FORBIDDEN_REPEAT_BINDING_KEYS.has(k)) {
            throw new Error(
              `REPEAT_STYLE_LOCK_VIOLATION: slot "${node.slot}" cannot override "${k}" on repeat container "${node.id}"`,
            );
          }
        }
        if (binding.items !== undefined) {
          if (!Array.isArray(binding.items)) {
            throw new Error(`REPEAT_STYLE_LOCK_VIOLATION: slot "${node.slot}".items must be an array`);
          }
          effectiveItems = binding.items;
        }
        if (typeof binding.fontSizeDeltaPt === 'number' && Number.isFinite(binding.fontSizeDeltaPt)) {
          fontSizeDeltaPt = binding.fontSizeDeltaPt;
        }
      } else {
        throw new Error(`REPEAT_STYLE_LOCK_VIOLATION: slot "${node.slot}" binding must be { items: [...] }`);
      }
    }

    // Hard runtime rejection of any style/geometry override keys inside items
    const itemErrors = [];
    effectiveItems.forEach((it, idx) => {
      if (!it || typeof it !== 'object' || Array.isArray(it)) {
        itemErrors.push(`repeat "${node.id}" items[${idx}]: must be a plain content object`);
      } else {
        validateRepeatItemPayload(it, `repeat "${node.id}" items[${idx}]`, itemErrors);
      }
    });
    if (itemErrors.length > 0) {
      throw new Error(itemErrors.join('; '));
    }

    const envelopeBox = makeResolvedBox(rect.x, rect.y, rect.w, rect.h, node.rotation || 0);
    ctx.nodeBoxById.set(node.id, envelopeBox);

    const solvedLayout = solveRepeatLayout({
      rect,
      layout: node.layout || 'grid',
      columns: node.columns,
      gap: node.gap,
      colGap: node.colGap,
      rowGap: node.rowGap,
      staggerY: node.staggerY,
      staggerMode: node.staggerMode,
      staggerHeightDelta: node.staggerHeightDelta,
      baseCount: baseItems.length,
      count: effectiveItems.length,
      isTimeline: Boolean(
        node.isTimeline ||
        node.role === 'timeline' ||
        node.archetype === 'milestone_roadmap' ||
        node.archetype === 'process_pipeline',
      ),
    });

    const variantCycle = Array.isArray(node.variantCycle) ? node.variantCycle : [];
    const isTimelineRepeat = Boolean(
      node.isTimeline ||
      node.role === 'timeline' ||
      node.archetype === 'milestone_roadmap' ||
      node.archetype === 'process_pipeline',
    );
    const inheritedInlineStyles = {
      ...(ctx.contract?.inlineStyles || {}),
      ...(ctx.slideInlineStyles || {}),
    };

    // When `effectiveItems.length === 0` (e.g. Stage 3A pure skeleton), resolve a 1-item virtual preview
    // in a side buffer so `computeDeckSlotBudgets` still produces accurate per-subSlot budgets (ADR-033/040).
    let previewNodes = null;
    if (effectiveItems.length === 0 && node.itemTemplate) {
      const cols = typeof node.columns === 'number' && node.columns > 0 ? node.columns : 3;
      const layoutMode = node.layout || 'grid';
      let inferredGridCount = cols;
      if (layoutMode === 'grid') {
        if (typeof node.rows === 'number' && node.rows > 0) {
          inferredGridCount = cols * Math.max(1, Math.round(node.rows));
        } else if (typeof node.itemTemplate?.rect?.h === 'number' && node.itemTemplate.rect.h > 0 && rect.h > 0) {
          const rg = node.rowGap ?? node.gap ?? 12;
          const estRows = Math.max(1, Math.min(4, Math.round((rect.h + rg) / (node.itemTemplate.rect.h + rg))));
          inferredGridCount = cols * estRows;
        }
      }
      const virtualCount = Math.max(1, baseItems.length || inferredGridCount);
      const virtualLayout = solveRepeatLayout({
        rect,
        layout: layoutMode,
        columns: node.columns,
        gap: node.gap,
        colGap: node.colGap,
        rowGap: node.rowGap,
        staggerY: node.staggerY,
        staggerMode: node.staggerMode,
        staggerHeightDelta: node.staggerHeightDelta,
        baseCount: virtualCount,
        count: virtualCount,
        isTimeline: isTimelineRepeat,
      });
      if (virtualLayout.cells[0]) {
        const vClone = instantiateRepeatItem(node, 0, {}, variantCycle, 0, inheritedInlineStyles, virtualLayout.cells[0]);
        const vOut = [];
        const vZ = { value: 0 };
        const vCtx = { ...ctx, nodeBoxById: new Map(ctx.nodeBoxById), activeGroup: null };
        solveNode(vClone, virtualLayout.cells[0], vCtx, vOut, vZ, [], []);
        previewNodes = vOut;
      }
    }

    ctx.repeatContainers.push({
      id: node.id,
      slot: node.slot || null,
      layout: node.layout || 'grid',
      columns: node.columns,
      gap: node.gap,
      colGap: node.colGap,
      rowGap: node.rowGap,
      ...(typeof node.staggerY === 'number' ? { staggerY: node.staggerY } : {}),
      ...(node.staggerMode ? { staggerMode: node.staggerMode } : {}),
      ...(typeof node.staggerHeightDelta === 'number' ? { staggerHeightDelta: node.staggerHeightDelta } : {}),
      isTimeline: isTimelineRepeat,
      baseItemCount: baseItems.length,
      itemCount: effectiveItems.length,
      variantCount: variantCycle.length,
      solvedLayout: {
        numCols: solvedLayout.numCols,
        numRows: solvedLayout.numRows,
        colGap: solvedLayout.colGap,
        rowGap: solvedLayout.rowGap,
        cellW: solvedLayout.cellW,
        cellH: solvedLayout.cellH,
        foldedToTwoRows: solvedLayout.foldedToTwoRows,
      },
      envelope: {
        xPx: envelopeBox.xPx,
        yPx: envelopeBox.yPx,
        wPx: envelopeBox.wPx,
        hPx: envelopeBox.hPx,
        rotationDeg: envelopeBox.rotationDeg,
      },
      ...(previewNodes ? { previewNodes } : {}),
    });

    for (let i = 0; i < effectiveItems.length; i++) {
      const cell = solvedLayout.cells[i];
      const clonedItem = instantiateRepeatItem(node, i, effectiveItems[i], variantCycle, fontSizeDeltaPt, inheritedInlineStyles, cell);
      const prevGroup = ctx.activeGroup;
      if (node.groupCards) {
        ctx.activeGroup = {
          id: `${node.id}__card_${i}`,
          name: `${node.name || node.id} 卡片 ${i + 1}`,
          box: makeResolvedBox(cell.x, cell.y, cell.w, cell.h, 0),
        };
      }
      solveNode(clonedItem, cell, ctx, outNodes, zCounter, deferredAnchors, deferredConnectors);
      ctx.activeGroup = prevGroup;
    }
    return;
  }

  if (node.type === 'group') {
    const box = makeResolvedBox(rect.x, rect.y, rect.w, rect.h, node.rotation || 0);
    ctx.nodeBoxById.set(node.id, box);
    const prevGroup = ctx.activeGroup;
    ctx.activeGroup = { id: node.id, name: node.name || node.id, box };
    const children = Array.isArray(node.children) ? node.children : [];
    for (const child of children) {
      const cRect = child.rect || rect;
      solveNode(child, cRect, ctx, outNodes, zCounter, deferredAnchors, deferredConnectors);
    }
    ctx.activeGroup = prevGroup;
    return;
  }

  if (node.type === 'flex' || node.type === 'stack' || node.type === 'grid' || node.type === 'layers') {
    const box = makeResolvedBox(rect.x, rect.y, rect.w, rect.h, node.rotation || 0);
    ctx.nodeBoxById.set(node.id, box);
    const isCardContainer = node.role === 'card' || node.surface === 'card';
    const sg = isCardContainer ? normalizeSurfaceGrammar(ctx.contract?.surfaceGrammar) : null;
    const effStroke = node.stroke ?? sg?.stroke;
    const effShadow = node.shadow !== undefined ? node.shadow : sg?.shadow;
    const effRadius = (node.radius ?? node.borderRadius ?? 0) || (sg?.radiusPx || 0);
    if (node.fill || effStroke || effShadow) {
      const bgNode = Object.freeze({
        id: `${node.id}__bg`,
        slot: node.slot,
        ...(repeatMeta ? { repeatMeta } : {}),
        zIndex,
        box,
        kind: 'shape',
        preset: effRadius > 0 ? 'roundRect' : 'rect',
        radiusPx: effRadius,
        ...(effShadow ? { shadow: effShadow } : {}),
        isBackdrop: true,
        fill: resolveFillSpec(applyRecolorToFillSpec(node.fill, ctx.recolorMap), ctx.themeMap),
        stroke: resolveStroke(effStroke, ctx.themeMap, ctx.recolorMap, ctx.useThemeScheme),
      });
      outNodes.push(bgNode);
      ctx.nodeBoxById.set(bgNode.id, box);
    }

    const pad = normalizeInsetsPx(node.padding, { top: 0, right: 0, bottom: 0, left: 0 });
    const inner = {
      x: rect.x + pad.left,
      y: rect.y + pad.top,
      w: Math.max(0, rect.w - pad.left - pad.right),
      h: Math.max(0, rect.h - pad.top - pad.bottom),
    };
    const children = Array.isArray(node.children) ? node.children : [];
    if (children.length === 0) return;

    if (node.type === 'layers') {
      for (const child of children) {
        const cRect = child.rect || inner;
        solveNode(child, cRect, ctx, outNodes, zCounter, deferredAnchors, deferredConnectors);
      }
      return;
    }

    if (node.type === 'grid') {
      const colGap = node.colGap ?? node.gap ?? 12;
      const rowGap = node.rowGap ?? node.gap ?? 12;
      const colTracks = node.columns && node.columns.length > 0 ? node.columns : ['1fr'];
      const numCols = colTracks.length;
      const numRows = Math.ceil(children.length / numCols);
      const rowTracks = node.rows && node.rows.length > 0
        ? node.rows
        : Array.from({ length: numRows }, () => '1fr');

      const colWidths = resolveTrackSizes(colTracks, inner.w, colGap);
      const rowHeights = resolveTrackSizes(rowTracks, inner.h, rowGap);

      let cy = inner.y;
      for (let r = 0; r < numRows; r++) {
        const rh = rowHeights[r] ?? rowHeights[rowHeights.length - 1] ?? 0;
        let cx = inner.x;
        for (let c = 0; c < numCols; c++) {
          const idx = r * numCols + c;
          if (idx >= children.length) break;
          const cw = colWidths[c] ?? 0;
          solveNode(children[idx], { x: cx, y: cy, w: cw, h: rh }, ctx, outNodes, zCounter, deferredAnchors, deferredConnectors);
          cx += cw + colGap;
        }
        cy += rh + rowGap;
      }
      return;
    }

    // flex or stack
    const isRow = node.type === 'flex' && (node.direction || 'row') === 'row';
    const gap = node.gap ?? 12;
    const totalMain = isRow ? inner.w : inner.h;
    const totalCross = isRow ? inner.h : inner.w;
    const usableMain = Math.max(0, totalMain - gap * Math.max(0, children.length - 1));

    let fixedMain = 0;
    let flexSum = 0;
    const specs = children.map((ch) => {
      const fixed = isRow ? ch.width : ch.height;
      if (typeof fixed === 'number' && Number.isFinite(fixed)) {
        fixedMain += fixed;
        return { fixed, flex: 0 };
      }
      if (!isRow && fixed === 'auto' && (ch.type === 'textbox' || ch.type === 'shape')) {
        const chCrossW = typeof ch.width === 'number' ? ch.width : totalCross;
        const chBinding = ch.slot && ctx.slotBindings ? ctx.slotBindings[ch.slot] : undefined;
        const chParas = mergeSlotBindingParagraphs(normalizeInlineTextShorthand(ch), chBinding);
        const isTb = ch.type === 'textbox';
        const dummyBox = makeResolvedBox(inner.x, inner.y, Math.max(8, chCrossW), Math.max(16, totalMain), 0);
        const chInscribed = isTb ? null : getInscribedShapeFactors({
          kind: 'shape',
          preset: normalizeShapePreset(ch.geometry || ch.preset || ch.shape, { hasRadius: Boolean(ch.radius || ch.borderRadius) }),
          geometry: ch.geometry,
          shape: ch.shape,
          radiusPx: ch.radius ?? ch.borderRadius ?? 0,
          borderRadius: ch.borderRadius,
          hasTrapezoid: Boolean(ch.trapezoid),
          box: dummyBox,
        });
        const measuredText = resolveText(chParas, dummyBox, isTb ? (ch.padding ?? 0) : ch.padding, ch.vAlign ?? ch.valign ?? (isTb ? 'top' : 'middle'), ctx, chInscribed, isTb);
        const pad = measuredText?.padPx || getDefaultTextPaddingPx(dummyBox, chInscribed, isTb);
        const contentH = measuredText && Number.isFinite(measuredText.measuredHeightPx) ? measuredText.measuredHeightPx : 16;
        const rawH = Math.ceil(contentH + pad.top + pad.bottom);
        const minH = typeof ch.minHeight === 'number' && Number.isFinite(ch.minHeight) ? ch.minHeight : 16;
        const maxH = typeof ch.maxHeight === 'number' && Number.isFinite(ch.maxHeight) ? ch.maxHeight : totalMain;
        const autoH = Math.max(minH, Math.min(maxH, rawH));
        fixedMain += autoH;
        return { fixed: autoH, flex: 0 };
      }
      const f = typeof ch.flex === 'number' ? ch.flex : 1;
      flexSum += f;
      return { fixed: null, flex: f };
    });

    const remMain = Math.max(0, usableMain - fixedMain);
    let cursor = isRow ? inner.x : inner.y;

    for (let i = 0; i < children.length; i++) {
      const ch = children[i];
      const sp = specs[i];
      const mainSize = sp.fixed !== null ? sp.fixed : (flexSum > 0 ? (remMain * sp.flex) / flexSum : 0);
      const crossSize = isRow
        ? (typeof ch.height === 'number' ? ch.height : totalCross)
        : (typeof ch.width === 'number' ? ch.width : totalCross);

      let crossOffset = isRow ? inner.y : inner.x;
      const crossAlign = node.align ?? node.alignItems;
      if (crossAlign === 'center') crossOffset += Math.max(0, (totalCross - crossSize) / 2);
      else if (crossAlign === 'end' || crossAlign === 'flex-end') crossOffset += Math.max(0, totalCross - crossSize);

      const childRect = isRow
        ? { x: cursor, y: crossOffset, w: mainSize, h: crossSize }
        : { x: crossOffset, y: cursor, w: crossSize, h: mainSize };

      solveNode(ch, childRect, ctx, outNodes, zCounter, deferredAnchors, deferredConnectors);
      cursor += mainSize + gap;
    }
    return;
  }

  // Leaf nodes
  const box = makeResolvedBox(rect.x, rect.y, rect.w, rect.h, node.rotation || 0, {
    flipH: Boolean(node.flipH),
    flipV: Boolean(node.flipV),
  });
  ctx.nodeBoxById.set(node.id, box);

  const activeInlineStyles = {
    ...(ctx.contract?.inlineStyles || {}),
    ...(ctx.slideInlineStyles || {}),
    ...(node.inlineStyles || {}),
  };

  if (node.type === 'shape') {
    const paras = mergeSlotBindingParagraphs(normalizeInlineTextShorthand(node), binding, activeInlineStyles);
    let customPath;
    if (node.trapezoid) {
      const trapRes = buildRoundedTrapezoidPath({
        width: box.wPx,
        height: box.hPx,
        topInset: node.trapezoid.topInsetPx ?? node.trapezoid.topInset ?? 16,
        bottomInset: node.trapezoid.bottomInsetPx ?? node.trapezoid.bottomInset ?? 0,
        cornerRadius: node.trapezoid.cornerRadiusPx ?? node.trapezoid.cornerRadius ?? 8,
      });
      customPath = normalizeCommandsFromRaw(trapRes.commands, [0, 0, box.wPx, box.hPx], box.wPx, box.hPx);
    } else if (typeof node.svgPath === 'string' && node.svgPath.trim()) {
      customPath = normalizeSvgCommands(node.svgPath, node.viewBox, box.wPx, box.hPx);
    } else if (typeof node.d === 'string' && node.d.trim()) {
      customPath = normalizeSvgCommands(node.d, node.viewBox, box.wPx, box.hPx);
    } else if (Array.isArray(node.customPath) && node.customPath.length > 0) {
      customPath = node.customPath;
    }
    const rawShapeSpec = node.geometry || node.preset || node.shape;
    const preset = normalizeShapePreset(rawShapeSpec, { hasRadius: Boolean(node.radius || node.borderRadius) });
    const radiusPx = node.radius ?? node.borderRadius ?? 0;
    const inscribed = getInscribedShapeFactors({
      kind: 'shape',
      preset,
      geometry: node.geometry,
      shape: node.shape,
      radiusPx,
      borderRadius: node.borderRadius,
      adjustmentList: node.adjustmentList,
      hasTrapezoid: Boolean(node.trapezoid),
      box,
    });
    const sg = (node.role === 'card' || node.surface === 'card') ? normalizeSurfaceGrammar(ctx.contract?.surfaceGrammar) : null;
    const fillSpec = node.fill;
    const strokeSpec = node.stroke !== undefined ? node.stroke : sg?.stroke;
    const shadowSpec = node.shadow !== undefined ? node.shadow : sg?.shadow;
    const effRadiusPx = radiusPx || sg?.radiusPx || 0;
    let effPreset = (!rawShapeSpec && effRadiusPx > 0) ? 'roundRect' : preset;
    const remappedFill = applyRecolorToFillSpec(fillSpec, ctx.recolorMap);
    const fillSchemeClr = ctx.useThemeScheme
      ? (typeof remappedFill === 'string'
        ? extractSchemeClr(remappedFill)
        : (remappedFill && typeof remappedFill === 'object' ? extractSchemeClr(remappedFill.color) : undefined))
      : undefined;
    const resolvedFill = resolveFillSpec(remappedFill, ctx.themeMap);
    const fillWithScheme = resolvedFill && fillSchemeClr ? Object.freeze({ ...resolvedFill, schemeClr: fillSchemeClr }) : resolvedFill;
    const resolvedStroke = resolveStroke(strokeSpec, ctx.themeMap, ctx.recolorMap, ctx.useThemeScheme);
    // Filled hairline safety (ADR-053): `<a:prstGeom prst="line">` ignores `<a:solidFill>` in OOXML,
    // so a filled rule `{ shape: "line", fill: "#...", stroke: "none" }` renders as a crisp `rect`.
    if (effPreset === 'line' && !resolvedStroke && fillWithScheme && fillWithScheme.type !== 'none') {
      effPreset = 'rect';
    }
    const grp = ctx.activeGroup;
    const effShapeVAlign = (binding && typeof binding === 'object' && !Array.isArray(binding) ? (binding.vAlign ?? binding.valign) : undefined)
      ?? node.vAlign ?? node.valign ?? 'middle';
    outNodes.push(Object.freeze({
      id: node.id,
      ...(node.name ? { displayName: node.name } : {}),
      slot: node.slot,
      role: node.role,
      ...(node.peerSyncGroup ? { peerSyncGroup: String(node.peerSyncGroup) } : {}),
      ...(repeatMeta ? { repeatMeta } : {}),
      ...(grp ? { groupId: grp.id, groupName: grp.name, groupBox: grp.box } : {}),
      isBackdrop: Boolean(node.isBackdrop),
      zIndex,
      box,
      kind: 'shape',
      preset: effPreset,
      radiusPx: effRadiusPx,
      ...(Array.isArray(node.adjustmentList) ? { adjustmentList: node.adjustmentList } : {}),
      ...(shadowSpec ? { shadow: shadowSpec } : {}),
      hasTrapezoid: Boolean(node.trapezoid),
      inscribed,
      customPath,
      fill: fillWithScheme,
      stroke: resolvedStroke,
      text: resolveText(paras, box, node.padding, effShapeVAlign, ctx, inscribed, false),
    }));
    return;
  }

  if (node.type === 'textbox') {
    const paras = mergeSlotBindingParagraphs(normalizeInlineTextShorthand(node), binding, activeInlineStyles);
    const grp = ctx.activeGroup;
    const effVAlign = (binding && typeof binding === 'object' && !Array.isArray(binding) ? (binding.vAlign ?? binding.valign) : undefined)
      ?? node.vAlign ?? node.valign ?? 'top';
    const hasBoxStyling = Boolean(
      (node.fill && node.fill !== 'none') ||
      node.stroke ||
      node.radius ||
      node.borderRadius ||
      (node.shadow && node.shadow !== 'none'),
    );
    if (hasBoxStyling) {
      const effRadiusPx = node.radius ?? node.borderRadius ?? 0;
      const effPreset = effRadiusPx > 0 ? 'roundRect' : 'rect';
      const inscribed = getInscribedShapeFactors({ kind: 'shape', preset: effPreset, radiusPx: effRadiusPx, box });
      const remappedFill = applyRecolorToFillSpec(node.fill, ctx.recolorMap);
      const fillSchemeClr = ctx.useThemeScheme
        ? (typeof remappedFill === 'string'
          ? extractSchemeClr(remappedFill)
          : (remappedFill && typeof remappedFill === 'object' ? extractSchemeClr(remappedFill.color) : undefined))
        : undefined;
      const resolvedFill = resolveFillSpec(remappedFill, ctx.themeMap);
      const fillWithScheme = resolvedFill && fillSchemeClr ? Object.freeze({ ...resolvedFill, schemeClr: fillSchemeClr }) : resolvedFill;
      outNodes.push(Object.freeze({
        id: node.id,
        ...(node.name ? { displayName: node.name } : {}),
        slot: node.slot,
        role: node.role,
        ...(node.peerSyncGroup ? { peerSyncGroup: String(node.peerSyncGroup) } : {}),
        ...(repeatMeta ? { repeatMeta } : {}),
        ...(grp ? { groupId: grp.id, groupName: grp.name, groupBox: grp.box } : {}),
        isBackdrop: Boolean(node.isBackdrop),
        zIndex,
        box,
        kind: 'shape',
        preset: effPreset,
        radiusPx: effRadiusPx,
        ...(node.shadow ? { shadow: node.shadow } : {}),
        hasTrapezoid: false,
        inscribed,
        fill: fillWithScheme,
        stroke: resolveStroke(node.stroke, ctx.themeMap, ctx.recolorMap, ctx.useThemeScheme),
        text: resolveText(paras, box, node.padding ?? { top: 4, right: 8, bottom: 4, left: 8 }, effVAlign, ctx, inscribed, false),
      }));
      return;
    }
    outNodes.push(Object.freeze({
      id: node.id,
      ...(node.name ? { displayName: node.name } : {}),
      slot: node.slot,
      role: node.role,
      ...(node.peerSyncGroup ? { peerSyncGroup: String(node.peerSyncGroup) } : {}),
      ...(repeatMeta ? { repeatMeta } : {}),
      ...(grp ? { groupId: grp.id, groupName: grp.name, groupBox: grp.box } : {}),
      zIndex,
      box,
      kind: 'textbox',
      text: resolveText(paras, box, node.padding ?? 0, effVAlign, ctx, null, true),
    }));
    return;
  }

  if (node.type === 'image') {
    const bindingSrc = typeof binding === 'string'
      ? binding.trim()
      : (typeof binding?.imageSrc === 'string' ? binding.imageSrc.trim() : (typeof binding?.src === 'string' ? binding.src.trim() : ''));
    const hasBindingSrc = bindingSrc.length > 0;
    const srcKey = hasBindingSrc ? bindingSrc : (typeof node.src === 'string' ? node.src.trim() : '');
    const hasExplicitSrc = srcKey.length > 0;
    const asset = hasExplicitSrc ? ctx.mediaAssets?.get(srcKey) : undefined;
    const natW = asset?.width ?? node.naturalWidth;
    const natH = asset?.height ?? node.naturalHeight;
    const bindingRequestsPlaceholder = Boolean(binding && typeof binding === 'object' && binding.placeholder === true);
    // Stage 3B explicit binding src always overrides `placeholder: true` (also fixes ir-cache harvest poisoning, ADR-031).
    const isPlaceholder = bindingRequestsPlaceholder ? true : (hasBindingSrc ? false : (Boolean(node.placeholder) || !hasExplicitSrc));
    if (hasExplicitSrc && !isPlaceholder && !asset && (!Number.isFinite(natW) || !Number.isFinite(natH))) {
      throw new Error(`IMAGE_ASSET_NOT_FOUND: "${srcKey}" (node "${node.id}")`);
    }
    const grp = ctx.activeGroup;
    if (isPlaceholder) {
      const desc = (binding && typeof binding === 'object' && binding.placeholderLabel)
        || node.placeholderLabel || node.label || node.name || node.slot || node.id;
      const wInt = Math.max(1, Math.round(box.wPx));
      const hInt = Math.max(1, Math.round(box.hPx));
      outNodes.push(Object.freeze({
        id: node.id,
        displayName: `图片占位：${desc} (${wInt}x${hInt})`,
        placeholderLabel: desc,
        placeholderBitmapLabel: node.placeholderBitmapLabel || '',
        isPlaceholder: true,
        slot: node.slot,
        role: node.role,
        ...(repeatMeta ? { repeatMeta } : {}),
        ...(grp ? { groupId: grp.id, groupName: grp.name, groupBox: grp.box } : {}),
        isBackdrop: Boolean(node.isBackdrop),
        isForeground: Boolean(node.isForeground),
        allowFullBleed: Boolean(node.allowFullBleed),
        zIndex,
        box,
        kind: 'image',
        mediaHash: sha256Hex(`placeholder:${node.id}:${wInt}x${hInt}:${desc}`),
        mimeType: 'image/png',
        naturalWidthPx: wInt,
        naturalHeightPx: hInt,
        srcRect: { l: 0, t: 0, r: 0, b: 0 },
        cropPreset: node.cropPreset || (node.radius ? 'roundRect' : 'rect'),
        radiusPx: node.radius || 0,
        alpha: typeof node.alpha === 'number' ? node.alpha : 1,
      }));
      return;
    }
    const placement = computeImagePlacementAndCrop({
      sourceWidth: natW,
      sourceHeight: natH,
      bytes: asset?.bytes,
      frame: { x: box.xPx, y: box.yPx, w: box.wPx, h: box.hPx },
      fit: node.fit || 'cover',
      allowDistort: node.fit === 'fill',
    });
    const finalBox = makeResolvedBox(
      placement.position.left,
      placement.position.top,
      placement.position.width,
      placement.position.height,
      node.rotation || 0,
    );
    ctx.nodeBoxById.set(node.id, finalBox);
    outNodes.push(Object.freeze({
      id: node.id,
      ...(node.name ? { displayName: node.name } : {}),
      slot: node.slot,
      role: node.role,
      ...(repeatMeta ? { repeatMeta } : {}),
      ...(grp ? { groupId: grp.id, groupName: grp.name, groupBox: grp.box } : {}),
      isBackdrop: Boolean(node.isBackdrop),
      isForeground: Boolean(node.isForeground),
      allowFullBleed: Boolean(node.allowFullBleed),
      zIndex,
      box: finalBox,
      kind: 'image',
      mediaHash: asset?.hash || sha256Hex(srcKey),
      mimeType: asset?.contentType || 'image/png',
      naturalWidthPx: placement.sourceWidth,
      naturalHeightPx: placement.sourceHeight,
      srcRect: placement.srcRect,
      cropPreset: node.cropPreset || (node.radius ? 'roundRect' : 'rect'),
      radiusPx: node.radius || 0,
      alpha: typeof node.alpha === 'number' ? node.alpha : 1,
    }));
    return;
  }

  if (node.type === 'table') {
    const directTableBinding =
      !binding?.table &&
      binding &&
      typeof binding === 'object' &&
      !Array.isArray(binding) &&
      (Array.isArray(binding.rows) || Array.isArray(binding.headers));
    const tbl = binding?.table
      ? { ...node, ...binding.table }
      : (directTableBinding
        ? { ...node, ...binding }
        : (Array.isArray(binding) ? { ...node, rows: binding } : node));
    const baseCellFontSize = typeof node.fontSize === 'number' ? node.fontSize : undefined;
    const buildTemplateDefaultCellParas = (rIdx, cIdx) => {
      const styleObj = rIdx === 0 && node.headerStyle
        ? node.headerStyle
        : (cIdx === 0 && rIdx > 0 && node.firstColStyle ? node.firstColStyle : (node.cellStyle || null));
      const run = {
        text: '',
        ...(baseCellFontSize !== undefined ? { fontSize: baseCellFontSize } : {}),
        ...(rIdx === 0 && !styleObj ? { bold: true } : {}),
        ...(styleObj ? pickTemplateRunStyle(styleObj) : {}),
      };
      const para = {
        ...(styleObj?.align ? { align: styleObj.align } : {}),
        ...(styleObj?.lineHeight ? { lineHeight: styleObj.lineHeight } : {}),
        runs: [run],
      };
      return [para];
    };
    const normalizeTplCell = (cellVal, rIdx, cIdx) => {
      const defaultParas = buildTemplateDefaultCellParas(rIdx, cIdx);
      if (cellVal && typeof cellVal === 'object' && !Array.isArray(cellVal)) {
        if (!Array.isArray(cellVal.paragraphs)) {
          return {
            ...cellVal,
            paragraphs: cellVal.text !== undefined
              ? mergeSlotBindingParagraphs(defaultParas, String(cellVal.text ?? ''), activeInlineStyles)
              : defaultParas,
          };
        }
        const defPara = defaultParas[0] || {};
        const defRun = defPara.runs?.[0] || {};
        const patchedParas = cellVal.paragraphs.map((p) => ({
          ...(defPara.align && !p?.align ? { align: defPara.align } : {}),
          ...(defPara.lineHeight && !p?.lineHeight ? { lineHeight: defPara.lineHeight } : {}),
          ...p,
          runs: (Array.isArray(p?.runs) && p.runs.length > 0 ? p.runs : [{ text: '' }]).map((rn) => ({
            ...(defRun.fontSize !== undefined && rn?.fontSize === undefined ? { fontSize: defRun.fontSize } : {}),
            ...(defRun.bold !== undefined && rn?.bold === undefined ? { bold: defRun.bold } : {}),
            ...(defRun.italic !== undefined && rn?.italic === undefined ? { italic: defRun.italic } : {}),
            ...(defRun.color !== undefined && rn?.color === undefined ? { color: defRun.color } : {}),
            ...(defRun.fontFamily !== undefined && rn?.fontFamily === undefined ? { fontFamily: defRun.fontFamily } : {}),
            ...rn,
          })),
        }));
        return { ...cellVal, paragraphs: patchedParas };
      }
      return {
        paragraphs: mergeSlotBindingParagraphs(defaultParas, String(cellVal ?? ''), activeInlineStyles),
      };
    };
    const normalizeTplRows = (arr) => (Array.isArray(arr) ? arr : []).map((r, rIdx) => {
      if (Array.isArray(r)) {
        return {
          cells: r.map((cellVal, cIdx) => normalizeTplCell(cellVal, rIdx, cIdx)),
        };
      }
      if (r && typeof r === 'object' && Array.isArray(r.cells)) {
        return {
          ...r,
          cells: r.cells.map((cellVal, cIdx) => normalizeTplCell(cellVal, rIdx, cIdx)),
        };
      }
      return r || { cells: [] };
    });
    const tplRows = normalizeTplRows(node.rows);
    const hasBoundRows = Boolean(binding?.table?.rows || binding?.table?.headers || directTableBinding || Array.isArray(binding));
    const boundHeaders = Array.isArray(tbl.headers) && tbl.headers.length > 0 ? tbl.headers : null;
    const rawBodyRows = Array.isArray(tbl.rows) ? tbl.rows : [];
    const rawRows = boundHeaders ? [boundHeaders, ...rawBodyRows] : rawBodyRows;
    const rows = rawRows.map((r, rIdx) => {
      const tplRow = tplRows.length > 0
        ? (rIdx === 0 ? tplRows[0] : tplRows[Math.min(rIdx, tplRows.length - 1)])
        : null;
      const tplCells = Array.isArray(tplRow?.cells) ? tplRow.cells : [];
      const srcCells = Array.isArray(r) ? r : (Array.isArray(r?.cells) ? r.cells : []);
      const rowMeta = Array.isArray(r) ? {} : (r || {});
      return {
        ...(tplRow?.height !== undefined ? { height: tplRow.height } : {}),
        ...rowMeta,
        cells: srcCells.map((cellVal, cIdx) => {
          const tplCell = hasBoundRows && tplCells.length > 0
            ? (tplCells[cIdx] || tplCells[tplCells.length - 1] || null)
            : null;
          const isObj = cellVal && typeof cellVal === 'object' && !Array.isArray(cellVal);
          const defaultRowFill = rIdx === 0
            ? (node.headerFill !== undefined ? node.headerFill : (node.headerStyle?.fill !== undefined ? node.headerStyle.fill : undefined))
            : (cIdx === 0 && node.firstColStyle?.fill !== undefined
              ? node.firstColStyle.fill
              : (rIdx % 2 === 0 && node.stripeFill
                ? node.stripeFill
                : (node.cellFill !== undefined ? node.cellFill : (node.cellStyle?.fill !== undefined ? node.cellStyle.fill : undefined))));
          if (!tplCell) {
            const fallbackParas = buildTemplateDefaultCellParas(rIdx, cIdx);
            const mergedParas = isObj
              ? (cellVal.paragraphs !== undefined || cellVal.text !== undefined
                ? mergeSlotBindingParagraphs(fallbackParas, cellVal, activeInlineStyles)
                : fallbackParas)
              : mergeSlotBindingParagraphs(fallbackParas, String(cellVal ?? ''), activeInlineStyles);
            return {
              ...(defaultRowFill !== undefined ? { fill: defaultRowFill } : {}),
              ...(isObj ? cellVal : {}),
              paragraphs: mergedParas,
            };
          }
          const mergedParas = isObj
            ? (cellVal.paragraphs !== undefined || cellVal.text !== undefined
              ? mergeSlotBindingParagraphs(tplCell.paragraphs, cellVal, activeInlineStyles)
              : tplCell.paragraphs)
            : mergeSlotBindingParagraphs(tplCell.paragraphs, String(cellVal ?? ''), activeInlineStyles);
          return {
            ...(tplCell.fill !== undefined ? { fill: tplCell.fill } : (defaultRowFill !== undefined ? { fill: defaultRowFill } : {})),
            ...(tplCell.padding !== undefined ? { padding: tplCell.padding } : {}),
            ...(tplCell.vAlign !== undefined || tplCell.valign !== undefined ? { vAlign: tplCell.vAlign ?? tplCell.valign } : {}),
            ...(isObj ? cellVal : {}),
            paragraphs: mergedParas,
          };
        }),
      };
    });
    const inferredColCount = rows.reduce((mx, r) => {
      const spanSum = Array.isArray(r?.cells)
        ? r.cells.reduce((acc, cell) => acc + Math.max(1, Number(cell?.colSpan) || 1), 0)
        : 0;
      return Math.max(mx, spanSum);
    }, 0);
    let colTracks = Array.isArray(tbl.columns) && tbl.columns.length > 0
      ? [...tbl.columns]
      : (inferredColCount > 0 ? Array.from({ length: inferredColCount }, () => '1fr') : ['1fr']);
    if (inferredColCount > 0) {
      if (colTracks.length > inferredColCount) {
        colTracks = colTracks.slice(0, inferredColCount);
      } else if (colTracks.length < inferredColCount) {
        while (colTracks.length < inferredColCount) colTracks.push('1fr');
      }
    }
    let colWidthsPx = resolveTrackSizes(colTracks, box.wPx, 0);
    if (colWidthsPx.length > 0 && box.wPx > 0) {
      const sumW = colWidthsPx.reduce((a, b) => a + b, 0);
      if (sumW > 0 && Math.abs(sumW - box.wPx) > 1) {
        const scale = box.wPx / sumW;
        colWidthsPx = colWidthsPx.map((w) => Math.round(w * scale * 100) / 100);
      }
    }
    // ADR-041: Content-weighted row height allocation for auto-sized rows (respecting explicit row.height & rowSpan).
    const numCols = Math.max(1, colWidthsPx.length);
    const hasAutoRows = rows.some((r) => typeof r.height !== 'number');
    let rowHeightsPx;
    if (!hasAutoRows || rows.length <= 1) {
      const defaultRowH = rows.length > 0 ? box.hPx / rows.length : 36;
      rowHeightsPx = rows.map((r) => (typeof r.height === 'number' ? r.height : defaultRowH));
    } else {
      const fixedSum = rows.reduce((s, r) => s + (typeof r.height === 'number' ? r.height : 0), 0);
      const autoIndices = [];
      const rowNaturalH = rows.map((r, rIdx) => {
        if (typeof r.height === 'number') return r.height;
        autoIndices.push(rIdx);
        return 0;
      });
      const probeOccupied = new Set();
      for (let r = 0; r < rows.length; r++) {
        const rowCells = rows[r].cells || [];
        let colCursor = 0;
        for (let i = 0; i < rowCells.length; i++) {
          while (probeOccupied.has(`${r}:${colCursor}`)) colCursor++;
          const cell = rowCells[i];
          const c = typeof cell.col === 'number' ? cell.col : colCursor;
          const colSpan = Math.max(1, cell.colSpan || 1);
          const rowSpan = Math.max(1, cell.rowSpan || 1);
          for (let rr = r; rr < r + rowSpan; rr++) {
            for (let cc = c; cc < c + colSpan; cc++) probeOccupied.add(`${rr}:${cc}`);
          }
          let cw = 0;
          for (let k = 0; k < colSpan; k++) cw += colWidthsPx[c + k] || 0;
          const pad = normalizeInsetsPx(cell.padding ?? { top: 4, right: 8, bottom: 4, left: 8 });
          const probeBox = makeResolvedBox(0, 0, Math.max(16, cw), 2000, 0);
          const probed = resolveText(cell.paragraphs, probeBox, pad, 'top', ctx);
          const neededH = Math.max(24, (probed?.totalHeightPx || 16) + pad.top + pad.bottom + 2);
          const shareH = neededH / rowSpan;
          for (let rr = r; rr < Math.min(rows.length, r + rowSpan); rr++) {
            if (typeof rows[rr].height !== 'number' && shareH > rowNaturalH[rr]) {
              rowNaturalH[rr] = shareH;
            }
          }
          colCursor = c + colSpan;
        }
      }
      const availH = Math.max(autoIndices.length * 18, box.hPx - fixedSum);
      rowHeightsPx = rows.map((r) => (typeof r.height === 'number' ? r.height : 0));
      const headerAuto = autoIndices.length >= 2 && autoIndices[0] === 0;
      if (headerAuto) {
        const bodyIndices = autoIndices.slice(1);
        const bodyNaturalSum = bodyIndices.reduce((s, idx) => s + Math.max(22, rowNaturalH[idx]), 0);
        const rawHeaderH = Math.max(26, Math.min(availH * 0.32, rowNaturalH[0] + 4));
        const headerH = (rawHeaderH + bodyNaturalSum <= availH)
          ? Math.min(availH / autoIndices.length, Math.max(rawHeaderH, rawHeaderH + (availH - rawHeaderH - bodyNaturalSum) * 0.12))
          : rawHeaderH;
        rowHeightsPx[0] = Math.round(headerH * 100) / 100;
        const remH = Math.max(bodyIndices.length * 18, availH - rowHeightsPx[0]);
        let used = 0;
        bodyIndices.forEach((idx, bi) => {
          const share = bi === bodyIndices.length - 1
            ? Math.max(18, remH - used)
            : Math.round(((Math.max(22, rowNaturalH[idx]) / Math.max(1, bodyNaturalSum)) * remH) * 100) / 100;
          rowHeightsPx[idx] = share;
          used += share;
        });
      } else {
        const natSum = autoIndices.reduce((s, idx) => s + Math.max(22, rowNaturalH[idx]), 0);
        let used = 0;
        autoIndices.forEach((idx, ai) => {
          const share = ai === autoIndices.length - 1
            ? Math.max(18, availH - used)
            : Math.round(((Math.max(22, rowNaturalH[idx]) / Math.max(1, natSum)) * availH) * 100) / 100;
          rowHeightsPx[idx] = share;
          used += share;
        });
      }
    }
    const borderColor = resolveColorToRGBA(remapColorString(tbl.borderColor || '#CBD5E1', ctx.recolorMap), ctx.themeMap);
    const borderWidthPx = typeof tbl.borderWidth === 'number' ? tbl.borderWidth : 1;

    const cells = [];
    const occupied = new Set();
    const colStartX = [];
    let accX = box.xPx;
    for (let c = 0; c < numCols; c++) {
      colStartX.push(accX);
      accX += colWidthsPx[c] || 0;
    }

    let cy = box.yPx;
    for (let r = 0; r < rows.length; r++) {
      const rh = rowHeightsPx[r];
      const rowCells = rows[r].cells || [];
      let colCursor = 0;
      for (let i = 0; i < rowCells.length; i++) {
        while (occupied.has(`${r}:${colCursor}`)) colCursor++;
        const cell = rowCells[i];
        const c = typeof cell.col === 'number' ? cell.col : colCursor;
        const colSpan = cell.colSpan || 1;
        const rowSpan = cell.rowSpan || 1;
        for (let rr = r; rr < r + rowSpan; rr++) {
          for (let cc = c; cc < c + colSpan; cc++) {
            occupied.add(`${rr}:${cc}`);
          }
        }
        let cw = 0;
        for (let k = 0; k < colSpan; k++) cw += colWidthsPx[c + k] || 0;
        let ch = 0;
        for (let k = 0; k < rowSpan; k++) ch += rowHeightsPx[r + k] || 0;

        const cx = colStartX[c] ?? box.xPx;
        const cellBox = makeResolvedBox(cx, cy, cw, ch, 0);
        cells.push(Object.freeze({
          row: r,
          col: c,
          rowSpan,
          colSpan,
          box: cellBox,
          fill: resolveFillSpec(applyRecolorToFillSpec(cell.fill, ctx.recolorMap), ctx.themeMap),
          text: resolveText(cell.paragraphs, cellBox, cell.padding ?? { top: 4, right: 8, bottom: 4, left: 8 }, cell.vAlign ?? cell.valign ?? 'middle', ctx),
        }));
        colCursor = c + colSpan;
      }
      cy += rh;
    }

    outNodes.push(Object.freeze({
      id: node.id,
      slot: node.slot,
      ...(repeatMeta ? { repeatMeta } : {}),
      zIndex,
      box,
      kind: 'table',
      colWidthsPx,
      rowHeightsPx,
      borderColor,
      borderWidthPx,
      cells,
    }));
    return;
  }

  if (node.type === 'chart') {
    const ch = binding?.chart ? { ...node, ...binding.chart } : node;
    const tplSeries = Array.isArray(node.series) ? node.series : [];
    const paletteAccents = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'];
    const series = (ch.series || []).map((rawS, idx) => {
      const tplSer = tplSeries[idx] && typeof tplSeries[idx] === 'object' ? tplSeries[idx] : {};
      const s = binding?.chart ? { ...tplSer, ...rawS } : rawS;
      return {
        name: String(s.name || `Series ${idx + 1}`),
        values: (s.values || []).map((v) => (typeof v === 'number' ? v : Number(v))),
        ...(s.seriesType ? { seriesType: String(s.seriesType) } : {}),
        color: resolveColorToRGBA(
          remapColorString(s.color || `theme:${paletteAccents[idx % paletteAccents.length]}`, ctx.recolorMap),
          ctx.themeMap,
        ),
      };
    });
    const chartType = ch.chartType || 'bar';
    const isPieLike = chartType === 'pie' || chartType === 'doughnut';
    const categories = (ch.categories || []).map(String);
    const isCompactBox = box.hPx < 220 || box.wPx < 260;
    const isCompactPie = isPieLike && isCompactBox;

    // Normalize legendPos ('r' | 'b' | 't' | 'l' | 'none')
    const rawLegendPos = ch.legendPos != null ? String(ch.legendPos).trim().toLowerCase() : '';
    const legendPosMap = { r: 'r', right: 'r', b: 'b', bottom: 'b', t: 't', top: 't', l: 'l', left: 'l', none: 'none' };
    const explicitLegendPos = legendPosMap[rawLegendPos] || null;

    let showLegend;
    if (ch.showLegend !== undefined) {
      showLegend = Boolean(ch.showLegend) && explicitLegendPos !== 'none';
    } else if (explicitLegendPos === 'none') {
      showLegend = false;
    } else if (isCompactPie && categories.length <= 4) {
      // Compact pie/doughnut: avoid legend starving plotArea; label slices directly
      showLegend = false;
    } else if (!isPieLike && chartType !== 'radar' && series.length <= 1) {
      // Single-series bar/horizontalBar/line/area: omit redundant legend
      showLegend = false;
    } else {
      showLegend = true;
    }

    const legendPos = explicitLegendPos && explicitLegendPos !== 'none'
      ? explicitLegendPos
      : (isPieLike && (isCompactPie || box.wPx >= box.hPx * 1.1) ? 'r' : 'b');

    let showDataLabels = Boolean(ch.showDataLabels);
    let showPercent = false;
    let showCatName = ch.showCatName !== undefined ? Boolean(ch.showCatName) : false;
    let showVal = false;
    if (isPieLike) {
      const explicitlyAllOff = ch.showDataLabels === false && ch.showPercent !== true && ch.showCatName !== true && ch.showVal !== true;
      if (explicitlyAllOff) {
        showPercent = false;
        showVal = false;
        showCatName = false;
        showDataLabels = false;
      } else {
        showPercent = ch.showPercent !== undefined ? Boolean(ch.showPercent) : true;
        showVal = ch.showVal !== undefined
          ? Boolean(ch.showVal)
          : (ch.showPercent === false && Boolean(ch.showDataLabels));
        showCatName = ch.showCatName !== undefined
          ? Boolean(ch.showCatName)
          : (isCompactPie && !showLegend && categories.length <= 4);
        showDataLabels = showPercent || showVal || showCatName;
      }
    } else {
      showVal = showDataLabels;
    }

    const rawHole = Number(ch.holeSize);
    const holeSize = Number.isFinite(rawHole) ? Math.max(10, Math.min(85, Math.round(rawHole))) : 55;

    // Derive brand-harmonious slice colors for pie/doughnut so PowerPoint never renders solid single-color
    // and LibreOffice never falls back to off-brand theme accent3/accent4 green/orange.
    let sliceColors;
    if (isPieLike) {
      if (Array.isArray(ch.sliceColors) && ch.sliceColors.length > 0) {
        sliceColors = ch.sliceColors.map((c) => resolveColorToRGBA(remapColorString(c, ctx.recolorMap), ctx.themeMap));
      } else {
        const c1 = series[0]?.color || resolveColorToRGBA(remapColorString('theme:accent1', ctx.recolorMap), ctx.themeMap);
        const c2 = resolveColorToRGBA(remapColorString('theme:accent2', ctx.recolorMap), ctx.themeMap);
        const h1 = rgbToHsl(c1.r, c1.g, c1.b);
        const h2 = rgbToHsl(c2.r, c2.g, c2.b);
        const shiftL = (hsl, deltaL, satScale = 1) => {
          const rgb = hslToRgb(hsl.h, Math.max(0.06, Math.min(0.95, hsl.s * satScale)), Math.max(0.22, Math.min(0.84, hsl.l + deltaL)));
          return { r: rgb.r, g: rgb.g, b: rgb.b, a: 1, hex6: rgbToHex6(rgb.r, rgb.g, rgb.b) };
        };
        const makeRgb = (r, g, b) => ({ r, g, b, a: 1, hex6: rgbToHex6(r, g, b) });
        const c2CloseToC1 = Math.abs(c1.r - c2.r) + Math.abs(c1.g - c2.g) + Math.abs(c1.b - c2.b) < 48;
        const step2 = c2CloseToC1 ? shiftL(h1, h1.l > 0.5 ? -0.22 : 0.22, 0.85) : c2;
        const step3 = shiftL(h1, h1.l > 0.62 ? -0.18 : 0.20, 0.78);
        const step4 = shiftL(h2, h2.l > 0.58 ? -0.18 : 0.34, 0.55);
        const step5 = shiftL(h1, h1.l > 0.45 ? -0.22 : 0.30, 0.55);
        const ramp = [
          c1,
          step2,
          step3,
          step4,
          step5,
          makeRgb(148, 163, 184),
          makeRgb(203, 213, 225),
          makeRgb(100, 116, 139),
        ];
        const count = Math.max(categories.length, series[0]?.values?.length || 0, 2);
        sliceColors = Array.from({ length: count }, (_, i) => ramp[i % ramp.length]);
      }
    }

    const labelFontSizePt = Number.isFinite(Number(ch.labelFontSize))
      ? Math.max(6, Math.min(18, Number(ch.labelFontSize)))
      : (isCompactBox ? 8 : 9);
    const legendFontSizePt = Number.isFinite(Number(ch.legendFontSize))
      ? Math.max(6, Math.min(16, Number(ch.legendFontSize)))
      : (isCompactBox ? 8 : 9);

    const grp = ctx.activeGroup;
    outNodes.push(Object.freeze({
      id: node.id,
      ...(node.name ? { displayName: node.name } : {}),
      slot: node.slot,
      ...(repeatMeta ? { repeatMeta } : {}),
      ...(grp ? { groupId: grp.id, groupName: grp.name, groupBox: grp.box } : {}),
      zIndex,
      box,
      kind: 'chart',
      chartType,
      categories,
      series,
      ...(sliceColors ? { sliceColors } : {}),
      ...(ch.secondaryAxis !== undefined ? { secondaryAxis: Boolean(ch.secondaryAxis) } : {}),
      showLegend,
      legendPos,
      showDataLabels,
      showVal,
      showPercent,
      showCatName,
      holeSize,
      labelFontSizePt,
      legendFontSizePt,
      ...(ch.valueFormat ? { valueFormat: String(ch.valueFormat) } : {}),
      showGridlines: ch.showGridlines !== false,
    }));
    return;
  }

  if (node.type === 'connector') {
    const fromPx = resolveConnectorEndpoint(node.from, ctx.nodeBoxById);
    const toPx = resolveConnectorEndpoint(node.to, ctx.nodeBoxById);
    const connBox = makeResolvedBox(
      Math.min(fromPx.x, toPx.x),
      Math.min(fromPx.y, toPx.y),
      Math.abs(toPx.x - fromPx.x),
      Math.abs(toPx.y - fromPx.y),
      0,
    );
    ctx.nodeBoxById.set(node.id, connBox);
    const grp = ctx.activeGroup;
    outNodes.push(Object.freeze({
      id: node.id,
      ...(node.name ? { displayName: node.name } : {}),
      slot: node.slot,
      ...(repeatMeta ? { repeatMeta } : {}),
      ...(grp ? { groupId: grp.id, groupName: grp.name, groupBox: grp.box } : {}),
      zIndex,
      box: connBox,
      kind: 'connector',
      connectorType: node.connectorType || 'straightConnector1',
      fromPx,
      toPx,
      ...(node.from?.nodeId ? { fromNodeId: node.from.nodeId, fromPort: node.from.port || 'center' } : {}),
      ...(node.to?.nodeId ? { toNodeId: node.to.nodeId, toPort: node.to.port || 'center' } : {}),
      stroke: resolveStroke(node.stroke || { color: '#64748B', width: 1.5 }, ctx.themeMap, ctx.recolorMap, ctx.useThemeScheme),
      headEnd: node.headEnd || 'none',
      tailEnd: node.tailEnd || 'none',
    }));
    return;
  }

  if (node.type === 'icon') {
    const boundIconName = typeof binding === 'string'
      ? binding.trim()
      : (binding && typeof binding === 'object' ? (binding.iconName || binding.name) : null);
    const iconName = (typeof boundIconName === 'string' && boundIconName.trim()) ? boundIconName.trim() : node.name;
    const icon = getCommercialIconPath(iconName);
    const commands = normalizeSvgCommands(icon.d, icon.viewBox, box.wPx, box.hPx);
    const fillSpec = node.fill !== undefined ? node.fill : 'none';
    const defaultStrokeW = Math.max(1.5, Math.round((Math.min(box.wPx, box.hPx) / 24) * 2 * 10) / 10);
    const strokeSpec = node.stroke ?? {
      color: node.color || 'theme:accent1',
      width: typeof node.strokeWidth === 'number' ? node.strokeWidth : defaultStrokeW,
      lineCap: 'round',
      lineJoin: 'round',
    };
    outNodes.push(Object.freeze({
      id: node.id,
      slot: node.slot,
      role: node.role || 'icon',
      ...(repeatMeta ? { repeatMeta } : {}),
      iconName,
      zIndex,
      box,
      kind: 'svgPath',
      commands,
      fill: resolveFillSpec(applyRecolorToFillSpec(fillSpec, ctx.recolorMap), ctx.themeMap),
      stroke: resolveStroke(strokeSpec, ctx.themeMap, ctx.recolorMap, ctx.useThemeScheme),
    }));
    return;
  }

  if (node.type === 'svgPath') {
    const commands = normalizeSvgCommands(node.d || node.svgPath || '', node.viewBox, box.wPx, box.hPx);
    outNodes.push(Object.freeze({
      id: node.id,
      slot: node.slot,
      role: node.role,
      isBackdrop: Boolean(node.isBackdrop),
      ...(repeatMeta ? { repeatMeta } : {}),
      zIndex,
      box,
      kind: 'svgPath',
      commands,
      fill: resolveFillSpec(applyRecolorToFillSpec(node.fill, ctx.recolorMap), ctx.themeMap),
      stroke: resolveStroke(node.stroke, ctx.themeMap, ctx.recolorMap, ctx.useThemeScheme),
    }));
  }
}

/**
 * Serialize a resolved fill or stroke into a canonical signature string for `G10` styleFingerprint.
 */
function serializeFillSig(fill) {
  if (!fill) return 'none';
  if (fill.kind === 'solid' && fill.color) {
    if (fill.color.a === 0) return 'none';
    return `solid:${fill.color.hex6}:${Math.round(fill.color.a * 100) / 100}`;
  }
  if ((fill.kind === 'linear' || fill.kind === 'radial') && Array.isArray(fill.stops)) {
    const stops = fill.stops
      .map((s) => `${Math.round((s.pos ?? 0) * 100)}:${s.color.hex6}:${Math.round(s.color.a * 100) / 100}`)
      .join(',');
    return `${fill.kind}:${Math.round(fill.angleDeg || 0)}:${stops}`;
  }
  return String(fill.kind || 'none');
}

function serializeStrokeSig(stroke) {
  if (!stroke || !stroke.widthPx || !stroke.color || stroke.color.a === 0) return 'none';
  return `${stroke.dash || 'solid'}:${stroke.color.hex6}:${Math.round(stroke.color.a * 100) / 100}:${Math.round(stroke.widthPx * 100) / 100}`;
}

/**
 * Compute deterministic SHA-256 geometry fingerprint for slot/ID hierarchical lock.
 */
export function computeGeometryFingerprint(nodes) {
  const q = (n) => Math.round(n * 2) / 2;
  const sig = nodes
    .map((n) => `${n.id}|${n.slot || ''}|${n.kind}|${q(n.box.xPx)},${q(n.box.yPx)},${q(n.box.wPx)},${q(n.box.hPx)},${q(n.box.rotationDeg)}`)
    .sort()
    .join('\n');
  return sha256Hex(sig);
}

/**
 * Compute hierarchical elastic geometry lock snapshot for a single slide:
 *   - `rigidNodes`: static filled/stroked shapes, images, tables, charts, connectors, svgPath (<= 0.5px tolerance)
 *   - `elasticTextNodes`: static unfilled & unstroked textboxes (<= 32px X / <= 20px Y breathing)
 *   - `repeatContainers`: `repeat` container outer envelope (`<= 0.5px` lock) + `itemTemplate` `styleFingerprint`
 *     (`fill`, `stroke`, `radiusPx`, sub-slot base `fontSizePt`/`align`, and per-instance audit records)
 *
 * @param {any[]} nodes
 * @param {any[]} [repeatContainerSpecs]
 */
export function computeGeometryLockSnapshot(nodes, repeatContainerSpecs = []) {
  /** @type {Record<string, { id: string, slot: string | null, kind: string, xPx: number, yPx: number, wPx: number, hPx: number, rotationDeg: number }>} */
  const rigidNodes = {};
  /** @type {Record<string, { id: string, slot: string | null, kind: string, xPx: number, yPx: number, wPx: number, hPx: number, rotationDeg: number }>} */
  const elasticTextNodes = {};
  /** @type {Map<string, any[]>} */
  const repeatNodesByGroup = new Map();

  for (const n of nodes) {
    if (n.repeatMeta) {
      const gid = n.repeatMeta.groupId;
      if (!repeatNodesByGroup.has(gid)) repeatNodesByGroup.set(gid, []);
      repeatNodesByGroup.get(gid).push(n);
      continue;
    }

    const key = n.slot || n.id;
    const firstLine = n.text?.lines?.[0];
    const firstRun = firstLine?.runs?.[0];
    const baseFontSizePt = typeof firstRun?.fontSizePt === 'number'
      ? Math.round(firstRun.fontSizePt * 100) / 100
      : null;
    const align = firstLine?.align || null;
    const entry = {
      id: n.id,
      slot: n.slot || null,
      kind: n.kind,
      xPx: Math.round(n.box.xPx * 100) / 100,
      yPx: Math.round(n.box.yPx * 100) / 100,
      wPx: Math.round(n.box.wPx * 100) / 100,
      hPx: Math.round(n.box.hPx * 100) / 100,
      rotationDeg: Math.round((n.box.rotationDeg || 0) * 100) / 100,
      ...(baseFontSizePt !== null ? { baseFontSizePt } : {}),
      ...(align !== null ? { align } : {}),
    };

    const hasFill = Boolean(n.fill && !(n.fill.kind === 'solid' && n.fill.color?.a === 0));
    const hasStroke = Boolean(n.stroke && n.stroke.widthPx > 0);
    const isElasticText = n.kind === 'textbox' || (n.kind === 'shape' && !hasFill && !hasStroke && Boolean(n.text));

    if (isElasticText) {
      elasticTextNodes[key] = entry;
    } else {
      rigidNodes[key] = entry;
    }
  }

  /** @type {Record<string, any>} */
  const repeatContainers = {};
  for (const spec of repeatContainerSpecs) {
    const key = spec.slot || spec.id;
    const groupNodes = repeatNodesByGroup.get(spec.id) || [];
    /** @type {Map<number, { itemIndex: number, variantIndex: number, subSlots: Record<string, any> }>} */
    const instMap = new Map();

    for (const n of groupNodes) {
      const { itemIndex, subSlot, variantIndex } = n.repeatMeta;
      if (!instMap.has(itemIndex)) {
        instMap.set(itemIndex, { itemIndex, variantIndex, subSlots: {} });
      }
      const firstLine = n.text?.lines?.[0];
      const firstRun = firstLine?.runs?.[0];
      const fontSizePt = typeof firstRun?.fontSizePt === 'number' ? Math.round(firstRun.fontSizePt * 100) / 100 : null;
      const align = firstLine?.align || null;

      instMap.get(itemIndex).subSlots[subSlot] = {
        kind: n.kind,
        preset: n.preset || null,
        radiusPx: Math.round((n.radiusPx || 0) * 100) / 100,
        fillSig: serializeFillSig(n.fill),
        strokeSig: serializeStrokeSig(n.stroke),
        fontSizePt,
        align,
      };
    }

    const instances = Array.from(instMap.values()).sort((a, b) => a.itemIndex - b.itemIndex);
    /** @type {Record<string, any>} */
    const subSlotsFp = {};

    if (instances.length > 0) {
      const subSlotKeys = Object.keys(instances[0].subSlots).sort();
      const vCount = spec.variantCount > 0 ? spec.variantCount : 1;
      for (const sk of subSlotKeys) {
        const base = instances[0].subSlots[sk];
        /** @type {Record<number, string>} */
        const variantFillByIdx = {};
        /** @type {Record<number, string>} */
        const variantStrokeByIdx = {};
        for (const inst of instances) {
          const s = inst.subSlots[sk];
          if (!s) continue;
          const vi = inst.itemIndex % vCount;
          if (variantFillByIdx[vi] === undefined) variantFillByIdx[vi] = s.fillSig;
          if (variantStrokeByIdx[vi] === undefined) variantStrokeByIdx[vi] = s.strokeSig;
        }
        const allowedFillSigs = Array.from({ length: vCount }, (_, idx) => variantFillByIdx[idx] ?? base.fillSig);
        const allowedStrokeSigs = Array.from({ length: vCount }, (_, idx) => variantStrokeByIdx[idx] ?? base.strokeSig);
        subSlotsFp[sk] = {
          kind: base.kind,
          preset: base.preset,
          radiusPx: base.radiusPx,
          fillSig: base.fillSig,
          allowedFillSigs,
          strokeSig: base.strokeSig,
          allowedStrokeSigs,
          baseFontSizePt: base.fontSizePt,
          align: base.align,
        };
      }
    }

    const fpHash = sha256Hex(JSON.stringify(subSlotsFp));
    repeatContainers[key] = {
      id: spec.id,
      slot: spec.slot,
      layout: spec.layout,
      columns: spec.columns,
      gap: spec.gap,
      colGap: spec.colGap,
      rowGap: spec.rowGap,
      ...(typeof spec.staggerY === 'number' ? { staggerY: spec.staggerY } : {}),
      ...(spec.staggerMode ? { staggerMode: spec.staggerMode } : {}),
      ...(typeof spec.staggerHeightDelta === 'number' ? { staggerHeightDelta: spec.staggerHeightDelta } : {}),
      isTimeline: Boolean(spec.isTimeline),
      baseItemCount: spec.baseItemCount,
      itemCount: spec.itemCount,
      variantCount: spec.variantCount,
      solvedLayout: spec.solvedLayout,
      envelope: spec.envelope,
      styleFingerprint: {
        subSlots: subSlotsFp,
        hash: fpHash,
      },
      instances,
    };
  }

  return Object.freeze({ rigidNodes, elasticTextNodes, repeatContainers });
}

/**
 * Compute pixel-accurate `slot_budgets.json` for a compiled `ResolvedDeck`
 * using inscribed-width factors and compact default padding synchronized with `resolveText`.
 *
 * @param {any} resolvedDeck
 * @param {FontRegistry} [fontRegistry]
 */
export function computeDeckSlotBudgets(resolvedDeck, fontRegistry = new FontRegistry(), pagesPlan = null) {
  const pageBySlideIdx = new Map();
  if (pagesPlan && Array.isArray(pagesPlan.pages)) {
    for (const p of pagesPlan.pages) {
      if (p && typeof p.slideIndex === 'number') pageBySlideIdx.set(p.slideIndex, p);
    }
  }

  const slides = resolvedDeck.slides.map((slide) => {
    const pagePlan = pageBySlideIdx.get(slide.slideIndex);
    const targetEntityCount = Math.max(
      Array.isArray(pagePlan?.hardEntities) ? pagePlan.hardEntities.length : 0,
      typeof pagePlan?.topology?.nodeCount === 'number' ? pagePlan.topology.nodeCount : 0,
    );

    const repeatRehearsalByGroupId = new Map();
    const repeatContainers = slide.geometryLockSnapshot?.repeatContainers || {};
    for (const rep of Object.values(repeatContainers)) {
      const baseCount = rep.itemCount || rep.baseItemCount || 0;
      const rehearsedCount = targetEntityCount > baseCount ? targetEntityCount : baseCount;
      let widthScale = 1;
      let heightScale = 1;
      let rehearsedLayout = rep.solvedLayout;
      if (rehearsedCount > baseCount && rep.envelope && rep.solvedLayout?.cellW > 0 && rep.solvedLayout?.cellH > 0) {
        const solved = solveRepeatLayout({
          rect: {
            x: rep.envelope.xPx,
            y: rep.envelope.yPx,
            w: rep.envelope.wPx,
            h: rep.envelope.hPx,
          },
          layout: rep.layout || 'grid',
          columns: rep.columns ?? rep.solvedLayout.numCols,
          gap: rep.gap ?? rep.solvedLayout.colGap,
          colGap: rep.colGap ?? rep.solvedLayout.colGap,
          rowGap: rep.rowGap ?? rep.solvedLayout.rowGap,
          staggerY: rep.staggerY,
          staggerMode: rep.staggerMode,
          staggerHeightDelta: rep.staggerHeightDelta,
          baseCount,
          count: rehearsedCount,
          isTimeline: Boolean(rep.isTimeline),
        });
        widthScale = solved.cellW / rep.solvedLayout.cellW;
        heightScale = solved.cellH / rep.solvedLayout.cellH;
        rehearsedLayout = {
          numCols: solved.numCols,
          numRows: solved.numRows,
          colGap: solved.colGap,
          rowGap: solved.rowGap,
          cellW: solved.cellW,
          cellH: solved.cellH,
          foldedToTwoRows: solved.foldedToTwoRows,
        };
      }
      repeatRehearsalByGroupId.set(rep.id, {
        rep,
        templateItemCount: baseCount,
        targetItemCount: rehearsedCount,
        rehearsedExpanded: rehearsedCount > baseCount,
        widthScale,
        heightScale,
        rehearsedLayout,
      });
    }

    const slots = [];
    const emittedRepeatSubSlots = new Set();
    const budgetNodes = [...slide.nodes, ...(Array.isArray(slide.repeatPreviewNodes) ? slide.repeatPreviewNodes : [])];
    for (const node of budgetNodes) {
      if (node.kind === 'table' && node.slot && Array.isArray(node.colWidthsPx) && node.colWidthsPx.length > 0) {
        const rowCount = Math.max(1, node.rowHeightsPx?.length || 1);
        const bodyRowCount = Math.max(1, rowCount - 1);
        const headerH = node.rowHeightsPx?.[0] || 36;
        const bodyAvailH = Math.max(24, (node.box?.hPx || 240) - headerH);
        const estBodyRowH = bodyAvailH / bodyRowCount;
        const colBudgets = node.colWidthsPx.map((cw, cIdx) => {
          const sampleCell = (node.cells || []).find((c) => c.row > 0 && c.col === cIdx)
            || (node.cells || []).find((c) => c.col === cIdx);
          const sp = sampleCell?.text?.sourceParagraphs?.[0] || sampleCell?.text?.paragraphs?.[0];
          const sr = sampleCell?.text?.lines?.[0]?.runs?.[0] || sp?.runs?.[0];
          const pad = sampleCell?.text?.padPx || { top: 4, right: 8, bottom: 4, left: 8 };
          const contentW = Math.max(12, Math.round((cw - (pad.left ?? 8) - (pad.right ?? 8)) * 10) / 10);
          const contentH = Math.max(14, Math.round((estBodyRowH - (pad.top ?? 4) - (pad.bottom ?? 4)) * 10) / 10);
          const fs = sr?.fontSizePt || 12;
          const lh = typeof sp?.lineHeight === 'number' && sp.lineHeight > 0 ? sp.lineHeight : 1.25;
          const isBold = Boolean(sr?.bold || (typeof sr?.fontWeight === 'number' && sr.fontWeight >= 600));
          const ff = sr?.fontFamilyEA || sr?.fontFamily || 'PingFang SC';
          const cjkW = Math.max(8, fontRegistry.measureRun('中', { fontFamily: ff, fontFamilyEA: ff, fontSizePt: fs, bold: isBold }).widthPx || fs * (96 / 72));
          const maxLinesPerCell = Math.max(1, Math.floor(contentH / Math.max(10, fs * (96 / 72) * lh)));
          const maxCharsPerLine = Math.max(1, Math.floor(contentW / cjkW));
          return {
            col: cIdx,
            contentW,
            contentH,
            fontSizePt: fs,
            lineHeight: lh,
            bold: isBold,
            fontFamily: sr?.fontFamily || 'Inter',
            fontFamilyEA: ff,
            maxLinesPerCell,
            maxCharsPerCell: maxCharsPerLine * maxLinesPerCell,
          };
        });
        slots.push({
          slot: node.slot,
          nodeId: node.id,
          kind: 'table',
          boxPx: { x: node.box.xPx, y: node.box.yPx, w: node.box.wPx, h: node.box.hPx },
          rowCount,
          colCount: node.colWidthsPx.length,
          colBudgets,
        });
        continue;
      }
      if (!node.slot && !node.text) continue;
      if (node.kind !== 'textbox' && node.kind !== 'shape') continue;

      let effectiveBox = node.box;
      let slotName = node.slot || `node:${node.id}`;
      let repeatBudgetMeta = null;

      if (node.repeatMeta) {
        const { groupId, groupSlot, itemIndex, subSlot } = node.repeatMeta;
        if (itemIndex !== 0) continue;
        const dedupeKey = `${groupId}::${subSlot}`;
        if (emittedRepeatSubSlots.has(dedupeKey)) continue;
        emittedRepeatSubSlots.add(dedupeKey);

        const reh = repeatRehearsalByGroupId.get(groupId);
        slotName = groupSlot ? `${groupSlot}.${subSlot}` : `repeat:${groupId}.${subSlot}`;
        if (reh) {
          const scaledW = Math.round(node.box.wPx * reh.widthScale * 100) / 100;
          const scaledH = Math.round(node.box.hPx * reh.heightScale * 100) / 100;
          effectiveBox = { ...node.box, wPx: scaledW, hPx: scaledH };
          repeatBudgetMeta = {
            repeatGroup: groupSlot || groupId,
            subSlot,
            templateItemCount: reh.templateItemCount,
            targetItemCount: reh.targetItemCount,
            rehearsedExpanded: reh.rehearsedExpanded,
            rehearsedLayout: reh.rehearsedLayout,
          };
        }
      }

      const inscribed = node.inscribed || getInscribedShapeFactors({ ...node, box: effectiveBox });
      const actualPad = node.text?.padPx || getDefaultTextPaddingPx(effectiveBox, inscribed, node.kind === 'textbox');
      const padX = (actualPad.left ?? 0) + (actualPad.right ?? 0);
      const padY = (actualPad.top ?? 0) + (actualPad.bottom ?? 0);
      const inscribedWidthPx = Math.max(8, Math.round((effectiveBox.wPx - padX) * inscribed.wFactor * 10) / 10);
      const inscribedHeightPx = Math.max(8, Math.round((effectiveBox.hPx - padY) * inscribed.hFactor * 10) / 10);

      const firstPara = node.text?.sourceParagraphs?.[0] || node.text?.paragraphs?.[0];
      const firstRun = node.text?.lines?.[0]?.runs?.[0] || firstPara?.runs?.[0];
      const fontSizePt = firstRun?.fontSizePt || 14;
      const lineHeight = typeof firstPara?.lineHeight === 'number' && firstPara.lineHeight > 0 ? firstPara.lineHeight : 1.25;
      const baseBold = Boolean(firstRun?.bold || (typeof firstRun?.fontWeight === 'number' && firstRun.fontWeight >= 600));
      const fontFamily = firstRun?.fontFamily || 'Inter';
      const fontFamilyEA = firstRun?.fontFamilyEA || firstRun?.fontFamily || 'PingFang SC';
      const lineHeightPx = Math.max(10, fontSizePt * (96 / 72) * lineHeight);
      const maxLines = Math.max(1, Math.floor(inscribedHeightPx / lineHeightPx));

      const cjkWidthPx = Math.max(
        8,
        fontRegistry.measureRun('中', { fontFamily: fontFamilyEA, fontFamilyEA, fontSizePt, bold: baseBold }).widthPx || fontSizePt * (96 / 72),
      );
      const latinAvgWidthPx = Math.max(
        4,
        fontRegistry.measureRun('a', { fontFamily, fontSizePt, bold: baseBold }).widthPx || fontSizePt * (96 / 72) * 0.55,
      );

      const maxCharsPerLine = Math.max(1, Math.floor(inscribedWidthPx / cjkWidthPx));
      const maxCjkChars = maxCharsPerLine * maxLines;
      const maxLatinChars = Math.max(1, Math.floor(inscribedWidthPx / latinAvgWidthPx)) * maxLines;
      const maxLatinWords = Math.max(1, Math.floor(maxLatinChars / 5.5));

      const baseAlign = firstPara?.align || node.text?.lines?.[0]?.align || 'left';
      const baseVAlign = node.text?.vAlign || (node.kind === 'shape' ? 'middle' : 'top');
      const baseColor = firstRun?.color?.hex6 || null;

      slots.push({
        slot: slotName,
        nodeId: node.id,
        kind: node.kind,
        shapeClass: inscribed.shapeClass,
        inscribedFactor: { w: inscribed.wFactor, h: inscribed.hFactor },
        boxPx: { x: effectiveBox.xPx, y: effectiveBox.yPx, w: effectiveBox.wPx, h: effectiveBox.hPx },
        contentW: inscribedWidthPx,
        inscribedWidthPx,
        inscribedHeightPx,
        fontSizePt,
        lineHeight,
        fontFamily,
        fontFamilyEA,
        align: baseAlign,
        vAlign: baseVAlign,
        bold: baseBold,
        ...(baseColor ? { color: baseColor } : {}),
        maxLines,
        maxCharsPerLine,
        maxCjkChars,
        maxLatinWords,
        ...(repeatBudgetMeta || {}),
      });
    }
    return { slideIndex: slide.slideIndex, slots };
  });

  return {
    schemaVersion: '2.0',
    generatedAt: new Date().toISOString(),
    slides,
  };
}

/**
 * Compile a Deck Contract + array of paginated Slide IRs into an immutable `ResolvedDeck` SceneGraph.
 *
 * @param {{
 *   contract: any,
 *   slides: any[],
 *   fontRegistry?: FontRegistry,
 *   mediaAssets?: Map<string, { width: number, height: number, contentType: string, hash: string, bytes: Uint8Array }>,
 * }} input
 */
export function resolveDeckToSceneGraph({ contract, slides, fontRegistry = new FontRegistry(), mediaAssets = new Map() }) {
  const widthPx = contract?.canvas?.widthPx ?? 1280;
  const heightPx = contract?.canvas?.heightPx ?? 720;

  const themeMap = {
    ...DEFAULT_THEME_COLORS,
    ...(contract?.palette || {}),
    ...(contract?.masterTemplate?.themeColorRemap || {}),
  };

  /** @type {Record<string, any>} */
  const resolvedTheme = {};
  for (const [k, v] of Object.entries(themeMap)) {
    resolvedTheme[k] = resolveColorToRGBA(v, themeMap);
  }

  const canvasRect = { x: 0, y: 0, w: widthPx, h: heightPx };

  const resolvedSlides = slides.map((slide) => {
    const outNodes = [];
    const zCounter = { value: 0 };
    const deferredAnchors = [];
    const deferredConnectors = [];
    const useThemeScheme = (contract?.colorLock ?? 'srgb') === 'theme';
    const ctx = {
      contract,
      themeMap,
      useThemeScheme,
      fontRegistry,
      mediaAssets,
      slotBindings: slide.slotBindings || null,
      recolorMap: slide.recolor || null,
      slideInlineStyles: slide.inlineStyles || null,
      nodeBoxById: new Map(),
      repeatContainers: [],
      _resolvingDeferredAnchor: false,
      _resolvingDeferredConnector: false,
      _overrideZIndex: undefined,
    };

    const rawEffectiveNodes = Array.isArray(slide._skeletonNodes)
      ? [...slide._skeletonNodes, ...(Array.isArray(slide.nodes) ? slide.nodes : [])]
      : (slide.nodes || []);
    const effectiveNodes = expandMacroNodes(rawEffectiveNodes, ctx.slotBindings);

    for (const rootNode of effectiveNodes) {
      solveNode(rootNode, canvasRect, ctx, outNodes, zCounter, deferredAnchors, deferredConnectors);
    }

    // Post-pass 1: Resolve `anchorTo` relative-snapped nodes
    ctx._resolvingDeferredAnchor = true;
    for (const item of deferredAnchors) {
      const targetBox = ctx.nodeBoxById.get(item.node.anchorTo.targetId) || ctx.nodeBoxById.get(`${item.node.anchorTo.targetId}__bg`);
      if (!targetBox) {
        throw new Error(`Node "${item.node.id}" anchorTo references unknown targetId "${item.node.anchorTo.targetId}"`);
      }
      const wPx = item.node.rect?.w ?? item.node.width ?? 80;
      const hPx = item.node.rect?.h ?? item.node.height ?? 28;
      const pos = computeAnchoredPosition(targetBox, wPx, hPx, item.node.anchorTo);
      const snappedNode = { ...item.node, rect: { x: pos.x, y: pos.y, w: wPx, h: hPx } };
      ctx._overrideZIndex = item.zIndex;
      solveNode(snappedNode, canvasRect, ctx, outNodes, zCounter, [], deferredConnectors);
      ctx._overrideZIndex = undefined;
    }
    ctx._resolvingDeferredAnchor = false;

    // Post-pass 2: Resolve `{ nodeId, port }` connectors
    ctx._resolvingDeferredConnector = true;
    for (const item of deferredConnectors) {
      ctx._overrideZIndex = item.zIndex;
      solveNode(item.node, item.parentRect, ctx, outNodes, zCounter, [], []);
      ctx._overrideZIndex = undefined;
    }
    ctx._resolvingDeferredConnector = false;

    outNodes.sort((a, b) => a.zIndex - b.zIndex);

    const bgSpec = applyRecolorToFillSpec(slide.background ?? slide._skeletonBackground, ctx.recolorMap);
    const bgFill = bgSpec
      ? resolveFillSpec(bgSpec, themeMap)
      : resolveFillSpec(themeMap.bg || '#FFFFFF', themeMap);
    if (bgFill && bgFill.kind === 'none' && !bgFill.fallbackColor) {
      bgFill.fallbackColor = resolveColorToRGBA(themeMap.bg || '#FFFFFF', themeMap);
    }

    // R3 (ADR-018 + ADR-032): Auto-inject declarative `contract.chrome.footer` AFTER slide layout
    // so contrast auto-adapts to the actual composite surface directly under the footer zone
    // (dark slides flip light; white-card-on-dark-bg slides like P05/P10 stay dark slate!).
    const footerSpec = contract?.chrome?.footer;
    const rawPageType = String(slide.pageType || 'content').trim().toLowerCase();
    const skipChromeTypes = new Set(
      Array.isArray(footerSpec?.skipPageTypes)
        ? footerSpec.skipPageTypes.map((t) => String(t).toLowerCase())
        : ['cover', 'section', 'ending'],
    );
    const hasExistingFooter = effectiveNodes.some(
      (n) => n?.role === 'footer' || n?.id === '__chrome_footer__',
    );
    if (footerSpec && typeof footerSpec === 'object' && footerSpec.enabled !== false && !slide.suppressChrome && !skipChromeTypes.has(rawPageType) && !hasExistingFooter) {
      const fHeight = typeof footerSpec.heightPx === 'number' ? footerSpec.heightPx : 26;
      const fLeft = typeof footerSpec.leftPx === 'number' ? footerSpec.leftPx : (contract?.safeArea?.left ?? 48);
      const fRight = typeof footerSpec.rightPx === 'number' ? footerSpec.rightPx : (contract?.safeArea?.right ?? 48);
      const fBottom = typeof footerSpec.bottomPx === 'number' ? footerSpec.bottomPx : 8;
      const fY = Math.max(0, heightPx - fBottom - fHeight);
      const fSize = typeof footerSpec.fontSize === 'number' ? footerSpec.fontSize : 9.5;
      const fText = String(footerSpec.text ?? '').trim();

      // ADR-032 / ADR-041: Single-source multi-point surface sampling + true WCAG dual-ladder chrome color
      const canvasBoxRef = { xPx: 0, yPx: 0, wPx: widthPx, hPx: heightPx };
      const sampleSurfaceAtPoint = (ptX, ptY) => {
        let surf = sampleFillAtPoint(bgFill, canvasBoxRef, ptX, ptY) || bgFill?.fallbackColor || { r: 255, g: 255, b: 255, a: 1, hex6: '#FFFFFF' };
        let overBackdropImage = false;
        for (const n of outNodes) {
          const b = n.box?.aabbPx;
          if (!b) continue;
          if (ptX < b.minX || ptX > b.maxX || ptY < b.minY || ptY > b.maxY) continue;
          if (n.kind === 'image' && (n.isBackdrop || n.allowFullBleed)) {
            overBackdropImage = true;
            continue;
          }
          if ((n.kind !== 'shape' && n.kind !== 'svgPath') || !n.fill || n.fill.kind === 'none') continue;
          const c = sampleFillAtPoint(n.fill, n.box, ptX, ptY);
          if (!c || (c.a ?? 1) < 0.4) continue;
          surf = compositeRgbaOver(c, surf);
          if ((c.a ?? 1) >= 0.78) overBackdropImage = false;
        }
        return { surf, overBackdropImage };
      };
      const sampleRectSurfaces = (r) => {
        // ADR-071: Include leftmost text-anchor band so dark left panels (e.g. split covers/recaps) are never missed
        const xs = [...new Set([
          r.x + Math.min(12, r.w * 0.05),
          r.x + Math.min(180, r.w * 0.25),
          r.x + r.w * 0.5,
          r.x + r.w * 0.9,
        ])];
        const ys = [r.y + Math.min(2, r.h * 0.2), r.y + r.h - Math.min(2, r.h * 0.2)];
        const surfaces = [];
        let overBackdropImage = false;
        for (const px of xs) {
          for (const py of ys) {
            const res = sampleSurfaceAtPoint(px, py);
            surfaces.push(res.surf);
            if (res.overBackdropImage) overBackdropImage = true;
          }
        }
        return { surfaces, overBackdropImage };
      };
      const adaptChromeColor = (configuredColor, surfaces, overBackdropImage) => {
        const isAutoReq = !configuredColor || String(configuredColor).trim().toLowerCase() === 'auto';
        if (isAutoReq) {
          // ADR-046: Always seed with real WCAG-contrasted fallback (fixes dark bg + JPEG / --replica) while preserving `autoColor` for PNG luma override
          return { color: pickRestrainedContrastColor(surfaces, { minRatio: 3.5 }), autoColor: Boolean(overBackdropImage) };
        }
        const rgba = resolveColorToRGBA(configuredColor, themeMap);
        const worst = surfaces.reduce((m, s) => Math.min(m, wcagContrastRatio(rgba, s)), Infinity);
        if (worst >= 3.0) return { color: configuredColor, autoColor: false };
        return { color: pickRestrainedContrastColor(surfaces, { minRatio: 3.5 }), autoColor: false };
      };

      const baseColor = footerSpec.color ?? 'auto';
      const footerNodes = [];
      const textRect = { x: fLeft, y: fY, w: Math.max(120, widthPx - fLeft - fRight - 72), h: fHeight };
      const pageRect = { x: widthPx - fRight - 64, y: fY, w: 64, h: fHeight };
      const textSample = sampleRectSurfaces(textRect);
      const pageSample = sampleRectSurfaces(pageRect);
      const jointSurfaces = [
        ...(fText ? textSample.surfaces : []),
        ...(footerSpec.showPageNumber !== false && slide.slideIndex != null ? pageSample.surfaces : []),
      ];
      const jointOverImage = (fText && textSample.overBackdropImage) || (footerSpec.showPageNumber !== false && pageSample.overBackdropImage);
      const unifiedFooter = adaptChromeColor(baseColor, jointSurfaces.length > 0 ? jointSurfaces : textSample.surfaces, jointOverImage);

      const lineRect = { x: fLeft, y: Math.max(0, fY - 3), w: Math.max(40, widthPx - fLeft - fRight), h: 1 };
      const hasChromeContent = Boolean(fText || (footerSpec.showPageNumber !== false && slide.slideIndex != null));
      if (hasChromeContent && footerSpec.borderTopColor && footerSpec.borderTopColor !== 'none') {
        const lineSample = sampleRectSurfaces({ x: fLeft, y: fY, w: Math.max(40, widthPx - fLeft - fRight), h: fHeight });
        const avgLineL = lineSample.surfaces.reduce((acc, s) => acc + relativeLuminance(s), 0) / Math.max(1, lineSample.surfaces.length);
        const isAutoBorder = String(footerSpec.borderTopColor).trim().toLowerCase() === 'auto';
        const lineFill = avgLineL < 0.22
          ? { type: 'solid', color: '#FFFFFF', alpha: 0.25 }
          : (isAutoBorder ? '#E2E8F0' : footerSpec.borderTopColor);
        footerNodes.push({
          id: '__chrome_footer_line__',
          type: 'shape',
          role: 'chrome',
          preset: 'rect',
          rect: lineRect,
          fill: lineFill,
        });
      }
      if (fText) {
        footerNodes.push({
          id: '__chrome_footer__',
          type: 'textbox',
          role: 'footer',
          rect: textRect,
          vAlign: 'middle',
          paragraphs: [{ align: footerSpec.align || 'left', runs: [{ text: fText, fontSize: fSize, color: unifiedFooter.color, ...(unifiedFooter.autoColor ? { autoColor: true } : {}) }] }],
        });
      }
      if (footerSpec.showPageNumber !== false && slide.slideIndex != null) {
        const effPage = footerSpec.pageNumberColor && String(footerSpec.pageNumberColor).trim().toLowerCase() !== 'auto'
          ? adaptChromeColor(footerSpec.pageNumberColor, pageSample.surfaces, pageSample.overBackdropImage)
          : unifiedFooter;
        const useStaticZeroPad = Boolean(contract?.mountedSkin?.zeroPaddedPageNum || footerSpec.zeroPaddedStatic);
        const pageLabel = slide.isAppendix ? `A${slide.slideIndex}` : String(slide.slideIndex).padStart(2, '0');
        footerNodes.push({
          id: '__chrome_page_num__',
          type: 'textbox',
          role: 'pageNum',
          rect: pageRect,
          vAlign: 'middle',
          paragraphs: [{ align: 'right', runs: [{ text: pageLabel, ...(!slide.isAppendix && !useStaticZeroPad ? { fieldType: 'slidenum' } : {}), fontSize: fSize, bold: Boolean(footerSpec.boldPageNumber), color: effPage.color, ...(effPage.autoColor ? { autoColor: true } : {}) }] }],
        });
      }
      for (const fn of footerNodes) {
        solveNode(fn, canvasRect, ctx, outNodes, zCounter, [], []);
      }
      outNodes.sort((a, b) => a.zIndex - b.zIndex);
    }

    const verNum = Number.parseFloat(String(slide.schemaVersion ?? contract?.schemaVersion ?? '2.0'));
    const shouldAutoFix = contract?.autoFix === true || slide.autoFix === true || (Number.isFinite(verNum) && verNum >= 2.1);
    let finalNodes = outNodes;
    let autoFixReport = null;
    if (shouldAutoFix && contract?.autoFix !== false && slide.autoFix !== false) {
      const slideBgColor = bgFill?.kind === 'solid'
        ? bgFill.color
        : bgFill?.stops?.[0]?.color || bgFill?.fallbackColor || { r: 255, g: 255, b: 255, a: 1, hex6: '#FFFFFF' };
      const fixed = applyCompilerAutoFixPasses(outNodes, {
        slideBgColor,
        slideBgFill: bgFill,
        canvasBox: { xPx: 0, yPx: 0, wPx: widthPx, hPx: heightPx },
        canvasArea: widthPx * heightPx,
        fontRegistry,
      });
      finalNodes = fixed.nodes;
      autoFixReport = fixed.report;
    }

    // Build surgeryOps for clone / graft modes
    const surgeryOps = [];
    if (slide.mode === 'graft') {
      surgeryOps.push({ op: 'clearBodyKeepShell' });
    }
    if (contract?.masterTemplate?.themeColorRemap) {
      for (const [fromScheme, toHex] of Object.entries(contract.masterTemplate.themeColorRemap)) {
        surgeryOps.push({
          op: 'remapThemeColor',
          fromScheme,
          toColor: resolveColorToRGBA(toHex, themeMap),
        });
      }
    }
    for (const tp of slide.textPatches || []) {
      const dummyBox = makeResolvedBox(0, 0, widthPx * 0.8, 200, 0);
      surgeryOps.push({
        op: 'patchText',
        targetId: tp.targetId,
        text: resolveText(tp.paragraphs, dummyBox, 0, 'top', ctx, null, true),
        autoFit: tp.autoFit || 'none',
      });
    }
    for (const ip of slide.imagePatches || []) {
      const asset = mediaAssets.get(ip.src);
      surgeryOps.push({
        op: 'patchImage',
        targetId: ip.targetId,
        mediaHash: asset?.hash || sha256Hex(ip.src),
        preserveMask: ip.preserveMask !== false,
      });
    }

    const repeatPreviewNodes = ctx.repeatContainers.flatMap((r) => ((r.itemCount || 0) === 0 && Array.isArray(r.previewNodes) ? r.previewNodes : []));

    return Object.freeze({
      slideIndex: slide.slideIndex,
      ...(slide.pageId ? { pageId: slide.pageId } : {}),
      pageType: rawPageType,
      ...(Number.isInteger(slide.sourceSlideLayoutIndex) ? { sourceSlideLayoutIndex: slide.sourceSlideLayoutIndex } : {}),
      isSourceExtracted: Boolean(
        slide._provenance === 'pptx_native'
        || slide._provenance === 'pdf_vector'
        || slide._provenance === 'pdf_raster_ocr'
        || slide._provenance === 'bitmap_ocr'
        || slide.extractedFromPptx === true,
      ),
      phase: slide.phase || 'phase2',
      mode: slide.mode || 'compose',
      sourceSlideIndex: slide.sourceSlideIndex,
      graftTransform: slide.graftTransform || null,
      safeArea: contract?.safeArea || null,
      themeAccentColor: resolvedTheme.accent1 || null,
      ...(slide.inlineStyles ? { inlineStyles: slide.inlineStyles } : {}),
      background: bgFill,
      nodes: Object.freeze(finalNodes),
      ...(repeatPreviewNodes.length > 0 ? { repeatPreviewNodes: Object.freeze(repeatPreviewNodes) } : {}),
      surgeryOps: Object.freeze(surgeryOps),
      geometryFingerprint: computeGeometryFingerprint(finalNodes),
      geometryLockSnapshot: computeGeometryLockSnapshot(finalNodes, ctx.repeatContainers),
      ...(autoFixReport ? { autoFixReport } : {}),
      speakerNotes: String(slide.speakerNotes || ''),
    });
  });

  return Object.freeze({
    schemaVersion: '2.0',
    widthPx,
    heightPx,
    widthEmu: pxToEmu(widthPx),
    heightEmu: pxToEmu(heightPx),
    slides: Object.freeze(resolvedSlides),
    theme: Object.freeze(resolvedTheme),
    ...(contract?.fonts ? { fonts: contract.fonts } : {}),
    fontReport: Object.freeze([]),
  });
}
