// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).

import { pxToEmu, resolveBorderRadius } from "./units.mjs";

export const PRESET_GEOMETRIES = new Set([
  "rect",
  "roundRect",
  "ellipse",
  "triangle",
  "rtTriangle",
  "diamond",
  "parallelogram",
  "trapezoid",
  "pentagon",
  "hexagon",
  "heptagon",
  "octagon",
  "decagon",
  "dodecagon",
  "chevron",
  "homePlate",
  "rightArrow",
  "leftArrow",
  "upArrow",
  "downArrow",
  "leftRightArrow",
  "upDownArrow",
  "bentArrow",
  "uturnArrow",
  "notchedRightArrow",
  "stripedRightArrow",
  "snip1Rect",
  "snip2SameRect",
  "snip2DiagRect",
  "round1Rect",
  "round2SameRect",
  "round2DiagRect",
  "snipRoundRect",
  "plaque",
  "can",
  "cube",
  "bevel",
  "donut",
  "blockArc",
  "arc",
  "chord",
  "pie",
  "funnel",
  "plus",
  "frame",
  "halfFrame",
  "corner",
  "RightBracket",
  "LeftBracket",
  "leftBracket",
  "rightBracket",
  "leftBrace",
  "rightBrace",
  "bracketPair",
  "bracePair",
  "line",
  "straightConnector1",
  "bentConnector3",
  "curvedConnector3",
]);

const GEOMETRY_ALIASES = Object.freeze({
  textbox: "rect",
  circle: "ellipse",
  oval: "ellipse",
  pill: "roundRect",
});

const PRESET_BY_LOWER = new Map(
  Array.from(PRESET_GEOMETRIES).map((name) => [name.toLowerCase(), name]),
);

/**
 * Normalize a shape preset/geometry/shape token (e.g. `node.geometry || node.preset || node.shape`)
 * to a canonical ECMA-376 `<a:prstGeom prst="...">` preset name (ADR-053).
 *
 * @param {string | null | undefined} raw
 * @param {{ hasRadius?: boolean }} [opts]
 * @returns {string}
 */
export function normalizeShapePreset(raw, { hasRadius = false } = {}) {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed || trimmed.toLowerCase() === "custom") {
    return hasRadius ? "roundRect" : "rect";
  }
  const lower = trimmed.toLowerCase();
  const aliased = GEOMETRY_ALIASES[lower] || PRESET_BY_LOWER.get(lower);
  const prst = aliased || (PRESET_GEOMETRIES.has(trimmed) ? trimmed : "rect");
  if (prst === "rect" && hasRadius) return "roundRect";
  return prst;
}

/**
 * Convert an SVG elliptical arc segment `(x1,y1) -> (x2,y2)` into 1..4 cubic Bezier segments
 * strictly following W3C SVG 1.1 Implementation Notes F.6.5 & F.6.6.
 */
function arcToCubicBeziers(x1, y1, rxIn, ryIn, xAxisRotDeg, largeArcFlag, sweepFlag, x2, y2) {
  if (Math.hypot(x2 - x1, y2 - y1) < 1e-9) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9) {
    return [{ lineTo: { x: x2, y: y2 } }];
  }

  const phi = ((xAxisRotDeg % 360) * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);

  // Step 1: Compute (x1', y1')
  const dx2 = (x1 - x2) / 2;
  const dy2 = (y1 - y2) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  // F.6.6.2 Ensure radii are large enough
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const scale = Math.sqrt(lambda);
    rx *= scale;
    ry *= scale;
  }

  // Step 2: Compute (cx', cy')
  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const x1p2 = x1p * x1p;
  const y1p2 = y1p * y1p;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2);
  const den = rx2 * y1p2 + ry2 * x1p2;
  const coef = (largeArcFlag === sweepFlag ? -1 : 1) * Math.sqrt(den > 0 ? num / den : 0);
  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);

  // Step 3: Compute (cx, cy) from (cx', cy')
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  // Step 4: Compute theta1 and dTheta
  const vecAngle = (ux, uy, vx, vy) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1;
    const cosVal = Math.max(-1, Math.min(1, dot / len));
    const sign = ux * vy - uy * vx < 0 ? -1 : 1;
    return sign * Math.acos(cosVal);
  };

  const ux = (x1p - cxp) / rx;
  const uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx;
  const vy = (-y1p - cyp) / ry;

  const theta1 = vecAngle(1, 0, ux, uy);
  let dTheta = vecAngle(ux, uy, vx, vy);
  if (!sweepFlag && dTheta > 0) dTheta -= 2 * Math.PI;
  else if (sweepFlag && dTheta < 0) dTheta += 2 * Math.PI;

  // Split into <= 90 deg segments
  const segCount = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2)));
  const delta = dTheta / segCount;
  const alpha = (4 / 3) * Math.tan(delta / 4);

  const mapPt = (px, py) => ({
    x: cosPhi * (rx * px) - sinPhi * (ry * py) + cx,
    y: sinPhi * (rx * px) + cosPhi * (ry * py) + cy,
  });

  const out = [];
  let t1 = theta1;
  for (let s = 0; s < segCount; s++) {
    const t2 = t1 + delta;
    const cos1 = Math.cos(t1);
    const sin1 = Math.sin(t1);
    const cos2 = Math.cos(t2);
    const sin2 = Math.sin(t2);

    const p1 = mapPt(cos1 - alpha * sin1, sin1 + alpha * cos1);
    const p2 = mapPt(cos2 + alpha * sin2, sin2 - alpha * cos2);
    const pEnd = s === segCount - 1 ? { x: x2, y: y2 } : mapPt(cos2, sin2);

    out.push({
      cubicBezTo: {
        x1: p1.x,
        y1: p1.y,
        x2: p2.x,
        y2: p2.y,
        x: pEnd.x,
        y: pEnd.y,
      },
    });
    t1 = t2;
  }
  return out;
}

const VALID_SVG_COMMANDS = new Set(["M", "L", "H", "V", "C", "S", "Q", "T", "A", "Z"]);

/**
 * Strictly parses an SVG `d="..."` path string (M, L, H, V, C, S, Q, T, A, Z; absolute & relative)
 * into structured `customPaths` commands.
 * Guarantees monotonic pointer advancement and throws explicit contextual Errors on invalid syntax.
 */
export function parseSvgPathToCommands(d) {
  if (d === undefined || d === null || d === "") return [];
  if (typeof d !== "string") {
    throw new Error(`Invalid SVG path: expected string, got ${typeof d}`);
  }

  // Strict tokenizer: matches command letters, numbers, whitespace/commas, or unexpected junk
  const tokens = [];
  const tokenRe = /([a-zA-Z])|([-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?)|([\s,]+)|([^\s,]+)/g;
  let match;
  while ((match = tokenRe.exec(d)) !== null) {
    if (match[1]) {
      const ch = match[1];
      if (!VALID_SVG_COMMANDS.has(ch.toUpperCase())) {
        throw new Error(`Invalid SVG path command "${ch}" at offset ${match.index}`);
      }
      tokens.push({ type: "cmd", value: ch, index: match.index });
    } else if (match[2]) {
      const num = Number.parseFloat(match[2]);
      if (!Number.isFinite(num)) {
        throw new Error(`Invalid SVG path number "${match[2]}" at offset ${match.index}`);
      }
      tokens.push({ type: "num", value: num, index: match.index });
    } else if (match[4]) {
      throw new Error(`Unexpected SVG path token "${match[4]}" at offset ${match.index}`);
    }
  }

  if (tokens.length === 0) return [];

  const commands = [];
  let i = 0;
  let cmd = "";
  let prevCmd = "";
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;
  let lastCubicCtrlX = 0;
  let lastCubicCtrlY = 0;
  let lastQuadCtrlX = 0;
  let lastQuadCtrlY = 0;

  const isNum = () => i < tokens.length && tokens[i].type === "num";
  const requireNum = (label) => {
    if (!isNum()) {
      const ctx = i < tokens.length ? `got "${tokens[i].value}" at offset ${tokens[i].index}` : "unexpected end of path";
      throw new Error(`SVG path command "${cmd}" missing numeric operand "${label}" (${ctx})`);
    }
    return tokens[i++].value;
  };
  const requireFlag = (label) => {
    const v = requireNum(label);
    if (v !== 0 && v !== 1) {
      throw new Error(`SVG path arc "${cmd}" flag "${label}" must be 0 or 1, got ${v}`);
    }
    return v;
  };

  while (i < tokens.length) {
    const startIdx = i;
    if (tokens[i].type === "cmd") {
      cmd = tokens[i++].value;
    } else if (!cmd) {
      throw new Error(`SVG path must begin with a command letter, got "${tokens[i].value}" at offset ${tokens[i].index}`);
    }

    const rel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();

    if (upper === "M") {
      let first = true;
      if (!isNum()) throw new Error(`SVG path command "${cmd}" requires coordinates`);
      while (isNum()) {
        const x = requireNum("x") + (rel ? curX : 0);
        const y = requireNum("y") + (rel ? curY : 0);
        curX = x;
        curY = y;
        if (first) {
          startX = x;
          startY = y;
          commands.push({ moveTo: { x, y } });
          first = false;
        } else {
          commands.push({ lineTo: { x, y } });
        }
        prevCmd = upper;
      }
    } else if (upper === "L") {
      if (!isNum()) throw new Error(`SVG path command "${cmd}" requires coordinates`);
      while (isNum()) {
        curX = requireNum("x") + (rel ? curX : 0);
        curY = requireNum("y") + (rel ? curY : 0);
        commands.push({ lineTo: { x: curX, y: curY } });
        prevCmd = upper;
      }
    } else if (upper === "H") {
      if (!isNum()) throw new Error(`SVG path command "${cmd}" requires x coordinate`);
      while (isNum()) {
        curX = requireNum("x") + (rel ? curX : 0);
        commands.push({ lineTo: { x: curX, y: curY } });
        prevCmd = upper;
      }
    } else if (upper === "V") {
      if (!isNum()) throw new Error(`SVG path command "${cmd}" requires y coordinate`);
      while (isNum()) {
        curY = requireNum("y") + (rel ? curY : 0);
        commands.push({ lineTo: { x: curX, y: curY } });
        prevCmd = upper;
      }
    } else if (upper === "C") {
      if (!isNum()) throw new Error(`SVG path command "${cmd}" requires 6 coordinates`);
      while (isNum()) {
        const x1 = requireNum("x1") + (rel ? curX : 0);
        const y1 = requireNum("y1") + (rel ? curY : 0);
        const x2 = requireNum("x2") + (rel ? curX : 0);
        const y2 = requireNum("y2") + (rel ? curY : 0);
        const x = requireNum("x") + (rel ? curX : 0);
        const y = requireNum("y") + (rel ? curY : 0);
        lastCubicCtrlX = x2;
        lastCubicCtrlY = y2;
        curX = x;
        curY = y;
        commands.push({ cubicBezTo: { x1, y1, x2, y2, x, y } });
        prevCmd = "C";
      }
    } else if (upper === "S") {
      if (!isNum()) throw new Error(`SVG path command "${cmd}" requires 4 coordinates`);
      while (isNum()) {
        const x1 = prevCmd === "C" || prevCmd === "S" ? 2 * curX - lastCubicCtrlX : curX;
        const y1 = prevCmd === "C" || prevCmd === "S" ? 2 * curY - lastCubicCtrlY : curY;
        const x2 = requireNum("x2") + (rel ? curX : 0);
        const y2 = requireNum("y2") + (rel ? curY : 0);
        const x = requireNum("x") + (rel ? curX : 0);
        const y = requireNum("y") + (rel ? curY : 0);
        lastCubicCtrlX = x2;
        lastCubicCtrlY = y2;
        curX = x;
        curY = y;
        commands.push({ cubicBezTo: { x1, y1, x2, y2, x, y } });
        prevCmd = "S";
      }
    } else if (upper === "Q") {
      if (!isNum()) throw new Error(`SVG path command "${cmd}" requires 4 coordinates`);
      while (isNum()) {
        const x1 = requireNum("x1") + (rel ? curX : 0);
        const y1 = requireNum("y1") + (rel ? curY : 0);
        const x = requireNum("x") + (rel ? curX : 0);
        const y = requireNum("y") + (rel ? curY : 0);
        lastQuadCtrlX = x1;
        lastQuadCtrlY = y1;
        curX = x;
        curY = y;
        commands.push({ quadBezTo: { x1, y1, x, y } });
        prevCmd = "Q";
      }
    } else if (upper === "T") {
      if (!isNum()) throw new Error(`SVG path command "${cmd}" requires 2 coordinates`);
      while (isNum()) {
        const x1 = prevCmd === "Q" || prevCmd === "T" ? 2 * curX - lastQuadCtrlX : curX;
        const y1 = prevCmd === "Q" || prevCmd === "T" ? 2 * curY - lastQuadCtrlY : curY;
        const x = requireNum("x") + (rel ? curX : 0);
        const y = requireNum("y") + (rel ? curY : 0);
        lastQuadCtrlX = x1;
        lastQuadCtrlY = y1;
        curX = x;
        curY = y;
        commands.push({ quadBezTo: { x1, y1, x, y } });
        prevCmd = "T";
      }
    } else if (upper === "A") {
      if (!isNum()) throw new Error(`SVG path command "${cmd}" requires 7 arc operands`);
      while (isNum()) {
        const rx = requireNum("rx");
        const ry = requireNum("ry");
        const xAxisRot = requireNum("xAxisRotation");
        const largeArc = requireFlag("largeArcFlag");
        const sweep = requireFlag("sweepFlag");
        const x = requireNum("x") + (rel ? curX : 0);
        const y = requireNum("y") + (rel ? curY : 0);
        const segs = arcToCubicBeziers(curX, curY, rx, ry, xAxisRot, largeArc, sweep, x, y);
        for (const s of segs) commands.push(s);
        curX = x;
        curY = y;
        prevCmd = "A";
      }
    } else if (upper === "Z") {
      curX = startX;
      curY = startY;
      commands.push({ close: {} });
      prevCmd = "Z";
    }

    if (i === startIdx) {
      throw new Error(`SVG path parser stalled at token index ${i} ("${tokens[i]?.value}")`);
    }
  }
  return commands;
}

/**
 * Normalizes SVG `viewBox` from `[minX, minY, w, h]`, `[w, h]`, `"minX minY w h"`, or `{ minX/x, minY/y, width, height }`.
 */
function normalizeSvgViewBox(viewBox, fallbackW, fallbackH) {
  if (Array.isArray(viewBox)) {
    if (viewBox.length >= 4) {
      return {
        minX: Number(viewBox[0]) || 0,
        minY: Number(viewBox[1]) || 0,
        width: Number(viewBox[2]) || fallbackW,
        height: Number(viewBox[3]) || fallbackH,
      };
    }
    if (viewBox.length === 2) {
      return {
        minX: 0,
        minY: 0,
        width: Number(viewBox[0]) || fallbackW,
        height: Number(viewBox[1]) || fallbackH,
      };
    }
  } else if (typeof viewBox === "string") {
    const nums = viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    if (nums.length >= 4) {
      return {
        minX: nums[0],
        minY: nums[1],
        width: nums[2] || fallbackW,
        height: nums[3] || fallbackH,
      };
    }
    if (nums.length === 2) {
      return {
        minX: 0,
        minY: 0,
        width: nums[0] || fallbackW,
        height: nums[1] || fallbackH,
      };
    }
  } else if (viewBox && typeof viewBox === "object") {
    return {
      minX: Number(viewBox.minX ?? viewBox.x ?? 0) || 0,
      minY: Number(viewBox.minY ?? viewBox.y ?? 0) || 0,
      width: Number(viewBox.width) || fallbackW,
      height: Number(viewBox.height) || fallbackH,
    };
  }
  return { minX: 0, minY: 0, width: fallbackW, height: fallbackH };
}

/**
 * Renders `<a:prstGeom>` or `<a:custGeom>` XML.
 */
export function renderGeometryXml({
  geometry = "rect",
  width = 100,
  height = 100,
  borderRadius,
  adjustmentList,
  customPaths,
  svgPath,
  viewBox,
}) {
  const vb = svgPath ? normalizeSvgViewBox(viewBox, width, height) : null;
  const paths =
    Array.isArray(customPaths) && customPaths.length > 0
      ? customPaths
      : svgPath
        ? [
            {
              minX: vb.minX,
              minY: vb.minY,
              width: vb.width,
              height: vb.height,
              commands: parseSvgPathToCommands(svgPath),
            },
          ]
        : null;

  if (geometry === "custom" || paths) {
    if (!paths || paths.length === 0) {
      throw new Error('geometry="custom" requires `customPaths` or `svgPath`');
    }
    const pathXmlList = paths
      .map((p) => {
        const ox = Number(p.minX ?? 0) || 0;
        const oy = Number(p.minY ?? 0) || 0;
        const wEmu = Math.max(1, pxToEmu(p.width ?? width));
        const hEmu = Math.max(1, pxToEmu(p.height ?? height));
        const cmdsXml = (p.commands || [])
          .map((cmd) => {
            if (cmd.moveTo || cmd.cmd === "moveTo") {
              const pt = cmd.moveTo || cmd;
              return `<a:moveTo><a:pt x="${pxToEmu(pt.x - ox)}" y="${pxToEmu(pt.y - oy)}"/></a:moveTo>`;
            }
            if (cmd.lineTo || cmd.cmd === "lineTo") {
              const pt = cmd.lineTo || cmd;
              return `<a:lnTo><a:pt x="${pxToEmu(pt.x - ox)}" y="${pxToEmu(pt.y - oy)}"/></a:lnTo>`;
            }
            if (cmd.quadBezTo || cmd.cmd === "quadBezTo") {
              const q = cmd.quadBezTo || cmd;
              return `<a:quadBezTo><a:pt x="${pxToEmu(q.x1 - ox)}" y="${pxToEmu(q.y1 - oy)}"/><a:pt x="${pxToEmu(q.x - ox)}" y="${pxToEmu(q.y - oy)}"/></a:quadBezTo>`;
            }
            if (cmd.cubicBezTo || cmd.cmd === "cubicBezTo") {
              const c = cmd.cubicBezTo || cmd;
              return `<a:cubicBezTo><a:pt x="${pxToEmu(c.x1 - ox)}" y="${pxToEmu(c.y1 - oy)}"/><a:pt x="${pxToEmu(c.x2 - ox)}" y="${pxToEmu(c.y2 - oy)}"/><a:pt x="${pxToEmu(c.x - ox)}" y="${pxToEmu(c.y - oy)}"/></a:cubicBezTo>`;
            }
            if (cmd.close !== undefined || cmd.cmd === "close") {
              return `<a:close/>`;
            }
            return "";
          })
          .join("");
        return `<a:path w="${wEmu}" h="${hEmu}">${cmdsXml}</a:path>`;
      })
      .join("");

    return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst>${pathXmlList}</a:pathLst></a:custGeom>`;
  }

  let prst = GEOMETRY_ALIASES[geometry] || geometry;
  if (!PRESET_GEOMETRIES.has(prst)) prst = "rect";

  const avItems = [];
  if (Array.isArray(adjustmentList) && adjustmentList.length > 0) {
    for (const item of adjustmentList) {
      if (item?.name && item?.formula) {
        avItems.push(`<a:gd name="${item.name}" fmla="${item.formula}"/>`);
      }
    }
  } else if (borderRadius !== undefined && borderRadius !== null) {
    const { radiusPx, adj } = resolveBorderRadius(borderRadius, width, height);
    if (radiusPx > 0 && (prst === "rect" || prst === "roundRect")) {
      prst = "roundRect";
      avItems.push(`<a:gd name="adj" fmla="val ${adj}"/>`);
    }
  }

  if (avItems.length === 0) {
    return `<a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>`;
  }
  return `<a:prstGeom prst="${prst}"><a:avLst>${avItems.join("")}</a:avLst></a:prstGeom>`;
}

export const SIDE_TO_SITE_IDX = Object.freeze({
  top: 0,
  left: 1,
  bottom: 2,
  right: 3,
});

export function getAnchorPointOnBox(pos, side) {
  const { left = 0, top = 0, width = 0, height = 0 } = pos;
  switch (side) {
    case "top":
      return { x: left + width / 2, y: top };
    case "bottom":
      return { x: left + width / 2, y: top + height };
    case "left":
      return { x: left, y: top + height / 2 };
    case "right":
    default:
      return { x: left + width, y: top + height / 2 };
  }
}

export function inferBestConnectorSides(fromPos, toPos, explicitFrom, explicitTo) {
  if (explicitFrom && explicitTo) return { fromSide: explicitFrom, toSide: explicitTo };
  const fcX = fromPos.left + fromPos.width / 2;
  const fcY = fromPos.top + fromPos.height / 2;
  const tcX = toPos.left + toPos.width / 2;
  const tcY = toPos.top + toPos.height / 2;
  const dx = tcX - fcX;
  const dy = tcY - fcY;

  if (Math.abs(dx) >= Math.abs(dy)) {
    return {
      fromSide: explicitFrom || (dx >= 0 ? "right" : "left"),
      toSide: explicitTo || (dx >= 0 ? "left" : "right"),
    };
  }
  return {
    fromSide: explicitFrom || (dy >= 0 ? "bottom" : "top"),
    toSide: explicitTo || (dy >= 0 ? "top" : "bottom"),
  };
}

export function mapConnectorKindToPreset(kind = "elbow") {
  if (kind === "straight") return "straightConnector1";
  if (kind === "curved") return "curvedConnector3";
  return "bentConnector3";
}

export function buildPolylineStrokeCommands(points, thickness = 1.5) {
  if (!Array.isArray(points) || points.length < 2) return [];
  const half = thickness / 2;
  const n = points.length;

  const segNormals = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = points[i + 1].x - points[i].x;
    const dy = points[i + 1].y - points[i].y;
    const len = Math.hypot(dx, dy) || 1;
    segNormals.push({ nx: -dy / len, ny: dx / len });
  }

  const leftSide = [];
  const rightSide = [];

  for (let i = 0; i < n; i++) {
    let nx, ny, scale = 1;
    if (i === 0) {
      ({ nx, ny } = segNormals[0]);
    } else if (i === n - 1) {
      ({ nx, ny } = segNormals[n - 2]);
    } else {
      const n1 = segNormals[i - 1];
      const n2 = segNormals[i];
      const mx = n1.nx + n2.nx;
      const my = n1.ny + n2.ny;
      const mLen = Math.hypot(mx, my);
      if (mLen < 1e-4) {
        nx = n1.nx;
        ny = n1.ny;
      } else {
        nx = mx / mLen;
        ny = my / mLen;
        const dot = nx * n1.nx + ny * n1.ny;
        scale = Math.min(2.5, 1 / Math.max(0.25, dot));
      }
    }
    const offX = nx * half * scale;
    const offY = ny * half * scale;
    leftSide.push({ x: points[i].x + offX, y: points[i].y + offY });
    rightSide.push({ x: points[i].x - offX, y: points[i].y - offY });
  }

  const cmds = [{ moveTo: leftSide[0] }];
  for (let i = 1; i < n; i++) cmds.push({ lineTo: leftSide[i] });
  for (let i = n - 1; i >= 0; i--) cmds.push({ lineTo: rightSide[i] });
  cmds.push({ close: {} });
  return cmds;
}

export function buildRoundedPolygonCommands(points, radius = 12) {
  if (!Array.isArray(points) || points.length < 3) {
    throw new Error("buildRoundedPolygonCommands requires at least 3 points");
  }
  const rReq = Math.max(0, Number(radius) || 0);
  const n = points.length;
  if (rReq === 0) {
    const cmds = [{ moveTo: { x: points[0].x, y: points[0].y } }];
    for (let i = 1; i < n; i++) cmds.push({ lineTo: { x: points[i].x, y: points[i].y } });
    cmds.push({ close: {} });
    return cmds;
  }

  const cmds = [];
  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n];
    const curr = points[i];
    const next = points[(i + 1) % n];

    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const len1 = Math.hypot(v1x, v1y) || 1;

    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len2 = Math.hypot(v2x, v2y) || 1;

    const r = Math.min(rReq, len1 * 0.45, len2 * 0.45);
    const pStart = { x: curr.x + (v1x / len1) * r, y: curr.y + (v1y / len1) * r };
    const pEnd = { x: curr.x + (v2x / len2) * r, y: curr.y + (v2y / len2) * r };

    if (i === 0) {
      cmds.push({ moveTo: pStart });
    } else {
      cmds.push({ lineTo: pStart });
    }
    cmds.push({ quadBezTo: { x1: curr.x, y1: curr.y, x: pEnd.x, y: pEnd.y } });
  }
  cmds.push({ close: {} });
  return cmds;
}

/**
 * Convenience helper returning a `customPaths` array entry for a smooth rounded trapezoid/funnel tier.
 * Accepts either `{ width, height, topInset, bottomInset, radius }` or `(width, height, topInset, radius)`.
 */
export function buildRoundedTrapezoidPath(arg1, heightArg, topInsetArg = 0, radiusArg = 14) {
  const opts = typeof arg1 === "object" && arg1 !== null
    ? arg1
    : { width: arg1, height: heightArg, topInset: topInsetArg, bottomInset: 0, radius: radiusArg };
  const { width, height, topInset = 0, bottomInset = 0, radius = 14 } = opts;
  const pts = [
    { x: topInset, y: 0 },
    { x: width - topInset, y: 0 },
    { x: width - bottomInset, y: height },
    { x: bottomInset, y: height },
  ];
  return {
    width,
    height,
    closed: true,
    commands: buildRoundedPolygonCommands(pts, radius),
  };
}

export function placeInRotatedFrame(parentBox, localChild) {
  const pLeft = Number(parentBox?.left ?? parentBox?.position?.left ?? 0);
  const pTop = Number(parentBox?.top ?? parentBox?.position?.top ?? 0);
  const pW = Number(parentBox?.width ?? parentBox?.position?.width ?? 0);
  const pH = Number(parentBox?.height ?? parentBox?.position?.height ?? 0);
  const pRot = Number(parentBox?.rotation ?? parentBox?.rotate ?? parentBox?.position?.rotation ?? 0);

  const cLeft = Number(localChild?.left ?? 0);
  const cTop = Number(localChild?.top ?? 0);
  const cW = Number(localChild?.width ?? 0);
  const cH = Number(localChild?.height ?? 0);
  const cRotOffset = Number(localChild?.rotationOffset ?? 0);

  const pcx = pLeft + pW / 2;
  const pcy = pTop + pH / 2;
  const dx = cLeft + cW / 2 - pW / 2;
  const dy = cTop + cH / 2 - pH / 2;

  const rad = (pRot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const wcx = pcx + dx * cos - dy * sin;
  const wcy = pcy + dx * sin + dy * cos;

  return {
    left: Number((wcx - cW / 2).toFixed(2)),
    top: Number((wcy - cH / 2).toFixed(2)),
    width: cW,
    height: cH,
    rotation: Number((pRot + cRotOffset).toFixed(2)),
  };
}

/**
 * Fix 1: Computes the axis-aligned bounding box (AABB) of a possibly rotated rectangle in slide px.
 * Compatible with BOTH `rotatedBoundingBox({ left, top, width, height, rotation })`
 * AND `rotatedBoundingBox({ left, top, width, height }, explicitRotationDeg)`.
 */
export function rotatedBoundingBox(box, explicitRotationDeg) {
  const left = Number(box?.left ?? box?.x ?? 0);
  const top = Number(box?.top ?? box?.y ?? 0);
  const width = Number(box?.width ?? box?.w ?? 0);
  const height = Number(box?.height ?? box?.h ?? 0);
  const rot = Number(explicitRotationDeg ?? box?.rotation ?? box?.rotationDeg ?? 0);
  if (!rot || Math.abs(rot % 360) < 1e-6) {
    return { left, top, right: left + width, bottom: top + height, width, height };
  }
  const cx = left + width / 2;
  const cy = top + height / 2;
  const hw = width / 2;
  const hh = height / 2;
  const rad = (rot * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const rx = hw * cos + hh * sin;
  const ry = hw * sin + hh * cos;
  return {
    left: cx - rx,
    top: cy - ry,
    right: cx + rx,
    bottom: cy + ry,
    width: rx * 2,
    height: ry * 2,
  };
}
