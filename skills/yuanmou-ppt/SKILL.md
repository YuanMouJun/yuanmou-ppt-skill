---
name: yuanmou-ppt
version: 0.9.3
description: All-in-One Editable PPTX Generator, 1:1 Screenshot/PDF Layout Replica & Cross-Lingual (ZH↔EN) Deck Skill — purpose-built for Marketing Campaigns (IMC), Brand Strategy, Product Launches (GTM), Agency Pitch Decks, and Data-Driven Business Presentations. Powered by zero-dependency native ECMA-376 OOXML engine @yuanmou/pptx-kit with 13,000+ 4A commercial & campaign layouts, two-stage 1:1 vector redraw, lossless .pptx template surgery, style-preserving cross-lingual reflow, embedded .xlsx spreadsheet charts, and 6 automated QA gate groups for coding agents.
---

# Yuanmou PPT Skill (`@yuanmou/pptx-kit`)

> **Core Contract**:
> - **100% Native Editable ECMA-376 OOXML & Zero-Bypass Gate Integrity**: Build all text, shapes, masks, `<a:tbl>` tables, speaker notes (`slide.setNotes()`), and embedded-`.xlsx` charts (`s.charts.add`) via `<SKILL_DIR>/scripts/{kit,deck_cli,provider_cli}.mjs`. Never paste full/tiled screenshots as fake slides, never use `python-pptx` or ad-hoc ZIP hacks, and **never bypass `deck_cli.mjs verify` failures by forging `.validation.json`, hand-copying `_backup_*`, or invoking `vision_kernel.py build-pdf` directly**—fix every `fail` and re-run `deck_cli.mjs verify` (`audit-receipt` verifies authenticity). Never edit `<SKILL_DIR>` except via `deck_cli.mjs update` upon explicit user request.
> - **Art Direction & Language**: Match reference `L3` geometry 1:1 while stripping foreign `L1` logos; never add unrequested ink brushes/borders to clean executive/tech slides. Match all copy, charts, notes, and Phase-1 neutral placeholders to the user's target language with dual-script font pairing (`latinFont` + `eaFont`).
> - **100% Local-First & Zero-LibreOffice Native Visual Engine**: All compilation and QA run locally with zero upload of user files, and **no LibreOffice/Poppler install is required**. Never silently download installers/fonts or fabricate preview renders: ① **Default Primary Engine (`ooxml-preview`)** uses the built-in pure-Python OOXML renderer (`ooxml_renderer.py`, needing only Python `Pillow`) for ~0.15s/slide visual QA (3-layer `slideMaster → slideLayout → slide` inheritance, `.emf` vector logos, cached installed fonts, `<a:outerShdw>` drop shadows, combo/stacked/pie charts, and all edge/photo/collision gates); ② pass `--engine libreoffice` only when optional LibreOffice rendering is explicitly requested; ③ when neither Python `Pillow` nor LibreOffice is present, `verify` runs pure-Node 64×36 spatial layout audit + 6 static gates (`node-layout-audit` / `code-gates-only`, `visualVerified: false`)—state this on line 1 with `installHint` and `warnings`. Read `references/offline-layout-patterns.md` only when offline, `YUANMOU_OFFLINE=1`, `batch-search` fails/`fallbackRecommended: true`, or user declines templates.

## 0. Task Routing

| User Request | Route |
| :--- | :--- |
| Check / upgrade skill | `node "<SKILL_DIR>/scripts/deck_cli.mjs" check-update` or `update`. |
| Markdown / text outline only | Write MECE Action-Title `.md` complying with §4; **do not compile `.pptx`**. |
| Full in-place `.pptx` surgery | **Channel A** (`inspectTemplateDeck -> validateTemplatePlan -> prepareStarterDeck -> in-place edits -> auditTemplateFidelity`). |
| Cross-lingual adaptation (`ZH ↔ EN`) | Read [`references/cross-lingual.md`](./references/cross-lingual.md) (`extract-spec`, Mode C1/C2, `adaptForLanguage`). |
| Reuse a complete template deck | `provider_cli.mjs search-decks` -> `deck-outline --fetch-previews`; if unsupported/empty, inform user before switching to single-slide mixing. |
| 1:1 replica from ref image/PDF (with or without a user-provided `.pptx` master template) | Skip library search -> **Channel B · Strict Two-Stage Hard Decoupling** (Phase 1 pure 1:1 skeleton -> Phase 2 user-template shell/theme colors + slot fill). |
| Topic / raw brief -> full `.pptx` | **§2** (MECE outline + `batch-search` -> default interactive `selection_board.html` -> missing-image check) -> **Channel B**. Use `--auto-pick` only on explicit opt-out. |

## 1. Core Engineering Invariants

1. **Single-Shape Micro-Nodes vs Multi-Element Cards**: Put `fill / line / text / textStyle` on **one `<p:sp>`** for buttons, pills, badges, and flowchart nodes (never overlay a 1:1 transparent textbox on an empty painted box). Inside large hollow frames (`fill: "none"`) or multi-element cards (e.g., giant KPI + caption), place distinct text elements at independent coordinates—never pad with blank lines.
2. **Z-Order, Lists & Clean Visuals**: Draw `background -> photo -> foreground text/chrome`; use translucent scrims (`opacity`) over full-bleed photos. Put table text in `<a:tbl>` cells; use `makeBulletList(items, style)` (**returns paragraph array `[...]`**) instead of literal `"• "`; never align with 4+ spaces; never fake icons with Emoji/punctuation (`☀ / ▶ / 《`) or forms with `[ Name ]`; keep labels concise in narrow shapes (`0.50×` diamond, `0.707×` circle).
3. **Isolation & History**: Never mutate read-only sources (`verify --readonly-source`) or scavenge discarded workdirs on redos. Keep scripts and intermediates in `./work/` or `./scratch/`. Always publish via `deck_cli.mjs verify --final <out.pptx> --pdf <compare.pdf>` (auto-archives previous versions to `history/`).

## 2. Strategy & Selection Engine (Details in [`references/selection-rules.md`](./references/selection-rules.md))

Never search blindly, write raw SQL, or skip `batch-search` while online. Plan a MECE Action-Title outline first, locking `deliveryMode`, decoupled `coverTone`/`bodyTone`, `copyPolicy` (`distill`/`preserve`), and 3D orthogonal coordinates (`intent` × `pageRole` × `archetype`; `crossDomain: true` for B2B/executive, `allowSceneSpecific: true` for creator/lookbook):

- **Interactive Board (Default)**: Generate `<20KB` `selection_board.html` (`--portable` for sharing; shortlist 3 anchor slides first if `>12` slides; for local PDF/PPTX references + official `.pptx` template, use `deck_cli.mjs local-board --tpl <tpl.pptx> --plan <local_plan.json> --out <board.html>` which auto-locks cover/TOC/divider/closing anchor pages to `tpl` clones). **Every page in `pages.json` MUST pass left-side context** (`sourceImagePath` for `.pptx`/`.pdf`, `sourceMarkdown`/`sourceMarkdownFile` for docs/outlines; omit `targetImages` when image count is open). Wait for confirmation before Phase 1.
- **Silent Auto-Pick (`--auto-pick`)**: Only when user explicitly opts out of selecting layouts.

```bash
node "<SKILL_DIR>/scripts/provider_cli.mjs" search-decks --keywords "launch" --limit 15
node "<SKILL_DIR>/scripts/provider_cli.mjs" batch-search --plan ./pages.json --out ./work/selection_board.html --limit 3
node "<SKILL_DIR>/scripts/provider_cli.mjs" search-slides --archetype message_house --capacity compact --purpose strategy --cross-domain --limit 4
```

## 3. Execution Channels & Strict Two-Stage Hard Decoupling

### Channel A: Lossless Existing `.pptx` Surgery
`inspectTemplateDeck` -> `validateTemplatePlan` -> `prepareStarterDeck` -> `.text.set()` / `.text.replace()` + `.replace({ path, fit: "cover" })` + `.recolor()` + `.setNotes()` -> `auditTemplateFidelity`.

### Channel B: 1:1 Reference / PDF / Library Replica (**Never Merge Phase 1 & Phase 2!**)

Keep **Phase 1 (pure 1:1 layout skeleton)** strictly decoupled from **Phase 2 (user-provided `.pptx` master template shell, brand theme colors & business copy)**—mixing template chrome, recoloring, or business prose into Phase 1 causes models to abandon reference geometry for generic `roundRect` boxes.

> **Long-Deck Dual-Track Sharding (`>=8` slides — mandatory anti-collapse protocol)**: Never write one monolithic 15–30 slide build script in a single shot! First lock `work/deck_contract.json` (brand palette, dual-script fonts, user template shell, cross-slide metric sheet), then split into **4–5 slide shards** (`work/batches/batch_0k.pptx`): ① **if the host supports subagents**, dispatch independent parallel subagents per 4–5 slide shard (each shard completes `Phase 1 verify-master -> Phase 2 fill -> verify` with `0 fail` and preserved gradients/shadows); ② **if single-agent (no subagent tool)**, build & pass `verify-master -> verify` (`0 fail`) strictly **one 4–5 slide shard at a time** before starting the next shard. Finally merge all passed shards losslessly via `deck_cli.mjs assemble` and run final `deck_cli.mjs verify`.

#### Phase 1 · Pure 1:1 Layout Skeleton & Master Sign-Off (Zero Business Copy, Zero Shell/Recolor Mixing)
1. **Extract Vector Skeletons or Measure Coordinates First**:
   - **PDF Reference**: Run `deck_cli.mjs pdf-to-master --pdf ./ref.pdf [--pages "1-8,13"] --out ./work/phase1`. Clean vector pages compile directly to `masters.pptx` (or `masters_vector.pptx` in `mixed_split` mode); raster and `png_heavy_diagram` pages export `rebuild_refs/` + **`rebuild_grids/` (`1280×720` 100px ruler grids)**. Keep compiled vector slides intact and rebuild only non-vector pages.
   - **Image / Screenshot Reference**: Run `deck_cli.mjs inspect-ref --ref ./ref.png [--crops "c1:x,y,w,h"] --out ./work/ref_m1` (or `--ref-dir ./refs --out ./work/ref_grids`) to read exact `1280×720` coordinates, colors, **`gradientHint.css` (exact gradient angle & start→end hexes for cards/circles)**, and tilt angles before coding.
2. **Build in 3–4 Slide Batches Using 4 Visual Composition Archetypes**:
   - **Full-Bleed + Scrim + Hollow Frame**: Full-bleed photo + translucent scrim (`opacity`) + hollow frame with independent inner coordinates; never hide photos under 100% opaque blocks.
   - **Structured Diagrams & Non-Rect Geometry**: Draw real topologies—funnels/trapezoids (`buildRoundedTrapezoidPath`), triangles, concentric/quadrant circles (`ellipse`, `donut`, `blockArc`), chevrons, scatter bubbles on axes, dashed/arrowed return loops (`svgPath` + `viewBox`), linear/radial `<a:gradFill>`, and subtle `shadow`—**never flatten diverse diagrams into generic `roundRect` cards**. (Text-free alpha-masked soft-glow layers that cannot be approximated with `<a:gradFill>` may be isolated on same-palette decks as `decor:fx_*`, strictly zero text/logos/screenshots.)
   - **Tilted / Diamond / Masked Frames**: `+deg` = CW right-lean (`\`), `-deg` = CCW left-lean (`/`); compute rotated children with `placeInRotatedFrame`; build photo masks via `applyAlphaMaskToImage` and `createBrushPng` (`ink-circle-solid` vs `ink-circle-ring`).
   - **Analytical Cards, Tables & Charts**: Preserve reference whitespace rhythm, native `<a:tbl>` tables, and embedded-`.xlsx` charts (`s.charts.add`).
3. **Slots & Missing-Image Source Check**:
   - Name replaceable slots `slot:*` (fixed labels `slot:fixed_*`) and decorative layers `decor:*`. Fill Phase-1 text slots strictly with **neutral target-language placeholders matching reference width** (zero real business numbers/conclusions). Keep `<p:pic>` slots via `makeNeutralPlaceholderPng()`.
   - After layout selection (before Phase 1), if photos are missing or dark screenshots clash with light masters, ask user to pick: ① local asset paths ② AI illustrative visuals (labeled non-factual) ③ user-designated asset source (never blindly scrape) ④ low/zero-image layouts or clean `makeNeutralPlaceholderPng()` `<p:pic>` slots. Get consent before switching failed sources.
4. **Master Hard Gate (`verify-master`)**:
   - Run `verify-master --pptx ... --ref-dir ...` (exact 1:1 slide-to-ref count) to sign `master_verified.json` (`masterSha256`, `comparedSlideCount`) and inspect crisp 2-panel `compare_batch_*.jpg` + **`lowestPages`**. Hard floors block layout drift (`edgeSimilarityPct >= 32%` per slide, batch avg `>= 38%`, proportional `<p:pic>` area when `refPhotoTilePct >= 20%`). Normal slides only need 2-panel comparison; re-run manually with **`--xray`** only if `lowestPages` flags `<38%` edge similarity or tilted/masked elements need pixel overlay checks. Never advance to the next batch or Phase 2 while any slide fails `verify-master` (for `>12`-slide decks, keep each 3–4 slide Phase-1 batch strictly isolated from business scripts to prevent drift).

#### Phase 2 · User-Provided Master Template Shell, Brand Theme Colors & Slot Population
1. **Extract Native Template Assets, Assemble Shell & Recolor**:
   - **Never hand-crop logos or chrome from screenshots when a `.pptx` template exists**: run `deck_cli.mjs extract-assets --source ./user_template.pptx --out ./work/template_assets` first to extract deduplicated verbatim vector (`.emf`/`.svg`) & PNG brand logos/backgrounds (`recommendedLogos` in `assets_manifest.json`).
   - Use **`assembleDeck()`** to **clone** untouched cover/TOC/divider/closing slides directly from the user's `.pptx` template (`{ from: "tpl", slide: k }`)—never manually redraw `.pptx` template pages from scratch—and edit only their text/image slots in place.
   - When interior slides must inherit the user-provided `.pptx` template's interior canvas (logo, footer, background chrome) and brand palette, graft the **already-locked Phase-1 interior body** via **`bodyFrom: { from: "masters", slide: k, stripShellNames: [...], bodyTop, bodyBottom, recolor: { "#OLD": "#BRAND" } }`** (or `slide.recolor()`), preserving every `slot:*` coordinate and rotation 1:1.
2. **Slot-Fitted Copy, Speaker Notes & Density Alignment**:
   - Mutate **only** named slots via `slide.getSlot("slot:...")` -> `.text.set()` / `.replace({ path, fit: "cover" })` and put rich details in `slide.setNotes("...")`.
   - Fit copy bidirectionally to each locked slot's visual budget (~250–350 CJK chars / concise bullets on diagram slides; never drop photo slots or distort Phase-1 geometry). **If the source draft averages `>450` CJK chars (`>180` EN words) per slide on diagram layouts, confirm in 1 line before filling**: *concise takeaways on-slide + full script preserved in PowerPoint speaker notes (`setNotes()`).*
   - Always pass `--master ./work/phase1/masters.pptx --master-map "..."` to `verify`.

## 4. Copy Fidelity & Anti-Slop Rules

- **Data Integrity**: Never fabricate metrics or disguise targets as achieved results; preserve exact figures and periods. Never write `[TBD]`, `TBD`, `TODO`, `Lorem ipsum`, `XXX%`, or `[待补充]` onto slides—put missing items in delivery notes.
- **Bilingual Anti-Slop (`--anti-slop fail`)**:
  - **EN**: Ban `"not just/merely/only X, but also/rather Y"`, `"game-changer"`, `"paradigm shift"`, `"synergistic ecosystem"`, `"unlock new horizons"`, `"unlock seamless"`, `"delve into"`, `"rich tapestry"`, `"testament to the"`, `"in today's fast-paced world"`, repeated double em-dashes, `A • B • C`.
  - **ZH**: Ban `不是…而是…`, `深度赋能`, `全面赋能`, `双向赋能`, `生态闭环`, `闭环生态`, `核心抓手`, `打出组合拳`, `底层逻辑重构`, `开启新篇章`, `重塑新格局`, repeated `——…——`, `A • B • C`, `[待补充]`/`【待补充】`/`待补数据`.
- **Action Titles & Readability**: Conclusion-first Action Titles; body & table cells `>=12pt` (`<9pt` fails, `9–11.9pt` warns)—trim or split slides instead of shrinking fonts.

## 5. Environment Probe & Verification CLI (`verify`)

Run `node "<SKILL_DIR>/scripts/deck_cli.mjs" check-env` first (24h cache, 1.5s silent offline timeout; if `update.available === true`, append a 1-line note at final delivery without interrupting).

```bash
# Phase 1: PDF compiler (auto-emits rebuild_grids/ 1280x720 rulers) & single/batch image grids
node "<SKILL_DIR>/scripts/deck_cli.mjs" pdf-to-master --pdf ./ref.pdf --pages "1-8,13" --out ./work/phase1
node "<SKILL_DIR>/scripts/deck_cli.mjs" inspect-ref --ref ./ref_page.png --out ./work/ref_m1
node "<SKILL_DIR>/scripts/deck_cli.mjs" inspect-ref --ref-dir ./refs --out ./work/ref_grids
# Phase 1: Lock pure masters (default 2-panel compare + lowestPages; add --xray only if lowestPages <38% or tilt/mask drift)
node "<SKILL_DIR>/scripts/deck_cli.mjs" verify-master --pptx ./work/phase1/masters.pptx --ref-dir ./work/phase1/master_refs \
  --out ./work/phase1/qa_master --pdf ./work/phase1/master_compare.pdf

# Phase 2: Extract native .pptx template logos/assets + 6-gate L2+L3 QA & atomic publish (auto-archives previous output to history/)
node "<SKILL_DIR>/scripts/deck_cli.mjs" extract-assets --source ./user_template.pptx --out ./work/template_assets
node "<SKILL_DIR>/scripts/deck_cli.mjs" verify --pptx ./work/candidate.pptx --final ./output/final.pptx \
  --master ./work/phase1/masters.pptx --master-map "2:1,3:2,4:3" \
  --out ./work/qa --ref-dir ./refs --pdf ./output/qa_compare.pdf --anti-slop fail

# Stage 3 (>=6 slides or final delivery): 1-command Red-Team Critic bundle for independent cold-start subagent audit
node "<SKILL_DIR>/scripts/deck_cli.mjs" critic-pack --pptx ./output/final.pptx --out ./work/critic [--ref-dir ./refs] [--outline ./outline.md]
```

**L2 + L3 Automated Physics + Stage 3 Cold-Start Red-Team Visual Critic (`visualVerified: true`)**:
- `verify` automatically combines **L2 pure-Node physics** (`image_aspect_distortion`, `table_row_vertical_overflow`, `text_pic_collision`, rotated/opaque `z_order_text_occluded`, `blind_pie_chart`) with **L3 `ooxml-preview` pre-text real-pixel audit** (`pixel_low_contrast`, `pixel_busy_background` for photo/handwriting clutter behind text without false-failing smooth gradients, and true-font `rendered_table_overflow` / `rendered_text_overflow`).
- **Cold-Start Red-Team Critic Gate (`>=6` slides or final delivery)**: Author agents suffer context fatigue and confirmation bias on long decks. After `verify` passes (`0 fail`), run `deck_cli.mjs critic-pack` and **dispatch an independent zero-history Red-Team Visual Critic subagent** (supported on Gemini Desktop, Antigravity, Claude Code, Codex) feeding ONLY `CRITIC_PROMPT.md` + 5-slide high-res PNG/compare batches + outline + warnings (**never build scripts**). The critic hunts semantic/count mismatches (e.g. "4 deliverables" listing 3), cropped logos/characters, unresolved placeholder icons, and aesthetic drift, returning `PASS` or exact per-slide `REJECT` fixes (hard cap: **max 2** critic→repair rounds; gracefully fall back to per-batch 5-slide self-audit only on hosts without a subagent tool). For `1–5` slides, direct full-res inspection of all rendered PNGs suffices.

## 6. `@yuanmou/pptx-kit` Zero-Source-Read API Cheat Sheet (`px` 1280×720 · `fontSize` in `pt`)

```js
import path from "node:path";
import { pathToFileURL } from "node:url";
const {
  Presentation, assembleDeck, inspectTemplateDeck, prepareStarterDeck,
  auditMasterSlotIntegrity, finalizeDeck, makeBulletList, makeNeutralPlaceholderPng,
  fr, fixed, placeInRotatedFrame, buildRoundedTrapezoidPath, buildPolylineStrokeCommands,
  createBrushPng, applyAlphaMaskToImage,
} = await import(pathToFileURL(path.resolve("<SKILL_DIR>/scripts/kit.mjs")).href);

// 0) Inspect user .pptx template slide element names/positions (for stripShellNames) without manual ZIP unpacking
const { inspection } = await inspectTemplateDeck({ pptxPath: "./user_template.pptx" }); // inspection.records[idx].elements -> [{ name, kind, position }]

const deck = Presentation.create({ title: "Deck", latinFont: "Calibri", eaFont: "PingFang SC", lang: "zh-CN" });
const s = deck.slides.add({ background: "#FFFFFF" });

// 1) Full-bleed photo + translucent scrim + hollow frame + native bullet list (`makeBulletList` returns paragraph array `[...]`)
s.images.add({ path: "./hero.jpg", left: 0, top: 0, width: 1280, height: 720, fit: "cover" });
s.shapes.add({ name: "decor:scrim", geometry: "rect", left: 0, top: 0, width: 1280, height: 720, fill: { color: "#0B1120", opacity: 0.48 }, line: { fill: "none" } });
s.shapes.add({ name: "decor:frame", geometry: "rect", left: 64, top: 140, width: 1152, height: 440, fill: "none", line: { fill: "#FFFFFF", width: 4 } });
s.shapes.add({ name: "slot:title", geometry: "textbox", left: 120, top: 250, width: 1040, height: 240, text: "Headline Placeholder", textStyle: { fontSize: 60, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" } });
s.shapes.add({ name: "slot:bullets", geometry: "textbox", left: 80, top: 420, width: 520, height: 180, paragraphs: makeBulletList(["Point 1", "Point 2"], { fontSize: 13, color: "#18181B", bulletChar: "•", lineSpacing: 1.3 }) });

// 2) Masks, neutral <p:pic> placeholders & rotated child coords (+deg CW \, -deg CCW /)
await applyAlphaMaskToImage({ imagePath: "./p1.jpg", refMaskPath: "./refs/p1_ref.png", refCrop: [120, 160, 280, 320], width: 400, height: 460, outPath: "./work/p1_mask.png" });
await createBrushPng({ preset: "ink-circle-solid", color: "#C82829", width: 360, height: 360, outPath: "./work/stamp.png" });
await makeNeutralPlaceholderPng("./work/ph.png", 332, 516, { masked: true });
const phone = { left: 112, top: 214, width: 332, height: 516, rotation: 12 };
s.images.add({ name: "slot:phone_img", path: "./work/ph.png", geometry: "roundRect", borderRadius: 34, ...phone, fit: "cover", line: { fill: "#FFFFFF", width: 10 } });
s.shapes.add({ name: "decor:notch", geometry: "roundRect", borderRadius: 8, ...placeInRotatedFrame(phone, { left: 110, top: 14, width: 112, height: 14 }), fill: "#FFFFFF", line: { fill: "none" } });

// 3) Diagrams (55+ OOXML shapes: trapezoid, triangle, ellipse, donut, blockArc, chevron, arrows), 1-line gradients/shadows (`linear(135deg, #A, #B)`, `shadow: "sm"|"card"|"md"|"lg"`), svgPath, connectors, tables & .xlsx charts
s.shapes.add({ name: "slot:tier_1", customPaths: [buildRoundedTrapezoidPath({ width: 320, height: 52, topInset: 0, bottomInset: 26, radius: 10 })], left: 80, top: 200, width: 320, height: 52, fill: "linear(135deg, #FF2442, #FF758F)", shadow: "card", text: "Tier 1", textStyle: { fontSize: 14, bold: true, color: "#FFFFFF", alignment: "center" } });
s.shapes.add({ name: "decor:halo", geometry: "ellipse", left: 60, top: 140, width: 360, height: 360, fill: { type: "radial", stops: [{ offset: 0, color: "#FF4C6C", opacity: 0.32 }, { offset: 1, color: "#FF4C6C", opacity: 0 }] }, line: { fill: "none" } });
s.shapes.add({ name: "decor:loop", svgPath: "M 0 0 L 0 42 L 260 42 L 260 6", viewBox: [0, 0, 260, 42], left: 120, top: 480, width: 260, height: 42, fill: "none", line: { color: "#E85D04", width: 2, style: "dashed", tail: { type: "triangle", width: "med", length: "med" } } });
s.shapes.add({ name: "decor:link", geometry: "connector", kind: "straight", startPoint: { x: 260, y: 300 }, endPoint: { x: 640, y: 300 }, line: { color: "#E85D04", width: 2, style: "dashed" }, tail: { type: "triangle", width: "med", length: "med" } });
s.tables.add({ left: 520, top: 200, width: 696, height: 280, columnTracks: [fixed(120), fr(1), fr(1)], values: [["Metric", "Base", "Target"], ["CVR", "2.1%", "3.8%"]], totalRow: false });
s.charts.add("bar", { left: 64, top: 200, width: 560, height: 340, title: "Reach", lang: "zh-CN", categories: ["Q1", "Q2", "Q3"], series: [{ name: "Reach", values: [120, 185, 240], fill: "#0F3A7D" }] }); // pie/doughnut: pointFills (or fills): ["#A","#B"]

// 4) Phase 2: Retain user template cover + graft locked Phase-1 body onto template interior (`bodyTop`/`bodyBottom` filter by element center-y; `text.set(str)` preserves per-paragraph template styling across `\n`)
const deck2 = await assembleDeck({
  base: "./user_template.pptx",
  sources: { tpl: "./user_template.pptx", masters: "./work/phase1/masters.pptx" },
  slides: [
    { from: "tpl", slide: 1 },
    { from: "tpl", slide: 15, bodyFrom: { from: "masters", slide: 1, stripShellNames: ["Placeholder 1"], bodyTop: 55, bodyBottom: 660, recolor: { "#2563EB": "#FF2442" } } },
  ],
});
const s2 = deck2.slides.getItem(1);
s2.getSlot("slot:phone_img").replace({ path: "./real_photo.jpg", fit: "cover" });
s2.getSlot("slot:title").text.set("Action Title Line 1\nAction Subtitle Line 2"); // or .text.replace("old", "new")
s2.setNotes("Speaker Notes:\nFull unabridged talking points and source details.");
await deck2.save("./work/candidate.pptx");
```
