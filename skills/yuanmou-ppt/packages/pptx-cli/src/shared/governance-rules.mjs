// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * ADR-074: Single-source governance rules, provenance predicates, and role-drift helpers.
 * Zero `node:sqlite`, zero cross-role imports (G03 / G07 compliant).
 */

/**
 * Un-dated internal governance/instruction echoes that must never leak onto client-facing slides.
 * Intentionally industry-agnostic (stripped single-case medical/beauty overfitting in ADR-074).
 */
export const INTERNAL_GOVERNANCE_ECHO_RE = /(?:严禁虚构|严禁误写|严禁在正文|核验归档前|一律保留原生占位框|原生占位框|待补真实数据|严禁自行编造|仅供内部核验)/;

/**
 * Internal draft markers that must be resolved before client delivery.
 */
export const INTERNAL_DRAFT_HINT_RE = /\b(?:TODO|TBD)\b|待拍板|客户点名必留/;

/**
 * Client-specific / non-reusable business topics forbidden from `borrowMode: "direct_reuse"`.
 * Universal across industries (stripped narrow fragrance overfitting in ADR-074).
 */
export const CLIENT_SPECIFIC_DIRECT_REUSE_RE = /(?:品牌诊断|自身现状|核心竞品|竞品分析|竞品对比|竞品品牌|预算分配|预算规划|报价明细|费用报价|项目排期|执行排期|里程碑|达人(?:清单|筛选|矩阵|建联)|KOL(?:清单|推荐)|核心卖点|产品矩阵|SKU|KPI测算|团队介绍|合作方式|价格带|消费档位|主推爆品|助推产品|品牌分析|笔记分析)/i;

/**
 * Extract 4-digit campaign year (`20xx`) from a reference deck filename, ignoring 8+ digit timestamps/IDs.
 */
export function extractDeckCampaignYear(fileName) {
  const cleaned = String(fileName || '').replace(/_\d{8,}/g, ' ').replace(/\d{8,}/g, ' ');
  const m = cleaned.match(/\b(20\d{2})\b/);
  return m ? Number(m[1]) : null;
}

/**
 * True if a layout / lock / slide object came from verified source extraction
 * (native `.pptx`, vector `.pdf`, or raster/bitmap 1:1 OCR+geometry).
 */
export function isSourceExtractedProvenance(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.isSourceExtracted === true || obj.extractedFromPptx === true) return true;
  const prov = String(obj._provenance || '');
  return prov === 'pptx_native'
    || prov === 'pdf_vector'
    || prov === 'pdf_raster_ocr'
    || prov === 'bitmap_ocr'
    || prov === 'cp_bitmap_draft';
}

/**
 * True ONLY for deterministic native `.pptx` or vector `.pdf` extractions safe to harvest
 * into the cross-project `ir-cache` (explicitly excludes raster OCR layouts to prevent noise bleed).
 */
export function isCacheableExtractedProvenance(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (obj.extractedFromPptx === true) return true;
  const prov = String(obj._provenance || '');
  return prov === 'pptx_native' || prov === 'pdf_vector';
}

/**
 * Universal 6-role structural drift matrix (replaces 3 hardcoded single-case regexes from ADR-071).
 * Adjacent transitions (e.g. `洞察诊断 <-> 策略规划`, `策略规划 <-> 实操执行`) are legitimate;
 * only clearly incompatible cross-bucket leaps trigger a non-blocking `BORROWED_ROLE_DRIFT` warning.
 */
const INCOMPATIBLE_ROLE_MAP = {
  '洞察诊断': new Set(['实操执行', '内容示例', '结案复盘', '案例与资源']),
  '实操执行': new Set(['洞察诊断', '案例与资源']),
  '内容示例': new Set(['洞察诊断', '结案复盘']),
  '案例与资源': new Set(['洞察诊断', '实操执行', '结案复盘']),
  '结案复盘': new Set(['洞察诊断', '内容示例', '案例与资源']),
};

export function isIncompatibleRoleDrift(sourcePageRole, targetPageRole) {
  const src = String(sourcePageRole || '').trim();
  const dst = String(targetPageRole || '').trim();
  if (!src || !dst || src === dst) return false;
  return Boolean(INCOMPATIBLE_ROLE_MAP[src]?.has(dst));
}

/**
 * Single-source legitimate extraction fallback reasons (ADR-075).
 * Hard failures such as `EXTRACT_FAILED` or `TEMPLATE_NOT_FOUND` are intentionally excluded
 * so `EXTRACTION_BYPASSED` continues to block real failures.
 */
export const LEGIT_FALLBACK_REASONS = new Set([
  'PDF_RASTER_OR_OUTLINED',
  'SOURCE_IS_PDF',
  'NO_LOCAL_SOURCE_FETCHER',
  'NO_SOURCE_FILE_ID',
  'NO_OCR_ENGINE',
  'NO_CJK_OCR_ENGINE',
]);

const GENERIC_DECK_FILENAME_STOPWORDS = new Set([
  '方案', '全案', '规划', '规划案', '策略', '策略案', '营销', '营销案', '推广', '推广案',
  '传播', '种草', '运营', '年度', '年中', '季度', '月度', '项目', '品牌', '官方', '账号',
  '新品', '上市', '大促', '双11', '双12', '618', '小红书', '抖音', '快手', '视频号', '微博',
  '微信', '京东', '天猫', '淘宝', '电商', '平台', '内容', '社交', '新媒体', '直播', '闭环',
  '解决', '解决方案', '方法论', '锦囊', '指南', '手册', '报告', '复盘', '结案', '提案', '比稿',
  '行业', '消费', '快消', '美妆', '护肤', '个护', '饮品', '食品', '家电', '数码', '汽车', '房产',
  '房地产', '活动', '线下', '线上', '全域', '整合', '驱动', '增长', '破圈', '投放', '广告',
  'ppt', 'pptx', 'pdf', 'vip', 'pro', 'final',
]);

/**
 * ADR-077: Deterministically extract likely source-brand / agency tokens from selected template deck filenames
 * so swapped/grafted donor templates automatically populate `deckSeed.templateForbiddenTerms` (excluding client own tokens).
 */
export function extractBrandTokensFromDeckNames(fileNames = [], { excludeCorpus = '' } = {}) {
  const ownLow = String(excludeCorpus || '').toLowerCase();
  const out = new Set();
  for (const raw of fileNames || []) {
    let s = String(raw || '').trim();
    if (!s) continue;
    s = s.replace(/\.(?:pptx|pdf)$/i, '')
      .replace(/_\d{6,}$/g, '')
      .replace(/【[^】]*】/g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/[（(][^）)]*[）)]/g, ' ')
      .replace(/\b20\d{2}(?:\s*[-~—至]\s*20\d{2})?(?:年)?/g, ' ');
    // Extract leading Latin brand tokens (e.g. "jakemans", "LUMISTAR") or leading CJK brand prefix before generic marketing suffixes
    const latinMatches = s.match(/\b[A-Za-z][A-Za-z0-9]{2,18}\b/g) || [];
    for (const lm of latinMatches) {
      const low = lm.toLowerCase();
      if (GENERIC_DECK_FILENAME_STOPWORDS.has(low)) continue;
      if (/^(?:kol|koc|kos|kfs|roi|gmv|kpi|cpc|cpm|ctr|sem|seo|cid|spu|sku|sop|o2o|b2b|b2c|dt2|3c)$/i.test(lm)) continue;
      if (ownLow && ownLow.includes(low)) continue;
      out.add(lm);
    }
    const parts = s.split(/[&＆+＋_|\-—·/\s]+/).map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      const m = part.match(/^([\u4e00-\u9fff]{2,7}?)(?:品牌|矿泉水|电动车|汽车|海洋系列|茶业|地产|房地产|集团|科技|生物|医疗|医美|药业|服饰|家居|电器|家电|小红书|抖音|京东|天猫|年度|年中|新媒体|官方|社交|营销|推广|种草|电商|全域|整合|项目)/);
      const cand = m ? m[1] : (/^[\u4e00-\u9fff]{2,4}$/.test(part) ? part : '');
      if (!cand || cand.length < 2) continue;
      if (GENERIC_DECK_FILENAME_STOPWORDS.has(cand)) continue;
      if (/^(?:如何|怎么|怎样|用好|截获|蓝海|流量|爆款|话题|挑战|新模式|社交|房产)$/.test(cand)) continue;
      if (ownLow && ownLow.includes(cand.toLowerCase())) continue;
      out.add(cand);
    }
  }
  return [...out].slice(0, 32);
}

// ---------------------------------------------------------------------------
// ADR-081 Source 1: Brief Dual-Channel Split & Universal Framework Role Conservation
// ---------------------------------------------------------------------------

const BRIEF_PITCH_HEADING_RE = /^#{1,4}\s+.*(?:正面命题|竞标命题|必交|必含|核心交付|Deliverables|Mandatory\s+Deliverables|Pitch\s+Questions)/i;
const BRIEF_GUARDRAIL_HEADING_RE = /^#{1,4}\s+.*(?:内部创作红线|创作红线|口径底线|写作禁忌|内部约束|避坑底线|合规底线|内部避坑|Creative\s+Guardrails|Editorial\s+Guardrails|Internal\s+Constraints)/i;
const ANY_MD_HEADING_RE = /^#{1,4}\s+\S/;
const MD_LIST_LINE_RE = /^\s*(?:[-*+]\s+|\d+[.)、]\s+)(.+)$/;

/**
 * Parse `YuanMouPPT/brief.md` into two physically isolated channels:
 *   1) `pitchQuestions`: client-facing Brief questions/deliverables that shape proposal chapters
 *   2) `creativeGuardrails`: internal client taboos, compliance redlines, and unverified background warnings
 *      that act purely as writing constraints and MUST NEVER become standalone client-lecturing chapters
 *   3) `pitchBodyText`: `brief.md` text with `creativeGuardrails` stripped out for clean mother-deck search
 */
export function parseBriefDualChannels(briefText = '') {
  const raw = String(briefText || '');
  if (!raw.trim()) {
    return { pitchQuestions: [], creativeGuardrails: [], pitchBodyText: '' };
  }
  const lines = raw.split(/\r?\n/);
  const pitchQuestions = [];
  const creativeGuardrails = [];
  const pitchBodyLines = [];
  let mode = 'body';
  for (const line of lines) {
    if (BRIEF_GUARDRAIL_HEADING_RE.test(line)) {
      mode = 'guardrails';
      continue;
    }
    if (BRIEF_PITCH_HEADING_RE.test(line)) {
      mode = 'pitch';
      pitchBodyLines.push(line);
      continue;
    }
    if (ANY_MD_HEADING_RE.test(line)) {
      mode = 'body';
    }
    if (mode !== 'guardrails') {
      pitchBodyLines.push(line);
    }
    const m = line.match(MD_LIST_LINE_RE);
    if (!m) continue;
    const item = m[1].trim();
    if (!item) continue;
    if (mode === 'pitch') pitchQuestions.push(item);
    else if (mode === 'guardrails') creativeGuardrails.push(item);
  }
  return {
    pitchQuestions,
    creativeGuardrails,
    pitchBodyText: pitchBodyLines.join('\n').trim(),
  };
}

const NEUTRAL_ACRONYM_IGNORE = new Set([
  'PPT', 'PPTX', 'PDF', 'DOC', 'DOCX', 'XLS', 'XLSX', 'PNG', 'JPG', 'SVG',
  'VS', 'NO', 'PART', 'TOP', 'CHAPTER', 'PAGE', 'STEP', 'STAGE', 'PHASE',
  'TYPE', 'PLAN', 'CASE', 'DEMO', 'NEW', 'PRO', 'VIP', 'MAX', 'MIN', 'ALL',
  'APP', 'WEB', 'URL', 'API', 'AI', 'UI', 'UX', 'IP', 'PR', 'KV', 'VI', 'TV', 'PC',
  'CEO', 'CMO', 'CTO', 'CFO', 'HR', 'BD', 'AE', 'PM', 'QA', 'SOP',
  'KPI', 'ROI', 'GMV', 'CTR', 'CPC', 'CPM', 'CPE', 'CPA', 'CPS', 'CPUV', 'UV', 'PV', 'SOV', 'CAGR', 'YOY', 'MOM',
  'KOL', 'KOC', 'KOS', 'UGC', 'PGC', 'BGC', 'SPU', 'SKU', 'TA', 'B2B', 'B2C', 'C2C', 'O2O', 'DTC',
]);

const NAMED_FRAMEWORK_PHRASE_LIST = [
  { key: 'MESSAGE HOUSE', re: /message\s*house|信息屋|屋顶模型/i },
  { key: '小红盟', re: /小红盟/i },
  { key: '小红星', re: /小红星/i },
  { key: '种草直达', re: /种草直达/i },
  { key: '波士顿矩阵', re: /波士顿矩阵/i },
  { key: '鱼骨图', re: /鱼骨图/i },
  { key: '反漏斗', re: /反漏斗/i },
];

/**
 * Universal, industry-agnostic named framework/model signature extractor.
 * Identifies distinct business model acronyms (`KFS`, `AISAS`, `AIDA`, `SWOT`, `PEST`, `STP`, `4P`, `4C`,
 * `5A`, `O-5A`, `A1-A5`, `RFM`, `OKR`, `BCG`, `CID`, `FAST`, `GROW`, etc.) and named structural models
 * in a slide's title / diagram labels without case-specific regex blacklists.
 */
export function extractNamedFrameworkTokens(text = '') {
  const s = String(text || '');
  if (!s.trim()) return [];
  const found = new Set();
  for (const item of NAMED_FRAMEWORK_PHRASE_LIST) {
    if (item.re.test(s)) found.add(item.key);
  }
  const cleanUpper = s
    .replace(/\b20\d{2}\b/g, ' ')
    .replace(/\b(?:P|S|CH|PART|STEP|NO)[-_]?\d{1,3}\b/gi, ' ')
    .replace(/\b[QHM][1-4]\b/gi, ' ')
    .replace(/\b\d+(?:W|K|M|B|G|ML|MG|KG|CM|MM|PX|PT|FPS|HZ)\b/gi, ' ');
  const rangeHits = cleanUpper.match(/\b(?:A1[-~—]A5|O[-]?5A|[34567]P|[34]C)\b/gi) || [];
  for (const rh of rangeHits) {
    found.add(rh.toUpperCase().replace(/[~—]/g, '-'));
  }
  const upperMatches = cleanUpper.match(/\b[A-Z][A-Z0-9]{1,9}\b/g) || [];
  for (const rawTok of upperMatches) {
    const tok = rawTok.toUpperCase();
    if (NEUTRAL_ACRONYM_IGNORE.has(tok)) continue;
    if (/^\d+$/.test(tok) || /^[A-Z]\d+$/.test(tok)) continue;
    found.add(tok);
  }
  return [...found];
}

/**
 * Conservation Law for Unborrowed Generic Container Matching:
 * A candidate slide whose `rawTitle` or `diagramLabels` declares a named business framework (e.g. `KFS`, `AISAS`,
 * `SWOT`, `A1-A5`, `Message House`, `小红盟`) MUST NOT be assigned as an empty layout container to an unborrowed
 * page whose own business intent does not use that framework.
 */
export function hasMismatchedNamedFramework(candidateMeta = {}, targetPageMeta = {}) {
  const candText = [
    candidateMeta?.rawTitle ?? candidateMeta?.raw_title ?? candidateMeta?.sourceTitle ?? '',
    candidateMeta?.diagramLabels ?? candidateMeta?.diagram_labels ?? '',
  ].join(' ');
  const candTokens = extractNamedFrameworkTokens(candText);
  if (candTokens.length === 0) return { hijacked: false, candidateFrameworks: [], missingFrameworks: [] };

  const targetBlob = [
    targetPageMeta?.title ?? targetPageMeta?.outlineTitle ?? '',
    targetPageMeta?.coreMessage ?? targetPageMeta?.keyMessage ?? '',
    targetPageMeta?.section ?? '',
    targetPageMeta?.subsection ?? '',
    ...(Array.isArray(targetPageMeta?.keywords) ? targetPageMeta.keywords : []),
    ...(Array.isArray(targetPageMeta?.hardEntities) ? targetPageMeta.hardEntities : []),
  ].join(' ');
  const targetLow = targetBlob.toLowerCase();
  const targetTokens = new Set(extractNamedFrameworkTokens(targetBlob));

  const matchesTarget = (tok) => {
    if (targetTokens.has(tok)) return true;
    if (tok === 'MESSAGE HOUSE') return /message\s*house|信息屋|屋顶|核心主张架构/i.test(targetBlob);
    return targetLow.includes(tok.toLowerCase());
  };

  const missingFrameworks = candTokens.filter((t) => !matchesTarget(t));
  // Hijacked when NONE of the candidate slide's declared framework models belong to the target page
  const hijacked = missingFrameworks.length === candTokens.length;
  return {
    hijacked,
    candidateFrameworks: candTokens,
    missingFrameworks,
  };
}

// ---------------------------------------------------------------------------
// ADR-082 Mechanism 1: Borrowed-Slide Content-Duty Conservation ("同职等价替换，异职跨案插页")
// ---------------------------------------------------------------------------

const BORROWED_DUTY_RULES = [
  {
    id: 'KFS',
    srcRe: /\bKFS\b/i,
    dstRe: /\bKFS\b|(?:\bKOL\b|达人)[\s\S]{0,40}(?:FEEDS|信息流)[\s\S]{0,40}(?:SEARCH|搜索)/i,
    label: 'KFS种草方法论模型',
  },
  {
    id: 'SWOT',
    srcRe: /\bSWOT\b/i,
    dstRe: /\bSWOT\b|(?:优势[\s\S]{0,24}劣势[\s\S]{0,24}机会)/i,
    label: 'SWOT分析模型',
  },
  {
    id: 'AISAS_5A_CROWD',
    srcRe: /\b(?:AISAS|AIDA|O-?5A|A1[-~—]A5)\b/i,
    dstRe: /\b(?:AISAS|AIDA|O-?5A|5A|A1|A2|A3|A4|A5)\b|人群|圈层|触达|流转|漏斗/i,
    label: '人群流转/A1-A5分层模型',
  },
  {
    id: 'CROSS_CHANNEL_CONVERSION',
    srcRe: /(?:小红盟|小红星|种草直达|\bCID\b|营销前后链)/i,
    dstRe: /(?:小红盟|小红星|种草直达|\bCID\b|前后链|站内外|外溢|进店|天猫|京东|淘系|电商闭环|转化路径|转化闭环)/i,
    label: '站内外前后链/CID转化机制',
  },
  {
    id: 'SEARCH_SEM_SEO',
    srcRe: /(?:\bSEM\b|\bSEO\b|搜索卡位|关键词卡位)/i,
    dstRe: /(?:\bSEM\b|\bSEO\b|搜索|关键词|词包|词表|卡位|首屏|下拉词)/i,
    label: '搜索SEO/SEM卡位策略',
  },
  {
    id: 'SKU_SELLING_POINT_VS_NICKNAME',
    srcRe: /(?:基础款|高价款|旗舰款|主推款|核心卖点拆解|[A-Z]\+系列|[A-Z]系列.*系列)/i,
    dstRe: /(?:卖点|产品|单品|货盘|系列|日用|夜用|日瓶|夜瓶|双仓|配方|成分|矩阵|SKU)/i,
    forbidPureNicknameHijackRe: /\bNickname\b|昵称比选|三套昵称/i,
    label: '单品/系列核心卖点拆解',
  },
];

/**
 * Detect whether M1 hijacked a borrowed mother slide's core content duty (`sourceTitle` / `diagramLabels`)
 * by stuffing an unrelated new Brief topic into it instead of splicing a dedicated donor slide.
 */
export function detectBorrowedDutyHijack(borrowedFrom = {}, targetPage = {}) {
  if (!borrowedFrom || typeof borrowedFrom !== 'object') return { hijacked: false };
  const mode = String(borrowedFrom.borrowMode || '').trim();
  if (!mode || mode === 'original' || mode === 'title_rhythm' || mode === 'direct_reuse') {
    return { hijacked: false };
  }
  const srcText = [
    borrowedFrom.sourceTitle || '',
    borrowedFrom.sourceSummary || '',
    borrowedFrom.diagramLabels || '',
  ].join(' ').trim();
  if (!srcText) return { hijacked: false };

  const nodeTexts = Array.isArray(targetPage?.onSlideNodes)
    ? targetPage.onSlideNodes.map((n) => (typeof n === 'string' ? n : JSON.stringify(n || ''))).join(' ')
    : '';
  const dstTitleAndCore = [
    targetPage?.title || '',
    targetPage?.coreMessage || targetPage?.keyMessage || '',
    ...(Array.isArray(targetPage?.keywords) ? targetPage.keywords : []),
    ...(Array.isArray(targetPage?.hardEntities) ? targetPage.hardEntities : []),
  ].join(' ');
  const dstFull = `${dstTitleAndCore} ${nodeTexts}`;

  for (const rule of BORROWED_DUTY_RULES) {
    if (!rule.srcRe.test(srcText)) continue;
    if (rule.forbidPureNicknameHijackRe && rule.forbidPureNicknameHijackRe.test(dstTitleAndCore) && !/卖点拆解/.test(dstTitleAndCore)) {
      return {
        hijacked: true,
        ruleId: rule.id,
        expectedDuty: rule.label,
        sourceTitle: borrowedFrom.sourceTitle || srcText.slice(0, 48),
      };
    }
    if (!rule.dstRe.test(dstFull)) {
      return {
        hijacked: true,
        ruleId: rule.id,
        expectedDuty: rule.label,
        sourceTitle: borrowedFrom.sourceTitle || srcText.slice(0, 48),
      };
    }
  }
  return { hijacked: false };
}
