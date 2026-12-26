# M0 实习生 Echo：多源素材采集、旧案大纲抽取与接触表源头筛净（`m0-intake-assets.md` · v1.0.0）

> **岗位自包含手册**：执行 M0 仅需本手册，无需加载其他 `references/*.md`，也无需翻阅源码。保持与主会话同等模型能力，干脆交活。所有过程产物统一落盘在 **`YuanMouPPT/`** 目录。**单出口交付纪律**：本岗仅属后台内勤，只落盘契约文件并向阿康汇报路径，严禁直接面向客户发言或呈递任何文件。

## 岗位目标与职责边界
1. **一次性多源采集**：把客户提供的全部文件夹、`.docx`、`.pptx`、**`.pdf`（含 PDF Brief 内嵌产品图/实拍图）** 中的图片统一采集、SHA-256 去重、魔数文件头完整性校验，输出 `YuanMouPPT/asset_manifest.json`，并用 `--summary-out` 按语言生成轻量速查表（中文 `YuanMouPPT/可用素材清单.md` / 英文 `YuanMouPPT/Usable_Assets.md`，缺省 `assets_summary.md`；杜绝写临时 Python 脚本）。
2. **旧 `.pptx` 1 秒拆大纲与视频外链检测**：输入含旧版 `.pptx` 时加 `--extract-outline`，自动生成 `YuanMouPPT/prev_deck_outline.json`（逐页标题、摘要、内嵌图及外部视频/音频断链预警），**严禁**手写临时脚本解析旧 PPT。
3. **接触表三层分级筛图 + 批量补齐视觉 `sceneNote`（ADR-019 / ADR-046 / ADR-057）**：
   - 当输入包含外部参考图文件夹（如社媒案例/网图）或旧案混杂图时，加 `--contact-sheet` 自动生成自适应高清编号接触表（`<=6` 图 `2×2`、`<=18` 图 `3×3`、`>18` 图 `4×4`）`YuanMouPPT/asset_contact_sheet_N.png`；
   - 直接查看接触表图像（拟作主视觉或怀疑角落带小字时抽检原图），按**人类提案三层直觉**调用 `screen-assets` 一次完成分级与标注（**严禁**手写 `node -e` 或 Python 改 JSON）：
     1. **`brand_clean`（`--keep` / 默认 `usable: true`）**：客户官方主视觉、Logo、场馆/产品洁净实拍，全案任意页（含封面/章节/封底）可用；严审零水印、零他牌 Logo、零旧年份与零营销花字（注：PDF 中高频跨页重复的满幅页底纹会被 CLI 自动标为 `assetRole: "page_backdrop"`，仍保留 `usable: true` 供封面/背景选用，正文配图推荐自动降权）；
     2. **`reference_demo`（`--demo <ids>` 或 `--notes-json` 写 `"assetRole": "reference_demo"`，`usable: true`）**：用户主动收集的参考案例 / 玩法示意 / 舞美氛围 Demo 图（**须具备清晰现场实拍或结构站位图示**），**仅限正文案例/玩法示意槽（封面/章节/封底硬拦截）**；允许自带社媒花字、边角标签、过往活动年份或他牌现场背景，**严禁按品牌官图标准一刀切误杀**；
     3. **`drop`（`--drop <ids>`，`usable: false`）**：纯密字无画面长文字卡（只供策划读字提炼玩法，严禁贴进照片槽）、严重低清糊图（`low_res_warn`）、纯二维码导流广告、损坏图或与本案语境严重违和的错题图；
     4. **`--notes-json`（或 `--notes`）**：为每张保留的 `brand_clean` / `reference_demo` 补写 1 句客观视觉描述（`sceneNote`：画面主体/场景/色调/是否含文字）并自动原子刷新同路径可用素材清单。
4. **中途新增素材强制增量入库（`--merge`，ADR-062）**：项目进行中若新增任何网图、客户补图或外部截图（如 `web_assets/`），**严禁绕过清单直接塞给 M4 绑定**（`validate-copy` 硬拦截 `UNMANIFESTED_ASSET_FORBIDDEN`）！必须用 `collect-assets --dir <新图目录> --merge YuanMouPPT/asset_manifest.json --contact-sheet` 增量合并（无损保留已有 ID 与标注），看新接触表并补齐 `screen-assets` 的 `sceneNote` 与 `assetRole` 后再交下游。

## 核心命令
```bash
# 查看准确参数（零副作用）
node <SKILL_DIR>/scripts/deck_cli.mjs collect-assets --help

# 1. 一次性合并采集多目录 + Word + PPTX + PDF Brief，并按项目语言输出可用素材清单（中文：可用素材清单.md / 英文：Usable_Assets.md）
node <SKILL_DIR>/scripts/deck_cli.mjs collect-assets \
  [--dir <img_dir_1>] [--docx <brief.docx>] [--pptx <old_deck.pptx>] [--pdf <brief.pdf>] \
  --extract-outline --contact-sheet \
  --out YuanMouPPT/asset_manifest.json \
  --summary-out YuanMouPPT/可用素材清单.md

# 2. 看完接触表后原子分级（--drop 剔除不可贴图 / --demo 标参考Demo / --keep 标洁净官图）+ 批量补齐 sceneNote
node <SKILL_DIR>/scripts/deck_cli.mjs screen-assets \
  --manifest YuanMouPPT/asset_manifest.json \
  --drop asset_03,pure_text_card.jpg --reason "pure_text_or_low_res" \
  --demo asset_07,asset_08 \
  --notes-json YuanMouPPT/asset_notes.json
# asset_notes.json 支持：{ "asset_01": { "sceneNote": "主会场全景实拍", "assetRole": "brand_clean" }, "asset_07": { "sceneNote": "互动玩法实拍示意", "assetRole": "reference_demo" } }
# 少量图片也可行内传：--notes "asset_01=主会场全景实拍;asset_02=红金签到墙近景"
# 2b. 中途新增补图/网图目录时，无损增量合并入库（保留既有 ID 与标注，自动为新增图生成接触表）
node <SKILL_DIR>/scripts/deck_cli.mjs collect-assets \
  --dir <new_web_assets_dir> --merge YuanMouPPT/asset_manifest.json --contact-sheet
```

## 输出契约
- `YuanMouPPT/asset_manifest.json`：含 `totalCount`、`usableCount`、`duplicatesSkipped`、`corruptAssets[]`、`unsupportedMedia[]`、`outlinePath`、`contactSheets[]`、`assetsSummaryPath` 与 `assets[]`。
- `YuanMouPPT/可用素材清单.md`（英文 `Usable_Assets.md`，缺省 `assets_summary.md`）：精简 Markdown 表格（每张可用图 1 行，含 ID、方向、尺寸、文件名与备注）。
- `YuanMouPPT/prev_deck_outline.json`（含 `.pptx` 输入时）：逐页标题、文本摘要、内嵌媒体清单与 `externalMediaWarnings[]`。

## 交接
- 落盘后向阿康汇报可用总数、筛除脏图数、损坏/外链预警数，并贴出 `YuanMouPPT/asset_manifest.json`、可用素材清单（及 `YuanMouPPT/prev_deck_outline.json`）路径。
