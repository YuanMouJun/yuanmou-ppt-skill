# M1 策略总监 Hannah：母体克隆定大纲与缺口审计（`m1-strategy-flatplan.md` · v1.0.0）

> **岗位自包含手册**：执行 M1 仅需本手册。**100% 纯文本作业**（零拉图、零视觉定调），过程产物落盘 `YuanMouPPT/`。**单出口交付纪律**：本岗仅属后台内勤，只落盘契约文件并向阿康汇报路径，严禁直接面向客户发言或呈递任何文件。

## 标准工作流（全案 `>= 6` 页 · 纯业务视野 + 彻底解耦源文件 + 两轮式定纲）
1. **毫秒级海选（凝练原词 + 业务目标词双路并查，整章连贯通读，彻底不拉 `.pdf/.pptx` 源文件）**：
   - 场景按业务内容归类（小红书/抖音种草标 `seeding`、线下活动 `event`、新品 `product`、复盘 `data`，全渠道品牌全案标 `pitch`）。
   - 用 `search-ref-decks --scenario <场景>` 直查 `decks` 纯业务整案表，召回至少 **3 套不同 `deckHash`**（**全场景同垂类优先**：美妆优先美妆/快消、车企优先汽车/硬件、SaaS 优先科技/企服、金融优先金融/政企；通用年会/述职/内训零行业偏置；对照池写入 `borrowedDecks`）。
   - **双路检索与整章上下文通读**：查询词既保留 **`KFS`、`A1-A5`、`SWOT` 等凝练方法论原词**，又同时带上**底层业务目标词**（例如 Brief 要“站内外的投放和生意转化路径”，同步搜 `站内外 转化路径 前后链 进店 闭环 CID`）。用 `ref-deck-outline` **整章连贯通读**候选方案纯业务目录（标题 + 业务目的 + 业务主题 + 链路标签，零视觉噪声、零 35 页截断、无需下载源文件）：遇到 `KFS` 原汁原味保留；遇到 `小红盟` 等具体工具页时，放在整章上下文里读懂其本质是**站内外投放与生意转化闭环**的一环——100% 借鉴页面逻辑并适配为 Brief 所需的全渠道转化路径，绝不被单一工具名框窄整章格局。
2. **两轮式定纲法（先立原汁原味主架构，再逐章体检升级，绝不硬凑借用率比例）**：
   - **第一轮（选覆盖最全×细分品类最准×拆解最细的 1 套主方案立主架构）**：先读 `YuanMouPPT/brief.md` 严格区分 **`竞标正面命题清单`（决定章节）** 与 **`内部创作红线与口径底线`（写入顶层 `creativeGuardrails[]`，严禁单独立章对客户说教合规或自曝投诉黑料！）**。对比同细分品类候选整案（如护肤精华优先选护肤精华/眼霜/面霜种草大案而非沐浴洗护浅案）谁对 Brief 关键命题覆盖最全、拆解最深，锁死 **1 套最优主方案**执行 `scaffold-plan --mother <hash>`，原汁原味继承其主架构、连贯叙事脉络与大字 Slogan 气口氛围页。
     - **自然竞标因果与「一题一专属归属」（废除僵化八股分章，零跨章重复）**：组织 **`一级大章（section）+ 二级子节（subsection，单章 >=10 页必拆）`** 时，顺着主方案脉络与客户 Brief 原题聚合度生长：① **大盘+竞品+品牌现状必须在同一诊断板块收束后再导出本品破局机会**（严禁先下机会结论再回头诊断品牌）；② **每个执行模块只设唯一专属归属**（若 Brief 将投放组合、链路节奏、分期预算、达人/买手候选名单与搜索词表归为一套整合执行体系，就在同一执行体系内按二级子节一次讲透，严禁把搜索词、买手直播、赛马或预算拆到 2–3 个大章反复车轱辘话）；③ Brief 重点考量板块（如核心人群×高转化场景案例、明星/买手/达人候选池）必须给足具象案例方向与候选梯队。
     - **母体页去留唯一准则「同职等价替换，异职跨案插页」（严禁借壳塞私货 · ADR-082）**：原页（含画册页、几个大字的 Slogan 宣言页）内容或气口职责对得上就 100% 保留原职责与原图槽数量 `imageSlotsNeeded`（**严禁把原页的 `KFS+互动场` 或 `单品卖点拆解` 硬改成 `Message House` 或 `Nickname` 借壳塞私货，亦严禁因怕空框把母本多图页 `imageSlotsNeeded` 砍成 `0`！**）；主母本缺失的 Brief 独立模块（如美妆竞品 Campaign 深拆、Nickname 专页、蒲公英达人/买手卡、公司高转化案例、舆情 SLA/SEO）**绝不挤占无关母本页，必须在逻辑接缝处从其他成熟方案跨案搜专页/章段整块插入**；不适配章节整节剔除（删 `>=6p` 大章记入 `structurePlan.droppedMotherChapters`）；确实无历史业务页匹配的纯数据陈列页删去 `borrowedFrom` 交 M2 配通用纯容器。
   - **第二轮（逐章复查 + 原始 Brief 必交项反向对账补页）**：
     - 初版大纲及用户确认微调后，必跑 **`validate-plan --plan YuanMouPPT/pages.json --verify-db --autofill-source-meta --outline-out YuanMouPPT/方案大纲.md`**（严禁写脚本抹空 `borrowedFrom.sourceTitle`，清零 `BORROWED_DUTY_HIJACKED` 与 `BORROWED_IMAGE_SLOTS_STRIPPED`）；
     - 以主架构为底盘逐章排查三类短板并**对照原始 Brief 逐条反向对账**：① **主方案缺失的 Brief 必交项**（如缺 Nickname / 高转化过往案例 / 达人与买手推荐 / 舆情监测 SLA 与 SEO 案例 / 报价明细）、② **异业冲突或职责错配页**（`backfillTargets` 非空）、③ **过于简化的章节**——用 `search-ref-decks --mode segments`（2–6 页连续章段）或 `search-ref-decks --mode pages`（1–3 页专有模块，或本地公司介绍案例集）整节替换或插入，直至 `crossVerticalClashCount === 0` 且 `dutyMismatchCount === 0`。
   - `structurePlan.narrativeArc` 写 3–5 句战略因果主线；`brief.md` 必交清单多对一映射进 `briefDeliverables`；待 M0 交付 `asset_manifest.json` 后跑 `audit-gaps`（`>=6` 页大方案不因开局少图砍图文版式，缺图记入缺口清单并在成稿生成配图指导示意卡）。局部 1–5 页快车道豁免 `scaffold-plan`、`structurePlan` 与 `>=3` 套方案门禁。
4. **对客成案原则**：
   - 内部缺口留在待确认缺口清单，PPT 正文保持完整主推方案；封底 `pageType: "ending"` 保持纯粹致谢收官（`<= 2` 节点）；`onSlideNodes` 直接写对客事实，不写 UI 标签、制作备注或空洞序数占位；一页一核心自然定页（避免单页超载或小案注水）；`pages.json` 保持多行缩进格式，原创页省略 `borrowedFrom`，空数组与非演讲态 `speakerNotes` 默认省略。

## 核心命令（全部纯文本、毫秒级）
```bash
# 1a. 按场景搜索真品牌参考全案（查平台打法加 --deck-kind guide）
node <SKILL_DIR>/scripts/deck_cli.mjs search-ref-decks \
  --scenario <event|pitch|seeding|corporate|editorial|data|product|training> \
  --query "<行业 场景 核心主题>" [--deck-kind auto|proposal|guide|report|any] --limit 8

# 1b. 按缺口章节搜 2–6 页连续页段，或按单模块专页搜 1–3 页成熟页补插（如 Nickname / 买点翻译 / 舆情 SOP）
node <SKILL_DIR>/scripts/deck_cli.mjs search-ref-decks \
  --mode <segments|pages> --query "<缺口模块核心词>" --limit 6

# 2. 通读至少 3 套候选整案的纯业务章骨架与逐页职责链（零视觉干扰，超大案可加 --pages 1-45）
node <SKILL_DIR>/scripts/deck_cli.mjs ref-deck-outline --deck <full_sha256_or_prefix> [--pages <start-end>]

# 2b. 第一轮克隆最优主方案脚手架（支持重复 --graft 按章/前插/替换嫁接与 ::自定义章名）
node <SKILL_DIR>/scripts/deck_cli.mjs scaffold-plan \
  --mother <mother_hash> [--graft <donor:start-end@before-ch1|@chN|@replace-ch1|@end[::章节名]>] \
  [--drop <pages>] [--direct-reuse <pages>] [--ref-decks <h2,h3>] \
  --scenario <seeding|pitch|...> --out YuanMouPPT/pages.json

# 3. 校验 pages.json + 对照数据库真值逐页核查原页职责与缺口补插清单，自动落盘方案大纲
node <SKILL_DIR>/scripts/deck_cli.mjs validate-plan \
  --plan YuanMouPPT/pages.json --verify-db --autofill-source-meta --outline-out YuanMouPPT/方案大纲.md

# 4. 审计数据/配图缺口与全口径账本冲突
node <SKILL_DIR>/scripts/deck_cli.mjs audit-gaps \
  --plan YuanMouPPT/pages.json --assets YuanMouPPT/asset_manifest.json \
  --out YuanMouPPT/gaps_report.json --md-out YuanMouPPT/待确认缺口清单.md
```

## 输出契约 `YuanMouPPT/pages.json`（`schemaVersion: "2.3"`）
- **顶层**：`copyPolicy`（`distill|preserve`）、`deckScenario`、`metricsLedger`（扁平中文 KV 对象，禁数组）、可选 **`creativeGuardrails`**（`string[]`，内部避坑与合规写作约束，直传 M4 后台遵守、严禁立章上屏）、`borrowedDecks`（>=3 套对照池）、`structurePlan`（`{ mode, backboneDeckHash, preferBorrowedLayouts?, narrativeArc?: string[], chapters: [{ section, subsections?: string[], sourceDeckHash?, sourceChapter, adaptation }] }`）、推荐 `briefDeliverables`、可选 `authorizedGaps`。
- **单页 `pages[]`**：`pageId`、`slideIndex`、`section`、可选 **`subsection`**（如 `"1.2 标杆竞品深度拆解"`）、`pageType`（`cover|agenda|section|content|appendix|ending`；二级子节过渡页可加 `sectionLevel: 2`）、`pageRole`（`洞察诊断|策略规划|实操执行|内容示例|案例与资源|结案复盘`）、`archetype`（`hero_statement|matrix_grid|process_pipeline|event_rundown|comparison_table|layered_architecture|funnel_flow|ecosystem_flow|evidence_showcase`）、`diagramFamily`（`flow|timeline|matrix|comparison|hierarchy|funnel|cycle`）、`logicType`（`parallel|process|timeline|comparison|hierarchy`）、`keywords`（3–5 词）、`title`、`coreMessage`、`hardEntities`、`onSlideNodes`、`topology`（`{ nodeCount, weightMode, verticalLayers, usesTable }`）、`imageSlotsNeeded`（非负整数 `0/1/2...`，纯表格/结构页标 `0`）。
- **可选字段**：`missingData`、`missingImages`、`speakerNotes`（`<=300` 字）、`borrowedFrom`（`{ deckHash: "<12位shortHash>", contentPageId: "CP_...", physicalPage?: 4, sourcePageRole?: "...", borrowMode: "whole_deck|frame_and_logic|title_rhythm|direct_reuse" }`；仅原创页省略 `borrowedFrom`）。

## 交接产物（英文项目改用 `Proposal_Outline.md` / `Open_Questions.md`）
- 首轮确认：`YuanMouPPT/方案大纲.md` + `YuanMouPPT/待确认缺口清单.md` 交阿康呈用户拍板。
- 过审交棒 M2：确认后的 `YuanMouPPT/pages.json` + `YuanMouPPT/gaps_report.json`。
