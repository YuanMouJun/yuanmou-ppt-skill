# Cross-Lingual Deck Adaptation & Brand Spec Transfer (`ZH ↔ EN` · Channel C)

Use `@yuanmou/pptx-kit`'s native design-spec extractor and Stage-1 pre-lock geometry reflow whenever converting a Chinese `.pptx`/PDF into a style-consistent English `.pptx` (or adapting `EN -> ZH`).

## 1. Extract Deterministic Design Spec (`extract-spec`)

```bash
node "<SKILL_DIR>/scripts/deck_cli.mjs" extract-spec --source ./source_zh.pptx --target-lang en --out ./work/design_spec.json
```

`design_spec.json` captures:
- `palette`: resolved theme `<a:clrScheme>` + empirical surface/accent/chart hex tokens;
- `typography`: role-mapped `pt` scale with `0.85×` CJK->EN step-down (clamped `>=12pt` body / `>=10pt` micro-badge), `1.18` EN line spacing, `en-US` proofing `lang`, and `{ latinFont, eaFont }` dual-script font pair;
- `chromeAndGrid`: margins, header/footer band, and reusable chrome positions;
- `slotContracts[]`: per-shape `maxWordsEn`, `maxCharsZh`, and `verticalReflow` hints;
- `imageAudit[]`: `<p:pic>` classification distinguishing photographic assets from baked UI screenshots/KVs.

## 2. Choose Mode C1 vs Mode C2

### Mode C1 · Same-Deck Cross-Lingual Localization (`ZH .pptx/PDF -> EN .pptx`)
1. **Stage-1 Pre-Lock Geometry Reflow** (run **before** locking `master_verified.json`):
   - Legacy `.pptx`: pass `{ targetLang: "en", latinFont: "Calibri", eaFont: "PingFang SC" }` to `prepareStarterDeck(...)` or call `deck.adaptForLanguage({ targetLang: "en" })`.
   - Vector/hybrid PDF: run `deck_cli.mjs pdf-to-master --pdf ./template_zh.pdf --target-lang en --out ./work/phase1`.
   - Automatically converts CJK vertical `<a:bodyPr vert="eaVert"/>` and 1-char vertical stacks into Western `vert="vert270"` spines or horizontal pills, steps down display/chip `pt` sizes, tightens line spacing, and expands ultra-tight 2–4 char CJK chips into verified adjacent whitespace.
2. **Audit Baked Images (`imageAudit[]`)**:
   - Keep `photo_or_asset_keep` photography intact.
   - For `possible_ui_screenshot_or_baked_kv_review` (baked Chinese KV typography, stickers, or domestic app screenshots), ask the user whether to swap with localized English UI assets, keep as reference, or rebuild headlines as native OOXML text so untranslated Chinese pixels never leak silently.
3. **Slot-Budgeted Copy Reflow**:
   - Populate translated copy strictly within `slotContracts[].maxWordsEn` and avoid unbroken long words inside narrow pills/circles/diamonds.

### Mode C2 · Cross-Lingual Brand Style Transfer (`ZH Brand Deck -> New-Topic EN Pitch Deck`, or `EN -> ZH`)
1. Extract `design_spec.json` from the reference brand deck.
2. Build pure Phase-1 layout skeletons (cloning clean template structures via `assembleDeck()` or replicating selected `universal` layouts from `batch-search`) with neutral target-language placeholders matching script & width.
3. In Phase 2, apply the extracted `palette`, `typography` scale, and user-provided master template chrome, then populate new target-language content in place.

## 3. Dual-Script Typography & Proofing Locale

```js
const deck = Presentation.create({
  title: "Q3 Global Launch & IMC Pitch",
  latinFont: "Calibri", // or "Arial"
  eaFont: "PingFang SC", // or "Microsoft YaHei" on Windows
  lang: "en-US", // or "zh-CN" for Chinese decks
});
```

Always match all slide copy, outlines, `pages.json` entries, chart/table labels (`lang: "en-US"`), speaker notes, and Phase-1 `slot:*` placeholder script/width strictly to the user's target language.
