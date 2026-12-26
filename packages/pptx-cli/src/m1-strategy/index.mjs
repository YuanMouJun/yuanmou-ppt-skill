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

export { runCrossSlideAudit };

const VALID_BORROW_MODES = new Set(['whole_deck', 'frame_and_logic', 'title_rhythm', 'original']);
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
export async function runSearchRefDecks({ dbPath, query, topic = null, scenario = null, minPages = 4, limit = 8, forcePublicTrial = false }) {
  const { searchReferenceDecksPureText } = await import('../shared/strategy-deck-search.mjs');
  return searchReferenceDecksPureText(dbPath, { query, topic, scenario, minPages, limit, forcePublicTrial });
}

/**
 * Pure-text page-by-page strategy outline & title chain for one reference deck (zero visual fields/images).
 */
export async function runRefDeckOutline({ dbPath, deckHash, compact = true, forcePublicTrial = false }) {
  const { getReferenceDeckOutlinePureText } = await import('../shared/strategy-deck-search.mjs');
  return getReferenceDeckOutlinePureText(dbPath, deckHash, { compact, forcePublicTrial });
}

/**
 * ADR-025: On-demand pure-text extraction of a reference deck source file (`.pptx`/`.pdf`) for thin-brief deep study.
 */
export async function runFetchRefSource({ dbPath, deckHash, outDir = 'YuanMouPPT/refs_source', localFilePath = null, maxPages = 35, full = false, forcePublicTrial = false }) {
  const { fetchAndExtractReferenceDeckPureText } = await import('../shared/strategy-deck-search.mjs');
  return fetchAndExtractReferenceDeckPureText({ dbPath, deckHash, outDir, localFilePath, maxPages, full, forcePublicTrial });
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
  const lines = isEn
    ? [
        `# Proposal Outline (${pages.length} Slides)`,
        '',
        `- Scenario: ${plan?.deckScenario || 'unspecified'} | Reference Decks: ${decks.length}${spModeLabel ? ` | Structure Mode: ${spModeLabel}` : ''} | Copy Policy: ${plan?.copyPolicy || 'distill'}`,
      ]
    : [
        `# 全案策略大纲（共 ${pages.length} 页）`,
        '',
        `- 适用场景：${plan?.deckScenario || '未标注'}｜参考方案：${decks.length} 套${spModeLabel ? `｜结构模式：${spModeLabel}` : ''}｜文案策略：${plan?.copyPolicy || 'distill'}`,
      ];

  if (sp && Array.isArray(sp.chapters) && sp.chapters.length > 0) {
    lines.push(
      '',
      isEn ? '## Chapter Skeleton' : '## 方案章节骨架',
      '',
      isEn ? '| Section | Reference Deck & Source Chapter | Brief Adaptation |' : '| 本案章节 | 借鉴来源方案与原章节 | 结合 Brief 的取舍与适配 |',
      '|---|---|---|',
    );
    for (const ch of sp.chapters) {
      const sec = String(ch?.section || ch?.title || '-').replace(/\|/g, '/');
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
    const kind = [p.pageType || 'content', p.archetype || p.logicType || p.pageRole].filter(Boolean).join(' · ');
    const title = String(p.title || '').replace(/\|/g, '/').replace(/\n/g, ' ');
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
      `INSUFFICIENT_REF_DECKS: 全案策划（${plan.pages.length} 页 >= 6）必须至少检索并对照 ${requiredMin} 套不同 deckHash（本地 full_sha256 或公库匿名 deck_cluster_id）的参考方案（记录于 borrowedDecks，防偷懒），当前仅记录 ${uniqueRefHashes.size} 套；纯离线或无分案索引模式请显式设置 offlineMode: true 或传 --offline`,
    );
  }

  // ADR-043: Chapter-level structure borrowing gate — full decks (>=6 pages, non-offline) must lock chapter skeleton BEFORE single-page detailing
  if (isFullDeck && !plan.offlineMode && !allowFewRefs) {
    const sp = plan.structurePlan;
    const spMode = sp && typeof sp === 'object' ? String(sp.mode || '').trim() : '';
    const spChapters = Array.isArray(sp?.chapters) ? sp.chapters : [];
    const hasGroundedChapter = spChapters.some((c) => Boolean(String(c?.sourceDeckHash || '').trim() || String(c?.sourceChapter || '').trim()));
    if (!sp || !VALID_STRUCTURE_MODES.has(spMode)) {
      errors.push(
        `MISSING_STRUCTURE_PLAN: 全案（${plan.pages.length} 页 >= 6）必须先在顶层声明 structurePlan（mode: whole_deck | backbone_plus_graft | chapter_stitch | user_outline，先定整案或按章骨架再落逐页，防手搓；局部 1-5 页豁免）。`,
      );
    } else if (spMode !== 'user_outline' && (spChapters.length === 0 || !hasGroundedChapter)) {
      errors.push(
        `MISSING_STRUCTURE_PLAN: structurePlan.mode="${spMode}" 必须在 chapters[] 中逐章写明本案章节与所借参考方案章节（sourceDeckHash / sourceChapter / adaptation），防空壳手搓。`,
      );
    }
  }

  // Validate optional borrowedFrom provenance annotations (ADR-008) & pure-structural ending-slide guard (ADR-042)
  const INTERNAL_DRAFT_HINT_RE = /\b(?:TODO|TBD)\b|待拍板|客户点名必留/;
  const OVERLOADED_ENDING_ARCHS = new Set(['matrix_grid', 'comparison_table', 'process_pipeline', 'event_rundown']);
  for (const p of plan.pages || []) {
    const pid = p.pageId || `P${p.slideIndex}`;
    const pType = String(p.pageType || 'content').trim().toLowerCase();
    if (isFullDeck && pType === 'ending') {
      const nodeCount = Array.isArray(p.onSlideNodes) ? p.onSlideNodes.length : 0;
      const arch = String(p.archetype || '').trim().toLowerCase();
      if (nodeCount > 2 || p.topology?.usesTable === true || OVERLOADED_ENDING_ARCHS.has(arch)) {
        errors.push(
          `ENDING_SLIDE_OVERLOADED: ${pid} is pageType="ending" (closing/thanks slide) but carries ${nodeCount} nodes / archetype="${arch || 'none'}" / usesTable=${Boolean(p.topology?.usesTable)}. Keep ending slides pure (thanks / brand slogan, <=2 nodes); put preparation milestones on the penultimate slide and keep missing-info checklists inside gaps_feedback.md.`,
        );
      }
    }
    const pageStrs = [p.title || '', ...(Array.isArray(p.onSlideNodes) ? p.onSlideNodes : [])].join('\n');
    const draftHit = pageStrs.match(INTERNAL_DRAFT_HINT_RE);
    if (draftHit) {
      warnings.push(
        `INTERNAL_DRAFT_HINT: ${pid} contains internal working-note marker "${draftHit[0]}" — rewrite into confident client-facing proposal language (keep internal follow-ups in gaps_feedback.md).`,
      );
    }
    if (p.borrowedFrom && typeof p.borrowedFrom === 'object') {
      const mode = p.borrowedFrom.borrowMode;
      if (mode && !VALID_BORROW_MODES.has(String(mode))) {
        warnings.push(`${pid}: borrowedFrom.borrowMode "${mode}" should be one of whole_deck|frame_and_logic|title_rhythm|original`);
      }
      if (mode && mode !== 'original' && !p.borrowedFrom.deckHash && !p.borrowedFrom.contentPageId) {
        warnings.push(`${pid}: borrowedFrom specifies borrowMode="${mode}" without deckHash or contentPageId`);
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
  const bytes = Buffer.byteLength(raw, 'utf8');
  if (bytes > 65_000) {
    warnings.push(`pages.json size is ${(bytes / 1024).toFixed(1)}KB (>65KB); avoid duplicating copy across coreMessage/bulletPoints/onSlideNodes/speakerNotes`);
  }

  // ADR-039: Warn when a predominantly CJK deck uses pure code-identifier ASCII keys in metricsLedger
  // (exempting real business acronyms like GMV/ROI/KPI/CTR/KOL/UV/NPS or keys that actually appear in page text).
  if (plan.metricsLedger && typeof plan.metricsLedger === 'object' && !Array.isArray(plan.metricsLedger)) {
    const pageCorpus = (plan.pages || [])
      .map((p) => [
        p.title || '',
        p.coreMessage || p.keyMessage || '',
        ...(Array.isArray(p.hardEntities) ? p.hardEntities : []),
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

  // ADR-062 (P1-2): Validate optional `briefDeliverables[]` coverage so Brief mandatory modules never silently drop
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
      ...(Array.isArray(p.bulletPoints) ? p.bulletPoints : []),
      ...(Array.isArray(p.talkingPoints) ? p.talkingPoints : []),
      typeof p.copyDraft === 'string' ? p.copyDraft : '',
    ];
    auditSlides.push({
      pageId,
      pageType: p.pageType || 'content',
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
