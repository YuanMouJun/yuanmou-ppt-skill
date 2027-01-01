/**
 * @yuanmou/pptx-cli — Single-Source Skeleton Integrity & Mechanical Audit Gates (ADR-076).
 *
 * Pure Node helpers (0 node:sqlite, 0 external deps, G01/G03/G07 compliant) shared by:
 *   - `m3-capsule/build-and-pack.mjs` (`runLockLayout`, `prepare-audit`, `pack --strict-final`)
 *   - `m5-qa/index.mjs` (`runQaAudit`)
 *   - `pdf/vector-extractor.mjs`, `pdf/raster-extractor.mjs`, `m3-capsule/extract-pptx.mjs`
 */

const CANVAS_W = 1280;
const CANVAS_H = 720;
const CANVAS_AREA = CANVAS_W * CANVAS_H;

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

export function rectIoU(a, b) {
  if (!a || !b) return 0;
  const ax = Number(a.x || 0), ay = Number(a.y || 0), aw = Number(a.w || 0), ah = Number(a.h || 0);
  const bx = Number(b.x || 0), by = Number(b.y || 0), bw = Number(b.w || 0), bh = Number(b.h || 0);
  if (aw <= 0 || ah <= 0 || bw <= 0 || bh <= 0) return 0;
  const ix = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx));
  const iy = Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
  const inter = ix * iy;
  if (inter <= 0) return 0;
  const union = aw * ah + bw * bh - inter;
  return union > 0 ? inter / union : 0;
}

export function nodeHasVisualPaint(node) {
  if (!node || typeof node !== 'object') return false;
  const fill = node.fill;
  let fillVisible = false;
  if (typeof fill === 'string') {
    const s = fill.trim().toLowerCase();
    fillVisible = Boolean(s && s !== 'none' && s !== 'transparent');
  } else if (fill && typeof fill === 'object') {
    const t = String(fill.type || '').toLowerCase();
    const alpha = fill.alpha !== undefined ? Number(fill.alpha) : (fill.opacity !== undefined ? Number(fill.opacity) : 1);
    if (t !== 'none' && alpha > 0.02) {
      fillVisible = Boolean(fill.color || (Array.isArray(fill.stops) && fill.stops.length > 0));
    }
  }
  const stroke = node.stroke;
  let strokeVisible = false;
  if (typeof stroke === 'string') {
    const s = stroke.trim().toLowerCase();
    strokeVisible = Boolean(s && s !== 'none' && s !== 'transparent');
  } else if (stroke && typeof stroke === 'object') {
    const c = String(stroke.color || '').trim().toLowerCase();
    const alpha = stroke.alpha !== undefined ? Number(stroke.alpha) : (stroke.opacity !== undefined ? Number(stroke.opacity) : 1);
    const width = stroke.widthPt !== undefined ? Number(stroke.widthPt) : (stroke.width !== undefined ? Number(stroke.width) : 1);
    strokeVisible = Boolean(c && c !== 'none' && c !== 'transparent' && alpha > 0.02 && width > 0);
  }
  return fillVisible || strokeVisible;
}

/**
 * Unified `rawNodeManifest` builder used by all 3 extractors (`pptx_native`, `pdf_vector`, `pdf_raster_ocr`).
 */
export function buildRawNodeManifest(nodes, { glyphClusterIds = null } = {}) {
  return (Array.isArray(nodes) ? nodes : []).map((n) => {
    const isBackdrop = Boolean(n.isBackdrop);
    const isDecorImage = n.type === 'image' && n.role === 'decor';
    const isImage = n.type === 'image' && !isBackdrop && !isDecorImage;
    const rect = n.rect && Number.isFinite(Number(n.rect.w)) && Number.isFinite(Number(n.rect.h))
      ? {
          x: round2(n.rect.x),
          y: round2(n.rect.y),
          w: round2(n.rect.w),
          h: round2(n.rect.h),
        }
      : null;
    const isGlyph = Boolean(glyphClusterIds && glyphClusterIds.has(n.id));
    return {
      id: n.id,
      type: n.type,
      ...(n.role ? { role: n.role } : {}),
      preset: n.preset || null,
      hasSvgPath: Boolean(n.svgPath || n.type === 'svgPath'),
      isImage,
      isBackdrop,
      ...(n.replaceableBackdrop ? { replaceableBackdrop: true } : {}),
      ...(rect ? { rect } : {}),
      hasVisualPaint: nodeHasVisualPaint(n),
      isRequiredImage: Boolean(isImage && n.optional !== true),
      ...(isGlyph ? { isGlyphCluster: true } : {}),
    };
  });
}

/**
 * ADR-077: Find the tightest enclosing painted vector container (`shape` / `svgPath`) for a foreground box.
 * Prevents horizontal coalescing across adjacent pill badges and bounds textbox breathing expansion inside cards.
 */
export function findTightestHostContainer(rect, containerNodes, { canvasW = CANVAS_W, canvasH = CANVAS_H } = {}) {
  if (!rect || !Array.isArray(containerNodes) || containerNodes.length === 0) return null;
  const maxContainerArea = canvasW * canvasH * 0.48;
  const cx = Number(rect.x || 0) + Number(rect.w || 0) / 2;
  const cy = Number(rect.y || 0) + Number(rect.h || 0) / 2;
  const rArea = Math.max(1, Number(rect.w || 0) * Number(rect.h || 0));
  let best = null;
  let bestArea = Infinity;
  for (const c of containerNodes) {
    if (!c?.rect || c.isBackdrop) continue;
    const cr = c.rect;
    const cArea = Number(cr.w || 0) * Number(cr.h || 0);
    if (cArea <= 0 || cArea > maxContainerArea || cr.w < 24 || cr.h < 14) continue;
    if (cx < cr.x - 2 || cx > cr.x + cr.w + 2 || cy < cr.y - 2 || cy > cr.y + cr.h + 2) continue;
    const ix = Math.max(0, Math.min(rect.x + rect.w, cr.x + cr.w) - Math.max(rect.x, cr.x));
    const iy = Math.max(0, Math.min(rect.y + rect.h, cr.y + cr.h) - Math.max(rect.y, cr.y));
    if ((ix * iy) / rArea < 0.65) continue;
    if (cArea < bestArea) {
      bestArea = cArea;
      best = c;
    }
  }
  return best;
}

/**
 * ADR-077: Pure deterministic collision-aware breathing width & line-height cushion for PDF/OCR ink-tight textboxes.
 * Expands tight glyph bounding boxes into unobstructed whitespace (respecting host card padding, column gutters >=24px,
 * and center/right alignment axes) so minor copy length variations never trigger unintended line-wrap collisions.
 */
export function expandTextboxesBreathingRoom(nodes, { canvasW = CANVAS_W, canvasH = CANVAS_H, referenceSlots = null } = {}) {
  if (!Array.isArray(nodes) || nodes.length === 0) return nodes;
  const containers = nodes.filter(
    (n) => n && (n.type === 'shape' || n.type === 'svgPath') && n.rect && !n.isBackdrop && nodeHasVisualPaint(n),
  );
  const textboxes = nodes.filter((n) => n && n.type === 'textbox' && n.rect && n.rect.w > 0 && n.rect.h > 0);
  if (textboxes.length === 0) return nodes;

  const isAncestorContainerOf = (shapeRect, tbRect) => {
    const cx = tbRect.x + tbRect.w / 2;
    const cy = tbRect.y + tbRect.h / 2;
    if (cx < shapeRect.x - 2 || cx > shapeRect.x + shapeRect.w + 2 || cy < shapeRect.y - 2 || cy > shapeRect.y + shapeRect.h + 2) {
      return false;
    }
    const ix = Math.max(0, Math.min(tbRect.x + tbRect.w, shapeRect.x + shapeRect.w) - Math.max(tbRect.x, shapeRect.x));
    const iy = Math.max(0, Math.min(tbRect.y + tbRect.h, shapeRect.y + shapeRect.h) - Math.max(tbRect.y, shapeRect.y));
    return (ix * iy) / Math.max(1, tbRect.w * tbRect.h) >= 0.60;
  };

  // Pre-build obstacle rectangles (excluding full-bleed backdrops)
  const rawObstacles = [];
  for (const n of nodes) {
    if (!n || n.isBackdrop) continue;
    if (n.type === 'connector' && n.from && n.to) {
      const minX = Math.min(n.from.x, n.to.x);
      const maxX = Math.max(n.from.x, n.to.x);
      const minY = Math.min(n.from.y, n.to.y);
      const maxY = Math.max(n.from.y, n.to.y);
      if (maxY - minY >= 14 && maxX - minX <= 12) {
        rawObstacles.push({ node: n, rect: { x: minX - 2, y: minY, w: Math.max(4, maxX - minX + 4), h: maxY - minY }, isShape: false });
      }
      continue;
    }
    if (!n.rect || n.rect.w <= 0 || n.rect.h <= 0) continue;
    if ((n.rect.w * n.rect.h) >= canvasW * canvasH * 0.65) continue;
    const isShape = n.type === 'shape' || n.type === 'svgPath';
    if (isShape && !nodeHasVisualPaint(n)) continue;
    rawObstacles.push({ node: n, rect: n.rect, isShape });
  }

  for (const tb of textboxes) {
    const r = tb.rect;
    const host = findTightestHostContainer(r, containers, { canvasW, canvasH });
    const align = String(tb.paragraphs?.[0]?.align || 'left').toLowerCase();

    // Tight pill / badge container (e.g. 56x37px 2-char tag): stay strictly inside pill walls!
    if (host && host.rect.w <= 148 && host.rect.h <= 64) {
      const innerX = round2(host.rect.x + 3);
      const innerRight = round2(host.rect.x + host.rect.w - 3);
      if (innerRight - innerX > r.w && r.x >= host.rect.x - 2 && r.x + r.w <= host.rect.x + host.rect.w + 2) {
        if (align === 'center') {
          const sym = Math.max(0, Math.min(r.x - innerX, innerRight - (r.x + r.w)));
          r.x = round2(r.x - sym);
          r.w = round2(r.w + sym * 2);
        } else if (align === 'left') {
          r.w = round2(Math.min(innerRight - r.x, r.w + 16));
        }
      }
      continue;
    }

    const padInHost = host ? Math.min(14, Math.max(4, Math.min(r.x - host.rect.x, (host.rect.x + host.rect.w) - (r.x + r.w)))) : 0;
    let boundLeft = host ? Math.min(r.x, host.rect.x + Math.max(4, padInHost)) : Math.min(r.x, 44);
    let boundRight = host
      ? Math.max(r.x + r.w, host.rect.x + host.rect.w - Math.max(4, padInHost))
      : Math.max(r.x + r.w, canvasW - 48);

    const bandTop = r.y + 2;
    const bandBot = r.y + r.h - 2;
    const GUTTER_X = 24;

    for (const obs of rawObstacles) {
      if (obs.node === tb) continue;
      const or = obs.rect;
      if (or.y + or.h <= bandTop || or.y >= bandBot) continue;
      if (obs.isShape && isAncestorContainerOf(or, r)) continue;
      if (or.x >= r.x + r.w - 4) {
        boundRight = Math.min(boundRight, or.x - GUTTER_X);
      } else if (or.x + or.w <= r.x + 4) {
        boundLeft = Math.max(boundLeft, or.x + or.w + GUTTER_X);
      }
    }

    const isTopHeaderSlot = (tb.slot === 'title' || tb.slot === 'subtitle') && r.y < canvasH * 0.22 && !host;
    if (align === 'center') {
      const freeL = Math.max(0, r.x - boundLeft);
      const freeR = Math.max(0, boundRight - (r.x + r.w));
      const maxDelta = isTopHeaderSlot
        ? Math.max(0, Math.round((canvasW * 0.72 - r.w) / 2))
        : Math.round(r.w * 0.28 + 24);
      const delta = Math.min(freeL, freeR, maxDelta);
      if (delta >= 4) {
        r.x = round2(r.x - delta);
        r.w = round2(r.w + delta * 2);
      }
    } else if (align === 'right') {
      const freeL = Math.max(0, r.x - boundLeft);
      const maxExtra = isTopHeaderSlot ? Math.max(0, Math.round(canvasW * 0.66 - r.w)) : Math.round(r.w * 0.45 + 36);
      const extra = Math.min(freeL, maxExtra);
      if (extra >= 6) {
        r.x = round2(r.x - extra);
        r.w = round2(r.w + extra);
      }
    } else {
      // left / justify
      const freeR = Math.max(0, boundRight - (r.x + r.w));
      const maxExtra = isTopHeaderSlot
        ? Math.max(0, Math.round(canvasW * 0.66 - r.w))
        : Math.round(r.w * 0.45 + 36);
      const extra = Math.min(freeR, maxExtra);
      if (extra >= 6) {
        r.w = round2(r.w + extra);
      }
    }

    // Small vertical descender cushion (+4px) if unobstructed directly below
    let freeBelow = (host ? host.rect.y + host.rect.h - 2 : canvasH - 12) - (r.y + r.h);
    for (const obs of rawObstacles) {
      if (obs.node === tb) continue;
      const or = obs.rect;
      if (obs.isShape && isAncestorContainerOf(or, r)) continue;
      const overlapX = Math.min(r.x + r.w, or.x + or.w) - Math.max(r.x, or.x);
      if (overlapX <= 4) continue;
      if (or.y >= r.y + r.h - 2) {
        freeBelow = Math.min(freeBelow, or.y - (r.y + r.h) - 2);
      }
    }
    if (freeBelow >= 4) {
      r.h = round2(r.h + Math.min(6, freeBelow));
    }
  }

  if (Array.isArray(referenceSlots)) {
    const rectById = new Map(textboxes.filter((t) => t.id).map((t) => [t.id, t.rect]));
    const rectBySlot = new Map(textboxes.filter((t) => t.slot).map((t) => [t.slot, t.rect]));
    for (const rs of referenceSlots) {
      if (!rs || rs.kind === 'table' || rs.kind === 'image') continue;
      const hit = (rs.nodeId && rectById.get(rs.nodeId)) || (rs.slot && rectBySlot.get(rs.slot));
      if (hit) rs.rect = { ...hit };
    }
  }
  return nodes;
}

/**
 * ADR-077: Extract a reusable standard Content-Page Master profile (background + top header chrome & title slot)
 * from an anchor/mother deck's standard reading slide, and graft foreign donor content slides onto it so
 * multi-deck proposals align 100% on header bar, title position/typography, and base background.
 */
export function extractContentMasterProfile(anchorLayout, { canvasW = CANVAS_W, canvasH = CANVAS_H } = {}) {
  if (!anchorLayout || typeof anchorLayout !== 'object') return null;
  const nodes = Array.isArray(anchorLayout.nodes) ? anchorLayout.nodes : [];
  const titleNode = nodes.find((n) => n?.type === 'textbox' && n.slot === 'title' && n.rect && n.rect.y < canvasH * 0.20);
  if (!titleNode) return null;
  // Do not extract standard reading master from a dark/full-bleed photo slogan slide
  const hasFullBleedPhoto = nodes.some((n) => n?.type === 'image' && n.isBackdrop && n.replaceableBackdrop);
  const textCount = nodes.filter((n) => n?.type === 'textbox').length;
  if (hasFullBleedPhoto || textCount < 3) return null;

  const headerBottomY = round2(Math.min(canvasH * 0.22, titleNode.rect.y + titleNode.rect.h + 12));
  const headerDecorNodes = nodes
    .filter((n) => {
      if (!n || n.isBackdrop || n.type === 'textbox' || n.type === 'table' || n.type === 'chart' || n.type === 'repeat') return false;
      if (n.type === 'image' && n.role !== 'decor') return false;
      if (n.type === 'image') return false; // avoid copying Deck-A-specific raster logos across foreign slides
      if (n.type === 'connector' && n.from && n.to) {
        return Math.max(n.from.y, n.to.y) <= headerBottomY + 8 && Math.abs(n.from.y - n.to.y) <= 4;
      }
      if (!n.rect) return false;
      return n.rect.y < headerBottomY && (n.rect.y + n.rect.h) <= headerBottomY + 10 && (n.rect.w * n.rect.h) < canvasW * canvasH * 0.22;
    })
    .map((n, i) => ({ ...JSON.parse(JSON.stringify(n)), id: `master_hdr_${String(i + 1).padStart(2, '0')}` }));

  const tp = titleNode.paragraphs?.[0] || {};
  const tr = tp.runs?.[0] || {};
  return {
    background: anchorLayout.background || '#FFFFFF',
    headerBottomY,
    titleRect: { ...titleNode.rect },
    titleAlign: tp.align || 'left',
    titleRunStyle: {
      fontSize: tr.fontSize ?? tr.fontSizePt ?? 28,
      ...(tr.bold || (tr.fontWeight && tr.fontWeight >= 600) ? { fontWeight: 700, bold: true } : {}),
      color: tr.color || '#0F172A',
    },
    headerDecorNodes,
  };
}

export function applyContentMasterToForeignSlide(foreignLayout, masterProfile, { canvasW = CANVAS_W, canvasH = CANVAS_H } = {}) {
  if (!foreignLayout || !masterProfile || String(foreignLayout.pageType || 'content').toLowerCase() !== 'content') {
    return { applied: false, layout: foreignLayout };
  }
  const nodes = Array.isArray(foreignLayout.nodes) ? foreignLayout.nodes : [];
  const textboxes = nodes.filter((n) => n?.type === 'textbox');
  const hasFullBleedBackdrop = nodes.some((n) => n?.type === 'image' && n.isBackdrop);
  // Exempt special full-bleed Slogan / Lookbook atmosphere slides (<= 3 textboxes on full-bleed image)
  if (hasFullBleedBackdrop && textboxes.length <= 3) {
    return { applied: false, reason: 'mood_fullbleed_exempt', layout: foreignLayout };
  }
  const foreignTitle = nodes.find((n) => n?.type === 'textbox' && n.slot === 'title' && n.rect && n.rect.y < canvasH * 0.24);
  if (!foreignTitle) {
    return { applied: false, reason: 'no_top_title', layout: foreignLayout };
  }

  const foreignHeaderCutY = Math.min(canvasH * 0.22, Math.max(masterProfile.headerBottomY, foreignTitle.rect.y + foreignTitle.rect.h + 8));
  const bodyBoxes = nodes.filter(
    (n) => n && n !== foreignTitle && !n.isBackdrop && n.rect && (n.type === 'textbox' || n.type === 'table' || n.type === 'chart' || n.type === 'repeat' || (n.type === 'image' && n.role !== 'decor')),
  );

  // Strip foreign backdrop (when master uses clean vector/solid background) & foreign header bar chrome that doesn't enclose body slots
  const cleanedNodes = nodes.filter((n) => {
    if (!n) return false;
    if (n.isBackdrop && typeof masterProfile.background === 'string') return false;
    if (n === foreignTitle) return true;
    if (n.type === 'textbox' || n.type === 'table' || n.type === 'chart' || n.type === 'repeat') return true;
    if (n.type === 'image' && n.role !== 'decor') return true;
    if (n.type === 'connector' && n.from && n.to) {
      if (Math.max(n.from.y, n.to.y) <= foreignHeaderCutY + 6) return false;
      return true;
    }
    if (!n.rect) return true;
    const inHeaderBand = n.rect.y < foreignHeaderCutY && (n.rect.y + n.rect.h) <= foreignHeaderCutY + 8;
    if (!inHeaderBand) return true;
    const enclosesBody = bodyBoxes.some((b) => b.rect && b.rect.y >= n.rect.y && (b.rect.y + b.rect.h) <= (n.rect.y + n.rect.h + 6) && b.rect.x >= n.rect.x - 4 && (b.rect.x + b.rect.w) <= (n.rect.x + n.rect.w + 4));
    return enclosesBody;
  });

  // Snap foreign title to master title slot geometry & typography
  foreignTitle.rect = { ...masterProfile.titleRect };
  const origPara = foreignTitle.paragraphs?.[0] || { runs: [{}] };
  const origRun = origPara.runs?.[0] || {};
  foreignTitle.paragraphs = [
    {
      ...origPara,
      align: masterProfile.titleAlign,
      runs: [
        {
          ...origRun,
          text: '',
          fontSize: masterProfile.titleRunStyle.fontSize,
          ...(masterProfile.titleRunStyle.bold ? { bold: true, fontWeight: 700 } : {}),
          color: masterProfile.titleRunStyle.color,
        },
      ],
    },
  ];

  // If any non-subtitle body elements intrude above masterProfile.headerBottomY + 4, shift body down gently if room permits
  const nonTitleForeground = cleanedNodes.filter((n) => n !== foreignTitle && n.slot !== 'subtitle' && n.rect);
  const minBodyY = nonTitleForeground.reduce((m, n) => Math.min(m, n.rect.y), Infinity);
  const maxBodyBot = nonTitleForeground.reduce((m, n) => Math.max(m, n.rect.y + n.rect.h), 0);
  if (Number.isFinite(minBodyY) && minBodyY < masterProfile.headerBottomY + 4) {
    const neededShift = Math.round(masterProfile.headerBottomY + 6 - minBodyY);
    const maxSafeShift = Math.max(0, Math.floor(canvasH - 20 - maxBodyBot));
    const dy = Math.min(neededShift, maxSafeShift);
    if (dy >= 4) {
      for (const n of nonTitleForeground) {
        n.rect = { ...n.rect, y: round2(n.rect.y + dy) };
      }
    }
  }

  const clonedHdrDecor = (masterProfile.headerDecorNodes || []).map((d) => JSON.parse(JSON.stringify(d)));
  const updatedLayout = {
    ...foreignLayout,
    background: masterProfile.background,
    unifiedWithAnchorMaster: true,
    nodes: [...clonedHdrDecor, ...cleanedNodes],
  };
  return { applied: true, layout: updatedLayout };
}

/**
 * Evaluate the 5 Structural Invariants of a source-extracted slide skeleton (ADR-070 / ADR-071 / ADR-075 / ADR-076).
 * Blocks ghost invisibility (`fill/stroke:"none"`), ID-replacement rewrites, major container geometry hijacking,
 * required image slot tampering (`optional:true` / shrinkage / shift), and content-page backdrop deletion,
 * while strictly preserving legitimate exemptions (`isLowConfRaster`, `isGlyphCluster`, `repeat`, and shell clean-plate backdrop swaps).
 */
export function evaluateSkeletonIntegrity(layout, extractReport, { pageType = null, metaImageSlotsCount = 0 } = {}) {
  const isLowConfRaster = extractReport?.extractionMode === 'raster_ocr_geometry'
    && extractReport?.extractionConfidence
    && extractReport.extractionConfidence !== 'high';

  const origNodeCount = Number(extractReport?.nodeCount || 0);
  if (
    !extractReport
    || isLowConfRaster
    || !(extractReport.sourceFormat === 'pdf' || extractReport.sourceFormat === 'pptx' || Array.isArray(extractReport.rawNodeManifest))
    || origNodeCount < 4
  ) {
    return { ok: true, reasons: [], skipped: true };
  }

  const origImgCount = Number(extractReport.imageSlotCount || 0);
  const layoutNodes = Array.isArray(layout?.nodes) ? layout.nodes : [];
  const layoutImgNodeCount = layoutNodes.filter(
    (n) => n && n.type === 'image' && !n.isBackdrop && n.role !== 'decor' && (n.placeholder || n.slot || n.src),
  ).length;
  const layoutImageSlotsCount = Math.max(Number(metaImageSlotsCount || 0), layoutImgNodeCount);
  const layoutChartCount = layoutNodes.filter((n) => n && n.type === 'chart').length;
  const hasRepeatNode = layoutNodes.some((n) => n && n.type === 'repeat');
  const curById = new Map(layoutNodes.filter((n) => n?.id).map((n) => [n.id, n]));

  const effPageType = String(pageType || layout?.pageType || '').toLowerCase();
  const isShellCleanPlateReplaced = ['cover', 'section', 'ending'].includes(effPageType)
    && layoutNodes.some((n) => n && n.type === 'image' && n.isBackdrop === true && typeof n.src === 'string' && n.src.trim() && !/\/refs\//i.test(n.src.replace(/\\/g, '/')))
    && layoutNodes.some((n) => n && n.type === 'textbox' && n.slot);

  const reasons = [];

  // Legacy baseline checks (ADR-070 / ADR-071)
  if (origImgCount >= 1 && layoutImageSlotsCount === 0 && layoutChartCount === 0) {
    reasons.push(`deleted all ${origImgCount} extracted image slots`);
  }
  if (
    origImgCount >= 1
    && layoutImageSlotsCount < origImgCount
    && layoutChartCount === 0
    && layoutNodes.length >= origNodeCount * 1.6
    && (layoutNodes.length - origNodeCount) >= 12
  ) {
    reasons.push(`replaced image slots with fake widgets (${origNodeCount}->${layoutNodes.length} nodes)`);
  }

  const manifest = Array.isArray(extractReport.rawNodeManifest) ? extractReport.rawNodeManifest : [];
  if (manifest.length > 0) {
    const nonGlyphOrig = manifest.filter((m) => m && m.isGlyphCluster !== true);
    const glyphClusterCount = manifest.length - nonGlyphOrig.length;
    const effectiveOrigNodeCount = Math.max(0, origNodeCount - glyphClusterCount);
    const allOrigIdSet = new Set(manifest.map((m) => m?.id).filter(Boolean));

    if (!isShellCleanPlateReplaced) {
      if (effectiveOrigNodeCount >= 6 && layoutNodes.length < effectiveOrigNodeCount * 0.65 && (effectiveOrigNodeCount - layoutNodes.length) >= 6) {
        reasons.push(`deleted extracted nodes (${origNodeCount}->${layoutNodes.length})`);
      }
    }
    if (origImgCount === 0 && !hasRepeatNode && layoutNodes.length >= origNodeCount * 2.0 && (layoutNodes.length - origNodeCount) >= 10) {
      reasons.push(`bloated non-repeat skeleton (${origNodeCount}->${layoutNodes.length} nodes)`);
    }

    if (!isShellCleanPlateReplaced) {
      const NON_RECT_PRESETS = new Set(['trapezoid', 'homePlate', 'chevron', 'ellipse', 'roundRect']);
      const origSpecial = nonGlyphOrig.filter((m) => (m.preset && NON_RECT_PRESETS.has(m.preset)) || m.hasSvgPath);
      if (origSpecial.length >= 2) {
        let downgradedPresetCount = 0;
        for (const orig of origSpecial) {
          const cur = curById.get(orig.id);
          if (!cur) {
            downgradedPresetCount++;
          } else if (orig.preset && cur.type === 'shape' && (!cur.preset || cur.preset === 'rect')) {
            downgradedPresetCount++;
          } else if (orig.hasSvgPath && cur.type === 'shape' && !cur.svgPath && (!cur.preset || cur.preset === 'rect')) {
            downgradedPresetCount++;
          }
        }
        if (downgradedPresetCount >= Math.max(2, Math.ceil(origSpecial.length * 0.5))) {
          reasons.push(`downgraded/deleted ${downgradedPresetCount} geometric presets/svgPaths`);
        }
      }

      // Invariant 1 (ADR-076): Node Identity Survival & Forged Provenance Rewrite Gate
      const origIdentifiable = nonGlyphOrig.filter((m) => Boolean(m.id));
      if (!hasRepeatNode && origIdentifiable.length >= 6) {
        let survivedCount = 0;
        for (const m of origIdentifiable) {
          if (curById.has(m.id)) survivedCount++;
        }
        const survivedRatio = survivedCount / origIdentifiable.length;
        let newNodeCount = 0;
        for (const n of layoutNodes) {
          if (n?.id && !allOrigIdSet.has(n.id)) newNodeCount++;
        }
        const newNodeRatio = newNodeCount / Math.max(1, layoutNodes.length);
        if (survivedRatio < 0.65) {
          reasons.push(`NODE_IDENTITY_REPLACED: only ${survivedCount}/${origIdentifiable.length} (${Math.round(survivedRatio * 100)}%) extracted node IDs survived`);
        } else if (newNodeCount >= 6 && newNodeRatio > 0.45) {
          reasons.push(`NODE_IDENTITY_REPLACED: injected ${newNodeCount}/${layoutNodes.length} (${Math.round(newNodeRatio * 100)}%) unextracted nodes into locked skeleton`);
        }
      }

      // Invariant 2 (ADR-076): Ghost Invisibility Gate (keeping IDs/svgPaths while zeroing fill & stroke)
      const paintedOrig = nonGlyphOrig.filter(
        (m) => m.hasVisualPaint === true && m.type !== 'textbox' && m.type !== 'image' && Boolean(m.id),
      );
      if (paintedOrig.length >= 2) {
        let ghostCount = 0;
        for (const m of paintedOrig) {
          const cur = curById.get(m.id);
          if (cur && !nodeHasVisualPaint(cur)) ghostCount++;
        }
        if (ghostCount >= 4 || (ghostCount >= 2 && ghostCount / paintedOrig.length >= 0.30)) {
          reasons.push(`GHOST_INVISIBLE_NODES: ${ghostCount}/${paintedOrig.length} extracted visual shapes were stripped to fill/stroke="none"`);
        }
      }

      // Invariant 3 (ADR-076): Major Container Geometry Hijack Gate (moving/resizing cards into a different layout)
      if (!hasRepeatNode) {
        const majorOrig = nonGlyphOrig.filter(
          (m) => m.rect && m.type !== 'textbox' && !m.isBackdrop && (m.rect.w * m.rect.h) >= CANVAS_AREA * 0.03,
        );
        let survivedMajor = 0;
        let hijackedCount = 0;
        for (const m of majorOrig) {
          const cur = curById.get(m.id);
          if (!cur || !cur.rect) continue;
          survivedMajor++;
          if (rectIoU(m.rect, cur.rect) < 0.35) hijackedCount++;
        }
        if (survivedMajor >= 2 && hijackedCount >= 2 && hijackedCount / survivedMajor >= 0.40) {
          reasons.push(`CONTAINER_GEOMETRY_HIJACKED: ${hijackedCount}/${survivedMajor} major extracted containers moved/resized (IoU < 0.35)`);
        }
      }

      // Invariant 4 (ADR-076): Required Image Slot Integrity (no deletion, optional:true smuggling, shrinkage, or shift)
      if (layoutChartCount === 0 && !hasRepeatNode) {
        const reqImgOrig = nonGlyphOrig.filter((m) => m.isRequiredImage === true && Boolean(m.id));
        const curRequiredImages = layoutNodes.filter(
          (n) => n && n.type === 'image' && !n.isBackdrop && n.role !== 'decor' && n.optional !== true && (n.placeholder || n.slot || n.src),
        );
        const imgViolations = [];
        for (const m of reqImgOrig) {
          const cur = curById.get(m.id);
          if (!cur) {
            const preservedAtSameSpot = Boolean(
              m.rect && curRequiredImages.some((n) => n.rect && rectIoU(m.rect, n.rect) >= 0.45),
            );
            if (!preservedAtSameSpot) {
              imgViolations.push(`${m.id} deleted`);
            }
            continue;
          }
          if (cur.optional === true) {
            imgViolations.push(`${m.id} flipped to optional:true`);
            continue;
          }
          if (m.rect && cur.rect) {
            const origArea = m.rect.w * m.rect.h;
            const curArea = Number(cur.rect.w || 0) * Number(cur.rect.h || 0);
            if (origArea > 0 && curArea / origArea < 0.40) {
              imgViolations.push(`${m.id} shrunk to ${Math.round((curArea / origArea) * 100)}% area`);
              continue;
            }
            if (Math.min(m.rect.w, m.rect.h) >= 48 && Math.min(Number(cur.rect.w || 0), Number(cur.rect.h || 0)) < 40) {
              imgViolations.push(`${m.id} collapsed below 40px`);
              continue;
            }
            const dx = (Number(cur.rect.x || 0) + Number(cur.rect.w || 0) / 2) - (m.rect.x + m.rect.w / 2);
            const dy = (Number(cur.rect.y || 0) + Number(cur.rect.h || 0) / 2) - (m.rect.y + m.rect.h / 2);
            if (Math.hypot(dx / CANVAS_W, dy / CANVAS_H) > 0.22) {
              imgViolations.push(`${m.id} shifted >22% of canvas`);
            }
          }
        }
        if (imgViolations.length > 0) {
          reasons.push(`REQUIRED_IMAGE_SLOT_TAMPERED: ${imgViolations.slice(0, 4).join(', ')}`);
        }
      }

      // Invariant 5 (ADR-076): Content-Page Backdrop Protection (shell clean-plate swap is strictly cover/section/ending)
      if (effPageType === 'content') {
        const origHadBackdrop = manifest.some((m) => m?.isBackdrop === true);
        const curHasBackdrop = layoutNodes.some((n) => n && n.type === 'image' && n.isBackdrop === true);
        if (origHadBackdrop && !curHasBackdrop) {
          reasons.push('CONTENT_BACKDROP_DELETED: removed extracted isBackdrop image from content slide');
        }
      }
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
    origNodeCount,
    layoutNodeCount: layoutNodes.length,
    origImageSlotCount: origImgCount,
    layoutImageSlotsCount,
    layoutChartCount,
  };
}

/**
 * Inspect compiled deck slides to quantify rendered blue dashed wireframe placeholder boxes (ADR-076).
 * Enforces deck-wide & per-slide unapproved placeholder caps on full decks (>=6 slides) so mass
 * wireframe drafts are attributed to `[M2]` for template re-selection rather than passed or hand-drawn.
 */
export function computeDeckPlaceholderSummary(slidesMeta, { pagesDoc = null, canvasW = CANVAS_W, canvasH = CANVAS_H } = {}) {
  const approvalByPage = new Map();
  if (Array.isArray(pagesDoc?.pages)) {
    for (const p of pagesDoc.pages) {
      const pid = p?.pageId || (p?.slideIndex !== undefined ? `p${String(p.slideIndex).padStart(2, '0')}` : null);
      if (!pid || p.allowPlaceholders === undefined || p.allowPlaceholders === false) continue;
      approvalByPage.set(String(pid), p.allowPlaceholders === true ? Infinity : Math.max(0, Number(p.allowPlaceholders) || 0));
    }
  }

  const areaDenom = Math.max(1, Number(canvasW || CANVAS_W) * Number(canvasH || CANVAS_H));
  let totalRenderedPlaceholders = 0;
  let unapprovedPlaceholderCount = 0;
  let slidesWithPlaceholders = 0;
  let maxSlidePlaceholderAreaRatio = 0;
  const worstPlaceholderSlides = [];
  let slideAreaBlockerTriggered = false;

  for (const item of slidesMeta || []) {
    const pid = String(item?.pageId || '');
    const nodes = Array.isArray(item?.layoutObj?.nodes) ? item.layoutObj.nodes : [];
    const dataObj = item?.dataObj || {};
    const slotBag = { ...(dataObj.slotBindings || {}), ...(dataObj.slots || {}) };

    let count = 0;
    let phArea = 0;
    for (const n of nodes) {
      if (!n || n.type !== 'image' || n.isBackdrop) continue;
      const key = n.slot || n.bind || n.id;
      const val = key && Object.prototype.hasOwnProperty.call(slotBag, key)
        ? slotBag[key]
        : (key && Object.prototype.hasOwnProperty.call(dataObj, key) ? dataObj[key] : undefined);
      const isExplicitPlaceholder = Boolean(val && typeof val === 'object' && val.placeholder === true);
      const isMissingRequiredPlaceholder = val === undefined && n.placeholder === true && !n.src && n.optional !== true;
      if (isExplicitPlaceholder || isMissingRequiredPlaceholder) {
        count++;
        if (n.rect) {
          phArea += Math.max(0, Number(n.rect.w || 0)) * Math.max(0, Number(n.rect.h || 0));
        }
      }
    }

    if (count > 0) {
      slidesWithPlaceholders++;
      totalRenderedPlaceholders += count;
      const approvedAllowance = approvalByPage.get(pid) ?? 0;
      const unapproved = approvedAllowance === Infinity ? 0 : Math.max(0, count - approvedAllowance);
      unapprovedPlaceholderCount += unapproved;
      const areaRatio = Math.min(1, round2(phArea / areaDenom));
      if (areaRatio > maxSlidePlaceholderAreaRatio) maxSlidePlaceholderAreaRatio = areaRatio;
      if (unapproved > 0 && ((unapproved >= 3 && areaRatio > 0.35) || areaRatio > 0.45)) {
        slideAreaBlockerTriggered = true;
      }
      worstPlaceholderSlides.push({
        pageId: pid,
        count,
        unapprovedCount: unapproved,
        areaRatio,
        ...(approvedAllowance > 0 ? { approvedAllowance: approvedAllowance === Infinity ? 'all' : approvedAllowance } : {}),
      });
    }
  }

  worstPlaceholderSlides.sort((a, b) => b.unapprovedCount - a.unapprovedCount || b.areaRatio - a.areaRatio || b.count - a.count);
  const isFullDeck = (slidesMeta || []).length >= 6;
  const imageSlotPolicy = String(pagesDoc?.imageSlotPolicy || '').trim().toLowerCase();
  // ADR-080: Full proposals (>= 6 pages) are 100% driven by mature proposal content & presentation logic
  // (using cohesive VI Image Guidance Cards where product/scene photos are yet to be shot) — NEVER block full decks
  // with `EXCESSIVE_PLACEHOLDER_BLOAT`! Only enforce strict placeholder blocking when `imageSlotPolicy: "strict"` is explicitly set.
  const strictPolicyActive = imageSlotPolicy === 'strict';
  const excessiveBlocker = strictPolicyActive && (
    (isFullDeck && (unapprovedPlaceholderCount > 8 || slideAreaBlockerTriggered))
    || (!isFullDeck && unapprovedPlaceholderCount > 0)
  );

  return {
    totalRenderedPlaceholders,
    unapprovedPlaceholderCount,
    slidesWithPlaceholders,
    maxSlidePlaceholderAreaRatio,
    imageSlotPolicy: imageSlotPolicy || (isFullDeck ? 'guided' : 'unspecified'),
    excessiveBlocker,
    worstPlaceholderSlides: worstPlaceholderSlides.slice(0, 10),
  };
}

/**
 * Single-source mechanical audit blocker evaluator consumed by `prepare-audit`, `qa-audit`,
 * and `pack --strict-final` (ADR-071 / ADR-076 / ADR-082).
 */
export function evaluateMechanicalAuditBlockers(mfa) {
  const blockers = [];
  if (!mfa || typeof mfa !== 'object') return blockers;

  if (Array.isArray(mfa.extractedMutatedSlides) && mfa.extractedMutatedSlides.length > 0) {
    const sample = mfa.extractedMutatedSlides
      .slice(0, 6)
      .map((s) => (s.reasons?.length ? `${s.pageId}(${s.reasons[0]})` : s.pageId))
      .join(', ');
    blockers.push(`MECHANICAL_AUDIT_BLOCKER: [M3] ${mfa.extractedMutatedSlides.length} extracted slide(s) violated 1:1 skeleton integrity (${sample})`);
  }
  const blockingCastrated = (Array.isArray(mfa.imageSlotCastratedSlides) ? mfa.imageSlotCastratedSlides : [])
    .filter((s) => s && s.blocking === true);
  if (blockingCastrated.length > 0) {
    const sample = blockingCastrated
      .slice(0, 6)
      .map((s) => `${s.pageId}(ref:${s.refImageSlots}->out:${s.renderedImageSlots})`)
      .join(', ');
    blockers.push(`MECHANICAL_AUDIT_BLOCKER: [M3] IMAGE_SLOTS_CASTRATED — ${blockingCastrated.length} replica slide(s) stripped reference foreground image slots (${sample}). Preserve reference image slots 1:1 instead of deleting them or pruning via optional:true.`);
  }
  const blockingChromaFlood = (Array.isArray(mfa.chromaFloodSlides) ? mfa.chromaFloodSlides : [])
    .filter((s) => s && s.blocking === true);
  if (blockingChromaFlood.length > 0) {
    const sample = blockingChromaFlood
      .slice(0, 6)
      .map((s) => `${s.pageId}(ref:${s.refStrongChromaRatio}->out:${s.outStrongChromaRatio})`)
      .join(', ');
    blockers.push(`MECHANICAL_AUDIT_BLOCKER: [M3] NEUTRAL_GRAY_DYED_TO_THEME — ${blockingChromaFlood.length} slide(s) dyed neutral black/white/gray areas into full-screen saturated theme blocks (${sample}). Preserve neutral black/white/gray hierarchy and only recolor chromatic accents.`);
  }
  if (Array.isArray(mfa.governanceEchoSlides) && mfa.governanceEchoSlides.length > 0) {
    blockers.push(`MECHANICAL_AUDIT_BLOCKER: [M4] ${mfa.governanceEchoSlides.length} slide(s) leaked internal governance echoes (${mfa.governanceEchoSlides.slice(0, 5).map((s) => `${s.pageId}:"${s.hit}"`).join(', ')})`);
  }
  if (mfa.unrequestedFooterText === true) {
    blockers.push('MECHANICAL_AUDIT_BLOCKER: [M2] non-empty chrome.footer.text configured without clientRequested: true');
  }
  const ph = mfa.placeholderSummary;
  if (ph && ph.excessiveBlocker === true) {
    const worst = (ph.worstPlaceholderSlides || [])
      .filter((s) => s.unapprovedCount > 0)
      .slice(0, 5)
      .map((s) => `${s.pageId}(${s.unapprovedCount}槽/${Math.round(s.areaRatio * 100)}%)`)
      .join(', ');
    blockers.push(`MECHANICAL_AUDIT_BLOCKER: [M2] EXCESSIVE_PLACEHOLDER_BLOAT — ${ph.unapprovedPlaceholderCount} unapproved rendered wireframe placeholder(s) across ${ph.slidesWithPlaceholders} slide(s) (max area ${Math.round((ph.maxSlidePlaceholderAreaRatio || 0) * 100)}%: ${worst}). Re-select 0–1 image templates in M2 or supply real assets instead of stripping slots in M3.`);
  }

  return blockers;
}

/**
 * ADR-082: Count foreground (non-backdrop) image slots declared in `layout.json` (including repeat itemTemplates).
 */
export function countLayoutForegroundImageSlots(layoutObj) {
  const nodes = Array.isArray(layoutObj?.nodes) ? layoutObj.nodes : [];
  let total = 0;
  let required = 0;
  for (const n of nodes) {
    if (!n) continue;
    if (n.type === 'image' && !n.isBackdrop && n.role !== 'decor') {
      total++;
      if (n.optional !== true) required++;
      continue;
    }
    if (n.type === 'repeat' && Array.isArray(n.itemTemplate)) {
      const mult = Math.max(2, Number(n.maxItems || n.minItems || 3));
      for (const child of n.itemTemplate) {
        if (child && child.type === 'image' && !child.isBackdrop && child.role !== 'decor') {
          total += mult;
          if (child.optional !== true) required += mult;
        }
      }
    }
  }
  return { total, required };
}

/**
 * ADR-082: Count foreground images that actually render after Stage 3B `data.json` projection
 * (real bound image paths + rendered VI placeholder cards; `optional: true` slots set to `null` do NOT count!).
 */
export function countRenderedForegroundImages(layoutObj, dataObj = null) {
  const nodes = Array.isArray(layoutObj?.nodes) ? layoutObj.nodes : [];
  const slotBag = { ...(dataObj?.slotBindings || {}), ...(dataObj?.slots || {}) };
  let rendered = 0;
  for (const n of nodes) {
    if (!n) continue;
    if (n.type === 'image' && !n.isBackdrop && n.role !== 'decor') {
      if (n.src && !n.slot && !n.bind) {
        rendered++;
        continue;
      }
      const key = n.slot || n.bind || n.id;
      const val = key && Object.prototype.hasOwnProperty.call(slotBag, key)
        ? slotBag[key]
        : (key && dataObj && Object.prototype.hasOwnProperty.call(dataObj, key) ? dataObj[key] : undefined);
      if (val === null && n.optional === true) continue;
      if (typeof val === 'string' && val.trim()) rendered++;
      else if (val && typeof val === 'object' && (val.src || val.placeholder === true)) rendered++;
      else if (val === undefined && (n.placeholder === true || n.optional !== true)) rendered++;
      continue;
    }
    if (n.type === 'repeat' && Array.isArray(n.itemTemplate)) {
      const hasImgChild = n.itemTemplate.filter((c) => c && c.type === 'image' && !c.isBackdrop && c.role !== 'decor');
      if (hasImgChild.length > 0) {
        const repKey = n.slot || n.bind || n.id;
        const arr = repKey && Array.isArray(slotBag[repKey]) ? slotBag[repKey] : null;
        const mult = arr ? arr.length : Math.max(2, Number(n.minItems || 2));
        rendered += hasImgChild.length * mult;
      }
    }
  }
  return rendered;
}

const LIVE_CAPTURE_HINT_RE = /(?:小红书|搜索|首屏|下拉词|联想词|笔记|爆文|种草帖|横测|打卡帖|评论区|蒲公英|达人|买手|\bKOL\b|\bKOC\b|\bKOS\b|头像|主页|官号|黑猫|投诉|舆情|抖音|微博|旗舰店|商品卡|截图|search|profile|note|shot|avatar)/i;
const LOCAL_ASSET_HINT_RE = /(?:灰豚|新红|蝉妈妈|生意参谋|数据图|趋势图|报表|后台|白底图|产品主图|瓶身|西林瓶|包装|过往案例|公司案例|实案|资质|备案|检测报告|\bLogo\b)/i;

/**
 * ADR-082: Build an actionable 3-channel Missing-Asset Fulfillment Plan across all unfilled placeholder image slots:
 *   1) `local_client_or_case`: Client product cutouts, analytics/Huitun charts, company case slides
 *   2) `live_platform_capture`: Mobile-viewport (`390x844`) social search/profile captures, sliced note cards, KOL/Buyer avatars
 *   3) `ai_brand_visual`: High-key brand-toned product lifestyle / scene / campaign KV photography (`image-generator`)
 */
export function buildMissingAssetsFulfillmentPlan(slidesMeta = [], { pagesDoc = null } = {}) {
  const pageByPid = new Map();
  for (const p of pagesDoc?.pages || []) {
    if (p?.pageId) pageByPid.set(String(p.pageId), p);
  }
  const items = [];
  const counts = { local_client_or_case: 0, live_platform_capture: 0, ai_brand_visual: 0 };

  for (const item of slidesMeta || []) {
    const pid = String(item?.pageId || '');
    const pageMeta = pageByPid.get(pid) || {};
    const nodes = Array.isArray(item?.layoutObj?.nodes) ? item.layoutObj.nodes : [];
    const dataObj = item?.dataObj || {};
    const slotBag = { ...(dataObj.slotBindings || {}), ...(dataObj.slots || {}) };

    for (const n of nodes) {
      if (!n || n.type !== 'image' || n.isBackdrop || n.role === 'decor') continue;
      const key = n.slot || n.bind || n.id;
      const val = key && Object.prototype.hasOwnProperty.call(slotBag, key)
        ? slotBag[key]
        : (key && Object.prototype.hasOwnProperty.call(dataObj, key) ? dataObj[key] : undefined);
      const isFilled = (typeof val === 'string' && val.trim().length > 0)
        || (val && typeof val === 'object' && typeof val.src === 'string' && val.src.trim().length > 0)
        || (val === undefined && typeof n.src === 'string' && n.src.trim().length > 0 && n.placeholder !== true);
      if (isFilled || (val === null && n.optional === true)) continue;

      const label = (val && typeof val === 'object' && val.placeholderLabel)
        || n.slotMeta?.mediaHint
        || n.slotMeta?.placeholderLabel
        || n.placeholderLabel
        || n.slotMeta?.origText
        || '';
      const w = Math.round(Number(n.rect?.w || 240));
      const h = Math.round(Number(n.rect?.h || 180));
      const aspect = w >= h * 1.2 ? 'landscape' : (h >= w * 1.2 ? 'portrait' : 'square');
      const cleanLabel = String(label || '').trim();
      const probe = cleanLabel || `${key || ''} ${pageMeta.title || ''} ${pageMeta.subsection || ''}`;

      let channel = 'ai_brand_visual';
      let captureMode = 'image_generator_brand_tone';
      if (LOCAL_ASSET_HINT_RE.test(probe)) {
        channel = 'local_client_or_case';
        captureMode = 'client_asset_or_case_deck_extract';
      } else if (LIVE_CAPTURE_HINT_RE.test(probe)) {
        channel = 'live_platform_capture';
        if (/头像|avatar/i.test(probe) || (aspect === 'square' && w <= 140)) captureMode = 'pgy_or_social_avatar';
        else if (/笔记|爆文|测评|打卡|封面卡|note|card/i.test(probe) && aspect === 'portrait' && w <= 260) captureMode = 'xhs_single_note_card_slice';
        else captureMode = 'mobile_390x844_search_or_profile_shot';
      }
      counts[channel]++;
      items.push({
        pageId: pid,
        slot: key,
        channel,
        captureMode,
        aspect,
        rect: { w, h },
        hint: String(label || `${pageMeta.title || pid} (${key})`).slice(0, 140),
      });
    }
  }

  return {
    totalMissingSlots: items.length,
    channelCounts: counts,
    items,
  };
}
