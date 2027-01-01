/**
 * Shared Cross-Slide Consistency Audit (`TOC_SECTION_DRIFT` & `METRICS_LEDGER_CONFLICT`) (v1.0.0).
 * Used independently by both `m1-strategy` and `m3-capsule` with zero cross-module coupling.
 */

import { isAppendixPage } from '../../../pptx-core/index.mjs';

function extractTitleKeywords(title) {
  const cleaned = String(title || '')
    .replace(/^(?:part|section|chapter|第[一二三四五六七八九十\d]+[章节部分]|0?\d+[.\s、:-]+)\s*/i, '')
    .trim();
  if (!cleaned) return [];
  const tokens = cleaned
    .split(/[\s/|｜·•,，、:：;；—–\-()（）【】[\]]+/)
    .map((t) => t.trim())
    .filter((t) => {
      if (!t) return false;
      if (/^[\u4e00-\u9fff]+$/.test(t)) return t.length >= 2;
      return t.length >= 3;
    });
  return tokens.length > 0 ? tokens : (cleaned.length >= 2 ? [cleaned] : []);
}

function normalizeMetricValue(val) {
  return String(val || '').replace(/[\s,，]+/g, '').toLowerCase();
}

const COUNT_UNIT_NORMALIZE = Object.freeze({
  '人': 'person',
  '名': 'person',
  '位': 'person',
  '桌': 'table_seat',
  '组': 'group',
  '队': 'group',
  '场': 'session',
  '轮': 'round',
  '套': 'set',
  '份': 'copy',
  '家': 'store',
  '台': 'unit_device',
  '个': 'item',
  '项': 'item',
  '款': 'sku',
  '篇': 'post',
  '支': 'clip',
  '条': 'entry',
  '页': 'page',
});

const METRIC_UNIT_PATTERN = '%|亿元|亿|万元|万|千元|千|百元|百|元|RMB|USD|CNY|K|M|B|倍|小时|分钟|hrs?|min|天|个月|年|人|名|位|桌|组|队|场|轮|套|份|家|台|个|项|款|篇|支|条|页';

function parseMetricQuantity(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const cleaned = s.replace(/[,，\s]+/g, '');
  const m = cleaned.match(new RegExp(`^(?:(?:RMB|USD|CNY|¥|￥|\\$)\\s*)?(\\d+(?:\\.\\d+)?)\\s*(${METRIC_UNIT_PATTERN})?$`, 'i'));
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return null;
  const unitRaw = m[2] || '';
  const unitLower = unitRaw.toLowerCase();

  if (unitRaw === '%') {
    return { kind: 'pct', canonicalValue: num, unit: '%', raw: s };
  }
  if (unitRaw === '倍') {
    return { kind: 'mult', canonicalValue: num, unit: '倍', raw: s };
  }
  if (unitRaw === '年') {
    if (Number.isInteger(num) && num >= 1900 && num <= 2100) {
      return { kind: 'calendar_year', canonicalValue: num, unit: '年', raw: s };
    }
    return { kind: 'duration', canonicalValue: num * 365 * 24 * 60, unit: '年', raw: s };
  }
  if (unitRaw === '个月') {
    return { kind: 'duration', canonicalValue: num * 30 * 24 * 60, unit: '个月', raw: s };
  }
  if (unitRaw === '天') {
    return { kind: 'duration', canonicalValue: num * 24 * 60, unit: '天', raw: s };
  }
  if (unitRaw === '小时' || unitLower === 'hr' || unitLower === 'hrs') {
    return { kind: 'duration', canonicalValue: num * 60, unit: '小时', raw: s };
  }
  if (unitRaw === '分钟' || unitLower === 'min') {
    return { kind: 'duration', canonicalValue: num, unit: '分钟', raw: s };
  }
  if (Object.prototype.hasOwnProperty.call(COUNT_UNIT_NORMALIZE, unitRaw)) {
    return { kind: `count:${COUNT_UNIT_NORMALIZE[unitRaw]}`, canonicalValue: num, unit: unitRaw, raw: s };
  }
  const AMOUNT_MULT = {
    '亿': 1e8,
    '亿元': 1e8,
    '万': 1e4,
    '万元': 1e4,
    '千': 1e3,
    '千元': 1e3,
    'k': 1e3,
    '百': 1e2,
    '百元': 1e2,
    'm': 1e6,
    'b': 1e9,
    '元': 1,
    'rmb': 1,
    'usd': 1,
    'cny': 1,
  };
  if (unitLower && Object.prototype.hasOwnProperty.call(AMOUNT_MULT, unitLower)) {
    return { kind: 'amount', canonicalValue: num * AMOUNT_MULT[unitLower], unit: unitRaw, raw: s };
  }
  if (/^(?:RMB|USD|CNY|¥|￥|\$)/i.test(cleaned)) {
    return { kind: 'amount', canonicalValue: num, unit: '', raw: s };
  }
  return { kind: 'bare', canonicalValue: num, unit: '', raw: s };
}

const COUNTER_CLASSIFIER_RE = /^\s*(?:大|个|项|条|类|种|波|步|阶段|维度|渠道|平台|核心)/;
const CLOCK_TIME_RE = /\b\d{1,2}:\d{2}\b/;
const METRIC_STEM_SUFFIX_RE = /(?:时长|人数|数量|金额|比例|规模|预算)$/;

/**
 * Extract all structured `(canonicalValue, kind)` tuples from a composite multi-number `metricsLedger` value
 * (e.g. `"180 人同步扫码，2 轮正式赛（每轮 30 秒）"` -> `[180 person, 2 round, 30 s]`) without weakening validation (ADR-035).
 */
function extractAllMetricQuantities(raw) {
  const s = String(raw || '');
  if (!s) return [];
  const out = [];
  const re = new RegExp(`(?:(?:RMB|USD|CNY|¥|￥|\\$)\\s*)?(\\d+(?:\\.\\d+)?)\\s*(${METRIC_UNIT_PATTERN})?`, 'gi');
  let m;
  while ((m = re.exec(s)) !== null) {
    const before = s.slice(Math.max(0, m.index - 1), m.index);
    const after = s.slice(m.index + m[0].length);
    if (before === ':' || /^:\d{2}/.test(after)) continue; // skip HH:MM clock times
    const parsed = parseMetricQuantity(m[0]);
    if (parsed) out.push(parsed);
  }
  return out;
}

export function runCrossSlideAudit({ slides = [], metricsLedger = null }) {
  const tocDrift = [];
  const metricsConflicts = [];

  const tocSlides = slides.filter((s) => {
    const pt = String(s.pageType || '').toLowerCase();
    return pt === 'toc' || pt === 'agenda' || pt === '目录';
  });
  const sectionSlides = slides.filter((s) => {
    if (isAppendixPage(s)) return false;
    const pt = String(s.pageType || '').toLowerCase();
    return pt === 'section' || pt === '章节过渡' || pt === '过渡页';
  });

  if (tocSlides.length > 0 && sectionSlides.length > 0) {
    const tocCombinedText = tocSlides.map((s) => `${s.title || ''} ${s.text || ''}`).join('\n').toLowerCase();
    // Bidirectional containment (ADR-046): also allow abbreviated TOC labels (>=3 CJK or >=4 Latin chars) contained in section titles
    const tocSegments = [...new Set(
      tocSlides
        .flatMap((s) => `${s.title || ''}\n${s.text || ''}`.split(/[\n/|｜·•,，、:：;；—–\-()（）【】[\]]+/))
        .map((seg) => seg.replace(/^(?:part|section|chapter|第[一二三四五六七八九十\d]+[章节部分]|0?\d+[.\s、:-]*)\s*/i, '').trim().toLowerCase())
        .filter((seg) => (/^[\u4e00-\u9fff]+$/.test(seg) ? seg.length >= 3 : seg.length >= 4)),
    )];
    const SUBSECTION_NUMBER_TITLE_RE = /^\s*(?:0?\d+\.\d+\b|（[一二三四五六七八九十\d]+）|\(\d+\))/;
    for (const sec of sectionSlides) {
      // ADR-078: Secondary sub-chapter transition slides (sectionLevel === 2, numbered 1.1/1.2 sub-sections,
      // or explicit subsection dividers whose parent section already appears in TOC) never trigger TOC_SECTION_DRIFT.
      if (Number(sec.sectionLevel) === 2 || SUBSECTION_NUMBER_TITLE_RE.test(String(sec.title || ''))) {
        continue;
      }
      if (sec.subsection && sec.section && String(sec.title || '').trim() !== String(sec.section || '').trim()) {
        const parentKws = extractTitleKeywords(sec.section);
        const parentInToc = parentKws.some((kw) => tocCombinedText.includes(kw.toLowerCase()))
          || tocSegments.some((seg) => String(sec.section).toLowerCase().includes(seg));
        if (parentInToc) continue;
      }
      const rawSec = `${sec.title || ''} ${sec.text || ''}`.toLowerCase();
      const keywords = extractTitleKeywords(sec.title || sec.text || '');
      if (keywords.length === 0) continue;
      const forwardMatch = keywords.some((kw) => tocCombinedText.includes(kw.toLowerCase()));
      const reverseMatch = !forwardMatch && tocSegments.some((seg) => rawSec.includes(seg));
      if (!forwardMatch && !reverseMatch) {
        tocDrift.push({
          code: 'TOC_SECTION_DRIFT',
          severity: 'warn',
          sectionPageId: sec.pageId,
          sectionTitle: sec.title || '',
          expectedKeywords: keywords,
          message: `目录页未匹配章节页 "${sec.pageId}" 的核心关键词 (${keywords.join(' / ')})`,
        });
      }
    }
  }

  if (metricsLedger && typeof metricsLedger === 'object' && !Array.isArray(metricsLedger)) {
    const entries = Object.entries(metricsLedger).filter(
      ([k, v]) => (typeof v === 'string' || typeof v === 'number') && String(k).trim() && String(v).trim(),
    );
    for (const slide of slides) {
      const text = String(slide.text || '');
      if (!text) continue;
      const reportedOnSlide = new Set();
      for (const [metricName, expectedRaw] of entries) {
        const expectedNorm = normalizeMetricValue(expectedRaw);
        const expectedQty = parseMetricQuantity(expectedRaw);
        const expectedQuantities = expectedQty ? [expectedQty] : extractAllMetricQuantities(expectedRaw);
        const expectedIsClock = CLOCK_TIME_RE.test(String(expectedRaw));

        const searchSpecs = [{ term: metricName, strictSameDimension: false, maxGap: 16 }];
        // Safe stem match (ADR-035): only when stripping a trailing qualifier leaves >=3 CJK chars AND expected has a typed unit
        const strippedStem = metricName.replace(METRIC_STEM_SUFFIX_RE, '').trim();
        if (
          strippedStem !== metricName &&
          /^[\u4e00-\u9fff]{3,}$/.test(strippedStem) &&
          expectedQty &&
          expectedQty.kind !== 'bare'
        ) {
          searchSpecs.push({ term: strippedStem, strictSameDimension: true, maxGap: 10 });
        }

        for (const spec of searchSpecs) {
          const escaped = spec.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const re = new RegExp(`${escaped}[^\\d\\n]{0,${spec.maxGap}}(\\d+(?:[.,]\\d+)?\\s*(?:${METRIC_UNIT_PATTERN})?)`, 'gi');
          let m;
          while ((m = re.exec(text)) !== null) {
            const foundRaw = String(m[1] || '').trim();
            const foundNorm = normalizeMetricValue(foundRaw);
            if (!foundNorm) continue;
            const afterMatch = text.slice(m.index + m[0].length);
            const numStartIdx = m.index + m[0].lastIndexOf(m[1]);
            const charBeforeNum = numStartIdx > 0 ? text[numStartIdx - 1] : '';
            // Skip clock timestamps like `20:40` (ADR-035) unless expected value itself is a clock time
            if (!expectedIsClock && (charBeforeNum === ':' || /^:\d{2}/.test(afterMatch))) continue;

            const foundQty = parseMetricQuantity(foundRaw);
            if (spec.strictSameDimension) {
              if (!foundQty || !expectedQty || foundQty.kind !== expectedQty.kind) continue;
            }

            if (expectedQty && foundQty) {
              if (foundQty.kind === 'calendar_year' && expectedQty.kind !== 'calendar_year') continue;
              if (foundQty.kind === 'bare' && expectedQty.kind !== 'bare' && COUNTER_CLASSIFIER_RE.test(afterMatch)) continue;
              if (expectedQty.kind.startsWith('count:') && foundQty.kind.startsWith('count:') && expectedQty.kind !== foundQty.kind) continue;

              const isSameDimension =
                foundQty.kind === expectedQty.kind ||
                (foundQty.kind === 'bare' && expectedQty.kind === 'bare');
              if (isSameDimension) {
                const tol = Math.max(1e-6, Math.abs(expectedQty.canonicalValue) * 1e-4);
                if (Math.abs(foundQty.canonicalValue - expectedQty.canonicalValue) <= tol) {
                  continue;
                }
              }
            } else if (!expectedQty && foundQty && expectedQuantities.length > 0) {
              if (foundQty.kind === 'calendar_year') continue;
              if (foundQty.kind === 'bare') {
                // In composite multi-unit ledgers, ignore bare un-unitized digits (e.g. step numbers or neighboring tokens) unless ledger has bare numbers
                const bareTargets = expectedQuantities.filter((q) => q.kind === 'bare');
                if (bareTargets.length === 0) continue;
                if (bareTargets.some((q) => Math.abs(foundQty.canonicalValue - q.canonicalValue) <= Math.max(1e-6, Math.abs(q.canonicalValue) * 1e-4))) {
                  continue;
                }
              } else {
                const sameDimTargets = expectedQuantities.filter((q) => q.kind === foundQty.kind);
                if (sameDimTargets.length === 0) continue; // Different unit dimension in composite sentence -> not a conflict
                if (sameDimTargets.some((q) => Math.abs(foundQty.canonicalValue - q.canonicalValue) <= Math.max(1e-6, Math.abs(q.canonicalValue) * 1e-4))) {
                  continue;
                }
              }
            } else if (foundNorm === expectedNorm || expectedNorm.includes(foundNorm) || foundNorm.includes(expectedNorm)) {
              continue;
            }

            const dedupeKey = `${slide.pageId}|${metricName}|${foundNorm}`;
            if (reportedOnSlide.has(dedupeKey)) continue;
            reportedOnSlide.add(dedupeKey);

            metricsConflicts.push({
              code: 'METRICS_LEDGER_CONFLICT',
              severity: 'error',
              pageId: slide.pageId,
              metric: metricName,
              expectedValue: String(expectedRaw),
              foundValue: foundRaw,
              snippet: m[0],
              message: `页 "${slide.pageId}" 中指标「${metricName}」数值 "${foundRaw}" 与 metricsLedger 基准值 "${expectedRaw}" 冲突`,
            });
          }
        }
      }
    }
  }

  return {
    ok: tocDrift.length === 0 && metricsConflicts.length === 0,
    tocDrift,
    metricsConflicts,
    issues: [...tocDrift, ...metricsConflicts],
  };
}
