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
  '活动方案', '策划方案', '执行方案', '工作方案', 'ppt', 'pptx', 'pdf',
]);

function tokenizeStrategyQuery(query) {
  const cleaned = String(query || '')
    .replace(/[，。、；：！？（）()【】\[\]\/|·—\-_+]+/g, ' ')
    .trim();
  if (!cleaned) return [];
  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const tok of rawTokens) {
    const low = tok.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      out.push(tok);
    }
    // Split long CJK phrases into overlapping 2-char bigrams for recall (skipping pure generic suffixes)
    if (/^[\u4e00-\u9fff]{4,}$/.test(tok)) {
      for (let i = 0; i <= tok.length - 2; i += 2) {
        const bi = tok.slice(i, i + 2);
        if (!seen.has(bi) && !GENERIC_STRATEGY_STOPWORDS.has(bi)) {
          seen.add(bi);
          out.push(bi);
        }
      }
    }
  }
  const specific = out.filter((t) => !GENERIC_STRATEGY_STOPWORDS.has(t.toLowerCase()));
  return (specific.length > 0 ? specific : out).slice(0, 16);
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
    hasSourceRecordsFileId: Boolean(sourceRecordsHashCol),
    sourceRecordsHashCol,
  };
}

/**
 * Pure-text search across complete historical decks in SQLite (zero visual fields, zero previews).
 * Prioritizes same-scenario decks using shared `scenario-taxonomy.mjs` (ADR-020).
 */
export async function searchReferenceDecksPureText(dbPath, {
  query = '',
  topic = null,
  scenario = null,
  minPages = 4,
  limit = 8,
  forcePublicTrial = false,
} = {}) {
  const effectiveDbPath = await resolveStrategyDbPath(dbPath, forcePublicTrial);
  if (!effectiveDbPath || !existsSync(effectiveDbPath)) {
    throw new Error(`SQLite database not found: ${effectiveDbPath}`);
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(effectiveDbPath, { open: true, readOnly: true });
  try {
    const schema = inspectStrategySchema(db);
    if (!schema || !schema.deckHashCol) {
      return {
        ok: true,
        mode: 'pure-text-strategy',
        deckGroupingSupported: false,
        reason: 'INDEX_WITHOUT_DECK_GROUPING',
        totalDecksMatched: 0,
        decks: [],
      };
    }

    const terms = tokenizeStrategyQuery([query, topic].filter(Boolean).join(' '));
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
      schema.hasLogic ? 'logic' : "NULL AS logic",
    ].join(', ');

    const detectedScenario = detectScenario([query, topic].filter(Boolean).join(' '), scenario);
    const minPagesNum = Math.max(1, Number(minPages) || 4);

    // Pass 1: 100% Full-Library Deck-Level Sweep (zero 4000-row truncation across all decks)
    const deckAggCols = [
      `${dh} AS deck_hash`,
      schema.hasFileName ? 'MAX(file_name) AS file_name' : "'' AS file_name",
      'COUNT(*) AS total_pages',
      schema.hasBusinessTopic ? "GROUP_CONCAT(business_topic, '||') AS topics_all" : "'' AS topics_all",
    ].join(', ');
    const allDecks = db
      .prepare(`SELECT ${deckAggCols} FROM ${tbl} WHERE ${dh} IS NOT NULL AND ${dh} != '' AND ${statusClause} GROUP BY ${dh} HAVING COUNT(*) >= ?`)
      .all(minPagesNum);

    const deckMetaByHash = new Map();
    const pass1Ranked = [];
    for (const row of allDecks) {
      const hash = String(row.deck_hash);
      const fileName = row.file_name ? String(row.file_name) : '';
      const topicsAll = row.topics_all ? String(row.topics_all) : '';
      const topicsStr = [...new Set(topicsAll.split('||').filter(Boolean))].join(',');
      const totalPages = Number(row.total_pages) || 0;
      const fnameLower = fileName.toLowerCase();
      const topicsLower = topicsStr.toLowerCase();
      let fileTermMatches = 0;
      let topicTermMatches = 0;
      for (const t of terms) {
        const tl = t.toLowerCase();
        if (fnameLower.includes(tl)) fileTermMatches++;
        else if (topicsLower.includes(tl)) topicTermMatches++;
      }
      if (topic && !topicsLower.includes(String(topic).toLowerCase()) && !fnameLower.includes(String(topic).toLowerCase())) {
        continue;
      }
      const scen = detectedScenario
        ? scoreDeckScenarioDominance(topicsAll, fileName, detectedScenario.id)
        : { affinity: 0.5, targetHits: 0, competingScenario: null, competingHits: 0 };
      const preScore =
        fileTermMatches * 22 +
        topicTermMatches * 10 +
        (detectedScenario ? (scen.targetHits > 0 && !scen.competingScenario ? 28 * scen.affinity : (scen.competingScenario ? -18 : 0)) : 0);
      const meta = { deckHash: hash, fileName, topicsStr, topicsAll, totalPages, fileTermMatches, topicTermMatches, preScore };
      deckMetaByHash.set(hash, meta);
      if (terms.length === 0 || fileTermMatches > 0 || topicTermMatches > 0 || (detectedScenario && scen.targetHits > 0 && !scen.competingScenario)) {
        pass1Ranked.push(meta);
      }
    }
    pass1Ranked.sort((a, b) => b.preScore - a.preScore || b.totalPages - a.totalPages);

    // Pass 2: Full-library page-level grouped hit count (captures decks whose slide titles match even if filename is generic)
    const candidateHashSet = new Set(pass1Ranked.slice(0, 45).map((d) => d.deckHash));
    if (terms.length > 0) {
      const pageFields = [
        schema.hasRawTitle ? 'raw_title' : null,
        schema.hasBusinessTopic ? 'business_topic' : null,
        schema.hasBusinessPurpose ? 'business_purpose' : null,
        schema.hasLogic ? 'logic' : null,
      ].filter(Boolean);
      if (pageFields.length > 0) {
        const orClauses = [];
        const params = [];
        for (const t of terms.slice(0, 8)) {
          const like = `%${t}%`;
          orClauses.push(`(${pageFields.map((f) => `${f} LIKE ?`).join(' OR ')})`);
          for (let i = 0; i < pageFields.length; i++) params.push(like);
        }
        const whereParts = [`${dh} IS NOT NULL`, `${dh} != ''`, statusClause, `(${orClauses.join(' OR ')})`];
        if (topic && schema.hasBusinessTopic) {
          whereParts.push('business_topic LIKE ?');
          params.push(`%${topic}%`);
        }
        const hitGroups = db
          .prepare(`SELECT ${dh} AS deck_hash, COUNT(*) AS hit_pages FROM ${tbl} WHERE ${whereParts.join(' AND ')} GROUP BY ${dh} ORDER BY hit_pages DESC LIMIT 50`)
          .all(...params);
        for (const hg of hitGroups) {
          const h = String(hg.deck_hash);
          if (deckMetaByHash.has(h)) candidateHashSet.add(h);
        }
      }
    }

    const candidateHashes = Array.from(candidateHashSet).slice(0, 80);
    const matchedRows = [];
    if (candidateHashes.length > 0) {
      const placeholders = candidateHashes.map(() => '?').join(',');
      matchedRows.push(
        ...db
          .prepare(`SELECT ${selectCols} FROM ${tbl} WHERE ${dh} IN (${placeholders}) AND ${statusClause}`)
          .all(...candidateHashes),
      );
    }

    // Aggregate matched rows into deck-level candidates
    /** @type {Map<string, any>} */
    const byDeck = new Map();
    for (const r of matchedRows) {
      const hash = String(r.deck_hash);
      if (!byDeck.has(hash)) {
        const meta = deckMetaByHash.get(hash);
        byDeck.set(hash, {
          deckHash: hash,
          fileName: r.file_name ? String(r.file_name) : (meta?.fileName || ''),
          totalPages: meta?.totalPages ?? 0,
          matchedPages: [],
          allPagesSample: [],
          topics: new Set(),
          purposes: new Set(),
          pageHitCount: 0,
          distinctTermsHit: new Set(),
        });
      }
      const d = byDeck.get(hash);
      if (!d.fileName && r.file_name) d.fileName = String(r.file_name);
      if (r.business_topic) d.topics.add(String(r.business_topic));
      if (r.business_purpose) d.purposes.add(String(r.business_purpose));

      const fnameLower = String(r.file_name || '').toLowerCase();
      const pageHay = [r.raw_title, r.business_topic, r.business_purpose, r.logic].filter(Boolean).join(' ').toLowerCase();
      let rowTermHits = 0;
      for (const t of terms) {
        const tl = t.toLowerCase();
        if (fnameLower.includes(tl)) {
          d.distinctTermsHit.add(`f:${tl}`);
        }
        if (pageHay.includes(tl)) {
          rowTermHits++;
          d.distinctTermsHit.add(`p:${tl}`);
        }
      }
      const pageEntry = {
        physicalPage: r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : null,
        contentPageId: String(r.content_page_id),
        pageType: r.page_type ?? null,
        businessPurpose: r.business_purpose ?? null,
        rawTitle: r.raw_title ?? null,
        termHits: rowTermHits,
      };
      if (d.allPagesSample.length < 6) d.allPagesSample.push(pageEntry);
      if (terms.length === 0 || rowTermHits > 0) {
        d.pageHitCount += Math.max(1, rowTermHits);
        d.matchedPages.push(pageEntry);
      }
    }

    const deckHashes = Array.from(byDeck.keys());
    const sourceFileIdMap = new Map();
    if (schema.hasSourceRecordsFileId && schema.sourceRecordsHashCol && deckHashes.length > 0) {
      const srCol = schema.sourceRecordsHashCol;
      for (let i = 0; i < deckHashes.length; i += 400) {
        const chunk = deckHashes.slice(i, i + 400);
        const placeholders = chunk.map(() => '?').join(',');
        try {
          const srRows = db
            .prepare(`SELECT ${srCol} AS deck_hash, source_file_id FROM source_records WHERE ${srCol} IN (${placeholders}) AND source_file_id IS NOT NULL AND source_file_id != ''`)
            .all(...chunk);
          for (const sr of srRows) {
            if (!sourceFileIdMap.has(String(sr.deck_hash))) {
              sourceFileIdMap.set(String(sr.deck_hash), String(sr.source_file_id));
            }
          }
        } catch { /* ignore */ }
      }
    }

    const scored = [];
    for (const d of byDeck.values()) {
      const totalPages = d.totalPages || d.matchedPages.length;
      if (totalPages < minPagesNum) continue;
      let fileTermMatches = 0;
      const fnameLower = d.fileName.toLowerCase();
      for (const t of terms) {
        if (fnameLower.includes(t.toLowerCase())) fileTermMatches++;
      }
      const distinctPageTerms = [...d.distinctTermsHit].filter((x) => x.startsWith('p:')).length;
      const coverage = Math.min(1, d.matchedPages.length / Math.max(1, totalPages));
      const sampleSource = d.matchedPages.length > 0 ? d.matchedPages : d.allPagesSample;
      const metaAllTopics = deckMetaByHash.get(d.deckHash)?.topicsAll || [...d.topics].join('||');
      const scenScore = detectedScenario
        ? scoreDeckScenarioDominance(metaAllTopics, `${d.fileName} ${sampleSource.slice(0, 6).map((p) => p.rawTitle || '').join(' ')}`, detectedScenario.id)
        : { affinity: 0.5, targetHits: 0, competingScenario: null, competingHits: 0 };
      const scenarioBonus = detectedScenario
        ? (scenScore.targetHits > 0 && !scenScore.competingScenario ? 32 * scenScore.affinity : (scenScore.competingScenario ? -22 : 0))
        : 0;
      const matchScore = Math.round(
        (fileTermMatches * 22 + distinctPageTerms * 12 + Math.min(d.matchedPages.length, 20) * 1.6 + coverage * 15 + scenarioBonus) * 100,
      ) / 100;

      sampleSource.sort((a, b) => {
        if (b.termHits !== a.termHits) return b.termHits - a.termHits;
        return (a.physicalPage ?? 9999) - (b.physicalPage ?? 9999);
      });

      const sourceFileId = sourceFileIdMap.get(d.deckHash) || null;
      const topTopic = [...d.topics][0] || '';
      const anonLabel = topTopic ? `[匿名结构案] ${topTopic}` : `(cluster ${d.deckHash.slice(0, 12)})`;
      scored.push({
        deckHash: d.deckHash,
        shortHash: d.deckHash.slice(0, 12),
        fileName: d.fileName || anonLabel,
        ...(schema.isAnonymousCluster ? { anonymousCluster: true } : {}),
        ...(sourceFileId ? { sourceFileId } : {}),
        totalPages,
        matchedPagesCount: d.matchedPages.length,
        matchScore,
        ...(detectedScenario ? { scenarioAffinity: scenScore.affinity } : {}),
        topics: [...d.topics].slice(0, 5),
        purposes: [...d.purposes].slice(0, 6),
        samplePages: sampleSource.slice(0, 6).map(({ termHits: _th, ...rest }) => rest),
      });
    }

    scored.sort((a, b) => b.matchScore - a.matchScore || b.matchedPagesCount - a.matchedPagesCount || b.totalPages - a.totalPages);
    const top = scored.slice(0, Math.max(1, Math.min(30, Number(limit) || 8)));
    return {
      ok: true,
      mode: 'pure-text-strategy',
      query: String(query || ''),
      topic: topic || null,
      detectedScenario: detectedScenario ? { id: detectedScenario.id, label: detectedScenario.label } : null,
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
             ${schema.hasRawLayout ? 'raw_layout' : "NULL AS raw_layout"},
             ${schema.hasTextSlots ? 'text_slots' : "NULL AS text_slots"},
             ${schema.hasImageSlots ? 'image_slots' : "NULL AS image_slots"},
             ${schema.hasStageCount ? 'stage_count' : "NULL AS stage_count"},
             ${schema.hasDiagramFamily ? 'diagram_family' : "NULL AS diagram_family"},
             ${schema.hasDiagramLabels ? 'diagram_labels' : "NULL AS diagram_labels"}
      FROM ${tbl}
      WHERE ${dh} = ?
      ORDER BY ${orderBy}
    `;
    const rows = db.prepare(sql).all(resolvedHash);
    const fileName = rows.find((r) => r.file_name)?.file_name
      || (rows.find((r) => r.business_topic)?.business_topic ? `[匿名结构案] ${rows.find((r) => r.business_topic).business_topic}` : '');
    let sourceFileId = null;
    if (schema.hasSourceRecordsFileId && schema.sourceRecordsHashCol) {
      try {
        const sr = db
          .prepare(`SELECT source_file_id FROM source_records WHERE ${schema.sourceRecordsHashCol} = ? AND source_file_id IS NOT NULL AND source_file_id != '' LIMIT 1`)
          .get(resolvedHash);
        if (sr?.source_file_id) sourceFileId = String(sr.source_file_id);
      } catch { /* ignore */ }
    }

    const toOptNum = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

    const pages = rows.map((r, idx) => {
      const physicalPage = r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : idx + 1;
      const contentPageId = String(r.content_page_id);
      const textSlots = toOptNum(r.text_slots);
      const imageSlots = toOptNum(r.image_slots);
      const stageCount = toOptNum(r.stage_count);
      if (!compact) {
        return {
          physicalPage,
          contentPageId,
          pageType: r.page_type ?? null,
          businessPurpose: r.business_purpose ?? null,
          businessTopic: r.business_topic ?? null,
          rawTitle: r.raw_title ?? null,
          logic: r.logic ?? null,
          archetype: r.archetype ?? null,
          rawLayout: r.raw_layout ?? null,
          textSlots,
          imageSlots,
          stageCount,
          diagramFamily: r.diagram_family ?? null,
          diagramLabels: r.diagram_labels ?? null,
        };
      }
      // ADR-030 + ADR-062: Compact mode strips null/redundant fields & surfaces 7 pure structural columns under <=14KB cap
      const item = { physicalPage, contentPageId };
      if (r.page_type) item.pageType = r.page_type;
      if (r.raw_title) item.rawTitle = String(r.raw_title).slice(0, 56);
      if (r.business_purpose) item.businessPurpose = r.business_purpose;
      if (r.logic) item.logic = String(r.logic).slice(0, 32);
      if (r.archetype) item.archetype = String(r.archetype).slice(0, 32);
      if (r.raw_layout) item.rawLayout = String(r.raw_layout).slice(0, 44);
      if (textSlots !== null) item.textSlots = textSlots;
      if (imageSlots !== null) item.imageSlots = imageSlots;
      if (stageCount !== null && stageCount > 0) item.stageCount = stageCount;
      if (r.diagram_family) item.diagramFamily = String(r.diagram_family).slice(0, 28);
      if (r.diagram_labels) item.diagramLabels = String(r.diagram_labels).slice(0, 40);
      return item;
    });

    const outlineLines = rows.map((r, idx) => {
      const pNo = r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : idx + 1;
      const pt = r.page_type || '正文';
      const fallbackTitle = [r.business_purpose, r.business_topic, r.archetype].filter(Boolean).join(' · ');
      const title = String(r.raw_title || fallbackTitle || '(无标题)').slice(0, 48);
      const logic = r.logic ? ` | ${String(r.logic).slice(0, 26)}` : '';
      const tSlots = toOptNum(r.text_slots);
      const iSlots = toOptNum(r.image_slots);
      const stg = toOptNum(r.stage_count);
      const structParts = [
        r.archetype ? String(r.archetype).slice(0, 22) : null,
        stg !== null && stg > 0 ? `${stg}阶` : null,
        tSlots !== null || iSlots !== null ? `T${tSlots ?? 0}/I${iSlots ?? 0}` : null,
        r.diagram_family ? String(r.diagram_family).slice(0, 20) : null,
      ].filter(Boolean);
      const structTag = structParts.length > 0 ? ` {${structParts.join('·')}}` : '';
      return `P${String(pNo).padStart(2, '0')} [${pt}] ${title}${logic}${structTag} (${r.content_page_id})`;
    });

    const hasAnyRawTitle = rows.some((r) => String(r.raw_title || '').trim().length > 0);
    const structureOnlyNotice = !hasAnyRawTitle && rows.length > 0
      ? 'This SQLite index provides structural metadata (archetype/rawLayout/textSlots/imageSlots/stageCount/diagramFamily) without raw slide titles; use chapter skeletons and structural signals to adapt outline rhythm.'
      : null;

    // ADR-043: Auto-extract compact chapter-level skeleton tree so M1 can borrow whole-deck or per-chapter architecture first
    const chapters = extractChaptersFromOutlineRows(rows);

    const result = {
      ok: true,
      mode: 'pure-text-strategy',
      compact,
      deckHash: resolvedHash,
      fileName: String(fileName),
      ...(sourceFileId ? { sourceFileId } : {}),
      ...(structureOnlyNotice ? { structureOnlyNotice } : {}),
      slideCount: rows.length,
      chapters,
      outlineLines,
      pages,
    };

    // ADR-062 (P2-1): Enforce strict <=14KB pretty-printed stdout cap in compact mode so multi-deck study never triggers tool truncation
    if (compact) {
      const MAX_COMPACT_BYTES = 14 * 1024;
      const measurePretty = () => Buffer.byteLength(JSON.stringify(result, null, 2), 'utf8');
      if (measurePretty() > MAX_COMPACT_BYTES) {
        result.pages = result.pages.map(({ rawLayout: _rl, diagramLabels: _dl, ...rest }) => rest);
      }
      if (measurePretty() > MAX_COMPACT_BYTES) {
        while (result.pages.length > 0 && measurePretty() > MAX_COMPACT_BYTES) {
          result.pages.pop();
        }
        result.compactTruncated = true;
      }
      if (measurePretty() > MAX_COMPACT_BYTES) {
        while (result.outlineLines.length > 10 && measurePretty() > MAX_COMPACT_BYTES) {
          result.outlineLines.pop();
        }
        result.compactTruncated = true;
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
    '- 用途：仅供 M1 策略总监学习策略推导逻辑、章节节奏与玩法机制（严禁照搬旧品牌与旧数字）。',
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
 * ADR-025 + ADR-062: Pure-text deep study of a reference deck for M1 Strategy Director.
 * Emits a bounded compact strategy digest by default (`maxPages=35`, `<=450` chars/page, `<=16KB` total, repeating chrome stripped);
 * pass `full: true` (`--full`) to dump full raw text.
 */
export async function fetchAndExtractReferenceDeckPureText({
  dbPath,
  deckHash,
  outDir = 'YuanMouPPT/refs_source',
  localFilePath = null,
  maxPages = 35,
  full = false,
  forcePublicTrial = false,
}) {
  const absOutDir = path.resolve(outDir || 'YuanMouPPT/refs_source');
  mkdirSync(absOutDir, { recursive: true });

  let resolvedHash = String(deckHash || '').trim();
  let fileName = localFilePath ? path.basename(localFilePath) : '';
  let sourceFileId = null;

  if (resolvedHash) {
    const outline = await getReferenceDeckOutlinePureText(dbPath, resolvedHash, { forcePublicTrial });
    resolvedHash = outline.deckHash || resolvedHash;
    fileName = outline.fileName || fileName;
    sourceFileId = outline.sourceFileId || null;
  }

  let sourcePath = localFilePath ? path.resolve(localFilePath) : null;
  let downloaded = false;
  if (!sourcePath) {
    if (!sourceFileId) {
      return {
        ok: false,
        reason: 'NO_SOURCE_FILE_ID',
        message: 'Reference deck has no sourceFileId in SQLite index; pass --file <local.pptx|pdf> or rely on ref-deck-outline.',
        deckHash: resolvedHash,
        fileName,
      };
    }
    const fetcher = await loadOptionalLocalSourceFetcher();
    if (!fetcher) {
      return {
        ok: false,
        reason: 'NO_LOCAL_SOURCE_FETCHER',
        message: 'No local custom provider with downloadReferenceSourceFile() is mounted; pass --file <local.pptx|pdf> or rely on ref-deck-outline.',
        deckHash: resolvedHash,
        fileName,
        sourceFileId,
      };
    }
    const dl = await fetcher({ sourceFileId, fileName, outDir: absOutDir });
    sourcePath = dl.filePath;
    downloaded = !dl.cached;
  }

  const extracted = await extractReferenceDeckPureText({ filePath: sourcePath, maxPages });
  const shortHash = (resolvedHash || path.basename(sourcePath, path.extname(sourcePath))).slice(0, 12);
  const textMdPath = path.join(absOutDir, `${shortHash}_text.md`);
  const digest = buildReferenceDigestMarkdown({
    extractedPages: extracted.extractedPages,
    fileName: fileName || path.basename(sourcePath),
    shortHash,
    format: extracted.format,
    totalSlides: extracted.totalSlides,
    full: Boolean(full),
  });
  writeFileSync(textMdPath, digest.content, 'utf8');

  return {
    ok: true,
    deckHash: resolvedHash || null,
    fileName: fileName || path.basename(sourcePath),
    sourcePath,
    downloaded,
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
