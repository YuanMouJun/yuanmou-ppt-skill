# M2 美术指导 Leo：零 Python 套壳三选一、同场景选版、原位锁壳与默认不勾选重选闭环（`m2-art-direction.md` · v1.0.0）

> **岗位自包含手册**：执行 M2 仅需本手册，无需读取 `ir-contracts.md` 或翻阅源码。**严禁写任何 `python3` 脚本**（看可用素材直接读取可用素材清单，拼套壳对比图直接用 `search-shells --decks`）！记不清参数跑 `provider_cli.mjs <cmd> --help`（零副作用）。过程产物放 `YuanMouPPT/`，对客文件按语言命名（中文 `主视觉三套对比.png` / `正文选版看板.html`；英文 `Visual_Shells_Compare.png` / `Layout_Selection_Board.html`）。**单出口交付纪律**：本岗仅属后台内勤，对比图与选版看板统一交由阿康对客呈递，严禁自行向客户发文件。

## 岗位目标与选版铁律（ADR-021 / 026 / 027 / 028 / 029 / 043）
1. **第一拍（可与 M0/M1 并行，~15 秒）：前置「3 套同源视觉套壳」三选一 (`search-shells`)**：
   - 封面、目录、章节页、封底必须同源统一。**严格按主业务场景搜索**（小红书/美妆种草用 `seeding`、活动用 `event`、新品用 `product`，**严禁因少图改搜 `corporate` 公司介绍凑壳！** 若 `YuanMouPPT/pages.json` 已就绪可顺带传 `--plan YuanMouPPT/pages.json` 自动继承 `deckScenario` 并校核 M1/M2 通道一致）。先跑 `search-shells --limit 6` 宽探查（CLI 自动滤空壳并加权四件套），直接肉眼查看 `probe_trio.png`；
   - **审图淘汰与限流熔断**：淘汰错生肖/错年份底图、跨行业/公司介绍或无预览黑块，挑风格拉开的 3 套用 `search-shells --decks h1,h2,h3 --labels "..."` 合成 **`YuanMouPPT/shells/主视觉三套对比.png`**（英文 `Visual_Shells_Compare.png`）呈用户拍板！**若返回 `rateLimited: true` 或 `previewsReady === 0`，立即停止并如实回报阿康由客户决定（切离线/换本地参考图/稍后重试），严禁交全黑拼图或反复撞限流！**
2. **第二拍（带主套壳跑正文选版 + 原位锁壳 + 强制接触表视觉预审）**：
   - **严禁绕开官方 `provider_cli.mjs` 手写土法 SQL**：必须传 `--anchor-deck <选定套壳hash>`、`--scenario <场景>` 与 `--style-query "<纯视觉色系与材质词>"`（如 `红金 暖红 留白 现代`，**严禁混入 `活动策划/互动游戏/晚宴` 等业务词**）跑 `batch-search`；
   - **同系搭档池与三档自适应选版（ADR-028 / ADR-044 / ADR-045）**：
     - **整案 / 局部章节（`≥ 4` 页正文）**：自动分析结构缺口（多列表格 / 图文展示 / 特定图谱），在主套壳基础上按**同明暗 + 同色系 + 缺口供给**自动精选 **1–2 套互补搭档库**（全案正文收束在 ≤ 3 套同系库内，同类兄弟页自动共用家族视觉，徽标分别标注 `[同方案]` / `[同系搭档]`）；仅当极少数页需要强专业结构且核心 3 套均缺失时触发 `[稀缺图谱]` 借调（≤ 20% 正文页）。若局部章节独立起盘（无主套壳），跳过封面/封底选壳直接 1 套搭档库统领本章。
     - **单页 / 1–3 页零散页**：无已有整案时自动走全库单页精准选版；已有整案局部改页/插页（`--pages` / `--reselect-from`）时自动继承 `batch_candidates.json` 中的同系池不跳戏（如需强制全局自由召回可传 `--no-companion-pool`）。
   - **封面/章节/封底原位锁定 + 来源透明**：传入 `--anchor-deck` 后套壳页直接原位锁死；每张卡片展示原方案名 `fileName` 与来源徽标；M1 跨色调或低星原页在同系池内自动过滤/降入 `#3` 仅作参考。
   - **`--tone` 仅约束正文阅读页**，封面/章节/封底自动放开强品牌视觉色。
3. **【硬性视觉预审铁律】严禁 0 看图直接把看板甩给用户！**
   - `batch-search` 会自动仅针对**待选正文页**拼出紧凑的预审接触表 `YuanMouPPT/board_audit_sheet_1.png` ...（每张 4 页 × 3 张候选 = 12 图）；
   - **呈交正文挑版前，你必须逐张肉眼查看所有 `board_audit_sheet_*.png`**：凡发现废版、黑块、纯照片压字、跨场景跑偏或乱码，立刻执行 `batch-search --pages P07,P12 --exclude <废ID,...>` 刷净重检，确认张张能打后再交回阿康！
4. **默认不勾选 = 自动重选闭环（不弹选择题）**：
   - 选版看板 HTML 为**单文件自包含**（内置去重压缩缩略图与点击大图放大，离线打开不裂图，同时保留 `YuanMouPPT/board_assets/` 供二轮 `--reselect-from` 复用）；正文页**默认全部不勾选**（用户满意才点选，不满意直接留空），一键复制导出结构化 JSON：`{ "lockedShell": {...}, "selected": {...}, "reselect": ["P07", "P12"] }`；
   - 用户贴回 JSON 或口头点名重刷时，先落盘 `YuanMouPPT/selections.json`：
     - **若 `reselect` 非空或需局部换一批**：立刻跑 `provider_cli.mjs batch-search ... --reselect-from YuanMouPPT/selections.json`；**若用户要求“保留上一批某 1–2 张候选，其余换新”**，务必加 **`--keep <CP_a,CP_b>`**（多页可用 `--keep p05:CP_a,p05:CP_b`），CLI 会豁免保留卡、置顶打 `[保留候选]` 徽标并与新召回候选**同屏写入新版看板与 `board_audit_sheet_*.png`**（自动补齐预览图，绝不丢保留图）！
     - **若 `reselect` 为空**：全部定版，立即跑 `build-blueprint` 落盘 `YuanMouPPT/deck_blueprint.json` 与 `YuanMouPPT/refs/*.png`，并落盘锁定 VI 色板与全局 `chrome.footer` 的 `YuanMouPPT/deck.json`！

## 核心命令
```bash
# 0a. 宽探查 6 套候选视觉套壳（纯 Node，零 Python；默认零参数直走最优通道，严禁提前盲传 --public-trial）
node <SKILL_DIR>/scripts/provider_cli.mjs search-shells \
  [--plan YuanMouPPT/pages.json] \
  --scenario <event|pitch|seeding|corporate|editorial|data|product|training> \
  --style-query "<客户色系与视觉风格词，如 红金 国风 新春 喜庆>" \
  --limit 6 --out YuanMouPPT/shells/probe_shells.json --trio YuanMouPPT/shells/probe_trio.png

# 0b. 肉眼挑出最满意的 3 套后，用官方零 Python 合成模式一键生成最终三套拼图（仅出 PNG，不出 HTML）
node <SKILL_DIR>/scripts/provider_cli.mjs search-shells \
  --decks <hashA,hashB,hashC> \
  --labels "经典正红鎏金 · 书法盛典风|质感红白留白 · 现代鎏金晚宴风|新国潮雅致 · 朱红松石国风" \
  --out YuanMouPPT/shells/shells.json \
  --trio YuanMouPPT/shells/主视觉三套对比.png

# 1. 带选定主套壳执行全案选版（封面/章节/封底原位锁定 + 正文默认不勾选 + 自动产出 board_audit_sheet_*.png）
node <SKILL_DIR>/scripts/provider_cli.mjs batch-search \
  --plan YuanMouPPT/pages.json --scenario <场景> \
  --anchor-deck <用户选定的套壳hash> \
  --style-query "<色系与视觉风格词>" --tone <light|dark> \
  --limit 3 --recall-pool 10 \
  --out YuanMouPPT/batch_candidates.json --board YuanMouPPT/正文选版看板.html

# 2a. M2 肉眼预审淘汰废版（支持逗号多页同步刷新）
node <SKILL_DIR>/scripts/provider_cli.mjs batch-search \
  --plan YuanMouPPT/pages.json --scenario <场景> --anchor-deck <hash> --style-query "<词>" --tone <light|dark> \
  --pages P07,P12 --exclude CP_bad1,CP_bad2 --limit 3 \
  --out YuanMouPPT/batch_candidates.json --board YuanMouPPT/正文选版看板.html

# 2b. 用户贴回含非空 reselect 的 selections.json 时，自动排除上轮废卡并仅重选未勾页（若用户保留了某几张候选，加 --keep 同屏横比！）
node <SKILL_DIR>/scripts/provider_cli.mjs batch-search \
  --plan YuanMouPPT/pages.json --scenario <场景> --anchor-deck <hash> --style-query "<词>" --tone <light|dark> \
  --reselect-from YuanMouPPT/selections.json [--keep p05:CP_keep1,p05:CP_keep2] --limit 3 \
  --out YuanMouPPT/batch_candidates.json --board YuanMouPPT/正文选版看板.html

# 3. 全页定版（reselect 为空）后锁定选版蓝图并落盘参考图 YuanMouPPT/refs/<pageId>.png
node <SKILL_DIR>/scripts/provider_cli.mjs build-blueprint \
  --candidates YuanMouPPT/batch_candidates.json --selections YuanMouPPT/selections.json \
  --out YuanMouPPT/deck_blueprint.json
```

## 精确 JSON 契约：`YuanMouPPT/deck.json`（`schemaVersion: "2.3"`）
```json
{
  "schemaVersion": "2.3",
  "brandLabel": "CLIENT_BRAND",
  "canvas": { "widthPx": 1280, "heightPx": 720 },
  "safeArea": { "top": 56, "right": 48, "bottom": 40, "left": 48 },
  "colorLock": "srgb",
  "chrome": {
    "footer": {
      "text": "",
      "showPageNumber": true,
      "fontSize": 9.5,
      "color": "auto",
      "skipPageTypes": ["cover", "section", "ending"]
    }
  },
  "palette": {
    "bg": "#FFFFFF", "surface": "#F8FAFC", "textPrimary": "#0F172A",
    "textMuted": "#475569", "accent1": "#C8102E", "accent2": "#D97706",
    "chartPalette": ["#C8102E", "#1E3A8A", "#0F766E", "#D97706", "#64748B"]
  },
  "containerStyle": "borderless_editorial",
  "fonts": { "latin": ["Helvetica Neue", "Arial"], "ea": ["Microsoft YaHei", "PingFang SC"] },
  "appendixNumbering": true,
  "metricsLedger": { "核心口径": "与 pages.json 一致" },
  "forbiddenTerms": ["旧参考案品牌名", "内部草稿"],
  "slidesDir": "./slides",
  "pageOrder": ["p01_cover", "p02_agenda"],
  "sections": [{ "name": "核心策略", "pageIds": ["p02_agenda"] }]
}
```
- 默认 `chrome.footer.text` 留空仅显动态页码；正式 B2B/咨询长报告或客户 VI 明确要求时再填页脚文字。
- **多色相克制与无框默认（ADR-062）**：`palette.chartPalette` 提供 4–6 个色相拉开的和谐辅色（供图表与 PDF 多色系重染色使用，避免全套退化成单一高饱和粉红/大红单色盘）；`containerStyle` 默认 `"borderless_editorial"`（优先留白 + 细分割线，仅当选定套壳本身确为线框卡片风格时才显式配 `"bordered_cards"`，严禁无故给全局塞 `border` 诱导下游乱画边框）。
- 务必把 M1 `borrowedDecks` 中的旧方案品牌词加入 `forbiddenTerms`；若客户提供 `.pptx` 母版，增加 `"masterTemplate": { "path": "./inputs/master.pptx" }`。
- 严禁放宽本地预览图缓存的 2 小时 TTL。

## 交接产物（职责止步于 `deck.json`，不越界执行 `plan-workers`）
- **首轮套壳比选**：`YuanMouPPT/shells/主视觉三套对比.png`（英文 `Visual_Shells_Compare.png`）+ `YuanMouPPT/shells/shells.json`。
- **正文挑版看板（不弹选择题）**：`YuanMouPPT/正文选版看板.html`（英文 `Layout_Selection_Board.html`）+ `YuanMouPPT/batch_candidates.json`。
- **定版后交棒 M3**：落盘 `deck_blueprint.json`、`refs/*.png` 与 `deck.json` 即收工（既有 `.pptx` 重做页读 `mounted/skin_deck.json` 锁色系明暗）。注意：`refs/*.png` 仅为供 M3/M4 对照还原构图与排版的视觉设计蓝图，**绝非直接贴入 PPT 的“烘焙底图”**；默认不传 `--public-trial`（自动识别已挂载通道），仅在默认通道实测拉图失败或无权限时才回退加 `--public-trial` 或 `YUANMOU_PUBLIC_TRIAL=1`（严禁提前盲传造成跨库失配，亦严禁改动插件文件）。
