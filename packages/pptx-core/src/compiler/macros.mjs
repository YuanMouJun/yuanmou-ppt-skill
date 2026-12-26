// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * v2.2.0 Commercial Vector Macros — 100% Browser-Isomorphic Pure Functions.
 * Expands declarative high-level consulting/agency macro nodes into native Deck IR
 * primitives (`group`, `svgPath`, `shape`, `textbox`, `connector`, `icon`, `image`)
 * BEFORE `solveNode` runs, preserving full `slotBindings` support.
 *
 * Supported macros:
 *   1. `type: "flywheel"`   — 3..6-step annular flywheel with directional arrows & center hub.
 *   2. `type: "concentric"` — 2..4-ring concentric circles (center or bottom aligned) + callout leaders & cards.
 *   3. `type: "quadrant"`   — 2x2 strategic matrix with dual-arrow axes, quadrant labels & anti-overlap bubbles.
 *   4. `type: "pyramid"`    — 3..6-layer uniform-slope rounded pyramid with optional side leader callouts.
 *   5. `type: "funnel"`     — 3..6-stage continuous-slope inverted rounded funnel with metrics & side callouts.
 *   6. `type: "image"` with `frameStyle: "phone" | "browser" | "card"` — native `<p:grpSp>` chrome + editable inner `<p:pic>`.
 *
 * Zero `node:*` imports, zero `Buffer`, zero third-party dependencies.
 */

import { buildRoundedPolygonCommands } from '../geometry.mjs';

const DEFAULT_PALETTE_CYCLE = [
  'theme:accent1',
  'theme:accent2',
  'theme:accent3',
  'theme:accent4',
  'theme:accent5',
  'theme:accent6',
];

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

/**
 * Approximate a circular arc from `startAngle` to `endAngle` (radians, screen coords)
 * using cubic Bézier segments (<= 90 deg per segment) so `parseSvgPathToCommands`
 * converts it cleanly to native OOXML `<a:cubicBezTo>` without requiring SVG `A`.
 *
 * @param {number} cx
 * @param {number} cy
 * @param {number} r
 * @param {number} startAngle
 * @param {number} endAngle
 * @param {boolean} [includeMoveTo]
 * @returns {string}
 */
function buildArcCubicSegments(cx, cy, r, startAngle, endAngle, includeMoveTo = false) {
  const totalDelta = endAngle - startAngle;
  const segCount = Math.max(1, Math.ceil(Math.abs(totalDelta) / (Math.PI / 2)));
  const segDelta = totalDelta / segCount;
  const parts = [];

  if (includeMoveTo) {
    const sx = round2(cx + r * Math.cos(startAngle));
    const sy = round2(cy + r * Math.sin(startAngle));
    parts.push(`M ${sx} ${sy}`);
  }

  for (let i = 0; i < segCount; i++) {
    const a1 = startAngle + i * segDelta;
    const a2 = a1 + segDelta;
    const k = (4 / 3) * Math.tan((a2 - a1) / 4);
    const cos1 = Math.cos(a1);
    const sin1 = Math.sin(a1);
    const cos2 = Math.cos(a2);
    const sin2 = Math.sin(a2);

    const x1 = cx + r * cos1;
    const y1 = cy + r * sin1;
    const x2 = cx + r * cos2;
    const y2 = cy + r * sin2;

    const cp1x = round2(x1 - k * r * sin1);
    const cp1y = round2(y1 + k * r * cos1);
    const cp2x = round2(x2 + k * r * sin2);
    const cp2y = round2(y2 - k * r * cos2);

    parts.push(`C ${cp1x} ${cp1y} ${cp2x} ${cp2y} ${round2(x2)} ${round2(y2)}`);
  }
  return parts.join(' ');
}

/**
 * Build a closed annular sector SVG path in local `[0..w, 0..h]` coordinates.
 */
function buildAnnularSectorPath(cx, cy, rOuter, rInner, aStart, aEnd) {
  const outerArc = buildArcCubicSegments(cx, cy, rOuter, aStart, aEnd, true);
  const innerStartX = round2(cx + rInner * Math.cos(aEnd));
  const innerStartY = round2(cy + rInner * Math.sin(aEnd));
  const innerArc = buildArcCubicSegments(cx, cy, rInner, aEnd, aStart, false);
  return `${outerArc} L ${innerStartX} ${innerStartY} ${innerArc} Z`;
}

/**
 * Build a small directional triangle SVG path centered at `(px, py)` pointing along `tangentAngle`.
 */
function buildArrowTrianglePath(px, py, tangentAngle, size = 10) {
  const tipX = round2(px + Math.cos(tangentAngle) * size * 0.75);
  const tipY = round2(py + Math.sin(tangentAngle) * size * 0.75);
  const backX = px - Math.cos(tangentAngle) * size * 0.55;
  const backY = py - Math.sin(tangentAngle) * size * 0.55;
  const perpX = -Math.sin(tangentAngle) * size * 0.55;
  const perpY = Math.cos(tangentAngle) * size * 0.55;
  return `M ${tipX} ${tipY} L ${round2(backX + perpX)} ${round2(backY + perpY)} L ${round2(backX - perpX)} ${round2(backY - perpY)} Z`;
}

/**
 * 1. Expand `type: "flywheel"` into a native `group` of annular sectors, arrows, center hub, and step labels.
 * @param {any} node
 * @param {any} [binding]
 */
export function expandFlywheelNode(node, binding = undefined) {
  const rect = node.rect || { x: 80, y: 120, w: 600, h: 480 };
  const normalizedBinding = Array.isArray(binding) ? { steps: binding } : binding;
  const merged = normalizedBinding && typeof normalizedBinding === 'object' && !Array.isArray(normalizedBinding)
    ? { ...node, ...normalizedBinding }
    : node;
  const rawSteps = Array.isArray(merged.steps) && merged.steps.length > 0
    ? merged.steps
    : [
        { title: '步骤 1', subtitle: '' },
        { title: '步骤 2', subtitle: '' },
        { title: '步骤 3', subtitle: '' },
      ];
  const steps = rawSteps.slice(0, 6);
  const n = Math.max(3, steps.length);
  const centerLabel = String(merged.centerLabel ?? node.centerLabel ?? '核心飞轮');
  const centerSubtitle = merged.centerSubtitle ? String(merged.centerSubtitle) : '';

  const minSide = Math.min(rect.w, rect.h);
  const cxLocal = rect.w / 2;
  const cyLocal = rect.h / 2;
  const rOuter = Math.max(48, minSide * 0.45);
  const rawRingThickness = Number(merged.ringThickness);
  const rInner = Number.isFinite(rawRingThickness) && rawRingThickness > 0
    ? clamp(rawRingThickness < 1 ? rOuter * (1 - rawRingThickness) : rOuter - rawRingThickness, 24, rOuter - 16)
    : Math.max(24, rOuter * 0.50);
  const rMid = (rOuter + rInner) / 2;
  const rHub = Math.max(20, rInner * 0.78);

  const variantCycle = Array.isArray(merged.variantCycle) && merged.variantCycle.length > 0
    ? merged.variantCycle
    : null;

  const sectorStep = (Math.PI * 2) / n;
  const gapAngle = clamp(0.08, 0.04, sectorStep * 0.14);
  const startOffset = -Math.PI / 2 - sectorStep / 2;

  const children = [];

  for (let i = 0; i < steps.length; i++) {
    const st = steps[i] || {};
    const aStart = startOffset + i * sectorStep + gapAngle / 2;
    const aEnd = startOffset + (i + 1) * sectorStep - gapAngle / 2;
    const aMid = (aStart + aEnd) / 2;
    const cycleEntry = variantCycle ? variantCycle[i % variantCycle.length] : null;
    const cycleColor = typeof cycleEntry === 'string'
      ? cycleEntry
      : (cycleEntry && typeof cycleEntry === 'object' ? (cycleEntry.fill || cycleEntry.accent) : null);
    const fillColor = st.color || cycleColor || DEFAULT_PALETTE_CYCLE[i % DEFAULT_PALETTE_CYCLE.length];
    const stepTitle = String(st.title ?? st.label ?? st.name ?? `步骤 ${i + 1}`);
    const stepSub = st.subtitle ?? st.detail ?? st.desc ?? '';

    // Compute tight bounding box for annular sector using start/end & quadrant extrema
    const sampleAngles = [aStart, aEnd];
    const kMin = Math.ceil(aStart / (Math.PI / 2));
    const kMax = Math.floor(aEnd / (Math.PI / 2));
    for (let k = kMin; k <= kMax; k++) {
      const qa = k * (Math.PI / 2);
      if (qa > aStart && qa < aEnd) sampleAngles.push(qa);
    }
    let sMinX = Infinity;
    let sMinY = Infinity;
    let sMaxX = -Infinity;
    let sMaxY = -Infinity;
    for (const ang of sampleAngles) {
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      for (const rad of [rInner, rOuter]) {
        const px = cxLocal + rad * ca;
        const py = cyLocal + rad * sa;
        if (px < sMinX) sMinX = px;
        if (py < sMinY) sMinY = py;
        if (px > sMaxX) sMaxX = px;
        if (py > sMaxY) sMaxY = py;
      }
    }
    const secX = round2(sMinX);
    const secY = round2(sMinY);
    const secW = round2(Math.max(4, sMaxX - sMinX));
    const secH = round2(Math.max(4, sMaxY - sMinY));
    const sectorD = buildAnnularSectorPath(cxLocal - secX, cyLocal - secY, rOuter, rInner, aStart, aEnd);
    children.push({
      id: `${node.id}__sector_${i}`,
      name: `${node.id}_扇区_${i + 1}`,
      type: 'svgPath',
      rect: { x: round2(rect.x + secX), y: round2(rect.y + secY), w: secW, h: secH },
      viewBox: [0, 0, secW, secH],
      d: sectorD,
      fill: fillColor,
      stroke: { color: '#FFFFFF', width: 1.5 },
    });

    // Directional clockwise arrow between sectors (tight local box)
    const arrowAngle = startOffset + (i + 1) * sectorStep;
    const arrowCx = cxLocal + Math.cos(arrowAngle) * rMid;
    const arrowCy = cyLocal + Math.sin(arrowAngle) * rMid;
    const arrowSize = clamp(minSide * 0.032, 8, 16);
    const arrowBoxW = round2(arrowSize * 2);
    const arrowBoxH = round2(arrowSize * 2);
    const arrowX = round2(arrowCx - arrowSize);
    const arrowY = round2(arrowCy - arrowSize);
    const arrowD = buildArrowTrianglePath(arrowSize, arrowSize, arrowAngle + Math.PI / 2, arrowSize);
    children.push({
      id: `${node.id}__arrow_${i}`,
      name: `${node.id}_箭头_${i + 1}`,
      type: 'svgPath',
      rect: { x: round2(rect.x + arrowX), y: round2(rect.y + arrowY), w: arrowBoxW, h: arrowBoxH },
      viewBox: [0, 0, arrowBoxW, arrowBoxH],
      d: arrowD,
      fill: fillColor,
    });

    // Optional icon + step text inside the sector midpoint
    const labelW = Math.min(clamp(rOuter * 0.68, 72, 160), round2(2 * rMid * Math.sin(Math.PI / n) * 0.9));
    const labelH = stepSub ? 42 : 26;
    const labelCx = rect.x + cxLocal + Math.cos(aMid) * rMid;
    const labelCy = rect.y + cyLocal + Math.sin(aMid) * rMid;

    if (st.icon && typeof st.icon === 'string') {
      const iconSize = clamp(minSide * 0.055, 16, 26);
      children.push({
        id: `${node.id}__icon_${i}`,
        type: 'icon',
        name: st.icon,
        color: '#FFFFFF',
        rect: {
          x: round2(labelCx - iconSize / 2),
          y: round2(labelCy - labelH / 2 - iconSize * 0.55),
          w: round2(iconSize),
          h: round2(iconSize),
        },
      });
    }

    const paras = [
      {
        align: 'center',
        lineHeight: 1.15,
        runs: [{ text: stepTitle, fontSize: 13, bold: true, color: 'auto' }],
      },
    ];
    if (stepSub) {
      paras.push({
        align: 'center',
        lineHeight: 1.15,
        runs: [{ text: String(stepSub), fontSize: 10.5, color: 'auto' }],
      });
    }
    children.push({
      id: `${node.id}__label_${i}`,
      name: `${node.id}_标签_${i + 1}`,
      type: 'textbox',
      rect: {
        x: round2(labelCx - labelW / 2),
        y: round2(labelCy - labelH / 2 + (st.icon ? 8 : 0)),
        w: round2(labelW),
        h: round2(labelH),
      },
      vAlign: 'middle',
      paragraphs: paras,
    });
  }

  // Center hub circle
  const hubParas = [
    {
      align: 'center',
      lineHeight: 1.2,
      runs: [{ text: centerLabel, fontSize: 15, bold: true, color: 'theme:textPrimary' }],
    },
  ];
  if (centerSubtitle) {
    hubParas.push({
      align: 'center',
      lineHeight: 1.15,
      runs: [{ text: centerSubtitle, fontSize: 11, color: 'theme:textSecondary' }],
    });
  }
  children.push({
    id: `${node.id}__hub`,
    name: `${node.id}_核心中枢`,
    type: 'shape',
    preset: 'ellipse',
    rect: {
      x: round2(rect.x + cxLocal - rHub),
      y: round2(rect.y + cyLocal - rHub),
      w: round2(rHub * 2),
      h: round2(rHub * 2),
    },
    fill: node.hubFill || '#FFFFFF',
    stroke: node.hubStroke || { color: 'theme:accent1', width: 2 },
    vAlign: 'middle',
    paragraphs: hubParas,
  });

  return {
    id: node.id,
    name: node.name || `${node.id}_飞轮图`,
    type: 'group',
    rect,
    children,
  };
}

/**
 * 2. Expand `type: "concentric"` into layered concentric circles + right-side callout leader lines & cards.
 * @param {any} node
 * @param {any} [binding]
 */
export function expandConcentricNode(node, binding = undefined) {
  const rect = node.rect || { x: 80, y: 140, w: 960, h: 460 };
  const normalizedBinding = Array.isArray(binding) ? { rings: binding } : binding;
  const merged = normalizedBinding && typeof normalizedBinding === 'object' && !Array.isArray(normalizedBinding)
    ? { ...node, ...normalizedBinding }
    : node;
  const rawRings = Array.isArray(merged.rings) && merged.rings.length > 0
    ? merged.rings
    : [
        { label: '外层圈层', detail: '' },
        { label: '核心圈层', detail: '' },
      ];
  const rings = rawRings.slice(0, 4);
  const count = rings.length;
  const align = merged.align === 'bottom' ? 'bottom' : (merged.align === 'left' ? 'left' : 'center');

  const circleZoneW = rect.w * 0.52;
  const maxDiam = Math.min(circleZoneW - 16, rect.h - 16);
  const outerR = Math.max(40, maxDiam / 2);
  const leftEdgeX = rect.x + 8;
  const outerCx = leftEdgeX + outerR;
  const outerCy = rect.y + rect.h / 2;
  const bottomY = outerCy + outerR;

  const calloutX = rect.x + circleZoneW + 44;
  const calloutW = Math.max(140, rect.x + rect.w - calloutX);
  const calloutGap = 14;
  const cardH = Math.max(48, (rect.h - calloutGap * Math.max(0, count - 1)) / count);

  const children = [];

  for (let i = 0; i < count; i++) {
    const ring = rings[i] || {};
    const ratio = count === 1 ? 1 : 1 - (i * 0.62) / (count - 1);
    const r = Math.max(24, outerR * ratio);
    const cx = align === 'left' ? leftEdgeX + r : outerCx;
    const cy = align === 'bottom' ? bottomY - r : outerCy;
    const color = ring.color || DEFAULT_PALETTE_CYCLE[i % DEFAULT_PALETTE_CYCLE.length];
    const ringTitle = String(ring.label ?? ring.title ?? ring.name ?? `层级 ${i + 1}`);
    const ringDetail = ring.detail ?? ring.subtitle ?? ring.desc ?? '';

    // Circle shape (outermost drawn first)
    children.push({
      id: `${node.id}__ring_${i}`,
      name: `${node.id}_同心圆_${i + 1}`,
      type: 'shape',
      preset: 'ellipse',
      rect: {
        x: round2(cx - r),
        y: round2(cy - r),
        w: round2(r * 2),
        h: round2(r * 2),
      },
      fill: { color, alpha: clamp(0.18 + i * 0.22, 0.18, 0.92) },
      stroke: { color, width: 1.5 },
    });

    // Right-side callout card
    const cardY = rect.y + i * (cardH + calloutGap);
    const cardParas = [
      {
        align: 'left',
        lineHeight: 1.2,
        runs: [{ text: ringTitle, fontSize: 14, bold: true, color }],
      },
    ];
    if (ringDetail) {
      cardParas.push({
        align: 'left',
        lineHeight: 1.2,
        runs: [{ text: String(ringDetail), fontSize: 11.5, color: 'theme:textSecondary' }],
      });
    }
    // ADR-062 (P1-1): Borderless-first macro callout — omit stroke unless explicitly requested via calloutStroke
    children.push({
      id: `${node.id}__callout_${i}`,
      name: `${node.id}_说明卡_${i + 1}`,
      type: 'shape',
      preset: 'roundRect',
      radius: 6,
      rect: {
        x: round2(calloutX),
        y: round2(cardY),
        w: round2(calloutW),
        h: round2(cardH),
      },
      fill: merged.calloutFill || 'theme:surface',
      ...(merged.calloutStroke && merged.calloutStroke !== 'none' ? { stroke: { color: merged.calloutStroke, width: 1.2 } } : {}),
      padding: { top: 8, right: 12, bottom: 8, left: 12 },
      vAlign: 'middle',
      paragraphs: cardParas,
    });

    // Leader line from ring edge to callout card left center
    const anchorY = align === 'bottom'
      ? clamp(cardY + cardH / 2, cy - r * 0.72, cy + r * 0.72)
      : cy - r * (0.65 - (i / Math.max(1, count - 1)) * 0.45);
    const dy = anchorY - cy;
    const dx = Math.sqrt(Math.max(0, r * r - dy * dy));
    const startX = round2(cx + dx * 0.85);
    const startY = round2(anchorY);
    const endX = round2(calloutX);
    const endY = round2(cardY + cardH / 2);

    children.push({
      id: `${node.id}__leader_${i}`,
      name: `${node.id}_引线_${i + 1}`,
      type: 'connector',
      connectorType: 'straightConnector1',
      from: { x: startX, y: startY },
      to: { x: endX, y: endY },
      stroke: { color, width: 1.2, dash: 'dash' },
      tailEnd: 'oval',
    });
  }

  return {
    id: node.id,
    name: node.name || `${node.id}_同心圆图`,
    type: 'group',
    rect,
    children,
  };
}

function rectsOverlap(a, b, pad = 2) {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

/**
 * 3. Expand `type: "quadrant"` into a 2x2 strategic matrix with dual-arrow axes,
 *    quadrant labels, positioned bubbles, and anti-overlap label placement.
 * @param {any} node
 * @param {any} [binding]
 */
export function expandQuadrantNode(node, binding = undefined) {
  const rect = node.rect || { x: 80, y: 120, w: 960, h: 480 };
  const normalizedBinding = Array.isArray(binding) ? { items: binding } : binding;
  const merged = normalizedBinding && typeof normalizedBinding === 'object' && !Array.isArray(normalizedBinding)
    ? { ...node, ...normalizedBinding }
    : node;

  const axisMarginX = 36;
  const axisMarginY = 28;
  const plot = {
    x: rect.x + axisMarginX,
    y: rect.y + axisMarginY,
    w: Math.max(120, rect.w - axisMarginX * 2),
    h: Math.max(100, rect.h - axisMarginY * 2),
  };
  const midX = plot.x + plot.w / 2;
  const midY = plot.y + plot.h / 2;
  const halfW = plot.w / 2;
  const halfH = plot.h / 2;

  const qLabels = Array.isArray(merged.quadrantLabels) ? merged.quadrantLabels : ['高潜象限', '核心领导象限', '观察象限', '稳健象限'];
  const normalizeAxis = (axisVal, labelShorthand) => {
    if (typeof axisVal === 'string') return { low: '', high: axisVal };
    if (axisVal && typeof axisVal === 'object') {
      return {
        low: axisVal.low ?? '',
        high: axisVal.high ?? labelShorthand ?? '',
      };
    }
    if (typeof labelShorthand === 'string' && labelShorthand) return { low: '', high: labelShorthand };
    return { low: '低', high: '高' };
  };
  const xAxis = normalizeAxis(merged.xAxis, merged.xAxisLabel);
  const yAxis = normalizeAxis(merged.yAxis, merged.yAxisLabel);
  const items = Array.isArray(merged.items) ? merged.items : [];

  const children = [];
  const placedLabelRects = [];

  // 4 Quadrant background blocks (TL, TR, BL, BR)
  const quads = [
    { key: 'tl', x: plot.x, y: plot.y, fill: '#F8FAFC', label: qLabels[0] || '', align: 'left', lx: plot.x + 10, ly: plot.y + 8 },
    { key: 'tr', x: midX, y: plot.y, fill: '#EFF6FF', label: qLabels[1] || '', align: 'right', lx: plot.x + plot.w - 150, ly: plot.y + 8 },
    { key: 'bl', x: plot.x, y: midY, fill: '#F1F5F9', label: qLabels[2] || '', align: 'left', lx: plot.x + 10, ly: plot.y + plot.h - 28 },
    { key: 'br', x: midX, y: midY, fill: '#F8FAFC', label: qLabels[3] || '', align: 'right', lx: plot.x + plot.w - 150, ly: plot.y + plot.h - 28 },
  ];

  for (const q of quads) {
    children.push({
      id: `${node.id}__quad_${q.key}`,
      name: `${node.id}_象限_${q.key}`,
      type: 'shape',
      preset: 'rect',
      isBackdrop: true,
      rect: { x: round2(q.x), y: round2(q.y), w: round2(halfW), h: round2(halfH) },
      fill: q.fill,
      stroke: { color: '#E2E8F0', width: 0.75 },
    });
    if (q.label) {
      const qLabelRect = { x: round2(q.lx), y: round2(q.ly), w: 140, h: 20 };
      placedLabelRects.push(qLabelRect);
      children.push({
        id: `${node.id}__qlabel_${q.key}`,
        type: 'textbox',
        rect: qLabelRect,
        paragraphs: [
          {
            align: q.align,
            runs: [{ text: String(q.label), fontSize: 11, bold: true, color: 'theme:textSecondary' }],
          },
        ],
      });
    }
  }

  // Dual-arrow X & Y axes
  children.push({
    id: `${node.id}__axis_x`,
    name: `${node.id}_X轴`,
    type: 'connector',
    connectorType: 'straightConnector1',
    from: { x: round2(plot.x), y: round2(midY) },
    to: { x: round2(plot.x + plot.w), y: round2(midY) },
    stroke: { color: 'theme:textSecondary', width: 1.5 },
    headEnd: 'triangle',
    tailEnd: 'triangle',
  });
  children.push({
    id: `${node.id}__axis_y`,
    name: `${node.id}_Y轴`,
    type: 'connector',
    connectorType: 'straightConnector1',
    from: { x: round2(midX), y: round2(plot.y + plot.h) },
    to: { x: round2(midX), y: round2(plot.y) },
    stroke: { color: 'theme:textSecondary', width: 1.5 },
    headEnd: 'triangle',
    tailEnd: 'triangle',
  });

  // Axis end labels
  if (yAxis.high) {
    children.push({
      id: `${node.id}__yaxis_high`,
      type: 'textbox',
      rect: { x: round2(midX - 80), y: round2(rect.y), w: 160, h: 22 },
      paragraphs: [{ align: 'center', runs: [{ text: String(yAxis.high), fontSize: 11, bold: true, color: 'theme:textPrimary' }] }],
    });
  }
  if (yAxis.low) {
    children.push({
      id: `${node.id}__yaxis_low`,
      type: 'textbox',
      rect: { x: round2(midX - 80), y: round2(plot.y + plot.h + 4), w: 160, h: 22 },
      paragraphs: [{ align: 'center', runs: [{ text: String(yAxis.low), fontSize: 11, bold: true, color: 'theme:textPrimary' }] }],
    });
  }
  if (xAxis.low) {
    children.push({
      id: `${node.id}__xaxis_low`,
      type: 'textbox',
      rect: { x: round2(rect.x), y: round2(midY - 12), w: Math.max(32, axisMarginX - 2), h: 24 },
      paragraphs: [{ align: 'center', runs: [{ text: String(xAxis.low), fontSize: 10.5, bold: true, color: 'theme:textPrimary' }] }],
    });
  }
  if (xAxis.high) {
    children.push({
      id: `${node.id}__xaxis_high`,
      type: 'textbox',
      rect: { x: round2(plot.x + plot.w + 2), y: round2(midY - 12), w: Math.max(32, axisMarginX - 2), h: 24 },
      paragraphs: [{ align: 'center', runs: [{ text: String(xAxis.high), fontSize: 10.5, bold: true, color: 'theme:textPrimary' }] }],
    });
  }

  // Positioned bubbles + anti-overlap labels
  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    const nx = clamp(Number(it.x ?? 0), -1, 1);
    const ny = clamp(Number(it.y ?? 0), -1, 1);
    const r = clamp(Number(it.radiusPx ?? it.size ?? 14), 8, 38);
    const bx = plot.x + ((nx + 1) / 2) * (plot.w - r * 2 - 16) + r + 8;
    const by = plot.y + ((1 - ny) / 2) * (plot.h - r * 2 - 16) + r + 8;
    const bubbleColor = it.color || (it.highlight ? 'theme:accent1' : DEFAULT_PALETTE_CYCLE[i % DEFAULT_PALETTE_CYCLE.length]);

    children.push({
      id: `${node.id}__bubble_${i}`,
      name: `${node.id}_气泡_${i + 1}`,
      type: 'shape',
      preset: 'ellipse',
      rect: { x: round2(bx - r), y: round2(by - r), w: round2(r * 2), h: round2(r * 2) },
      fill: { color: bubbleColor, alpha: it.highlight ? 0.95 : 0.78 },
      stroke: it.highlight ? { color: '#0F172A', width: 2 } : { color: '#FFFFFF', width: 1.5 },
    });

    if (it.label) {
      const labelText = String(it.label);
      const labelW = clamp(labelText.length * 11 + 16, 64, 150);
      const labelH = 20;
      const candidates = [
        { x: bx - labelW / 2, y: by - r - labelH - 3, align: 'center' },
        { x: bx - labelW / 2, y: by + r + 3, align: 'center' },
        { x: bx + r + 4, y: by - labelH / 2, align: 'left' },
        { x: bx - r - labelW - 4, y: by - labelH / 2, align: 'right' },
      ];
      let chosen = candidates[0];
      for (const cand of candidates) {
        const clamped = {
          x: clamp(cand.x, plot.x + 2, plot.x + plot.w - labelW - 2),
          y: clamp(cand.y, plot.y + 2, plot.y + plot.h - labelH - 2),
          w: labelW,
          h: labelH,
          align: cand.align,
        };
        if (!placedLabelRects.some((pr) => rectsOverlap(clamped, pr))) {
          chosen = clamped;
          break;
        }
      }
      const finalRect = {
        x: round2(clamp(chosen.x, plot.x + 2, plot.x + plot.w - labelW - 2)),
        y: round2(clamp(chosen.y, plot.y + 2, plot.y + plot.h - labelH - 2)),
        w: round2(labelW),
        h: labelH,
      };
      placedLabelRects.push(finalRect);
      children.push({
        id: `${node.id}__blabel_${i}`,
        type: 'textbox',
        rect: finalRect,
        paragraphs: [
          {
            align: chosen.align || 'center',
            runs: [{ text: labelText, fontSize: it.highlight ? 11.5 : 10.5, bold: Boolean(it.highlight), color: 'theme:textPrimary' }],
          },
        ],
      });
    }
  }

  return {
    id: node.id,
    name: node.name || `${node.id}_四象限图`,
    type: 'group',
    rect,
    children,
  };
}

/**
 * 4. Expand `type: "image"` with `frameStyle: "phone" | "browser"` into a native
 *    `<p:grpSp>` (`type: "group"`) device mockup with an independently editable inner `<p:pic>`.
 * @param {any} node
 */
export function expandFramedImageNode(node, binding = undefined) {
  const frameStyle = node.frameStyle || node.frame;
  if (frameStyle !== 'phone' && frameStyle !== 'browser' && frameStyle !== 'card') return node;
  const rect = node.rect || { x: 100, y: 120, w: 280, h: 520 };
  const innerImage = { ...node };
  if (typeof binding === 'string' && binding.trim()) {
    innerImage.src = binding.trim();
  } else if (binding && typeof binding === 'object' && !Array.isArray(binding)) {
    if (binding.src != null) innerImage.src = binding.src;
    else if (binding.imageSrc != null) innerImage.src = binding.imageSrc;
    if (binding.placeholderLabel != null) innerImage.placeholderLabel = binding.placeholderLabel;
  }
  const browserUrl = (binding && typeof binding === 'object' && !Array.isArray(binding) && binding.url != null)
    ? binding.url
    : node.url;
  delete innerImage.frameStyle;
  delete innerImage.frame;
  delete innerImage.url;
  innerImage.id = `${node.id}__screen`;
  innerImage.name = node.name ? `${node.name}_画面` : `${node.id}_画面`;

  if (frameStyle === 'card') {
    const pad = 8;
    innerImage.rect = {
      x: round2(rect.x + pad),
      y: round2(rect.y + pad),
      w: round2(Math.max(20, rect.w - pad * 2)),
      h: round2(Math.max(20, rect.h - pad * 2)),
    };
    innerImage.radius = Math.max(6, Number(node.radius || 8));
    return {
      id: node.id,
      name: node.name || `${node.id}_卡片相框`,
      type: 'group',
      rect,
      children: [
        {
          id: `${node.id}__card`,
          name: `${node.id}_卡片底板`,
          type: 'shape',
          preset: 'roundRect',
          radius: 12,
          rect,
          fill: 'theme:surface',
          stroke: { color: '#E2E8F0', width: 1 },
          shadow: { blurPx: 10, distPx: 4, angleDeg: 90, color: { hex6: '#0F172A' }, alpha: 0.12 },
        },
        innerImage,
      ],
    };
  }

  if (frameStyle === 'phone') {
    const bezelPad = clamp(Math.round(Math.min(rect.w, rect.h) * 0.04), 6, 14);
    const islandW = clamp(Math.round(rect.w * 0.28), 44, 88);
    const islandH = clamp(Math.round(rect.h * 0.028), 10, 18);
    const homeBarW = clamp(Math.round(rect.w * 0.34), 48, 108);

    innerImage.rect = {
      x: round2(rect.x + bezelPad),
      y: round2(rect.y + bezelPad),
      w: round2(Math.max(20, rect.w - bezelPad * 2)),
      h: round2(Math.max(20, rect.h - bezelPad * 2)),
    };
    innerImage.radius = Math.max(12, (node.radius || 18));

    return {
      id: node.id,
      name: node.name || `${node.id}_手机样机`,
      type: 'group',
      rect,
      children: [
        {
          id: `${node.id}__bezel`,
          name: `${node.id}_机身外框`,
          type: 'shape',
          preset: 'roundRect',
          radius: 26,
          rect,
          fill: '#0F172A',
          stroke: { color: '#334155', width: 2 },
        },
        innerImage,
        {
          id: `${node.id}__island`,
          name: `${node.id}_灵动岛`,
          type: 'shape',
          preset: 'roundRect',
          radius: 999,
          rect: {
            x: round2(rect.x + (rect.w - islandW) / 2),
            y: round2(rect.y + bezelPad + 6),
            w: islandW,
            h: islandH,
          },
          fill: '#0F172A',
        },
        {
          id: `${node.id}__homebar`,
          name: `${node.id}_底部指示条`,
          type: 'shape',
          preset: 'roundRect',
          radius: 999,
          rect: {
            x: round2(rect.x + (rect.w - homeBarW) / 2),
            y: round2(rect.y + rect.h - bezelPad - 8),
            w: homeBarW,
            h: 4,
          },
          fill: '#94A3B8',
        },
      ],
    };
  }

  // frameStyle === 'browser'
  const barH = clamp(Math.round(rect.h * 0.075), 24, 34);
  const dotD = 8;
  const dotY = round2(rect.y + (barH - dotD) / 2);
  const urlX = round2(rect.x + 56);
  const urlW = Math.max(60, round2(rect.w - 72));
  const urlH = Math.max(14, barH - 10);

  innerImage.rect = {
    x: round2(rect.x + 2),
    y: round2(rect.y + barH),
    w: round2(Math.max(20, rect.w - 4)),
    h: round2(Math.max(20, rect.h - barH - 2)),
  };

  return {
    id: node.id,
    name: node.name || `${node.id}_浏览器样机`,
    type: 'group',
    rect,
    children: [
      {
        id: `${node.id}__chrome`,
        name: `${node.id}_浏览器窗口`,
        type: 'shape',
        preset: 'roundRect',
        radius: 10,
        rect,
        fill: '#F1F5F9',
        stroke: { color: '#CBD5E1', width: 1.5 },
      },
      {
        id: `${node.id}__dot_red`,
        type: 'shape',
        preset: 'ellipse',
        rect: { x: round2(rect.x + 12), y: dotY, w: dotD, h: dotD },
        fill: '#EF4444',
      },
      {
        id: `${node.id}__dot_yellow`,
        type: 'shape',
        preset: 'ellipse',
        rect: { x: round2(rect.x + 25), y: dotY, w: dotD, h: dotD },
        fill: '#F59E0B',
      },
      {
        id: `${node.id}__dot_green`,
        type: 'shape',
        preset: 'ellipse',
        rect: { x: round2(rect.x + 38), y: dotY, w: dotD, h: dotD },
        fill: '#22C55E',
      },
      {
        id: `${node.id}__urlbar`,
        type: 'shape',
        preset: 'roundRect',
        radius: 999,
        rect: { x: urlX, y: round2(rect.y + (barH - urlH) / 2), w: urlW, h: urlH },
        fill: '#FFFFFF',
        stroke: { color: '#E2E8F0', width: 0.75 },
        vAlign: 'middle',
        paragraphs: browserUrl
          ? [{ align: 'left', runs: [{ text: String(browserUrl), fontSize: 9.5, color: '#64748B' }] }]
          : undefined,
      },
      innerImage,
    ],
  };
}

function commandsToSvgPathD(cmds) {
  const parts = [];
  for (const c of cmds || []) {
    if (c.moveTo) parts.push(`M ${round2(c.moveTo.x)} ${round2(c.moveTo.y)}`);
    else if (c.lineTo) parts.push(`L ${round2(c.lineTo.x)} ${round2(c.lineTo.y)}`);
    else if (c.quadBezTo) {
      parts.push(
        `Q ${round2(c.quadBezTo.x1)} ${round2(c.quadBezTo.y1)} ${round2(c.quadBezTo.x)} ${round2(c.quadBezTo.y)}`,
      );
    } else if (c.cubicBezTo) {
      parts.push(
        `C ${round2(c.cubicBezTo.x1)} ${round2(c.cubicBezTo.y1)} ${round2(c.cubicBezTo.x2)} ${round2(c.cubicBezTo.y2)} ${round2(c.cubicBezTo.x)} ${round2(c.cubicBezTo.y)}`,
      );
    } else if (c.close) {
      parts.push('Z');
    }
  }
  return parts.join(' ');
}

function buildTrapezoidPathD(topW, botW, boxW, boxH, radius, isTriangleApex = false) {
  const cx = boxW / 2;
  const pts = isTriangleApex && topW <= 2
    ? [
        { x: cx, y: 0 },
        { x: cx + botW / 2, y: boxH },
        { x: cx - botW / 2, y: boxH },
      ]
    : [
        { x: cx - topW / 2, y: 0 },
        { x: cx + topW / 2, y: 0 },
        { x: cx + botW / 2, y: boxH },
        { x: cx - botW / 2, y: boxH },
      ];
  return commandsToSvgPathD(buildRoundedPolygonCommands(pts, Math.max(0, radius)));
}

/**
 * 4. Expand `type: "pyramid"` into a native `group` of mathematically uniform-slope
 *    rounded pyramid tiers (`svgPath`), inscribed labels, and optional horizontal leader callouts.
 * @param {any} node
 * @param {any} [binding]
 */
export function expandPyramidNode(node, binding = undefined) {
  const rect = node.rect || { x: 80, y: 120, w: 960, h: 460 };
  const normalizedBinding = Array.isArray(binding) ? { layers: binding } : binding;
  const merged = normalizedBinding && typeof normalizedBinding === 'object' && !Array.isArray(normalizedBinding)
    ? { ...node, ...normalizedBinding }
    : node;

  const rawLayers = Array.isArray(merged.layers) && merged.layers.length > 0
    ? merged.layers
    : Array.isArray(merged.tiers) && merged.tiers.length > 0
      ? merged.tiers
      : Array.isArray(merged.steps) && merged.steps.length > 0
        ? merged.steps
        : [
            { label: '顶层核心', title: '头部定调', description: '建立品牌势能与心智标杆' },
            { label: '中层放量', title: '垂类渗透', description: '精准覆盖高潜场景与核心痛点' },
            { label: '底层托底', title: '长尾蓄水', description: '高频口碑铺底稳固搜索心智' },
          ];
  const layers = rawLayers.slice(0, 6);
  const n = layers.length;

  const hasCalloutText = layers.some((l) => Boolean(l && (l.description || l.detail || l.sub || l.subtitle || l.callout)));
  const calloutSide = merged.calloutSide || (hasCalloutText ? 'right' : 'none');
  const showCallouts = calloutSide === 'right' || calloutSide === 'left';
  const pyramidRatio = showCallouts ? clamp(Number(merged.pyramidRatio) || 0.42, 0.28, 0.65) : 1.0;
  const gap = clamp(Number(merged.gap ?? 8), 2, 24);
  const radius = clamp(Number(merged.radius ?? 6), 0, 22);
  const apexStyle = merged.apexStyle || 'triangle';
  const variantCycle = Array.isArray(merged.variantCycle) && merged.variantCycle.length > 0 ? merged.variantCycle : null;

  const pyW = round2(rect.w * pyramidRatio);
  const pyX = calloutSide === 'left' ? round2(rect.x + rect.w - pyW) : rect.x;
  const pyCx = pyX + pyW / 2;
  const totalH = rect.h;
  const tierH = round2((totalH - gap * (n - 1)) / n);
  const topWidthFloor = apexStyle === 'trapezoid' ? pyW * 0.16 : 0;

  const calloutGap = clamp(rect.w * 0.04, 18, 42);
  const calloutW = showCallouts ? round2(rect.w - pyW - calloutGap) : 0;
  const calloutX = calloutSide === 'left' ? rect.x : round2(pyX + pyW + calloutGap);

  const children = [];

  for (let i = 0; i < n; i++) {
    const item = layers[i] || {};
    const y0 = round2(i * (tierH + gap));
    const y1 = round2(y0 + tierH);
    const fTop = y0 / totalH;
    const fBot = y1 / totalH;
    const topW = round2(topWidthFloor + (pyW - topWidthFloor) * fTop);
    const botW = round2(topWidthFloor + (pyW - topWidthFloor) * fBot);
    const isApexTri = i === 0 && apexStyle !== 'trapezoid';

    const cycleEntry = variantCycle ? variantCycle[i % variantCycle.length] : null;
    const cycleColor = typeof cycleEntry === 'string'
      ? cycleEntry
      : (cycleEntry && typeof cycleEntry === 'object' ? (cycleEntry.fill || cycleEntry.accent) : null);
    const fillColor = item.fill || item.color || cycleColor || DEFAULT_PALETTE_CYCLE[i % DEFAULT_PALETTE_CYCLE.length];
    const textColor = item.textColor || '#FFFFFF';

    const pathD = buildTrapezoidPathD(topW, botW, pyW, tierH, radius, isApexTri);
    children.push({
      id: `${node.id}__tier_${i}`,
      name: `${node.id}_金字塔第${i + 1}层`,
      type: 'svgPath',
      rect: { x: pyX, y: round2(rect.y + y0), w: pyW, h: tierH },
      viewBox: [0, 0, pyW, tierH],
      d: pathD,
      fill: fillColor,
      stroke: item.stroke || merged.tierStroke || undefined,
    });

    // Inscribed tier label centered vertically inside lower-mid safe band of apex/trapezoid
    const labelText = String(item.label ?? item.name ?? item.title ?? `层级 ${i + 1}`);
    const metricText = item.metric ?? item.value ?? '';
    const midFrac = isApexTri ? 0.64 : 0.50;
    const safeW = Math.max(44, round2((topW + (botW - topW) * midFrac) * 0.84));
    const labelH = metricText ? Math.min(tierH * 0.72, 46) : Math.min(tierH * 0.56, 32);
    const labelY = round2(rect.y + y0 + (isApexTri ? tierH * 0.42 : (tierH - labelH) / 2));
    const runs = [
      { text: labelText, fontSize: clamp(Math.round(tierH * 0.16), 11, 15), bold: true, color: textColor },
    ];
    const paragraphs = [{ align: 'center', runs }];
    if (metricText) {
      paragraphs.push({
        align: 'center',
        runs: [{ text: String(metricText), fontSize: clamp(Math.round(tierH * 0.13), 10, 12.5), color: textColor }],
      });
    }
    children.push({
      id: `${node.id}__tier_label_${i}`,
      name: `${node.id}_层级标签_${i + 1}`,
      type: 'textbox',
      rect: { x: round2(pyCx - safeW / 2), y: labelY, w: safeW, h: round2(labelH) },
      vAlign: 'middle',
      padding: [2, 4, 2, 4],
      paragraphs,
    });

    if (showCallouts && calloutW >= 80) {
      const midY = round2(rect.y + y0 + tierH / 2);
      const midHalfW = (topW + botW) / 4;
      const edgeX = calloutSide === 'right' ? round2(pyCx + midHalfW + 4) : round2(pyCx - midHalfW - 4);
      const cardEdgeX = calloutSide === 'right' ? round2(calloutX - 4) : round2(calloutX + calloutW + 4);

      children.push({
        id: `${node.id}__leader_${i}`,
        name: `${node.id}_引线_${i + 1}`,
        type: 'connector',
        from: { x: edgeX, y: midY },
        to: { x: cardEdgeX, y: midY },
        stroke: { color: merged.leaderColor || fillColor, width: 1.25, dash: merged.leaderDash || 'solid' },
      });

      const calloutTitle = String(item.title ?? item.label ?? `层级 ${i + 1}`);
      const calloutDesc = String(item.description ?? item.detail ?? item.sub ?? item.subtitle ?? item.callout ?? '');
      const cardParagraphs = [
        {
          align: calloutSide === 'left' ? 'right' : 'left',
          runs: [{ text: calloutTitle, fontSize: 13.5, bold: true, color: merged.calloutTitleColor || '#1E293B' }],
        },
      ];
      if (calloutDesc) {
        cardParagraphs.push({
          align: calloutSide === 'left' ? 'right' : 'left',
          spaceBefore: 3,
          runs: [{ text: calloutDesc, fontSize: 11.5, color: merged.calloutBodyColor || '#475569' }],
        });
      }

      // ADR-062 (P1-1): Borderless-first pyramid callout — omit stroke unless explicitly requested via calloutStroke
      children.push({
        id: `${node.id}__callout_${i}`,
        name: `${node.id}_说明卡_${i + 1}`,
        type: 'shape',
        preset: 'roundRect',
        radius: 6,
        rect: { x: calloutX, y: round2(rect.y + y0), w: calloutW, h: tierH },
        fill: merged.calloutFill || '#F8FAFC',
        ...(merged.calloutStroke && merged.calloutStroke !== 'none' ? { stroke: { color: merged.calloutStroke, width: 1 } } : {}),
        vAlign: 'middle',
        padding: [8, 14, 8, 14],
        paragraphs: cardParagraphs,
      });
    }
  }

  return {
    id: node.id,
    name: node.name || `${node.id}_金字塔图`,
    type: 'group',
    rect,
    children,
  };
}

/**
 * 5. Expand `type: "funnel"` into a native `group` of continuous-slope inverted rounded trapezoids
 *    (`svgPath`), bold center stage/metric labels, and optional side callout cards.
 * @param {any} node
 * @param {any} [binding]
 */
export function expandFunnelNode(node, binding = undefined) {
  const rect = node.rect || { x: 80, y: 120, w: 960, h: 460 };
  const normalizedBinding = Array.isArray(binding) ? { stages: binding } : binding;
  const merged = normalizedBinding && typeof normalizedBinding === 'object' && !Array.isArray(normalizedBinding)
    ? { ...node, ...normalizedBinding }
    : node;

  const rawStages = Array.isArray(merged.stages) && merged.stages.length > 0
    ? merged.stages
    : Array.isArray(merged.layers) && merged.layers.length > 0
      ? merged.layers
      : Array.isArray(merged.steps) && merged.steps.length > 0
        ? merged.steps
        : [
            { label: '认知曝光', metric: '100%', description: '广泛触达目标潜力人群' },
            { label: '兴趣种草', metric: '42%', description: '内容互动建立品牌偏好' },
            { label: '搜索对比', metric: '18%', description: '高意向回搜与口碑验证' },
            { label: '行动转化', metric: '6.5%', description: '私信留资或下单成交' },
          ];
  const stages = rawStages.slice(0, 6);
  const n = stages.length;

  const hasCalloutText = stages.some((s) => Boolean(s && (s.description || s.detail || s.sub || s.subtitle || s.callout)));
  const calloutSide = merged.calloutSide || (hasCalloutText ? 'right' : 'none');
  const showCallouts = calloutSide === 'right' || calloutSide === 'left';
  const funnelRatio = showCallouts ? clamp(Number(merged.funnelRatio) || 0.46, 0.30, 0.68) : 1.0;
  const topWidthRatio = clamp(Number(merged.topWidthRatio ?? 1.0), 0.70, 1.0);
  const bottomWidthRatio = clamp(Number(merged.bottomWidthRatio ?? 0.36), 0.18, 0.65);
  const gap = clamp(Number(merged.gap ?? 8), 2, 24);
  const radius = clamp(Number(merged.radius ?? 10), 0, 24);
  const variantCycle = Array.isArray(merged.variantCycle) && merged.variantCycle.length > 0 ? merged.variantCycle : null;

  const fnW = round2(rect.w * funnelRatio);
  const fnX = calloutSide === 'left' ? round2(rect.x + rect.w - fnW) : rect.x;
  const fnCx = fnX + fnW / 2;
  const totalH = rect.h;
  const stageH = round2((totalH - gap * (n - 1)) / n);
  const topMaxW = fnW * topWidthRatio;
  const botMinW = fnW * bottomWidthRatio;

  const calloutGap = clamp(rect.w * 0.04, 18, 42);
  const calloutW = showCallouts ? round2(rect.w - fnW - calloutGap) : 0;
  const calloutX = calloutSide === 'left' ? rect.x : round2(fnX + fnW + calloutGap);

  const children = [];

  for (let i = 0; i < n; i++) {
    const st = stages[i] || {};
    const y0 = round2(i * (stageH + gap));
    const y1 = round2(y0 + stageH);
    const fTop = y0 / totalH;
    const fBot = y1 / totalH;
    const topW = round2(topMaxW - (topMaxW - botMinW) * fTop);
    const botW = round2(topMaxW - (topMaxW - botMinW) * fBot);

    const cycleEntry = variantCycle ? variantCycle[i % variantCycle.length] : null;
    const cycleColor = typeof cycleEntry === 'string'
      ? cycleEntry
      : (cycleEntry && typeof cycleEntry === 'object' ? (cycleEntry.fill || cycleEntry.accent) : null);
    const fillColor = st.fill || st.color || cycleColor || DEFAULT_PALETTE_CYCLE[i % DEFAULT_PALETTE_CYCLE.length];
    const textColor = st.textColor || '#FFFFFF';

    const pathD = buildTrapezoidPathD(topW, botW, fnW, stageH, radius, false);
    children.push({
      id: `${node.id}__stage_${i}`,
      name: `${node.id}_漏斗第${i + 1}层`,
      type: 'svgPath',
      rect: { x: fnX, y: round2(rect.y + y0), w: fnW, h: stageH },
      viewBox: [0, 0, fnW, stageH],
      d: pathD,
      fill: fillColor,
      stroke: st.stroke || merged.stageStroke || undefined,
    });

    const stageLabel = String(st.label ?? st.name ?? st.title ?? `阶段 ${i + 1}`);
    const stageMetric = st.metric ?? st.value ?? st.conversionRate ?? '';
    const safeW = Math.max(56, round2(botW * 0.90));
    const paragraphs = [
      {
        align: 'center',
        runs: [
          { text: stageLabel, fontSize: clamp(Math.round(stageH * 0.17), 11.5, 15), bold: true, color: textColor },
          ...(stageMetric ? [{ text: `  ${stageMetric}`, fontSize: clamp(Math.round(stageH * 0.19), 12, 17), bold: true, color: textColor }] : []),
        ],
      },
    ];
    children.push({
      id: `${node.id}__stage_label_${i}`,
      name: `${node.id}_阶段标签_${i + 1}`,
      type: 'textbox',
      rect: { x: round2(fnCx - safeW / 2), y: round2(rect.y + y0 + stageH * 0.12), w: safeW, h: round2(stageH * 0.76) },
      vAlign: 'middle',
      padding: [2, 6, 2, 6],
      paragraphs,
    });

    if (showCallouts && calloutW >= 80) {
      const midY = round2(rect.y + y0 + stageH / 2);
      const midHalfW = (topW + botW) / 4;
      const edgeX = calloutSide === 'right' ? round2(fnCx + midHalfW + 4) : round2(fnCx - midHalfW - 4);
      const cardEdgeX = calloutSide === 'right' ? round2(calloutX - 4) : round2(calloutX + calloutW + 4);

      children.push({
        id: `${node.id}__leader_${i}`,
        name: `${node.id}_引线_${i + 1}`,
        type: 'connector',
        from: { x: edgeX, y: midY },
        to: { x: cardEdgeX, y: midY },
        stroke: { color: merged.leaderColor || fillColor, width: 1.25, dash: merged.leaderDash || 'solid' },
      });

      const calloutTitle = String(st.title ?? st.label ?? `阶段 ${i + 1}`);
      const calloutDesc = String(st.description ?? st.detail ?? st.sub ?? st.subtitle ?? st.callout ?? '');
      const cardParagraphs = [
        {
          align: calloutSide === 'left' ? 'right' : 'left',
          runs: [{ text: calloutTitle, fontSize: 13.5, bold: true, color: merged.calloutTitleColor || '#1E293B' }],
        },
      ];
      if (calloutDesc) {
        cardParagraphs.push({
          align: calloutSide === 'left' ? 'right' : 'left',
          spaceBefore: 3,
          runs: [{ text: calloutDesc, fontSize: 11.5, color: merged.calloutBodyColor || '#475569' }],
        });
      }

      // ADR-062 (P1-1): Borderless-first funnel callout — omit stroke unless explicitly requested via calloutStroke
      children.push({
        id: `${node.id}__callout_${i}`,
        name: `${node.id}_说明卡_${i + 1}`,
        type: 'shape',
        preset: 'roundRect',
        radius: 6,
        rect: { x: calloutX, y: round2(rect.y + y0), w: calloutW, h: stageH },
        fill: merged.calloutFill || '#F8FAFC',
        ...(merged.calloutStroke && merged.calloutStroke !== 'none' ? { stroke: { color: merged.calloutStroke, width: 1 } } : {}),
        vAlign: 'middle',
        padding: [8, 14, 8, 14],
        paragraphs: cardParagraphs,
      });
    }
  }

  return {
    id: node.id,
    name: node.name || `${node.id}_漏斗图`,
    type: 'group',
    rect,
    children,
  };
}

/**
 * Recursively expand all v2.2.0 / v1.0.0 macro nodes in a slide IR node array before `solveNode`.
 * Preserves container hierarchy and applies `slotBindings` for macro nodes cleanly.
 *
 * @param {any[]} nodes
 * @param {Record<string, any> | null} [slotBindings]
 * @returns {any[]}
 */
export function expandMacroNodes(nodes, slotBindings = null) {
  if (!Array.isArray(nodes)) return [];
  return nodes.map((node) => {
    if (!node || typeof node !== 'object') return node;
    const binding = node.slot && slotBindings ? slotBindings[node.slot] : undefined;

    if (node.type === 'flywheel') {
      return expandFlywheelNode(node, binding);
    }
    if (node.type === 'concentric') {
      return expandConcentricNode(node, binding);
    }
    if (node.type === 'quadrant') {
      return expandQuadrantNode(node, binding);
    }
    if (node.type === 'pyramid') {
      return expandPyramidNode(node, binding);
    }
    if (node.type === 'funnel') {
      return expandFunnelNode(node, binding);
    }
    const imgFrame = node.frameStyle || node.frame;
    if (node.type === 'image' && (imgFrame === 'phone' || imgFrame === 'browser' || imgFrame === 'card')) {
      return expandFramedImageNode(node, binding);
    }
    if (Array.isArray(node.children)) {
      return {
        ...node,
        children: expandMacroNodes(node.children, slotBindings),
      };
    }
    return node;
  });
}
