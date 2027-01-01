/**
 * Universal Pure-JS Industry Vertical Taxonomy & Symmetric Cross-Vertical Guard (ADR-079).
 * Covers ALL 8 proposal scenarios (`seeding`, `pitch`, `event`, `product`, `corporate`, `data`, `training`, `editorial`)
 * and 11 symmetric industry verticals without hardcoding bias toward any single industry:
 *   - Title-anchored dominance threshold prevents 1-2 incidental words (e.g. "伴手礼香氛" or "抽奖手机" in an annual gala)
 *     from hijacking pure `event` / `corporate` / `data` / `training` proposals (`detectIndustryVertical -> null`).
 *   - Platform ad sales kits (`平台营销通案` / `广告招商通案`) are down-ranked ONLY when the client is a brand/enterprise,
 *     and promoted when the client brief itself requests a media/commercialization sales kit.
 *   - Symmetric `sceneMarkersRe` + universal cross-scenario methodology whitelist (`UNIVERSAL_METHOD_RE`).
 * Zero `node:sqlite`, zero visual column dependencies.
 */

export const INDUSTRY_VERTICALS = {
  beauty_personal_care: {
    id: 'beauty_personal_care',
    label: '美妆护肤与个护香氛',
    strongRe: /护肤|美妆|彩妆|化妆品|精华|面霜|眼霜|乳液|爽肤水|化妆水|面膜|防晒|洁面|卸妆|次抛|西林瓶|冻干粉|原液|抗衰|抗老|紧塑|紧致|淡纹|祛痘|美白|修护|敏感肌|口红|唇釉|粉底|气垫|眼影|香水|香氛|香薰|沐浴|身体乳|洗护|洗发|护发|头皮|欧莱雅|兰蔻|雅诗兰黛|娇韵诗|兰芝|修丽可|资生堂|希思黎|悦诗风吟|珀莱雅|薇诺娜|润百颜|绽媄娅|华熙|自然堂|百雀羚|相宜本草|欧诗漫|施丹兰|施华蔻|海蓝之谜|赫莲娜|玉兰油|祖玛珑|\bolay\b|sk-?ii|\bpdrn\b|\becm\b|玻尿酸|胶原蛋白|视黄醇|早c晚a|妆字号/gi,
    sceneMarkersRe: /早c晚a|护肤步骤|上妆|底妆|试色|卸妆|刷酸|敷面膜|眼周细纹|法令纹|毛孔|肤质|敏感泛红|涂抹手法/i,
    siblings: ['fmcg_food_beverage', 'fashion_apparel', 'medical_health_edu'],
    clashes: ['auto_mobility', '3c_appliances_hardware', 'finance_real_estate_gov', 'tech_ai_enterprise', 'gaming_entertainment_ip'],
  },
  fmcg_food_beverage: {
    id: 'fmcg_food_beverage',
    label: '大快消食品饮品与母婴家清',
    strongRe: /快消|快消品|饮品|饮料|矿泉水|气泡水|牛奶|乳业|酸奶|奶粉|母婴|纸尿裤|辅食|燕麦奶|果汁|啤酒|白酒|洋酒|红酒|微醺|零食|休闲食品|糕点|饼干|巧克力|调味品|蚝油|酱油|速食|方便面|家清|洗衣液|纸巾|牙膏|金典|伊利|蒙牛|农夫山泉|元气森林|雀巢|王老吉|溜溜梅|海天|\brio\b/gi,
    sceneMarkersRe: /试饮|冲泡|奶源牧场|辅食喂养|纸尿裤|洗衣去渍|开袋即食|佐餐解腻|微醺小酌/i,
    siblings: ['beauty_personal_care', 'local_life_hospitality', 'fashion_apparel'],
    clashes: ['auto_mobility', '3c_appliances_hardware', 'finance_real_estate_gov', 'tech_ai_enterprise'],
  },
  fashion_apparel: {
    id: 'fashion_apparel',
    label: '服饰鞋包、运动户外与珠宝奢品',
    strongRe: /女装|男装|童装|服饰|服装|羽绒服|防晒衣|冲锋衣|内衣|鞋靴|球鞋|跑鞋|运动户外|珠宝|钻石|黄金首饰|腕表|名表|箱包|二奢|高定穿搭|时装周|波司登|凯乐石|歌莉娅|耐克|阿迪达斯|安踏|李宁|lululemon/gi,
    sceneMarkersRe: /穿搭look|ootd|秀场走秀|试穿尺码|面料防风防水|版型显瘦/i,
    siblings: ['beauty_personal_care', 'fmcg_food_beverage', 'home_living'],
    clashes: ['finance_real_estate_gov', 'tech_ai_enterprise', 'medical_health_edu'],
  },
  local_life_hospitality: {
    id: 'local_life_hospitality',
    label: '餐饮茶饮、文旅酒店与本地生活',
    strongRe: /餐饮|火锅|茶饮|奶茶|现制咖啡|咖啡馆|烘焙门店|文旅|景区|旅游度假|酒店集团|民宿|主题乐园|本地生活|到店团购|商圈市集|城市文旅|喜茶|奈雪|霸王茶姬|瑞幸|海底捞|万豪|希尔顿/gi,
    sceneMarkersRe: /火锅|红油|啤酒节|龙虾节|到店核销|团购套餐|民宿入住|景区打卡路线|出餐动线/i,
    siblings: ['fmcg_food_beverage', 'gaming_entertainment_ip'],
    clashes: ['3c_appliances_hardware', 'tech_ai_enterprise', 'medical_health_edu'],
  },
  home_living: {
    id: 'home_living',
    label: '家居家装、家具建材与生活器物',
    strongRe: /家居|家装|整装|全屋定制|床垫|沙发|卫浴|瓷砖|地板|涂料|灯具|窗帘|智能家居体验馆|顾家家居|欧派|索菲亚|慕思|宜家|\bikea\b/gi,
    sceneMarkersRe: /户型改造|全屋定制效果图|软装搭配|甲醛环保|卧室睡眠体验/i,
    siblings: ['3c_appliances_hardware', 'fashion_apparel', 'finance_real_estate_gov'],
    clashes: ['beauty_personal_care', 'gaming_entertainment_ip'],
  },
  auto_mobility: {
    id: 'auto_mobility',
    label: '汽车、新能源车与两轮出行',
    strongRe: /汽车|新能源车|新能源汽车|乘用车|纯电SUV|混动车型|两轮电动车|电动车|两轮车|电摩|摩托车|机车|试驾|车企|车型|购车|车主|车展|智能座舱|辅助驾驶|九号电动车|雅迪|爱玛|台铃|小牛电动|理想汽车|蔚来|小鹏汽车|比亚迪|特斯拉|宝马|奔驰|奥迪|东风风神|宝沃|长城汽车|吉利汽车|极氪|问界/gi,
    sceneMarkersRe: /骑行|踏春向野|潮玩季|机车|露营改装|改装|电动车|两轮车|车友|试驾|提车|续航里程|百公里加速|底盘调校/i,
    siblings: ['3c_appliances_hardware'],
    clashes: ['beauty_personal_care', 'fmcg_food_beverage', 'medical_health_edu', 'local_life_hospitality'],
  },
  '3c_appliances_hardware': {
    id: '3c_appliances_hardware',
    label: '3C数码、智能硬件与大小家电',
    strongRe: /智能手机|小米手机|华为手机|手机新品|折叠屏|笔记本电脑|平板电脑|蓝牙耳机|智能手表|相机|无人机|显卡|路由器|大家电|小家电|电动牙刷|剃须刀|吹风机|厨房电器|厨电|冰箱|洗衣机|空调|电视机|空气炸锅|消毒柜|洗碗机|扫地机|扫拖机器人|吸尘器|热水器|净水器|海尔|美的|格力|方太|老板电器|康宝|万和|追觅|石头科技|科沃斯|大疆|飞利浦/gi,
    sceneMarkersRe: /芯片跑分|影像夜景样张|充电续航实测|厨房油烟|洗碗消毒|扫拖建图|制冷保鲜/i,
    siblings: ['auto_mobility', 'home_living'],
    clashes: ['beauty_personal_care', 'fmcg_food_beverage', 'local_life_hospitality', 'finance_real_estate_gov'],
  },
  tech_ai_enterprise: {
    id: 'tech_ai_enterprise',
    label: '互联网科技、AI大模型、云计算与企服SaaS',
    strongRe: /人工智能|大模型|\bllm\b|\baigc\b|\bai\s*agent\b|智能体|云计算|云原生|\bsaas\b|\bpaas\b|企业服务|数字化转型|数据中台|网络安全|芯片半导体|开源社区|开发者大会|算力中心|阿里云|腾讯云|华为云|飞书|钉钉|字节跳动火山引擎/gi,
    sceneMarkersRe: /模型推理延迟|私有化部署架构|API调用网关|多租户权限|算力集群|代码仓库/i,
    siblings: ['finance_real_estate_gov'],
    clashes: ['beauty_personal_care', 'fmcg_food_beverage', 'local_life_hospitality', 'fashion_apparel'],
  },
  finance_real_estate_gov: {
    id: 'finance_real_estate_gov',
    label: '金融银行、地产园区与政企重工',
    strongRe: /商业银行|私人银行|财富管理|证券公司|基金投顾|保险公司|信托|金融科技|房地产|商业地产|产业园区|写字楼招商|重工|工程机械|光伏电站|新能源电力|电网|煤矿|钢铁|政务云|智慧城市|国央企|招商银行|平安银行|中信证券|万科|保利/gi,
    sceneMarkersRe: /资产配置组合|信贷风控审批|楼盘沙盘开盘|园区招商入驻|电网巡检|矿山作业/i,
    siblings: ['tech_ai_enterprise', 'home_living'],
    clashes: ['beauty_personal_care', 'fmcg_food_beverage', 'fashion_apparel', 'gaming_entertainment_ip'],
  },
  medical_health_edu: {
    id: 'medical_health_edu',
    label: '医疗大健康、医药器械与教育培训',
    strongRe: /医院|临床医疗|医疗器械|创新药|医药学术|生物医药|体检中心|口腔门诊|眼科医院|保健品|营养补剂|益生菌|职业教育|高等教育|考研考公|K12|教研课程|在线教育|企业大学/gi,
    sceneMarkersRe: /临床循证试验|门诊科室会诊|处方药学|课程大纲教研|学员完课率/i,
    siblings: ['beauty_personal_care', 'tech_ai_enterprise'],
    clashes: ['auto_mobility', 'gaming_entertainment_ip', 'local_life_hospitality'],
  },
  gaming_entertainment_ip: {
    id: 'gaming_entertainment_ip',
    label: '游戏电竞、影视综艺与潮玩文娱',
    strongRe: /手游|端游|主机游戏|游戏公测|电竞赛事|战队赞助|影视宣发|综艺冠名|院线电影|动漫IP|潮玩盲盒|音乐节|演唱会|泡泡玛特|原神|王者荣耀|英雄联盟|腾讯游戏|网易游戏|米哈游/gi,
    sceneMarkersRe: /副本开荒|英雄技能机制|赛季段位|盲盒隐藏款|票房排片/i,
    siblings: ['local_life_hospitality', '3c_appliances_hardware', 'fashion_apparel'],
    clashes: ['finance_real_estate_gov', 'medical_health_edu'],
  },
};

const PLATFORM_MEDIA_SALES_KIT_RE = /(?:知乎|抖音生活服务|抖音广告|抖音商业化|快手磁力|微博商业|B站|哔哩哔哩|蜻蜓FM|喜马拉雅|巨量引擎|腾讯广告|百度营销|网易传媒|妈妈网|宝宝树|去哪儿|小红书商业化).*(?:平台营销通案|广告招商通案|招商通案|媒体营销手册|商业产品全景手册|广告通案|招商方案|商业化通案)|(?:平台营销通案|广告招商通案|媒体营销手册|商业产品全景手册|商业化招商通案)/i;
const VERTICAL_INDUSTRY_GUIDE_RE = /美妆|护肤|个护|彩妆|快消|奢品|珠宝|服饰|母婴|食品|饮品|汽车|车企|数码|家电|医疗|大健康|文旅|家居|游戏|金融/i;
const CLIENT_WANTS_MEDIA_KIT_RE = /平台营销通案|广告招商通案|媒体营销手册|商业产品全景手册|商业化通案|媒体招商通案|广告刊例通案/i;

// Cross-scenario universal methodology slides (valid to borrow across industries in seeding, pitch, event, corporate, data, product, training)
const UNIVERSAL_METHOD_RE = /\b(?:kfs|cid|sem|seo|roi|kpi|gmv|cpc|cpm|cpe|ctr|cpuv|sop|swot|pest|okr|sla|faq|q&a|background|brief\s*recap)\b|项目背景|命题回顾|市场总结|竞品总结|总领策略|聚光|蒲公英|信息流|爆文赛马|赛马机制|搜索卡位|以词推词|上下游词|回搜|评论区维护|评论区引导|商销|买手矩阵|自播|店铺货架|预算分配|报价|费用明细|效果预估|执行团队|项目团队|服务标准|周报日报|时间排期|作战排期|甘特图|里程碑|人群漏斗|a1-a5|风险管控|应急预案|舆情|危机.*应对|舆论.*应对|质疑|话术|三路扩散|组织架构|签到动线|议程安排|会场布局|数据复盘|同比环比/i;

const GENERIC_NON_VERTICAL_TITLE_RE = /年会|团拜|颁奖盛典|周年庆|晚宴|团建|述职报告|工作总结|年度总结|季度复盘|经营分析|员工培训|新员工|管理培训|干部培训|汇报模板/i;

function countRegexHits(text, re) {
  if (!text) return 0;
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  const m = String(text).match(new RegExp(re.source, flags));
  return m ? m.length : 0;
}

/**
 * Detect the dominant industry vertical of a client project, search query, or candidate deck.
 * Supports optional `{ titleText, minHits }` so long multi-page briefs/outlines require genuine
 * vertical dominance (never misfiring on 1 incidental prize/gift mention in a corporate gala or training deck),
 * while short deck filenames & concise search queries still resolve cleanly with 1 strong hit.
 *
 * @param {string} text
 * @param {{ titleText?: string, isDeckProbe?: boolean, minHits?: number }} [opts]
 * @returns {{ id: string, label: string, hits: number, titleHits: number, confidence: number } | null}
 */
export function detectIndustryVertical(text, opts = {}) {
  const body = String(text || '').trim();
  const title = String(opts.titleText || '').trim();
  if (!body && !title) return null;

  // Weight explicit project/deck title 3x so primary subject beats stray mentions in body slides
  const combined = title ? `${title} ${title} ${title} ${body}` : body;
  const isShortProbe = Boolean(opts.isDeckProbe) || (!title && body.length <= 72);
  const effectiveMinHits = opts.minHits ?? (isShortProbe ? 1 : 3);

  let best = null;
  let secondScore = 0;
  for (const v of Object.values(INDUSTRY_VERTICALS)) {
    const totalHits = countRegexHits(combined, v.strongRe);
    if (totalHits <= 0) continue;
    const titleHits = title ? countRegexHits(title, v.strongRe) : 0;
    if (!best || totalHits > best.hits) {
      if (best) secondScore = Math.max(secondScore, best.hits);
      best = { id: v.id, label: v.label, hits: totalHits, titleHits };
    } else if (totalHits > secondScore) {
      secondScore = totalHits;
    }
  }
  if (!best) return null;
  if (best.hits < effectiveMinHits) return null;

  // Guard generic corporate/event/training/summary projects whose title is purely generic (0 vertical hits)
  // against incidental single-topic mentions (e.g. "伴手礼香氛" or "抽奖手机") in body text
  if (!isShortProbe && title && best.titleHits === 0 && GENERIC_NON_VERTICAL_TITLE_RE.test(title) && best.hits < 5) {
    return null;
  }

  const confidence = Number((best.hits / Math.max(1, best.hits + secondScore)).toFixed(2));
  if (!isShortProbe && confidence < 0.56 && best.titleHits === 0) return null;
  return { ...best, confidence };
}

/**
 * Detect whether a deck is a generic Internet Media-Platform Ad Sales Kit (e.g. "2025知乎平台营销通案",
 * "2025蜻蜓FM媒体营销手册", "2025抖音生活服务广告招商通案") rather than a vertical/brand/enterprise proposal.
 */
export function isPlatformMediaSalesKit(fileName = '') {
  const fn = String(fileName || '').trim();
  if (!fn) return false;
  if (VERTICAL_INDUSTRY_GUIDE_RE.test(fn)) return false;
  return PLATFORM_MEDIA_SALES_KIT_RE.test(fn);
}

/**
 * Check whether the client brief/query itself is asking to build a media-platform ad sales kit.
 */
export function clientWantsPlatformMediaSalesKit(contextText = '') {
  return CLIENT_WANTS_MEDIA_KIT_RE.test(String(contextText || ''));
}

/**
 * Score vertical industry affinity between a target project vertical and a candidate deck.
 * Works symmetrically across all 11 verticals and stays 0 (neutral) on non-vertical projects (e.g. corporate annual gala).
 *
 * @param {string | null} targetVerticalId
 * @param {string} deckFileName
 * @param {string} [deckTopicsOrSampleText]
 * @param {{ clientWantsMediaKit?: boolean }} [opts]
 * @returns {{ relation: 'same' | 'sibling' | 'clash' | 'platform_kit' | 'neutral', deckVertical: string | null, scoreForStrategy: number, scoreForShell: number }}
 */
export function scoreIndustryVerticalAffinity(targetVerticalId, deckFileName = '', deckTopicsOrSampleText = '', opts = {}) {
  const isMediaKit = isPlatformMediaSalesKit(deckFileName);
  if (opts.clientWantsMediaKit && isMediaKit) {
    return { relation: 'same', deckVertical: null, scoreForStrategy: 14, scoreForShell: 14 };
  }
  if (!targetVerticalId || !INDUSTRY_VERTICALS[targetVerticalId]) {
    if (!opts.clientWantsMediaKit && isMediaKit) {
      return { relation: 'platform_kit', deckVertical: null, scoreForStrategy: -6, scoreForShell: -16 };
    }
    return { relation: 'neutral', deckVertical: null, scoreForStrategy: 0, scoreForShell: 0 };
  }

  const targetSpec = INDUSTRY_VERTICALS[targetVerticalId];
  const deckDet = detectIndustryVertical(String(deckTopicsOrSampleText || '').slice(0, 600), {
    titleText: deckFileName,
    isDeckProbe: true,
    minHits: 1,
  });
  const deckVid = deckDet?.id || null;

  if (deckVid === targetVerticalId) {
    return { relation: 'same', deckVertical: deckVid, scoreForStrategy: 16, scoreForShell: 18 };
  }
  if (deckVid && targetSpec.siblings.includes(deckVid)) {
    return { relation: 'sibling', deckVertical: deckVid, scoreForStrategy: 8, scoreForShell: 12 };
  }
  if (deckVid && targetSpec.clashes.includes(deckVid)) {
    return { relation: 'clash', deckVertical: deckVid, scoreForStrategy: -16, scoreForShell: -22 };
  }
  if (!opts.clientWantsMediaKit && isMediaKit) {
    return { relation: 'platform_kit', deckVertical: deckVid, scoreForStrategy: -8, scoreForShell: -24 };
  }
  return { relation: 'neutral', deckVertical: deckVid, scoreForStrategy: 0, scoreForShell: 0 };
}

/**
 * Symmetric check for whether a borrowed slide from a clashing-vertical deck carries domain-bound clashing scenes
 * (e.g. scooter outdoor riding on skincare, OR lipstick/skincare facial routine on an EV/SaaS/bank deck)
 * vs universal cross-industry methodology (KFS funnel, SWOT, Gantt rundown, budget/KPI table, crisis SOP).
 */
export function isCrossVerticalSceneClash({ targetVerticalId, sourceFileName = '', sourceTitle = '', sourceLayout = '', outlineTitle = '' }) {
  if (!targetVerticalId || !INDUSTRY_VERTICALS[targetVerticalId]) return false;
  const aff = scoreIndustryVerticalAffinity(targetVerticalId, sourceFileName, sourceTitle);
  if (aff.relation !== 'clash') return false;

  const srcBlob = `${sourceTitle} ${sourceLayout}`;
  const donorSpec = aff.deckVertical ? INDUSTRY_VERTICALS[aff.deckVertical] : null;
  if (donorSpec?.sceneMarkersRe && donorSpec.sceneMarkersRe.test(srcBlob) && !donorSpec.sceneMarkersRe.test(outlineTitle)) {
    return true;
  }
  if (UNIVERSAL_METHOD_RE.test(srcBlob) && UNIVERSAL_METHOD_RE.test(outlineTitle)) {
    return false;
  }
  // Domain-specific product/audience/scene/compliance pages from a clashing vertical without universal methodology overlap
  if (/新品|产品卖点|产品架构|沟通场景|应用场景|人群画像|定位核心消费者|延展主题|明星|代言|品牌底盘|技术架构|合规|红白词|nickname|昵称/i.test(`${outlineTitle} ${sourceTitle}`)) {
    return !UNIVERSAL_METHOD_RE.test(srcBlob);
  }
  return false;
}
