/**
 * Million-Scale (`11.8万 -> 100万+` pages) `node:sqlite` Template Index & Sync Engine (v2.0.0-rc.1).
 *
 * Features:
 *   1. Dynamic private cloud provider hook (`custom-providers.local.mjs`).
 *   2. Production `pages` table & real column schema (`content_page_id`, `aesthetic_tier`, `full_sha256`,
 *      `page_type`, `has_logic_structure`, `capacity_tier`, `image_slots`, `text_slots`, `result_slots`,
 *      `page_role`, `business_topic`, `business_purpose`, `archetype`, `diagram_family`, `tone_chrome`,
 *      `raw_layout`, `raw_visual`, `slot_v2`, optional `preview_locator` & `precompiled_ir`, `pages_fts`),
 *      while remaining 100% backward-compatible with legacy `slides` / `slides_fts` test schemas.
 *   3. SHA-256 `latest_index_meta.json` precheck + streaming `createGunzip()` sync.
 *   4. `preview_locator` bounded-concurrency (6) + exponential backoff downloader + 2h TTL cache cleanup.
 *   5. Anti-Frankenstein cross-slide `tone_chrome` polarity match, `deck_hash`/`full_sha256` affinity
 *      & strict intra-slide mutual exclusion.
 */

import { DatabaseSync } from 'node:sqlite';
import { createGunzip } from 'node:zlib';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildCjkBigramFtsMatchExpr,
  detectTonePolarityRich,
  expandPageRoleAliases,
  expandQueryTerms,
  isPhotoDumpSlide,
  loadObjectiveItemQualityMap,
  rerankWithMmr,
  resolveStyleProfile,
  scoreCandidateRecSys,
} from './recsys.mjs';
import { classifyPageNature, detectScenario, scoreDeckScenarioDominance, scoreScenarioAffinity } from '../shared/scenario-taxonomy.mjs';
import { classifySlidePhotoDependency } from '../shared/photo-dependency.mjs';
import {
  clientWantsPlatformMediaSalesKit,
  detectIndustryVertical,
  scoreIndustryVerticalAffinity,
} from '../shared/industry-vertical.mjs';
import { resolveCustomProviderPaths } from '../shared/public-trial.mjs';
import { lookupSyntheticToneClusterShell, synthesizeToneClusteredShells } from './companion-pool.mjs';

const PREVIEW_TTL_MS = 2 * 60 * 60 * 1000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PAGE_TYPE_TO_CN = {
  cover: '封面',
  '封面': '封面',
  agenda: '目录',
  toc: '目录',
  '目录': '目录',
  section: '章节页',
  '章节页': '章节页',
  '过渡页': '章节页',
  content: '正文页',
  '正文页': '正文页',
  '内容页': '正文页',
  ending: '封底',
  closing: '封底',
  '封底': '封底',
  '尾页': '封底',
};

export async function loadCustomProvider(overridePath) {
  for (const p of resolveCustomProviderPaths(import.meta.url, overridePath)) {
    if (existsSync(p)) {
      const mod = await import(pathToFileURL(path.resolve(p)).href);
      return mod.default || mod;
    }
  }
  return null;
}

export function cleanupPreviewCache(cacheDir) {
  if (!existsSync(cacheDir)) return { removed: 0 };
  const now = Date.now();
  let removed = 0;
  for (const name of readdirSync(cacheDir)) {
    const full = path.join(cacheDir, name);
    try {
      const st = statSync(full);
      if (st.isFile() && now - st.mtimeMs > PREVIEW_TTL_MS) {
        rmSync(full, { force: true });
        removed++;
      }
    } catch {
      // ignore race
    }
  }
  return { removed };
}

/**
 * Resolve remote metadata schema (supports real production
 * `{ version, updated_at, full_db_bytes, full_db_sha256, full_gz_mb, lite_gz_mb, checks }`
 * even when `url` is absent and `openDownloadStream()` is used).
 */
export function normalizeIndexMeta(remoteMeta, preferHot4Star = true) {
  if (!remoteMeta || typeof remoteMeta !== 'object') {
    throw new Error('Invalid latest_index_meta.json: empty object');
  }
  if (remoteMeta.full_db_sha256 || remoteMeta.lite_db_sha256) {
    const hasLite = Boolean(remoteMeta.lite_db_sha256 || remoteMeta.lite_url || remoteMeta.lite_gz_mb);
    const useLite = preferHot4Star && hasLite;
    const sha256 = useLite
      ? (remoteMeta.lite_db_sha256 || remoteMeta.full_db_sha256)
      : (remoteMeta.full_db_sha256 || remoteMeta.lite_db_sha256);
    const url = useLite
      ? (remoteMeta.lite_url || remoteMeta.full_url || remoteMeta.url || null)
      : (remoteMeta.full_url || remoteMeta.lite_url || remoteMeta.url || null);
    return {
      version: remoteMeta.version || null,
      updatedAt: remoteMeta.updated_at || null,
      variant: useLite ? 'lite' : 'full',
      sha256,
      fullDbBytes: remoteMeta.full_db_bytes || null,
      fullGzMb: remoteMeta.full_gz_mb || null,
      liteGzMb: remoteMeta.lite_gz_mb || null,
      url,
      encoding: 'gzip',
      checks: remoteMeta.checks || null,
    };
  }

  const targetEntry =
    preferHot4Star && remoteMeta.hot4Star?.url
      ? remoteMeta.hot4Star
      : remoteMeta.full || remoteMeta;

  return {
    version: remoteMeta.version || null,
    updatedAt: remoteMeta.updated_at || null,
    variant: preferHot4Star && remoteMeta.hot4Star?.url ? 'hot4Star' : 'full',
    sha256: targetEntry?.sha256 || null,
    url: targetEntry?.url || null,
    encoding: targetEntry?.encoding || (targetEntry?.url?.endsWith('.gz') ? 'gzip' : 'raw'),
    checks: remoteMeta.checks || null,
  };
}

export async function syncIndexStreaming({
  metaUrl,
  localDbPath,
  preferHot4Star = true,
  headers = {},
  fetchImpl = globalThis.fetch,
  fetchMeta,
  downloader,
}) {
  const absDb = path.resolve(localDbPath);
  const metaCachePath = `${absDb}.meta.json`;
  mkdirSync(path.dirname(absDb), { recursive: true });

  let remoteMeta;
  if (typeof fetchMeta === 'function') {
    remoteMeta = await fetchMeta();
  } else {
    if (!metaUrl) throw new Error('syncIndexStreaming requires metaUrl or custom fetchMeta');
    const metaRes = await fetchImpl(metaUrl, { headers });
    if (!metaRes.ok) {
      throw new Error(`Failed to fetch latest_index_meta.json (${metaRes.status})`);
    }
    remoteMeta = await metaRes.json();
  }

  const targetEntry = normalizeIndexMeta(remoteMeta, preferHot4Star);
  if (!targetEntry.sha256 || (!targetEntry.url && typeof downloader !== 'function')) {
    throw new Error('Invalid latest_index_meta.json: missing sha256 or download url/callback');
  }

  if (existsSync(absDb) && existsSync(metaCachePath)) {
    try {
      const localMeta = JSON.parse(readFileSync(metaCachePath, 'utf8'));
      if (localMeta.sha256 === targetEntry.sha256) {
        return {
          status: 'up-to-date',
          version: targetEntry.version,
          variant: targetEntry.variant,
          sha256: targetEntry.sha256,
          bytesDownloaded: 0,
          dbPath: absDb,
        };
      }
    } catch {
      // corrupt meta, re-download
    }
  }

  let nodeReadable;
  if (typeof downloader === 'function') {
    const stream = await downloader(targetEntry);
    nodeReadable = typeof stream?.pipe === 'function' ? stream : Readable.fromWeb(/** @type {any} */ (stream));
  } else {
    const dbRes = await fetchImpl(targetEntry.url, { headers });
    if (!dbRes.ok || !dbRes.body) {
      throw new Error(`Failed to stream index archive from ${targetEntry.url} (${dbRes.status})`);
    }
    nodeReadable = Readable.fromWeb(/** @type {any} */ (dbRes.body));
  }

  const tmpPath = `${absDb}.tmp.${process.pid}`;
  const isGz = targetEntry.encoding === 'gzip' || Boolean(targetEntry.url?.endsWith('.gz'));
  try {
    const outStream = createWriteStream(tmpPath);
    if (isGz) {
      await pipeline(nodeReadable, createGunzip(), outStream);
    } else {
      await pipeline(nodeReadable, outStream);
    }
    renameSync(tmpPath, absDb);
    writeFileSync(
      metaCachePath,
      JSON.stringify(
        {
          version: targetEntry.version,
          updatedAt: targetEntry.updatedAt,
          variant: targetEntry.variant,
          sha256: targetEntry.sha256,
          url: targetEntry.url,
          syncedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf8',
    );
    const finalSize = statSync(absDb).size;
    return {
      status: 'updated',
      version: targetEntry.version,
      variant: targetEntry.variant,
      sha256: targetEntry.sha256,
      dbBytes: finalSize,
      dbPath: absDb,
    };
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

export async function downloadPreviewsWithConcurrency(items, cacheDir, opts = {}) {
  mkdirSync(cacheDir, { recursive: true });
  cleanupPreviewCache(cacheDir);
  const concurrency = Math.max(1, Math.min(12, opts.concurrency ?? 8));
  const maxRetries = opts.maxRetries ?? 2;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;

  if (typeof opts.prefetch === 'function') {
    const uncached = items.filter((it) => it?.slideId && !existsSync(path.join(cacheDir, `${it.slideId}.png`)));
    if (uncached.length > 0) {
      try {
        await opts.prefetch(uncached);
      } catch {
        // Non-fatal: individual workers gracefully fall back to per-item resolution
      }
    }
  }

  const results = new Array(items.length);
  let nextIdx = 0;
  let rateLimitedErr = null;

  const worker = async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      const item = items[idx];
      const outPath = path.join(cacheDir, `${item.slideId}.png`);
      if (existsSync(outPath)) {
        results[idx] = { slideId: item.slideId, status: 'cached', path: outPath };
        continue;
      }
      if (rateLimitedErr) {
        results[idx] = { slideId: item.slideId, status: 'rate_limited', error: rateLimitedErr.message, path: null };
        continue;
      }
      if (!item.previewLocator && typeof opts.downloader !== 'function') {
        results[idx] = { slideId: item.slideId, status: 'missing', path: null };
        continue;
      }
      let lastErr = null;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          let bytes;
          if (typeof opts.downloader === 'function') {
            bytes = await opts.downloader(item);
          } else {
            const res = await fetchImpl(item.previewLocator);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            bytes = new Uint8Array(await res.arrayBuffer());
          }
          writeFileSync(outPath, bytes);
          results[idx] = { slideId: item.slideId, status: 'downloaded', path: outPath };
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (err?.code === 'RATE_LIMITED') { rateLimitedErr = err; break; }
          if (err?.noRetry) break;
          if (attempt < maxRetries) {
            await new Promise((r) => setTimeout(r, 150 * Math.pow(2, attempt)));
          }
        }
      }
      if (lastErr) {
        results[idx] = { slideId: item.slideId, status: lastErr?.code === 'RATE_LIMITED' ? 'rate_limited' : 'error', error: lastErr.message, path: null };
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

/**
 * Dynamically probe production `pages` (11.8万+ real schema) OR legacy `slides` schema.
 */
export function probeIndexCapabilities(db) {
  const tables = new Set(
    db.prepare(`SELECT name FROM sqlite_master WHERE type IN ('table', 'view')`).all().map((r) => String(r.name)),
  );
  const tableName = tables.has('pages') ? 'pages' : tables.has('slides') ? 'slides' : null;
  const ftsTableName = tables.has('pages_fts') ? 'pages_fts' : tables.has('slides_fts') ? 'slides_fts' : null;

  const cols = new Set(
    tableName
      ? db.prepare(`PRAGMA table_info(${tableName})`).all().map((r) => String(r.name))
      : [],
  );

  const idCol = cols.has('content_page_id') ? 'content_page_id' : cols.has('slide_id') ? 'slide_id' : 'content_page_id';
  const tierCol = cols.has('aesthetic_tier') ? 'aesthetic_tier' : cols.has('stars') ? 'stars' : 'aesthetic_tier';
  const deckHashCol = cols.has('full_sha256')
    ? 'full_sha256'
    : cols.has('deck_hash')
      ? 'deck_hash'
      : cols.has('deck_cluster_id')
        ? 'deck_cluster_id'
        : null;
  const pageSeqCol = cols.has('physical_page')
    ? 'physical_page'
    : cols.has('page_seq')
      ? 'page_seq'
      : null;
  const pageRoleCol = cols.has('page_role') ? 'page_role' : cols.has('business_purpose') ? 'business_purpose' : null;

  let ftsMode = null;
  if (ftsTableName) {
    try {
      const ftsCols = new Set(db.prepare(`PRAGMA table_info(${ftsTableName})`).all().map((r) => String(r.name)));
      ftsMode = ftsCols.has('fts_style') ? 'cjk_bigram_v1' : 'legacy_fts5';
    } catch {
      ftsMode = 'legacy_fts5';
    }
  }

  return {
    tableName,
    ftsTableName,
    ftsMode,
    idCol,
    tierCol,
    deckHashCol,
    pageSeqCol,
    pageRoleCol,
    isAnonymousCluster: deckHashCol === 'deck_cluster_id',
    hasPagesTable: tables.has('pages'),
    hasSlidesTable: Boolean(tableName),
    hasFts5: Boolean(ftsTableName),
    hasTaxonomyMeta: tables.has('_taxonomy_meta'),
    hasPageType: cols.has('page_type'),
    hasPageRole: Boolean(pageRoleCol),
    hasArchetype: cols.has('archetype'),
    hasDiagramFamily: cols.has('diagram_family'),
    hasPhysicalPage: Boolean(pageSeqCol),
    hasLogicStructure: cols.has('has_logic_structure'),
    hasCapacityTier: cols.has('capacity_tier'),
    hasImageSlots: cols.has('image_slots'),
    hasTextSlots: cols.has('text_slots'),
    hasResultSlots: cols.has('result_slots'),
    hasBusinessTopic: cols.has('business_topic'),
    hasBusinessPurpose: cols.has('business_purpose'),
    hasVisualTraits: cols.has('visual_traits'),
    hasBackground: cols.has('background'),
    hasLayout: cols.has('layout'),
    hasLocalGraphics: cols.has('local_graphics'),
    hasPreviewLocator: cols.has('preview_locator'),
    hasPreviewFile: cols.has('preview_file'),
    hasPreviewStatus: cols.has('preview_status'),
    hasPageStatus: cols.has('page_status'),
    hasPrecompiledIr: cols.has('precompiled_ir'),
    hasDeckHash: Boolean(deckHashCol),
    hasRawLayout: cols.has('raw_layout'),
    hasRawVisual: cols.has('raw_visual'),
    hasFileName: cols.has('file_name'),
    hasRawTitle: cols.has('raw_title'),
    hasDiagramLabels: cols.has('diagram_labels'),
    hasToneChrome: cols.has('tone_chrome'),
    hasSlotV2: cols.has('slot_v2'),
    hasTransferability: cols.has('transferability'),
    hasPhotoDependency: cols.has('photo_dependency'),
  };
}

export function loadDynamicTaxonomy(db) {
  const caps = probeIndexCapabilities(db);
  if (!caps.hasTaxonomyMeta) return { domains: [], aliases: {} };
  const rows = db.prepare(`SELECT category, canonical, aliases_json FROM _taxonomy_meta`).all();
  const domains = [];
  const aliases = {};
  for (const r of rows) {
    const canon = String(r.canonical);
    if (r.category === 'domain') domains.push(canon);
    try {
      const list = JSON.parse(String(r.aliases_json || '[]'));
      for (const a of list) aliases[String(a).toLowerCase()] = canon;
    } catch {
      // ignore
    }
  }
  return { domains, aliases };
}

export function detectTonePolarity(toneChrome) {
  const s = String(toneChrome || '').toLowerCase();
  if (s.includes('dark') || s.includes('深')) return 'dark';
  if (s.includes('light') || s.includes('浅') || s.includes('白')) return 'light';
  return null;
}

const NON_CONTENT_PAGE_TYPES = new Set(['封面', '目录', '章节页', '封底']);

// Note: `capacity_tier` & tabular-layout scoring is unified directly inside `scoreCandidateRecSys` (recsys.mjs, ADR-036).

/**
 * Full-library FTS5 BM25 recall (supports both CJK Bigram `cjk_bigram_v1` and legacy FTS5 tables).
 * Uses `ORDER BY bm25(...) ASC LIMIT 250` so top semantic hits are never lost to arbitrary rowid truncation.
 * Returns `Map<rowid, normScore (0..1)>`.
 */
function buildSoftFtsBonusMap(db, caps, expandedTerms) {
  const scoreMap = new Map();
  if (!caps.ftsTableName || !Array.isArray(expandedTerms) || expandedTerms.length === 0) return scoreMap;

  let ftsQuery = null;
  if (caps.ftsMode === 'cjk_bigram_v1') {
    ftsQuery = buildCjkBigramFtsMatchExpr(expandedTerms);
  } else {
    const clean = expandedTerms
      .map((t) => String(t).replace(/["'()*:^~{}[\]\\/+|-]+/g, '').trim())
      .filter((t) => t.length >= 2)
      .slice(0, 10);
    if (clean.length > 0) ftsQuery = clean.map((t) => `"${t}"`).join(' OR ');
  }
  if (!ftsQuery) return scoreMap;

  try {
    const ftsRows = db
      .prepare(
        `SELECT rowid AS rid, bm25(${caps.ftsTableName}) AS fts_rank FROM ${caps.ftsTableName} WHERE ${caps.ftsTableName} MATCH ? ORDER BY bm25(${caps.ftsTableName}) ASC LIMIT 250`,
      )
      .all(ftsQuery);
    if (ftsRows.length === 0) return scoreMap;
    // bm25() in SQLite FTS5 is negative (more negative = better match)
    const relevances = ftsRows.map((r) => Math.max(0.01, -Number(r.fts_rank ?? 0)));
    const maxRel = Math.max(0.01, ...relevances);
    for (let i = 0; i < ftsRows.length; i++) {
      const norm = Math.min(1, Math.max(0.1, relevances[i] / maxRel));
      scoreMap.set(Number(ftsRows[i].rid), norm);
    }
  } catch {
    // Graceful degradation: ignore FTS5 syntax errors, preserve 100% structural recall
  }
  return scoreMap;
}

/**
 * Full-Library Multi-Channel Recall + 4-Factor Multiplicative-Gated RecSys + MMR Diversity Reranking (v1.0.0).
 *   - ZERO row deletion: searches ALL 127,515+ pages (dynamically releasing 3-star editorial/lookbook/guochao gems).
 *   - 3 Parallel Recall Channels:
 *       1. Structural B-Tree Recall (widened candidate pool, `business_purpose` alias expansion, 3-tier fallback)
 *       2. Full-Library CJK Bigram FTS5 Visual/Style Recall (`ORDER BY bm25(...) LIMIT 250`)
 *       3. In-Session Deck Affinity Recall (`full_sha256` from current deck session)
 *   - Fine Ranking: 4 Normalized Orthogonal Factors (`S_struct`, `S_style`, `S_craft`, `S_session`) × Hard Gate `G_gate`.
 *   - Reranking: MMR diversity with hard intra-slide cross-deck mutual exclusion.
 */
/**
 * ADR-061: Indexed B-Tree deck hash / cluster ID prefix predicate.
 * Replaces case-insensitive `LIKE 'prefix%'` (which defeats SQLite indexes and forces 2.4s-9.8s full scans on 127K DBs)
 * with exact `=` (for 64-char SHA-256 or exact 15-char `dk_<12hex>` cluster IDs) or case-sensitive range `>= p AND < p+1` (0.1ms).
 */
export function buildDeckHashPrefixSql(col, rawToken, caps, params) {
  let token = String(rawToken || '').trim();
  if (!token) return '1=0';
  if (/^[0-9A-Fa-f]{6,64}$/.test(token)) token = token.toLowerCase();
  const isExact = token.length >= 64 || Boolean(caps?.isAnonymousCluster && /^dk_[a-f0-9]{12}$/i.test(token));
  if (isExact) {
    params.push(token);
    return `${col} = ?`;
  }
  const lastCode = token.charCodeAt(token.length - 1);
  const nextPrefix = token.slice(0, -1) + String.fromCharCode(lastCode + 1);
  params.push(token, nextPrefix);
  return `(${col} >= ? AND ${col} < ?)`;
}

/**
 * ADR-061: Open a single reusable read-only DB context for `batch-search` so 25-slide runs
 * never open/close an 866MB SQLite file or re-probe PRAGMA/taxonomy/item_quality 25 times.
 */
export function openSharedSearchContext(dbPath, { qualityDbPath = undefined } = {}) {
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  const caps = probeIndexCapabilities(db);
  const tax = caps.tableName ? loadDynamicTaxonomy(db) : { domains: [], aliases: {} };
  const qualityMap = loadObjectiveItemQualityMap(qualityDbPath);
  return {
    dbPath,
    db,
    caps,
    tax,
    qualityMap,
    close() {
      try { db.close(); } catch { /* ignore */ }
    },
  };
}

/**
 * ADR-061: Preload all clean content rows for a 1-3 deck cohesive pool in ONE indexed 0.2ms query
 * (uses `buildDeckHashPrefixSql` + unary `+s.page_type` to prevent low-selectivity `pages_page_type_idx` hijack).
 */
export function preloadCohesivePoolRows(sharedCtx, poolHashes = [], { anchorDeckHash = null, minStars = 3 } = {}) {
  if (!sharedCtx?.db || !sharedCtx?.caps?.tableName || !sharedCtx?.caps?.deckHashCol || !Array.isArray(poolHashes) || poolHashes.length === 0) {
    return [];
  }
  const { db, caps } = sharedCtx;
  const tbl = caps.tableName;
  const selectCols = buildSlideSelectColumns(caps, { alias: 's', includeRowid: true });
  const params = [];
  const orScope = poolHashes.map((h) => buildDeckHashPrefixSql(`s.${caps.deckHashCol}`, h, caps, params));
  const where = [`(${orScope.join(' OR ')})`];
  if (caps.hasPreviewStatus) {
    where.push("(s.preview_status IS NULL OR (s.preview_status NOT LIKE '%待补%' AND s.preview_status NOT LIKE '%缺失%' AND s.preview_status NOT LIKE '%受阻%'))");
  }
  if (caps.hasPageStatus) {
    where.push("(s.page_status IS NULL OR s.page_status NOT LIKE '受阻%')");
  }
  if (caps.hasPageType) {
    where.push("+s.page_type IN ('正文页','content')");
  }
  const floor = anchorDeckHash ? Math.min(2, Number(minStars) || 3) : Math.min(3, Number(minStars) || 3);
  where.push(`+s.${caps.tierCol} >= ?`);
  params.push(floor);
  return db.prepare(`SELECT ${selectCols.join(', ')} FROM ${tbl} s WHERE ${where.join(' AND ')} ORDER BY s.${caps.tierCol} DESC LIMIT 600`).all(...params);
}

const INTENT_STOPWORDS = new Set([
  '策略', '方案', '规划', '内容', '分析', '介绍', '总结', '优化', '提升', '核心', '体系', '打法',
  '方向', '场景', '趋势', '价值', '方法', '模式', '机制', '路径', '要点', '综述', '总览', '概述',
  '封面', '目录', '章节', '章节页', '致谢', '收官', '投标', '应标', '提案', '项目', '品牌', '产品',
  '用户', '人群', '市场', '行业', '平台', '小红书', '抖音', '微博', '微信', '种草', '营销', '传播',
]);

/**
 * Extract domain-agnostic high-signal page-intent terms from `page.keywords` + `page.title`
 * (e.g. `Brief Recap`, `KFS`, `ROADMAP`, `SOP`, `用户画像`, `排期`, `报价`, `团队`, `金字塔`, `关键词`).
 */
export function extractPageIntentTerms(page = {}) {
  const kwArr = Array.isArray(page.keywords)
    ? page.keywords.map((k) => String(k || '').trim()).filter(Boolean)
    : (typeof page.keywords === 'string' ? [page.keywords.trim()] : []);
  const titleStr = String(page.title || '').trim();
  const titleHead = titleStr.split(/[：:|｜\-—–]/)[0]?.trim() || '';
  const phrases = [];
  const seen = new Set();
  const pushTerm = (raw) => {
    const t = String(raw || '').replace(/["'()（）「」『』《》【】*:：^~{}[\]\\/+|｜·•—–-]+/g, ' ').trim();
    if (!t || t.length < 2 || t.length > 24) return;
    const low = t.toLowerCase();
    if (seen.has(low) || INTENT_STOPWORDS.has(t)) return;
    seen.add(low);
    phrases.push(t);
  };
  // Preserve multi-word English structural phrases like "Brief Recap" intact before tokenization
  for (const src of [...kwArr, titleHead]) {
    const engMulti = src.match(/[A-Za-z][A-Za-z0-9]*(?:\s+[A-Za-z][A-Za-z0-9]*){1,2}/g) || [];
    for (const em of engMulti) pushTerm(em);
  }
  for (const k of kwArr) {
    if (k.length <= 12) pushTerm(k);
    for (const tok of expandQueryTerms(k).rawTerms) pushTerm(tok);
  }
  if (titleHead) {
    for (const tok of expandQueryTerms(titleHead).rawTerms.slice(0, 4)) pushTerm(tok);
  }
  // Extract distinctive English acronyms/terms (KFS, KOL, KOC, SOP, ROADMAP, KPI, GTM, ROI, SWOT, Brief) from full title
  for (const m of titleStr.matchAll(/\b[A-Za-z][A-Za-z0-9]{2,14}\b/g)) {
    pushTerm(m[0]);
  }
  return phrases.slice(0, 8);
}

/**
 * ADR-061: Single-pass batch page-intent pre-scan across all selectable content pages.
 * Runs AT MOST ONCE per `batch-search` (never 18× per-page table scans!) so canonical PPT page types
 * like `Brief Recap`, `KFS`, `ROADMAP`, `用户画像`, `排期`, `团队介绍` are recalled even on legacy 127K DBs
 * whose `pages_fts` predates `raw_title` indexing (~300ms once vs 11-30s per-page).
 */
export function buildBatchPageIntentRowMap(sharedCtx, pages = [], { minStars = 3, preferredTonePolarity = null } = {}) {
  const byPageId = new Map();
  if (!sharedCtx?.db || !sharedCtx?.caps?.tableName || !Array.isArray(pages) || pages.length === 0) return byPageId;
  const { db, caps } = sharedCtx;
  if (!caps.hasRawTitle && !caps.hasRawLayout && !caps.hasBusinessTopic) return byPageId;

  const pageTermList = [];
  const allUniqueTerms = [];
  const seenGlobal = new Set();
  for (const p of pages) {
    const pt = String(p?.pageType || 'content').trim().toLowerCase();
    if (['cover', 'section', 'ending', 'agenda', 'toc'].includes(pt)) continue;
    const pid = String(p.pageId || `p${String(p.slideIndex).padStart(2, '0')}`);
    const terms = extractPageIntentTerms(p);
    if (terms.length === 0) continue;
    pageTermList.push({ pid, terms });
    for (const t of terms.slice(0, 3)) {
      const low = t.toLowerCase();
      if (!seenGlobal.has(low) && allUniqueTerms.length < 28) {
        seenGlobal.add(low);
        allUniqueTerms.push(t);
      }
    }
  }
  if (allUniqueTerms.length === 0) return byPageId;

  const tbl = caps.tableName;
  const selectCols = buildSlideSelectColumns(caps, { alias: 's', includeRowid: true });
  const params = [Math.max(3, Number(minStars) || 3)];
  const where = [`s.${caps.tierCol} >= ?`];
  if (caps.hasPageType) where.push("+s.page_type IN ('正文页','content')");
  if (caps.hasPreviewStatus) {
    where.push("(s.preview_status IS NULL OR (s.preview_status NOT LIKE '%待补%' AND s.preview_status NOT LIKE '%缺失%' AND s.preview_status NOT LIKE '%受阻%'))");
  }
  if (caps.hasPageStatus) {
    where.push("(s.page_status IS NULL OR s.page_status NOT LIKE '受阻%')");
  }
  if (preferredTonePolarity === 'light' && caps.hasToneChrome) {
    where.push("(s.tone_chrome IS NULL OR s.tone_chrome NOT LIKE 'dark:%')");
  } else if (preferredTonePolarity === 'dark' && caps.hasToneChrome) {
    where.push("(s.tone_chrome IS NULL OR s.tone_chrome NOT LIKE 'light:%')");
  }

  // Prefer `raw_title` when present (127K private DB) + `raw_layout` fallback (13K public trial DB)
  const fields = caps.hasRawTitle
    ? ['s.raw_title', ...(caps.hasDiagramLabels ? ['s.diagram_labels'] : []), ...(caps.hasRawLayout ? ['s.raw_layout'] : [])]
    : [caps.hasRawLayout ? 's.raw_layout' : null, caps.hasBusinessTopic ? 's.business_topic' : null].filter(Boolean);
  if (fields.length === 0) return byPageId;

  // Keep single-pass predicate crisp: check `raw_title` for all terms + `raw_layout` for ASCII/compact terms
  const orParts = [];
  for (const term of allUniqueTerms) {
    if (caps.hasRawTitle) {
      orParts.push('s.raw_title LIKE ?');
      params.push(`%${term}%`);
    } else {
      orParts.push(`(${fields.map((f) => `${f} LIKE ?`).join(' OR ')})`);
      for (let i = 0; i < fields.length; i++) params.push(`%${term}%`);
    }
  }
  where.push(`(${orParts.join(' OR ')})`);
  let rows = [];
  try {
    rows = db.prepare(`SELECT ${selectCols.join(', ')} FROM ${tbl} s WHERE ${where.join(' AND ')} ORDER BY s.${caps.tierCol} DESC LIMIT 600`).all(...params);
  } catch {
    return byPageId;
  }

  for (const { pid, terms } of pageTermList) {
    const lowTerms = terms.map((t) => t.toLowerCase());
    const matched = [];
    for (const r of rows) {
      const hay = `${r.raw_title || ''} ${r.diagram_labels || ''} ${r.business_topic || ''} ${r.raw_layout || ''}`.toLowerCase();
      let hits = 0;
      for (const lt of lowTerms) {
        if (hay.includes(lt)) hits++;
      }
      if (hits > 0) matched.push({ row: r, hits, stars: Number(r.stars || 0) });
    }
    if (matched.length > 0) {
      matched.sort((a, b) => b.hits - a.hits || b.stars - a.stars);
      byPageId.set(pid, matched.slice(0, 24).map((m) => m.row));
    }
  }
  return byPageId;
}

/**
 * Single-source SQL column projection for slide queries across `searchSlidesV2`, `lookupSlideById`,
 * `fetchDeckShellSlides`, and `searchVisualShellTrio` (ADR-042 — prevents column typos like `hasHasLogic`).
 */
function buildSlideSelectColumns(caps, { alias = '', includeRowid = false, includePhysicalPage = false } = {}) {
  const p = alias ? `${alias}.` : '';
  return [
    ...(includeRowid ? [`${p}rowid AS _rowid`] : []),
    `${p}${caps.idCol} AS slide_id`,
    caps.deckHashCol ? `${p}${caps.deckHashCol} AS deck_hash` : "'' AS deck_hash",
    caps.hasFileName ? `${p}file_name` : "'' AS file_name",
    ...(includePhysicalPage ? [caps.pageSeqCol ? `${p}${caps.pageSeqCol} AS physical_page` : 'NULL AS physical_page'] : []),
    caps.pageRoleCol ? `${p}${caps.pageRoleCol} AS page_role` : 'NULL AS page_role',
    caps.hasArchetype ? `${p}archetype` : "'' AS archetype",
    caps.hasDiagramFamily ? `${p}diagram_family` : 'NULL AS diagram_family',
    `${p}${caps.tierCol} AS stars`,
    caps.hasPageType ? `${p}page_type` : 'NULL AS page_type',
    caps.hasLogicStructure ? `${p}has_logic_structure` : 'NULL AS has_logic_structure',
    caps.hasCapacityTier ? `${p}capacity_tier` : 'NULL AS capacity_tier',
    caps.hasImageSlots ? `${p}image_slots` : 'NULL AS image_slots',
    caps.hasTextSlots ? `${p}text_slots` : 'NULL AS text_slots',
    caps.hasResultSlots ? `${p}result_slots` : 'NULL AS result_slots',
    caps.hasBusinessTopic ? `${p}business_topic` : 'NULL AS business_topic',
    caps.hasBusinessPurpose ? `${p}business_purpose` : 'NULL AS business_purpose',
    caps.hasVisualTraits ? `${p}visual_traits` : 'NULL AS visual_traits',
    caps.hasBackground ? `${p}background` : 'NULL AS background',
    caps.hasLayout ? `${p}layout` : 'NULL AS layout',
    caps.hasLocalGraphics ? `${p}local_graphics` : 'NULL AS local_graphics',
    caps.hasPageStatus ? `${p}page_status` : 'NULL AS page_status',
    caps.hasPreviewStatus ? `${p}preview_status` : 'NULL AS preview_status',
    caps.hasToneChrome ? `${p}tone_chrome` : 'NULL AS tone_chrome',
    caps.hasRawLayout ? `${p}raw_layout` : 'NULL AS raw_layout',
    caps.hasRawVisual ? `${p}raw_visual` : 'NULL AS raw_visual',
    caps.hasRawTitle ? `${p}raw_title` : 'NULL AS raw_title',
    caps.hasDiagramLabels ? `${p}diagram_labels` : 'NULL AS diagram_labels',
    caps.hasSlotV2 ? `${p}slot_v2` : 'NULL AS slot_v2',
    caps.hasPreviewLocator ? `${p}preview_locator` : 'NULL AS preview_locator',
    caps.hasPreviewFile ? `${p}preview_file` : 'NULL AS preview_file',
    caps.hasPrecompiledIr ? `${p}precompiled_ir` : 'NULL AS precompiled_ir',
    caps.hasTransferability ? `${p}transferability` : 'NULL AS transferability',
    caps.hasPhotoDependency ? `${p}photo_dependency` : 'NULL AS photo_dependency',
  ];
}

export function searchSlidesV2(dbPath, query = {}) {
  const sharedCtx = query.sharedContext && query.sharedContext.db ? query.sharedContext : null;
  const db = sharedCtx ? sharedCtx.db : new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const caps = sharedCtx ? sharedCtx.caps : probeIndexCapabilities(db);
    if (!caps.tableName) return { capabilities: caps, candidates: [] };

    const tax = sharedCtx ? sharedCtx.tax : loadDynamicTaxonomy(db);
    const profile = resolveStyleProfile(query);
    const effectiveMinStars = query.minStars !== undefined && query.minStars !== null
      ? Number(query.minStars)
      : profile.defaultMinStars;
    const limit = Math.max(1, Math.min(20, query.limit ?? 6));
    const excludeDeckSet = new Set(query.excludeDeckHashes || []);
    const excludeSlideSet = new Set(query.excludeSlideIds || []);
    const sessionCtx = query.sessionContext && typeof query.sessionContext === 'object' ? query.sessionContext : {};
    const preferredDeckSet = new Set(
      query.preferredDeckHashes || sessionCtx.selectedDeckHashes || sessionCtx.preferredDeckHashes || [],
    );
    const effectiveSessionChrome = query.sessionChromeFamily || sessionCtx.dominantChrome || null;
    const effectiveRecentArchetypes = Array.isArray(query.recentArchetypes)
      ? query.recentArchetypes
      : Array.isArray(sessionCtx.recentArchetypes)
        ? sessionCtx.recentArchetypes
        : [];
    const effectivePreferredTone = query.preferredTonePolarity || sessionCtx.dominantTone || null;
    const normalizedQuery = effectivePreferredTone !== query.preferredTonePolarity
      ? { ...query, preferredTonePolarity: effectivePreferredTone }
      : query;

    const tbl = caps.tableName;
    const selectCols = buildSlideSelectColumns(caps, { alias: 's', includeRowid: true });

    const mappedPageType = query.pageType
      ? (PAGE_TYPE_TO_CN[String(query.pageType).trim().toLowerCase()] || PAGE_TYPE_TO_CN[String(query.pageType).trim()] || query.pageType)
      : null;
    const isNonContentPage = Boolean(mappedPageType && NON_CONTENT_PAGE_TYPES.has(mappedPageType));
    const isHeroToneExempt = Boolean(mappedPageType && (mappedPageType === '封面' || mappedPageType === '章节页' || mappedPageType === '封底'));
    const activeScenario = detectScenario(
      [query.deckScenario, query.scenario, query.styleQuery, query.visualQuery, query.keywords].filter(Boolean).join(' '),
      query.scenario || query.deckScenario || null,
    );
    const pageNature = classifyPageNature({
      pageType: query.pageType,
      archetype: query.archetype,
      diagramFamily: query.diagramFamily,
      targetImages: query.targetImages,
      topology: query.capacityTier === 'tabular' ? { usesTable: true } : undefined,
    });
    const deckScopeList = Array.isArray(query.deckScopeHashes)
      ? query.deckScopeHashes.map((s) => String(s).trim()).filter(Boolean)
      : [];
    const mappedArchetype = query.archetype
      ? (tax.aliases[query.archetype.toLowerCase()] || query.archetype)
      : null;
    const vectorOnly = query.vectorOnly === true;
    const roleAliases = !isNonContentPage && query.pageRole ? expandPageRoleAliases(query.pageRole) : [];
    const roleAliasesSet = new Set(roleAliases);

    // ADR-061: Decouple visual `styleQuery` terms from `pageIntentQuery` terms so 9 style adjectives
    // never truncate page keywords (`Brief Recap`, `KFS`, `ROADMAP`, `用户画像`) at `.slice(0, 12)`.
    const hasExplicitIntent = Boolean(query.pageIntentQuery && String(query.pageIntentQuery).trim());
    const styleOnlyText = hasExplicitIntent
      ? [query.styleQuery].filter(Boolean).join(' ')
      : [query.styleQuery, query.visualQuery, query.keywords, query.query].filter(Boolean).join(' ');
    const intentOnlyText = hasExplicitIntent
      ? [query.pageIntentQuery, query.keywords, query.query].filter(Boolean).join(' ')
      : '';
    const { rawTerms: styleRawTerms, expandedTerms: styleExpandedTerms } = expandQueryTerms(styleOnlyText);
    const { rawTerms: intentRawTerms, expandedTerms: intentExpandedTerms } = hasExplicitIntent
      ? expandQueryTerms(intentOnlyText)
      : { rawTerms: [], expandedTerms: [] };
    const rawTerms = hasExplicitIntent
      ? [...new Set([...intentRawTerms, ...styleRawTerms])].slice(0, 16)
      : styleRawTerms;
    const expandedTerms = hasExplicitIntent
      ? [...new Set([...intentExpandedTerms, ...styleExpandedTerms])].slice(0, 20)
      : styleExpandedTerms;

    const buildHygieneClauses = (extraParams = null) => {
      const clauses = [];
      if (caps.hasPreviewStatus && query.includeMissingPreviews !== true) {
        clauses.push("(s.preview_status IS NULL OR (s.preview_status NOT LIKE '%待补%' AND s.preview_status NOT LIKE '%缺失%' AND s.preview_status NOT LIKE '%受阻%'))");
      }
      if (caps.hasPageStatus && query.includeBlockedPages !== true) {
        clauses.push("(s.page_status IS NULL OR s.page_status NOT LIKE '受阻%')");
      }
      if (vectorOnly && caps.hasImageSlots) {
        clauses.push('(s.image_slots = 0 OR s.image_slots IS NULL)');
      }
      if (deckScopeList.length > 0 && caps.deckHashCol && extraParams) {
        const orScope = deckScopeList.map((h) => buildDeckHashPrefixSql(`s.${caps.deckHashCol}`, h, caps, extraParams));
        clauses.push(`(${orScope.join(' OR ')})`);
      }
      return clauses;
    };

    // Channel 2: Full-Library FTS5 Semantic/Style Recall (prioritizes intentTerms when split; skipped when scoped to <=4 cohesive decks)
    const ftsQueryTerms = hasExplicitIntent && intentExpandedTerms.length > 0
      ? [...new Set([...intentExpandedTerms.slice(0, 10), ...styleExpandedTerms.slice(0, 6)])]
      : expandedTerms;
    const ftsNormMap = deckScopeList.length > 0 && deckScopeList.length <= 4
      ? new Map()
      : buildSoftFtsBonusMap(db, caps, ftsQueryTerms);
    const ftsRecallRows = [];
    if (ftsNormMap.size > 0) {
      const rids = Array.from(ftsNormMap.keys());
      const placeholders = rids.map(() => '?').join(',');
      const params = [...rids, Math.min(effectiveMinStars, profile.fallbackMinStars)];
      const where = [`s.rowid IN (${placeholders})`, `+s.${caps.tierCol} >= ?`, ...buildHygieneClauses(params)];
      if (caps.hasPageType && mappedPageType) {
        where.push('+s.page_type = ?');
        params.push(mappedPageType);
      }
      const sql = `SELECT ${selectCols.join(', ')} FROM ${tbl} s WHERE ${where.join(' AND ')}`;
      ftsRecallRows.push(...db.prepare(sql).all(...params));
    }

    // Channel 1: Structural B-Tree Recall (widened pool >= 240, zero premature LIMIT 48 truncation!)
    const structuralPoolLimit = Math.max(240, limit * 40);
    const runTierQuery = ({ includeDiagram, includePageRole, includeArchetype, minStarsFloor }) => {
      const params = [minStarsFloor];
      const where = [`s.${caps.tierCol} >= ?`, ...buildHygieneClauses(params)];

      if (caps.hasPageType && mappedPageType) {
        // ADR-061: Unary `+s.page_type` lets SQLite choose `idx_pages_ortho` instead of scanning 100K rows via `pages_page_type_idx` (38x speedup!)
        const useUnaryPageType = Boolean((includeArchetype && mappedArchetype) || deckScopeList.length > 0);
        where.push(useUnaryPageType ? '+s.page_type = ?' : 's.page_type = ?');
        params.push(mappedPageType);
      }
      if (
        caps.hasLogicStructure &&
        !isNonContentPage &&
        profile.name !== 'editorial' &&
        (mappedPageType === '正文页' || (!mappedPageType && query.requireLogicStructure !== false && query.pageRole))
      ) {
        where.push('s.has_logic_structure = 1');
      }
      if (includePageRole && roleAliases.length > 0 && caps.pageRoleCol) {
        if (roleAliases.length === 1) {
          where.push(`s.${caps.pageRoleCol} = ?`);
          params.push(roleAliases[0]);
        } else {
          where.push(`s.${caps.pageRoleCol} IN (${roleAliases.map(() => '?').join(',')})`);
          params.push(...roleAliases);
        }
      }
      if (includeArchetype && mappedArchetype) {
        where.push('s.archetype = ?');
        params.push(mappedArchetype);
      }
      if (includeDiagram && query.diagramFamily) {
        where.push('s.diagram_family = ?');
        params.push(query.diagramFamily);
      }

      const sql = `
        SELECT ${selectCols.join(', ')}
        FROM ${tbl} s
        WHERE ${where.join(' AND ')}
        ORDER BY s.${caps.tierCol} DESC
        LIMIT ?
      `;
      params.push(structuralPoolLimit);
      return db.prepare(sql).all(...params);
    };

    const tiers = [
      { tier: 1, includeDiagram: true, includePageRole: true, includeArchetype: true, minStarsFloor: effectiveMinStars },
      ...(query.diagramFamily ? [{ tier: 2, includeDiagram: false, includePageRole: true, includeArchetype: true, minStarsFloor: effectiveMinStars }] : []),
      ...((!isNonContentPage && query.pageRole) ? [{ tier: 3, includeDiagram: false, includePageRole: false, includeArchetype: true, minStarsFloor: effectiveMinStars }] : []),
    ];
    if (effectiveMinStars > profile.fallbackMinStars) {
      tiers.push({ tier: 4, includeDiagram: false, includePageRole: false, includeArchetype: Boolean(mappedArchetype), minStarsFloor: profile.fallbackMinStars });
    }

    const mergedById = new Map();
    const recordRow = (row, channel, tierNum) => {
      const sid = String(row.slide_id);
      if (excludeSlideSet.has(sid)) return;
      const dh = String(row.deck_hash || '');
      if (dh && excludeDeckSet.has(dh)) return;
      const existing = mergedById.get(sid);
      if (existing) {
        if (!existing.channels.includes(channel)) existing.channels.push(channel);
        if (tierNum < existing.fallbackTier) existing.fallbackTier = tierNum;
      } else {
        mergedById.set(sid, { row, channels: [channel], fallbackTier: tierNum });
      }
    };

    let structuralCount = 0;
    const anchorDeckHash = query.anchorDeckHash ? String(query.anchorDeckHash).trim() : null;
    if (deckScopeList.length > 0 && caps.deckHashCol) {
      // ADR-045 + ADR-061: Direct indexed scoped-pool scan (or in-memory preloaded pool rows in 0.05ms!).
      // Uses unary `+s.page_type` & `+s.${caps.tierCol}` so SQLite hits `sqlite_autoindex_pages_2` / `pages_cluster_seq_idx` (20,000x faster on 127K!).
      const compFloor = Math.min(effectiveMinStars, 3);
      const anchorFloor = Math.min(effectiveMinStars, 2);
      if (Array.isArray(query.preloadedPoolRows) && !isNonContentPage) {
        for (const r of query.preloadedPoolRows) {
          if (vectorOnly && Number(r.image_slots || 0) > 0) continue;
          if (caps.hasArchetype && mappedArchetype && mappedArchetype !== 'hero_statement' && r.archetype === 'hero_statement') continue;
          const dh = String(r.deck_hash || '');
          const isAnc = Boolean(anchorDeckHash && dh && (dh === anchorDeckHash || dh.startsWith(anchorDeckHash)));
          const st = Number(r.stars || 0);
          if (st < (isAnc ? anchorFloor : compFloor)) continue;
          recordRow(r, 'cohesive_pool', 1);
          structuralCount++;
        }
      } else {
        const sParams = [];
        const sWhere = [...buildHygieneClauses(sParams)];
        if (caps.hasPageType && mappedPageType) {
          sWhere.push('+s.page_type = ?');
          sParams.push(mappedPageType);
        }
        if (caps.hasArchetype && !isNonContentPage && mappedArchetype && mappedArchetype !== 'hero_statement') {
          sWhere.push("(s.archetype IS NULL OR s.archetype != 'hero_statement')");
        }
        if (anchorDeckHash) {
          const aCond = buildDeckHashPrefixSql(`s.${caps.deckHashCol}`, anchorDeckHash, caps, sParams);
          sWhere.push(`((${aCond} AND +s.${caps.tierCol} >= ?) OR +s.${caps.tierCol} >= ?)`);
          sParams.push(anchorFloor, compFloor);
        } else {
          sWhere.push(`+s.${caps.tierCol} >= ?`);
          sParams.push(compFloor);
        }
        const sRows = db
          .prepare(`SELECT ${selectCols.join(', ')} FROM ${tbl} s WHERE ${sWhere.join(' AND ')} ORDER BY s.${caps.tierCol} DESC LIMIT 240`)
          .all(...sParams);
        for (const r of sRows) {
          recordRow(r, 'cohesive_pool', 1);
          structuralCount++;
        }
      }
    } else {
      for (const t of tiers) {
        const rows = runTierQuery(t);
        for (const r of rows) {
          recordRow(r, 'structural', t.tier);
          structuralCount++;
        }
        if (mergedById.size >= Math.max(limit * 12, 80)) break;
      }
    }

    // Merge Channel 2 (Full-Library FTS5 Semantic/Style Recall + optional single-pass Batch Page-Intent rows)
    for (const r of ftsRecallRows) {
      recordRow(r, 'semantic_fts', 2);
    }
    if (deckScopeList.length === 0 && Array.isArray(query.batchIntentRows)) {
      for (const r of query.batchIntentRows) {
        if (vectorOnly && Number(r.image_slots || 0) > 0) continue;
        recordRow(r, 'page_intent', 1);
      }
    }

    // Channel 3: In-Session Deck Affinity & Anchor-Deck Recall (ADR-026 + ADR-061 indexed prefix)
    let deckAffinityCount = 0;
    if (deckScopeList.length === 0 && caps.deckHashCol && (preferredDeckSet.size > 0 || anchorDeckHash)) {
      const hashes = Array.from(preferredDeckSet).slice(0, 6);
      if (anchorDeckHash) {
        // ADR-044: Allow ★2+ clean slides from the user's chosen anchor deck into scoring (external recall stays >=★3)
        const aParams = [];
        const aPred = buildDeckHashPrefixSql(`s.${caps.deckHashCol}`, anchorDeckHash, caps, aParams);
        const aWhere = [aPred, `+s.${caps.tierCol} >= ?`];
        aParams.push(Math.min(effectiveMinStars, 2));
        aWhere.push(...buildHygieneClauses(aParams));
        if (caps.hasPageType && mappedPageType) {
          aWhere.push('+s.page_type = ?');
          aParams.push(mappedPageType);
        }
        const aRows = db.prepare(`SELECT ${selectCols.join(', ')} FROM ${tbl} s WHERE ${aWhere.join(' AND ')} ORDER BY s.${caps.tierCol} DESC LIMIT 60`).all(...aParams);
        for (const r of aRows) {
          recordRow(r, 'anchor_deck', 1);
          deckAffinityCount++;
        }
      }
      if (hashes.length > 0) {
        const params = [...hashes, Math.min(effectiveMinStars, 3)];
        const where = [
          `s.${caps.deckHashCol} IN (${hashes.map(() => '?').join(',')})`,
          `+s.${caps.tierCol} >= ?`,
          ...buildHygieneClauses(params),
        ];
        if (caps.hasPageType && mappedPageType) {
          where.push('+s.page_type = ?');
          params.push(mappedPageType);
        }
        const deckRows = db.prepare(`SELECT ${selectCols.join(', ')} FROM ${tbl} s WHERE ${where.join(' AND ')} LIMIT 60`).all(...params);
        for (const r of deckRows) {
          recordRow(r, 'deck_affinity', 2);
          deckAffinityCount++;
        }
      }
    }

    // Channel 4 (ADR-021 + ADR-027): Same-Scenario Domain Recall — ALWAYS use full Chinese core keywords
    // from `activeScenario.keywords` (never let explicit ASCII `--scenario event` shrink LIKE to `'%event%'`!)
    let scenarioRecallCount = 0;
    if (activeScenario && deckScopeList.length === 0 && (caps.hasFileName || caps.hasBusinessTopic)) {
      const nonAsciiMatched = (activeScenario.matchedTerms || []).filter((t) => /[^\x00-\x7f]/.test(String(t)));
      const zhCoreKws = (activeScenario.keywords || []).filter((t) => /[^\x00-\x7f]/.test(String(t))).slice(0, 18);
      const asciiKws = (activeScenario.keywords || []).filter((t) => !/[^\x00-\x7f]/.test(String(t))).slice(0, 3);
      const scenKws = [...new Set([...nonAsciiMatched, ...zhCoreKws, ...asciiKws])].slice(0, 20);
      if (scenKws.length > 0) {
        const matchFields = [caps.hasFileName ? 's.file_name' : null, caps.hasBusinessTopic ? 's.business_topic' : null].filter(Boolean);
        const runScenarioQuery = (strictArchetype, maxRows) => {
          const params = [Math.min(effectiveMinStars, 3)];
          const where = [`s.${caps.tierCol} >= ?`, ...buildHygieneClauses(params)];
          if (caps.hasPageType && mappedPageType) {
            where.push(strictArchetype && mappedArchetype && pageNature === 'logic' ? '+s.page_type = ?' : 's.page_type = ?');
            params.push(mappedPageType);
          }
          if (strictArchetype && mappedArchetype && pageNature === 'logic') {
            where.push('s.archetype = ?');
            params.push(mappedArchetype);
          }
          const orClauses = [];
          for (const kw of scenKws) {
            orClauses.push(`(${matchFields.map((f) => `${f} LIKE ?`).join(' OR ')})`);
            for (let i = 0; i < matchFields.length; i++) params.push(`%${kw}%`);
          }
          where.push(`(${orClauses.join(' OR ')})`);
          params.push(maxRows);
          try {
            const scenRows = db
              .prepare(`SELECT ${selectCols.join(', ')} FROM ${tbl} s WHERE ${where.join(' AND ')} ORDER BY s.${caps.tierCol} DESC LIMIT ?`)
              .all(...params);
            for (const r of scenRows) {
              recordRow(r, 'scenario_domain', strictArchetype ? 1 : 2);
              scenarioRecallCount++;
            }
          } catch { /* ignore */ }
        };
        runScenarioQuery(true, 160);
        if (scenarioRecallCount < 18 && mappedArchetype && pageNature === 'logic') {
          runScenarioQuery(false, 120);
        }
      }
    }

    const normalizeTransferabilityLabel = (raw) => {
      const s = String(raw || '').trim().toLowerCase();
      if (s === 'universal' || s === 'adaptable' || s === 'scene_specific') return s;
      return null;
    };

    const qualityMap = query.disableItemQuality === true
      ? new Map()
      : (sharedCtx?.qualityMap || loadObjectiveItemQualityMap(query.qualityDbPath));
    const softPenalizeSet = new Set((query.softPenalizeSlideIds || []).map((s) => String(s)));
    const softPenaltyPts = typeof query.softPenaltyPts === 'number' ? query.softPenaltyPts : 14;
    const softPenaltyMap = query.softPenaltyMap instanceof Map ? query.softPenaltyMap : null;

    const scoredCandidates = [];
    for (const entry of mergedById.values()) {
      const { row, channels, fallbackTier } = entry;
      const sid = String(row.slide_id);
      const itemQuality = qualityMap.get(sid) || null;
      if (itemQuality?.blacklisted && query.includeBlacklisted !== true) continue;
      const dh = String(row.deck_hash || '');
      const ftsNormScore = ftsNormMap.get(Number(row._rowid)) || 0;

      const { finalScore: rawFinalScore, sameScenarioMatch, fromAnchorDeck, scenarioAffinity, breakdown } = scoreCandidateRecSys(row, {
        profile,
        query: normalizedQuery,
        mappedArchetype,
        roleAliasesSet,
        ftsNormScore,
        rawTerms,
        expandedTerms,
        styleRawTerms,
        styleExpandedTerms,
        intentRawTerms,
        intentExpandedTerms,
        preferredDeckSet,
        anchorDeckHash,
        sessionChromeFamily: effectiveSessionChrome,
        recentArchetypes: effectiveRecentArchetypes,
        itemQuality,
        activeScenario,
        pageNature,
        isHeroToneExempt,
      });
      const mappedPen = softPenaltyMap?.get(sid) || 0;
      const totalSoftPen = mappedPen + (softPenalizeSet.has(sid) ? softPenaltyPts : 0);
      const finalScore = totalSoftPen > 0
        ? Number(Math.max(1, rawFinalScore - totalSoftPen).toFixed(2))
        : rawFinalScore;

      const imgSlots = row.image_slots !== null && row.image_slots !== undefined ? Number(row.image_slots) : 0;
      const starsVal = Number(row.stars || 0);
      const logicFlag = row.has_logic_structure !== null && row.has_logic_structure !== undefined ? Number(row.has_logic_structure) : 1;
      const transferabilityLabel = normalizeTransferabilityLabel(row.transferability);
      const transferability = transferabilityLabel === 'universal'
        ? 5
        : transferabilityLabel === 'adaptable'
          ? 3
          : transferabilityLabel === 'scene_specific'
            ? 1
            : Math.min(5, Math.max(1, Math.round(
                (starsVal >= 5 ? 3 : starsVal >= 4 ? 2.5 : 1.5) +
                (imgSlots === 0 ? 1.5 : imgSlots <= 1 ? 1.0 : 0.4) +
                (logicFlag === 1 ? 0.5 : 0),
              )));

      scoredCandidates.push({
        slideId: sid,
        score: finalScore,
        scoreBreakdown: breakdown,
        sameScenarioMatch: Boolean(sameScenarioMatch),
        fromAnchorDeck: Boolean(fromAnchorDeck),
        scenarioAffinity: Number(scenarioAffinity ?? 0.5),
        recallChannels: channels,
        transferability,
        transferabilityLabel,
        vectorOnly: imgSlots === 0,
        fallbackTier,
        pageType: row.page_type ?? null,
        hasLogicStructure: row.has_logic_structure !== null && row.has_logic_structure !== undefined ? Number(row.has_logic_structure) : null,
        pageRole: String(row.page_role || ''),
        archetype: String(row.archetype || ''),
        diagramFamily: row.diagram_family ?? null,
        stars: starsVal,
        deckHash: dh || null,
        fileName: row.file_name ? String(row.file_name) : '',
        capacityTier: row.capacity_tier ?? null,
        imageSlots: row.image_slots !== null && row.image_slots !== undefined ? Number(row.image_slots) : null,
        textSlots: row.text_slots !== null && row.text_slots !== undefined ? Number(row.text_slots) : null,
        resultSlots: row.result_slots !== null && row.result_slots !== undefined ? Number(row.result_slots) : null,
        businessTopic: row.business_topic ?? null,
        businessPurpose: row.business_purpose ?? null,
        visualTraits: row.visual_traits ?? null,
        background: row.background ?? null,
        toneChrome: row.tone_chrome ?? null,
        tonePolarity: detectTonePolarityRich(row.tone_chrome, row.background),
        rawLayout: row.raw_layout ?? null,
        rawVisual: row.raw_visual ?? null,
        localGraphics: row.local_graphics ?? null,
        rawTitle: row.raw_title ?? null,
        diagramLabels: row.diagram_labels ?? null,
        photoDependency: classifySlidePhotoDependency(row),
        slotV2: row.slot_v2 ?? null,
        previewLocator: row.preview_locator ?? null,
        previewFile: row.preview_file ? String(row.preview_file) : null,
        precompiledIr: row.precompiled_ir ? JSON.parse(String(row.precompiled_ir)) : null,
      });
    }

    scoredCandidates.sort((a, b) => {
      const diff = b.score - a.score;
      if (Math.abs(diff) > 1e-9) return diff;
      return String(a.slideId).localeCompare(String(b.slideId));
    });

    const candidates = rerankWithMmr(scoredCandidates, limit, query.mmrLambda ?? 0.88, {
      relaxDeckLock: Boolean(query.relaxMmrDeckLock),
    });

    return {
      capabilities: caps,
      styleProfile: profile.name,
      recallStats: {
        structural: structuralCount,
        semanticFts: ftsRecallRows.length,
        deckAffinity: deckAffinityCount,
        scenarioDomain: scenarioRecallCount,
        mergedPool: mergedById.size,
      },
      candidates,
    };
  } finally {
    if (!sharedCtx) db.close();
  }
}

export function searchDecks(dbPath, { minStars = 4, limit = 10, tonePolarity = null } = {}) {
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const caps = probeIndexCapabilities(db);
    if (!caps.tableName || !caps.deckHashCol) return { capabilities: caps, decks: [] };
    const extraWhere = [];
    if (caps.hasPreviewStatus) {
      extraWhere.push("(preview_status IS NULL OR (preview_status NOT LIKE '%待补%' AND preview_status NOT LIKE '%缺失%' AND preview_status NOT LIKE '%受阻%'))");
    }
    if (caps.hasPageStatus) {
      extraWhere.push("(page_status IS NULL OR page_status NOT LIKE '受阻%')");
    }
    const extraClause = extraWhere.length > 0 ? ` AND ${extraWhere.join(' AND ')}` : '';
    const sql = `
      SELECT ${caps.deckHashCol} AS deck_hash,
             COUNT(*) AS page_count,
             ROUND(AVG(${caps.tierCol}), 2) AS avg_stars,
             GROUP_CONCAT(DISTINCT archetype) AS archetypes
             ${caps.hasToneChrome ? ', MAX(tone_chrome) AS sample_tone' : ", '' AS sample_tone"}
      FROM ${caps.tableName}
      WHERE ${caps.deckHashCol} IS NOT NULL AND ${caps.deckHashCol} != '' AND ${caps.tierCol} >= ?${extraClause}
      GROUP BY ${caps.deckHashCol}
      ORDER BY avg_stars DESC, page_count DESC
      LIMIT ?
    `;
    const rows = db.prepare(sql).all(minStars, limit * 3);
    const decks = rows
      .map((r) => ({
        deckHash: String(r.deck_hash),
        pageCount: Number(r.page_count),
        avgStars: Number(r.avg_stars),
        archetypes: String(r.archetypes || '').split(',').filter(Boolean),
        toneChrome: r.sample_tone || null,
        tonePolarity: detectTonePolarity(r.sample_tone),
      }))
      .filter((d) => !tonePolarity || d.tonePolarity === tonePolarity)
      .slice(0, limit);
    return { capabilities: caps, decks };
  } finally {
    db.close();
  }
}

function computeTransferabilityFields(rawTransferability, starsVal, imgSlots, logicFlag = 1) {
  const s = String(rawTransferability || '').trim().toLowerCase();
  const transferabilityLabel = (s === 'universal' || s === 'adaptable' || s === 'scene_specific') ? s : null;
  const transferability = transferabilityLabel === 'universal'
    ? 5
    : transferabilityLabel === 'adaptable'
      ? 3
      : transferabilityLabel === 'scene_specific'
        ? 1
        : Math.min(5, Math.max(1, Math.round(
            (starsVal >= 5 ? 3 : starsVal >= 4 ? 2.5 : 1.5) +
            (imgSlots === 0 ? 1.5 : imgSlots <= 1 ? 1.0 : 0.4) +
            (logicFlag === 1 ? 0.5 : 0),
          )));
  return { transferability, transferabilityLabel };
}

export function lookupSlideById(dbPath, slideId, scoreOpts = null, sharedCtx = null) {
  if (!slideId || (!sharedCtx?.db && (!dbPath || !existsSync(dbPath)))) return null;
  const db = sharedCtx?.db || new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const caps = sharedCtx?.caps || probeIndexCapabilities(db);
    if (!caps.tableName) return null;
    const tbl = caps.tableName;
    const sql = `
      SELECT ${buildSlideSelectColumns(caps, { includePhysicalPage: true }).join(', ')}
      FROM ${tbl}
      WHERE ${caps.idCol} = ?
      LIMIT 1
    `;
    const r = db.prepare(sql).get(String(slideId));
    if (!r) return null;
    const previewStatus = String(r.preview_status || '');
    const pageStatus = String(r.page_status || '');
    if (/待补|缺失|受阻/.test(previewStatus) || /^受阻/.test(pageStatus)) return null;
    const starsVal = Number(r.stars || 0);
    const imgSlots = r.image_slots !== null && r.image_slots !== undefined ? Number(r.image_slots) : 0;
    const logicFlag = r.has_logic_structure !== null && r.has_logic_structure !== undefined ? Number(r.has_logic_structure) : 1;
    const { transferability, transferabilityLabel } = computeTransferabilityFields(r.transferability, starsVal, imgSlots, logicFlag);

    // ADR-036 / ADR-042: Compute real RecSys score & `sameScenarioMatch` with exact object signatures
    let computedScore = null;
    let sameScenarioMatch = false;
    let scenarioAffinity = 0.5;
    let scoreBreakdown = null;
    if (scoreOpts && typeof scoreOpts === 'object') {
      const profile = resolveStyleProfile(scoreOpts);
      const activeScenario = detectScenario(
        `${scoreOpts.scenario || ''} ${scoreOpts.deckScenario || ''} ${scoreOpts.styleQuery || ''}`,
        scoreOpts.scenario || scoreOpts.deckScenario || null,
      );
      const pageNature = classifyPageNature({
        pageType: scoreOpts.pageType,
        archetype: scoreOpts.archetype,
        diagramFamily: scoreOpts.diagramFamily,
        pageRole: scoreOpts.pageRole,
      });
      const hasExpIntent = Boolean(scoreOpts.pageIntentQuery && String(scoreOpts.pageIntentQuery).trim());
      const { rawTerms: styleRawTerms, expandedTerms: styleExpandedTerms } = expandQueryTerms(
        hasExpIntent ? String(scoreOpts.styleQuery || '') : [scoreOpts.styleQuery, scoreOpts.visualQuery].filter(Boolean).join(' '),
      );
      const { rawTerms: intentRawTerms, expandedTerms: intentExpandedTerms } = hasExpIntent
        ? expandQueryTerms(String(scoreOpts.pageIntentQuery || ''))
        : { rawTerms: [], expandedTerms: [] };
      const rawTerms = hasExpIntent ? [...new Set([...intentRawTerms, ...styleRawTerms])] : styleRawTerms;
      const expandedTerms = hasExpIntent ? [...new Set([...intentExpandedTerms, ...styleExpandedTerms])] : styleExpandedTerms;
      const roleAliasesSet = new Set(expandPageRoleAliases(scoreOpts.pageRole));
      const scored = scoreCandidateRecSys(r, {
        profile,
        query: scoreOpts,
        mappedArchetype: scoreOpts.archetype || null,
        roleAliasesSet,
        ftsNormScore: 0,
        rawTerms,
        expandedTerms,
        styleRawTerms,
        styleExpandedTerms,
        intentRawTerms,
        intentExpandedTerms,
        preferredDeckSet: new Set(scoreOpts.preferredDeckHashes || []),
        anchorDeckHash: scoreOpts.anchorDeckHash || null,
        sessionChromeFamily: scoreOpts.sessionChromeFamily || null,
        recentArchetypes: scoreOpts.recentArchetypes || [],
        itemQuality: null,
        activeScenario,
        pageNature,
        isHeroToneExempt: pageNature === 'atmosphere',
      });
      computedScore = scored.finalScore;
      sameScenarioMatch = Boolean(scored.sameScenarioMatch);
      scenarioAffinity = Number(scored.scenarioAffinity ?? 0.5);
      scoreBreakdown = scored.breakdown;
    }

    return {
      slideId: String(r.slide_id),
      ...(computedScore !== null ? { score: computedScore, scoreBreakdown } : {}),
      sameScenarioMatch,
      scenarioAffinity,
      deckHash: String(r.deck_hash || ''),
      fileName: r.file_name ? String(r.file_name) : '',
      physicalPage: r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : null,
      pageType: r.page_type ?? null,
      pageRole: String(r.page_role || ''),
      archetype: String(r.archetype || ''),
      diagramFamily: r.diagram_family ?? null,
      stars: starsVal,
      imageSlots: imgSlots,
      textSlots: r.text_slots !== null && r.text_slots !== undefined ? Number(r.text_slots) : null,
      capacityTier: r.capacity_tier ?? null,
      toneChrome: r.tone_chrome ?? null,
      background: r.background ?? null,
      visualTraits: r.visual_traits ?? null,
      tonePolarity: detectTonePolarityRich(r.tone_chrome, r.background),
      rawLayout: r.raw_layout ?? null,
      rawVisual: r.raw_visual ?? null,
      localGraphics: r.local_graphics ?? null,
      rawTitle: r.raw_title ?? null,
      diagramLabels: r.diagram_labels ?? null,
      photoDependency: classifySlidePhotoDependency(r),
      slotV2: r.slot_v2 ?? null,
      previewLocator: r.preview_locator ?? null,
      previewFile: r.preview_file ? String(r.preview_file) : null,
      precompiledIr: r.precompiled_ir ? JSON.parse(String(r.precompiled_ir)) : null,
      transferability,
      transferabilityLabel,
    };
  } finally {
    if (!sharedCtx?.db) db.close();
  }
}

export function deckOutline(dbPath, deckHash) {
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const caps = probeIndexCapabilities(db);
    if (!caps.tableName || !caps.deckHashCol) return { capabilities: caps, deckHash, slides: [] };
    const hasPhysicalPage = Boolean(caps.pageSeqCol);
    let resolvedHash = String(deckHash || '').trim();
    if (resolvedHash && resolvedHash.length < 64) {
      const pParams = [];
      const pSql = buildDeckHashPrefixSql(caps.deckHashCol, resolvedHash, caps, pParams);
      const hit = db.prepare(`SELECT DISTINCT ${caps.deckHashCol} AS dh FROM ${caps.tableName} WHERE ${pSql} LIMIT 1`).get(...pParams);
      if (hit?.dh) resolvedHash = String(hit.dh);
    }
    const orderBy = hasPhysicalPage
      ? `CAST(${caps.pageSeqCol} AS INTEGER) ASC, ${caps.idCol} ASC`
      : `${caps.idCol} ASC`;
    const sql = `
      SELECT ${caps.idCol} AS slide_id,
             ${hasPhysicalPage ? `${caps.pageSeqCol} AS physical_page` : 'NULL AS physical_page'},
             ${caps.pageRoleCol ? `${caps.pageRoleCol} AS page_role` : "NULL AS page_role"}, archetype, diagram_family,
             ${caps.tierCol} AS stars,
             ${caps.hasPageType ? 'page_type' : "NULL AS page_type"},
             ${caps.hasImageSlots ? 'image_slots' : "NULL AS image_slots"},
             ${caps.hasTextSlots ? 'text_slots' : "NULL AS text_slots"},
             ${caps.hasCapacityTier ? 'capacity_tier' : "NULL AS capacity_tier"},
             ${caps.hasToneChrome ? 'tone_chrome' : "NULL AS tone_chrome"},
             ${caps.hasRawLayout ? 'raw_layout' : "NULL AS raw_layout"},
             ${caps.hasRawVisual ? 'raw_visual' : "NULL AS raw_visual"},
             ${caps.hasTransferability ? 'transferability' : "NULL AS transferability"}
      FROM ${caps.tableName}
      WHERE ${caps.deckHashCol} = ?
      ORDER BY ${orderBy}
    `;
    const rows = db.prepare(sql).all(resolvedHash);
    return {
      capabilities: caps,
      deckHash: resolvedHash,
      slideCount: rows.length,
      slides: rows.map((r) => {
        const starsVal = Number(r.stars || 0);
        const imgSlots = r.image_slots !== null && r.image_slots !== undefined ? Number(r.image_slots) : 0;
        const { transferability, transferabilityLabel } = computeTransferabilityFields(r.transferability, starsVal, imgSlots);
        return {
          slideId: String(r.slide_id),
          physicalPage: r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : null,
          pageType: r.page_type ?? null,
          pageRole: String(r.page_role || ''),
          archetype: String(r.archetype || ''),
          diagramFamily: r.diagram_family ?? null,
          stars: starsVal,
          transferability,
          transferabilityLabel,
          imageSlots: r.image_slots !== null && r.image_slots !== undefined ? Number(r.image_slots) : null,
          textSlots: r.text_slots !== null && r.text_slots !== undefined ? Number(r.text_slots) : null,
          capacityTier: r.capacity_tier ?? null,
          toneChrome: r.tone_chrome ?? null,
          rawLayout: r.raw_layout ?? null,
          rawVisual: r.raw_visual ?? null,
        };
      }),
    };
  } finally {
    db.close();
  }
}

export function harvestPrecompiledIr({ dbPath, slideId, slideIr }) {
  const db = new DatabaseSync(dbPath);
  try {
    const caps = probeIndexCapabilities(db);
    if (!caps.tableName) throw new Error('SQLite DB does not contain a `pages` or `slides` table');
    if (!caps.hasPrecompiledIr) {
      db.exec(`ALTER TABLE ${caps.tableName} ADD COLUMN precompiled_ir TEXT`);
    }
    const payload = typeof slideIr === 'string' ? slideIr : JSON.stringify(slideIr);
    const res = db.prepare(`UPDATE ${caps.tableName} SET precompiled_ir = ? WHERE ${caps.idCol} = ?`).run(payload, slideId);
    return { updated: Number(res.changes), slideId, tableName: caps.tableName };
  } finally {
    db.close();
  }
}

const SHELL_COVER_SET = new Set(['封面', 'cover']);
const SHELL_AGENDA_SET = new Set(['目录', 'agenda', 'toc']);
const SHELL_SECTION_SET = new Set(['章节页', '过渡页', 'section']);
const SHELL_ENDING_SET = new Set(['封底', '致谢', 'ending']);
const SHELL_CONTENT_SET = new Set(['正文页', 'content']);

function formatShellSlideRow(r) {
  if (!r) return null;
  const stars = Number(r.stars || 0);
  const imgSlots = r.image_slots !== null && r.image_slots !== undefined ? Number(r.image_slots) : 0;
  const { transferability, transferabilityLabel } = computeTransferabilityFields(r.transferability, stars, imgSlots);
  return {
    slideId: String(r.slide_id),
    deckHash: String(r.deck_hash || ''),
    fileName: r.file_name ? String(r.file_name) : '',
    physicalPage: r.physical_page !== null && r.physical_page !== undefined ? Number(r.physical_page) : null,
    pageType: r.page_type ?? null,
    stars,
    archetype: String(r.archetype || ''),
    diagramFamily: r.diagram_family ?? null,
    imageSlots: imgSlots,
    textSlots: r.text_slots !== null && r.text_slots !== undefined ? Number(r.text_slots) : null,
    toneChrome: r.tone_chrome ?? null,
    tonePolarity: detectTonePolarityRich(r.tone_chrome, r.background),
    background: r.background ?? null,
    visualTraits: r.visual_traits ?? null,
    rawLayout: r.raw_layout ?? null,
    rawVisual: r.raw_visual ?? null,
    transferability,
    transferabilityLabel,
    previewLocator: r.preview_locator ?? null,
    previewFile: r.preview_file ? String(r.preview_file) : null,
    precompiledIr: r.precompiled_ir ?? null,
  };
}

/**
 * ADR-026: Fetch the cohesive visual shell slides (`cover`, optional `agenda`, `section`, `ending`)
 * for a single chosen `--anchor-deck <hash>` so Cover + Section + Ending stay 100% visually unified.
 */
export function lookupDeckShellSlides(dbPath, deckHashOrPrefix) {
  if (!dbPath || !existsSync(dbPath) || !deckHashOrPrefix) return null;
  const token = String(deckHashOrPrefix).trim();
  if (!token) return null;
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const caps = probeIndexCapabilities(db);
    if (!caps.tableName) return null;
    if (!caps.deckHashCol) {
      return token.startsWith('cluster_')
        ? lookupSyntheticToneClusterShell(db, caps, buildSlideSelectColumns(caps, { includePhysicalPage: true }), formatShellSlideRow, token)
        : null;
    }
    const tbl = caps.tableName;
    const matchParams = [];
    const matchClause = buildDeckHashPrefixSql(caps.deckHashCol, token, caps, matchParams);
    const rows = db.prepare(`
      SELECT ${buildSlideSelectColumns(caps, { includePhysicalPage: true }).join(', ')}
      FROM ${tbl}
      WHERE ${matchClause}
      ORDER BY ${caps.tierCol} DESC${caps.pageSeqCol ? `, ${caps.pageSeqCol} ASC` : ''}
    `).all(...matchParams);
    if (rows.length === 0) return null;
    const cleanRows = rows.filter((r) => {
      const ps = String(r.page_status || '');
      const pv = String(r.preview_status || '');
      return !ps.startsWith('受阻') && !/待补|缺失|受阻/.test(pv);
    });
    const pickBest = (typeSet) => {
      const hits = cleanRows.filter((r) => typeSet.has(String(r.page_type || '').trim().toLowerCase()) || typeSet.has(String(r.page_type || '').trim()));
      return hits.length > 0 ? formatShellSlideRow(hits[0]) : null;
    };
    const resolvedHash = String(rows[0].deck_hash || token);
    const cover = pickBest(SHELL_COVER_SET);
    let ending = pickBest(SHELL_ENDING_SET);
    if (!ending && caps.isAnonymousCluster && cover) {
      const eRows = db.prepare(`SELECT ${buildSlideSelectColumns(caps, { includePhysicalPage: true }).join(', ')} FROM ${tbl} WHERE page_type IN ('封底','致谢','ending') ORDER BY ${caps.tierCol} DESC LIMIT 20`).all();
      const covPol = detectTonePolarityRich(cover.tone_chrome, cover.background);
      const hit = eRows.find((e) => detectTonePolarityRich(e.tone_chrome, e.background) === covPol) || eRows[0] || null;
      if (hit) ending = formatShellSlideRow(hit);
    }
    const SHELL_CONTENT_SET = new Set(['正文页', '正文', 'content']);
    const contentHits = cleanRows.filter((r) => SHELL_CONTENT_SET.has(String(r.page_type || '').trim().toLowerCase()) || SHELL_CONTENT_SET.has(String(r.page_type || '').trim()));
    const stdContentHit = contentHits.find((r) => {
      const arch = String(r.archetype || '').trim().toLowerCase();
      const imgCnt = Number(r.image_slots || 0);
      const txtCnt = Number(r.text_slots || 0);
      return arch !== 'hero_statement' && arch !== 'evidence_showcase' && imgCnt <= 1 && txtCnt >= 3;
    }) || contentHits[0] || null;
    const moodContentHit = contentHits.find((r) => {
      const arch = String(r.archetype || '').trim().toLowerCase();
      const txtCnt = Number(r.text_slots || 0);
      return (arch === 'hero_statement' || (txtCnt > 0 && txtCnt <= 3)) && r !== stdContentHit;
    }) || null;
    return {
      deckHash: resolvedHash,
      shortHash: resolvedHash.slice(0, 12),
      fileName: String(rows.find((r) => r.file_name)?.file_name || ''),
      cover,
      agenda: pickBest(SHELL_AGENDA_SET),
      section: pickBest(SHELL_SECTION_SET),
      contentMaster: stdContentHit ? formatShellSlideRow(stdContentHit) : null,
      moodMaster: moodContentHit ? formatShellSlideRow(moodContentHit) : null,
      ending,
    };
  } finally {
    db.close();
  }
}

/**
 * ADR-026: Search complete 3-piece cohesive Visual Shells (`cover + section + ending`, optional `agenda` —
 * NEVER hard-requiring `toc > 0`) across the entire multi-deck SQLite library, scoring by:
 *   1. Visual color/style query match (`--style-query`, e.g. "红金 国风 新春 喜庆")
 *   2. Scenario affinity (`--scenario event|pitch|seeding|...`)
 *   3. Shell aesthetic craft (cover/section/ending star ratings)
 *   4. Structured non-photo-dump content body richness inside the same deck
 * Returns Top `limit` (default 3) visually distinct styles (`A`, `B`, `C`).
 */
export function searchVisualShellsV2(dbPath, opts = {}) {
  const {
    scenario = null,
    styleQuery = '',
    visualQuery = '',
    verticalContext = '',
    verticalTitleText = '',
    minShellStars = 2.5,
    limit = 3,
    excludeDeckHashes = [],
    hasHdHeroAssets = null,
  } = opts;
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const caps = probeIndexCapabilities(db);
    if (!caps.tableName || !caps.hasPageType) {
      return { ok: true, shells: [], totalEligibleDecks: 0 };
    }
    const hygiene = [];
    if (caps.hasPreviewStatus) {
      hygiene.push("(preview_status IS NULL OR (preview_status NOT LIKE '%待补%' AND preview_status NOT LIKE '%缺失%' AND preview_status NOT LIKE '%受阻%'))");
    }
    if (caps.hasPageStatus) {
      hygiene.push("(page_status IS NULL OR page_status NOT LIKE '受阻%')");
    }
    const hygieneSql = hygiene.length > 0 ? `AND ${hygiene.join(' AND ')}` : '';
    if (!caps.deckHashCol) {
      return synthesizeToneClusteredShells(db, caps, buildSlideSelectColumns(caps, { includePhysicalPage: true }), formatShellSlideRow, {
        scenario, styleQuery, visualQuery, minShellStars, limit, excludeDeckHashes, hygieneSql,
      });
    }
    const tbl = caps.tableName;
    const dhCol = caps.deckHashCol;
    const excludeSet = new Set((excludeDeckHashes || []).map((s) => String(s).trim()));
    const combinedStyleText = [styleQuery, visualQuery].filter(Boolean).join(' ');
    const { rawTerms, expandedTerms } = expandQueryTerms(combinedStyleText);
    const activeScenario = detectScenario(`${scenario || ''} ${combinedStyleText}`, scenario);
    const combinedVertText = [verticalContext, combinedStyleText].filter(Boolean).join(' ');
    const targetVertical = verticalContext
      ? detectIndustryVertical(combinedVertText, { titleText: verticalTitleText })
      : detectIndustryVertical(combinedStyleText, { isDeckProbe: true, minHits: 1 });
    const wantsMediaKit = clientWantsPlatformMediaSalesKit(`${verticalTitleText} ${combinedVertText}`);

    // ADR-043: Exclude shells lacking preview locators when the index populates preview_locator (preserves offline synthetic test DBs)
    let requirePreviewLocator = false;
    if (caps.hasPreviewLocator) {
      try {
        const probe = db.prepare(`SELECT 1 AS ok FROM ${tbl} WHERE preview_locator IS NOT NULL AND preview_locator != '' LIMIT 1`).get();
        requirePreviewLocator = Boolean(probe?.ok);
      } catch { /* ignore */ }
    }

    // Step 1: Identify decks possessing a complete 3-piece shell (cover+section+ending); on anonymized curated
    // trial clusters (`deck_cluster_id`), also allow 2-piece Cover+Section shells (with tone-matched ending fallback)
    const allowTwoPieceCluster = Boolean(caps.isAnonymousCluster);
    const deckAggSql = `
      SELECT ${dhCol} AS deck_hash,
             ${caps.hasFileName ? 'MAX(file_name) AS file_name' : "'' AS file_name"},
             ${caps.hasBusinessTopic ? "GROUP_CONCAT(business_topic, '||') AS deck_topics_all" : "'' AS deck_topics_all"},
             COUNT(*) AS total_pages,
             SUM(CASE WHEN page_type IN ('封面','cover') THEN 1 ELSE 0 END) AS cov_cnt,
             SUM(CASE WHEN page_type IN ('章节页','过渡页','section') THEN 1 ELSE 0 END) AS sec_cnt,
             SUM(CASE WHEN page_type IN ('封底','致谢','ending') THEN 1 ELSE 0 END) AS end_cnt,
             SUM(CASE WHEN page_type IN ('目录','agenda','toc') THEN 1 ELSE 0 END) AS toc_cnt,
             SUM(CASE WHEN page_type IN ('正文页','content') AND ${caps.tierCol} >= 3
                       ${caps.hasArchetype ? "AND (archetype IS NULL OR archetype != 'evidence_showcase')" : ''}
                       THEN 1 ELSE 0 END) AS usable_content_cnt,
             ROUND(AVG(CASE WHEN page_type IN ('封面','cover','章节页','过渡页','section','封底','致谢','ending') THEN ${caps.tierCol} END), 2) AS avg_shell_stars,
             MAX(CASE WHEN page_type IN ('封面','cover') THEN ${caps.tierCol} ELSE 0 END) AS max_cover_star
      FROM ${tbl}
      WHERE ${dhCol} IS NOT NULL AND ${dhCol} != '' ${hygieneSql}
      GROUP BY ${dhCol}
      HAVING cov_cnt > 0 AND sec_cnt > 0 ${allowTwoPieceCluster ? '' : 'AND end_cnt > 0'}
    `;
    const eligibleDecks = db.prepare(deckAggSql).all();
    if (eligibleDecks.length === 0) {
      return { ok: true, shells: [], totalEligibleDecks: 0 };
    }

    // Step 2: Fetch shell rows (cover/agenda/section/ending) for all eligible decks in one fast pass
    const shellRowsSql = `
      SELECT ${buildSlideSelectColumns(caps, { includePhysicalPage: true }).join(', ')}
      FROM ${tbl}
      WHERE page_type IN ('封面','cover','目录','agenda','toc','章节页','过渡页','section','封底','致谢','ending')
        AND ${dhCol} IS NOT NULL AND ${dhCol} != '' ${hygieneSql}
      ORDER BY ${caps.tierCol} DESC${caps.pageSeqCol ? `, ${caps.pageSeqCol} ASC` : ''}
    `;
    const shellRowsByDeck = new Map();
    const fallbackEndings = [];
    for (const r of db.prepare(shellRowsSql).all()) {
      const h = String(r.deck_hash);
      if (!shellRowsByDeck.has(h)) shellRowsByDeck.set(h, []);
      shellRowsByDeck.get(h).push(r);
      if (allowTwoPieceCluster && (SHELL_ENDING_SET.has(String(r.page_type || '').trim().toLowerCase()) || SHELL_ENDING_SET.has(String(r.page_type || '').trim()))) {
        fallbackEndings.push(r);
      }
    }

    const scored = [];
    for (const d of eligibleDecks) {
      const dh = String(d.deck_hash);
      if (excludeSet.has(dh) || [...excludeSet].some((ex) => ex && dh.startsWith(ex))) continue;
      const rawAvgStars = Number(d.avg_shell_stars || 0);

      const sRows = shellRowsByDeck.get(dh) || [];
      const hasPreview = (r) => !requirePreviewLocator || Boolean(r?.preview_locator && String(r.preview_locator).trim());
      const pick = (set) =>
        sRows.find((r) => (set.has(String(r.page_type || '').trim().toLowerCase()) || set.has(String(r.page_type || '').trim())) && hasPreview(r)) || null;
      const cover = pick(SHELL_COVER_SET);
      const section = pick(SHELL_SECTION_SET);
      let ending = pick(SHELL_ENDING_SET);
      let borrowedEndingFromTone = false;
      if (!ending && allowTwoPieceCluster && cover && fallbackEndings.length > 0) {
        const covPol = detectTonePolarityRich(cover.tone_chrome, cover.background);
        ending = fallbackEndings.find((e) => hasPreview(e) && detectTonePolarityRich(e.tone_chrome, e.background) === covPol) || fallbackEndings.find(hasPreview) || null;
        borrowedEndingFromTone = Boolean(ending);
      }
      const agenda = pick(SHELL_AGENDA_SET);
      if (!cover || !section || !ending) continue;

      // ADR-079: Evaluate shell craft on the picked 3-piece core (exempting a 1★ thank-you slide carrying a strippable
      // QR/watermark tag when BOTH Cover >= 3★ and Section >= 3★, so top 4A beauty proposals aren't disqualified by ending=1★)
      const coverStar = Number(cover.stars || 0);
      const sectionStar = Number(section.stars || 0);
      const rawEndingStar = Number(ending.stars || 0);
      const effectiveEndingStar = (rawEndingStar <= 1 && coverStar >= 3 && sectionStar >= 3)
        ? Math.min(3, (coverStar + sectionStar) / 2)
        : rawEndingStar;
      const pickedCoreAvgStars = Number(((coverStar + sectionStar + effectiveEndingStar) / 3).toFixed(2));
      const avgStars = Math.max(rawAvgStars, pickedCoreAvgStars);
      if (avgStars < minShellStars) continue;

      const GENERIC_SHELL_STYLE_FILLERS = new Set(['高级', '简约', '现代', '质感', '专业', '大气']);
      const shellVisualBlob = [
        d.file_name,
        ...(!d.file_name ? [cover.raw_layout] : []),
        cover.visual_traits, cover.background, cover.raw_visual, cover.tone_chrome,
        section.visual_traits, section.background, section.raw_visual,
        ending.visual_traits, ending.background,
      ].filter(Boolean).join(' ').toLowerCase();

      // 1. Visual color/style keyword relevance (0..40 pts — strictly visual fields; generic filler adjectives downweighted 0.35x)
      let styleScore = rawTerms.length > 0 ? 4 : 20;
      if (rawTerms.length > 0) {
        let rawHitWeight = 0;
        let rawTotalWeight = 0;
        for (const t of rawTerms) {
          const tl = t.toLowerCase();
          const w = GENERIC_SHELL_STYLE_FILLERS.has(tl) ? 0.35 : 1.0;
          rawTotalWeight += w;
          if (shellVisualBlob.includes(tl)) rawHitWeight += w;
        }
        let expHitWeight = 0;
        for (const t of expandedTerms) {
          const tl = t.toLowerCase();
          const w = GENERIC_SHELL_STYLE_FILLERS.has(tl) ? 0.35 : 1.0;
          if (shellVisualBlob.includes(tl)) expHitWeight += w;
        }
        styleScore = (rawHitWeight / Math.max(0.01, rawTotalWeight)) * 30
          + Math.min(1, expHitWeight / Math.min(5, Math.max(1, expandedTerms.length))) * 10;
      }

      // 2. Deck-wide slide-proportion scenario dominance (ADR-052 / ADR-058 — strictly business_topic + fileName, zero visual pollution)
      let scenScore = 10;
      let scenarioAffinity = 0.5;
      if (activeScenario) {
        const sc = scoreDeckScenarioDominance(d.deck_topics_all || cover.business_topic || '', d.file_name || '', activeScenario.id);
        scenarioAffinity = sc.affinity;
        if (sc.targetHits > 0 && !sc.competingScenario) scenScore = 8 + 20 * sc.affinity;
        else if (sc.competingScenario) {
          scenScore = (activeScenario.id === 'seeding' && sc.competingScenario === 'product') ? -4 : -12;
        }
      }

      // 3. Shell aesthetic craft (0..32 pts — clearly rewards genuine 4-5★ covers & shells)
      const shellMinStar = Math.min(coverStar, sectionStar, effectiveEndingStar);
      const craftScore = Math.min(
        32,
        ((avgStars - 1) / 4) * 22 + (coverStar >= 5 ? 9 : coverStar >= 4 ? 7 : 0) + (shellMinStar >= 3 ? 2 : -4),
      );

      // 4. Structured content body richness + 4-piece shell completeness (ADR-072: content & craft first, zero format bias)
      const usableContentCount = Number(d.usable_content_cnt || 0);
      const fileNameStr = String(d.file_name || '');
      const isPptxSource = /\.pptx$/i.test(fileNameStr);
      const sourceFormat = isPptxSource ? 'pptx' : (/\.pdf$/i.test(fileNameStr) ? 'pdf' : 'other');
      const bodyScore = Math.min(9, Math.sqrt(usableContentCount) * 2.2) + (agenda ? 2.0 : 0) + (borrowedEndingFromTone ? 0 : (allowTwoPieceCluster ? 2.5 : 0));

      // 5. Universal industry-vertical affinity, soft proposal-vs-report kind alignment & cutout guard across ALL scenarios (ADR-079)
      const vertAff = (targetVertical || wantsMediaKit)
        ? scoreIndustryVerticalAffinity(
            targetVertical?.id || null,
            fileNameStr,
            d.deck_topics_all || cover.business_topic || '',
            { clientWantsMediaKit: wantsMediaKit },
          )
        : { relation: 'neutral', deckVertical: null, scoreForShell: 0 };
      let kindShellAdj = 0;
      if (activeScenario && ['seeding', 'pitch', 'product', 'event'].includes(activeScenario.id)) {
        const wantsReportOrGuide = /月报|周报|季报|结案|复盘|攻略|指南|课件|培训/.test(combinedVertText);
        if (!wantsReportOrGuide) {
          if (/月报|周报|季报|结案|复盘报告|攻略|大赛|培训课件/.test(fileNameStr)) kindShellAdj = -14;
        }
      }
      const verticalScore = vertAff.scoreForShell + kindShellAdj;

      // ADR-076 + ADR-078 + ADR-079: Symmetric physical hero-cutout check when client has 0 clean HD hero photos (brand_clean === 0):
      //   - Clashing-vertical product/hardware/vehicle/bottle cutouts get -12
      //   - Non-vertical corporate/event/training/data decks (`targetVertical === null`) still down-rank consumer product cutouts (-10)
      //   - Same-vertical shells receive only a mild -2 nudge toward typography/texture shells so 4A same-industry shells stay eligible
      const heroCutoutBlob = [
        cover.raw_layout, cover.raw_visual, cover.layout,
        section.raw_layout, section.raw_visual, section.layout,
      ].filter(Boolean).join(' ');
      const requiresHdHeroAsset = /(?:瓶身|水瓶|瓶装|矿泉水|水花|酒瓶|饮料|口红|粉底|香水瓶|手机|智能手机|闪钻手机|数码|耳机|家电|冰箱|洗衣机|空调|产品图|产品特写|电动车|两轮车|车型|车身|汽车|鞋靴|人物特写|模特|巨型产品|瓶体)/.test(heroCutoutBlob);
      let hdHeroAdj = 0;
      if (hasHdHeroAssets === false && requiresHdHeroAsset) {
        if (vertAff.relation === 'clash') hdHeroAdj = -12;
        else if (vertAff.relation === 'same') hdHeroAdj = -2;
        else if (vertAff.relation === 'sibling') hdHeroAdj = -5;
        else hdHeroAdj = -10;
      }

      const totalScore = Number((styleScore + scenScore + craftScore + bodyScore + verticalScore + hdHeroAdj).toFixed(2));
      const visualClusterKey = `${detectTonePolarityRich(cover.tone_chrome, cover.background) || 'any'}|${String(cover.tone_chrome || '').toLowerCase()}|${String(cover.background || '').slice(0, 6)}`;
      scored.push({
        deckHash: dh,
        shortHash: dh.slice(0, 12),
        fileName: fileNameStr,
        sourceFormat,
        ...(targetVertical ? { industryRelation: vertAff.relation, ...(vertAff.deckVertical ? { deckVertical: vertAff.deckVertical } : {}) } : {}),
        ...(requiresHdHeroAsset ? { requiresHdHeroAsset: true } : {}),
        totalPages: Number(d.total_pages || 0),
        usableContentCount,
        avgShellStars: avgStars,
        maxCoverStar: Number(cover.stars || 0),
        hasAgenda: Boolean(agenda),
        ...(borrowedEndingFromTone ? { borrowedEndingFromTone: true } : {}),
        scenarioAffinity,
        score: totalScore,
        scoreBreakdown: {
          style: Number(styleScore.toFixed(1)),
          scenario: Number(scenScore.toFixed(1)),
          craft: Number(craftScore.toFixed(1)),
          body: Number(bodyScore.toFixed(1)),
          ...(targetVertical ? { vertical: Number(verticalScore.toFixed(1)) } : {}),
        },
        visualClusterKey,
        slides: {
          cover: formatShellSlideRow(cover),
          ...(agenda ? { agenda: formatShellSlideRow(agenda) } : {}),
          section: formatShellSlideRow(section),
          ending: formatShellSlideRow(ending),
        },
      });
    }

    // ADR-061: High-craft shell floor dominance — when >=3 eligible shells have avgShellStars >= 3.8,
    // penalize low-star shells (< 3.2) so ★2.83 shells cannot invert ahead of ★4+ shells on agenda/filler points.
    const highCraftShells = scored.filter((s) => s.avgShellStars >= 3.8).length;
    if (highCraftShells >= 3) {
      for (const s of scored) {
        if (s.avgShellStars < 3.2) {
          s.score = Number((s.score - 8).toFixed(2));
        }
      }
    }

    scored.sort((a, b) => b.score - a.score || b.avgShellStars - a.avgShellStars || b.usableContentCount - a.usableContentCount);

    // Pick Top `limit` visually distinct shells (avoid near-identical decks from the same visual cluster)
    const chosen = [];
    const usedClusters = new Set();
    const targetLimit = Math.max(1, Math.min(18, Number(limit) || 3));
    for (const cand of scored) {
      if (chosen.length >= targetLimit) break;
      if (!usedClusters.has(cand.visualClusterKey) || scored.length <= targetLimit) {
        chosen.push(cand);
        usedClusters.add(cand.visualClusterKey);
      }
    }
    if (chosen.length < targetLimit) {
      for (const cand of scored) {
        if (chosen.length >= targetLimit) break;
        if (!chosen.some((x) => x.deckHash === cand.deckHash)) chosen.push(cand);
      }
    }

    const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'];
    return {
      ok: true,
      detectedScenario: activeScenario ? { id: activeScenario.id, label: activeScenario.label } : null,
      ...(targetVertical ? { detectedVertical: { id: targetVertical.id, label: targetVertical.label } } : {}),
      styleQuery: combinedStyleText || null,
      totalEligibleDecks: eligibleDecks.length,
      shells: chosen.map((s, idx) => {
        const { visualClusterKey: _vk, ...rest } = s;
        return { shellLabel: letters[idx] || String(idx + 1), ...rest };
      }),
    };
  } finally {
    db.close();
  }
}

/**
 * ADR-029: Compose curated Visual Shell Trio directly from explicit `--decks h1,h2,h3` hashes
 * so M2 can cherry-pick across wider probes and emit clean `shell_trio.png` + Chinese `shell_trio.html`
 * with ZERO ad-hoc Python scripts.
 */
export function composeVisualShellsByDecks(dbPath, deckHashes = [], customTitles = []) {
  if (!dbPath || !existsSync(dbPath)) {
    return { ok: true, shells: [], totalEligibleDecks: 0 };
  }
  const tokens = (deckHashes || []).map((s) => String(s).trim()).filter(Boolean);
  if (tokens.length === 0) return { ok: true, shells: [], totalEligibleDecks: 0 };

  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    const caps = probeIndexCapabilities(db);
    if (!caps.tableName || !caps.deckHashCol) return { ok: true, shells: [], totalEligibleDecks: 0 };
    const tbl = caps.tableName;
    const dhCol = caps.deckHashCol;
    const shells = [];

    for (let i = 0; i < tokens.length; i++) {
      const sh = lookupDeckShellSlides(dbPath, tokens[i]);
      if (!sh || !sh.cover || !sh.section || !sh.ending) continue;
      let totalPages = 0;
      let usableContentCount = 0;
      try {
        const stats = db.prepare(`
          SELECT COUNT(*) AS total_pages,
                 SUM(CASE WHEN page_type IN ('正文页','content') AND ${caps.tierCol} >= 3
                           ${caps.hasArchetype ? "AND (archetype IS NULL OR archetype != 'evidence_showcase')" : ''}
                           THEN 1 ELSE 0 END) AS usable_content_cnt
          FROM ${tbl}
          WHERE ${dhCol} = ?
        `).get(sh.deckHash);
        totalPages = Number(stats?.total_pages || 0);
        usableContentCount = Number(stats?.usable_content_cnt || 0);
      } catch { /* ignore */ }
      const coreStars = [sh.cover, sh.section, sh.ending].map((x) => Number(x?.stars || 0));
      const avgShellStars = Number((coreStars.reduce((a, b) => a + b, 0) / coreStars.length).toFixed(2));
      shells.push({
        shellLabel: letters[shells.length] || String(shells.length + 1),
        styleTitle: customTitles[i] ? String(customTitles[i]).trim() : null,
        deckHash: sh.deckHash,
        shortHash: sh.shortHash,
        fileName: sh.fileName || '',
        totalPages,
        usableContentCount,
        avgShellStars,
        maxCoverStar: Number(sh.cover.stars || 0),
        hasAgenda: Boolean(sh.agenda),
        curated: true,
        slides: {
          cover: sh.cover,
          ...(sh.agenda ? { agenda: sh.agenda } : {}),
          section: sh.section,
          ...(sh.contentMaster ? { contentMaster: sh.contentMaster } : {}),
          ending: sh.ending,
        },
      });
    }
    return {
      ok: true,
      curated: true,
      totalEligibleDecks: shells.length,
      shells,
    };
  } finally {
    db.close();
  }
}
