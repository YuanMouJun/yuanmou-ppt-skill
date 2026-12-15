# `yuanmou-ppt` (`@yuanmou/pptx-kit` v1.0.0) 技能开发与维护手册 (`SKILL_DEV.md`)

> **存放位置硬性规定**：`SKILL_DEV.md` 与 `DECISIONS.md` **只允许存放在仓库根目录**，**严禁**复制、同步或打包进 `skills/yuanmou-ppt/`，避免终端 Agent 在使用本技能做 PPT 时误读研发文档浪费上下文 Token。
> **改前先留档铁律**：每次动手修改代码或架构前，**必须先在根目录 `DECISIONS.md` 追加一条 ADR 决策记录**（触发实证、改动理由、明确否决的方案及防回归门禁），再开始改代码。
> **质量左移与精准追责总则（R0 / ADR-015）**：**现阶段必须保留 M5 质检总监**执行独立冷启动盲审把关，但长期北极星目标是让前岗一次做对率持续趋近 100%、让 M5 返工越来越少——**责任精确到具体岗位或引擎，谁没做好就升级谁的机制或门禁，严禁用给 M5 堆检查清单补丁来掩盖上游缺陷**。
> **人类做 PPT 第一性思维总则（H0）**：一切架构、CLI 契约与岗位分工，**必须先顺着正常人类做/改 PPT 的自然常识画完主干，再倒推引擎接口与门禁**——严禁以代码/OOXML API 视角倒逼流程，严禁生造违背常识的多余命令。

---

## 0. 第一性设计原则：人类做 PPT 的基本思维逻辑（H0）

在新增功能、修补流程或评审 ADR 前，**必须先对照以下两套人类常识主干做校验**，再决定代码怎么写：

1. **从 0 做一份新 PPT（4 步常识）**：
   - **先聊清楚再动手**：收齐素材并先筛掉水印/脏图，参考优秀同类方案拍板章节骨架与主视觉风格；大纲或主视觉未过审，绝不抢跑。
   - **看图选版再排版**：在统一视觉体系下定好每页版式，严禁让设计师凭空盲画土味圆角卡。
   - **定架子与填文案分开**：先锁视觉框架与底图，再在干净上下文里按逻辑层级与字数尺写商业文案；后续纯改文案绝不拆架子、也不惊动设计师。
   - **交稿前独立翻一遍**：由未参与制作的冷启动终审从头看成稿渲染图，有问题精准归责到上游岗位/引擎修掉。
2. **改一份已有 PPT（4 步常识）**：
   - **接稿先保真分篮**：先核验目标 `.pptx` 指纹——未在外部手改的原工程可增量复改；凡经 WPS/PowerPoint 手改或外部来稿必先冻结原稿（未改页 100% 字节不动），把反馈拆进「保版式改原页 / 换版型重做页 / 全局机械操作」三篮（带新图先筛脏图）。
   - **改原页字/图（保原版式）**：直接单页原位改，**物理禁止让视觉设计师（M3）碰要保留原版式的页**，从角色分工根源杜绝手痒拆原版式重画。
   - **重新做一页（换版型/大改结构）**：删旧排版 → 继承原稿视觉皮肤（色板/字体/母版透出或共用底图）重选版（多页重做先给客户选版）→ 锁骨填词 → 原位替换插回，严禁绕过选版与锁骨手绘。
   - **全局机械操作归总控阿康直接做（零惊动设计师）**：全套换字体（前置验真本机可渲染实体字体，拦截会出白块的受限/未装字体）、跨页统一改词、删移页、边缘限定校页码及单口串行写入，均由总控直接执行；批量改动或含重做页交稿前必过独立冷启动终审。
3. **改前必答 3 问（防屎山/防补丁自检）**：
   - 正常人在 PowerPoint 里干这件事的逻辑，能不能用 **3 句大白话**讲完？（讲不完即过度设计）
   - **机械活**（改字/换字体/删移页/纯改文案重编）是否误惊动了设计师？**换版型/重做活**是否绕过了选版与锁骨？
   - 按人类顺序走下来，相邻两步产物是否无缝对接、有没有留下绕过门禁的裸手绘后门？

---

## 1. 仓库拓扑与 4A 六岗物理边界（单岗独立演进架构）

设计原则：**锁死岗位之间的磁盘契约，每个角色成为「独立代码模块 + 独立手册 + 独立单测/评测集」三位一体的微能力单元，后续可单独强化任意一岗而不牵动其他 5 岗。**

```text
yuanmou-ppt-skill/
├── SKILL_DEV.md                     # 本文件（仅限仓库根目录，不进 Skill 分发包）
├── DECISIONS.md                     # 开源架构与修复决策留档（仅限仓库根目录）
├── AGENTS.md                        # 仓库维护与发版守则
├── package.json                     # 根工作区配置（v1.0.0）
├── packages/
│   ├── pptx-core/                   # 100% 浏览器同构纯 ESM 编译内核（0 node:* / 0 Buffer / 0 process.*）
│   │   └── src/
│   │       ├── ir/                  # Deck IR 校验（含 data.json 排版键硬锁）、grouping.mjs、字数预算
│   │       ├── compiler/            # resolve.mjs（含全局 chrome.footer / 排版基因全继承 / 语义标记）、macros.mjs、autofix.mjs、OOXML 生成
│   │       ├── surgery/             # engine.mjs / mount.mjs（冻结挂载、客户 VI 母版嫁接、脱敏与孤儿 GC）
│   │       ├── xml/                 # 纯 JS XML AST 解析与序列化（严禁正则改 XML）
│   │       ├── zip/                 # Web 原生 CompressionStream('deflate-raw') ZIP 引擎
│   │       └── font/                # 字体宽度矩阵与中英混排折行
│   └── pptx-cli/                    # Node.js >=22.5 宿主适配器（4A 六岗物理分家 + 共享底座）
│       └── src/
│           ├── cli/                 # 极简懒加载分发器 deck.mjs（<150 行，阿康总控调度）与兼容桥接
│           ├── shared/              # 跨岗位共享底座（scenario-taxonomy / strategy-deck-search / config-loader / ir-cache / blobs / schematic-render / cross-slide-audit / cli-help）
│           ├── m0-intake/           # M0 实习生：collect-assets 多源收图 + 接触表筛脏图 + 旧 .pptx 大纲与外链抽取
│           ├── m1-strategy/         # M1 策略总监：纯文本翻 >=3 套参考方案借壳拼大纲 + 数字账本 + 缺口反哺
│           ├── m2-provider/         # M2 美术指导：全库 CJK Bigram FTS5 + 同场景星级校准 4 因子推荐 + #1 席直通 M1 原页 + 选版看板（唯一静态 node:sqlite）
│           ├── m3-capsule/          # M3 视觉设计师（3A 盲抄锁骨 + 封包）：只看参考图 1:1 复刻锁死模板骨架与排版基因（lock-layout -> layout.lock.json），矢量 PDF 提取与挂载
│           ├── m4-copy/             # M4 文案指导（3B 锁骨填肉）：零坐标零样式干扰，4–6 页干净上下文精修商业文案，按 3A 字数尺写纯文本 data.json + copy_deck.md（0 sqlite）
│           ├── m5-qa/               # M5 质检总监：独立零历史冷启动盲审（直读 HD rendered.png）+ 上游岗位精准归责与验签（0 sqlite）
│           ├── render/              # LibreOffice Tier-1 渲染管线（自动 FONTCONFIG_FILE 注入 + Tier-2 SVG 降级）
│           ├── pdf/                 # 自研 pdftocairo-SVG 矢量图形提取器 + Poppler 文字/图片抽取
│           └── vision/              # 参考图网格刻度与像素/边缘热区比对
├── skills/yuanmou-ppt/              # 100% 自包含终端分发目录（由 sync_skill_packages.mjs 同步）
│   ├── SKILL.md                     # 阿康总控路由表 + 4A 六岗自然汇报规范 + 全局底线
│   ├── references/                  # 6 本单岗自包含手册（m0/m1/m2/m3/m4/m5 + M3 按需 ir-contracts.md）
│   ├── scripts/                     # 薄 CLI 入口 deck_cli.mjs / provider_cli.mjs
│   └── packages/                    # 同步镜像（pptx-core + pptx-cli，严禁手动改此处）
├── scripts/                         # 同步、校验、发版与多平台打包脚本
└── tests/                           # 六模块隔离测试 + 内核测试 + 六岗独立单测（test:m0..test:m5）+ 回归集
```

### 六模块物理边界硬红线
- **`m0-intake`、`m1-strategy`、`m2-provider`、`m3-capsule`、`m4-copy`、`m5-qa` 六个目录之间严禁互相静态或动态 `import`**（`m4-qa/index.mjs` 仅保留作为外部向后兼容薄重导出，不参与岗位互调）。
- 岗位间协作只通过**锁死的磁盘 JSON 契约**传递（`asset_manifest.json` -> `pages.json` -> `deck.json + deck_blueprint.json` -> `layout.json + layout.lock.json` -> `data.json + copy_deck.md` -> `capsule.json + final.pptx` -> `FIDELITY.md`），或由薄调度器 `cli/deck.mjs` 注入纯回调函数。
- 跨岗位共用逻辑一律下沉至 `packages/pptx-core`（纯计算）或 `packages/pptx-cli/src/shared/`（Node I/O 共享件）。
- **全仓仅 `m2-provider/` 允许静态引入 `node:sqlite`**；`shared/strategy-deck-search.mjs`（仅供 M1 显式跑 `search-ref-decks`/`ref-deck-outline` 纯文本查参考方案时懒加载，零视觉字段）、`shared/ir-cache.mjs` 与 `m3-capsule/legacy-v20.mjs` 仅在显式传入 `--db <sqlite>` 时动态加载。

### 母 Agent「阿康」+ 六子 Agent 运行态编排规范
- **母 Agent（阿康 / AE 总控）**：唯一面对客户，负责拆解 Brief、追问缺口、把控「① 纯文本大纲 + 缺口反哺」与「② Top-3 选版看板（默认停顿）」双停顿点、自然汇报进度并附所有中间文件 `file://` 链接；**严禁**代替岗位写脚本、开局空跑 `check-env`、运行时循环 `define_subagent`、或默认降档子 Agent 模型（保持 `inherit`）。
- **按岗派发独立子 Agent（优先路径）**：宿主具备子 Agent 派发能力时，直接以 `self` 按中文岗位名派发 **M0 实习生 / M1 策略总监 / M2 美术指导 / M3 视觉设计师（3A 最多 4 路并行）/ M4 文案指导（3B 按 4–6 页干净批次并行）/ M5 质检总监（强制零历史冷启动）**；每个子 Agent 仅读本岗 1 本 `references/mX-*.md` + 上游契约，记不清参数优先跑 `<cmd> --help` 而不翻源码。
- **单 Agent 宿主优雅降级**：若宿主不支持子 Agent 派发，阿康按同一份磁盘交接契约依次切换角色并仅懒加载当前岗位的 1 本手册（M5 终审时仍走 `pack --prepare-audit` -> 客观检查 `compare_sheet_*.png` + `renderedPngPath` -> 签发 `FIDELITY.md` 或显式 `--blind-audit-host-unsupported`）。

---

## 2. 双层真懒加载架构与 4A 六岗职责铁律

1. **JS 运行时真懒加载**：
   - `packages/pptx-cli/src/cli/deck.mjs` 顶层仅允许 `import ... from "node:fs"`、`import path from "node:path"` 与 `../shared/fidelity-helpers.mjs`，体积严控 `< 150` 行。
   - 按子命令在分发器内动态 `await import(...)` 对应岗位模块：
     - M0 实习生：`collect-assets` -> `../m0-intake/index.mjs`
     - M1 策略总监：`search-ref-decks` / `ref-deck-outline` / `validate-plan` / `audit-gaps` -> `../m1-strategy/index.mjs`
     - M2 美术指导：`provider` -> `../m2-provider/index.mjs`
     - M3 视觉设计师：`plan-workers` / `lock-layout` / `build-slide` / `pack` / `mount` / `checkout` / `apply` / `insert` / `remove` / `move` / `inspect-ref` / `pdf-extract-layout` -> `../m3-capsule/index.mjs`
     - M4 文案指导：`plan-copy-batches` / `validate-copy` -> `../m4-copy/index.mjs`
     - M5 质检总监：`qa-audit` / `pack` 盲审校验回调 -> `../m5-qa/index.mjs`
   - 效果：常规执行 M0、M1（不查库）、M4、M5 与不带 `--db` 的 M3 命令时，进程**零加载 `node:sqlite`**，且互不加载无关岗位代码。
2. **Prompt 手册真懒加载与权责隔离**：
   - `skills/yuanmou-ppt/SKILL.md` 扮演「阿康总控」，只承担意图路由、4A 六岗自然播报与全局底线。
   - **M0 实习生**（`m0-intake-assets.md`）：多源收图、拆旧案大纲与外链检测，并用 4×4 缩略接触表一次筛除带文字水印/字幕条的脏图（标 `usable: false`）。
   - **M1 策略总监**（`m1-strategy-flatplan.md`）：全案硬门禁必须检索并对照 `>= 3` 套不同参考方案（落盘 `ref_decks_summary.md`），定逐页策略骨架、数字口径账本与数据/图片缺口，不越界定画风与版式。
   - **M2 美术指导**（`m2-art-direction.md`）：全权定 VI 与全库 127K 通用 4 因子推荐选版（同场景星级校准、`--tone` 仅强约束正文页、#1 席 1–5★ 无条件直通 M1 原页、404 自动顺延递补）。
   - **M3 视觉设计师**（`m3-capsule-worker.md` + 按需 `ir-contracts.md < 7.5 KB`）：**3A 盲抄锁骨**（屏蔽 M1 业务长文案，1:1 复刻模板几何/容器/完整排版基因 + `repeat` 平行模块，跑 `lock-layout` 签发 `layout.lock.json` 并回存 `ir-cache`），以及 3B 完稿后负责 `build-slide` 验锁编译与 `pack`。
   - **M4 文案指导**（`m4-copy-director.md`）：**3B 锁骨填肉**，每次聚焦 4–6 页干净纯文本批次（零坐标/零样式字段），把“报数字”精修为“判断标准 + 优先建议 + 页间递进钩子”，按 3A 字数尺填 `data.json`（用 `**em**`/`==hl==`/`*it*` 纯语义标记继承模板排版基因，用 `repeat`/`table.rows` 弹性增删平行模块），并产出人类可读 `work/copy_deck.md`。
   - **M5 质检总监**（`m5-qa-director.md`）：**现阶段保留独立零历史冷启动盲审**，直读 `compare_sheet_*.png` + 高清 `renderedPngPath`（免重渲染提速），每条问题必须标注上游责任岗以持续反哺质量左移。

---

## 3. 不可违背的工程红线

1. **纯 Node.js `>= 22.5` 原生 ESM**：0 第三方 npm 依赖（无 `node_modules`），100% 彻底零 Python（全仓零 `.py` / `.pyc`）。
2. **`@yuanmou/pptx-core` 100% 浏览器同构**：严禁出现 `node:*` 导入、`Buffer`、`process.*`、`__dirname` 等宿主 API，仅使用 `Uint8Array`、`DataView`、`TextEncoder/Decoder`、`CompressionStream('deflate-raw')` 等 Web 标准 API。
3. **契约向下兼容**：保留 `deck_contract.json` + `deck_manifest.json` 双文件读取、既有 `pages.json` 兼容字段、`src/providers/sqlite-v2.mjs` 与 `custom-providers.local.mjs` 双路径探测。
4. **私有配置、IR 缓存与发标安全**：严禁提交任何本地用户绝对路径、私有凭据、`.local.mjs` 或夹带私有 ID 的模板；`ir-cache` 回存必须拦截未参数化业务正文防缓存污染；严禁在 `skills/yuanmou-ppt/` 内夹带 `SKILL_DEV.md`。

---

## 4. 新增功能标准工作流与六岗测试矩阵

1. **新增 CLI 子命令**：先判定归属岗位（M0 / M1 / M2 / M3 / M4 / M5）-> 写入对应 `packages/pptx-cli/src/mX-*/` -> 在 `cli/deck.mjs` 中动态 `await import(...)` 挂载 -> 更新对应单岗手册 `references/mX-*.md`（严禁塞回 `SKILL.md`）。
2. **新增商业矢量宏或 IR 属性**：在 `packages/pptx-core/src/compiler/macros.mjs` 实现纯同构展开 -> `ir/validator.mjs` 放行 -> 更新 `references/ir-contracts.md`（`< 7.5 KB`）-> 补 `compiler` 与 `m3-capsule` 单测。
3. **运行架构与六岗独立测试**：
   ```bash
   npm run gate:dev    # 一键执行全部 G01–G11 + G13 可执行开发门禁（零依赖/零Python/镜像零漂移/六岗隔离/同构/懒加载预算/零sqlite子进程/隐私/反退化/防屎山门禁，约 1 秒）
   npm run gate:push   # G01–G13（额外校验远端仓与当前 GitHub CLI 账号必须为 YuanMouJun）
   npm run gate:full   # G01–G11 + G13 + 全量测试套件
   npm run test:arch   # 六模块零交叉导入 + deck.mjs <150 行 + SKILL_DEV 禁入 + 同构校验 + 进程零 sqlite 实测
   npm run test:core   # @yuanmou/pptx-core 纯同构内核
   npm run test:m0     # M0 实习生（多源提图 / 旧案大纲 / 接触表筛脏图）
   npm run test:m1     # M1 策略总监（>=3套方案门禁、逻辑契约、缺口与跨页单位审计）
   npm run test:m2     # M2 美术指导（全库 CJK Bigram FTS5 + 同场景校准 4 因子推荐 + Slot-1 直通 + 看板）
   npm run test:m3     # M3 视觉设计师（3A 盲抄锁骨 lock-layout、胶囊、--replica、矢量 PDF、宏、嫁接与挂载）
   npm run test:m4     # M4 文案指导（3B 干净批次、纯文本 data.json 与排版基因继承、copy_deck.md）
   npm run test:m5     # M5 质检总监（独立盲审触发、HD renderedPngPath、FIDELITY.md 指纹核验与上游归责）
   npm test            # 全量测试套件
   ```

> **四重强制卡口（规范即代码，不再靠人肉记忆）**：`npm run install:hooks` 一键安装本地 **`pre-commit`（自动跑 G01–G11）** 与 **`pre-push`（自动跑 G01–G12 + 双包校验）**，同时 `scripts/release.mjs` 与 `.github/workflows/ci-and-release.yml` 均强制挂载 `scripts/dev_gate.mjs`，任一红线违规直接 `exit 1` 拦截提交/推送/发版。

---

## 5. 同步、校验与打包发布清单

每次修改 `packages/`、`skills/yuanmou-ppt/` 或版本号后，按顺序执行以下 5 步（全部 exit 0 方可交付）：

```bash
node scripts/sync_skill_packages.mjs         # 将 packages/pptx-core 与 pptx-cli 镜像同步至 skills/yuanmou-ppt/packages/
node scripts/sync_skill_manifest.mjs         # 重算 skills/yuanmou-ppt/skill-manifest.json 的全量 SHA-256
node scripts/release.mjs --verify-only       # 校验版本号一致性、零 Python、同构红线与全量测试
node scripts/pack_workbuddy_marketplace.mjs  # 生成并冒烟校验 dist/yuanmou-ppt-workbuddy-marketplace.zip
node scripts/pack_gemini_skill.mjs           # 生成 dist/yuanmou-ppt.skill
```

---

## 6. `SKILL_DEV.md` 隔离铁律

- `SKILL_DEV.md` 仅服务于人类开发者与维护仓库的 Coding Agent，属于**研发态文档**。
- `scripts/sync_skill_packages.mjs`、`scripts/pack_zip.mjs`、`scripts/pack_workbuddy_marketplace.mjs`、`scripts/pack_gemini_skill.mjs` 均以 `skills/yuanmou-ppt/` 为输入根，天然排除仓库根目录的 `SKILL_DEV.md`。
- `tests/module-isolation.test.mjs` 持续断言：`SKILL_DEV.md` 必须存在于仓库根目录，且绝对不能出现在 `skills/yuanmou-ppt/` 及其任意子目录中。
