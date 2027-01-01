/**
 * 11 Deterministic Code Hard Gates (Pure Browser-Isomorphic In-Memory QA Engine — v2.0.0-rc.1).
 *
 * Calibrated Gates:
 *   - G01: Required OPC parts, every `.rels` internal target exists, unique positive `<p:cNvPr id>`,
 *          no ghost `<p:style><a:effectRef idx="2"/>`, no broken/empty `ppt/fonts/*.fntdata`.
 *   - G02: XML well-formedness.
 *   - G03: ECMA-376 strict child element ordering.
 *   - G04: Rotated AABB canvas bounds check.
 *   - G05: Inscribed-width text overflow + min font size (<9pt fail, 9–11.9pt warn, excl. footer/pageNum) — incl. ALL table cells.
 *   - G06: >=20pt headline single-char orphan wrap.
 *   - G07: Pairwise collision across ALL content nodes (shapes with text, textboxes, tables, charts),
 *          excluding valid parent-child containment & backdrop layers.
 *   - G08: Scan ALL lines & ALL runs (incl. ALL table cells); fail < 2.8:1 (2.8–4.5:1 warn on small text).
 *   - G09: Any filled/gradient non-text shape (<45% canvas area, excl. fill:none) overlaid by unfilled textbox covering >=65% of textbox area -> fail.
 *   - G10: Hierarchical elastic geometry lock (rigid <=0.5px with graft affine compensation; elastic text <=32px X / <=20px Y).
 *   - G11: Bilingual Anti-Slop + CN/EN placeholder regex (incl. ALL table cells) + full-slide dead-image / <12pt thin-PNG cheat + table/chart consistency + decoupled pageType topology.
 *
 * Zero `node:*`, zero `Buffer`, zero regex-based XML parsing.
 */

import { parseXml, validateChildOrder, findAll, findChild } from '../xml/ast.mjs';
import { readZip } from '../zip/zip.mjs';
import { utf8Decode } from '../util/bytes.mjs';
import { wcagContrastRatio, sampleFillAtPoint, compositeRgbaOver } from '../color/eval.mjs';
import { computeLibreOfficeEffectiveOverflowPx } from '../font/metrics.mjs';
import { evaluateParallelTopology } from '../ir/validator.mjs';

export const PLACEHOLDER_LEAK_RE = /\[(?:待补|待补充|待填|待填入|待确认|TBD|TODO)[^\]]*\]|【(?:待补|待补充|待填|待填入|待确认|TBD|TODO)[^】]*】|待填入|待补数据|实拍待补|待客户确认|待确认数据|待补充|\[Insert\b|Lorem ipsum|\bTODO\b|\bXXX\b| {6,}/i;

/**
 * Shared single-source authorized-gap exemption matcher (ADR-063).
 * Used identically by `pptx-core` G11 hard gate and `m4-copy` Stage 3B `validate-copy`.
 */
export function isAuthorizedGapText(text, authorizedGaps = [], { pageId = null, slideIndex = null, slot = null } = {}) {
  const gapList = Array.isArray(authorizedGaps) ? authorizedGaps : [];
  if (gapList.length === 0) return false;
  const sText = String(text || '');
  const slidePageId = pageId != null ? String(pageId) : null;
  const slideIdxStr = slideIndex != null ? String(slideIndex) : null;
  const normSlot = slot ? (String(slot).startsWith('slot:') ? String(slot) : `slot:${slot}`) : null;
  for (const g of gapList) {
    if (typeof g === 'string') {
      const s = g.trim();
      if (!s) continue;
      if (sText.includes(s)) return true;
      if (normSlot && (s === normSlot || `slot:${s}` === normSlot)) return true;
    } else if (g && typeof g === 'object') {
      const targetSlide = g.pageId ?? g.slideId;
      if (targetSlide != null && String(targetSlide) !== slidePageId && String(targetSlide) !== slideIdxStr) {
        continue;
      }
      if (g.slot && normSlot) {
        const gs = String(g.slot).trim();
        if (gs === normSlot || `slot:${gs}` === normSlot) return true;
      }
      const tok = g.token || g.marker || g.field || g.text || '';
      if (tok && sText.includes(String(tok))) return true;
    }
  }
  return false;
}

const ANTI_SLOP_PATTERNS = [
  // Chinese AI-slop clichés
  /不是[^。！？\n]{1,24}而是/,
  /深度赋能|全面赋能|双向赋能/,
  /生态闭环|闭环生态/,
  /核心抓手/,
  /打出组合拳/,
  /底层逻辑重构/,
  /开启新篇章|重塑新格局/,
  /——[^\n]{1,40}——/,
  /\S+\s+•\s+\S+\s+•\s+\S+/,
  // English AI-slop clichés
  /\bnot just\b[^.!?\n]{1,40}\bbut (?:also|rather)\b/i,
  /\bgame-?changer\b/i,
  /\bparadigm shift\b/i,
  /\bsynergistic ecosystem\b/i,
  /\bdelve into\b/i,
  /\brich tapestry\b/i,
  /\btestament to\b/i,
];

function boxIntersectionArea(a, b) {
  const x1 = Math.max(a.minX, b.minX);
  const y1 = Math.max(a.minY, b.minY);
  const x2 = Math.min(a.maxX, b.maxX);
  const y2 = Math.min(a.maxY, b.maxY);
  if (x2 <= x1 || y2 <= y1) return 0;
  return (x2 - x1) * (y2 - y1);
}

function resolveOpcTargetForGate(relsPartPath, target) {
  if (!target || target.startsWith('http://') || target.startsWith('https://') || target.startsWith('mailto:')) {
    return null;
  }
  const clean = target.split('#')[0];
  if (clean.startsWith('/')) return clean.slice(1);
  const ownerDir = relsPartPath.replace(/(^|\/)_rels\/[^/]*\.rels$/, '');
  const baseParts = ownerDir ? ownerDir.split('/') : [];
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') baseParts.pop();
    else baseParts.push(seg);
  }
  return baseParts.join('/');
}

function isFooterOrPageNum(node) {
  if (node.role === 'footer' || node.role === 'pageNum' || node.role === 'footnote') return true;
  const key = `${node.slot || ''} ${node.id || ''}`.toLowerCase();
  return /footer|page_?num|footnote|source_?note|disclaimer/.test(key);
}

function compositeSurfaceColor(fill, slideBgColor, bgBox = null, pt = null) {
  if (!fill) return slideBgColor;
  if (fill.kind === 'solid' && fill.color && fill.color.a >= 0.4) {
    return compositeRgbaOver(fill.color, slideBgColor);
  }
  if ((fill.kind === 'linear' || fill.kind === 'radial') && fill.stops?.length) {
    if (pt && bgBox) {
      const sampled = sampleFillAtPoint(fill, bgBox, pt.x, pt.y);
      if (sampled) return compositeRgbaOver(sampled, slideBgColor);
    }
    const stops = fill.stops;
    const avgR = stops.reduce((s, st) => s + st.color.r * st.color.a + slideBgColor.r * (1 - st.color.a), 0) / stops.length;
    const avgG = stops.reduce((s, st) => s + st.color.g * st.color.a + slideBgColor.g * (1 - st.color.a), 0) / stops.length;
    const avgB = stops.reduce((s, st) => s + st.color.b * st.color.a + slideBgColor.b * (1 - st.color.a), 0) / stops.length;
    return { r: Math.round(avgR), g: Math.round(avgG), b: Math.round(avgB), a: 1, hex6: stops[0].color.hex6 };
  }
  return slideBgColor;
}

function hasVisibleFillForGate(node) {
  if (!node?.fill || node.fill.kind === 'none') return false;
  if (node.fill.kind === 'solid') return Boolean(node.fill.color && node.fill.color.a >= 0.4);
  if (node.fill.kind === 'linear' || node.fill.kind === 'radial') return Boolean(node.fill.stops?.length);
  return false;
}

function computeTextSamplePoints(node) {
  const bx = node.box?.xPx ?? 0;
  const by = node.box?.yPx ?? 0;
  const bw = node.box?.wPx ?? 0;
  const bh = node.box?.hPx ?? 0;
  const fallbackY = by + bh / 2;
  const lines = node.text?.lines;
  if (!Array.isArray(lines) || lines.length === 0) {
    return [{ x: bx + bw / 2, y: fallbackY }];
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const cb = node.text.contentBoxPx || { x: bx, y: by, w: bw, h: bh };
  for (const line of lines) {
    const lw = typeof line.widthPx === 'number' && line.widthPx > 0 ? Math.min(cb.w, line.widthPx) : cb.w;
    const align = line.align || 'left';
    const lx = align === 'center'
      ? cb.x + Math.max(0, (cb.w - lw) / 2)
      : (align === 'right' ? cb.x + Math.max(0, cb.w - lw) : cb.x);
    const lyTop = typeof line.yBaselinePx === 'number' ? line.yBaselinePx - (line.lineHeightPx || 14) * 0.78 : cb.y;
    const lyBot = typeof line.yBaselinePx === 'number' ? line.yBaselinePx + (line.lineHeightPx || 14) * 0.22 : cb.y + cb.h;
    if (lx < minX) minX = lx;
    if (lx + lw > maxX) maxX = lx + lw;
    if (lyTop < minY) minY = lyTop;
    if (lyBot > maxY) maxY = lyBot;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || maxX <= minX) {
    return [{ x: bx + bw / 2, y: fallbackY }];
  }
  const midY = Number.isFinite(minY) && Number.isFinite(maxY) ? (minY + maxY) / 2 : fallbackY;
  const spanW = maxX - minX;
  if (spanW <= 24) return [{ x: (minX + maxX) / 2, y: midY }];
  return [
    { x: minX + spanW * 0.1, y: midY },
    { x: minX + spanW * 0.5, y: midY },
    { x: minX + spanW * 0.9, y: midY },
  ];
}

function isGhostOrWatermarkTextNode(node, slideBgColor) {
  if (!node?.text?.lines?.length) return true;
  if (node.role === 'decor' || Math.abs(node.box?.rotation || 0) > 1) return true;
  const runs = [];
  for (const ln of node.text.lines) {
    for (const r of ln.runs || []) {
      if (r.text && r.text.trim()) runs.push(r);
    }
  }
  if (runs.length === 0) return true;
  if (runs.every((r) => (r.color?.a ?? 1) <= 0.35)) return true;
  const txt = runs.map((r) => r.text).join('').trim();
  const maxPt = runs.reduce((m, r) => Math.max(m, r.fontSizePt || 0), 0);
  if (txt.length <= 4 && maxPt >= 48 && slideBgColor) {
    const minRatio = runs.reduce((m, r) => Math.min(m, wcagContrastRatio(r.color, slideBgColor)), Infinity);
    if (minRatio < 2.2) return true;
  }
  return false;
}

function computeRenderedTextInkBox(node) {
  const lines = node?.text?.lines;
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const cb = node.text.contentBoxPx || { x: node.box?.xPx ?? 0, y: node.box?.yPx ?? 0, w: node.box?.wPx ?? 0, h: node.box?.hPx ?? 0 };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const ln of lines) {
    const nonEmpty = (ln.runs || []).filter((r) => r.text && r.text.trim());
    if (nonEmpty.length === 0) continue;
    const maxFontPx = nonEmpty.reduce((m, r) => Math.max(m, (r.fontSizePt || 14) * (96 / 72)), 0) || ln.lineHeightPx || 14;
    const lw = typeof ln.widthPx === 'number' && ln.widthPx > 0 ? Math.min(cb.w, ln.widthPx) : cb.w;
    const lx = ln.align === 'center' ? cb.x + Math.max(0, (cb.w - lw) / 2) : (ln.align === 'right' ? cb.x + Math.max(0, cb.w - lw) : cb.x);
    const lyTop = typeof ln.yBaselinePx === 'number' ? ln.yBaselinePx - maxFontPx * 0.80 : cb.y;
    const lyBot = typeof ln.yBaselinePx === 'number' ? ln.yBaselinePx + maxFontPx * 0.22 : cb.y + cb.h;
    if (lx < minX) minX = lx;
    if (lx + lw > maxX) maxX = lx + lw;
    if (lyTop < minY) minY = lyTop;
    if (lyBot > maxY) maxY = lyBot;
  }
  return (Number.isFinite(minX) && maxX > minX && maxY > minY) ? { minX, maxX, minY, maxY } : null;
}

/**
 * Shared G07 & H01 pairwise content-node collision check (ADR-046):
 * checks both static AABB (>15%, excl. container containment) AND rendered text ink overlap
 * (catches large headlines spilling downward onto subtitles even when static AABB overlap <= 15%).
 */
function checkContentNodeCollisions(contentNodes, sTag, slideBgColor, targetList) {
  for (let i = 0; i < contentNodes.length; i++) {
    for (let j = i + 1; j < contentNodes.length; j++) {
      const a = contentNodes[i];
      const b = contentNodes[j];
      const areaA = a.box.wPx * a.box.hPx;
      const areaB = b.box.wPx * b.box.hPx;
      const minArea = Math.min(areaA, areaB);
      if (minArea > 0) {
        const inter = boxIntersectionArea(a.box.aabbPx, b.box.aabbPx);
        if (inter > 0) {
          const overlapRatio = inter / minArea;
          const isContainerContainment = overlapRatio >= 0.85 && Math.max(areaA, areaB) >= minArea * 2.2;
          if (overlapRatio > 0.15 && !isContainerContainment) {
            targetList.push(`${sTag}: ${a.kind} "${a.id}" overlaps ${b.kind} "${b.id}" by ${Math.round(overlapRatio * 100)}%`);
            continue;
          }
        }
      }
      if (!isGhostOrWatermarkTextNode(a, slideBgColor) && !isGhostOrWatermarkTextNode(b, slideBgColor)) {
        const inkA = computeRenderedTextInkBox(a);
        const inkB = computeRenderedTextInkBox(b);
        if (inkA && inkB) {
          const hOver = Math.min(inkA.maxX, inkB.maxX) - Math.max(inkA.minX, inkB.minX);
          const vOver = Math.min(inkA.maxY, inkB.maxY) - Math.max(inkA.minY, inkB.minY);
          if (vOver > 2.5 && hOver > 8) {
            targetList.push(`${sTag}: ${a.kind} "${a.id}" rendered text collides with ${b.kind} "${b.id}" (${Math.round(hOver)}x${Math.round(vOver)}px)`);
          }
        }
      }
    }
  }
}

function resolveNodeSurfaceForGate(node, slideNodes, slideBgColor, slideBgFill = null, canvasBox = null) {
  const samplePts = computeTextSamplePoints(node);
  const nodeArea = (node.box?.wPx || 0) * (node.box?.hPx || 0);
  const nodeZ = node.zIndex ?? 0;
  const underNodes = (nodeArea > 0 && Array.isArray(slideNodes))
    ? slideNodes
        .filter((bg) => bg && bg !== node && (bg.zIndex ?? 0) < nodeZ)
        .sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0))
    : [];

  // First evaluate per sample point across actual rendered text span (left / center / right)
  const sampleResults = samplePts.map((pt) => {
    let surface = (slideBgFill && canvasBox ? sampleFillAtPoint(slideBgFill, canvasBox, pt.x, pt.y) : null) || slideBgColor;
    let hasExplicitSurface = false;
    let hasUnderlyingImage = false;
    let coveredByImage = false;

    for (const bg of underNodes) {
      const inter = boxIntersectionArea(node.box.aabbPx, bg.box.aabbPx);
      if (inter <= 0) continue;
      const ratio = inter / nodeArea;
      if (bg.kind === 'image' && ratio >= 0.60) {
        hasUnderlyingImage = true;
        hasExplicitSurface = false;
        coveredByImage = true;
      } else if ((bg.kind === 'shape' || bg.kind === 'svgPath') && hasVisibleFillForGate(bg) && ratio >= 0.45) {
        const sampled = sampleFillAtPoint(bg.fill, bg.box, pt.x, pt.y);
        if (sampled) {
          if (hasUnderlyingImage && sampled.a < 0.78) {
            // Translucent scrim over photo: underlying pixel luminance is unknown without pixel decode (G05) -> defer to visual QA
            hasExplicitSurface = false;
            coveredByImage = true;
          } else {
            // Opaque scrim (>=0.78) over photo or solid/gradient over vector surface: scrim itself dominates
            surface = (hasUnderlyingImage && sampled.a >= 0.78)
              ? { r: sampled.r, g: sampled.g, b: sampled.b, a: 1, hex6: sampled.hex6 }
              : compositeRgbaOver(sampled, surface);
            hasExplicitSurface = true;
            coveredByImage = false;
          }
        }
      }
    }

    if (node.kind === 'shape' && hasVisibleFillForGate(node)) {
      const sampled = sampleFillAtPoint(node.fill, node.box, pt.x, pt.y);
      if (sampled) {
        if (hasUnderlyingImage && sampled.a < 0.78) {
          coveredByImage = true;
        } else {
          surface = (hasUnderlyingImage && sampled.a >= 0.78)
            ? { r: sampled.r, g: sampled.g, b: sampled.b, a: 1, hex6: sampled.hex6 }
            : compositeRgbaOver(sampled, surface);
          hasExplicitSurface = true;
          coveredByImage = false;
        }
      }
    }

    return { surfaceColor: surface, coveredByImage: coveredByImage && !hasExplicitSurface };
  });

  // If ANY text sample point sits over an unmasked/low-opacity photo, defer contrast check to visual QA rather than guessing white bg
  if (sampleResults.some((r) => r.coveredByImage)) {
    return { surfaceColor: sampleResults[0].surfaceColor, coveredByImage: true };
  }

  // Otherwise pick the worst-contrast surface across left/center/right against the node's primary run color
  const primaryRunColor = node.text?.lines?.[0]?.runs?.find((r) => r.text && r.text.trim())?.color;
  if (primaryRunColor && sampleResults.length > 1) {
    let worst = sampleResults[0];
    let worstRatio = wcagContrastRatio(primaryRunColor, worst.surfaceColor);
    for (let i = 1; i < sampleResults.length; i++) {
      const ratio = wcagContrastRatio(primaryRunColor, sampleResults[i].surfaceColor);
      if (ratio < worstRatio) {
        worstRatio = ratio;
        worst = sampleResults[i];
      }
    }
    return worst;
  }
  return sampleResults[0];
}

/**
 * Run all 11 deterministic code hard gates on a `ResolvedDeck` and (optionally)
 * its compiled `.pptx` `Uint8Array`.
 *
 * @param {{
 *   resolvedDeck: any,
 *   pptxBytes?: Uint8Array,
 *   lockedPhase1Fingerprints?: Record<number, string>,
 *   lockedMasterSnapshots?: Record<number, any>,
 *   pagesPlan?: any,
 * }} input
 */
/**
 * Reusable browser-isomorphic package-level OPC + XML + ECMA-376 child-order verifier (`G01–G03`).
 * Shared by `runAll11HardGates` and M3 `runPackCapsules`.
 */
export async function runOpcAndXmlIntegrityGates(pptxBytes) {
  const g01 = [];
  const g02 = [];
  const g03 = [];
  if (pptxBytes) {
    let files;
    try {
      files = await readZip(pptxBytes);
    } catch (err) {
      g01.push(`ZIP parse failure: ${err.message}`);
    }
    if (files) {
      for (const req of ['[Content_Types].xml', '_rels/.rels', 'ppt/presentation.xml', 'ppt/_rels/presentation.xml.rels']) {
        if (!files.has(req)) g01.push(`Missing required OPC part: ${req}`);
      }

      for (const [name, bytes] of files.entries()) {
        if (name.startsWith('ppt/fonts/') && name.endsWith('.fntdata') && bytes.byteLength < 64) {
          g01.push(`${name}: broken or empty embedded font data (${bytes.byteLength} bytes)`);
        }
      }

      for (const [name, bytes] of files.entries()) {
        if (!name.endsWith('.xml') && !name.endsWith('.rels')) continue;
        try {
          const doc = parseXml(utf8Decode(bytes));
          if (!doc.root) {
            g02.push(`${name}: empty XML document`);
            continue;
          }

          if (name.endsWith('.rels')) {
            for (const rel of findAll(doc.root, 'Relationship')) {
              if (rel.attrs.TargetMode === 'External') continue;
              const resolved = resolveOpcTargetForGate(name, rel.attrs.Target);
              if (resolved && !files.has(resolved)) {
                g01.push(`${name}: broken internal relationship target "${rel.attrs.Target}" -> "${resolved}"`);
              }
            }
          }

          if (name.startsWith('ppt/slides/slide') || name.startsWith('ppt/slideLayouts/') || name.startsWith('ppt/slideMasters/')) {
            const violations = validateChildOrder(doc);
            for (const v of violations) {
              g03.push(`${name} ${v.path}: <${v.child}> appeared after <${v.after}> inside <${v.parent}>`);
            }

            if (name.startsWith('ppt/slides/slide')) {
              const seenIds = new Set();
              for (const cNvPr of findAll(doc.root, 'p:cNvPr')) {
                const rawId = cNvPr.attrs.id;
                const numId = Number(rawId);
                if (!Number.isInteger(numId) || numId <= 0) {
                  g01.push(`${name}: invalid <p:cNvPr id="${rawId}"> (must be positive integer)`);
                } else if (seenIds.has(numId)) {
                  g01.push(`${name}: duplicate <p:cNvPr id="${numId}">`);
                } else {
                  seenIds.add(numId);
                }
              }

              for (const styleEl of findAll(doc.root, 'p:style')) {
                const effRef = findChild(styleEl, 'a:effectRef');
                if (effRef && Number(effRef.attrs.idx) >= 2) {
                  g01.push(`${name}: ghost <p:style><a:effectRef idx="${effRef.attrs.idx}"/> triggers unwanted PowerPoint drop shadow`);
                }
              }
            }
          }
        } catch (err) {
          g02.push(`${name}: XML parse error — ${err.message}`);
        }
      }
    }
  }
  return {
    ok: g01.length === 0 && g02.length === 0 && g03.length === 0,
    g01,
    g02,
    g03,
    issues: [...g01, ...g02, ...g03],
  };
}

export async function runAll11HardGates({
  resolvedDeck,
  pptxBytes,
  lockedPhase1Fingerprints,
  lockedMasterSnapshots,
  pagesPlan,
}) {
  /** @type {Array<{ gate: string, status: 'pass'|'fail'|'warn', issues: string[], warnings?: string[] }>} */
  const gates = [];
  const pushGate = (gate, issues, warnings = []) => {
    const status = issues.length > 0 ? 'fail' : warnings.length > 0 ? 'warn' : 'pass';
    gates.push({ gate, status, issues, ...(warnings.length > 0 ? { warnings } : {}) });
  };

  // --- Gate 1..3: OPC, XML well-formedness & ECMA-376 child order ---
  const { g01, g02, g03 } = await runOpcAndXmlIntegrityGates(pptxBytes);
  pushGate('G01_OPC_INTEGRITY', g01);
  pushGate('G02_XML_WELLFORMED', g02);
  pushGate('G03_ECMA376_CHILD_ORDER', g03);

  // --- Gates 4..11 operate on immutable Resolved SceneGraph ---
  const g04 = [];
  const g05 = [];
  const g05Warn = [];
  const g06 = [];
  const g07 = [];
  const g08 = [];
  const g08Warn = [];
  const g09 = [];
  const g10 = [];
  const g11 = [];

  const W = resolvedDeck.widthPx;
  const H = resolvedDeck.heightPx;
  const canvasArea = W * H;

  const auditTextLayout = ({ textLayout, surfaceColor, label, skipMinFont, checkHeadlineOrphan, checkPhase2Text, skipContrast = false }) => {
    if (!textLayout || !textLayout.lines || textLayout.lines.length === 0) return;

    // G05: Exact inscribed-width text overflow (shared LibreOffice CJK multi-line ruler, ADR-046)
    const effOverflow = computeLibreOfficeEffectiveOverflowPx(textLayout);
    if (effOverflow > 2) {
      g05.push(`${label}: text overflows box by ${effOverflow}px`);
    }

    // G05: Min font size check (<9pt fail, 9–11.9pt warn, excluding footer/pageNum)
    if (!skipMinFont) {
      let minPt = Infinity;
      for (const line of textLayout.lines) {
        for (const run of line.runs || []) {
          if (run.text && run.text.trim() && run.fontSizePt < minPt) minPt = run.fontSizePt;
        }
      }
      if (minPt < 9) {
        g05.push(`${label}: font size ${minPt}pt < 9pt minimum readability threshold`);
      } else if (minPt < 12) {
        g05Warn.push(`${label}: font size ${minPt}pt is below 12pt body recommendation`);
      }
    }

    // G06: >=20pt headline single-char orphan wrap
    if (checkHeadlineOrphan) {
      const firstRun = textLayout.lines[0]?.runs?.[0];
      if (firstRun && firstRun.fontSizePt >= 20 && textLayout.lines.length >= 2) {
        const lastLineText = textLayout.lines[textLayout.lines.length - 1].runs.map((r) => r.text).join('').trim();
        if (lastLineText.length === 1) {
          g06.push(`${label}: >=20pt headline ends with single-char orphan line "${lastLineText}"`);
        }
      }
    }

    // G08: WCAG contrast across ALL lines and ALL runs
    if (!skipContrast) {
      let lowestFail = null;
      let lowestWarn = null;
      for (const line of textLayout.lines) {
        for (const run of line.runs || []) {
          if (!run.text || !run.text.trim()) continue;
          const ratio = wcagContrastRatio(run.color, surfaceColor);
          if (ratio < 2.8) {
            if (!lowestFail || ratio < lowestFail.ratio) {
              lowestFail = { ratio, fg: run.color.hex6, bg: surfaceColor.hex6 };
            }
          } else if (ratio < 4.5 && run.fontSizePt < 18) {
            if (!lowestWarn || ratio < lowestWarn.ratio) {
              lowestWarn = { ratio, fg: run.color.hex6, bg: surfaceColor.hex6 };
            }
          }
        }
      }
      if (lowestFail) {
        g08.push(`${label}: WCAG contrast ${lowestFail.ratio}:1 < 2.8:1 (${lowestFail.fg} on ${lowestFail.bg})`);
      } else if (lowestWarn) {
        g08Warn.push(`${label}: small-text contrast ${lowestWarn.ratio}:1 (2.8–4.5:1 brand/accent range: ${lowestWarn.fg} on ${lowestWarn.bg})`);
      }
    }

    // G11: Bilingual Anti-Slop & Placeholder leak in Phase 2
    if (checkPhase2Text) {
      const fullText = textLayout.lines.map((l) => l.runs.map((r) => r.text).join('')).join(' ');
      if (PLACEHOLDER_LEAK_RE.test(fullText)) {
        g11.push(`${label}: leaked placeholder text detected`);
      }
      for (const slopRe of ANTI_SLOP_PATTERNS) {
        const m = fullText.match(slopRe);
        if (m) {
          g11.push(`${label}: AI-slop cliché detected ("${m[0]}")`);
          break;
        }
      }
    }
  };

  for (const slide of resolvedDeck.slides) {
    const sTag = `slide[${slide.slideIndex}]`;

    // G10: Hierarchical Elastic Geometry Lock
    const lockedSnap = lockedMasterSnapshots?.[slide.slideIndex];
    if (lockedSnap && slide.geometryLockSnapshot) {
      const curSnap = slide.geometryLockSnapshot;
      const gt = slide.graftTransform || { dx: 0, dy: 0, scaleX: 1, scaleY: 1 };
      const dx = gt.dx || 0;
      const dy = gt.dy || 0;
      const sx = gt.scaleX || 1;
      const sy = gt.scaleY || 1;

      // Forward check: locked rigid nodes must remain in Phase 2 within <=0.5px + align/fontSize lock
      for (const [key, ref] of Object.entries(lockedSnap.rigidNodes || {})) {
        const cur = curSnap.rigidNodes?.[key];
        if (!cur) {
          g10.push(`${sTag} rigid node "${key}" missing from Phase 2 slide`);
          continue;
        }
        const expX = ref.xPx * sx + dx;
        const expY = ref.yPx * sy + dy;
        const expW = ref.wPx * sx;
        const expH = ref.hPx * sy;
        const maxDrift = Math.max(
          Math.abs(cur.xPx - expX),
          Math.abs(cur.yPx - expY),
          Math.abs(cur.wPx - expW),
          Math.abs(cur.hPx - expH),
        );
        if (maxDrift > 0.5) {
          g10.push(`${sTag} rigid node "${key}" drifted by ${Math.round(maxDrift * 100) / 100}px (> 0.5px lock)`);
        }
        if (ref.align && cur.align && cur.align !== ref.align) {
          g10.push(`${sTag} rigid node "${key}" mutated align (${cur.align} != ${ref.align})`);
        }
        if (typeof ref.baseFontSizePt === 'number' && typeof cur.baseFontSizePt === 'number') {
          const deltaPt = Math.round((cur.baseFontSizePt - ref.baseFontSizePt) * 100) / 100;
          const maxAllowed = Math.max(ref.baseFontSizePt * 0.1, 1.5);
          if (Math.abs(deltaPt) > maxAllowed + 0.01) {
            g10.push(`${sTag} rigid node "${key}" fontSizePt delta ${deltaPt}pt exceeds +-10%/1.5pt limit (${ref.baseFontSizePt}pt -> ${cur.baseFontSizePt}pt)`);
          }
        }
      }

      // Reverse check: forbid Phase 2 from secretly adding non-repeat rigid/graphic nodes not locked in Phase 1
      for (const key of Object.keys(curSnap.rigidNodes || {})) {
        if (!Object.prototype.hasOwnProperty.call(lockedSnap.rigidNodes || {}, key)) {
          g10.push(`${sTag} unexpected non-repeat rigid node "${key}" added in Phase 2 (not locked in Phase 1)`);
        }
      }

      for (const [key, ref] of Object.entries(lockedSnap.elasticTextNodes || {})) {
        const cur = curSnap.elasticTextNodes?.[key];
        if (!cur) {
          g10.push(`${sTag} elastic text node "${key}" missing from Phase 2 slide`);
          continue;
        }
        if (cur.kind !== ref.kind || Math.abs((cur.rotationDeg || 0) - (ref.rotationDeg || 0)) > 0.5) {
          g10.push(`${sTag} elastic text node "${key}" changed kind or rotation`);
          continue;
        }
        const expX = ref.xPx * sx + dx;
        const expY = ref.yPx * sy + dy;
        const expW = ref.wPx * sx;
        const expH = ref.hPx * sy;
        const hDrift = Math.max(Math.abs(cur.xPx - expX), Math.abs(cur.wPx - expW));
        const vDrift = Math.max(Math.abs(cur.yPx - expY), Math.abs(cur.hPx - expH));
        if (hDrift > 32 || vDrift > 20) {
          g10.push(`${sTag} elastic text node "${key}" exceeded breathing tolerance (dx/dw=${Math.round(hDrift)}px <=32, dy/dh=${Math.round(vDrift)}px <=20)`);
        }
        if (ref.align && cur.align && cur.align !== ref.align) {
          g10.push(`${sTag} elastic text node "${key}" mutated align (${cur.align} != ${ref.align})`);
        }
        if (typeof ref.baseFontSizePt === 'number' && typeof cur.baseFontSizePt === 'number') {
          const deltaPt = Math.round((cur.baseFontSizePt - ref.baseFontSizePt) * 100) / 100;
          const maxAllowed = Math.max(ref.baseFontSizePt * 0.1, 1.5);
          if (Math.abs(deltaPt) > maxAllowed + 0.01) {
            g10.push(`${sTag} elastic text node "${key}" fontSizePt delta ${deltaPt}pt exceeds +-10%/1.5pt limit (${ref.baseFontSizePt}pt -> ${cur.baseFontSizePt}pt)`);
          }
        }
      }

      // Reverse check: forbid Phase 2 from secretly adding non-repeat text nodes not locked in Phase 1
      for (const key of Object.keys(curSnap.elasticTextNodes || {})) {
        if (!Object.prototype.hasOwnProperty.call(lockedSnap.elasticTextNodes || {}, key)) {
          g10.push(`${sTag} unexpected non-repeat text node "${key}" added in Phase 2 (not locked in Phase 1)`);
        }
      }

      // G10 Repeat Envelope Lock (<= 0.5px) + Single-Card Style Fingerprint Gene Lock
      for (const [rKey, refRep] of Object.entries(lockedSnap.repeatContainers || {})) {
        const curRep = curSnap.repeatContainers?.[rKey];
        if (!curRep) {
          g10.push(`${sTag} repeat container "${rKey}" missing from Phase 2 slide`);
          continue;
        }
        const refEnv = refRep.envelope;
        const curEnv = curRep.envelope;
        const expX = refEnv.xPx * sx + dx;
        const expY = refEnv.yPx * sy + dy;
        const expW = refEnv.wPx * sx;
        const expH = refEnv.hPx * sy;
        const envDrift = Math.max(
          Math.abs(curEnv.xPx - expX),
          Math.abs(curEnv.yPx - expY),
          Math.abs(curEnv.wPx - expW),
          Math.abs(curEnv.hPx - expH),
        );
        if (envDrift > 0.5) {
          g10.push(`${sTag} repeat container "${rKey}" outer envelope drifted by ${Math.round(envDrift * 100) / 100}px (> 0.5px lock)`);
        }

        const refSubSlots = refRep.styleFingerprint?.subSlots || {};
        const observedFontSizes = new Map();
        for (const inst of curRep.instances || []) {
          for (const [sk, refSub] of Object.entries(refSubSlots)) {
            const curSub = inst.subSlots?.[sk];
            if (!curSub) {
              g10.push(`${sTag} repeat "${rKey}" item[${inst.itemIndex}] missing subSlot "${sk}"`);
              continue;
            }
            if (curSub.kind !== refSub.kind || curSub.preset !== refSub.preset) {
              g10.push(`${sTag} repeat "${rKey}" item[${inst.itemIndex}].${sk} mutated kind/preset (${curSub.kind}/${curSub.preset} != ${refSub.kind}/${refSub.preset})`);
            }
            if (Math.abs((curSub.radiusPx || 0) - (refSub.radiusPx || 0)) > 0.1) {
              g10.push(`${sTag} repeat "${rKey}" item[${inst.itemIndex}].${sk} mutated radiusPx (${curSub.radiusPx} != ${refSub.radiusPx})`);
            }
            const allowedFills = Array.isArray(refSub.allowedFillSigs) && refSub.allowedFillSigs.length > 0
              ? refSub.allowedFillSigs
              : [refSub.fillSig];
            const expFill = allowedFills[inst.itemIndex % allowedFills.length];
            if (curSub.fillSig !== expFill) {
              g10.push(`${sTag} repeat "${rKey}" item[${inst.itemIndex}].${sk} styleFingerprint fill drift (${curSub.fillSig} != ${expFill})`);
            }
            const allowedStrokes = Array.isArray(refSub.allowedStrokeSigs) && refSub.allowedStrokeSigs.length > 0
              ? refSub.allowedStrokeSigs
              : [refSub.strokeSig];
            const expStroke = allowedStrokes[inst.itemIndex % allowedStrokes.length];
            if (curSub.strokeSig !== expStroke) {
              g10.push(`${sTag} repeat "${rKey}" item[${inst.itemIndex}].${sk} styleFingerprint stroke drift (${curSub.strokeSig} != ${expStroke})`);
            }
            if (refSub.align !== null && curSub.align !== null && curSub.align !== refSub.align) {
              g10.push(`${sTag} repeat "${rKey}" item[${inst.itemIndex}].${sk} styleFingerprint align drift (${curSub.align} != ${refSub.align})`);
            }
            if (refSub.baseFontSizePt !== null && curSub.fontSizePt !== null) {
              const deltaPt = Math.round((curSub.fontSizePt - refSub.baseFontSizePt) * 100) / 100;
              if (Math.abs(deltaPt) > 1.5) {
                g10.push(`${sTag} repeat "${rKey}" item[${inst.itemIndex}].${sk} fontSizePt delta ${deltaPt}pt exceeds +-1.5pt limit`);
              }
              if (!observedFontSizes.has(sk)) observedFontSizes.set(sk, []);
              observedFontSizes.get(sk).push(curSub.fontSizePt);
            }
          }
        }
        for (const [sk, sizes] of observedFontSizes.entries()) {
          if (sizes.length > 1) {
            const minSz = Math.min(...sizes);
            const maxSz = Math.max(...sizes);
            if (maxSz - minSz > 0.05) {
              g10.push(`${sTag} repeat "${rKey}" subSlot "${sk}" has non-uniform fontSizePt across instances (${minSz}pt..${maxSz}pt)`);
            }
          }
        }
      }
    } else if (lockedPhase1Fingerprints && lockedPhase1Fingerprints[slide.slideIndex]) {
      const expectedFp = lockedPhase1Fingerprints[slide.slideIndex];
      if (slide.geometryFingerprint !== expectedFp) {
        g10.push(`${sTag}: geometryFingerprint drift (${slide.geometryFingerprint.slice(0, 12)} != locked ${expectedFp.slice(0, 12)})`);
      }
    }

    const slideBgColor = slide.background?.kind === 'solid'
      ? slide.background.color
      : slide.background?.stops?.[0]?.color || slide.background?.fallbackColor || { r: 255, g: 255, b: 255, a: 1, hex6: '#FFFFFF' };

    const contentNodes = [];
    const unfilledTextBoxes = [];
    const candidateCapsuleShapes = [];

    for (const node of slide.nodes) {
      const aabb = node.box.aabbPx;

      // G04: Canvas bounds check
      if (aabb.minX < -2 || aabb.minY < -2 || aabb.maxX > W + 2 || aabb.maxY > H + 2) {
        g04.push(`${sTag} node "${node.id}": AABB [${aabb.minX},${aabb.minY},${aabb.maxX},${aabb.maxY}] exceeds canvas ${W}x${H}`);
      }

      // G11: Full-slide dead-image cheat & <12pt thin-PNG connector cheat
      if (node.kind === 'image') {
        const imgArea = node.box.wPx * node.box.hPx;
        if (imgArea >= canvasArea * 0.40 && !node.isBackdrop && !node.isForeground && !node.allowFullBleed) {
          g11.push(`${sTag} image "${node.id}": covers ${Math.round((imgArea / canvasArea) * 100)}% (>=40%) of canvas without backdrop/foreground flag (dead-image cheat)`);
        }
        if (Math.min(node.box.wPx, node.box.hPx) < 16 && Math.max(node.box.wPx, node.box.hPx) >= 48) {
          g11.push(`${sTag} image "${node.id}": thin ${Math.round(node.box.wPx)}x${Math.round(node.box.hPx)}px PNG faking native connector/line`);
        }
      }

      // G11: Chart numeric consistency
      if (node.kind === 'chart') {
        for (const ser of node.series || []) {
          if (node.categories?.length > 0 && ser.values.length !== node.categories.length) {
            g11.push(`${sTag} chart "${node.id}" series "${ser.name}": value count (${ser.values.length}) != categories (${node.categories.length})`);
          }
          if (ser.values.some((v) => !Number.isFinite(v))) {
            g11.push(`${sTag} chart "${node.id}" series "${ser.name}": contains non-numeric/NaN value`);
          }
        }
      }

      // G05 / G08 / G11: Audit EVERY non-empty cell in `table` nodes
      if (node.kind === 'table' && Array.isArray(node.cells)) {
        for (const cell of node.cells) {
          if (!cell?.text?.lines?.length) continue;
          const cellSurface = compositeSurfaceColor(cell.fill, slideBgColor);
          auditTextLayout({
            textLayout: cell.text,
            surfaceColor: cellSurface,
            label: `${sTag} table "${node.id}" cell[${cell.row},${cell.col}]`,
            skipMinFont: false,
            checkHeadlineOrphan: false,
            checkPhase2Text: slide.phase === 'phase2',
          });
        }
      }

      const hasOpaqueOrGradFill = Boolean(
        node.fill && (
          (node.fill.kind === 'solid' && node.fill.color?.a > 0.05) ||
          node.fill.kind === 'linear' ||
          node.fill.kind === 'radial'
        ),
      );
      if (node.kind === 'shape' && !node.text && hasOpaqueOrGradFill && !node.isBackdrop) {
        const shapeArea = node.box.wPx * node.box.hPx;
        if (shapeArea > 0 && shapeArea < canvasArea * 0.45) {
          candidateCapsuleShapes.push(node);
        }
      }

      const isContentNode =
        !node.isBackdrop &&
        node.role !== 'decor' &&
        node.role !== 'chrome' &&
        !String(node.id || '').endsWith('__bg') &&
        (node.kind === 'textbox' ||
          node.kind === 'table' ||
          node.kind === 'chart' ||
          (node.kind === 'shape' && Boolean(node.text)));
      if (isContentNode) {
        contentNodes.push(node);
      }

      const textLayout = node.text;
      if (textLayout && textLayout.lines && textLayout.lines.length > 0) {
        const { surfaceColor, coveredByImage } = resolveNodeSurfaceForGate(node, slide.nodes, slideBgColor, slide.background, { xPx: 0, yPx: 0, wPx: W, hPx: H });
        auditTextLayout({
          textLayout,
          surfaceColor,
          label: `${sTag} node "${node.id}"`,
          skipMinFont: isFooterOrPageNum(node),
          checkHeadlineOrphan: true,
          checkPhase2Text: slide.phase === 'phase2',
          skipContrast: coveredByImage,
        });

        if (node.kind === 'textbox') {
          unfilledTextBoxes.push(node);
        }
      }
    }

    // G07: Pairwise collision across ALL content nodes (static AABB + rendered text ink, ADR-046)
    checkContentNodeCollisions(contentNodes, sTag, slideBgColor, g07);

    // G09: Filled/gradient non-text shape overlaid by unfilled textbox
    for (const shape of candidateCapsuleShapes) {
      for (const tb of unfilledTextBoxes) {
        const tbArea = tb.box.wPx * tb.box.hPx;
        if (tbArea <= 0) continue;
        const inter = boxIntersectionArea(shape.box.aabbPx, tb.box.aabbPx);
        if (inter / tbArea >= 0.65) {
          g09.push(
            `${sTag}: floating textbox "${tb.id}" overlaid on filled shape "${shape.id}" (${Math.round((inter / tbArea) * 100)}% covered) — merge text directly into single-<p:sp> shape.paragraphs`,
          );
        }
      }
    }
  }

  // G11: Optional pagesPlan topology check (calibrated parallel-item thresholds)
  if (pagesPlan && Array.isArray(pagesPlan.pages)) {
    for (const p of pagesPlan.pages) {
      const parallelCheck = evaluateParallelTopology(p);
      if (parallelCheck.blocked) {
        g11.push(`slide[${p.slideIndex}]: ${parallelCheck.reason}`);
      }
      if (p.topology?.maxNestingDepth >= 4) {
        g11.push(`slide[${p.slideIndex}]: nesting depth ${p.topology.maxNestingDepth} >= 4`);
      }
    }
  }

  pushGate('G04_SLIDE_BOUNDS_OVERFLOW', g04);
  pushGate('G05_TEXT_OVERFLOW', g05, g05Warn);
  pushGate('G06_HEADLINE_ORPHAN_WRAP', g06);
  pushGate('G07_SHAPE_COLLISION', g07);
  pushGate('G08_WCAG_CONTRAST', g08, g08Warn);
  pushGate('G09_CAPSULE_SINGLE_SP', g09);
  pushGate('G10_SKELETON_GEOMETRY_LOCK', g10);
  pushGate('G11_TOPOLOGY_AND_EVIDENCE', g11);

  const failedGates = gates.filter((g) => g.status === 'fail');
  return {
    ok: failedGates.length === 0,
    passedCount: gates.filter((g) => g.status === 'pass' || g.status === 'warn').length,
    totalGates: gates.length,
    failedGates: failedGates.map((g) => g.gate),
    gates,
  };
}

/**
 * Parse numeric cell string like "1,234.5万", "45.2%", "$120.5" into a finite number, or null.
 */
function parseNumericCellText(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const cleaned = s.replace(/[,，￥$€£%\s万亿元个件人台套]/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * v2.1.0 Concise 3-Check Runtime Health Engine (replaces 11 redundant post-hoc gates).
 * Only audits dirty slides (`dirtySlideIndices`) when provided.
 */
export function runV21HealthChecksSync({
  resolvedDeck,
  dirtySlideIndices = null,
  authorizedGaps = [],
  pagesPlan = null,
} = {}) {
  const h01 = [];
  const h02 = [];
  const h03 = [];
  const warnings = [];

  const dirtySet = Array.isArray(dirtySlideIndices) && dirtySlideIndices.length > 0
    ? new Set(dirtySlideIndices)
    : null;

  const gapList = Array.isArray(authorizedGaps) ? authorizedGaps : [];

  const W = resolvedDeck.widthPx;
  const H = resolvedDeck.heightPx;
  const canvasArea = W * H;

  const checkAuthorizedGapText = (text, slide, nodeSlot = null) =>
    isAuthorizedGapText(text, gapList, {
      pageId: slide?.pageId || slide?.id || null,
      slideIndex: slide?.slideIndex ?? null,
      slot: nodeSlot,
    });

  for (const slide of resolvedDeck.slides || []) {
    if (dirtySet && !dirtySet.has(slide.slideIndex)) continue;
    const sTag = `slide[${slide.slideIndex}]`;

    const slideBgColor = slide.background?.kind === 'solid'
      ? slide.background.color
      : slide.background?.stops?.[0]?.color || slide.background?.fallbackColor || { r: 255, g: 255, b: 255, a: 1, hex6: '#FFFFFF' };

    const contentNodes = [];
    const slideAllTextParts = [];

    const checkText = ({ textLayout, surfaceColor, label, skipMinFont, nodeSlot = null, skipContrast = false }) => {
      if (!textLayout?.lines?.length) return;
      const effOverflow = computeLibreOfficeEffectiveOverflowPx(textLayout);
      if (effOverflow > 2) {
        h01.push(`${label}: text overflows box by ${effOverflow}px`);
      }
      if (!skipMinFont) {
        let minPt = Infinity;
        for (const line of textLayout.lines) {
          for (const run of line.runs || []) {
            if (run.text && run.text.trim() && run.fontSizePt < minPt) minPt = run.fontSizePt;
          }
        }
        if (minPt < 9) h01.push(`${label}: font size ${minPt}pt < 9pt minimum readability`);
      }

      if (!skipContrast) {
        let lowest = null;
        for (const line of textLayout.lines) {
          for (const run of line.runs || []) {
            if (!run.text || !run.text.trim()) continue;
            const ratio = wcagContrastRatio(run.color, surfaceColor);
            if (ratio < 2.8 && (!lowest || ratio < lowest.ratio)) {
              lowest = { ratio, fg: run.color.hex6, bg: surfaceColor.hex6 };
            }
          }
        }
        if (lowest) {
          h02.push(`${label}: WCAG contrast ${lowest.ratio}:1 < 2.8:1 (${lowest.fg} on ${lowest.bg})`);
        }
      }

      const fullText = textLayout.lines.map((l) => l.runs.map((r) => r.text).join('')).join(' ');
      slideAllTextParts.push(fullText);

      // ADR-039 + ADR-081: Kinsoku-aware CJK single-char orphan check:
      //   - `>= 20pt` headlines (on non-extracted Phase-2 slides) hard-fail `H01` (`G06_HEADLINE_ORPHAN_WRAP` restored!)
      //   - `< 20pt` body paragraphs emit `BODY_SINGLE_CHAR_ORPHAN` warning
      if (!skipMinFont && textLayout.lines.length >= 2 && textLayout.contentBoxPx?.w > 0) {
        const linesByPara = new Map();
        for (const l of textLayout.lines) {
          const pk = typeof l.paraIndex === 'number' ? l.paraIndex : 0;
          if (!linesByPara.has(pk)) linesByPara.set(pk, []);
          linesByPara.get(pk).push(l);
        }
        for (const pLines of linesByPara.values()) {
          if (pLines.length < 2) continue;
          const lastL = pLines[pLines.length - 1];
          const firstNonEmptyRun = lastL.runs?.find((r) => r.text && r.text.trim()) || pLines[0].runs?.[0];
          const pt = firstNonEmptyRun?.fontSizePt || 14;
          if (pt < 11) continue;
          if (textLayout.contentBoxPx.w < pt * (96 / 72) * 5) continue;
          const rawLast = (lastL.runs || []).map((r) => r.text || '').join('').trim();
          const stripped = rawLast.replace(/[。，、；：！？）》】」』”’,.!?;:)\]]+$/g, '').trim();
          if (/^[\u4e00-\u9fff]$/.test(stripped)) {
            if (pt >= 20 && slide.phase !== 'phase1' && !slide.isSourceExtracted) {
              h01.push(`G06_HEADLINE_ORPHAN_WRAP: ${label} (${pt}pt >= 20pt headline) ends with single-char orphan line "${rawLast}"`);
            } else {
              warnings.push(`BODY_SINGLE_CHAR_ORPHAN: ${label} ends a wrapped paragraph with lone CJK char "${rawLast}"`);
            }
            break;
          }
        }
      }
      if (slide.phase !== 'phase1') {
        if (!slide.isSourceExtracted) {
          // Restored `finalizer.mjs` fake typed bullet check (must use native `bullet: { kind: "char" }` hanging indent)
          for (let li = 0; li < textLayout.lines.length; li++) {
            const ln = textLayout.lines[li];
            const isParaStart = li === 0 || ln.paraIndex !== textLayout.lines[li - 1]?.paraIndex;
            if (!isParaStart || ln.bullet) continue;
            const lnText = (ln.runs || []).map((r) => r.text || '').join('');
            if (/^\s*[•●▪▸]\s+\S/.test(lnText)) {
              h03.push(`FAKE_TYPED_BULLET: ${label} uses literal bullet prefix ("${lnText.trim().slice(0, 18)}") instead of native bullet: { kind: "char" } hanging indent`);
              break;
            }
          }
          // Restored `finalizer.mjs` & `pptx-compatibility.md` space-padding alignment check
          if (/(?: {6,}|\u3000{3,})/.test(fullText)) {
            h01.push(`SPACE_PADDING_ALIGNMENT: ${label} uses consecutive spaces for horizontal layout alignment (drifts across Office/WPS); use native align, table cells, or separate slots`);
          }
        }
        if (PLACEHOLDER_LEAK_RE.test(fullText) && !/ {6,}/.test(fullText) && !checkAuthorizedGapText(fullText, slide, nodeSlot)) {
          h03.push(`${label}: unauthorized placeholder text detected`);
        }
        for (const slopRe of ANTI_SLOP_PATTERNS) {
          const m = fullText.match(slopRe);
          if (m) {
            h03.push(`${label}: AI-slop cliché detected ("${m[0]}")`);
            break;
          }
        }
      }
    };

    const safeBottom = typeof slide.safeArea?.bottom === 'number' ? slide.safeArea.bottom : 0;
    const isContentSlide = !slide.pageType || slide.pageType === 'content';
    const footerNodes = (slide.nodes || []).filter((n) => isFooterOrPageNum(n));
    const footerTopY = footerNodes.length > 0
      ? Math.min(...footerNodes.map((n) => n.box?.aabbPx?.minY ?? H))
      : null;

    const cardBorderContainers = (slide.nodes || []).filter(
      (n) => n.kind === 'shape' && !n.isBackdrop && (n.stroke || hasVisibleFillForGate(n)) && (n.box?.wPx || 0) * (n.box?.hPx || 0) < canvasArea * 0.45,
    );

    for (const node of slide.nodes || []) {
      const isExemptChrome =
        isFooterOrPageNum(node) ||
        node.role === 'decor' ||
        node.role === 'chrome' ||
        node.isBackdrop ||
        node.allowFullBleed ||
        String(node.id || '').endsWith('__bg');

      const aabb = node.box.aabbPx;
      if (!isExemptChrome && (aabb.minX < -2 || aabb.minY < -2 || aabb.maxX > W + 2 || aabb.maxY > H + 2)) {
        h01.push(`${sTag} node "${node.id}": AABB exceeds canvas ${W}x${H}`);
      }

      // R2 (ADR-018 / ADR-070): Enforce bottom safe-area & footer clearance on content slides.
      // Source-extracted 1:1 slides keep real canvas-bounds & visible-footer overlap checks,
      // but are exempt from artificial safeArea.bottom (40px) invasion so native 1:1 layouts aren't warped.
      if (!isExemptChrome && isContentSlide) {
        const isForegroundContent =
          node.kind === 'textbox' ||
          node.kind === 'table' ||
          node.kind === 'chart' ||
          (node.kind === 'shape' && (Boolean(node.text) || hasVisibleFillForGate(node) || Boolean(node.stroke)));
        if (isForegroundContent) {
          if (slide.isSourceExtracted) {
            if (footerTopY !== null && aabb.maxY > footerTopY + 2) {
              h01.push(`${sTag} node "${node.id}": bottom edge y=${Math.round(aabb.maxY)}px overlaps visible footer (footerTopY=${Math.round(footerTopY)}px)`);
            }
          } else if (footerTopY !== null && aabb.maxY > footerTopY - 4) {
            h01.push(`${sTag} node "${node.id}": bottom edge y=${Math.round(aabb.maxY)}px crowds/collides footer zone (footerTopY=${Math.round(footerTopY)}px, min 4px gap required)`);
          } else if (safeBottom >= 20 && aabb.maxY > H - safeBottom + 4) {
            h01.push(`${sTag} node "${node.id}": bottom edge y=${Math.round(aabb.maxY)}px invades bottom safeArea (limit y<=${Math.round(H - safeBottom)}px)`);
          }
        }
      }

      // R2 (ADR-018): Tight bottom-edge border-hugging text check (<4px clearance inside framed card/shape)
      if (!isExemptChrome && node.text?.lines?.length >= 2 && node.text.overflowPx <= 2) {
        const lastLine = node.text.lines[node.text.lines.length - 1];
        const lastLineBottom = lastLine ? (lastLine.yBaselinePx + (lastLine.lineHeightPx || 14) * 0.22) : null;
        if (lastLineBottom !== null) {
          if (node.kind === 'shape' && (node.stroke || hasVisibleFillForGate(node)) && node.box.hPx >= 48) {
            const gap = (node.box.yPx + node.box.hPx) - lastLineBottom;
            if (gap < 4) {
              h01.push(`${sTag} node "${node.id}": text hugs bottom border (${Math.round(gap * 10) / 10}px < 4px minimum breathing clearance)`);
            }
          } else if (node.kind === 'textbox' && node.box.hPx >= 40) {
            for (const card of cardBorderContainers) {
              if ((card.zIndex ?? 0) >= (node.zIndex ?? 0)) continue;
              const inter = boxIntersectionArea(aabb, card.box.aabbPx);
              const tbArea = node.box.wPx * node.box.hPx;
              if (tbArea > 0 && inter / tbArea >= 0.85 && card.box.hPx >= 56) {
                const gap = (card.box.yPx + card.box.hPx) - lastLineBottom;
                if (gap < 4) {
                  h01.push(`${sTag} node "${node.id}": text hugs enclosing card "${card.id}" bottom border (${Math.round(gap * 10) / 10}px < 4px minimum breathing clearance)`);
                  break;
                }
              }
            }
          }
        }
      }

      const isContentNode =
        !node.isBackdrop &&
        node.role !== 'decor' &&
        node.role !== 'chrome' &&
        !String(node.id || '').endsWith('__bg') &&
        (node.kind === 'textbox' ||
          node.kind === 'table' ||
          node.kind === 'chart' ||
          (node.kind === 'shape' && Boolean(node.text)));
      if (isContentNode) contentNodes.push(node);

      if (node.kind === 'table' && Array.isArray(node.cells)) {
        const tableBackingSurface = resolveNodeSurfaceForGate(
          { ...node, kind: 'textbox', text: null },
          slide.nodes,
          slideBgColor,
          slide.background,
          { xPx: 0, yPx: 0, wPx: W, hPx: H },
        );
        for (const cell of node.cells) {
          if (!cell?.text?.lines?.length) continue;
          const baseBg = tableBackingSurface?.surfaceColor || slideBgColor;
          const cellPt = cell.box ? { x: cell.box.xPx + cell.box.wPx / 2, y: cell.box.yPx + cell.box.hPx / 2 } : null;
          const cellSurface = compositeSurfaceColor(cell.fill, baseBg, cell.box, cellPt);
          const skipOnImage = Boolean(tableBackingSurface?.coveredByImage && (!cell.fill || cell.fill.kind === 'none'));
          checkText({
            textLayout: cell.text,
            surfaceColor: cellSurface,
            label: `${sTag} table "${node.id}" cell[${cell.row},${cell.col}]`,
            skipMinFont: false,
            coveredByImage: skipOnImage,
          });
        }

        const maxRow = node.rowHeightsPx?.length || 0;
        const maxCol = node.colWidthsPx?.length || 0;
        const cellTextAt = (r, c) => {
          const cell = node.cells.find((x) => x.row === r && x.col === c);
          if (!cell?.text?.lines) return '';
          return cell.text.lines.map((l) => l.runs.map((rn) => rn.text).join('')).join(' ').trim();
        };
        for (let r = 2; r < maxRow; r++) {
          const rowLabel = cellTextAt(r, 0);
          if (!/^(合计|总计|小计|total|sum)(?:\s|$|[:：])/i.test(rowLabel)) continue;
          for (let c = 1; c < maxCol; c++) {
            const declared = parseNumericCellText(cellTextAt(r, c));
            if (declared === null) continue;
            const aboveVals = [];
            let allNumeric = true;
            for (let rr = 1; rr < r; rr++) {
              const v = parseNumericCellText(cellTextAt(rr, c));
              if (v === null) { allNumeric = false; break; }
              aboveVals.push(v);
            }
            if (allNumeric && aboveVals.length >= 2) {
              const sum = aboveVals.reduce((a, b) => a + b, 0);
              const diff = Math.abs(sum - declared);
              if (diff > Math.max(0.5, Math.abs(sum) * 0.01)) {
                h03.push(`${sTag} table "${node.id}" row[${r}] ("${rowLabel}") col[${c}]: declared ${declared} != sum ${Math.round(sum * 100) / 100}`);
              }
            }
          }
        }
      }

      if (node.kind === 'chart') {
        for (const ser of node.series || []) {
          if (node.categories?.length > 0 && ser.values.length !== node.categories.length) {
            h03.push(`${sTag} chart "${node.id}" series "${ser.name}": value count != categories`);
          }
          if (ser.values.some((v) => !Number.isFinite(v))) {
            h03.push(`${sTag} chart "${node.id}" series "${ser.name}": contains non-numeric/NaN value`);
          }
        }
      }

      if (node.text?.lines?.length) {
        const { surfaceColor, coveredByImage } = resolveNodeSurfaceForGate(node, slide.nodes, slideBgColor, slide.background, { xPx: 0, yPx: 0, wPx: W, hPx: H });
        checkText({
          textLayout: node.text,
          surfaceColor,
          label: `${sTag} node "${node.id}"`,
          skipMinFont: isFooterOrPageNum(node),
          nodeSlot: node.slot || null,
          skipContrast: coveredByImage,
        });
      }
    }

    for (const node of slide.nodes || []) {
      if (node.kind !== 'image') continue;
      if (node.isPlaceholder) continue;
      const imgArea = node.box.wPx * node.box.hPx;
      if (imgArea >= canvasArea * 0.80 && !node.isBackdrop && !node.allowFullBleed && contentNodes.length <= 1) {
        h03.push(`${sTag} image "${node.id}": dead-image slide (${Math.round((imgArea / canvasArea) * 100)}% canvas with <=1 foreground nodes)`);
      }
      if (Math.min(node.box.wPx, node.box.hPx) < 16 && Math.max(node.box.wPx, node.box.hPx) >= 48 && !node.isBackdrop && node.role !== 'decor') {
        h03.push(`${sTag} image "${node.id}": thin ${Math.round(node.box.wPx)}x${Math.round(node.box.hPx)}px PNG faking native connector/line`);
      }
    }

    checkContentNodeCollisions(contentNodes, sTag, slideBgColor, h01);

    // ADR-081: Reconnect `G09_CAPSULE_SINGLE_SP` ("单图形承载底色与富文本") in `runV21HealthChecksSync`!
    // On non-extracted slides, block floating a single `textbox` over a filled non-text badge/circle/pill/card `shape`
    // (exempting multi-element container panels that enclose >=2 distinct foreground nodes).
    if (!slide.isSourceExtracted) {
      const nonTextFilledShapes = (slide.nodes || []).filter((n) => (
        n.kind === 'shape'
        && !n.text?.lines?.length
        && hasVisibleFillForGate(n)
        && !n.isBackdrop
        && n.role !== 'decor'
        && n.role !== 'chrome'
        && !String(n.id || '').endsWith('__bg')
        && (n.box?.wPx || 0) * (n.box?.hPx || 0) > 0
        && (n.box?.wPx || 0) * (n.box?.hPx || 0) < canvasArea * 0.35
      ));
      const allForeground = (slide.nodes || []).filter((n) => (
        !n.isBackdrop
        && !String(n.id || '').endsWith('__bg')
        && (n.kind === 'textbox' || n.kind === 'table' || n.kind === 'chart' || n.kind === 'image' || (n.kind === 'shape' && Boolean(n.text?.lines?.length)))
      ));
      for (const sh of nonTextFilledShapes) {
        const shArea = sh.box.wPx * sh.box.hPx;
        const enclosed = allForeground.filter((fg) => {
          if (fg === sh || (fg.zIndex ?? 0) <= (sh.zIndex ?? 0)) return false;
          const fgArea = (fg.box?.wPx || 0) * (fg.box?.hPx || 0);
          if (fgArea <= 0) return false;
          return boxIntersectionArea(sh.box.aabbPx, fg.box.aabbPx) / fgArea >= 0.65;
        });
        if (enclosed.length === 1 && enclosed[0].kind === 'textbox') {
          const tb = enclosed[0];
          const tbArea = tb.box.wPx * tb.box.hPx;
          const inter = boxIntersectionArea(sh.box.aabbPx, tb.box.aabbPx);
          if (inter / tbArea >= 0.72 && tbArea / shArea >= 0.32) {
            h01.push(
              `G09_CAPSULE_SINGLE_SP: ${sTag} floating textbox "${tb.id}" overlaid on filled shape "${sh.id}" (${Math.round((inter / tbArea) * 100)}% covered) — put slot & paragraphs directly on the single <p:sp> shape`,
            );
          }
        }
      }
    }

    const pageSpec = pagesPlan?.pages?.find((p) => p.slideIndex === slide.slideIndex);
    if (pageSpec && Array.isArray(pageSpec.hardEntities) && pageSpec.hardEntities.length > 0 && slide.phase !== 'phase1') {
      const joined = slideAllTextParts.join(' ');
      for (const ent of pageSpec.hardEntities) {
        const key = typeof ent === 'string' ? ent : (ent?.name || ent?.label || '');
        if (key && !joined.includes(key)) {
          h03.push(`${sTag}: missing required hardEntity "${key}"`);
        }
      }
    }
  }

  const checks = [
    { check: 'H01_SPATIAL_FIT', status: h01.length > 0 ? 'fail' : 'pass', issues: h01 },
    { check: 'H02_EXPLICIT_CONTRAST', status: h02.length > 0 ? 'fail' : 'pass', issues: h02 },
    { check: 'H03_CONTENT_TRUTH', status: h03.length > 0 ? 'fail' : 'pass', issues: h03 },
  ];
  const failed = checks.filter((c) => c.status === 'fail');

  return {
    ok: failed.length === 0,
    checkedSlides: dirtySet ? Array.from(dirtySet) : (resolvedDeck.slides || []).map((s) => s.slideIndex),
    failedChecks: failed.map((c) => c.check),
    checks,
    warnings,
  };
}

export async function runV21HealthChecks(opts = {}) {
  return runV21HealthChecksSync(opts);
}
