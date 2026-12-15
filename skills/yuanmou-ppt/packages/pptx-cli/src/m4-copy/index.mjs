/**
 * M4 Copy Director / Stage 3B Clean-Context Commercial Copy Polish & Pure-Text `data.json` Validator (v1.0.0, ADR-016/017).
 * Strictly isolated: zero imports from m0-intake, m1-strategy, m2-provider, m3-capsule, m5-qa, or node:sqlite.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { resolveAssetsSummaryPath } from '../shared/assets-summary.mjs';
import {
  computeLibreOfficeEffectiveOverflowPx,
  isAppendixPage,
  layoutParagraphs,
  resolveColorToRGBA,
  UNLOCKED_DATA_TYPOGRAPHY_KEYS,
  validateSlideData,
} from '../../../pptx-core/index.mjs';
import { loadSystemFontRegistry } from '../font/system-fonts.mjs';
import { runCrossSlideAudit } from '../shared/cross-slide-audit.mjs';
import { writeCopyValidationReceipt } from '../shared/copy-receipt.mjs';

const COPY_SLOP_RE = /不是[^。！？\n]{1,24}而是|深度赋能|生态闭环|核心抓手|打出组合拳|底层逻辑重构|开启新篇章|多维联动|\bgame-?changer\b|\bparadigm shift\b|\bdelve into\b/i;
const INTERNAL_DRAFT_HINT_RE = /\b(?:TODO|TBD)\b|待拍板|客户点名必留/;
const META_NOTE_LEAK_RE = /[（(](?:承接|对接|见第?\d+页|沿用|同上页|保留原|供参考|内部备注|主持即用)[^）)\n]{0,24}[）)]/;
const NOTE_BRACKET_RE = /【[^】\n]{1,24}】/g;
const REPEATED_CRUTCH_TOKENS = Object.freeze([
  '丝滑', '拉满', '秒切', '破圈', '出圈', '一站式', '全方位', '沉浸式',
  'seamless', 'elevate', 'unlock', 'leverage',
]);
const TRAILING_PUNCT_RE = /[。！？；，、：…—.,!?;:）)】」』"'\s]+$/g;
const CJK_SINGLE_CHAR_RE = /^[\u4e00-\u9fff]$/;
const FLATTEN_IGNORE_KEYS = new Set(['src', 'imageSrc', 'iconName', 'role', ...UNLOCKED_DATA_TYPOGRAPHY_KEYS]);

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

    const hasLockedZeroImages = Boolean(lockDoc && Array.isArray(lockDoc.imageSlots) && lockDoc.imageSlots.length === 0);
    return {
      pageId,
      slideIndex: p.slideIndex ?? idx + 1,
      section: p.section || contentBrief?.section || null,
      pageType: p.pageType || contentBrief?.pageType || 'content',
      pageRole: p.pageRole || contentBrief?.pageRole || null,
      title: p.title || contentBrief?.title || '',
      coreMessage: p.coreMessage || p.keyMessage || contentBrief?.coreMessage || null,
      hardEntities: contentBrief?.hardEntities || p.hardEntities || [],
      bulletPoints: contentBrief?.bulletPoints || p.bulletPoints || [],
      onSlideNodes: contentBrief?.onSlideNodes ?? p.onSlideNodes ?? null,
      narrativeScript: contentBrief?.narrativeScript || p.speakerNotes || null,
      authorizedGaps: contentBrief?.authorizedGaps || p.authorizedGaps || [],
      ...(hasLockedZeroImages ? {} : { usableAssets: (contentBrief?.assets || []).filter((a) => a && a.usable !== false) }),
      ...(refPngPath ? { refPngPath } : {}),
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

  // Compact full-deck headline outline so isolated 3-slide batches maintain register & narrative arc (ADR-046)
  const deckOutline = enrichedPages.map((ep) => `${ep.pageId} (${ep.pageType}): ${ep.title || '-'}`);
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
      ...(deckPalette ? { palette: deckPalette } : {}),
      ...(assetsSummaryPath ? { assetsSummaryPath } : {}),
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

  // Load sibling `deck.json` forbiddenTerms (if present) for copy-only sanitization (never scans image file paths)
  let deckForbiddenTerms = [];
  const siblingDeckPath = path.join(planDir, 'deck.json');
  if (existsSync(siblingDeckPath)) {
    try {
      const dk = JSON.parse(readFileSync(siblingDeckPath, 'utf8'));
      if (Array.isArray(dk?.forbiddenTerms)) {
        deckForbiddenTerms = dk.forbiddenTerms.map((t) => String(t || '').trim()).filter(Boolean);
      }
    } catch { /* ignore */ }
  }
  const fontRegistry = loadSystemFontRegistry();

  // Load sibling `asset_manifest.json` (if present) for image-path validity, dirty-asset blocking & over-reuse check
  const assetByAbsPath = new Map();
  let totalUsableAssets = 0;
  const siblingManifestPath = path.join(planDir, 'asset_manifest.json');
  if (existsSync(siblingManifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(siblingManifestPath, 'utf8'));
      for (const a of manifest.assets || []) {
        if (!a?.path) continue;
        const absA = path.resolve(a.path);
        assetByAbsPath.set(absA, a);
        if (a.usable !== false) totalUsableAssets++;
      }
    } catch { /* ignore */ }
  }
  const imageUsageCounts = new Map();

  const errors = [];
  const warnings = [];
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

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const pageId = p.pageId || `p${String(p.slideIndex ?? i + 1).padStart(2, '0')}`;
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

    if (existsSync(lockPath)) {
      try {
        const lockDoc = JSON.parse(readFileSync(lockPath, 'utf8'));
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
        const checkBudgetFit = (slotLabel, rawSlotVal, budgetObj, isTableCell = false) => {
          const plain = stripSemanticMarkup(flattenSlotText(rawSlotVal)).trim();
          if (!plain) return;
          if (
            !isPreservePolicy &&
            !isTableCell &&
            typeof budgetObj?.origCharCount === 'number' &&
            budgetObj.origCharCount >= 20 &&
            plain.length > Math.max(Math.round(budgetObj.origCharCount * 2.2), 180)
          ) {
            warnings.push(
              `${pageId} slot "${slotLabel}": DENSITY_OVER_TEMPLATE — ${plain.length} chars vs template baseline ~${budgetObj.origCharCount} chars (>2.2x); tighten phrasing to preserve visual breathing room`,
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

        // ADR-036: Validate declared imageSlots — block invalid/unusable paths, keep empty slots warning-only (preserve native placeholders!)
        const checkImageBinding = (slotLabel, rawVal) => {
          const imgSrc = typeof rawVal === 'string'
            ? rawVal.trim()
            : (rawVal && typeof rawVal === 'object' ? String(rawVal.src || rawVal.imageSrc || '').trim() : '');
          if (!imgSrc) {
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
          if (assetRec && assetRec.usable === false) {
            errors.push(`${pageId} slot "${slotLabel}": UNUSABLE_ASSET_REFERENCED — "${assetRec.filename || imgSrc}" is marked usable=false in asset_manifest.json`);
            return;
          }
          const isHeroSlide = ['cover', 'section', 'ending'].includes(String(p.pageType || '').trim().toLowerCase());
          if (isHeroSlide && assetRec && assetRec.assetRole === 'reference_demo') {
            errors.push(`${pageId} slot "${slotLabel}": DEMO_ASSET_ON_HERO_PAGE — "${assetRec.filename || imgSrc}" is tagged assetRole=reference_demo and forbidden on cover/section/ending slides`);
            return;
          }
          const prevPages = imageUsageCounts.get(absImg) || [];
          if (!prevPages.includes(pageId)) prevPages.push(pageId);
          imageUsageCounts.set(absImg, prevPages);
        };

        for (const imgSpec of lockDoc.imageSlots || []) {
          const normImgSlot = normalizeSlotName(imgSpec.slot);
          if (!normImgSlot) continue;
          if (imgSpec.inRepeat && normImgSlot.includes('.')) {
            const [repKey, subKey] = normImgSlot.split('.');
            const repVal = normSlotMap.get(repKey);
            const items = Array.isArray(repVal) ? repVal : (Array.isArray(repVal?.items) ? repVal.items : []);
            items.forEach((it, idx) => {
              if (it && typeof it === 'object') checkImageBinding(`${repKey}[${idx}].${subKey}`, it[subKey]);
            });
          } else {
            checkImageBinding(normImgSlot, normSlotMap.get(normImgSlot));
          }
        }
      } catch {
        // ignore unparseable lock
      }
    }

    const pageTexts = [];
    let pageNoteBracketCount = 0;
    for (const [k, v] of Object.entries(slotsObj)) {
      const txt = stripSemanticMarkup(flattenSlotText(v)).trim();
      if (!txt) continue;
      // Never scan filesystem paths as slide copy (prevents false positives on folder names like `小红书参考案例/`)
      const isFilePathVal = typeof v === 'string' && (/^(?:\/|[a-zA-Z]:\\)/.test(v.trim()) || /\.(?:png|jpe?g|webp|gif|svg)$/i.test(v.trim()));
      if (!isFilePathVal) {
        pageTexts.push(txt);
        if (!isPreservePolicy) {
          const slop = txt.match(COPY_SLOP_RE);
          if (slop) {
            warnings.push(`${pageId} slot "${k}": AI-slop cliché detected ("${slop[0]}") — rewrite into concrete commercial language`);
          }
          const draftHit = txt.match(INTERNAL_DRAFT_HINT_RE);
          if (draftHit) {
            warnings.push(`${pageId} slot "${k}": INTERNAL_DRAFT_HINT ("${draftHit[0]}") — rewrite into client-facing proposal language`);
          }
          const metaHit = txt.match(META_NOTE_LEAK_RE);
          if (metaHit) {
            warnings.push(`${pageId} slot "${k}": META_NOTE_LEAK ("${metaHit[0]}") — strip internal production/design parenthetical from client-facing slide`);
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
      isAppendix: isAppendixPage(p),
      title: resolvedTitle,
      text: pageTexts.join('\n'),
    });
  }

  if (!isPreservePolicy) {
    for (const [tok, pSet] of crutchPageSets.entries()) {
      if (pSet.size >= 3) {
        warnings.push(
          `CLICHE_REPETITION: crutch buzzword "${tok}" repeated across ${pSet.size} slides (${[...pSet].join(', ')}); replace with concrete client-specific facts`,
        );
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
