/**
 * M1 Strategy Director & Flatplan Audit Module (v1.0.0 — Pure-Text Deck Borrowing + Gap Feedback).
 * Strictly isolated: zero imports from m0-intake, m2-provider, m3-capsule, m4-qa, or static node:sqlite.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { validatePagesPlan, isAppendixPage } from '../../../pptx-core/index.mjs';
import { runCrossSlideAudit } from '../shared/cross-slide-audit.mjs';
import { detectDeliverableLocale, writeAssetsSummaryMarkdown } from '../shared/assets-summary.mjs';
import {
  CLIENT_SPECIFIC_DIRECT_REUSE_RE,
  INTERNAL_DRAFT_HINT_RE,
  detectBorrowedDutyHijack,
  extractDeckCampaignYear,
  isIncompatibleRoleDrift,
  parseBriefDualChannels,
} from '../shared/governance-rules.mjs';

export { runCrossSlideAudit };

const VALID_BORROW_MODES = new Set(['whole_deck', 'frame_and_logic', 'title_rhythm', 'direct_reuse', 'original']);
const SCAFFOLD_PLACEHOLDER_RE = /\[(?:ADAPT|DIRECT_REUSE|CANDIDATE_DIRECT_REUSE|SCAFFOLD_TODO)\b/i;
const VALID_STRUCTURE_MODES = new Set(['whole_deck', 'backbone_plus_graft', 'chapter_stitch', 'user_outline']);
const STRUCTURE_MODE_LABELS = {
  whole_deck: '整案主干借壳',
  backbone_plus_graft: '主干方案 + 按章嫁接',
  chapter_stitch: '多方案按章拼装',
  user_outline: '沿用客户自带完整大纲',
};

/**
 * Pure-text read-only search across complete historical decks in SQLite (zero visual fields/images).
 * Lazily loads `shared/strategy-deck-search.mjs` ONLY when invoked.
 */
export async function runSearchRefDecks({ dbPath, query, topic = null, scenario = null, minPages = 4, limit = 8, forcePublicTrial = false, mode = 'decks', deckKind = 'auto' }) {
  const { searchReferenceDecksPureText } = await import('../shared/strategy-deck-search.mjs');
  return searchReferenceDecksPureText(dbPath, { query, topic, scenario, minPages, limit, forcePublicTrial, mode, deckKind });
}

/**
 * Pure-text page-by-page strategy outline & title chain for one reference deck (zero visual fields/images).
 */
export async function runRefDeckOutline({ dbPath, deckHash, compact = true, forcePublicTrial = false, pageRange = null }) {
  const { getReferenceDeckOutlinePureText } = await import('../shared/strategy-deck-search.mjs');
  return getReferenceDeckOutlinePureText(dbPath, deckHash, { compact, forcePublicTrial, pageRange });
}

/**
 * ADR-025: On-demand pure-text extraction of a reference deck source file (`.pptx`/`.pdf`) for thin-brief deep study.
 */
export async function runFetchRefSource({ dbPath, deckHash, outDir = 'YuanMouPPT/refs_source', localFilePath = null, maxPages = 35, full = false, forcePublicTrial = false }) {
  const { fetchAndExtractReferenceDeckPureText } = await import('../shared/strategy-deck-search.mjs');
  return fetchAndExtractReferenceDeckPureText({ dbPath, deckHash, outDir, localFilePath, maxPages, full, forcePublicTrial });
}

/**
 * ADR-067: Clone-First Mother Deck scaffolder (`scaffold-plan`).
 * Refuses to overwrite an existing plan file unless `force: true`.
 */
export async function runScaffoldPlan({
  dbPath,
  mother,
  grafts = [],
  drop = '',
  directReuse = '',
  refDecks = '',
  scenario = 'seeding',
  motherBrands = '',
  outPath = 'YuanMouPPT/pages.json',
  force = false,
  forcePublicTrial = false,
}) {
  const absOut = path.resolve(String(outPath || 'YuanMouPPT/pages.json'));
  if (existsSync(absOut) && !force) {
    throw new Error(`Refusing to overwrite existing plan file "${absOut}"; pass --force to overwrite explicitly.`);
  }
  const { scaffoldPlanFromMotherDeckPureText } = await import('../shared/strategy-deck-search.mjs');
  const { plan, summary } = await scaffoldPlanFromMotherDeckPureText(dbPath, {
    motherDeckHash: mother,
    grafts,
    dropSpec: drop,
    directReuseSpec: directReuse,
    refDeckHashes: refDecks,
    scenario,
    motherBrands,
    forcePublicTrial,
  });
  mkdirSync(path.dirname(absOut), { recursive: true });
  writeFileSync(absOut, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
  return {
    ok: true,
    outPath: absOut,
    ...summary,
    nextStep: 'Round 1: Adapt Mother Deck slides whose business/atmosphere duty matches the Brief (keep Slogan/breathing slides intact; drop irrelevant chapters cleanly). Round 2: Run validate-plan --verify-db --autofill-source-meta to review missing, mismatched, or overly simplified chapters and insert/replace mature chapters/pages from SQLite (zero source-file downloads needed), then run audit-gaps.',
  };
}

/**
 * ADR-067: Consolidated lazy M1 CLI dispatcher (keeps `cli/deck.mjs` < 150 lines).
 * `validate-plan` and `audit-gaps` NEVER import `strategy-deck-search.mjs` or `node:sqlite` (G07).
 */
export async function runM1Cli(cmd, flags, multi = {}, emit = (r) => r) {
  const forcePublicTrial = Boolean(flags['public-trial']) || process.env.YUANMOU_PUBLIC_TRIAL === '1';
  if (cmd === 'search-ref-decks') {
    const modeStr = flags.mode ? String(flags.mode) : 'decks';
    const defaultMinPages = /^(?:pages?|backfill)$/i.test(modeStr) ? 1 : 4;
    return emit(await runSearchRefDecks({ dbPath: String(flags.db || ''), query: String(flags.query || flags.keywords || ''), topic: flags.topic ? String(flags.topic) : null, scenario: flags.scenario ? String(flags.scenario) : null, minPages: flags['min-pages'] ? Number(flags['min-pages']) : defaultMinPages, limit: flags.limit ? Number(flags.limit) : 8, forcePublicTrial, mode: modeStr, deckKind: flags['deck-kind'] ? String(flags['deck-kind']) : 'auto' }));
  }
  if (cmd === 'ref-deck-outline') {
    const fullRes = await runRefDeckOutline({ dbPath: String(flags.db || ''), deckHash: String(flags.deck || flags['deck-hash'] || ''), compact: !flags.full, forcePublicTrial, pageRange: flags.pages ? String(flags.pages) : null });
    console.log(JSON.stringify(flags.full ? fullRes : { ok: fullRes.ok, mode: fullRes.mode, compact: true, ...(fullRes.pagesOmitted ? { pagesOmitted: true } : {}), ...(fullRes.compactTruncated ? { compactTruncated: true } : {}), ...(fullRes.pagesHint ? { pagesHint: fullRes.pagesHint } : {}), ...(fullRes.pageRange ? { pageRange: fullRes.pageRange } : {}), structureOnlyNotice: fullRes.structureOnlyNotice, deckHash: fullRes.deckHash, fileName: fullRes.fileName, ...(fullRes.sourceFileId ? { sourceFileId: fullRes.sourceFileId } : {}), slideCount: fullRes.slideCount, chapters: fullRes.chapters, outlineLines: fullRes.outlineLines, pages: fullRes.pages }, null, 2));
    return fullRes;
  }
  if (cmd === 'fetch-ref-source') {
    return emit(await runFetchRefSource({ dbPath: String(flags.db || ''), deckHash: String(flags.deck || flags['deck-hash'] || ''), outDir: flags.out ? String(flags.out) : 'YuanMouPPT/refs_source', localFilePath: flags.file ? String(flags.file) : null, maxPages: flags['max-pages'] ? Number(flags['max-pages']) : 35, full: Boolean(flags.full), forcePublicTrial }), true);
  }
  if (cmd === 'scaffold-plan') {
    return emit(await runScaffoldPlan({ dbPath: String(flags.db || ''), mother: String(flags.mother || flags.deck || ''), grafts: multi.graft || (flags.graft ? [flags.graft] : []), drop: flags.drop ? String(flags.drop) : '', directReuse: flags['direct-reuse'] ? String(flags['direct-reuse']) : '', refDecks: flags['ref-decks'] ? String(flags['ref-decks']) : '', scenario: flags.scenario ? String(flags.scenario) : 'seeding', motherBrands: flags['mother-brand'] ? String(flags['mother-brand']) : '', outPath: flags.out ? String(flags.out) : 'YuanMouPPT/pages.json', force: Boolean(flags.force), forcePublicTrial }), true);
  }
  if (cmd === 'validate-plan') {
    const planPath = String(flags.plan || 'YuanMouPPT/pages.json');
    const outlineOutPath = flags['outline-out'] ? String(flags['outline-out']) : null;
    const baseRes = runValidatePlan({ planPath, minRefDecks: flags['min-ref-decks'] ? Number(flags['min-ref-decks']) : 3, allowFewRefs: Boolean(flags.offline || flags['allow-few-refs']), outlineOutPath });
    if (flags['verify-db'] && !flags.offline) {
      const { verifyPlanDutiesAgainstDbPureText } = await import('../shared/strategy-deck-search.mjs');
      const rawPlan = JSON.parse(readFileSync(planPath, 'utf8'));
      const siblingBrief = path.join(path.dirname(path.resolve(planPath)), 'brief.md');
      const briefText = existsSync(siblingBrief) ? readFileSync(siblingBrief, 'utf8') : '';
      const autofill = Boolean(flags['autofill-source-meta']);
      const dbAudit = await verifyPlanDutiesAgainstDbPureText(String(flags.db || ''), rawPlan, {
        autofillSourceMeta: autofill,
        forcePublicTrial,
        briefText,
      });
      if (autofill && dbAudit.autofilledCount > 0) {
        writeFileSync(planPath, `${JSON.stringify(rawPlan, null, 2)}\n`, 'utf8');
        if (baseRes.outlineMdPath) {
          writeFileSync(baseRes.outlineMdPath, buildHumanOutlineMarkdown(rawPlan, { outlineOutPath: baseRes.outlineMdPath }), 'utf8');
        }
      }
      baseRes.warnings.push(...(dbAudit.warnings || []));
      baseRes.dbDutyAudit = dbAudit.summary;
    }
    return emit(baseRes, true);
  }
  return emit(runAuditGaps({ planPath: String(flags.plan || 'YuanMouPPT/pages.json'), assetsPath: flags.assets ? String(flags.assets) : 'YuanMouPPT/asset_manifest.json', outPath: flags.out ? String(flags.out) : 'YuanMouPPT/gaps_report.json', mdOutPath: flags['md-out'] ? String(flags['md-out']) : null, summaryOutPath: flags['summary-out'] ? String(flags['summary-out']) : null }));
}

function flattenOnSlideNodes(nodes) {
  if (!Array.isArray(nodes)) return [];
  const out = [];
  for (const item of nodes) {
    if (typeof item === 'string') {
      if (item.trim()) out.push(item);
    } else if (item && typeof item === 'object') {
      const parts = [item.title, item.label, item.text, item.body, item.content]
        .filter((v) => typeof v === 'string' && v.trim());
      if (parts.length > 0) out.push(parts.join(' '));
    }
  }
  return out;
}

function countExplicitBriefDeliverables(briefPath) {
  if (!briefPath || !existsSync(briefPath)) return 0;
  try {
    const parsed = parseBriefDualChannels(readFileSync(briefPath, 'utf8'));
    return parsed.pitchQuestions.length;
  } catch {
    return 0;
  }
}

/**
 * ADR-030 + ADR-043 + ADR-052: Render a crisp, human-readable per-slide Markdown outline (auto zh/en)
 * directly from `pages.json` (including a compact chapter-skeleton table when `structurePlan` is present).
 */
export function buildHumanOutlineMarkdown(plan, { outlineOutPath = '', locale = null } = {}) {
  const pages = Array.isArray(plan?.pages) ? plan.pages : [];
  const decks = Array.isArray(plan?.borrowedDecks) ? plan.borrowedDecks : [];
  const sampleText = pages.slice(0, 8).map((p) => `${p.title || ''} ${p.coreMessage || ''}`).join(' ');
  const isEn = (locale || detectDeliverableLocale(outlineOutPath, sampleText)) === 'en';
  const deckNameByHash = new Map();
  for (const d of decks) {
    const h = String(d?.deckHash || '').trim().toLowerCase();
    const clean = String(d?.fileName || '').replace(/\.(pptx|pdf)$/i, '');
    if (h && clean) {
      deckNameByHash.set(h, clean);
      deckNameByHash.set(h.slice(0, 12), clean);
    }
  }
  const sp = plan?.structurePlan && typeof plan.structurePlan === 'object' ? plan.structurePlan : null;
  const spModeLabel = sp?.mode ? (isEn ? sp.mode : (STRUCTURE_MODE_LABELS[sp.mode] || sp.mode)) : null;
  const rawBb = String(sp?.backboneDeckHash || '').trim().toLowerCase();
  const bbLabel = rawBb ? (deckNameByHash.get(rawBb) || deckNameByHash.get(rawBb.slice(0, 12)) || rawBb.slice(0, 12)) : null;
  const contentPagesForHeader = pages.filter((p) => String(p?.pageType || 'content').toLowerCase() === 'content' && !isAppendixPage(p));
  const borrowedContentHeaderCount = contentPagesForHeader.filter((p) => p?.borrowedFrom && typeof p.borrowedFrom === 'object' && p.borrowedFrom.borrowMode !== 'original' && (p.borrowedFrom.deckHash || p.borrowedFrom.contentPageId)).length;
  const directReuseHeaderCount = contentPagesForHeader.filter((p) => p?.borrowedFrom?.borrowMode === 'direct_reuse').length;
  const inheritHeader = contentPagesForHeader.length > 0
    ? (isEn
        ? ` | Body Inherited: ${borrowedContentHeaderCount}/${contentPagesForHeader.length} (${Math.round((borrowedContentHeaderCount / contentPagesForHeader.length) * 100)}%)${directReuseHeaderCount > 0 ? ` | Direct Reuse: ${directReuseHeaderCount}` : ''}`
        : `｜正文母体/嫁接继承：${borrowedContentHeaderCount}/${contentPagesForHeader.length} 页（${Math.round((borrowedContentHeaderCount / contentPagesForHeader.length) * 100)}%）${directReuseHeaderCount > 0 ? `｜原样沿用：${directReuseHeaderCount} 页` : ''}`)
    : '';
  const lines = isEn
    ? [
        `# Proposal Outline (${pages.length} Slides)`,
        '',
        `- Scenario: ${plan?.deckScenario || 'unspecified'} | Benchmark Pool: ${decks.length}${spModeLabel ? ` | Structure Mode: ${spModeLabel}` : ''}${bbLabel ? ` | Backbone Deck: ${bbLabel}` : ''}${inheritHeader} | Copy Policy: ${plan?.copyPolicy || 'distill'}`,
      ]
    : [
        `# 全案策略大纲（共 ${pages.length} 页）`,
        '',
        `- 适用场景：${plan?.deckScenario || '未标注'}｜海选对照池：${decks.length} 套${spModeLabel ? `｜结构模式：${spModeLabel}` : ''}${bbLabel ? `｜主干母体：${bbLabel}` : ''}${inheritHeader}｜文案策略：${plan?.copyPolicy || 'distill'}`,
      ];

  const rawArc = sp?.narrativeArc;
  const arcItems = Array.isArray(rawArc)
    ? rawArc.map((x) => String(x || '').trim()).filter(Boolean)
    : (typeof rawArc === 'string' && rawArc.trim() ? [rawArc.trim()] : []);
  if (arcItems.length > 0) {
    lines.push(
      '',
      isEn
        ? '## Strategic Through-Line (Causal Spine; land as a Strategic Hub slide without meta-transition filler)'
        : '## 策略主线（全案因果主干；须在策略开篇落地总领枢纽页，禁将机械过渡腔上屏）',
      '',
    );
    for (const step of arcItems) {
      lines.push(`- ${step.replace(/\n+/g, ' ')}`);
    }
  }

  if (sp && Array.isArray(sp.chapters) && sp.chapters.length > 0) {
    lines.push(
      '',
      isEn ? '## Chapter Skeleton' : '## 方案章节骨架',
      '',
      isEn ? '| Section | Reference Deck & Source Chapter | Brief Adaptation |' : '| 本案章节 | 借鉴来源方案与原章节 | 结合 Brief 的取舍与适配 |',
      '|---|---|---|',
    );
    for (const ch of sp.chapters) {
      const baseSec = String(ch?.section || ch?.title || '-').replace(/\|/g, '/');
      const subList = Array.isArray(ch?.subsections)
        ? ch.subsections.map((s) => String(s || '').trim()).filter(Boolean)
        : [];
      const sec = subList.length > 0
        ? `${baseSec}${isEn ? ` (${subList.join(' / ')})` : `（含：${subList.join(' / ')}）`}`.replace(/\|/g, '/')
        : baseSec;
      const rawH = String(ch?.sourceDeckHash || '').trim().toLowerCase();
      const deckLabel = deckNameByHash.get(rawH) || deckNameByHash.get(rawH.slice(0, 12)) || (rawH ? rawH.slice(0, 12) : '');
      const srcChap = String(ch?.sourceChapter || '').trim();
      const srcCell = [deckLabel ? deckLabel.slice(0, 24) : null, srcChap || null].filter(Boolean).join(' · ').replace(/\|/g, '/') || (isEn ? 'Original section from Brief' : '按 Brief 原创章节');
      const adapt = String(ch?.adaptation || ch?.notes || '-').replace(/\|/g, '/').replace(/\n/g, ' ');
      lines.push(`| ${sec} | ${srcCell} | ${adapt} |`);
    }
  }

  if (Array.isArray(plan?.briefDeliverables) && plan.briefDeliverables.length > 0) {
    lines.push(
      '',
      isEn ? '## Brief Deliverables Coverage' : '## Brief 必交项核对表',
      '',
      isEn ? '| Brief Requirement | Mapped Slides / Status |' : '| Brief 明确要求模块 | 对应页码 / 处置说明 |',
      '|---|---|',
    );
    for (const item of plan.briefDeliverables) {
      const req = String(item?.requirement || item?.name || '-').replace(/\|/g, '/');
      const mapped = Array.isArray(item?.mappedPageIds) && item.mappedPageIds.length > 0
        ? item.mappedPageIds.join(', ')
        : (item?.explicitlyRemovedReason ? `*(已确认裁剪：${String(item.explicitlyRemovedReason)})*` : '⚠️ 未映射');
      lines.push(`| ${req} | ${mapped.replace(/\|/g, '/')} |`);
    }
  }

  lines.push(
    '',
    isEn ? '## Slide-by-Slide Breakdown' : '## 逐页大纲明细',
    '',
    isEn ? '| Slide | Type / Archetype | Title | Key Message & Facts | Open Gaps |' : '| 页码 | 页型 / 结构 | 标题 | 核心要点与硬实体 | 待补缺口 |',
    '|---|---|---|---|---|',
  );
  for (const p of pages) {
    const pid = `${p.pageId || `P${String(p.slideIndex).padStart(2, '0')}`} (P${p.slideIndex})`;
    const pTypeLabel = p.pageType === 'section' && Number(p.sectionLevel) === 2
      ? (isEn ? 'subsection' : 'section(子节)')
      : (p.pageType || 'content');
    const kind = [pTypeLabel, p.archetype || p.logicType || p.pageRole].filter(Boolean).join(' · ');
    const subTag = p.subsection && p.pageType === 'content'
      ? `[${String(p.subsection).replace(/\|/g, '/').trim()}] `
      : '';
    const title = `${subTag}${String(p.title || '').replace(/\|/g, '/').replace(/\n/g, ' ')}`;
    const core = String(p.coreMessage || p.keyMessage || '').replace(/\|/g, '/').replace(/\n/g, ' ');
    const ents = Array.isArray(p.hardEntities) && p.hardEntities.length > 0
      ? `${isEn ? 'Key facts: ' : '硬实体：'}${p.hardEntities.slice(0, 6).join(' / ')}`
      : '';
    const detail = [core, ents].filter(Boolean).join(isEn ? '; ' : '；').slice(0, 140) || '-';
    const missData = Array.isArray(p.missingData) && p.missingData.length > 0
      ? (isEn ? `Data(${p.missingData.length})` : `缺数据(${p.missingData.length})`)
      : '';
    const missImg = Array.isArray(p.missingImages) && p.missingImages.length > 0
      ? (isEn ? `Images(${p.missingImages.length})` : `缺图(${p.missingImages.length})`)
      : '';
    const meta = [missData, missImg].filter(Boolean).join(' · ').replace(/\|/g, '/') || '-';
    lines.push(`| ${pid} | ${kind} | ${title} | ${detail} | ${meta} |`);
  }
  return `${lines.join('\n')}\n`;
}

export function runValidatePlan({ planPath, minRefDecks = 3, allowFewRefs = false, outlineOutPath = null }) {
  const raw = readFileSync(planPath, 'utf8');
  const plan = JSON.parse(raw);
  const res = validatePagesPlan(plan);
  const warnings = [...(res.warnings || [])];
  const errors = [...(res.errors || [])];

  // ADR-020: Hard anti-laziness gate — full decks (>=6 pages, non-offline) MUST consult >= 3 distinct reference decks
  const borrowedDecks = Array.isArray(plan.borrowedDecks) ? plan.borrowedDecks : [];
  const uniqueRefHashes = new Set();
  for (const d of borrowedDecks) {
    const h = String(d?.deckHash || '').trim().toLowerCase();
    if (h.length >= 8) uniqueRefHashes.add(h);
  }
  const requiredMin = Math.max(1, Number(minRefDecks) || 3);
  const isFullDeck = Array.isArray(plan.pages) && plan.pages.length >= 6;
  if (isFullDeck && !plan.offlineMode && !allowFewRefs && uniqueRefHashes.size < requiredMin) {
    errors.push(
      `INSUFFICIENT_REF_DECKS: 全案策划（${plan.pages.length} 页 >= 6）必须至少检索并海选对照 ${requiredMin} 套不同 deckHash（本地 full_sha256 或公库匿名 deck_cluster_id）的参考方案（记录于 borrowedDecks 海选对照池：1 套主干母体 + 0–2 套局部微嫁接 + 淘汰对照），当前仅记录 ${uniqueRefHashes.size} 套；纯离线或无分案索引模式请显式设置 offlineMode: true 或传 --offline`,
    );
  }

  const sameDeckHash = (a, b) => {
    const ha = String(a || '').trim().toLowerCase();
    const hb = String(b || '').trim().toLowerCase();
    if (ha.length < 8 || hb.length < 8) return false;
    return ha === hb || ha.startsWith(hb) || hb.startsWith(ha);
  };
  const sp = plan.structurePlan && typeof plan.structurePlan === 'object' ? plan.structurePlan : null;
  const spMode = sp ? String(sp.mode || '').trim() : '';
  const spChapters = Array.isArray(sp?.chapters) ? sp.chapters : [];
  const backboneHash = String(sp?.backboneDeckHash || '').trim().toLowerCase();

  // ADR-043 + ADR-065: Chapter-level structure borrowing & single-backbone cohesion gate
  if (isFullDeck && !plan.offlineMode && !allowFewRefs) {
    const hasGroundedChapter = spChapters.some((c) => Boolean(String(c?.sourceDeckHash || '').trim() || String(c?.sourceChapter || '').trim()));
    if (!sp || !VALID_STRUCTURE_MODES.has(spMode)) {
      errors.push(
        `MISSING_STRUCTURE_PLAN: 全案（${plan.pages.length} 页 >= 6）必须先在顶层声明 structurePlan（mode: whole_deck | backbone_plus_graft | chapter_stitch | user_outline，先定整案或按章骨架再落逐页，防手搓；局部 1-5 页豁免）。`,
      );
    } else if (spMode !== 'user_outline' && (spChapters.length === 0 || !hasGroundedChapter)) {
      errors.push(
        `MISSING_STRUCTURE_PLAN: structurePlan.mode="${spMode}" 必须在 chapters[] 中逐章写明本案章节与所借参考方案章节（sourceDeckHash / sourceChapter / adaptation），防空壳手搓。`,
      );
    } else if (spMode === 'whole_deck' || spMode === 'backbone_plus_graft') {
      if (spChapters.length >= 2 && backboneHash.length < 8) {
        errors.push(
          `BACKBONE_FRAGMENTED: structurePlan.mode="${spMode}" 在多章节全案（${spChapters.length} 章）中必须声明主干母体 backboneDeckHash（>=8 位哈希前缀），防多案无主拼盘。`,
        );
      } else if (spChapters.length >= 3 && backboneHash.length >= 8) {
        let backboneChCount = 0;
        const distinctChSources = new Set();
        for (const ch of spChapters) {
          const chHash = String(ch?.sourceDeckHash || '').trim().toLowerCase();
          if (chHash.length >= 8) {
            distinctChSources.add(sameDeckHash(chHash, backboneHash) ? backboneHash.slice(0, 12) : chHash.slice(0, 12));
            if (sameDeckHash(chHash, backboneHash)) backboneChCount++;
          }
        }
        const backboneShare = backboneChCount / spChapters.length;
        const maxSources = spMode === 'whole_deck' ? 1 : (spChapters.length >= 5 ? 4 : 3);
        const minBackboneShare = spMode === 'whole_deck' ? 0.5 : (spChapters.length >= 5 ? 0.40 : 0.5);
        if (backboneShare < minBackboneShare || distinctChSources.size > maxSources) {
          errors.push(
            `BACKBONE_FRAGMENTED: structurePlan.mode="${spMode}" 声明单主干母体，但 ${spChapters.length} 个大章中仅 ${backboneChCount} 章（${Math.round(backboneShare * 100)}%）源自 backboneDeckHash，且分散挂接了 ${distinctChSources.size} 套不同参考案（上限 ${maxSources} 套）；请以 1 套成熟主干案压舱，或跨多套成熟大案深度按章重组时显式声明 mode: "chapter_stitch"。`,
          );
        }
      }
    }
    const CONSTRAINT_CHAPTER_RE = /合规护城河|前置保障|前置核实|必交清单/;
    for (const ch of spChapters) {
      const secTitle = String(ch?.section || ch?.title || '').trim();
      const hit = secTitle.match(CONSTRAINT_CHAPTER_RE);
      if (hit) {
        warnings.push(
          `CHAPTER_CONSTRAINT_PROMOTED: 一级章节「${secTitle}」包含 Brief 约束词「${hit[0]}」；请继承成熟主干案的提案叙事大章，将合规/前置核实等约束项嵌作对应大章内的二级子节（未确认缺口放待确认缺口清单）。`,
        );
      }
    }
  }

  // Validate optional borrowedFrom provenance annotations (ADR-008 / ADR-066) & pure-structural ending-slide guard (ADR-042)
  const OVERLOADED_ENDING_ARCHS = new Set(['matrix_grid', 'comparison_table', 'process_pipeline', 'event_rundown']);
  const borrowedDeckFileByHash = new Map();
  for (const d of borrowedDecks) {
    const h = String(d?.deckHash || '').trim().toLowerCase();
    const fn = String(d?.fileName || '').trim();
    if (h && fn) {
      borrowedDeckFileByHash.set(h, fn);
      if (h.length >= 12) borrowedDeckFileByHash.set(h.slice(0, 12), fn);
    }
  }
  const currentYear = new Date().getFullYear();
  let contentPageCount = 0;
  let directReuseContentCount = 0;
  for (const p of plan.pages || []) {
    const pid = p.pageId || `P${p.slideIndex}`;
    const pType = String(p.pageType || 'content').trim().toLowerCase();
    if (pType === 'content') contentPageCount++;
    if (isFullDeck && pType === 'ending') {
      const nodeCount = Array.isArray(p.onSlideNodes) ? p.onSlideNodes.length : 0;
      const arch = String(p.archetype || '').trim().toLowerCase();
      if (nodeCount > 2 || p.topology?.usesTable === true || OVERLOADED_ENDING_ARCHS.has(arch)) {
        errors.push(
          `ENDING_SLIDE_OVERLOADED: ${pid} is pageType="ending" (closing/thanks slide) but carries ${nodeCount} nodes / archetype="${arch || 'none'}" / usesTable=${Boolean(p.topology?.usesTable)}. Keep ending slides pure (thanks / brand slogan, <=2 nodes); put preparation milestones on the penultimate slide and keep missing-info checklists inside gaps_feedback.md.`,
        );
      }
    }
    const nodeTexts = flattenOnSlideNodes(p.onSlideNodes);
    const pageStrs = [p.title || '', ...nodeTexts].join('\n');
    const draftHit = pageStrs.match(INTERNAL_DRAFT_HINT_RE);
    if (draftHit) {
      warnings.push(
        `INTERNAL_DRAFT_HINT: ${pid} contains internal working-note marker "${draftHit[0]}" — rewrite into confident client-facing proposal language (keep internal follow-ups in gaps_feedback.md).`,
      );
    }
    if (pType === 'content' && plan.copyPolicy !== 'preserve' && p.topology?.usesTable !== true) {
      const nodeNonWsChars = nodeTexts.join('').replace(/\s+/g, '').length;
      const slideCompactBytes = Buffer.byteLength(JSON.stringify(p), 'utf8');
      if (nodeNonWsChars > 340 || slideCompactBytes > 2600) {
        warnings.push(
          `SLIDE_OVERSTUFFED: ${pid} 单页承载过重（onSlideNodes ${nodeNonWsChars} 字 / 紧凑 ${slideCompactBytes} B），易导致下游 M4 触发字数墙或三合一压缩饼干；若含多个独立竞品/场景/脚本/报价对象请自然拆页（高密度总览表请标 topology.usesTable: true）。`,
        );
      }
    }
    if (p.borrowedFrom && typeof p.borrowedFrom === 'object') {
      const mode = String(p.borrowedFrom.borrowMode || '').trim();
      if (mode && !VALID_BORROW_MODES.has(mode)) {
        warnings.push(`${pid}: borrowedFrom.borrowMode "${mode}" should be one of whole_deck|frame_and_logic|title_rhythm|direct_reuse|original`);
      }
      if (mode && mode !== 'original' && !p.borrowedFrom.deckHash && !p.borrowedFrom.contentPageId) {
        warnings.push(`${pid}: borrowedFrom specifies borrowMode="${mode}" without deckHash or contentPageId`);
      } else if (mode !== 'original' && p.borrowedFrom.contentPageId && !p.borrowedFrom.deckHash) {
        warnings.push(`BORROWED_FROM_MISSING_DECK_HASH: ${pid} 填写了 contentPageId="${p.borrowedFrom.contentPageId}" 但遗漏 deckHash（请填写 12 位 shortHash 以便 M2 同方案聚合校验）。`);
      }
      if (mode === 'direct_reuse') {
        if (!p.borrowedFrom.deckHash || !p.borrowedFrom.contentPageId) {
          errors.push(`DIRECT_REUSE_MISSING_PROVENANCE: ${pid} 声明 borrowMode="direct_reuse" 但缺少 deckHash 或 contentPageId，无法定点原样提取换肤。`);
        }
        if (pType !== 'content') {
          errors.push(`DIRECT_REUSE_NON_CONTENT_FORBIDDEN: ${pid} (pageType="${pType}") 禁止使用 borrowMode="direct_reuse"（仅限正文 content 页用于行业/平台/方法论沿用）。`);
        } else {
          directReuseContentCount++;
          const drProbe = [p.title || '', p.section || '', p.pageRole || ''].join(' ');
          const drMatch = drProbe.match(CLIENT_SPECIFIC_DIRECT_REUSE_RE);
          if (drMatch) {
            errors.push(`DIRECT_REUSE_CLIENT_SPECIFIC_FORBIDDEN: ${pid} 属于客户专属页面（命中「${drMatch[0]}」），严禁标为 borrowMode="direct_reuse"；请改用 frame_and_logic 并以客户真实事实重写。`);
          }
          const drHash = String(p.borrowedFrom.deckHash || '').trim().toLowerCase();
          const srcName = borrowedDeckFileByHash.get(drHash) || borrowedDeckFileByHash.get(drHash.slice(0, 12)) || '';
          const srcYear = extractDeckCampaignYear(srcName);
          if (srcYear && currentYear - srcYear >= 3) {
            warnings.push(`DIRECT_REUSE_STALE_SOURCE_YEAR: ${pid} 沿用的参考方案「${srcName}」年份为 ${srcYear}（距今 >=3 年），请确认行业数据未过时或改标 frame_and_logic 仅借框架。`);
          }
        }
      }
    }
    if (p.imageSlotsNeeded !== undefined && typeof p.imageSlotsNeeded !== 'number') {
      warnings.push(`NON_NUMERIC_IMAGE_SLOTS: ${pid} has non-numeric imageSlotsNeeded (${Array.isArray(p.imageSlotsNeeded) ? `array[${p.imageSlotsNeeded.length}]` : typeof p.imageSlotsNeeded}) — use a non-negative integer (0/1/2...) so M2 image-slot gating works accurately.`);
    } else if (
      p.topology?.usesTable === true &&
      typeof p.imageSlotsNeeded === 'number' &&
      p.imageSlotsNeeded >= 1 &&
      (!Array.isArray(p.missingImages) || p.missingImages.length === 0)
    ) {
      warnings.push(`TABLE_IMAGE_SLOTS_INFLATED: ${pid} declares topology.usesTable=true with imageSlotsNeeded=${p.imageSlotsNeeded} (0 missingImages) — pure tables/schedules/budgets should set imageSlotsNeeded: 0 so M2 recalls clean multi-column tables without photo-slot penalty.`);
    }
    if (typeof p.speakerNotes === 'string' && p.speakerNotes.length > 600) {
      warnings.push(`${pid}: speakerNotes is bloated (${p.speakerNotes.length} chars > 600); keep concise talking bullets to avoid pages.json truncation`);
    }
  }
  const pagesArr = Array.isArray(plan.pages) ? plan.pages : [];
  if (contentPageCount > 0 && directReuseContentCount >= 4) {
    const drShare = directReuseContentCount / contentPageCount;
    if (drShare > 0.40) {
      errors.push(
        `DIRECT_REUSE_SHARE_EXCEEDED: 全案正文共 ${contentPageCount} 页，direct_reuse 占 ${directReuseContentCount} 页（${Math.round(drShare * 100)}% > 40%）；原样沿用仅限通用行业/平台/方法论板块，严禁整案照抄。`,
      );
    } else if (drShare > 0.30) {
      warnings.push(
        `DIRECT_REUSE_SHARE_EXCEEDED: 全案正文 direct_reuse 占 ${directReuseContentCount}/${contentPageCount} 页（${Math.round(drShare * 100)}% > 30%），请确认均为通用行业/平台/方法论页且已规划换肤洗品牌名。`,
      );
    }
  }
  // ADR-067: Anti-ID-Farming, Order Monotonicity, Placeholder, Brand Leak & Mother Chapter Collapse Gates
  const scaffold = sp?.scaffoldedFrom && typeof sp.scaffoldedFrom === 'object' ? sp.scaffoldedFrom : null;
  const bodySlides = pagesArr.filter((p) => String(p?.pageType || 'content').trim().toLowerCase() === 'content' && !isAppendixPage(p));
  const totalBodyCount = bodySlides.length;
  const seenCpIdMap = new Map();
  const groupOrderMap = new Map();
  let verbatimUnadaptedCount = 0;
  let frameWithSourceTitleCount = 0;

  const rawArcForLeak = sp?.narrativeArc;
  const arcListForLeak = Array.isArray(rawArcForLeak) ? rawArcForLeak : (typeof rawArcForLeak === 'string' ? [rawArcForLeak] : []);
  for (const arcLine of arcListForLeak) {
    const m = String(arcLine || '').match(SCAFFOLD_PLACEHOLDER_RE);
    if (m) errors.push(`SCAFFOLD_PLACEHOLDER_LEAK: structurePlan.narrativeArc 仍含未清理的脚手架占位标记 "${m[0]}"。`);
  }
  const motherBrandTokens = Array.isArray(scaffold?.motherBrandTokens) ? scaffold.motherBrandTokens.map((t) => String(t || '').trim()).filter((t) => t.length >= 2) : [];
  const ownProjectCorpus = `${plan.projectName || ''} ${JSON.stringify(plan.metricsLedger || {})}`.toLowerCase();
  const activeBrandTokens = motherBrandTokens.filter((tok) => !ownProjectCorpus.includes(tok.toLowerCase()));
  const leakedBrandsFound = new Set();

  for (const p of pagesArr) {
    const pid = p.pageId || `P${p.slideIndex}`;
    const textForChecks = [
      p.title || '',
      p.coreMessage || p.keyMessage || '',
      ...(Array.isArray(p.hardEntities) ? p.hardEntities : []),
      ...flattenOnSlideNodes(p.onSlideNodes),
    ].join('\n');
    const phHit = textForChecks.match(SCAFFOLD_PLACEHOLDER_RE);
    if (phHit) {
      errors.push(`SCAFFOLD_PLACEHOLDER_LEAK: ${pid} 仍含未清理的脚手架占位标记 "${phHit[0]}"；请在改写或核验完成后删除该标记。`);
    }
    const lowCorpus = textForChecks.toLowerCase();
    for (const tok of activeBrandTokens) {
      if (lowCorpus.includes(tok.toLowerCase()) && !leakedBrandsFound.has(`${pid}:${tok}`)) {
        leakedBrandsFound.add(`${pid}:${tok}`);
        errors.push(`MOTHER_BRAND_LEAK: ${pid} 残留母体参考案品牌词「${tok}」；请彻底替换为当前客户品牌（direct_reuse 页亦须清除旧品牌名）。`);
      }
    }
  }

  for (const p of bodySlides) {
    const pid = p.pageId || `P${p.slideIndex}`;
    const bf = p?.borrowedFrom && typeof p.borrowedFrom === 'object' ? p.borrowedFrom : null;
    const mode = String(bf?.borrowMode || '').trim();
    const hasRef = Boolean(bf && mode !== 'original' && (bf.deckHash || bf.contentPageId));
    if (hasRef) {
      const cpId = String(bf.contentPageId || '').trim();
      if (cpId && isFullDeck && !plan.offlineMode && !allowFewRefs) {
        if (!seenCpIdMap.has(cpId)) seenCpIdMap.set(cpId, []);
        seenCpIdMap.get(cpId).push(pid);
      }
      const dHash12 = String(bf.deckHash || '').trim().toLowerCase().slice(0, 12);
      const rawPhys = bf.physicalPage ?? bf.sourcePage;
      const physNum = rawPhys !== undefined && rawPhys !== null && Number.isFinite(Number(rawPhys)) ? Number(rawPhys) : null;
      if (dHash12 && physNum !== null) {
        const gKey = `${String(p.section || '')}::${String(p.subsection || '')}::${dHash12}`;
        if (!groupOrderMap.has(gKey)) groupOrderMap.set(gKey, []);
        groupOrderMap.get(gKey).push({ pid, physNum });
      }
      if (mode === 'frame_and_logic' && bf.sourceTitle) {
        frameWithSourceTitleCount++;
        const norm = (s) => String(s || '').replace(/\s+/g, '').replace(/[【】\[\]]/g, '').toLowerCase();
        if (norm(p.title) === norm(bf.sourceTitle)) verbatimUnadaptedCount++;
      }
    }
  }

  if (isFullDeck && !plan.offlineMode && !allowFewRefs) {
    for (const [cpId, pids] of seenCpIdMap.entries()) {
      if (pids.length >= 2) {
        errors.push(`DUPLICATE_BORROWED_PAGE_ID: contentPageId "${cpId}" 被重复贴在多个正文页上（${pids.join(', ')}），严禁复制粘贴旧页 ID 凑继承率。`);
      }
    }
  }

  // ADR-080: Abolish artificial borrowing-percentage quotas (LOW_BORROWED_CONTENT_RATIO, BACKBONE_PAGE_DRIFT,
  // EXCESS_UNBORROWED_ORIGINALS) so M1 NEVER pads ratios by stuffing idle historical slides onto unrelated Brief topics.
  // Genuine novel slides stay cleanly unborrowed for M2 generic layout matching, while borrowed slides are checked for real duty alignment.
  const inheritanceActive = pagesArr.length >= 12 && totalBodyCount >= 8 && !plan.offlineMode && !allowFewRefs && spMode !== 'user_outline';
  if (inheritanceActive) {
    if ((spMode === 'whole_deck' || spMode === 'backbone_plus_graft') && !scaffold) {
      warnings.push(
        `UNSCAFFOLDED_FULL_DECK: 当前 ${pagesArr.length} 页全案未携带 structurePlan.scaffoldedFrom；建议第一轮优先使用 scaffold-plan --mother <deckHash> 锁死覆盖最全的主方案骨架以保持原汁原味叙事与气口节奏。`,
      );
    }
    // ADR-074 + ADR-077: Universal 6-role structural drift & content-duty mismatch check
    const NON_COLLAGE_LOGIC_ARCHS = new Set(['matrix_grid', 'process_pipeline', 'comparison_table', 'funnel_flow', 'layered_architecture', 'event_rundown']);
    for (const p of bodySlides) {
      const bf = p.borrowedFrom;
      if (!bf || bf.borrowMode === 'original') continue;
      const pidLabel = p.pageId || `P${p.slideIndex}`;
      if (bf.sourcePageRole && p.pageRole && isIncompatibleRoleDrift(bf.sourcePageRole, p.pageRole)) {
        warnings.push(`BORROWED_ROLE_DRIFT: ${pidLabel} 借鉴页原功能层级「${bf.sourcePageRole}」与目标页「${p.pageRole}」跨桶冲突（${p.title || ''}），请改借匹配功能层级的参考页或调整 pageRole。`);
      }
      const dutyHijack = detectBorrowedDutyHijack(bf, p);
      if (dutyHijack.hijacked) {
        warnings.push(
          `BORROWED_DUTY_HIJACKED: ${pidLabel} 借用的母本原页「${dutyHijack.sourceTitle}」原本承担【${dutyHijack.expectedDuty}】职责，却被改塞入无关命题「${p.title || ''}」（借壳塞私货会导致下游把原图模型如 KFS/单品卖点魔改成不伦不类的内容）；请保留原页核心职责等价换血，Brief 多出的独立模块（如 Nickname / 竞品深拆 / 达人卡 / 舆情 SLA）请用 search-ref-decks --mode pages|segments 跨案搜专页插入！`,
        );
      }
      if (
        bf.borrowMode !== 'direct_reuse'
        && bf.contentPageId
        && Number(bf.sourceImageSlots || 0) >= 3
        && p.imageSlotsNeeded !== undefined
        && Number(p.imageSlotsNeeded) === 0
      ) {
        warnings.push(
          `BORROWED_IMAGE_SLOTS_STRIPPED: ${pidLabel} 原母本页（${bf.contentPageId}）包含 ${bf.sourceImageSlots} 个实证截图/笔记卡/产品配图槽，但 imageSlotsNeeded 被砍为 0；严禁因怕空框阉割母本图槽，请保留原页图槽数并通过本地图/社媒实抓切卡/AI生图或配图指导示意卡承接。`,
        );
      }
      if (
        bf.borrowMode !== 'direct_reuse'
        && bf.contentPageId
        && bf.sourceArchetype === 'evidence_showcase'
        && Number(bf.sourceImageSlots || 0) >= 4
        && NON_COLLAGE_LOGIC_ARCHS.has(String(p.archetype || '').trim())
        && Number(p.imageSlotsNeeded ?? 0) === 0
      ) {
        warnings.push(
          `BORROWED_CONTENT_DUTY_MISMATCH: ${pidLabel} 原母体页（${bf.contentPageId}, ${bf.sourceImageSlots} 图槽拼贴展示）与改写后的无图逻辑命题（archetype="${p.archetype}", "${p.title || ''}"）内容职责冲突；若已换为 Brief 新增命题，请删去单页 borrowedFrom 交 M2 配对路版式（或用 --graft 嫁接匹配页）。`,
        );
      }
    }
  }

  let totalBackwardsJumpsAcrossDeck = 0;
  const scrambledGroups = [];
  for (const [gKey, items] of groupOrderMap.entries()) {
    if (items.length < 3) continue;
    let backwardsJumps = 0;
    let maxBackwardJump = 0;
    for (let i = 1; i < items.length; i++) {
      const diff = items[i - 1].physNum - items[i].physNum;
      if (diff > 0) {
        backwardsJumps++;
        if (diff > maxBackwardJump) maxBackwardJump = diff;
      }
    }
    totalBackwardsJumpsAcrossDeck += backwardsJumps;
    if (backwardsJumps >= 2 || maxBackwardJump >= 8) {
      scrambledGroups.push(`${gKey} (逆跳 ${backwardsJumps} 次, 最大跨度 ${maxBackwardJump} 页)`);
    }
  }
  if (scrambledGroups.length > 0 || (scaffold && totalBackwardsJumpsAcrossDeck >= 4)) {
    const msg = `BORROWED_ORDER_SCRAMBLED: 同一子章节内借鉴页顺序被跳抽：${scrambledGroups.join('；') || `全案同子节累计逆跳 ${totalBackwardsJumpsAcrossDeck} 次`}；若系按 Brief 因果逻辑重组为不同子模块，请为对应页面标明二级子节 subsection（如 "1.2 竞品深挖" / "2.2 新品定位"）即可消除同桶逆跳误判。`;
    warnings.push(msg);
  }

  // ADR-078: Two-level hierarchy (`section` + `subsection`) & competitive pitch granularity checks
  if (pagesArr.length >= 30 && !plan.offlineMode && !allowFewRefs) {
    const bySec = new Map();
    for (const p of bodySlides) {
      const secName = String(p.section || '').trim();
      if (!secName) continue;
      if (!bySec.has(secName)) bySec.set(secName, { count: 0, subs: new Set() });
      const entry = bySec.get(secName);
      entry.count++;
      if (p.subsection && String(p.subsection).trim()) entry.subs.add(String(p.subsection).trim());
    }
    for (const [secName, info] of bySec.entries()) {
      if (info.count >= 12 && info.subs.size < 2) {
        warnings.push(
          `FLAT_LONG_CHAPTER_NO_SUBSECTIONS: 大章「${secName}」连续平铺了 ${info.count} 页正文却未划分二级子节（subsection）；长章全案/竞标提案请按“一级大章 + 二级子节（如 3.1 / 3.2 / 3.3 + 可选 sectionLevel:2 子节过渡页）”分层组织，避免十几页异构模块一锅乱炖。`,
        );
      }
    }

    const planDirForPitch = path.dirname(path.resolve(planPath));
    const briefCountForPitch = countExplicitBriefDeliverables(path.join(planDirForPitch, 'brief.md'));
    let usableAssetsForPitch = 0;
    const siblingManifestPath = path.join(planDirForPitch, 'asset_manifest.json');
    if (existsSync(siblingManifestPath)) {
      try {
        const mf = JSON.parse(readFileSync(siblingManifestPath, 'utf8'));
        if (Array.isArray(mf?.assets)) {
          usableAssetsForPitch = mf.assets.filter((a) => a && a.usable !== false).length;
        }
      } catch { /* ignore */ }
    }
    if (briefCountForPitch >= 10 && usableAssetsForPitch >= 20 && totalBodyCount < 48) {
      warnings.push(
        `PITCH_GRANULARITY_COMPRESSED: 当前项目包含 ${briefCountForPitch} 条竞标正面命题与 ${usableAssetsForPitch} 张可用实测素材，但全案正文仅 ${totalBodyCount} 页（共 ${pagesArr.length} 页），存在“一页糊弄一个核心大模块”的压缩倾向；竞标全案请按多页颗粒度拆透：开篇 Brief Recap、赛道+竞品+品牌统一诊断、总领策略与买点转译、核心人群×重点场景案例矩阵、整合投放执行链路与达人/买手候选及分期预算KPI（每个业务模块只设一个专属章节，杜绝跨章重复）。`,
      );
    }
  }

  // ADR-081 Source 1: Guard against promoting internal creative guardrails into standalone client-lecturing chapters
  // and against splitting one execution module across multiple repetitive top-level chapters.
  if (pagesArr.length >= 16 && !plan.offlineMode && !allowFewRefs) {
    const siblingBriefPath = path.join(path.dirname(path.resolve(planPath)), 'brief.md');
    const briefChannels = existsSync(siblingBriefPath)
      ? parseBriefDualChannels(readFileSync(siblingBriefPath, 'utf8'))
      : { pitchQuestions: [], creativeGuardrails: [] };
    const pitchCorpus = briefChannels.pitchQuestions.join(' ');
    const distinctTopSections = [...new Set(bodySlides.map((p) => String(p.section || '').trim()).filter(Boolean))];
    for (const secTitle of distinctTopSections) {
      if (
        /(?:合规红线|合规风控|严禁|红白词|负面投诉|黑猫投诉|内部禁忌)/.test(secTitle)
        && !/(?:合规|风控|红白词)/.test(pitchCorpus)
      ) {
        warnings.push(
          `GUARDRAIL_PROMOTED_TO_CHAPTER: 一级章节「${secTitle}」将内部沟通约束/合规禁忌升格为了独立对客说教章节；客户私下交代的避坑嘱咐应放入 pages.json 顶层 creativeGuardrails[] 作为 M4 全局写作底线，严禁单独立章教育客户。`,
        );
      }
    }
    if (distinctTopSections.length >= 3) {
      const EXEC_MODULE_PROBES = [
        { label: '搜索/SEO词表占位', re: /(?:\bSEO\b|\bSEM\b|搜索占位|关键词表|搜索卡位|四层搜索词|上下游词)/i },
        { label: '买手直播链路', re: /(?:买手直播|买手矩阵|主理人直播|店播与买手)/i },
        { label: '赛马测试机制', re: /(?:赛马测试|爆文赛马|赛马漏斗|测试放量机制)/i },
        { label: '总预算分期分配', re: /(?:预算分配|分阶段预算|预算报价|各期预算)/i },
      ];
      for (const probe of EXEC_MODULE_PROBES) {
        const hitSections = [];
        for (const secTitle of distinctTopSections) {
          const secPages = bodySlides.filter((p) => String(p.section || '').trim() === secTitle);
          const hitCnt = secPages.filter((p) => probe.re.test(`${p.title || ''} ${p.subsection || ''}`)).length;
          if (hitCnt >= 1) hitSections.push(`${secTitle}(${hitCnt}p)`);
        }
        if (hitSections.length >= 2) {
          warnings.push(
            `CROSS_CHAPTER_TOPIC_DUPLICATION: 业务模块「${probe.label}」被拆分在多个不同大章重复讲述（${hitSections.join('、')}）；请遵循“一题一专属归属”，将同一执行模块收束到唯一主属章节一次讲透。`,
          );
        }
      }
    }
  }

  if (scaffold) {
    const motherHash12 = String(scaffold.motherDeckHash || '').trim().toLowerCase().slice(0, 12);
    const motherChapters = Array.isArray(scaffold.motherChapters) ? scaffold.motherChapters : [];
    const droppedChapters = Array.isArray(sp?.droppedMotherChapters) ? sp.droppedMotherChapters : [];
    const isDeclaredDropped = (mc) => droppedChapters.some((dc) => {
      if (!dc || typeof dc !== 'object') return false;
      const reason = String(dc.reason || '').trim();
      if (!reason) return false;
      if (dc.index !== undefined && Number(dc.index) === Number(mc.index)) return true;
      const dt = String(dc.title || '').trim();
      return Boolean(dt && String(mc.title || '').includes(dt));
    });
    if (motherHash12 && motherChapters.length > 0) {
      for (const mc of motherChapters) {
        const mcCount = Number(mc.contentCount || 0);
        if (mcCount < 6 || isDeclaredDropped(mc)) continue;
        let kept = 0;
        for (const p of bodySlides) {
          const bf = p.borrowedFrom;
          if (!bf || typeof bf !== 'object' || bf.borrowMode === 'original') continue;
          const dH = String(bf.deckHash || '').trim().toLowerCase();
          const phys = Number(bf.physicalPage ?? bf.sourcePage);
          if (sameDeckHash(dH, motherHash12) && Number.isFinite(phys) && phys >= Number(mc.startPage) && phys <= Number(mc.endPage)) {
            kept++;
          }
        }
        if (kept <= 1) {
          const msg = `MOTHER_CHAPTER_COLLAPSED: 母体大章「${mc.title}」(P${mc.startPage}-P${mc.endPage}, 原含 ${mcCount} 页正文) 被砍到仅剩 ${kept} 页；请整段保留/嫁接通用页，若确需整章剔除（如团队介绍）请在 structurePlan.droppedMotherChapters[] 写明理由。`;
          if (mcCount >= 8) errors.push(msg);
          else warnings.push(msg);
        }
      }
    }
    const briefDelivCount = Array.isArray(plan.briefDeliverables) ? plan.briefDeliverables.length : 0;
    const graftedCount = Array.isArray(scaffold.graftedSegments) ? scaffold.graftedSegments.length : 0;
    if (briefDelivCount >= 15 && Number(scaffold.motherContentCount || 0) < 15 && graftedCount === 0) {
      warnings.push(
        `THIN_MOTHER_WARNING: 当前 Brief 必交项达 ${briefDelivCount} 条，但母体仅 ${scaffold.motherContentCount} 页正文且未嫁接其他成熟章节；建议用 --graft 补足缺失章或改选更厚实的同品类母体。`,
      );
    }
    if (frameWithSourceTitleCount >= 6 && verbatimUnadaptedCount / frameWithSourceTitleCount >= 0.60) {
      warnings.push(
        `SCAFFOLD_VERBATIM_UNADAPTED: ${verbatimUnadaptedCount}/${frameWithSourceTitleCount} 页 frame_and_logic 标题仍与原母体完全相同，请确认已完成客户事实改写而非仅删掉 [ADAPT] 标记。`,
      );
    }
  }
  const compactPagesBytes = Buffer.byteLength(JSON.stringify(pagesArr), 'utf8');
  const avgSlideBytes = pagesArr.length > 0 ? Math.round(compactPagesBytes / pagesArr.length) : 0;
  if (pagesArr.length > 0 && avgSlideBytes > 1800) {
    warnings.push(
      `AVG_SLIDE_BYTES_HIGH: pages[] 紧凑均摊体积为 ${avgSlideBytes} B/页 (>1800 B/页，共 ${pagesArr.length} 页 / ${(compactPagesBytes / 1024).toFixed(1)}KB)；请精简 coreMessage/onSlideNodes/speakerNotes 复读、原创页省略 borrowedFrom、非演讲态省略 speakerNotes 及空数组，勿靠压成单行规避。`,
    );
  }

  // ADR-039 + ADR-064: Warn when a predominantly CJK deck uses pure code-identifier ASCII keys in metricsLedger
  // (exempting real business acronyms like GMV/ROI/KPI/CTR/KOL/UV/NPS or keys that actually appear in page text).
  if (plan.metricsLedger && typeof plan.metricsLedger === 'object' && !Array.isArray(plan.metricsLedger)) {
    const pageCorpus = (plan.pages || [])
      .map((p) => [
        p.title || '',
        p.coreMessage || p.keyMessage || '',
        ...(Array.isArray(p.hardEntities) ? p.hardEntities : []),
        ...flattenOnSlideNodes(p.onSlideNodes),
        ...(Array.isArray(p.bulletPoints) ? p.bulletPoints : []),
      ].join(' '))
      .join(' ');
    const nonWsLen = pageCorpus.replace(/\s+/g, '').length;
    const cjkCount = (pageCorpus.match(/[\u4e00-\u9fff]/g) || []).length;
    if (nonWsLen > 0 && cjkCount / nonWsLen > 0.30) {
      const KNOWN_KPI_ACRONYM_RE = /^[A-Z0-9]{2,6}(?:[/-][A-Z0-9]{1,5})?$/;
      for (const key of Object.keys(plan.metricsLedger)) {
        if (/[\u4e00-\u9fff]/.test(key)) continue;
        if (KNOWN_KPI_ACRONYM_RE.test(key)) continue;
        if (pageCorpus.includes(key)) continue;
        const looksCodeIdent = /_/.test(key) || /[a-z][A-Z]/.test(key) || /^[a-zA-Z][a-zA-Z0-9.-]{4,}$/.test(key);
        if (looksCodeIdent) {
          warnings.push(`ASCII_METRICS_LEDGER_KEY: metricsLedger key "${key}" is an ASCII code identifier on a Chinese deck — rename to the exact Chinese prose label (e.g. "参会总人数" / "破冰时长") so cross-slide audit can match slide text.`);
        }
      }
    }
  }

  // ADR-062 (P1-2) + ADR-063: Validate `briefDeliverables[]` coverage (hard errors when present; soft hint when omitted on full decks)
  if (Array.isArray(plan.briefDeliverables) && plan.briefDeliverables.length > 0) {
    const validPageIdSet = new Set((plan.pages || []).map((p, idx) => String(p.pageId || `P${String(p.slideIndex ?? idx + 1).padStart(2, '0')}`)));
    for (const item of plan.briefDeliverables) {
      const reqName = String(item?.requirement || item?.name || '').trim();
      if (!reqName) continue;
      const mapped = Array.isArray(item?.mappedPageIds) ? item.mappedPageIds.map(String).filter(Boolean) : [];
      const removedReason = String(item?.explicitlyRemovedReason || '').trim();
      if (mapped.length === 0 && !removedReason) {
        errors.push(`BRIEF_DELIVERABLE_UNMAPPED: Brief requirement "${reqName}" has neither mappedPageIds nor explicitlyRemovedReason — add slide(s) or record explicit client waiver.`);
      } else {
        const missingIds = mapped.filter((id) => !validPageIdSet.has(id));
        if (missingIds.length > 0) {
          errors.push(`BRIEF_DELIVERABLE_INVALID_PAGE: Brief requirement "${reqName}" references nonexistent pageId(s): ${missingIds.join(', ')}.`);
        }
      }
    }
    const siblingBriefPath = path.join(path.dirname(path.resolve(planPath)), 'brief.md');
    const explicitBriefDeliverablesCount = countExplicitBriefDeliverables(siblingBriefPath);
    if (explicitBriefDeliverablesCount > 0 && plan.briefDeliverables.length < explicitBriefDeliverablesCount) {
      warnings.push(
        `BRIEF_DELIVERABLES_COUNT_GAP: 同目录 brief.md 显式列出了 ${explicitBriefDeliverablesCount} 条必交项，但 pages.json 的 briefDeliverables[] 仅映射了 ${plan.briefDeliverables.length} 条；请逐项核对是否漏列（缺料项仍须映射示意页并记 missingData，明确剔除项须写 explicitlyRemovedReason）。`,
      );
    }
  } else if (isFullDeck && !plan.offlineMode && !allowFewRefs) {
    warnings.push('BRIEF_DELIVERABLES_MISSING: 全案建议在 pages.json 顶层补充 briefDeliverables[] 逐项映射 Brief 明确要求的必交模块，防漏项。');
  }

  // ADR-063: Narrow non-blocking causal-inversion guard (catches tail-dumping foundational positioning/Nickname pages AFTER closing budget/team/quote slides;
  // zero false positives on Executive Summary, multi-wave campaigns, appendix slides, or data/review decks).
  const scenarioLow = String(plan.deckScenario || '').trim().toLowerCase();
  if (isFullDeck && scenarioLow !== 'data') {
    const bodyPages = (plan.pages || []).filter((p) => !isAppendixPage(p));
    const tailThreshold = Math.floor(bodyPages.length * 0.65);
    const CLOSING_BUDGET_RE = /预算|报价|费用明细|费用清单|服务团队|项目团队|团队配置|合作报价|商务报价/i;
    const FOUNDATION_POS_RE = /nickname|昵称|品牌定位|产品定位|核心定位|卖点提炼|核心卖点|人群洞察|核心人群/i;
    let firstTailClosingIdx = -1;
    let firstTailClosingPage = null;
    for (let i = tailThreshold; i < bodyPages.length; i++) {
      if (CLOSING_BUDGET_RE.test(String(bodyPages[i]?.title || ''))) {
        firstTailClosingIdx = i;
        firstTailClosingPage = bodyPages[i];
        break;
      }
    }
    if (firstTailClosingIdx >= 0) {
      for (let j = firstTailClosingIdx + 1; j < bodyPages.length; j++) {
        const later = bodyPages[j];
        if (FOUNDATION_POS_RE.test(String(later?.title || ''))) {
          const lpId = later.pageId || `P${later.slideIndex}`;
          const cpId = firstTailClosingPage?.pageId || `P${firstTailClosingPage?.slideIndex}`;
          warnings.push(
            `TAIL_FOUNDATION_AFTER_CLOSING: ${lpId} ("${String(later.title || '').slice(0, 32)}") 属于前置定位/命名/洞察页，却排在末段收口页 ${cpId} ("${String(firstTailClosingPage?.title || '').slice(0, 28)}") 之后；建议嵌入主干前序策略章而非堆在文末。`,
          );
        }
      }
    }
  }

  // ADR-030 + ADR-043 + ADR-050 + ADR-052: Auto-render human-readable outline (auto zh/en)
  const outlineMdPath = outlineOutPath
    ? path.resolve(String(outlineOutPath))
    : path.join(path.dirname(path.resolve(planPath)), 'outline.md');
  mkdirSync(path.dirname(outlineMdPath), { recursive: true });
  writeFileSync(outlineMdPath, buildHumanOutlineMarkdown(plan, { outlineOutPath: outlineMdPath }), 'utf8');

  return {
    ...res,
    ok: errors.length === 0,
    errors,
    warnings,
    uniqueRefDecksCount: uniqueRefHashes.size,
    outlineMdPath,
  };
}

function buildGapFeedbackMarkdown({ dataGaps, imageGaps, availableAssetsCount, screenedOutAssetsCount = 0, totalPages, locale = 'zh' }) {
  if (locale === 'en') {
    const assetSummary = screenedOutAssetsCount > 0
      ? `${availableAssetsCount} usable (${screenedOutAssetsCount} watermarked/low-res screened out)`
      : `${availableAssetsCount} usable`;
    const lines = [
      '## Open Questions & Asset Gaps Checklist',
      '',
      `- Total Slides: ${totalPages} | Usable Image Assets: ${assetSummary}`,
    ];
    if (dataGaps.length === 0 && imageGaps.length === 0) {
      lines.push('- No blocking data or image gaps detected. Ready to proceed once the outline is approved.');
      return lines.join('\n');
    }
    if (dataGaps.length > 0) {
      lines.push('', '### 1. Recommended Data / Facts to Confirm');
      for (const g of dataGaps) lines.push(`- **P${g.slideIndex} (${g.pageId})**: Missing "${g.field}"`);
    }
    if (imageGaps.length > 0) {
      lines.push('', '### 2. Recommended Photos / Visuals / Logos to Supply');
      for (const g of imageGaps) lines.push(`- **P${g.slideIndex} (${g.pageId})**: ${g.description} (missing ${g.missingCount}, suggested orientation: ${g.orientation})`);
    }
    lines.push(
      '',
      '### How to Proceed (reply with any option)',
      '1. Share missing numbers/facts or drop new images into your assets folder;',
      '2. Proceed as-is: missing data uses authorized placeholders and missing photos auto-switch to vector layouts or editable image placeholders;',
      '3. Request any slide additions, removals, or strategic adjustments along with your reply.',
    );
    return lines.join('\n');
  }
  const assetSummary = screenedOutAssetsCount > 0
    ? `${availableAssetsCount} 张（已剔除 ${screenedOutAssetsCount} 张带水印/低清脏图）`
    : `${availableAssetsCount} 张`;
  const lines = [
    '## 策略大纲缺口反哺清单（请确认大纲并顺手补料）',
    '',
    `- 总页数：${totalPages} 页｜已收集纯净可用图片素材：${assetSummary}`,
  ];
  if (dataGaps.length === 0 && imageGaps.length === 0) {
    lines.push('- 当前未发现阻塞性数据或配图缺口，确认大纲后可直接推进下一步。');
    return lines.join('\n');
  }
  if (dataGaps.length > 0) {
    lines.push('', '### 1. 建议补充的数据 / 事实口径');
    for (const g of dataGaps) {
      lines.push(`- **P${g.slideIndex} (${g.pageId})**：缺少「${g.field}」`);
    }
  }
  if (imageGaps.length > 0) {
    lines.push('', '### 2. 建议补充的图片 / 实拍 / Logo 素材');
    for (const g of imageGaps) {
      lines.push(`- **P${g.slideIndex} (${g.pageId})**：${g.description}（缺 ${g.missingCount} 张，建议方向：${g.orientation}）`);
    }
  }
  lines.push(
    '',
    '### 处理方式（任选其一回复即可）',
    '1. 直接把补充数据发给我、或把新图放入素材文件夹（我会增量补录进清单）；',
    '2. 暂时不补：缺数据项打 `[待补]` 占位，缺图页自动切纯矢量版式或落原生可替换图片占位框；',
    '3. 若大纲页序/删页/策略方向需调整，一并告诉我即可。',
  );
  return lines.join('\n');
}

export function runAuditGaps({ planPath, assetsPath, outPath, mdOutPath = null, summaryOutPath = null }) {
  const rawPlanText = readFileSync(planPath, 'utf8');
  const plan = JSON.parse(rawPlanText);
  const planSha256 = createHash('sha256').update(rawPlanText).digest('hex');
  const manifest = assetsPath && existsSync(assetsPath) ? JSON.parse(readFileSync(assetsPath, 'utf8')) : null;
  const rawAssets = Array.isArray(manifest?.assets) ? manifest.assets : [];
  const availableAssets = rawAssets.filter((a) => a && a.usable !== false);
  const screenedOutAssetsCount = rawAssets.length - availableAssets.length;
  const assetIdSet = new Set(availableAssets.map((a) => a.id));

  const dataGaps = [];
  const imageNeeds = [];
  const imageGaps = [];
  const auditSlides = [];

  for (const p of plan.pages || []) {
    const pageId = p.pageId || `p${String(p.slideIndex).padStart(2, '0')}`;
    if (Array.isArray(p.missingData)) {
      for (const m of p.missingData) {
        dataGaps.push({
          pageId,
          slideIndex: p.slideIndex,
          field: typeof m === 'string' ? m : (m.field || m.name || JSON.stringify(m)),
          status: 'pending_authorization',
        });
      }
    }

    // Explicit missingImages list from M1 strategy director (ADR-008 gap feedback)
    if (Array.isArray(p.missingImages)) {
      for (const mi of p.missingImages) {
        const desc = typeof mi === 'string' ? mi : (mi.description || mi.label || '待补配图');
        imageGaps.push({
          pageId,
          slideIndex: p.slideIndex,
          description: desc,
          missingCount: typeof mi === 'object' && mi.count ? Number(mi.count) : 1,
          orientation: (typeof mi === 'object' && mi.orientation) || p.imageOrientation || 'landscape',
        });
      }
    }

    const neededImgs = Number(p.imageSlotsNeeded ?? p.imageSlots ?? 0);
    const assignedIds = Array.isArray(p.assignedAssetIds)
      ? p.assignedAssetIds.filter((id) => assetIdSet.has(id))
      : (Array.isArray(p.assetIds) ? p.assetIds.filter((id) => assetIdSet.has(id)) : []);
    if (neededImgs > 0) {
      const shortage = assignedIds.length > 0
        ? Math.max(0, neededImgs - assignedIds.length)
        : (availableAssets.length < neededImgs ? neededImgs - availableAssets.length : 0);
      imageNeeds.push({
        pageId,
        slideIndex: p.slideIndex,
        neededCount: neededImgs,
        assignedCount: assignedIds.length,
        orientation: p.imageOrientation || 'landscape',
        autoPlaceholderFallback: shortage > 0,
      });
      if (shortage > 0 && (!Array.isArray(p.missingImages) || p.missingImages.length === 0)) {
        imageGaps.push({
          pageId,
          slideIndex: p.slideIndex,
          description: `本页规划配图 ${neededImgs} 张，当前仅有 ${assignedIds.length || availableAssets.length} 张可映射素材`,
          missingCount: shortage,
          orientation: p.imageOrientation || 'landscape',
        });
      }
    }

    const textParts = [
      p.title || '',
      p.coreMessage || p.keyMessage || '',
      ...(Array.isArray(p.hardEntities) ? p.hardEntities : []),
      ...flattenOnSlideNodes(p.onSlideNodes),
      ...(Array.isArray(p.bulletPoints) ? p.bulletPoints : []),
      ...(Array.isArray(p.talkingPoints) ? p.talkingPoints : []),
      typeof p.copyDraft === 'string' ? p.copyDraft : '',
    ];
    auditSlides.push({
      pageId,
      pageType: p.pageType || 'content',
      section: p.section || null,
      subsection: p.subsection || null,
      sectionLevel: p.sectionLevel || null,
      isAppendix: isAppendixPage(p),
      title: p.title || '',
      text: textParts.filter(Boolean).join('\n'),
    });
  }

  const crossSlideAudit = runCrossSlideAudit({
    slides: auditSlides,
    metricsLedger: plan.metricsLedger || null,
  });

  const gapSampleText = (plan.pages || []).slice(0, 8).map((p) => `${p.title || ''} ${p.coreMessage || ''}`).join(' ');
  const gapLocale = detectDeliverableLocale(mdOutPath || '', gapSampleText);
  const gapFeedbackMarkdown = buildGapFeedbackMarkdown({
    dataGaps,
    imageGaps,
    availableAssetsCount: availableAssets.length,
    screenedOutAssetsCount,
    totalPages: (plan.pages || []).length,
    locale: gapLocale,
  });

  // ADR-030 / ADR-042 / ADR-050: Keep sibling asset summary synced (preserving localized `manifest.assetsSummaryPath`)
  let assetsSummaryPath = null;
  if (assetsPath && manifest) {
    assetsSummaryPath = writeAssetsSummaryMarkdown(rawAssets, path.dirname(path.resolve(assetsPath)), {
      summaryOutPath: summaryOutPath || manifest.assetsSummaryPath || null,
    });
  }

  const report = {
    schemaVersion: '2.3',
    planPath: path.resolve(planPath),
    planPagesCount: (plan.pages || []).length,
    planSha256,
    availableAssetsCount: availableAssets.length,
    screenedOutAssetsCount,
    ...(assetsSummaryPath ? { assetsSummaryPath } : {}),
    dataGaps,
    imageNeeds,
    imageGaps,
    gapFeedbackMarkdown,
    authorizedGaps: Array.isArray(plan.authorizedGaps) ? plan.authorizedGaps : [],
    crossSlideAudit,
  };
  if (outPath) {
    mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  }
  if (mdOutPath) {
    mkdirSync(path.dirname(path.resolve(mdOutPath)), { recursive: true });
    writeFileSync(mdOutPath, `${gapFeedbackMarkdown}\n`, 'utf8');
  }
  return report;
}
