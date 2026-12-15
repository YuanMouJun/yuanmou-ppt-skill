# Offline Commercial Layout Patterns (`YUANMOU_OFFLINE=1` ONLY)

> **STRICT SCOPE (ADR-058)**: Use this reference **ONLY when running purely offline (`YUANMOU_OFFLINE=1`) with no template index DB available**. In online / public-trial / private-library runs, M3 MUST faithfully replicate each page's selected `YuanMouPPT/refs/<pageId>.png` blueprint (or `extract-pptx-layout` source) rather than falling back to generic cards. Even offline, **NEVER loop-clone identical `shape + text` cards across content slides** — vary structural primitives (`table`, `chart`, `macro`, `image`, `connector`) to match each slide's logic.

## 1. Structural Archetypes (1280×720 Canvas, 56px Horizontal Safe Margin)
1. **Executive Hero Cover**: Asymmetric 60/40 split — left dark/brand anchor block with uppercase eyebrow (`12pt`), main title (`36–42pt`), subtitle (`16pt`), metadata strip; right full-bleed framed visual (`fit: "cover"`).
2. **3-Column Pillar Cards (`compact`)**: `flex` row (`gap: 20`) of 3 rounded cards (`radius: 12`, consistent `surfaceGrammar`), each with an `anchorTo: "top-left-straddle"` numbered badge (`36×28px`), built-in `icon`, bold conclusion header (`16pt`), and 2–3 concise data bullets (`12–13pt`).
3. **2×2 Strategic Matrix (`rich`)**: `grid` (`columns: ["1fr", "1fr"]`, `rows: ["1fr", "1fr"]`, `gap: 18`) with quadrant accent top-bars and `anchorTo: "top-right-badge"` priority tags.
4. **4-Step Process / Funnel (`compact`)**: 4 horizontal `chevron` / `trapezoid` or card nodes linked by `{ type: "connector", from: { nodeId, port: "right" }, to: { nodeId, port: "left" }, tailEnd: "triangle" }`.
5. **KPI + Native Chart Split (`headline`)**: Left 35% stacked KPI callout cards (`28–36pt` numeric hero + delta pill); right 65% native OOXML `chart` (`bar` / `line` / `doughnut`) with embedded `.xlsx`.
6. **Execution Schedule / Comparison (`tabular`)**: Required whenever `nodeCount >= 7`. Use native OOXML `table` with dark/accent header row, zebra striping, and `8–10px` cell padding.

## 2. Anti-Frankenstein Cohesion Rules
- Lock one `tonePolarity` (`light` or `dark`) and one `surfaceGrammar` (`cardRadiusPx`, `borderWidthPx`, `fillStyle`, `shadowPreset`) in `work/deck_contract.json` for the entire deck.
- Never mix >2 corner-radius scales or conflicting border weights across adjacent slides.
