/**
 * M3 Pure-Function Capsule Builder (`build-slide`) & O(N) Byte Linker (`pack`) (v1.0.0).
 * Strictly isolated: zero static imports from m0-intake, m1-strategy, m2-provider, or node:sqlite.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  validateDeckContract,
  validateSlideData,
  validateDeckManifestV21,
  isAppendixPage,
  bindDataToLayout,
  resolveDeckToSceneGraph,
  computeDeckSlotBudgets,
  compileSlideCapsule,
  linkCapsulesToPptx,
  linkCapsulesWithMasterTemplate,
  runOpcAndXmlIntegrityGates,
  runV21HealthChecks,
  sanitizePptxFilesAst,
  scanForbiddenTermsInPptxFiles,
  PLACEHOLDER_LEAK_RE,
  parseXml,
  findAll,
  getTextContent,
  readZip,
  writeZip,
  sha256Hex,
  utf8Encode,
} from '../../../pptx-core/index.mjs';
import { loadSystemFontRegistry } from '../font/system-fonts.mjs';
import { checkEnvironment, exportPptxToCleanPdf } from '../render/pipeline.mjs';
import { buildComparePdf, buildCompareSheetPng, buildOverlay3PanelPng, buildQaOverviewSheets, compareSlidePngs, evaluateStage3aVisualFidelity } from '../vision/compare.mjs';
import { resolveDeckConfigPath } from '../shared/config-loader.mjs';
import { detectUnslottedBusinessCopy, harvestTemplateIr } from '../shared/ir-cache.mjs';
import { collectSlideMediaAssets, resolveRefPngForPage, writeBlobToPool, resolveBlobBytes } from '../shared/blobs.mjs';
import { renderSingleCapsuleMicroPptx } from '../shared/schematic-render.mjs';
import { runCrossSlideAudit } from '../shared/cross-slide-audit.mjs';
import { validateDraftOutputPath, verifyCopyValidationReceipt } from '../shared/copy-receipt.mjs';
import {
  INTERNAL_GOVERNANCE_ECHO_RE,
  LEGIT_FALLBACK_REASONS,
  detectBorrowedDutyHijack,
  isCacheableExtractedProvenance,
  isSourceExtractedProvenance,
} from '../shared/governance-rules.mjs';
import {
  buildMissingAssetsFulfillmentPlan,
  computeDeckPlaceholderSummary,
  countLayoutForegroundImageSlots,
  countRenderedForegroundImages,
  evaluateMechanicalAuditBlockers,
  evaluateSkeletonIntegrity,
} from '../shared/skeleton-integrity.mjs';
import {
  auditCookieCutterLayouts,
  auditPlannedImagesDropped,
  auditUnwarrantedBoxChrome,
  computeContainerChromeStats,
  findRefPngSlideImageViolations,
} from './anti-cheat.mjs';

function computeRectIoU(a, b) {
  if (!a || !b) return 0;
  const ax = Number(a.x), ay = Number(a.y), aw = Number(a.w), ah = Number(a.h);
  const bx = Number(b.x), by = Number(b.y), bw = Number(b.w), bh = Number(b.h);
  if (![ax, ay, aw, ah, bx, by, bw, bh].every(Number.isFinite) || aw <= 0 || ah <= 0 || bw <= 0 || bh <= 0) return 0;
  const ix = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx));
  const iy = Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
  const inter = ix * iy;
  if (inter <= 0) return 0;
  const union = aw * ah + bw * bh - inter;
  return union > 0 ? inter / union : 0;
}

function normalizeRectObj(n) {
  if (!n || typeof n !== 'object') return null;
  const r = n.rect || n.box || null;
  if (r && typeof r === 'object') {
    const x = Number(r.x), y = Number(r.y), w = Number(r.w), h = Number(r.h);
    if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) return { x, y, w, h };
  }
  const x = Number(n.x), y = Number(n.y), w = Number(n.w ?? n.width), h = Number(n.h ?? n.height);
  if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) return { x, y, w, h };
  return null;
}

function collectLayoutTextSlotRects(layout) {
  const out = [];
  const seen = new Set();
  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (!n || typeof n !== 'object') continue;
      const type = String(n.type || '').toLowerCase();
      if (type === 'repeat' && typeof n.slot === 'string' && n.slot.trim()) {
        const repKey = n.slot.trim().replace(/^slot:/, '');
        const repRect = normalizeRectObj(n);
        const repLayout = String(n.layout || 'row').toLowerCase();
        const cellRects = [];
        if (repRect) {
          if (repLayout === 'column') {
            const count = Math.max(1, Number(n.baseCount || n.rows || 3));
            const gapY = Number(n.gapY ?? n.gap ?? 12);
            const cellH = Math.max(10, (repRect.h - gapY * (count - 1)) / count);
            for (let i = 0; i < count; i++) {
              cellRects.push({ x: repRect.x, y: repRect.y + i * (cellH + gapY), w: repRect.w, h: cellH });
            }
          } else {
            const cols = Math.max(1, Number(n.columns || n.baseCount || 3));
            const gapX = Number(n.gapX ?? n.gap ?? 16);
            const cellW = Math.max(10, (repRect.w - gapX * (cols - 1)) / cols);
            for (let i = 0; i < cols; i++) {
              cellRects.push({ x: repRect.x + i * (cellW + gapX), y: repRect.y, w: cellW, h: repRect.h });
            }
          }
        }
        const walkTpl = (it, localOffsetX = 0, localOffsetY = 0) => {
          if (!it || typeof it !== 'object') return;
          const itType = String(it.type || '').toLowerCase();
          const subName = it.subSlot
            ? String(it.subSlot)
            : (typeof it.slot === 'string' && it.slot.trim() ? it.slot.trim().replace(/^slot:/, '') : null);
          const localRect = normalizeRectObj(it);
          const ox = localRect ? localOffsetX + localRect.x : localOffsetX;
          const oy = localRect ? localOffsetY + localRect.y : localOffsetY;
          if (subName && itType !== 'image' && itType !== 'table' && itType !== 'chart') {
            const fullKey = `${repKey}.${subName}`;
            if (!seen.has(fullKey)) {
              seen.add(fullKey);
              const allCellRects = cellRects.map((cr) => (
                localRect
                  ? { x: cr.x + ox, y: cr.y + oy, w: localRect.w, h: localRect.h }
                  : cr
              ));
              out.push({ slot: fullKey, shortSubSlot: subName, rect: allCellRects[0] || null, allCellRects, isRepeatSub: true });
            }
          }
          if (Array.isArray(it.children)) it.children.forEach((c) => walkTpl(c, ox, oy));
        };
        if (n.itemTemplate) walkTpl(n.itemTemplate, 0, 0);
        continue;
      }
      if (typeof n.slot === 'string' && n.slot.trim() && type !== 'image' && type !== 'table' && type !== 'chart') {
        const normKey = n.slot.trim().replace(/^slot:/, '');
        if (!seen.has(normKey)) {
          seen.add(normKey);
          out.push({ slot: normKey, rect: normalizeRectObj(n) });
        }
      }
      if (Array.isArray(n.children)) walk(n.children);
    }
  };
  walk(layout?.nodes || []);
  return out;
}

function bindReferenceSlotsToLayout(layout, refSlotsDoc) {
  const refList = Array.isArray(refSlotsDoc?.slots) ? refSlotsDoc.slots : [];
  if (refList.length === 0) return {};
  const layoutSlots = collectLayoutTextSlotRects(layout);
  const byExactName = new Map();
  for (const r of refList) {
    if (r?.slot) byExactName.set(String(r.slot).replace(/^slot:/, ''), r);
  }
  const bindings = {};
  const usedRefSlots = new Set();

  // Pass 1: exact slot-name match
  for (const ls of layoutSlots) {
    const exact = byExactName.get(ls.slot) || (ls.shortSubSlot ? byExactName.get(ls.shortSubSlot) : null);
    if (exact) {
      usedRefSlots.add(exact.slot);
      bindings[ls.slot] = {
        refSlot: exact.slot,
        matchedBy: 'exact',
        origCharCount: Number(exact.origCharCount || String(exact.origText || '').replace(/\s+/g, '').length),
        origTextPreview: String(exact.origText || '').slice(0, 120),
      };
    }
  }

  // Pass 2: spatial IoU >= 0.45 fallback for renamed / restructured slots (including ALL cards of lifted repeats)
  for (const ls of layoutSlots) {
    if (bindings[ls.slot]) continue;
    const probeRects = Array.isArray(ls.allCellRects) && ls.allCellRects.length > 0
      ? ls.allCellRects
      : (ls.rect ? [ls.rect] : []);
    if (probeRects.length === 0) continue;
    const matched = [];
    for (const pr of probeRects) {
      let bestRef = null;
      let bestIoU = 0;
      for (const r of refList) {
        if (!r?.rect || usedRefSlots.has(r.slot)) continue;
        const iou = computeRectIoU(pr, r.rect);
        if (iou > bestIoU) {
          bestIoU = iou;
          bestRef = r;
        }
      }
      if (bestRef && bestIoU >= 0.45) {
        usedRefSlots.add(bestRef.slot);
        matched.push({ ref: bestRef, iou: bestIoU });
      }
    }
    if (matched.length > 0) {
      const first = matched[0];
      bindings[ls.slot] = {
        refSlot: first.ref.slot,
        ...(matched.length > 1 ? { allRefSlots: matched.map((m) => m.ref.slot) } : {}),
        matchedBy: 'spatial-iou',
        iou: Math.round(first.iou * 100) / 100,
        origCharCount: Number(first.ref.origCharCount || String(first.ref.origText || '').replace(/\s+/g, '').length),
        origTextPreview: String(first.ref.origText || '').slice(0, 120),
      };
    }
  }
  return bindings;
}

function computePaletteHueSpreadDeg(palette) {
  if (!palette || typeof palette !== 'object') return null;
  const hexes = [];
  for (const k of ['primary', 'secondary', 'accent', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6']) {
    if (typeof palette[k] === 'string') hexes.push(palette[k]);
  }
  if (Array.isArray(palette.chartPalette)) {
    for (const c of palette.chartPalette) {
      if (typeof c === 'string') hexes.push(c);
    }
  }
  const hues = [];
  for (const raw of hexes) {
    const m = String(raw || '').trim().match(/^#?([0-9a-f]{6})$/i);
    if (!m) continue;
    const n = parseInt(m[1], 16);
    const r = ((n >> 16) & 255) / 255;
    const g = ((n >> 8) & 255) / 255;
    const b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const d = max - min;
    const l = (max + min) / 2;
    const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    if (s < 0.15) continue;
    let h = 0;
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
    hues.push(h);
  }
  if (hues.length < 2) return 0;
  let maxDist = 0;
  for (let i = 0; i < hues.length; i++) {
    for (let j = i + 1; j < hues.length; j++) {
      const diff = Math.abs(hues[i] - hues[j]);
      const circ = Math.min(diff, 360 - diff);
      if (circ > maxDist) maxDist = circ;
    }
  }
  return Math.round(maxDist);
}

function collectBoundImagePathsFromData(dataObj) {
  const out = [];
  const walk = (val) => {
    if (!val) return;
    if (typeof val === 'string') {
      const s = val.trim();
      if (/\.(?:png|jpe?g|webp|gif|svg)$/i.test(s)) out.push(s);
      return;
    }
    if (Array.isArray(val)) {
      val.forEach(walk);
      return;
    }
    if (typeof val === 'object') {
      if (typeof val.src === 'string' && val.src.trim()) out.push(val.src.trim());
      if (typeof val.imageSrc === 'string' && val.imageSrc.trim()) out.push(val.imageSrc.trim());
      for (const [k, v] of Object.entries(val)) {
        if (k === 'src' || k === 'imageSrc') continue;
        walk(v);
      }
    }
  };
  walk(dataObj?.slotBindings);
  walk(dataObj?.slots);
  return [...new Set(out)];
}

function runPairDiffersStyle(a, b) {
  if (!a || !b) return false;
  return Boolean(a.bold) !== Boolean(b.bold)
    || (a.fontWeight ?? null) !== (b.fontWeight ?? null)
    || Boolean(a.italic) !== Boolean(b.italic)
    || (a.color ?? null) !== (b.color ?? null)
    || (a.highlight ?? null) !== (b.highlight ?? null)
    || (a.fontSize ?? null) !== (b.fontSize ?? null);
}

function nodeExpectsLeadColon(n) {
  if (!n || !Array.isArray(n.paragraphs)) return false;
  return n.paragraphs.some((p) => Array.isArray(p?.runs) && p.runs.length >= 2 && runPairDiffersStyle(p.runs[0], p.runs[1]));
}

function buildNodeSlotGuide(n, slotInlineStyles = null) {
  const expectsLeadColon = nodeExpectsLeadColon(n);
  const g = n?.slotGuide && typeof n.slotGuide === 'object' ? n.slotGuide : {};
  const visualRole = g.visualRole || n?.visualRole || null;
  const rhythm = g.rhythm || n?.rhythm || null;
  const charHint = g.charHint || n?.charHint || null;
  const slotRoles = slotInlineStyles && typeof slotInlineStyles === 'object'
    ? Object.keys(slotInlineStyles).filter((k) => k && slotInlineStyles[k] && typeof slotInlineStyles[k] === 'object')
    : [];
  const guide = {};
  if (expectsLeadColon) guide.expectsLeadColon = true;
  if (visualRole) guide.visualRole = String(visualRole);
  if (rhythm) guide.rhythm = String(rhythm);
  if (charHint) guide.charHint = String(charHint);
  if (slotRoles.length > 0) guide.supportedInlineRoles = slotRoles;
  return Object.keys(guide).length > 0 ? guide : null;
}

export function extractLayoutSlotMetadata(layout) {
  const allowedSlots = [];
  const requiredSlots = [];
  const optionalSlots = [];
  const repeatSlots = [];
  const tableSlots = [];
  const imageSlots = [];
  const slotInlineStyles = {};
  const slotGuides = {};
  const slotMetaByKey = {};
  const supportedInlineRoleSet = new Set();
  const seen = new Set();

  if (layout?.inlineStyles && typeof layout.inlineStyles === 'object') {
    for (const [k, v] of Object.entries(layout.inlineStyles)) {
      if (k !== 'bySlot' && v && typeof v === 'object') supportedInlineRoleSet.add(k);
    }
  }

  const walk = (nodes) => {
    for (const n of nodes || []) {
      if (!n || typeof n !== 'object') continue;
      if (typeof n.slot === 'string' && n.slot.trim()) {
        const s = n.slot.trim();
        const normKey = s.startsWith('slot:') ? s.slice(5) : s;
        if (!seen.has(s)) {
          seen.add(s);
          allowedSlots.push(s);
          if (n.optional) optionalSlots.push(s);
          else requiredSlots.push(s);
        }
        if (n.inlineStyles && typeof n.inlineStyles === 'object') {
          slotInlineStyles[s] = n.inlineStyles;
          for (const [k, v] of Object.entries(n.inlineStyles)) {
            if (v && typeof v === 'object') supportedInlineRoleSet.add(k);
          }
        }
        const guide = buildNodeSlotGuide(n, n.inlineStyles || null);
        if (guide) {
          slotGuides[normKey] = guide;
          if (guide.expectsLeadColon) supportedInlineRoleSet.add('lead');
        }
        if (n.slotMeta && typeof n.slotMeta === 'object') {
          slotMetaByKey[normKey] = {
            ...(typeof n.slotMeta.origCharCount === 'number' ? { origCharCount: n.slotMeta.origCharCount } : {}),
            ...(typeof n.slotMeta.origLineCount === 'number' ? { origLineCount: n.slotMeta.origLineCount } : {}),
            ...(n.slotMeta.spatialZone ? { spatialZone: String(n.slotMeta.spatialZone) } : {}),
            ...(typeof n.slotMeta.origText === 'string' && n.slotMeta.origText.trim()
              ? { origText: n.slotMeta.origText.trim(), ...(typeof n.slotMeta.origCharCount !== 'number' ? { origCharCount: n.slotMeta.origText.replace(/\s+/g, '').length } : {}) }
              : {}),
            ...(Array.isArray(n.slotMeta.origRows) ? { origRows: n.slotMeta.origRows } : {}),
          };
        }
        if (n.type === 'repeat') {
          const subSlots = [];
          const walkSub = (it) => {
            if (!it || typeof it !== 'object') return;
            const subName = it.subSlot
              ? String(it.subSlot)
              : (typeof it.slot === 'string' && it.slot.trim() ? (it.slot.startsWith('slot:') ? it.slot.slice(5) : it.slot.trim()) : null);
            if (subName) {
              subSlots.push(subName);
              const subGuide = buildNodeSlotGuide(it, it.inlineStyles || null);
              if (subGuide) {
                slotGuides[`${normKey}.${subName}`] = subGuide;
                if (subGuide.expectsLeadColon) supportedInlineRoleSet.add('lead');
              }
              if (it.slotMeta && typeof it.slotMeta === 'object') {
                slotMetaByKey[`${normKey}.${subName}`] = {
                  ...(typeof it.slotMeta.origCharCount === 'number' ? { origCharCount: it.slotMeta.origCharCount } : {}),
                  ...(typeof it.slotMeta.origLineCount === 'number' ? { origLineCount: it.slotMeta.origLineCount } : {}),
                  ...(it.slotMeta.spatialZone ? { spatialZone: String(it.slotMeta.spatialZone) } : {}),
                  ...(typeof it.slotMeta.origText === 'string' && it.slotMeta.origText.trim()
                    ? { origText: it.slotMeta.origText.trim(), ...(typeof it.slotMeta.origCharCount !== 'number' ? { origCharCount: it.slotMeta.origText.replace(/\s+/g, '').length } : {}) }
                    : {}),
                };
              }
            }
            if (it.type === 'image') {
              imageSlots.push({
                slot: subName ? `${normKey}.${subName}` : s,
                id: it.id,
                inRepeat: true,
                repeatSlot: normKey,
                optional: Boolean(it.optional),
                rect: it.rect || null,
              });
            }
            if (Array.isArray(it.children)) it.children.forEach(walkSub);
          };
          walkSub(n.itemTemplate);
          repeatSlots.push({
            slot: s,
            id: n.id,
            layout: n.layout || 'grid',
            columns: n.columns ?? null,
            subSlots: [...new Set(subSlots)],
          });
        } else if (n.type === 'table') {
          tableSlots.push({
            slot: s,
            id: n.id,
            colCount: Array.isArray(n.columns) && n.columns.length > 0 ? n.columns.length : 4,
            hasHeaderFill: Boolean(n.headerFill),
            hasStripeFill: Boolean(n.stripeFill),
          });
        } else if (n.type === 'image') {
          imageSlots.push({
            slot: s,
            id: n.id,
            optional: Boolean(n.optional),
            rect: n.rect || null,
          });
        }
      }
      if (Array.isArray(n.children)) walk(n.children);
    }
  };
  walk(layout?.nodes || []);

  return {
    allowedSlots,
    requiredSlots,
    optionalSlots,
    repeatSlots,
    tableSlots,
    imageSlots,
    inlineStyles: {
      ...(layout?.inlineStyles && typeof layout.inlineStyles === 'object' ? layout.inlineStyles : {}),
      ...(Object.keys(slotInlineStyles).length > 0 ? { bySlot: slotInlineStyles } : {}),
    },
    supportedInlineRoles: [...supportedInlineRoleSet],
    slotGuides,
    slotMeta: slotMetaByKey,
  };
}

/**
 * Synthesize ultra-clean, capacity-capped neutral wireframe preview bindings for Stage 3A `lock-layout --compare`
 * (ADR-033 + ADR-039 + ADR-042). Never stuffs fake Chinese prose or overflows 1-char badges; never alters `layoutSha256`.
 */
/**
 * Synthesize preview bindings for Stage 3A `lock-layout` (ADR-033 + ADR-080):
 *   - Prefers real original slide text (`origText` / `origRows` from `slotMeta`, `layout.origSlotTexts`,
 *     or `reference_slots.json`) so Stage 3A verifies 1:1 visual alignment with original text against `CP_*.png`!
 *   - Falls back to clean capacity-capped neutral wireframe tokens only when no original text exists.
 */
function buildWireframePreviewBindings({ meta, slideBudgets = [], layout = null, refSlotsDoc = null, referenceSlotBindings = null }) {
  const bindings = {};
  const budgetBySlot = new Map();
  for (const b of slideBudgets || []) {
    const k = String(b.slot || '').replace(/^slot:/, '');
    if (k) budgetBySlot.set(k, b);
  }
  const refBySlot = new Map();
  for (const r of refSlotsDoc?.slots || []) {
    if (r?.slot) refBySlot.set(String(r.slot).replace(/^slot:/, ''), r);
  }
  const origMap = layout?.origSlotTexts && typeof layout.origSlotTexts === 'object' ? layout.origSlotTexts : {};
  const lookupOrigText = (slotKey) => {
    const direct = origMap[slotKey] ?? origMap[`slot:${slotKey}`] ?? meta.slotMeta?.[slotKey]?.origText;
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    const bound = referenceSlotBindings?.[slotKey];
    if (bound?.refSlot && refBySlot.has(String(bound.refSlot).replace(/^slot:/, ''))) {
      const rec = refBySlot.get(String(bound.refSlot).replace(/^slot:/, ''));
      if (typeof rec?.origText === 'string' && rec.origText.trim()) return rec.origText.trim();
    }
    if (typeof bound?.origTextPreview === 'string' && bound.origTextPreview.trim()) return bound.origTextPreview.trim();
    const exactRec = refBySlot.get(slotKey);
    if (typeof exactRec?.origText === 'string' && exactRec.origText.trim()) return exactRec.origText.trim();
    return null;
  };
  let usedOriginalTextCount = 0;

  const makeWireText = (slotKey, fallbackLen = 10) => {
    const orig = lookupOrigText(slotKey);
    if (orig) {
      usedOriginalTextCount++;
      return orig;
    }
    const sMeta = meta.slotMeta?.[slotKey];
    const b = budgetBySlot.get(slotKey);
    const hardCap = typeof b?.maxCjkChars === 'number' && b.maxCjkChars > 0 ? b.maxCjkChars : 48;
    let targetLen = fallbackLen;
    if (typeof sMeta?.origCharCount === 'number' && sMeta.origCharCount > 0) {
      targetLen = sMeta.origCharCount;
    } else if (b && typeof b.maxCjkChars === 'number' && b.maxCjkChars > 0) {
      targetLen = b.maxCjkChars <= 3 ? b.maxCjkChars : Math.min(Math.max(3, Math.round(b.maxCjkChars * 0.6)), 32);
    }
    targetLen = Math.max(1, Math.min(hardCap, 36, targetLen));
    if (targetLen === 1) return 'A';
    if (targetLen === 2) return 'Aa';
    const seed = 'Aa Bb Cc Dd Ee Ff Gg Hh Ii Jj Kk Ll Mm Nn ';
    let out = '';
    while (out.length < targetLen) out += seed;
    return out.slice(0, targetLen).trim() || 'Aa';
  };

  const repeatKeys = new Set((meta.repeatSlots || []).map((r) => String(r.slot || '').replace(/^slot:/, '')));
  const tableKeys = new Set((meta.tableSlots || []).map((t) => String(t.slot || '').replace(/^slot:/, '')));
  const imageKeys = new Set((meta.imageSlots || []).filter((i) => !i.inRepeat).map((i) => String(i.slot || '').replace(/^slot:/, '')));
  const repeatImageKeys = new Set((meta.imageSlots || []).filter((i) => i.inRepeat).map((i) => String(i.slot || '').replace(/^slot:/, '')));

  for (const rawSlot of meta.allowedSlots || []) {
    const k = String(rawSlot).replace(/^slot:/, '');
    if (repeatKeys.has(k) || tableKeys.has(k) || imageKeys.has(k)) continue;
    bindings[k] = makeWireText(k, 10);
  }

  for (const rep of meta.repeatSlots || []) {
    const k = String(rep.slot || '').replace(/^slot:/, '');
    const cols = Number(rep.columns);
    const count = (Number.isFinite(cols) && cols >= 2)
      ? (rep.layout === 'grid' ? Math.min(6, cols * 2) : Math.min(6, cols))
      : 3;
    const items = [];
    for (let i = 0; i < count; i++) {
      const obj = {};
      for (const sub of rep.subSlots || []) {
        const fullKey = `${k}.${sub}`;
        if (repeatImageKeys.has(fullKey)) continue;
        if (/^(?:num|no|idx|index|seq|step)$/i.test(sub)) {
          obj[sub] = String(i + 1).padStart(2, '0');
        } else {
          obj[sub] = makeWireText(fullKey, 8);
        }
      }
      items.push(obj);
    }
    bindings[k] = { items };
  }

  for (const tbl of meta.tableSlots || []) {
    const k = String(tbl.slot || '').replace(/^slot:/, '');
    const origRows = origMap[k]?.rows
      || meta.slotMeta?.[k]?.origRows
      || refBySlot.get(k)?.origRows
      || null;
    if (Array.isArray(origRows) && origRows.length >= 2) {
      usedOriginalTextCount++;
      bindings[k] = { headers: origRows[0], rows: origRows.slice(1) };
      continue;
    }
    const nCols = Math.max(2, Math.min(6, Number(tbl.colCount) || 4));
    const headers = Array.from({ length: nCols }, (_, i) => `Col ${i + 1}`);
    const rows = Array.from({ length: 3 }, (_, r) =>
      Array.from({ length: nCols }, (_, c) => (c === 0 ? `Row ${r + 1}` : 'Sample')),
    );
    bindings[k] = { headers, rows };
  }

  return { bindings, usedOriginalText: usedOriginalTextCount > 0 };
}

/**
 * ADR-017 (Stage 3A Cryptographic Skeleton Lock):
 * Validates pure visual `layout.json` (zero unslotted business copy), computes exact per-slot
 * character budgets via `computeDeckSlotBudgets`, optionally renders & compares skeleton vs ref PNG,
 * writes `layout.lock.json` (SHA-256 lock for Stage 3B), and harvests clean IR into `~/.yuanmou-ppt/ir-cache/`.
 */
export async function runLockLayout({
  contractPath,
  layoutPath,
  outLockPath = null,
  pageId = null,
  refPng = null,
  refDir = null,
  qaDir = null,
  renderPreview = false,
  xray = false,
  dbPath = null,
}) {
  const absLayoutPath = path.resolve(layoutPath);
  const rawLayoutText = readFileSync(absLayoutPath, 'utf8');
  const layout = JSON.parse(rawLayoutText);

  const copyGuard = detectUnslottedBusinessCopy(layout);
  if (!copyGuard.clean) {
    return {
      ok: false,
      stage: 'lock-layout-purity-gate',
      errorCode: 'UNSLOTTED_BUSINESS_COPY_IN_SKELETON',
      offendingNodes: copyGuard.offendingNodes,
      error: `Stage 3A layout.json contains unslotted business copy (${copyGuard.offendingNodes.map((o) => o.id).join(', ')}). Keep layout.json 100% pure template skeleton with slots!`,
    };
  }

  const effectiveContractPath = resolveDeckConfigPath(
    contractPath,
    path.dirname(path.resolve(contractPath || 'YuanMouPPT/deck.json')),
    false,
  );
  const rawContract = JSON.parse(readFileSync(effectiveContractPath, 'utf8'));
  const contract = {
    ...rawContract,
    canvas: rawContract.canvas || { widthPx: 1280, heightPx: 720 },
    fonts: rawContract.fonts || { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
    safeArea: rawContract.safeArea || { top: 40, right: 48, bottom: 36, left: 48 },
  };
  const baseDir = path.dirname(path.resolve(effectiveContractPath));
  const refPngViolations = findRefPngSlideImageViolations(layout, {
    baseDir,
    refDir: refDir ? path.resolve(refDir) : null,
    slideDir: path.dirname(absLayoutPath),
  });
  if (refPngViolations.length > 0) {
    return {
      ok: false,
      stage: 'ref-png-image-gate',
      errorCode: 'REF_PNG_USED_AS_SLIDE_IMAGE',
      offendingImages: refPngViolations,
      error: 'REF_PNG_USED_AS_SLIDE_IMAGE: YuanMouPPT/refs/*.png are reference layout blueprints to redraw cleanly with vectors + client assets — NEVER embed ref screenshots as slide images or backgrounds!',
    };
  }
  const effectivePageId = pageId || layout.pageId || layout.id || path.basename(path.dirname(absLayoutPath));

  let skeletonBrief = null;
  const skelBriefPath = path.join(path.dirname(absLayoutPath), 'skeleton_brief.json');
  if (existsSync(skelBriefPath)) {
    try { skeletonBrief = JSON.parse(readFileSync(skelBriefPath, 'utf8')); } catch { /* ignore */ }
  }
  // ADR-033: Fall back to sibling skeleton_brief.json for selectedTemplateId so ir-cache harvest stays alive
  const selectedTemplateId = layout.selectedTemplateId || skeletonBrief?.selectedTemplateId || null;

  const fontRegistry = loadSystemFontRegistry(contract);
  const mediaAssets = collectSlideMediaAssets(layout, baseDir, [path.dirname(absLayoutPath)]);
  const resolvedDeck = resolveDeckToSceneGraph({
    contract: { ...contract, schemaVersion: '2.3' },
    slides: [{ ...layout, pageId: effectivePageId, slideIndex: layout.slideIndex ?? 1, phase: 'phase1', autoFix: false }],
    fontRegistry,
    mediaAssets,
  });
  const meta = extractLayoutSlotMetadata(layout);
  const budgetsDoc = computeDeckSlotBudgets(resolvedDeck, fontRegistry);
  const slideBudgets = (budgetsDoc?.slides?.[0]?.slots || []).map((b) => {
    const k = String(b.slot || '').replace(/^slot:/, '');
    const sm = meta.slotMeta?.[k];
    return sm ? { ...b, ...sm } : b;
  });
  const layoutSha256 = sha256Hex(rawLayoutText);

  const effectiveRefDir = refDir ? path.resolve(refDir) : path.resolve(baseDir, 'refs');
  let resolvedRefPng = resolveRefPngForPage({
    explicitRef: refPng,
    refDir: effectiveRefDir,
    pageId: effectivePageId,
    slideIndex: layout.slideIndex ?? 1,
  });
  if (!resolvedRefPng && skeletonBrief?.refPngPath && existsSync(skeletonBrief.refPngPath)) {
    resolvedRefPng = path.resolve(skeletonBrief.refPngPath);
  }

  const warnings = [];
  const slideDirPath = path.dirname(absLayoutPath);

  // ADR-062 (P0-6 + P1-2): Inspect sibling extract_report.json (containerDna) & reference_slots.json (full origText)
  let extractReport = null;
  const extractReportPath = path.join(slideDirPath, 'extract_report.json');
  if (existsSync(extractReportPath)) {
    try { extractReport = JSON.parse(readFileSync(extractReportPath, 'utf8')); } catch { /* ignore */ }
  }
  const containerChromeAudit = auditUnwarrantedBoxChrome(layout, extractReport);
  if (!containerChromeAudit.ok) {
    return {
      ok: false,
      stage: 'container-chrome-gate',
      errorCode: 'UNWARRANTED_BOX_CHROME',
      pageId: effectivePageId,
      containerChromeAudit,
      error: `UNWARRANTED_BOX_CHROME: ${containerChromeAudit.reasons.join('; ')} — keep the source template's borderless/editorial visual DNA instead of inventing bordered/shadowed card boxes.`,
    };
  }
  if (containerChromeAudit.severity === 'warn') {
    warnings.push(`UNWARRANTED_BOX_CHROME: ${containerChromeAudit.reasons.join('; ')}`);
  }

  let referenceSlotsPath = null;
  let refSlotsDoc = null;
  let referenceSlotBindings = {};
  let pendingSynthRefSlotsDoc = null;
  const candidateRefSlotsPath = path.join(slideDirPath, 'reference_slots.json');
  let loadedNativeRefSlots = false;
  if (existsSync(candidateRefSlotsPath)) {
    try {
      const existingRef = JSON.parse(readFileSync(candidateRefSlotsPath, 'utf8'));
      if (existingRef && existingRef.sourceFormat !== 'cp_png_replica') {
        refSlotsDoc = existingRef;
        referenceSlotsPath = candidateRefSlotsPath;
        referenceSlotBindings = bindReferenceSlotsToLayout(layout, refSlotsDoc);
        loadedNativeRefSlots = true;
      }
    } catch { /* ignore */ }
  }
  if (!loadedNativeRefSlots) {
    // ADR-080: When Stage 3A builds from `CP_*.png` and records `slotMeta.origText` or `layout.origSlotTexts`,
    // synthesize `reference_slots.json` in memory first and persist ONLY after all Stage 3A gates pass!
    const origTop = layout?.origSlotTexts && typeof layout.origSlotTexts === 'object' ? layout.origSlotTexts : {};
    const synthSlots = [];
    let refTotalChars = 0;
    const budgetBySlot = new Map(slideBudgets.map((b) => [String(b.slot || '').replace(/^slot:/, ''), b]));
    for (const rawSlot of meta.allowedSlots || []) {
      const k = String(rawSlot).replace(/^slot:/, '');
      const sm = meta.slotMeta?.[k] || {};
      const topVal = origTop[k] ?? origTop[`slot:${k}`];
      const origRows = Array.isArray(topVal?.rows) ? topVal.rows : (Array.isArray(sm.origRows) ? sm.origRows : null);
      const origText = typeof topVal === 'string'
        ? topVal.trim()
        : (typeof sm.origText === 'string' ? sm.origText.trim() : (origRows ? origRows.map((r) => (Array.isArray(r) ? r.join(' | ') : '')).join('\n') : ''));
      if (!origText && !origRows) continue;
      const b = budgetBySlot.get(k);
      const charCnt = origText.replace(/\s+/g, '').length;
      refTotalChars += charCnt;
      synthSlots.push({
        slot: k,
        ...(origRows ? { kind: 'table', origRows } : {}),
        ...(b?.boxPx ? { rect: { x: b.boxPx.x, y: b.boxPx.y, w: b.boxPx.w, h: b.boxPx.h } } : {}),
        ...(b?.fontSizePt ? { fontSize: b.fontSizePt, bold: Boolean(b.bold), align: b.align || 'left' } : {}),
        origCharCount: charCnt,
        origText,
      });
    }
    if (synthSlots.length > 0) {
      pendingSynthRefSlotsDoc = {
        schemaVersion: '2.3',
        pageId: effectivePageId,
        sourceFormat: 'cp_png_replica',
        refTotalChars,
        slots: synthSlots,
      };
      refSlotsDoc = pendingSynthRefSlotsDoc;
      referenceSlotsPath = candidateRefSlotsPath;
      referenceSlotBindings = bindReferenceSlotsToLayout(layout, refSlotsDoc);
    }
  }

  // ADR-069 / ADR-074 / ADR-075: Single-source provenance & LEGIT_FALLBACK_REASONS check
  const isSourceExtracted = isSourceExtractedProvenance(layout) || extractReport?.ok === true;

  if (skeletonBrief) {
    const extractFailedHard = extractReport && extractReport.ok === false && !LEGIT_FALLBACK_REASONS.has(extractReport.reason);
    const hasLegitFallback = extractReport && extractReport.ok === false && LEGIT_FALLBACK_REASONS.has(extractReport.reason);
    const expectsSourceExtraction = ['pptx', 'pdf'].includes(String(skeletonBrief.sourceFormat || '').toLowerCase());
    if (extractFailedHard || (expectsSourceExtraction && !isSourceExtracted && !hasLegitFallback)) {
      return {
        ok: false,
        stage: 'extraction-provenance-gate',
        errorCode: 'EXTRACTION_BYPASSED',
        pageId: effectivePageId,
        selectedTemplateId,
        sourceFormat: skeletonBrief.sourceFormat || null,
        extractReportReason: extractReport?.reason || null,
        error: `EXTRACTION_BYPASSED: ${effectivePageId} references ${skeletonBrief.sourceFormat || 'source'} template ${selectedTemplateId} without verified source extraction (_provenance=pptx_native|pdf_vector|pdf_raster_ocr|bitmap_ocr). Re-run extract-pptx-layout / extract-pptx-batch instead of hand-drawing a replacement layout.`,
      };
    }
  }

  // ADR-070 / ADR-071 / ADR-073 / ADR-076: Single-source 5-invariant skeleton integrity gate
  // covering native PPTX, vector PDF, and HIGH-confidence raster OCR skeletons.
  const effPageType = String(layout.pageType || skeletonBrief?.pageType || '').toLowerCase();
  const integrityRes = evaluateSkeletonIntegrity(layout, extractReport, {
    pageType: effPageType,
    metaImageSlotsCount: meta.imageSlots.length,
  });
  if (!integrityRes.ok) {
    return {
      ok: false,
      stage: 'skeleton-integrity-gate',
      errorCode: 'EXTRACTED_SKELETON_MUTILATED',
      pageId: effectivePageId,
      origImageSlotCount: integrityRes.origImageSlotCount,
      layoutImageSlotsCount: integrityRes.layoutImageSlotsCount,
      origNodeCount: integrityRes.origNodeCount,
      layoutNodeCount: integrityRes.layoutNodeCount,
      layoutChartCount: integrityRes.layoutChartCount,
      reasons: integrityRes.reasons,
      error: `EXTRACTED_SKELETON_MUTILATED: ${effectivePageId} mutilated its 1:1 extracted skeleton (${integrityRes.reasons.join('; ')}). 1:1 replication is mandatory: keep extracted nodes, presets, visual paint, container geometry, and required image slots intact; if client assets are insufficient, re-select a 0-1 image template in M2 rather than stripping/hiding slots in M3.`,
    };
  }

  const refSlotImgMatch = String(skeletonBrief?.slot_v2 || '').match(/(?:image_slots|image|img|photo|图)[^\d]{0,6}(\d+)/i);
  const refImageSlotHint = Number(skeletonBrief?.refImageSlots ?? (refSlotImgMatch ? Number(refSlotImgMatch[1]) : 0));
  // ADR-080: Zero-photo guard — forbid inventing dashed image placeholder boxes on `photoDependency === 'zero_photo'` slides (e.g. 3 gradient circles)
  if (
    skeletonBrief
    && !isSourceExtracted
    && skeletonBrief.photoDependency === 'zero_photo'
    && refImageSlotHint === 0
    && meta.imageSlots.length > 0
  ) {
    return {
      ok: false,
      stage: 'zero-photo-fidelity-gate',
      errorCode: 'IMAGE_SLOT_ON_ZERO_PHOTO_TEMPLATE',
      pageId: effectivePageId,
      declaredImageSlots: meta.imageSlots.map((s) => s.slot),
      error: `IMAGE_SLOT_ON_ZERO_PHOTO_TEMPLATE: ${effectivePageId} reference template has photoDependency="zero_photo" (0 image slots), yet layout.json created image placeholder slot(s) (${meta.imageSlots.map((s) => s.slot).join(', ')}). Draw circles, spheres, and decorative cards as native editable vector shapes 1:1 against refs/${effectivePageId}.png!`,
    };
  }
  const hasRealImageOrBackdrop = (Array.isArray(layout.nodes) ? layout.nodes : []).some(
    (n) => n && n.type === 'image' && (n.isBackdrop || n.placeholder || n.slot || n.src),
  );
  const hasVectorClipartShape = (Array.isArray(layout.nodes) ? layout.nodes : []).some(
    (n) => n && (n.type === 'shape' || n.type === 'svgPath'),
  );
  const hasSourceFormatExpectation = ['pptx', 'pdf'].includes(String(skeletonBrief?.sourceFormat || '').toLowerCase());
  const isUniformWhiteCanvas = contract?.whiteCanvasRecolor === true
    || String(contract?.canvasTonePolicy || '').trim().toLowerCase() === 'uniform_white';
  const contractImageSlotPolicy = String(contract?.imageSlotPolicy || '').trim().toLowerCase();
  if (
    skeletonBrief
    && !isSourceExtracted
    && skeletonBrief.photoDependency !== 'baked_diagram_or_table'
    && skeletonBrief.photoDependency !== 'zero_photo'
    && refImageSlotHint >= 2
    && !hasRealImageOrBackdrop
    && (hasSourceFormatExpectation || hasVectorClipartShape || Boolean(resolvedRefPng))
  ) {
    return {
      ok: false,
      stage: 'clipart-photo-gate',
      errorCode: 'CLIPART_ON_PHOTO_TEMPLATE',
      pageId: effectivePageId,
      refImageSlotHint,
      error: `CLIPART_ON_PHOTO_TEMPLATE: ${effectivePageId} targets a photo-bearing template (~${refImageSlotHint} image slots) with zero extracted/declared image or backdrop nodes. Keep the photo slot geometry as replaceable image node(s) or generate a clean-plate backdrop instead of drawing vector clipart.`,
    };
  }
  // ADR-082: Cheat-proof 1:1 Foreground Image-Slot Conservation — blocks replacing 3+ foreground screenshots/note-cards/product photos
  // with a single `optional: true` decoy or a full-bleed `isBackdrop: true` texture!
  const fgImgStats = countLayoutForegroundImageSlots(layout);
  if (
    skeletonBrief
    && !isSourceExtracted
    && skeletonBrief.photoDependency !== 'baked_diagram_or_table'
    && skeletonBrief.photoDependency !== 'zero_photo'
    && contractImageSlotPolicy !== 'strict'
    && !['cover', 'section', 'ending'].includes(effPageType)
    && refImageSlotHint >= 3
  ) {
    const minFgSlots = Math.max(2, Math.ceil(refImageSlotHint * 0.5));
    if (fgImgStats.total < minFgSlots || fgImgStats.required === 0) {
      return {
        ok: false,
        stage: 'image-slot-conservation-gate',
        errorCode: 'IMAGE_SLOTS_CASTRATED',
        pageId: effectivePageId,
        refImageSlotHint,
        foregroundImageSlots: fgImgStats.total,
        requiredForegroundImageSlots: fgImgStats.required,
        minRequiredForegroundSlots: minFgSlots,
        error: `IMAGE_SLOTS_CASTRATED: ${effectivePageId} reference slide carries ~${refImageSlotHint} foreground image/screenshot/note-card slots, yet layout.json preserved only ${fgImgStats.total} foreground image slot(s) (${fgImgStats.required} non-optional; isBackdrop does NOT count as foreground evidence slots). Preserve reference foreground image slots 1:1 with placeholder: true + slotMeta.mediaHint instead of deleting them or marking all slots optional: true!`,
      };
    }
  }
  if (refImageSlotHint >= 2 && meta.imageSlots.length === 0) {
    warnings.push(`TEMPLATE_IMAGE_DROPPED: reference template declares ~${refImageSlotHint} image slots, but layout.json defines 0 image nodes. Verify this is intentional rather than converting a photo template into text cards.`);
  }
  if (!isSourceExtracted) {
    const rawLayoutTextProbe = JSON.stringify(layout.nodes || []);
    if (/[◀▶◁▷◄►]/.test(rawLayoutTextProbe)) {
      warnings.push(`VECTOR_ARROW_DEGENERATED_TO_GLYPH: ${effectivePageId} uses Unicode triangle glyphs (◀/▶) inside text/shapes — draw authentic curved/dotted arcs, arrowheads, and connectors via native svgPath or connector nodes 1:1 against refs/${effectivePageId}.png.`);
    }
  }

  // ADR-080: Always populate preview bindings (preferring real original slide text `origText`) & run `H02_EXPLICIT_CONTRAST` BEFORE locking!
  const { bindings: previewBindings, usedOriginalText } = buildWireframePreviewBindings({
    meta,
    slideBudgets,
    layout,
    refSlotsDoc,
    referenceSlotBindings,
  });
  const previewDeck = resolveDeckToSceneGraph({
    contract: { ...contract, schemaVersion: '2.3' },
    slides: [{
      ...layout,
      pageId: effectivePageId,
      slideIndex: layout.slideIndex ?? 1,
      phase: 'phase1',
      autoFix: false,
      slotBindings: previewBindings,
    }],
    fontRegistry,
    mediaAssets,
  });
  const resolvedPreviewSlide = previewDeck.slides[0];
  const previewHealth = await runV21HealthChecks({
    resolvedDeck: previewDeck,
    dirtySlideIndices: [resolvedPreviewSlide.slideIndex],
    authorizedGaps: [],
  });
  const h01Check3a = (previewHealth.checks || []).find((c) => c.check === 'H01_SPATIAL_FIT');
  const g09Issues3a = (h01Check3a?.issues || []).filter((iss) => iss.includes('G09_CAPSULE_SINGLE_SP'));
  if (g09Issues3a.length > 0) {
    return {
      ok: false,
      stage: 'stage3a-single-shape-gate',
      errorCode: 'G09_CAPSULE_SINGLE_SP',
      pageId: effectivePageId,
      issues: g09Issues3a,
      error: `${g09Issues3a[0]} (single-shape rich-text rule: never stack a floating textbox on top of a single filled shape!).`,
    };
  }
  const h02Check = (previewHealth.checks || []).find((c) => c.check === 'H02_EXPLICIT_CONTRAST');
  if (h02Check && h02Check.status === 'fail' && Array.isArray(h02Check.issues) && h02Check.issues.length > 0) {
    return {
      ok: false,
      stage: 'stage3a-contrast-gate',
      errorCode: 'STAGE3A_CONTRAST_FAILURE',
      pageId: effectivePageId,
      issues: h02Check.issues,
      error: `STAGE3A_CONTRAST_FAILURE: ${effectivePageId} failed H02_EXPLICIT_CONTRAST before locking (${h02Check.issues.slice(0, 3).join('; ')}). Fix text/fill contrast (>=2.8:1 WCAG) before locking layout.lock.json!`,
    };
  }

  let skeletonCompare = null;
  let stage3aFidelity = null;
  const shouldRenderPreview = renderPreview === true
    || (renderPreview === 'auto' && Boolean(resolvedRefPng) && !isSourceExtracted && checkEnvironment().tier1Available);
  if (shouldRenderPreview) {
    const capsule = await compileSlideCapsule(resolvedPreviewSlide, {
      mediaAssets,
      pageId: effectivePageId,
      useContentLayout: false,
    });
    const slideWorkDir = path.dirname(absLayoutPath);
    const rendered = await renderSingleCapsuleMicroPptx(capsule, {
      slideWorkDir,
      slideIndex: resolvedPreviewSlide.slideIndex,
      palette: contract.palette || {},
      theme: contract.theme || {},
      fonts: contract.fonts || null,
      brandLabel: contract.brandLabel || '',
      widthPx: contract.canvas?.widthPx ?? 1280,
      heightPx: contract.canvas?.heightPx ?? 720,
      resolvedSlide: resolvedPreviewSlide,
      mediaAssets,
      force: true,
    });
    const leftPng = resolvedRefPng;
    const effectiveQaDir = qaDir ? path.resolve(qaDir) : path.resolve(baseDir, 'qa');
    mkdirSync(effectiveQaDir, { recursive: true });
    const sheetOut = path.join(effectiveQaDir, `compare_skeleton_${effectivePageId}.png`);
    const sheet = buildCompareSheetPng({
      refPngPath: leftPng,
      renderedPngPath: rendered.pngPath,
      outPath: sheetOut,
    });
    const overlay3Out = path.join(effectiveQaDir, `overlay_3panel_${effectivePageId}.png`);
    const makeReworkXray = () => (
      (leftPng && existsSync(leftPng))
        ? buildOverlay3PanelPng({ refPngPath: leftPng, renderedPngPath: rendered.pngPath, outPath: overlay3Out })
        : null
    );
    let overlay3 = xray ? makeReworkXray() : null;
    let pixelCompare = null;
    if (leftPng && existsSync(leftPng)) {
      try {
        pixelCompare = compareSlidePngs(leftPng, rendered.pngPath, path.join(effectiveQaDir, `skeleton_${effectivePageId}`));
      } catch (err) {
        pixelCompare = { error: err instanceof Error ? err.message : String(err) };
      }
      try {
        stage3aFidelity = evaluateStage3aVisualFidelity(leftPng, rendered.pngPath);
      } catch (err) {
        stage3aFidelity = { error: err instanceof Error ? err.message : String(err) };
      }
    }
    if (skeletonBrief && stage3aFidelity && !stage3aFidelity.error) {
      const exemptDarkToUniformWhite = Boolean(isUniformWhiteCanvas && stage3aFidelity.outMeanLuma >= 0.62);
      if (stage3aFidelity.polarityInverted && !exemptDarkToUniformWhite) {
        overlay3 = overlay3 || makeReworkXray();
        return {
          ok: false,
          stage: 'stage3a-fidelity-gate',
          errorCode: 'POLARITY_INVERSION',
          pageId: effectivePageId,
          stage3aFidelity,
          comparePngPath: sheet.outPath,
          ...(overlay3 ? { overlay3PanelPngPath: overlay3.outPath } : {}),
          error: `POLARITY_INVERSION: ${effectivePageId} flipped light/dark polarity (refMeanLuma=${stage3aFidelity.refMeanLuma} vs outMeanLuma=${stage3aFidelity.outMeanLuma}). Preserve the reference slide's light/dark polarity and backdrop tone (or set "canvasTonePolicy": "uniform_white" in deck.json when uniform white-background recoloring is explicitly requested).`,
        };
      }
      if (!isSourceExtracted && stage3aFidelity.backdropWhitewashed && !exemptDarkToUniformWhite) {
        overlay3 = overlay3 || makeReworkXray();
        return {
          ok: false,
          stage: 'stage3a-fidelity-gate',
          errorCode: 'BACKDROP_WHITEWASHED',
          pageId: effectivePageId,
          stage3aFidelity,
          comparePngPath: sheet.outPath,
          ...(overlay3 ? { overlay3PanelPngPath: overlay3.outPath } : {}),
          error: `BACKDROP_WHITEWASHED: ${effectivePageId} reference slide carries non-white background/tint/aura (refMeanLuma=${stage3aFidelity.refMeanLuma}, refChromaRatio=${stage3aFidelity.refChromaRatio}), yet layout.json collapsed into a plain stark-white canvas (outMeanLuma=${stage3aFidelity.outMeanLuma}, outChromaRatio=${stage3aFidelity.outChromaRatio}). Sample exact fills via inspect-ref (or set "canvasTonePolicy": "uniform_white" in deck.json if client explicitly requested uniform white backgrounds) and check ${overlay3?.outPath || sheet.outPath}!`,
        };
      }
      if (!isSourceExtracted && stage3aFidelity.monochromeChromaFlood) {
        overlay3 = overlay3 || makeReworkXray();
        return {
          ok: false,
          stage: 'stage3a-fidelity-gate',
          errorCode: 'NEUTRAL_GRAY_DYED_TO_THEME',
          pageId: effectivePageId,
          stage3aFidelity,
          comparePngPath: sheet.outPath,
          ...(overlay3 ? { overlay3PanelPngPath: overlay3.outPath } : {}),
          error: `NEUTRAL_GRAY_DYED_TO_THEME: ${effectivePageId} reference slide is predominantly neutral black/white/gray (refStrongChromaRatio=${stage3aFidelity.refStrongChromaRatio}), yet layout.json dyed neutral gray/black/white shapes into saturated theme blocks (outStrongChromaRatio=${stage3aFidelity.outStrongChromaRatio}). Keep black/charcoal text, gray spheres/pyramids/cards, and light-gray surfaces neutral — ONLY recolor chromatic (non-B/W/Gray) accent elements!`,
        };
      }
      if (!isSourceExtracted && !exemptDarkToUniformWhite && stage3aFidelity.refPhotoComplexity >= 0.42 && !hasRealImageOrBackdrop) {
        overlay3 = overlay3 || makeReworkXray();
        return {
          ok: false,
          stage: 'clipart-photo-gate',
          errorCode: 'CLIPART_ON_PHOTO_TEMPLATE',
          pageId: effectivePageId,
          stage3aFidelity,
          comparePngPath: sheet.outPath,
          ...(overlay3 ? { overlay3PanelPngPath: overlay3.outPath } : {}),
          error: `CLIPART_ON_PHOTO_TEMPLATE: ${effectivePageId} rendered flat vector geometry on a photographic/rich-gradient reference (refPhotoComplexity=${stage3aFidelity.refPhotoComplexity}) with 0 backdrop/image nodes.`,
        };
      }
      if (stage3aFidelity.structuralCorr < 0.12) {
        overlay3 = overlay3 || makeReworkXray();
        return {
          ok: false,
          stage: 'stage3a-fidelity-gate',
          errorCode: 'STRUCTURAL_LAYOUT_DIVERGENCE',
          pageId: effectivePageId,
          stage3aFidelity,
          comparePngPath: sheet.outPath,
          ...(overlay3 ? { overlay3PanelPngPath: overlay3.outPath } : {}),
          error: `STRUCTURAL_LAYOUT_DIVERGENCE: ${effectivePageId} structural correlation too low (${stage3aFidelity.structuralCorr} < 0.12, lumaShift=${stage3aFidelity.lumaShift}). Keep the reference layout geometry instead of redesigning it.`,
        };
      }
      if (stage3aFidelity.structuralCorr < 0.25 && stage3aFidelity.lumaShift >= 0.18) {
        warnings.push(`STRUCTURAL_LAYOUT_DIVERGENCE: low structural correlation (${stage3aFidelity.structuralCorr}) with lumaShift=${stage3aFidelity.lumaShift} — verify 1:1 visual alignment against ${leftPng}.`);
      }
    }
    skeletonCompare = {
      renderedPngPath: rendered.pngPath,
      leftRefPath: leftPng,
      comparePngPath: sheet.outPath,
      ...(overlay3 ? { overlay3PanelPngPath: overlay3.outPath, fullMae: overlay3.fullMae, fullSimilarityPct: overlay3.fullSimilarityPct } : {}),
      wireframePopulated: true,
      usedOriginalText,
      previewHealth: {
        ok: previewHealth.ok,
        failedChecks: previewHealth.failedChecks,
      },
      ...(pixelCompare ? { pixelCompare } : {}),
      ...(stage3aFidelity && !stage3aFidelity.error ? { stage3aFidelity } : {}),
    };
  }

  if (pendingSynthRefSlotsDoc) {
    mkdirSync(path.dirname(candidateRefSlotsPath), { recursive: true });
    writeFileSync(candidateRefSlotsPath, JSON.stringify(pendingSynthRefSlotsDoc, null, 2), 'utf8');
  }
  const lockPayload = {
    schemaVersion: '2.3',
    pageId: effectivePageId,
    selectedTemplateId,
    isSourceExtracted,
    ...(layout._provenance ? { _provenance: layout._provenance } : {}),
    ...(resolvedRefPng ? { refPngPath: resolvedRefPng } : {}),
    layoutPath: absLayoutPath,
    layoutSha256,
    lockedAt: new Date().toISOString(),
    allowedSlots: meta.allowedSlots,
    requiredSlots: meta.requiredSlots,
    optionalSlots: meta.optionalSlots,
    repeatSlots: meta.repeatSlots,
    tableSlots: meta.tableSlots,
    imageSlots: meta.imageSlots,
    inlineStyles: meta.inlineStyles,
    supportedInlineRoles: meta.supportedInlineRoles,
    slotGuides: meta.slotGuides,
    slotBudgets: slideBudgets,
    ...(referenceSlotsPath ? {
      referenceSlotsPath,
      refTotalChars: Number(refSlotsDoc?.refTotalChars || 0),
      referenceSlotBindings,
    } : {}),
    containerChromeAudit: {
      severity: containerChromeAudit.severity,
      stats: containerChromeAudit.stats,
      ...(containerChromeAudit.sourceContainerDna ? { sourceContainerDna: containerChromeAudit.sourceContainerDna } : {}),
    },
  };

  const lockFilePath = outLockPath
    ? path.resolve(outLockPath)
    : path.join(path.dirname(absLayoutPath), 'layout.lock.json');
  mkdirSync(path.dirname(lockFilePath), { recursive: true });
  writeFileSync(lockFilePath, JSON.stringify(lockPayload, null, 2), 'utf8');

  let harvestResult = null;
  const rawHashMatchesLock = !extractReport?.rawExtractedSha256
    || (layoutSha256 === extractReport.rawExtractedSha256 && Boolean(referenceSlotsPath));
  // ADR-074 / ADR-075: Never harvest raster OCR layouts into cross-project `ir-cache`; enforce format provenance
  if (selectedTemplateId && isCacheableExtractedProvenance(layout) && rawHashMatchesLock) {
    harvestResult = await harvestTemplateIr({
      templateId: selectedTemplateId,
      layoutObj: layout,
      dbPath,
      expectedSourceFormat: extractReport?.sourceFormat || null,
      rawExtractedSha256: extractReport?.rawExtractedSha256 || null,
    });
  }

  return {
    ok: true,
    stage: 'layout-locked',
    pageId: effectivePageId,
    ...(selectedTemplateId ? { selectedTemplateId } : {}),
    layoutPath: absLayoutPath,
    lockPath: lockFilePath,
    layoutSha256,
    allowedSlots: meta.allowedSlots,
    slotBudgetsCount: slideBudgets.length,
    ...(referenceSlotsPath ? { referenceSlotsPath, referenceSlotsBoundCount: Object.keys(referenceSlotBindings).length } : {}),
    containerChromeAudit,
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(harvestResult ? { harvest: harvestResult } : {}),
    ...(skeletonCompare ? { compare: skeletonCompare } : {}),
  };
}

export async function runBuildSlidesFromWorkerPlan({
  contractPath,
  workerPlanPath,
  pages = null,
  concurrency = 4,
  compare = false,
  replica = false,
  refDir = null,
  qaDir = null,
  harvest = false,
  dbPath = null,
  requireLock = true,
  unlockLayout = false,
}) {
  const absWp = path.resolve(workerPlanPath);
  if (!existsSync(absWp)) throw new Error(`worker_plan.json not found: ${absWp}`);
  const wp = JSON.parse(readFileSync(absWp, 'utf8'));
  const wpRoot = path.dirname(path.dirname(absWp));
  const resolveRel = (p) => (!p ? null : (path.isAbsolute(p) ? p : (existsSync(path.resolve(p)) ? path.resolve(p) : path.resolve(wpRoot, p))));
  const rawTasks = Array.isArray(wp.waves)
    ? wp.waves.flatMap((wv) => (Array.isArray(wv?.workers) ? wv.workers.flatMap((w) => w?.pages || w?.tasks || []) : []))
    : (Array.isArray(wp.pageTasks) ? wp.pageTasks : []);
  const filterSet = pages
    ? new Set(String(pages).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
    : null;
  const tasks = filterSet
    ? rawTasks.filter((t) => filterSet.has(String(t?.pageId || '').toLowerCase()) || filterSet.has(String(t?.slideIndex || '')))
    : rawTasks;
  const effectiveContract = contractPath || path.join(path.dirname(absWp), 'deck.json');
  const maxConc = Math.max(1, Math.min(8, Number(concurrency) || 4));
  const results = new Array(tasks.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < tasks.length) {
      const idx = cursor++;
      const t = tasks[idx];
      const lPath = resolveRel(t.layoutPath);
      const dPath = resolveRel(t.dataPath);
      const kPath = resolveRel(t.lockPath);
      const outPath = dPath ? path.join(path.dirname(dPath), 'capsule.json') : path.join(path.dirname(lPath), 'capsule.json');
      try {
        const res = await runBuildSlide({
          contractPath: effectiveContract, layoutPath: lPath, dataPath: dPath && existsSync(dPath) ? dPath : undefined,
          outPath, pageId: t.pageId, compare, replica, refDir, qaDir, harvest, dbPath,
          lockPath: kPath, requireLock, unlockLayout,
        });
        results[idx] = { pageId: t.pageId, ok: res.ok !== false, ...(res.ok === false ? { errorCode: res.errorCode || res.stage, error: res.error || res.health?.checks } : { capsulePath: res.capsulePath }) };
      } catch (err) {
        results[idx] = { pageId: t.pageId, ok: false, error: err.message };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(maxConc, tasks.length) }, () => worker()));
  const failedPages = results.filter((r) => !r.ok);
  return {
    ok: failedPages.length === 0,
    mode: 'batch-worker-plan',
    workerPlanPath: absWp,
    totalPages: results.length,
    builtCount: results.length - failedPages.length,
    failedCount: failedPages.length,
    ...(failedPages.length > 0 ? { failedPages } : {}),
    results,
  };
}

export async function runBuildSlide({
  contractPath,
  layoutPath,
  dataPath,
  outPath,
  pageId,
  compare = false,
  replica = false,
  refPng = null,
  refDir = null,
  qaDir = null,
  comparePdfOut = null,
  harvest = false,
  dbPath = null,
  lockPath = null,
  requireLock = false,
  unlockLayout = false,
}) {
  const effectiveContractPath = resolveDeckConfigPath(contractPath, path.dirname(path.resolve(contractPath || 'YuanMouPPT/deck.json')), false);
  const rawContract = JSON.parse(readFileSync(effectiveContractPath, 'utf8'));
  const contract = {
    ...rawContract,
    canvas: rawContract.canvas || { widthPx: 1280, heightPx: 720 },
    fonts: rawContract.fonts || { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
    safeArea: rawContract.safeArea || { top: 40, right: 48, bottom: 36, left: 48 },
  };
  const cCheck = validateDeckContract(contract);
  if (!cCheck.ok) throw new Error(`Invalid deck contract (${effectiveContractPath}): ${cCheck.errors.join('; ')}`);

  const baseDir = path.dirname(path.resolve(effectiveContractPath));
  const siblingPagesPath = path.resolve(baseDir, 'pages.json');
  let siblingPagesGaps = [];
  if (existsSync(siblingPagesPath)) {
    try {
      const pagesDoc = JSON.parse(readFileSync(siblingPagesPath, 'utf8'));
      if (Array.isArray(pagesDoc?.authorizedGaps)) siblingPagesGaps = pagesDoc.authorizedGaps;
    } catch { /* ignore */ }
  }

  const absLayoutPath = path.resolve(layoutPath);
  const rawLayoutText = readFileSync(absLayoutPath, 'utf8');
  const layout = JSON.parse(rawLayoutText);

  // ADR-017 / ADR-055 / ADR-058: Cryptographic Stage 3A -> Stage 3B layout immutability gate & truthful capsule stamping
  const effectiveLockPath = lockPath
    ? path.resolve(lockPath)
    : path.join(path.dirname(absLayoutPath), 'layout.lock.json');
  let lockVerified = false;
  let lockDoc = null;
  if (!unlockLayout && (requireLock || existsSync(effectiveLockPath))) {
    if (!existsSync(effectiveLockPath)) {
      return {
        ok: false,
        stage: 'layout-lock-gate',
        errorCode: 'MISSING_LAYOUT_LOCK',
        layoutPath: absLayoutPath,
        expectedLockPath: effectiveLockPath,
        error: `Layout lock missing (${effectiveLockPath}). Run Stage 3A "lock-layout" before Stage 3B build-slide --require-lock.`,
      };
    }
    lockDoc = JSON.parse(readFileSync(effectiveLockPath, 'utf8'));
    const actualSha = sha256Hex(rawLayoutText);
    if (lockDoc?.layoutSha256 && actualSha !== lockDoc.layoutSha256) {
      return {
        ok: false,
        stage: 'layout-lock-gate',
        errorCode: 'LAYOUT_LOCK_TAMPERED',
        layoutPath: absLayoutPath,
        lockPath: effectiveLockPath,
        expectedSha256: lockDoc.layoutSha256,
        actualSha256: actualSha,
        error: 'LAYOUT_LOCK_TAMPERED: layout.json was mutated after Stage 3A lock! Keep layout.json read-only in Stage 3B and edit only data.json (or explicitly re-run lock-layout).',
      };
    }
    lockVerified = Boolean(lockDoc?.layoutSha256 && actualSha === lockDoc.layoutSha256);
  } else if (existsSync(effectiveLockPath)) {
    try { lockDoc = JSON.parse(readFileSync(effectiveLockPath, 'utf8')); } catch { /* ignore */ }
  }
  const enableAutoFix = !replica;
  let slideData = null;
  let slideObj = { ...layout, schemaVersion: '2.3', autoFix: enableAutoFix };
  const mergedAuthorizedGaps = [
    ...(Array.isArray(siblingPagesGaps) ? siblingPagesGaps : []),
    ...(Array.isArray(contract.authorizedGaps) ? contract.authorizedGaps : []),
    ...(Array.isArray(layout.authorizedGaps) ? layout.authorizedGaps : []),
  ];

  if (dataPath && existsSync(dataPath)) {
    slideData = JSON.parse(readFileSync(dataPath, 'utf8'));
    const dCheck = validateSlideData(slideData);
    if (!dCheck.ok) {
      throw new Error(`Slide Data Immunity Violation (${dataPath}):\n  - ${dCheck.errors.join('\n  - ')}`);
    }
    if (Array.isArray(slideData.authorizedGaps)) mergedAuthorizedGaps.push(...slideData.authorizedGaps);
    slideObj = {
      ...bindDataToLayout(layout, { ...slideData, authorizedGaps: mergedAuthorizedGaps }),
      schemaVersion: '2.3',
      autoFix: enableAutoFix,
      authorizedGaps: mergedAuthorizedGaps,
    };
  }

  const effectivePageId = pageId || slideObj.pageId || slideObj.id || (dataPath ? path.basename(path.dirname(path.resolve(dataPath))) : path.basename(path.dirname(path.resolve(layoutPath))));
  const pageType = slideData?.pageType || slideObj.pageType || layout.pageType || 'content';
  const appendixFlag = isAppendixPage({ pageType, isAppendix: slideData?.isAppendix ?? slideObj.isAppendix ?? layout.isAppendix });
  const selectedTemplateId = slideData?.selectedTemplateId || slideObj.selectedTemplateId || layout.selectedTemplateId || lockDoc?.selectedTemplateId || null;

  const refPngViolations = findRefPngSlideImageViolations(slideObj, {
    baseDir,
    refDir: refDir ? path.resolve(refDir) : null,
    slideDir: path.dirname(absLayoutPath),
  });
  if (refPngViolations.length > 0) {
    return {
      ok: false,
      stage: 'ref-png-image-gate',
      errorCode: 'REF_PNG_USED_AS_SLIDE_IMAGE',
      pageId: effectivePageId,
      offendingImages: refPngViolations,
      error: 'REF_PNG_USED_AS_SLIDE_IMAGE: YuanMouPPT/refs/*.png are reference layout blueprints to redraw cleanly with vectors + client assets — NEVER embed ref screenshots as slide images or backgrounds!',
    };
  }

  const mediaAssets = collectSlideMediaAssets(slideObj, baseDir, [path.dirname(path.resolve(layoutPath))]);
  const fontRegistry = loadSystemFontRegistry(contract);

  const resolvedDeck = resolveDeckToSceneGraph({
    contract: { ...contract, schemaVersion: '2.3' },
    slides: [{ ...slideObj, pageId: effectivePageId }],
    fontRegistry,
    mediaAssets,
  });
  const resolvedSlide = resolvedDeck.slides[0];

  const health = await runV21HealthChecks({
    resolvedDeck,
    dirtySlideIndices: [resolvedSlide.slideIndex],
    authorizedGaps: mergedAuthorizedGaps,
  });

  const hasChromeFooter = Boolean(contract.chrome?.footer && typeof contract.chrome.footer === 'object' && contract.chrome.footer.enabled !== false);
  const capsule = await compileSlideCapsule(resolvedSlide, {
    mediaAssets,
    pageId: effectivePageId,
    section: slideObj.section || null,
    // ADR-032: When declarative `chrome.footer` owns page chrome, disable redundant slideLayout2 master footer
    useContentLayout: Boolean(slideObj.useContentLayout ?? (!hasChromeFooter && pageType === 'content')),
  });
  capsule.pageType = pageType;
  capsule.isAppendix = appendixFlag;

  const imagePlaceholdersGuide = (resolvedSlide.nodes || [])
    .filter((n) => n.kind === 'image' && n.isPlaceholder)
    .map((n) => ({
      pageId: effectivePageId,
      nodeId: n.id,
      displayName: n.displayName || n.id,
      rect: { x: n.box.xPx, y: n.box.yPx, w: n.box.wPx, h: n.box.hPx },
      placeholderLabel: n.placeholderLabel || '',
      hint: '在 PowerPoint 中右键该占位图 -> 更改图片，即可 1:1 无损替换',
    }));

  const blobsDir = path.join(baseDir, '.blobs');
  const serializedCapsule = {
    schemaVersion: '2.3',
    pageId: effectivePageId,
    pageType,
    isAppendix: appendixFlag,
    selectedTemplateId,
    lockVerified,
    canvas: { widthPx: contract.canvas?.widthPx ?? 1280, heightPx: contract.canvas?.heightPx ?? 720 },
    layoutPath: path.resolve(layoutPath),
    section: capsule.section,
    layoutTarget: capsule.layoutTarget,
    slideXml: capsule.slideXml,
    relsXml: capsule.relsXml,
    notesXml: capsule.notesXml,
    media: (capsule.media || []).map((m) => ({
      localName: m.localName,
      hash: m.hash,
      ext: m.ext,
      contentType: m.contentType,
      blobPath: writeBlobToPool(blobsDir, m.hash, m.ext, m.bytes),
    })),
    charts: (capsule.charts || []).map((ch) => {
      const xlsxHash = sha256Hex(ch.xlsxBytes);
      return {
        localName: ch.localName,
        chartXml: ch.chartXml,
        hash: xlsxHash,
        ext: 'xlsx',
        blobPath: writeBlobToPool(blobsDir, xlsxHash, 'xlsx', ch.xlsxBytes),
      };
    }),
    health,
    imagePlaceholdersGuide,
    resolvedSlideMeta: {
      slideIndex: resolvedSlide.slideIndex,
      nodeCount: resolvedSlide.nodes.length,
      autoFixReport: resolvedSlide.autoFixReport || null,
    },
  };

  const slideWorkDir = outPath
    ? path.dirname(path.resolve(outPath))
    : path.dirname(path.resolve(layoutPath));

  if (outPath) {
    mkdirSync(slideWorkDir, { recursive: true });
    writeFileSync(outPath, JSON.stringify(serializedCapsule, null, 2), 'utf8');
  }

  let harvestResult = null;
  if (harvest && health.ok && selectedTemplateId) {
    const isRasterOcr = layout?._provenance === 'pdf_raster_ocr' || layout?._provenance === 'bitmap_ocr';
    let buildExtractReportCacheable = false;
    let buildExtractSourceFormat = null;
    let buildExtractRawSha = null;
    const siblingReport = path.join(path.dirname(path.resolve(layoutPath)), 'extract_report.json');
    if (existsSync(siblingReport)) {
      try {
        const rep = JSON.parse(readFileSync(siblingReport, 'utf8'));
        buildExtractReportCacheable = rep?.ok === true && rep?.extractionMode !== 'raster_ocr_geometry';
        buildExtractSourceFormat = rep?.sourceFormat || null;
        buildExtractRawSha = rep?.rawExtractedSha256 || null;
      } catch { /* ignore */ }
    }
    if (!isRasterOcr && (isCacheableExtractedProvenance(layout) || buildExtractReportCacheable)) {
      harvestResult = await harvestTemplateIr({
        templateId: selectedTemplateId,
        layoutObj: layout,
        dbPath,
        expectedSourceFormat: buildExtractSourceFormat,
        rawExtractedSha256: buildExtractRawSha,
      });
    }
  }

  let compareArtifacts = null;
  if (compare) {
    const prevRendered = path.join(slideWorkDir, 'rendered.png');
    const beforeCopy = path.join(slideWorkDir, 'before.png');
    if (existsSync(prevRendered)) {
      copyFileSync(prevRendered, beforeCopy);
    }

    let masterPptxBytes = null;
    if (contract.masterTemplate?.path) {
      const mAbs = path.isAbsolute(contract.masterTemplate.path)
        ? contract.masterTemplate.path
        : path.resolve(baseDir, contract.masterTemplate.path);
      if (existsSync(mAbs)) {
        const mb = readFileSync(mAbs);
        masterPptxBytes = new Uint8Array(mb.buffer, mb.byteOffset, mb.byteLength);
      }
    }

    const rendered = await renderSingleCapsuleMicroPptx(capsule, {
      slideWorkDir,
      slideIndex: resolvedSlide.slideIndex,
      palette: contract.palette || {},
      theme: contract.theme || {},
      fonts: contract.fonts || null,
      brandLabel: contract.brandLabel || '',
      widthPx: contract.canvas?.widthPx ?? 1280,
      heightPx: contract.canvas?.heightPx ?? 720,
      masterPptxBytes,
      masterTemplate: contract.masterTemplate || null,
      resolvedSlide,
      mediaAssets,
      force: true,
    });

    const effectiveRefDir = refDir ? path.resolve(refDir) : path.resolve(baseDir, 'refs');
    const leftPng = resolveRefPngForPage({
      explicitRef: refPng,
      refDir: effectiveRefDir,
      pageId: effectivePageId,
      slideIndex: resolvedSlide.slideIndex,
    }) || (existsSync(beforeCopy) ? beforeCopy : null);

    const effectiveQaDir = qaDir ? path.resolve(qaDir) : path.resolve(baseDir, 'qa');
    mkdirSync(effectiveQaDir, { recursive: true });
    const comparePngPath = path.join(effectiveQaDir, `compare_${effectivePageId}.png`);
    const sheet = buildCompareSheetPng({
      refPngPath: leftPng,
      renderedPngPath: rendered.pngPath,
      outPath: comparePngPath,
    });

    let pdfPath = null;
    if (comparePdfOut) {
      pdfPath = path.resolve(comparePdfOut);
      mkdirSync(path.dirname(pdfPath), { recursive: true });
      buildComparePdf([{ refPng: leftPng || undefined, renderedPng: rendered.pngPath }], pdfPath);
    }

    let pixelCompare = null;
    if (leftPng && existsSync(leftPng)) {
      try {
        const diffDir = path.join(effectiveQaDir, `${replica ? 'replica' : 'compare'}_${effectivePageId}`);
        pixelCompare = compareSlidePngs(leftPng, rendered.pngPath, diffDir);
      } catch (err) {
        pixelCompare = { error: err instanceof Error ? err.message : String(err) };
      }
    }

    compareArtifacts = {
      renderedPngPath: rendered.pngPath,
      svgPath: rendered.svgPath || null,
      renderTier: rendered.tier,
      replicaMode: Boolean(replica),
      leftRefPath: leftPng,
      comparePngPath: sheet.outPath,
      comparePdfPath: pdfPath,
      renderSha256: sha256Hex(sheet.bytes),
      ...(pixelCompare ? { pixelCompare } : {}),
    };
  }

  return {
    ok: health.ok,
    pageId: effectivePageId,
    outPath: outPath ? path.resolve(outPath) : null,
    health,
    imagePlaceholdersGuide,
    autoFixReport: resolvedSlide.autoFixReport || null,
    ...(harvestResult ? { harvest: harvestResult } : {}),
    ...(compareArtifacts ? { compare: compareArtifacts } : {}),
  };
}

export async function runPackCapsules({
  manifestPath,
  outPptx,
  strictFinal = false,
  allowDraft = false,
  prepareAudit = false,
  pdfOut = null,
  cleanPdfOut = null,
  refDir = null,
  qaDir = null,
  fidelityPath = null,
  parseFidelityReportFn = null,
  evaluateBlindEvalTriggerFn = null,
  blindAuditHostUnsupported = false,
  sanitize = false,
  dropHidden = false,
  stripNotes = false,
  dbPath = null,
  pagesPath = null,
}) {
  // ADR-060: Fail-fast guard preventing `--clean-pdf` from silently overwriting `--pdf` side-by-side compare PDF
  if (pdfOut && cleanPdfOut && path.resolve(pdfOut) === path.resolve(cleanPdfOut)) {
    return {
      ok: false,
      stage: 'pdf-output-path-gate',
      errorCode: 'PDF_OUTPUT_PATH_COLLISION',
      pdfPath: path.resolve(pdfOut),
      cleanPdfPath: path.resolve(cleanPdfOut),
      error: `--pdf (side-by-side comparison PDF) and --clean-pdf (clean 16:9 presentation PDF) must not target the same path: "${path.resolve(pdfOut)}". Use distinct names (e.g. <Project>_Compare.pdf vs <Project>_Deck.pdf).`,
    };
  }
  const effectiveManifestPath = resolveDeckConfigPath(manifestPath, path.dirname(path.resolve(manifestPath || 'YuanMouPPT/deck.json')), true);
  const manifest = JSON.parse(readFileSync(effectiveManifestPath, 'utf8'));
  const baseDir = path.dirname(path.resolve(effectiveManifestPath));
  const contractPath = manifest.contractPath
    ? (path.isAbsolute(manifest.contractPath) ? manifest.contractPath : path.resolve(baseDir, manifest.contractPath))
    : (existsSync(path.resolve(baseDir, 'deck_contract.json')) ? path.resolve(baseDir, 'deck_contract.json') : effectiveManifestPath);
  const contract = existsSync(contractPath) ? JSON.parse(readFileSync(contractPath, 'utf8')) : manifest;
  const mergedConfig = { ...contract, ...manifest };
  const pageOrder = Array.isArray(mergedConfig.pageOrder)
    ? mergedConfig.pageOrder
    : (Array.isArray(mergedConfig.playlist) ? mergedConfig.playlist : []);

  const mCheck = validateDeckManifestV21({ ...mergedConfig, playlist: pageOrder });
  if (!mCheck.ok) throw new Error(`Invalid deck manifest (${effectiveManifestPath}): ${mCheck.errors.join('; ')}`);

  const slidesRoot = mergedConfig.slidesDir
    ? (path.isAbsolute(mergedConfig.slidesDir) ? mergedConfig.slidesDir : path.resolve(baseDir, mergedConfig.slidesDir))
    : path.resolve(baseDir, 'slides');

  const resolvedPagesPath = pagesPath ? path.resolve(pagesPath) : path.join(baseDir, 'pages.json');
  const pagesDoc = existsSync(resolvedPagesPath) ? JSON.parse(readFileSync(resolvedPagesPath, 'utf8')) : null;
  const pagesMetaById = new Map();
  for (const p of pagesDoc?.pages || []) {
    const pid = p.pageId || `p${String(p.slideIndex).padStart(2, '0')}`;
    pagesMetaById.set(pid, p);
  }

  const capsules = [];
  const rawCapsulesMeta = [];
  const capsuleDirs = [];
  const allPlaceholdersGuide = [];
  const healthFailures = [];
  const pendingGapsChecklist = [];
  const crossAuditSlides = [];

  const extractXmlText = (xmlStr) => {
    if (!xmlStr) return '';
    try {
      const doc = parseXml(xmlStr);
      if (!doc?.root) return '';
      const paras = findAll(doc.root, 'a:p');
      if (paras.length > 0) {
        return paras
          .map((p) => findAll(p, 'a:t').map((t) => getTextContent(t)).join(''))
          .filter(Boolean)
          .join('\n');
      }
      return findAll(doc.root, 'a:t').map((t) => getTextContent(t)).join('\n');
    } catch {
      return '';
    }
  };

  const extractChartXmlText = (chartXmlStr) => {
    if (!chartXmlStr) return '';
    try {
      const doc = parseXml(chartXmlStr);
      if (!doc?.root) return '';
      const parts = [
        ...findAll(doc.root, 'c:v').map((v) => getTextContent(v)),
        ...findAll(doc.root, 'a:t').map((t) => getTextContent(t)),
      ].filter(Boolean);
      return parts.join(' ');
    } catch {
      return '';
    }
  };

  for (const pageId of pageOrder) {
    const capDir = path.join(slidesRoot, pageId);
    const capPath = path.join(capDir, 'capsule.json');
    if (!existsSync(capPath)) {
      throw new Error(`Missing compiled capsule for page "${pageId}": ${capPath}`);
    }
    const rawCap = JSON.parse(readFileSync(capPath, 'utf8'));
    if (rawCap.health && !rawCap.health.ok) {
      healthFailures.push({ pageId, failedChecks: rawCap.health.failedChecks, checks: rawCap.health.checks });
    }
    const slideTxt = extractXmlText(rawCap.slideXml);
    // ADR-062 (P0-4): Also audit embedded chart <c:v> and <a:t> text so chart labels/categories/series cannot bypass leak or metrics checks
    const chartTxt = (rawCap.charts || [])
      .map((ch) => extractChartXmlText(ch?.chartXml))
      .filter(Boolean)
      .join('\n');
    const combinedSlideTxt = chartTxt ? `${slideTxt}\n${chartTxt}` : slideTxt;
    const slideLeak = combinedSlideTxt.match(PLACEHOLDER_LEAK_RE);
    if (slideLeak) {
      pendingGapsChecklist.push({ pageId: rawCap.pageId || pageId, source: slideTxt.match(PLACEHOLDER_LEAK_RE) ? 'slide' : 'chart', match: slideLeak[0] });
    }
    const notesTxt = extractXmlText(rawCap.notesXml);
    const notesLeak = notesTxt.match(PLACEHOLDER_LEAK_RE);
    if (notesLeak) {
      pendingGapsChecklist.push({ pageId: rawCap.pageId || pageId, source: 'notes', match: notesLeak[0] });
    }
    if (Array.isArray(rawCap.imagePlaceholdersGuide)) {
      allPlaceholdersGuide.push(...rawCap.imagePlaceholdersGuide);
    }

    const pagePlanMeta = pagesMetaById.get(pageId) || {};
    const pageType = rawCap.pageType || pagePlanMeta.pageType || 'content';
    const appendixFlag = isAppendixPage({
      pageType,
      isAppendix: rawCap.isAppendix ?? pagePlanMeta.isAppendix,
    });

    const slideLines = slideTxt.split('\n').map((l) => l.trim()).filter(Boolean);
    const actualTitle = slideLines.find((l) => /[\u4e00-\u9fff]{2,}/.test(l))
      || slideLines.find((l) => /[a-zA-Z]{3,}/.test(l.replace(/^(?:part|section|chapter)\b/i, '')))
      || slideLines[0] || '';
    crossAuditSlides.push({
      pageId: rawCap.pageId || pageId,
      pageType,
      section: rawCap.section || pagePlanMeta.section || null,
      subsection: pagePlanMeta.subsection || null,
      sectionLevel: pagePlanMeta.sectionLevel || null,
      isAppendix: appendixFlag,
      title: actualTitle.slice(0, 80),
      text: combinedSlideTxt,
      chartText: chartTxt || undefined,
    });

    rawCapsulesMeta.push({
      pageId: rawCap.pageId || pageId,
      pageType,
      selectedTemplateId: rawCap.selectedTemplateId || pagePlanMeta.selectedTemplateId || null,
      layoutPath: rawCap.layoutPath || path.join(capDir, 'layout.json'),
      healthOk: Boolean(rawCap.health ? rawCap.health.ok : true),
    });

    capsuleDirs.push(capDir);
    capsules.push({
      pageId: rawCap.pageId || pageId,
      pageType,
      isAppendix: appendixFlag,
      section: rawCap.section || pagePlanMeta.section || null,
      layoutTarget: rawCap.layoutTarget || '../slideLayouts/slideLayout1.xml',
      slideXml: rawCap.slideXml,
      relsXml: rawCap.relsXml,
      notesXml: rawCap.notesXml || null,
      media: (rawCap.media || []).map((m) => ({
        localName: m.localName,
        hash: m.hash,
        ext: m.ext,
        contentType: m.contentType,
        bytes: resolveBlobBytes(baseDir, m, 'base64'),
      })),
      charts: (rawCap.charts || []).map((ch) => ({
        localName: ch.localName,
        chartXml: ch.chartXml,
        xlsxBytes: resolveBlobBytes(baseDir, ch, 'xlsxBase64'),
      })),
    });
  }

  const defaultStrictTriggered = !prepareAudit && capsules.length >= 6;
  const effectiveStrictFinal = Boolean(strictFinal || (defaultStrictTriggered && !allowDraft));
  if (!prepareAudit && !strictFinal && allowDraft && defaultStrictTriggered) {
    const draftCheck = validateDraftOutputPath({ outPptx, baseDir });
    if (!draftCheck.ok) {
      return {
        ok: false,
        stage: 'draft-output-path-gate',
        errorCode: 'DRAFT_OUT_PATH_FORBIDDEN',
        outPath: draftCheck.absOut,
        error: draftCheck.error,
      };
    }
  }

  const copyValidation = (pagesDoc && capsules.length >= 6)
    ? verifyCopyValidationReceipt({ planDir: path.dirname(resolvedPagesPath), plan: pagesDoc, slidesDir: slidesRoot })
    : null;
  const cookieCutterAudit = auditCookieCutterLayouts({ rawCapsulesMeta, pagesMetaById, baseDir });
  const plannedImagesAudit = auditPlannedImagesDropped({
    baseDir,
    pagesDoc,
    resolvedPagesPath,
    capsules,
    allPlaceholdersGuide,
  });

  if (effectiveStrictFinal && healthFailures.length > 0) {
    return {
      ok: false,
      stage: 'strict-final-health-gate',
      healthFailures,
    };
  }
  if (effectiveStrictFinal && pendingGapsChecklist.length > 0) {
    return {
      ok: false,
      stage: 'strict-final-placeholder-gate',
      errorCode: 'UNRESOLVED_AUTHORIZED_GAP_IN_STRICT_FINAL',
      pendingGapsChecklist,
    };
  }
  if (effectiveStrictFinal && copyValidation && !copyValidation.ok) {
    return {
      ok: false,
      stage: 'copy-validation-gate',
      errorCode: 'MISSING_OR_STALE_COPY_VALIDATION',
      copyValidation,
      error: copyValidation.error,
    };
  }
  if (effectiveStrictFinal && !cookieCutterAudit.ok) {
    return {
      ok: false,
      stage: 'anti-cheat-layout-gate',
      errorCode: 'COOKIE_CUTTER_LAYOUT_CLONE',
      cookieCutterAudit,
      error: cookieCutterAudit.error,
    };
  }
  if (effectiveStrictFinal && !plannedImagesAudit.ok) {
    return {
      ok: false,
      stage: 'anti-cheat-image-gate',
      errorCode: 'ALL_PLANNED_IMAGES_DROPPED',
      plannedImagesAudit,
      error: plannedImagesAudit.error,
    };
  }

  const metricsLedger = mergedConfig.metricsLedger || pagesDoc?.metricsLedger || null;
  const crossSlideAudit = runCrossSlideAudit({ slides: crossAuditSlides, metricsLedger });
  if (effectiveStrictFinal && !crossSlideAudit.ok) {
    return {
      ok: false,
      stage: 'cross-slide-consistency-gate',
      errorCode: crossSlideAudit.metricsConflicts.length > 0 ? 'METRICS_LEDGER_CONFLICT' : 'TOC_SECTION_DRIFT',
      crossSlideAudit,
    };
  }

  let sections = null;
  if (Array.isArray(mergedConfig.sections) && mergedConfig.sections.length > 0) {
    const idxByPageId = new Map(pageOrder.map((pid, idx) => [pid, idx]));
    sections = mergedConfig.sections.map((s) => ({
      name: s.name,
      slideIndices: Array.isArray(s.pageIds)
        ? s.pageIds.map((pid) => idxByPageId.get(pid)).filter((i) => typeof i === 'number')
        : (s.slideIndices || []),
    }));
  }

  const effectiveSanitize = Boolean(sanitize || effectiveStrictFinal);
  const appendixNumbering = Boolean(mergedConfig.appendixNumbering);

  let pptxBytes;
  let masterGraftReport = null;
  let masterPptxBytes = null;
  if (mergedConfig.masterTemplate?.path) {
    const masterAbs = path.isAbsolute(mergedConfig.masterTemplate.path)
      ? mergedConfig.masterTemplate.path
      : path.resolve(baseDir, mergedConfig.masterTemplate.path);
    if (!existsSync(masterAbs)) {
      throw new Error(`masterTemplate.path not found: ${masterAbs}`);
    }
    const rawMaster = readFileSync(masterAbs);
    masterPptxBytes = new Uint8Array(rawMaster.buffer, rawMaster.byteOffset, rawMaster.byteLength);
    const linked = await linkCapsulesWithMasterTemplate(capsules, masterPptxBytes, {
      masterTemplate: mergedConfig.masterTemplate,
      sections,
      brandLabel: mergedConfig.brandLabel || '',
      appendixNumbering,
      sanitize: effectiveSanitize,
      dropHidden: Boolean(dropHidden),
    });
    pptxBytes = linked.pptxBytes;
    masterGraftReport = {
      masterPath: masterAbs,
      scaleFactor: linked.scaleFactor,
      canvas: linked.canvas,
      slideCount: linked.slideCount,
    };
  } else {
    pptxBytes = await linkCapsulesToPptx(capsules, {
      palette: mergedConfig.palette || {},
      theme: mergedConfig.theme || {},
      fonts: mergedConfig.fonts || null,
      widthPx: mergedConfig.canvas?.widthPx ?? 1280,
      heightPx: mergedConfig.canvas?.heightPx ?? 720,
      widthEmu: mergedConfig.canvas?.widthEmu ?? 12192000,
      heightEmu: mergedConfig.canvas?.heightEmu ?? 6858000,
      sections,
      brandLabel: mergedConfig.brandLabel || '',
      chrome: mergedConfig.chrome || null,
      suppressMasterFooter: Boolean(mergedConfig.chrome?.footer && mergedConfig.chrome.footer.enabled !== false),
      appendixNumbering,
      sanitize: effectiveSanitize,
    });
  }

  let sanitizeReport = null;
  let forbiddenTermLeaks = [];
  const forbiddenTerms = Array.isArray(mergedConfig.forbiddenTerms)
    ? mergedConfig.forbiddenTerms
    : (Array.isArray(pagesDoc?.forbiddenTerms) ? pagesDoc.forbiddenTerms : []);

  if (effectiveSanitize || forbiddenTerms.length > 0 || dropHidden || stripNotes) {
    const zipEntries = await readZip(pptxBytes);
    if (effectiveSanitize || dropHidden || stripNotes) {
      sanitizeReport = sanitizePptxFilesAst(zipEntries, {
        sanitizeComments: effectiveSanitize,
        dropHidden: Boolean(dropHidden),
        stripNotes: Boolean(stripNotes),
        brandLabel: mergedConfig.brandLabel || 'Yuanmou PPT',
      });
    }
    if (forbiddenTerms.length > 0) {
      forbiddenTermLeaks = scanForbiddenTermsInPptxFiles(zipEntries, forbiddenTerms).matches;
    }
    if (effectiveSanitize || dropHidden || stripNotes) {
      const entries = [...zipEntries.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, data]) => ({ name, data: typeof data === 'string' ? utf8Encode(data) : data }));
      pptxBytes = await writeZip(entries);
    }
  }

  // ADR-081: Reconnect package-level OPC + XML + ECMA-376 child-order verification (`G01–G03`) on packed `.pptx` bytes!
  const opcXmlAudit = await runOpcAndXmlIntegrityGates(pptxBytes);
  if (!opcXmlAudit.ok) {
    return {
      ok: false,
      stage: 'opc-xml-integrity-gate',
      errorCode: 'OPC_OR_ECMA376_XML_INVALID',
      opcXmlAudit,
      error: `OPC_OR_ECMA376_XML_INVALID: packed .pptx failed binary/XML schema verification (${opcXmlAudit.issues.slice(0, 3).join('; ')})`,
    };
  }

  if (effectiveStrictFinal && forbiddenTermLeaks.length > 0) {
    return {
      ok: false,
      stage: 'strict-final-forbidden-terms-gate',
      errorCode: 'FORBIDDEN_TERM_LEAK',
      forbiddenTermLeaks,
    };
  }

  const absOut = path.resolve(outPptx);
  const historyDir = path.join(path.dirname(absOut), 'history');
  const qaHistoryDir = path.join(baseDir, 'qa', 'history');
  const hasPriorFailedReceipt =
    (existsSync(historyDir) && readdirSync(historyDir).some((f) => /\.failed\.receipt\.json$/i.test(f))) ||
    (existsSync(qaHistoryDir) && readdirSync(qaHistoryDir).some((f) => /\.failed\.receipt\.json$/i.test(f)));

  const effectiveRefDir = refDir ? path.resolve(refDir) : path.resolve(baseDir, 'refs');
  let pdfPath = null;
  let compareSheets = [];
  let qaOverviewSheets = [];
  let renderSha256 = null;
  let cacheHits = 0;

  const effectivePdfOut = pdfOut
    || (prepareAudit ? path.join(path.dirname(absOut), `${path.basename(absOut, path.extname(absOut))}_compare.pdf`) : null);

  if (effectivePdfOut) {
    const effectiveQaDir = qaDir ? path.resolve(qaDir) : path.resolve(baseDir, 'qa');
    mkdirSync(effectiveQaDir, { recursive: true });
    // ADR-047: 4-way concurrent render + per-slide compare_sheet + 4-slides/sheet qa_overview_sheet_NN.png
    const pdfPages = new Array(capsules.length);
    compareSheets = new Array(capsules.length);
    let rCur = 0;
    const renderWorker = async () => {
      while (rCur < capsules.length) {
        const i = rCur++;
        const cap = capsules[i];
        const rendered = await renderSingleCapsuleMicroPptx(cap, {
          slideWorkDir: capsuleDirs[i], slideIndex: i + 1, palette: mergedConfig.palette || {}, theme: mergedConfig.theme || {},
          fonts: mergedConfig.fonts || null, brandLabel: mergedConfig.brandLabel || '',
          widthPx: mergedConfig.canvas?.widthPx ?? 1280, heightPx: mergedConfig.canvas?.heightPx ?? 720,
          masterPptxBytes, masterTemplate: mergedConfig.masterTemplate || null,
        });
        if (rendered.cached) cacheHits++;
        const refPngPath = resolveRefPngForPage({ refDir: effectiveRefDir, pageId: cap.pageId, slideIndex: i + 1 });
        pdfPages[i] = { renderedPng: rendered.pngPath, refPng: refPngPath || undefined };
        const sheet = buildCompareSheetPng({ refPngPath, renderedPngPath: rendered.pngPath, outPath: path.join(effectiveQaDir, `compare_sheet_${cap.pageId}.png`) });
        compareSheets[i] = { pageId: cap.pageId, slideIndex: i + 1, path: sheet.outPath, renderedPngPath: rendered.pngPath, refPngPath, cached: rendered.cached, tier: rendered.tier, sha256: sha256Hex(sheet.bytes) };
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, capsules.length) }, () => renderWorker()));
    qaOverviewSheets = buildQaOverviewSheets({ compareSheets, outDir: effectiveQaDir });
    mkdirSync(path.dirname(path.resolve(effectivePdfOut)), { recursive: true });
    buildComparePdf(pdfPages, effectivePdfOut);
    pdfPath = path.resolve(effectivePdfOut);
    renderSha256 = sha256Hex(compareSheets.map((s) => `${s.pageId}:${s.sha256}`).join('|'));
  } else {
    renderSha256 = sha256Hex(
      `${sha256Hex(pptxBytes)}|${capsules.map((c) => `${c.pageId}:${sha256Hex(c.slideXml || '')}`).join('|')}`,
    );
  }

  const hasAnyRefPng = compareSheets.some((s) => Boolean(s.refPngPath))
    || capsules.some((cap, idx) => Boolean(resolveRefPngForPage({ refDir: effectiveRefDir, pageId: cap.pageId, slideIndex: idx + 1 })));
  const evalTrigger = typeof evaluateBlindEvalTriggerFn === 'function'
    ? evaluateBlindEvalTriggerFn
    : ({ slideCount, isReplica, isPathALocalEdit }) => {
        const trigger = Boolean(isReplica || (slideCount >= 6 && !isPathALocalEdit));
        return { trigger, reason: trigger ? (isReplica ? '1:1 replica requires FIDELITY.md' : `${slideCount} slides (>=6) requires FIDELITY.md`) : 'exempt' };
      };
  const blindEval = evalTrigger({ slideCount: capsules.length, isReplica: hasAnyRefPng, isPathALocalEdit: false });

  // ADR-062 (P1-4): Inspect bound data.json assets against sibling asset_manifest.json for BOTH short (<6) and full decks
  const assetByAbs = new Map();
  let hasAssetManifestFile = false;
  const manifestFile = path.join(baseDir, 'asset_manifest.json');
  if (existsSync(manifestFile)) {
    try {
      const mf = JSON.parse(readFileSync(manifestFile, 'utf8'));
      if (Array.isArray(mf?.assets)) {
        hasAssetManifestFile = true;
        for (const a of mf.assets) {
          if (!a?.path) continue;
          assetByAbs.set(path.resolve(a.path), a);
          for (const dup of a.duplicateSources || []) {
            if (dup) assetByAbs.set(path.resolve(dup), a);
          }
        }
      }
    } catch { /* ignore */ }
  }
  const isTplAsset = (pStr) => /\/(?:extracted_media|shared_assets|pdf-vector\/assets)\//i.test(String(pStr || '').replace(/\\/g, '/'));
  const unmanifestedPackViolations = [];
  if (hasAssetManifestFile) {
    for (let i = 0; i < capsules.length; i++) {
      const dp = path.join(capsuleDirs[i], 'data.json');
      if (!existsSync(dp)) continue;
      try {
        const dObj = JSON.parse(readFileSync(dp, 'utf8'));
        for (const rawSrc of collectBoundImagePathsFromData(dObj)) {
          const absImg = path.isAbsolute(rawSrc)
            ? rawSrc
            : (existsSync(path.resolve(baseDir, rawSrc)) ? path.resolve(baseDir, rawSrc) : path.resolve(rawSrc));
          if (!isTplAsset(absImg) && !assetByAbs.has(absImg)) {
            unmanifestedPackViolations.push({ pageId: capsules[i].pageId, path: rawSrc });
          }
        }
      } catch { /* ignore */ }
    }
  }

  if (effectiveStrictFinal && unmanifestedPackViolations.length > 0) {
    return {
      ok: false,
      stage: 'unmanifested-asset-gate',
      errorCode: 'UNMANIFESTED_ASSET_FORBIDDEN',
      unmanifestedAssets: unmanifestedPackViolations,
      error: `UNMANIFESTED_ASSET_FORBIDDEN: ${unmanifestedPackViolations.length} slide image(s) are not registered in asset_manifest.json (${unmanifestedPackViolations.map((v) => `${v.pageId}:${path.basename(v.path)}`).join(', ')}); run collect-assets --merge before packing.`,
    };
  }

  // ADR-071 / ADR-074 / ADR-076 / ADR-082: Compute single-source mechanical fidelity audit ONCE for BOTH
  // `prepare-audit` (pre-M5 blocker), `pack --strict-final` (hard final gate), and `pack --draft` (honest receipt).
  const extractedMutatedSlides = [];
  const imageSlotCastratedSlides = [];
  const chromaFloodSlides = [];
  const dutyDriftSlides = [];
  const vectorDegeneratedSlides = [];
  const governanceEchoSlides = [];
  const placeholderAuditSlides = [];
  const pagePlanByPid = new Map();
  for (const pp of pagesDoc?.pages || []) {
    if (pp?.pageId) pagePlanByPid.set(String(pp.pageId), pp);
  }
  const effectiveImageSlotPolicy = String(pagesDoc?.imageSlotPolicy || mergedConfig?.imageSlotPolicy || '').trim().toLowerCase();
  let rasterFallbackCount = 0;
  let rasterOcrExtractedCount = 0;
  for (let i = 0; i < rawCapsulesMeta.length; i++) {
    const meta = rawCapsulesMeta[i];
    const cap = capsules[i];
    const capDir = capsuleDirs[i];
    const pid = meta.pageId || `slide_${meta.slideIndex}`;
    const pagePlan = pagePlanByPid.get(pid) || null;
    let curLay = null;
    let dataObj = null;
    let skelBriefObj = null;
    const lp = meta.layoutPath && existsSync(meta.layoutPath) ? meta.layoutPath : path.join(capDir, 'layout.json');
    if (lp && existsSync(lp)) {
      const sDir = path.dirname(lp);
      try { curLay = JSON.parse(readFileSync(lp, 'utf8')); } catch { /* ignore */ }
      const sbPath = existsSync(path.join(sDir, 'skeleton_brief.json'))
        ? path.join(sDir, 'skeleton_brief.json')
        : path.join(capDir, 'skeleton_brief.json');
      if (existsSync(sbPath)) {
        try { skelBriefObj = JSON.parse(readFileSync(sbPath, 'utf8')); } catch { /* ignore */ }
      }
      const repPath = existsSync(path.join(sDir, 'extract_report.json'))
        ? path.join(sDir, 'extract_report.json')
        : path.join(capDir, 'extract_report.json');
      if (existsSync(repPath)) {
        try {
          const rep = JSON.parse(readFileSync(repPath, 'utf8'));
          if (rep?.reason === 'PDF_RASTER_OR_OUTLINED') rasterFallbackCount++;
          if (rep?.ok === true && rep?.extractionMode === 'raster_ocr_geometry') rasterOcrExtractedCount++;
          if (curLay) {
            const skelRes = evaluateSkeletonIntegrity(curLay, rep, { pageType: cap?.pageType || curLay?.pageType });
            const curSha = rep?.rawExtractedSha256 ? sha256Hex(readFileSync(lp, 'utf8')) : null;
            const curCount = Array.isArray(curLay?.nodes) ? curLay.nodes.length : 0;
            const origCount = Number(rep?.nodeCount || 0);
            const hasManifest = Array.isArray(rep?.rawNodeManifest) && rep.rawNodeManifest.length > 0;
            const legacyNodeDeltaHit = Boolean(
              !hasManifest
              && rep?.rawExtractedSha256
              && curSha !== rep.rawExtractedSha256
              && origCount >= 4
              && Math.abs(curCount - origCount) >= Math.max(4, Math.ceil(origCount * 0.25))
              && !(rep?.extractionMode === 'raster_ocr_geometry' && rep?.extractionConfidence && rep.extractionConfidence !== 'high'),
            );
            if (!skelRes.ok || legacyNodeDeltaHit) {
              extractedMutatedSlides.push({
                pageId: pid,
                origNodes: origCount,
                curNodes: curCount,
                ...(skelRes.reasons?.length ? { reasons: skelRes.reasons } : {}),
              });
            }
          }
        } catch { /* ignore */ }
      }
      const dataPath = existsSync(path.join(capDir, 'data.json'))
        ? path.join(capDir, 'data.json')
        : path.join(sDir, 'data.json');
      if (existsSync(dataPath)) {
        try {
          dataObj = JSON.parse(readFileSync(dataPath, 'utf8'));
          const copyOnly = { ...(dataObj.slots || {}), ...(dataObj.slotBindings || {}) };
          const copyStr = JSON.stringify(copyOnly, (k, v) => (k === 'placeholderLabel' ? '' : v));
          const echoHit = copyStr.match(INTERNAL_GOVERNANCE_ECHO_RE);
          if (echoHit) governanceEchoSlides.push({ pageId: pid, hit: echoHit[0] });
        } catch { /* ignore */ }
      }
    }

    // ADR-082: Bitmap/PDF replica mechanical fidelity telemetry (closes `extractedMutatedSlides: []` blind spot!)
    const effSlideType = String(cap?.pageType || curLay?.pageType || pagePlan?.pageType || 'content').toLowerCase();
    const slideRefPng = compareSheets[i]?.refPngPath
      || resolveRefPngForPage({ refDir: effectiveRefDir, pageId: pid, slideIndex: i + 1 });
    const hasRealRefPng = Boolean(slideRefPng && existsSync(slideRefPng));
    if (curLay && !isSourceExtractedProvenance(curLay)) {
      const refImgSlots = Number(skelBriefObj?.refImageSlots ?? pagePlan?.borrowedFrom?.sourceImageSlots ?? 0);
      const photoDep = String(skelBriefObj?.photoDependency || '');
      if (
        refImgSlots >= 2
        && photoDep !== 'zero_photo'
        && photoDep !== 'baked_diagram_or_table'
        && !['cover', 'section', 'ending'].includes(effSlideType)
      ) {
        const renderedImgs = countRenderedForegroundImages(curLay, dataObj);
        if (renderedImgs < Math.ceil(refImgSlots * 0.5)) {
          imageSlotCastratedSlides.push({
            pageId: pid,
            refImageSlots: refImgSlots,
            renderedImageSlots: renderedImgs,
            blocking: Boolean(hasRealRefPng && refImgSlots >= 3 && renderedImgs === 0 && effectiveImageSlotPolicy !== 'strict'),
          });
        }
      }

      if (hasRealRefPng && compareSheets[i]?.renderedPngPath && existsSync(compareSheets[i].renderedPngPath)) {
        try {
          const fid = evaluateStage3aVisualFidelity(slideRefPng, compareSheets[i].renderedPngPath);
          if (fid?.monochromeChromaFlood) {
            chromaFloodSlides.push({
              pageId: pid,
              refStrongChromaRatio: fid.refStrongChromaRatio,
              outStrongChromaRatio: fid.outStrongChromaRatio,
              blocking: false,
            });
          }
        } catch { /* ignore */ }
      }

      const nodesList = Array.isArray(curLay.nodes) ? curLay.nodes : [];
      const vectorCraftCount = nodesList.filter((n) => {
        if (!n) return false;
        if (n.svgPath || n.type === 'svgPath' || n.shape === 'custom' || n.type === 'connector' || n.type === 'macro') return true;
        const pr = String(n.preset || n.shape || '').toLowerCase();
        return /(?:arrow|chevron|homeplate|funnel|trapezoid|pentagon|hexagon|arc|brace|bracket)/.test(pr);
      }).length;
      const slideTextStr = String(crossAuditSlides[i]?.text || '');
      const hasGlyphArrowHack = /[◀▶◁▷◄►]/.test(slideTextStr);
      const archLow = String(pagePlan?.archetype || '').toLowerCase();
      const diagFam = String(pagePlan?.diagramFamily || '').toLowerCase();
      if (hasGlyphArrowHack || (hasRealRefPng && vectorCraftCount === 0 && (archLow.includes('flow') || diagFam === 'funnel' || diagFam === 'cycle'))) {
        vectorDegeneratedSlides.push({
          pageId: pid,
          archetype: pagePlan?.archetype || null,
          vectorCraftCount,
          hasGlyphArrowHack,
        });
      }
    }

    if (pagePlan?.borrowedFrom) {
      const dutyRes = detectBorrowedDutyHijack(pagePlan.borrowedFrom, {
        ...pagePlan,
        title: crossAuditSlides[i]?.title || pagePlan.title,
        onSlideNodes: [crossAuditSlides[i]?.text || '', ...(Array.isArray(pagePlan.onSlideNodes) ? pagePlan.onSlideNodes : [])],
      });
      if (dutyRes.hijacked) {
        dutyDriftSlides.push({
          pageId: pid,
          sourceTitle: dutyRes.sourceTitle,
          expectedDuty: dutyRes.expectedDuty,
          actualTitle: crossAuditSlides[i]?.title || pagePlan.title || '',
        });
      }
    }

    placeholderAuditSlides.push({ pageId: pid, layoutObj: curLay, dataObj });
  }
  const footerCfg = mergedConfig.chrome?.footer || {};
  const unrequestedFooterText = Boolean(String(footerCfg.text || '').trim()) && footerCfg.clientRequested !== true;
  const placeholderSummary = computeDeckPlaceholderSummary(placeholderAuditSlides, {
    pagesDoc,
    canvasW: mergedConfig.canvas?.widthPx ?? 1280,
    canvasH: mergedConfig.canvas?.heightPx ?? 720,
  });
  const missingAssetsPlan = buildMissingAssetsFulfillmentPlan(placeholderAuditSlides, { pagesDoc });
  const mechanicalFidelityAudit = {
    extractedMutatedSlides,
    imageSlotCastratedSlides,
    chromaFloodSlides,
    dutyDriftSlides,
    vectorDegeneratedSlides,
    governanceEchoSlides,
    unrequestedFooterText,
    placeholderSummary,
    rasterFallbackCount,
    rasterOcrExtractedCount,
    rasterFallbackRatio: capsules.length > 0 ? Math.round((rasterFallbackCount / capsules.length) * 1000) / 1000 : 0,
  };
  const mechanicalBlockers = evaluateMechanicalAuditBlockers(mechanicalFidelityAudit);

  // Clean M3->M5 handoff mode: emits compare.pdf, compareSheets, audit_telemetry.json, and Render-SHA256.
  // ADR-035 + ADR-062 + ADR-076: Surface hard upstream blockers (including mechanicalFidelityAudit) BEFORE spending M5 blind-audit tokens.
  if (prepareAudit) {
    const effectiveQaDir = qaDir ? path.resolve(qaDir) : path.resolve(baseDir, 'qa');
    mkdirSync(effectiveQaDir, { recursive: true });

    const telemetrySlides = capsules.map((cap, idx) => {
      const capDir = capsuleDirs[idx];
      const cs = crossAuditSlides[idx] || {};
      const nonWsChars = String(cs.text || '').replace(/\s+/g, '').length;
      let layoutObj = null;
      let extractRep = null;
      let refSlotsDoc = null;
      let dataObj = null;
      const lp = rawCapsulesMeta[idx]?.layoutPath || path.join(capDir, 'layout.json');
      const layoutOwnerDir = lp ? path.dirname(lp) : capDir;
      if (lp && existsSync(lp)) { try { layoutObj = JSON.parse(readFileSync(lp, 'utf8')); } catch { /* ignore */ } }
      const erp = existsSync(path.join(layoutOwnerDir, 'extract_report.json'))
        ? path.join(layoutOwnerDir, 'extract_report.json')
        : path.join(capDir, 'extract_report.json');
      if (existsSync(erp)) { try { extractRep = JSON.parse(readFileSync(erp, 'utf8')); } catch { /* ignore */ } }
      const rsp = existsSync(path.join(layoutOwnerDir, 'reference_slots.json'))
        ? path.join(layoutOwnerDir, 'reference_slots.json')
        : path.join(capDir, 'reference_slots.json');
      if (existsSync(rsp)) { try { refSlotsDoc = JSON.parse(readFileSync(rsp, 'utf8')); } catch { /* ignore */ } }
      const dp = path.join(capDir, 'data.json');
      if (existsSync(dp)) { try { dataObj = JSON.parse(readFileSync(dp, 'utf8')); } catch { /* ignore */ } }

      const chromeStats = layoutObj ? computeContainerChromeStats(layoutObj) : null;
      const chromeAudit = layoutObj ? auditUnwarrantedBoxChrome(layoutObj, extractRep) : null;
      const rawImgs = dataObj ? collectBoundImagePathsFromData(dataObj) : [];
      const boundAssets = rawImgs.map((rawSrc) => {
        const absImg = path.isAbsolute(rawSrc)
          ? rawSrc
          : (existsSync(path.resolve(baseDir, rawSrc)) ? path.resolve(baseDir, rawSrc) : path.resolve(rawSrc));
        const rec = assetByAbs.get(absImg) || null;
        return {
          path: rawSrc,
          filename: path.basename(absImg),
          isTemplateAsset: isTplAsset(absImg),
          inManifest: Boolean(rec),
          usable: rec ? rec.usable !== false : null,
          assetRole: rec?.assetRole || null,
          sceneNote: rec?.sceneNote || null,
        };
      });
      const nonTplAssets = boundAssets.filter((a) => !a.isTemplateAsset);
      return {
        pageId: cap.pageId,
        slideIndex: idx + 1,
        pageType: cap.pageType,
        title: cs.title || '',
        charCount: nonWsChars,
        refTotalChars: refSlotsDoc?.refTotalChars ?? extractRep?.containerDna?.refTotalChars ?? null,
        containerChrome: chromeStats,
        sourceContainerDna: extractRep?.containerDna || null,
        unwarrantedChromeSeverity: chromeAudit?.severity || 'ok',
        boundAssets,
        missingSceneNoteCount: nonTplAssets.filter((a) => a.inManifest && !a.sceneNote && a.assetRole !== 'page_backdrop').length,
        unmanifestedAssetCount: hasAssetManifestFile ? nonTplAssets.filter((a) => !a.inManifest).length : 0,
        ...(cs.chartText ? { chartTexts: cs.chartText.split('\n').filter(Boolean) } : {}),
      };
    });

    const telemetryBorrowedDeckNames = Array.isArray(pagesDoc?.borrowedDecks)
      ? [...new Set(
          pagesDoc.borrowedDecks
            .map((d) => String(d?.fileName || '').replace(/\.(pptx|pdf)$/i, '').trim())
            .filter(Boolean),
        )]
      : [];
    const telemetryMetricsLedger = metricsLedger && typeof metricsLedger === 'object' && !Array.isArray(metricsLedger) && Object.keys(metricsLedger).length > 0
      ? metricsLedger
      : null;

    const telemetryPayload = {
      schemaVersion: '2.3',
      generatedAt: new Date().toISOString(),
      renderSha256,
      totalSlides: capsules.length,
      paletteHueSpreadDeg: computePaletteHueSpreadDeg(mergedConfig.palette),
      ...(telemetryMetricsLedger ? { metricsLedger: telemetryMetricsLedger } : {}),
      ...(telemetryBorrowedDeckNames.length > 0 ? { borrowedDeckNames: telemetryBorrowedDeckNames } : {}),
      mechanicalFidelityAudit,
      summary: {
        textWallSlides: telemetrySlides.filter((s) => s.pageType === 'content' && s.charCount > 280).map((s) => ({ pageId: s.pageId, charCount: s.charCount })),
        slidesMissingAssetSceneNote: telemetrySlides.filter((s) => s.missingSceneNoteCount > 0).map((s) => s.pageId),
        slidesWithUnmanifestedAsset: telemetrySlides.filter((s) => s.unmanifestedAssetCount > 0).map((s) => s.pageId),
        slidesWithUnwarrantedChrome: telemetrySlides.filter((s) => s.unwarrantedChromeSeverity !== 'ok').map((s) => ({ pageId: s.pageId, severity: s.unwarrantedChromeSeverity })),
        imageSlotCastratedSlides,
        chromaFloodSlides,
        dutyDriftSlides,
        vectorDegeneratedSlides,
        missingAssetsChannelCounts: missingAssetsPlan.channelCounts,
      },
      slides: telemetrySlides,
    };
    const telemetryPath = path.join(effectiveQaDir, 'audit_telemetry.json');
    writeFileSync(telemetryPath, JSON.stringify(telemetryPayload, null, 2), 'utf8');
    const missingAssetsPlanPath = path.join(effectiveQaDir, 'missing_assets_plan.json');
    writeFileSync(missingAssetsPlanPath, JSON.stringify(missingAssetsPlan, null, 2), 'utf8');

    const preAuditBlockers = [];
    if (healthFailures.length > 0) preAuditBlockers.push(`${healthFailures.length} slide(s) failed H01/H02/H03 health checks`);
    if (!crossSlideAudit.ok) {
      const mc = crossSlideAudit.metricsConflicts?.length || 0;
      const td = crossSlideAudit.tocDrift?.length || 0;
      const parts = [
        ...(mc > 0 ? [`${mc} metrics conflict(s)`] : []),
        ...(td > 0 ? [`${td} TOC drift(s)`] : []),
      ];
      preAuditBlockers.push(`crossSlideAudit detected ${parts.join(' and ') || 'consistency error(s)'}`);
    }
    if (forbiddenTermLeaks.length > 0) preAuditBlockers.push(`${forbiddenTermLeaks.length} forbidden term leak(s)`);
    if (copyValidation && !copyValidation.ok) preAuditBlockers.push(copyValidation.error);
    if (!cookieCutterAudit.ok) preAuditBlockers.push(cookieCutterAudit.error);
    if (!plannedImagesAudit.ok) preAuditBlockers.push(plannedImagesAudit.error);
    if (unmanifestedPackViolations.length > 0) {
      preAuditBlockers.push(`UNMANIFESTED_ASSET_FORBIDDEN: ${unmanifestedPackViolations.length} image(s) not registered in asset_manifest.json (${unmanifestedPackViolations.map((v) => `${v.pageId}:${path.basename(v.path)}`).join(', ')})`);
    }
    if (mechanicalBlockers.length > 0) {
      preAuditBlockers.push(...mechanicalBlockers);
    }
    return {
      ok: preAuditBlockers.length === 0,
      stage: preAuditBlockers.length === 0 ? 'audit-prepared' : 'audit-prepare-blocked',
      ...(preAuditBlockers.length > 0 ? { preAuditBlockers } : {}),
      mechanicalFidelityAudit,
      schemaVersion: '2.3',
      outPath: absOut,
      slideCount: capsules.length,
      pdfPath,
      telemetryPath,
      missingAssetsPlanPath,
      missingAssetsChannelCounts: missingAssetsPlan.channelCounts,
      renderSha256,
      cacheHits,
      compareSheets,
      qaOverviewSheets,
      blindEval,
      ...(copyValidation ? { copyValidation } : {}),
      cookieCutterAudit,
      plannedImagesAudit,
      healthFailures,
      crossSlideAudit,
      forbiddenTermLeaks,
      pendingGapsChecklist,
      imagePlaceholdersGuide: allPlaceholdersGuide,
    };
  }

  // ADR-076: Enforce the exact same single-source mechanical blockers on `pack --strict-final`
  // so a manual/stale FIDELITY.md (e.g. 90/100) can NEVER bypass skeleton mutation or placeholder bloat gates.
  if (effectiveStrictFinal && mechanicalBlockers.length > 0) {
    mkdirSync(historyDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    writeFileSync(
      path.join(historyDir, `pack.${stamp}.failed.receipt.json`),
      JSON.stringify({ stage: 'mechanical-audit-gate', renderSha256, mechanicalBlockers, mechanicalFidelityAudit }, null, 2),
      'utf8',
    );
    return {
      ok: false,
      stage: 'mechanical-audit-gate',
      errorCode: 'MECHANICAL_AUDIT_BLOCKER',
      renderSha256,
      mechanicalBlockers,
      mechanicalFidelityAudit,
      error: `MECHANICAL_AUDIT_BLOCKER: strict-final pack blocked (${mechanicalBlockers.join(' | ')})`,
    };
  }

  let fidelityAudit = null;
  const requireFidelity = Boolean(fidelityPath || (effectiveStrictFinal && blindEval.trigger));

  if (requireFidelity) {
    if (effectiveStrictFinal && blindEval.trigger && blindAuditHostUnsupported && !fidelityPath) {
      fidelityAudit = {
        required: true,
        status: 'host-unsupported-waiver',
        waiverFlag: '--blind-audit-host-unsupported',
        expectedRenderSha256: renderSha256,
        passed: true,
      };
    } else {
      const effectiveFidelityPath = fidelityPath ? path.resolve(fidelityPath) : path.join(baseDir, 'FIDELITY.md');
      if (!existsSync(effectiveFidelityPath)) {
        mkdirSync(historyDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        writeFileSync(
          path.join(historyDir, `pack.${stamp}.failed.receipt.json`),
          JSON.stringify({ stage: 'fidelity-gate', renderSha256, compareSheets, reason: 'missing-fidelity-md' }, null, 2),
          'utf8',
        );
        return {
          ok: false,
          stage: 'fidelity-gate',
          renderSha256,
          compareSheets,
          blindEval,
          error: `Blind audit required (${blindEval.reason}). Supply --fidelity <work/FIDELITY.md> containing "Render-SHA256: ${renderSha256}" or explicit --blind-audit-host-unsupported.`,
        };
      }
      if (typeof parseFidelityReportFn === 'function') {
        const parsed = parseFidelityReportFn(readFileSync(effectiveFidelityPath, 'utf8'), {
          expectedRenderSha256: renderSha256 || undefined,
          requirePriorHistoryForRound2: true,
          hasPriorFailedReceipt,
        });
        fidelityAudit = {
          required: true,
          status: parsed.passed ? 'passed' : 'failed',
          fidelityPath: effectiveFidelityPath,
          expectedRenderSha256: renderSha256,
          ...parsed,
        };
        if (!parsed.passed) {
          mkdirSync(historyDir, { recursive: true });
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          writeFileSync(
            path.join(historyDir, `pack.${stamp}.failed.receipt.json`),
            JSON.stringify({ stage: 'fidelity-gate', renderSha256, compareSheets, fidelityAudit }, null, 2),
            'utf8',
          );
          return {
            ok: false,
            stage: 'fidelity-gate',
            renderSha256,
            compareSheets,
            blindEval,
            fidelityAudit,
          };
        }
      }
    }
  }

  mkdirSync(path.dirname(absOut), { recursive: true });
  writeFileSync(absOut, pptxBytes);

  let cleanPdfPath = null;
  let cleanPdfExport = null;
  if (cleanPdfOut) {
    cleanPdfExport = exportPptxToCleanPdf(absOut, cleanPdfOut, {
      renderedPngs: compareSheets.map((s) => s?.renderedPngPath).filter(Boolean),
    });
    cleanPdfPath = cleanPdfExport.outPdfPath;
  }

  const harvestedTemplates = [];
  const fidelityAllowsHarvest = !fidelityAudit || fidelityAudit.passed !== false;
  if (fidelityAllowsHarvest) {
    const seenTpl = new Set();
    for (const meta of rawCapsulesMeta) {
      if (!meta.selectedTemplateId || !meta.healthOk || seenTpl.has(meta.selectedTemplateId)) continue;
      if (meta.layoutPath && existsSync(meta.layoutPath)) {
        try {
          const layoutObj = JSON.parse(readFileSync(meta.layoutPath, 'utf8'));
          const packExtractReportPath = path.join(path.dirname(meta.layoutPath), 'extract_report.json');
          let packExtractOk = false;
          let packRawHashMatches = true;
          let packSourceFormat = null;
          let packRawSha = null;
          if (existsSync(packExtractReportPath)) {
            try {
              const repObj = JSON.parse(readFileSync(packExtractReportPath, 'utf8'));
              packExtractOk = repObj?.ok === true && repObj?.extractionMode !== 'raster_ocr_geometry';
              packSourceFormat = repObj?.sourceFormat || null;
              packRawSha = repObj?.rawExtractedSha256 || null;
              if (repObj?.rawExtractedSha256) {
                const curSha = sha256Hex(readFileSync(meta.layoutPath, 'utf8'));
                packRawHashMatches = curSha === repObj.rawExtractedSha256 && existsSync(path.join(path.dirname(meta.layoutPath), 'reference_slots.json'));
              }
            } catch { /* ignore */ }
          }
          const isPackRasterOcr = layoutObj?._provenance === 'pdf_raster_ocr' || layoutObj?._provenance === 'bitmap_ocr';
          const packSourceExtracted = !isPackRasterOcr && (isCacheableExtractedProvenance(layoutObj) || packExtractOk);
          if (packSourceExtracted && packRawHashMatches) {
            const h = await harvestTemplateIr({
              templateId: meta.selectedTemplateId,
              layoutObj,
              dbPath,
              expectedSourceFormat: packSourceFormat,
              rawExtractedSha256: packRawSha,
            });
            if (h.harvested) {
              harvestedTemplates.push(h);
              seenTpl.add(meta.selectedTemplateId);
            }
          }
        } catch {
          // ignore unparseable layout
        }
      }
    }
  }

  const unresolvedDraftBlockers = allowDraft
    ? [
        ...mechanicalBlockers,
        ...(pendingGapsChecklist.length > 0 ? [`${pendingGapsChecklist.length} pending gap(s) unresolved`] : []),
      ]
    : [];
  const receipt = {
    ok: true,
    schemaVersion: '2.3',
    packedAt: new Date().toISOString(),
    outPath: absOut,
    bytes: pptxBytes.byteLength,
    sha256: sha256Hex(pptxBytes),
    slideCount: capsules.length,
    strictFinal: effectiveStrictFinal,
    ...(allowDraft ? { allowDraft: true, deliverable: false, unresolvedBlockers: unresolvedDraftBlockers } : { deliverable: true }),
    mechanicalFidelityAudit,
    ...(copyValidation ? { copyValidation } : {}),
    pdfPath,
    ...(cleanPdfPath ? { cleanPdfPath, cleanPdfExport } : {}),
    renderSha256,
    cacheHits,
    compareSheets,
    blindEval,
    ...(fidelityAudit ? { fidelityAudit } : {}),
    ...(masterGraftReport ? { masterGraftReport } : {}),
    crossSlideAudit,
    ...(sanitizeReport ? { sanitizeReport } : {}),
    forbiddenTermLeaks,
    harvestedTemplates,
    pendingGapsChecklist,
    imagePlaceholdersGuide: allPlaceholdersGuide,
  };
  writeFileSync(`${absOut}.receipt.json`, JSON.stringify(receipt, null, 2), 'utf8');
  return receipt;
}
