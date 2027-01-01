# M3 视觉设计师 Luna：Stage 3A 盲抄锁骨与验收合包（`m3-capsule-worker.md` · v1.0.0）

> **岗位自包含手册**：写单页 `layout.json` 时**只加读 `references/ir-contracts.md`**，勿成批翻阅源码。支持最多 **4 路并行**，**每个 3A 子 Agent 单批严控 `3–5` 页独立版式高清精修（严禁单个子 Agent 吞几十页或写 `work/generate_*.mjs` 批处理循环脚本糊弄！）**。**单出口交付纪律**：本岗仅属后台内勤，只落盘契约文件与产物并向阿康汇报路径，严禁直接面向客户发言或呈递任何文件。

## 岗位分工、L2/L3 按需分级与 `CP_*.png` 1:1 复刻铁律（严禁一刀切每页切图/叠 X 光浪费 Token · ADR-080 / ADR-081）
- **Stage 3A（单图形承载底色与文字 + 常规页单步并排审图 + 仅 L3 复杂页/返工页按需 `2×` 采色与 `50% X光叠影` 精校）**：
  1. 只读 `YuanMouPPT/worker_plan.json`、`YuanMouPPT/slides/<pageId>/skeleton_brief.json` 与**高清阅读 `YuanMouPPT/refs/<pageId>.png`（`CP_*.png` 单页原图）**（禁读 `deck_blueprint.json` 或 `pages.json`；`layoutPreseeded: true` 页跳过 3A）。
  2. **【铁律 1】单图形承载底色与富文本（严禁框中套框或悬浮文本框）**：
     - 凡圆球、圆角卡片、色带、胶囊标签、步骤箭头等带底色/渐变/描边的节点，**必须在同一个 `shape` 节点上同时定义几何 `rect`、`fill`、`stroke`、`slot`、`slotMeta.origText` 与 `paragraphs`**（标题与正文不同字号/颜色用同一 `shape` 内的多 `paragraphs` / `runs`）；**严禁“先画底色矩形，再在上面叠一个悬浮透明 `textbox`”双层硬叠**！表格文字直接进原生 `table`。
  3. **【铁律 2】中性黑白灰原色保留，变主题色只变黑白灰以外的有彩色（严禁满屏同色 · `NEUTRAL_GRAY_DYED_TO_THEME` · ADR-082）**：
     - 换品牌主题色时，**原页中的纯黑/深炭黑文字、冷灰/中灰几何块（如灰圆球、灰金字塔、灰标签）、浅灰卡片底与分隔线、纯白画布必须 100% 保持原黑白灰中性色层次**，**只把原页原本的高饱和有彩色（红/橙/绿/紫/青/旧主题蓝）替换成品牌主题色**，严禁把灰球、灰塔、浅灰底板和黑字全染成浅蓝/深蓝造成满屏同色！若 `deck.json` 显式开启 `"canvasTonePolicy": "uniform_white"`，暗底原页画布统一翻为 `#FFFFFF`、深底白字反转为中性深炭黑 `#111827/#1E293B`，同时完整保留原页拼贴图槽与几何层次。
  4. **【铁律 3】1:1 前景图槽守恒与高频微矢量 `svgPath` 精描（`IMAGE_SLOTS_CASTRATED` · 禁 `◀ ▶` 字符糊弄）**：
     - 凡原页含社媒搜索截图、爆文笔记封面卡、达人头像、产品抠图或章节照片墙，**必须 1:1 保留前景 `image` 槽**（`placeholder: true` + `slotMeta.mediaHint` 写清具体画面，**严禁因怕空框删图改画纯色块、严禁用 `isBackdrop` 冒充前景图槽或把多图槽全标 `optional: true` 逃避检查**！）；
     - 原页左上角标志性 `↗` 页眉角标、双向虚线圆弧、分叉贝塞尔流向线、漏斗多边形与向心箭头必须用 `svgPath` / `connector` 原生重绘，**严禁用 `◀ ▶` 字符三角或穿模直线替代**。
  5. **【铁律 4】原生 `.pptx` 直抽 vs `CP_*.png` 按 L2/L3 复杂度分级 1:1 复刻（省 Token 且高保真）**：
     - 先跑 `plan-workers` 与 `extract-pptx-layout --from-worker-plan`：原生 `.pptx` 自动直抽；无 `.pptx` 源件页（`SOURCE_IS_PDF`）以 **`YuanMouPPT/refs/<pageId>.png` 为唯一真值**，严禁一刀切对每页跑局部切图：
       - **L2 常规页（默认，占大多数：多栏卡片、原生 `table`、原生 `chart`、常规时间轴/矩阵/圆球）**：直接看高清 `refs/<pageId>.png` 单步写 `layout.json`（记下 `slotMeta.origText` / `origRows`），跑 **`lock-layout`** 核对**全页左右并排图 `compare_skeleton_<pageId>.png`** 吻合即一次过锁（不切 `2×` 局部图、不出三联 X 光叠影图）；
       - **仅 L3 高难异形页（半透明玻璃叠层、锥体/分层椭圆、圆角倒梯形、复杂穿插流程图）或全页并排审图发现偏差需返工校准时**：才按需调 `inspect-ref --crops "zone:x,y,w,h"`（切 `2×` 局部放大图 + 测 `topHex/midHex/bottomHex` 渐变透底与 `darkestInkHex` 文字墨色）及 **`lock-layout --xray`**（或门禁打回返工时自动生成）查看**三联 `50% X光半透明叠影图` `overlay_3panel_<pageId>.png`** 精校对齐（1 轮收敛）；
       - **局部示意图与氛围底板（按需）**：原页有无字通用平台示意图/图标（`demo_or_icon`）加 `inspect-ref --crops "name:x,y,w,h" --save-crops` 直裁进 `extracted_media/crop_<name>.png`；满版丝绸光晕/肌理底图加 `--clean-backdrop --erase "x,y,w,h;..." [--target-hex <VI色>]` 擦字导出 `extracted_media/clean_backdrop.png`（`isBackdrop: true`）；`zero_photo` 禁挖图片占位框；`brand_product_photo` 撤掉他牌产品旧图设为可替换 `image` 槽（`placeholder: true`），四角旧小 Logo 一律剥除。
- **Stage 3B 后半（`3–4` 页填词对照闭环与合包）**：待 M4 通过 `validate-copy`（已前置跑通同款 `H01/H02`）后执行 `build-slide --from-worker-plan ... --require-lock --compare --replica`，**每批 `3–4` 页必须逐张肉眼核验填词后的 `qa/compare_<pageId>.png`（左原页 | 右成稿）确认零职责跑偏、零满屏同色与零图槽丢失**，随后跑 `pack --prepare-audit`（自动导出 `qa/missing_assets_plan.json` 三路补图工单）交棒 **M5 质检总监**。

## 首次渲染前环境自检
- 运行一次 `node <SKILL_DIR>/scripts/deck_cli.mjs check-env` 确认 Tier-1 LibreOffice 可用。

## 路线 A：全案编绘 / 局部几页 / 截图与源件复刻
1. **拆出物理隔离的 3A/3B 任务包（必须先于批抽执行）**：
   ```bash
   node <SKILL_DIR>/scripts/deck_cli.mjs plan-workers --plan YuanMouPPT/pages.json --blueprint YuanMouPPT/deck_blueprint.json --deck YuanMouPPT/deck.json --concurrency 4
   ```
2. **并发提取源件（`.pptx` / 矢量 `.pdf` / 位图 `.pdf` 自动识别）与按需预处理**：
   ```bash
   # 全案首选：自动跳过预热页，按源件去重 4 路并发提取（按需加 --lift-repeats）
   node <SKILL_DIR>/scripts/deck_cli.mjs extract-pptx-layout --from-worker-plan YuanMouPPT/worker_plan.json --deck YuanMouPPT/deck.json --recolor-accent [--lift-repeats]
   # 单页本地 .pptx / .pdf / 截图，或升级静态平行组为弹性 repeat：
   node <SKILL_DIR>/scripts/deck_cli.mjs extract-pptx-layout --pptx <source.pptx|pdf|png> --page <1based> --deck YuanMouPPT/deck.json --recolor-accent --out YuanMouPPT/slides/<pageId>/layout.json
   node <SKILL_DIR>/scripts/deck_cli.mjs extract-pptx-layout --lift-layout YuanMouPPT/slides/<pageId>/layout.json [--group-index 0]
   ```
   - 仅 L3 复杂异形页/返工校准页，或需裁无字示意图/擦字氛围底板时按需执行：
     ```bash
     node <SKILL_DIR>/scripts/deck_cli.mjs inspect-ref --in YuanMouPPT/refs/<pageId>.png --out YuanMouPPT/slides/<pageId>/extracted_media [--crops "funnel:680,150,520,480" --save-crops] [--clean-backdrop --erase "72,220,680,180" --target-hex "#1D4E9E"]
     ```
   - 客户单独提供的本地矢量 `.pdf` 标杆（不经模板库）：
     ```bash
     node <SKILL_DIR>/scripts/deck_cli.mjs pdf-extract-layout --in <source.pdf> --out YuanMouPPT/pdf-vector [--pages 1-5] [--compile-pptx]
     ```
3. **Stage 3A：骨架验净 + 字数预算 + 加锁 `layout.lock.json`**：
   ```bash
   # 常规 L2 页默认只出全页左右并排图一次过；仅 L3 复杂页或返工精校时加 --xray 出三联 50% X光叠影图
   node <SKILL_DIR>/scripts/deck_cli.mjs lock-layout \
     --deck YuanMouPPT/deck.json \
     --layout YuanMouPPT/slides/<pageId>/layout.json \
     --page <pageId> --compare [--xray] --ref YuanMouPPT/refs/<pageId>.png
   ```
4. **Stage 3B 完稿后：并发验锁编译（禁手写 `node -e` 批处理）**：
   ```bash
   node <SKILL_DIR>/scripts/deck_cli.mjs build-slide \
     --deck YuanMouPPT/deck.json --from-worker-plan YuanMouPPT/worker_plan.json \
     --require-lock --compare [--replica] [--pages P05,P10] --concurrency 4
   ```
5. **两步封包交接 M5（中文 `output/<项目名>_提案方案.pptx` + `output/<项目名>_成稿对照.pdf`，英文 `output/<Project>_Deck.pptx` + `output/<Project>_Compare.pdf`；`--pdf` 与 `--clean-pdf` 禁同路径，禁裸调 `soffice --convert-to pdf`）**：
   ```bash
   # Step 5.1 备审封包
   node <SKILL_DIR>/scripts/deck_cli.mjs pack --deck YuanMouPPT/deck.json --out output/<项目名>_提案方案.pptx --prepare-audit --pdf output/<项目名>_成稿对照.pdf [--ref-dir YuanMouPPT/refs]
   # Step 5.2 凭 M5 签发 FIDELITY.md 正式封包（草稿须传 --draft 且落在 YuanMouPPT/ 或 work/ 或含 draft 文件名）
   node <SKILL_DIR>/scripts/deck_cli.mjs pack --deck YuanMouPPT/deck.json --out output/<项目名>_提案方案.pptx --strict-final --sanitize --pdf output/<项目名>_成稿对照.pdf --clean-pdf output/<项目名>_提案方案.pdf [--ref-dir YuanMouPPT/refs] --fidelity YuanMouPPT/FIDELITY.md
   ```

## 既有 `.pptx` 重做页协作边界（ADR-055）
- 保版式原位改字/换图、全局换字体、删移页及 `mount / checkout / apply / insert / remove / move` 由阿康按 `references/mounted-edit.md` 执行；Luna 仅处理需**换版型重做/新增**页（读 `YuanMouPPT/mounted/skin_deck.json`，透明母版设 `background: "transparent"` 或复用 `skin_backdrop.*`），交付 `lockVerified: true` 的 `capsule.json` 由 Nelson 串行 `insert --capsule --replace <pageId>`。
