/**
 * M2 Art Direction & Million-Scale Template Provider Module (v1.0.0).
 * Strictly isolated: zero imports from m0-intake, m1-strategy, or m3-capsule.
 */

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assignSharedLayoutGroups, VALID_V3_ARCHETYPES, VALID_V3_DIAGRAM_FAMILIES } from '../../../pptx-core/index.mjs';
import {
  buildBatchPageIntentRowMap,
  cleanupPreviewCache,
  downloadPreviewsWithConcurrency,
  extractPageIntentTerms,
  openSharedSearchContext,
  preloadCohesivePoolRows,
  searchSlidesV2,
  searchDecks,
  deckOutline,
  lookupSlideById,
  lookupDeckShellSlides,
  searchVisualShellsV2,
  composeVisualShellsByDecks,
  syncIndexStreaming,
  probeIndexCapabilities,
  loadCustomProvider,
} from './sqlite-v2.mjs';
import { printProviderCliHelp } from '../shared/cli-help.mjs';
import { createPublicTrialProvider, hasMountedCustomProvider, isPublicTrialDisabled, isPublicTrialForced, readTrialCacheInfo, resolveDefaultDbPath, syncPublicTrialIndex } from '../shared/public-trial.mjs';
import { checkSkillUpdate } from '../shared/updater.mjs';
import { detectDeliverableLocale, getBoardLocaleStrings } from '../shared/assets-summary.mjs';
import { extractBrandTokensFromDeckNames, hasMismatchedNamedFramework } from '../shared/governance-rules.mjs';
import {
  clientWantsPlatformMediaSalesKit,
  detectIndustryVertical,
  scoreIndustryVerticalAffinity,
} from '../shared/industry-vertical.mjs';
import {
  buildLabeledRowGridPng,
  encodeCompressedBoardThumbnails,
  encodeCompressedBoardThumbnailsSync,
  sampleShellPaletteFromPng,
} from '../vision/compare.mjs';
import {
  buildCjkBigramFtsIndex,
  detectHueFamilyFromVisualFields,
  estimateSlotCapacity,
  extractChromeFamily,
  hasSevereDefect,
  isPhotoDumpSlide,
  isPhysicallyBrokenSlide,
  loadObjectiveItemQualityMap,
  recordObjectiveItemFeedback,
  resolveStyleProfile,
  toCjkBigramText,
} from './recsys.mjs';
import {
  buildCohesiveCompanionPool,
  evaluateM1PassThroughInPool,
  formatCohesivePoolBannerHtml,
  resolveSelectionScopeMode,
  runCohesivePoolSearchForPage,
} from './companion-pool.mjs';

export { assignSharedLayoutGroups };
export * from './sqlite-v2.mjs';
export * from './recsys.mjs';
export * from './companion-pool.mjs';

/**
 * ADR-025: Deterministic M1 -> M2 structural intent normalizer.
 * Converts English/Chinese `logicType`, custom `topology` patterns (`timeline_table`, `four_stage_progression`,
 * `split_two_column`, `three_zone_flow`, `split_primary_alt`, etc.) and `pageType`/`pageRole` into exact
 * canonical `{ archetype, diagramFamily, capacityTier, minTextSlots, inferredKeywords }` so M2's structural
 * factor NEVER degrades even when M1 omits `archetype` or writes Chinese `logicType`.
 */
export function normalizePageStructuralIntent(page = {}) {
  const pType = String(page.pageType || 'content').trim().toLowerCase();
  const role = String(page.pageRole || '').trim();
  const rawLogic = String(page.logicType || '').trim().toLowerCase();
  const rawVisualRel = String(page.visualRelation || '').trim().toLowerCase();
  const topo = page.topology && typeof page.topology === 'object' ? page.topology : {};
  const pat = String(topo.pattern || '').trim().toLowerCase();
  const cols = Number(topo.columns || 0);
  const cards = Number(topo.cardCount || topo.nodeCount || 0);
  const rows = Number(topo.rowCount || 0);

  const rawArchetype = page.archetype ? String(page.archetype).trim() : null;
  const rawDiagram = page.diagramFamily ? String(page.diagramFamily).trim() : null;
  let archetype = rawArchetype && VALID_V3_ARCHETYPES.has(rawArchetype) ? rawArchetype : null;
  let diagramFamily = rawDiagram && VALID_V3_DIAGRAM_FAMILIES.has(rawDiagram) ? rawDiagram : null;
  let capacityTier = page.capacityTier ? String(page.capacityTier).trim() : (topo.usesTable ? 'tabular' : null);
  let minTextSlots = typeof page.minTextSlots === 'number' ? page.minTextSlots : undefined;

  const inferHint = `${pat} ${rawLogic} ${rawVisualRel} ${!archetype && rawArchetype ? rawArchetype.toLowerCase() : ''} ${!diagramFamily && rawDiagram ? rawDiagram.toLowerCase() : ''}`;

  if (!archetype) {
    if (pType === 'cover' || pType === 'section' || pType === 'ending') {
      archetype = 'hero_statement';
    } else if (pType === 'agenda' || pType === 'toc') {
      archetype = cards >= 4 || cols >= 4 ? 'process_pipeline' : 'hero_statement';
    } else if (
      /timeline|rundown|schedule|gantt|时序|时间轴|日程|流程总表/.test(`${inferHint} ${page.title || ''}`) ||
      (topo.usesTable && rows >= 4)
    ) {
      archetype = 'event_rundown';
      diagramFamily = diagramFamily || 'timeline';
      if (!capacityTier && topo.usesTable !== false) capacityTier = 'tabular';
    } else if (/comparison|compare|vs|contrast|对比|双案|平替|备选|primary_alt/.test(inferHint)) {
      archetype = 'comparison_table';
      diagramFamily = diagramFamily || 'comparison';
    } else if (/funnel|漏斗|转化/.test(inferHint)) {
      archetype = 'funnel_flow';
      diagramFamily = diagramFamily || 'funnel';
    } else if (/cycle|loop|flywheel|循环|闭环|飞轮/.test(inferHint)) {
      archetype = 'ecosystem_flow';
      diagramFamily = diagramFamily || 'cycle';
    } else if (/process|flow|step|stage|progression|流程|步骤|递进|阶段|动线/.test(inferHint)) {
      archetype = 'process_pipeline';
      diagramFamily = diagramFamily || 'flow';
    } else if (/matrix|grid|parallel|card|column|pillar|并列|矩阵|多维|三栏|四栏/.test(inferHint)) {
      archetype = 'matrix_grid';
      diagramFamily = diagramFamily || 'matrix';
    } else if (/hierarchy|layer|总分|层级|金字塔|架构/.test(inferHint)) {
      archetype = 'layered_architecture';
      diagramFamily = diagramFamily || 'hierarchy';
    } else if (role === '内容示例' || role === '案例展示' || /gallery|showcase/.test(inferHint)) {
      archetype = 'evidence_showcase';
    } else if (cols >= 2 || cards >= 3) {
      archetype = 'matrix_grid';
    }
  }

  if (!capacityTier) {
    if (topo.density === 'high' || rows >= 5 || cards >= 5) capacityTier = 'dense';
    else if (topo.density === 'low') capacityTier = 'compact';
  }
  if (minTextSlots === undefined && pType === 'content' && cards >= 3) {
    minTextSlots = Math.min(8, cards + 1);
  }

  const kwList = [];
  if (Array.isArray(page.keywords)) kwList.push(...page.keywords.filter(Boolean));
  else if (typeof page.keywords === 'string' && page.keywords.trim()) kwList.push(page.keywords.trim());
  if (page.styleQuery) kwList.push(String(page.styleQuery));
  if (page.visualRelation) kwList.push(String(page.visualRelation));
  if (rawLogic && !/^(parallel|process|comparison|timeline|hierarchy)$/.test(rawLogic)) kwList.push(rawLogic);
  if (page.title) kwList.push(String(page.title));

  return {
    archetype,
    diagramFamily,
    capacityTier,
    minTextSlots,
    inferredKeywords: kwList.join(' ').trim(),
  };
}

function parseArgs(argv) {
  const cmd = argv[0] || 'help';
  /** @type {Record<string, string | boolean>} */
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      flags.help = true;
      continue;
    }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--') || next === '-h') flags[key] = true;
      else { flags[key] = next; i++; }
    }
  }
  return { cmd, flags };
}

function defaultCacheDir() {
  return path.join(os.homedir(), '.yuanmou-ppt', 'preview-cache');
}

function resolveTargetImagesCount(page) {
  if (!page || typeof page !== 'object') return undefined;
  const raw = page.imageSlotsNeeded !== undefined ? page.imageSlotsNeeded : page.targetImages;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw));
  if (Array.isArray(raw)) return raw.length;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) return Number(raw.trim());
  return undefined;
}

const htmlEsc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * ADR-061: Detect M1 <-> M2 index channel mismatch (e.g. M1 generated 64-char SHA-256 deck hashes
 * from a full local/mounted library while M2 was invoked with `--public-trial` against an anonymous
 * `deck_cluster_id` DB). Returns a clear actionable warning string or `null`.
 */
export function detectPlanDbMismatch(plan, caps, { forcePublicTrial = false, hasCustomProv = false } = {}) {
  if (!plan || !caps || !caps.isAnonymousCluster) return null;
  const planHashes = [];
  for (const bd of Array.isArray(plan.borrowedDecks) ? plan.borrowedDecks : []) {
    const h = typeof bd === 'string' ? bd : bd?.deckHash;
    if (h) planHashes.push(String(h).trim());
  }
  for (const p of Array.isArray(plan.pages) ? plan.pages : []) {
    if (p?.borrowedFrom?.deckHash) planHashes.push(String(p.borrowedFrom.deckHash).trim());
  }
  const sha64Count = planHashes.filter((h) => /^[a-f0-9]{64}$/i.test(h)).length;
  if (sha64Count === 0) return null;
  if (forcePublicTrial && hasCustomProv) {
    return `PLAN_DB_MISMATCH: pages.json 引用了 ${sha64Count} 条 64 位 SHA-256 方案哈希，但当前 M2 因显式传入 --public-trial / YUANMOU_PUBLIC_TRIAL=1 正在查询匿名化体验库（deck_cluster_id）。检测到本机已挂载本地扩展通道，请去掉 --public-trial 重跑，以解锁全量库与原页精准召回。`;
  }
  return `PLAN_DB_MISMATCH: pages.json 引用了 ${sha64Count} 条 64 位 SHA-256 方案哈希，但当前 M2 正在查询匿名化体验库（deck_cluster_id），M1 借壳引用与原案哈希将无法命中，请确认 M1 与 M2 使用同一版式库通道。`;
}

/**
 * Generate a compact single-select HTML board (`selection_board.html`, ADR-027 + ADR-028):
 * - Locked Shell pages (`shellLocked: true`) render in-place as compact read-only bars (no re-selection needed).
 * - Unlocked content pages default to UNCHECKED (clicking a checked card unchecks it); unchecked pages are exported
 *   in `reselect: [...]` so M2 automatically re-searches ONLY those pages while preserving picked ones.
 * - Every candidate card surfaces its source deck filename (`fileName`) and `[同场景]` badge.
 */
export function buildSelectionBoardHtml(batchResults, opts = {}) {
  const boardDir = opts.boardOut ? path.dirname(path.resolve(opts.boardOut)) : null;
  const preselectedMap = opts.preselectedMap && typeof opts.preselectedMap === 'object' ? opts.preselectedMap : {};
  const esc = htmlEsc;
  const sampleTitles = (batchResults || []).slice(0, 8).map((p) => p?.title || '').join(' ');
  const locale = opts.locale || detectDeliverableLocale(opts.boardOut || '', sampleTitles);
  const L = getBoardLocaleStrings(locale);

  // ADR-060: Self-contained single-file HTML — collect unique candidate images by slideId and inline
  // compressed data URIs once into `const IMGS = {...}` (keeps `board_assets/` intact for Round-2 `--reselect-from`).
  let inlineImagesMap = opts.inlineImagesMap instanceof Map ? opts.inlineImagesMap : null;
  if (!inlineImagesMap && opts.inlineImages !== false) {
    const toCompress = [];
    for (const page of batchResults || []) {
      for (const c of page?.candidates || []) {
        if (!c?.slideId) continue;
        const absFromRel = boardDir && c.boardAssetRelPath ? path.resolve(boardDir, c.boardAssetRelPath) : null;
        const srcFile = (absFromRel && existsSync(absFromRel))
          ? absFromRel
          : (c.localPreviewPath && existsSync(c.localPreviewPath) ? c.localPreviewPath : null);
        if (srcFile) toCompress.push({ id: c.slideId, filePath: srcFile });
      }
    }
    if (toCompress.length > 0) {
      inlineImagesMap = encodeCompressedBoardThumbnailsSync(toCompress);
    }
  }
  const usedInlineImages = {};

  const zoomBtnLabel = locale === 'en' ? 'Zoom' : '放大';
  const browserTip = locale === 'en'
    ? 'Tip: Open this HTML in your default browser (Chrome / Safari / Edge) to select layouts & copy JSON — in-app previewers may disable interactive clicks.'
    : '提示：请用系统默认浏览器（如 Chrome / Safari / Edge）打开本页勾选并复制 JSON（客户端内置预览器可能禁交互或进入批注模式）。';
  const noscriptTip = locale === 'en'
    ? 'Interactive scripts are blocked in this previewer. Please open this file in your system default browser (Chrome / Safari / Edge) to select layouts.'
    : '当前预览环境已禁用脚本交互，无法勾选或复制选版 JSON。请改用系统默认浏览器（Chrome / Safari / Edge）打开本文件。';

  const resolveThumbHtml = (c, allowZoom = true) => {
    if (!c) return `<div class="noimg">${L.noImg}</div>`;
    const sid = String(c.slideId || '');
    const zoomBtn = allowZoom && sid
      ? `<button type="button" class="zbtn" title="${esc(zoomBtnLabel)}" onclick="event.preventDefault();event.stopPropagation();openZoom('${esc(sid)}')">${esc(zoomBtnLabel)}</button>`
      : '';
    if (inlineImagesMap && sid && inlineImagesMap.has(sid)) {
      usedInlineImages[sid] = inlineImagesMap.get(sid);
      return `<div class="th-wrap"><img class="th" data-sid="${esc(sid)}" loading="lazy" alt="${esc(sid)}">${zoomBtn}</div>`;
    }
    if (c.boardAssetRelPath) return `<div class="th-wrap"><img class="th" data-sid="${esc(sid)}" src="${esc(c.boardAssetRelPath)}" loading="lazy" alt="${esc(sid)}">${zoomBtn}</div>`;
    if (c.localPreviewPath) {
      const imgSrc = boardDir ? path.relative(boardDir, c.localPreviewPath).replace(/\\/g, '/') : c.localPreviewPath;
      return `<div class="th-wrap"><img class="th" data-sid="${esc(sid)}" src="${esc(imgSrc)}" loading="lazy" alt="${esc(sid)}">${zoomBtn}</div>`;
    }
    if (c.previewLocator && /^https?:\/\//i.test(c.previewLocator)) return `<div class="th-wrap"><img class="th" data-sid="${esc(sid)}" src="${esc(c.previewLocator)}" loading="lazy" alt="${esc(sid)}">${zoomBtn}</div>`;
    return `<div class="noimg">${L.noImgOffline}</div>`;
  };

  const renderCandidateCards = (candidates, radioName, dataMembers = '', preselectedSlideId = null) => {
    if (!candidates || candidates.length === 0) return '<div class="c"><em>Offline / No DB match</em></div>';
    return candidates
      .map((c) => {
        const badge = c.precompiledIr ? '<span class="ir">IR</span>' : '';
        const imgSlots = typeof c.imageSlots === 'number' ? c.imageSlots : 0;
        const slotBadge = imgSlots === 0 ? `<span class="vec">${L.vecBadge}</span>` : `<span class="pic">${L.picBadge(imgSlots)}</span>`;
        const trText = c.transferabilityLabel ? `${c.transferability}/5 (${c.transferabilityLabel})` : `${c.transferability}/5`;
        const trBadge = c.transferability ? `<span class="tr">${L.trLabel} ${esc(trText)}</span>` : '';
        const thumbHtml = resolveThumbHtml(c);
        const memAttr = dataMembers ? ` data-members="${esc(dataMembers)}"` : '';
        const bd = c.scoreBreakdown;
        const scoreTag = bd ? `<span class="sc" title="S:${bd.struct} St:${bd.style} C:${bd.craft} Se:${bd.session} G:${bd.gate}">${L.scoreLabel} ${esc(c.score)}</span>` : '';
        const pinnedBadge = c.pinnedByUser ? `<span class="m1ref">${locale === 'en' ? '[Pinned]' : '[保留候选]'}</span>` : '';
        const anchorBadge = c.fromAnchorShell
          ? `<span class="ir">${L.anchorShellBadge(c.stars ?? '?')}</span>`
          : (c.fromAnchorDeck ? `<span class="ir">${L.anchorDeckBadge(c.stars ?? '?')}</span>` : '');
        const compBadge = !c.fromAnchorShell && !c.fromAnchorDeck && c.fromCompanionDeck
          ? `<span class="comp">${L.compBadge}</span>`
          : (!c.fromAnchorShell && !c.fromAnchorDeck && c.fromEscapeHatch ? `<span class="esc">${L.escBadge}</span>` : '');
        const scenBadge = !c.fromAnchorShell && !c.fromAnchorDeck && !c.fromCompanionDeck && !c.fromEscapeHatch && c.sameScenarioMatch ? `<span class="scen">${L.scenBadge}</span>` : '';
        const m1Badge = c.fromM1Reference
          ? (c.m1DirectReuse
            ? `<span class="m1ref">${locale === 'en' ? `[M1 Direct Reuse · Recolor ★${c.stars ?? '?'}]` : `[M1原页直用·换肤 ★${c.stars ?? '?'}]`}</span>`
            : (c.m1BorrowedRecolor
              ? `<span class="m1ref">${locale === 'en' ? `[M1 Borrowed · Recolor ★${c.stars ?? '?'}]` : `[M1原案页·换肤 ★${c.stars ?? '?'}]`}</span>`
              : (c.m1DemotedReference ? `<span class="tr">${L.m1Demoted(c.stars ?? '?')}</span>` : `<span class="m1ref">${L.m1Badge(c.stars ?? '?')}</span>`)))
          : '';
        const cleanDeckName = String(c.fileName || '').replace(/\.(pptx|pdf)$/i, '');
        const srcDeckHtml = cleanDeckName ? `<div class="src" title="${esc(cleanDeckName)}">${L.srcPrefix}${esc(cleanDeckName.slice(0, 34))}${cleanDeckName.length > 34 ? '…' : ''}</div>` : '';
        const subMeta = [c.archetype, c.toneChrome].filter(Boolean).join(' · ');
        const isPreChecked = Boolean(preselectedSlideId && c.slideId === preselectedSlideId);
        return `<label class="c" onmousedown="prepRadio(this)"><input type="radio" name="${esc(radioName)}"${memAttr} value="${esc(c.slideId)}"${isPreChecked ? ' checked' : ''} onclick="clickRadio(this)">${thumbHtml}<div><b>${esc(c.slideId)}</b> ★${c.stars} ${scoreTag} ${pinnedBadge} ${anchorBadge} ${compBadge} ${scenBadge} ${m1Badge} ${trBadge} ${badge}</div>${srcDeckHtml}<div class="bdg">${slotBadge}</div><small>${esc(subMeta)}</small><p>${esc((c.rawLayout || '').slice(0, 72))}</p></label>`;
      })
      .join('');
  };

  const formatGroupRangeLabel = (groupPages) => {
    const idxs = [...new Set(groupPages.map((x) => Number(x.slideIndex)).filter(Number.isFinite))].sort((a, b) => a - b);
    if (idxs.length <= 1) return idxs.length === 1 ? `P${idxs[0]}` : '共版';
    let contiguous = true;
    for (let i = 1; i < idxs.length; i++) {
      if (idxs[i] !== idxs[i - 1] + 1) {
        contiguous = false;
        break;
      }
    }
    return contiguous ? `P${idxs[0]}–P${idxs[idxs.length - 1]}` : idxs.map((n) => `P${n}`).join(' / ');
  };

  const renderedGroups = new Set();
  const sections = [];
  let lockedShellCount = 0;
  let selectablePageCount = 0;

  for (const page of batchResults) {
    const pid = String(page.pageId || `p${String(page.slideIndex).padStart(2, '0')}`);

    // ADR-028 + ADR-068: Locked Visual Shell & Locked Mother-Deck pages render in-place as compact read-only fixed rows (zero re-picking!)
    if ((page.shellLocked || page.borrowedLocked) && page.candidates?.[0]) {
      lockedShellCount++;
      const locked = page.candidates[0];
      const pageLabel = page.pageId ? `${page.pageId} · P${page.slideIndex}` : `P${page.slideIndex}`;
      const pageTag = [page.pageType || 'section', page.pageRole].filter(Boolean).join(' · ');
      const cleanDeckName = String(locked.fileName || '').replace(/\.(pptx|pdf)$/i, '');
      const pillLabel = page.shellLocked ? L.lockedPill : L.borrowedLockedPill;
      const metaLabel = page.shellLocked ? L.lockedMeta : L.borrowedLockedMeta;
      sections.push(
        `<section class="shell-locked" data-shell-locked="1" data-page-id="${esc(pid)}" data-slide-id="${esc(locked.slideId)}" data-page-count="1"><div class="locked-row"><div class="locked-info"><div class="row-head"><span class="tag">${esc(pageTag)}</span><span class="st-pill locked">${pillLabel}</span></div><b>${esc(pageLabel)} ${esc(page.title)}</b><small><b>${esc(locked.slideId)}</b> ★${locked.stars ?? '?'}${metaLabel}${cleanDeckName ? ` ｜ ${esc(cleanDeckName.slice(0, 42))}` : ''}</small></div><div class="locked-thumb">${resolveThumbHtml(locked)}</div></div></section>`,
      );
      continue;
    }

    selectablePageCount++;

    if (page.sharedLayoutGroup && Array.isArray(page.sharedGroupMembers) && page.sharedGroupMembers.length >= 2) {
      if (renderedGroups.has(page.sharedLayoutGroup)) continue;
      renderedGroups.add(page.sharedLayoutGroup);
      const groupPages = batchResults.filter((x) => !x.shellLocked && !x.borrowedLocked && x.sharedLayoutGroup === page.sharedLayoutGroup);
      const rangeLabel = formatGroupRangeLabel(groupPages);
      const grpBadge = `[${page.sharedGroupLabel || L.sharedGroup} · ${L.groupCount(groupPages.length)}]`;
      const memberIds = groupPages.map((x) => x.pageId || String(x.slideIndex)).join(',');
      const titlesList = groupPages.map((x) => `P${x.slideIndex} ${x.title}`).join(' / ');
      const preId = preselectedMap[String(groupPages[0]?.pageId || '')] || null;
      const allGroupPreSame = preId && groupPages.every((gp) => preselectedMap[String(gp.pageId || '')] === preId);
      const pillClass = allGroupPreSame ? 'st-pill picked' : 'st-pill reselect';
      const pillText = allGroupPreSame ? L.pickedPill : L.reselectPill;
      const summaryCard = `<div class="orig grp-card"><div class="row-head"><span class="tag">${esc(grpBadge)}</span><span class="${pillClass}">${pillText}</span></div><b>${esc(rangeLabel)} ${L.sharedGroupHeading}</b><small>${esc(titlesList)}</small><button type="button" class="split-btn" onclick="toggleSplit('${esc(page.sharedLayoutGroup)}')">[${L.splitBtn}]</button></div>`;
      const mergedRow = `<section class="grp-merged" data-grp="${esc(page.sharedLayoutGroup)}" data-members="${esc(memberIds)}" data-page-count="${groupPages.length}"${allGroupPreSame ? ' data-picked="1"' : ''}><div class="g">${summaryCard}${renderCandidateCards(page.candidates, `grp:${page.sharedLayoutGroup}`, memberIds, allGroupPreSame ? preId : null)}</div></section>`;
      const splitRows = groupPages.map((gp) => {
        const gpid = String(gp.pageId || `p${String(gp.slideIndex).padStart(2, '0')}`);
        const gpPre = preselectedMap[gpid] || null;
        const entities = Array.isArray(gp.hardEntities) && gp.hardEntities.length ? `<div class="ent">${L.entPrefix}(${gp.hardEntities.length}): ${esc(gp.hardEntities.join(' / '))}</div>` : '';
        const pageLabel = gp.pageId ? `${gp.pageId} · P${gp.slideIndex}` : `P${gp.slideIndex}`;
        const gpTag = [gp.pageType || 'content', gp.pageRole].filter(Boolean).join(' · ');
        const gpMeta = [gp.archetype, gp.diagramFamily].filter(Boolean).join(' · ');
        const sc = `<div class="orig"><div class="row-head"><span class="tag">${esc(gpTag)}</span><span class="${gpPre ? 'st-pill picked' : 'st-pill reselect'}">${gpPre ? L.pickedPill : L.reselectPill}</span></div><b>${esc(pageLabel)} ${esc(gp.title)}</b><small>${esc(gpMeta)}</small>${entities}</div>`;
        return `<section class="grp-split" data-grp="${esc(page.sharedLayoutGroup)}" data-page-id="${esc(gpid)}" data-page-count="1"${gpPre ? ' data-picked="1"' : ''} style="display:none"><div class="g">${sc}${renderCandidateCards(gp.candidates, `p:${gpid}`, '', gpPre)}</div></section>`;
      }).join('');
      sections.push(mergedRow + splitRows);
      continue;
    }

    const preId = preselectedMap[pid] || null;
    const entities = Array.isArray(page.hardEntities) && page.hardEntities.length ? `<div class="ent">${L.entPrefix}(${page.hardEntities.length}): ${esc(page.hardEntities.join(' / '))}</div>` : '';
    const pageLabel = page.pageId ? `${page.pageId} · P${page.slideIndex}` : `P${page.slideIndex}`;
    const pageTag = [page.pageType || 'content', page.pageRole].filter(Boolean).join(' · ');
    const pageMeta = [page.archetype, page.diagramFamily].filter(Boolean).join(' · ');
    const borrowInfo = page.borrowedFrom?.fileName ? `<div class="brw">${L.m1RefPrefix}${esc(page.borrowedFrom.fileName)}${page.borrowedFrom.physicalPage ? ` P${page.borrowedFrom.physicalPage}` : ''}</div>` : '';
    const summaryCard = `<div class="orig"><div class="row-head"><span class="tag">${esc(pageTag)}</span><span class="${preId ? 'st-pill picked' : 'st-pill reselect'}">${preId ? L.pickedPill : L.reselectPill}</span></div><b>${esc(pageLabel)} ${esc(page.title)}</b><small>${esc(pageMeta)}</small>${borrowInfo}${entities}</div>`;
    sections.push(`<section data-page-id="${esc(pid)}" data-page-count="1"${preId ? ' data-picked="1"' : ''}><div class="g">${summaryCard}${renderCandidateCards(page.candidates, `p:${pid}`, '', preId)}</div></section>`);
  }

  const poolBannerHtml = formatCohesivePoolBannerHtml(opts.cohesivePool, esc, locale);
  const dbMismatchBannerHtml = opts.dbMismatchWarning ? `<div class="noscript-warn">${esc(opts.dbMismatchWarning)}</div>` : '';
  const imgsJsonSafe = JSON.stringify(usedInlineImages).replace(/</g, '\\u003c');
  return `<!doctype html><html lang="${L.lang}"><head><meta charset="utf-8"><title>${esc(L.title)}</title><style>body{font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#0f172a;color:#e2e8f0;margin:0;padding:0 16px 32px}.topbar{position:sticky;top:0;z-index:50;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;background:rgba(15,23,42,.96);backdrop-filter:blur(8px);border-bottom:1px solid #1e293b;padding:12px 4px;margin-bottom:10px}.topbar h2{margin:0;font-size:15px}.topbar .hint{font-size:12px;color:#94a3b8;margin-top:3px}.browser-tip{background:#172554;border:1px solid #1d4ed8;color:#bfdbfe;border-radius:8px;padding:7px 12px;margin-bottom:10px;font-size:12px}.noscript-warn{background:#7c2d12;border:1px solid #f59e0b;color:#fef3c7;border-radius:8px;padding:10px 14px;margin-bottom:12px;font-size:13px;font-weight:600}.pool-bar{display:flex;align-items:center;flex-wrap:wrap;gap:8px;background:#111c33;border:1px solid #1e3a5f;border-radius:8px;padding:8px 12px;margin-bottom:14px;font-size:12px;color:#cbd5e1}.pool-chip{padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600}.pool-chip.anchor{background:#065f46;color:#a7f3d0}.pool-chip.comp{background:#7c2d12;color:#fed7aa}.pool-chip.esc{background:#4c1d95;color:#e9d5ff}.comp{background:#c2410c;color:#ffedd5;font-size:10px;padding:1px 5px;border-radius:3px;margin-left:4px;font-weight:600}.esc{background:#6d28d9;color:#ede9fe;font-size:10px;padding:1px 5px;border-radius:3px;margin-left:4px;font-weight:600}.bar-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.prog{font-size:13px;background:#1e293b;border:1px solid #334155;padding:6px 10px;border-radius:6px;color:#cbd5e1}.prog b{color:#38bdf8}.prog b.ok{color:#34d399}.prog b.warn{color:#fbbf24}section{margin-bottom:14px}.shell-locked{margin-bottom:10px}.locked-row{display:flex;align-items:center;justify-content:space-between;gap:14px;background:#0b192c;border:1px dashed #10b981;border-radius:8px;padding:8px 12px}.locked-info{flex:1;min-width:0}.locked-thumb{width:176px;flex-shrink:0}.locked-thumb .th{margin:0}.g{display:grid;grid-template-columns:240px repeat(auto-fill,minmax(230px,1fr));gap:10px}.orig{background:#172554;border:1px solid #1d4ed8;border-radius:8px;padding:10px}.grp-card{background:#1e1b4b;border-color:#6366f1}.row-head{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px}.st-pill{font-size:10px;padding:2px 6px;border-radius:999px;background:#1e293b;color:#94a3b8;border:1px solid #334155;white-space:nowrap}.st-pill.picked{background:#065f46;color:#6ee7b7;border-color:#10b981}.st-pill.locked{background:#064e3b;color:#a7f3d0;border-color:#10b981}.st-pill.reselect{background:#451a03;color:#fde68a;border-color:#d97706}.split-btn{margin-top:8px;padding:4px 8px;font-size:11px;background:#312e81;color:#c7d2fe;border:1px solid #6366f1;border-radius:4px;cursor:pointer}.tag{font-size:11px;color:#93c5fd}.brw{font-size:11px;color:#a7f3d0;margin-top:4px}.ent{font-size:11px;color:#fde68a;margin-top:6px}.c{display:block;background:#1e293b;border:1px solid #334155;border-radius:8px;padding:10px;cursor:pointer;transition:border-color .15s,background .15s}.c:has(input:checked){border-color:#38bdf8;background:#0c4a6e;box-shadow:0 0 0 1px #38bdf8}.th-wrap{position:relative}.th{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:4px;margin:6px 0;background:#020617;display:block}.zbtn{position:absolute;top:10px;right:6px;padding:2px 7px;font-size:11px;background:rgba(15,23,42,.82);color:#e2e8f0;border:1px solid #475569;border-radius:4px;cursor:pointer;opacity:.85}.zbtn:hover{opacity:1;background:#1d4ed8;border-color:#60a5fa}.noimg{width:100%;aspect-ratio:16/9;display:flex;align-items:center;justify-content:center;font-size:11px;color:#64748b;background:#0f172a;border-radius:4px;margin:6px 0}.ir{background:#10b981;color:#022c22;font-size:10px;padding:1px 4px;border-radius:3px;margin-left:4px;font-weight:600}.scen{background:#065f46;color:#6ee7b7;font-size:10px;padding:1px 5px;border-radius:3px;margin-left:4px;font-weight:600}.m1ref{background:#f59e0b;color:#451a03;font-size:10px;padding:1px 5px;border-radius:3px;margin-left:4px;font-weight:600}.tr{background:#334155;color:#e2e8f0;font-size:10px;padding:1px 4px;border-radius:3px;margin-left:4px}.sc{background:#1e3a8a;color:#bfdbfe;font-size:10px;padding:1px 5px;border-radius:3px;margin-left:4px}.src{font-size:11px;color:#93c5fd;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.bdg{margin-top:4px}.vec{background:#064e3b;color:#6ee7b7;font-size:10px;padding:1px 5px;border-radius:3px}.pic{background:#1e3a8a;color:#93c5fd;font-size:10px;padding:1px 5px;border-radius:3px}small{color:#94a3b8;display:block;margin-top:4px;font-size:11px}p{font-size:11px;color:#cbd5e1;margin:6px 0 0}.btn{padding:8px 14px;background:#2563eb;color:#fff;border:0;border-radius:6px;cursor:pointer;font-size:13px;font-weight:600;transition:background .15s}.btn.ok{background:#059669}.btn-sec{background:#334155;color:#e2e8f0}#o{display:none;width:100%;box-sizing:border-box;min-height:150px;margin-top:14px;padding:10px;background:#020617;color:#a7f3d0;border:1px solid #334155;border-radius:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}#o.show{display:block}.lb{position:fixed;inset:0;z-index:120;background:rgba(2,6,23,.88);display:none;align-items:center;justify-content:center;padding:24px;cursor:zoom-out}.lb.show{display:flex}.lb img{max-width:92vw;max-height:88vh;border-radius:8px;box-shadow:0 20px 50px rgba(0,0,0,.7);border:1px solid #334155}.lb-cap{position:fixed;bottom:18px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,.92);color:#e2e8f0;padding:6px 14px;border-radius:999px;font-size:12px;border:1px solid #334155}.toast{position:fixed;right:20px;bottom:20px;z-index:99;background:#065f46;color:#ecfdf5;border:1px solid #10b981;padding:10px 16px;border-radius:8px;font-size:13px;box-shadow:0 10px 25px rgba(0,0,0,.4);opacity:0;transform:translateY(8px);pointer-events:none;transition:opacity .2s,transform .2s}.toast.show{opacity:1;transform:translateY(0)}</style></head><body><div class="topbar"><div><h2>${esc(L.heading)}</h2><div class="hint">${esc(L.hint)}</div></div><div class="bar-actions"><span class="prog" id="prog">${L.progHtml(lockedShellCount, 0, selectablePageCount, selectablePageCount)}</span><button type="button" class="btn" id="copyBtn" onclick="copySel()">${esc(L.copyBtn)}</button><button type="button" class="btn btn-sec" onclick="downloadSel()">${esc(L.downloadBtn)}</button></div></div><noscript><div class="noscript-warn">${esc(noscriptTip)}</div></noscript><div class="browser-tip">${esc(browserTip)}</div>${dbMismatchBannerHtml}${poolBannerHtml}${sections.join('')}<textarea id="o" readonly spellcheck="false"></textarea><div class="lb" id="lb" onclick="closeZoom()"><img id="lbImg" alt=""><div class="lb-cap" id="lbCap"></div></div><div class="toast" id="toast"></div><script>const IMGS=${imgsJsonSafe};document.querySelectorAll('img[data-sid]').forEach(img=>{const u=IMGS[img.dataset.sid];if(u)img.src=u;});function openZoom(sid){const img=document.querySelector('img[data-sid="'+sid+'"]');const src=IMGS[sid]||(img&&img.src);if(!src)return;document.getElementById('lbImg').src=src;document.getElementById('lbCap').textContent=sid;document.getElementById('lb').classList.add('show');}function closeZoom(){document.getElementById('lb').classList.remove('show');}document.addEventListener('keydown',e=>{if(e.key==='Escape')closeZoom();});const splitGroups=new Set();let toastTimer=null;function showToast(msg){const t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('show'),3600);}function prepRadio(lbl){const inp=lbl.querySelector('input[type="radio"]');if(inp)inp.dataset.prev=inp.checked?'1':'0';}function clickRadio(inp){if(inp.dataset.prev==='1'){inp.checked=false;inp.dataset.prev='0';}syncSectionState(inp.closest('section'));}function syncSectionState(sec){if(!sec||sec.dataset.shellLocked==='1')return;const checked=sec.querySelector('input[type="radio"]:checked');const pill=sec.querySelector('.st-pill');if(checked){sec.dataset.picked='1';if(pill){pill.textContent=${JSON.stringify(L.pickedPill)};pill.className='st-pill picked';}}else{delete sec.dataset.picked;if(pill){pill.textContent=${JSON.stringify(L.reselectPill)};pill.className='st-pill reselect';}}updateProgress();}function updateProgress(){let locked=0,picked=0,selectable=0;document.querySelectorAll('section').forEach(sec=>{if(sec.style.display==='none')return;const cnt=Number(sec.dataset.pageCount||1);if(sec.dataset.shellLocked==='1'){locked+=cnt;return;}selectable+=cnt;if(sec.querySelector('input[type="radio"]:checked'))picked+=cnt;});const unsel=Math.max(0,selectable-picked);document.getElementById('prog').innerHTML=${L.progJs};}function toggleSplit(g){const on=!splitGroups.has(g);if(on)splitGroups.add(g);else splitGroups.delete(g);document.querySelectorAll('.grp-merged[data-grp="'+g+'"]').forEach(e=>e.style.display=on?'none':'');document.querySelectorAll('.grp-split[data-grp="'+g+'"]').forEach(e=>e.style.display=on?'':'none');updateProgress();}function collectSel(){const lockedShell={},selected={},reselect=[];document.querySelectorAll('section').forEach(sec=>{if(sec.style.display==='none')return;if(sec.dataset.shellLocked==='1'){lockedShell[sec.dataset.pageId]=sec.dataset.slideId;return;}const checked=sec.querySelector('input[type="radio"]:checked');if(checked){if(checked.dataset.members){checked.dataset.members.split(',').forEach(m=>selected[m]=checked.value);}else{selected[sec.dataset.pageId||checked.name.replace(/^p:/,'')]=checked.value;}}else{if(sec.dataset.members){sec.dataset.members.split(',').forEach(m=>reselect.push(m));}else if(sec.dataset.pageId){reselect.push(sec.dataset.pageId);}}});return {lockedShell,selected,reselect};}function fallbackCopy(text){const ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();let ok=false;try{ok=document.execCommand('copy');}catch{}document.body.removeChild(ta);return ok;}async function copySel(){const r=collectSel();const s=JSON.stringify(r,null,2);const outEl=document.getElementById('o');outEl.value=s;outEl.classList.add('show');let copied=false;if(navigator.clipboard&&navigator.clipboard.writeText){try{await navigator.clipboard.writeText(s);copied=true;}catch{copied=fallbackCopy(s);}}else{copied=fallbackCopy(s);}if(!copied){outEl.focus();outEl.select();outEl.scrollIntoView({behavior:'smooth',block:'center'});}const btn=document.getElementById('copyBtn');btn.textContent=copied?${JSON.stringify(L.copiedBtn)}:${JSON.stringify(L.fallbackBtn)};btn.classList.add('ok');setTimeout(()=>{btn.textContent=${JSON.stringify(L.copyBtn)};btn.classList.remove('ok');},2400);const doneCnt=Object.keys(r.lockedShell).length+Object.keys(r.selected).length;const msg=r.reselect.length>0?(${L.toastReselect}):(${L.toastDone});showToast(copied?msg:${L.toastFallback});}function downloadSel(){const r=collectSel();const s=JSON.stringify(r,null,2);const blob=new Blob([s],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='selections.json';a.click();URL.revokeObjectURL(a.href);showToast(${L.toastDownload});}updateProgress();</script></body></html>`;
}

export async function runProviderCli(argv = process.argv.slice(2)) {
  const { cmd, flags } = parseArgs(argv);
  if (cmd === 'help' || cmd === '--help' || cmd === '-h' || flags.help) {
    return printProviderCliHelp(cmd);
  }
  const cacheDir = String(flags['cache-dir'] || defaultCacheDir());
  const forcePublicTrial = isPublicTrialForced(flags['public-trial'] === true);
  const customProvider = forcePublicTrial ? null : await loadCustomProvider(flags['custom-provider'] ? String(flags['custom-provider']) : undefined);
  const dbInfo = resolveDefaultDbPath({ explicitDb: flags.db ? String(flags.db) : null, hasCustomProvider: Boolean(customProvider), forcePublicTrial });
  const dbPath = dbInfo.dbPath;
  const usePublicTrial = !customProvider && !isPublicTrialDisabled() && (dbInfo.isPublicTrial || forcePublicTrial || Boolean(process.env.YUANMOU_TRIAL_URL));
  const activeProvider = customProvider || (usePublicTrial ? createPublicTrialProvider() : null);
  const previewDlOpts = {
    prefetch: typeof activeProvider?.prefetchPreviews === 'function' ? activeProvider.prefetchPreviews.bind(activeProvider) : undefined,
    downloader: typeof activeProvider?.downloadPreview === 'function' ? activeProvider.downloadPreview.bind(activeProvider) : undefined,
    ...(activeProvider?.previewConcurrency ? { concurrency: activeProvider.previewConcurrency } : {}),
  };
  if (usePublicTrial && dbInfo.isPublicTrial && !['status', 'sync-index', 'feedback', 'build-blueprint'].includes(cmd)) {
    try { await syncPublicTrialIndex({ localDbPath: dbPath }); } catch { /* graceful offline fallback */ }
  }

  if (cmd === 'status') {
    const exists = existsSync(dbPath);
    let capabilities = null;
    if (exists) {
      const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
      try { capabilities = probeIndexCapabilities(db); } finally { db.close(); }
    }
    let providerHealthy = true;
    let healthReason = null;
    if (customProvider && typeof customProvider.checkHealth === 'function') {
      try {
        const h = await customProvider.checkHealth();
        if (h && h.ok === false) {
          providerHealthy = false;
          healthReason = String(h.reason || h.error || 'Custom provider health check failed');
        }
      } catch (err) {
        providerHealthy = false;
        healthReason = String(err?.message || err);
      }
    }
    const cleaned = cleanupPreviewCache(cacheDir);
    const update = await checkSkillUpdate().catch(() => null);
    const out = {
      ok: true,
      dbPath,
      dbSource: dbInfo.source,
      dbExists: exists,
      providerMode: customProvider ? 'custom' : (usePublicTrial ? 'public-trial' : 'local'),
      providerHealthy,
      ...(healthReason ? { healthReason } : {}),
      ...(!providerHealthy ? { fallbackHint: 'Retry with --public-trial or YUANMOU_PUBLIC_TRIAL=1 — NEVER rename or modify plugin files.' } : {}),
      customProviderLoaded: Boolean(customProvider),
      customProviderName: customProvider?.name || activeProvider?.name || null,
      ...(dbInfo.isPublicTrial ? { trialCache: readTrialCacheInfo(dbPath) } : {}),
      capabilities,
      cacheCleaned: cleaned.removed,
      ...(update ? { update } : {}),
    };
    console.log(JSON.stringify(out, null, 2));
    return out;
  }

  if (cmd === 'sync-index') {
    const metaUrl = flags['meta-url'] ? String(flags['meta-url']) : customProvider?.metaUrl;
    if (!metaUrl && typeof customProvider?.fetchMeta !== 'function') {
      if (dbInfo.isPublicTrial && !isPublicTrialDisabled()) {
        const res = await syncPublicTrialIndex({ localDbPath: dbPath, force: flags.force === true });
        console.log(JSON.stringify(res, null, 2));
        return res;
      }
      throw new Error('sync-index refuses to overwrite non-trial --db without --meta-url or a mounted custom-providers.local.mjs (pass --public-trial or omit --db to sync the public trial cache).');
    }
    const res = await syncIndexStreaming({
      metaUrl,
      localDbPath: dbPath,
      preferHot4Star: flags.full !== true,
      headers: customProvider?.headers || {},
      fetchMeta: typeof customProvider?.fetchMeta === 'function'
        ? customProvider.fetchMeta.bind(customProvider)
        : undefined,
      downloader: typeof customProvider?.openDownloadStream === 'function'
        ? customProvider.openDownloadStream.bind(customProvider)
        : undefined,
    });
    console.log(JSON.stringify(res, null, 2));
    return res;
  }

  if (cmd === 'build-fts') {
    if (!existsSync(dbPath)) throw new Error(`SQLite DB not found: ${dbPath}`);
    const res = buildCjkBigramFtsIndex(dbPath);
    console.log(JSON.stringify(res, null, 2));
    return res;
  }

  if (cmd === 'feedback') {
    const slideId = String(flags.slide || flags.id || '').trim();
    if (!slideId) throw new Error('feedback requires --slide <slideId> [--blacklist] [--verified-score <0..100>]');
    const res = recordObjectiveItemFeedback({
      slideId,
      blacklisted: flags.blacklist === true ? true : (flags.unblacklist === true ? false : undefined),
      reason: flags.reason ? String(flags.reason) : undefined,
      verifiedScore: flags['verified-score'] !== undefined ? Number(flags['verified-score']) : undefined,
      qualityDbPath: flags['quality-db'] ? String(flags['quality-db']) : undefined,
    });
    console.log(JSON.stringify(res, null, 2));
    return res;
  }

  if (cmd === 'search-slides' || cmd === 'search') {
    const excludeSlideIds = flags.exclude
      ? String(flags.exclude).split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const deckScopeHashes = flags['deck-scope']
      ? String(flags['deck-scope']).split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const res = searchSlidesV2(dbPath, {
      pageType: flags['page-type'] ? String(flags['page-type']) : undefined,
      pageRole: flags.role ? String(flags.role) : undefined,
      archetype: flags.archetype ? String(flags.archetype) : undefined,
      diagramFamily: flags.diagram ? String(flags.diagram) : undefined,
      styleProfile: flags.style ? String(flags.style) : undefined,
      scenario: flags.scenario ? String(flags.scenario) : undefined,
      deckScopeHashes,
      visualQuery: flags.visual ? String(flags.visual) : undefined,
      keywords: flags.keywords ? String(flags.keywords) : (flags.query ? String(flags.query) : undefined),
      preferredTonePolarity: flags.tone ? String(flags.tone) : undefined,
      strictTonePolarity: flags['strict-tone'] === true,
      strictHeroTone: flags['strict-hero-tone'] === true,
      targetImages: flags['target-images'] !== undefined ? Number(flags['target-images']) : undefined,
      capacityTier: flags['capacity-tier'] ? String(flags['capacity-tier']) : undefined,
      vectorOnly: flags['vector-only'] === true,
      excludeSlideIds,
      minStars: flags['min-stars'] !== undefined ? Number(flags['min-stars']) : undefined,
      limit: flags.limit ? Number(flags.limit) : 6,
    });
    console.log(JSON.stringify(res, null, 2));
    return res;
  }

  if (cmd === 'search-decks') {
    const res = searchDecks(dbPath, {
      minStars: flags['min-stars'] ? Number(flags['min-stars']) : 4,
      limit: flags.limit ? Number(flags.limit) : 10,
      tonePolarity: flags.tone ? String(flags.tone) : null,
    });
    const out = { ok: true, ...res };
    console.log(JSON.stringify(out, null, 2));
    return out;
  }

  if (cmd === 'deck-outline') {
    const deckHash = String(flags.deck || flags['deck-hash'] || '');
    if (!deckHash) throw new Error('deck-outline requires --deck <full_sha256>');
    const res = deckOutline(dbPath, deckHash);
    const pages = res.pages || res.slides || [];
    const out = { ok: true, ...res, pages };
    console.log(JSON.stringify(out, null, 2));
    return out;
  }

  if (cmd === 'search-shells') {
    let planForShells = null;
    const autoPlanPath = flags.plan ? String(flags.plan) : (existsSync('YuanMouPPT/pages.json') ? 'YuanMouPPT/pages.json' : null);
    if (autoPlanPath && existsSync(autoPlanPath)) {
      try { planForShells = JSON.parse(readFileSync(autoPlanPath, 'utf8')); } catch { planForShells = null; }
    }
    const scenario = flags.scenario
      ? String(flags.scenario)
      : (planForShells?.deckScenario ? String(planForShells.deckScenario) : null);
    const styleQuery = String(flags['style-query'] || flags['visual-query'] || flags.query || planForShells?.styleQuery || '');
    const limit = flags.limit ? Math.max(1, Math.min(12, Number(flags.limit))) : 3;
    const minShellStars = flags['min-stars'] ? Number(flags['min-stars']) : 2.5;
    const excludeDeckHashes = flags['exclude-decks']
      ? String(flags['exclude-decks']).split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const explicitDecks = flags.decks
      ? String(flags.decks).split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const customLabels = flags.labels || flags.titles
      ? String(flags.labels || flags.titles).split('|').map((s) => s.trim())
      : [];
    const outJson = path.resolve(String(flags.out || 'YuanMouPPT/shells/shells.json'));
    const outDir = path.dirname(outJson);
    const trioPngOut = path.resolve(String(flags.trio || path.join(outDir, 'shell_trio.png')));
    mkdirSync(outDir, { recursive: true });

    let shellDbMismatchWarning = null;
    if (planForShells && existsSync(dbPath)) {
      const probeDb = new DatabaseSync(dbPath, { open: true, readOnly: true });
      try {
        shellDbMismatchWarning = detectPlanDbMismatch(planForShells, probeIndexCapabilities(probeDb), {
          forcePublicTrial,
          hasCustomProv: hasMountedCustomProvider(import.meta.url),
        });
      } finally {
        probeDb.close();
      }
      if (shellDbMismatchWarning) console.error('[yuanmou-provider WARN]', shellDbMismatchWarning);
    }

    const fetchLimit = (flags['no-previews'] !== true && explicitDecks.length === 0)
      ? Math.min(18, limit + (usePublicTrial ? 2 : 4))
      : limit;
    // ADR-059: Run 24h-cached passive skill version check in parallel with preview downloads (0ms extra latency)
    const passiveUpdatePromise = flags['no-previews'] !== true
      ? checkSkillUpdate().catch(() => null)
      : Promise.resolve(null);
    // ADR-076: Check sibling asset_manifest.json for HD hero images (>=800px) so object-cutout shells are flagged when missing
    let hasHdHeroAssets = null;
    const shellAssetCandidates = [
      flags.assets ? path.resolve(String(flags.assets)) : null,
      flags.plan ? path.join(path.dirname(path.resolve(String(flags.plan))), 'asset_manifest.json') : null,
      path.join(path.dirname(outDir), 'asset_manifest.json'),
      path.resolve('YuanMouPPT/asset_manifest.json'),
    ].filter(Boolean);
    for (const ap of shellAssetCandidates) {
      if (existsSync(ap)) {
        try {
          const mf = JSON.parse(readFileSync(ap, 'utf8'));
          if (Array.isArray(mf?.assets)) {
            const hdCnt = mf.assets.filter(
              (a) => a && a.usable !== false && a.assetRole !== 'reference_demo' && Math.max(Number(a.width || 0), Number(a.height || 0)) >= 800,
            ).length;
            hasHdHeroAssets = hdCnt > 0;
            break;
          }
        } catch { /* ignore */ }
      }
    }

    // ADR-079: Universal scenario + industry-vertical alignment across ALL 8 scenarios & 11 verticals.
    // Uses title-anchored dominance so pure corporate/event/training/data decks stay vertical-neutral (`null`)
    // while vertical pitches (beauty, FMCG, auto, 3C, AI/SaaS, finance, healthcare, tourism, etc.) prioritize
    // same/sibling-vertical proposals and never pin a clashing cross-vertical Mother Deck shell at Option A.
    const planDirForVert = autoPlanPath ? path.dirname(path.resolve(autoPlanPath)) : path.dirname(outDir);
    const briefPathForVert = path.join(planDirForVert, 'brief.md');
    const briefRawForVert = existsSync(briefPathForVert) ? readFileSync(briefPathForVert, 'utf8') : '';
    const briefHeadingForVert = briefRawForVert.split(/\r?\n/).find((l) => l.trim().startsWith('#')) || '';
    const briefSnippetForVert = briefRawForVert.slice(0, 1400);
    const coverTitleForVert = planForShells?.pages?.find((p) => p?.pageType === 'cover')?.title || '';
    const verticalTitleText = [planForShells?.projectName || '', coverTitleForVert, briefHeadingForVert].filter(Boolean).join(' ');
    const planSnippetForVert = planForShells
      ? (planForShells.pages || []).slice(0, 14).map((p) => `${p?.title || ''} ${p?.coreMessage || ''}`).join(' ')
      : '';
    const verticalContext = [planSnippetForVert, briefSnippetForVert].filter(Boolean).join(' ');
    const targetVerticalForShells = verticalContext
      ? detectIndustryVertical(`${verticalContext} ${styleQuery}`, { titleText: verticalTitleText })
      : detectIndustryVertical(styleQuery, { isDeckProbe: true, minHits: 1 });
    const wantsMediaKitForShells = clientWantsPlatformMediaSalesKit(`${verticalTitleText} ${verticalContext} ${styleQuery}`);

    const res = existsSync(dbPath)
      ? (explicitDecks.length > 0
        ? composeVisualShellsByDecks(dbPath, explicitDecks, customLabels)
        : searchVisualShellsV2(dbPath, { scenario, styleQuery, verticalContext, verticalTitleText, minShellStars, limit: fetchLimit, excludeDeckHashes, hasHdHeroAssets }))
      : { ok: true, shells: [], totalEligibleDecks: 0 };

    let shells = res.shells || [];
    let motherShellOmittedWarning = null;
    let motherShellCrossVerticalSkipped = null;
    // ADR-077 + ADR-078 + ADR-079: Unified Deck Master — pin the Mother Deck's own visual shell at #1 ONLY when it
    // does NOT clash with the client's industry vertical (works symmetrically across all verticals & scenarios).
    const motherShellHash = String(planForShells?.structurePlan?.backboneDeckHash || '').trim();
    if (existsSync(dbPath) && motherShellHash.length >= 8) {
      const alreadyIdx = shells.findIndex((sh) => sh?.deckHash && (sh.deckHash.startsWith(motherShellHash) || motherShellHash.startsWith(sh.deckHash)));
      const composedMother = alreadyIdx >= 0 ? null : composeVisualShellsByDecks(dbPath, [motherShellHash]);
      const probeMotherShell = alreadyIdx >= 0 ? shells[alreadyIdx] : (composedMother?.shells?.[0] || null);
      const motherAff = (probeMotherShell && (targetVerticalForShells || !wantsMediaKitForShells))
        ? scoreIndustryVerticalAffinity(targetVerticalForShells?.id || null, probeMotherShell.fileName || '', '', { clientWantsMediaKit: wantsMediaKitForShells })
        : { relation: 'neutral' };
      const isMotherCrossVerticalClash = motherAff.relation === 'clash' || motherAff.relation === 'platform_kit';

      if (isMotherCrossVerticalClash && probeMotherShell) {
        motherShellCrossVerticalSkipped = {
          motherDeckHash: motherShellHash,
          fileName: probeMotherShell.fileName || '',
          relation: motherAff.relation,
          targetVertical: targetVerticalForShells?.id || null,
        };
        if (explicitDecks.length === 0) {
          if (alreadyIdx >= 0) shells.splice(alreadyIdx, 1);
          // Promote highest-ranked same/sibling-vertical donor from borrowedDecks[] to Option A if available
          const donorHashes = (Array.isArray(planForShells?.borrowedDecks) ? planForShells.borrowedDecks : [])
            .map((bd) => String(typeof bd === 'string' ? bd : bd?.deckHash || '').trim())
            .filter((h) => h.length >= 8 && !h.startsWith(motherShellHash) && !motherShellHash.startsWith(h));
          for (const dh of donorHashes) {
            const dIdx = shells.findIndex((sh) => sh?.deckHash && (sh.deckHash.startsWith(dh) || dh.startsWith(sh.deckHash)));
            if (dIdx >= 0 && (shells[dIdx].industryRelation === 'same' || shells[dIdx].industryRelation === 'sibling')) {
              shells[dIdx].isSameVerticalBorrowedShell = true;
              if (dIdx > 0) {
                const [promoted] = shells.splice(dIdx, 1);
                shells.unshift(promoted);
              }
              break;
            }
          }
        }
      } else if (alreadyIdx >= 0) {
        shells[alreadyIdx].isMotherDeckShell = true;
        if (explicitDecks.length === 0 && alreadyIdx > 0) {
          const [hit] = shells.splice(alreadyIdx, 1);
          shells.unshift(hit);
        }
      } else if (explicitDecks.length === 0 && probeMotherShell && !excludeDeckHashes.some((eh) => eh && (motherShellHash.startsWith(eh) || eh.startsWith(motherShellHash)))) {
        probeMotherShell.isMotherDeckShell = true;
        shells.unshift(probeMotherShell);
      } else if (explicitDecks.length > 0 && probeMotherShell && flags['allow-foreign-shells'] !== true) {
        motherShellOmittedWarning = `MOTHER_SHELL_OMITTED: pages.json 已锁定主干母体 (${motherShellHash}) 且该母体具备完整套壳，但当前 --decks 未包含主干母体原套壳；为保持封面/目录/章节/正文母版/封底同一套模板，请将主干母体原套壳保留为方案 A（若原色相与客户 VI 不同，注明整套保亮度换肤为品牌色即可）。`;
        console.error('[yuanmou-provider WARN]', motherShellOmittedWarning);
      }
    }
    let previewsReady = 0;
    let missingPreviewSlides = 0;
    let rateLimitedCount = 0;
    let previewWarning = null;
    const trioRows = [];

    if (flags['no-previews'] !== true && shells.length > 0) {
      const itemsMap = new Map();
      for (const sh of shells) {
        for (const k of ['cover', 'agenda', 'section', 'ending']) {
          const sl = sh.slides?.[k];
          if (sl?.slideId && !itemsMap.has(sl.slideId)) itemsMap.set(sl.slideId, sl);
        }
      }
      const dlList = await downloadPreviewsWithConcurrency(Array.from(itemsMap.values()), cacheDir, previewDlOpts);
      const pathById = new Map();
      for (const r of dlList) {
        if (r?.status === 'rate_limited') rateLimitedCount++;
        if (r?.path && existsSync(r.path)) {
          pathById.set(r.slideId, r.path);
          if (r.status === 'downloaded' || r.status === 'cached') previewsReady++;
        }
      }
      const resolveLocalPreview = (sl) => {
        if (!sl) return null;
        const p = pathById.get(sl.slideId) || null;
        if (p) return p;
        if (sl.previewLocator && !/^https?:\/\//i.test(sl.previewLocator) && existsSync(sl.previewLocator)) {
          return sl.previewLocator;
        }
        return null;
      };
      // ADR-043: Drop shells whose core slides (cover/section/ending) failed preview download so 0 blank gray rows appear
      if (explicitDecks.length === 0) {
        const validShells = shells.filter((sh) => {
          const core = ['cover', 'section', 'ending'].map((k) => resolveLocalPreview(sh.slides?.[k]));
          return core.every(Boolean);
        });
        if (validShells.length === 0 && shells.length > 0) {
          previewWarning = rateLimitedCount > 0
            ? `RATE_LIMITED (HTTP 429): public trial preview quota reached (${rateLimitedCount} blocked) — pause and inform user instead of presenting blank black previews.`
            : 'ALL_PREVIEWS_FAILED: 0 complete shell previews downloaded — verify DB/provider match or network. Retry with "--public-trial" or YUANMOU_PUBLIC_TRIAL=1 — NEVER rename or modify plugin files.';
        }
        const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'];
        shells = (validShells.length > 0 ? validShells : shells).slice(0, limit).map((sh, idx) => ({
          ...sh,
          shellLabel: letters[idx] || String(idx + 1),
        }));
      }
      const assetsDir = path.join(outDir, 'assets');
      mkdirSync(assetsDir, { recursive: true });
      for (let i = 0; i < shells.length; i++) {
        const sh = shells[i];
        const rowItems = [];
        const keys = sh.slides?.agenda ? ['cover', 'agenda', 'section', 'ending'] : ['cover', 'section', 'ending'];
        keys.forEach((k, colIdx) => {
          const sl = sh.slides?.[k];
          if (!sl) return;
          const localPath = resolveLocalPreview(sl);
          if (localPath && !pathById.has(sl.slideId)) previewsReady++;
          if (localPath) {
            const dest = path.join(assetsDir, `${sl.slideId}.png`);
            copyFileSync(localPath, dest);
            sl.localPreviewPath = dest;
          } else missingPreviewSlides++;
          rowItems.push({ label: `${i + 1}-${colIdx + 1}`, path: sl.localPreviewPath || null });
        });
        const stripPath = path.join(outDir, `shell_${sh.shellLabel}.png`);
        const strip = buildLabeledRowGridPng({ rows: [{ rowLabel: String(i + 1), items: rowItems }], outPath: stripPath, cellW: 360, cellH: 202 });
        if (strip) sh.stripPngPath = strip.outPath;
        trioRows.push({ rowLabel: String(i + 1), items: rowItems });
      }
      if (!previewWarning && missingPreviewSlides > 0) {
        previewWarning = rateLimitedCount > 0
          ? `RATE_LIMITED (HTTP 429): ${rateLimitedCount} shell preview(s) blocked by daily trial quota — pause and inform user.`
          : `MISSING_PREVIEWS: ${missingPreviewSlides} shell slide preview(s) failed to download — verify DB/provider match or network.`;
      }
    } else if (explicitDecks.length === 0) {
      shells = shells.slice(0, limit);
    }

    if (customLabels.length > 0 && explicitDecks.length === 0) {
      shells.forEach((sh, i) => {
        if (customLabels[i]) sh.styleTitle = customLabels[i];
      });
    }

    let trioSheet = null;
    if (trioRows.length > 0) {
      trioSheet = buildLabeledRowGridPng({ rows: trioRows, outPath: trioPngOut, cellW: 340, cellH: 192 });
    }

    const passiveUpdate = await passiveUpdatePromise;
    const payload = {
      ok: true,
      schemaVersion: '2.3',
      curated: Boolean(explicitDecks.length > 0),
      detectedScenario: res.detectedScenario || null,
      ...(res.detectedVertical || targetVerticalForShells ? { detectedVertical: res.detectedVertical || { id: targetVerticalForShells.id, label: targetVerticalForShells.label } } : {}),
      styleQuery: res.styleQuery || styleQuery || null,
      totalEligibleDecks: res.totalEligibleDecks || 0,
      previewsReady,
      ...(missingPreviewSlides > 0 ? { missingPreviewSlides } : {}),
      ...(rateLimitedCount > 0 ? { rateLimited: true, rateLimitedCount } : {}),
      ...(previewWarning ? { previewWarning } : {}),
      ...(motherShellOmittedWarning ? { motherShellOmittedWarning } : {}),
      ...(motherShellCrossVerticalSkipped ? { motherShellCrossVerticalSkipped } : {}),
      ...(shellDbMismatchWarning ? { dbMismatchWarning: shellDbMismatchWarning } : {}),
      ...(passiveUpdate?.available ? { update: passiveUpdate } : {}),
      trioPngPath: trioSheet?.outPath || null,
      outPath: outJson,
      shells,
    };
    writeFileSync(outJson, JSON.stringify(payload, null, 2), 'utf8');
    console.log(JSON.stringify(payload, null, 2));
    return payload;
  }

  if (cmd === 'batch-search') {
    const planPath = String(flags.plan || 'YuanMouPPT/pages.json');
    const boardOut = String(flags.board || 'YuanMouPPT/selection_board.html');
    const jsonOut = String(flags.out || 'YuanMouPPT/batch_candidates.json');
    const rawPlanText = readFileSync(planPath, 'utf8');
    const plan = JSON.parse(rawPlanText);

    // ADR-030 Machine Guard: If a sibling `gaps_report.json` exists, verify it matches current `pages.json`
    // (page count + SHA-256) so AE/scripts can NEVER hand-edit pages.json while bypassing M1 `audit-gaps`!
    if (flags['allow-stale-gaps'] !== true) {
      const siblingGapsPath = path.join(path.dirname(path.resolve(planPath)), 'gaps_report.json');
      if (existsSync(siblingGapsPath)) {
        try {
          const gaps = JSON.parse(readFileSync(siblingGapsPath, 'utf8'));
          const actualCount = Array.isArray(plan.pages) ? plan.pages.length : 0;
          const mdCountMatch = String(gaps.gapFeedbackMarkdown || '').match(/总页数[：:]\s*(\d+)\s*页/);
          const recordedCount = typeof gaps.planPagesCount === 'number'
            ? gaps.planPagesCount
            : (mdCountMatch ? Number(mdCountMatch[1]) : null);
          const actualSha = createHash('sha256').update(rawPlanText).digest('hex');
          const countMismatch = recordedCount !== null && recordedCount !== actualCount;
          const shaMismatch = Boolean(gaps.planSha256 && gaps.planSha256 !== actualSha);
          if (countMismatch || shaMismatch) {
            throw new Error(
              `STALE_GAPS_REPORT: ${path.basename(planPath)} 当前为 ${actualCount} 页，但同目录 gaps_report.json 仍停留在旧版（${recordedCount ?? '?'} 页）。请交由 M1 策略总监同步重跑 validate-plan 与 audit-gaps 刷新账本（或显式传 --allow-stale-gaps）。`,
            );
          }
        } catch (err) {
          if (String(err?.message || '').startsWith('STALE_GAPS_REPORT:')) throw err;
        }
      }
    }
    // ADR-009: Default Top-3 board cards & preview downloads; wide pure-text recall pool (default 10)
    const limit = flags.limit ? Math.max(1, Number(flags.limit)) : 3;
    const recallPool = Math.max(limit, flags['recall-pool'] ? Number(flags['recall-pool']) : 10);
    const preferredTonePolarity = flags.tone ? String(flags.tone) : plan.tonePolarity || undefined;
    const globalStyleQuery = String(flags['style-query'] || flags['visual-query'] || plan.styleQuery || '').trim();
    const lockBorrowed = flags['lock-borrowed'] === true || plan.structurePlan?.lockBorrowedLayouts === true;
    const preferBorrowed = lockBorrowed || flags['prefer-borrowed'] === true || plan.structurePlan?.preferBorrowedLayouts === true;
    const anchorDeckHash = flags['anchor-deck']
      ? String(flags['anchor-deck']).trim()
      : (plan.anchorDeckHash
        ? String(plan.anchorDeckHash).trim()
        : (preferBorrowed && plan.structurePlan?.backboneDeckHash
          ? String(plan.structurePlan.backboneDeckHash).trim()
          : null));
    const anchorShell = anchorDeckHash && existsSync(dbPath) ? lookupDeckShellSlides(dbPath, anchorDeckHash) : null;

    // ADR-028: Support `--pages P07,P12` and `--reselect-from <selections.json>` partial re-selection loop
    let preselectedMap = {};
    const targetPageSet = new Set();
    if (flags.page) targetPageSet.add(String(flags.page).trim());
    if (flags.pages) {
      for (const tok of String(flags.pages).split(',').map((s) => s.trim()).filter(Boolean)) {
        targetPageSet.add(tok);
      }
    }
    const excludeSlideIds = flags.exclude
      ? String(flags.exclude).split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const excludeSet = new Set(excludeSlideIds);

    // ADR-057: Support `--keep <slideId1,slideId2>` or `--keep p05:slideId1,p05:slideId2` so user-retained candidates
    // stay visible side-by-side with newly refreshed alternatives in both the HTML board and audit contact sheets.
    const rawKeepFlag = flags.keep || flags['keep-candidates'] || flags['pin-candidates'] || '';
    const keptGlobalIds = [];
    const keptByPage = new Map();
    const allKeptSlideIds = new Set();
    if (rawKeepFlag) {
      for (const tok of String(rawKeepFlag).split(',').map((s) => s.trim()).filter(Boolean)) {
        const colonIdx = tok.indexOf(':');
        if (colonIdx > 0 && colonIdx < tok.length - 1) {
          const pk = tok.slice(0, colonIdx).trim();
          const sid = tok.slice(colonIdx + 1).trim();
          if (pk && sid) {
            if (!keptByPage.has(pk)) keptByPage.set(pk, []);
            if (!keptByPage.get(pk).includes(sid)) keptByPage.get(pk).push(sid);
            allKeptSlideIds.add(sid);
          }
        } else {
          if (!keptGlobalIds.includes(tok)) keptGlobalIds.push(tok);
          allKeptSlideIds.add(tok);
        }
      }
    }

    let reselectFromUsed = false;
    let prevBatchObj = null;
    if (existsSync(jsonOut)) {
      try { prevBatchObj = JSON.parse(readFileSync(jsonOut, 'utf8')); } catch { prevBatchObj = null; }
    }
    const prevCandidateById = new Map();
    if (prevBatchObj && Array.isArray(prevBatchObj.pages)) {
      for (const oldP of prevBatchObj.pages) {
        for (const c of [...(oldP.candidates || []), ...(oldP._reserveCandidates || [])]) {
          if (c?.slideId && !prevCandidateById.has(c.slideId)) prevCandidateById.set(c.slideId, c);
        }
      }
    }
    if (flags['reselect-from'] && existsSync(String(flags['reselect-from']))) {
      reselectFromUsed = true;
      const selObj = JSON.parse(readFileSync(String(flags['reselect-from']), 'utf8'));
      if (selObj && typeof selObj === 'object') {
        if (selObj.selected && typeof selObj.selected === 'object') {
          preselectedMap = { ...selObj.selected };
        }
        const reselectList = Array.isArray(selObj.reselect) ? selObj.reselect.map((x) => String(x).trim()).filter(Boolean) : [];
        for (const pid of reselectList) targetPageSet.add(pid);
        // Auto-exclude previously shown candidates on reselect pages EXCEPT user-pinned `--keep` IDs
        if (reselectList.length > 0 && prevBatchObj) {
          const reselectSet = new Set(reselectList);
          for (const oldP of prevBatchObj.pages || []) {
            if (reselectSet.has(String(oldP.pageId)) || reselectSet.has(String(oldP.slideIndex))) {
              for (const c of oldP.candidates || []) {
                if (c?.slideId && !allKeptSlideIds.has(c.slideId)) {
                  excludeSet.add(c.slideId);
                  if (!excludeSlideIds.includes(c.slideId)) excludeSlideIds.push(c.slideId);
                }
              }
            }
          }
        }
      }
    }

    const hasPartialFilter = targetPageSet.size > 0;
    const groupedAllPages = assignSharedLayoutGroups(plan.pages || []);
    const pagesToSearch = reselectFromUsed && targetPageSet.size === 0
      ? []
      : groupedAllPages.filter((p) => {
          if (!hasPartialFilter) return true;
          return targetPageSet.has(String(p.pageId || '')) || targetPageSet.has(String(p.slideIndex));
        });

    const globalVectorOnly = flags['vector-only'] === true;
    const explicitScenario = flags.scenario ? String(flags.scenario) : (plan.deckScenario || undefined);
    const deckScopeHashes = flags['deck-scope']
      ? String(flags['deck-scope']).split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const resolvedAnchorHash = anchorShell?.deckHash || anchorDeckHash || null;
    const allContentPages = groupedAllPages.filter((p) => {
      const pt = String(p.pageType || 'content').trim().toLowerCase();
      return pt !== 'cover' && pt !== 'section' && pt !== 'ending' && pt !== 'agenda' && pt !== 'toc';
    });
    const targetContentPages = pagesToSearch.filter((p) => {
      const pt = String(p.pageType || 'content').trim().toLowerCase();
      return pt !== 'cover' && pt !== 'section' && pt !== 'ending' && pt !== 'agenda' && pt !== 'toc';
    });

    // ADR-061: Open a single shared read-only SQLite context for the entire batch-search pass
    const sharedCtx = existsSync(dbPath)
      ? openSharedSearchContext(dbPath, { qualityDbPath: flags['quality-db'] ? String(flags['quality-db']) : undefined })
      : null;

    let cohesivePool = null;
    let useCohesivePool = false;
    let escapePages = [];
    const borrowedFallbackPageIds = [];
    let batchResults = [];
    let dbMismatchWarning = null;

    // ADR-080: Split Image-Slot Boundary strictly between `>= 6` Full Proposals vs `< 6` Partial/Quick Decks:
    //   - `>= 6` pages (full proposal): NEVER restrict or swap mature slides by initial user asset count (`guided` by default).
    //   - `< 6` pages (1-5 page quick/partial): respect explicit `--image-slot-policy strict|guided` (or `plan.imageSlotPolicy`);
    //     when unspecified and user images are scarce, emit `imageSlotPolicyPromptRequired: true` so AE asks the user upfront!
    let deckUsableAssetCount = null;
    const batchAssetCandidates = [
      flags.assets ? path.resolve(String(flags.assets)) : null,
      path.join(path.dirname(path.resolve(planPath)), 'asset_manifest.json'),
      path.resolve('YuanMouPPT/asset_manifest.json'),
    ].filter(Boolean);
    for (const ap of batchAssetCandidates) {
      if (existsSync(ap)) {
        try {
          const mf = JSON.parse(readFileSync(ap, 'utf8'));
          if (Array.isArray(mf?.assets)) {
            deckUsableAssetCount = mf.assets.filter((a) => a && a.usable !== false).length;
            break;
          }
        } catch { /* ignore */ }
      }
    }
    const isShortPartialDeck = groupedAllPages.length > 0 && groupedAllPages.length < 6;
    const rawSlotPolicy = String(flags['image-slot-policy'] || plan.imageSlotPolicy || '').trim().toLowerCase();
    const effectiveImageSlotPolicy = (rawSlotPolicy === 'strict' || rawSlotPolicy === 'guided')
      ? rawSlotPolicy
      : (isShortPartialDeck ? 'unspecified' : 'guided');
    const deckImageScarcity = effectiveImageSlotPolicy === 'strict'
      && deckUsableAssetCount !== null
      && deckUsableAssetCount <= 2;
    const imageSlotPolicyPromptRequired = Boolean(
      isShortPartialDeck
      && effectiveImageSlotPolicy === 'unspecified'
      && (deckUsableAssetCount === null || deckUsableAssetCount <= 2),
    );
    try {
      dbMismatchWarning = detectPlanDbMismatch(plan, sharedCtx?.caps, {
        forcePublicTrial,
        hasCustomProv: hasMountedCustomProvider(import.meta.url),
      });
      if (dbMismatchWarning) {
        console.error('[yuanmou-provider WARN]', dbMismatchWarning);
      }

      // ADR-045 + ADR-061: 3-Tier Scope Router (`direct` | `inherit` | `cohesive_pool`) + Gap-Driven Companion Deck Pool
      // Always feed FULL deck pages (`groupedAllPages`) into pool demand profiling so partial refreshes stay faithful.
      const scopeMode = resolveSelectionScopeMode({
        targetContentCount: targetContentPages.length,
        hasExplicitDeckScope: deckScopeHashes.length > 0,
        hasPartialFilter,
        reselectFromUsed,
        prevCohesivePool: prevBatchObj?.cohesivePool || null,
        resolvedAnchorDeckHash: resolvedAnchorHash,
        disableCompanionPool: flags['no-companion-pool'] === true,
      });
      cohesivePool = (scopeMode === 'cohesive_pool' || scopeMode === 'inherit') && existsSync(dbPath)
        ? buildCohesiveCompanionPool(dbPath, {
            contentPages: groupedAllPages,
            normalizeFn: normalizePageStructuralIntent,
            anchorDeckHash: resolvedAnchorHash,
            anchorShell,
            explicitTone: preferredTonePolarity || null,
            styleQuery: globalStyleQuery,
            scenario: explicitScenario,
            prevPool: prevBatchObj?.cohesivePool || null,
            mode: scopeMode,
          })
        : null;
      useCohesivePool = Boolean(
        cohesivePool &&
        (cohesivePool.poolHashes.length >= 2 ||
          (cohesivePool.poolHashes.length === 1 && cohesivePool.anchorDeckHash &&
            (allContentPages.length < 6 || (cohesivePool.anchorCoverage?.distinctCleanBodyCount ?? 0) >= Math.min(6, allContentPages.length)) &&
            ((cohesivePool.anchorCoverage?.tables || 0) + (cohesivePool.anchorCoverage?.photoSplits || 0) + (cohesivePool.anchorCoverage?.archetypes?.length || 0)) >= 4)),
      );
      const corePoolSet = useCohesivePool ? new Set(cohesivePool.poolHashes) : new Set();
      const companionHashSet = useCohesivePool ? new Set((cohesivePool.companionDecks || []).map((d) => d.deckHash)) : new Set();
      const effectiveTonePolarity = preferredTonePolarity || (useCohesivePool ? cohesivePool.contentPolarity : undefined) || undefined;
      const effectiveTargetHue = (useCohesivePool ? cohesivePool.contentHueFamily : null) ||
        detectHueFamilyFromVisualFields(
          globalStyleQuery,
          anchorShell?.cover?.background,
          anchorShell?.cover?.toneChrome,
          anchorShell?.cover?.visualTraits,
          anchorShell?.cover?.rawVisual,
        );
      let sessionChromeFamily = (useCohesivePool ? cohesivePool.contentChromeFamily : null) ||
        (anchorShell?.cover?.toneChrome ? extractChromeFamily(anchorShell.cover.toneChrome) : null);

      const preloadedPoolRows = (useCohesivePool && sharedCtx)
        ? preloadCohesivePoolRows(sharedCtx, cohesivePool.poolHashes, {
            anchorDeckHash: cohesivePool.anchorDeckHash,
            minStars: flags['min-stars'] !== undefined ? Number(flags['min-stars']) : 3,
          })
        : null;
      const batchIntentRowMap = sharedCtx
        ? buildBatchPageIntentRowMap(sharedCtx, pagesToSearch, {
            minStars: 3,
            preferredTonePolarity: effectiveTonePolarity || null,
          })
        : new Map();

      const preferredDeckHashes = [];
      if (useCohesivePool) {
        preferredDeckHashes.push(...cohesivePool.poolHashes);
      } else {
        if (anchorShell?.deckHash) preferredDeckHashes.push(anchorShell.deckHash);
        if (Array.isArray(plan.borrowedDecks)) {
          for (const bd of plan.borrowedDecks) {
            const h = typeof bd === 'string' ? bd : bd?.deckHash;
            if (h && !preferredDeckHashes.includes(h)) preferredDeckHashes.push(h);
          }
        }
        for (const p of plan.pages || []) {
          const h = p.borrowedFrom?.deckHash;
          if (h && !preferredDeckHashes.includes(h)) preferredDeckHashes.push(h);
        }
      }
      const recentArchetypes = [];
      // ADR-036 + ADR-045 + ADR-061: Non-group Rank-#1 dedupe + all-slot (`#1/#2/#3`) progressive diversity penalty
      const usedContentTopSlideIds = new Set(Object.values(preselectedMap || {}).map((s) => String(s).trim()).filter(Boolean));
      const usedContentTopCount = new Map();
      const boardAppearanceCount = new Map();
      for (const sid of usedContentTopSlideIds) {
        usedContentTopCount.set(sid, 1);
        boardAppearanceCount.set(sid, 1);
      }
      const softSeenRunnerUpSlideIds = new Set();
      const sharedGroupLeadTopByGroup = new Map();
      escapePages = (hasPartialFilter || reselectFromUsed) ? [...(prevBatchObj?.cohesivePool?.escapePages || [])] : [];
      const escapeCap = Math.max(1, Math.ceil(Math.max(targetContentPages.length, allContentPages.length) * 0.20));
      if (hasPartialFilter && prevBatchObj) {
        for (const oldP of prevBatchObj.pages || []) {
          const isTarget = targetPageSet.has(String(oldP.pageId)) || targetPageSet.has(String(oldP.slideIndex));
          if (isTarget || oldP.shellLocked) continue;
          const oldCands = Array.isArray(oldP.candidates) ? oldP.candidates : [];
          if (oldCands[0]?.slideId) {
            const s0 = String(oldCands[0].slideId);
            usedContentTopSlideIds.add(s0);
            usedContentTopCount.set(s0, (usedContentTopCount.get(s0) || 0) + 1);
          }
          for (let ci = 0; ci < oldCands.length; ci++) {
            const sid = oldCands[ci]?.slideId ? String(oldCands[ci].slideId) : null;
            if (!sid) continue;
            boardAppearanceCount.set(sid, (boardAppearanceCount.get(sid) || 0) + 1);
            if (ci >= 1) softSeenRunnerUpSlideIds.add(sid);
          }
        }
      }
      const planStyle = flags.style ? String(flags.style) : (plan.styleProfile || plan.deckScenario || undefined);
      const qualityMap = sharedCtx?.qualityMap || loadObjectiveItemQualityMap(flags['quality-db'] ? String(flags['quality-db']) : undefined);

      batchResults = pagesToSearch.map((p) => {
        // ADR-025: deterministically normalize Chinese/English logicType & custom topology into exact archetype/diagramFamily
        const norm = normalizePageStructuralIntent(p);
        const explicitTargetImages = resolveTargetImagesCount(p);
        const pageTypeLowPre = String(p.pageType || 'content').trim().toLowerCase();
        const isHeroOrAgendaPre = pageTypeLowPre === 'cover' || pageTypeLowPre === 'section' || pageTypeLowPre === 'ending' || pageTypeLowPre === 'agenda' || pageTypeLowPre === 'toc';
        // ADR-076: When asset_manifest shows <=2 usable real images and the page doesn't declare targetImages, default to 0
        const targetImages = explicitTargetImages !== undefined
          ? explicitTargetImages
          : (deckImageScarcity && !isHeroOrAgendaPre ? 0 : undefined);
        // ADR-044: When M1 writes comparison_table with usesTable=false & photos needed (e.g. side-by-side dual game cards),
        // route to matrix_grid so Excel tables don't hijack visual 2-column comparison slides.
        const effectiveArchetype = (norm.archetype === 'comparison_table' && p.topology?.usesTable === false && (targetImages ?? 0) >= 1)
          ? 'matrix_grid'
          : norm.archetype;
        const effectiveDiagram = norm.diagramFamily;
        const capacityTier = norm.capacityTier || undefined;
        const targetNodeCount = Number(p.topology?.cardCount || p.topology?.nodeCount || 0) || undefined;
        const pagePreferredDecks = (!useCohesivePool && p.borrowedFrom?.deckHash)
          ? [p.borrowedFrom.deckHash, ...preferredDeckHashes.filter((h) => h !== p.borrowedFrom.deckHash)]
          : preferredDeckHashes;
        const pageTypeLow = String(p.pageType || 'content').trim().toLowerCase();
        const isHeroOrAgenda = pageTypeLow === 'cover' || pageTypeLow === 'section' || pageTypeLow === 'ending' || pageTypeLow === 'agenda' || pageTypeLow === 'toc';

        // ADR-028: When `--anchor-deck` already locked the Visual Shell at Pause #1, lock Cover / Section / Ending
        // (and Agenda if the shell includes one) in-place directly — NEVER make the user re-pick shells at Pause #2!
        if (anchorShell && isHeroOrAgenda) {
          const shellKey = pageTypeLow === 'cover'
            ? 'cover'
            : (pageTypeLow === 'section' ? 'section' : (pageTypeLow === 'ending' ? 'ending' : 'agenda'));
          const allowLockAgenda = shellKey !== 'agenda' || flags['unlock-agenda'] !== true;
          const shellSlide = allowLockAgenda ? anchorShell[shellKey] : null;
          if (shellSlide && !excludeSet.has(shellSlide.slideId)) {
            const lockedCand = {
              ...shellSlide,
              score: 100,
              fromAnchorShell: true,
              sameScenarioMatch: true,
            };
            return {
              pageId: p.pageId || `p${String(p.slideIndex).padStart(2, '0')}`,
              slideIndex: p.slideIndex,
              title: p.title,
              pageType: p.pageType || 'content',
              pageRole: p.pageRole,
              archetype: effectiveArchetype,
              diagramFamily: effectiveDiagram ?? null,
              visualRelation: p.visualRelation || null,
              capacityTier: capacityTier || null,
              hardEntities: Array.isArray(p.hardEntities) ? p.hardEntities : [],
              shellLocked: true,
              recallPoolEvaluated: 1,
              candidates: [lockedCand],
              _reserveCandidates: [],
            };
          }
        }

        // ADR-068: Opt-in `--lock-borrowed` locks healthy M1 mother/grafted content slides in-place
        // (recolored to chosen VI by M3), falling back to normal library search on missing/1-star/blacklisted/defect slides.
        const lockedBorrowMode = String(p.borrowedFrom?.borrowMode || '').trim();
        const lockedBorrowSlideId = p.borrowedFrom?.contentPageId ? String(p.borrowedFrom.contentPageId) : null;
        if (lockBorrowed && !isHeroOrAgenda && lockedBorrowSlideId && lockedBorrowMode !== 'original' && existsSync(dbPath)) {
          const isExcludedOrBlacklisted = excludeSet.has(lockedBorrowSlideId) || Boolean(qualityMap.get(lockedBorrowSlideId)?.blacklisted);
          let lockedCand = null;
          if (!isExcludedOrBlacklisted) {
            lockedCand = lookupSlideById(dbPath, lockedBorrowSlideId, { sharedContext: sharedCtx || undefined }, sharedCtx);
            // ADR-081 Source 1: Borrowed business slides belong 100% to M1!
            // NEVER drop M1's content-selected slide (e.g. 1-star Message House, 2-star Slogan/lookbook, or buyer-live slides)
            // on subjective star score; reject ONLY physically broken/blocked/missing previews or explicit blacklist!
            if (lockedCand && isPhysicallyBrokenSlide(lockedCand)) {
              lockedCand = null;
            }
          }
          if (lockedCand) {
            // ADR-080: Permanently deleted `needsScarcitySoftSwap`!
            // M2 MUST NEVER silently swap M1's chosen `borrowedFrom.contentPageId` behind the scenes by `archetype`
            // (which previously hijacked A1-A5 audience slides into KFS and decision-path slides into 小红盟).
            if (lockedCand.score === undefined) lockedCand.score = 98;
            lockedCand.fromM1Reference = true;
            lockedCand.m1SlotPassThrough = true;
            lockedCand.m1BorrowedRecolor = true;
            if (lockedBorrowMode === 'direct_reuse') lockedCand.m1DirectReuse = true;
            if (lockedCand.archetype) recentArchetypes.push(lockedCand.archetype);
            if (!sessionChromeFamily && lockedCand.toneChrome) {
              sessionChromeFamily = extractChromeFamily(lockedCand.toneChrome);
            }
            return {
              pageId: p.pageId || `p${String(p.slideIndex).padStart(2, '0')}`,
              slideIndex: p.slideIndex,
              title: p.title,
              pageType: p.pageType || 'content',
              pageRole: p.pageRole,
              archetype: effectiveArchetype,
              diagramFamily: effectiveDiagram ?? null,
              visualRelation: p.visualRelation || null,
              capacityTier: capacityTier || null,
              hardEntities: Array.isArray(p.hardEntities) ? p.hardEntities : [],
              borrowedFrom: p.borrowedFrom,
              borrowedLocked: true,
              recallPoolEvaluated: 1,
              candidates: [lockedCand],
              _reserveCandidates: [],
            };
          }
          borrowedFallbackPageIds.push(String(p.pageId || `p${String(p.slideIndex).padStart(2, '0')}`));
        }

        const pageIdStr = String(p.pageId || `p${String(p.slideIndex).padStart(2, '0')}`);
        const pageKeepIds = [
          ...(keptByPage.get(pageIdStr) || []),
          ...(keptByPage.get(String(p.slideIndex)) || []),
          ...(keptGlobalIds.length > 0 ? keptGlobalIds : []),
        ].filter((id, idx, arr) => id && arr.indexOf(id) === idx && !excludeSet.has(id));
        const groupKey = p.sharedLayoutGroup ? String(p.sharedLayoutGroup) : null;
        const groupLeadTopId = groupKey ? sharedGroupLeadTopByGroup.get(groupKey) : null;
        const useScopedPoolForPage = useCohesivePool && !isHeroOrAgenda;
        const basePageExcludeIds = (isHeroOrAgenda || useScopedPoolForPage)
          ? excludeSlideIds
          : [...new Set([...excludeSlideIds, ...usedContentTopSlideIds].filter((id) => !groupLeadTopId || id !== groupLeadTopId))];
        const pageExcludeIds = pageKeepIds.length > 0
          ? [...new Set([...basePageExcludeIds, ...pageKeepIds])]
          : basePageExcludeIds;
        const pageSoftPenalizeIds = (isHeroOrAgenda || useScopedPoolForPage)
          ? []
          : [...softSeenRunnerUpSlideIds].filter((id) => !groupLeadTopId || id !== groupLeadTopId);
        let pageSoftPenaltyMap = null;
        if (useScopedPoolForPage) {
          pageSoftPenaltyMap = new Map();
          const seenIds = new Set([...usedContentTopCount.keys(), ...boardAppearanceCount.keys()]);
          for (const id of seenIds) {
            if (groupLeadTopId && id === groupLeadTopId) continue;
            const topCnt = usedContentTopCount.get(id) || 0;
            const totalCnt = boardAppearanceCount.get(id) || 0;
            const runnerCnt = Math.max(0, totalCnt - topCnt);
            const pen = Math.min(36, topCnt * 14 + runnerCnt * 6);
            if (pen > 0) pageSoftPenaltyMap.set(id, pen);
          }
        }
        const pageIntentTerms = extractPageIntentTerms(p);
        const pageIntentQuery = pageIntentTerms.join(' ');
        const pageBatchIntentRows = batchIntentRowMap.get(pageIdStr) || null;
        const pageUsedTopIds = groupLeadTopId
          ? new Set([...usedContentTopSlideIds].filter((id) => id !== groupLeadTopId))
          : usedContentTopSlideIds;

        const pageSearchOpts = {
          pageType: p.pageType,
          pageRole: p.pageRole,
          archetype: effectiveArchetype,
          diagramFamily: effectiveDiagram,
          styleProfile: p.styleProfile || planStyle,
          scenario: explicitScenario,
          deckScenario: plan.deckScenario,
          deckScopeHashes: useScopedPoolForPage ? cohesivePool.poolHashes : deckScopeHashes,
          relaxMmrDeckLock: useScopedPoolForPage,
          anchorDeckHash: cohesivePool?.anchorDeckHash || resolvedAnchorHash,
          styleQuery: globalStyleQuery || undefined,
          pageIntentQuery: pageIntentQuery || undefined,
          targetHueFamily: effectiveTargetHue || undefined,
          visualQuery: [globalStyleQuery, norm.inferredKeywords].filter(Boolean).join(' '),
          sharedContext: sharedCtx || undefined,
          preloadedPoolRows: useScopedPoolForPage ? preloadedPoolRows : undefined,
          batchIntentRows: !useScopedPoolForPage ? (pageBatchIntentRows || undefined) : undefined,
          capacityTier,
          minTextSlots: norm.minTextSlots,
          targetNodeCount,
          targetImages,
          vectorOnly: globalVectorOnly || p.vectorOnly === true,
          preferredTonePolarity: effectiveTonePolarity,
          strictTonePolarity: flags['strict-tone'] === true,
          strictHeroTone: flags['strict-hero-tone'] === true,
          preferredDeckHashes: pagePreferredDecks,
          sessionChromeFamily,
          recentArchetypes,
          excludeSlideIds: pageExcludeIds,
          softPenalizeSlideIds: pageSoftPenalizeIds,
          softPenaltyMap: pageSoftPenaltyMap,
          minStars: flags['min-stars'] !== undefined ? Number(flags['min-stars']) : undefined,
          limit: recallPool,
        };
        let fullPool = [];
        let coreAdequate = false;
        if (useScopedPoolForPage && existsSync(dbPath)) {
          ({ fullPool, coreAdequate } = runCohesivePoolSearchForPage({
            dbPath,
            searchFn: searchSlidesV2,
            page: p,
            pageSearchOpts,
            companionHashSet,
            effectiveArchetype,
            capacityTier,
            targetImages,
            effectiveTonePolarity,
            effectiveTargetHue,
            reselectFromUsed,
            limit,
            recallPool,
            excludeSlideIds: pageExcludeIds,
            usedTopSlideIds: pageUsedTopIds,
            boardAppearanceCount,
            batchIntentRows: pageBatchIntentRows,
            escapePages,
            escapeCap,
          }));
          // ADR-071 (P0-1): If an unborrowed `original` page has weak/zero topic overlap with cohesive-pool Top 1,
          // bypass the 3-deck cohesive pool so unrelated phone/water decks aren't forced onto niche business modules!
          const isUnborrowedOriginal = !p.borrowedFrom || p.borrowedFrom.borrowMode === 'original';
          if (isUnborrowedOriginal && fullPool.length > 0 && pageIntentTerms.length > 0) {
            const topText = `${fullPool[0]?.rawTitle || ''} ${fullPool[0]?.businessPurpose || ''} ${fullPool[0]?.businessTopic || ''}`.toLowerCase();
            const hitsTop = pageIntentTerms.some((term) => term.length >= 2 && topText.includes(term.toLowerCase()));
            if (!hitsTop) {
              const globalRes = searchSlidesV2(dbPath, {
                ...pageSearchOpts,
                deckScopeHashes: deckScopeHashes,
                relaxMmrDeckLock: false,
                preloadedPoolRows: undefined,
                batchIntentRows: pageBatchIntentRows || undefined,
              });
              const globalCands = globalRes?.candidates || [];
              const hitsGlobal = globalCands[0] && pageIntentTerms.some((term) => {
                const gTxt = `${globalCands[0]?.rawTitle || ''} ${globalCands[0]?.businessPurpose || ''} ${globalCands[0]?.businessTopic || ''}`.toLowerCase();
                return term.length >= 2 && gTxt.includes(term.toLowerCase());
              });
              if (hitsGlobal) {
                fullPool = [...globalCands];
                coreAdequate = true;
              }
            }
          }
        } else {
          fullPool = [...((existsSync(dbPath) ? searchSlidesV2(dbPath, pageSearchOpts) : { candidates: [] }).candidates || [])];
        }

        // ADR-081 Source 1: For unborrowed original content pages, M2 ONLY assigns framework-neutral container layouts
        // (physically excluding slides bound to mismatched named frameworks like KFS/AISAS/SWOT/小红盟 and preferring universal/adaptable containers over scene_specific).
        const isUnborrowedContentPage = !isHeroOrAgenda && (!p.borrowedFrom || p.borrowedFrom.borrowMode === 'original' || !p.borrowedFrom.contentPageId);
        if (isUnborrowedContentPage && fullPool.length > 0) {
          const neutralPool = fullPool.filter((c) => !hasMismatchedNamedFramework(c, p).hijacked);
          if (neutralPool.length > 0) {
            fullPool = neutralPool;
          }
          const nonSceneSpecific = fullPool.filter((c) => String(c?.transferability || '').toLowerCase() !== 'scene_specific');
          if (nonSceneSpecific.length >= Math.min(limit, 2)) {
            fullPool = [...nonSceneSpecific, ...fullPool.filter((c) => String(c?.transferability || '').toLowerCase() === 'scene_specific')];
          }
        }

        // ADR-026 + ADR-036 + ADR-045 + ADR-066 + ADR-081 (M1 Borrowed Slide Authority & Direct Reuse Auto-Pin):
        const isDirectReusePage = String(p.borrowedFrom?.borrowMode || '').trim() === 'direct_reuse';
        const pinM1Borrowed = preferBorrowed || isDirectReusePage;
        const borrowedSlideId = p.borrowedFrom?.contentPageId ? String(p.borrowedFrom.contentPageId) : null;
        if (borrowedSlideId && !excludeSet.has(borrowedSlideId) && !qualityMap.get(borrowedSlideId)?.blacklisted && existsSync(dbPath)) {
          const existingIdx = fullPool.findIndex((c) => c.slideId === borrowedSlideId);
          let m1Cand = null;
          if (existingIdx >= 0) {
            [m1Cand] = fullPool.splice(existingIdx, 1);
          } else {
            m1Cand = lookupSlideById(dbPath, borrowedSlideId, pageSearchOpts, sharedCtx);
            if (m1Cand && m1Cand.score === undefined) m1Cand.score = 72;
          }
          if (m1Cand) {
            if (isPhysicallyBrokenSlide(m1Cand)) {
              m1Cand = null;
            } else if (!pinM1Borrowed && (Number(m1Cand.stars || 0) <= 1 || hasSevereDefect(m1Cand))) {
              // When NOT in preferBorrowed/direct_reuse mode, only block 1-star non-pinned suggestions unless clean
              if (isDirectReusePage) m1Cand = null;
            }
          }
          let m1PoolVerdict = 'keep_normal';
          if (m1Cand && useScopedPoolForPage && !pinM1Borrowed) {
            m1PoolVerdict = evaluateM1PassThroughInPool(m1Cand, {
              corePoolSet,
              targetPolarity: effectiveTonePolarity || null,
              targetHueFamily: effectiveTargetHue || null,
              coreAdequate,
            }).action;
            if (m1PoolVerdict === 'drop') m1Cand = null;
          }
          if (m1Cand) {
            m1Cand.fromM1Reference = true;
            m1Cand.m1SlotPassThrough = true;
            if (pinM1Borrowed) {
              if (isDirectReusePage) m1Cand.m1DirectReuse = true;
              m1Cand.m1BorrowedRecolor = true;
              m1Cand.m1DemotedReference = false;
              fullPool.unshift(m1Cand);
            } else {
              const m1Stars = Number(m1Cand.stars || 0);
              const pageWantsPhoto = effectiveArchetype === 'evidence_showcase' || String(p.pageRole || '').trim() === '内容示例' || String(p.pageRole || '').trim() === '案例展示';
              const photoMismatch = pageTypeLow === 'content' && !pageWantsPhoto && isPhotoDumpSlide(m1Cand);
              const m1Arch = String(m1Cand.archetype || '').trim().toLowerCase();
              const archMismatch = Boolean(
                pageTypeLow === 'content' &&
                effectiveArchetype &&
                effectiveArchetype !== 'editorial_freeform' &&
                effectiveArchetype !== 'hero_statement' &&
                m1Arch &&
                m1Arch !== effectiveArchetype &&
                !(effectiveArchetype === 'comparison_table' && m1Arch === 'comparison_table') &&
                !(effectiveArchetype === 'event_rundown' && m1Arch === 'process_pipeline'),
              );
              const isLowQualityOrMismatch = m1PoolVerdict === 'demote_reference' || m1Stars < 3 || photoMismatch || (archMismatch && m1Stars < 4);
              if (isLowQualityOrMismatch && fullPool.length > 0) {
                m1Cand.m1DemotedReference = true;
                const insertAt = Math.min(Math.max(1, limit - 1), fullPool.length);
                fullPool.splice(insertAt, 0, m1Cand);
              } else {
                m1Cand.m1DemotedReference = false;
                fullPool.unshift(m1Cand);
              }
            }
          }
        }

        // ADR-057: Prepend user-pinned `--keep` candidates (reusing prevBatchObj or DB lookup) ahead of fresh alternatives
        const pinnedCandidates = [];
        for (const keepId of pageKeepIds) {
          let keptCand = prevCandidateById.has(keepId) ? { ...prevCandidateById.get(keepId) } : null;
          if (!keptCand && existsSync(dbPath)) {
            keptCand = lookupSlideById(dbPath, keepId, pageSearchOpts, sharedCtx);
          }
          if (keptCand) {
            keptCand.pinnedByUser = true;
            keptCand.keptFromPreviousRound = true;
            const dupIdx = fullPool.findIndex((c) => c?.slideId === keptCand.slideId);
            if (dupIdx >= 0) fullPool.splice(dupIdx, 1);
            pinnedCandidates.push(keptCand);
          }
        }
        if (pinnedCandidates.length > 0) {
          fullPool = [...pinnedCandidates, ...fullPool];
        } else if (!isHeroOrAgenda && !groupLeadTopId && !pinM1Borrowed && fullPool.length > 1) {
          // ADR-080: Hard Rank-#1 deduplication lock across free-selected generic content slides
          // (prevents 3-4 unborrowed pages inside a scoped pool from colliding onto the exact same generic table slide).
          if (fullPool[0]?.slideId && usedContentTopSlideIds.has(fullPool[0].slideId)) {
            const altIdx = fullPool.findIndex((c) => c?.slideId && !usedContentTopSlideIds.has(c.slideId) && Number(c.score || 0) >= 50);
            if (altIdx > 0) {
              const [altCand] = fullPool.splice(altIdx, 1);
              fullPool.unshift(altCand);
            }
          }
        }
        const pageBoardLimit = pinnedCandidates.length > 0
          ? (flags.limit ? Math.max(limit, pinnedCandidates.length) : Math.max(limit, pinnedCandidates.length + 2))
          : limit;
        const widePoolCount = fullPool.length;
        const candidates = fullPool.slice(0, pageBoardLimit);
        const reserveCandidates = fullPool.slice(pageBoardLimit, Math.max(recallPool, pageBoardLimit));

        const top = candidates[0];
        const isNonLeadGroupSibling = Boolean(groupKey && groupLeadTopId);
        if (!isHeroOrAgenda && top?.slideId) {
          usedContentTopSlideIds.add(top.slideId);
          if (!isNonLeadGroupSibling) {
            usedContentTopCount.set(top.slideId, (usedContentTopCount.get(top.slideId) || 0) + 1);
          }
          if (groupKey && !sharedGroupLeadTopByGroup.has(groupKey)) {
            sharedGroupLeadTopByGroup.set(groupKey, top.slideId);
          }
        }
        if (!isHeroOrAgenda && !isNonLeadGroupSibling) {
          for (let ci = 0; ci < candidates.length; ci++) {
            const sid = candidates[ci]?.slideId;
            if (!sid) continue;
            boardAppearanceCount.set(sid, (boardAppearanceCount.get(sid) || 0) + 1);
            if (!useScopedPoolForPage && ci >= 1) softSeenRunnerUpSlideIds.add(sid);
          }
        }
        if (!useCohesivePool && !anchorShell && top?.deckHash && Number(top.stars || 0) >= 4 && !preferredDeckHashes.includes(top.deckHash)) {
          preferredDeckHashes.push(top.deckHash);
        }
        if (!sessionChromeFamily && top?.toneChrome) {
          sessionChromeFamily = extractChromeFamily(top.toneChrome);
        }
        if (top?.archetype) {
          recentArchetypes.push(top.archetype);
        }
        return {
          pageId: p.pageId || `p${String(p.slideIndex).padStart(2, '0')}`,
          slideIndex: p.slideIndex,
          title: p.title,
          pageType: p.pageType || 'content',
          pageRole: p.pageRole,
          archetype: effectiveArchetype,
          diagramFamily: effectiveDiagram ?? null,
          visualRelation: p.visualRelation || null,
          capacityTier: capacityTier || null,
          hardEntities: Array.isArray(p.hardEntities) ? p.hardEntities : [],
          ...(p.borrowedFrom ? { borrowedFrom: p.borrowedFrom } : {}),
          recallPoolEvaluated: widePoolCount,
          ...(p.sharedLayoutGroup ? {
            sharedLayoutGroup: p.sharedLayoutGroup,
            sharedGroupLabel: p.sharedGroupLabel,
            sharedGroupMembers: p.sharedGroupMembers,
            isSharedGroupLead: p.isSharedGroupLead,
          } : {}),
          candidates,
          _reserveCandidates: reserveCandidates,
        };
      });
    } finally {
      sharedCtx?.close();
    }

    let previewsDownloaded = 0;
    let previewBackfills = 0;
    let boardRateLimitedCount = 0;
    const boardAssetsDir = path.join(path.dirname(path.resolve(boardOut)), 'board_assets');
    if (flags['no-previews'] !== true) {
      const fetchPreviewBatch = async (items) => {
        if (items.length === 0) return new Map();
        const dlResults = await downloadPreviewsWithConcurrency(items, cacheDir, previewDlOpts);
        const map = new Map();
        for (const r of dlResults) {
          if (r?.status === 'rate_limited') boardRateLimitedCount++;
          if (r?.path && existsSync(r.path)) {
            map.set(r.slideId, r.path);
            if (r.status === 'downloaded' || r.status === 'cached') previewsDownloaded++;
          }
        }
        return map;
      };

      const attachPreview = (c, pathById) => {
        let cached = pathById.get(c.slideId) || null;
        if (!cached && c.previewLocator && !/^https?:\/\//i.test(c.previewLocator) && existsSync(c.previewLocator)) {
          cached = c.previewLocator;
          previewsDownloaded++;
        }
        c.localPreviewPath = cached;
        if (cached) {
          mkdirSync(boardAssetsDir, { recursive: true });
          const destFile = `${c.slideId}.png`;
          copyFileSync(cached, path.join(boardAssetsDir, destFile));
          c.boardAssetRelPath = `board_assets/${destFile}`;
          return true;
        }
        return Boolean(c.previewLocator && /^https?:\/\//i.test(c.previewLocator));
      };

      const uniqueItemsMap = new Map();
      for (const page of batchResults) {
        for (const c of page.candidates) {
          if (!uniqueItemsMap.has(c.slideId)) uniqueItemsMap.set(c.slideId, c);
        }
      }
      const primaryPathById = await fetchPreviewBatch(Array.from(uniqueItemsMap.values()));

      // R9 (ADR-021): Auto-backfill from Top-10 reserve pool whenever a Top-3 candidate 404s on preview download
      const backfillQueueMap = new Map();
      const pagesNeedingBackfill = [];
      for (const page of batchResults) {
        const okList = [];
        let missingSlots = 0;
        for (const c of page.candidates) {
          if (attachPreview(c, primaryPathById)) okList.push(c);
          else missingSlots++;
        }
        if (missingSlots > 0 && Array.isArray(page._reserveCandidates) && page._reserveCandidates.length > 0) {
          const reserveSlice = page._reserveCandidates.slice(0, missingSlots + 2);
          for (const rc of reserveSlice) {
            if (!backfillQueueMap.has(rc.slideId)) backfillQueueMap.set(rc.slideId, rc);
          }
          pagesNeedingBackfill.push({ page, okList, missingSlots, reserveSlice });
        }
      }
      if (backfillQueueMap.size > 0) {
        const reservePathById = await fetchPreviewBatch(Array.from(backfillQueueMap.values()));
        for (const entry of pagesNeedingBackfill) {
          const seen = new Set(entry.okList.map((c) => c.slideId));
          for (const rc of entry.reserveSlice) {
            if (entry.okList.length >= limit) break;
            if (seen.has(rc.slideId)) continue;
            if (attachPreview(rc, reservePathById)) {
              entry.okList.push(rc);
              seen.add(rc.slideId);
              previewBackfills++;
            }
          }
          if (entry.okList.length > 0) {
            entry.page.candidates = entry.okList;
          }
        }
      }
    }
    for (const page of batchResults) {
      delete page._reserveCandidates;
    }

    let finalPages = batchResults;
    if ((hasPartialFilter || reselectFromUsed) && existsSync(jsonOut)) {
      try {
        const prev = JSON.parse(readFileSync(jsonOut, 'utf8'));
        if (Array.isArray(prev?.pages) && prev.pages.length > 0) {
          const updatedByKey = new Map();
          for (const r of batchResults) {
            updatedByKey.set(String(r.pageId), r);
            updatedByKey.set(String(r.slideIndex), r);
          }
          let replaced = false;
          finalPages = prev.pages.map((oldP) => {
            const match = updatedByKey.get(String(oldP.pageId)) || updatedByKey.get(String(oldP.slideIndex));
            if (match) {
              replaced = true;
              return match;
            }
            return oldP;
          });
          if (!replaced && batchResults.length > 0) {
            finalPages = [...prev.pages, ...batchResults];
          }
        }
      } catch {
        finalPages = batchResults;
      }
    }

    const persistedCohesivePool = useCohesivePool
      ? { ...cohesivePool, escapePages: [...new Set([...(prevBatchObj?.cohesivePool?.escapePages || []), ...escapePages])] }
      : (prevBatchObj?.cohesivePool && (hasPartialFilter || reselectFromUsed) ? prevBatchObj.cohesivePool : null);

    mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true });
    writeFileSync(
      jsonOut,
      JSON.stringify({
        schemaVersion: '2.3',
        ...(lockBorrowed ? { lockBorrowed: true } : {}),
        ...(anchorShell ? { anchorDeckHash: anchorShell.deckHash, anchorDeckFileName: anchorShell.fileName } : (anchorDeckHash ? { anchorDeckHash } : {})),
        ...(globalStyleQuery ? { styleQuery: globalStyleQuery } : {}),
        ...(dbMismatchWarning ? { dbMismatchWarning } : {}),
        ...(persistedCohesivePool ? { cohesivePool: persistedCohesivePool } : {}),
        pages: finalPages,
      }, null, 2),
      'utf8',
    );
    const boardBaseForInline = path.dirname(path.resolve(boardOut));
    const uniqueBoardThumbs = [];
    for (const pg of finalPages || []) {
      for (const c of pg?.candidates || []) {
        if (!c?.slideId) continue;
        const absRel = c.boardAssetRelPath ? path.resolve(boardBaseForInline, c.boardAssetRelPath) : null;
        const srcPath = (absRel && existsSync(absRel))
          ? absRel
          : (c.localPreviewPath && existsSync(c.localPreviewPath) ? c.localPreviewPath : null);
        if (srcPath) uniqueBoardThumbs.push({ id: c.slideId, filePath: srcPath });
      }
    }
    const inlineImagesMap = uniqueBoardThumbs.length > 0
      ? await encodeCompressedBoardThumbnails(uniqueBoardThumbs)
      : null;
    const html = buildSelectionBoardHtml(finalPages, { boardOut, preselectedMap, cohesivePool: persistedCohesivePool, inlineImagesMap, dbMismatchWarning });
    mkdirSync(path.dirname(path.resolve(boardOut)), { recursive: true });
    writeFileSync(boardOut, html, 'utf8');

    // ADR-026 + ADR-028 + ADR-068: Auto-stitch compact M2 Pre-Audit Contact Sheets focused on unlocked selectable pages
    const auditSheets = [];
    const pagesForAudit = finalPages.filter((pg) => !pg.shellLocked && !pg.borrowedLocked);
    const auditTargetPages = pagesForAudit;
    if (previewsDownloaded > 0 && auditTargetPages.length > 0 && flags['no-audit-sheets'] !== true) {
      const boardBaseDir = path.dirname(path.resolve(boardOut));
      const rowsPerSheet = 4;
      for (let start = 0; start < auditTargetPages.length; start += rowsPerSheet) {
        const slice = auditTargetPages.slice(start, start + rowsPerSheet);
        const sheetIdx = Math.floor(start / rowsPerSheet) + 1;
        const gridRows = slice.map((pg) => ({
          rowLabel: String(pg.slideIndex ?? ''),
          items: (pg.candidates || []).map((c, cIdx) => {
            const imgAbs = c.boardAssetRelPath
              ? path.join(boardBaseDir, c.boardAssetRelPath)
              : (c.localPreviewPath || null);
            return {
              label: `${pg.slideIndex ?? '?'}-${cIdx + 1}`,
              path: imgAbs && existsSync(imgAbs) ? imgAbs : null,
            };
          }),
        }));
        const sheetOut = path.join(boardBaseDir, `board_audit_sheet_${sheetIdx}.png`);
        const built = buildLabeledRowGridPng({ rows: gridRows, outPath: sheetOut, cellW: 320, cellH: 180 });
        if (built) {
          auditSheets.push({
            sheetIndex: sheetIdx,
            path: built.outPath,
            pageIds: slice.map((pg) => pg.pageId),
          });
        }
      }
    }

    const shellLockedCount = finalPages.filter((pg) => pg.shellLocked).length;
    const borrowedLockedCount = finalPages.filter((pg) => pg.borrowedLocked).length;
    const selectablePagesCount = Math.max(0, finalPages.length - shellLockedCount - borrowedLockedCount);
    const allPagesLocked = selectablePagesCount === 0;
    const summary = {
      ok: true,
      boardLimitPerPage: limit,
      recallPoolPerPage: recallPool,
      ...(lockBorrowed ? { lockBorrowed: true } : {}),
      ...(anchorShell ? { anchorDeckHash: anchorShell.deckHash, anchorDeckFileName: anchorShell.fileName } : {}),
      pagesCount: finalPages.length,
      shellLockedCount,
      borrowedLockedCount,
      selectablePagesCount,
      allPagesLocked,
      ...(borrowedFallbackPageIds.length > 0 ? { borrowedFallbackPageIds } : {}),
      ...(deckUsableAssetCount !== null ? { deckUsableAssetCount, deckImageScarcity } : {}),
      imageSlotPolicy: effectiveImageSlotPolicy,
      ...(imageSlotPolicyPromptRequired ? {
        imageSlotPolicyPromptRequired: true,
        imageSlotPolicyQuestion: '当前为少于 6 页的局部制作且可用图片较少：请先向用户确认图片槽位是否按现有供图数严格限制（--image-slot-policy strict vs guided）。',
      } : {}),
      updatedPagesCount: batchResults.length,
      previewsReady: previewsDownloaded,
      previewBackfills,
      ...(boardRateLimitedCount > 0 ? { rateLimited: true, rateLimitedCount: boardRateLimitedCount } : {}),
      ...(dbMismatchWarning ? { dbMismatchWarning } : {}),
      ...(boardRateLimitedCount > 0
        ? { previewWarning: `RATE_LIMITED (HTTP 429): ${boardRateLimitedCount} board candidate preview(s) blocked by daily trial quota — pause and inform user.` }
        : (flags['no-previews'] !== true && previewsDownloaded === 0 && finalPages.some((pg) => (pg.candidates || []).length > 0)
          ? { previewWarning: 'ALL_PREVIEWS_FAILED: 0 board candidate previews downloaded — verify DB/provider match or network. Retry with "--public-trial" or YUANMOU_PUBLIC_TRIAL=1 — NEVER rename or modify plugin files.' }
          : {})),
      boardAssetsDir: previewsDownloaded > 0 ? boardAssetsDir : null,
      auditSheets,
      candidatesJson: path.resolve(jsonOut),
      selectionBoardHtml: path.resolve(boardOut),
      boardBytes: Buffer.byteLength(html, 'utf8'),
    };
    console.log(JSON.stringify(summary, null, 2));
    return summary;
  }

  if (cmd === 'build-blueprint') {
    const candidatesPath = String(flags.candidates || 'YuanMouPPT/batch_candidates.json');
    const selectionsPath = flags.selections ? String(flags.selections) : null;
    const outPath = String(flags.out || 'YuanMouPPT/deck_blueprint.json');
    const refsOutDir = flags['refs-out']
      ? path.resolve(String(flags['refs-out']))
      : path.resolve(path.dirname(path.resolve(outPath)), 'refs');
    const batch = JSON.parse(readFileSync(candidatesPath, 'utf8'));
    const rawSelections = selectionsPath && existsSync(selectionsPath)
      ? JSON.parse(readFileSync(selectionsPath, 'utf8'))
      : {};

    // ADR-028: Support structured `{ lockedShell, selected, reselect }`, `{ selections }`, and legacy flat maps
    let selections = {};
    if (rawSelections && typeof rawSelections === 'object') {
      if (Array.isArray(rawSelections.reselect) && rawSelections.reselect.length > 0 && flags['allow-partial'] !== true) {
        throw new Error(
          `RESELECT_PENDING: selections.json 尚有 ${rawSelections.reselect.length} 页未勾选待重选 (${rawSelections.reselect.join(', ')})，请先执行 batch-search --reselect-from 重新选版（或显式传 --allow-partial）。`,
        );
      }
      if (rawSelections.lockedShell || rawSelections.selected) {
        selections = {
          ...(rawSelections.lockedShell && typeof rawSelections.lockedShell === 'object' ? rawSelections.lockedShell : {}),
          ...(rawSelections.selected && typeof rawSelections.selected === 'object' ? rawSelections.selected : {}),
        };
      } else if (rawSelections.selections && typeof rawSelections.selections === 'object') {
        selections = { ...rawSelections.selections };
      } else {
        selections = { ...rawSelections };
      }
    }

    const pagesList = batch.pages || [];
    const candidateById = new Map();
    for (const p of pagesList) {
      for (const c of p.candidates || []) {
        if (c?.slideId && !candidateById.has(c.slideId)) {
          candidateById.set(c.slideId, c);
        }
      }
    }

    const groupLeadChosen = new Map();
    for (const p of pagesList) {
      const grp = p.sharedLayoutGroup;
      if (!grp || groupLeadChosen.has(grp)) continue;
      if (!p.isSharedGroupLead && pagesList.some((x) => x.sharedLayoutGroup === grp && x.isSharedGroupLead)) {
        continue;
      }
      const leadPickedId = selections[String(p.pageId)]
        || selections[String(p.slideIndex)]
        || selections[`grp:${grp}`];
      const leadChosen = (leadPickedId
        ? ((p.candidates || []).find((c) => c.slideId === leadPickedId) || candidateById.get(leadPickedId))
        : null) || p.candidates?.[0] || null;
      if (leadChosen) groupLeadChosen.set(grp, leadChosen);
    }

    // ADR-064 + ADR-077: Resolve planDocForSeed + unified anchorDeckHash & contentMaster early so every blueprint slide
    // carries exact sourceDeckHash / sameAsAnchorDeck provenance and all donor template brand tokens enter forbiddenTerms.
    const planCandidates = [
      flags.plan ? path.resolve(String(flags.plan)) : null,
      path.join(path.dirname(path.resolve(candidatesPath)), 'pages.json'),
      path.join(path.dirname(path.resolve(outPath)), 'pages.json'),
    ].filter(Boolean);
    let planDocForSeed = null;
    for (const pp of planCandidates) {
      if (existsSync(pp)) {
        try {
          planDocForSeed = JSON.parse(readFileSync(pp, 'utf8'));
          break;
        } catch { /* ignore */ }
      }
    }
    const blueprintAnchorHash = String(
      batch.anchorDeckHash
      || planDocForSeed?.anchorDeckHash
      || planDocForSeed?.structurePlan?.backboneDeckHash
      || '',
    ).trim() || null;
    const blueprintAnchorShell = blueprintAnchorHash && existsSync(dbPath)
      ? lookupDeckShellSlides(dbPath, blueprintAnchorHash)
      : null;
    const sameAnchor = (dh) => {
      const a = String(blueprintAnchorHash || '').toLowerCase();
      const b = String(dh || '').toLowerCase();
      return Boolean(a.length >= 8 && b.length >= 8 && (a === b || a.startsWith(b) || b.startsWith(a)));
    };

    let refsLanded = 0;
    const selectedSourceFileNames = new Set();
    const slides = pagesList.map((p) => {
      const pickedId = selections[String(p.pageId)]
        || selections[String(p.slideIndex)]
        || (p.sharedLayoutGroup ? selections[`grp:${p.sharedLayoutGroup}`] : undefined);
      let chosen = null;
      if (pickedId) {
        chosen = (p.candidates || []).find((c) => c.slideId === pickedId) || candidateById.get(pickedId) || null;
      }
      if (!chosen && p.sharedLayoutGroup && groupLeadChosen.has(p.sharedLayoutGroup)) {
        chosen = groupLeadChosen.get(p.sharedLayoutGroup);
      }
      if (!chosen) {
        chosen = p.candidates?.[0] || null;
      }
      const hardEntities = Array.isArray(p.hardEntities) ? p.hardEntities : [];
      const templateSlotCapacity = estimateSlotCapacity(chosen);
      const isMinimalistPage = ['cover', 'agenda', 'section', 'ending'].includes(String(p.pageType || '').toLowerCase());
      const columnExpansionRequired =
        !isMinimalistPage && templateSlotCapacity !== null && hardEntities.length > templateSlotCapacity;

      const defaultPageId = `p${String(p.slideIndex).padStart(2, '0')}`;
      const pageId = p.pageId || defaultPageId;
      const hasCustomPageId = Boolean(p.pageId && p.pageId !== defaultPageId);
      let refPngPath = null;
      const cachedSrc = chosen?.localPreviewPath
        || (chosen?.slideId ? path.join(cacheDir, `${chosen.slideId}.png`) : null);
      if (cachedSrc && existsSync(cachedSrc)) {
        mkdirSync(refsOutDir, { recursive: true });
        const byPageId = path.join(refsOutDir, `${pageId}.png`);
        const bySlideIdx = path.join(refsOutDir, `slide-${String(p.slideIndex).padStart(2, '0')}.png`);
        copyFileSync(cachedSrc, byPageId);
        if (bySlideIdx !== byPageId) copyFileSync(cachedSrc, bySlideIdx);
        refPngPath = hasCustomPageId ? byPageId : bySlideIdx;
        refsLanded++;
      }

      const rawSourceFileName = String(chosen?.fileName || '').trim();
      if (rawSourceFileName) selectedSourceFileNames.add(rawSourceFileName);
      const sourceFormat = /\.pptx$/i.test(rawSourceFileName)
        ? 'pptx'
        : (/\.pdf$/i.test(rawSourceFileName) ? 'pdf' : null);
      const sourceDeckHash = chosen?.deckHash ? String(chosen.deckHash) : null;

      return {
        pageId,
        slideIndex: p.slideIndex,
        title: p.title,
        pageType: p.pageType || 'content',
        pageRole: p.pageRole,
        archetype: p.archetype,
        diagramFamily: p.diagramFamily ?? null,
        hardEntities,
        ...(p.sharedLayoutGroup ? {
          sharedLayoutGroup: p.sharedLayoutGroup,
          sharedGroupLabel: p.sharedGroupLabel,
          sharedGroupMembers: p.sharedGroupMembers,
          isSharedGroupLead: p.isSharedGroupLead,
        } : {}),
        selectedTemplateId: chosen?.slideId || null,
        sourceDeckHash,
        sourceFileName: rawSourceFileName || null,
        ...(blueprintAnchorHash ? { sameAsAnchorDeck: sameAnchor(sourceDeckHash) } : {}),
        sourceFormat,
        refImageSlots: chosen?.imageSlots ?? null,
        photoDependency: chosen?.photoDependency ?? null,
        sourceTitle: chosen?.rawTitle ?? null,
        sourceBusinessPurpose: chosen?.businessPurpose ?? null,
        local_graphics: chosen?.localGraphics ?? null,
        diagram_labels: chosen?.diagramLabels ?? null,
        transferability: chosen?.transferability ?? null,
        transferabilityLabel: chosen?.transferabilityLabel ?? null,
        templateSlotCapacity,
        columnExpansionRequired,
        entityDelta: templateSlotCapacity !== null ? hardEntities.length - templateSlotCapacity : 0,
        tone_chrome: chosen?.toneChrome ?? null,
        raw_layout: chosen?.rawLayout ?? null,
        raw_visual: chosen?.rawVisual ?? null,
        slot_v2: chosen?.slotV2 ?? null,
        preview_locator: chosen?.previewLocator ?? null,
        refPngPath,
        precompiledIr: chosen?.precompiledIr ?? null,
      };
    });

    const seedPageOrder = slides.map((s) => s.pageId);
    const seedMetricsLedger = planDocForSeed?.metricsLedger && typeof planDocForSeed.metricsLedger === 'object' && !Array.isArray(planDocForSeed.metricsLedger)
      ? planDocForSeed.metricsLedger
      : {};
    const planBorrowedNames = Array.isArray(planDocForSeed?.borrowedDecks)
      ? planDocForSeed.borrowedDecks.map((d) => String(d?.fileName || '').replace(/\.(pptx|pdf)$/i, '').trim()).filter(Boolean)
      : [];
    const selectedDeckCleanNames = [...selectedSourceFileNames].map((fn) => fn.replace(/\.(pptx|pdf)$/i, '').trim()).filter(Boolean);
    const seedBorrowedDeckNames = [...new Set([...planBorrowedNames, ...selectedDeckCleanNames])];
    const ownProjectCorpus = [
      planDocForSeed?.projectName || '',
      planDocForSeed?.pages?.[0]?.title || '',
      JSON.stringify(seedMetricsLedger),
    ].join(' ');
    const templateForbiddenTerms = extractBrandTokensFromDeckNames(seedBorrowedDeckNames, { excludeCorpus: ownProjectCorpus });
    const seedSectionsMap = new Map();
    if (Array.isArray(planDocForSeed?.pages)) {
      for (const p of planDocForSeed.pages) {
        const sec = String(p?.section || '').trim();
        const pid = p?.pageId || `p${String(p?.slideIndex ?? '').padStart(2, '0')}`;
        if (!sec || !pid) continue;
        if (!seedSectionsMap.has(sec)) seedSectionsMap.set(sec, []);
        seedSectionsMap.get(sec).push(pid);
      }
    }
    // ADR-069: Sample true visual lightness & accent tones from the selected shell cover/reference PNG
    const shellPaletteSrc = (
      slides.find((s) => s.pageType === 'cover' && s.refPngPath && existsSync(s.refPngPath))?.refPngPath
      || slides.find((s) => s.refPngPath && existsSync(s.refPngPath))?.refPngPath
      || null
    );
    const shellPalette = shellPaletteSrc ? sampleShellPaletteFromPng(shellPaletteSrc) : null;
    const contentMasterSpec = blueprintAnchorShell?.contentMaster
      ? {
          deckHash: blueprintAnchorShell.deckHash,
          fileName: blueprintAnchorShell.fileName || null,
          slideId: blueprintAnchorShell.contentMaster.slideId,
          physicalPage: blueprintAnchorShell.contentMaster.physicalPage ?? null,
          background: blueprintAnchorShell.contentMaster.background ?? null,
          toneChrome: blueprintAnchorShell.contentMaster.toneChrome ?? null,
          ...(blueprintAnchorShell.moodMaster ? {
            moodSlideId: blueprintAnchorShell.moodMaster.slideId,
            moodPhysicalPage: blueprintAnchorShell.moodMaster.physicalPage ?? null,
          } : {}),
        }
      : null;

    const deckSeed = {
      ...(blueprintAnchorHash ? { anchorDeckHash: blueprintAnchorHash } : {}),
      ...(contentMasterSpec ? { contentMaster: contentMasterSpec } : {}),
      metricsLedger: seedMetricsLedger,
      borrowedDeckNames: seedBorrowedDeckNames,
      ...(templateForbiddenTerms.length > 0 ? { templateForbiddenTerms } : {}),
      pageOrder: seedPageOrder,
      sections: [...seedSectionsMap.entries()].map(([name, pageIds]) => ({ name, pageIds })),
      recommendedFooter: { text: '', showPageNumber: true, fontSize: 9.5, color: 'auto', skipPageTypes: ['cover', 'agenda', 'section', 'ending'] },
      ...(shellPalette ? { shellPalette } : {}),
    };

    const planPageByIdForAudit = new Map();
    for (const pp of planDocForSeed?.pages || []) {
      const k = pp?.pageId || `p${String(pp?.slideIndex ?? '').padStart(2, '0')}`;
      planPageByIdForAudit.set(k, pp);
    }
    const visualTaskAudit = slides
      .filter((s) => s.pageType === 'content' && s.selectedTemplateId)
      .map((s) => {
        const origPlanPage = planPageByIdForAudit.get(s.pageId) || s;
        const isExplicitM1Borrow = Boolean(
          origPlanPage?.borrowedFrom
          && origPlanPage.borrowedFrom.borrowMode !== 'original'
          && origPlanPage.borrowedFrom.contentPageId === s.selectedTemplateId,
        );
        const fwCheck = isExplicitM1Borrow
          ? { hijacked: false, candidateFrameworks: [], missingFrameworks: [] }
          : hasMismatchedNamedFramework(
              { rawTitle: s.sourceTitle, diagramLabels: s.diagram_labels },
              origPlanPage,
            );
        return {
          pageId: s.pageId,
          outlineTitle: s.title,
          selectedTemplateId: s.selectedTemplateId,
          sourceTitle: s.sourceTitle || null,
          sourceBusinessPurpose: s.sourceBusinessPurpose || null,
          ...(s.diagram_labels ? { diagramLabels: s.diagram_labels } : {}),
          photoDependency: s.photoDependency || 'zero_photo',
          refImageSlots: s.refImageSlots ?? 0,
          ...(fwCheck.hijacked ? { frameworkRoleHijacked: true, mismatchedFrameworks: fwCheck.missingFrameworks } : {}),
          refPngPath: s.refPngPath || null,
        };
      });
    const hijackedSlides = visualTaskAudit.filter((a) => a.frameworkRoleHijacked);
    if (hijackedSlides.length > 0 && flags['allow-role-hijack'] !== true) {
      const detail = hijackedSlides
        .map((a) => `${a.pageId}(${a.outlineTitle} <- ${a.selectedTemplateId} "${a.sourceTitle || a.diagramLabels || ''}" [${a.mismatchedFrameworks.join(',')}])`)
        .join('; ');
      throw new Error(
        `CONTENT_ROLE_HIJACKED: ${hijackedSlides.length} 页无借用命题误选了带专有业务方法论模型的页面作空容器（${detail}）。请重新跑 batch-search --pages <pageId> --exclude <slideId> 换用无专有模型签名的通用容器版式（若确需借用该方法论，请在 M1 pages.json 显式对齐命题与 borrowedFrom）。`,
      );
    }

    const blueprint = {
      schemaVersion: '2.3',
      generatedAt: new Date().toISOString(),
      ...(blueprintAnchorHash ? { anchorDeckHash: blueprintAnchorHash } : {}),
      ...(contentMasterSpec ? { contentMaster: contentMasterSpec } : {}),
      refsDir: refsLanded > 0 ? refsOutDir : null,
      deckSeed,
      visualTaskAudit,
      slides,
    };
    mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    writeFileSync(outPath, JSON.stringify(blueprint, null, 2), 'utf8');
    console.log(JSON.stringify({ ok: true, outPath: path.resolve(outPath), slideCount: slides.length, refsLanded, refsDir: blueprint.refsDir, visualTaskAuditCount: visualTaskAudit.length, deckSeed }, null, 2));
    return blueprint;
  }

  return printProviderCliHelp('help');
}
