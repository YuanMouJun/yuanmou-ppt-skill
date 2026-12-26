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
import { exportPptxToCleanPdf } from '../render/pipeline.mjs';
import { buildComparePdf, buildCompareSheetPng, buildQaOverviewSheets, compareSlidePngs } from '../vision/compare.mjs';
import { resolveDeckConfigPath } from '../shared/config-loader.mjs';
import { detectUnslottedBusinessCopy, harvestTemplateIr } from '../shared/ir-cache.mjs';
import { collectSlideMediaAssets, resolveRefPngForPage, writeBlobToPool, resolveBlobBytes } from '../shared/blobs.mjs';
import { renderSingleCapsuleMicroPptx } from '../shared/schematic-render.mjs';
import { runCrossSlideAudit } from '../shared/cross-slide-audit.mjs';
import { validateDraftOutputPath, verifyCopyValidationReceipt } from '../shared/copy-receipt.mjs';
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
function buildWireframePreviewBindings({ meta, slideBudgets = [] }) {
  const bindings = {};
  const budgetBySlot = new Map();
  for (const b of slideBudgets || []) {
    const k = String(b.slot || '').replace(/^slot:/, '');
    if (k) budgetBySlot.set(k, b);
  }
  const makeWireText = (slotKey, fallbackLen = 10) => {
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
        if (repeatImageKeys.has(fullKey)) continue; // keep native placeholder frame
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
    const nCols = Math.max(2, Math.min(6, Number(tbl.colCount) || 4));
    const headers = Array.from({ length: nCols }, (_, i) => `Col ${i + 1}`);
    const rows = Array.from({ length: 3 }, (_, r) =>
      Array.from({ length: nCols }, (_, c) => (c === 0 ? `Row ${r + 1}` : 'Sample')),
    );
    bindings[k] = { headers, rows };
  }

  return bindings;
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
  const candidateRefSlotsPath = path.join(slideDirPath, 'reference_slots.json');
  if (existsSync(candidateRefSlotsPath)) {
    try {
      refSlotsDoc = JSON.parse(readFileSync(candidateRefSlotsPath, 'utf8'));
      referenceSlotsPath = candidateRefSlotsPath;
      referenceSlotBindings = bindReferenceSlotsToLayout(layout, refSlotsDoc);
    } catch { /* ignore */ }
  }

  const refSlotImgMatch = String(skeletonBrief?.slot_v2 || '').match(/(?:image|img|photo|图)[^\d]{0,6}(\d+)/i);
  const refImageSlotHint = Number(skeletonBrief?.refImageSlots ?? (refSlotImgMatch ? Number(refSlotImgMatch[1]) : 0));
  if (refImageSlotHint >= 2 && meta.imageSlots.length === 0) {
    warnings.push(`TEMPLATE_IMAGE_DROPPED: reference template declares ~${refImageSlotHint} image slots, but layout.json defines 0 image nodes. Verify this is intentional rather than converting a photo template into text cards.`);
  }

  let skeletonCompare = null;
  if (renderPreview) {
    // ADR-033: Render memory-only neutral wireframe preview so repeat/table/text geometry & H01 overlaps are visible in Stage 3A
    const wireframeBindings = buildWireframePreviewBindings({ meta, slideBudgets, skeletonBrief });
    const previewDeck = resolveDeckToSceneGraph({
      contract: { ...contract, schemaVersion: '2.3' },
      slides: [{
        ...layout,
        pageId: effectivePageId,
        slideIndex: layout.slideIndex ?? 1,
        phase: 'phase1',
        autoFix: false,
        slotBindings: wireframeBindings,
      }],
      fontRegistry,
      mediaAssets,
    });
    const resolvedSlide = previewDeck.slides[0];
    const previewHealth = await runV21HealthChecks({
      resolvedDeck: previewDeck,
      dirtySlideIndices: [resolvedSlide.slideIndex],
      authorizedGaps: [],
    });
    const capsule = await compileSlideCapsule(resolvedSlide, {
      mediaAssets,
      pageId: effectivePageId,
      useContentLayout: false,
    });
    const slideWorkDir = path.dirname(absLayoutPath);
    const rendered = await renderSingleCapsuleMicroPptx(capsule, {
      slideWorkDir,
      slideIndex: resolvedSlide.slideIndex,
      palette: contract.palette || {},
      theme: contract.theme || {},
      fonts: contract.fonts || null,
      brandLabel: contract.brandLabel || '',
      widthPx: contract.canvas?.widthPx ?? 1280,
      heightPx: contract.canvas?.heightPx ?? 720,
      resolvedSlide,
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
    let pixelCompare = null;
    if (leftPng && existsSync(leftPng)) {
      try {
        pixelCompare = compareSlidePngs(leftPng, rendered.pngPath, path.join(effectiveQaDir, `skeleton_${effectivePageId}`));
      } catch (err) {
        pixelCompare = { error: err instanceof Error ? err.message : String(err) };
      }
    }
    skeletonCompare = {
      renderedPngPath: rendered.pngPath,
      leftRefPath: leftPng,
      comparePngPath: sheet.outPath,
      wireframePopulated: true,
      previewHealth: {
        ok: previewHealth.ok,
        failedChecks: previewHealth.failedChecks,
      },
      ...(pixelCompare ? { pixelCompare } : {}),
    };
  }

  const lockPayload = {
    schemaVersion: '2.3',
    pageId: effectivePageId,
    selectedTemplateId,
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
  if (selectedTemplateId) {
    harvestResult = await harvestTemplateIr({ templateId: selectedTemplateId, layoutObj: layout, dbPath });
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
    harvestResult = await harvestTemplateIr({ templateId: selectedTemplateId, layoutObj: layout, dbPath });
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

  // Clean M3->M5 handoff mode: emits compare.pdf, compareSheets, audit_telemetry.json, and Render-SHA256.
  // ADR-035 + ADR-062: Surface hard upstream blockers BEFORE spending M5 blind-audit tokens AND emit
  // machine-readable `YuanMouPPT/qa/audit_telemetry.json` so cold-start M5 sees exact density, chrome & asset provenance.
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

    const telemetryPayload = {
      schemaVersion: '2.3',
      generatedAt: new Date().toISOString(),
      renderSha256,
      totalSlides: capsules.length,
      paletteHueSpreadDeg: computePaletteHueSpreadDeg(mergedConfig.palette),
      summary: {
        textWallSlides: telemetrySlides.filter((s) => s.pageType === 'content' && s.charCount > 280).map((s) => ({ pageId: s.pageId, charCount: s.charCount })),
        slidesMissingAssetSceneNote: telemetrySlides.filter((s) => s.missingSceneNoteCount > 0).map((s) => s.pageId),
        slidesWithUnmanifestedAsset: telemetrySlides.filter((s) => s.unmanifestedAssetCount > 0).map((s) => s.pageId),
        slidesWithUnwarrantedChrome: telemetrySlides.filter((s) => s.unwarrantedChromeSeverity !== 'ok').map((s) => ({ pageId: s.pageId, severity: s.unwarrantedChromeSeverity })),
      },
      slides: telemetrySlides,
    };
    const telemetryPath = path.join(effectiveQaDir, 'audit_telemetry.json');
    writeFileSync(telemetryPath, JSON.stringify(telemetryPayload, null, 2), 'utf8');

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
    return {
      ok: preAuditBlockers.length === 0,
      stage: preAuditBlockers.length === 0 ? 'audit-prepared' : 'audit-prepare-blocked',
      ...(preAuditBlockers.length > 0 ? { preAuditBlockers } : {}),
      schemaVersion: '2.3',
      outPath: absOut,
      slideCount: capsules.length,
      pdfPath,
      telemetryPath,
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
          const h = await harvestTemplateIr({ templateId: meta.selectedTemplateId, layoutObj, dbPath });
          if (h.harvested) {
            harvestedTemplates.push(h);
            seenTpl.add(meta.selectedTemplateId);
          }
        } catch {
          // ignore unparseable layout
        }
      }
    }
  }

  const receipt = {
    ok: true,
    schemaVersion: '2.3',
    packedAt: new Date().toISOString(),
    outPath: absOut,
    bytes: pptxBytes.byteLength,
    sha256: sha256Hex(pptxBytes),
    slideCount: capsules.length,
    strictFinal: effectiveStrictFinal,
    ...(allowDraft ? { allowDraft: true } : {}),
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
