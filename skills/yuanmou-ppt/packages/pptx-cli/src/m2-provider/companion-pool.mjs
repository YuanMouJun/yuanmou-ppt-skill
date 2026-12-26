// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * ADR-045: Gap-Driven Cohesive Companion Deck Pool, 3-Tier Scope Router & Rare-Diagram Escape Hatch.
 *
 * Prevents 15-industry Frankenstein boards on real 127K libraries while covering ALL scenarios
 * (event, marketing, report, pitch, client_vi/no_anchor, partial_chapter, single_slide).
 * Strictly isolated inside `m2-provider/` (zero cross-imports to m0/m1/m3/m4/m5).
 */

import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { buildDeckHashPrefixSql, probeIndexCapabilities } from './sqlite-v2.mjs';
import {
  detectHueFamilyFromVisualFields,
  detectTonePolarityRich,
  expandQueryTerms,
  extractChromeFamily,
  hasSevereDefect,
  isTabularCandidateRow,
  SPECIALIZED_VECTOR_ARCHETYPES,
} from './recsys.mjs';
import { detectScenario, scoreDeckScenarioDominance, scoreScenarioAffinity } from '../shared/scenario-taxonomy.mjs';

const COMPATIBLE_DARK_HUES = new Set(['dark_neon_tech', 'cool_blue_cyan', 'neutral_mono']);

function isHeroOrAgendaType(pageType) {
  const low = String(pageType || 'content').trim().toLowerCase();
  return low === 'cover' || low === 'section' || low === 'ending' || low === 'agenda' || low === 'toc';
}

function resolvePageImagesCount(page) {
  if (!page || typeof page !== 'object') return 0;
  const raw = page.imageSlotsNeeded !== undefined ? page.imageSlotsNeeded : page.targetImages;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw));
  if (Array.isArray(raw)) return raw.length;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) return Number(raw.trim());
  return 0;
}

function isTableDemandPage(page, norm = null) {
  const arch = String(norm?.archetype || page?.archetype || '').trim().toLowerCase();
  const cap = String(norm?.capacityTier || page?.capacityTier || '').trim().toLowerCase();
  return Boolean(page?.topology?.usesTable === true || arch === 'event_rundown' || cap === 'tabular');
}

function isHueCompatible(candHue, targetHue, targetPolarity) {
  if (!targetHue || !candHue) return 'neutral';
  if (candHue === targetHue) return 'exact';
  if (candHue === 'neutral_mono' || targetHue === 'neutral_mono') return 'compatible';
  if (targetPolarity === 'dark' && COMPATIBLE_DARK_HUES.has(candHue) && COMPATIBLE_DARK_HUES.has(targetHue)) {
    return 'compatible';
  }
  return 'clash';
}

/**
 * 3-Tier Automatic Scope Router (ADR-045):
 *   Strict evaluation order:
 *     1. Explicit `--deck-scope` or `--no-companion-pool` -> `direct`
 *     2. Partial `--pages` / `--reselect-from` with matching `prevCohesivePool` -> `inherit`
 *     3. Fresh multi-page run (`>= 4` target content pages) -> `cohesive_pool`
 *     4. Single / 1–3 content pages -> `direct` (preserves full-library accuracy & round3/4/10 tests)
 */
export function resolveSelectionScopeMode({
  targetContentCount = 0,
  hasExplicitDeckScope = false,
  hasPartialFilter = false,
  reselectFromUsed = false,
  prevCohesivePool = null,
  resolvedAnchorDeckHash = null,
  disableCompanionPool = false,
} = {}) {
  if (disableCompanionPool || hasExplicitDeckScope) return 'direct';
  const prevAnchor = prevCohesivePool?.anchorDeckHash ? String(prevCohesivePool.anchorDeckHash).trim() : null;
  const curAnchor = resolvedAnchorDeckHash ? String(resolvedAnchorDeckHash).trim() : null;
  const anchorMatches =
    !curAnchor ||
    !prevAnchor ||
    prevAnchor === curAnchor ||
    prevAnchor.startsWith(curAnchor) ||
    curAnchor.startsWith(prevAnchor);
  const hasPrevCompanions = Array.isArray(prevCohesivePool?.companionDecks) && prevCohesivePool.companionDecks.length > 0;
  if ((hasPartialFilter || reselectFromUsed) && prevCohesivePool && anchorMatches && (hasPrevCompanions || prevAnchor)) {
    return 'inherit';
  }
  if (targetContentCount >= 4) return 'cohesive_pool';
  return 'direct';
}

/**
 * Profile universal 3-bucket structural demand across target content pages
 * (tables, photoSplits, and distinct structured diagram archetypes).
 * ADR-061: Decoupled facets — pages with `imgs >= 1` still register their structured diagram archetype
 * so `layered_architecture` / `funnel_flow` / `ecosystem_flow` / `process_pipeline` are NEVER swallowed!
 */
export function profileContentNeeds(contentPages = [], normalizeFn = null) {
  let tablesCount = 0;
  let photoSplitsCount = 0;
  const neededDiagramArchetypes = new Set();
  const diagramArchPageCounts = {};
  for (const p of contentPages) {
    if (isHeroOrAgendaType(p?.pageType)) continue;
    const norm = typeof normalizeFn === 'function' ? normalizeFn(p) : null;
    const imgs = resolvePageImagesCount(p);
    const isTbl = isTableDemandPage(p, norm);
    const arch = String(norm?.archetype || p?.archetype || 'matrix_grid').trim().toLowerCase();
    const diagFam = String(norm?.diagramFamily || p?.diagramFamily || '').trim().toLowerCase();
    if (isTbl) {
      tablesCount++;
    } else if (imgs >= 1) {
      photoSplitsCount++;
    }
    const isSpecializedDiag = SPECIALIZED_VECTOR_ARCHETYPES.has(arch) || ['funnel', 'cycle', 'hierarchy'].includes(diagFam);
    if (!isTbl && arch && arch !== 'editorial_freeform' && arch !== 'hero_statement' && arch !== 'evidence_showcase' && (imgs === 0 || isSpecializedDiag)) {
      neededDiagramArchetypes.add(arch);
      diagramArchPageCounts[arch] = (diagramArchPageCounts[arch] || 0) + 1;
    }
  }
  const activeBuckets = [];
  if (tablesCount > 0) activeBuckets.push('tables');
  if (photoSplitsCount > 0) activeBuckets.push('photoSplits');
  if (neededDiagramArchetypes.size > 0) activeBuckets.push('diagrams');
  return {
    totalContent: contentPages.filter((p) => !isHeroOrAgendaType(p?.pageType)).length,
    tablesCount,
    photoSplitsCount,
    neededDiagramArchetypes: [...neededDiagramArchetypes],
    diagramArchPageCounts,
    activeBuckets,
  };
}

function inferContentVisualFromRows(rows = []) {
  let lightCnt = 0;
  let darkCnt = 0;
  const hueCounts = new Map();
  const chromeCounts = new Map();
  for (const r of rows) {
    const pol = detectTonePolarityRich(r.tone_chrome, r.background);
    if (pol === 'light') lightCnt++;
    else if (pol === 'dark') darkCnt++;
    const hue = detectHueFamilyFromVisualFields(r.background, r.tone_chrome, r.visual_traits, r.raw_visual);
    if (hue) hueCounts.set(hue, (hueCounts.get(hue) || 0) + 1);
    const ch = extractChromeFamily(r.tone_chrome);
    if (ch) chromeCounts.set(ch, (chromeCounts.get(ch) || 0) + 1);
  }
  const polarity = lightCnt === 0 && darkCnt === 0 ? null : (lightCnt >= darkCnt ? 'light' : 'dark');
  let topHue = null;
  let topHueCnt = 0;
  for (const [h, c] of hueCounts.entries()) {
    if (polarity === 'light' && h === 'dark_neon_tech') continue;
    if (c > topHueCnt) { topHue = h; topHueCnt = c; }
  }
  let topChrome = null;
  let topChromeCnt = 0;
  for (const [ch, c] of chromeCounts.entries()) {
    if (c > topChromeCnt) { topChrome = ch; topChromeCnt = c; }
  }
  return { polarity, hueFamily: topHue, chromeFamily: topChrome, lightCnt, darkCnt };
}

/**
 * Build a cohesive 1-Anchor + 1–2 Companion Deck pool via strictly 2 `caps.*`-gated SQL queries.
 * Works identically on real 127K production DBs and minimal synthetic test DBs.
 */
export function buildCohesiveCompanionPool(dbPath, {
  contentPages = [],
  normalizeFn = null,
  anchorDeckHash = null,
  anchorShell = null,
  explicitTone = null,
  styleQuery = '',
  scenario = null,
  excludeDeckHashes = [],
  prevPool = null,
  mode = 'cohesive_pool',
} = {}) {
  const demand = profileContentNeeds(contentPages, normalizeFn);
  const emptyResult = {
    mode,
    anchorDeckHash: anchorDeckHash || null,
    companionDecks: [],
    poolHashes: anchorDeckHash ? [anchorDeckHash] : [],
    contentPolarity: explicitTone || null,
    contentHueFamily: null,
    contentChromeFamily: null,
    demand,
    anchorCoverage: { tables: 0, photoSplits: 0, archetypes: [] },
  };
  if (!dbPath || !existsSync(dbPath)) return emptyResult;

  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const caps = probeIndexCapabilities(db);
    if (!caps.tableName || !caps.deckHashCol) return emptyResult;
    const tbl = caps.tableName;
    const dhCol = caps.deckHashCol;
    const tblCols = new Set(db.prepare(`PRAGMA table_info(${tbl})`).all().map((c) => String(c.name)));
    const previewCol = tblCols.has('preview_path')
      ? 'preview_path'
      : (tblCols.has('preview_locator') ? 'preview_locator' : (tblCols.has('preview_file') ? 'preview_file' : null));

    let requirePreview = false;
    if (previewCol) {
      try {
        const probe = db.prepare(`SELECT 1 AS ok FROM ${tbl} WHERE ${previewCol} IS NOT NULL AND ${previewCol} != '' LIMIT 1`).get();
        requirePreview = Boolean(probe?.ok);
      } catch { /* ignore */ }
    }

    const hygiene = [];
    if (caps.hasPreviewStatus) {
      hygiene.push("(preview_status IS NULL OR (preview_status NOT LIKE '%待补%' AND preview_status NOT LIKE '%缺失%' AND preview_status NOT LIKE '%受阻%'))");
    }
    if (caps.hasPageStatus) {
      hygiene.push("(page_status IS NULL OR page_status NOT LIKE '受阻%')");
    }
    if (requirePreview && previewCol) {
      hygiene.push(`(${previewCol} IS NOT NULL AND ${previewCol} != '')`);
    }
    const contentPageClause = caps.hasPageType ? "page_type IN ('正文页','content')" : '1=1';
    const hygieneSql = hygiene.length > 0 ? `AND ${hygiene.join(' AND ')}` : '';

    // Query 1: Inspect anchor deck's OWN clean content slides (indexed prefix + unary `+page_type` = 0.1ms on 127K!)
    let resolvedAnchor = anchorDeckHash ? String(anchorDeckHash).trim() : null;
    const anchorCoverage = { tables: 0, photoSplits: 0, archetypes: new Set(), distinctCleanBodyCount: 0, avgCleanStars: 0 };
    let anchorContentVisual = { polarity: null, hueFamily: null, chromeFamily: null };
    if (resolvedAnchor) {
      const aSel = [
        `${dhCol} AS deck_hash`,
        `${caps.tierCol} AS stars`,
        caps.hasArchetype ? 'archetype' : "'' AS archetype",
        caps.hasImageSlots ? 'image_slots' : '0 AS image_slots',
        caps.hasTextSlots ? 'text_slots' : '0 AS text_slots',
        caps.hasLogicStructure ? 'has_logic_structure' : '1 AS has_logic_structure',
        caps.hasToneChrome ? 'tone_chrome' : 'NULL AS tone_chrome',
        caps.hasBackground ? 'background' : 'NULL AS background',
        caps.hasVisualTraits ? 'visual_traits' : 'NULL AS visual_traits',
        caps.hasRawVisual ? 'raw_visual' : 'NULL AS raw_visual',
        caps.hasRawLayout ? 'raw_layout' : 'NULL AS raw_layout',
        caps.hasCapacityTier ? 'capacity_tier' : 'NULL AS capacity_tier',
        caps.hasPageStatus ? 'page_status' : 'NULL AS page_status',
      ].join(', ');
      const aParams = [];
      const aMatch = buildDeckHashPrefixSql(dhCol, resolvedAnchor, caps, aParams);
      const indexedContentClause = caps.hasPageType ? "+page_type IN ('正文页','content')" : '1=1';
      const aRows = db.prepare(`SELECT ${aSel} FROM ${tbl} WHERE ${aMatch} AND ${indexedContentClause} AND +${caps.tierCol} >= 2 ${hygieneSql} LIMIT 120`).all(...aParams);
      if (aRows.length > 0 && aRows[0].deck_hash) resolvedAnchor = String(aRows[0].deck_hash);
      const cleanAnchorRows = aRows.filter((r) => !hasSevereDefect(r));
      anchorContentVisual = inferContentVisualFromRows(cleanAnchorRows);
      const anchorTargetPol = explicitTone || anchorContentVisual.polarity || null;
      let cleanStarSum = 0;
      for (const r of cleanAnchorRows) {
        const stars = Number(r.stars || 0);
        const imgs = Number(r.image_slots || 0);
        const arch = String(r.archetype || '').trim().toLowerCase();
        const rPol = detectTonePolarityRich(r.tone_chrome, r.background);
        const polOk = !anchorTargetPol || !rPol || rPol === anchorTargetPol;
        if (!polOk) continue;
        if (stars >= 3 && arch !== 'hero_statement') {
          anchorCoverage.distinctCleanBodyCount++;
          cleanStarSum += stars;
        }
        const isTab = isTabularCandidateRow(r) && imgs === 0;
        if (isTab && stars >= 3) anchorCoverage.tables++;
        const structuredPhoto = imgs >= 1 && imgs <= 3 && !isTabularCandidateRow(r) && arch !== 'hero_statement' &&
          (Number(r.text_slots || 0) >= 3 || Number(r.has_logic_structure || 0) === 1 || arch === 'evidence_showcase');
        if (structuredPhoto && stars >= 3) anchorCoverage.photoSplits++;
        if (arch && arch !== 'hero_statement' && arch !== 'editorial_freeform' && arch !== 'evidence_showcase' && stars >= 3) {
          anchorCoverage.archetypes.add(arch);
        }
      }
      if (anchorCoverage.distinctCleanBodyCount > 0) {
        anchorCoverage.avgCleanStars = Number((cleanStarSum / anchorCoverage.distinctCleanBodyCount).toFixed(2));
      }
    }

    // Visual target priority: (1) explicit --tone & styleQuery -> (2) anchor content slides -> (3) anchor shell fallback
    const explicitHue = styleQuery ? detectHueFamilyFromVisualFields(styleQuery) : null;
    const shellFallbackPol = anchorShell?.cover ? detectTonePolarityRich(anchorShell.cover.toneChrome, anchorShell.cover.background) : null;
    const shellFallbackHue = anchorShell?.cover
      ? detectHueFamilyFromVisualFields(anchorShell.cover.background, anchorShell.cover.toneChrome, anchorShell.cover.visualTraits, anchorShell.cover.rawVisual)
      : null;
    let targetPolarity = explicitTone || anchorContentVisual.polarity || shellFallbackPol || null;
    let targetHueFamily = explicitHue || anchorContentVisual.hueFamily || shellFallbackHue || null;
    if (targetPolarity === 'light' && targetHueFamily === 'dark_neon_tech') {
      targetHueFamily = explicitHue && explicitHue !== 'dark_neon_tech' ? explicitHue : null;
    }
    const targetChromeFamily = anchorContentVisual.chromeFamily || (anchorShell?.cover?.toneChrome ? extractChromeFamily(anchorShell.cover.toneChrome) : null);

    // Inherit mode: keep validated prev companions, optionally fill at most +1 newly exposed gap
    const inheritedCompanions = mode === 'inherit' && Array.isArray(prevPool?.companionDecks)
      ? prevPool.companionDecks.filter((d) => d?.deckHash && d.deckHash !== resolvedAnchor)
      : [];
    const inheritedHashes = new Set(inheritedCompanions.map((d) => d.deckHash));

    // Determine remaining uncovered structural gaps (strictly calibrated against demand volume & pool depth, ADR-061!)
    const neededTablesSupply = Math.min(demand.tablesCount, Math.max(2, Math.ceil(demand.tablesCount * 0.6)));
    const uncoveredTables = demand.tablesCount > 0 && anchorCoverage.tables < neededTablesSupply;
    const neededPhotoSupply = Math.min(demand.photoSplitsCount, Math.max(3, Math.ceil(demand.photoSplitsCount * 0.5)));
    const uncoveredPhotoSplits = demand.photoSplitsCount >= 1 && anchorCoverage.photoSplits < neededPhotoSupply;
    const uncoveredArchetypes = new Set(demand.neededDiagramArchetypes.filter((a) => !anchorCoverage.archetypes.has(a)));
    const anchorMissingArchRatio = demand.neededDiagramArchetypes.length > 0
      ? uncoveredArchetypes.size / demand.neededDiagramArchetypes.length
      : 0;
    // Never trap a >=6-page content deck in 1 thin/narrow anchor deck when it lacks body slide diversity or >25% needed archetypes
    const depthShortfall = Boolean(
      resolvedAnchor &&
      demand.totalContent >= 6 &&
      (anchorCoverage.distinctCleanBodyCount < demand.totalContent || anchorMissingArchRatio > 0.25),
    );
    if (mode === 'inherit' && inheritedCompanions.length > 0) {
      // Check if inherited companions already cover all current gaps
      const covTables = inheritedCompanions.some((c) => (c.tableCnt || 0) >= 2);
      const covPhotos = inheritedCompanions.some((c) => (c.photoCnt || 0) >= 3);
      if ((!uncoveredTables || covTables) && (!uncoveredPhotoSplits || covPhotos) && uncoveredArchetypes.size === 0 && inheritedCompanions.length >= 2) {
        const poolHashes = [...new Set([resolvedAnchor, ...inheritedCompanions.map((c) => c.deckHash)].filter(Boolean))];
        return {
          mode,
          anchorDeckHash: resolvedAnchor,
          companionDecks: inheritedCompanions,
          poolHashes,
          contentPolarity: targetPolarity,
          contentHueFamily: targetHueFamily,
          contentChromeFamily: targetChromeFamily,
          demand,
          anchorCoverage: { tables: anchorCoverage.tables, photoSplits: anchorCoverage.photoSplits, archetypes: [...anchorCoverage.archetypes], distinctCleanBodyCount: anchorCoverage.distinctCleanBodyCount },
        };
      }
    }

    const activeGapCount = (uncoveredTables ? 1 : 0) + (uncoveredPhotoSplits ? 1 : 0) + (uncoveredArchetypes.size > 0 ? 1 : 0) + (depthShortfall ? 1 : 0);
    const maxNewCompanions = mode === 'inherit'
      ? Math.max(0, Math.min(2, 3 - inheritedCompanions.length))
      : (!resolvedAnchor
        ? (demand.activeBuckets.length <= 1 ? 1 : Math.min(3, demand.activeBuckets.length + 1))
        : (activeGapCount <= 1 ? 1 : 2));

    if (maxNewCompanions === 0 || (activeGapCount === 0 && resolvedAnchor)) {
      const poolHashes = [...new Set([resolvedAnchor, ...inheritedCompanions.map((c) => c.deckHash)].filter(Boolean))];
      return {
        mode,
        anchorDeckHash: resolvedAnchor,
        companionDecks: inheritedCompanions,
        poolHashes,
        contentPolarity: targetPolarity,
        contentHueFamily: targetHueFamily,
        contentChromeFamily: targetChromeFamily,
        demand,
        anchorCoverage: { tables: anchorCoverage.tables, photoSplits: anchorCoverage.photoSplits, archetypes: [...anchorCoverage.archetypes], distinctCleanBodyCount: anchorCoverage.distinctCleanBodyCount },
      };
    }

    // Query 2: Single GROUP BY deck aggregation over clean ★>=3 content slides (aligned with ALL 7 recsys hue enums, ADR-061!)
    const lightExpr = caps.hasToneChrome
      ? "CASE WHEN tone_chrome LIKE 'light:%' THEN 1 ELSE 0 END"
      : (caps.hasBackground ? "CASE WHEN background LIKE '%白%' OR background LIKE '%浅%' OR background LIKE '%light%' THEN 1 ELSE 0 END" : '0');
    const darkExpr = caps.hasToneChrome
      ? "CASE WHEN tone_chrome LIKE 'dark:%' THEN 1 ELSE 0 END"
      : (caps.hasBackground ? "CASE WHEN background LIKE '%黑%' OR background LIKE '%深%' OR background LIKE '%dark%' THEN 1 ELSE 0 END" : '0');
    const polGuardSql = targetPolarity === 'light'
      ? `(${lightExpr}) = 1`
      : (targetPolarity === 'dark' ? `(${darkExpr}) = 1` : '1=1');
    const tableCoreSql = caps.hasRawLayout
      ? `(archetype = 'comparison_table' ${caps.hasCapacityTier ? "OR capacity_tier = 'tabular'" : ''} OR (archetype = 'event_rundown' AND (COALESCE(raw_layout,'') LIKE '%表%' OR COALESCE(raw_layout,'') LIKE '%列%' OR COALESCE(raw_layout,'') LIKE '%排期%')))`
      : (caps.hasCapacityTier ? "(archetype IN ('comparison_table','event_rundown') OR capacity_tier = 'tabular')" : "archetype IN ('comparison_table','event_rundown')");
    const tableExpr = caps.hasArchetype
      ? `CASE WHEN ${polGuardSql} AND ${caps.hasImageSlots ? 'COALESCE(image_slots,0) = 0 AND ' : ''}${tableCoreSql} THEN 1 ELSE 0 END`
      : '0';
    const photoExpr = caps.hasImageSlots
      ? `CASE WHEN ${polGuardSql} AND COALESCE(image_slots,0) BETWEEN 1 AND 3 AND (${caps.hasArchetype ? "archetype NOT IN ('hero_statement','event_rundown','comparison_table') AND " : ''}(${caps.hasTextSlots ? 'COALESCE(text_slots,0) >= 3 OR ' : ''}${caps.hasLogicStructure ? 'COALESCE(has_logic_structure,0) = 1 OR ' : ''}${caps.hasArchetype ? "archetype = 'evidence_showcase'" : '1=1'})) THEN 1 ELSE 0 END`
      : '0';
    const diagExpr = caps.hasArchetype
      ? `CASE WHEN ${polGuardSql} AND archetype NOT IN ('editorial_freeform','hero_statement','evidence_showcase') THEN 1 ELSE 0 END`
      : '0';
    const borderedExpr = caps.hasToneChrome ? "SUM(CASE WHEN tone_chrome LIKE '%:bordered' THEN 1 ELSE 0 END) AS bordered_cnt" : '0 AS bordered_cnt';
    const visTextSql = [
      caps.hasRawVisual ? "COALESCE(raw_visual,'')" : "''",
      caps.hasBackground ? "COALESCE(background,'')" : "''",
      caps.hasVisualTraits ? "COALESCE(visual_traits,'')" : "''",
    ].join(" || ' ' || ");
    // Strip `小红书` & `网红` so Xiaohongshu slides aren't misclassified as warm_red_gold, and stop counting bare `暖` (which hits 7,849 `暖灰/暖米` slides!)
    const visCleanSql = `REPLACE(REPLACE(${visTextSql}, '小红书', ''), '网红', '')`;
    const warmRedCntExpr = `SUM(CASE WHEN (${visCleanSql}) LIKE '%红%' OR (${visCleanSql}) LIKE '%金%' OR (${visCleanSql}) LIKE '%橙%' OR (${visCleanSql}) LIKE '%喜庆%' OR (${visCleanSql}) LIKE '%朱红%' THEN 1 ELSE 0 END) AS warm_red_cnt`;
    const coolBlueCntExpr = `SUM(CASE WHEN (${visCleanSql}) LIKE '%蓝%' OR (${visCleanSql}) LIKE '%青色%' OR (${visCleanSql}) LIKE '%青蓝%' THEN 1 ELSE 0 END) AS cool_blue_cnt`;
    const greenCntExpr = `SUM(CASE WHEN (${visCleanSql}) LIKE '%绿%' OR (${visCleanSql}) LIKE '%翠%' OR (${visCleanSql}) LIKE '%薄荷%' OR (${visCleanSql}) LIKE '%森系%' THEN 1 ELSE 0 END) AS green_cnt`;
    const beigeCntExpr = `SUM(CASE WHEN (${visCleanSql}) LIKE '%米白%' OR (${visCleanSql}) LIKE '%米黄%' OR (${visCleanSql}) LIKE '%奶白%' OR (${visCleanSql}) LIKE '%奶油%' OR (${visCleanSql}) LIKE '%燕麦%' OR (${visCleanSql}) LIKE '%暖灰%' OR (${visCleanSql}) LIKE '%原木%' OR (${visCleanSql}) LIKE '%大地%' OR (${visCleanSql}) LIKE '%卡其%' OR (${visCleanSql}) LIKE '%咖%' OR (${visCleanSql}) LIKE '%beige%' OR (${visCleanSql}) LIKE '%cream%' THEN 1 ELSE 0 END) AS beige_cnt`;
    const pinkPurpleCntExpr = `SUM(CASE WHEN (${visCleanSql}) LIKE '%粉%' OR (${visCleanSql}) LIKE '%紫%' OR (${visCleanSql}) LIKE '%薰衣草%' OR (${visCleanSql}) LIKE '%马卡龙%' THEN 1 ELSE 0 END) AS pink_purple_cnt`;
    const univExpr = caps.hasTransferability ? "SUM(CASE WHEN LOWER(COALESCE(transferability,'')) = 'universal' THEN 1 ELSE 0 END) AS univ_cnt" : '0 AS univ_cnt';
    const archListExpr = caps.hasArchetype
      ? "GROUP_CONCAT(DISTINCT CASE WHEN archetype NOT IN ('editorial_freeform','hero_statement','evidence_showcase') THEN archetype ELSE NULL END) AS structured_archs"
      : "'' AS structured_archs";
    const severeDefectExclude = caps.hasVisualTraits
      ? "AND COALESCE(visual_traits,'') NOT LIKE '%乱码%' AND COALESCE(visual_traits,'') NOT LIKE '%文字重叠%'"
      : '';

    const deckRows = db.prepare(`
      SELECT
        ${dhCol} AS deck_hash,
        ${caps.hasFileName ? 'MIN(file_name) AS file_name' : "'' AS file_name"},
        ${caps.hasBusinessTopic ? "GROUP_CONCAT(business_topic, '||') AS topics_all" : "'' AS topics_all"},
        COUNT(*) AS c3_cnt,
        SUM(CASE WHEN ${caps.tierCol} >= 4 THEN 1 ELSE 0 END) AS c4_cnt,
        ROUND(AVG(${caps.tierCol}), 2) AS avg_stars,
        SUM(${lightExpr}) AS light_cnt,
        SUM(${darkExpr}) AS dark_cnt,
        ${borderedExpr},
        SUM(${tableExpr}) AS table_cnt,
        SUM(${photoExpr}) AS photo_cnt,
        SUM(${diagExpr}) AS diag_cnt,
        ${univExpr},
        ${archListExpr},
        ${warmRedCntExpr},
        ${coolBlueCntExpr},
        ${greenCntExpr},
        ${beigeCntExpr},
        ${pinkPurpleCntExpr}
      FROM ${tbl}
      WHERE ${contentPageClause} AND ${caps.tierCol} >= 3 ${hygieneSql} ${severeDefectExclude}
      GROUP BY ${dhCol}
      HAVING c3_cnt >= 2
    `).all();

    const excludeSet = new Set([
      ...(excludeDeckHashes || []).map((s) => String(s).trim()),
      ...(resolvedAnchor ? [resolvedAnchor] : []),
      ...inheritedHashes,
    ]);
    const activeScenario = detectScenario(`${scenario || ''} ${styleQuery}`, scenario);
    // Universal sub-domain cue terms from anchor filename (plus recurring >=2x title tokens, never 1 stray mention like "小红书")
    const anchorFn = String(anchorShell?.fileName || '');
    const titleList = contentPages.map((p) => String(p?.title || ''));
    const SUB_DOMAIN_TOKENS = [
      '年会', '晚宴', '盛典', '团拜', '迎新', '新春', '尾牙', '联欢', '庆典', '周年', '答谢', '团建',
      '发布会', '峰会', '论坛', '展会', '嘉年华', '游园', '快闪',
      '小红书', '抖音', '电商', '招商', '种草', '传播', '整合营销', '品牌',
      '总结', '复盘', '汇报', '述职', '规划', '融资', '路演', 'BP',
    ].filter((tok) => anchorFn.includes(tok) || titleList.filter((t) => t.includes(tok)).length >= 2);
    const totalCleanDecks = deckRows.length;
    // Tiny synthetic DB guard: if DB has < 2 multi-slide decks besides anchor, skip companion pooling gracefully
    if (totalCleanDecks < 2 && inheritedCompanions.length === 0) {
      return emptyResult;
    }

    const enriched = [];
    for (const d of deckRows) {
      const dh = String(d.deck_hash || '').trim();
      if (!dh || excludeSet.has(dh)) continue;
      const c3 = Number(d.c3_cnt || 0);
      const c4 = Number(d.c4_cnt || 0);
      const lightCnt = Number(d.light_cnt || 0);
      const darkCnt = Number(d.dark_cnt || 0);
      const deckPolarity = lightCnt === 0 && darkCnt === 0 ? null : (lightCnt >= darkCnt ? 'light' : 'dark');
      // ADR-061: Strict 7-family hue classification matching `recsys.mjs` exact enum names
      const warmRatio = c3 > 0 ? Number(d.warm_red_cnt || 0) / c3 : 0;
      const blueRatio = c3 > 0 ? Number(d.cool_blue_cnt || 0) / c3 : 0;
      const greenRatio = c3 > 0 ? Number(d.green_cnt || 0) / c3 : 0;
      const beigeRatio = c3 > 0 ? Number(d.beige_cnt || 0) / c3 : 0;
      const pinkRatio = c3 > 0 ? Number(d.pink_purple_cnt || 0) / c3 : 0;
      let deckHue = null;
      let huePurity = 0.7;
      if (beigeRatio >= 0.35 && beigeRatio >= warmRatio && beigeRatio >= blueRatio && beigeRatio >= greenRatio) {
        deckHue = 'warm_neutral_beige';
        huePurity = beigeRatio;
      } else if (pinkRatio >= 0.35 && pinkRatio >= warmRatio && pinkRatio >= blueRatio && pinkRatio >= greenRatio) {
        deckHue = 'pastel_pink_purple';
        huePurity = pinkRatio;
      } else if (warmRatio >= 0.45 && warmRatio >= (blueRatio + greenRatio) * 1.25) {
        deckHue = 'warm_red_gold';
        huePurity = warmRatio;
      } else if (blueRatio >= 0.45 && blueRatio >= (warmRatio + greenRatio) * 1.25) {
        deckHue = 'cool_blue_cyan';
        huePurity = blueRatio;
      } else if (greenRatio >= 0.45 && greenRatio >= (warmRatio + blueRatio) * 1.25) {
        deckHue = 'fresh_green_teal';
        huePurity = greenRatio;
      } else if (deckPolarity === 'dark') {
        deckHue = 'dark_neon_tech';
      } else if (warmRatio < 0.25 && blueRatio < 0.25 && greenRatio < 0.25 && beigeRatio < 0.25 && pinkRatio < 0.25) {
        deckHue = 'neutral_mono';
      }
      const deckChrome = lightCnt > 0 && Number(d.bordered_cnt || 0) >= lightCnt * 0.45 ? 'bordered' : null;
      const archSet = new Set(String(d.structured_archs || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
      const fn = String(d.file_name || '');
      const topicsAll = String(d.topics_all || '');
      const topicsCsv = [...new Set(topicsAll.split('||').filter(Boolean))].join(',');
      const domainHay = fn || topicsCsv;
      const scen = activeScenario && (fn || topicsAll)
        ? scoreDeckScenarioDominance(topicsAll, fn, activeScenario.id)
        : { affinity: 0.5, targetHits: 0, competingScenario: null };
      const subHits = SUB_DOMAIN_TOKENS.reduce((acc, tok) => acc + (domainHay.includes(tok) ? 1 : 0), 0);
      const isPptx = /\.pptx$/i.test(fn);
      const univRatio = c3 > 0 ? Number(d.univ_cnt || 0) / c3 : 0;
      const displayFileName = fn || (topicsCsv ? topicsCsv.split(',')[0].trim() : '');
      enriched.push({
        deckHash: dh,
        fileName: displayFileName,
        c3Cnt: c3,
        c4Cnt: c4,
        avgStars: Number(d.avg_stars || 3),
        polarity: deckPolarity,
        hueFamily: deckHue,
        huePurity,
        chromeFamily: deckChrome,
        tableCnt: Number(d.table_cnt || 0),
        photoCnt: Number(d.photo_cnt || 0),
        diagCnt: Number(d.diag_cnt || 0),
        archSet,
        scen,
        subHits,
        isPptx,
        univRatio,
      });
    }

    const pickPrimaryGap = (gapNeeds) => {
      const candidates = [];
      if (gapNeeds.photoSplits) candidates.push({ key: 'photoSplits', weight: demand.photoSplitsCount });
      if (gapNeeds.tables) candidates.push({ key: 'tables', weight: demand.tablesCount * 1.4 });
      if (gapNeeds.archetypes.size > 0) {
        let uncoveredDiagPages = 0;
        for (const a of gapNeeds.archetypes) uncoveredDiagPages += Number(demand.diagramArchPageCounts?.[a] || 1);
        candidates.push({ key: 'diagrams', weight: uncoveredDiagPages * 1.15 });
      }
      if (gapNeeds.depth) candidates.push({ key: 'depth', weight: 1.5 });
      candidates.sort((a, b) => b.weight - a.weight);
      return candidates[0]?.key || null;
    };

    const scoreDeckForGap = (d, gapNeeds, primaryGap, lockPol, lockHue) => {
      // 1. Visual harmony (polarity strong preference + purity-weighted hue + chrome match)
      let visual = 0;
      if (lockPol && d.polarity) {
        if (d.polarity === lockPol) visual += 26;
        else visual -= 38;
      }
      const hueRel = isHueCompatible(d.hueFamily, lockHue, lockPol);
      if (hueRel === 'exact') visual += 12 + 10 * Math.min(1, (d.huePurity || 0.6) / 0.75);
      else if (hueRel === 'compatible') visual += 10;
      else if (hueRel === 'clash') visual -= 20;
      if (targetChromeFamily && d.chromeFamily && d.chromeFamily === targetChromeFamily) visual += 10;

      // 2. Specialist-first gap supply: score the active primaryGap cleanly (0..28) + small synergy (+0..7)
      let primarySupply = 0;
      let secondarySynergy = 0;
      const covered = [];
      const tblScore = gapNeeds.tables && d.tableCnt >= 1 ? Math.min(28, d.tableCnt * 6) : 0;
      const phScore = gapNeeds.photoSplits && d.photoCnt >= 2 ? Math.min(28, d.photoCnt * 2.0) : 0;
      let diagScore = 0;
      if (gapNeeds.archetypes.size > 0) {
        let archHits = 0;
        for (const a of gapNeeds.archetypes) if (d.archSet.has(a)) archHits++;
        // Require multi-slide diagram depth (`diagCnt >= 3` or `archHits >= 2`) to earn a Companion Deck slot;
        // 1-2 slide single-diagram decks stay reserved for the calibrated Rare-Diagram Escape Hatch.
        if (archHits > 0 && (d.diagCnt >= 3 || archHits >= 2)) {
          diagScore = Math.min(28, archHits * 12 + Math.min(8, d.diagCnt * 0.8));
        }
      }
      const depthScore = gapNeeds.depth && d.diagCnt >= 3 ? Math.min(26, d.diagCnt * 1.8 + d.archSet.size * 3) : 0;
      if (primaryGap === 'tables') {
        primarySupply = tblScore;
        secondarySynergy = Math.min(7, (phScore + diagScore) * 0.15);
      } else if (primaryGap === 'photoSplits') {
        primarySupply = phScore;
        secondarySynergy = Math.min(7, (tblScore + diagScore) * 0.15);
      } else if (primaryGap === 'diagrams') {
        primarySupply = diagScore;
        secondarySynergy = Math.min(7, (tblScore + phScore) * 0.15);
      } else if (primaryGap === 'depth') {
        primarySupply = depthScore;
        secondarySynergy = Math.min(7, (tblScore + phScore + diagScore) * 0.15);
      }
      if (primarySupply === 0) return { score: -999, covered };
      if (tblScore > 0) covered.push('tables');
      if (phScore > 0) covered.push('photoSplits');
      if (diagScore > 0) covered.push('diagrams');
      if (covered.length === 0 && depthScore > 0) covered.push('diagrams');

      const craft = Math.min(20, d.avgStars * 4.0 + Math.min(8, (d.c4Cnt * 1.5 / Math.max(1, d.c3Cnt)) * 8));
      // 3. Soft scenario + sub-domain affinity (never hard filter, so pitch/dark/niche decks thrive!)
      let scenBoost = 0;
      if (activeScenario) {
        if (d.scen.targetHits > 0 && !d.scen.competingScenario) scenBoost += 12 * d.scen.affinity;
        else if (d.scen.competingScenario) scenBoost -= d.univRatio >= 0.4 ? 4 : 14;
      }
      if (d.subHits > 0 && !d.scen.competingScenario) scenBoost += Math.min(18, d.subHits * 7);
      const editBonus = d.isPptx ? 5 : 0;
      const depthBonus = Math.min(6, Math.log2(1 + d.c3Cnt) * 1.5);
      return { score: Number((visual + primarySupply + secondarySynergy + craft + scenBoost + editBonus + depthBonus).toFixed(2)), covered };
    };

    const pickedCompanions = [...inheritedCompanions];
    const pickedHashes = new Set(pickedCompanions.map((c) => c.deckHash));
    const gapState = {
      tables: uncoveredTables && !pickedCompanions.some((c) => (c.tableCnt || 0) >= 2),
      photoSplits: uncoveredPhotoSplits && !pickedCompanions.some((c) => (c.photoCnt || 0) >= 3),
      archetypes: new Set(uncoveredArchetypes),
      depth: depthShortfall && pickedCompanions.length === 0,
    };
    let lockPol = targetPolarity;
    let lockHue = targetHueFamily;

    for (let step = 0; step < maxNewCompanions; step++) {
      const primaryGap = pickPrimaryGap(gapState);
      if (!primaryGap) break;
      let best = null;
      let bestEval = { score: -999, covered: [] };
      for (const d of enriched) {
        if (pickedHashes.has(d.deckHash)) continue;
        const ev = scoreDeckForGap(d, gapState, primaryGap, lockPol, lockHue);
        if (ev.score > bestEval.score) {
          best = d;
          bestEval = ev;
        }
      }
      if (!best || bestEval.score < 12) break;
      pickedHashes.add(best.deckHash);
      pickedCompanions.push({
        deckHash: best.deckHash,
        fileName: best.fileName,
        polarity: best.polarity,
        hueFamily: best.hueFamily,
        avgStars: best.avgStars,
        tableCnt: best.tableCnt,
        photoCnt: best.photoCnt,
        diagCnt: best.diagCnt,
        bucketsCovered: bestEval.covered,
        score: bestEval.score,
      });
      // Lock Companion #2/#3 polarity+hue to Companion #1 when no anchor/tone existed (client_vi / no_anchor guard!)
      if (!lockPol && best.polarity) lockPol = best.polarity;
      if (!lockHue && best.hueFamily && !(lockPol === 'light' && best.hueFamily === 'dark_neon_tech')) {
        lockHue = best.hueFamily;
      }
      if (primaryGap === 'tables' || best.tableCnt >= Math.max(3, Math.min(6, demand.tablesCount))) gapState.tables = false;
      if (primaryGap === 'photoSplits' || best.photoCnt >= Math.max(4, Math.min(10, demand.photoSplitsCount))) gapState.photoSplits = false;
      if (primaryGap === 'depth') gapState.depth = false;
      for (const a of best.archSet) gapState.archetypes.delete(a);
    }

    const poolHashes = [...new Set([resolvedAnchor, ...pickedCompanions.map((c) => c.deckHash)].filter(Boolean))];
    return {
      mode,
      anchorDeckHash: resolvedAnchor,
      companionDecks: pickedCompanions,
      poolHashes,
      contentPolarity: lockPol,
      contentHueFamily: lockHue,
      contentChromeFamily: targetChromeFamily,
      demand,
      anchorCoverage: { tables: anchorCoverage.tables, photoSplits: anchorCoverage.photoSplits, archetypes: [...anchorCoverage.archetypes], distinctCleanBodyCount: anchorCoverage.distinctCleanBodyCount },
    };
  } finally {
    db.close();
  }
}

/**
 * Calibrated structural adequacy check for Pass-1 core-pool top candidate (ADR-045 + ADR-061).
 * Honors `event_rundown <-> process_pipeline/milestone_roadmap/swimlane_gantt`, 0-img tables,
 * `round11` photo-split gameplay cards, and blocks scenic `editorial_freeform`/`kpi_scorecard`
 * hijacks on specialized vector diagram pages (`funnel`/`cycle`/`hierarchy`).
 */
export function isCandidateStructurallyAdequate(cand, {
  effectiveArchetype = null,
  diagramFamily = null,
  usesTable = false,
  targetImages = undefined,
} = {}) {
  if (!cand) return false;
  if (hasSevereDefect(cand)) return false;
  const bd = cand.scoreBreakdown || {};
  const gate = typeof bd.gate === 'number' ? bd.gate : 1;
  const struct = typeof bd.struct === 'number' ? bd.struct : 60;
  if (gate < 0.72) return false;

  const candArch = String(cand.archetype || '').trim().toLowerCase();
  const reqArch = String(effectiveArchetype || '').trim().toLowerCase();
  const reqDiag = String(diagramFamily || '').trim().toLowerCase();
  const candDiag = String(cand.diagramFamily || cand.diagram_family || '').trim().toLowerCase();
  const imgs = typeof cand.imageSlots === 'number' ? cand.imageSlots : 0;

  if (usesTable) {
    if (!isTabularCandidateRow({ ...cand, capacity_tier: cand.capacityTier, raw_layout: cand.rawLayout, raw_title: cand.businessTopic })) {
      return false;
    }
    // ADR-061: Resolve L339 vs L615 self-contradiction — clean 0-image tables are always structurally adequate for `usesTable` pages!
    return struct >= 50;
  }

  const isStrictDiagramRequest =
    SPECIALIZED_VECTOR_ARCHETYPES.has(reqArch) ||
    ['funnel', 'cycle', 'hierarchy'].includes(reqDiag);

  if (typeof targetImages === 'number' && targetImages >= 1) {
    if (imgs === 0) {
      // Allow matching specialized vector diagrams (funnel/KFS/hierarchy/gantt) even when M1 tagged targetImages=1
      if (!(isStrictDiagramRequest && (candArch === reqArch || (reqDiag && candDiag === reqDiag)))) {
        return false;
      }
    }
    // Photo+text split pages (e.g. gameplay playbooks, case showcases, venue zones) map cleanly onto
    // structured `evidence_showcase` / `editorial_freeform` splits (preserves round11:273 when diagramFamily is omitted!)
    if (!isStrictDiagramRequest && (candArch === 'evidence_showcase' || candArch === 'editorial_freeform') && Number(cand.score || 0) >= 60) {
      return true;
    }
  }
  if (targetImages === 0 && imgs > 0) {
    const isAnchorSideGraphic = Boolean(cand.fromAnchorDeck && imgs === 1 && (reqArch === 'event_rundown' || reqArch === 'hero_statement'));
    if (!isAnchorSideGraphic) return false;
  }

  // ADR-061: Block scenic `editorial_freeform` / `kpi_scorecard` slides from masquerading as specialized diagram layouts
  if (isStrictDiagramRequest && (candArch === 'editorial_freeform' || candArch === 'kpi_scorecard') && (!reqDiag || candDiag !== reqDiag)) {
    return false;
  }

  const crossCompat =
    (reqArch === 'event_rundown' && ['process_pipeline', 'milestone_roadmap', 'swimlane_gantt'].includes(candArch)) ||
    (reqArch === 'process_pipeline' && candArch === 'milestone_roadmap') ||
    (reqArch === 'comparison_table' && candArch === 'matrix_grid');
  const minStruct = crossCompat ? 44 : 58;
  return struct >= minStruct;
}

/**
 * Guard M1 `borrowedFrom` pass-through inside `cohesive_pool` / `inherit` modes so off-tone/off-hue
 * M1 strategy decks NEVER hijack Slot #1 over an adequate core-pool candidate.
 */
export function evaluateM1PassThroughInPool(m1Cand, {
  corePoolSet,
  targetPolarity = null,
  targetHueFamily = null,
  coreAdequate = false,
} = {}) {
  if (!m1Cand) return { action: 'drop' };
  const dh = String(m1Cand.deckHash || '');
  if (dh && corePoolSet?.has(dh)) return { action: 'keep_normal' };
  const candPol = m1Cand.tonePolarity || detectTonePolarityRich(m1Cand.toneChrome, m1Cand.background);
  if (targetPolarity && candPol && candPol !== targetPolarity) return { action: 'drop' };
  const candHue = detectHueFamilyFromVisualFields(m1Cand.background, m1Cand.toneChrome, m1Cand.visualTraits, m1Cand.rawVisual);
  if (isHueCompatible(candHue, targetHueFamily, targetPolarity) === 'clash') return { action: 'drop' };
  if (coreAdequate) return { action: 'demote_reference' };
  return { action: 'keep_normal' };
}

/**
 * Execute Pass-1 scoped cohesive-pool recall + calibrated Pass-2 Rare-Diagram / Pool-Exhaustion Escape Hatch
 * (preserving cross-page dedupe & `--keep` exclusions, ADR-045 + ADR-061).
 */
export function runCohesivePoolSearchForPage({
  dbPath,
  searchFn,
  page,
  pageSearchOpts,
  companionHashSet,
  effectiveArchetype,
  capacityTier,
  targetImages,
  effectiveTonePolarity,
  effectiveTargetHue = null,
  reselectFromUsed,
  limit,
  recallPool,
  excludeSlideIds,
  usedTopSlideIds = null,
  boardAppearanceCount = null,
  batchIntentRows = null,
  escapePages,
  escapeCap,
}) {
  const res = searchFn(dbPath, pageSearchOpts);
  let fullPool = [...(res.candidates || [])];
  for (const c of fullPool) {
    if (c.deckHash && companionHashSet.has(c.deckHash)) c.fromCompanionDeck = true;
  }
  const adequacySpec = {
    effectiveArchetype,
    diagramFamily: pageSearchOpts?.diagramFamily || null,
    usesTable: Boolean(page.topology?.usesTable === true || capacityTier === 'tabular' || effectiveArchetype === 'event_rundown'),
    targetImages,
  };
  // On pure-table pages (`usesTable=true, targetImages=0`), promote clean 0-img tables from the pool
  // ahead of dark 1-img illustrated lists (e.g. anchor side-graphic rundowns) so multi-col tables win #1!
  if (adequacySpec.usesTable && targetImages === 0 && fullPool.length > 1) {
    const cleanTables = fullPool.filter((c) => isCandidateStructurallyAdequate(c, adequacySpec));
    if (cleanTables.length > 0 && !isCandidateStructurallyAdequate(fullPool[0], adequacySpec)) {
      const cleanSet = new Set(cleanTables.map((c) => c.slideId));
      fullPool = [...cleanTables, ...fullPool.filter((c) => !cleanSet.has(c.slideId))];
    }
  }

  // ADR-061: Non-group Rank-#1 dedupe inside cohesive pool — demote already-used Rank-#1 slides below fresh adequate peers
  if (usedTopSlideIds && usedTopSlideIds.size > 0 && fullPool.length > 1) {
    const freshAdequate = fullPool.filter((c) => !usedTopSlideIds.has(c.slideId) && isCandidateStructurallyAdequate(c, adequacySpec));
    if (freshAdequate.length > 0 && usedTopSlideIds.has(fullPool[0].slideId)) {
      const freshSet = new Set(freshAdequate.map((c) => c.slideId));
      fullPool = [...freshAdequate, ...fullPool.filter((c) => !freshSet.has(c.slideId))];
    }
  }

  const freshAdequateCount = fullPool.filter((c) =>
    isCandidateStructurallyAdequate(c, adequacySpec) &&
    (!boardAppearanceCount || (boardAppearanceCount.get(c.slideId) || 0) < 2) &&
    (!usedTopSlideIds || !usedTopSlideIds.has(c.slideId)),
  ).length;
  const coreAdequate = isCandidateStructurallyAdequate(fullPool[0], adequacySpec) && (!usedTopSlideIds || !usedTopSlideIds.has(fullPool[0]?.slideId));

  // Check if batchIntentRows offers a high-craft (>=4-star) same-tone canonical page-intent match missing from the pool (e.g. Brief Recap / KFS / ROADMAP)
  const intentRawTerms = expandQueryTerms(pageSearchOpts?.pageIntentQuery || '').rawTerms;
  const hasHighCraftIntentRow = Array.isArray(batchIntentRows) && batchIntentRows.some((r) => Number(r.stars || 0) >= 4);
  const hasCanonicalIntentMiss = Boolean(
    hasHighCraftIntentRow &&
    intentRawTerms.length > 0 &&
    !fullPool.some((c) => {
      const hay = `${c.rawTitle || ''} ${c.businessTopic || ''} ${c.diagramLabels || ''} ${c.rawLayout || ''}`.toLowerCase();
      return intentRawTerms.some((t) => hay.includes(t.toLowerCase()));
    }),
  );

  const poolExhaustedByRepeats = freshAdequateCount === 0 && fullPool.length > 0;
  const allowEscape =
    (reselectFromUsed && (!coreAdequate || fullPool.length < limit)) ||
    (!coreAdequate && (fullPool.length === 0 || poolExhaustedByRepeats || escapePages.length < escapeCap)) ||
    (hasCanonicalIntentMiss && escapePages.length < Math.max(escapeCap, 4));

  if (allowEscape) {
    const escExclude = [
      ...new Set([
        ...(excludeSlideIds || []),
        ...(usedTopSlideIds ? [...usedTopSlideIds] : []),
        ...fullPool.map((c) => c.slideId),
      ]),
    ];
    const escRes = searchFn(dbPath, {
      ...pageSearchOpts,
      deckScopeHashes: [],
      preloadedPoolRows: null,
      batchIntentRows: Array.isArray(batchIntentRows) ? batchIntentRows : null,
      relaxMmrDeckLock: false,
      strictTonePolarity: Boolean(effectiveTonePolarity),
      excludeSlideIds: escExclude,
      limit: recallPool,
    });
    const escCands = (escRes.candidates || []).filter((c) => {
      if (effectiveTonePolarity && c.tonePolarity && c.tonePolarity !== effectiveTonePolarity) return false;
      if (effectiveTargetHue) {
        const cHue = detectHueFamilyFromVisualFields(c.background, c.toneChrome, c.visualTraits, c.rawVisual);
        if (isHueCompatible(cHue, effectiveTargetHue, effectiveTonePolarity) === 'clash' && Number(c.stars || 0) < 4) return false;
      }
      return isCandidateStructurallyAdequate(c, adequacySpec) || (hasCanonicalIntentMiss && Number(c.stars || 0) >= 4 && (c.recallChannels || []).includes('page_intent'));
    });
    const topEsc = escCands.slice(0, !coreAdequate || poolExhaustedByRepeats ? 2 : 1);
    if (topEsc.length > 0) {
      const bestEsc = topEsc[0];
      const shouldPromote = !fullPool[0] || !coreAdequate || poolExhaustedByRepeats || reselectFromUsed || (hasCanonicalIntentMiss && Number(bestEsc.stars || 0) >= 4 && (bestEsc.recallChannels || []).includes('page_intent'));
      if (shouldPromote && (!coreAdequate || poolExhaustedByRepeats || reselectFromUsed || bestEsc.score >= (fullPool[0]?.score || 0) - 4)) {
        for (const ec of topEsc) ec.fromEscapeHatch = true;
        const escIds = new Set(topEsc.map((ec) => ec.slideId));
        if (!coreAdequate || poolExhaustedByRepeats) {
          fullPool = [...topEsc, ...fullPool.filter((c) => !escIds.has(c.slideId))];
          if (!reselectFromUsed) {
            const pid = page.pageId || `p${String(page.slideIndex).padStart(2, '0')}`;
            if (!escapePages.includes(pid)) escapePages.push(pid);
          }
        } else {
          // Canonical intent match joins Slot #2 (or #1 if decisively stronger) while preserving pool cohesion
          if (bestEsc.score >= (fullPool[0]?.score || 0) + 5) {
            fullPool = [bestEsc, ...fullPool.filter((c) => c.slideId !== bestEsc.slideId)];
          } else {
            const rest = fullPool.filter((c) => c.slideId !== bestEsc.slideId);
            rest.splice(Math.min(1, rest.length), 0, bestEsc);
            fullPool = rest;
          }
          if (!reselectFromUsed) {
            const pid = page.pageId || `p${String(page.slideIndex).padStart(2, '0')}`;
            if (!escapePages.includes(pid)) escapePages.push(pid);
          }
        }
      }
    }
  }
  return { fullPool, coreAdequate };
}

/**
 * Render a compact visual-pool summary banner for `selection_board.html`.
 */
export function formatCohesivePoolBannerHtml(cohesivePool, escFn, locale = 'zh') {
  if (!cohesivePool || cohesivePool.mode === 'direct' || !Array.isArray(cohesivePool.poolHashes) || cohesivePool.poolHashes.length === 0) {
    return '';
  }
  const esc = escFn || ((s) => String(s ?? ''));
  const isEn = locale === 'en';
  const bucketLabel = isEn
    ? { tables: 'Tables', photoSplits: 'Visual/Case Splits', diagrams: 'Diagrams' }
    : { tables: '多列表格', photoSplits: '图文玩法/案例', diagrams: '结构图谱' };
  const chips = [];
  if (cohesivePool.anchorDeckHash) {
    chips.push(`<span class="pool-chip anchor">${isEn ? 'Anchor Shell' : '主套壳'} · ${esc(cohesivePool.anchorDeckHash.slice(0, 8))}</span>`);
  }
  for (const c of cohesivePool.companionDecks || []) {
    const cleanName = String(c.fileName || c.deckHash.slice(0, 8)).replace(/\.(pptx|pdf)$/i, '');
    const roles = (c.bucketsCovered || []).map((b) => bucketLabel[b] || b).join('/');
    chips.push(`<span class="pool-chip comp">${isEn ? 'Partner' : '同系搭档'}（${esc(roles || (isEn ? 'Complementary' : '互补'))}）· ${esc(cleanName.slice(0, 22))}${cleanName.length > 22 ? '…' : ''}</span>`);
  }
  const escCnt = Array.isArray(cohesivePool.escapePages) ? cohesivePool.escapePages.length : 0;
  if (escCnt > 0) {
    chips.push(`<span class="pool-chip esc">${isEn ? `Specialty Escape (${escCnt}p)` : `稀缺图谱借调 ${escCnt} 页`}</span>`);
  }
  return `<div class="pool-bar"><b>${isEn ? `Cohesive Pool (${cohesivePool.poolHashes.length} decks)` : `同系选版池（${cohesivePool.poolHashes.length} 套）`}</b>${chips.join('')}</div>`;
}

/**
 * ADR-048 Tier-3 Fallback: Synthesize visually cohesive Cover + Section + Ending shells
 * clustered by `tonePolarity + hueFamily` when querying a legacy flat trial DB without `deck_hash`/`deck_cluster_id`.
 */
export function synthesizeToneClusteredShells(db, caps, selectCols, formatRow, {
  scenario = null,
  styleQuery = '',
  visualQuery = '',
  minShellStars = 3,
  limit = 3,
  excludeDeckHashes = [],
  hygieneSql = '',
} = {}) {
  const combinedStyleText = [styleQuery, visualQuery].filter(Boolean).join(' ');
  const { rawTerms, expandedTerms } = expandQueryTerms(combinedStyleText);
  const activeScenario = detectScenario(`${scenario || ''} ${combinedStyleText}`, scenario);
  const excludeSet = new Set((excludeDeckHashes || []).map((s) => String(s).trim()));
  const rows = db.prepare(`
    SELECT ${selectCols.join(', ')}
    FROM ${caps.tableName}
    WHERE page_type IN ('封面','cover','目录','agenda','toc','章节页','过渡页','section','封底','致谢','ending')
      AND ${caps.tierCol} >= ? ${hygieneSql}
    ORDER BY ${caps.tierCol} DESC
    LIMIT 1200
  `).all(Math.max(1, Math.min(4, Number(minShellStars) || 3)));

  const clusters = new Map();
  for (const r of rows) {
    const pol = detectTonePolarityRich(r.tone_chrome, r.background) || 'light';
    const hue = detectHueFamilyFromVisualFields(r.background, r.tone_chrome, r.visual_traits, r.raw_visual) || 'neutral_mono';
    const key = `cluster_${pol}_${hue}`;
    if (!clusters.has(key)) clusters.set(key, { key, pol, hue, cover: [], agenda: [], section: [], ending: [] });
    const c = clusters.get(key);
    const pt = String(r.page_type || '').trim().toLowerCase();
    if (pt === '封面' || pt === 'cover') c.cover.push(r);
    else if (pt === '目录' || pt === 'agenda' || pt === 'toc') c.agenda.push(r);
    else if (pt === '章节页' || pt === '过渡页' || pt === 'section') c.section.push(r);
    else if (pt === '封底' || pt === '致谢' || pt === 'ending') c.ending.push(r);
  }

  const scoreSlide = (r) => {
    const blob = [r.visual_traits, r.background, r.raw_visual, r.tone_chrome, r.business_topic].filter(Boolean).join(' ').toLowerCase();
    let s = Number(r.stars || 3) * 8;
    for (const t of rawTerms) if (blob.includes(t.toLowerCase())) s += 12;
    for (const t of expandedTerms) if (blob.includes(t.toLowerCase())) s += 3;
    if (activeScenario) {
      const sc = scoreScenarioAffinity(blob, activeScenario.id);
      if (sc.targetHits > 0) s += 10 * sc.affinity;
    }
    return s;
  };
  const pickBest = (arr) => (arr.length ? [...arr].sort((a, b) => scoreSlide(b) - scoreSlide(a))[0] : null);
  const allEndings = [...clusters.values()].flatMap((c) => c.ending);
  const scored = [];
  for (const c of clusters.values()) {
    if (excludeSet.has(c.key)) continue;
    const cover = pickBest(c.cover);
    const section = pickBest(c.section);
    const ending = pickBest(c.ending) || pickBest(allEndings.filter((e) => (detectTonePolarityRich(e.tone_chrome, e.background) || 'light') === c.pol)) || pickBest(allEndings);
    const agenda = pickBest(c.agenda);
    if (!cover || !section || !ending) continue;
    const avgShellStars = Number(((Number(cover.stars || 3) + Number(section.stars || 3) + Number(ending.stars || 3)) / 3).toFixed(2));
    const totalScore = Number(((scoreSlide(cover) * 0.55 + scoreSlide(section) * 0.25 + scoreSlide(ending) * 0.2)).toFixed(2));
    scored.push({
      deckHash: c.key,
      shortHash: c.key,
      fileName: '',
      syntheticCluster: true,
      totalPages: c.cover.length + c.section.length + c.ending.length + c.agenda.length,
      usableContentCount: 0,
      avgShellStars,
      maxCoverStar: Number(cover.stars || 3),
      hasAgenda: Boolean(agenda),
      score: totalScore,
      slides: {
        cover: formatRow(cover),
        ...(agenda ? { agenda: formatRow(agenda) } : {}),
        section: formatRow(section),
        ending: formatRow(ending),
      },
    });
  }
  scored.sort((a, b) => b.score - a.score || b.avgShellStars - a.avgShellStars);
  const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'];
  return {
    ok: true,
    syntheticClusterFallback: true,
    detectedScenario: activeScenario ? { id: activeScenario.id, label: activeScenario.label } : null,
    styleQuery: combinedStyleText || null,
    totalEligibleDecks: scored.length,
    shells: scored.slice(0, Math.max(1, Math.min(18, Number(limit) || 3))).map((s, idx) => ({ shellLabel: letters[idx] || String(idx + 1), ...s })),
  };
}

export function lookupSyntheticToneClusterShell(db, caps, selectCols, formatRow, clusterToken) {
  const res = synthesizeToneClusteredShells(db, caps, selectCols, formatRow, { limit: 12 });
  const hit = (res.shells || []).find((s) => s.deckHash === clusterToken || s.deckHash.startsWith(clusterToken));
  if (!hit) return null;
  return {
    deckHash: hit.deckHash,
    shortHash: hit.shortHash,
    fileName: '',
    syntheticCluster: true,
    cover: hit.slides.cover || null,
    agenda: hit.slides.agenda || null,
    section: hit.slides.section || null,
    ending: hit.slides.ending || null,
  };
}
