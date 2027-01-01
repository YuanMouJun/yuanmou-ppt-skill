/**
 * Pure Isomorphic Color Evaluator: Hex, Tailwind, OOXML Theme Scheme,
 * HSL/RGB modifiers (`lumMod`, `lumOff`, `tint`, `shade`, `alpha`),
 * ResolvedFill evaluation, and WCAG 2.1 contrast ratio.
 */

import { TAILWIND_COLORS } from '../tokens.mjs';

function lookupTailwindHex(token) {
  if (token === 'black' || token === 'white') return TAILWIND_COLORS[token];
  const m = token.match(/^([a-z]+)-(\d{2,3})$/i);
  if (!m) return null;
  const fam = TAILWIND_COLORS[m[1].toLowerCase()];
  return fam && typeof fam === 'object' ? fam[Number(m[2])] || null : null;
}

export const DEFAULT_THEME_COLORS = Object.freeze({
  dk1: '#111827',
  lt1: '#FFFFFF',
  dk2: '#1E293B',
  lt2: '#F8FAFC',
  accent1: '#2563EB',
  accent2: '#0EA5E9',
  accent3: '#10B981',
  accent4: '#F59E0B',
  accent5: '#EF4444',
  accent6: '#8B5CF6',
  hlink: '#2563EB',
  folHlink: '#7C3AED',
  bg1: '#FFFFFF',
  bg2: '#F8FAFC',
  tx1: '#111827',
  tx2: '#475569',
});

/** @param {number} n @returns {number} */
function clamp255(n) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

/** @param {number} r @param {number} g @param {number} b @returns {string} */
export function rgbToHex6(r, g, b) {
  return (
    '#' +
    clamp255(r).toString(16).padStart(2, '0') +
    clamp255(g).toString(16).padStart(2, '0') +
    clamp255(b).toString(16).padStart(2, '0')
  ).toUpperCase();
}

/** @param {string} hex @returns {{ r: number, g: number, b: number, a: number, hex6: string } | null} */
export function parseHexColor(hex) {
  const s = String(hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(s)) {
    const r = parseInt(s.slice(0, 2), 16);
    const g = parseInt(s.slice(2, 4), 16);
    const b = parseInt(s.slice(4, 6), 16);
    return { r, g, b, a: 1, hex6: `#${s.toUpperCase()}` };
  }
  if (/^[0-9a-fA-F]{8}$/.test(s)) {
    const r = parseInt(s.slice(0, 2), 16);
    const g = parseInt(s.slice(2, 4), 16);
    const b = parseInt(s.slice(4, 6), 16);
    const a = parseInt(s.slice(6, 8), 16) / 255;
    return { r, g, b, a: Math.round(a * 1000) / 1000, hex6: `#${s.slice(0, 6).toUpperCase()}` };
  }
  return null;
}

/** Convert sRGB (0..255) to HSL (h: 0..360, s: 0..1, l: 0..1). */
export function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn: h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60; break;
      case gn: h = ((bn - rn) / d + 2) * 60; break;
      case bn: h = ((rn - gn) / d + 4) * 60; break;
    }
  }
  return { h, s, l };
}

/** Convert HSL (h: 0..360, s: 0..1, l: 0..1) to sRGB (0..255). */
export function hslToRgb(h, s, l) {
  const hn = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0, g1 = 0, b1 = 0;
  if (hn < 60) [r1, g1, b1] = [c, x, 0];
  else if (hn < 120) [r1, g1, b1] = [x, c, 0];
  else if (hn < 180) [r1, g1, b1] = [0, c, x];
  else if (hn < 240) [r1, g1, b1] = [0, x, c];
  else if (hn < 300) [r1, g1, b1] = [x, 0, c];
  else [r1, g1, b1] = [c, 0, x];
  return {
    r: clamp255((r1 + m) * 255),
    g: clamp255((g1 + m) * 255),
    b: clamp255((b1 + m) * 255),
  };
}

/**
 * Apply OOXML DrawingML color transforms (`lumMod`, `lumOff`, `tint`, `shade`, `alpha`).
 * Values follow OOXML percentages in 0..1 (e.g. lumMod=0.75, alpha=0.5).
 * @param {{ r: number, g: number, b: number, a: number, hex6: string }} base
 * @param {{ lumMod?: number, lumOff?: number, tint?: number, shade?: number, alpha?: number }} mods
 */
export function applyOoxmlColorTransforms(base, mods = {}) {
  let { r, g, b, a } = base;

  if (typeof mods.lumMod === 'number' || typeof mods.lumOff === 'number') {
    const hsl = rgbToHsl(r, g, b);
    let l = hsl.l;
    if (typeof mods.lumMod === 'number') l = l * mods.lumMod;
    if (typeof mods.lumOff === 'number') l = l + mods.lumOff;
    l = Math.max(0, Math.min(1, l));
    const rgb = hslToRgb(hsl.h, hsl.s, l);
    r = rgb.r;
    g = rgb.g;
    b = rgb.b;
  }

  if (typeof mods.tint === 'number') {
    const t = Math.max(0, Math.min(1, mods.tint));
    r = clamp255(r * t + 255 * (1 - t));
    g = clamp255(g * t + 255 * (1 - t));
    b = clamp255(b * t + 255 * (1 - t));
  }

  if (typeof mods.shade === 'number') {
    const s = Math.max(0, Math.min(1, mods.shade));
    r = clamp255(r * s);
    g = clamp255(g * s);
    b = clamp255(b * s);
  }

  if (typeof mods.alpha === 'number') {
    a = Math.max(0, Math.min(1, mods.alpha));
  }

  return { r, g, b, a: Math.round(a * 1000) / 1000, hex6: rgbToHex6(r, g, b) };
}

/**
 * Resolve any Deck IR color token (`#RRGGBB`, `theme:accent1`, `slate-900`, `palette:bg`, `transparent`)
 * into an immutable RGBA object.
 * @param {string | undefined | null} token
 * @param {Record<string, string>} [themeMap]
 * @param {number} [alphaOverride]
 * @returns {{ r: number, g: number, b: number, a: number, hex6: string }}
 */
export function resolveColorToRGBA(token, themeMap = DEFAULT_THEME_COLORS, alphaOverride) {
  const raw = String(token || '').trim();
  if (!raw || raw === 'transparent' || raw === 'none') {
    return { r: 0, g: 0, b: 0, a: 0, hex6: '#000000' };
  }

  let resolved = null;
  if (raw.startsWith('#')) {
    resolved = parseHexColor(raw);
  } else if (raw.startsWith('theme:')) {
    const key = raw.slice(6);
    const mapped = themeMap[key] || DEFAULT_THEME_COLORS[key] || '#111827';
    resolved = parseHexColor(mapped);
  } else if (themeMap && Object.prototype.hasOwnProperty.call(themeMap, raw)) {
    resolved = parseHexColor(themeMap[raw]);
  } else {
    const twHex = lookupTailwindHex(raw);
    resolved = twHex ? parseHexColor(twHex) : parseHexColor(raw);
  }

  const base = resolved || { r: 17, g: 24, b: 39, a: 1, hex6: '#111827' };
  if (typeof alphaOverride === 'number') {
    return { ...base, a: Math.max(0, Math.min(1, alphaOverride)) };
  }
  return base;
}

/**
 * Evaluate a Deck IR FillSpec into a `ResolvedFill`.
 * @param {any} fill
 * @param {Record<string, string>} [themeMap]
 */
export function resolveFillSpec(fill, themeMap = DEFAULT_THEME_COLORS) {
  if (!fill || fill === 'none' || fill === 'transparent') {
    return { kind: 'none' };
  }
  if (typeof fill === 'string') {
    const color = resolveColorToRGBA(fill, themeMap);
    return color.a === 0 ? { kind: 'none' } : { kind: 'solid', color };
  }
  if (fill.type === 'none') return { kind: 'none' };
  if (fill.type === 'solid') {
    const color = resolveColorToRGBA(fill.color, themeMap, fill.alpha ?? fill.opacity);
    return { kind: 'solid', color };
  }
  if (fill.type === 'linear' || fill.type === 'radial') {
    const stops = (fill.stops || []).map((s) => ({
      pos: Math.max(0, Math.min(1, Number(s.pos) || 0)),
      color: resolveColorToRGBA(s.color, themeMap, s.alpha ?? s.opacity),
    }));
    return {
      kind: fill.type,
      angleDeg: typeof fill.angle === 'number' ? fill.angle : 90,
      stops,
    };
  }
  return { kind: 'none' };
}

/** Compute WCAG 2.1 relative luminance (0..1) of an RGBA color. */
export function relativeLuminance(c) {
  const lin = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** Compute WCAG 2.1 contrast ratio (1..21) between two colors. */
export function wcagContrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

/** Alpha-composite `fg` over opaque `bg`. */
export function compositeRgbaOver(fg, bg) {
  if (!fg) return bg;
  const a = Math.max(0, Math.min(1, fg.a ?? 1));
  const r = Math.round(fg.r * a + bg.r * (1 - a));
  const g = Math.round(fg.g * a + bg.g * (1 - a));
  const b = Math.round(fg.b * a + bg.b * (1 - a));
  return { r, g, b, a: 1, hex6: rgbToHex6(r, g, b) };
}

/** Interpolate sorted gradient stops at normalized position `t` in [0..1]. */
export function interpolateGradientStops(stops, t) {
  if (!Array.isArray(stops) || stops.length === 0) return null;
  const sorted = [...stops].sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0));
  const clamped = Math.max(0, Math.min(1, t));
  if (clamped <= (sorted[0].pos ?? 0)) return sorted[0].color;
  const last = sorted[sorted.length - 1];
  if (clamped >= (last.pos ?? 1)) return last.color;
  for (let i = 0; i < sorted.length - 1; i++) {
    const s0 = sorted[i];
    const s1 = sorted[i + 1];
    const p0 = s0.pos ?? 0;
    const p1 = s1.pos ?? 1;
    if (clamped >= p0 && clamped <= p1) {
      const span = Math.max(1e-6, p1 - p0);
      const u = (clamped - p0) / span;
      const r = Math.round(s0.color.r + (s1.color.r - s0.color.r) * u);
      const g = Math.round(s0.color.g + (s1.color.g - s0.color.g) * u);
      const b = Math.round(s0.color.b + (s1.color.b - s0.color.b) * u);
      const a = Math.round(((s0.color.a ?? 1) + ((s1.color.a ?? 1) - (s0.color.a ?? 1)) * u) * 1000) / 1000;
      return { r, g, b, a, hex6: rgbToHex6(r, g, b) };
    }
  }
  return last.color;
}

/**
 * Single-source fill sampler at canvas point `(ptX, ptY)` inside `bgBox`, matching `ooxml.mjs` CSS angle semantics
 * (`angleDeg=90` left-to-right, `180` top-to-bottom, `0` bottom-to-top).
 */
export function sampleFillAtPoint(fill, bgBox, ptX, ptY) {
  if (!fill || fill.kind === 'none') return null;
  if (fill.kind === 'solid') return fill.color || null;
  if (fill.kind === 'linear' && fill.stops?.length) {
    if (!bgBox || !(bgBox.wPx > 0) || !(bgBox.hPx > 0)) {
      return interpolateGradientStops(fill.stops, 0.5);
    }
    const cx = bgBox.xPx + bgBox.wPx / 2;
    const cy = bgBox.yPx + bgBox.hPx / 2;
    const hw = bgBox.wPx / 2;
    const hh = bgBox.hPx / 2;
    const theta = ((fill.angleDeg ?? 90) * Math.PI) / 180;
    const ux = Math.sin(theta);
    const uy = -Math.cos(theta);
    const proj = (ptX - cx) * ux + (ptY - cy) * uy;
    const maxProj = Math.abs(ux) * hw + Math.abs(uy) * hh;
    const t = maxProj > 1e-6 ? 0.5 + proj / (2 * maxProj) : 0.5;
    return interpolateGradientStops(fill.stops, t);
  }
  if (fill.kind === 'radial' && fill.stops?.length) {
    if (!bgBox || !(bgBox.wPx > 0) || !(bgBox.hPx > 0)) {
      return interpolateGradientStops(fill.stops, 0.5);
    }
    const cx = bgBox.xPx + bgBox.wPx / 2;
    const cy = bgBox.yPx + bgBox.hPx / 2;
    const dx = (ptX - cx) / Math.max(1, bgBox.wPx / 2);
    const dy = (ptY - cy) / Math.max(1, bgBox.hPx / 2);
    return interpolateGradientStops(fill.stops, Math.min(1, Math.hypot(dx, dy)));
  }
  return null;
}

/**
 * Evaluate restrained light & dark ladders against an array of sampled background surfaces,
 * picking the most restrained color achieving `minRatio` across ALL sample points (ADR-041).
 * Never relies on an arbitrary luminance cutoff like `L < 0.32`.
 */
export function pickRestrainedContrastColor(surfaces, {
  minRatio = 3.5,
  lightLadder = ['#E2E8F0', '#F8FAFC', '#FFFFFF'],
  darkLadder = ['#64748B', '#334155', '#1E293B', '#0F172A'],
} = {}) {
  const list = Array.isArray(surfaces) && surfaces.length > 0
    ? surfaces
    : [{ r: 255, g: 255, b: 255, a: 1, hex6: '#FFFFFF' }];
  const worstRatioFor = (hex) => {
    const fg = parseHexColor(hex);
    let minR = Infinity;
    for (const s of list) {
      const r = wcagContrastRatio(fg, s);
      if (r < minR) minR = r;
    }
    return minR;
  };
  const evalLadder = (ladder) => {
    let bestHex = ladder[ladder.length - 1];
    let bestRatio = -1;
    for (let i = 0; i < ladder.length; i++) {
      const ratio = worstRatioFor(ladder[i]);
      if (ratio >= minRatio) {
        return { hex: ladder[i], ratio, stepIdx: i, passed: true };
      }
      if (ratio > bestRatio) {
        bestRatio = ratio;
        bestHex = ladder[i];
      }
    }
    return { hex: bestHex, ratio: bestRatio, stepIdx: ladder.length - 1, passed: false };
  };
  const lightRes = evalLadder(lightLadder);
  const darkRes = evalLadder(darkLadder);
  if (lightRes.passed && !darkRes.passed) return lightRes.hex;
  if (darkRes.passed && !lightRes.passed) return darkRes.hex;
  if (lightRes.passed && darkRes.passed) {
    // Both ladders pass — choose the more restrained step, tie-breaking by WCAG inflection L=0.1791
    if (lightRes.stepIdx !== darkRes.stepIdx) {
      return lightRes.stepIdx < darkRes.stepIdx ? lightRes.hex : darkRes.hex;
    }
    const avgL = list.reduce((acc, s) => acc + relativeLuminance(s), 0) / list.length;
    return avgL < 0.1791 ? lightRes.hex : darkRes.hex;
  }
  return lightRes.ratio >= darkRes.ratio ? lightRes.hex : darkRes.hex;
}
