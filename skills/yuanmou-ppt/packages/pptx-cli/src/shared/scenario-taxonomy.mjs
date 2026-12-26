/**
 * Universal Multi-Scenario Taxonomy, Deck-Level Dominance Scoring & Page-Nature Classifier
 * (`shared/scenario-taxonomy.mjs`, ADR-020 / ADR-021 / ADR-050 / ADR-052).
 * Shared cleanly by M1 Strategy Director (same-scenario deck search) and M2 Art Director
 * (within-scenario star calibration, shell/companion dominance & atmosphere-vs-logic weighting).
 */

export const SCENARIO_TAXONOMY = Object.freeze({
  event: {
    id: 'event',
    label: '活动策划与线下执行',
    styleProfile: 'event',
    // Real-world libraries skew 1-3★ on event/gala/execution decks vs marketing decks
    midStarHeavy: true,
    keywords: [
      '线下活动', '活动策划', '年会', '联欢', '晚会', '新春', '迎新', '游园', '庆典', '盛典', '典礼',
      '嘉年华', '沙龙', '团建', '峰会', '论坛', '开业庆典', '开业活动', '快闪', '市集', '露营', '音乐节',
      '运动会', '趣味', '破冰', '签到', '舞美', '执行方案', '落地方案', '节庆', '元旦', '春节',
      '中秋', '端午', '周年庆', '答谢会', '派对', '活动', 'party', 'gala', 'event',
    ],
  },
  seeding: {
    id: 'seeding',
    label: '社媒种草与内容营销',
    styleProfile: 'seeding',
    midStarHeavy: false,
    // Ordered highest-signal public+private domain terms first (pure marketing/channel discipline — zero industry/product nouns)
    keywords: [
      '种草', '小红书', '抖音', '达人', '内容选题', '投流', '媒介', '电商', '直播', '私域',
      '大促', '内容营销', '种草方案', '达人矩阵', '投放', '笔记', '爆文', '买手', '带货',
      '快手', 'b站', '哔哩哔哩', '双11', '双十一', '618', '信息流', '聚光', '蒲公英',
      '人群包', '灵犀', '千川', '小程序', '用户运营', '社群运营', '会员运营', '京东', '天猫',
      '代运营', '测评', '口碑', '超级品牌日', '超品', '开店', '入驻', '店铺运营', '小红书营销', '全域营销',
      'kol', 'koc', 'kfs', 'seeding',
    ],
  },
  pitch: {
    id: 'pitch',
    label: '商业比稿与策略提案',
    styleProfile: 'consulting',
    midStarHeavy: false,
    keywords: [
      '比稿', '整合营销', '品牌全案', '战役', '策略提案', '营销方案', '品牌升级', '传播方案',
      '年度规划', '年度框架', '战略', '竞争策略', '打法', '增长策略', '招投标', '商业提案',
      '公关', '传播全案', '营销手册', '全案营销', '全域营销',
      'imc', 'campaign', 'pitch', 'consulting',
    ],
  },
  corporate: {
    id: 'corporate',
    label: '公司介绍与商业计划',
    styleProfile: 'corporate',
    midStarHeavy: true,
    keywords: [
      '公司与资质', '公司介绍', '企业介绍', '企业简介', '品牌简介', '机构介绍', '公司实力',
      '融资', '商业计划书', '招商', '招商方案', '开店资质', '资质及授权', '公司概况', '发展历程', '核心优势', '业务布局', '团队介绍',
      'bp', 'corporate', 'profile',
    ],
  },
  editorial: {
    id: 'editorial',
    label: '品牌画册与文化创意',
    styleProfile: 'editorial',
    midStarHeavy: true,
    keywords: [
      '画册', '杂志', '国潮', '国风', '文旅', '景区', '非遗', '艺术', '策展', '大片',
      '摄影', '轻奢', '美学', '宋式', '青绿', 'lookbook', 'editorial', 'album',
    ],
  },
  data: {
    id: 'data',
    label: '数据洞察与结案复盘',
    styleProfile: 'data',
    midStarHeavy: false,
    keywords: [
      '复盘', '结案', '数据分析', '行业洞察', '趋势洞察', '市场调研', '白皮书', '行业报告',
      '经营分析', '财报', '业绩', '看板', '复盘报告', '月报', '周报', '季报',
      '年报', '专项报告', 'kpi', 'roi', 'data', 'report', 'insight',
    ],
  },
  product: {
    id: 'product',
    label: '新品发布与解决方案',
    styleProfile: 'product',
    midStarHeavy: false,
    keywords: [
      '产品卖点', '发布会', '新品', '产品介绍', '产品发布', '解决方案', '技术与b2b', '架构',
      '硬件', '汽车', '车型', '科技', '大模型', '系统方案', '技术方案', '上市', '售卖', '单品',
      'gtm', 'saas', 'ai', 'launch', 'product', 'tech',
    ],
  },
  training: {
    id: 'training',
    label: '政企校园与培训汇报',
    styleProfile: 'corporate',
    midStarHeavy: true,
    keywords: [
      '党建', '政务', '政府', '校园', '大学', '高校', '辅导员', '教师', '教育', '培训',
      '课件', '述职', '工作总结', '表彰', '工会', '团委', '学工', '教学', 'training', 'campus',
    ],
  },
});

const SCENARIO_ALIASES = Object.freeze({
  '活动策划': 'event',
  '活动': 'event',
  '年会': 'event',
  '联欢': 'event',
  '线下活动': 'event',
  '种草营销': 'seeding',
  '种草': 'seeding',
  '商业比稿': 'pitch',
  '比稿': 'pitch',
  '策略提案': 'pitch',
  '咨询': 'pitch',
  '公司介绍': 'corporate',
  '企业介绍': 'corporate',
  '品牌画册': 'editorial',
  '画册': 'editorial',
  '数据分析复盘': 'data',
  '数据复盘': 'data',
  '结案复盘': 'data',
  '行业报告': 'data',
  '产品发布': 'product',
  '新品发布': 'product',
  '培训汇报': 'training',
  '工作汇报': 'training',
});

/** Precompiled word-boundary regexes for short pure-ASCII keywords (`<=4` chars like `ai`, `bp`, `kol`) so `ai` never hits `detail`/`campaign`. */
const SHORT_ASCII_RE_CACHE = new Map();
function matchesKeyword(hay, kw) {
  if (/^[a-z0-9]{1,4}$/.test(kw)) {
    let re = SHORT_ASCII_RE_CACHE.get(kw);
    if (!re) {
      re = new RegExp(`(?:^|[^a-z0-9])${kw}(?:$|[^a-z0-9])`);
      SHORT_ASCII_RE_CACHE.set(kw, re);
    }
    return re.test(hay);
  }
  return hay.includes(kw);
}

function isCompatibleScenarioPair(a, b) {
  return (a === 'event' && b === 'training') || (a === 'training' && b === 'event');
}

/**
 * Detect primary business scenario from explicit flag, deckScenario, query, or filename text.
 * @param {string} hintText
 * @param {string | null} [explicitScenario]
 */
export function detectScenario(hintText = '', explicitScenario = null) {
  const exp = String(explicitScenario || '').trim();
  if (exp) {
    const expLower = exp.toLowerCase();
    if (SCENARIO_TAXONOMY[expLower]) {
      return { ...SCENARIO_TAXONOMY[expLower], confidence: 1.0, matchedTerms: [exp] };
    }
    if (SCENARIO_ALIASES[exp]) {
      return { ...SCENARIO_TAXONOMY[SCENARIO_ALIASES[exp]], confidence: 1.0, matchedTerms: [exp] };
    }
  }

  const hay = `${exp} ${hintText || ''}`.toLowerCase();
  if (!hay.trim()) return null;

  let best = null;
  let bestScore = 0;
  let bestSpecific = null;
  let bestSpecificScore = 0;
  for (const spec of Object.values(SCENARIO_TAXONOMY)) {
    const hits = [];
    let score = 0;
    for (const kw of spec.keywords) {
      if (matchesKeyword(hay, kw)) {
        hits.push(kw);
        score += kw.length >= 3 ? 2.0 : 1.2;
      }
    }
    const cand = { ...spec, confidence: Math.min(1, score / 4), matchedTerms: hits.slice(0, 8) };
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
    if (spec.id !== 'pitch' && score > bestSpecificScore) {
      bestSpecificScore = score;
      bestSpecific = cand;
    }
  }
  // ADR-050: Concrete domain scenarios outrank generic wrapper "pitch" unless pitch dominates >2x
  if (best?.id === 'pitch' && bestSpecific && bestSpecificScore >= 2.0 && bestScore <= bestSpecificScore * 2.0) {
    return bestSpecific;
  }
  return best;
}

/**
 * Compute how strongly a single-slide or short text aligns with `targetScenarioId` (`0..1`).
 * Removes artificial 0.72 floor when a competing scenario dominates (ADR-052).
 * @param {string} text
 * @param {string | null | undefined} targetScenarioId
 */
export function scoreScenarioAffinity(text, targetScenarioId) {
  if (!targetScenarioId || !SCENARIO_TAXONOMY[targetScenarioId]) {
    return { affinity: 0.5, targetHits: 0, competingScenario: null, competingHits: 0 };
  }
  const hay = String(text || '').toLowerCase();
  if (!hay.trim()) return { affinity: 0.4, targetHits: 0, competingScenario: null, competingHits: 0 };

  const targetSpec = SCENARIO_TAXONOMY[targetScenarioId];
  let targetHits = 0;
  for (const kw of targetSpec.keywords) {
    if (matchesKeyword(hay, kw)) targetHits += kw.length >= 5 ? 2.0 : (kw.length >= 3 ? 1.5 : 1);
  }

  let bestOtherId = null;
  let bestOtherHits = 0;
  for (const [id, spec] of Object.entries(SCENARIO_TAXONOMY)) {
    if (id === targetScenarioId || isCompatibleScenarioPair(targetScenarioId, id)) continue;
    let h = 0;
    for (const kw of spec.keywords) {
      if (matchesKeyword(hay, kw)) h += kw.length >= 5 ? 2.0 : (kw.length >= 3 ? 1.5 : 1);
    }
    if (h > bestOtherHits) {
      bestOtherHits = h;
      bestOtherId = id;
    }
  }

  if (targetHits > 0) {
    const share = targetHits / Math.max(1, targetHits + bestOtherHits);
    if (bestOtherHits > targetHits * 1.35) {
      return {
        affinity: Math.round(Math.max(0.18, Math.min(0.48, share)) * 1000) / 1000,
        targetHits,
        competingScenario: bestOtherId,
        competingHits: bestOtherHits,
      };
    }
    const ambiguousTie = bestOtherHits >= targetHits && targetHits <= 1.5;
    const strength = Math.min(1, targetHits / 3);
    return {
      affinity: Math.round(Math.min(1, 0.55 + 0.45 * share * (0.55 + 0.45 * strength)) * 1000) / 1000,
      targetHits,
      competingScenario: null,
      competingHits: bestOtherHits,
      ...(ambiguousTie ? { ambiguousTie: true } : {}),
    };
  }
  if (bestOtherHits >= 1) {
    return {
      affinity: Math.round(Math.max(0.18, 0.46 - Math.min(0.28, bestOtherHits * 0.08)) * 1000) / 1000,
      targetHits: 0,
      competingScenario: bestOtherId,
      competingHits: bestOtherHits,
    };
  }
  return { affinity: 0.5, targetHits: 0, competingScenario: null, competingHits: bestOtherHits };
}

/**
 * Deck-level slide-proportion scenario dominance scorer (ADR-052).
 * Evaluates non-DISTINCT `GROUP_CONCAT(business_topic, '||')` slide topics + optional `fileName`
 * so a 118-slide mixed mega-deck or 56%-corporate deck with 3 stray seeding pages can NEVER masquerade
 * as a dedicated seeding/event/product/corporate deck. Strictly excludes visual traits/descriptions.
 *
 * @param {string} deckTopicsAll Pipe-delimited (`||`) per-slide `business_topic` values (non-DISTINCT)
 * @param {string} fileName Optional deck filename (empty on anonymized public trial clusters)
 * @param {string | null | undefined} targetScenarioId
 */
export function scoreDeckScenarioDominance(deckTopicsAll, fileName, targetScenarioId) {
  if (!targetScenarioId || !SCENARIO_TAXONOMY[targetScenarioId]) {
    return { affinity: 0.5, targetHits: 0, targetShare: 0, competingScenario: null, competingHits: 0 };
  }
  const fn = String(fileName || '').trim();
  const rawSlides = String(deckTopicsAll || '')
    .split('||')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (rawSlides.length === 0) {
    return fn
      ? { ...scoreScenarioAffinity(fn, targetScenarioId), targetShare: 0 }
      : { affinity: 0.4, targetHits: 0, targetShare: 0, competingScenario: null, competingHits: 0 };
  }

  // Classify each slide's business_topic by its strongest scenario signal (ignoring generic neutral topics)
  const countsByScenario = new Map();
  let taggedSlides = 0;
  for (const slideTopic of rawSlides) {
    let slideBestId = null;
    let slideBestPts = 0;
    const matchedIds = [];
    for (const [id, spec] of Object.entries(SCENARIO_TAXONOMY)) {
      let pts = 0;
      for (const kw of spec.keywords) {
        if (matchesKeyword(slideTopic, kw)) pts += kw.length >= 3 ? 1.5 : 1;
      }
      if (pts > 0) {
        matchedIds.push({ id, pts });
        if (pts > slideBestPts) {
          slideBestPts = pts;
          slideBestId = id;
        }
      }
    }
    if (matchedIds.length === 0) continue;
    taggedSlides++;
    // Credit full slide to top scenario, and 0.45 partial credit to strong co-occurring secondary topic
    for (const m of matchedIds) {
      const w = m.id === slideBestId ? 1.0 : (m.pts >= slideBestPts * 0.7 ? 0.45 : 0);
      if (w > 0) countsByScenario.set(m.id, (countsByScenario.get(m.id) || 0) + w);
    }
  }

  const fnRes = fn ? scoreScenarioAffinity(fn, targetScenarioId) : null;
  if (taggedSlides === 0) {
    return fnRes
      ? { ...fnRes, targetShare: 0 }
      : { affinity: 0.5, targetHits: 0, targetShare: 0, competingScenario: null, competingHits: 0 };
  }

  const targetPages = countsByScenario.get(targetScenarioId) || 0;
  let bestOtherId = null;
  let bestOtherPages = 0;
  for (const [id, cnt] of countsByScenario.entries()) {
    if (id === targetScenarioId || isCompatibleScenarioPair(targetScenarioId, id)) continue;
    if (cnt > bestOtherPages) {
      bestOtherPages = cnt;
      bestOtherId = id;
    }
  }

  const totalSignal = Math.max(1, [...countsByScenario.values()].reduce((a, b) => a + b, 0));
  const targetShare = targetPages / totalSignal;
  const otherShare = bestOtherPages / totalSignal;

  // Blend filename signal when available (private 127K DB), otherwise rely 100% on real slide topic distribution
  const fnSupportsTarget = Boolean(fnRes && fnRes.targetHits > 0 && !fnRes.competingScenario);
  const fnCompetes = Boolean(fnRes && fnRes.competingScenario && fnRes.targetHits === 0);

  // Special case: `pitch` (IMC / brand strategy) naturally spans multiple marketing channels;
  // ADR-061: NEVER boost decks where non-marketing scenarios (editorial/event/corporate/training) hold >25% share!
  const nonMarketingPages = ['editorial', 'event', 'corporate', 'training']
    .reduce((sum, id) => sum + (countsByScenario.get(id) || 0), 0);
  const nonMarketingShare = nonMarketingPages / totalSignal;
  if (
    targetScenarioId === 'pitch' &&
    !fnCompetes &&
    targetPages === 0 &&
    bestOtherId &&
    ['seeding', 'product', 'data'].includes(bestOtherId) &&
    otherShare < 0.75 &&
    nonMarketingShare <= 0.25
  ) {
    return {
      affinity: Math.round((0.55 + Math.min(0.25, taggedSlides / 40)) * 1000) / 1000,
      targetHits: Math.max(1, Math.round(taggedSlides * 0.3)),
      targetShare: 0.4,
      competingScenario: null,
      competingHits: bestOtherPages,
    };
  }

  if (fnSupportsTarget && otherShare < 0.65) {
    const aff = Math.min(1, 0.70 + 0.30 * Math.max(targetShare, 0.4));
    return {
      affinity: Math.round(aff * 1000) / 1000,
      targetHits: Math.max(targetPages, fnRes.targetHits),
      targetShare: Number(targetShare.toFixed(3)),
      competingScenario: null,
      competingHits: bestOtherPages,
    };
  }

  // Competing scenario clearly dominates the deck's slides -> penalize even if 1-3 stray slides mention target!
  const otherDominates =
    bestOtherId &&
    bestOtherPages >= 1.5 &&
    (targetPages === 0 || (bestOtherPages > targetPages * 1.25 && targetShare < 0.38) || (fnCompetes && targetShare < 0.5));
  if (otherDominates) {
    const aff = Math.max(0.12, Math.min(0.42, targetShare));
    return {
      affinity: Math.round(aff * 1000) / 1000,
      targetHits: targetPages,
      targetShare: Number(targetShare.toFixed(3)),
      competingScenario: bestOtherId,
      competingHits: bestOtherPages,
    };
  }

  if (targetPages > 0) {
    // True proportion-weighted score: a pure 85% seeding deck (~0.96) cleanly beats a diluted 25% mega-deck (~0.56)!
    const purityBoost = Math.pow(targetShare, 0.75);
    const aff = Math.max(0.35, Math.min(1, 0.30 + 0.70 * purityBoost));
    return {
      affinity: Math.round(aff * 1000) / 1000,
      targetHits: targetPages,
      targetShare: Number(targetShare.toFixed(3)),
      competingScenario: null,
      competingHits: bestOtherPages,
    };
  }

  return {
    affinity: 0.48,
    targetHits: 0,
    targetShare: 0,
    competingScenario: fnCompetes ? fnRes.competingScenario : null,
    competingHits: bestOtherPages,
  };
}

const ATMOSPHERE_PAGE_TYPES = new Set(['cover', 'section', 'ending', 'agenda', '封面', '过渡页', '章节页', '封底', '尾页', '目录']);
const ATMOSPHERE_ARCHETYPES = new Set(['hero_statement', 'editorial_freeform', 'evidence_showcase']);

/**
 * Universal page-nature split (ADR-021):
 * - `atmosphere`: cover/section/ending/agenda/hero/gallery pages -> emphasize same-scenario visual atmosphere.
 * - `logic`: tables/charts/matrices/processes/mechanisms -> enforce structural slot match first + universal fallback.
 * @param {any} page
 * @returns {'atmosphere' | 'logic'}
 */
export function classifyPageNature(page = {}) {
  const pt = String(page.pageType || '').trim().toLowerCase();
  if (ATMOSPHERE_PAGE_TYPES.has(pt)) return 'atmosphere';
  if (page.topology?.usesTable || page.diagramFamily) return 'logic';
  const arch = String(page.archetype || '').trim().toLowerCase();
  if (arch && ATMOSPHERE_ARCHETYPES.has(arch)) return 'atmosphere';
  const imgNeed = Number(page.imageSlotsNeeded ?? page.targetImages ?? 0);
  if (imgNeed >= 2 && !arch) return 'atmosphere';
  return 'logic';
}
