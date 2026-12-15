# 既有 `.pptx` 改稿手册（阿康 Nelson 按需懒加载 · `mounted-edit.md` · v1.0.7）

> **核心分工红线（人类改 PPT 思维总则 H0）**：
> - **保版式原位改（文字/图/表）、全局换字体、跨页改口径、删移页、单口串行写盘** -> 全部由 **Nelson** 直接执行（文字大改可先让 **Nora** 出定稿），**物理禁止叫 M3 视觉设计师 Luna 碰「要保留原版式」的页**！
> - **重做/换版型/新增页** -> 走与做新 PPT 完全一致的设计链（**Leo 选版 → Luna 3A 锁骨 → Nora 3B 填词 → `build-slide --require-lock` 产胶囊 → Nelson 原位插替**），**严禁写脚本盲画圆角卡或用裸 `insert --slide` 绕锁**！

---

## 五步自然改稿流程

### 1. 接稿验真与分篮（绝不冲掉用户手改）
- 先比对目标 `.pptx` SHA-256 与同目录上次交付回执（`*.pptx.receipt.json`）：
  - **完全一致（未在 WPS/PowerPoint 外改）**：直接复改原 `YuanMouPPT/` 工程（纯改文案/换字体由 Nelson 改后直编封包，免惊动 Luna）；
  - **不一致或外部来稿**：必须冻结挂载，**严禁回写过时 `YuanMouPPT/` 冲掉用户手改**：
    ```bash
    node <SKILL_DIR>/scripts/deck_cli.mjs mount --in <target.pptx> --work YuanMouPPT/mounted
    ```
    自动输出 `sourceSha256`、`YuanMouPPT/mounted/skin_deck.json`（含原稿色板、主字体、`transparentOverMaster` 或导出的共享底图 `skin_backdrop.*` 与页脚）及稳定 `pageId`（`p01`, `p02`...）。
- 若客户附带新参考图文件夹，先派 **Echo** 跑 `collect-assets --contact-sheet` 筛掉水印/脏图。
- 将客户反馈拆入三篮：**① 保版式原位改页 / ② 换版型重做或新增页 / ③ 全局换字体、跨页替换词与删移页**。

### 2. 若需全局换字体：先验真再写入 `skin_deck.json`
- `apply` 的 `fontSwap` 会自动调用跨平台字体验真（拦截未安装字体及 macOS `MobileAsset .ttc` 白块险情，如 `Yuanti SC`）。确认可用新字体后，先更新 `YuanMouPPT/mounted/skin_deck.json` 的 `fonts`，让重做页直接带新字体编译。

### 3. 备料并行（严禁多方并发写 `mounted.pptx`！）
- **篮 ①（保版式页）**：Nelson 逐页 `checkout`（现已含 `tableAnchors.cells` 与 `imageAnchors.rect`）并备好单页 `patch.json`：
  ```bash
  node <SKILL_DIR>/scripts/deck_cli.mjs checkout --work YuanMouPPT/mounted --page p08 --out YuanMouPPT/mounted/p08.json
  ```
- **篮 ②（重做/新增页）**：
  - **M2 Leo** 读 `YuanMouPPT/mounted/skin_deck.json` 锁原稿色系与明暗选版（**重做 `>= 3` 页先呈选版看板给客户确认**）；
  - **M3 Luna** 3A 锁骨（若 `mountedSkin.transparentOverMaster: true`，单页设 `background: "transparent"` 透出原母版；若 `hasSharedBackdrop: true`，复用 `skin_backdrop.*`）；
  - **M4 Nora** 3B 填词 → `build-slide --deck YuanMouPPT/mounted/skin_deck.json --require-lock` 产出 `lockVerified: true && health.ok: true` 的 `capsule.json`。

### 4. Nelson 单口串行写入（锁死稳定 `pageId`，禁传数字页码！）
严格按以下 **4 步安全顺序**串行提交（引擎内置 `.mount.lock` 防并发损坏）：
1. **保版式单页原位改**：
   ```bash
   node <SKILL_DIR>/scripts/deck_cli.mjs apply --work YuanMouPPT/mounted --page p08 --patch YuanMouPPT/mounted/p08_patch.json --compare
   ```
2. **重做页原位替换 / 新增页插入**（`--capsule` 硬验锁骨，自动继承被替页 `slideLayout`、章节与稳定 `pageId`）：
   ```bash
   node <SKILL_DIR>/scripts/deck_cli.mjs insert --work YuanMouPPT/mounted --capsule YuanMouPPT/slides/p05/capsule.json --replace p05
   # 新增页用 --after <pageId> 或 --at <1based>
   ```
3. **全局统一收口**（自动跳过刚重做页面，不误刷重做页；`renumberStatic` 仅改上下边缘窄带页码，绝不碰年份/KPI）：
   ```bash
   node <SKILL_DIR>/scripts/deck_cli.mjs apply --work YuanMouPPT/mounted --page all --patch YuanMouPPT/mounted/deck_patch.json
   ```
4. **删页 / 移页放最后**（防前面 `pageId` 与序位混淆）：
   ```bash
   node <SKILL_DIR>/scripts/deck_cli.mjs remove --work YuanMouPPT/mounted --page p19
   node <SKILL_DIR>/scripts/deck_cli.mjs move --work YuanMouPPT/mounted --page p12 --to 8
   ```

### 5. 冷启动 M5 盲审与正式交付
改动 `>= 3` 页或含任意重做页，必走独立冷启动盲审（整包 1 次 Tier-1 自动注字渲染 + 4 页/张总览拼板）：
```bash
node <SKILL_DIR>/scripts/deck_cli.mjs pack --mounted YuanMouPPT/mounted --out output/<项目名>_v2.pptx --prepare-audit --pdf output/<项目名>_v2_对照.pdf
# 全新冷启动 M5 Max 审验 qa_overview_sheet_*.png（查新旧页割裂、字体白块、页码连贯、脏图）并签发 FIDELITY.md
node <SKILL_DIR>/scripts/deck_cli.mjs pack --mounted YuanMouPPT/mounted --out output/<项目名>_v2.pptx --strict-final --sanitize --fidelity YuanMouPPT/FIDELITY.md [--strip-notes]
```

---

## 最小 `patch.json` 样板

```json
// 单页原位补丁（--page p08）
{
  "textPatches": [{ "targetId": "4", "paragraphs": [{ "runs": [{ "text": "新标题", "fontFamily": "Yuppy SC", "bold": true }] }] }],
  "tablePatches": [{ "targetId": "7", "row": 1, "col": 2, "paragraphs": ["更新后的单元格内容"] }],
  "imagePatches": [{ "targetId": "12", "src": "./clean_photo.jpg", "fit": "cover" }]
}
```
```json
// 全案机械收口补丁（--page all）
{
  "fontSwap": { "ea": "Yuppy SC", "latin": "Yuppy SC" },
  "textReplacements": [{ "find": "旧表述", "replace": "新表述" }],
  "excludePageIds": ["p05", "p12"],
  "renumberStatic": true
}
```
