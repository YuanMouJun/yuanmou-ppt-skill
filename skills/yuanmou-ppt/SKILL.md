---
name: yuanmou-ppt
version: 0.7.1
description: All-in-One Editable PPTX Generator, 1:1 Screenshot/PDF Layout Replica & Cross-Lingual (ZH↔EN) Deck Skill — purpose-built for Marketing Campaigns (IMC), Brand Strategy, Product Launches (GTM), Agency Pitch Decks, and Data-Driven Business Presentations. Powered by zero-dependency native ECMA-376 OOXML engine @yuanmou/pptx-kit with 13,000+ 4A commercial & campaign layouts, two-stage 1:1 vector redraw, lossless .pptx template surgery, style-preserving cross-lingual reflow, embedded .xlsx spreadsheet charts, and 6 automated QA gate groups for coding agents.
---

# Yuanmou PPT Skill (`@yuanmou/pptx-kit`)

> **Core Execution Contract**:
> - **100% Native Editable ECMA-376 OOXML**: Build every text run, vector shape, photo mask, `<a:tbl>` table, speaker note (`slide.setNotes()`), and embedded-`.xlsx` spreadsheet chart (`s.charts.add`) via `@yuanmou/pptx-kit` so teams can edit text, swap visuals, and update live chart workbooks in standard presentation apps. Never paste HTML/web screenshots, rasterized chart images, or flat full-slide bitmaps as fake slides, and never use `python-pptx` or ad-hoc ZIP/XML monkey-patching.
> - **Brief- & Route-Scoped Art Direction**:
>   - **Template / Reference / Cross-Lingual Replica (Channels A, B & C)**: Preserve `L3` structural geometry and intentional `decor:*` layers **1:1** while stripping `L1` foreign logos/watermarks (and heterogeneous `L2` outer frames across multi-deck mixes per `chromeAction`).
>   - **From-Scratch Generation**: Deliver art-directed KVs, campaign matrices, creator/social showcase mockups (`allowSceneSpecific: true`), and editorial craft for **marketing, brand, launch, and agency pitch decks**; apply clean `universal` analytical skeletons (`crossDomain: true`) for **executive, B2B, and research decks**—never invent unrequested ink-brush or decorative borders.
> - **Zero-Bleed Language & Dual-Script Typography**: Match all slide copy, outlines, `pages.json` entries, chart/table labels, speaker notes, user communication, and Phase-1 `slot:*` placeholder script/width strictly to the user's target language (defaulting to the prompt's language). Always pair dual-script fonts (`latinFont: "Calibri"` or `"Arial"` + `eaFont: "PingFang SC"` or `"Microsoft YaHei"`).
> - **Path Integrity & Local-First Security**: `<SKILL_DIR>` denotes the directory containing this `SKILL.md`. Always invoke `<SKILL_DIR>/scripts/{provider_cli,deck_cli,kit}.mjs` (never hardcode repo-relative paths; never modify `<SKILL_DIR>` files except via `deck_cli.mjs update` upon explicit user request). All `.pptx` compilation, template surgery, and QA run **100% locally with zero upload of user files, briefs, or `.pptx` decks** (only optional read-only public layout thumbnail fetches from `https://ppt-trial.resourcehub.dpdns.org`, degrading cleanly to offline patterns when `YUANMOU_OFFLINE=1` or offline).

## 0. Task Routing (Pick the Exact Route First)

| User Request | Required Execution Route |
| :--- | :--- |
| **Check / upgrade this skill** (e.g., "check for updates / update skill") | Run `node "<SKILL_DIR>/scripts/deck_cli.mjs" check-update` or `update` (SHA-256 verified incremental update). |
| **Markdown (`.md`) / plain-text slide outline only** (no `.pptx` requested) | Write a structured MECE / Action-Title outline complying with Section 4 Anti-Slop directly to the target `.md` file (e.g., `./output/outline.md`); **do not start `.pptx` compilation or rendering**. |
| **In-place legacy `.pptx` editing (or hybrid `.pptx` brand base + reference `.pdf`/image interiors)** | Full in-place edits -> **Channel A** (`inspectTemplateDeck -> validateTemplatePlan -> prepareStarterDeck -> in-place text/image/chart surgery -> auditTemplateFidelity`). **Hybrid decks (e.g., official brand `.pptx` covers/dividers/theme + reference `.pdf` diagram interiors)** -> keep `.pptx` base slides losslessly and splice verified Channel-B `masters.pptx` via **`assembleDeck()`**, never discard an existing `.pptx` template to redraw from scratch. |
| **Cross-lingual deck adaptation & brand spec transfer (`ZH ↔ EN`)** | **Channel C** (`extract-spec` -> pre-lock script reflow -> slot fill): **Mode C1 (Same-Deck Localization, e.g., Chinese `.pptx`/PDF -> English `.pptx`)** runs `deck_cli.mjs extract-spec` + Phase-1 `prepareStarterDeck(..., { targetLang: "en", latinFont: "Calibri" })` or `pdf-to-master --target-lang en`; **Mode C2 (Cross-Lingual Brand Style Transfer)** extracts `design_spec.json` palette/typography/chrome tokens + clones reusable skeletons via `assembleDeck()` to generate a new-topic target-language pitch deck. |
| **Reuse a cohesive full template deck** (e.g., "find a complete launch / pitch template") | Run **`search-decks`** (`<10ms` deck-level lookup) -> **`deck-outline --fetch-previews`** to inspect page order. If `count: 0` or `supported: false` (sanitized public trial DB), inform the user honestly and ask whether to switch to single-slide `batch-search` mixing or stop—never force a mismatched deck category. |
| **1:1 replica from a specified reference image / screenshot / PDF** | Skip library search and execute **Channel B · Two-Stage Hard-Decoupled Pipeline** (`Phase 1` pure skeleton master + side-by-side verification -> `Phase 2` locked-master in-place slot fill). |
| **One-sentence topic / raw brief -> full `.pptx` deck** (write `.md` first if both requested) | **Must run Section 2 first** (campaign/consulting planning + **Selection Engine 2.0** `batch-search` across `13,000+` layouts -> **default interactive `selection_board.html` for user confirmation** -> missing-image source check -> **Channel B**). Use `--auto-pick` **only** when the user explicitly asks to skip layout selection; read `references/offline-layout-patterns.md` **only** when offline, `YUANMOU_OFFLINE=1`, `batch-search` errors, `fallbackRecommended: true`, or user declines templates. |

## 1. Core Engineering Invariants (Zero Shortcuts, Zero Source-Spelunking)

1. **Pure Native OOXML (No Simplification, Screenshots, or External ZIP Hacks)**: Build, edit, chart, add speaker notes (`Presentation` and `assembleDeck`'s `ImportedSlide` both natively support `slide.notes.text` / `slide.setNotes()`), and verify exclusively through `<SKILL_DIR>/scripts/kit.mjs` and `<SKILL_DIR>/scripts/deck_cli.mjs`. Never use `python-pptx` or custom Python XML patching; never flatten diverse diagram layouts into a generic card/table factory (`template_collapse_detected`); never paste full-slide or tiled screenshot slices to fake editable slides (`full_bleed_pic_imposter` / `sliced_pic_imposter`). Every chart must embed a live `.xlsx` workbook synced with `<c:numCache>`.
2. **Single-Shape Micro-Nodes vs Independent Coordinates Inside Large Hollow Frames**:
   - Buttons, pills, badges, flowchart nodes, and single-block cards must declare `fill / line / text / textStyle` on **one single `<p:sp>`** (`runs` supports flat `{ text, bold, fontSize, color }` objects)—never overlay a separate transparent textbox onto a painted small card (`nested_textbox_in_shape`).
   - **Z-order discipline**: Draw in strict `background card -> photo -> foreground text / header-footer chrome` order or non-overlapping zones to prevent `z_order_text_occluded`; use semi-transparent fills (`opacity` / `<a:alpha>`) or `fill: "none"` over full-bleed photos (`opaque_overlay_hides_bg_image`).
   - **Large `fill: "none"` decorative frames or multi-zone composite backplates**: Place distinct inner elements (top-left eyebrow, centered hero headline, bottom-right footnote) at independent real coordinates—never stuff them into one textbox padded with blank lines.
   - Write table text directly into `<a:tbl>` cells; generate bullet lists with `makeBulletList(items, style)` (**returns a paragraph array `[...]`, NOT `{ paragraphs }`**) instead of literal `"• "` prefixes; **never fake icons with Emoji/punctuation (`☀ / ▶ / 《`) or fake UI forms with `[ Name ] | [ Phone ]`**; never align text with 4+ consecutive spaces; keep labels inside narrow geometries (`0.50×` diamond, `0.707×` circle) concise (2–3 CJK chars/line or short unbroken Latin words) to pass `narrow_shape_orphan_wrap` and `narrow_shape_word_clip`.
3. **Read-Only Source Protection, Workspace Isolation & Automatic Version History**:
   - Never mutate user source files when read-only editing is requested (lock with `verify --readonly-source`). When asked to redo from scratch or switch styles, never scavenge discarded assets from old work directories.
   - Keep build scripts and intermediate artifacts (`./work/candidate.pptx`, `./work/masters.pptx`, `./work/design_spec.json`, crops, QA sheets) strictly inside `./work/` or `./scratch/`.
   - Delegate final gate checks and atomic output publishing to a single `deck_cli.mjs verify --final ./output/final.pptx --pdf ./output/compare.pdf` call—on iterative revisions, `verify` **automatically archives the previous `.pptx` and `.pdf` into `<output_dir>/history/`** with incrementing version suffixes (zero silent overwrites).
4. **Mandatory Visual QA + Honest Dependency-Free Fallback (`Code Gates Green ≠ Visually Valid`)**:
   - Every `.pptx` must run `deck_cli.mjs verify`. When **LibreOffice (`soffice`) + Poppler (`pdftoppm` or `pypdfium2`)** are installed locally, `verify` renders high-DPI slide PNGs and side-by-side comparison sheets for mandatory visual inspection and rework.
   - If rendering binaries are absent, **never silently download installers/fonts from the internet and never fabricate synthetic preview images**—`verify` runs all **6 static OOXML & geometry gate groups**, publishes `--final` atomically (`verificationMode: "code-gates-only"`, `visualVerified: false`), and you must state clearly on the first line of your delivery summary that headless visual rendering was not executed (and accurately report any `warnings`).

## 2. Campaign/Consulting Strategy & Selection Engine 2.0 (Details in `references/selection-rules.md`)

**Never search blindly before structuring the brief, never write raw ad-hoc SQL bypassing isomorphic scoring, and never skip `batch-search` to hand-draw offline layouts unless offline / `YUANMOU_OFFLINE=1` / `batch-search` fails / user declines templates:**

1. **Brief Pre-Flight & Strategic Framing**:
   - When starting from a one-sentence topic or raw notes, structure a MECE, conclusion-first (`Action Title`) slide plan in the **user's target language** (never invent fake client results).
   - Lock deck-level parameters upfront: `deliveryMode` (`presenting` vs `reading`), **decoupled `coverTone` (`dark`/`photo`/`light`) vs `bodyTone` (default `light` unless full dark keynote)**, and `copyPolicy` (`distill` layout-first concise rewriting for pitches/launches/reviews vs `preserve` high-retention density for execution manuals, event rundowns, and ablation tables—proactively split overloaded multi-structure slides).
   - Drive `provider_cli.mjs` primarily via **English `ortho_v3` structural enums**: `archetype` (16 cross-industry archetypes in `references/selection-rules.md`), `capacityTier` (`headline | compact | rich | tabular`), `tone` (`dark | light | photo | any`), `diagramFamily`, `hasChart`, and `hasTable`. English `--purpose` and `--keywords` aliases (e.g., `campaign`, `insight`, `case study`, `kol`, `seeding`, `gtm`, `bar`, `donut`, `funnel`) are also natively mapped without cross-language score penalties.
   - **Marketing Showcase vs Cross-Domain Executive Routing**: For IMC campaigns, creator/KOL seeding, brand lookbooks, and visual portfolios, keep `crossDomain: false` or pass `allowSceneSpecific: true` to unlock creator/social mockup and editorial lookbook slides; for B2B, executive, research, or non-social workflows, pass `crossDomain: true` to prioritize `universal` skeletons while isolating platform-specific screenshot walls.
   - **Library Thumbnails Are Phase-1 Structural Skeletons**: Sample Chinese text or placeholder imagery visible on library preview thumbnails represents **layout geometry and slot topology only**—all copy, fonts, and brand chrome are cleanly replaced in the user's target language during Phase 1 -> Phase 2!
2. **Two-Tier Selection Workflow & `deck_blueprint.json` Handoff**:
   - **Interactive Selection Board (Default Standard Route — Mandatory Left-Side Source Context)**: Outputs a `<20KB` lightweight HTML board (`selection_board.html`, auto-localized to EN/ZH UI from `pages.json`; add `--portable` when sharing externally). For `>12`-slide decks, shortlist 3 anchor slides first to align tone before batching the rest. **Every page in `pages.json` MUST supply left-side source context**: pass `sourceImagePath` (rendered slide PNG) when the input is `.pptx`/`.pdf`, or `sourceMarkdown` / `sourceMarkdownFile` when starting from docs/notes/one-sentence outlines (if `missingSourcePages` is non-empty, populate and regenerate). **When working from an outline with unknown image count, omit `targetImages`** so candidates surface freely with `Img N` badges for user choice. Wait for user confirmation before Phase-1 redraw.
   - **Silent Auto-Pick (`--auto-pick`, Explicit Opt-In Only)**: Only when the user explicitly says *"don't make me pick, choose layouts and build directly"*, run `--auto-pick --blueprint ./work/deck_blueprint.json` (`<0.3s` global de-duplication + `L1/L2/L3` `chromeAction`). If any slide returns `fallbackRecommended: true`, synthesize it cleanly via `references/offline-layout-patterns.md`.

```bash
# Full-deck lookup by filename (<10ms on local full DB) -> inspect outline & selected page previews
node "<SKILL_DIR>/scripts/provider_cli.mjs" search-decks --keywords "launch" --exclude-keywords "recap" --limit 15
node "<SKILL_DIR>/scripts/provider_cli.mjs" deck-outline --deck <deckId_or_name> --pages "1,2,5-8" --fetch-previews --out ./work/deck_preview.html

# Default interactive selection board (~15KB hard-linked assets; add --portable for standalone HTML)
node "<SKILL_DIR>/scripts/provider_cli.mjs" batch-search --plan ./pages.json --out ./work/selection_board.html --limit 3

# Silent auto-pick (ONLY when user explicitly requests skipping manual board selection)
node "<SKILL_DIR>/scripts/provider_cli.mjs" batch-search --plan ./pages.json --auto-pick --blueprint ./work/deck_blueprint.json

# Targeted single-slide query via English ortho_v3 structural enums & aliases
node "<SKILL_DIR>/scripts/provider_cli.mjs" search-slides --archetype message_house --capacity compact --purpose strategy --cross-domain --limit 4
```

## 3. Unified Execution Channels & Two-Stage Hard-Decoupled Pipeline

### Channel A: Lossless Legacy `.pptx` In-Place Surgery & Cross-Deck Splicing
- **Full In-Place Surgery**: `inspectTemplateDeck` (extract anchors) -> `validateTemplatePlan` -> `prepareStarterDeck` (lossless slide subsetting & orphaned media stripping) -> `.text.set()` / `.text.replace()` (style-preserving text swap) + `.replace({ path, fit: "cover" })` (mask-preserving image swap) + `.recolor()` + `.setNotes()` -> `auditTemplateFidelity`.
- **Hybrid Partial Retention + Rebuilt Slides**: Use **`assembleDeck({ base, sources, slides })`** (or `deck_cli.mjs assemble`) to retain untouched original `.pptx` slides as raw OOXML alongside newly verified `masters.pptx` slides in a single presentation before Phase-2 slot filling.

### Channel B: 1:1 Reference Image / Screenshot / PDF / Library Replica (**Two-Stage Hard Decoupling — Never Merge Into One Step!**)

Whenever replicating layouts from reference images, screenshots, PDFs, or selected library blueprints, **physically separate execution into two stages—never guess coordinates while stuffing business copy in a single pass**:

1. **Phase 1 · Pure Layout Skeleton Replica & Master Sign-Off (Zero Business Copy)**:
   - **Vector / Mixed / PNG-Heavy PDF Direct Master Compiler (`pdf-to-master` First)**: When the reference is a `.pdf`, run **`deck_cli.mjs pdf-to-master --pdf ./template.pdf [--pages "1-8,13"] [--target-lang en|zh] --out ./work/phase1`** (extracts all pages when `--pages` is omitted). It handles three modes automatically: ① `vector_compiled` -> compiles clean vector/hybrid pages (true content-stream Z-order, hollow dashed/solid border recovery, open stroke paths, merged multi-line paragraphs, micro-container fusion, rotated `slot:spine_*`, and vector `clips`) directly into `masters.pptx`; ② `mixed_split` -> compiles clean vector pages into `masters_vector.pptx` + `vector_refs/`, routes `raster` and `png_heavy_diagram` pages (where PPT/WPS baked gradient wings/shadows into overlapping PNGs) into `rebuild_manifest.json` + `rebuild_refs/`, and emits a ready-to-run `assemble_plan.json`—**always keep `masters_vector.pptx` intact, rebuild ONLY the manifest pages in 3–4 slide batches, then merge via `deck_cli.mjs assemble`**; ③ `fallback_to_bitmap` -> exports `master_refs/` and `pdf_master_spec.json` coordinate/color rulers cleanly without fake empty shells. **Rotation sign convention**: `rotation > 0` is clockwise right-tilt (`\`), `rotation < 0` is counter-clockwise left-tilt (`/`); compute child coordinates inside rotated frames via `placeInRotatedFrame(parentBox, localChild)`.
   - **Long-Deck Batched Construction (`>8` Slides) & Native Diagram Fidelity**: For decks exceeding `8` slides, build and `verify-master` Phase-1 skeletons in **3–4 slide batches** using per-slide layout modules—header/footer chrome may be shared, **never abstract heterogeneous diagram slides into one generic card/table factory** (blocked even in `code-gates-only` mode by `template_collapse_detected`). Always draw funnels, coordinate axes, triangles, bubbles, arrows, return loops, and layered cards as native editable OOXML shapes/connectors (`<a:gradFill>` linear/radial gradients + `shadow`). For same-palette reference decks, text-free, non-photo alpha-masked (`smask`) soft-glow or 3D lighting accents that cannot be approximated with `<a:gradFill>` may be isolated in Phase 1 as `decor:fx_*` (strictly zero text, zero foreign logos, zero client screenshots—never use this to skip Phase 1 or fake editable charts/tables).
   - **Semantic Naming Contract (`slot:*` vs `decor:*`, Target-Language Neutral Placeholders)**: Name every replaceable text/image element `slot:*` (e.g., `slot:hero_img`, `slot:title`, `slot:spine_1`; fixed structural labels use `slot:fixed_*`). **Fill Phase-1 text slots strictly with neutral placeholders matching the target language's script & width** (e.g., `"Right Card Headline Placeholder"` for EN, `"右卡标题占位"` for ZH)—**never leak real business numbers or conclusions into `masters.pptx`** (which triggers `unchanged_slot_leak` or contradictory metrics). Use `makeNeutralPlaceholderPng()` for unfilled `<p:pic>` slots (never replace photo slots with colored boxes). Name background watermarks, strikethroughs, and decorative rings `decor:*`. Draw header/footer chrome **after** foreground photos; pass explicit `viewBox: [minX, minY, w, h]` for non-zero-origin `svgPath` vectors.
   - **Missing-Image Source Check (Mandatory After Layout Selection & Before Phase 1)**: Audit required photo slots vs user-supplied assets. **If photos are missing (or the user only supplied dark-mode web screenshots for a light editorial master), pause and ask the user how to source visuals** with 4 explicit options: ① User provides local photo/asset paths ② AI-generated illustrative visuals (explicitly labeled as non-factual) ③ User-designated site/asset library (never scrape stock sites blindly with raw `curl/urllib` hitting 403s) ④ Switch to low/zero-image layouts or keep clean `makeNeutralPlaceholderPng()` `<p:pic>` slots. **Even if an approved image source fails, obtain user consent before switching sources!** Never slap raw dark-mode screenshots with black dead bands or clipped bottom lines onto light masters without cropping/framing.
   - **Master Hard Gate (`verify-master`)**: Run `deck_cli.mjs verify-master --pptx ./work/masters.pptx --ref-dir ./work/master_refs --out ./work/qa_master` to enforce `slotContractPassed`, `photoSlotAuditPassed`, `angleAuditPassed` (`<5°` tilt delta), and `structuralCollapsePassed` (works even without LibreOffice via Pillow reference diversity + pure-OOXML geometry audit), generating side-by-side `compare_batch_*.jpg` + `master_compare.pdf` and signing **`master_verified.json`** (`masterSha256`). Inspect `compare_batch_*.jpg` batch-by-batch until 1:1 geometric lock is achieved before entering Phase 2 (pass `--xray` only when fine-tuning complex curves).
2. **Phase 2 · Strict In-Place Slot Population on Locked Master**:
   - Clone the verified `./work/masters.pptx` (plus any kept original `.pptx` slides) via **`assembleDeck()`**, mutating **only** named slots via **`slide.getSlot("slot:...")` -> `.text.set()` / `.replace({ path, fit: "cover" })` / `slide.recolor(colorMap)` / `slide.setNotes("...")`**.
   - **Bidirectional Slot-Fitted Copy & Clean Empty Photo Slots**: Once a layout is chosen, **adapt copy length bidirectionally to each slot's geometric budget**—distill overloaded drafts concisely, and expand sparse one-liners with structured non-fabricated takeaways so line count and whitespace match the master's rhythm (never delete photo slots, distort aspect ratios, or alter column counts/angles to fit raw text). If the user opts not to supply extra photos, place real photos in primary hero slots and leave remaining `<p:pic>` slots with `makeNeutralPlaceholderPng()` (preserving masks/rounded corners/rotations for one-click right-click `"Change Picture"` replacement).
   - Pass **`--master ./work/masters.pptx --master-map ...`** to `deck_cli.mjs verify` to cryptographically verify `master_verified.json` (`passed: true` + `masterSha256`) and enforce `auditMasterSlotIntegrity` (`unchanged_slot_leak`, photo slot count, geometry, and rotation lock).

### Channel C: Cross-Lingual Deck Adaptation & Brand Spec Transfer (`ZH ↔ EN`)

Use `@yuanmou/pptx-kit`'s native design-spec extractor and Stage-1 pre-lock geometry reflow whenever converting a Chinese `.pptx`/PDF into a style-consistent English `.pptx` (or adapting `EN -> ZH`):

1. **Step 1 · Extract Deterministic Design Spec (`extract-spec`)**:
   ```bash
   node "<SKILL_DIR>/scripts/deck_cli.mjs" extract-spec --source ./source_zh.pptx --target-lang en --out ./work/design_spec.json
   ```
   Outputs `design_spec.json` containing: `palette` (resolved theme `<a:clrScheme>` + empirical surface/accent/chart hexes), `typography` (role-mapped `pt` scale with `0.85×` CJK->EN step-down clamped `>=12pt` body / `>=10pt` micro-badge, `1.18` EN line spacing, `en-US` proofing `lang`, and `{ latinFont, eaFont }` pair), `chromeAndGrid`, per-shape `slotContracts[]` (`maxWordsEn`, `maxCharsZh`, and `verticalReflow` hints), and `imageAudit[]` (`<p:pic>` classification).
2. **Step 2 · Choose Mode C1 vs Mode C2**:
   - **Mode C1 · Same-Deck Cross-Lingual Localization (`ZH .pptx/PDF -> EN .pptx`)**:
     - Run Stage-1 pre-lock geometry reflow **before** locking `master_verified.json`: pass `{ targetLang: "en", latinFont: "Calibri", eaFont: "PingFang SC" }` to `prepareStarterDeck(...)` (or call `deck.adaptForLanguage({ targetLang: "en" })` / `deck_cli.mjs pdf-to-master --target-lang en`), automatically converting CJK vertical `<a:bodyPr vert="eaVert"/>` and 1-char vertical stacks into Western `vert="vert270"` spines or horizontal pills, stepping down display/chip `pt` sizes, tightening line spacing, and expanding ultra-tight 2–4 char CJK chips into verified adjacent whitespace.
     - Review `design_spec.json` `imageAudit[]`: keep `photo_or_asset_keep` photography intact; for `possible_ui_screenshot_or_baked_kv_review` (baked Chinese KV typography, stickers, or domestic app screenshots), ask the user whether to swap with localized English UI assets, keep as reference, or rebuild headlines as native OOXML text so untranslated Chinese pixels never leak silently.
     - Populate translated copy strictly within each slot's `slotContracts[].maxWordsEn` budget (avoiding unbroken long words in narrow pills/circles/diamonds so `narrow_shape_word_clip` stays green).
   - **Mode C2 · Cross-Lingual Brand Style Transfer (`ZH Brand Deck -> New-Topic EN Pitch Deck`, or `EN -> ZH`)**:
     - Extract `design_spec.json` from the reference brand deck, clone its cleanest structural slides via `assembleDeck()` (or pair with `universal` layouts from `batch-search`), apply the extracted `palette`, `typography` scale, and `chromeAndGrid` rules, and populate new target-language pitch content in Phase 2.

## 4. Copy Fidelity & Anti-Slop Rules

- **Strict Data Integrity**: Never fabricate metrics or disguise targets/estimates as achieved results; preserve exact metric names, figures, and time periods from source materials. Place missing figures in delivery notes—**never write `[TBD]`, `TBD`, `TODO`, `Lorem ipsum`, `XXX%`, or `[待补充]` onto slides** (`client_placeholder_leak`).
- **Bilingual Anti-Slop Lexicon (`--anti-slop fail`)**:
  - **English (enforced by `finalizer.mjs` `slop_not_x_but_y_en` + `slop_jargon_en`)**: When generating English decks, strictly ban the `"not just/merely/only X, but also/rather Y"` contrast cliché and the buzzwords `"game-changer"`, `"paradigm shift"`, `"synergistic ecosystem"`, `"unlock new horizons"`, `"unlock seamless"`, `"delve into"`, `"rich tapestry"`, `"testament to the"`, and `"in today's fast-paced world"`, plus repeated double em-dashes in one paragraph and fake inline dot chains (`A • B • C`).
  - **Chinese (enforced by `finalizer.mjs` `CHINESE_AI_SLOP_PATTERNS`)**: When generating Chinese decks, strictly ban `不是…而是…`, `深度赋能`, `全面赋能`, `双向赋能`, `生态闭环`, `闭环生态`, `核心抓手`, `打出组合拳`, `底层逻辑重构`, `开启新篇章`, `重塑新格局`, repeated `——…——` in one paragraph, inline `A • B • C` dot chains, and `[待补充]` / `【待补充】` / `待补数据`.
- **Action Titles & Readability Floor**: Lead content slides with a conclusion-first Action Title; keep **body and table cell text `>=12pt`** (`<9pt` fails gate, `9–11.9pt` warns)—trim wordiness or split slides rather than shrinking fonts.

## 5. Environment Probe, Version Notice & One-Command Final QA (`verify`)

Run `node "<SKILL_DIR>/scripts/deck_cli.mjs" check-env` before building to probe local rendering tools and version status (24h cache, 1.5s silent timeout, zero error offline; if `update.available === true`, do **not** interrupt the task—simply append a one-line update note at the end of final delivery).

`verify` runs all **6 automated gate groups** (including `--master` SHA-256 verification and `auditMasterSlotIntegrity`) and atomically writes `--final` (archiving prior versions to `history/`):

```bash
# Cross-lingual spec extraction (ZH .pptx/PDF -> EN design_spec.json with slot word budgets & image audit)
node "<SKILL_DIR>/scripts/deck_cli.mjs" extract-spec --source ./zh_brand.pptx --target-lang en --out ./work/design_spec.json

# Phase 1 (Vector/hybrid PDF preferred; add --target-lang en when adapting a Chinese PDF to English)
node "<SKILL_DIR>/scripts/deck_cli.mjs" pdf-to-master --pdf ./template.pdf --pages "1-8,13" --target-lang en --out ./work/phase1
node "<SKILL_DIR>/scripts/deck_cli.mjs" verify-master --pptx ./work/phase1/masters.pptx --ref-dir ./work/phase1/master_refs \
  --out ./work/phase1/qa_master --pdf ./work/phase1/master_compare.pdf

# Phase 1 (Bitmap/screenshot coordinate grid & primary tilt measurement)
node "<SKILL_DIR>/scripts/deck_cli.mjs" inspect-ref --ref ./ref_page.png --out ./work/ref_m1

# Phase 2: Final verification & atomic publish from locked master (auto-archives prior output to history/)
node "<SKILL_DIR>/scripts/deck_cli.mjs" verify --pptx ./work/candidate.pptx --final ./output/final.pptx \
  --master ./work/phase1/masters.pptx --master-map "2:1,3:2,4:3" \
  --out ./work/qa --ref-dir ./refs --pdf ./output/qa_compare.pdf --anti-slop fail
```

1. **Batched High-Res Visual Inspection (`visualVerified: true`)**: Never rely solely on thumbnail contact sheets, and **never load more than 2 `compare_batch_*.jpg` files (`<=8` slides) in a single turn**. Cross-check `diff.angleMismatches`, `warnings` (`widow_orphan_line`, `narrow_shape_word_clip`), and rendered pairs for: ① exact tilt direction & angle (`<5°`) with zero child drift ② zero text/header/footer occlusion behind foreground photos or device frames ③ internal numeric consistency between titles and callouts ④ zero word clipping or single-char orphans inside narrow pills/circles/diamonds ⑤ clean screenshot framing with zero black dead zones or sliced bottom text. Fix defects in `./work/candidate.pptx` and re-run `verify`.
2. **Honest Offline Fallback (`verificationMode: "code-gates-only"`)**: Deliver the gate-verified `.pptx`, state on line 1 that headless visual rendering was skipped due to missing local `LibreOffice/Poppler`, surface `installHint` on desktop environments, and report any `warnings` transparently.

## 6. `@yuanmou/pptx-kit` Zero-Source-Read API Cheat Sheet (`px` 1280×720 · `fontSize` defaults to `pt`)

> **Units**: `position / left / top / width / height / borderRadius / insets` use `px` on a `1280×720` canvas; **`fontSize / spaceBefore / spaceAfter` numeric values default to `pt`** (`14` = `14pt`; explicit `"24px"` = `18pt`). Import portably via `pathToFileURL`:

```js
import path from "node:path";
import { pathToFileURL } from "node:url";
const {
  Presentation, assembleDeck, extractDesignSpec, prepareStarterDeck,
  auditMasterSlotIntegrity, finalizeDeck, makeBulletList, makeNeutralPlaceholderPng,
  fr, fixed, placeInRotatedFrame, buildRoundedTrapezoidPath, buildPolylineStrokeCommands,
  createBrushPng, applyAlphaMaskToImage,
} = await import(pathToFileURL(path.resolve("<SKILL_DIR>/scripts/kit.mjs")).href);

// Dual-script font pairing + explicit proofing locale ("en-US" for English decks, "zh-CN" for Chinese decks)
const deck = Presentation.create({
  title: "Q3 Global Launch & IMC Pitch",
  latinFont: "Calibri",
  eaFont: "PingFang SC", // or "Microsoft YaHei" on Windows
  lang: "en-US",
});
const s = deck.slides.add({ background: "#FFFFFF" });

// 1) Full-bleed hero photo + translucent dark scrim + hollow outer frame (inner elements placed at independent coords!)
s.images.add({ path: "./hero.jpg", position: { left: 0, top: 0, width: 1280, height: 720 }, fit: "cover" });
s.shapes.add({ name: "decor:scrim", geometry: "rect", position: { left: 0, top: 0, width: 1280, height: 720 }, fill: { color: "#0B1120", opacity: 0.48 }, line: { fill: "none" } });
s.shapes.add({ name: "decor:frame", geometry: "rect", position: { left: 64, top: 140, width: 1152, height: 440 }, fill: "none", line: { fill: "#FFFFFF", width: 4 } });
s.shapes.add({ name: "slot:eyebrow", geometry: "textbox", position: { left: 120, top: 190, width: 480, height: 36 }, text: "2026 GLOBAL PRODUCT LAUNCH", textStyle: { fontSize: 15, bold: true, color: "#E2E8F0" } });
s.shapes.add({ name: "slot:hero_title", geometry: "textbox", position: { left: 120, top: 250, width: 1040, height: 240 }, text: "Sound Engineered\nLike Architecture", textStyle: { fontSize: 60, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" } });

// 2) Reference-replica & explicit creative campaign mask helpers ONLY (NEVER add unrequested ink brushes/stamps on standard tech/executive slides)
await applyAlphaMaskToImage({ imagePath: "./p1.jpg", refMaskPath: "./refs/p1_ref.png", refCrop: [120, 160, 280, 320], width: 400, height: 460, outPath: "./work/p1_refmask.png" });
await applyAlphaMaskToImage({ imagePath: "./p2.jpg", strokes: [{ from: [0.22, 0.08], to: [0.46, 0.72], width: 0.44 }, { from: [0.54, 0.26], to: [0.78, 0.92], width: 0.44 }], width: 400, height: 600, outPath: "./work/p2_twin_brush.png" });
await createBrushPng({ preset: "ink-circle-solid", color: "#C82829", width: 360, height: 360, outPath: "./work/stamp_solid.png" });
s.images.add({ path: "./p3.jpg", geometry: "diamond", position: { left: 120, top: 180, width: 240, height: 240 }, fit: "cover", line: { fill: "#E85D04", width: 3 } });

// 3) Neutral <p:pic> placeholder slots (one-click "Change Picture" ready) & rotated parent-child coordinate math (+deg = CW \, -deg = CCW /)
await makeNeutralPlaceholderPng("./work/ph_slot.png", 332, 516, { masked: true });
const phoneBox = { left: 112, top: 214, width: 332, height: 516, rotation: 12 };
s.images.add({ name: "slot:phone_img", path: "./p1.jpg", geometry: "roundRect", borderRadius: 34, ...phoneBox, fit: "cover", line: { fill: "#FFFFFF", width: 10 } });
s.shapes.add({ name: "decor:speaker_notch", geometry: "roundRect", borderRadius: 8, ...placeInRotatedFrame(phoneBox, { left: 110, top: 14, width: 112, height: 14 }), fill: "#FFFFFF", line: { fill: "none" } });

// Phase 2 / Cross-deck splicing: keep orig P01/P20 raw XML + clone verified masters.pptx -> in-place slot fill & speaker notes
const deck2 = await assembleDeck({ base: "./orig.pptx", sources: { orig: "./orig.pptx", masters: "./work/masters.pptx" }, slides: [{ from: "orig", slide: 1 }, { from: "masters", slide: 1 }, { from: "orig", slide: 20 }] });
const s2 = deck2.slides.getItem(1);
s2.recolor({ "#E63946": "#0F3A7D" });
s2.getSlot("slot:phone_img").replace({ path: "./new_photo.jpg", fit: "cover" });
s2.setNotes("Speaker Cues:\n1. Lead with Q3 ROAS lift before breaking down creator tiers.");

// 4) Native diagram presets (55+ OOXML shapes: trapezoid, funnel, chevron, triangle, ellipse, donut, blockArc, cube, rightArrow, upArrow, downArrow, leftRightArrow, uturnArrow, bentArrow), gradients, open arrowed svgPath polylines, connectors, tables & embedded-.xlsx charts
s.shapes.add({ name: "slot:funnel_l1", customPaths: [buildRoundedTrapezoidPath({ width: 320, height: 52, topInset: 0, bottomInset: 26, radius: 10 })], left: 80, top: 200, width: 320, height: 52, fill: "linear-gradient(90deg, #FF2442, #FF758F)", shadow: "shadow-sm", text: "Awareness Tier", textStyle: { fontSize: 14, bold: true, color: "#FFFFFF", alignment: "center" } });
s.shapes.add({ name: "decor:soft_halo", geometry: "ellipse", left: 60, top: 140, width: 360, height: 360, fill: { type: "radial", stops: [{ offset: 0, color: "#FF4C6C", opacity: 0.32 }, { offset: 1, color: "#FF4C6C", opacity: 0 }] }, line: { fill: "none" } });
s.shapes.add({ name: "decor:return_loop", svgPath: "M 0 0 L 0 42 L 260 42 L 260 6", viewBox: [0, 0, 260, 42], left: 120, top: 480, width: 260, height: 42, fill: "none", line: { color: "#E85D04", width: 2, style: "dashed", tail: { type: "triangle", width: "med", length: "med" } } });
s.shapes.add({ name: "decor:flow_link", geometry: "connector", kind: "straight", startPoint: { x: 260, y: 300 }, endPoint: { x: 640, y: 300 }, line: { color: "#E85D04", width: 2, style: "dashed" }, tail: { type: "triangle", width: "med", length: "med" } });
s.tables.add({ position: { left: 520, top: 200, width: 696, height: 280 }, columnTracks: [fixed(120), fr(1), fr(1)], values: [["Channel", "Baseline", "Target"], ["Creator Seeding", "2.1%", "3.8%"]], totalRow: false });
s.charts.add("bar", { position: { left: 64, top: 200, width: 560, height: 340 }, title: "Quarterly Reach (M)", lang: "en-US", categories: ["Q1", "Q2", "Q3"], series: [{ name: "Impressions", values: [120, 185, 240], fill: "#0F3A7D" }] });
await deck.save("./work/candidate.pptx"); // Save candidate to ./work/, then run deck_cli.mjs verify to gate-check, archive history/, and output diff PDF
```
