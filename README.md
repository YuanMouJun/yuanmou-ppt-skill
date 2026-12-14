<div align="center">

<sub>🌐 <b>English</b> · <a href="./README.zh-CN.md">简体中文</a> · <a href="https://ppt.resourcehub.dpdns.org">Live Gallery</a></sub>

# Yuanmou PPT

[![License](https://img.shields.io/badge/License-Apache--2.0-161514?style=flat-square)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/npm%20dependencies-0-C85A32?style=flat-square)](#quick-install)
[![Skills](https://img.shields.io/badge/skills.sh-Compatible-161514?style=flat-square)](#quick-install)
[![Security: A — Skills Directory](https://www.skillsdirectory.com/api/skills/yuanmoujun-yuanmou-ppt/badge)](https://www.skillsdirectory.com/skills/yuanmoujun-yuanmou-ppt)

**v1.0.0 — 4A Agency 6-Role Editable `.pptx` Engine, 1:1 Screenshot/PDF Layout Compiler & Frozen `.pptx` Surgical Editor built for Marketing Campaigns, Brand Strategy, Product Launches, and Business Pitch Decks.**

- **100% Pure Node.js `>= 22.5` ESM · 0 npm Dependencies · 0 Python · Browser-Isomorphic `@yuanmou/pptx-core`**
- **Mother AE + 6 Physically-Isolated Roles (`M0–M5`)**: Asset Intake (`M0`) → Pure-Text Strategy & Chapter Borrowing (`M1`) → Visual Shell Trio & Cohesive Companion Selection (`M2`) → Stage 3A Cryptographic Layout Lock (`M3`) → Stage 3B Clean-Context Copy Polish (`M4`) → Cold-Start Visual QA with 4-Slides/Sheet Contact Sheets (`M5`).
- **Zero-Login Curated Public Trial Library (`13,400+` Visually-Audited Slides, 0 Source Files)**: Includes `1,004` anonymous deck clusters & `183` cohesive visual shells out of the box (offline-ready via `YUANMOU_OFFLINE=1`).
- **Pure-JS Vector PDF Extractor, 6 Commercial Vector Macros, Client VI Master Grafting & Zero-File Frozen `.pptx` Mount**.

```bash
npx skills add YuanMouJun/yuanmou-ppt-skill
```

<p align="center">
  <img src="./docs/showcase/hero-agency-pitch-composite.jpg" alt="Yuanmou PPT — Agency-Grade Marketing, Launch & Cross-Lingual Decks with 100% Native Editable .pptx Vectors and Live .xlsx Charts" width="100%">
</p>

<sub>
  🎬 <a href="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/launch-yuanmou-0.2.gif">Watch 11s Live Workflow GIF</a> · Works with Claude Code, Cursor, Codex, Antigravity, WorkBuddy, Trae, Qoder, CodeBuddy &amp; OpenClaw · <a href="./SECURITY.md">100% Local-First &amp; Zero Telemetry</a>
</sub>

</div>

---

## Copy-Paste Starter Prompts

Drop any prompt below straight into your AI coding agent after installing (more in [`test-prompts.json`](./test-prompts.json)):

**① Product Launch / Omni-Channel IMC Pitch Deck (From Scratch + `13,000+` Layout Matching)**
```text
Plan and build an 8-slide Go-To-Market & omni-channel IMC pitch deck for a smart acoustic hardware launch: include consumer insight, creator/influencer seeding matrix, social campaign mockups, phased rollout roadmap, and a live double-click-editable .xlsx ROAS benchmark chart. Output a native editable .pptx.
```

**② 1:1 Screenshot / PDF to Native Editable `.pptx` (Two-Stage Layout Compiler)**
```text
Compile ./reference-slide.png 1:1 into a native editable .pptx: lock the exact vector geometry, translucent glass cards, and photo masks in Stage 1 and verify them against the reference with a side-by-side comparison PDF (add --xray for a 50% overlay diff), then fill my Q4 EV launch review copy and live .xlsx chart data in Stage 2.
```

**③ Cross-Lingual `ZH → EN` Brand Deck Adaptation (`extract-spec` + Geometry Reflow)**
```text
Extract the visual design spec from ./brand-master-zh.pptx (`extract-spec --target-lang en`)—preserving brand colors, layout archetypes, 0.85x CJK-to-Latin type scale, and vert270 spine labels—and generate a style-consistent English Global GTM Pitch Deck (.pptx) with zero text clipping.
```

---

## Showcase Gallery (100% Native OOXML `.pptx`)

Every deck below was generated natively by `@yuanmou/pptx-kit`, passed **6 gate groups (15 OOXML & geometry checks, `0 fail, 0 warn`)**, and rendered at 260 DPI. Every chart embeds a real `.xlsx` workbook you can double-click inside PowerPoint, Keynote, or WPS.

### 1. Product Launch Keynote & Live `.xlsx` Charts — *AURA 01 Spatial Acoustics*

Dark studio industrial launch deck featuring a `20 Hz–40 kHz` spectrum cover ruler, six vector cutaway leader callouts on `#000000`, dual embedded `.xlsx` acoustic benchmark charts beside a Swiss spec table, materiality macro swatches, and a 3-stage architecture grid. 👉 [**Download real `.pptx` source**](https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/yuanmou-aura-01-flagship-sample.pptx)

<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-aura-cover.jpg" width="49%" alt="AURA 01 Product Launch Cover">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-aura-pages.jpg" width="49%" alt="AURA 01 Hardware Cutaway and Live Excel Charts">
</p>

### 2. 23-Slide Omni-Channel IMC Campaign & Luxury / EV Brand KVs

Powered by **`13,000+` real agency, brand, and commercial layouts**—including creator/social seeding mockups, interactive H5 campaign flows, procedural dry-brush alpha masks, 45° diamond photo grids (every frame right-clickable to swap photos), and distinct visual languages across Luxury Skincare and Smart EV launches.

<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-luxury-duo.jpg" width="96%" alt="Luxury Skincare Annual Brand Strategy and Smart EV Campaign KVs">
</p>
<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-yuanmou-tv-grid.jpg" width="96%" alt="23-Slide Omni-Channel IMC Campaign Proposal">
</p>

### 3. Cross-Lingual `ZH↔EN` Brand Adaptation, Growth Funnels & `.pptx` Template Surgery

- **Cross-Lingual `ZH↔EN` Engine (`extract-spec` + Stage-1 Pre-Lock Reflow)**: Extract `design_spec.json` from any Chinese `.pptx` or PDF to localize the same deck into English (**Mode C1**) or author a brand-new English GTM Pitch Deck in the exact house style (**Mode C2**)—automatically handling `0.85x` CJK→Latin font scaling, `eaVert → vert270` spine rotation, dual `<a:latin>` / `<a:ea>` font slots, `narrow_shape_word_clip` protection, and baked-CJK image auditing.
- **High-Density Strategy & Lossless `.pptx` Surgery**: Match omni-channel funnels, seeding matrices, and executive B2B frameworks (`crossDomain: true`), or upgrade bloated 35 MB corporate `.pptx` templates in place with embedded `.xlsx` charts and 97% orphaned-media slimming.

<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-industry-highlights.jpg" width="49%" alt="Omni-Channel Growth Funnels and Brand Strategy Frameworks">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-surgery-clean.jpg" width="49%" alt="Campaign ROAS Dual-Peak Chart and Native Merged Table">
</p>

<details>
<summary><strong>More Visual Range: Minimalist Architecture &amp; Deep Space Keynotes (with downloadable .pptx files)</strong></summary>

#### *Light & Concrete* — Minimalist Architectural Monograph
Restrained monochrome palette with 68% negative space, a `06:00–18:30` solar incidence ruler, and a live 12-hour `.xlsx` daylight luminance line chart. 👉 [**Download real `.pptx` source**](https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/yuanmou-arch-monograph-sample.pptx)

<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-arch-cover.jpg" width="49%" alt="Light and Concrete Cover">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-arch-pages.jpg" width="49%" alt="Light and Concrete Interior Slides">
</p>

#### *Eye of Deep Space* — Seeing Light From 13 Billion Years Ago
Pitch-black `#000000` scientific keynote with optical vector callouts pinned directly onto the hexagonal mirror array, `0.4–28 μm` infrared comparison, and a native spec table. 👉 [**Download real `.pptx` source**](https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/yuanmou-cosmos-keynote-sample.pptx)

<p align="center">
  <img src="https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/download/media-v2/case-cosmos-pages.jpg" width="96%" alt="Eye of Deep Space Keynote">
</p>

</details>

---

## Quick Install

```bash
npx skills add YuanMouJun/yuanmou-ppt-skill
```

Requires only **Node.js `>= 22.5`** (**0 npm dependencies**, `~1.2 MB` clone). Built for Marketing/IMC/Pitch workflows out of the box, and seamlessly handles clean Executive, Consulting & B2B Reports via cross-domain analytical skeletons.

<details>
<summary><strong>More install options (ZIP drag-and-drop / local clone / LibreOffice visual QA / CLI reference)</strong></summary>

- **Zero-CLI ZIP Import**: Download `yuanmou-ppt-skill.zip` from [Latest Releases](https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/latest) and drag-and-drop into Claude, WorkBuddy, OpenClaw, Trae, or Qoder.
- **Gemini Desktop Lightweight ZIP (~25 KB)**: Download `yuanmou-ppt-gemini-skill.zip` from [Latest Releases](https://github.com/YuanMouJun/yuanmou-ppt-skill/releases/latest) — avoids 35-file resource compaction and auto-caches the official runtime in 1 step.
- **Clone & Multi-Agent Sync**:
  ```bash
  git clone https://github.com/YuanMouJun/yuanmou-ppt-skill.git
  cd yuanmou-ppt-skill
  node scripts/install.mjs --target all
  node skills/yuanmou-ppt/scripts/deck_cli.mjs check-env
  ```
- **Optional 260 DPI Visual Diff Renderer** (falls back cleanly to `code-gates-only` static OOXML gates when absent):
  ```bash
  # macOS
  brew install --cask libreoffice && brew install poppler
  # Ubuntu / Debian
  sudo apt update && sudo apt install -y libreoffice poppler-utils
  # Windows
  winget install TheDocumentFoundation.LibreOffice
  ```
- **Incremental Self-Update (SHA-256 Verified)**:
  ```bash
  node <SKILL_DIR>/scripts/deck_cli.mjs update
  ```

</details>

---

## Why Not HTML-to-PPT or Screenshot Slide Tools?

| Capability | Image / Screenshot AI PPT | HTML-to-PPTX Tools | Raw `python-pptx` | **`yuanmou-ppt-skill`** |
| :--- | :--- | :--- | :--- | :--- |
| **Native Editability** | Dead raster pixels | Fragile CSS export drift | Native editable | **100% native OOXML text, vectors, slots & tables** |
| **Live Excel Charts** | Static PNG | Static PNG / Canvas | Manual CJK/locale setup | **Zero-dep embedded `.xlsx` (`en-US` & `zh-CN`)** |
| **Cross-Lingual `ZH↔EN`** | Re-rolls random layout | Clips / overflows boxes | Manual coordinate math | **`extract-spec` + `0.85x` scale + `vert270` reflow** |
| **1:1 Screenshot / PDF** | Loose style imitation | Web-DOM limited | Lacks alpha/brush masks | **2-Stage Compiler + `<a:alpha>` + side-by-side QA PDF (optional `--xray` overlay)** |
| **Legacy `.pptx` Surgery** | Not supported | Not supported | Breaks complex masks | **Lossless in-place slot fill + 97% media slimming** |
| **Footprint & QA** | External image APIs | Heavy headless browser | 50–400 MB dependencies | **0 npm deps (`~1.2 MB`) + 6-group / 15-gate QA** |

---

## 🎯 Challenge the Engine (1:1 Slide Replica & Cross-Lingual Test)

Agency and brand teams work under strict client NDAs—so instead of asking you to share confidential client decks, we run an open **Public Slide Challenge**:

- Have a **gnarly public slide screenshot** (Behance, Keynote, public industry report, creator seeding matrix) or a **tricky `ZH ↔ EN` brand slide** that breaks HTML-to-PPTX tools?
- 👉 [**Submit a 1:1 Slide Replica / `ZH↔EN` Challenge**](https://github.com/YuanMouJun/yuanmou-ppt-skill/issues/new?template=slide-challenge.yml) ([template](./.github/ISSUE_TEMPLATE/slide-challenge.yml)) or [**Request a Marketing / Pitch Archetype**](https://github.com/YuanMouJun/yuanmou-ppt-skill/issues/new?template=archetype-request.yml) ([template](./.github/ISSUE_TEMPLATE/archetype-request.yml)). Solved challenges are compiled into verifiable `.pptx` files and posted back in the thread.

---

## Scope, Security & License

- **Honest Scope**: Covers the 95% highest-frequency commercial charts (column, bar, line, area, pie, doughnut + row/column-merged native tables); 3D perspective charts and dual-axis combos are on the roadmap.
- **Local-First & Zero Telemetry**: Your briefs, images, PDFs, and `.pptx` files **100% stay on your machine** and are never uploaded to any server. All optional read-only endpoints and local cache paths are documented in **[`SECURITY.md`](./SECURITY.md)**.
- **License & Public Trial Library Terms**: Code engine and skill definitions are licensed under **[Apache License 2.0](./LICENSE)** (retain [`NOTICE`](./NOTICE) on redistribution). The zero-login public layout trial index (`ppt-trial.resourcehub.dpdns.org`) is rate-limited to **200 interactive slide previews per IP per day** for normal deck creation—bulk scraping, full-index mirroring, reselling, or rate-limit circumvention is strictly prohibited.
