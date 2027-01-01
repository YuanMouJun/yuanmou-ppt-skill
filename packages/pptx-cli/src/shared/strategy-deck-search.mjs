/**
 * Pure-Text Read-Only Reference Deck Strategy Search (`shared/strategy-deck-search.mjs`).
 *
 * Strictly scoped for M1 Strategy Director (ADR-008):
 *   - Dynamically imports `node:sqlite` ONLY when invoked (zero overhead for validate-plan / audit-gaps).
 *   - Reads ONLY pure-text strategy metadata (`full_sha256`, `file_name`, `physical_page`,
 *     `content_page_id`, `page_type`, `business_purpose`, `business_topic`, `raw_title`, `logic`).
 *   - NEVER reads visual/aesthetic columns (`aesthetic_tier`, `raw_visual`, `tone_chrome`, `layout`),
 *     NEVER triggers preview downloads, and NEVER imports `m2-provider`.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readZip, parseXml, findAll, getTextContent, utf8Decode } from '../../../pptx-core/index.mjs';
import { hasMountedCustomProvider, isPublicTrialDisabled, isPublicTrialForced, resolveCustomProviderPaths, resolveDefaultDbPath, syncPublicTrialIndex } from './public-trial.mjs';
import { detectScenario, scoreDeckScenarioDominance } from './scenario-taxonomy.mjs';
import { CLIENT_SPECIFIC_DIRECT_REUSE_RE, extractDeckCampaignYear, parseBriefDualChannels } from './governance-rules.mjs';
import {
  clientWantsPlatformMediaSalesKit,
  detectIndustryVertical,
  isCrossVerticalSceneClash,
  scoreIndustryVerticalAffinity,
} from './industry-vertical.mjs';

const execFileAsync = promisify(execFile);

async function resolveStrategyDbPath(explicitPath, forcePublicTrial = false) {
  const effectiveForceTrial = isPublicTrialForced(forcePublicTrial);
  const info = resolveDefaultDbPath({
    explicitDb: explicitPath,
    hasCustomProvider: effectiveForceTrial ? false : hasMountedCustomProvider(import.meta.url),
    forcePublicTrial: effectiveForceTrial,
  });
  if (info.isPublicTrial && !isPublicTrialDisabled()) {
    try {
      await syncPublicTrialIndex({ localDbPath: info.dbPath });
    } catch {
      // fall through so caller gets clean file-not-found or offline signal
    }
  }
  return info.dbPath;
}

const GENERIC_STRATEGY_STOPWORDS = new Set([
  '方案', '策划', '策划案', '规划', '报告', '项目', '内容', '通用', '模板', '介绍',
  '活动方案', '策划方案', '执行方案', '工作方案', '营销', '推广', '全案', 'ppt', 'pptx', 'pdf',
]);

const CONCISE_METHODOLOGY_TOKEN_RE = /^(?:kfs|fs|kol|koc|kos|a1-a5|a1|a2|a3|a4|a5|swot|okr|kpi|roi|cid|seo|sem|spu|sku|4p|4c|stp|aida|aisas|5a|o2o|dtm|b2b|b2c|dtc|nickname|反漏斗|人群流转|赛马)$/i;

/**
 * ADR-080: Dual-Track Business-Intent Expansion (soft weight 0.62).
 * Preserves concise methodologies (like KFS) intact at top weight while co-retrieving underlying
 * business-goal chapters (e.g. "站内外的投放和生意转化路径" -> 前后链 / 进店 / 闭环 / 外溢 / CID / 小红盟)
 * across pure-business columns (`raw_title + business_purpose + business_topic + diagram_labels`).
 */
const BUSINESS_INTENT_EXPANSIONS = [
  {
    trigger: /站内外|生意转化|转化路径|转化闭环|电商闭环|引流进店|投流转化|商业转化|成交链路/i,
    synonyms: ['前后链', '营销前后链', '进店', '闭环', '外溢', '商销', 'CID', '小红盟'],
  },
  {
    trigger: /人群流转|人群资产|人群运营|人群破圈|分层触达/i,
    synonyms: ['A1-A5', '反漏斗', '人群匹配', '核心人群', '决策路径'],
  },
  {
    trigger: /口碑排雷|负面舆情|搜评|信任背书|搜索拦截/i,
    synonyms: ['洗屏', 'SEO', '评论区', '舆情', '话术'],
  },
  {
    trigger: /卖点转译|人话翻译|沟通策略|心智占领/i,
    synonyms: ['买点', 'Nickname', '价值主张', '核心卖点'],
  },
];

/**
 * Tokenize strategy query into weighted exact tokens + concise methodology boost + soft business-intent synonyms + CJK bigrams (ADR-063 / ADR-080).
 * @returns {Array<{ term: string, lower: string, weight: number, isPrimary?: boolean }>}
 */
function tokenizeStrategyQueryWeighted(query) {
  const cleaned = String(query || '')
    .replace(/[，。、；：！？（）()【】\[\]\/|·—_+]+/g, ' ')
    .trim();
  if (!cleaned) return [];
  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  /** @type {Map<string, { term: string, lower: string, weight: number, isPrimary: boolean }>} */
  const map = new Map();
  const add = (tok, weight, isPrimary = false) => {
    const low = String(tok || '').trim().toLowerCase();
    if (!low || GENERIC_STRATEGY_STOPWORDS.has(low)) return;
    const prev = map.get(low);
    if (!prev || weight > prev.weight) {
      map.set(low, { term: tok, lower: low, weight, isPrimary: Boolean(isPrimary || prev?.isPrimary) });
    } else if (isPrimary && !prev.isPrimary) {
      prev.isPrimary = true;
    }
  };
  for (const tok of rawTokens) {
    const isConciseMethod = CONCISE_METHODOLOGY_TOKEN_RE.test(tok);
    add(tok, isConciseMethod ? 1.15 : 1.0, true);
    for (const cjkRun of tok.match(/[\u4e00-\u9fff]{4,}/g) || []) {
      if (cjkRun !== tok) add(cjkRun, 0.88, true);
      for (let i = 0; i <= cjkRun.length - 2; i += 1) {
        add(cjkRun.slice(i, i + 2), 0.45, false);
      }
    }
  }
  for (const grp of BUSINESS_INTENT_EXPANSIONS) {
    if (grp.trigger.test(cleaned)) {
      for (const syn of grp.synonyms) add(syn, 0.62, false);
    }
  }
  if (map.size === 0) {
    for (const tok of rawTokens) {
      const low = tok.toLowerCase();
      if (low && !map.has(low)) map.set(low, { term: tok, lower: low, weight: 1.0, isPrimary: true });
    }
  }
  return Array.from(map.values()).slice(0, 32);
}

const DECK_KIND_GUIDE_RE = /(?<!沟)通案|^小红书[：:]|(?:双11|双十一|618|大促)打法|全要素工具|工具包|工具产品介绍|选品测品工具|分享会|获奖案例|案例集|种草大赏|直播脚本|(?:行业|垂直行业|美妆|母婴|本地生活)[^/\\]{0,8}(?:解决方案|机会点)|新版图|刊例|白皮书|蓝皮书|绿皮书|全指南|投放指南|种草指南|运营指南|操作说明|全景手册|营销手册|产品介绍方案|赋能专场|方法论|学习季|破万[“"]?卷|还能[“"]?卷|怎么[做投玩]|如何[做投玩]|指南(?=\.|_|$)/i;
const DECK_KIND_BRIEF_RE = /(?<![a-z])brief(?![a-z])/i;
const DECK_KIND_REPORT_RE = /结案|复盘报告|结案报告|月报|周报|季报|年报|述职|\bfinal[\s_-]*report\b|\bwrap[\s_-]*up\b/i;
const DECK_KIND_PROFILE_RE = /公司简介|企业简介|品牌简介|机构简介|业务简介|公司介绍|企业介绍|招商合作|招商加盟|(?<![a-z])bp(?=\b|_|\.)/i;
const DECK_KIND_TRAINING_RE = /课件|培训|训练营|答疑专场|讲义|教程|公开课/i;
const DECK_KIND_CONTEST_RE = /大赛|两会合作|市集合作|校园[^/\\]{0,8}节|招商大会/i;
const PROPOSAL_SCENARIO_IDS = new Set(['seeding', 'pitch', 'product', 'event']);

function stripBracketTags(fileName) {
  return String(fileName || '').replace(/【[^】]*】|\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
}

function classifyDeckKindFromFileName(fileName) {
  const fn = String(fileName || '').trim();
  if (!fn) return 'unknown';
  if (DECK_KIND_CONTEST_RE.test(fn)) return 'contest';
  if (DECK_KIND_TRAINING_RE.test(fn)) return 'training';
  if (DECK_KIND_REPORT_RE.test(fn)) return 'report';
  if (DECK_KIND_PROFILE_RE.test(fn)) return 'profile';
  if (DECK_KIND_BRIEF_RE.test(fn)) return 'brief';
  if (DECK_KIND_GUIDE_RE.test(fn)) return 'guide';
  return 'proposal';
}

function detectSourceFormat(fileName) {
  const fn = String(fileName || '').trim();
  if (/\.pptx$/i.test(fn)) return 'pptx';
  if (/\.pdf$/i.test(fn)) return 'pdf';
  return null;
}

/**
 * Scenario-aware soft document-kind adjustment (ADR-063 / ADR-065).
 * Never hard-deletes non-proposals; never penalizes data/corporate/training/English decks or anonymous trial clusters.
 */
function computeDeckKindAdjustment(kind, detectedScenarioId, rawQuery, explicitDeckKind, totalPages) {
  const dk = String(explicitDeckKind || 'auto').trim().toLowerCase();
  if (dk === 'any' || kind === 'unknown') return 0;
  const q = String(rawQuery || '').toLowerCase();
  const queryWantsGuide = /指南|通案|刊例|白皮书|方法论|产品介绍|全景手册|千帆|聚光平台|工具包|打法/.test(q);
  const queryWantsReport = /结案|复盘|月报|周报|季报|年报/.test(q);
  const queryWantsProfile = /公司介绍|企业介绍|公司简介|企业简介|品牌简介|招商合作|bp/.test(q);
  const queryWantsTraining = /课件|培训|训练营|教程|答疑/.test(q);
  const queryWantsBrief = /\bbrief\b/i.test(q);

  if (dk === 'guide') {
    if (kind === 'guide') return 26;
    if (kind === 'contest' || kind === 'profile') return -24;
    return -8;
  }
  if (dk === 'report') {
    if (kind === 'report') return 26;
    if (kind === 'contest' || kind === 'guide') return -24;
    return -8;
  }
  const applyProposalPreference = dk === 'proposal' || (dk === 'auto' && PROPOSAL_SCENARIO_IDS.has(String(detectedScenarioId || '')));
  if (!applyProposalPreference) return 0;

  let adj = 0;
  if (kind === 'guide' && !queryWantsGuide) adj = -42;
  else if (kind === 'brief' && !queryWantsBrief) adj = -34;
  else if (kind === 'contest') adj = -44;
  else if (kind === 'training' && !queryWantsTraining) adj = -34;
  else if (kind === 'report' && !queryWantsReport) adj = -28;
  else if (kind === 'profile' && !queryWantsProfile) adj = -26;
  else if (kind === 'proposal') adj = 10;

  if (kind !== 'proposal' && totalPages > 120) adj -= 12;
  return adj;
}

function inspectStrategySchema(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((r) => String(r.name));
  const tableName = tables.includes('pages') ? 'pages' : (tables.includes('slides') ? 'slides' : null);
  if (!tableName) return null;
  const cols = new Set(db.prepare(`PRAGMA table_info(${tableName})`).all().map((r) => String(r.name)));
  const idCol = cols.has('content_page_id') ? 'content_page_id' : (cols.has('slide_id') ? 'slide_id' : 'page_key');
  const deckHashCol = cols.has('full_sha256')
    ? 'full_sha256'
    : (cols.has('deck_hash') ? 'deck_hash' : (cols.has('deck_cluster_id') ? 'deck_cluster_id' : null));
  const pageSeqCol = cols.has('physical_page') ? 'physical_page' : (cols.has('page_seq') ? 'page_seq' : null);
  let sourceRecordsHashCol = null;
  if (tables.includes('source_records')) {
    try {
      const srCols = new Set(db.prepare('PRAGMA table_info(source_records)').all().map((r) => String(r.name)));
      if (srCols.has('source_file_id')) {
        if (srCols.has('source_sha256')) sourceRecordsHashCol = 'source_sha256';
        else if (srCols.has('full_sha256')) sourceRecordsHashCol = 'full_sha256';
      }
    } catch { /* ignore */ }
  }
  return {
    tableName,
    idCol,
    deckHashCol,
    pageSeqCol,
    isAnonymousCluster: deckHashCol === 'deck_cluster_id',
    hasFileName: cols.has('file_name'),
    hasPhysicalPage: Boolean(pageSeqCol),
    hasPageType: cols.has('page_type'),
    hasBusinessPurpose: cols.has('business_purpose'),
    hasBusinessTopic: cols.has('business_topic'),
    hasRawTitle: cols.has('raw_title'),
    hasLogic: cols.has('logic'),
    hasArchetype: cols.has('archetype'),
    hasRawLayout: cols.has('raw_layout'),
    hasTextSlots: cols.has('text_slots'),
    hasImageSlots: cols.has('image_slots'),
    hasStageCount: cols.has('stage_count'),
    hasDiagramFamily: cols.has('diagram_family'),
    hasDiagramLabels: cols.has('diagram_labels'),
    hasPageStatus: cols.has('page_status'),
    hasFts5: tables.includes('pages_fts'),
    hasDecksTable: tables.includes('decks'),
    hasSourceRecordsFileId: Boolean(sourceRecordsHashCol),
    sourceRecordsHashCol,
  };
}

/**
 * Pure-text search across complete historical decks in SQLite (zero visual fields, zero previews, zero `pages_fts`/`search_text`).
 * ADR-020 + ADR-063:
 *   - Single-pass full-library pure-text aggregation with deck-level IDF weighting & `hit_pages / sqrt(total_pages)` length normalization.
 *   - Scenario-aware soft document-kind scoring (`--deck-kind auto|proposal|guide|report|any`, zero cross-scenario friendly fire).
 *   - Supports `mode: 'decks'` (full reference decks) and `mode: 'segments'` (1–4p contiguous module page segments).
 */
export async function searchReferenceDecksPureText(dbPath, {
  query = '',
  topic = null,
  scenario = null,
  minPages = 4,
  limit = 8,
  forcePublicTrial = false,
  mode = 'decks',
  deckKind = 'auto',
  maxSegmentPages = 6,
  briefPath = null,
  autoBrief = true,
} = {}) {
  const effectiveDbPath = await resolveStrategyDbPath(dbPath, forcePublicTrial);
  if (!effectiveDbPath || !existsSync(effectiveDbPath)) {
    throw new Error(`SQLite database not found: ${effectiveDbPath}`);
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(effectiveDbPath, { open: true, readOnly: true });
  try {
    const schema = inspectStrategySchema(db);
    const rawMode = String(mode || 'decks').trim().toLowerCase();
    const effectiveMode = (rawMode === 'segments' || rawMode === 'segment')
      ? 'segments'
      : ((rawMode === 'pages' || rawMode === 'page' || rawMode === 'backfill') ? 'pages' : 'decks');
    if (!schema || !schema.deckHashCol) {
      return {
        ok: true,
        mode: effectiveMode === 'segments' ? 'pure-text-segments' : (effectiveMode === 'pages' ? 'pure-text-pages' : 'pure-text-strategy'),
        deckGroupingSupported: false,
        reason: 'INDEX_WITHOUT_DECK_GROUPING',
        totalDecksMatched: 0,
        ...(effectiveMode === 'segments' ? { totalSegmentsMatched: 0, segments: [] } : {}),
        ...(effectiveMode === 'pages' ? { totalPagesMatched: 0, pages: [] } : {}),
        decks: [],
      };
    }

    const rawQueryCombined = [query, topic].filter(Boolean).join(' ');
    const weightedTerms = tokenizeStrategyQueryWeighted(rawQueryCombined);
    // ADR-081 Source 1: When searching full mother decks (`mode === 'decks'`), automatically augment short queries
    // with high-signal product sub-category & `pitchQuestions` anchor terms from `YuanMouPPT/brief.md` (strictly
    // excluding `creativeGuardrails` lines) so sub-category-matched deep pitch proposals rank above shallow generic decks.
    if (effectiveMode === 'decks' && autoBrief) {
      const candidateBrief = briefPath
        ? path.resolve(String(briefPath))
        : (existsSync(path.resolve('YuanMouPPT/brief.md')) ? path.resolve('YuanMouPPT/brief.md') : null);
      if (candidateBrief && existsSync(candidateBrief)) {
        try {
          const { pitchQuestions, pitchBodyText } = parseBriefDualChannels(readFileSync(candidateBrief, 'utf8'));
          const briefProbe = `${pitchQuestions.join(' ')} ${pitchBodyText.slice(0, 900)}`;
          const existingLow = new Set(weightedTerms.map((t) => t.lower));
          const briefTokens = tokenizeStrategyQueryWeighted(briefProbe)
            .filter((bt) => bt.isPrimary && bt.lower.length >= 2 && !existingLow.has(bt.lower))
            .slice(0, 10);
          for (const bt of briefTokens) {
            weightedTerms.push({ term: bt.term, lower: bt.lower, weight: 0.58, isPrimary: true, fromBrief: true });
            existingLow.add(bt.lower);
          }
        } catch { /* non-fatal */ }
      }
    }
    const tbl = schema.tableName;
    const dh = schema.deckHashCol;
    const statusClause = schema.hasPageStatus ? "(page_status IS NULL OR page_status NOT LIKE '受阻%')" : '1=1';

    const selectCols = [
      `${dh} AS deck_hash`,
      `${schema.idCol} AS content_page_id`,
      schema.hasFileName ? 'file_name' : "'' AS file_name",
      schema.pageSeqCol ? `${schema.pageSeqCol} AS physical_page` : 'NULL AS physical_page',
      schema.hasPageType ? 'page_type' : "NULL AS page_type",
      schema.hasBusinessPurpose ? 'business_purpose' : "NULL AS business_purpose",
      schema.hasBusinessTopic ? 'business_topic' : "NULL AS business_topic",
      schema.hasRawTitle ? 'raw_title' : "NULL AS raw_title",
      schema.hasDiagramLabels ? 'diagram_labels' : "NULL AS diagram_labels",
      schema.hasLogic ? 'logic' : "NULL AS logic",
      ...(effectiveMode === 'pages'
        ? [
            schema.hasArchetype ? 'archetype' : 'NULL AS archetype',
            schema.hasTextSlots ? 'text_slots' : 'NULL AS text_slots',
            schema.hasImageSlots ? 'image_slots' : 'NULL AS image_slots',
            schema.hasStageCount ? 'stage_count' : 'NULL AS stage_count',
            schema.hasDiagramFamily ? 'diagram_family' : 'NULL AS diagram_family',
          ]
        : []),
    ].join(', ');

    const detectedScenario = detectScenario(rawQueryCombined, scenario);
    const detectedVertical = detectIndustryVertical(rawQueryCombined, { isDeckProbe: true, minHits: 1 });
    const wantsMediaKit = clientWantsPlatformMediaSalesKit(rawQueryCombined);
    const minPagesNum = effectiveMode === 'pages'
      ? 1
      : (effectiveMode === 'segments' ? Math.max(1, Math.min(2, Number(minPages) || 2)) : Math.max(1, Number(minPages) || 4));
    const topicLower = topic ? String(topic).trim().toLowerCase() : null;

    /** @type {Map<string, any>} */
    const byDeck = new Map();
    /** @type {Map<string, number>} */
    const termDeckFreq = new Map();

    // ADR-080: Fast millisecond pure-business `decks` table scan when searching full decks (`mode === 'decks'`).
    // Guarantees 100% physical isolation from all visual/layout/defect columns (`local_graphics`, `raw_layout`, `restore_note`).
    if (effectiveMode === 'decks' && schema.hasDecksTable) {
      const deckRows = db
        .prepare('SELECT deck_hash, file_name, source_format, deck_kind, deck_vertical, total_pages, chapter_count, pitch_pillars, topics_summary, purposes_summary, chapters_json, pages_business_json FROM decks WHERE total_pages >= ?')
        .all(minPagesNum);
      for (const dr of deckRows) {
        const hash = String(dr.deck_hash);
        const fileName = dr.file_name ? String(dr.file_name) : '';
        const fnLow = stripBracketTags(fileName).toLowerCase();
        const fileTermsHit = new Set();
        for (const wt of weightedTerms) {
          if (fnLow.includes(wt.lower)) fileTermsHit.add(wt.lower);
        }
        let bizPages = [];
        try { bizPages = JSON.parse(String(dr.pages_business_json || '[]')); } catch { bizPages = []; }
        let preChapters = null;
        try { preChapters = JSON.parse(String(dr.chapters_json || '[]')); } catch { preChapters = null; }
        let prePillars = null;
        try { prePillars = JSON.parse(String(dr.pitch_pillars || '[]')); } catch { prePillars = null; }
        const topicsList = String(dr.topics_summary || '').split('||').filter(Boolean);
        const purposesList = String(dr.purposes_summary || '').split('||').filter(Boolean);
        const pageTermsHit = new Map();
        const matchedPages = [];
        const allPagesSample = [];
        for (const bp of bizPages) {
          const pageHay = [bp.title, bp.topic, bp.purpose, bp.labels].filter(Boolean).join(' ').toLowerCase();
          let rowTermWeight = 0;
          const rowHitTerms = [];
          for (const wt of weightedTerms) {
            if (pageHay.includes(wt.lower)) {
              rowTermWeight += wt.weight;
              rowHitTerms.push(wt.lower);
              pageTermsHit.set(wt.lower, (pageTermsHit.get(wt.lower) || 0) + 1);
            }
          }
          const pageEntry = {
            physicalPage: bp.p ?? null,
            contentPageId: String(bp.id || ''),
            pageType: bp.t ?? null,
            businessPurpose: bp.purpose ?? null,
            rawTitle: bp.title ?? null,
            ...(bp.labels ? { diagramLabels: String(bp.labels).slice(0, 64) } : {}),
            termWeight: rowTermWeight,
            hitTerms: rowHitTerms,
          };
          if (allPagesSample.length < 6) allPagesSample.push(pageEntry);
          if (weightedTerms.length === 0 || rowTermWeight > 0) matchedPages.push(pageEntry);
        }
        byDeck.set(hash, {
          deckHash: hash,
          fileName,
          totalPages: Number(dr.total_pages) || bizPages.length,
          matchedPages,
          allPagesSample,
          chapterHintRows: [],
          precomputedChapters: Array.isArray(preChapters) ? preChapters : null,
          precomputedPillars: Array.isArray(prePillars) ? prePillars : null,
          precomputedKind: dr.deck_kind ? String(dr.deck_kind) : null,
          precomputedSourceFormat: dr.source_format ? String(dr.source_format) : null,
          topics: new Set(topicsList),
          topicsAllList: topicsList,
          purposes: new Set(purposesList),
          fileTermsHit,
          pageTermsHit,
          fileScanned: true,
        });
      }
    } else {
      const allRows = db
        .prepare(`SELECT ${selectCols} FROM ${tbl} WHERE ${dh} IS NOT NULL AND ${dh} != '' AND ${statusClause}`)
        .all();

      for (const r of allRows) {
        const hash = String(r.deck_hash);
        let d = byDeck.get(hash);
        if (!d) {
          d = {
            deckHash: hash,
            fileName: r.file_name ? String(r.file_name) : '',
            totalPages: 0,
            matchedPages: [],
            allPagesSample: [],
            chapterHintRows: [],
            topics: new Set(),
            topicsAllList: [],
            purposes: new Set(),
            fileTermsHit: new Set(),
            pageTermsHit: new Map(),
            fileScanned: false,
          };
          byDeck.set(hash, d);
        }
        d.totalPages++;
        if (!d.fileName && r.file_name) d.fileName = String(r.file_name);
        if (effectiveMode !== 'segments' && effectiveMode !== 'pages') {
          d.chapterHintRows.push({
            physical_page: r.physical_page,
            page_type: r.page_type,
            raw_title: r.raw_title,
            business_purpose: r.business_purpose,
            business_topic: r.business_topic,
            diagram_labels: r.diagram_labels,
          });
        } else if (effectiveMode === 'pages') {
          if (!d.pagesBySeq) d.pagesBySeq = new Map();
          if (r.physical_page !== null && r.physical_page !== undefined) {
            d.pagesBySeq.set(Number(r.physical_page), {
              physicalPage: Number(r.physical_page),
              contentPageId: String(r.content_page_id),
              pageType: r.page_type ?? null,
              rawTitle: r.raw_title ?? null,
            });
          }
        }
        if (r.business_topic) {
          const bt = String(r.business_topic);
          d.topics.add(bt);
          d.topicsAllList.push(bt);
        }
        if (r.business_purpose) d.purposes.add(String(r.business_purpose));

        if (!d.fileScanned && d.fileName) {
          d.fileScanned = true;
          const fnLow = stripBracketTags(d.fileName).toLowerCase();
          for (const wt of weightedTerms) {
            if (fnLow.includes(wt.lower)) d.fileTermsHit.add(wt.lower);
          }
        }

        const pageHay = [r.raw_title, r.business_topic, r.business_purpose, r.diagram_labels, r.logic].filter(Boolean).join(' ').toLowerCase();
        let rowTermWeight = 0;
        const rowHitTerms = [];
        for (const wt of weightedTerms) {
          if (pageHay.includes(wt.lower)) {
            rowTermWeight += wt.weight;
            rowHitTerms.push(wt.lower);
            d.pageTermsHit.set(wt.lower, (d.pageTermsHit.get(wt.lower) || 0) + 1);
          }
        }

        const pageEntry = {
          physicalPage: r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : null,
          contentPageId: String(r.content_page_id),
          pageType: r.page_type ?? null,
          businessPurpose: r.business_purpose ?? null,
          ...(effectiveMode === 'pages' ? { businessTopic: r.business_topic ?? null } : {}),
          rawTitle: r.raw_title ?? null,
          ...(r.diagram_labels ? { diagramLabels: String(r.diagram_labels).slice(0, 64) } : {}),
          ...((effectiveMode === 'segments' || effectiveMode === 'pages') && r.logic ? { logic: String(r.logic).slice(0, 64) } : {}),
          ...(effectiveMode === 'pages'
            ? {
                ...(r.archetype ? { archetype: String(r.archetype) } : {}),
                ...(r.text_slots !== null && r.text_slots !== undefined ? { textSlots: Number(r.text_slots) } : {}),
                ...(r.image_slots !== null && r.image_slots !== undefined ? { imageSlots: Number(r.image_slots) } : {}),
                ...(r.stage_count !== null && r.stage_count !== undefined && Number(r.stage_count) > 0 ? { stageCount: Number(r.stage_count) } : {}),
                ...(r.diagram_family ? { diagramFamily: String(r.diagram_family) } : {}),
              }
            : {}),
          termWeight: rowTermWeight,
          hitTerms: rowHitTerms,
        };
        if (d.allPagesSample.length < 6) d.allPagesSample.push(pageEntry);
        if (weightedTerms.length === 0 || rowTermWeight > 0) {
          d.matchedPages.push(pageEntry);
        }
      }
    }

    // Compute exact deck-level document frequency (DF) & IDF across all eligible decks
    let eligibleDeckCount = 0;
    for (const d of byDeck.values()) {
      if (d.totalPages < minPagesNum) continue;
      eligibleDeckCount++;
      const unionTerms = new Set([...d.fileTermsHit, ...d.pageTermsHit.keys()]);
      for (const tl of unionTerms) {
        termDeckFreq.set(tl, (termDeckFreq.get(tl) || 0) + 1);
      }
    }
    /** @type {Map<string, number>} */
    const termIdf = new Map();
    const termWeightMap = new Map();
    const totalDecksForIdf = Math.max(2, eligibleDeckCount);
    for (const wt of weightedTerms) {
      const df = termDeckFreq.get(wt.lower) || 0;
      const idf = Math.log(1 + totalDecksForIdf / (1 + df));
      termIdf.set(wt.lower, idf);
      termWeightMap.set(wt.lower, wt.weight);
    }

    const resolveSourceFileIds = (deckHashes) => {
      const out = new Map();
      if (!schema.hasSourceRecordsFileId || !schema.sourceRecordsHashCol || deckHashes.length === 0) return out;
      const srCol = schema.sourceRecordsHashCol;
      for (let i = 0; i < deckHashes.length; i += 400) {
        const chunk = deckHashes.slice(i, i + 400);
        const placeholders = chunk.map(() => '?').join(',');
        try {
          const srRows = db
            .prepare(`SELECT ${srCol} AS deck_hash, source_file_id FROM source_records WHERE ${srCol} IN (${placeholders}) AND source_file_id IS NOT NULL AND source_file_id != ''`)
            .all(...chunk);
          for (const sr of srRows) {
            if (!out.has(String(sr.deck_hash))) out.set(String(sr.deck_hash), String(sr.source_file_id));
          }
        } catch { /* ignore */ }
      }
      return out;
    };

    if (effectiveMode === 'pages') {
      const NON_CONTENT_TYPES = new Set(['封面', 'cover', '目录', 'agenda', 'toc', '章节页', '过渡页', 'section', '封底', '致谢', 'ending']);
      const rawPages = [];
      for (const d of byDeck.values()) {
        if (d.matchedPages.length === 0) continue;
        if (topicLower) {
          const fnLow = d.fileName.toLowerCase();
          const tStr = [...d.topics].join(',').toLowerCase();
          if (!fnLow.includes(topicLower) && !tStr.includes(topicLower)) continue;
        }
        const kind = classifyDeckKindFromFileName(d.fileName);
        const kindAdj = computeDeckKindAdjustment(kind, detectedScenario?.id || null, rawQueryCombined, deckKind, d.totalPages);
        const sourceFormat = detectSourceFormat(d.fileName);
        const vertAff = (detectedVertical || wantsMediaKit)
          ? scoreIndustryVerticalAffinity(detectedVertical?.id || null, d.fileName, [...d.topics].join(' '), { clientWantsMediaKit: wantsMediaKit })
          : { relation: 'neutral', deckVertical: null, scoreForStrategy: 0 };
        const topTopic = [...d.topics][0] || '';
        const anonLabel = topTopic ? `[匿名结构案] ${topTopic}` : `(cluster ${d.deckHash.slice(0, 12)})`;

        for (const pg of d.matchedPages) {
          const ptNorm = String(pg.pageType || '').trim().toLowerCase();
          if (NON_CONTENT_TYPES.has(ptNorm) || NON_CONTENT_TYPES.has(String(pg.pageType || '').trim())) continue;
          let distinctIdf = 0;
          for (const tl of new Set(pg.hitTerms)) {
            distinctIdf += (termIdf.get(tl) || 1) * (termWeightMap.get(tl) || 1);
          }
          const titleLow = String(pg.rawTitle || '').toLowerCase();
          let titleDirectBonus = 0;
          for (const wt of weightedTerms) {
            if (wt.weight >= 0.9 && titleLow.includes(wt.lower)) titleDirectBonus += 11;
            else if (titleLow.includes(wt.lower)) titleDirectBonus += 4;
          }
          const neighborPages = [];
          if (pg.physicalPage !== null && d.pagesBySeq) {
            for (const delta of [-1, 1]) {
              const nb = d.pagesBySeq.get(pg.physicalPage + delta);
              if (nb && !NON_CONTENT_TYPES.has(String(nb.pageType || '').trim().toLowerCase())) {
                neighborPages.push({
                  physicalPage: nb.physicalPage,
                  contentPageId: nb.contentPageId,
                  ...(nb.rawTitle ? { rawTitle: String(nb.rawTitle).slice(0, 48) } : {}),
                });
              }
            }
          }
          const pageScore = Math.round(
            (distinctIdf * 16 + pg.termWeight * 4.5 + titleDirectBonus + vertAff.scoreForStrategy * 0.6 + kindAdj * 0.35) * 100,
          ) / 100;
          const { termWeight: _tw, hitTerms, ...cleanPg } = pg;
          rawPages.push({
            ...cleanPg,
            deckHash: d.deckHash,
            shortHash: d.deckHash.slice(0, 12),
            fileName: d.fileName || anonLabel,
            ...(schema.isAnonymousCluster ? { anonymousCluster: true } : {}),
            sourceFormat,
            deckKind: kind,
            ...(detectedVertical ? { industryRelation: vertAff.relation } : {}),
            matchedTerms: [...new Set(hitTerms)].slice(0, 8),
            matchScore: pageScore,
            ...(neighborPages.length > 0 ? { neighborPages } : {}),
          });
        }
      }
      rawPages.sort((a, b) => b.matchScore - a.matchScore);
      const targetLim = Math.max(1, Math.min(30, Number(limit) || 8));
      const pickedPages = [];
      const perDeckCnt = new Map();
      for (const rp of rawPages) {
        if (pickedPages.length >= targetLim) break;
        const cnt = perDeckCnt.get(rp.deckHash) || 0;
        if (cnt >= 2 && rawPages.length > targetLim) continue;
        pickedPages.push(rp);
        perDeckCnt.set(rp.deckHash, cnt + 1);
      }
      const srcIdMap = resolveSourceFileIds([...new Set(pickedPages.map((p) => p.deckHash))]);
      for (const pg of pickedPages) {
        const sid = srcIdMap.get(pg.deckHash);
        if (sid) pg.sourceFileId = sid;
      }
      return {
        ok: true,
        mode: 'pure-text-pages',
        query: String(query || ''),
        topic: topic || null,
        deckKind: String(deckKind || 'auto'),
        detectedScenario: detectedScenario ? { id: detectedScenario.id, label: detectedScenario.label } : null,
        ...(detectedVertical ? { detectedVertical: { id: detectedVertical.id, label: detectedVertical.label } } : {}),
        totalPagesMatched: rawPages.length,
        pages: pickedPages,
      };
    }

    if (effectiveMode === 'segments') {
      const rawSegments = [];
      for (const d of byDeck.values()) {
        if (d.totalPages < minPagesNum || d.matchedPages.length === 0) continue;
        if (topicLower) {
          const fnLow = d.fileName.toLowerCase();
          const tStr = [...d.topics].join(',').toLowerCase();
          if (!fnLow.includes(topicLower) && !tStr.includes(topicLower)) continue;
        }
        const kind = classifyDeckKindFromFileName(d.fileName);
        const kindAdj = computeDeckKindAdjustment(kind, detectedScenario?.id || null, rawQueryCombined, deckKind, d.totalPages);
        const sourceFormat = detectSourceFormat(d.fileName);
        const segVertAff = (detectedVertical || wantsMediaKit)
          ? scoreIndustryVerticalAffinity(detectedVertical?.id || null, d.fileName, [...d.topics].join(' '), { clientWantsMediaKit: wantsMediaKit })
          : { relation: 'neutral', deckVertical: null, scoreForStrategy: 0 };

        const sortedPages = [...d.matchedPages].sort((a, b) => (a.physicalPage ?? 99999) - (b.physicalPage ?? 99999));
        // Cluster adjacent matched slides (gap <= 2 pages so a single untitled divider inside a module stays grouped)
        const clusters = [];
        for (const pg of sortedPages) {
          const last = clusters[clusters.length - 1];
          const pgNo = pg.physicalPage;
          const prevNo = last ? last[last.length - 1].physicalPage : null;
          if (last && pgNo !== null && prevNo !== null && pgNo - prevNo <= 2) {
            last.push(pg);
          } else {
            clusters.push([pg]);
          }
        }

        let bestSeg = null;
        const maxWin = Math.max(2, Math.min(10, Number(maxSegmentPages) || 6));
        for (const cl of clusters) {
          // Pick the densest contiguous 1..maxWin page sub-window if the cluster is wider than maxWin matched slides
          let windowPages = cl;
          if (cl.length > maxWin) {
            let bestWinScore = -Infinity;
            for (let i = 0; i <= cl.length - maxWin; i++) {
              const sub = cl.slice(i, i + maxWin);
              const subTerms = new Set();
              let subSum = 0;
              for (const sp of sub) {
                for (const tl of sp.hitTerms) {
                  subTerms.add(tl);
                  subSum += (termIdf.get(tl) || 1) * (termWeightMap.get(tl) || 1);
                }
              }
              const ws = subTerms.size * 10 + subSum;
              if (ws > bestWinScore) {
                bestWinScore = ws;
                windowPages = sub;
              }
            }
          }
          const segTerms = new Set();
          let pageSumIdf = 0;
          for (const sp of windowPages) {
            for (const tl of sp.hitTerms) {
              segTerms.add(tl);
              pageSumIdf += (termIdf.get(tl) || 1) * (termWeightMap.get(tl) || 1);
            }
          }
          let distinctIdf = 0;
          for (const tl of segTerms) {
            distinctIdf += (termIdf.get(tl) || 1) * (termWeightMap.get(tl) || 1);
          }
          const compactBonus = windowPages.length >= 2 && windowPages.length <= 6 ? 10 : (windowPages.length === 1 ? 2 : 6);
          const pptxBonus = sourceFormat === 'pptx' ? 4 : 0;
          const segScore = Math.round((distinctIdf * 16 + Math.min(pageSumIdf, 24) * 1.4 + compactBonus + pptxBonus + kindAdj + segVertAff.scoreForStrategy * 0.6) * 100) / 100;
          if (!bestSeg || segScore > bestSeg.matchScore) {
            const pNums = windowPages.map((x) => x.physicalPage).filter((n) => n !== null);
            const startPage = pNums.length > 0 ? pNums[0] : null;
            const endPage = pNums.length > 0 ? pNums[pNums.length - 1] : null;
            const range = startPage !== null
              ? (startPage === endPage ? `P${startPage}` : `P${startPage}-P${endPage}`)
              : `${windowPages.length}p`;
            const topTopic = [...d.topics][0] || '';
            const anonLabel = topTopic ? `[匿名结构案] ${topTopic}` : `(cluster ${d.deckHash.slice(0, 12)})`;
            bestSeg = {
              deckHash: d.deckHash,
              shortHash: d.deckHash.slice(0, 12),
              fileName: d.fileName || anonLabel,
              ...(schema.isAnonymousCluster ? { anonymousCluster: true } : {}),
              sourceFormat,
              deckKind: kind,
              totalDeckPages: d.totalPages,
              range,
              startPage,
              endPage,
              matchedPagesCount: windowPages.length,
              totalMatchedInCluster: cl.length,
              matchScore: segScore,
              matchedTerms: [...segTerms].slice(0, 8),
              pages: windowPages.map(({ termWeight: _tw, hitTerms: _ht, ...rest }) => rest),
            };
          }
        }
        if (bestSeg) rawSegments.push(bestSeg);
      }

      rawSegments.sort((a, b) => b.matchScore - a.matchScore || b.matchedPagesCount - a.matchedPagesCount);
      const topSegs = rawSegments.slice(0, Math.max(1, Math.min(30, Number(limit) || 8)));
      const srcIdMap = resolveSourceFileIds(topSegs.map((s) => s.deckHash));
      for (const seg of topSegs) {
        const sid = srcIdMap.get(seg.deckHash);
        if (sid) seg.sourceFileId = sid;
      }
      return {
        ok: true,
        mode: 'pure-text-segments',
        query: String(query || ''),
        topic: topic || null,
        deckKind: String(deckKind || 'auto'),
        detectedScenario: detectedScenario ? { id: detectedScenario.id, label: detectedScenario.label } : null,
        totalSegmentsMatched: rawSegments.length,
        segments: topSegs,
      };
    }

    const scored = [];
    for (const d of byDeck.values()) {
      if (d.totalPages < minPagesNum) continue;
      if (topicLower) {
        const fnLow = d.fileName.toLowerCase();
        const tStr = [...d.topics].join(',').toLowerCase();
        if (!fnLow.includes(topicLower) && !tStr.includes(topicLower)) continue;
      }
      const topicsAll = d.topicsAllList.join('||');
      const sampleSource = d.matchedPages.length > 0 ? d.matchedPages : d.allPagesSample;
      const scenScore = detectedScenario
        ? scoreDeckScenarioDominance(topicsAll, `${d.fileName} ${sampleSource.slice(0, 6).map((p) => p.rawTitle || '').join(' ')}`, detectedScenario.id)
        : { affinity: 0.5, targetHits: 0, competingScenario: null, competingHits: 0 };

      const hasTermHit = d.fileTermsHit.size > 0 || d.pageTermsHit.size > 0;
      const hasScenarioHit = Boolean(detectedScenario && scenScore.targetHits > 0 && !scenScore.competingScenario);
      if (weightedTerms.length > 0 && !hasTermHit && !hasScenarioHit) continue;

      let fileIdfSum = 0;
      for (const tl of d.fileTermsHit) fileIdfSum += (termIdf.get(tl) || 1) * (termWeightMap.get(tl) || 1);
      // ADR-065: BM25-style sublinear page-term saturation (`cnt / (cnt + 1.5)`) so 1 stray mention cannot steal full IDF from multi-page proposals
      let pageIdfSum = 0;
      for (const [tl, cnt] of d.pageTermsHit.entries()) {
        const sat = cnt / (cnt + 1.5);
        pageIdfSum += (termIdf.get(tl) || 1) * (termWeightMap.get(tl) || 1) * sat;
      }

      // Length-normalized hit density: rewards focused proposals over 278p bloated catalogs
      const normHitDensity = Math.min(6, d.matchedPages.length / Math.sqrt(Math.max(4, d.totalPages)));
      const coverage = Math.min(1, d.matchedPages.length / Math.max(1, d.totalPages));
      const scenarioBonus = detectedScenario
        ? (scenScore.targetHits > 0 && !scenScore.competingScenario ? 32 * scenScore.affinity : (scenScore.competingScenario ? -22 : 0))
        : 0;
      const kind = d.precomputedKind || classifyDeckKindFromFileName(d.fileName);
      const kindAdj = computeDeckKindAdjustment(kind, detectedScenario?.id || null, rawQueryCombined, deckKind, d.totalPages);
      const sourceFormat = d.precomputedSourceFormat || detectSourceFormat(d.fileName);
      // ADR-072: Content match comes FIRST — never bias ranking toward .pptx over content-superior PDFs.
      const extractabilityBonus = 0;

      // Extract chapter preview & pure-text competitive pitch depth/lifecycle signal (ADR-078 / ADR-080: zero visual columns!)
      let deckChapters;
      let pitchPillars = [];
      if (Array.isArray(d.precomputedChapters)) {
        deckChapters = d.precomputedChapters;
        pitchPillars = Array.isArray(d.precomputedPillars) ? d.precomputedPillars : [];
      } else {
        const sortedHintRows = d.chapterHintRows.length > 1
          ? [...d.chapterHintRows].sort((a, b) => (Number(a.physical_page ?? 99999)) - (Number(b.physical_page ?? 99999)))
          : d.chapterHintRows;
        deckChapters = extractChaptersFromOutlineRows(sortedHintRows);
        if (kind === 'proposal') {
          const openingBlob = sortedHintRows
            .slice(0, 6)
            .map((hr) => `${hr.raw_title || ''} ${hr.business_purpose || ''} ${hr.business_topic || ''}`)
            .join(' ');
          if (/\bbrief\b|命题|需求回顾|背景回顾|项目背景|\bbackground\b|核心挑战|挑战解码/i.test(openingBlob)) {
            pitchPillars.push('命题回顾');
          }
          let compCnt = 0;
          let stratCnt = 0;
          let budgetCnt = 0;
          for (const hr of sortedHintRows) {
            const blob = `${hr.raw_title || ''} ${hr.business_purpose || ''} ${hr.business_topic || ''} ${hr.diagram_labels || ''}`;
            if (/竞品|竞争对手|\bcompetitor\b|对标/i.test(blob)) compCnt++;
            if (/策略|人群|消费者|场景|内容|买点|卖点|\bmessage\b|\bcreative\b|达人|\bkol\b|\bkfs\b/i.test(blob)) stratCnt++;
            if (/预算|报价|\bkpi\b|\broi\b|排期|\btimeline\b|效果预估|舆情|评论区/i.test(blob)) budgetCnt++;
          }
          if (compCnt >= 2) pitchPillars.push('竞品深挖');
          if (stratCnt >= 4) pitchPillars.push('人群与内容策略');
          if (budgetCnt >= 2) pitchPillars.push('排期预算与KPI');
        }
      }
      const chapterCount = deckChapters.length;
      let maturityBonus = 0;
      if (kind === 'proposal') {
        if (chapterCount >= 3 && d.totalPages >= 20 && d.totalPages <= 185) maturityBonus += 5;
        if (chapterCount >= 6 && d.totalPages >= 55 && d.totalPages <= 185) maturityBonus += 9;
        if (chapterCount >= 8 && d.totalPages >= 65 && d.totalPages <= 185) maturityBonus += 4;
        if (pitchPillars.length === 4) maturityBonus += 10;
        else if (pitchPillars.length >= 3) maturityBonus += 6;
      }

      // ADR-080 Round-1 Mother-Deck Completeness Bonus: prefer candidate proposals covering ALL key Brief terms cleanly
      const primaryTerms = weightedTerms.filter((wt) => wt.isPrimary);
      let coveredPrimaryCount = 0;
      for (const pt of primaryTerms) {
        if (d.fileTermsHit.has(pt.lower) || d.pageTermsHit.has(pt.lower)) coveredPrimaryCount++;
      }
      const primaryCoverageRatio = primaryTerms.length > 0 ? coveredPrimaryCount / primaryTerms.length : 0;
      const completenessBonus = primaryTerms.length >= 3 ? Math.round(primaryCoverageRatio * 18 * 100) / 100 : 0;

      const matchVerticalAff = (detectedVertical || wantsMediaKit)
        ? scoreIndustryVerticalAffinity(
            detectedVertical?.id || null,
            d.fileName,
            `${d.topicsAllList.slice(0, 12).join(' ')} ${sampleSource.slice(0, 6).map((p) => p.rawTitle || '').join(' ')}`,
            { clientWantsMediaKit: wantsMediaKit },
          )
        : { relation: 'neutral', deckVertical: null, scoreForStrategy: 0 };

      const matchScore = Math.round(
        (Math.min(fileIdfSum, 12) * 2.8 + pageIdfSum * 8.5 + normHitDensity * 5.2 + coverage * 8 + completenessBonus + scenarioBonus + kindAdj + maturityBonus + matchVerticalAff.scoreForStrategy + extractabilityBonus) * 100,
      ) / 100;

      sampleSource.sort((a, b) => {
        if (b.termWeight !== a.termWeight) return b.termWeight - a.termWeight;
        return (a.physicalPage ?? 9999) - (b.physicalPage ?? 9999);
      });

      const topTopic = [...d.topics][0] || '';
      const anonLabel = topTopic ? `[匿名结构案] ${topTopic}` : `(cluster ${d.deckHash.slice(0, 12)})`;
      scored.push({
        deckHash: d.deckHash,
        shortHash: d.deckHash.slice(0, 12),
        fileName: d.fileName || anonLabel,
        ...(schema.isAnonymousCluster ? { anonymousCluster: true } : {}),
        sourceFormat,
        extractableHint: sourceFormat === 'pptx' ? 'native_pptx' : 'pdf_vector_or_raster',
        deckKind: kind,
        ...((detectedVertical || wantsMediaKit) ? { industryRelation: matchVerticalAff.relation, ...(matchVerticalAff.deckVertical ? { deckVertical: matchVerticalAff.deckVertical } : {}) } : {}),
        totalPages: d.totalPages,
        chapterCount,
        ...(pitchPillars.length > 0 ? { pitchPillars } : {}),
        ...(chapterCount > 0 ? { chaptersPreview: deckChapters.slice(0, 6).map((c) => `${c.range} ${c.title}`) } : {}),
        matchedPagesCount: d.matchedPages.length,
        matchScore,
        ...(detectedScenario ? { scenarioAffinity: scenScore.affinity } : {}),
        topics: [...d.topics].slice(0, 5),
        purposes: [...d.purposes].slice(0, 6),
        samplePages: sampleSource.slice(0, 6).map(({ termWeight: _tw, hitTerms: _ht, ...rest }) => rest),
      });
    }

    // Content-first ranking; only break exact matchScore ties (< 0.01) by format (pptx > pdf)
    scored.sort((a, b) => {
      if (Math.abs(b.matchScore - a.matchScore) >= 0.01) return b.matchScore - a.matchScore;
      const fmtRank = (x) => (x.sourceFormat === 'pptx' ? 0 : 1);
      if (fmtRank(a) !== fmtRank(b)) return fmtRank(a) - fmtRank(b);
      return b.matchedPagesCount - a.matchedPagesCount || b.totalPages - a.totalPages;
    });
    const top = scored.slice(0, Math.max(1, Math.min(30, Number(limit) || 8)));
    const sourceFileIdMap = resolveSourceFileIds(top.map((d) => d.deckHash));
    for (const item of top) {
      const sid = sourceFileIdMap.get(item.deckHash);
      if (sid) item.sourceFileId = sid;
    }
    return {
      ok: true,
      mode: 'pure-text-strategy',
      query: String(query || ''),
      topic: topic || null,
      deckKind: String(deckKind || 'auto'),
      detectedScenario: detectedScenario ? { id: detectedScenario.id, label: detectedScenario.label } : null,
      ...(detectedVertical ? { detectedVertical: { id: detectedVertical.id, label: detectedVertical.label } } : {}),
      totalDecksMatched: scored.length,
      decks: top,
    };
  } finally {
    db.close();
  }
}

/**
 * Retrieve the complete pure-text page-by-page strategy outline & title chain for one reference deck.
 * Zero visual fields, zero preview paths, zero Drive I/O.
 */
export async function getReferenceDeckOutlinePureText(dbPath, deckHashOrPrefix, opts = {}) {
  const effectiveDbPath = await resolveStrategyDbPath(dbPath, Boolean(opts.forcePublicTrial));
  if (!effectiveDbPath || !existsSync(effectiveDbPath)) {
    throw new Error(`SQLite database not found: ${effectiveDbPath}`);
  }
  const token = String(deckHashOrPrefix || '').trim();
  if (!token) throw new Error('ref-deck-outline requires --deck <full_sha256_or_prefix>');
  const compact = opts.compact !== false;

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(effectiveDbPath, { open: true, readOnly: true });
  try {
    const schema = inspectStrategySchema(db);
    if (!schema || !schema.deckHashCol) {
      return { ok: true, mode: 'pure-text-strategy', deckGroupingSupported: false, deckHash: token, slideCount: 0, pages: [] };
    }
    const tbl = schema.tableName;
    const dh = schema.deckHashCol;

    let resolvedHash = token;
    let rows = null;
    let preChapters = null;
    let preFileName = '';

    // ADR-080: Fast millisecond read from pure-business `decks` table when present (100% zero visual noise!)
    if (schema.hasDecksTable) {
      const deckRow = token.length >= 64
        ? db.prepare('SELECT deck_hash, file_name, chapters_json, pages_business_json FROM decks WHERE deck_hash = ? LIMIT 1').get(token)
        : db.prepare('SELECT deck_hash, file_name, chapters_json, pages_business_json FROM decks WHERE deck_hash LIKE ? LIMIT 1').get(`${token}%`);
      if (deckRow) {
        resolvedHash = String(deckRow.deck_hash);
        preFileName = String(deckRow.file_name || '');
        try { preChapters = JSON.parse(String(deckRow.chapters_json || '[]')); } catch { preChapters = null; }
        let bizPages = [];
        try { bizPages = JSON.parse(String(deckRow.pages_business_json || '[]')); } catch { bizPages = []; }
        rows = bizPages.map((bp) => ({
          content_page_id: bp.id,
          file_name: preFileName,
          physical_page: bp.p,
          page_type: bp.t ?? null,
          business_purpose: bp.purpose ?? null,
          business_topic: bp.topic ?? null,
          raw_title: bp.title ?? null,
          diagram_labels: bp.labels ?? null,
        }));
      }
    }

    if (!rows) {
      if (token.length < 64) {
        const hit = db.prepare(`SELECT DISTINCT ${dh} AS deck_hash FROM ${tbl} WHERE ${dh} LIKE ? LIMIT 1`).get(`${token}%`);
        if (hit?.deck_hash) resolvedHash = String(hit.deck_hash);
      }

      const orderBy = schema.pageSeqCol
        ? `CAST(${schema.pageSeqCol} AS INTEGER) ASC, ${schema.idCol} ASC`
        : `${schema.idCol} ASC`;
      const sql = `
        SELECT ${schema.idCol} AS content_page_id,
               ${schema.hasFileName ? 'file_name' : "'' AS file_name"},
               ${schema.pageSeqCol ? `${schema.pageSeqCol} AS physical_page` : 'NULL AS physical_page'},
               ${schema.hasPageType ? 'page_type' : "NULL AS page_type"},
               ${schema.hasBusinessPurpose ? 'business_purpose' : "NULL AS business_purpose"},
               ${schema.hasBusinessTopic ? 'business_topic' : "NULL AS business_topic"},
               ${schema.hasRawTitle ? 'raw_title' : "NULL AS raw_title"},
               ${schema.hasLogic ? 'logic' : "NULL AS logic"},
               ${schema.hasArchetype ? 'archetype' : "NULL AS archetype"},
               ${schema.hasTextSlots ? 'text_slots' : "NULL AS text_slots"},
               ${schema.hasImageSlots ? 'image_slots' : "NULL AS image_slots"},
               ${schema.hasStageCount ? 'stage_count' : "NULL AS stage_count"},
               ${schema.hasDiagramFamily ? 'diagram_family' : "NULL AS diagram_family"},
               ${schema.hasDiagramLabels ? 'diagram_labels' : "NULL AS diagram_labels"}
        FROM ${tbl}
        WHERE ${dh} = ?
        ORDER BY ${orderBy}
      `;
      rows = db.prepare(sql).all(resolvedHash);
    }

    const fileName = preFileName
      || rows.find((r) => r.file_name)?.file_name
      || (rows.find((r) => r.business_topic)?.business_topic ? `[匿名结构案] ${rows.find((r) => r.business_topic).business_topic}` : '');

    const toOptNum = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
    const hasAnyRawTitle = rows.some((r) => String(r.raw_title || '').trim().length > 0);

    const chapters = Array.isArray(preChapters) && preChapters.length > 0
      ? preChapters
      : extractChaptersFromOutlineRows(rows);
    let parsedRange = null;
    if (opts.pageRange) {
      const m = String(opts.pageRange).trim().match(/^p?(\d+)(?:\s*[-–~:]\s*p?(\d+))?$/i);
      if (m) {
        const a = Math.max(1, Number(m[1]));
        const b = m[2] ? Math.max(a, Number(m[2])) : a;
        parsedRange = { start: a, end: b };
      }
    }
    const displayRows = parsedRange
      ? rows.filter((r, idx) => {
          const pNo = r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : idx + 1;
          return pNo >= parsedRange.start && pNo <= parsedRange.end;
        })
      : rows;

    // ADR-080: When real slide titles exist (`hasAnyRawTitle`), M1 receives 100% pure business fields
    // (`rawTitle`, `businessPurpose`, `businessTopic`, `diagramLabels`) with ZERO visual/slot pollution.
    // Structural tags are emitted ONLY on anonymized public-trial clusters where `raw_title` is absent.
    const pages = displayRows.map((r, idx) => {
      const physicalPage = r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : idx + 1;
      const contentPageId = String(r.content_page_id);
      if (hasAnyRawTitle) {
        if (!compact) {
          return {
            physicalPage,
            contentPageId,
            pageType: r.page_type ?? null,
            businessPurpose: r.business_purpose ?? null,
            businessTopic: r.business_topic ?? null,
            rawTitle: r.raw_title ?? null,
            diagramLabels: r.diagram_labels ?? null,
          };
        }
        const item = { physicalPage, contentPageId };
        if (r.page_type) item.pageType = r.page_type;
        if (r.raw_title) item.rawTitle = String(r.raw_title).slice(0, 64);
        if (r.business_purpose) item.businessPurpose = r.business_purpose;
        if (r.business_topic) item.businessTopic = String(r.business_topic).slice(0, 40);
        if (r.diagram_labels) item.diagramLabels = String(r.diagram_labels).slice(0, 64);
        return item;
      }
      const textSlots = toOptNum(r.text_slots);
      const imageSlots = toOptNum(r.image_slots);
      const stageCount = toOptNum(r.stage_count);
      const item = { physicalPage, contentPageId };
      if (r.page_type) item.pageType = r.page_type;
      if (r.business_purpose) item.businessPurpose = r.business_purpose;
      if (r.business_topic) item.businessTopic = r.business_topic;
      if (r.logic) item.logic = String(r.logic).slice(0, 32);
      if (r.archetype) item.archetype = String(r.archetype).slice(0, 32);
      if (textSlots !== null) item.textSlots = textSlots;
      if (imageSlots !== null) item.imageSlots = imageSlots;
      if (stageCount !== null && stageCount > 0) item.stageCount = stageCount;
      if (r.diagram_family) item.diagramFamily = String(r.diagram_family).slice(0, 28);
      if (r.diagram_labels) item.diagramLabels = String(r.diagram_labels).slice(0, 40);
      return item;
    });

    const formatOutlineLine = (r, idx, { maxTitle = 52, includeBizMeta = true, includeLabels = true, includeLogic = true, includeFamily = true } = {}) => {
      const pNo = r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : idx + 1;
      const pt = r.page_type || '正文';
      if (hasAnyRawTitle) {
        const fallbackTitle = [r.business_purpose, r.business_topic].filter(Boolean).join(' · ');
        const title = String(r.raw_title || fallbackTitle || '(无标题)').slice(0, maxTitle);
        const bizParts = includeBizMeta ? [r.business_purpose, r.business_topic ? String(r.business_topic).slice(0, 24) : null].filter(Boolean) : [];
        const bizTag = bizParts.length > 0 ? ` ｜ ${bizParts.join(' · ')}` : '';
        const lblTag = includeLabels && r.diagram_labels ? ` ｜ 链路：${String(r.diagram_labels).slice(0, 48)}` : '';
        return `P${String(pNo).padStart(2, '0')} [${pt}] ${title}${bizTag}${lblTag} (${r.content_page_id})`;
      }
      const fallbackTitle = [r.business_purpose, r.business_topic, r.archetype].filter(Boolean).join(' · ');
      const title = String(fallbackTitle || '(无标题)').slice(0, maxTitle);
      const logic = includeLogic && r.logic ? ` | ${String(r.logic).slice(0, 26)}` : '';
      const tSlots = toOptNum(r.text_slots);
      const iSlots = toOptNum(r.image_slots);
      const stg = toOptNum(r.stage_count);
      const structParts = [
        r.archetype ? String(r.archetype).slice(0, 22) : null,
        stg !== null && stg > 0 ? `${stg}阶` : null,
        tSlots !== null || iSlots !== null ? `T${tSlots ?? 0}/I${iSlots ?? 0}` : null,
        includeFamily && r.diagram_family ? String(r.diagram_family).slice(0, 20) : null,
      ].filter(Boolean);
      const structTag = structParts.length > 0 ? ` {${structParts.join('·')}}` : '';
      return `P${String(pNo).padStart(2, '0')} [${pt}] ${title}${logic}${structTag} (${r.content_page_id})`;
    };
    const outlineLines = displayRows.map((r, idx) => formatOutlineLine(r, idx));

    const structureOnlyNotice = !hasAnyRawTitle && rows.length > 0
      ? 'This SQLite index provides structural metadata (archetype/textSlots/imageSlots/stageCount/diagramFamily) without raw slide titles; use chapter skeletons and structural signals to adapt outline rhythm.'
      : null;

    const result = {
      ok: true,
      mode: 'pure-text-strategy',
      compact,
      deckHash: resolvedHash,
      fileName: String(fileName),
      ...(structureOnlyNotice ? { structureOnlyNotice } : {}),
      ...(parsedRange ? { pageRange: { start: parsedRange.start, end: parsedRange.end, matchedCount: displayRows.length } } : {}),
      slideCount: rows.length,
      chapters,
      outlineLines,
      pages,
    };

    if (compact) {
      const MAX_COMPACT_BYTES = 14 * 1024;
      const measurePretty = () => Buffer.byteLength(JSON.stringify(result, null, 2), 'utf8');
      if (measurePretty() > MAX_COMPACT_BYTES) {
        result.pages = result.pages.map(({ diagramLabels: _dl, businessTopic: _bt, ...rest }) => rest);
      }
      if (measurePretty() > MAX_COMPACT_BYTES && result.pages.length > 0) {
        result.pages = [];
        result.pagesOmitted = true;
      }
      if (measurePretty() > MAX_COMPACT_BYTES) {
        result.chapters = result.chapters.map(({ sampleSlides: _ss, ...rest }) => rest);
        result.outlineLines = displayRows.map((r, idx) => formatOutlineLine(r, idx, { maxTitle: 32, includeLabels: false, includeLogic: false }));
      }
      if (measurePretty() > MAX_COMPACT_BYTES) {
        result.outlineLines = displayRows.map((r, idx) => formatOutlineLine(r, idx, { maxTitle: 20, includeBizMeta: false, includeLabels: false, includeLogic: false, includeFamily: false }));
      }
      if (measurePretty() > MAX_COMPACT_BYTES) {
        result.compactTruncated = true;
        result.pagesHint = 'Pass --pages <start-end> (e.g. --pages 1-45) to inspect any chapter with full business details.';
        while (result.outlineLines.length > 10 && measurePretty() > MAX_COMPACT_BYTES) {
          result.outlineLines.pop();
        }
      }
    }

    return result;
  } finally {
    db.close();
  }
}

const CHAPTER_TYPE_RE = /^(章节页|过渡页|section)$/i;
const AGENDA_TYPE_RE = /^(目录|agenda|toc)$/i;
const COVER_OR_END_TYPE_RE = /^(封面|cover|封底|致谢|ending)$/i;
const CHAPTER_TITLE_RE = /^(?:PART\s*\d+|CHAPTER\s*\d+|PREFACE|前言|第[一二三四五六七八九十0-9]+[章篇幕部]|0[1-9]\s+\S)/i;

function extractChaptersFromOutlineRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const total = rows.length;
  const chapters = [];
  let current = null;
  const fmtP = (n) => `P${String(n).padStart(2, '0')}`;
  const flush = () => {
    if (!current) return;
    const range = current.startPage === current.endPage ? fmtP(current.startPage) : `${fmtP(current.startPage)}-${fmtP(current.endPage)}`;
    chapters.push({
      range,
      title: current.title,
      pageCount: current.pageCount,
      sampleSlides: current.sampleSlides,
    });
    current = null;
  };
  for (let i = 0; i < total; i++) {
    const r = rows[i];
    const pNo = r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : i + 1;
    const pt = String(r.page_type || '').trim();
    const rawTitle = String(r.raw_title || r.business_topic || r.business_purpose || '').trim();
    if (COVER_OR_END_TYPE_RE.test(pt)) continue;
    const isLateAgendaDivider = AGENDA_TYPE_RE.test(pt) && i >= Math.max(3, Math.floor(total * 0.2));
    const isChapterStart = CHAPTER_TYPE_RE.test(pt) || isLateAgendaDivider || (!AGENDA_TYPE_RE.test(pt) && CHAPTER_TITLE_RE.test(rawTitle) && (!current || current.pageCount >= 2));
    if (isChapterStart) {
      flush();
      current = {
        startPage: pNo,
        endPage: pNo,
        title: (rawTitle || pt || `章节 ${chapters.length + 1}`).slice(0, 48),
        pageCount: 1,
        sampleSlides: [],
      };
      continue;
    }
    if (AGENDA_TYPE_RE.test(pt)) continue;
    if (!current) {
      current = {
        startPage: pNo,
        endPage: pNo,
        title: (rawTitle || '前言与项目概述').slice(0, 48),
        pageCount: 1,
        sampleSlides: rawTitle ? [rawTitle.slice(0, 32)] : [],
      };
      continue;
    }
    current.endPage = pNo;
    current.pageCount += 1;
    if (rawTitle && current.sampleSlides.length < 4) {
      current.sampleSlides.push(rawTitle.slice(0, 32));
    }
  }
  flush();
  return chapters;
}

/**
 * Pure-text extraction from a local `.pptx` (via pure-JS OOXML unzip) or `.pdf` (via `pdftotext`).
 * Strictly text-only: zero image extraction, zero rendering, zero Python.
 */
export async function extractReferenceDeckPureText({ filePath, maxPages = 40 }) {
  const abs = path.resolve(filePath);
  if (!existsSync(abs)) throw new Error(`Reference source file not found: ${abs}`);
  const ext = path.extname(abs).toLowerCase();
  const cap = Math.max(1, Math.min(120, Number(maxPages) || 40));

  if (ext === '.pptx') {
    const bytes = new Uint8Array(readFileSync(abs));
    const files = await readZip(bytes);
    const slideEntries = [];
    const presBytes = files.get('ppt/presentation.xml');
    const presRelsBytes = files.get('ppt/_rels/presentation.xml.rels');
    if (presBytes && presRelsBytes) {
      const presDoc = parseXml(utf8Decode(presBytes));
      const relsDoc = parseXml(utf8Decode(presRelsBytes));
      const relMap = new Map(findAll(relsDoc.root, 'Relationship').map((r) => [r.attrs?.Id, String(r.attrs?.Target || '')]));
      const sldIds = findAll(presDoc.root, 'p:sldId');
      for (let idx = 0; idx < sldIds.length; idx++) {
        const tgt = relMap.get(sldIds[idx].attrs?.['r:id']) || '';
        const clean = tgt.replace(/^\//, '');
        const key = clean.startsWith('ppt/') ? clean : `ppt/${clean.replace(/^\.\//, '')}`;
        if (files.has(key)) slideEntries.push({ num: idx + 1, key });
      }
    }
    if (slideEntries.length === 0) {
      for (const key of files.keys()) {
        const m = key.match(/^ppt\/slides\/slide(\d+)\.xml$/);
        if (m) slideEntries.push({ num: Number(m[1]), key });
      }
      slideEntries.sort((a, b) => a.num - b.num);
    }
    const pages = [];
    for (const s of slideEntries.slice(0, cap)) {
      const xml = utf8Decode(files.get(s.key));
      const doc = parseXml(xml);
      const texts = [];
      for (const pEl of findAll(doc.root, 'a:p')) {
        const line = getTextContent(pEl).replace(/\s+/g, ' ').trim();
        if (line) texts.push(line);
      }
      pages.push({ page: s.num, text: texts.join('\n') });
    }
    return { format: 'pptx', totalSlides: slideEntries.length, extractedPages: pages };
  }

  if (ext === '.pdf') {
    const { stdout } = await execFileAsync('pdftotext', ['-f', '1', '-l', String(cap), abs, '-'], {
      encoding: 'utf8',
      maxBuffer: 24 * 1024 * 1024,
      timeout: 60000,
    });
    const rawPages = String(stdout || '').split('\f');
    const pages = rawPages
      .map((t, idx) => ({ page: idx + 1, text: t.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() }))
      .filter((p) => p.text.length > 0);
    return { format: 'pdf', totalSlides: pages.length, extractedPages: pages };
  }

  throw new Error(`Unsupported reference source format "${ext}" (expected .pptx or .pdf)`);
}

export async function loadOptionalLocalSourceFetcher() {
  for (const p of resolveCustomProviderPaths(import.meta.url)) {
    if (!existsSync(p)) continue;
    try {
      const mod = await import(pathToFileURL(p).href);
      const prov = mod?.default || mod;
      if (prov && typeof prov.downloadReferenceSourceFile === 'function') {
        return prov.downloadReferenceSourceFile.bind(prov);
      }
    } catch { /* ignore */ }
  }
  return null;
}

/**
 * Resolve source file metadata (`deckHash`, `physicalPage`, `fileName`, `sourceFileId`, `format`)
 * for a single slide template ID (`CP_...` or raw `content_page_id`) from SQLite.
 * Dynamically imports `node:sqlite` ONLY when called (zero overhead for non-DB runs).
 */
export async function resolveSlideSourceMeta(dbPath, slideId, { forcePublicTrial = false } = {}) {
  const raw = String(slideId || '').trim();
  if (!raw) throw new Error('resolveSlideSourceMeta requires a non-empty slideId');
  const effectiveDbPath = await resolveStrategyDbPath(dbPath, forcePublicTrial);
  if (!effectiveDbPath || !existsSync(effectiveDbPath)) {
    throw new Error(`SQLite index DB not found at ${effectiveDbPath}`);
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(effectiveDbPath, { open: true, readOnly: true });
  try {
    const schema = inspectStrategySchema(db);
    if (!schema) throw new Error('Invalid SQLite index schema: missing pages/slides table');
    const candidates = raw.startsWith('CP_') ? [raw, raw.slice(3)] : [raw, `CP_${raw}`];
    const placeholders = candidates.map(() => '?').join(',');
    const sel = [
      `${schema.idCol} AS content_page_id`,
      schema.deckHashCol ? `${schema.deckHashCol} AS deck_hash` : 'NULL AS deck_hash',
      schema.hasFileName ? 'file_name' : 'NULL AS file_name',
      schema.pageSeqCol ? `${schema.pageSeqCol} AS physical_page` : '1 AS physical_page',
    ].join(', ');
    const row = db
      .prepare(`SELECT ${sel} FROM ${schema.tableName} WHERE ${schema.idCol} IN (${placeholders}) LIMIT 1`)
      .get(...candidates);
    if (!row) return null;
    let sourceFileId = null;
    if (row.deck_hash && schema.hasSourceRecordsFileId && schema.sourceRecordsHashCol) {
      try {
        const sr = db
          .prepare(`SELECT source_file_id FROM source_records WHERE ${schema.sourceRecordsHashCol} = ? AND source_file_id IS NOT NULL AND source_file_id != '' LIMIT 1`)
          .get(String(row.deck_hash));
        if (sr?.source_file_id) sourceFileId = String(sr.source_file_id);
      } catch { /* ignore */ }
    }
    const fileName = row.file_name ? String(row.file_name) : '';
    const ext = path.extname(fileName).toLowerCase().replace(/^\./, '') || null;
    return {
      slideId: String(row.content_page_id),
      deckHash: row.deck_hash ? String(row.deck_hash) : null,
      fileName,
      physicalPage: Number(row.physical_page) || 1,
      sourceFileId,
      format: ext,
    };
  } finally {
    db.close();
  }
}

const CHROME_PAGE_NUM_RE = /^(?:P?\d{1,3}|第?\s*\d{1,3}\s*页?|\d{1,3}\s*\/\s*\d{1,3}|[-–—·•|]{1,6})$/i;

function buildReferenceDigestMarkdown({
  extractedPages,
  fileName,
  shortHash,
  format,
  totalSlides,
  full = false,
  maxCharsPerPage = 450,
  maxTotalBytes = 16 * 1024,
}) {
  const headerLines = [
    `# 参考方案纯文本深读稿：${fileName}`,
    '',
    `- Deck Hash: \`${shortHash}\`｜格式：${format}｜模式：${full ? 'full' : 'compact-digest'}｜提取页数：${extractedPages.length}/${totalSlides}`,
    '- 用途：仅供 M1 策略总监学习策略推导逻辑、章节节奏与玩法机制（客户专属页须彻底替换事实与数字；仅通用行业/平台/方法论页允许标 borrowMode="direct_reuse" 原样沿用并洗净旧品牌名）。',
  ];
  if (full) {
    const mdLines = [...headerLines];
    for (const pg of extractedPages) {
      mdLines.push('', `## P${pg.page}`, pg.text);
    }
    const content = `${mdLines.join('\n')}\n`;
    return { content, digestBytes: Buffer.byteLength(content, 'utf8'), includedPages: extractedPages.length, strippedChromeLinesCount: 0 };
  }

  // Strip repeating slide chrome (headers/footers/copyright appearing on >=40% of pages)
  const linePageFreq = new Map();
  if (extractedPages.length >= 4) {
    for (const pg of extractedPages) {
      const seenOnPage = new Set();
      for (const rawLn of String(pg.text || '').split('\n')) {
        const ln = rawLn.trim();
        if (!ln || ln.length > 48) continue;
        if (!seenOnPage.has(ln)) {
          seenOnPage.add(ln);
          linePageFreq.set(ln, (linePageFreq.get(ln) || 0) + 1);
        }
      }
    }
  }
  const minChromePages = Math.max(3, Math.ceil(extractedPages.length * 0.4));
  const repeatingChrome = new Set();
  for (const [ln, cnt] of linePageFreq.entries()) {
    if (cnt >= minChromePages) repeatingChrome.add(ln);
  }

  let strippedChromeLinesCount = 0;
  const mdLines = [...headerLines];
  let currentBytes = Buffer.byteLength(`${mdLines.join('\n')}\n`, 'utf8');
  let includedPages = 0;
  const footerReserveBytes = 160;

  for (const pg of extractedPages) {
    const cleanLines = [];
    for (const rawLn of String(pg.text || '').split('\n')) {
      const ln = rawLn.trim();
      if (!ln) continue;
      if (CHROME_PAGE_NUM_RE.test(ln) || repeatingChrome.has(ln)) {
        strippedChromeLinesCount++;
        continue;
      }
      cleanLines.push(ln);
    }
    if (cleanLines.length === 0) continue;
    let body = cleanLines.join('\n');
    if (body.length > maxCharsPerPage) {
      body = `${body.slice(0, maxCharsPerPage - 1).trimEnd()}…`;
    }
    const section = `\n\n## P${pg.page}\n${body}`;
    const secBytes = Buffer.byteLength(section, 'utf8');
    if (includedPages > 0 && currentBytes + secBytes + footerReserveBytes > maxTotalBytes) {
      mdLines.push('', `> 已按 16KB 策略精简上限收录前 ${includedPages}/${extractedPages.length} 页；如需完整全文请追加 \`--full\`。`);
      break;
    }
    mdLines.push('', `## P${pg.page}`, body);
    currentBytes += secBytes;
    includedPages++;
  }

  const content = `${mdLines.join('\n')}\n`;
  return { content, digestBytes: Buffer.byteLength(content, 'utf8'), includedPages, strippedChromeLinesCount };
}

/**
 * ADR-080: 100% decouple M1 library reference study from `.pdf / .pptx` source downloads & 35-page truncation!
 *   - When `--deck <deckHash>` is passed (library deck): renders the complete `1..N` untruncated pure-business
 *     chapter & slide digest directly from SQLite (`decks` / `pages`), zero Drive download, zero 35-page truncation.
 *   - Explicit `localFilePath` (`--file <user.pptx|pdf>`) remains supported for offline local file inspection.
 */
export async function fetchAndExtractReferenceDeckPureText({
  dbPath,
  deckHash,
  outDir = 'YuanMouPPT/refs_source',
  localFilePath = null,
  maxPages = 120,
  full = false,
  forcePublicTrial = false,
}) {
  const absOutDir = path.resolve(outDir || 'YuanMouPPT/refs_source');
  mkdirSync(absOutDir, { recursive: true });

  const resolvedHashInput = String(deckHash || '').trim();
  if (!localFilePath && resolvedHashInput) {
    const outline = await getReferenceDeckOutlinePureText(dbPath, resolvedHashInput, {
      compact: false,
      forcePublicTrial,
    });
    const resolvedHash = outline.deckHash || resolvedHashInput;
    const shortHash = resolvedHash.slice(0, 12);
    const fileName = outline.fileName || shortHash;
    const mdLines = [
      `# 参考方案完整纯业务大纲（SQLite 直出 · 零源文件截断）：${fileName}`,
      '',
      `- Deck Hash: \`${shortHash}\`｜总页数：${outline.slideCount} 页｜章节数：${(outline.chapters || []).length}`,
      '- 说明：已全量收录 1..N 页纯业务目录（标题 + 业务目的 + 业务主题 + 核心链路标签），无 35 页截断、零视觉字段干扰。',
      '',
      '## 章节骨架',
      ...(outline.chapters || []).map((c, idx) => `${idx + 1}. **${c.range} ${c.title}**（${c.pageCount} 页）`),
      '',
      '## 逐页纯业务目录',
      ...(outline.outlineLines || []),
    ];
    const content = `${mdLines.join('\n')}\n`;
    const textMdPath = path.join(absOutDir, `${shortHash}_text.md`);
    writeFileSync(textMdPath, content, 'utf8');
    return {
      ok: true,
      sourceDecoupled: true,
      deckHash: resolvedHash,
      fileName,
      sourcePath: null,
      downloaded: false,
      textMdPath,
      format: 'sqlite_pure_business',
      digestMode: 'full_outline',
      digestBytes: Buffer.byteLength(content, 'utf8'),
      strippedChromeLinesCount: 0,
      includedPagesCount: outline.slideCount,
      extractedPagesCount: outline.slideCount,
      totalSlides: outline.slideCount,
    };
  }

  const sourcePath = localFilePath ? path.resolve(localFilePath) : null;
  if (!sourcePath) {
    return {
      ok: false,
      reason: 'MISSING_DECK_OR_FILE',
      message: 'Pass --deck <deckHash> (reads complete SQLite pure-business outline) or --file <local.pptx|pdf>.',
    };
  }

  const extracted = await extractReferenceDeckPureText({ filePath: sourcePath, maxPages });
  const shortHash = path.basename(sourcePath, path.extname(sourcePath)).slice(0, 12);
  const textMdPath = path.join(absOutDir, `${shortHash}_text.md`);
  const digest = buildReferenceDigestMarkdown({
    extractedPages: extracted.extractedPages,
    fileName: path.basename(sourcePath),
    shortHash,
    format: extracted.format,
    totalSlides: extracted.totalSlides,
    full: Boolean(full),
  });
  writeFileSync(textMdPath, digest.content, 'utf8');

  return {
    ok: true,
    deckHash: null,
    fileName: path.basename(sourcePath),
    sourcePath,
    downloaded: false,
    textMdPath,
    format: extracted.format,
    digestMode: full ? 'full' : 'compact',
    digestBytes: digest.digestBytes,
    strippedChromeLinesCount: digest.strippedChromeLinesCount,
    includedPagesCount: digest.includedPages,
    extractedPagesCount: extracted.extractedPages.length,
    totalSlides: extracted.totalSlides,
  };
}

// ---------------------------------------------------------------------------
// ADR-067: Pure-Text Clone-First Mother Deck Scaffolder (`scaffold-plan`)
// ---------------------------------------------------------------------------

const SCAFFOLD_REUSABLE_SIGNAL_RE = /(?:小红书|抖音|社媒|平台|心智|内容优势|内容影响力|用户行为|搜索|评测|大盘|宏观|行业趋势|赛道趋势|市场趋势|方法论|KFS|反漏斗|种草现状|种草逻辑|消费趋势)/i;
const SCAFFOLD_JUNK_PAGE_TYPE_RE = /^(?:广告附页|占位页|空白页)$/i;
const VALID_SCAFFOLD_ARCHETYPES = new Set([
  'hero_statement', 'matrix_grid', 'process_pipeline', 'event_rundown',
  'comparison_table', 'layered_architecture', 'funnel_flow', 'ecosystem_flow', 'evidence_showcase',
]);
const VALID_SCAFFOLD_DIAGRAM_FAMILIES = new Set([
  'flow', 'timeline', 'matrix', 'comparison', 'hierarchy', 'funnel', 'cycle',
]);
const BRAND_ASCII_STOPWORDS = new Set([
  'RED', 'KOL', 'KOC', 'KOS', 'KFS', 'ROI', 'KPI', 'GMV', 'CTR', 'CPM', 'CPE', 'CID', 'SEO', 'SLA',
  'PPT', 'PDF', 'PART', 'BRIEF', 'RECAP', 'DEMO', 'PRO', 'MAX', 'PLUS', 'NEW', 'TOP', 'VIP', 'APP',
  'TV', 'PR', 'AD', 'EC', 'CRM', 'UGC', 'PGC', 'PUGC', 'B2B', 'B2C', 'DTC', 'SKU', 'SPU', 'TVC',
  'GTM', 'IMC', 'SOP', 'OKR', 'ST', 'Q1', 'Q2', 'Q3', 'Q4', 'FINAL', 'COPY', 'DRAFT', 'DECK',
  'BRAND', 'MARKETING', 'SOCIAL', 'MEDIA', 'STRATEGY', 'PLAN', 'REPORT', 'GUIDE', 'CASE',
  'XIAOHONGSHU', 'DOUYIN', 'TIKTOK', 'BILIBILI', 'WECHAT', 'TMALL', 'JD', 'TAOBAO', 'ECM', 'PDRN',
]);
const BRAND_CJK_STOPWORDS = new Set([
  '中国', '国际', '全球', '春季', '夏季', '秋季', '冬季', '线上', '线下', '官方', '旗舰',
  '系列', '升级', '新版', '全新', '核心', '经典', '高端', '大众', '年轻', '女性', '男性',
  '消费者', '用户', '市场', '行业', '品类', '赛道', '平台', '内容', '活动', '节点', '策略',
  '执行', '复盘', '总结', '简介', '手册', '教程', '合集', '精选', '爆品', '单品', '套盒',
  '礼盒', '联名', '情绪', '抗老', '抗衰', '小红书', '抖音', '微信', '美妆', '护肤', '品牌',
  '营销', '种草', '推广', '传播', '全案', '方案', '新品', '上市', '年度', '指南', '通案',
]);

function parsePageSpecSet(spec) {
  const set = new Set();
  const s = String(spec || '').trim();
  if (!s) return set;
  for (const part of s.split(/[,，;\s]+/).filter(Boolean)) {
    const m = part.match(/^p?(\d+)(?:\s*[-–~:]\s*p?(\d+))?$/i);
    if (!m) continue;
    const a = Math.max(1, Number(m[1]));
    const b = m[2] ? Math.max(a, Number(m[2])) : a;
    for (let i = a; i <= b && set.size < 500; i++) set.add(i);
  }
  return set;
}

function parseGraftSpecs(rawGrafts) {
  const items = [];
  const arr = Array.isArray(rawGrafts) ? rawGrafts : (rawGrafts ? [rawGrafts] : []);
  for (const entry of arr) {
    for (const part of String(entry || '').split(/[,，;]+/).map((s) => s.trim()).filter(Boolean)) {
      const [specCore, rawCustomTitle] = part.split('::');
      const customSectionTitle = rawCustomTitle ? rawCustomTitle.trim() : null;
      const m = specCore.trim().match(/^([a-fA-F0-9]{8,64}|[A-Za-z0-9_-]{8,64}):p?(\d+)(?:[-–~]p?(\d+))?(?:@(replace-ch(\d+)|before-ch(\d+)|ch(\d+)|end))?$/i);
      if (!m) {
        throw new Error(`Invalid --graft spec "${part}". Expected <deckHash>:<start>-<end>[@ch<N>|@before-ch<N>|@replace-ch<N>|@end][::<SectionTitle>]`);
      }
      const startPage = Math.max(1, Number(m[2]));
      const endPage = m[3] ? Math.max(startPage, Number(m[3])) : startPage;
      let target = { kind: 'end', chapterIndex: null };
      if (m[5]) target = { kind: 'replace-ch', chapterIndex: Number(m[5]) };
      else if (m[6]) target = { kind: 'before-ch', chapterIndex: Number(m[6]) };
      else if (m[7]) target = { kind: 'ch', chapterIndex: Number(m[7]) };
      items.push({ deckHash: m[1].toLowerCase(), startPage, endPage, target, customSectionTitle });
    }
  }
  return items;
}

function parseDirectReuseSpecs(spec) {
  const motherPages = new Set();
  const byDeck = new Map();
  const s = String(spec || '').trim();
  if (!s) return { motherPages, byDeck };
  for (const part of s.split(/[,，;]+/).map((x) => x.trim()).filter(Boolean)) {
    const colonIdx = part.indexOf(':');
    if (colonIdx > 0) {
      const deckPrefix = part.slice(0, colonIdx).trim().toLowerCase().slice(0, 12);
      const pages = parsePageSpecSet(part.slice(colonIdx + 1));
      const existing = byDeck.get(deckPrefix) || new Set();
      for (const p of pages) existing.add(p);
      byDeck.set(deckPrefix, existing);
    } else {
      for (const p of parsePageSpecSet(part)) motherPages.add(p);
    }
  }
  return { motherPages, byDeck };
}

function extractMotherBrandTokens(fileName, extraBrands = '') {
  const tokens = new Set();
  if (extraBrands) {
    for (const b of String(extraBrands).split(/[,，;、]+/).map((x) => x.trim()).filter(Boolean)) {
      if (b.length >= 2) tokens.add(b);
    }
    if (tokens.size > 0) return Array.from(tokens);
  }
  let s = String(fileName || '').replace(/\.(pptx|pdf)$/i, '');
  s = stripBracketTags(s).replace(/_\d{6,}/g, ' ').replace(/\b20\d{2}\b/g, ' ').replace(/^[\s\-_]+/, '');
  const splitParts = s.split(/(?:小红书|抖音|微信|双11|双十一|双十二|618|38|营销|种草|推广|传播|社交|社媒|全案|方案|新品|上市|策划|投放|品牌|年度|Q[1-4]|产品|分析|指南|通案|报告|合作|案例|达人|直播|大促|美妆|护肤|精华|面霜|眼霜|面膜|洗护|身体|个护|日化|彩妆|母婴|食品|饮料|汽车|家电|数码|服饰|餐饮|运动|户外|旅游|金融|科技|教育|医疗|微播易|辰木|电通|聚光|巨量|星图|[-—–_/（）()]+)/i);
  for (const part of splitParts) {
    const clean = part.trim();
    if (!clean) continue;
    const cjkHits = clean.match(/[\u4e00-\u9fff]{2,6}/g) || [];
    for (const h of cjkHits) {
      if (!BRAND_CJK_STOPWORDS.has(h) && h.length >= 2) {
        tokens.add(h);
        if (tokens.size >= 4) break;
      }
    }
    const asciiHits = clean.match(/[A-Za-z][A-Za-z0-9&]{3,}/g) || [];
    for (const h of asciiHits) {
      if (!BRAND_ASCII_STOPWORDS.has(h.toUpperCase())) {
        tokens.add(h);
        if (tokens.size >= 4) break;
      }
    }
    if (tokens.size > 0) break;
  }
  return Array.from(tokens).slice(0, 4);
}

function normalizeScaffoldPageType(rawType, idx, total) {
  const pt = String(rawType || '').trim();
  if (!pt) return idx === 0 ? 'cover' : 'content';
  if (/^(?:封面|cover)$/i.test(pt)) return 'cover';
  if (/^(?:封底|致谢|尾页|ending|closing)$/i.test(pt)) return 'ending';
  if (/^(?:目录|agenda|toc)$/i.test(pt)) return 'agenda';
  if (/^(?:章节页|过渡页|section)$/i.test(pt)) return 'section';
  if (/章节页|过渡页/.test(pt)) return idx >= 2 ? 'section' : 'agenda';
  if (/目录/.test(pt)) return idx <= 3 ? 'agenda' : 'section';
  if (/封面/.test(pt) && idx <= 1) return 'cover';
  if (/致谢|封底/.test(pt) && idx >= Math.max(0, total - 2)) return 'ending';
  return 'content';
}

function normalizeScaffoldPageRole(rawPurpose, pageType) {
  if (pageType !== 'content') return undefined;
  const bp = String(rawPurpose || '').trim();
  if (/洞察|诊断|调研|分析|背景|趋势|人群|竞品/.test(bp)) return '洞察诊断';
  if (/实操|执行|排期|预算|投放|运维|舆情|流程|SOP|落地/i.test(bp)) return '实操执行';
  if (/内容示例|DEMO|脚本|笔记示例|话题/i.test(bp)) return '内容示例';
  if (/案例|作品|资源|达人|买手|明星|媒介/.test(bp)) return '案例与资源';
  if (/复盘|结案|总结|评估|KPI/i.test(bp)) return '结案复盘';
  return '策略规划';
}

function normalizeScaffoldArchetype(rawArch, pageType) {
  const a = String(rawArch || '').trim().toLowerCase();
  if (pageType === 'cover' || pageType === 'section' || pageType === 'ending') return 'hero_statement';
  if (pageType === 'agenda') return 'process_pipeline';
  if (VALID_SCAFFOLD_ARCHETYPES.has(a)) return a;
  if (a === 'dual_chart_insight' || a === 'editorial_freeform' || a === 'kpi_scorecard' || a === 'message_house') return 'matrix_grid';
  if (a === 'swimlane_gantt' || a === 'milestone_roadmap') return 'process_pipeline';
  if (a === 'pyramid_layers') return 'layered_architecture';
  return 'matrix_grid';
}

function normalizeScaffoldDiagramFamily(rawFam, pageType, arch) {
  if (pageType === 'cover' || pageType === 'section' || pageType === 'ending' || arch === 'hero_statement') return null;
  const f = String(rawFam || '').trim().toLowerCase();
  if (VALID_SCAFFOLD_DIAGRAM_FAMILIES.has(f)) return f;
  if (f === 'quadrant' || f === 'branch' || f === 'venn' || f === 'nested') return 'matrix';
  if (f === 'radial' || f === 'relationship') return 'cycle';
  if (arch === 'comparison_table') return 'comparison';
  if (arch === 'process_pipeline' || arch === 'event_rundown') return 'flow';
  if (arch === 'funnel_flow') return 'funnel';
  if (arch === 'layered_architecture') return 'hierarchy';
  return 'matrix';
}

function normalizeScaffoldLogicType(rawLogic, diagramFamily) {
  const l = String(rawLogic || '').trim().toLowerCase();
  if (/comparison|对比|vs/.test(l)) return 'comparison';
  if (/timeline|时间|节奏|甘特|排期|阶段/.test(l)) return 'timeline';
  if (/hierarchy|层级|金字塔|递进|结构/.test(l)) return 'hierarchy';
  if (/process|flow|流程|漏斗|闭环|步骤/.test(l)) return 'process';
  if (diagramFamily === 'comparison') return 'comparison';
  if (diagramFamily === 'timeline') return 'timeline';
  if (diagramFamily === 'hierarchy') return 'hierarchy';
  if (diagramFamily === 'flow' || diagramFamily === 'funnel') return 'process';
  return 'parallel';
}

function toOptPosNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function loadScaffoldDeckRows(db, schema, hashOrPrefix) {
  const token = String(hashOrPrefix || '').trim().toLowerCase();
  if (!token) throw new Error('scaffold-plan requires valid deck hash');
  const tbl = schema.tableName;
  const dh = schema.deckHashCol;
  let resolvedHash = token;
  if (token.length < 64) {
    const hit = db.prepare(`SELECT DISTINCT ${dh} AS deck_hash FROM ${tbl} WHERE LOWER(${dh}) LIKE ? LIMIT 1`).get(`${token}%`);
    if (hit?.deck_hash) resolvedHash = String(hit.deck_hash);
  }
  const statusClause = schema.hasPageStatus ? "(page_status IS NULL OR page_status NOT LIKE '受阻%')" : '1=1';
  const orderBy = schema.pageSeqCol
    ? `CAST(${schema.pageSeqCol} AS INTEGER) ASC, ${schema.idCol} ASC`
    : `${schema.idCol} ASC`;
  const sql = `
    SELECT ${schema.idCol} AS content_page_id,
           ${schema.hasFileName ? 'file_name' : "'' AS file_name"},
           ${schema.pageSeqCol ? `${schema.pageSeqCol} AS physical_page` : 'NULL AS physical_page'},
           ${schema.hasPageType ? 'page_type' : "NULL AS page_type"},
           ${schema.hasBusinessPurpose ? 'business_purpose' : "NULL AS business_purpose"},
           ${schema.hasBusinessTopic ? 'business_topic' : "NULL AS business_topic"},
           ${schema.hasRawTitle ? 'raw_title' : "NULL AS raw_title"},
           ${schema.hasLogic ? 'logic' : "NULL AS logic"},
           ${schema.hasArchetype ? 'archetype' : "NULL AS archetype"},
           ${schema.hasRawLayout ? 'raw_layout' : "NULL AS raw_layout"},
           ${schema.hasTextSlots ? 'text_slots' : "NULL AS text_slots"},
           ${schema.hasImageSlots ? 'image_slots' : "NULL AS image_slots"},
           ${schema.hasStageCount ? 'stage_count' : "NULL AS stage_count"},
           ${schema.hasDiagramFamily ? 'diagram_family' : "NULL AS diagram_family"},
           ${schema.hasDiagramLabels ? 'diagram_labels' : "NULL AS diagram_labels"}
    FROM ${tbl}
    WHERE ${dh} = ? AND ${statusClause}
    ORDER BY ${orderBy}
  `;
  const rawRows = db.prepare(sql).all(resolvedHash);
  if (rawRows.length === 0) {
    throw new Error(`Reference deck not found in SQLite index: ${hashOrPrefix}`);
  }
  const rows = rawRows.filter((r) => !SCAFFOLD_JUNK_PAGE_TYPE_RE.test(String(r.page_type || '').trim()));
  const fileName = rows.find((r) => r.file_name)?.file_name
    || rawRows.find((r) => r.file_name)?.file_name
    || (rows.find((r) => r.business_topic)?.business_topic ? `[匿名结构案] ${rows.find((r) => r.business_topic).business_topic}` : '');
  return { deckHash: resolvedHash, shortHash: resolvedHash.slice(0, 12), fileName: String(fileName || ''), rows };
}

/**
 * Pure-text Clone-First scaffold generator for M1 Strategy Director (ADR-067).
 * Clones a real Mother Deck's sanitized slide sequence (+ optional continuous Donor chapter grafts)
 * directly into a valid schemaVersion 2.3 `pages.json` draft so M1 adapts instead of hand-rolling from blank.
 * NEVER auto-tags `direct_reuse` without explicit `--direct-reuse`.
 */
export async function scaffoldPlanFromMotherDeckPureText(dbPath, {
  motherDeckHash,
  grafts = [],
  dropSpec = '',
  directReuseSpec = '',
  refDeckHashes = [],
  scenario = 'seeding',
  motherBrands = '',
  forcePublicTrial = false,
} = {}) {
  const effectiveDbPath = await resolveStrategyDbPath(dbPath, forcePublicTrial);
  if (!effectiveDbPath || !existsSync(effectiveDbPath)) {
    throw new Error(`SQLite database not found: ${effectiveDbPath}`);
  }
  if (!motherDeckHash || String(motherDeckHash).trim().length < 8) {
    throw new Error('scaffold-plan requires --mother <deckHash_or_prefix> (>=8 chars)');
  }

  const parsedGrafts = parseGraftSpecs(grafts);
  const dropSet = parsePageSpecSet(dropSpec);
  const drSpec = parseDirectReuseSpecs(directReuseSpec);
  const currentYear = new Date().getFullYear();

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(effectiveDbPath, { open: true, readOnly: true });
  try {
    const schema = inspectStrategySchema(db);
    if (!schema || !schema.deckHashCol) {
      throw new Error('SQLite index lacks deck grouping column; cannot scaffold-plan.');
    }

    const mother = loadScaffoldDeckRows(db, schema, motherDeckHash);
    // ADR-072: Content match FIRST — never reject raster/scanned PDF mother decks.
    // Emit a non-blocking notice so M3 routes through the bitmap 1:1 extractor automatically.
    let rasterMotherNotice = null;
    if (/\.pdf$/i.test(String(mother.fileName || '')) && schema.hasSourceRecordsFileId && schema.sourceRecordsHashCol) {
      try {
        const srRow = db.prepare(`SELECT source_file_id FROM source_records WHERE ${schema.sourceRecordsHashCol} = ? AND source_file_id IS NOT NULL AND source_file_id != '' LIMIT 1`).get(mother.deckHash);
        const fid = srRow?.source_file_id ? String(srRow.source_file_id) : null;
        const cacheDir = process.env.YUANMOU_SOURCE_CACHE_DIR || path.join(os.homedir(), '.yuanmou-ppt', 'source-cache');
        const cachedPdf = fid ? path.join(cacheDir, `${fid.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`) : null;
        if (cachedPdf && existsSync(cachedPdf)) {
          const { execFileSync } = await import('node:child_process');
          const probeTxt = execFileSync('pdftotext', ['-f', '1', '-l', '4', cachedPdf, '-'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
          const nonWs = String(probeTxt || '').replace(/\s+/g, '').length;
          if (nonWs < 30) {
            rasterMotherNotice = `Mother deck "${mother.fileName}" (${mother.shortHash}) appears to be a raster/outlined PDF (${nonWs} embedded text chars across pages 1-4). Allowed per content-first policy; M3 will automatically use bitmap 1:1 layout extraction.`;
          }
        }
      } catch {
        // Non-blocking probe failure
      }
    }
    const hasAnyRawTitle = mother.rows.some((r) => String(r.raw_title || '').trim().length > 0);
    const rawMotherChapters = extractChaptersFromOutlineRows(mother.rows);

    // Build chapter membership for every mother row BEFORE dropping
    const motherChapterMeta = rawMotherChapters.map((ch, i) => {
      const m = String(ch.range || '').match(/^P(\d+)(?:-P(\d+))?$/i);
      const startPage = m ? Number(m[1]) : 1;
      const endPage = m && m[2] ? Number(m[2]) : startPage;
      let contentCount = 0;
      for (let idx = 0; idx < mother.rows.length; idx++) {
        const r = mother.rows[idx];
        const pNo = r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : idx + 1;
        if (pNo < startPage || pNo > endPage) continue;
        const pt = normalizeScaffoldPageType(r.page_type, idx, mother.rows.length);
        if (pt === 'content') contentCount++;
      }
      return { index: i + 1, title: ch.title, startPage, endPage, contentCount };
    });

    const motherContentCount = mother.rows.filter((r, idx) => normalizeScaffoldPageType(r.page_type, idx, mother.rows.length) === 'content').length;
    const motherBrandTokens = hasAnyRawTitle ? extractMotherBrandTokens(mother.fileName, motherBrands) : [];

    // Tag each mother entry with its chapter index (0 = front matter, 1..N = chapter, N+1 = ending)
    const entries = [];
    for (let idx = 0; idx < mother.rows.length; idx++) {
      const r = mother.rows[idx];
      const physicalPage = r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : idx + 1;
      const pageType = normalizeScaffoldPageType(r.page_type, idx, mother.rows.length);
      let chapterIndex = 0;
      let sectionTitle = pageType === 'cover' ? '封面' : (pageType === 'agenda' ? '目录' : (pageType === 'ending' ? '封底' : '正文'));
      if (pageType === 'ending') {
        chapterIndex = motherChapterMeta.length + 1;
      } else {
        for (const ch of motherChapterMeta) {
          if (physicalPage >= ch.startPage && physicalPage <= ch.endPage) {
            chapterIndex = ch.index;
            sectionTitle = ch.title;
            break;
          }
        }
      }
      if (dropSet.has(physicalPage)) continue;
      entries.push({
        sourceDeckHash: mother.shortHash,
        sourceFullHash: mother.deckHash,
        sourceFileName: mother.fileName,
        row: r,
        physicalPage,
        pageType,
        chapterIndex,
        sectionTitle,
        isMother: true,
        sourceIdx: idx,
        sourceTotal: mother.rows.length,
      });
    }

    // Load and apply continuous Donor grafts
    const donorCache = new Map();
    const graftedSegments = [];
    const borrowedDecksMap = new Map();
    borrowedDecksMap.set(mother.shortHash, {
      deckHash: mother.shortHash,
      fileName: mother.fileName || `[母体] ${mother.shortHash}`,
      usage: '主干母体',
    });

    for (const g of parsedGrafts) {
      let donor = donorCache.get(g.deckHash);
      if (!donor) {
        donor = loadScaffoldDeckRows(db, schema, g.deckHash);
        donorCache.set(g.deckHash, donor);
      }
      const donorRows = donor.rows.filter((r, idx) => {
        const pNo = r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : idx + 1;
        return pNo >= g.startPage && pNo <= g.endPage;
      });
      if (donorRows.length === 0) {
        throw new Error(`Graft segment ${donor.shortHash}:P${g.startPage}-P${g.endPage} matched 0 valid slides.`);
      }
      if (!borrowedDecksMap.has(donor.shortHash)) {
        borrowedDecksMap.set(donor.shortHash, {
          deckHash: donor.shortHash,
          fileName: donor.fileName || `[嫁接] ${donor.shortHash}`,
          usage: '整章/页段嫁接',
        });
      }
      const targetChMeta = g.target.chapterIndex ? motherChapterMeta.find((c) => c.index === g.target.chapterIndex) : null;
      const graftedSection = g.customSectionTitle
        || (targetChMeta
          ? targetChMeta.title
          : (String(donorRows[0]?.raw_title || donor.fileName || '嫁接章节').replace(/\.(pptx|pdf)$/i, '').slice(0, 32)));
      const donorEntries = donorRows.map((r, idx) => {
        const physicalPage = r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : g.startPage + idx;
        let pt = normalizeScaffoldPageType(r.page_type, idx, donorRows.length);
        // Inside a grafted chapter segment, never inject stray cover/ending/agenda slides
        if (pt === 'cover' || pt === 'ending' || pt === 'agenda') pt = 'content';
        return {
          sourceDeckHash: donor.shortHash,
          sourceFullHash: donor.deckHash,
          sourceFileName: donor.fileName,
          row: r,
          physicalPage,
          pageType: pt,
          chapterIndex: targetChMeta ? targetChMeta.index : motherChapterMeta.length,
          sectionTitle: graftedSection,
          isMother: false,
          sourceIdx: idx,
          sourceTotal: donorRows.length,
        };
      });

      if (g.target.kind === 'replace-ch' && targetChMeta) {
        const dividerIdx = entries.findIndex((e) => e.chapterIndex === targetChMeta.index && e.pageType === 'section');
        const filtered = entries.filter((e) => !(e.chapterIndex === targetChMeta.index && e.pageType !== 'section'));
        const contentOnly = donorEntries.filter((e) => e.pageType === 'content');
        const insertPayload = contentOnly.length > 0 ? contentOnly : donorEntries;
        let insertAt = dividerIdx >= 0
          ? filtered.findIndex((e) => e.chapterIndex === targetChMeta.index && e.pageType === 'section') + 1
          : filtered.findIndex((e) => e.chapterIndex > targetChMeta.index);
        if (insertAt < 0) insertAt = filtered.length;
        filtered.splice(insertAt, 0, ...insertPayload);
        entries.length = 0;
        entries.push(...filtered);
      } else if (g.target.kind === 'before-ch' && targetChMeta) {
        let insertAt = entries.findIndex((e) => e.chapterIndex >= targetChMeta.index);
        if (insertAt < 0) {
          insertAt = entries.findIndex((e) => e.pageType === 'ending');
          if (insertAt < 0) insertAt = entries.length;
        }
        entries.splice(insertAt, 0, ...donorEntries);
      } else if (g.target.kind === 'ch' && targetChMeta) {
        const contentOnly = donorEntries.filter((e) => e.pageType === 'content');
        const insertPayload = contentOnly.length > 0 ? contentOnly : donorEntries;
        let insertAt = -1;
        for (let i = 0; i < entries.length; i++) {
          if (entries[i].chapterIndex === targetChMeta.index) insertAt = i + 1;
        }
        if (insertAt < 0) {
          insertAt = entries.findIndex((e) => e.chapterIndex > targetChMeta.index);
          if (insertAt < 0) insertAt = entries.length;
        }
        entries.splice(insertAt, 0, ...insertPayload);
      } else {
        let insertAt = entries.findIndex((e) => e.pageType === 'ending');
        if (insertAt < 0) insertAt = entries.length;
        entries.splice(insertAt, 0, ...donorEntries);
      }
      graftedSegments.push({
        deckHash: donor.shortHash,
        fileName: donor.fileName,
        startPage: g.startPage,
        endPage: g.endPage,
        targetChapter: targetChMeta ? targetChMeta.index : null,
        targetMode: g.target.kind,
        pageCount: donorEntries.length,
      });
    }

    // Optional shortlisted/eliminated comparison decks into borrowedDecks[]
    const extraRefs = Array.isArray(refDeckHashes) ? refDeckHashes : String(refDeckHashes || '').split(/[,，;\s]+/).filter(Boolean);
    for (const refH of extraRefs) {
      try {
        const refDeck = loadScaffoldDeckRows(db, schema, refH);
        if (!borrowedDecksMap.has(refDeck.shortHash)) {
          borrowedDecksMap.set(refDeck.shortHash, {
            deckHash: refDeck.shortHash,
            fileName: refDeck.fileName || refDeck.shortHash,
            usage: '淘汰对照',
          });
        }
      } catch {
        // Ignore non-existent optional comparison deck hash
      }
    }

    // Convert entries to schemaVersion 2.3 sanitized slides
    const candidateDirectReusePages = [];
    const skippedDirectReuse = [];
    const pages = [];
    const chapterSourcesMap = new Map();

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const slideIndex = i + 1;
      const pageId = `P${String(slideIndex).padStart(2, '0')}`;
      const r = e.row;
      const pageType = e.pageType;
      const pageRole = normalizeScaffoldPageRole(r.business_purpose, pageType);
      const archetype = normalizeScaffoldArchetype(r.archetype, pageType);
      const diagramFamily = normalizeScaffoldDiagramFamily(r.diagram_family, pageType, archetype);
      const logicType = normalizeScaffoldLogicType(r.logic, diagramFamily);
      const usesTable = archetype === 'comparison_table';
      const rawSlots = toOptPosNum(r.stage_count) || toOptPosNum(r.text_slots) || (pageType === 'content' ? 3 : 1);
      const nodeCount = pageType !== 'content'
        ? Math.min(Math.max(rawSlots, 1), 4)
        : (usesTable ? Math.min(Math.max(rawSlots, 2), 10) : Math.min(Math.max(rawSlots, 2), 6));
      const imageSlotsNeeded = (pageType !== 'content' || usesTable)
        ? 0
        : Math.min(Math.max(toOptPosNum(r.image_slots) ?? 0, 0), 4);

      const rawTitle = r.raw_title ? String(r.raw_title).replace(/\s+/g, ' ').trim() : '';
      const srcTitle = rawTitle ? rawTitle.slice(0, 48) : '';
      const fallbackTopic = String(r.business_topic || r.business_purpose || '').trim().slice(0, 28);
      const displayTitle = srcTitle || (fallbackTopic ? `[ADAPT] ${fallbackTopic}` : `[ADAPT] ${pageType === 'content' ? `原页 P${e.physicalPage}` : e.sectionTitle}`);

      // Explicit opt-in direct_reuse check (NEVER auto-tagged!)
      const wantsDirectReuse = (e.isMother && drSpec.motherPages.has(e.physicalPage))
        || (drSpec.byDeck.get(e.sourceDeckHash)?.has(e.physicalPage) ?? false);
      let borrowMode = pageType === 'cover' ? 'title_rhythm' : 'frame_and_logic';
      const srcYear = extractDeckCampaignYear(e.sourceFileName);
      const isStale = Boolean(srcYear && currentYear - srcYear >= 3);
      const isClientSpecific = CLIENT_SPECIFIC_DIRECT_REUSE_RE.test([srcTitle, e.sectionTitle, r.business_topic || ''].join(' '));
      const isAdvisoryCandidate = Boolean(
        pageType === 'content'
        && hasAnyRawTitle
        && srcTitle
        && !isStale
        && imageSlotsNeeded === 0
        && !isClientSpecific
        && SCAFFOLD_REUSABLE_SIGNAL_RE.test(srcTitle),
      );

      if (wantsDirectReuse) {
        if (pageType !== 'content') {
          skippedDirectReuse.push({ pageId, deckHash: e.sourceDeckHash, physicalPage: e.physicalPage, reason: `non-content (${pageType})` });
        } else if (isClientSpecific) {
          skippedDirectReuse.push({ pageId, deckHash: e.sourceDeckHash, physicalPage: e.physicalPage, reason: 'client-specific/narrow-category title' });
        } else {
          borrowMode = 'direct_reuse';
        }
      }

      if (isAdvisoryCandidate && borrowMode !== 'direct_reuse') {
        candidateDirectReusePages.push({ pageId, deckHash: e.sourceDeckHash, physicalPage: e.physicalPage, sourceTitle: srcTitle });
      }

      const keywords = [r.business_topic, r.business_purpose, pageType !== 'content' ? pageType : null]
        .map((x) => String(x || '').split(/[；;,，]/)[0].trim())
        .filter((x) => x && x.length <= 16)
        .slice(0, 4);

      const onSlideNodes = pageType === 'ending'
        ? ['谢谢聆听']
        : (borrowMode === 'direct_reuse'
            ? [`[DIRECT_REUSE] 沿用原页行业/平台洞察：${srcTitle || `P${e.physicalPage}`} — 请核验原件文本并清除旧品牌词后删去本标记`]
            : (isAdvisoryCandidate
                ? [`[ADAPT | CANDIDATE_DIRECT_REUSE] 原页主题：${srcTitle} — 可核验后改标 direct_reuse 原样沿用（仅换肤洗旧品牌名），或替换为本案事实`]
                : [`[ADAPT] 原页主题：${srcTitle || fallbackTopic || `结构模板 P${e.physicalPage}`} — 请替换为本案真实策略与事实`]));

      const slideObj = {
        pageId,
        slideIndex,
        section: e.sectionTitle,
        pageType,
        ...(pageRole ? { pageRole } : {}),
        archetype,
        diagramFamily,
        logicType,
        ...(keywords.length > 0 ? { keywords } : {}),
        title: pageType === 'ending' ? '谢谢聆听' : (borrowMode === 'direct_reuse' ? srcTitle : displayTitle),
        coreMessage: pageType === 'ending'
          ? '感谢聆听'
          : (borrowMode === 'direct_reuse'
              ? `[DIRECT_REUSE] ${srcTitle || `沿用 P${e.physicalPage}`}`
              : `[ADAPT] 继承原页 ${e.sourceDeckHash}:P${e.physicalPage} 的结构与论证顺序，替换为本案结论。`),
        hardEntities: [],
        onSlideNodes,
        topology: {
          nodeCount,
          weightMode: (pageType === 'cover' || pageType === 'section' || pageType === 'ending') ? 'focal' : 'balanced',
          verticalLayers: pageType === 'content' ? 2 : 1,
          usesTable,
        },
        imageSlotsNeeded,
        borrowedFrom: {
          deckHash: e.sourceDeckHash,
          contentPageId: String(r.content_page_id),
          physicalPage: e.physicalPage,
          ...(srcTitle ? { sourceTitle: srcTitle } : {}),
          ...(r.business_purpose || srcTitle ? { sourceRole: String(r.business_purpose || srcTitle).trim().slice(0, 48) } : {}),
          ...(r.business_purpose ? { sourcePageRole: normalizeScaffoldPageRole(r.business_purpose, pageType) } : {}),
          sourceArchetype: archetype,
          sourceImageSlots: toOptPosNum(r.image_slots) ?? 0,
          borrowMode,
        },
      };
      pages.push(slideObj);

      if (pageType === 'content' || pageType === 'section') {
        const chKey = e.sectionTitle;
        if (!chapterSourcesMap.has(chKey)) {
          chapterSourcesMap.set(chKey, {
            section: chKey,
            sourceDeckHash: e.sourceDeckHash,
            minPage: e.physicalPage,
            maxPage: e.physicalPage,
            pageCount: 1,
            donorSet: new Set([e.sourceDeckHash]),
          });
        } else {
          const cs = chapterSourcesMap.get(chKey);
          cs.pageCount++;
          cs.donorSet.add(e.sourceDeckHash);
          if (e.sourceDeckHash === cs.sourceDeckHash) {
            cs.minPage = Math.min(cs.minPage, e.physicalPage);
            cs.maxPage = Math.max(cs.maxPage, e.physicalPage);
          }
        }
      }
    }

    const chapters = Array.from(chapterSourcesMap.values()).map((cs) => ({
      section: cs.section,
      sourceDeckHash: cs.sourceDeckHash,
      sourceChapter: cs.minPage === cs.maxPage ? `P${cs.minPage}` : `P${cs.minPage}-P${cs.maxPage}`,
      adaptation: cs.donorSet.size > 1
        ? '[ADAPT] 继承主干章并局部嫁接成熟页段，请替换为本案适配说明。'
        : '[ADAPT] 继承母体原生章节逻辑，请替换为本案适配说明。',
    }));

    const plan = {
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: scenario || 'seeding',
      metricsLedger: {},
      borrowedDecks: Array.from(borrowedDecksMap.values()),
      structurePlan: {
        mode: graftedSegments.length > 0 ? 'backbone_plus_graft' : 'whole_deck',
        backboneDeckHash: mother.shortHash,
        narrativeArc: ['[ADAPT] 请用 3-5 句写出本案从诊断破题、总领策略到波次收口的战略因果主线'],
        chapters,
        scaffoldedFrom: {
          motherDeckHash: mother.shortHash,
          motherFileName: mother.fileName,
          motherSlideCount: mother.rows.length,
          motherContentCount,
          isAnonymousDb: !hasAnyRawTitle,
          motherBrandTokens,
          motherChapters: motherChapterMeta,
          graftedSegments,
          droppedMotherPages: Array.from(dropSet).sort((a, b) => a - b),
          scaffoldedAt: new Date().toISOString(),
        },
      },
      briefDeliverables: [],
      pages,
    };

    const contentSlidesCount = pages.filter((p) => p.pageType === 'content').length;
    const directReuseCount = pages.filter((p) => p.borrowedFrom?.borrowMode === 'direct_reuse').length;
    return {
      plan,
      summary: {
        motherDeckHash: mother.shortHash,
        motherFileName: mother.fileName,
        motherSlideCount: mother.rows.length,
        motherContentCount,
        motherBrandTokens,
        isAnonymousDb: !hasAnyRawTitle,
        totalPages: pages.length,
        contentPages: contentSlidesCount,
        chaptersCount: chapters.length,
        graftedSegments,
        droppedMotherPagesCount: dropSet.size,
        directReuseCount,
        skippedDirectReuse,
        candidateDirectReusePages: candidateDirectReusePages.slice(0, 20),
        ...(rasterMotherNotice ? { rasterMotherNotice } : {}),
      },
    };
  } finally {
    db.close();
  }
}

function buildSuggestedBackfillQuery(slide, targetVertical) {
  const title = String(slide?.title || '').replace(/[0-9.、：:()（）【】\[\]/|·—\-]+/g, ' ').trim();
  const kws = Array.isArray(slide?.keywords) ? slide.keywords.slice(0, 3).join(' ') : '';
  const VERT_QUERY_HINT = {
    beauty_personal_care: '美妆 护肤',
    fmcg_food_beverage: '快消 品牌',
    fashion_apparel: '服饰 运动 品牌',
    local_life_hospitality: '餐饮 文旅 本地生活',
    home_living: '家居 家装',
    auto_mobility: '汽车 新能源 出行',
    '3c_appliances_hardware': '数码 家电 智能硬件',
    tech_ai_enterprise: 'AI 云计算 企业服务 数字化',
    finance_real_estate_gov: '金融 银行 政企 战略',
    medical_health_edu: '医疗 大健康 教育 课程',
    gaming_entertainment_ip: '游戏 电竞 文娱 IP',
  };
  const vertHint = (targetVertical?.id && VERT_QUERY_HINT[targetVertical.id]) || '';
  if (/nickname|昵称/i.test(title)) return `${vertHint} Nickname 昵称 命名 买点`.trim();
  if (/红白词|禁用词|违禁词|合规口径|宣称边界/i.test(title)) return `${vertHint} 合规 宣称 规范 词表`.trim();
  if (/质疑话术|恶评|舆情|公关危机|应急预案|风险管控/i.test(title)) return `${vertHint} 风险 舆情 应对 预案 SOP`.trim();
  if (/买点.*翻译|卖点.*买点|message\s*house|沟通屋|价值主张/i.test(title)) return `${vertHint} 核心价值 卖点 转译 矩阵`.trim();
  if (/达人.*(?:候选|名单|选号|矩阵)|kol.*名单/i.test(title)) return `${vertHint} 达人矩阵 达人推荐 选号`.trim();
  if (/议程|流程总表|rundown|签到动线|会场平面/i.test(title)) return `${title.slice(0, 18)} 活动流程 动线 排期`.trim();
  if (/组织架构|团队配置|预算|报价|排期|甘特图/i.test(title)) return `${vertHint} ${title.slice(0, 18)} 明细表`.trim();
  return [vertHint, title.slice(0, 22), kws].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * ADR-079: Post-Outline Ground-Truth DB Page-Duty Review & Backfill Inspector (`validate-plan --verify-db`).
 * Cross-checks every content slide's `borrowedFrom.contentPageId` against real SQLite metadata so stripped
 * `sourceTitle`/`sourceArchetype` fields can never hide cross-vertical scene clashes or duty mismatches,
 * and emits actionable `search-ref-decks --mode pages` backfill targets for missing/mismatched modules.
 */
export async function verifyPlanDutiesAgainstDbPureText(dbPath, plan, opts = {}) {
  const effectiveDbPath = await resolveStrategyDbPath(dbPath, Boolean(opts.forcePublicTrial));
  if (!effectiveDbPath || !existsSync(effectiveDbPath)) {
    return {
      ok: true,
      skipped: true,
      reason: 'DB_NOT_FOUND',
      autofilledCount: 0,
      warnings: [],
      summary: { skipped: true, reason: 'DB_NOT_FOUND', backfillTargets: [] },
    };
  }
  const pagesArr = Array.isArray(plan?.pages) ? plan.pages : [];
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(effectiveDbPath, { open: true, readOnly: true });
  try {
    const schema = inspectStrategySchema(db);
    if (!schema) {
      return {
        ok: true,
        skipped: true,
        reason: 'SCHEMA_UNSUPPORTED',
        autofilledCount: 0,
        warnings: [],
        summary: { skipped: true, reason: 'SCHEMA_UNSUPPORTED', backfillTargets: [] },
      };
    }
    const briefFirstHeading = String(opts.briefText || '').split(/\r?\n/).find((l) => l.trim().startsWith('#')) || '';
    const projectTitleAnchor = [
      plan?.projectName || '',
      pagesArr.find((p) => p?.pageType === 'cover')?.title || '',
      briefFirstHeading,
    ].filter(Boolean).join(' ');
    const projectBodyProbe = [
      opts.briefText || '',
      ...pagesArr.slice(0, 14).map((p) => `${p?.title || ''} ${p?.coreMessage || ''}`),
    ].join(' ');
    const targetVertical = detectIndustryVertical(projectBodyProbe, { titleText: projectTitleAnchor });

    const cpIds = [...new Set(
      pagesArr
        .map((p) => String(p?.borrowedFrom?.contentPageId || '').trim())
        .filter(Boolean),
    )];
    const dbById = new Map();
    if (cpIds.length > 0) {
      const cols = [
        `${schema.idCol} AS content_page_id`,
        schema.deckHashCol ? `${schema.deckHashCol} AS deck_hash` : "'' AS deck_hash",
        schema.hasFileName ? 'file_name' : "'' AS file_name",
        schema.pageSeqCol ? `${schema.pageSeqCol} AS physical_page` : 'NULL AS physical_page',
        schema.hasBusinessPurpose ? 'business_purpose' : 'NULL AS business_purpose',
        schema.hasBusinessTopic ? 'business_topic' : 'NULL AS business_topic',
        schema.hasRawTitle ? 'raw_title' : 'NULL AS raw_title',
        schema.hasLogic ? 'logic' : 'NULL AS logic',
        schema.hasArchetype ? 'archetype' : 'NULL AS archetype',
        schema.hasRawLayout ? 'raw_layout' : 'NULL AS raw_layout',
        schema.hasTextSlots ? 'text_slots' : 'NULL AS text_slots',
        schema.hasImageSlots ? 'image_slots' : 'NULL AS image_slots',
      ].join(', ');
      for (let i = 0; i < cpIds.length; i += 300) {
        const chunk = cpIds.slice(i, i + 300);
        const ph = chunk.map(() => '?').join(',');
        for (const row of db.prepare(`SELECT ${cols} FROM ${schema.tableName} WHERE ${schema.idCol} IN (${ph})`).all(...chunk)) {
          dbById.set(String(row.content_page_id), row);
        }
      }
    }

    const NON_COLLAGE_LOGIC_ARCHS = new Set(['matrix_grid', 'process_pipeline', 'comparison_table', 'funnel_flow', 'layered_architecture', 'event_rundown']);
    let checkedContentSlides = 0;
    let unborrowedCount = 0;
    let strippedSourceTitleCount = 0;
    let autofilledCount = 0;
    let crossVerticalClashCount = 0;
    let dutyMismatchCount = 0;
    const warnings = [];
    const backfillTargets = [];

    for (const p of pagesArr) {
      const pType = String(p?.pageType || 'content').trim().toLowerCase();
      if (pType !== 'content' || pType === 'appendix') continue;
      checkedContentSlides++;
      const pid = p.pageId || `P${String(p.slideIndex).padStart(2, '0')}`;
      const titleStr = String(p.title || '');
      const bf = p.borrowedFrom && typeof p.borrowedFrom === 'object' ? p.borrowedFrom : null;
      const mode = String(bf?.borrowMode || '').trim();
      if (!bf || mode === 'original' || (!bf.contentPageId && !bf.deckHash)) {
        unborrowedCount++;
        backfillTargets.push({
          pageId: pid,
          slideIndex: p.slideIndex,
          title: titleStr,
          reason: 'UNBORROWED_ORIGINAL',
          suggestedQuery: buildSuggestedBackfillQuery(p, targetVertical),
        });
        continue;
      }

      const cpId = String(bf.contentPageId || '').trim();
      if (!cpId) continue;
      const dbRow = dbById.get(cpId);
      if (!dbRow) {
        dutyMismatchCount++;
        warnings.push(`DB_BORROWED_ID_NOT_FOUND: ${pid} 绑定的 contentPageId="${cpId}" 在当前索引库中不存在，请用 search-ref-decks --mode pages 重新检索对位成熟页。`);
        backfillTargets.push({
          pageId: pid,
          slideIndex: p.slideIndex,
          title: titleStr,
          reason: 'BORROWED_ID_NOT_IN_DB',
          currentContentPageId: cpId,
          suggestedQuery: buildSuggestedBackfillQuery(p, targetVertical),
        });
        continue;
      }

      const dbTitle = String(dbRow.raw_title || '').trim();
      const dbFile = String(dbRow.file_name || '').trim();
      const dbLayout = String(dbRow.raw_layout || '').trim();
      const dbLogic = String(dbRow.logic || '').trim();
      const dbPurpose = String(dbRow.business_purpose || '').trim();
      const dbArch = String(dbRow.archetype || '').trim();
      const dbImgSlots = Number(dbRow.image_slots || 0);
      const dbTxtSlots = Number(dbRow.text_slots || 0);

      if (dbTitle && !String(bf.sourceTitle || '').trim()) {
        strippedSourceTitleCount++;
        if (opts.autofillSourceMeta) {
          bf.sourceTitle = dbTitle;
          if (!bf.sourceArchetype && dbArch) bf.sourceArchetype = dbArch;
          if (bf.sourceImageSlots === undefined && Number.isFinite(dbImgSlots)) bf.sourceImageSlots = dbImgSlots;
          if (!bf.deckHash && dbRow.deck_hash) bf.deckHash = String(dbRow.deck_hash).slice(0, 12);
          if (bf.physicalPage === undefined && dbRow.physical_page !== null && dbRow.physical_page !== undefined) {
            bf.physicalPage = Number(dbRow.physical_page);
          }
          autofilledCount++;
        }
      }

      let mismatchReason = null;
      if (isCrossVerticalSceneClash({
        targetVerticalId: targetVertical?.id || null,
        sourceFileName: dbFile,
        sourceTitle: dbTitle,
        sourceLayout: dbLayout,
        outlineTitle: `${titleStr} ${p.coreMessage || ''}`,
      })) {
        crossVerticalClashCount++;
        mismatchReason = `CROSS_VERTICAL_SCENE_CLASH (${dbFile} · P${dbRow.physical_page ?? '?'} "${dbTitle || dbLayout.slice(0, 28)}")`;
        warnings.push(
          `DB_CROSS_VERTICAL_SCENE_CLASH: ${pid} ("${titleStr}") 借用了异业冲突场景原页 ${cpId}（${dbFile} P${dbRow.physical_page ?? '?'} "${dbTitle}"）；请用 search-ref-decks --mode pages 换借同垂类成熟页。`,
        );
      } else {
        const dbTruthBlob = `${dbTitle} ${dbLogic} ${dbPurpose} ${dbLayout}`;
        if (
          /nickname|昵称/i.test(titleStr)
          && !/nickname|昵称|命名|代号|心智词|沟通词|买点|比选|三大|三套|矩阵/i.test(dbTruthBlob)
          && (dbTxtSlots <= 2 || dbArch === 'hero_statement' || /单品|写真|海报/i.test(dbTruthBlob))
        ) {
          dutyMismatchCount++;
          mismatchReason = `SPECIALTY_DUTY_MISMATCH_NICKNAME (${dbFile} "${dbTitle}")`;
          warnings.push(
            `DB_DUTY_MISMATCH: ${pid} ("${titleStr}") 为多套 Nickname 比选页，但所绑原页 ${cpId}（"${dbTitle}"，textSlots=${dbTxtSlots}）实为单品海报/宣言页；请用 search-ref-decks --mode pages --query "Nickname 昵称 命名" 补插真矩阵页。`,
          );
        } else if (
          /红白词|禁用词|极限词|违禁词|合规口径|宣称边界/i.test(titleStr)
          && (/蒲公英组件|商业产品|组件升级|车友|骑行/i.test(dbTruthBlob) || dbTxtSlots <= 2)
        ) {
          dutyMismatchCount++;
          mismatchReason = `SPECIALTY_DUTY_MISMATCH_COMPLIANCE (${dbFile} "${dbTitle}")`;
          warnings.push(
            `DB_DUTY_MISMATCH: ${pid} ("${titleStr}") 为合规红白词表/宣称边界页，但所绑原页 ${cpId}（"${dbTitle}"）职责不符；请检索合规/词表/左右对比表页替换。`,
          );
        } else if (
          mode !== 'direct_reuse'
          && dbArch === 'hero_statement'
          && dbTxtSlots >= 1
          && dbTxtSlots <= 2
          && (
            p.topology?.usesTable === true
            || (['comparison_table', 'event_rundown'].includes(String(p.archetype || '').trim()) && Number(p.topology?.nodeCount || 0) >= 4)
          )
        ) {
          dutyMismatchCount++;
          mismatchReason = `SINGLE_FOCUS_BOUND_TO_TABLE_OR_RUNDOWN (${dbFile} "${dbTitle}", textSlots=${dbTxtSlots})`;
          warnings.push(
            `DB_DUTY_MISMATCH: ${pid} ("${titleStr}") 为多维对比表/排期流程总表，但所绑原页 ${cpId}（"${dbTitle}"，textSlots=${dbTxtSlots}）实为单焦大字宣言/海报页；请换绑表格/流程页（若本页本身即为气口宣言页，请将 archetype 设为 hero_statement）。`,
          );
        } else if (
          mode !== 'direct_reuse'
          && dbArch === 'evidence_showcase'
          && dbImgSlots >= 4
          && NON_COLLAGE_LOGIC_ARCHS.has(String(p.archetype || '').trim())
          && Number(p.imageSlotsNeeded ?? 0) === 0
        ) {
          dutyMismatchCount++;
          mismatchReason = `COLLAGE_BOUND_TO_ZERO_IMAGE_LOGIC (${dbFile} "${dbTitle}", imageSlots=${dbImgSlots})`;
          warnings.push(
            `DB_DUTY_MISMATCH: ${pid} ("${titleStr}") 为无图逻辑/表格页，但数据库真值显示所绑原页 ${cpId}（"${dbTitle}"）为 ${dbImgSlots} 图拼贴页；请换绑无图结构页或解绑交 M2 配版。`,
          );
        }
      }

      if (mismatchReason) {
        backfillTargets.push({
          pageId: pid,
          slideIndex: p.slideIndex,
          title: titleStr,
          reason: mismatchReason,
          currentContentPageId: cpId,
          suggestedQuery: buildSuggestedBackfillQuery(p, targetVertical),
        });
      }
    }

    if (strippedSourceTitleCount > 0 && !opts.autofillSourceMeta) {
      warnings.push(
        `DB_STRIPPED_SOURCE_META: 检测到 ${strippedSourceTitleCount} 页正文抹空了 borrowedFrom.sourceTitle；可加传 --autofill-source-meta 自动按数据库真值回填原页标题与结构元数据。`,
      );
    }

    return {
      ok: true,
      autofilledCount,
      warnings,
      summary: {
        targetVertical: targetVertical ? { id: targetVertical.id, label: targetVertical.label } : null,
        checkedContentSlides,
        unborrowedCount,
        strippedSourceTitleCount,
        autofilledCount,
        crossVerticalClashCount,
        dutyMismatchCount,
        backfillNeededCount: backfillTargets.length,
        backfillTargets,
      },
    };
  } finally {
    db.close();
  }
}
