# Cross-Lingual Reflow & Localization Guide (ZH ↔ EN) — v2.0.0-beta.1

Use this reference when executing **Path A** (`surgery`) for cross-lingual deck localization (`ZH → EN` or `EN → ZH`) without rebuilding slides from scratch.

## 1. Typography & Font Pairing
- **ZH → EN**: Switch primary Latin typeface to `Inter` / `Arial` / `Helvetica Neue` while retaining `PingFang SC` / `Microsoft YaHei` as `<a:ea>` fallback.
- **EN → ZH**: Keep Latin numbers/acronyms in `Inter` and set `<a:ea>` to `PingFang SC` (macOS) or `Microsoft YaHei` (Windows).
- **Chinese Kinsoku (避头尾)**: Built into `@yuanmou/pptx-core` (`font/metrics.mjs`); closing punctuation (`，。、；：？！）》」】』”’％…—`) never orphans at line start, and opening punctuation (`（《「【『“‘￥＄`) never orphans at line end.

## 2. Expansion / Contraction Budgets
- **ZH → EN** typically expands visual width by **1.35×–1.60×**.
  - Prefer concise active-voice business phrasing (headline `<= 10 words`, bullet `<= 16 words`).
  - Set `autoFit: "normAutofit"` in `surgery_plan.json` only on tight fixed containers; preserve `fontSize >= 10pt` on body text.
- **EN → ZH** typically contracts visual width by **0.65×–0.75×**.
  - Tighten overly tall line-height (`1.2–1.35`) and avoid stretching narrow single-line labels across wide bars.

## 3. Hard Entity & Brand Term Lock
- Brand names, SKUs, KPIs, URLs, and dates listed in `hardEntities` must never be silently dropped or mistranslated.
- Run `yuanmou-deck surgery --in <src.pptx> --plan work/surgery_plan.json --out output/localized.pptx` and verify all 11 deterministic hard gates (`G05_TEXT_OVERFLOW`, `G06_CONTRAST_RATIO`, `G07_UNINTENDED_OVERLAP`).
