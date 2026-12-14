<div align="center">

<sub>🌐 <a href="./README.md">English</a> · <b>简体中文</b> · <a href="https://ppt.resourcehub.dpdns.org">官网预览</a></sub>

# Yuanmou PPT · 渊眸

[![License](https://img.shields.io/badge/License-Apache--2.0-161514?style=flat-square)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/npm%20dependencies-0-C85A32?style=flat-square)](#装上就能用)
[![Skills](https://img.shields.io/badge/skills.sh-Compatible-161514?style=flat-square)](#装上就能用)
[![Security: A — Skills Directory](https://www.skillsdirectory.com/api/skills/yuanmoujun-yuanmou-ppt/badge)](https://www.skillsdirectory.com/skills/yuanmoujun-yuanmou-ppt)

**v1.0.0 — 专为整合营销战役（IMC）、品牌策略、新品发布、活动策划与商业提案打造的 4A 六岗原生可编辑 `.pptx` 引擎、截图/矢量 PDF 1:1 编译系统与既有 `.pptx` 冻结挂载精修工具。**

- **100% 纯 Node.js `>= 22.5` 原生 ESM · 0 第三方 npm 依赖 · 0 Python · `@yuanmou/pptx-core` 100% 浏览器同构**
- **阿康总控 + 4A 六岗物理隔离与双层真懒加载（`M0–M5`）**：素材盘点（`M0`）→ 纯文本章骨架借壳与口径审计（`M1`）→ 同源三套壳与同系搭档选版（`M2`）→ 3A 密码学几何锁骨（`M3`）→ 3B 干净上下文商业文案精排（`M4`）→ 每轮全新冷启动 + 4 页/张高清总览拼板独立盲审（`M5`）。
- **零登录免配置公共商业版式体验库（`13,400+` 经 v3.0 视觉重审去劣版式，0 源文件 / 0 隐私泄露）**：内置 `1,004` 套匿名结构案簇与 `183` 套同源视觉套壳（设 `YUANMOU_OFFLINE=1` 可 100% 纯离线运行）。
- **自研纯 JS 矢量 PDF 提取（`pdftocairo -svg`）、6 类商业矢量宏、客户 VI 母版嫁接与既有 `.pptx` 零文件冻结挂载原位精修**。

```bash
npx skills add YuanMouJun/yuanmou-ppt-skill
```

<p align="center">
  <img src="./docs/showcase/hero-agency-pitch-composite.jpg" alt="Yuanmou PPT 渊眸 — 整合营销/新品发布/中英跨语言提案与 100% 原生可编辑 .pptx + 双击真 Excel 图表" width="100%">
</p>

<sub>
  🎬 <a href="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/launch-yuanmou-0.2.gif">观看 11 秒实机工作流 GIF</a> · 支持 Claude Code、Cursor、Codex、Antigravity、WorkBuddy、Trae、Qoder、CodeBuddy、OpenClaw · <a href="./SECURITY.md">100% 本地优先 · 零遥测</a>
</sub>

</div>

---

## 开箱即用一键复制 Prompt

装好后直接把下面任意一条发给你的 AI Agent 即可开跑（更多场景见 [`test-prompts.json`](./test-prompts.json)）：

**① 新品发布 / 全域整合营销（IMC）比稿提案（从零策划 + `13,000+` 版式同构选版）**
```text
帮我策划并生成一套 8 页的「智能声学硬件新品上市 & 全域整合营销（IMC）」提案 PPT：包含人群痛点洞察、达人分层种草矩阵、社媒内容样机页、分阶段上市节奏及可双击改数的真 .xlsx 渠道 ROI 对比图表，交付原生可编辑 .pptx。
```

**② 参考截图 / PDF 1:1 编译为可编辑 `.pptx`（两阶段骨架锁死 + 原位填槽）**
```text
把这张参考图 ./reference-slide.png 1:1 矢量复刻为原生可编辑 .pptx：阶段一先锁死几何骨架、半透明玻璃叠层与图片蒙版，并输出与参考图的左右对照验收 PDF（加 --xray 可额外生成 50% 叠图），阶段二原位填入我的 Q4 智能电车种草复盘数据与内嵌 .xlsx 图表。
```

**③ `中文母本 → 英文提案` 跨语言品牌规范迁移（`extract-spec` + CJK↔Latin 几何重流）**
```text
提取 ./brand-master-zh.pptx 的完整视觉规范（`extract-spec --target-lang en`），继承原品牌色板、母版网格、0.85x 中转英字阶微缩与 vert270 西文侧脊规范，生成一套同风格的英文海外 GTM 商业提案 .pptx（确保零窄框断词与零溢出）。
```

---

## 作品展厅（100% 原生 OOXML `.pptx`）

以下展品全部由 `@yuanmou/pptx-kit` 原生输出标准 `.pptx`，通过 **6 组 15 项自动代码与几何门禁（0 报错 0 警告）** 并经 LibreOffice 260 DPI 真机渲染直出。所有图表均内嵌真实 `.xlsx` 工作簿，放进 PowerPoint / Keynote / WPS 双击即可改数。

### 1. 新品发布主题演讲 & 双击真 `.xlsx` 图表 ——《声如建筑》AURA 01

暗场工业发布会节奏：封面底部 `20 Hz–40 kHz` 声谱标尺压住视觉重心；内页在纯黑画布上用原生细引线标注六处紫铜波导剖面，左右并列两张内嵌 `.xlsx` 的实测频响与阻尼对比图及瑞士网格参数表，收尾切出材质微距色卡与三段式声场闭环。👉 [**下载这套 `.pptx` 源文件验真**](https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/yuanmou-aura-01-flagship-sample.pptx)

<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-aura-cover.jpg" width="49%" alt="声如建筑：渊眸声学 AURA 01 发布会封面">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-aura-pages.jpg" width="49%" alt="声如建筑内页四联：硬件剖面、双真 Excel 图表、材质微距、三段式架构">
</p>

### 2. 23 页全域整合营销（IMC）全案 & 高奢美妆 / 智能电车品牌主视觉

依托内置 **`13,000+` 真实 4A 提案、品牌策略与商业实战版式库**——覆盖社媒达人种草样机墙、H5 互动招募流程、纯 Node 干笔水墨蒙版、45° 菱形九宫格画框（每格保留独立图片槽位，右键即可单张换图），以及轻奢护肤香槟丝绸风与智能电车红黑战役等跨赛道视觉语言。

<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-luxury-duo.jpg" width="96%" alt="渊眸美研轻奢画册封面与渊眸智行红黑战役总纲">
</p>
<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-yuanmou-tv-grid.jpg" width="96%" alt="渊眸电视 23 页全套原生商业整合营销方案">
</p>

### 3. `中↔英` 跨语言品牌重构、高密度增长漏斗 & 旧 `.pptx` 原位手术

- **`ZH↔EN` 跨语言重构引擎（`extract-spec` + 阶段一前置几何适配）**：从任意中文 `.pptx` 或 PDF 提取 `design_spec.json`，既可同版重构为地道英文 `.pptx`（**模式 C1**），也可提取品牌色板、字阶与母版骨架生成全新主题的英文出海 Pitch Deck（**模式 C2**）——在阶段一锁死前自动完成 `0.85x` 中转英字阶微缩、`eaVert → vert270` 竖排转西文侧脊、`<a:latin>`/`<a:ea>` 双字体槽解耦、`narrow_shape_word_clip` 窄框整词防腰斩与中文位图筛查。
- **高密度增长模型 & 既有 `.pptx` 无损改版**：开箱免登录毫秒级匹配全域种草闭环、多阶投放漏斗及通用 B2B 经营汇报骨架（`crossDomain: true`）；支持对 35 MB 老旧公司模板原位换字换图、注入真 `.xlsx` 图表并自动清理冗余媒体瘦身 97%。

<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-industry-highlights.jpg" width="49%" alt="全域增长闭环与种草投放模型样张">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-surgery-clean.jpg" width="49%" alt="双高峰投放核销双系列图表与原生合并表格">
</p>

<details>
<summary><strong>更多视觉跨度：极简建筑美学与深空科普讲演（均附可下载 .pptx 原件）</strong></summary>

#### 《光影与混凝土》极简建筑美学讲演
全案克制在黑、灰、暖米白与哑光铜金之中，主动留白 68%；封面底部设 `06:00–18:30` 日照入射角标尺，内页内嵌十二小时墙面照度真 `.xlsx` 折线图。👉 [**下载这套 `.pptx` 源文件验真**](https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/yuanmou-arch-monograph-sample.pptx)

<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-arch-cover.jpg" width="49%" alt="光影与混凝土封面">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-arch-pages.jpg" width="49%" alt="光影与混凝土内页">
</p>

#### 《深空之眼》我们如何看见 130 亿年前的光
纯黑 `#000000` 画布让星云摄影成为唯一主角，六条原生引线直指镀金六边形铍镜结构，并排对照可见光与 `0.4–28 μm` 红外穿透效果及原生参数对比表。👉 [**下载这套 `.pptx` 源文件验真**](https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/yuanmou-cosmos-keynote-sample.pptx)

<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-cosmos-pages.jpg" width="96%" alt="深空之眼科普演讲四联">
</p>

</details>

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
