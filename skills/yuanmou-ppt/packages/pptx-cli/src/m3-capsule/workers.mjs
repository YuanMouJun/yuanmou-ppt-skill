/**
 * M3 Capsule Worker Scheduler & Self-Contained `< 4 KB` `brief.json` Generator (v1.0.0).
 * Strictly isolated: zero imports from m0-intake, m1-strategy, m2-provider, or node:sqlite.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assignSharedLayoutGroups, computeDeckSlotBudgets, isAppendixPage, resolveDeckToSceneGraph, sha256Hex } from '../../../pptx-core/index.mjs';
import { loadSystemFontRegistry } from '../font/system-fonts.mjs';
import { resolveDeckConfigPath } from '../shared/config-loader.mjs';
import { resolveAssetsSummaryPath } from '../shared/assets-summary.mjs';
import { loadIrFromLocalCache } from '../shared/ir-cache.mjs';
import { isSourceExtractedProvenance } from '../shared/governance-rules.mjs';
import { extractLayoutSlotMetadata } from './build-and-pack.mjs';

function truncateText(val, maxLen) {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  if (!s) return null;
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function collectPageAuthorizedGaps({ page, planAuthorizedGaps = [], deckAuthorizedGaps = [] }) {
  const combined = [
    ...(Array.isArray(planAuthorizedGaps) ? planAuthorizedGaps : []),
    ...(Array.isArray(deckAuthorizedGaps) ? deckAuthorizedGaps : []),
    ...(Array.isArray(page?.authorizedGaps) ? page.authorizedGaps : []),
  ];
  if (combined.length === 0) return [];
  const pid = String(page?.pageId || '');
  const sIdx = page?.slideIndex;
  const out = [];
  const seen = new Set();
  for (const g of combined) {
    if (!g) continue;
    if (typeof g === 'string') {
      if (!seen.has(g)) { seen.add(g); out.push(g); }
      continue;
    }
    if (typeof g === 'object') {
      const matchesPage = (!g.pageId && g.slideIndex == null)
        || (g.pageId && String(g.pageId) === pid)
        || (g.slideIndex != null && Number(g.slideIndex) === Number(sIdx));
      if (matchesPage) {
        const key = JSON.stringify(g);
        if (!seen.has(key)) { seen.add(key); out.push(g); }
      }
    }
  }
  return out.slice(0, 8);
}

export function buildSkeletonOnlyBrief({
  page,
  bp,
  globalSpec,
  leadId,
  layoutPath,
  lockPath,
  layoutPreseeded,
  hasPrecompiledIr,
}) {
  // ADR-017 + ADR-039: Stage 3A Skeleton Brief strictly EXCLUDES M1 copy, M1 pre-selection
  // archetype/usesTable/parallelItemHint guesses, and global surfaceGrammar flat-card noise
  // so M3 replicates the selected reference template 1:1 from its real visual geometry / source .pptx.
  let cleanGlobalSpec = null;
  if (globalSpec && typeof globalSpec === 'object') {
    const { surfaceGrammar: _droppedSg, ...restSpec } = globalSpec;
    cleanGlobalSpec = restSpec;
  }
  const resolvedTemplateId = bp?.selectedTemplateId ?? page.selectedTemplateId ?? null;
  const resolvedRefPngPath = bp?.refPngPath ?? bp?.previewPath ?? page.refPngPath ?? null;
  const hasReferenceTemplate = Boolean(resolvedTemplateId || resolvedRefPngPath);
  // ADR-081 Source 2: NEVER leak M1's blind `expectedGroups` / `usesTable` / `borderlessFirstDefault` into Stage 3A
  // when a real reference template (`CP_*.png`) exists! Only scratch zero-template slides receive `structuralHint`.
  let structuralHint = null;
  if (!hasReferenceTemplate) {
    const topo = page.topology && typeof page.topology === 'object' ? page.topology : null;
    const rawNodes = Array.isArray(page.onSlideNodes) ? page.onSlideNodes : [];
    const expectedGroups = Number(topo?.nodeCount) || (rawNodes.length >= 2 && rawNodes.length <= 8 ? rawNodes.length : null);
    const hasTwoLayerNodes = rawNodes.some((x) => typeof x === 'string' && /[：:]/.test(x));
    structuralHint = (expectedGroups || topo?.usesTable)
      ? {
          ...(expectedGroups ? { expectedGroups } : {}),
          ...(hasTwoLayerNodes ? { itemSubLayers: ['heading', 'body'] } : {}),
          usesTable: Boolean(topo?.usesTable),
        }
      : null;
  }

  const brief = {
    schemaVersion: '2.3',
    stage: '3A_SKELETON_ONLY',
    pageId: page.pageId,
    slideIndex: page.slideIndex,
    pageType: page.pageType || bp?.pageType || 'content',
    selectedTemplateId: resolvedTemplateId,
    sourceFormat: bp?.sourceFormat ?? page.sourceFormat ?? null,
    refPngPath: resolvedRefPngPath,
    raw_layout: truncateText(bp?.raw_layout ?? null, 180),
    raw_visual: truncateText(bp?.raw_visual ?? null, 140),
    ...(bp?.local_graphics ? { local_graphics: truncateText(bp.local_graphics, 120) } : {}),
    ...(bp?.diagram_labels ? { diagram_labels: truncateText(bp.diagram_labels, 120) } : {}),
    ...(bp?.photoDependency ? { photoDependency: bp.photoDependency } : {}),
    ...(bp?.sourceTitle ? { origSlideTitle: truncateText(bp.sourceTitle, 64) } : {}),
    slot_v2: bp?.slot_v2 ?? null,
    ...(typeof bp?.refImageSlots === 'number' ? { refImageSlots: bp.refImageSlots } : (typeof bp?.imageSlots === 'number' ? { refImageSlots: bp.imageSlots } : {})),
    tone_chrome: bp?.tone_chrome ?? null,
    ...(structuralHint ? { structuralHint } : {}),
    templateFidelityNote: 'refs/<pageId>.png (CP_*.png) is the SINGLE 1:1 visual truth: (1) Single-shape rich-text ownership — colored/bordered cards, spheres, and pills MUST carry their own slot + slotMeta.origText + paragraphs on the SAME `shape` node (NEVER float a separate transparent `textbox` over a background shape!); (2) Neutral Black/White/Gray Preservation — NEVER dye neutral black/charcoal text, gray spheres/pyramids/tables/dividers, or white/light-gray cards into saturated theme colors (`NEUTRAL_GRAY_DYED_TO_THEME` hard gate); ONLY recolor chromatic (non-B/W/Gray) accent elements to the brand theme! (3) 1:1 Foreground Image-Slot & Vector Micro-Craft Conservation — preserve every foreground screenshot/note-card/product `image` slot 1:1 (`placeholder: true` + `slotMeta.mediaHint`, NEVER strip photo slots or hide 1 optional decoy) and draw header badges (`↗`), dotted arcs, Bezier connectors, and funnel arrows via native `svgPath`/`connector` (NEVER Unicode `◀ ▶` glyphs); (4) L2 standard pages verify `compare_skeleton_<pageId>.png` in 1 pass; use `inspect-ref --crops` + `lock-layout --xray` ONLY on L3 complex shapes or rework.',
    sharedLayoutGroup: page.sharedLayoutGroup || null,
    isSharedLayoutOwner: leadId === page.pageId,
    layoutPath,
    lockPath,
    hasPrecompiledIr: Boolean(hasPrecompiledIr),
    layoutPreseeded: Boolean(layoutPreseeded),
    globalSpec: cleanGlobalSpec,
  };
  return JSON.stringify(brief, null, 2);
}

function rankUsableAssetsForPage(assets, page, limit = 24) {
  const isHeroPage = ['cover', 'section', 'ending'].includes(String(page?.pageType || '').trim().toLowerCase());
  const usable = (assets || []).filter((a) => (
    a
    && a.usable !== false
    && (!isHeroPage || a.assetRole !== 'reference_demo')
    && (isHeroPage || a.assetRole !== 'page_backdrop')
  ));
  if (usable.length === 0) return [];
  const desiredOri = String(page?.imageOrientation || '').toLowerCase();
  const pageContext = `${page?.title || ''} ${page?.coreMessage || ''} ${page?.section || ''}`.toLowerCase();
  const tokens = [...new Set(
    pageContext
      .split(/[\s,，。、：:；;·•/|｜\-—()（）「」『』《》【】\[\]]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2),
  )];
  const slideOffset = Math.max(0, Number(page?.slideIndex) || 1);

  const scored = usable.map((a, idx) => {
    const cat = String(a.category || a.orientation || '').toLowerCase();
    let score = 0;
    if (!desiredOri || cat === desiredOri) score += 6;
    else if (cat === 'square' || cat === 'logo_cutout') score += 3;
    const metaText = `${a.filename || ''} ${a.sceneCategory || ''} ${a.sceneNote || ''} ${a.sourceSlideTitle || ''} ${a.docHeading || ''} ${a.contextCaption || ''}`.toLowerCase();
    for (const tok of tokens) {
      if (metaText.includes(tok)) score += 5;
    }
    if (a.low_res_warn) score -= 2;
    // Staggered rotation across slides breaks tie monotony so consecutive pages don't all grab image #1
    const rotRank = (idx + (slideOffset - 1) * 3) % usable.length;
    return { a, score, rotRank };
  });

  scored.sort((x, y) => (y.score - x.score) || (x.rotRank - y.rotRank));
  return scored.slice(0, limit).map((x) => x.a);
}

export function buildContentOnlyBrief({
  page,
  bp,
  assets,
  lockPath,
  dataPath,
  metricsLedger = null,
  creativeGuardrails = [],
  planAuthorizedGaps = [],
  deckAuthorizedGaps = [],
  assetsSummaryPath = null,
}) {
  // ADR-016/017/033: Stage 3B Copy Brief for M4 Copy Director — up to 24 ranked usable assets (with staggered rotation)
  const cleanAssets = rankUsableAssetsForPage(assets, page, 24)
    .map((a) => ({
      id: a.id,
      filename: a.filename,
      path: a.path,
      category: a.category || a.orientation || 'square',
      width: a.width,
      height: a.height,
      ...(a.assetRole ? { assetRole: a.assetRole } : {}),
      ...(a.sceneCategory ? { sceneCategory: a.sceneCategory } : {}),
      ...(a.sceneNote ? { sceneNote: a.sceneNote } : {}),
      ...(a.sourceSlideTitle ? { sourceSlideTitle: a.sourceSlideTitle } : {}),
      ...(a.docHeading ? { docHeading: a.docHeading } : {}),
      ...(a.contextCaption ? { contextCaption: a.contextCaption } : {}),
      ...(a.sourceSlideIndex ? { sourceSlideIndex: a.sourceSlideIndex } : {}),
    }));
  const effectiveAuthorizedGaps = collectPageAuthorizedGaps({ page, planAuthorizedGaps, deckAuthorizedGaps });
  const brief = {
    schemaVersion: '2.3',
    stage: '3B_COPY_AND_DATA_ONLY',
    pageId: page.pageId,
    slideIndex: page.slideIndex,
    section: page.section || bp?.section || null,
    pageType: page.pageType || bp?.pageType || 'content',
    pageRole: page.pageRole ?? bp?.pageRole ?? null,
    title: page.title || bp?.title || '',
    coreMessage: page.coreMessage || page.keyMessage || null,
    hardEntities: Array.isArray(page.hardEntities) ? page.hardEntities.slice(0, 14) : [],
    bulletPoints: Array.isArray(page.bulletPoints) ? page.bulletPoints.slice(0, 10) : [],
    onSlideNodes: Array.isArray(page.onSlideNodes) ? page.onSlideNodes.slice(0, 14) : (page.onSlideNodes ?? null),
    briefFactsNote: 'onSlideNodes & hardEntities are Brief factual ammunition ONLY — adapt each textbox 1-to-1 strictly following referenceSlots[slot].origText and refs/<pageId>.png so every box keeps its original content role!',
    ...(Array.isArray(creativeGuardrails) && creativeGuardrails.length > 0 ? { creativeGuardrails: creativeGuardrails.slice(0, 12) } : {}),
    narrativeScript: truncateText(page.narrativeScript ?? page.speakerNotes ?? null, 360),
    missingData: Array.isArray(page.missingData) ? page.missingData.slice(0, 8) : [],
    authorizedGaps: effectiveAuthorizedGaps,
    ...(metricsLedger && Object.keys(metricsLedger).length > 0 ? { metricsLedger } : {}),
    ...(page.borrowedFrom?.borrowMode ? { borrowMode: page.borrowedFrom.borrowMode } : {}),
    refPngPath: bp?.refPngPath ?? bp?.previewPath ?? page.refPngPath ?? null,
    assets: cleanAssets,
    ...(assetsSummaryPath ? { assetsSummaryPath } : {}),
    lockPath,
    dataPath,
  };
  return JSON.stringify(brief, null, 2);
}

export function buildCompactPageBrief({
  page,
  bp,
  assets,
  globalSpec,
  leadId,
  layoutPath,
  layoutPreseeded,
  hasPrecompiledIr,
  planAuthorizedGaps = [],
  deckAuthorizedGaps = [],
}) {
  const desiredOri = String(page.imageOrientation || '').toLowerCase();
  const isHeroPage = ['cover', 'section', 'ending'].includes(String(page?.pageType || '').trim().toLowerCase());
  const filteredAssets = (assets || [])
    .filter((a) => a && a.usable !== false && (!isHeroPage || a.assetRole !== 'reference_demo'))
    .filter((a) => {
      const cat = String(a.category || a.orientation || '').toLowerCase();
      return !desiredOri || cat === desiredOri || cat === 'logo_cutout' || cat === 'square';
    })
    .slice(0, 6)
    .map((a) => {
      const cat = a.category || a.orientation || 'square';
      return {
        id: a.id,
        filename: a.filename,
        path: a.path,
        category: cat,
        orientation: cat,
        width: a.width,
        height: a.height,
        ...(a.assetRole ? { assetRole: a.assetRole } : {}),
        ...(a.white_bg_product ? { white_bg_product: true } : {}),
        ...(a.low_res_warn ? { low_res_warn: true } : {}),
      };
    });

  const effectiveAuthorizedGaps = collectPageAuthorizedGaps({
    page,
    planAuthorizedGaps,
    deckAuthorizedGaps,
  });

  const brief = {
    schemaVersion: '2.3',
    pageId: page.pageId,
    slideIndex: page.slideIndex,
    title: page.title || bp?.title || '',
    pageType: page.pageType || bp?.pageType || 'content',
    pageRole: page.pageRole ?? bp?.pageRole ?? null,
    archetype: page.archetype ?? bp?.archetype ?? null,
    diagramFamily: page.diagramFamily ?? bp?.diagramFamily ?? null,
    visualRelation: page.visualRelation ?? bp?.visualRelation ?? null,
    isAppendix: isAppendixPage(page),
    section: page.section || bp?.section || null,
    coreMessage: page.coreMessage || page.keyMessage || null,
    hardEntities: Array.isArray(page.hardEntities) ? page.hardEntities.slice(0, 12) : [],
    bulletPoints: Array.isArray(page.bulletPoints) ? page.bulletPoints.slice(0, 8) : [],
    onSlideNodes: Array.isArray(page.onSlideNodes) ? page.onSlideNodes.slice(0, 12) : (page.onSlideNodes ?? null),
    narrativeScript: truncateText(page.narrativeScript ?? page.speakerNotes ?? null, 240),
    topology: page.topology || bp?.topology || null,
    missingData: Array.isArray(page.missingData) ? page.missingData.slice(0, 6) : [],
    authorizedGaps: effectiveAuthorizedGaps,
    selectedTemplateId: bp?.selectedTemplateId ?? page.selectedTemplateId ?? null,
    refPngPath: bp?.refPngPath ?? bp?.previewPath ?? page.refPngPath ?? null,
    raw_layout: truncateText(bp?.raw_layout ?? null, 160),
    raw_visual: truncateText(bp?.raw_visual ?? null, 120),
    slot_v2: bp?.slot_v2 ?? null,
    tone_chrome: bp?.tone_chrome ?? null,
    transferability: bp?.transferability ?? null,
    templateSlotCapacity: bp?.templateSlotCapacity ?? null,
    columnExpansionRequired: Boolean(bp?.columnExpansionRequired),
    entityDelta: bp?.entityDelta ?? 0,
    sharedLayoutGroup: page.sharedLayoutGroup || null,
    isSharedLayoutOwner: leadId === page.pageId,
    layoutPath,
    hasPrecompiledIr: Boolean(hasPrecompiledIr),
    layoutPreseeded: Boolean(layoutPreseeded),
    assets: filteredAssets,
    globalSpec,
  };

  // Enforce strict < 4 KB (4096 bytes) budget via graceful progressive trimming
  let json = JSON.stringify(brief, null, 2);
  if (Buffer.byteLength(json, 'utf8') >= 4000) {
    json = JSON.stringify(brief);
  }
  if (Buffer.byteLength(json, 'utf8') >= 4000) {
    brief.assets = brief.assets.slice(0, 3);
    brief.bulletPoints = brief.bulletPoints.slice(0, 5);
    if (typeof brief.narrativeScript === 'string' && brief.narrativeScript.length > 140) {
      brief.narrativeScript = truncateText(brief.narrativeScript, 140);
    }
    json = JSON.stringify(brief);
  }
  if (Buffer.byteLength(json, 'utf8') >= 4000) {
    if (Array.isArray(brief.onSlideNodes) && brief.onSlideNodes.length > 6) {
      brief.onSlideNodes = brief.onSlideNodes.slice(0, 6);
    }
    if (typeof brief.slot_v2 === 'string' && brief.slot_v2.length > 240) {
      brief.slot_v2 = truncateText(brief.slot_v2, 240);
    } else if (brief.slot_v2 && typeof brief.slot_v2 === 'object') {
      const s2 = JSON.stringify(brief.slot_v2);
      if (s2.length > 240) brief.slot_v2 = truncateText(s2, 240);
    }
    json = JSON.stringify(brief);
  }
  if (Buffer.byteLength(json, 'utf8') >= 4000) {
    brief.assets = [];
    delete brief.narrativeScript;
    json = JSON.stringify(brief);
  }
  if (Buffer.byteLength(json, 'utf8') >= 4096) {
    brief.slot_v2 = typeof brief.slot_v2 === 'string' ? truncateText(brief.slot_v2, 120) : null;
    brief.raw_layout = truncateText(brief.raw_layout, 80);
    brief.raw_visual = truncateText(brief.raw_visual, 60);
    brief.hardEntities = Array.isArray(brief.hardEntities) ? brief.hardEntities.slice(0, 6) : [];
    brief.bulletPoints = Array.isArray(brief.bulletPoints) ? brief.bulletPoints.slice(0, 3) : [];
    brief.onSlideNodes = Array.isArray(brief.onSlideNodes) ? brief.onSlideNodes.slice(0, 3) : null;
    json = JSON.stringify(brief);
  }
  return json;
}

export function runPlanWorkers({
  planPath,
  blueprintPath = null,
  assetsPath = null,
  contractPath = null,
  outPath,
  maxConcurrency = 4,
  legacyBrief = false,
}) {
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));
  const capped = Math.max(1, Math.min(4, Number(maxConcurrency) || 4));
  const planDir = path.dirname(path.resolve(planPath));
  const resolvedBpPath = blueprintPath
    ? path.resolve(blueprintPath)
    : path.join(planDir, 'deck_blueprint.json');
  const blueprint = existsSync(resolvedBpPath) ? JSON.parse(readFileSync(resolvedBpPath, 'utf8')) : null;
  const bpSlides = Array.isArray(blueprint?.slides) ? blueprint.slides : [];
  const bpByKey = new Map();
  for (const s of bpSlides) {
    if (s.pageId) bpByKey.set(String(s.pageId), s);
    if (s.slideIndex != null) bpByKey.set(String(s.slideIndex), s);
  }

  const resolvedAssetsPath = assetsPath
    ? path.resolve(assetsPath)
    : path.join(planDir, 'asset_manifest.json');
  const assetManifest = existsSync(resolvedAssetsPath) ? JSON.parse(readFileSync(resolvedAssetsPath, 'utf8')) : null;
  const allAssets = Array.isArray(assetManifest?.assets) ? assetManifest.assets : [];

  const resolvedContractPath = resolveDeckConfigPath(contractPath, planDir, false);
  const deckContract = existsSync(resolvedContractPath) ? JSON.parse(readFileSync(resolvedContractPath, 'utf8')) : null;
  const globalSpec = deckContract
    ? {
        canvas: deckContract.canvas || { widthPx: 1280, heightPx: 720 },
        palette: deckContract.palette || {},
        fonts: deckContract.fonts || null,
        typeScale: deckContract.typeScale || null,
        surfaceGrammar: deckContract.surfaceGrammar || null,
        brandLabel: deckContract.brandLabel || '',
        ...(deckContract.masterTemplate?.path ? { masterTemplate: deckContract.masterTemplate.path } : {}),
      }
    : null;

  const sourceRaw = plan.pages || plan.slides || bpSlides;
  const hasAnyGroup = sourceRaw.some((p) => Boolean(p.sharedLayoutGroup)) || bpSlides.some((s) => Boolean(s.sharedLayoutGroup));
  const groupedRaw = hasAnyGroup ? sourceRaw : assignSharedLayoutGroups(sourceRaw);

  const enriched = groupedRaw.map((p, idx) => {
    const slideIndex = p.slideIndex ?? idx + 1;
    const pageId = p.pageId || `p${String(slideIndex).padStart(2, '0')}`;
    const bp = bpByKey.get(String(pageId)) || bpByKey.get(String(slideIndex)) || null;
    return {
      ...p,
      pageId,
      slideIndex,
      title: p.title || bp?.title || '',
      pageType: p.pageType || bp?.pageType || 'content',
      isAppendix: isAppendixPage(p),
      sharedLayoutGroup: bp?.sharedLayoutGroup ?? p.sharedLayoutGroup ?? null,
      sharedGroupLabel: bp?.sharedGroupLabel ?? p.sharedGroupLabel ?? null,
      selectedTemplateId: bp?.selectedTemplateId ?? p.selectedTemplateId ?? null,
      refPngPath: bp?.refPngPath ?? bp?.previewPath ?? p.refPngPath ?? null,
      _bp: bp,
    };
  });

  const countByGroupTpl = new Map();
  const tplSetByGroup = new Map();
  for (const p of enriched) {
    if (!p.sharedLayoutGroup || !p.selectedTemplateId) continue;
    const g = p.sharedLayoutGroup;
    const t = String(p.selectedTemplateId);
    if (!tplSetByGroup.has(g)) tplSetByGroup.set(g, new Set());
    tplSetByGroup.get(g).add(t);
    const key = `${g}::${t}`;
    countByGroupTpl.set(key, (countByGroupTpl.get(key) || 0) + 1);
  }
  for (const p of enriched) {
    if (!p.sharedLayoutGroup) continue;
    const tplSet = tplSetByGroup.get(p.sharedLayoutGroup);
    if (tplSet && tplSet.size > 1) {
      const t = p.selectedTemplateId ? String(p.selectedTemplateId) : '';
      const subCount = t ? (countByGroupTpl.get(`${p.sharedLayoutGroup}::${t}`) || 0) : 0;
      if (subCount >= 2) {
        p.sharedLayoutGroup = `${p.sharedLayoutGroup}__${t}`;
      } else {
        p.sharedLayoutGroup = null;
        p.sharedGroupLabel = null;
      }
    }
  }

  const leadByGroup = new Map();
  /** @type {Array<any>} */
  const workerUnits = [];
  /** @type {Map<string, any>} */
  const unitByLayoutPath = new Map();
  const preseededLayoutPaths = new Set();

  const relWorkDir = path.basename(planDir) === 'work' ? 'work' : 'YuanMouPPT';
  for (const p of enriched) {
    const grp = p.sharedLayoutGroup;
    if (grp && !leadByGroup.has(grp)) leadByGroup.set(grp, p.pageId);
    const leadId = grp ? leadByGroup.get(grp) : p.pageId;
    const layoutPath = `${relWorkDir}/slides/${leadId}/layout.json`;
    const lockPath = `${relWorkDir}/slides/${leadId}/layout.lock.json`;
    const briefPath = `${relWorkDir}/slides/${p.pageId}/brief.json`;
    const skeletonBriefPath = `${relWorkDir}/slides/${p.pageId}/skeleton_brief.json`;
    const contentBriefPath = `${relWorkDir}/slides/${p.pageId}/content_brief.json`;
    const dataPath = `${relWorkDir}/slides/${p.pageId}/data.json`;

    const absSlideDir = path.join(planDir, 'slides', p.pageId);
    const absLeadLayoutPath = path.join(planDir, 'slides', leadId, 'layout.json');
    const absLeadLockPath = path.join(planDir, 'slides', leadId, 'layout.lock.json');
    mkdirSync(absSlideDir, { recursive: true });

    const expectedSourceFormat = p._bp?.sourceFormat ?? p.sourceFormat ?? null;
    let rawPrecompiled = p._bp?.precompiledIr || null;
    if (rawPrecompiled) {
      try {
        const parsedPre = typeof rawPrecompiled === 'string' ? JSON.parse(rawPrecompiled) : rawPrecompiled;
        if ((expectedSourceFormat === 'pptx' && parsedPre?._provenance === 'pdf_vector')
            || (expectedSourceFormat === 'pdf' && parsedPre?._provenance === 'pptx_native')) {
          rawPrecompiled = null;
        }
      } catch { rawPrecompiled = null; }
    }
    const precompiledIr = rawPrecompiled || loadIrFromLocalCache(p.selectedTemplateId, { expectedSourceFormat });
    const hasPrecompiledIr = Boolean(precompiledIr);
    let layoutPreseeded = preseededLayoutPaths.has(absLeadLayoutPath);
    if (hasPrecompiledIr && !existsSync(absLeadLayoutPath)) {
      mkdirSync(path.dirname(absLeadLayoutPath), { recursive: true });
      const seededLayout = {
        ...(typeof precompiledIr === 'string' ? JSON.parse(precompiledIr) : precompiledIr),
        schemaVersion: '2.3',
        pageId: leadId,
        selectedTemplateId: p.selectedTemplateId || undefined,
      };
      const seededText = JSON.stringify(seededLayout, null, 2);
      writeFileSync(absLeadLayoutPath, seededText, 'utf8');
      // Auto-lock precompiled cache hit so Stage 3A can be skipped cleanly (0s reuse) — compute real slotBudgets (ADR-042)
      if (!existsSync(absLeadLockPath)) {
        const preMeta = extractLayoutSlotMetadata(seededLayout);
        const preRefPng = p._bp?.refPngPath ?? p._bp?.previewPath ?? p.refPngPath ?? null;
        let preSlotBudgets = [];
        try {
          const effContract = deckContract || { schemaVersion: '2.3', canvas: { widthPx: 1280, heightPx: 720 }, palette: { bg: '#FFFFFF', text: '#111827', accent1: '#2563EB' } };
          const fontRegistry = loadSystemFontRegistry(effContract);
          const resolvedPre = resolveDeckToSceneGraph({ contract: effContract, slides: [seededLayout], fontRegistry });
          preSlotBudgets = (computeDeckSlotBudgets(resolvedPre, fontRegistry)?.slides?.[0]?.slots || []).map((b) => {
            const k = String(b.slot || '').replace(/^slot:/, '');
            const sm = preMeta.slotMeta?.[k];
            return sm ? { ...b, ...sm } : b;
          });
        } catch { /* keep empty on malformed cached IR */ }
        writeFileSync(
          absLeadLockPath,
          JSON.stringify({
            schemaVersion: '2.3',
            pageId: leadId,
            selectedTemplateId: p.selectedTemplateId || null,
            isSourceExtracted: isSourceExtractedProvenance(seededLayout),
            ...(seededLayout._provenance ? { _provenance: seededLayout._provenance } : {}),
            ...(preRefPng ? { refPngPath: preRefPng } : {}),
            layoutPath: absLeadLayoutPath,
            layoutSha256: sha256Hex(seededText),
            preseededFromCache: true,
            lockedAt: new Date().toISOString(),
            allowedSlots: preMeta.allowedSlots,
            requiredSlots: preMeta.requiredSlots,
            optionalSlots: preMeta.optionalSlots,
            repeatSlots: preMeta.repeatSlots,
            tableSlots: preMeta.tableSlots,
            imageSlots: preMeta.imageSlots,
            inlineStyles: preMeta.inlineStyles,
            supportedInlineRoles: preMeta.supportedInlineRoles,
            slotGuides: preMeta.slotGuides,
            slotBudgets: preSlotBudgets,
          }, null, 2),
          'utf8',
        );
      }
      preseededLayoutPaths.add(absLeadLayoutPath);
      layoutPreseeded = true;
    }

    const skeletonJson = buildSkeletonOnlyBrief({
      page: p,
      bp: p._bp,
      globalSpec,
      leadId,
      layoutPath,
      lockPath,
      layoutPreseeded,
      hasPrecompiledIr,
    });
    writeFileSync(path.join(absSlideDir, 'skeleton_brief.json'), skeletonJson, 'utf8');

    const assetsSummaryAbs = resolveAssetsSummaryPath(planDir, assetManifest);
    const contentJson = buildContentOnlyBrief({
      page: p,
      bp: p._bp,
      assets: allAssets,
      lockPath,
      dataPath,
      metricsLedger: plan.metricsLedger || null,
      creativeGuardrails: Array.isArray(plan.creativeGuardrails) ? plan.creativeGuardrails : [],
      planAuthorizedGaps: plan.authorizedGaps || [],
      deckAuthorizedGaps: deckContract?.authorizedGaps || [],
      assetsSummaryPath: assetsSummaryAbs ? `${relWorkDir}/${path.basename(assetsSummaryAbs)}` : null,
    });
    writeFileSync(path.join(absSlideDir, 'content_brief.json'), contentJson, 'utf8');

    if (legacyBrief) {
      const briefJson = buildCompactPageBrief({
        page: p,
        bp: p._bp,
        assets: allAssets,
        globalSpec,
        leadId,
        layoutPath,
        layoutPreseeded,
        hasPrecompiledIr,
        planAuthorizedGaps: plan.authorizedGaps || [],
        deckAuthorizedGaps: deckContract?.authorizedGaps || [],
      });
      writeFileSync(path.join(absSlideDir, 'brief.json'), briefJson, 'utf8');
    }

    const pageTask = {
      pageId: p.pageId,
      slideIndex: p.slideIndex,
      pageType: p.pageType || p._bp?.pageType || 'content',
      workDir: `${relWorkDir}/slides/${p.pageId}`,
      briefPath,
      skeletonBriefPath,
      contentBriefPath,
      layoutPath,
      lockPath,
      dataPath,
      capsulePath: `${relWorkDir}/slides/${p.pageId}/capsule.json`,
      selectedTemplateId: p.selectedTemplateId || null,
      sourceFormat: p._bp?.sourceFormat ?? p.sourceFormat ?? null,
      ...(p._bp?.photoDependency ? { photoDependency: p._bp.photoDependency } : {}),
      ...(p._bp?.sourceDeckHash ? { sourceDeckHash: p._bp.sourceDeckHash } : {}),
      ...(typeof p._bp?.sameAsAnchorDeck === 'boolean' ? { sameAsAnchorDeck: p._bp.sameAsAnchorDeck } : {}),
      refPngPath: p.refPngPath || null,
      hasPrecompiledIr,
      layoutPreseeded,
      isSharedLayoutOwner: leadId === p.pageId,
    };
    if (unitByLayoutPath.has(layoutPath)) {
      unitByLayoutPath.get(layoutPath).pages.push(pageTask);
    } else {
      const unit = {
        pageId: p.pageId,
        slideIndex: p.slideIndex,
        workDir: `${relWorkDir}/slides/${p.pageId}`,
        briefPath,
        skeletonBriefPath,
        contentBriefPath,
        layoutPath,
        lockPath,
        dataPath,
        selectedTemplateId: p.selectedTemplateId || null,
        refPngPath: p.refPngPath || null,
        hasPrecompiledIr,
        layoutPreseeded,
        ...(grp ? { sharedLayoutGroup: grp, sharedGroupLabel: p.sharedGroupLabel, isSharedLayoutOwner: true } : {}),
        pages: [pageTask],
      };
      unitByLayoutPath.set(layoutPath, unit);
      workerUnits.push(unit);
    }
  }

  const waves = [];
  for (let i = 0; i < workerUnits.length; i += capped) {
    waves.push({
      waveIndex: Math.floor(i / capped) + 1,
      workers: workerUnits.slice(i, i + capped).map((u, wIdx) => ({
        workerId: `worker_${wIdx + 1}`,
        ...u,
      })),
    });
  }

  const nonPreseededUnits = workerUnits.filter((u) => !u.layoutPreseeded && u.selectedTemplateId);
  const pptxSourceCount = nonPreseededUnits.filter((u) => u.pages?.[0]?.sourceFormat === 'pptx').length;
  const pdfSourceCount = nonPreseededUnits.filter((u) => u.pages?.[0]?.sourceFormat === 'pdf').length;
  const unknownSourceCount = nonPreseededUnits.length - pptxSourceCount - pdfSourceCount;

  const schedule = {
    schemaVersion: '2.3',
    maxConcurrency: capped,
    recommendedSubagentBatchSize: 4,
    totalPages: enriched.length,
    workerUnitCount: workerUnits.length,
    waveCount: waves.length,
    blueprintPath: blueprint ? resolvedBpPath : null,
    ...(blueprint?.anchorDeckHash ? { anchorDeckHash: blueprint.anchorDeckHash } : {}),
    ...(blueprint?.contentMaster ? { contentMaster: blueprint.contentMaster } : {}),
    sharedLayoutGroups: Object.fromEntries(leadByGroup.entries()),
    preseededCount: preseededLayoutPaths.size,
    sourceExtractionSummary: {
      totalExtractableLayouts: nonPreseededUnits.length,
      pptxCount: pptxSourceCount,
      pdfCount: pdfSourceCount,
      unknownFormatCount: unknownSourceCount,
      note: 'Run extract-pptx-layout --from-worker-plan NEXT (auto-fetches .pptx and vector .pdf sources by selectedTemplateId when a source fetcher is mounted; never skip just because local dir has no .pptx).',
      recommendedCommand: `node <SKILL_DIR>/scripts/deck_cli.mjs extract-pptx-layout --from-worker-plan ${relWorkDir}/worker_plan.json --deck ${relWorkDir}/deck.json --recolor-accent`,
    },
    waves,
  };
  if (outPath) {
    mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    writeFileSync(outPath, JSON.stringify(schedule, null, 2), 'utf8');
  }
  return schedule;
}
