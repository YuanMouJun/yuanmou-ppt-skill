/**
 * Backend B: <400-line Pure Isomorphic `Resolved SceneGraph -> Standard SVG` Renderer.
 *
 * Used for:
 *   1. Tier-2 lightweight visual fallback when LibreOffice is unavailable
 *      (explicitly marked `[Tier-2 APPROXIMATE-PREVIEW]`).
 *   2. Future 60fps Web visual canvas rendering directly in browsers.
 *
 * Zero `node:*`, zero `Buffer`, zero npm dependencies.
 */

import { escapeXmlAttr, escapeXmlText } from '../xml/ast.mjs';
import { bytesToBase64 } from '../util/bytes.mjs';

function rgbaCss(c) {
  if (!c) return 'none';
  return c.a >= 0.999 ? c.hex6 : `rgba(${c.r},${c.g},${c.b},${c.a})`;
}

function pathCommandsToD(cmds) {
  return cmds
    .map((c) => (c.op === 'Z' ? 'Z' : `${c.op}${c.coords.join(' ')}`))
    .join(' ');
}

function buildFillAttr(fill, idPrefix, defs) {
  if (!fill || fill.kind === 'none') return 'none';
  if (fill.kind === 'solid') return rgbaCss(fill.color);
  const gradId = `${idPrefix}_grad`;
  const stops = (fill.stops || [])
    .map(
      (s) =>
        `<stop offset="${Math.round(s.pos * 100)}%" stop-color="${s.color.hex6}" stop-opacity="${s.color.a}"/>`,
    )
    .join('');

  if (fill.kind === 'radial') {
    defs.push(`<radialGradient id="${gradId}" cx="50%" cy="50%" r="50%">${stops}</radialGradient>`);
  } else {
    const rad = (((fill.angleDeg ?? 90) - 90) * Math.PI) / 180;
    const x1 = Math.round((50 - Math.cos(rad) * 50) * 10) / 10;
    const y1 = Math.round((50 - Math.sin(rad) * 50) * 10) / 10;
    const x2 = Math.round((50 + Math.cos(rad) * 50) * 10) / 10;
    const y2 = Math.round((50 + Math.sin(rad) * 50) * 10) / 10;
    defs.push(
      `<linearGradient id="${gradId}" x1="${x1}%" y1="${y1}%" x2="${x2}%" y2="${y2}%">${stops}</linearGradient>`,
    );
  }
  return `url(#${gradId})`;
}

function strokeAttrs(stroke) {
  if (!stroke) return 'stroke="none"';
  const dash =
    stroke.dash === 'dash'
      ? ' stroke-dasharray="6,4"'
      : stroke.dash === 'dot'
        ? ' stroke-dasharray="2,3"'
        : stroke.dash === 'dashDot'
          ? ' stroke-dasharray="6,3,2,3"'
          : '';
  const cap = stroke.lineCap ? ` stroke-linecap="${escapeXmlAttr(stroke.lineCap)}"` : '';
  const join = stroke.lineJoin ? ` stroke-linejoin="${escapeXmlAttr(stroke.lineJoin)}"` : '';
  return `stroke="${rgbaCss(stroke.color)}" stroke-width="${stroke.widthPx}"${dash}${cap}${join}`;
}

function renderTextLayoutSvg(textLayout) {
  if (!textLayout || !textLayout.lines) return '';
  const out = [];
  for (const line of textLayout.lines) {
    for (const run of line.runs) {
      if (!run.text) continue;
      const fontPx = Math.round(run.fontSizePt * (96 / 72) * 100) / 100;
      const weight = typeof run.fontWeight === 'number' ? String(run.fontWeight) : (run.bold ? '700' : '400');
      const style = run.italic ? 'italic' : 'normal';
      const decoParts = [];
      if (run.underline) decoParts.push('underline');
      if (run.strike) decoParts.push('line-through');
      const deco = decoParts.length > 0 ? ` text-decoration="${decoParts.join(' ')}"` : '';
      const displayText = run.cap === 'all' ? run.text.toUpperCase() : run.text;
      if (run.highlight && run.highlight.a > 0) {
        const hlY = line.yBaselinePx - fontPx * 0.85;
        const hlH = fontPx * 1.1;
        out.push(`<rect x="${run.xPx.toFixed(1)}" y="${hlY.toFixed(1)}" width="${Math.max(2, run.widthPx).toFixed(1)}" height="${hlH.toFixed(1)}" rx="2" fill="${rgbaCss(run.highlight)}"/>`);
      }
      const family = escapeXmlAttr(`${run.fontFamily}, ${run.fontFamilyEA}, sans-serif`);
      out.push(
        `<text x="${run.xPx.toFixed(1)}" y="${line.yBaselinePx.toFixed(1)}" font-family="${family}" font-size="${fontPx}" font-weight="${weight}" font-style="${style}" fill="${rgbaCss(run.color)}"${deco}>${escapeXmlText(displayText)}</text>`,
      );
    }
  }
  return out.join('');
}

function renderChartSvg(node) {
  const { box, chartType, categories, series } = node;
  const padL = 42, padR = 16, padT = 18, padB = 30;
  const cw = Math.max(20, box.wPx - padL - padR);
  const ch = Math.max(20, box.hPx - padT - padB);
  const ox = box.xPx + padL;
  const oy = box.yPx + padT;
  const out = [`<rect x="${box.xPx}" y="${box.yPx}" width="${box.wPx}" height="${box.hPx}" fill="none" stroke="#E2E8F0" stroke-width="1"/>`];

  if (chartType === 'pie' || chartType === 'doughnut') {
    const cx = box.xPx + box.wPx / 2;
    const cy = box.yPx + box.hPx / 2;
    const r = Math.min(box.wPx, box.hPx) * 0.38;
    const vals = series[0]?.values || [];
    const total = vals.reduce((a, b) => a + Math.max(0, b), 0) || 1;
    const fallbackPalette = ['#2563EB', '#0EA5E9', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6'];
    let angle = -Math.PI / 2;
    vals.forEach((v, idx) => {
      const slice = (Math.max(0, v) / total) * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(angle + slice);
      const y2 = cy + r * Math.sin(angle + slice);
      const large = slice > Math.PI ? 1 : 0;
      const color = Array.isArray(node.sliceColors) && node.sliceColors[idx]
        ? rgbaCss(node.sliceColors[idx])
        : fallbackPalette[idx % fallbackPalette.length];
      out.push(`<path d="M${cx} ${cy} L${x1.toFixed(1)} ${y1.toFixed(1)} A${r} ${r} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${color}"/>`);
      angle += slice;
    });
    if (chartType === 'doughnut') {
      const holeRatio = Math.max(0.1, Math.min(0.85, (Number(node.holeSize) || 55) / 100));
      out.push(`<circle cx="${cx}" cy="${cy}" r="${(r * holeRatio).toFixed(1)}" fill="#FFFFFF"/>`);
    }
    return out.join('');
  }

  const allVals = series.flatMap((s) => s.values);
  const maxVal = Math.max(1, ...allVals);
  const nCats = Math.max(1, categories.length);
  const nSer = Math.max(1, series.length);

  // Baseline axis
  out.push(`<line x1="${ox}" y1="${oy + ch}" x2="${ox + cw}" y2="${oy + ch}" stroke="#94A3B8" stroke-width="1"/>`);

  if (chartType === 'line' || chartType === 'area') {
    const stepX = nCats > 1 ? cw / (nCats - 1) : cw;
    for (const s of series) {
      const pts = s.values.map((v, i) => [ox + i * stepX, oy + ch - (Math.max(0, v) / maxVal) * ch]);
      const d = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
      if (chartType === 'area' && pts.length > 1) {
        const areaD = `${d} L${pts[pts.length - 1][0].toFixed(1)} ${(oy + ch).toFixed(1)} L${pts[0][0].toFixed(1)} ${(oy + ch).toFixed(1)} Z`;
        out.push(`<path d="${areaD}" fill="${rgbaCss({ ...s.color, a: 0.2 })}" stroke="none"/>`);
      }
      out.push(`<path d="${d}" fill="none" stroke="${rgbaCss(s.color)}" stroke-width="2.5"/>`);
    }
  } else {
    const groupW = cw / nCats;
    const barW = Math.max(4, (groupW * 0.72) / nSer);
    for (let c = 0; c < nCats; c++) {
      for (let sIdx = 0; sIdx < nSer; sIdx++) {
        const v = Math.max(0, series[sIdx].values[c] || 0);
        const bh = (v / maxVal) * ch;
        const bx = ox + c * groupW + groupW * 0.14 + sIdx * barW;
        const by = oy + ch - bh;
        out.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${(barW - 2).toFixed(1)}" height="${bh.toFixed(1)}" fill="${rgbaCss(series[sIdx].color)}"/>`);
      }
      out.push(`<text x="${(ox + c * groupW + groupW / 2).toFixed(1)}" y="${(oy + ch + 16).toFixed(1)}" text-anchor="middle" font-size="11" fill="#475569">${escapeXmlText(categories[c] || '')}</text>`);
    }
  }
  return out.join('');
}

/**
 * Render a single `ResolvedSlide` into a standalone standard SVG string.
 * @param {any} slide
 * @param {{ widthPx: number, heightPx: number, tier2Watermark?: boolean, mediaAssets?: Map<string, { bytes: Uint8Array, contentType: string, hash: string }> }} opts
 * @returns {string}
 */
export function renderSlideToSvg(slide, opts) {
  const w = opts.widthPx ?? 1280;
  const h = opts.heightPx ?? 720;
  /** @type {string[]} */
  const defs = [];
  /** @type {string[]} */
  const body = [];

  // Hash-indexed media lookup for inline SVG data URIs
  /** @type {Map<string, { bytes: Uint8Array, contentType: string }>} */
  const mediaByHash = new Map();
  if (opts.mediaAssets) {
    for (const asset of opts.mediaAssets.values()) {
      if (asset?.hash && asset?.bytes) mediaByHash.set(asset.hash, asset);
    }
  }

  // Slide background
  const bgFill = buildFillAttr(slide.background, `s${slide.slideIndex}_bg`, defs);
  body.push(`<rect x="0" y="0" width="${w}" height="${h}" fill="${bgFill}"/>`);

  for (let i = 0; i < slide.nodes.length; i++) {
    const n = slide.nodes[i];
    const b = n.box;
    const prefix = `s${slide.slideIndex}_n${i}`;
    const cx = (b.xPx + b.wPx / 2).toFixed(1);
    const cy = (b.yPx + b.hPx / 2).toFixed(1);
    const xformParts = [];
    if (b.rotationDeg) xformParts.push(`rotate(${b.rotationDeg} ${cx} ${cy})`);
    if (b.flipH || b.flipV) {
      xformParts.push(`translate(${cx} ${cy}) scale(${b.flipH ? -1 : 1} ${b.flipV ? -1 : 1}) translate(-${cx} -${cy})`);
    }
    const rot = xformParts.length > 0 ? ` transform="${xformParts.join(' ')}"` : '';

    body.push(`<g data-id="${escapeXmlAttr(n.id)}"${rot}>`);

    if (n.kind === 'shape') {
      const fill = buildFillAttr(n.fill, prefix, defs);
      const st = strokeAttrs(n.stroke);
      const pLower = String(n.preset || 'rect').toLowerCase();
      if (n.customPath && n.customPath.length > 0) {
        body.push(`<g transform="translate(${b.xPx},${b.yPx})"><path d="${pathCommandsToD(n.customPath)}" fill="${fill}" ${st}/></g>`);
      } else if (pLower === 'ellipse' || pLower === 'oval') {
        body.push(`<ellipse cx="${b.xPx + b.wPx / 2}" cy="${b.yPx + b.hPx / 2}" rx="${b.wPx / 2}" ry="${b.hPx / 2}" fill="${fill}" ${st}/>`);
      } else if (pLower === 'triangle') {
        const pts = `${b.xPx + b.wPx / 2},${b.yPx} ${b.xPx + b.wPx},${b.yPx + b.hPx} ${b.xPx},${b.yPx + b.hPx}`;
        body.push(`<polygon points="${pts}" fill="${fill}" ${st}/>`);
      } else if (pLower === 'trapezoid') {
        const inset = b.wPx * 0.16;
        const pts = `${b.xPx + inset},${b.yPx} ${b.xPx + b.wPx - inset},${b.yPx} ${b.xPx + b.wPx},${b.yPx + b.hPx} ${b.xPx},${b.yPx + b.hPx}`;
        body.push(`<polygon points="${pts}" fill="${fill}" ${st}/>`);
      } else if (pLower === 'line') {
        const yMid = b.yPx + b.hPx / 2;
        const xMid = b.xPx + b.wPx / 2;
        if (b.hPx <= b.wPx) {
          body.push(`<line x1="${b.xPx}" y1="${yMid}" x2="${b.xPx + b.wPx}" y2="${yMid}" ${st}/>`);
        } else {
          body.push(`<line x1="${xMid}" y1="${b.yPx}" x2="${xMid}" y2="${b.yPx + b.hPx}" ${st}/>`);
        }
      } else if (pLower === 'diamond') {
        const pts = `${b.xPx + b.wPx / 2},${b.yPx} ${b.xPx + b.wPx},${b.yPx + b.hPx / 2} ${b.xPx + b.wPx / 2},${b.yPx + b.hPx} ${b.xPx},${b.yPx + b.hPx / 2}`;
        body.push(`<polygon points="${pts}" fill="${fill}" ${st}/>`);
      } else if (pLower === 'chevron' || pLower === 'homeplate') {
        const tip = Math.min(b.wPx * 0.25, b.hPx * 0.5);
        const pts = pLower === 'chevron'
          ? `${b.xPx},${b.yPx} ${b.xPx + b.wPx - tip},${b.yPx} ${b.xPx + b.wPx},${b.yPx + b.hPx / 2} ${b.xPx + b.wPx - tip},${b.yPx + b.hPx} ${b.xPx},${b.yPx + b.hPx} ${b.xPx + tip},${b.yPx + b.hPx / 2}`
          : `${b.xPx},${b.yPx} ${b.xPx + b.wPx - tip},${b.yPx} ${b.xPx + b.wPx},${b.yPx + b.hPx / 2} ${b.xPx + b.wPx - tip},${b.yPx + b.hPx} ${b.xPx},${b.yPx + b.hPx}`;
        body.push(`<polygon points="${pts}" fill="${fill}" ${st}/>`);
      } else {
        const rx = n.radiusPx > 0 ? ` rx="${n.radiusPx}" ry="${n.radiusPx}"` : '';
        body.push(`<rect x="${b.xPx}" y="${b.yPx}" width="${b.wPx}" height="${b.hPx}"${rx} fill="${fill}" ${st}/>`);
      }
      if (n.text) body.push(renderTextLayoutSvg(n.text));
    } else if (n.kind === 'textbox') {
      if (n.text) body.push(renderTextLayoutSvg(n.text));
    } else if (n.kind === 'svgPath') {
      const fill = buildFillAttr(n.fill, prefix, defs);
      const st = strokeAttrs(n.stroke);
      body.push(`<g transform="translate(${b.xPx},${b.yPx})"><path d="${pathCommandsToD(n.commands)}" fill="${fill}" ${st}/></g>`);
    } else if (n.kind === 'connector') {
      const st = strokeAttrs(n.stroke);
      const col = rgbaCss(n.stroke?.color || { r: 100, g: 116, b: 139, a: 1, hex6: '#64748B' });
      let markerAttrs = '';
      if (n.tailEnd && n.tailEnd !== 'none') {
        const mid = `${prefix}_arr_end`;
        defs.push(`<marker id="${mid}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="${col}"/></marker>`);
        markerAttrs += ` marker-end="url(#${mid})"`;
      }
      if (n.headEnd && n.headEnd !== 'none') {
        const mid = `${prefix}_arr_start`;
        defs.push(`<marker id="${mid}" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 10 1 L 0 5 L 10 9 z" fill="${col}"/></marker>`);
        markerAttrs += ` marker-start="url(#${mid})"`;
      }
      const cType = String(n.connectorType || '');
      if (cType.includes('bent') || cType.includes('elbow')) {
        const mx = ((n.fromPx.x + n.toPx.x) / 2).toFixed(1);
        const pts = `${n.fromPx.x},${n.fromPx.y} ${mx},${n.fromPx.y} ${mx},${n.toPx.y} ${n.toPx.x},${n.toPx.y}`;
        body.push(`<polyline points="${pts}" fill="none" ${st}${markerAttrs}/>`);
      } else {
        body.push(`<line x1="${n.fromPx.x}" y1="${n.fromPx.y}" x2="${n.toPx.x}" y2="${n.toPx.y}" ${st}${markerAttrs}/>`);
      }
    } else if (n.kind === 'image') {
      const asset = mediaByHash.get(n.mediaHash);
      if (asset) {
        const uri = `data:${asset.contentType};base64,${bytesToBase64(asset.bytes)}`;
        body.push(`<image x="${b.xPx}" y="${b.yPx}" width="${b.wPx}" height="${b.hPx}" href="${uri}" preserveAspectRatio="xMidYMid slice" opacity="${n.alpha}"/>`);
      } else {
        body.push(`<rect x="${b.xPx}" y="${b.yPx}" width="${b.wPx}" height="${b.hPx}" fill="#E2E8F0" stroke="#94A3B8" stroke-width="1"/>`);
      }
    } else if (n.kind === 'table') {
      const bColor = rgbaCss(n.borderColor);
      for (const cell of n.cells) {
        const cf = buildFillAttr(cell.fill, `${prefix}_r${cell.row}_c${cell.col}`, defs);
        body.push(`<rect x="${cell.box.xPx}" y="${cell.box.yPx}" width="${cell.box.wPx}" height="${cell.box.hPx}" fill="${cf}" stroke="${bColor}" stroke-width="${n.borderWidthPx}"/>`);
        if (cell.text) body.push(renderTextLayoutSvg(cell.text));
      }
    } else if (n.kind === 'chart') {
      body.push(renderChartSvg(n));
    }

    body.push('</g>');
  }

  if (opts.tier2Watermark) {
    body.push(
      `<g data-tier2-badge="true">` +
      `<rect x="${w - 270}" y="8" width="262" height="24" rx="4" fill="rgba(15,23,42,0.78)"/>` +
      `<text x="${w - 139}" y="24" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="600" fill="#F8FAFC">[Tier-2 APPROXIMATE-PREVIEW]</text>` +
      `</g>`,
    );
  }

  const defsBlock = defs.length > 0 ? `<defs>${defs.join('')}</defs>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${defsBlock}${body.join('')}</svg>`;
}

/**
 * Render all slides in a `ResolvedDeck` to SVG strings.
 * @param {any} resolvedDeck
 * @param {{ tier2Watermark?: boolean, mediaAssets?: Map<string, any> }} [opts]
 * @returns {string[]}
 */
export function renderDeckToSvgs(resolvedDeck, opts = {}) {
  return resolvedDeck.slides.map((slide) =>
    renderSlideToSvg(slide, {
      widthPx: resolvedDeck.widthPx,
      heightPx: resolvedDeck.heightPx,
      tier2Watermark: Boolean(opts.tier2Watermark),
      mediaAssets: opts.mediaAssets,
    }),
  );
}
