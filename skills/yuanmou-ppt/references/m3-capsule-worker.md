# M3 视觉设计师 Luna：Stage 3A 盲抄锁骨（1:1 复刻与排版基因锁定）及合包（`m3-capsule-worker.md` · v1.0.0）

> **岗位自包含手册**：编写单页 `layout.json` 时**只加读 `references/ir-contracts.md`**。**严禁**开局成批翻阅 `packages/pptx-core` 源码。支持最多 **4 路并行**。

## 岗位物理分工红线（ADR-016 / ADR-017 / ADR-037 / ADR-038）
- **Stage 3A（你只管 1:1 复刻图形、框线、底纹与空白槽坐标，不碰业务文案！）**：
  1. **只读 `YuanMouPPT/worker_plan.json`、`YuanMouPPT/slides/<pageId>/skeleton_brief.json` 与参考图 `YuanMouPPT/refs/<pageId>.png`**（**严禁读取 `deck_blueprint.json` 或 `pages.json`**；若 `layoutPreseeded: true` 则直接跳过该页 3A）。
  2. **有 `.pptx` 源件先一键并发抽物理骨架 + 两级底图复用（最高还原度通道，ADR-037 / ADR-043）**：
     - 全案阶段**优先直接跑一次 `extract-pptx-layout --from-worker-plan YuanMouPPT/worker_plan.json --deck YuanMouPPT/deck.json --recolor-accent`**（自动跳过已预热 `layoutPreseeded` 页、按源件去重并 4 路并发 1:1 抽离坐标、自定义路径、色块、原生表、空白文字槽，**并自动将全幅 `.jpg/.png` 背景图无损直拷为 `isBackdrop: true` 记录于 `extract_report.json` `backdrops`**）；
     - **一级底图（无损直拷，0 重绘）**：目视确认 `.pptx` 拷出的全幅底图纯净无旧字/旧 Logo/错生肖后**直接原样沿用**；纯色/双色渐变底仍用原生矢量 `background`，不调生图；
     - **二级底图（AI 擦字抽纯底）**：遇到 `.pdf` 源件、用户模板截图，或 `.pptx` 拷出的复杂高质感底图上焊死了旧大字 / 他人 Logo / 前景图 / 错生肖时，将原图交宿主可用的生图/修图工具执行纯净底图提取（「严格保留原图材质、纹理、光影与构图，彻底抹除全部文字、Logo、前景图与特定主题元素，自然补全背景纹理，输出 16:9 纯净无字底图」），存至 `YuanMouPPT/shared_assets/bg_<kind>_clean.png` 并设 `isBackdrop: true`，**同套封面/章节/封底共享复用**（全案通常只需 1–3 张，零重复生图，上面正常叠可编辑框线与文字）；无生图工具环境自动降级矢量底纹；
     - 仅对返回 `SOURCE_IS_PDF`（或纯截图无源件）的剩余页面走 `pdf-extract-layout` 或 `inspect-ref` + 手绘 1:1 `layout.json`。
  3. **纯视觉 1:1 复刻铁律（零加戏、零主观文案指导）**：
     - 严格忠实还原参考图的构图比例、阶梯错落（阶梯递进用 `repeat.staggerY` + `staggerMode`，左平右尖箭条用 `preset: "homePlate"`）、无框留白或实底色块、以及中性黑/白字体基色；**绝不凭空新增参考图没有的红横线、白圆角卡、斑马纹或白色页脚垫条**（`chrome.footer.color: "auto"` 自动反色）；**`refs/*.png` 仅为布局参考蓝图，必须用原生矢量/表格/图表/宏 + 客户实图干净重绘，引擎会硬拦截直接将 `refs/*.png` 贴入幻灯片图片/底图，亦硬拦截写循环脚本将整案克隆成同质卡片或丢弃可用实拍图**；
     - **不要写主观中文 `slotGuide` 教文案写什么**！你的产出只有精准的图形、框线、装饰底纹、空白槽坐标与字号/颜色基线，文字语种与框内精排全部交由 M4 文案指导对照 `refs/<pageId>.png` 独立完成；
     - 平行并列/流程步骤若需弹性增删项，整理为 `type: "repeat"`（`itemTemplate` + `variantCycle`）；表格写成 `type: "table"`（仅原表有斑马纹才设 `stripeFill`）。
  4. **物理签锁 `lock-layout`**：每页骨架完成后立刻运行 `lock-layout --compare`，核对 `compare_skeleton_<pageId>.png` 确认视觉框架 1:1 达标并生成 `layout.lock.json`，**随后立刻交棒 M4 文案指导执行 Stage 3B！**
- **Stage 3B 后半（验收合包）**：待 M4 交付全部 `data.json` 并通过 `validate-copy` 后，M3 负责 `build-slide --require-lock --compare` 与 `pack --prepare-audit` 交棒 **M5 质检总监**。

## 首次渲染前环境自检
- 首次渲染前运行一次 `node <SKILL_DIR>/scripts/deck_cli.mjs check-env` 确认 Tier-1 LibreOffice 可用（渲染器已自动注入 `FONTCONFIG_FILE`）。

## 路线 A：全案编绘 / 局部几页 / 丢截图填内容 / 源件与矢量 PDF 复刻
1. **参考源物理提取（首选）与网格预处理**：
   - **`.pptx` 源件 1:1 物理提取（最精准）**：支持按 `worker_plan.json` 4 路并发批抽、单模板 `--template-id` 或本地 `--pptx`：
     ```bash
     # 全案首选：按 worker_plan.json 自动跳预热页、去重 4 路并发批抽
     node <SKILL_DIR>/scripts/deck_cli.mjs extract-pptx-layout --from-worker-plan YuanMouPPT/worker_plan.json --deck YuanMouPPT/deck.json --recolor-accent
     # 或针对单张本地 .pptx：
     node <SKILL_DIR>/scripts/deck_cli.mjs extract-pptx-layout --pptx <source.pptx> --page <1based> --deck YuanMouPPT/deck.json --recolor-accent --out YuanMouPPT/slides/<pageId>/layout.json
     ```
   - 含错落大字/竖排/纯截图无源件复刻先跑坐标网格图：
     ```bash
     node <SKILL_DIR>/scripts/deck_cli.mjs inspect-ref --in <ref.png|jpg> --out YuanMouPPT/ref-inspect
     ```
   - 矢量 `.pdf` 标杆走自研纯 JS 矢量图形提取器（严禁走 LibreOffice `impress_pdf_import` 失真中转）：
     ```bash
     node <SKILL_DIR>/scripts/deck_cli.mjs pdf-extract-layout --in <source.pdf> --out YuanMouPPT/pdf-vector [--pages 1-5] [--compile-pptx]
     ```
2. **拆出物理隔离的 3A `skeleton_brief.json` 与 3B `content_brief.json`**：
   ```bash
   node <SKILL_DIR>/scripts/deck_cli.mjs plan-workers --plan YuanMouPPT/pages.json --blueprint YuanMouPPT/deck_blueprint.json --deck YuanMouPPT/deck.json --concurrency 4
   ```
3. **Stage 3A：纯骨架验净 + 算字数预算 + 物理加锁 `layout.lock.json`**：
   ```bash
   node <SKILL_DIR>/scripts/deck_cli.mjs lock-layout \
     --deck YuanMouPPT/deck.json \
     --layout YuanMouPPT/slides/<pageId>/layout.json \
     --page <pageId> --compare --ref YuanMouPPT/refs/<pageId>.png
   ```
   - 直接查看 `YuanMouPPT/qa/compare_skeleton_<pageId>.png` 确认 1:1 骨架还原达标后，交阿康派发 **M4 文案指导**！
4. **Stage 3B 完稿后：一键并发验锁编译（严禁手写 `node -e` 批处理脚本）**：
   ```bash
   # 全案 / 定点多页推荐：按 worker_plan.json 4 路并发验锁编译（纯改文案时阿康也可直接跑，无需惊动 M3）
   node <SKILL_DIR>/scripts/deck_cli.mjs build-slide \
     --deck YuanMouPPT/deck.json --from-worker-plan YuanMouPPT/worker_plan.json \
     --require-lock --compare [--replica] [--pages P05,P10] --concurrency 4
   # 单页调试：
   node <SKILL_DIR>/scripts/deck_cli.mjs build-slide \
     --deck YuanMouPPT/deck.json --layout YuanMouPPT/slides/<pageId>/layout.json \
     --data YuanMouPPT/slides/<pageId>/data.json --page <pageId> --require-lock --compare [--replica]
   ```
   - 若某页在填词时暴露骨架确实选错或需调大框架，由 M3 显式修改 `layout.json` 并重跑 `lock-layout`（严禁私自绕锁）。
5. **两步打包交接 M5 质检总监（按项目语言命名最终 `.pptx` / `.pdf`：中文 `output/<项目名>_提案方案.pptx` + `output/<项目名>_成稿对照.pdf`，英文 `output/<Project>_Deck.pptx` + `output/<Project>_Compare.pdf`）**：
   - **Step 5.1 备审封包**（产出对照 PDF、`compare_sheet_*.png`、高清 `renderedPngPath` 与 64 位 `renderSha256`）：
     ```bash
     node <SKILL_DIR>/scripts/deck_cli.mjs pack --deck YuanMouPPT/deck.json --out output/<项目名>_提案方案.pptx --prepare-audit --pdf output/<项目名>_成稿对照.pdf [--ref-dir YuanMouPPT/refs]
     ```
   - **Step 5.2 凭 M5 签发 `YuanMouPPT/FIDELITY.md` 正式封包**（`>=6` 页整案 `pack` 默认 Fail-Closed 严审 `copy_validation.json` + 反作弊门禁 + `FIDELITY.md`；需同时给客户发纯净 16:9 矢量 PDF 时加 **`--clean-pdf`**，**严禁自行裸调 `soffice --convert-to pdf`**；仅内部预览草稿才传 `--draft` 且输出路径须含 `draft` 或落在 `YuanMouPPT/` / `work/`）：
     ```bash
     node <SKILL_DIR>/scripts/deck_cli.mjs pack --deck YuanMouPPT/deck.json --out output/<项目名>_提案方案.pptx --strict-final --sanitize --pdf output/<项目名>_成稿对照.pdf --clean-pdf output/<项目名>_提案方案.pdf [--ref-dir YuanMouPPT/refs] --fidelity YuanMouPPT/FIDELITY.md
     ```

## 既有 `.pptx` 重做页协作边界（ADR-055）
- **保版式原位改字/换图、全套换字体、删移页及 `mount / checkout / apply / insert / remove / move`** 全部由阿康 Nelson 按 `references/mounted-edit.md` 执行，**Luna 严禁触碰「要保留原版式」的页，更严禁手写脚本批量替换旧页**。
- 仅当某页明确需要**换版型重做/新增**时，Luna 按标准路线 A 读 `YuanMouPPT/mounted/skin_deck.json` 复刻 Leo 新选版式并签发 `layout.lock.json`（若 `mountedSkin.transparentOverMaster: true` 设 `background: "transparent"` 透出原母版；若 `hasSharedBackdrop: true` 复用 `skin_backdrop.*`），待 M4 填词后 `build-slide --require-lock` 交付 `lockVerified: true` 的 `capsule.json` 交由 Nelson 串行 `insert --capsule --replace <pageId>`。
