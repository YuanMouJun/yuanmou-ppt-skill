/**
 * M4 Copy Director / Stage 3B Clean-Context Commercial Copy Polish & Pure-Text `data.json` Validator (v1.0.0, ADR-016/017).
 * Strictly isolated: zero imports from m0-intake, m1-strategy, m2-provider, m3-capsule, m5-qa, or node:sqlite.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveAssetsSummaryPath } from '../shared/assets-summary.mjs';
import {
  bindDataToLayout,
  computeLibreOfficeEffectiveOverflowPx,
  isAppendixPage,
  isAuthorizedGapText,
  layoutParagraphs,
  PLACEHOLDER_LEAK_RE,
  resolveColorToRGBA,
  resolveDeckToSceneGraph,
  runV21HealthChecksSync,
  UNLOCKED_DATA_TYPOGRAPHY_KEYS,
  validateSlideData,
} from '../../../pptx-core/index.mjs';
import { loadSystemFontRegistry } from '../font/system-fonts.mjs';
import { runCrossSlideAudit } from '../shared/cross-slide-audit.mjs';
import { writeCopyValidationReceipt } from '../shared/copy-receipt.mjs';
import {
  INTERNAL_DRAFT_HINT_RE,
  INTERNAL_GOVERNANCE_ECHO_RE,
  isSourceExtractedProvenance,
  parseBriefDualChannels,
} from '../shared/governance-rules.mjs';

const COPY_SLOP_RE = /不是[^。！？\n]{1,24}而是|深度赋能|全面赋能|双向赋能|生态闭环|闭环生态|核心抓手|打出组合拳|底层逻辑重构|开启新篇章|重塑新格局|多维联动|——[^\n]{1,40}——|\S+\s+•\s+\S+\s+•\s+\S+|\bgame-?changer\b|\bparadigm shift\b|\bdelve into\b/i;
const META_NOTE_LEAK_RE = /[（(](?:承接|对接|见第?\d+页|沿用|同上页|保留原|供参考|内部备注|主持即用)[^）)\n]{0,24}[）)]/;
// ADR-062 (P2-2) / ADR-074: Context-aware internal governance date leak — catches "4.16红线 / 严守12.25红线 / 12.25 合规铁律"
// while NEVER false-positiving marketing dates ("3.8大促 / 6.18狂欢 / 12.25圣诞") or decimals ("12.5% 转化要求").
const INTERNAL_DATE_GOV_RE = /(?<![0-9.])(?:(?:0?[1-9]|1[0-2])\.(?:0?[1-9]|[12]\d|3[01])|\d{4}[-./](?:0?[1-9]|1[0-2])[-./](?:0?[1-9]|[12]\d|3[01]))(?![0-9.])(?!\s*[%％万亿元岁倍天小时年])(?!\s*(?:大促|圣诞|女王|女神|双11|双12|狂欢|节点|档期|发售|上线|开售|首秀|周年))[^\n，。！？；：、（）()【】]{0,12}(?:红线|合规|指令|改稿|反馈|评审|定版|终版|要求|口径|铁律|治理)/;
const ORPHAN_BRACKET_TITLE_RE = /^\[(\d{1,2})\]\s*/;
const RAW_MARKDOWN_SYNTAX_RE = /```|^\s*#{1,4}\s+\S/m;
const UNIT_NUM_LEAK_RE = /(\d+(?:\.\d+)?)\s*(%|万元|万|亿元|亿|元|岁|ml|mL|ML|年|人|名|家|天|小时|倍)/g;
const NOTE_BRACKET_RE = /【[^】\n]{1,24}】/g;

function normalizeForLeakMatch(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\s•·●▪■▸►▶➤◆◇★☆\-–—_.,!?;:，。！？；：、（）()【】[\]「」『』"'“”‘’/\\|+]+/g, '');
}

function findLongestCommonSubstring(a, b) {
  const s1 = a.slice(0, 220);
  const s2 = b.slice(0, 220);
  if (!s1 || !s2) return '';
  let bestLen = 0;
  let bestEnd = 0;
  let prev = new Uint16Array(s2.length + 1);
  let curr = new Uint16Array(s2.length + 1);
  for (let i = 1; i <= s1.length; i++) {
    for (let j = 1; j <= s2.length; j++) {
      if (s1[i - 1] === s2[j - 1]) {
        const v = prev[j - 1] + 1;
        curr[j] = v;
        if (v > bestLen) {
          bestLen = v;
          bestEnd = i;
        }
      } else {
        curr[j] = 0;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }
  return bestLen > 0 ? s1.slice(bestEnd - bestLen, bestEnd) : '';
}

function fourGramOverlapRatio(a, b) {
  if (a.length < 4 || b.length < 4) return 0;
  const setA = new Set();
  for (let i = 0; i <= a.length - 4; i++) setA.add(a.slice(i, i + 4));
  const setB = new Set();
  for (let i = 0; i <= b.length - 4; i++) setB.add(b.slice(i, i + 4));
  let inter = 0;
  for (const g of setA) {
    if (setB.has(g)) inter++;
  }
  const denom = Math.min(setA.size, setB.size);
  return denom > 0 ? inter / denom : 0;
}

function extractUnitNumbers(str) {
  const out = [];
  const s = String(str || '');
  let m;
  UNIT_NUM_LEAK_RE.lastIndex = 0;
  while ((m = UNIT_NUM_LEAK_RE.exec(s)) !== null) {
    const num = Number(m[1]);
    const unit = m[2];
    if (unit === '年' && Number.isInteger(num) && num >= 1990 && num <= 2099) continue; // calendar years
    out.push({ raw: m[0].trim(), norm: `${m[1]}${unit.toLowerCase()}` });
  }
  return out;
}

function formatCompactSlotPosition(extra, budget) {
  const r = extra?.rect || budget?.boxPx || null;
  const zone = extra?.spatialZone || null;
  if (!r && !zone) return undefined;
  if (r && Number.isFinite(Number(r.x)) && Number.isFinite(Number(r.y))) {
    const xp = Math.round((Number(r.x) / 1280) * 100);
    const yp = Math.round((Number(r.y) / 720) * 100);
    const zLabel = zone || `${yp < 25 ? 'top' : (yp > 78 ? 'bottom' : 'mid')}-${xp < 33 ? 'left' : (xp > 67 ? 'right' : 'center')}`;
    return `${zLabel}(${xp}%,${yp}%)`;
  }
  return String(zone);
}

function formatCompactSlotStyle(extra, budget) {
  const fs = Number(extra?.fontSize ?? budget?.fontSizePt ?? 0);
  if (!(fs > 0)) return undefined;
  const isBold = Boolean(extra?.bold || (Number(extra?.fontWeight || 0) >= 600) || budget?.bold);
  const align = String(extra?.align || budget?.align || 'left').toLowerCase();
  return `${Math.round(fs)}pt${isBold ? ' bold' : ''}${align !== 'left' ? ` ${align}` : ''}`;
}

function buildBoundedReferenceSlotsForBatch(lockDoc, slideDir, { isDirectReuse = false } = {}) {
  const candidatePath = lockDoc?.referenceSlotsPath || path.join(slideDir, 'reference_slots.json');
  const resolvedRefPath = candidatePath && existsSync(candidatePath) ? candidatePath : null;
  let refDoc = null;
  if (resolvedRefPath) {
    try { refDoc = JSON.parse(readFileSync(resolvedRefPath, 'utf8')); } catch { /* ignore */ }
  }
  const refBySlot = new Map();
  for (const r of refDoc?.slots || []) {
    if (r?.slot) refBySlot.set(normalizeSlotName(r.slot), r);
  }
  const budgetBySlot = new Map();
  for (const b of lockDoc?.slotBudgets || []) {
    if (b?.slot) budgetBySlot.set(normalizeSlotName(b.slot), b);
  }
  const out = {};
  let totalChars = 0;
  // ADR-081 Source 3: Zero truncation of individual textbox original copy (`360` chars/slot, `4200` chars/slide)
  // so M4 sees 100% of every box's original role & phrasing for 1-to-1 adaptation!
  const MAX_PER_SLOT = isDirectReuse ? 1000 : 360;
  const MAX_PER_SLIDE = isDirectReuse ? 6000 : 4200;
  const pushEntry = (targetSlot, origText, origCharCount, extra = null) => {
    const clean = String(origText || '').replace(/\s+/g, ' ').trim();
    if ((!clean && !extra?.origRows?.length) || totalChars >= MAX_PER_SLIDE) return;
    const remain = MAX_PER_SLIDE - totalChars;
    const clipped = clean.slice(0, Math.min(MAX_PER_SLOT, remain));
    const normKey = normalizeSlotName(targetSlot);
    const budget = budgetBySlot.get(normKey) || null;
    const pos = formatCompactSlotPosition(extra, budget);
    const style = formatCompactSlotStyle(extra, budget);
    if (extra?.kind === 'table' && Array.isArray(extra.origRows)) {
      const safeRows = [];
      let rowBudget = Math.min(MAX_PER_SLOT, remain);
      for (const row of extra.origRows) {
        if (rowBudget <= 0) break;
        const cells = Array.isArray(row) ? row.map((c) => String(c ?? '')) : [];
        const rowLen = cells.join('').length;
        safeRows.push(cells);
        rowBudget -= rowLen;
      }
      out[targetSlot] = {
        kind: 'table',
        ...(pos ? { pos } : {}),
        origCharCount: Number(origCharCount || clean.replace(/\s+/g, '').length),
        origRows: safeRows,
        origText: clipped,
      };
    } else {
      out[targetSlot] = {
        ...(pos ? { pos } : {}),
        ...(style ? { style } : {}),
        origCharCount: Number(origCharCount || clean.replace(/\s+/g, '').length),
        origText: clipped,
      };
    }
    totalChars += clipped.length;
  };
  const bindings = lockDoc?.referenceSlotBindings && typeof lockDoc.referenceSlotBindings === 'object'
    ? lockDoc.referenceSlotBindings
    : null;
  if (bindings && Object.keys(bindings).length > 0) {
    for (const [slotKey, b] of Object.entries(bindings)) {
      const fullRec = b?.refSlot ? refBySlot.get(normalizeSlotName(b.refSlot)) : null;
      pushEntry(slotKey, fullRec?.origText || b?.origTextPreview || '', fullRec?.origCharCount ?? b?.origCharCount, fullRec);
    }
    // Always pass through extracted `.pptx` table origRows even when bindings didn't map table slots
    for (const r of refDoc?.slots || []) {
      if (r?.slot && r?.kind === 'table' && Array.isArray(r.origRows)) {
        const normKey = normalizeSlotName(r.slot);
        if (!out[normKey]) pushEntry(normKey, r.origText || '', r.origCharCount, r);
      }
    }
  } else if (refDoc && Array.isArray(refDoc.slots)) {
    for (const r of refDoc.slots) {
      if (r?.slot) pushEntry(normalizeSlotName(r.slot), r.origText || '', r.origCharCount, r);
    }
  }
  return {
    referenceSlots: Object.keys(out).length > 0 ? out : null,
    refTotalChars: refDoc?.refTotalChars ?? lockDoc?.refTotalChars ?? null,
    referenceSlotsPath: resolvedRefPath,
  };
}
const REPEATED_CRUTCH_TOKENS = Object.freeze([
  '丝滑', '拉满', '秒切', '破圈', '出圈', '一站式', '全方位', '沉浸式',
  'seamless', 'elevate', 'unlock', 'leverage',
]);
const TRAILING_PUNCT_RE = /[。！？；，、：…—.,!?;:）)】」』"'\s]+$/g;
const CJK_SINGLE_CHAR_RE = /^[\u4e00-\u9fff]$/;
const FLATTEN_IGNORE_KEYS = new Set(['src', 'imageSrc', 'iconName', 'role', 'placeholder', 'placeholderLabel', ...UNLOCKED_DATA_TYPOGRAPHY_KEYS]);

/**
 * Shared real-font wrap + Kinsoku single-char orphan probe for Stage 3B `validate-copy` (ADR-040).
 * Reads physical metrics exclusively from `layout.lock.json` `slotBudgets[]` (zero `layout.json` access, G03 compliant).
 */
function measureCopyFitAgainstBudget(rawText, budget, rawVal, fontRegistry) {
  const plain = stripSemanticMarkup(rawText).trim();
  if (!plain || !budget) return null;
  const contentW = Number(budget.contentW ?? budget.inscribedWidthPx);
  const contentH = Number(budget.contentH ?? budget.inscribedHeightPx);
  if (!(contentW > 8) || !(contentH > 8)) return null;

  const valObj = rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal) ? rawVal : null;
  const fontSizePt = Number(valObj?.fontSize ?? budget.fontSizePt ?? 14);
  const lineHeight = Number(valObj?.lineHeight ?? budget.lineHeight ?? 1.25);
  const bold = Boolean(valObj?.bold ?? (typeof valObj?.fontWeight === 'number' ? valObj.fontWeight >= 600 : budget.bold));
  const fontFamily = budget.fontFamily || 'Inter';
  const fontFamilyEA = budget.fontFamilyEA || 'PingFang SC';
  const dummyColor = resolveColorToRGBA('#111827');

  const paras = plain.split('\n').map((line) => ({
    align: valObj?.align || budget.align || 'left',
    lineHeight,
    runs: [{ text: line, fontSizePt, bold, fontFamily, fontFamilyEA, color: dummyColor }],
  }));
  const layout = layoutParagraphs(paras, { x: 0, y: 0, w: contentW, h: contentH }, valObj?.vAlign || budget.vAlign || 'top', fontRegistry);

  let orphanLine = null;
  const fontPx = fontSizePt * (96 / 72);
  if (fontSizePt >= 11 && contentW >= fontPx * 5 && Array.isArray(layout.lines) && layout.lines.length >= 2) {
    const byPara = new Map();
    for (const ln of layout.lines) {
      const pi = typeof ln.paraIndex === 'number' ? ln.paraIndex : 0;
      const arr = byPara.get(pi) || [];
      arr.push(ln);
      byPara.set(pi, arr);
    }
    for (const pLines of byPara.values()) {
      if (pLines.length < 2) continue;
      const lastTxt = (pLines[pLines.length - 1].runs || []).map((r) => r.text || '').join('').trim();
      const core = lastTxt.replace(TRAILING_PUNCT_RE, '');
      if (CJK_SINGLE_CHAR_RE.test(core)) {
        orphanLine = lastTxt;
        break;
      }
    }
  }
  const effOverflowPx = computeLibreOfficeEffectiveOverflowPx(layout);
  return {
    overflowPx: Math.round(effOverflowPx * 10) / 10,
    lineCount: layout.lines?.length || 0,
    maxLines: budget.maxLines ?? budget.maxLinesPerCell ?? null,
    orphanLine,
  };
}

function normalizeSlotName(key) {
  const s = String(key || '').trim();
  return s.startsWith('slot:') ? s.slice(5) : s;
}

function flattenSlotText(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string' || typeof val === 'number') return String(val);
  if (Array.isArray(val)) return val.map(flattenSlotText).filter(Boolean).join('\n');
  if (typeof val === 'object') {
    if (val.placeholder === true) return '';
    if (typeof val.text === 'string') return val.text;
    if (Array.isArray(val.paragraphs)) return val.paragraphs.map(flattenSlotText).filter(Boolean).join('\n');
    if (Array.isArray(val.runs)) return val.runs.map((r) => (typeof r === 'string' ? r : String(r?.text ?? ''))).join('');
    if (Array.isArray(val.items)) return val.items.map(flattenSlotText).filter(Boolean).join('\n');
    if (Array.isArray(val.rows)) {
      const hdr = Array.isArray(val.headers) ? [val.headers.join('\n')] : [];
      return [...hdr, ...val.rows.map((r) => (Array.isArray(r) ? r.join('\n') : flattenSlotText(r)))].join('\n');
    }
    if (val.table && typeof val.table === 'object') return flattenSlotText(val.table);
    if (typeof val.imageSrc === 'string' || typeof val.src === 'string') return '';
    return Object.entries(val)
      .filter(([k]) => !FLATTEN_IGNORE_KEYS.has(k))
      .map(([, v]) => flattenSlotText(v))
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

function stripSemanticMarkup(txt) {
  return String(txt || '')
    .replace(/\*\*([^\s*](?:[^*]*[^\s*])?)\*\*/g, '$1')
    .replace(/==([^\s=](?:[^=]*[^\s=])?)==/g, '$1')
    .replace(/(?<!\*)\*([^\s*](?:[^*]*[^\s*])?)\*(?!\*)/g, '$1');
}

/**
 * Chunk locked slides into clean 4-6 slide pure-text copywriting batches (`YuanMouPPT/copy_batches/batch_XX.json`).
 * Zero `layout.json` coordinates or style fields enter M4's context — only strategy brief + Stage 3A slot budgets.
 */
export function runPlanCopyBatches({
  planPath = 'YuanMouPPT/pages.json',
  workerPlanPath = null,
  outDir = null,
  batchSize = 3,
}) {
  const absPlanPath = path.resolve(planPath);
  const planDir = path.dirname(absPlanPath);
  const plan = JSON.parse(readFileSync(absPlanPath, 'utf8'));
  const pages = Array.isArray(plan.pages) ? plan.pages : [];
  const effectiveBatchSize = Math.max(2, Math.min(6, Number(batchSize) || 3));

  // Forward sibling deck.json palette + assets_summary.md path so M4 owns in-box typography & text-first asset lookup cleanly (ADR-038)
  let deckPalette = null;
  const siblingDeckPath = path.join(planDir, 'deck.json');
  if (existsSync(siblingDeckPath)) {
    try {
      const dk = JSON.parse(readFileSync(siblingDeckPath, 'utf8'));
      if (dk?.palette && typeof dk.palette === 'object') deckPalette = dk.palette;
    } catch { /* ignore */ }
  }
  let assetManifest = null;
  const siblingAssetsPath = path.join(planDir, 'asset_manifest.json');
  if (existsSync(siblingAssetsPath)) {
    try { assetManifest = JSON.parse(readFileSync(siblingAssetsPath, 'utf8')); } catch { /* ignore */ }
  }
  const assetsSummaryPath = resolveAssetsSummaryPath(planDir, assetManifest);
  const siblingBriefPath = path.join(planDir, 'brief.md');
  const briefPath = existsSync(siblingBriefPath) ? siblingBriefPath : null;
  let effectiveCreativeGuardrails = Array.isArray(plan.creativeGuardrails)
    ? plan.creativeGuardrails.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  if (effectiveCreativeGuardrails.length === 0 && briefPath) {
    try {
      effectiveCreativeGuardrails = parseBriefDualChannels(readFileSync(briefPath, 'utf8')).creativeGuardrails;
    } catch { /* ignore */ }
  }

  const resolvedWpPath = workerPlanPath
    ? path.resolve(workerPlanPath)
    : path.join(planDir, 'worker_plan.json');
  const wp = existsSync(resolvedWpPath) ? JSON.parse(readFileSync(resolvedWpPath, 'utf8')) : null;
  const wpPageById = new Map();
  for (const w of wp?.waves || []) {
    for (const unit of w.workers || []) {
      for (const pt of unit.pages || []) {
        wpPageById.set(String(pt.pageId), pt);
      }
    }
  }

  const targetOutDir = outDir ? path.resolve(outDir) : path.join(planDir, 'copy_batches');
  mkdirSync(targetOutDir, { recursive: true });

  const enrichedPages = pages.map((p, idx) => {
    const pageId = p.pageId || `p${String(p.slideIndex ?? idx + 1).padStart(2, '0')}`;
    const wpTask = wpPageById.get(pageId) || null;
    const contentBriefPath = wpTask?.contentBriefPath
      ? path.resolve(path.dirname(planDir), wpTask.contentBriefPath)
      : path.join(planDir, 'slides', pageId, 'content_brief.json');
    const lockPath = wpTask?.lockPath
      ? path.resolve(path.dirname(planDir), wpTask.lockPath)
      : path.join(planDir, 'slides', pageId, 'layout.lock.json');
    const dataPath = wpTask?.dataPath || `${path.basename(planDir) === 'work' ? 'work' : 'YuanMouPPT'}/slides/${pageId}/data.json`;

    const contentBrief = existsSync(contentBriefPath) ? JSON.parse(readFileSync(contentBriefPath, 'utf8')) : null;
    const lockDoc = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, 'utf8')) : null;

    // ADR-023 ("看模填词"): pass template reference PNG path (ZERO layout.json code/coordinates)
    const fallbackRefPng = path.join(planDir, 'refs', `${pageId}.png`);
    const refPngPath = lockDoc?.refPngPath
      || contentBrief?.refPngPath
      || wpTask?.refPngPath
      || p.refPngPath
      || (existsSync(fallbackRefPng) ? fallbackRefPng : null);

    // Merge Stage 3A per-slot editorial guides (`expectsLeadColon`, `visualRole`, `rhythm`, `charHint`) onto `slotBudgets`
    const rawGuides = lockDoc?.slotGuides && typeof lockDoc.slotGuides === 'object' ? lockDoc.slotGuides : {};
    const mergedSlotBudgets = (lockDoc?.slotBudgets || []).map((b) => {
      const norm = normalizeSlotName(b.slot);
      const guide = rawGuides[norm] || rawGuides[b.slot] || null;
      return guide ? { ...b, ...guide } : b;
    });

    const hasReplaceableBgSlot = Boolean(
      lockDoc && (lockDoc.allowedSlots || []).some((s) => normalizeSlotName(s) === 'bg_img'),
    );
    const hasLockedZeroImages = Boolean(
      lockDoc && Array.isArray(lockDoc.imageSlots) && lockDoc.imageSlots.length === 0 && !hasReplaceableBgSlot,
    );
    const slideDirForRef = path.dirname(lockPath);
    const pageBorrowMode = p.borrowedFrom?.borrowMode || contentBrief?.borrowMode || null;
    const isDirectReuse = pageBorrowMode === 'direct_reuse';
    const { referenceSlots, refTotalChars, referenceSlotsPath } = buildBoundedReferenceSlotsForBatch(lockDoc, slideDirForRef, { isDirectReuse });
    return {
      pageId,
      slideIndex: p.slideIndex ?? idx + 1,
      section: p.section || contentBrief?.section || null,
      ...(p.subsection || contentBrief?.subsection ? { subsection: p.subsection || contentBrief?.subsection } : {}),
      ...(p.sectionLevel ? { sectionLevel: p.sectionLevel } : {}),
      pageType: p.pageType || contentBrief?.pageType || 'content',
      pageRole: p.pageRole || contentBrief?.pageRole || null,
      title: p.title || contentBrief?.title || '',
      coreMessage: p.coreMessage || p.keyMessage || contentBrief?.coreMessage || null,
      hardEntities: contentBrief?.hardEntities || p.hardEntities || [],
      bulletPoints: contentBrief?.bulletPoints || p.bulletPoints || [],
      onSlideNodes: contentBrief?.onSlideNodes ?? p.onSlideNodes ?? null,
      narrativeScript: contentBrief?.narrativeScript || p.speakerNotes || null,
      authorizedGaps: contentBrief?.authorizedGaps || p.authorizedGaps || [],
      ...(pageBorrowMode ? { borrowMode: pageBorrowMode } : {}),
      ...(isDirectReuse && referenceSlotsPath ? { referenceSlotsPath } : {}),
      ...(hasReplaceableBgSlot ? { replaceableBackdropSlot: 'bg_img' } : {}),
      ...(hasLockedZeroImages ? {} : { usableAssets: (contentBrief?.assets || []).filter((a) => a && a.usable !== false) }),
      ...(refPngPath ? { refPngPath } : {}),
      ...(referenceSlots ? { referenceSlots, ...(typeof refTotalChars === 'number' ? { refTotalChars } : {}) } : {}),
      dataPath,
      lockStatus: lockDoc ? 'locked' : 'unlocked',
      ...(lockDoc ? {
        allowedSlots: lockDoc.allowedSlots || [],
        requiredSlots: lockDoc.requiredSlots || [],
        optionalSlots: lockDoc.optionalSlots || [],
        repeatSlots: lockDoc.repeatSlots || [],
        tableSlots: lockDoc.tableSlots || [],
        imageSlots: lockDoc.imageSlots || [],
        inlineStyles: lockDoc.inlineStyles || {},
        ...(Array.isArray(lockDoc.supportedInlineRoles) ? { supportedInlineRoles: lockDoc.supportedInlineRoles } : {}),
        ...(Object.keys(rawGuides).length > 0 ? { slotGuides: rawGuides } : {}),
        slotBudgets: mergedSlotBudgets,
      } : {}),
    };
  });

  // Compact full-deck headline outline + chapter spine so isolated 3-slide batches maintain register, backbone chapter intent & narrative arc (ADR-046 / ADR-063 / ADR-065 / ADR-078)
  const deckOutline = enrichedPages.map(
    (ep) => `${ep.pageId} (${ep.pageType}${ep.section ? ` · ${ep.section}` : ''}${ep.subsection ? ` / ${ep.subsection}` : ''}): ${ep.title || '-'}`,
  );
  const rawArc = plan.structurePlan?.narrativeArc;
  const narrativeArc = Array.isArray(rawArc)
    ? rawArc.map((x) => String(x || '').trim()).filter(Boolean)
    : (typeof rawArc === 'string' && rawArc.trim() ? [rawArc.trim()] : null);
  const chapterSpine = Array.isArray(plan.structurePlan?.chapters) && plan.structurePlan.chapters.length > 0
    ? plan.structurePlan.chapters
        .slice(0, 12)
        .map((c) => {
          const sec = String(c?.section || c?.title || '').trim();
          const subs = Array.isArray(c?.subsections) && c.subsections.length > 0
            ? `[${c.subsections.join(' / ')}] `
            : '';
          const adapt = String(c?.adaptation || c?.notes || '').trim().slice(0, 60);
          return sec ? (adapt ? `${sec} ${subs}：${adapt}` : `${sec} ${subs}`.trim()) : '';
        })
        .filter(Boolean)
    : null;
  const batches = [];
  for (let i = 0; i < enrichedPages.length; i += effectiveBatchSize) {
    const slice = enrichedPages.slice(i, i + effectiveBatchSize);
    const batchIdx = Math.floor(i / effectiveBatchSize) + 1;
    const batchFile = path.join(targetOutDir, `batch_${String(batchIdx).padStart(2, '0')}.json`);
    const prevSlide = i > 0 ? { pageId: enrichedPages[i - 1].pageId, title: enrichedPages[i - 1].title } : null;
    const nextSlide = i + effectiveBatchSize < enrichedPages.length
      ? { pageId: enrichedPages[i + effectiveBatchSize].pageId, title: enrichedPages[i + effectiveBatchSize].title }
      : null;
    const payload = {
      schemaVersion: '2.3',
      role: 'm4-copy-director',
      batchIndex: batchIdx,
      deckScenario: plan.deckScenario || null,
      copyPolicy: plan.copyPolicy || 'distill',
      ...(plan.audience ? { audience: plan.audience } : {}),
      ...(plan.register ? { register: plan.register } : {}),
      ...(briefPath ? { briefPath } : {}),
      ...(effectiveCreativeGuardrails.length > 0 ? { creativeGuardrails: effectiveCreativeGuardrails } : {}),
      slotAdaptationRule: '1:1 Per-Slot Role Inheritance — inspect refPngPath + each slot in referenceSlots ({ pos, style, origText }) and rewrite box-by-box into Brief facts while preserving every box original content role & methodology anchors (use onSlideNodes/hardEntities strictly as factual ammunition, never to override box roles).',
      ...(deckPalette ? { palette: deckPalette } : {}),
      ...(assetsSummaryPath ? { assetsSummaryPath } : {}),
      ...(narrativeArc && narrativeArc.length > 0 ? { narrativeArc } : {}),
      ...(chapterSpine && chapterSpine.length > 0 ? { chapterSpine } : {}),
      deckOutline,
      metricsLedger: plan.metricsLedger || {},
      prevSlideHook: prevSlide,
      nextSlideHook: nextSlide,
      slides: slice,
    };
    writeFileSync(batchFile, JSON.stringify(payload, null, 2), 'utf8');
    batches.push({
      batchIndex: batchIdx,
      batchPath: batchFile,
      pageIds: slice.map((s) => s.pageId),
      slideCount: slice.length,
    });
  }

  const manifestPath = path.join(targetOutDir, 'manifest.json');
  const manifest = {
    schemaVersion: '2.3',
    role: 'm4-copy-director',
    totalPages: enrichedPages.length,
    batchSize: effectiveBatchSize,
    batchCount: batches.length,
    batches,
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return { ok: true, manifestPath, ...manifest };
}

/**
 * Validate all Stage 3B `data.json` files against `validateSlideData` (zero style overrides),
 * Stage 3A `layout.lock.json` slot schemas & character budgets, `metricsLedger` consistency,
 * and AI-slop clichés; simultaneously compiles human-readable `YuanMouPPT/copy_deck.md`.
 */
const ENGLISH_4A_HEADER_RE = /\b(BRIEF\s+RECAP|CONSUMER\s+INSIGHT|TA\s+INSIGHT|PHASE\s*[1-9]|PART\s*0?[1-9]|CONTENTS|TIMELINE|SLOGAN|ROADMAP|BENCHMARK)\b/i;

function checkUnjustifiedTypographyOverride(pageId, slotKey, rawVal, lockDoc, errors) {
  if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) return;
  if (!isSourceExtractedProvenance(lockDoc)) return;
  const reason = String(rawVal.overrideReason || '').trim().toLowerCase();
  if (reason === 'overflow' || reason === 'contrast') return;

  const hasColorOrWeightOverride = rawVal.color !== undefined || rawVal.bold !== undefined || rawVal.fontWeight !== undefined;
  let bigFontShrink = false;
  if (typeof rawVal.fontSize === 'number' && Number.isFinite(rawVal.fontSize)) {
    const budget = (lockDoc.slotBudgets || []).find((b) => normalizeSlotName(b.slot) === normalizeSlotName(slotKey));
    const baseFs = Number(budget?.fontSizePt || 0);
    if (baseFs >= 10 && rawVal.fontSize < baseFs * 0.8) {
      bigFontShrink = true;
    }
  }
  if (hasColorOrWeightOverride || bigFontShrink) {
    errors.push(
      `${pageId} slot "${slotKey}": M4_UNJUSTIFIED_TYPOGRAPHY_OVERRIDE — extracted 1:1 slide prohibits overriding color/bold/fontWeight or shrinking fontSize >20% without overrideReason: "overflow" | "contrast"`,
    );
  }
}

export function runValidateCopy({
  planPath = 'YuanMouPPT/pages.json',
  slidesDir = null,
  outMdPath = null,
  strictBudgets = false,
}) {
  const absPlanPath = path.resolve(planPath);
  const planDir = path.dirname(absPlanPath);
  const plan = JSON.parse(readFileSync(absPlanPath, 'utf8'));
  const pages = Array.isArray(plan.pages) ? plan.pages : [];
  const effectiveSlidesDir = slidesDir ? path.resolve(slidesDir) : path.join(planDir, 'slides');

  // ADR-036 / ADR-042 (B2): Resolve shared `lockPath` from sibling `worker_plan.json` (real schema: `waves[].workers[].pages[]`)
  const lockPathByPageId = new Map();
  const siblingWpPath = path.join(planDir, 'worker_plan.json');
  if (existsSync(siblingWpPath)) {
    try {
      const wp = JSON.parse(readFileSync(siblingWpPath, 'utf8'));
      const waveTasks = Array.isArray(wp.waves)
        ? wp.waves.flatMap((wv) => (Array.isArray(wv?.workers) ? wv.workers.flatMap((w) => w?.pages || w?.tasks || []) : []))
        : [];
      const tasks = waveTasks.length > 0
        ? waveTasks
        : (Array.isArray(wp.pageTasks)
          ? wp.pageTasks
          : (Array.isArray(wp.workers) ? wp.workers.flatMap((w) => w.pages || w.tasks || []) : []));
      for (const t of tasks) {
        if (t?.pageId && t?.lockPath) {
          const resolved = path.isAbsolute(t.lockPath)
            ? t.lockPath
            : (existsSync(path.resolve(t.lockPath)) ? path.resolve(t.lockPath) : path.resolve(path.dirname(planDir), t.lockPath));
          lockPathByPageId.set(String(t.pageId), resolved);
        }
      }
    } catch { /* ignore */ }
  }

  // Load sibling `deck.json` forbiddenTerms, full contract & footer guard (if present)
  let deckForbiddenTerms = [];
  let unrequestedFooterText = '';
  let parsedDeckContract = null;
  const siblingDeckPath = path.join(planDir, 'deck.json');
  if (existsSync(siblingDeckPath)) {
    try {
      const dk = JSON.parse(readFileSync(siblingDeckPath, 'utf8'));
      parsedDeckContract = dk;
      if (Array.isArray(dk?.forbiddenTerms)) {
        deckForbiddenTerms = dk.forbiddenTerms.map((t) => String(t || '').trim()).filter(Boolean);
      }
      // ADR-071 (P1-5) / ADR-074: Block unrequested non-empty footer text on full decks (no globalThis leak)
      const fText = String(dk?.chrome?.footer?.text || '').trim();
      if (fText && pages.length >= 6 && dk?.chrome?.footer?.clientRequested !== true) {
        unrequestedFooterText = fText;
      }
    } catch { unrequestedFooterText = ''; }
  }
  const fontRegistry = loadSystemFontRegistry(parsedDeckContract || undefined);

  // Load sibling `asset_manifest.json` (if present) for image-path validity, dirty-asset blocking & over-reuse check
  const assetByAbsPath = new Map();
  let totalUsableAssets = 0;
  let hasAssetManifest = false;
  const siblingManifestPath = path.join(planDir, 'asset_manifest.json');
  if (existsSync(siblingManifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(siblingManifestPath, 'utf8'));
      hasAssetManifest = Array.isArray(manifest.assets);
      for (const a of manifest.assets || []) {
        if (!a?.path) continue;
        const absA = path.resolve(a.path);
        assetByAbsPath.set(absA, a);
        for (const dup of a.duplicateSources || []) {
          if (dup) assetByAbsPath.set(path.resolve(dup), a);
        }
        if (a.usable !== false) totalUsableAssets++;
      }
    } catch { /* ignore */ }
  }
  const isTemplateInternalAsset = (absPath) => {
    const norm = String(absPath || '').replace(/\\/g, '/');
    return /\/(?:extracted_media|shared_assets|pdf-vector\/assets)\//i.test(norm);
  };
  const imageUsageCounts = new Map();

  // ADR-062 (P1-2): Build brief.md + pages.json corpus to whitelist legitimate client terms & figures from reference-leak checks
  let briefRawText = '';
  const siblingBriefPath = path.join(planDir, 'brief.md');
  if (existsSync(siblingBriefPath)) {
    try { briefRawText = readFileSync(siblingBriefPath, 'utf8'); } catch { /* ignore */ }
  }
  const briefPlanRaw = `${briefRawText}\n${JSON.stringify(plan)}`;
  const briefPlanNorm = normalizeForLeakMatch(briefPlanRaw);
  const briefPlanNumSet = new Set(extractUnitNumbers(briefPlanRaw).map((x) => x.norm));

  const errors = [];
  const warnings = [];
  if (unrequestedFooterText) {
    errors.push(`UNREQUESTED_FOOTER_TEXT: deck.json sets chrome.footer.text ("${unrequestedFooterText.slice(0, 40)}") without clientRequested: true — leave footer empty "" (page number only) by default.`);
  }
  const auditSlides = [];
  const isPreservePolicy = String(plan.copyPolicy || 'distill').toLowerCase() === 'preserve';
  const crutchPageSets = new Map();
  const mdLines = [
    '# 全案上屏终稿文案审阅版 (`copy_deck.md`)',
    '',
    `- 适用场景：${plan.deckScenario || '通用商业提案'}｜总页数：${pages.length} 页`,
  ];
  if (plan.metricsLedger && Object.keys(plan.metricsLedger).length > 0) {
    mdLines.push('', '## 核心数字口径账本 (`metricsLedger`)');
    for (const [k, v] of Object.entries(plan.metricsLedger)) {
      mdLines.push(`- **${k}**：${v}`);
    }
  }

  let validatedSlides = 0;
  let hasAnyDirectReusePage = false;
  const currentYear = new Date().getFullYear();

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const pageId = p.pageId || `p${String(p.slideIndex ?? i + 1).padStart(2, '0')}`;
    const isDirectReusePage = String(p.borrowedFrom?.borrowMode || '').trim() === 'direct_reuse';
    if (isDirectReusePage) hasAnyDirectReusePage = true;
    const slideDir = path.join(effectiveSlidesDir, pageId);
    const dataPath = path.join(slideDir, 'data.json');
    const localLockPath = path.join(slideDir, 'layout.lock.json');
    const lockPath = existsSync(localLockPath) ? localLockPath : (lockPathByPageId.get(pageId) || localLockPath);

    mdLines.push('', `---`, '', `## P${p.slideIndex ?? i + 1} · ${pageId}${p.section ? `（${p.section}）` : ''}`);

    if (!existsSync(dataPath)) {
      warnings.push(`${pageId}: data.json not yet authored (${dataPath})`);
      mdLines.push(`> 尚未落盘 \`data.json\`（原策略标题：${p.title || '-'}）`);
      continue;
    }

    validatedSlides++;
    const data = JSON.parse(readFileSync(dataPath, 'utf8'));
    const dCheck = validateSlideData(data);
    if (!dCheck.ok) {
      for (const e of dCheck.errors) errors.push(`${pageId}: ${e}`);
    }
    const slotsObj = {
      ...(data.slotBindings && typeof data.slotBindings === 'object' ? data.slotBindings : {}),
      ...(data.slots && typeof data.slots === 'object' ? data.slots : {}),
    };
    const normSlotMap = new Map();
    for (const [k, v] of Object.entries(slotsObj)) {
      normSlotMap.set(normalizeSlotName(k), v);
    }

    let parsedLockDoc = null;
    if (existsSync(lockPath)) {
      try {
        const lockDoc = JSON.parse(readFileSync(lockPath, 'utf8'));
        // ADR-074: Prefer provenance persisted in `layout.lock.json`; fall back to sibling `layout.json` only for legacy lock files lacking both fields
        let lockIsExtracted = isSourceExtractedProvenance(lockDoc);
        const lockHasProvenanceFields = lockDoc?.isSourceExtracted !== undefined || lockDoc?._provenance !== undefined;
        if (!lockHasProvenanceFields) {
          const siblingLayoutPath = path.join(slideDir, 'layout.json');
          if (existsSync(siblingLayoutPath)) {
            try {
              const layObj = JSON.parse(readFileSync(siblingLayoutPath, 'utf8'));
              lockIsExtracted = isSourceExtractedProvenance(layObj);
            } catch { /* ignore */ }
          }
        }
        parsedLockDoc = lockIsExtracted ? { ...lockDoc, isSourceExtracted: true } : lockDoc;
        const allowedNorm = new Set((lockDoc.allowedSlots || []).map(normalizeSlotName));
        const requiredNorm = (lockDoc.requiredSlots || []).map(normalizeSlotName);
        if (allowedNorm.size > 0) {
          for (const sk of normSlotMap.keys()) {
            if (!allowedNorm.has(sk)) {
              warnings.push(`${pageId}: slot "${sk}" is not declared in locked layout.lock.json`);
            }
          }
        }
        for (const req of requiredNorm) {
          const val = normSlotMap.get(req);
          if (val === undefined || val === null || val === '') {
            errors.push(`${pageId}: MISSING_REQUIRED_SLOT "${req}" (declared required in layout.lock.json)`);
          }
        }
        const multiTextSlotCount = (lockDoc.slotBudgets || []).filter((b) => b.kind !== 'table' && b.kind !== 'image').length;
        const checkBudgetFit = (slotLabel, rawSlotVal, budgetObj, isTableCell = false) => {
          const plain = stripSemanticMarkup(flattenSlotText(rawSlotVal)).trim();
          if (!plain) return;
          const densityMinOrig = multiTextSlotCount >= 2 ? 16 : 20;
          const densityLimit = multiTextSlotCount >= 2
            ? Math.max(Math.round(budgetObj.origCharCount * 2.0), 96)
            : Math.max(Math.round(budgetObj.origCharCount * 1.8), 180);
          if (
            !isPreservePolicy &&
            !isTableCell &&
            typeof budgetObj?.origCharCount === 'number' &&
            budgetObj.origCharCount >= densityMinOrig &&
            plain.length > densityLimit
          ) {
            warnings.push(
              `${pageId} slot "${slotLabel}": DENSITY_OVER_TEMPLATE — ${plain.length} chars vs template baseline ~${budgetObj.origCharCount} chars (>${multiTextSlotCount >= 2 ? '2.0x' : '1.8x'}); tighten phrasing to preserve visual breathing room`,
            );
          }
          const wrapRes = measureCopyFitAgainstBudget(plain, budgetObj, rawSlotVal, fontRegistry);
          if (wrapRes) {
            if (wrapRes.overflowPx > 2) {
              const msg = `${pageId} slot "${slotLabel}": COPY_LAYOUT_OVERFLOW — wrapped text overflows locked box by ${wrapRes.overflowPx}px (${wrapRes.lineCount} lines${wrapRes.maxLines ? ` / max ${wrapRes.maxLines}` : ''}); trim copy or tighten lineHeight/fontSize`;
              errors.push(msg);
            }
            if (wrapRes.orphanLine) {
              warnings.push(`${pageId} slot "${slotLabel}": BODY_SINGLE_CHAR_ORPHAN — wrapped paragraph ends with isolated CJK char "${wrapRes.orphanLine}"; trim 1–2 chars to keep clean line rhythm`);
            }
            return;
          }
          if (typeof budgetObj?.maxCjkChars === 'number' && plain.length > Math.ceil(budgetObj.maxCjkChars * 1.35) && plain.length >= 16) {
            const msg = `${pageId}: slot "${slotLabel}" length ${plain.length} chars exceeds locked budget ~${budgetObj.maxCjkChars} chars (tighten copy to keep clean visual fit)`;
            if (strictBudgets) errors.push(msg);
            else warnings.push(msg);
          }
        };

        for (const b of lockDoc.slotBudgets || []) {
          const bn = normalizeSlotName(b.slot);
          if (!bn) continue;
          if (b.kind === 'table' && Array.isArray(b.colBudgets) && normSlotMap.has(bn)) {
            const tblVal = normSlotMap.get(bn);
            const rawTbl = tblVal?.table && typeof tblVal.table === 'object' ? tblVal.table : tblVal;
            const tRows = Array.isArray(rawTbl?.rows) ? rawTbl.rows : (Array.isArray(rawTbl) ? rawTbl : []);
            tRows.forEach((rowVal, rIdx) => {
              const cells = Array.isArray(rowVal) ? rowVal : (Array.isArray(rowVal?.cells) ? rowVal.cells : []);
              cells.forEach((cellVal, cIdx) => {
                const colB = b.colBudgets[cIdx];
                if (colB) checkBudgetFit(`${bn}[row ${rIdx + 1}, col ${cIdx + 1}]`, cellVal, colB, true);
              });
            });
            continue;
          }
          if (bn.includes('.')) {
            const dotIdx = bn.indexOf('.');
            const repKey = bn.slice(0, dotIdx);
            const subKey = bn.slice(dotIdx + 1);
            if (!normSlotMap.has(repKey)) continue;
            const repVal = normSlotMap.get(repKey);
            const items = Array.isArray(repVal) ? repVal : (Array.isArray(repVal?.items) ? repVal.items : []);
            items.forEach((it, idx) => {
              if (it && typeof it === 'object' && it[subKey] !== undefined && it[subKey] !== null) {
                checkBudgetFit(`${repKey}[${idx}].${subKey}`, it[subKey], b);
              }
            });
            continue;
          }
          if (!normSlotMap.has(bn)) continue;
          checkBudgetFit(bn, normSlotMap.get(bn), b);
        }
        // ADR-023 / ADR-042 (B5): Guard unsupported `==hl==` highlights & lead-colon alignment; keep `**em**`/`*it*` warning-only per ADR-038 Option 1
        const supportedRoles = Array.isArray(lockDoc.supportedInlineRoles)
          ? new Set(lockDoc.supportedInlineRoles)
          : null;
        const slotGuides = lockDoc.slotGuides && typeof lockDoc.slotGuides === 'object' ? lockDoc.slotGuides : {};
        let pageUnsupportedHlHits = 0;
        for (const [sk, sv] of normSlotMap.entries()) {
          const rawTxt = flattenSlotText(sv);
          if (RAW_MARKDOWN_SYNTAX_RE.test(rawTxt)) {
            errors.push(`${pageId} slot "${sk}": RAW_MARKDOWN_SYNTAX_LEAK — slide copy contains raw Markdown heading/fence syntax ("#" or "\`\`\`"); strip Markdown markers`);
          }
          const strippedPairedHl = rawTxt.replace(/==([^\s=](?:[^=]*[^\s=])?)==/g, '');
          if (strippedPairedHl.includes('==')) {
            errors.push(`${pageId} slot "${sk}": RAW_MARKDOWN_SYNTAX_LEAK — slide copy contains unmatched/raw "==" marker; strip raw "=="`);
          }
          const guide = slotGuides[sk] || null;
          const slotSupported = Array.isArray(guide?.supportedInlineRoles)
            ? new Set([...(supportedRoles || []), ...guide.supportedInlineRoles])
            : supportedRoles;
          if (slotSupported) {
            const hlMatches = rawTxt.match(/==([^\s=](?:[^=]*[^\s=])?)==/g) || [];
            const emMatches = rawTxt.match(/\*\*([^\s*](?:[^*]*[^\s*])?)\*\*/g) || [];
            const itMatches = rawTxt.match(/(?<!\*)\*([^\s*](?:[^*]*[^\s*])?)\*(?!\*)/g) || [];
            if (hlMatches.length > 0 && !slotSupported.has('hl')) {
              pageUnsupportedHlHits += hlMatches.length;
              const msg = `${pageId} slot "${sk}": UNSUPPORTED_INLINE_MARKUP — template does not define ==hl== highlight style; remove ==...== to preserve template restraint`;
              if (strictBudgets) errors.push(msg);
              else warnings.push(msg);
            }
            if (slotSupported.size === 0 && (emMatches.length > 0 || itMatches.length > 0)) {
              warnings.push(`${pageId} slot "${sk}": UNSUPPORTED_INLINE_MARKUP — pure minimalist template defines no inline emphasis (supportedInlineRoles=[]); keep **/* restraint aligned with ref PNG`);
            }
          }
          if (guide?.expectsLeadColon === true) {
            const lines = rawTxt.split('\n').map((l) => l.trim()).filter(Boolean);
            const hasColon = lines.some((l) => /^[^：:\n]{1,24}(?:：|:\s)/.test(l));
            if (lines.length > 0 && !hasColon) {
              warnings.push(
                `${pageId} slot "${sk}": LEAD_COLON_MISMATCH — template defines 2-run lead-in style ("领词：正文"); use a concise lead phrase + colon to inherit full visual hierarchy`,
              );
            }
          }
        }
        if (supportedRoles && !supportedRoles.has('hl') && pageUnsupportedHlHits > 0) {
          errors.push(
            `${pageId}: UNSUPPORTED_INLINE_MARKUP — ${pageUnsupportedHlHits} unsupported ==hl== highlight marker(s) on template without highlight styling; strip ==...==`,
          );
        }

        // ADR-080: Unified `H01_SPATIAL_FIT` & `H02_EXPLICIT_CONTRAST` Ruler!
        // Directly invoke `@yuanmou/pptx-core`'s exact scene-graph layout & collision/contrast check (zero cross-role imports,
        // zero image disk I/O) whenever the locked `layout.json` is present so `validate-copy` and `build-slide` NEVER disagree!
        const candidateLayoutPath = (lockDoc.layoutPath && existsSync(lockDoc.layoutPath))
          ? lockDoc.layoutPath
          : path.join(path.dirname(lockPath), 'layout.json');
        if (candidateLayoutPath && existsSync(candidateLayoutPath)) {
          try {
            const rawLayoutForProbe = JSON.parse(readFileSync(candidateLayoutPath, 'utf8'));
            const effContract = {
              ...(parsedDeckContract || {}),
              schemaVersion: '2.3',
              canvas: parsedDeckContract?.canvas || { widthPx: 1280, heightPx: 720 },
              palette: parsedDeckContract?.palette || { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#2563EB' },
              fonts: parsedDeckContract?.fonts || { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
              safeArea: parsedDeckContract?.safeArea || { top: 40, right: 48, bottom: 36, left: 48 },
            };
            const mergedGaps = [
              ...(Array.isArray(plan.authorizedGaps) ? plan.authorizedGaps : []),
              ...(Array.isArray(effContract.authorizedGaps) ? effContract.authorizedGaps : []),
              ...(Array.isArray(data.authorizedGaps) ? data.authorizedGaps : []),
            ];
            const boundProbe = bindDataToLayout(rawLayoutForProbe, { ...data, authorizedGaps: mergedGaps });
            const stubImageDims = (nodes) => {
              for (const nd of nodes || []) {
                if (!nd || typeof nd !== 'object') continue;
                if (nd.type === 'image') {
                  if (!Number.isFinite(nd.naturalWidth)) nd.naturalWidth = Math.max(64, Math.round(Number(nd.rect?.w) || 800));
                  if (!Number.isFinite(nd.naturalHeight)) nd.naturalHeight = Math.max(64, Math.round(Number(nd.rect?.h) || 600));
                }
                if (Array.isArray(nd.children)) stubImageDims(nd.children);
                if (nd.itemTemplate) stubImageDims([nd.itemTemplate]);
              }
            };
            stubImageDims(boundProbe.nodes);
            const resolvedProbe = resolveDeckToSceneGraph({
              contract: effContract,
              slides: [{
                ...boundProbe,
                pageId,
                slideIndex: p.slideIndex ?? i + 1,
                autoFix: true,
                authorizedGaps: mergedGaps,
              }],
              fontRegistry,
            });
            const probeHealth = runV21HealthChecksSync({
              resolvedDeck: resolvedProbe,
              dirtySlideIndices: [p.slideIndex ?? i + 1],
              authorizedGaps: mergedGaps,
            });
            const alreadyHasOverflowErr = errors.some((e) => e.startsWith(`${pageId} `) && e.includes('COPY_LAYOUT_OVERFLOW'));
            for (const chk of probeHealth.checks || []) {
              if (chk.status !== 'fail') continue;
              if (chk.check === 'H01_SPATIAL_FIT') {
                for (const iss of chk.issues || []) {
                  if (alreadyHasOverflowErr && /text overflows box by/.test(iss) && !/table/.test(iss)) continue;
                  errors.push(`${pageId}: H01_SPATIAL_FIT — ${iss}`);
                }
              } else if (chk.check === 'H02_EXPLICIT_CONTRAST') {
                for (const iss of chk.issues || []) {
                  errors.push(`${pageId}: H02_EXPLICIT_CONTRAST — ${iss}`);
                }
              }
            }
          } catch {
            // Non-fatal if synthetic test lock file omits a full layout.json
          }
        }

        // ADR-036 + ADR-060: Unified image slot contract matching autofix.mjs & resolve.mjs:
        //   - `null`/`undefined` is valid ONLY on `optional: true` slots (prunes the optional node); required slots fail-fast with MISSING_REQUIRED_SLOT.
        //   - `{ placeholder: true }` is the explicit authorized syntax to render a native replaceable placeholder frame.
        const checkImageBinding = (slotLabel, rawVal, { optional = false, inRepeat = false, required = false } = {}) => {
          const isExplicitPlaceholder = Boolean(rawVal && typeof rawVal === 'object' && rawVal.placeholder === true);
          if (rawVal === undefined || rawVal === null || rawVal === '') {
            if (optional) return;
            if (inRepeat) {
              errors.push(`${pageId} slot "${slotLabel}": MISSING_REQUIRED_SLOT — required repeat image slot is missing or null (pass an image path, or { "placeholder": true } when no real asset exists)`);
              return;
            }
            if (required) {
              // Already reported as MISSING_REQUIRED_SLOT in the requiredNorm check above
              return;
            }
            if (totalUsableAssets > 0 && Number(p.imageSlotsNeeded || 0) > 0) {
              warnings.push(`${pageId} slot "${slotLabel}": empty image slot will render as native replaceable placeholder`);
            }
            return;
          }
          if (isExplicitPlaceholder) {
            if (totalUsableAssets > 0 && Number(p.imageSlotsNeeded || 0) > 0) {
              warnings.push(`${pageId} slot "${slotLabel}": explicit { placeholder: true } will render as native replaceable placeholder`);
            }
            return;
          }
          const imgSrc = typeof rawVal === 'string'
            ? rawVal.trim()
            : (rawVal && typeof rawVal === 'object' ? String(rawVal.src || rawVal.imageSrc || '').trim() : '');
          if (!imgSrc) {
            if (optional) return;
            if (totalUsableAssets > 0 && Number(p.imageSlotsNeeded || 0) > 0) {
              warnings.push(`${pageId} slot "${slotLabel}": empty image slot will render as native replaceable placeholder`);
            }
            return;
          }
          const absImg = path.isAbsolute(imgSrc)
            ? imgSrc
            : (existsSync(path.resolve(planDir, imgSrc)) ? path.resolve(planDir, imgSrc) : path.resolve(imgSrc));
          if (!existsSync(absImg)) {
            errors.push(`${pageId} slot "${slotLabel}": IMAGE_ASSET_NOT_FOUND — "${imgSrc}" does not exist on disk`);
            return;
          }
          const assetRec = assetByAbsPath.get(absImg);
          // ADR-062 (P0-3): Close the unmanifested local image backdoor — when asset_manifest.json exists,
          // every non-template business image must be registered via collect-assets (--merge) and screened.
          if (hasAssetManifest && !assetRec && !isTemplateInternalAsset(absImg)) {
            errors.push(`${pageId} slot "${slotLabel}": UNMANIFESTED_ASSET_FORBIDDEN — "${imgSrc}" is not registered in asset_manifest.json; run collect-assets --merge to register and screen new images before binding`);
            return;
          }
          if (assetRec && assetRec.usable === false) {
            errors.push(`${pageId} slot "${slotLabel}": UNUSABLE_ASSET_REFERENCED — "${assetRec.filename || imgSrc}" is marked usable=false in asset_manifest.json`);
            return;
          }
          if (assetRec && pages.length >= 6 && !assetRec.sceneNote && assetRec.assetRole !== 'page_backdrop') {
            warnings.push(`${pageId} slot "${slotLabel}": UNSCREENED_ASSET_NO_SCENENOTE — "${assetRec.filename || imgSrc}" has no visual sceneNote in asset_manifest.json; verify via contact sheet to prevent competitor/off-brand image leakage`);
          }
          const isHeroSlide = ['cover', 'section', 'ending'].includes(String(p.pageType || '').trim().toLowerCase());
          if (isHeroSlide && assetRec && assetRec.assetRole === 'reference_demo') {
            errors.push(`${pageId} slot "${slotLabel}": DEMO_ASSET_ON_HERO_PAGE — "${assetRec.filename || imgSrc}" is tagged assetRole=reference_demo and forbidden on cover/section/ending slides`);
            return;
          }
          if (!isHeroSlide && assetRec && assetRec.assetRole === 'page_backdrop') {
            warnings.push(`${pageId} slot "${slotLabel}": PAGE_BACKDROP_ON_CONTENT_SLOT — "${assetRec.filename || imgSrc}" is a repeating PDF page backdrop; prefer real product/scene photos in content slots`);
          }
          const prevPages = imageUsageCounts.get(absImg) || [];
          if (!prevPages.includes(pageId)) prevPages.push(pageId);
          imageUsageCounts.set(absImg, prevPages);
        };

        for (const imgSpec of lockDoc.imageSlots || []) {
          const normImgSlot = normalizeSlotName(imgSpec.slot);
          if (!normImgSlot) continue;
          const isOpt = Boolean(imgSpec.optional);
          if (imgSpec.inRepeat && normImgSlot.includes('.')) {
            const [repKey, subKey] = normImgSlot.split('.');
            const repVal = normSlotMap.get(repKey);
            const items = Array.isArray(repVal) ? repVal : (Array.isArray(repVal?.items) ? repVal.items : []);
            items.forEach((it, idx) => {
              if (it && typeof it === 'object') {
                checkImageBinding(`${repKey}[${idx}].${subKey}`, it[subKey], { optional: isOpt, inRepeat: true });
              }
            });
          } else {
            checkImageBinding(normImgSlot, normSlotMap.get(normImgSlot), {
              optional: isOpt,
              inRepeat: false,
              required: requiredNorm.includes(normImgSlot),
            });
          }
        }
      } catch {
        // ignore unparseable lock
      }
    }

    // ADR-062 (P1-2 + P1-3): Load optional sibling reference_slots.json (supports multi-card allRefSlots on lifted repeats)
    const refTextsBySlot = new Map();
    const pushRefText = (slotKey, text) => {
      if (!slotKey || !text) return;
      const arr = refTextsBySlot.get(slotKey) || [];
      if (!arr.includes(text)) arr.push(text);
      refTextsBySlot.set(slotKey, arr);
    };
    let slideRefTotalChars = Number(parsedLockDoc?.refTotalChars || 0);
    const candidateRefSlotsFile = parsedLockDoc?.referenceSlotsPath || path.join(slideDir, 'reference_slots.json');
    if (candidateRefSlotsFile && existsSync(candidateRefSlotsFile)) {
      try {
        const refDoc = JSON.parse(readFileSync(candidateRefSlotsFile, 'utf8'));
        if (Number(refDoc?.refTotalChars) > 0) slideRefTotalChars = Number(refDoc.refTotalChars);
        const rawByRefSlot = new Map();
        for (const r of refDoc?.slots || []) {
          if (r?.slot && r?.origText) rawByRefSlot.set(normalizeSlotName(r.slot), String(r.origText));
        }
        const bindings = parsedLockDoc?.referenceSlotBindings && typeof parsedLockDoc.referenceSlotBindings === 'object'
          ? parsedLockDoc.referenceSlotBindings
          : null;
        if (bindings) {
          for (const [lockedKey, b] of Object.entries(bindings)) {
            const normLocked = normalizeSlotName(lockedKey);
            const refKeys = Array.isArray(b?.allRefSlots) && b.allRefSlots.length > 0
              ? b.allRefSlots
              : (b?.refSlot ? [b.refSlot] : []);
            for (const rk of refKeys) {
              const fullOrig = rawByRefSlot.get(normalizeSlotName(rk));
              if (fullOrig) pushRefText(normLocked, fullOrig);
            }
            if (!refTextsBySlot.has(normLocked) && b?.origTextPreview) {
              pushRefText(normLocked, b.origTextPreview);
            }
          }
        }
        for (const [rk, rv] of rawByRefSlot.entries()) {
          if (!refTextsBySlot.has(rk)) pushRefText(rk, rv);
        }
      } catch { /* ignore */ }
    }

    const pageTexts = [];
    let pageNoteBracketCount = 0;
    let hasTableContent = Boolean(parsedLockDoc?.tableSlots?.length > 0);
    for (const [k, v] of Object.entries(slotsObj)) {
      if (v && typeof v === 'object' && (Array.isArray(v.rows) || Array.isArray(v.table?.rows))) {
        hasTableContent = true;
      }
      const txt = stripSemanticMarkup(flattenSlotText(v)).trim();
      if (!txt) continue;
      // Never scan filesystem paths as slide copy (prevents false positives on folder names like `小红书参考案例/`)
      const isFilePathVal = typeof v === 'string' && (/^(?:\/|[a-zA-Z]:\\)/.test(v.trim()) || /\.(?:png|jpe?g|webp|gif|svg)$/i.test(v.trim()));
      if (!parsedLockDoc && hasAssetManifest) {
        const rawImgPath = isFilePathVal
          ? v.trim()
          : (v && typeof v === 'object' ? String(v.src || v.imageSrc || '').trim() : '');
        if (rawImgPath && /\.(?:png|jpe?g|webp|gif|svg)$/i.test(rawImgPath)) {
          const absImg = path.isAbsolute(rawImgPath)
            ? rawImgPath
            : (existsSync(path.resolve(planDir, rawImgPath)) ? path.resolve(planDir, rawImgPath) : path.resolve(rawImgPath));
          if (!isTemplateInternalAsset(absImg) && !assetByAbsPath.has(absImg)) {
            errors.push(`${pageId} slot "${k}": UNMANIFESTED_ASSET_FORBIDDEN — "${rawImgPath}" is not registered in asset_manifest.json; run collect-assets --merge before binding`);
          }
        }
      }
      if (!isFilePathVal) {
        pageTexts.push(txt);
        const normSlotKey = normalizeSlotName(k);
        const pageTopicProbe = `${p.title || ''} ${p.coreMessage || ''}`;
        const checkRefLeakPair = (label, candidateTxt, refOrigText) => {
          if (!refOrigText || !candidateTxt || isPreservePolicy || isDirectReusePage) return;
          const trimOrig = String(refOrigText).trim();
          const trimCand = String(candidateTxt).trim();
          if (/^[A-Z0-9-]{1,4}$/.test(trimOrig)) {
            const kfsAnchor = /\bKFS\b/i.test(pageTopicProbe) && /^(?:K|F|S|FS)$/.test(trimOrig);
            const swotAnchor = /\bSWOT\b/i.test(pageTopicProbe) && /^(?:S|W|O|T)$/.test(trimOrig);
            const a5Anchor = /\bA1[-~—]A5\b/i.test(pageTopicProbe) && /^A[1-5]$/.test(trimOrig);
            if ((kfsAnchor || swotAnchor || a5Anchor) && !new RegExp(`\\b${trimOrig}\\b`, 'i').test(trimCand)) {
              const msg = `${pageId} slot "${label}": METHODOLOGY_ANCHOR_OVERWRITTEN — original methodology anchor badge "${trimOrig}" was overwritten with "${trimCand.slice(0, 16)}" on a matching methodology slide; preserve each box's original methodology role 1:1`;
              if (strictBudgets) errors.push(msg);
              else warnings.push(msg);
            }
          }
          const origNorm = normalizeForLeakMatch(refOrigText);
          const newNorm = normalizeForLeakMatch(candidateTxt);
          if (origNorm.length >= 10 && newNorm.length >= 10) {
            const lcs = newNorm === origNorm ? newNorm : findLongestCommonSubstring(origNorm, newNorm);
            const overlap4 = origNorm.length >= 16 ? fourGramOverlapRatio(origNorm, newNorm) : 0;
            if (newNorm === origNorm || lcs.length >= 12 || (origNorm.length >= 16 && overlap4 >= 0.55)) {
              const probe = lcs.length >= 10 ? lcs : newNorm;
              if (!briefPlanNorm.includes(probe)) {
                errors.push(
                  `${pageId} slot "${label}": REFERENCE_COPY_VERBATIM_LEAK — copy mirrors reference template wording ("${probe.slice(0, 28)}") absent from brief.md/pages.json; rewrite into target client content`,
                );
              }
            }
          }
          const refNums = extractUnitNumbers(refOrigText);
          if (refNums.length > 0) {
            const newNumSet = new Set(extractUnitNumbers(candidateTxt).map((x) => x.norm));
            const seenLeakNum = new Set();
            for (const rn of refNums) {
              if (!newNumSet.has(rn.norm) || briefPlanNumSet.has(rn.norm) || seenLeakNum.has(rn.norm)) continue;
              seenLeakNum.add(rn.norm);
              const msg = `${pageId} slot "${label}": REFERENCE_NUMBER_LEAK — unit figure "${rn.raw}" matches reference template and is absent from brief.md/pages.json/metricsLedger; verify or replace with target data`;
              if (strictBudgets) errors.push(msg);
              else warnings.push(msg);
            }
          }
        };
        const directRefList = refTextsBySlot.get(normSlotKey) || null;
        if (directRefList) {
          for (const refOrig of directRefList) checkRefLeakPair(k, txt, refOrig);
        } else {
          const repItems = Array.isArray(v) ? v : (v && typeof v === 'object' && Array.isArray(v.items) ? v.items : null);
          if (repItems) {
            repItems.forEach((it, idx) => {
              if (!it || typeof it !== 'object') return;
              for (const [subK, subV] of Object.entries(it)) {
                const subRefList = refTextsBySlot.get(`${normSlotKey}.${subK}`);
                if (!subRefList || subRefList.length === 0) continue;
                const subTxt = stripSemanticMarkup(flattenSlotText(subV)).trim();
                for (const subRef of subRefList) {
                  checkRefLeakPair(`${k}[${idx}].${subK}`, subTxt, subRef);
                }
              }
            });
          }
        }
        if (!isPreservePolicy) {
          const slop = txt.match(COPY_SLOP_RE);
          if (slop) {
            warnings.push(`${pageId} slot "${k}": AI-slop cliché detected ("${slop[0]}") — rewrite into concrete commercial language`);
          }
          const draftHit = txt.match(INTERNAL_DRAFT_HINT_RE);
          if (draftHit) {
            warnings.push(`${pageId} slot "${k}": INTERNAL_DRAFT_HINT ("${draftHit[0]}") — rewrite into client-facing proposal language`);
          }
          const phHit = txt.match(PLACEHOLDER_LEAK_RE);
          if (phHit) {
            const authorized = isAuthorizedGapText(txt, plan.authorizedGaps, { pageId, slideIndex: p.slideIndex, slot: k });
            if (authorized) {
              warnings.push(`${pageId} slot "${k}": AUTHORIZED_GAP_PLACEHOLDER ("${phHit[0]}") — authorized gap marker; resolve before strict-final delivery`);
            } else {
              errors.push(`${pageId} slot "${k}": UNAUTHORIZED_PLACEHOLDER_LEAK ("${phHit[0]}") — remove unfinished placeholder or declare it in pages.json authorizedGaps`);
            }
          }
          const metaHit = txt.match(META_NOTE_LEAK_RE);
          if (metaHit) {
            warnings.push(`${pageId} slot "${k}": META_NOTE_LEAK ("${metaHit[0]}") — strip internal production/design parenthetical from client-facing slide`);
          }
          const govDateHit = txt.match(INTERNAL_DATE_GOV_RE);
          if (govDateHit) {
            errors.push(`${pageId} slot "${k}": INTERNAL_DATE_GOVERNANCE_LEAK ("${govDateHit[0].trim()}") — strip internal revision/compliance date notes from client-facing copy`);
          }
          // ADR-071 (B9): Catch un-dated internal governance/prompt echoes on client-facing slides
          const govEchoHit = txt.match(INTERNAL_GOVERNANCE_ECHO_RE);
          if (govEchoHit) {
            errors.push(`${pageId} slot "${k}": INTERNAL_GOVERNANCE_ECHO_LEAK ("${govEchoHit[0]}") — remove internal rule/instruction echo from client-facing copy`);
          }
          // ADR-071 / ADR-074: Enforce typography lock on source-extracted slides unless overrideReason is declared
          if (isSourceExtractedProvenance(parsedLockDoc) && v && typeof v === 'object' && !Array.isArray(v) && v.placeholder !== true) {
            checkUnjustifiedTypographyOverride(pageId, k, v, parsedLockDoc, errors);
          }
          // ADR-071 (P0-3): Warn when iconic English 4A heading is replaced with pure Chinese
          if (refTextsBySlot.has(normSlotKey)) {
            const refEngList = refTextsBySlot.get(normSlotKey) || [];
            const refEngMatch = refEngList.map((r) => String(r || '').match(ENGLISH_4A_HEADER_RE)).find(Boolean);
            if (refEngMatch && !/[A-Za-z]{3,}/.test(txt) && /[\u4e00-\u9fff]{2,}/.test(txt)) {
              warnings.push(`${pageId} slot "${k}": ENGLISH_4A_HEADER_LOST — reference uses iconic English header "${refEngMatch[0]}" but copy replaced it with pure Chinese "${txt.slice(0, 24)}"`);
            }
          }
          const bracketHits = txt.match(NOTE_BRACKET_RE);
          if (bracketHits) pageNoteBracketCount += bracketHits.length;
        }
        for (const term of deckForbiddenTerms) {
          if (txt.toLowerCase().includes(term.toLowerCase())) {
            errors.push(`${pageId} slot "${k}": FORBIDDEN_TERM_LEAK — copy contains forbidden term "${term}" from deck.json`);
          }
        }
      }
      mdLines.push(`- **${normalizeSlotName(k)}**：${txt.replace(/\n+/g, ' / ')}`);
    }
    if (!isPreservePolicy) {
      const slideNonWsChars = pageTexts.join('').replace(/\s+/g, '').length;
      const isContentSlide = String(p.pageType || 'content').trim().toLowerCase() === 'content';
      if (isContentSlide && !hasTableContent) {
        const hardWallLimit = Math.max(380, Math.round(slideRefTotalChars * 1.15));
        const warnWallLimit = Math.max(280, Math.round(slideRefTotalChars * 1.05));
        if (slideNonWsChars > hardWallLimit) {
          if (isDirectReusePage && slideRefTotalChars === 0) {
            warnings.push(`${pageId}: SLIDE_TEXT_WALL — ${slideNonWsChars} on-slide chars exceeds ${hardWallLimit}-char ceiling on direct_reuse slide without reference_slots.json; verify visual readability`);
          } else {
            errors.push(`${pageId}: SLIDE_TEXT_WALL — ${slideNonWsChars} on-slide chars exceeds ${hardWallLimit}-char hard limit (target <=220–260 chars); move narrative prose to speakerNotes`);
          }
        } else if (slideNonWsChars > warnWallLimit) {
          warnings.push(`${pageId}: SLIDE_TEXT_WALL — ${slideNonWsChars} on-slide chars exceeds ${warnWallLimit}-char editorial ceiling (target <=220–260 chars); tighten prose for clean scannability`);
        }
      }
      if (isDirectReusePage) {
        const joinedForYear = pageTexts.join('\n');
        const seenStaleYears = new Set();
        const yearRe = /\b(20\d{2})\b/g;
        let ym;
        while ((ym = yearRe.exec(joinedForYear)) !== null) {
          const yr = Number(ym[1]);
          if (yr >= 2018 && yr <= currentYear - 3 && !seenStaleYears.has(yr) && !briefRawText.includes(String(yr))) {
            seenStaleYears.add(yr);
            warnings.push(`DIRECT_REUSE_STALE_DATA_YEAR: ${pageId} 原样沿用页包含历史年份 ${yr}（未见于 brief.md），请确认行业数据未过时。`);
          }
        }
      }
      if (pageNoteBracketCount >= 2) {
        warnings.push(`${pageId}: NOTE_BRACKET_OVERUSE — ${pageNoteBracketCount} "【...】" note brackets on one slide; replace with clean typographic hierarchy`);
      }
      const joinedPageLow = pageTexts.join('\n').toLowerCase();
      for (const tok of REPEATED_CRUTCH_TOKENS) {
        const hit = /^[a-z]+$/.test(tok) ? new RegExp(`\\b${tok}\\b`, 'i').test(joinedPageLow) : joinedPageLow.includes(tok);
        if (hit) {
          if (!crutchPageSets.has(tok)) crutchPageSets.set(tok, new Set());
          crutchPageSets.get(tok).add(pageId);
        }
      }
    }
    if (data.speakerNotes) {
      mdLines.push(`- *演讲备注*：${String(data.speakerNotes).trim()}`);
    }

    const titleSlotKey = ['title', 'sectionTitle', 'heading', 'chTitle', 'chapterTitle', 'mainTitle', 'subtitle']
      .find((k) => stripSemanticMarkup(flattenSlotText(normSlotMap.get(k))).trim());
    const resolvedTitle = (titleSlotKey ? stripSemanticMarkup(flattenSlotText(normSlotMap.get(titleSlotKey))).trim() : '')
      || pageTexts.find((t) => /[\u4e00-\u9fff]{2,}|[a-zA-Z]{3,}/.test(t.replace(/^(?:part|section|chapter|0?\d+)\b/i, '')))
      || String(p.title || '');
    auditSlides.push({
      pageId,
      pageType: p.pageType || 'content',
      section: p.section || null,
      subsection: p.subsection || null,
      sectionLevel: p.sectionLevel || null,
      isAppendix: isAppendixPage(p),
      title: resolvedTitle,
      text: pageTexts.join('\n'),
    });
  }

  if (hasAnyDirectReusePage && deckForbiddenTerms.length === 0) {
    warnings.push(
      'DIRECT_REUSE_MISSING_FORBIDDEN_TERMS: 全案包含 direct_reuse 原样沿用页，但 deck.json 未配置 forbiddenTerms，请务必将参考案旧品牌名加入 forbiddenTerms 以防残留。',
    );
  }

  if (!isPreservePolicy) {
    for (const [tok, pSet] of crutchPageSets.entries()) {
      if (pSet.size >= 3) {
        warnings.push(
          `CLICHE_REPETITION: crutch buzzword "${tok}" repeated across ${pSet.size} slides (${[...pSet].join(', ')}); replace with concrete client-specific facts`,
        );
      }
    }

    // ADR-062 (P2-2): Detect stray bracket-numbered slide titles like "[4] 节点营销..." when deck is NOT sequentially numbered [1]..[N]
    const prefixedTitles = [];
    for (const s of auditSlides) {
      const m = String(s.title || '').trim().match(ORPHAN_BRACKET_TITLE_RE);
      if (m) prefixedTitles.push({ pageId: s.pageId, num: Number(m[1]), prefix: m[0].trim(), title: s.title });
    }
    if (prefixedTitles.length > 0) {
      const isSequential = prefixedTitles.length >= 3
        && prefixedTitles[0].num === 1
        && prefixedTitles.every((item, idx) => item.num === idx + 1);
      if (!isSequential) {
        for (const item of prefixedTitles) {
          errors.push(
            `${item.pageId}: ORPHAN_TITLE_PREFIX_LEAK — slide title starts with stray bracket prefix "${item.prefix}" ("${item.title.slice(0, 32)}"); strip outline index brackets from client-facing titles`,
          );
        }
      }
    }
  }

  // Flag cross-page image over-reuse (>=3 pages using the exact same photo when unused usable photos exist)
  if (totalUsableAssets > imageUsageCounts.size) {
    for (const [absImg, usedPages] of imageUsageCounts.entries()) {
      if (usedPages.length >= 3) {
        warnings.push(
          `ASSET_OVER_REUSE: "${path.basename(absImg)}" reused across ${usedPages.length} slides (${usedPages.join(', ')}) while ${totalUsableAssets - imageUsageCounts.size} usable asset(s) remain unused`,
        );
      }
    }
  }

  const crossSlideAudit = runCrossSlideAudit({
    slides: auditSlides,
    metricsLedger: plan.metricsLedger || null,
  });
  for (const c of crossSlideAudit.metricsConflicts || []) {
    errors.push(c.message);
  }
  for (const t of crossSlideAudit.tocDrift || []) {
    errors.push(t.message);
  }

  const targetMdPath = outMdPath
    ? path.resolve(outMdPath)
    : path.join(planDir, 'copy_deck.md');
  mkdirSync(path.dirname(targetMdPath), { recursive: true });
  writeFileSync(targetMdPath, `${mdLines.join('\n')}\n`, 'utf8');

  const { receiptPath: copyValidationPath, receipt: copyValidationReceipt } = writeCopyValidationReceipt({
    planDir,
    plan,
    slidesDir: effectiveSlidesDir,
    ok: errors.length === 0,
    validatedSlides,
    totalPages: pages.length,
    errorCount: errors.length,
    warningCount: warnings.length,
  });

  return {
    ok: errors.length === 0,
    role: 'm4-copy-director',
    validatedSlides,
    totalPages: pages.length,
    copyDeckMdPath: targetMdPath,
    copyValidationPath,
    dataSha256: copyValidationReceipt.dataSha256,
    errors,
    warnings,
    crossSlideAudit,
  };
}
