/**
 * M2 Art Director — Full-Library 4-Factor Multiplicative-Gated Recommendation Engine (v1.0.0).
 *
 * Design Invariants:
 *   1. ZERO row deletion: all 127,515+ pages remain searchable (including 3-star editorial/lookbook/guochao gems).
 *   2. CJK Bigram FTS5 pre-spacing over ONLY the compact core visual/structural columns (~20 MB across 127K rows),
 *      giving 100% recall for 2-char, 3-char, and 4+ char Chinese keywords with zero external SQLite extensions.
 *   3. 4 Normalized Orthogonal Factors × Hard Multiplicative Gate (prevents 5-star mismatch masking):
 *        FinalScore = 100 * (w1*S_struct + w2*S_style + w3*S_craft + w4*S_session) * G_gate
 *   4. ZERO cross-scenario global user-taste contamination:
 *        - Session coherence (`S_session`) adapts strictly within the CURRENT deck session (resets on every new project).
 *        - Cross-project persistence stores ONLY objective item quality signals (blacklisted bad slides, verified high craft, exposure count).
 *   5. MMR diversity & whole-deck slate rhythm reranking (prevents same-template clones and consecutive layout fatigue).
 */

import { existsSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { detectScenario, scoreScenarioAffinity } from '../shared/scenario-taxonomy.mjs';

export const STYLE_PROFILES = Object.freeze({
  consulting: {
    name: 'consulting',
    weights: { struct: 0.38, style: 0.18, craft: 0.28, session: 0.16 },
    defaultMinStars: 4,
    fallbackMinStars: 3,
    starCurve: { 5: 1.0, 4: 0.88, 3: 0.52, 2: 0.22, 1: 0.08 },
    transferabilityBoost: { universal: 0.10, adaptable: 0.03, scene_specific: -0.06 },
  },
  event: {
    name: 'event',
    weights: { struct: 0.28, style: 0.32, craft: 0.24, session: 0.16 },
    defaultMinStars: 3,
    fallbackMinStars: 3,
    starCurve: { 5: 1.0, 4: 0.90, 3: 0.66, 2: 0.34, 1: 0.10 },
    transferabilityBoost: { universal: 0.06, adaptable: 0.04, scene_specific: 0.00 },
  },
  editorial: {
    name: 'editorial',
    weights: { struct: 0.22, style: 0.38, craft: 0.24, session: 0.16 },
    defaultMinStars: 3,
    fallbackMinStars: 3,
    starCurve: { 5: 1.0, 4: 0.90, 3: 0.68, 2: 0.28, 1: 0.10 },
    transferabilityBoost: { universal: 0.03, adaptable: 0.04, scene_specific: 0.02 },
  },
  corporate: {
    name: 'corporate',
    weights: { struct: 0.32, style: 0.26, craft: 0.26, session: 0.16 },
    defaultMinStars: 3,
    fallbackMinStars: 3,
    starCurve: { 5: 1.0, 4: 0.90, 3: 0.64, 2: 0.26, 1: 0.08 },
    transferabilityBoost: { universal: 0.08, adaptable: 0.03, scene_specific: -0.04 },
  },
  seeding: {
    name: 'seeding',
    weights: { struct: 0.28, style: 0.30, craft: 0.24, session: 0.18 },
    defaultMinStars: 3,
    fallbackMinStars: 3,
    starCurve: { 5: 1.0, 4: 0.90, 3: 0.64, 2: 0.26, 1: 0.08 },
    transferabilityBoost: { universal: 0.05, adaptable: 0.04, scene_specific: 0.00 },
  },
  product: {
    name: 'product',
    weights: { struct: 0.30, style: 0.28, craft: 0.26, session: 0.16 },
    defaultMinStars: 3,
    fallbackMinStars: 3,
    starCurve: { 5: 1.0, 4: 0.90, 3: 0.64, 2: 0.28, 1: 0.10 },
    transferabilityBoost: { universal: 0.07, adaptable: 0.04, scene_specific: 0.00 },
  },
  data: {
    name: 'data',
    weights: { struct: 0.40, style: 0.16, craft: 0.28, session: 0.16 },
    defaultMinStars: 4,
    fallbackMinStars: 3,
    starCurve: { 5: 1.0, 4: 0.90, 3: 0.56, 2: 0.20, 1: 0.08 },
    transferabilityBoost: { universal: 0.10, adaptable: 0.03, scene_specific: -0.06 },
  },
});

export const PAGE_ROLE_ALIASES = Object.freeze({
  '策略规划': ['策略规划', '战略规划', '策略总览', '核心策略'],
  '实操执行': ['实操执行', '执行策略', '执行方案', '落地方案'],
  '洞察诊断': ['洞察诊断', '洞察分析', '趋势洞察', '市场洞察', '痛点诊断'],
  '内容示例': ['内容示例', '作品展示', '案例展示', '样机展示'],
  '案例与资源': ['案例与资源', '案例展示', '资源介绍', '作品展示', '达人资源'],
  '结案复盘': ['结案复盘', '复盘总结', '效果复盘', '结案报告'],
});

export const STYLE_SYNONYMS = Object.freeze({
  '画册': ['画册', '杂志', '留白', '实景', '满版', '大片', '摄影', '插画', '画卷', '无框', '意趣'],
  '画册风': ['画册', '杂志', '留白', '实景', '满版', '大片', '摄影', '插画', '画卷', '无框'],
  '国潮': ['国潮', '宋式', '青绿', '水墨', '书法', '祥云', '中式', '传统', '国风', '金线', '朱红'],
  '极简': ['极简', '留白', '浅底', '白底', '克制', '简洁', '无框', '干净', '通透'],
  '科技': ['科技', '暗黑', '深蓝', '纯黑', '霓虹', '渐变', '发光', '立体', '深色'],
  '暗黑': ['暗黑', '纯黑', '深底', '深色', '霓虹', '荧光', '深蓝'],
  '轻奢': ['轻奢', '香槟', '金线', '米白', '质感', '高级', '留白', '画册'],
  '粉金': ['粉金', '香槟金', '裸粉', '玫瑰金', '暖粉', '粉橙', '珊瑚粉', '浅粉', '粉色', '香槟', '金线', '美妆', '优雅'],
  '香槟金': ['香槟金', '香槟', '粉金', '玫瑰金', '暖金', '米白', '金线', '轻奢', '柔光', '高雅'],
  '裸粉': ['裸粉', '浅粉', '粉色', '粉金', '玫瑰金', '温柔', '通透', '干净', '留白'],
  '美妆': ['美妆', '护肤', '彩妆', '粉金', '玫瑰金', '裸粉', '香槟', '轻奢', '通透', '画册', '水润'],
  '公司介绍': ['企业', '品牌', '发展历程', '里程碑', '架构', '商务', '极简', '专业', '简介'],
  '种草': ['小红书', '达人', '笔记', '手机', '样机', '种草', 'KFS', 'KOL', '实拍', '案例'],
  '比稿': ['策略', '漏斗', '矩阵', '框架', '闭环', '打法', '战役', '逻辑'],
  '复盘': ['复盘', '数据', '图表', '趋势', '指标', 'KPI', '对比', '增长'],
  '漏斗': ['漏斗', '转化', '分层', '倒梯形', '金字塔', '链路'],
  '金字塔': ['金字塔', '层级', '阶梯', '递进', '塔尖'],
  '飞轮': ['飞轮', '闭环', '循环', '环形', '生态'],
});

const SEVERE_DEFECT_RE = /乱码|文字重叠|字符重叠|严重重叠|内容仍受阻|无法辨认|残缺破损/;
const PHYSICAL_CORRUPT_RE = /乱码|黑块|破图|内容仍受阻|无法辨认|残缺破损/;
const MODERATE_DEFECT_RE = /偏旧|版面瑕疵|XXX|待填|待补充|占位符|略显杂乱|遮挡|未对齐|生硬遮挡|略刺眼|刺眼|排版粗糙|文字墙|压迫感强|字号极小|密密麻麻|误配|错配/;
const STAR_CRAFT_CEILING = Object.freeze({ 1: 0.30, 2: 0.56, 3: 0.78, 4: 0.93, 5: 1.0 });
const CN_NUM_MAP = Object.freeze({ '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 });

export function hasSevereDefect(row) {
  if (!row || typeof row !== 'object') return false;
  const blob = `${row.visual_traits || row.visualTraits || ''} ${row.raw_visual || row.rawVisual || ''} ${row.page_status || ''}`;
  return SEVERE_DEFECT_RE.test(blob);
}

/**
 * ADR-081 Source 1: True ONLY when a slide's image/preview is physically missing, blocked, or corrupt.
 * Never rejects readable 1-star / 2-star M1-borrowed business slides (e.g. `Message House`, minimal Slogan slides,
 * or lookbook spreads) on subjective aesthetic tier alone.
 */
export function isPhysicallyBrokenSlide(row) {
  if (!row || typeof row !== 'object') return true;
  const pageStatus = String(row.pageStatus ?? row.page_status ?? '').trim();
  const previewStatus = String(row.previewStatus ?? row.preview_status ?? '').trim();
  if (pageStatus.startsWith('受阻')) return true;
  if (/缺失|待补|受阻|失败/.test(previewStatus)) return true;
  const blob = `${row.visual_traits || row.visualTraits || ''} ${row.raw_visual || row.rawVisual || ''} ${pageStatus}`;
  return PHYSICAL_CORRUPT_RE.test(blob);
}

/**
 * Single-source slot/column capacity estimator for both RecSys structural scoring and M2 diagnostics (ADR-044).
 */
export function estimateSlotCapacity(candidate) {
  if (!candidate) return null;
  const slotV2 = candidate.slot_v2 ?? candidate.slotV2;
  if (slotV2) {
    try {
      const parsed = typeof slotV2 === 'string' ? JSON.parse(slotV2) : slotV2;
      if (parsed && typeof parsed === 'object') {
        for (const k of ['columns', 'colCount', 'cardCount', 'cardsCount', 'parallelCount', 'itemCount']) {
          if (typeof parsed[k] === 'number' && parsed[k] > 0) return parsed[k];
        }
        for (const arrKey of ['columns', 'cards', 'items', 'groups', 'slots']) {
          if (Array.isArray(parsed[arrKey]) && parsed[arrKey].length > 0) return parsed[arrKey].length;
        }
      }
    } catch {
      const m = String(slotV2).match(/(\d+)\s*(?:col|cols|card|cards|slot|slots|item|items|栏|列|卡)/i);
      if (m) return Number(m[1]);
    }
  }
  const rawLayout = candidate.raw_layout ?? candidate.rawLayout;
  if (rawLayout) {
    const rawMatch = String(rawLayout).match(/([2-9二三四五六七八])\s*(?:栏|列|大|个|步|环|维|象限|阶段|模块)/);
    if (rawMatch) return CN_NUM_MAP[rawMatch[1]] ?? Number(rawMatch[1]);
  }
  const textSlots = candidate.text_slots ?? candidate.textSlots;
  if (typeof textSlots === 'number' && textSlots > 0) return Math.max(1, textSlots - 2);
  return null;
}

/**
 * Convert text into CJK Bigram pre-spaced tokens + lowercased alphanumeric words.
 * Enables 100% recall for 2-char, 3-char, and 4+ char Chinese phrases under standard SQLite `unicode61` FTS5.
 * @param {string} raw
 * @returns {string}
 */
export function toCjkBigramText(raw) {
  const s = String(raw || '').toLowerCase();
  if (!s.trim()) return '';
  const tokens = [];
  const re = /[\u4e00-\u9fff]+|[a-z0-9]+/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const seg = m[0];
    if (/^[\u4e00-\u9fff]/.test(seg)) {
      if (seg.length === 1) {
        tokens.push(seg);
      } else {
        for (let i = 0; i < seg.length - 1; i++) {
          tokens.push(seg.slice(i, i + 2));
        }
      }
    } else if (seg.length >= 2) {
      tokens.push(seg);
    }
  }
  return tokens.join(' ');
}

/**
 * Expand a query string into normalized terms + style synonyms.
 * @param {string} queryText
 * @returns {{ rawTerms: string[], expandedTerms: string[] }}
 */
export function expandQueryTerms(queryText) {
  const baseRaw = String(queryText || '')
    .replace(/["'()（）「」『』《》【】*:：^~{}[\]\\/+|｜·•—–-]+/g, ' ')
    .split(/[\s,，。；;、]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 12);

  // Decompose compound 4+ char CJK phrases (e.g. "国潮画册风" -> "国潮","画册"; "宋式青绿" -> "宋式","青绿")
  // so FTS5 exact-bigram phrase match doesn't fail on non-contiguous user descriptors.
  const rawSet = new Set();
  for (const t of baseRaw) {
    rawSet.add(t);
    if (/^[\u4e00-\u9fff]{4,}$/.test(t)) {
      let matchedKey = false;
      for (const k of Object.keys(STYLE_SYNONYMS)) {
        if (k.length >= 2 && k.length < t.length && t.includes(k)) {
          rawSet.add(k);
          matchedKey = true;
        }
      }
      if (!matchedKey && t.length === 4) {
        rawSet.add(t.slice(0, 2));
        rawSet.add(t.slice(2, 4));
      } else if (t.length === 5 && t.endsWith('风')) {
        rawSet.add(t.slice(0, 2));
        rawSet.add(t.slice(2, 4));
      }
    }
  }
  const raw = Array.from(rawSet).slice(0, 14);

  // Put literal/decomposed raw terms FIRST so they are never crowded out by broad synonyms
  const expanded = new Set(raw);
  for (const t of raw) {
    for (const [k, syns] of Object.entries(STYLE_SYNONYMS)) {
      if (t === k || t.includes(k)) {
        for (const syn of syns.slice(0, 6)) expanded.add(syn);
      }
    }
  }
  return { rawTerms: raw, expandedTerms: Array.from(expanded).slice(0, 18) };
}

/**
 * Build a safe SQLite FTS5 MATCH query expression compatible with CJK Bigram `pages_fts`.
 * @param {string[]} terms
 * @returns {string | null}
 */
export function buildCjkBigramFtsMatchExpr(terms) {
  const clauses = [];
  const seen = new Set();
  for (const term of terms || []) {
    const bigrammed = toCjkBigramText(term);
    if (!bigrammed || seen.has(bigrammed)) continue;
    seen.add(bigrammed);
    clauses.push(`"${bigrammed.replace(/"/g, '')}"`);
    if (clauses.length >= 16) break;
  }
  return clauses.length > 0 ? clauses.join(' OR ') : null;
}

/**
 * Resolve the active style profile from explicit flag, scenario, archetype, or visual query keywords.
 */
export function resolveStyleProfile(query = {}) {
  const explicit = String(query.styleProfile || query.style || '').trim().toLowerCase();
  if (explicit && STYLE_PROFILES[explicit]) return STYLE_PROFILES[explicit];

  const hint = `${query.styleProfile || ''} ${query.style || ''} ${query.deckScenario || ''} ${query.scenario || ''} ${query.visualQuery || ''} ${query.keywords || ''}`.toLowerCase();
  if (/画册|lookbook|editorial|杂志|国潮|大片|摄影|艺术|意趣|轻奢画/.test(hint)) return STYLE_PROFILES.editorial;
  if (/种草|小红书|达人|kol|笔记|seeding/.test(hint)) return STYLE_PROFILES.seeding;
  if (/公司介绍|企业介绍|融资|bp|corporate|品牌简介/.test(hint)) return STYLE_PROFILES.corporate;
  if (/数据|复盘|看板|kpi|图表|data/.test(hint)) return STYLE_PROFILES.data;

  const detected = detectScenario(hint, query.scenario || query.deckScenario || null);
  if (detected && STYLE_PROFILES[detected.styleProfile]) {
    return STYLE_PROFILES[detected.styleProfile];
  }

  if (query.archetype === 'editorial_freeform' || query.archetype === 'hero_statement') {
    if (typeof query.targetImages === 'number' && query.targetImages >= 1) return STYLE_PROFILES.editorial;
  }
  if (query.archetype === 'dual_chart_insight' || query.archetype === 'kpi_scorecard') {
    return STYLE_PROFILES.data;
  }
  return STYLE_PROFILES.consulting;
}

/**
 * Expand canonical `pageRole` to include legacy `business_purpose` labels in real production DBs.
 * @param {string | undefined | null} role
 * @returns {string[]}
 */
export function expandPageRoleAliases(role) {
  const r = String(role || '').trim();
  if (!r) return [];
  if (PAGE_ROLE_ALIASES[r]) return PAGE_ROLE_ALIASES[r];
  for (const [, list] of Object.entries(PAGE_ROLE_ALIASES)) {
    if (list.includes(r)) return list;
  }
  return [r];
}

/**
 * Extract chrome family (`frameless` / `bordered` / `header_footer` / `logo_corner`) from `tone_chrome`.
 */
export function extractChromeFamily(toneChrome) {
  const s = String(toneChrome || '').toLowerCase();
  const idx = s.indexOf(':');
  return idx >= 0 ? s.slice(idx + 1).trim() || null : null;
}

/**
 * Detect tone polarity (`light` | `dark` | null) from `tone_chrome` or `background`.
 */
export function detectTonePolarityRich(toneChrome, background) {
  const s = `${toneChrome || ''} ${background || ''}`.toLowerCase();
  if (/(?:^|[^a-z])dark(?:$|[^a-z])|深色|深底|纯黑|暗黑|深蓝|深青/.test(s)) return 'dark';
  if (/(?:^|[^a-z])light(?:$|[^a-z])|浅色|白底|浅底|浅灰|纯白|米白/.test(s)) return 'light';
  return null;
}

/**
 * Build or rebuild the full-library CJK Bigram `pages_fts` table across ALL rows (zero row deletion!).
 * Indexes ONLY the compact core visual/structural/topic columns (~20 MB across 127K rows).
 *
 * @param {string} dbPath
 * @returns {{ ok: boolean, dbPath: string, indexedRows: number, elapsedMs: number, mode: string }}
 */
export function buildCjkBigramFtsIndex(dbPath) {
  const t0 = Date.now();
  const db = new DatabaseSync(dbPath);
  try {
    const tables = new Set(
      db.prepare(`SELECT name FROM sqlite_master WHERE type IN ('table', 'view')`).all().map((r) => String(r.name)),
    );
    const tbl = tables.has('pages') ? 'pages' : tables.has('slides') ? 'slides' : null;
    if (!tbl) throw new Error(`No pages or slides table found in ${dbPath}`);
    const cols = new Set(db.prepare(`PRAGMA table_info(${tbl})`).all().map((r) => String(r.name)));

    const colOrEmpty = (c) => (cols.has(c) ? `COALESCE(${c}, '')` : "''");
    const selectSql = `
      SELECT rowid AS rid,
             ${colOrEmpty('visual_traits')} AS visual_traits,
             ${colOrEmpty('background')} AS background,
             ${colOrEmpty('tone_chrome')} AS tone_chrome,
             ${colOrEmpty('layout')} AS layout,
             ${colOrEmpty('local_graphics')} AS local_graphics,
             ${colOrEmpty('diagram_labels')} AS diagram_labels,
             ${colOrEmpty('business_topic')} AS business_topic,
             ${colOrEmpty('raw_title')} AS raw_title,
             ${colOrEmpty('raw_layout')} AS raw_layout,
             ${colOrEmpty('raw_visual')} AS raw_visual
      FROM ${tbl}
    `;

    db.exec('PRAGMA synchronous = OFF');
    db.exec('PRAGMA temp_store = MEMORY');
    db.exec('DROP TABLE IF EXISTS pages_fts');
    db.exec(`CREATE VIRTUAL TABLE pages_fts USING fts5(fts_style, fts_layout, fts_topic, tokenize='unicode61')`);

    const insertStmt = db.prepare('INSERT INTO pages_fts(rowid, fts_style, fts_layout, fts_topic) VALUES (?, ?, ?, ?)');
    const rows = db.prepare(selectSql).all();

    db.exec('BEGIN');
    for (const r of rows) {
      const styleText = toCjkBigramText(`${r.visual_traits} ${r.background} ${r.tone_chrome} ${r.raw_visual}`);
      const layoutText = toCjkBigramText(`${r.layout} ${r.local_graphics} ${r.diagram_labels} ${r.raw_layout}`);
      const topicText = toCjkBigramText(`${r.business_topic} ${r.raw_title}`);
      insertStmt.run(r.rid, styleText, layoutText, topicText);
    }
    db.exec('COMMIT');

    if (tables.has('metadata')) {
      try {
        db.prepare(`INSERT OR REPLACE INTO metadata(key, value) VALUES ('pages_fts_mode', 'cjk_bigram_v1')`).run();
      } catch {
        // metadata schema may vary
      }
    }

    return {
      ok: true,
      dbPath: path.resolve(dbPath),
      indexedRows: rows.length,
      elapsedMs: Date.now() - t0,
      mode: 'cjk_bigram_v1',
    };
  } finally {
    db.close();
  }
}

/**
 * Local Objective Item Quality Store (`~/.yuanmou-ppt/item_quality.sqlite`).
 * Stores ONLY scenario-agnostic objective signals (blacklist, verified craft score, exposure count).
 * NEVER stores global cross-scenario user style preferences.
 */
export function defaultItemQualityDbPath() {
  return path.join(os.homedir(), '.yuanmou-ppt', 'item_quality.sqlite');
}

function openItemQualityDb(qualityDbPath = defaultItemQualityDbPath()) {
  mkdirSync(path.dirname(path.resolve(qualityDbPath)), { recursive: true });
  const db = new DatabaseSync(qualityDbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS item_quality (
      slide_id TEXT PRIMARY KEY,
      blacklisted INTEGER NOT NULL DEFAULT 0,
      blacklist_reason TEXT,
      verified_score REAL,
      exposures INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )
  `);
  return db;
}

export function loadObjectiveItemQualityMap(qualityDbPath = defaultItemQualityDbPath()) {
  const map = new Map();
  if (!qualityDbPath || !existsSync(qualityDbPath)) return map;
  let db;
  try {
    db = new DatabaseSync(qualityDbPath, { open: true, readOnly: true });
    const rows = db.prepare('SELECT slide_id, blacklisted, verified_score, exposures FROM item_quality').all();
    for (const r of rows) {
      map.set(String(r.slide_id), {
        blacklisted: Number(r.blacklisted || 0) === 1,
        verifiedScore: r.verified_score !== null && r.verified_score !== undefined ? Number(r.verified_score) : null,
        exposures: Number(r.exposures || 0),
      });
    }
  } catch {
    // ignore corrupt/missing optional feedback db
  } finally {
    if (db) db.close();
  }
  return map;
}

export function recordObjectiveItemFeedback({ slideId, blacklisted, reason, verifiedScore, qualityDbPath = defaultItemQualityDbPath() }) {
  if (!slideId) throw new Error('recordObjectiveItemFeedback requires slideId');
  const db = openItemQualityDb(qualityDbPath);
  try {
    const existing = db.prepare('SELECT blacklisted, blacklist_reason, verified_score, exposures FROM item_quality WHERE slide_id = ?').get(slideId);
    const nextBlack = blacklisted !== undefined ? (blacklisted ? 1 : 0) : Number(existing?.blacklisted || 0);
    const nextReason = reason !== undefined ? String(reason) : (existing?.blacklist_reason ?? null);
    const nextVerified = verifiedScore !== undefined ? Number(verifiedScore) : (existing?.verified_score ?? null);
    const nextExp = Number(existing?.exposures || 0);
    db.prepare(`
      INSERT OR REPLACE INTO item_quality(slide_id, blacklisted, blacklist_reason, verified_score, exposures, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(slideId, nextBlack, nextReason, nextVerified, nextExp, new Date().toISOString());
    return { ok: true, slideId, blacklisted: nextBlack === 1, verifiedScore: nextVerified, qualityDbPath };
  } finally {
    db.close();
  }
}

export function recordItemExposures(slideIds, qualityDbPath = defaultItemQualityDbPath()) {
  if (!Array.isArray(slideIds) || slideIds.length === 0) return;
  let db;
  try {
    db = openItemQualityDb(qualityDbPath);
    const now = new Date().toISOString();
    const stmt = db.prepare(`
      INSERT INTO item_quality(slide_id, blacklisted, exposures, updated_at)
      VALUES (?, 0, 1, ?)
      ON CONFLICT(slide_id) DO UPDATE SET exposures = exposures + 1, updated_at = excluded.updated_at
    `);
    db.exec('BEGIN');
    for (const sid of slideIds) {
      if (sid) stmt.run(String(sid), now);
    }
    db.exec('COMMIT');
  } catch {
    // non-fatal telemetry
  } finally {
    if (db) db.close();
  }
}

function gaussianKernel(delta, sigma) {
  return Math.exp(-(delta * delta) / (2 * sigma * sigma));
}

/**
 * Detect whether a slide is a full-bleed photo/caption showcase ("贴满实拍图压两行字")
 * unsuitable for structured logic/rules/process/comparison content pages (ADR-026).
 */
export function isTabularCandidateRow(row) {
  const candCap = String(row?.capacity_tier || '').toLowerCase();
  const tblBlob = `${row?.raw_layout || ''} ${row?.slot_v2 || ''} ${row?.visual_traits || ''}`;
  return (
    candCap === 'tabular' ||
    row?.archetype === 'comparison_table' ||
    row?.archetype === 'event_rundown' ||
    row?.archetype === 'swimlane_gantt' ||
    /(?:表格|清单表|排期表|时间表|流程表|总表|对比表|矩阵表|多列表|甘特表|table)/i.test(tblBlob)
  );
}

export function isPhotoDumpSlide(row) {
  if (!row || typeof row !== 'object') return false;
  const arch = String(row.archetype || '').trim().toLowerCase();
  const tone = String(row.tone_chrome || row.toneChrome || '').trim().toLowerCase();
  const textSlots = row.text_slots !== undefined ? row.text_slots : row.textSlots;
  const imgSlots = row.image_slots !== undefined ? row.image_slots : row.imageSlots;
  if (arch === 'evidence_showcase') return true;
  if (tone.startsWith('photo:') && (textSlots === null || textSlots === undefined || Number(textSlots) <= 3)) {
    return true;
  }
  if (arch === 'editorial_freeform' && Number(imgSlots || 0) >= 2 && textSlots !== null && textSlots !== undefined && Number(textSlots) <= 2) {
    return true;
  }
  return false;
}

const NON_COLOR_IDIOMS_RE = /小红书|网红|红利|红海|白皮书|小白|留白|空白|金融|金额|现金|黑科技|黑马|绿色发展|绿色通道|蓝牙|紫禁|黄金时段/g;

/**
 * Symmetric 7-family hue classifier operating STRICTLY on pure visual descriptors (`background`,
 * `tone_chrome`, `visual_traits`, `raw_visual`, or explicit `--style-query`) — NEVER `file_name`,
 * `business_topic`, or `raw_title`, and stripping non-color Chinese idioms first (ADR-036).
 *
 * @param {...(string|null|undefined)} visualParts
 * @returns {'warm_red_gold'|'cool_blue_cyan'|'fresh_green_teal'|'warm_neutral_beige'|'neutral_mono'|'dark_neon_tech'|'pastel_pink_purple'|null}
 */
export function detectHueFamilyFromVisualFields(...visualParts) {
  const cleaned = visualParts
    .filter(Boolean)
    .join(' ')
    .replace(NON_COLOR_IDIOMS_RE, ' ')
    .toLowerCase();
  if (!cleaned.trim()) return null;

  const isDark = /深黑|纯黑|暗黑|深蓝黑|深灰黑|dark|obsidian|midnight|黑底/.test(cleaned);
  if (isDark && /霓虹|荧光|赛博|极光|激光|neon|cyber|glow|渐变紫|电光/.test(cleaned)) {
    return 'dark_neon_tech';
  }
  const scores = {
    warm_red_gold: 0,
    cool_blue_cyan: 0,
    fresh_green_teal: 0,
    warm_neutral_beige: 0,
    neutral_mono: 0,
    pastel_pink_purple: 0,
  };
  if (/中国红|正红|朱红|深红|红金|鎏金|红白|红底|酒红|珊瑚红|橙红|暖橙|crimson|burgundy|scarlet|red/.test(cleaned)) scores.warm_red_gold += 2;
  if (/(?:红|金|橙|暖色|喜庆|春节|新春|国潮红)/.test(cleaned)) scores.warm_red_gold += 1;
  if (/科技蓝|商务蓝|深蓝|克莱因蓝|天蓝|冰蓝|蓝白|青蓝|navy|cobalt|azure|cyan|blue/.test(cleaned)) scores.cool_blue_cyan += 2;
  if (/(?:蓝|青色|冷色)/.test(cleaned)) scores.cool_blue_cyan += 1;
  if (/翠绿|墨绿|薄荷绿|森系|青绿|湖绿|森林绿|草绿|抹茶|emerald|sage|mint|teal|green/.test(cleaned)) scores.fresh_green_teal += 2;
  if (/(?:绿|松青|竹青)/.test(cleaned)) scores.fresh_green_teal += 1;
  if (/米白|米黄|奶白|奶油白|奶油|燕麦|浅米|杏白|杏色|大地色|卡其|沙色|暖灰|羊皮纸|原木|咖啡|棕|beige|cream|sand|taupe|ivory/.test(cleaned)) scores.warm_neutral_beige += 2;
  if (/粉紫|樱花粉|浅粉|马卡龙|薰衣草|淡紫|玫粉|丁香紫|梦幻紫|pastel|pink|lilac|violet|purple/.test(cleaned)) scores.pastel_pink_purple += 2;
  if (/极简白|纯白|黑白灰|灰白|冷灰|浅灰|单色|素雅|monochrome|grayscale|minimal\s*white/.test(cleaned)) scores.neutral_mono += 2;

  let best = null;
  let bestVal = 0;
  for (const [fam, val] of Object.entries(scores)) {
    if (val > bestVal) {
      bestVal = val;
      best = fam;
    }
  }
  if (best) return best;
  if (isDark) return 'dark_neon_tech';
  return null;
}

export const SPECIALIZED_VECTOR_ARCHETYPES = Object.freeze(
  new Set(['funnel_flow', 'ecosystem_flow', 'layered_architecture', 'swimlane_gantt']),
);

/**
 * Compute 4-Factor Normalized Score × Hard Multiplicative Gate for a candidate slide.
 * Returns `{ finalScore (0..100), breakdown: { struct, style, craft, session, gate } }`.
 */
export function scoreCandidateRecSys(row, ctx) {
  const {
    profile,
    query,
    mappedArchetype,
    roleAliasesSet,
    ftsNormScore = 0,
    rawTerms = [],
    expandedTerms = [],
    styleRawTerms = null,
    styleExpandedTerms = null,
    intentRawTerms = [],
    intentExpandedTerms = [],
    preferredDeckSet = new Set(),
    anchorDeckHash = null,
    sessionChromeFamily = null,
    recentArchetypes = [],
    itemQuality = null,
    activeScenario = null,
    pageNature = 'logic',
    isHeroToneExempt = false,
  } = ctx;

  // 1. S_struct (0..1): archetype + diagram + role + page-intent semantic match + Gaussian slot proximity + capacity
  const isSpecializedArch = Boolean(mappedArchetype && SPECIALIZED_VECTOR_ARCHETYPES.has(mappedArchetype));
  const archExactMatch = Boolean(mappedArchetype && row.archetype === mappedArchetype);
  const diagExactMatch = Boolean(query.diagramFamily && row.diagram_family === query.diagramFamily);
  let sStruct = 0.35;
  if (mappedArchetype) {
    if (archExactMatch) sStruct += 0.30;
    else sStruct -= isSpecializedArch ? 0.16 : 0.08;
  } else {
    sStruct += 0.15;
  }
  if (query.diagramFamily) {
    if (diagExactMatch) sStruct += 0.16;
    else if (row.diagram_family) sStruct -= 0.04;
    else if (!archExactMatch) sStruct -= 0.08;
  } else {
    sStruct += 0.05;
  }
  if (roleAliasesSet && roleAliasesSet.size > 0) {
    const rRole = String(row.page_role || '').trim();
    if (roleAliasesSet.has(rRole)) sStruct += 0.10;
    else if ([...roleAliasesSet].some((a) => rRole.includes(a))) sStruct += 0.06;
  } else {
    sStruct += 0.05;
  }

  // ADR-061: Domain-agnostic page-intent semantic match against `raw_title`, `business_topic`, `diagram_labels`, `raw_layout`
  // (decoupled from visual `styleQuery` so 9 visual adjectives NEVER truncate page keywords like Brief Recap / KFS / ROADMAP!)
  const effIntentRaw = Array.isArray(intentRawTerms) && intentRawTerms.length > 0 ? intentRawTerms : [];
  const effIntentExp = Array.isArray(intentExpandedTerms) && intentExpandedTerms.length > 0 ? intentExpandedTerms : effIntentRaw;
  let intentHitRatio = 0;
  let titleExactHit = false;
  if (effIntentRaw.length > 0) {
    const rawTitleLow = String(row.raw_title || '').toLowerCase();
    const intentBlob = `${rawTitleLow} ${row.business_topic || ''} ${row.diagram_labels || ''} ${row.raw_layout || ''} ${row.layout || ''}`.toLowerCase();
    let iRawHits = 0;
    for (const t of effIntentRaw) {
      const tl = String(t).toLowerCase();
      if (intentBlob.includes(tl)) {
        iRawHits++;
        if (rawTitleLow && rawTitleLow.includes(tl)) titleExactHit = true;
      }
    }
    let iExpHits = 0;
    for (const t of effIntentExp) {
      if (intentBlob.includes(String(t).toLowerCase())) iExpHits++;
    }
    intentHitRatio = Math.min(1, (iRawHits / Math.min(3, effIntentRaw.length)) * 0.75 + (iExpHits / Math.min(4, Math.max(1, effIntentExp.length))) * 0.25);
    if (intentHitRatio > 0) {
      sStruct += Math.min(0.16, intentHitRatio * 0.13 + (titleExactHit ? 0.04 : 0));
    }
  }

  const candImgs = row.image_slots !== null && row.image_slots !== undefined ? Number(row.image_slots) : null;
  if (typeof query.targetImages === 'number' && candImgs !== null) {
    const k = gaussianKernel(candImgs - query.targetImages, 1.35);
    const imgWeight = pageNature === 'logic' ? 0.18 : 0.28;
    sStruct = sStruct * (1 - imgWeight) + k * imgWeight;
    // ADR-076: When caller explicitly signals 0 available images (e.g. deck image scarcity), penalize heavy
    // multi-screenshot / phone-grid templates (>=3 slots) so clean vector/table layouts rank cleanly ahead.
    if (query.targetImages === 0 && candImgs >= 3) {
      sStruct *= (candImgs >= 4 ? 0.58 : 0.75);
    }
  } else if (query.vectorOnly && candImgs !== null) {
    sStruct = candImgs === 0 ? Math.min(1, sStruct + 0.14) : sStruct * 0.55;
  } else if (profile.name === 'editorial' && candImgs !== null && candImgs >= 1) {
    sStruct = Math.min(1, sStruct + 0.08);
  }

  if (typeof query.minTextSlots === 'number' && typeof row.text_slots === 'number') {
    sStruct += row.text_slots >= query.minTextSlots ? 0.04 : -0.05;
  }
  // ADR-044 + ADR-061: Wire slot/column capacity estimator ONLY when structural archetype/diagram is compatible
  // (prevents mismatched scenic `text_slots=6` slides from farming +9 free structural points!)
  const tgtNodeCount = typeof query.targetNodeCount === 'number' && query.targetNodeCount >= 2 && query.targetNodeCount <= 8
    ? query.targetNodeCount
    : null;
  const structCompatibleForCapacity = !mappedArchetype || archExactMatch || diagExactMatch ||
    (mappedArchetype === 'event_rundown' && (row.archetype === 'process_pipeline' || row.archetype === 'milestone_roadmap' || row.archetype === 'swimlane_gantt')) ||
    (mappedArchetype === 'process_pipeline' && row.archetype === 'milestone_roadmap') ||
    (mappedArchetype === 'comparison_table' && row.archetype === 'matrix_grid');
  if (tgtNodeCount !== null && structCompatibleForCapacity && mappedArchetype !== 'hero_statement' && mappedArchetype !== 'event_rundown') {
    const candCap = estimateSlotCapacity(row);
    if (candCap !== null && candCap >= 2 && candCap <= 10) {
      const diff = Math.abs(candCap - tgtNodeCount);
      if (diff === 0) sStruct += 0.09;
      else if (diff === 1) sStruct += 0.03;
      else if (diff >= 2) sStruct -= Math.min(0.12, 0.04 * diff);
    }
  }
  if (query.capacityTier) {
    const tgt = String(query.capacityTier).toLowerCase();
    const cand = String(row.capacity_tier || '').toLowerCase();
    if (tgt === 'tabular') {
      if (isTabularCandidateRow(row)) sStruct += 0.16;
      else sStruct -= 0.14;
    } else if (cand) {
      if (tgt === cand) sStruct += 0.08;
      else if ((tgt === 'compact' && (cand === 'medium' || cand === 'sparse')) || (cand === 'compact' && (tgt === 'medium' || tgt === 'sparse'))) {
        sStruct += 0.06;
      } else if ((tgt === 'rich' && cand === 'dense') || (tgt === 'dense' && cand === 'rich')) {
        sStruct += 0.06;
      } else if ((tgt === 'headline' && cand === 'sparse') || (tgt === 'sparse' && cand === 'headline')) {
        sStruct += 0.05;
      }
    }
  }
  const candIsPhotoDump = isPhotoDumpSlide(row);
  const pageWantsPhotoShowcase =
    mappedArchetype === 'evidence_showcase' ||
    String(query.pageRole || '').trim() === '内容示例' ||
    String(query.pageRole || '').trim() === '案例展示' ||
    (typeof query.targetImages === 'number' && query.targetImages >= 1 && !isSpecializedArch && String(query.capacityTier || '').toLowerCase() !== 'tabular' && (Number(row.text_slots || 0) >= 3 || Number(row.has_logic_structure || 0) === 1));
  if (pageNature === 'logic' && !pageWantsPhotoShowcase && candIsPhotoDump) {
    sStruct -= 0.22;
  }
  sStruct = Math.max(0, Math.min(1, sStruct));

  // 2. S_style (0..1): visual_traits + background + tone_chrome + FTS BM25 + separated style/intent direct hits
  const effStyleRaw = Array.isArray(styleRawTerms) ? styleRawTerms : rawTerms;
  const effStyleExp = Array.isArray(styleExpandedTerms) ? styleExpandedTerms : expandedTerms;
  const styleBlob = `${row.visual_traits || ''} ${row.background || ''} ${row.tone_chrome || ''} ${row.layout || ''} ${row.local_graphics || ''} ${row.business_topic || ''} ${row.raw_title || ''} ${row.diagram_labels || ''} ${row.raw_layout || ''} ${row.raw_visual || ''}`.toLowerCase();
  let sStyle = effStyleRaw.length > 0 ? 0.16 : 0.45;
  if (ftsNormScore > 0) {
    sStyle += ftsNormScore * 0.42;
  }
  if (effStyleRaw.length > 0 || effStyleExp.length > 0) {
    let rawHits = 0;
    for (const t of effStyleRaw) {
      if (styleBlob.includes(t.toLowerCase())) rawHits++;
    }
    let expHits = 0;
    for (const t of effStyleExp) {
      if (styleBlob.includes(t.toLowerCase())) expHits++;
    }
    const rawRatio = effStyleRaw.length > 0 ? rawHits / effStyleRaw.length : 0;
    const expRatio = effStyleExp.length > 0 ? Math.min(1, expHits / Math.min(4, effStyleExp.length)) : 0;
    sStyle += rawRatio * 0.28 + expRatio * 0.18;
  }
  if (intentHitRatio > 0) {
    sStyle += Math.min(0.08, intentHitRatio * 0.08);
  }
  const dh = String(row.deck_hash || '');
  const isAnchorMatch = Boolean(anchorDeckHash && dh && (dh === anchorDeckHash || dh.startsWith(anchorDeckHash)));

  const candPolarity = detectTonePolarityRich(row.tone_chrome, row.background);
  // ADR-021 + ADR-044: `--tone` constrains external reading pages; exempt hero covers AND chosen anchor-deck slides (palette already approved by user)
  const applyTonePolarity = Boolean(query.preferredTonePolarity) && !isAnchorMatch && (!isHeroToneExempt || query.strictHeroTone === true);
  if (applyTonePolarity) {
    if (candPolarity === query.preferredTonePolarity) sStyle += 0.16;
    else if (candPolarity && candPolarity !== query.preferredTonePolarity) sStyle -= 0.18;
  }

  // ADR-036 + ADR-044: Symmetric 7-family visual hue harmony (never penalize chosen anchor-deck slides)
  const targetHue = query.targetHueFamily || detectHueFamilyFromVisualFields(query.styleQuery);
  const candHue = detectHueFamilyFromVisualFields(row.background, row.tone_chrome, row.visual_traits, row.raw_visual);
  if (targetHue && candHue) {
    if (candHue === targetHue) {
      sStyle += pageNature === 'atmosphere' ? 0.16 : 0.04;
    } else if (candHue === 'neutral_mono') {
      sStyle += 0.03;
    } else if (targetHue !== 'neutral_mono' && !isAnchorMatch) {
      if (pageNature === 'atmosphere') {
        sStyle -= (candIsPhotoDump || candPolarity === 'dark') ? 0.20 : 0.14;
      } else if (candIsPhotoDump || candPolarity === 'dark') {
        sStyle -= 0.08;
      }
    }
  }

  // ADR-021 + ADR-027: Hierarchical deck-first scenario affinity — classify strictly by `file_name`
  // first when present so an app-retention / e-commerce / monthly-report deck (`卡萨帝小程序用户运营` /
  // `东阿阿胶双十一电商运营`) cannot masquerade as an offline `event` deck via a slide micro-topic like "签到活动".
  // Only fall back to `business_topic + raw_title + visual_traits` when `file_name` is missing or generic.
  let scenInfo = { affinity: 0.5, targetHits: 0, competingScenario: null, competingHits: 0 };
  if (activeScenario) {
    const fname = String(row.file_name || '').trim();
    if (fname) {
      const fnInfo = scoreScenarioAffinity(fname, activeScenario.id);
      const isAmbiguousTie = Boolean(fnInfo.ambiguousTie || (fnInfo.targetHits > 0 && fnInfo.competingHits >= fnInfo.targetHits && !fnInfo.competingScenario));
      if (!isAmbiguousTie && (fnInfo.targetHits > 0 || fnInfo.competingScenario || fnInfo.competingHits > 0)) {
        scenInfo = fnInfo;
      } else {
        scenInfo = scoreScenarioAffinity(`${fname} ${row.business_topic || ''} ${row.raw_title || ''} ${row.visual_traits || ''}`, activeScenario.id);
      }
    } else {
      scenInfo = scoreScenarioAffinity(`${row.business_topic || ''} ${row.raw_title || ''} ${row.visual_traits || ''}`, activeScenario.id);
    }
  }
  const isTrueSameScenario = Boolean(activeScenario && scenInfo.targetHits > 0 && !scenInfo.competingScenario);
  if (activeScenario) {
    if (pageNature === 'atmosphere') {
      if (isTrueSameScenario) sStyle += 0.26 * scenInfo.affinity;
      else if (scenInfo.competingScenario) sStyle -= 0.20;
    } else {
      if (isTrueSameScenario) sStyle += 0.22 * scenInfo.affinity;
      else if (scenInfo.competingScenario) {
        const isUniv = String(row.transferability || '').toLowerCase() === 'universal';
        sStyle -= isUniv ? (scenInfo.competingScenario === 'pitch' ? 0.04 : 0.10) : 0.16;
      }
    }
  }
  sStyle = Math.max(0, Math.min(1, sStyle));

  // 3. S_craft (0..1): ADR-044 strict monotonic per-star ceilings (★3 <= 0.78 < ★4 <= 0.93 < ★5 = 1.0)
  // Prevents mediocre ★3 slides from stacking universal + midStarHeavy bonuses to 98/100 and crowding out ★4/★5 craft.
  const starInt = Math.max(1, Math.min(5, Math.round(Number(row.stars || 3))));
  let sCraft = profile.starCurve[starInt] ?? 0.5;
  if (activeScenario?.midStarHeavy && isTrueSameScenario && starInt === 3) {
    if (pageNature === 'atmosphere' || !candIsPhotoDump) {
      sCraft += 0.06;
    }
  }
  const trLabel = String(row.transferability || '').trim().toLowerCase();
  if (trLabel && profile.transferabilityBoost[trLabel] !== undefined) {
    sCraft += profile.transferabilityBoost[trLabel];
  }
  if (row.precompiled_ir) sCraft += 0.05;

  const defectBlob = `${row.visual_traits || ''} ${row.raw_visual || ''} ${row.page_status || ''}`;
  const isSevereDefect = SEVERE_DEFECT_RE.test(defectBlob);
  let defectFactor = 1.0;
  if (isSevereDefect) defectFactor = 0.35;
  else if (MODERATE_DEFECT_RE.test(defectBlob)) defectFactor = 0.65;
  sCraft = Math.min(STAR_CRAFT_CEILING[starInt] ?? 1.0, sCraft) * defectFactor;

  if (itemQuality) {
    if (itemQuality.verifiedScore !== null && itemQuality.verifiedScore >= 85) {
      sCraft += 0.06;
    }
    sCraft += 0.02 / Math.sqrt(1 + Math.max(0, itemQuality.exposures || 0));
  }
  sCraft = Math.max(0, Math.min(STAR_CRAFT_CEILING[starInt] ?? 1.0, sCraft));

  // 4. S_session (0..1): STRICTLY in-session coherence + ADR-044 true anchor-deck priority ONLY when archetype & structure match
  let sSession = 0.55;
  let anchorSoftBonus = 0;
  const anchorArchOk =
    !mappedArchetype ||
    row.archetype === mappedArchetype ||
    (mappedArchetype === 'event_rundown' && row.archetype === 'process_pipeline') ||
    (mappedArchetype === 'process_pipeline' && row.archetype === 'milestone_roadmap');
  const anchorStructOk = isAnchorMatch && !isSevereDefect && anchorArchOk && sStruct >= 0.48 && (!candIsPhotoDump || pageWantsPhotoShowcase);
  if (isAnchorMatch) {
    if (pageNature === 'atmosphere' && !isSevereDefect && anchorArchOk && starInt >= 2) {
      sSession = 1.0;
      anchorSoftBonus = starInt >= 3 ? 0.18 : 0.14;
    } else if (anchorStructOk && starInt >= 2) {
      sSession = 1.0;
      anchorSoftBonus = starInt >= 3 ? 0.16 : 0.14;
    }
  } else if (dh && preferredDeckSet.has(dh)) {
    sSession += 0.18;
  }
  const candChrome = extractChromeFamily(row.tone_chrome);
  if (sessionChromeFamily && candChrome) {
    if (candChrome === sessionChromeFamily) sSession += 0.15;
    else sSession -= 0.06;
  }
  if (applyTonePolarity && query.preferredTonePolarity && candPolarity === query.preferredTonePolarity) {
    sSession += 0.10;
  }
  // Cross-slide slate rhythm fatigue (avoid 3+ identical consecutive archetypes when alternatives exist)
  if (recentArchetypes.length >= 2 && row.archetype && recentArchetypes.slice(-2).every((a) => a === row.archetype)) {
    sSession -= 0.14;
  }
  sSession = Math.max(0, Math.min(1, sSession));

  // 5. Hard Multiplicative Gate G_gate (prevents 5-star mismatch masking!)
  let gate = 1.0;
  if (itemQuality?.blacklisted) gate *= 0.05;
  if (pageNature === 'logic' && !pageWantsPhotoShowcase && candIsPhotoDump) {
    gate *= 0.48;
  }
  if (String(query.capacityTier || '').toLowerCase() === 'tabular' && !isTabularCandidateRow(row)) {
    gate *= 0.80;
  }
  if ((query.vectorOnly || query.targetImages === 0) && candImgs !== null && candImgs > 0) {
    const isAnchorSideGraphic = isAnchorMatch && anchorArchOk && candImgs === 1 && (mappedArchetype === 'event_rundown' || mappedArchetype === 'hero_statement');
    gate *= isAnchorSideGraphic ? 0.88 : (candImgs >= 2 ? 0.35 : 0.60);
  }
  if (typeof query.targetImages === 'number' && query.targetImages >= 1 && candImgs === 0) {
    // ADR-061: Keep strict gate (0.72/0.55) on generic photo-bearing grids (round10:61), while softening ONLY
    // genuine tabular pages (`usesTable`/`tabular`) and matching specialized vector diagrams (`funnel_flow`, `ecosystem_flow`, `layered_architecture`, `swimlane_gantt`)
    // where 60-81% of top library templates are natively `image_slots = 0`.
    const isTabularQuery = String(query.capacityTier || '').toLowerCase() === 'tabular' || mappedArchetype === 'event_rundown' || mappedArchetype === 'comparison_table';
    const isSpecVectorMatch = isSpecializedArch && !pageWantsPhotoShowcase && (archExactMatch || diagExactMatch);
    if ((isTabularQuery && isTabularCandidateRow(row)) || isSpecVectorMatch) {
      gate *= 0.90;
    } else {
      gate *= query.targetImages >= 2 ? 0.55 : 0.72;
    }
  }
  if (SEVERE_DEFECT_RE.test(defectBlob)) gate *= 0.45;
  if (applyTonePolarity && query.strictTonePolarity && candPolarity && candPolarity !== query.preferredTonePolarity) {
    gate *= 0.65;
  }

  const baseW = profile.weights;
  const w = pageNature === 'logic'
    ? {
        struct: Math.min(0.46, baseW.struct + 0.06),
        style: Math.max(0.14, baseW.style - 0.06),
        craft: baseW.craft,
        session: baseW.session,
      }
    : {
        struct: Math.max(0.18, baseW.struct - 0.06),
        style: Math.min(0.44, baseW.style + 0.06),
        craft: baseW.craft,
        session: baseW.session,
      };
  const isUnivLogicPitch = pageNature === 'logic'
    && String(row.transferability || '').toLowerCase() === 'universal'
    && scenInfo.competingScenario === 'pitch';
  const scenarioBonus = activeScenario
    ? (isTrueSameScenario
      ? (pageNature === 'atmosphere' ? 0.08 : 0.06) * scenInfo.affinity
      : (scenInfo.competingScenario ? (pageNature === 'atmosphere' ? -0.08 : (isUnivLogicPitch ? -0.015 : -0.05)) : 0))
    : 0;
  const weighted = Math.max(0, Math.min(1, w.struct * sStruct + w.style * sStyle + w.craft * sCraft + w.session * sSession + anchorSoftBonus + scenarioBonus));
  const finalScore = Number((100 * weighted * gate).toFixed(2));

  return {
    finalScore,
    sameScenarioMatch: isTrueSameScenario,
    fromAnchorDeck: isAnchorMatch,
    scenarioAffinity: scenInfo.affinity,
    breakdown: {
      struct: Number((sStruct * 100).toFixed(1)),
      style: Number((sStyle * 100).toFixed(1)),
      craft: Number((sCraft * 100).toFixed(1)),
      session: Number((sSession * 100).toFixed(1)),
      gate: Number(gate.toFixed(2)),
    },
  };
}

/**
 * Compute structural/visual similarity between two candidate rows for MMR diversity reranking.
 */
function candidateSimilarity(a, b, relaxDeckLock = false) {
  let sim = 0;
  if (a.deckHash && b.deckHash && a.deckHash === b.deckHash) {
    if (!relaxDeckLock) return 1.0;
    sim += 0.35;
  }
  if (a.archetype && b.archetype && a.archetype === b.archetype) sim += 0.35;
  if (a.toneChrome && b.toneChrome && a.toneChrome === b.toneChrome) sim += 0.25;
  if (a.diagramFamily && b.diagramFamily && a.diagramFamily === b.diagramFamily) sim += 0.20;
  if (a.imageSlots === b.imageSlots && a.capacityTier === b.capacityTier) sim += 0.20;
  return Math.min(1, sim);
}

/**
 * MMR (Maximal Marginal Relevance) Diversity Reranker with optional relaxed intra-pool deck lock (ADR-045).
 * @param {Array<any>} scoredCandidates
 * @param {number} limit
 * @param {number} [lambda]
 * @param {{ relaxDeckLock?: boolean }} [opts]
 */
export function rerankWithMmr(scoredCandidates, limit, lambda = 0.78, opts = {}) {
  if (!Array.isArray(scoredCandidates) || scoredCandidates.length === 0) return [];
  const relaxDeckLock = Boolean(opts?.relaxDeckLock);
  const maxScore = Math.max(1, ...scoredCandidates.map((c) => c.score || 0));
  const pool = [...scoredCandidates];
  const selected = [];
  const usedDecks = new Set();

  while (selected.length < limit && pool.length > 0) {
    let bestIdx = -1;
    let bestVal = -Infinity;

    for (let i = 0; i < pool.length; i++) {
      const cand = pool[i];
      if (!relaxDeckLock && cand.deckHash && usedDecks.has(cand.deckHash)) continue;
      const rel = (cand.score || 0) / maxScore;
      const maxSim = selected.length === 0 ? 0 : Math.max(...selected.map((s) => candidateSimilarity(cand, s, relaxDeckLock)));
      // Slot 1 picks pure highest relevance; subsequent slots balance relevance & layout diversity
      const mmrVal = selected.length === 0 ? rel : lambda * rel - (1 - lambda) * maxSim;
      if (mmrVal > bestVal) {
        bestVal = mmrVal;
        bestIdx = i;
      }
    }

    if (bestIdx === -1) break;
    const [picked] = pool.splice(bestIdx, 1);
    if (picked.deckHash) usedDecks.add(picked.deckHash);
    selected.push(picked);
  }
  return selected;
}
