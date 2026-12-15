/**
 * Universal Multi-Scenario Taxonomy & Page-Nature Classifier (`shared/scenario-taxonomy.mjs`, ADR-020/021).
 * Shared cleanly by M1 Strategy Director (same-scenario deck search) and M2 Art Director
 * (within-scenario star calibration & atmosphere-vs-logic weighting) with zero cross-role coupling.
 */

export const SCENARIO_TAXONOMY = Object.freeze({
  event: {
    id: 'event',
    label: '活动策划与线下执行',
    styleProfile: 'event',
    // Real-world libraries skew 1-3★ on event/gala/execution decks vs marketing decks
    midStarHeavy: true,
    keywords: [
      '活动', '年会', '联欢', '晚会', '新春', '迎新', '游园', '庆典', '盛典', '典礼',
      '嘉年华', '沙龙', '团建', '峰会', '论坛', '开业', '快闪', '市集', '露营', '音乐节',
      '运动会', '趣味', '破冰', '签到', '舞美', '执行方案', '落地方案', '节庆', '元旦', '春节',
      '中秋', '端午', '周年庆', '答谢会', '派对', 'party', 'gala', 'event',
    ],
  },
  seeding: {
    id: 'seeding',
    label: '社媒种草与内容营销',
    styleProfile: 'seeding',
    midStarHeavy: false,
    keywords: [
      '种草', '小红书', '抖音', '快手', 'b站', '哔哩哔哩', '达人', 'kol', 'koc', 'kfs',
      '笔记', '爆文', '买手', '直播', '带货', '电商', '大促', '双11', '双十一', '618', '投放',
      '投流', '媒介', '内容选题', '种草方案', '达人矩阵', '美妆', '护肤', '彩妆', '成分党', '测评', '口碑',
      '信息流', '聚光', '蒲公英', '人群包', '灵犀', '千川', '内容营销', '私域', '小程序',
      '用户运营', '社群运营', '会员运营', '京东', '天猫', '代运营', 'seeding',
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
      'imc', 'campaign', 'pitch', 'consulting',
    ],
  },
  corporate: {
    id: 'corporate',
    label: '公司介绍与商业计划',
    styleProfile: 'corporate',
    midStarHeavy: true,
    keywords: [
      '公司介绍', '企业介绍', '企业简介', '品牌简介', '机构介绍', '公司与资质', '资质', '公司实力',
      '融资', '商业计划书', '招商', '公司概况', '发展历程', '核心优势', '业务布局', '团队介绍',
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
      '摄影', '轻奢', '美学', '宋式', '青绿', '视觉', 'lookbook', 'editorial', 'album',
    ],
  },
  data: {
    id: 'data',
    label: '数据洞察与结案复盘',
    styleProfile: 'data',
    midStarHeavy: false,
    keywords: [
      '复盘', '结案', '数据分析', '行业洞察', '趋势洞察', '市场调研', '白皮书', '行业报告',
      '经营分析', '财报', '业绩', '看板', 'kpi', 'roi', '复盘报告', '月报', '周报', '季报',
      '年报', '专项报告', 'data', 'report', 'insight',
    ],
  },
  product: {
    id: 'product',
    label: '新品发布与解决方案',
    styleProfile: 'product',
    midStarHeavy: false,
    keywords: [
      '发布会', '新品', '产品介绍', '产品发布', '解决方案', '架构', '硬件', '汽车', '车型',
      '科技', 'ai', '大模型', 'saas', '系统方案', '技术方案', '上市', '售卖', '单品',
      'launch', 'product', 'tech',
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
      if (hay.includes(kw)) {
        hits.push(kw);
        // Longer specific Chinese phrases carry stronger signal than 2-char words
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
  // ADR-050: Concrete domain scenarios (seeding/event/product/data/training/editorial) outrank generic
  // wrapper "pitch" ("竞标/比稿/提案") unless pitch overwhelmingly dominates (>2x, e.g. pure IMC pitch).
  if (best?.id === 'pitch' && bestSpecific && bestSpecificScore >= 2.0 && bestScore <= bestSpecificScore * 2.0) {
    return bestSpecific;
  }
  return best;
}

/**
 * Compute how strongly a candidate deck/slide text aligns with `targetScenarioId` (`0..1`).
 * Also flags whether the text belongs heavily to a different competing scenario.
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
    if (hay.includes(kw)) targetHits += kw.length >= 3 ? 1.5 : 1;
  }

  let bestOtherId = null;
  let bestOtherHits = 0;
  for (const [id, spec] of Object.entries(SCENARIO_TAXONOMY)) {
    if (id === targetScenarioId) continue;
    // Allow natural overlap between campus/training and event (e.g. university annual gala)
    if ((targetScenarioId === 'event' && id === 'training') || (targetScenarioId === 'training' && id === 'event')) {
      continue;
    }
    let h = 0;
    for (const kw of spec.keywords) {
      if (hay.includes(kw)) h += kw.length >= 3 ? 1.5 : 1;
    }
    if (h > bestOtherHits) {
      bestOtherHits = h;
      bestOtherId = id;
    }
  }

  if (targetHits > 0) {
    const ratio = targetHits / Math.max(1, targetHits + bestOtherHits * 0.5);
    return {
      affinity: Math.round(Math.min(1, 0.72 + Math.min(0.28, targetHits * 0.09) * ratio) * 1000) / 1000,
      targetHits,
      competingScenario: bestOtherHits > targetHits * 1.5 ? bestOtherId : null,
      competingHits: bestOtherHits,
    };
  }
  if (bestOtherHits >= 2) {
    return {
      affinity: Math.round(Math.max(0.18, 0.45 - Math.min(0.27, bestOtherHits * 0.06)) * 1000) / 1000,
      targetHits: 0,
      competingScenario: bestOtherId,
      competingHits: bestOtherHits,
    };
  }
  return { affinity: 0.5, targetHits: 0, competingScenario: null, competingHits: bestOtherHits };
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
