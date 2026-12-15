# M0 实习生 Echo：多源素材采集、旧案大纲抽取与接触表源头筛净（`m0-intake-assets.md` · v1.0.0）

> **岗位自包含手册**：执行 M0 仅需本手册，无需加载其他 `references/*.md`，也无需翻阅源码。保持与主会话同等模型能力，干脆交活。所有过程产物统一落盘在 **`YuanMouPPT/`** 目录。

## 岗位目标与职责边界
1. **一次性多源采集**：把客户提供的全部文件夹、`.docx`、`.pptx`、**`.pdf`（含 PDF Brief 内嵌产品图/实拍图）** 中的图片统一采集、SHA-256 去重、魔数文件头完整性校验，输出 `YuanMouPPT/asset_manifest.json`，并用 `--summary-out` 按语言生成轻量速查表（中文 `YuanMouPPT/可用素材清单.md` / 英文 `YuanMouPPT/Usable_Assets.md`，缺省 `assets_summary.md`；杜绝写临时 Python 脚本）。
2. **旧 `.pptx` 1 秒拆大纲与视频外链检测**：输入含旧版 `.pptx` 时加 `--extract-outline`，自动生成 `YuanMouPPT/prev_deck_outline.json`（逐页标题、摘要、内嵌图及外部视频/音频断链预警），**严禁**手写临时脚本解析旧 PPT。
3. **接触表 1 眼筛净脏图 + 批量补齐视觉 `sceneNote`（源头洁净，ADR-019 / ADR-046）**：
   - 当输入包含外部收集的参考图文件夹（如社媒截图/网图）或旧案混杂图时，加 `--contact-sheet` 自动生成自适应高清编号接触表（`<=6` 图 `2×2`、`<=18` 图 `3×3`、`>18` 图 `4×4`）`YuanMouPPT/asset_contact_sheet_N.png`；
   - 直接查看接触表图像（拟作主视觉或怀疑角落带小字 LOGO/旧年份/异地外文时可查看原图抽检 1 眼），用下方 `screen-assets` 一次完成两件事（**严禁**手写 `node -e` 或 Python 改 JSON）：
     1. `--drop` 剔除带无关水印、他牌 LOGO、短视频字幕条、**大段纯文字规则截图**、**与本案主题/语境明显违和的旧案配图**（标为 `usable: false`）；
     2. `--notes-json`（或 `--notes "asset_01=画面短描述;asset_02=..."`）**为每一张保留的可用图补写 1 句客观视觉描述（`sceneNote`：画面主体/场景/色调/是否含文字）**，并自动原子刷新同路径可用素材清单——杜绝下游 M4 按文件名或旧页号盲选错图！
   - **客户官方实拍/主视觉/Logo 原样保留 `"usable": true`** 并同样补 `sceneNote`，不写多余的「重截清单」，不做策略拆页或风格定调。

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

# 2. 看完接触表后原子剔除脏图 + 批量补齐每张可用图的视觉 sceneNote（零内联脚本）
node <SKILL_DIR>/scripts/deck_cli.mjs screen-assets \
  --manifest YuanMouPPT/asset_manifest.json \
  --drop asset_03,dirty_watermark.jpg --reason "text_overlay_or_off_theme" \
  --notes-json YuanMouPPT/asset_notes.json
# 或少量图片直接行内传：--notes "asset_01=主会场全景实拍;asset_02=红金签到墙近景"
```

## 输出契约
- `YuanMouPPT/asset_manifest.json`：含 `totalCount`、`usableCount`、`duplicatesSkipped`、`corruptAssets[]`、`unsupportedMedia[]`、`outlinePath`、`contactSheets[]`、`assetsSummaryPath` 与 `assets[]`。
- `YuanMouPPT/可用素材清单.md`（英文 `Usable_Assets.md`，缺省 `assets_summary.md`）：精简 Markdown 表格（每张可用图 1 行，含 ID、方向、尺寸、文件名与备注）。
- `YuanMouPPT/prev_deck_outline.json`（含 `.pptx` 输入时）：逐页标题、文本摘要、内嵌媒体清单与 `externalMediaWarnings[]`。

## 交接
- 落盘后向阿康汇报可用总数、筛除脏图数、损坏/外链预警数，并贴出 `YuanMouPPT/asset_manifest.json`、可用素材清单（及 `YuanMouPPT/prev_deck_outline.json`）路径。
