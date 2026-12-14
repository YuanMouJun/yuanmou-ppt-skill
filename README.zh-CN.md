<div align="center">

<sub>🌐 <a href="./README.md">English</a> · <b>简体中文</b> · <a href="./SECURITY.md">安全与零遥测说明</a></sub>

# Yuanmou PPT · 渊眸

[![License](https://img.shields.io/badge/License-Apache--2.0-161514?style=flat-square)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/npm%20dependencies-0-C85A32?style=flat-square)](#装上就能用)
[![Skills](https://img.shields.io/badge/skills.sh-Compatible-161514?style=flat-square)](#装上就能用)
[![Security: A — Skills Directory](https://www.skillsdirectory.com/api/skills/yuanmoujun-yuanmou-ppt/badge)](https://www.skillsdirectory.com/skills/yuanmoujun-yuanmou-ppt)

**给一句需求、参考图或旧 PPT，直接交付可双击改字改数的原生 `.pptx` —— 专为营销提案、品牌策略、活动策划与商业汇报打造。**

- **全原生可编辑，不是死图也不是网页截图**：文字、图形、图片槽位、表格与内嵌真 Excel 图表全部原生生成，打开 PowerPoint / WPS / Keynote 双击即改；
- **像 4A 策划部一样分工出稿**：从素材整理、策略大纲、统一视觉选版，到版式还原、文案精排与独立审稿一步步推进；大纲和选版两处让你先拍板，不盲跑、不跑偏；
- **开箱自带 13,400+ 精选商业版式库**：免登录配置，先定统一的封面/章节/封底风格，再配同系正文版式，断网或本地使用也完全支持；
- **旧 PPT 改版与截图/PDF 复刻同样顺手**：局部改页不影响其余页面，支持直接套用客户品牌母版，参考截图和 PDF 都能 1:1 转为可编辑 PPT；
- **极简轻量 · 本地运行**：仅需 Node.js `>= 22.5`，0 第三方依赖、0 Python，你的文档、图片与 PPT 100% 留在本地不上传。

```bash
npx skills add YuanMouJun/yuanmou-ppt-skill
```

<sub>
  支持 Claude Code、Cursor、Codex、Antigravity、WorkBuddy、Trae、Qoder、CodeBuddy、OpenClaw · <a href="./SECURITY.md">100% 本地优先 · 零遥测</a>
</sub>

</div>

---

## 像一支 4A 提案团队一样分工协作

| 分工 | 负责什么 | 给你带来的价值 |
| :--- | :--- | :--- |
| **统筹对接（Nelson）** | 拆解需求、汇总大纲与选版供你确认、把控最终交付 | 全程单点沟通，该确认时先停下，不闷头跑偏 |
| **素材整理（Echo）** | 收集文件夹 / 旧 PPT / Word 里的图片与资料，筛掉模糊和带水印图 | 自动淘汰脏图，避免劣质素材混进成稿 |
| **策略大纲（Hannah）** | 参考同类成熟方案搭好章节结构，列出待补数据与图片清单 | 先定框架再写页，逻辑严谨、全文数字口径一致 |
| **视觉选版（Leo）** | 先给 3 套统一主视觉三选一，再为每页配同风格的排版参考 | 封面到封底风格统一，告别东拼西凑的违和感 |
| **版式制作（Luna）** | 按版式或截图/PDF 1:1 搭好图形、框线与母版，输出标准 `.pptx` | 还原度高，结构扎实，支持直接嫁接客户现有母版 |
| **商业文案（Nora）** | 按版式容量与逻辑层级精炼填词，把长材料转成上屏提案语言 | 告别 AI 套话和长段文字墙，重点一眼看懂 |
| **视觉终审（Max）** | 成稿渲染成图后独立复查文字溢出、遮挡、对比度与错漏 | 交付前替你把关，大幅减少手动返工调格式 |

---

## 开箱即用一键复制 Prompt

装好后直接把下面任意一条发给你的 AI Agent 即可开跑（更多场景见 [`test-prompts.json`](./test-prompts.json)）：

**① 从零做一套完整商业提案（营销策划 / 活动方案 / 新品发布）**
```text
帮我策划并生成一套 8 页的「智能声学硬件新品上市 & 全域整合营销」提案 PPT：包含人群痛点洞察、达人分层种草矩阵、社媒内容样机页、分阶段上市节奏及可双击改数的真 Excel 渠道 ROI 对比图表，交付原生可编辑 .pptx。
```

**② 把参考截图或 PDF 1:1 变成可编辑 `.pptx`**
```text
把这张参考图 ./reference-slide.png 1:1 复刻为原生可编辑 .pptx：先完整还原布局、图形框线与图片蒙版，再把里面的内容替换成我的 Q4 复盘数据与真实图表，并附带修改前后对照图。
```

**③ 修改既有 `.pptx` 或套用客户母版**
```text
打开我上传的 ./client-deck.pptx，只修改第 3 页文案与图表数据（或将整套中文 PPT 翻译适配为英文版），其余页面保持原样不动，输出可直接交付的 .pptx。
```

---

## 装上就能用

```bash
npx skills add YuanMouJun/yuanmou-ppt-skill
```

仅需 **Node.js `>= 22.5`**（**0 第三方 npm 依赖**，仓库克隆约 `1.2 MB`）。主打营销传播、品牌发布与商业提案，同时对严肃 B2B 经营复盘与高管汇报自动启用 `crossDomain: true` 通用分析骨架。

<details>
<summary><strong>更多安装方式（WorkBuddy 拖包导入 / 本地克隆 / 真机渲染环境 / 增量升级）</strong></summary>

- **WorkBuddy / 非命令行客户端零配置导入**：前往 [Latest Releases](https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/latest) 下载 `yuanmou-ppt-skill.zip`，拖入腾讯 WorkBuddy、Claude、OpenClaw、Trae 或 Qoder「上传技能」即用。
- **Gemini 桌面端专用轻量包（~25 KB）**：前往 [Latest Releases](https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/latest) 下载 `yuanmou-ppt-gemini-skill.zip` 拖入上传——仅含 4 个核心文档彻底避免 35 文件解包触发上下文压缩，首次运行自动一步拉取官方引擎到本地持久缓存。
- **本地克隆多端同步**：
  ```bash
  git clone https://github.com/YuanMouJun/yuanmou-ppt-skill.git
  cd yuanmou-ppt-skill
  node scripts/install.mjs --target all
  node skills/yuanmou-ppt/scripts/deck_cli.mjs check-env
  ```
- **推荐安装本地渲染器（开启 260 DPI 真机审图与左右对照 PDF，未装时自动降级 `code-gates-only` 静态门禁）**：
  ```bash
  # macOS
  brew install --cask libreoffice && brew install poppler
  # Ubuntu / Debian
  sudo apt update && sudo apt install -y libreoffice poppler-utils
  # Windows
  winget install TheDocumentFoundation.LibreOffice
  ```
- **后续版本升级（国内直连镜像 + SHA-256 逐文件校验）**：
  ```bash
  node <SKILL_DIR>/scripts/deck_cli.mjs update
  ```

</details>

---

## 为什么和常见 PPT 工具不一样

| 对比维度 | 生图 / 截图流 PPT | HTML 转 PPT 工具 | 传统 `python-pptx` | **`yuanmou-ppt-skill`** |
| :--- | :--- | :--- | :--- | :--- |
| **原生可编辑性** | 整页死图，无法改字 | 导出易错位散架 | 原生可编辑 | **100% 原生 OOXML，字/图/形/表全可改** |
| **双击真 Excel 图表** | 静态 PNG | 静态图或前端 Canvas | 中英校对与编码繁琐 | **零依赖内嵌 `.xlsx`（自适应中/英工作簿）** |
| **`中↔英` 跨语言重构** | 重新抽卡丢原版式 | 英文膨胀撑爆窄框 | 需手工重算全部坐标 | **`extract-spec` + `0.85x` 字阶 + `vert270` 侧脊** |
| **复杂截图/PDF 1:1 复刻** | 仅风格近似 | 受限于前端 DOM | 缺透明渐变与笔刷蒙版 | **两阶段硬解耦 + `<a:alpha>` + 左右对照验收 PDF（可选 `--xray` 叠图）** |
| **旧 `.pptx` 无损改版** | 不支持 | 不支持 | 易破坏母版与裁剪蒙版 | **原位填槽换图 + 保蒙版 + 瘦身 97%** |
| **依赖体积与质检门禁** | 外部生图 API | 需重型无头浏览器 | 50–400 MB 依赖 | **0 npm 依赖（`~1.2 MB`）+ 6 组 15 项门禁** |

---

## 🎯 难页复刻与跨语言挑战赛（零保密门槛互动）

广告营销与商业提案从业者受甲方 NDA 保密约束，无法公开上传真实客户比稿文件——因此我们不设空洞的“用户文件晒图区”，而是长期开放**公开难页挑战赛**：

- 手头有让 HTML 转 PPT 或常规 AI 工具瞬间散架的**高难度公开幻灯片截图**（公开演讲、Behance、行业白皮书、达人种草矩阵），或棘手的 **`中↔英` 跨语言版式重构难题**？
- 👉 [**一键提交 1:1 难页复刻 / `ZH↔EN` 挑战**](https://github.com/YuanMouJun/yuanmou-ppt-skill/issues/new?template=slide-challenge.yml)（[模板](./.github/ISSUE_TEMPLATE/slide-challenge.yml)）或 [**许愿新增营销/提案版式原型**](https://github.com/YuanMouJun/yuanmou-ppt-skill/issues/new?template=archetype-request.yml)（[模板](./.github/ISSUE_TEMPLATE/archetype-request.yml)）。入选挑战将直接编译为可下载验真的原生 `.pptx` 回复在 Issue 中！

---

## 能力边界、安全与开源协议

- **诚实边界**：当前覆盖商业演示最高频的 95% 图表类型（柱形 / 条形 / 折线 / 面积 / 饼 / 环形图 + 跨行列合并原生表）；极冷门的 3D 透视图与双轴组合图持续迭代中。
- **本地优先 · 零遥测**：所有简报、参考图、PDF 与 `.pptx` **100% 在本机处理，绝不上传任何服务器**。全部只读外联端点与本地缓存目录已公开于 **[`SECURITY.md`](./SECURITY.md)**。
- **开源协议与体验库条款**：代码引擎与技能定义采用 **[Apache License 2.0](./LICENSE)** 开源（二次分发请保留 [`NOTICE`](./NOTICE) 署名）。云端免登录公共体验库（`ppt-trial.resourcehub.dpdns.org`）受**单 IP 每日 200 张交互选版预览限额**保护，仅限正常制作 PPT 时按需选版，**严禁批量爬取、整库镜像、转售或绕过限流**。
