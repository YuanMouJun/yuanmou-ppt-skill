<div align="center">

<sub>🌐 <b>English</b> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./SECURITY.md">Security &amp; Zero Telemetry</a></sub>

# Yuanmou PPT

[![License](https://img.shields.io/badge/License-Apache--2.0-161514?style=flat-square)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/npm%20dependencies-0-C85A32?style=flat-square)](#quick-install)
[![Skills](https://img.shields.io/badge/skills.sh-Compatible-161514?style=flat-square)](#quick-install)
[![Security: A — Skills Directory](https://www.skillsdirectory.com/api/skills/yuanmoujun-yuanmou-ppt/badge)](https://www.skillsdirectory.com/skills/yuanmoujun-yuanmou-ppt)

**Turn a brief, reference image, or existing deck into a 100% native editable `.pptx` — built for marketing pitches, brand strategy, event proposals, and business decks.**

- **100% Native & Editable (Not Screenshots or HTML Exports)**: Every headline, shape, photo frame, table, and embedded Excel chart opens natively in PowerPoint, Keynote, and WPS—double-click to edit text or numbers anytime.
- **Structured Like a Real 4A Proposal Team**: Asset screening → strategy outline → cohesive visual selection → layout construction → crisp slide copywriting → independent visual review. You approve the outline and visual direction before full production starts.
- **13,400+ Curated Commercial Layouts Out of the Box**: Zero login or API keys required—picks matching Cover / Section / Closing shells first, then pairs visually consistent body layouts (also works 100% offline with `YUANMOU_OFFLINE=1`).
- **Seamless `.pptx` Editing & 1:1 Screenshot/PDF Rebuild**: Edit specific slides in an existing `.pptx` without touching the rest, apply your client's brand master, or rebuild reference images/PDFs into editable slides.
- **Lightweight & Local-First**: Requires only Node.js `>= 22.5`—0 npm dependencies, 0 Python. Your briefs, images, and decks stay 100% on your machine.

```bash
npx skills add YuanMouJun/yuanmou-ppt-skill
```

<sub>
  Works with Claude Code, Cursor, Codex, Antigravity, WorkBuddy, Trae, Qoder, CodeBuddy &amp; OpenClaw · <a href="./SECURITY.md">100% Local-First &amp; Zero Telemetry</a>
</sub>

</div>

---

## How the 6-Role Proposal Team Works

| Role | What It Does | Why It Matters |
| :--- | :--- | :--- |
| **Account Lead (`Nelson`)** | Breaks down your brief, presents outline & layout choices for sign-off, and coordinates delivery | Single point of contact; pauses for your approval instead of running blind |
| **Asset Intake (`Echo`)** | Collects images & outlines from folders, old `.pptx`, or `.docx` files and filters out blurry/watermarked images | Keeps messy or low-res assets out of your deck |
| **Strategy Director (`Hannah`)** | Structures the narrative from proven reference decks, checks metric consistency, and lists missing facts/photos | Locks a logical storyline and consistent numbers before design starts |
| **Art Director (`Leo`)** | Proposes 3 cohesive visual themes (Cover / Section / Ending) first, then selects matching body layouts | Eliminates mismatched Franken-slides across the deck |
| **Visual Designer (`Luna`)** | Rebuilds layouts 1:1 from selected templates, screenshots, or PDFs and packs a clean native `.pptx` | Preserves sharp layout fidelity and supports grafting onto client masters |
| **Copy Director (`Nora`)** | Distills source material into crisp, client-ready slide copy calibrated to each layout's space | Replaces generic AI walls of text with scannable presentation headlines |
| **QA Director (`Max`)** | Renders the finished slides and runs an independent visual check for overlaps, clipping, contrast, and errors | Catches formatting flaws before you ever open PowerPoint |

---

## Copy-Paste Starter Prompts

Drop any prompt below straight into your AI coding agent after installing (more in [`test-prompts.json`](./test-prompts.json)):

**① Build a Full Pitch or Proposal Deck From Scratch**
```text
Plan and build an 8-slide Go-To-Market & omni-channel marketing pitch deck for a smart acoustic hardware launch: include consumer insight, creator seeding matrix, social campaign mockups, phased rollout roadmap, and a live double-click-editable Excel ROAS chart. Output a native editable .pptx.
```

**② Convert a Reference Screenshot or PDF 1:1 Into Editable `.pptx`**
```text
Rebuild ./reference-slide.png 1:1 into a native editable .pptx: preserve the layout geometry, cards, and photo frames accurately, replace the content with my Q4 review metrics and live Excel charts, and include a side-by-side comparison preview.
```

**③ Edit an Existing `.pptx` In-Place or Adapt Languages**
```text
Open ./client-deck.pptx and update only slide 3 copy and chart data (or adapt the Chinese deck cleanly into English), keeping every untouched slide byte-identical and ready to present.
```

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
