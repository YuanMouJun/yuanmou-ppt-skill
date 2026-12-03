# Yuanmou Selection Engine 2.0 · Taxonomy & Bidirectional Layout Matching Rules

> Drives `<SKILL_DIR>/scripts/provider_cli.mjs` bidirectional layout matching (**Brief Fingerprint ⇄ `13,000+` Orthogonal Slide Index**) across **Marketing Campaigns (IMC), Brand Strategy, Product Launches (GTM), Creator/KOL Seeding, Agency Pitch Decks**, as well as Executive Reviews, B2B Solutions, Investor Decks, Training, and Research—handing off cleanly into Channel B via `deck_blueprint.json`.

---

## 1. Mandatory Pre-Search Content Triage (Strategy & Archetype First, Never Raw Character Counts)

Before running `batch-search`, lock 4 deck- and slide-level fingerprints:

1. **Delivery Mode & Cover/Body Tone Decoupling**
   - `deliveryMode`: `presenting` (keynote screen: bold visual anchors, concise copy) vs `reading` (leave-behind PDF / pitch doc: conclusion-first Action Titles, self-contained evidence).
   - **Always decouple cover tone from body tone**: `deck.coverTone` may be `dark` or `photo`, while `deck.bodyTone` defaults to `light` (set `bodyTone: "dark"` only for full dark-mode hardware/tech keynotes).
2. **Copy Policy (`copyPolicy`) × Capacity Tier (`capacityTier`)**
   - `copyPolicy: "distill"` (**Default for agency pitches, brand strategy, launches, investor & executive decks**): **Layout-first -> distill and sharpen copy to fit the chosen layout's rhythm**. Prefer `compact` / `headline` 4–5★ skeletons instead of letting verbose raw notes drag the deck into dense text walls.
   - `copyPolicy: "preserve"` (**High-retention mode for campaign execution manuals, event rundowns, tender specs, ablation tables, or faithful slide refreshes**): **Information-first -> target `rich` / `tabular`** (automatically penalizes sparse `headline` posters). When a single slide packs `>=2` independent complex structures, proactively **split into two slides** (e.g., campaign mechanic flow + budget/owner matrix) rather than shrinking fonts.
3. **Marketing Showcase Unlock (`allowSceneSpecific`) vs Cross-Domain Skeletons (`crossDomain`)**
   - **Marketing, Creator Seeding & Lookbook Decks**: Approximately `90%+` of the `13,000+`-slide index originates from real 4A advertising, brand strategy, IMC, KOL seeding, and product launch proposals. Keep `crossDomain: false` for social/IMC campaigns, or pass `allowSceneSpecific: true` (e.g., for brand visual lookbooks, creator mockup walls, or design portfolios) to unlock high-craft `scene_specific` showcase slides (`25.7%` of the index).
   - **Executive, B2B, Academic & Non-Social Decks**: Pass `crossDomain: true`. The engine prioritizes `transferability = universal` (`38.5%`) and `adaptable` (`35.7%`) clean structural skeletons while automatically isolating social-media phone-frame walls (`scene_specific`).
   - **Dual-Level Visual De-Duplication**: Automatically deduplicates near-identical layouts both within a single slide's candidates and across slides in `batch-search` (`preview_sha256` + structural layout fingerprint).
   - **Bidirectional Statistical Chart Isolation**: Pass `archetype: "dual_chart_insight"` or `hasChart: true` (or include English/CJK chart subtype keywords such as `bar`, `column`, `line`, `pie`, `donut`, `funnel`) when a slide contains quantitative chart series; omit `hasChart` on non-chart slides so chart templates never bleed into pure conceptual pages (`kpi_scorecard` supports chartless big-number cards; `comparison_table` unlocks table+chart splits when `hasChart: true`).
4. **Two-Tier Selection Workflow (Default Interactive Board With Mandatory Left-Side Source Context)**
   - **Interactive Selection Board (Default Standard Route)**: Generates a `<20KB` instant HTML board (`selection_board.html`, auto-switching between English and Chinese UI chrome based on `pages.json`; add `--portable` when sending externally). For `>12`-slide proposals, confirm **3 anchor slides** first (cover + 1 core strategy slide + 1 diagram/showcase slide) before batching the rest. Every candidate card displays `Img N · Text M` slot counts—wait for user confirmation before starting Phase-1 redraw.
   - **Mandatory Left-Side Source Context**: Every page in `pages.json` **must** include its source reference for side-by-side comparison: pass `sourceImagePath` (rendered slide PNG) when the input is `.pptx` / `.pdf`, or pass `sourceMarkdown` (or `sourceMarkdownFile`) when working from briefs, docs, or one-sentence outlines (also supported on single-slide `search-slides --out` via `--source-image` / `--source-md` / `--source-md-file`). If `missingSourcePages` is returned, populate and regenerate before presenting to the user.
   - **Silent Auto-Pick (`--auto-pick`, Explicit Opt-In Only)**: Use only when the user explicitly asks to skip manual layout selection (`<0.3s` full-deck selection + anti-collision + `deck_blueprint.json` output).

---

## 2. The 16 Canonical Cross-Industry Structural Archetypes (`archetype`)

> Always pass these exact English `ortho_v3` enum literals (soft-boosted via affinity groups, never brittle zero-recall hard filters):

| `archetype` | Geometric Topology | Typical Marketing, Pitch & Business Use Cases |
|---|---|---|
| `message_house` | Top roof thesis + `N` vertical pillars + bottom foundation bar | Brand Message House / campaign core architecture / strategic house / research thesis-pillars-base |
| `layered_architecture` | Multi-tier horizontal stack + optional left/right vertical guardrails | MarTech / CDP stack / B2B platform architecture / governance layers |
| `swimlane_gantt` | Horizontal campaign waves/quarters × multi-channel swimlanes | IMC campaign wave calendar / media flighting plan / multi-team launch Gantt |
| `event_rundown` | Chronological timestamps + segment + action / owner columns | Launch event rundown / livestream script / full-day conference agenda |
| `milestone_roadmap` | Sequential node timeline along a spine (single-track) | Brand heritage / Q1–Q4 GTM roadmap / 100-day campaign rollout |
| `process_pipeline` | Multi-step linear flow / closed-loop growth flywheel / campaign mechanic | User journey / viral campaign mechanic / creator seeding loop / method pipeline |
| `funnel_flow` | Tapered conversion / filtering tiers | Full-funnel media conversion (Awareness -> Advocacy) / audience filtering |
| `pyramid_layers` | Tiered pyramid / concentric rings / nested sizing | Brand equity pyramid / KOL tiering (Mega/Macro/Micro/KOC) / TAM-SAM-SOM |
| `matrix_grid` | 2×2 positioning quadrant / multi-card Bento overview | Brand positioning map / channel role matrix / executive one-pager |
| `comparison_table` | Multi-entity × multi-dimension matrix / Do-vs-Don't split | Competitor benchmark / SKU spec matrix / budget split / ablation study |
| `dual_chart_insight` | Dual quantitative charts or chart + structured takeaway panel | Market growth trends / campaign ROAS & CPA breakdown / A/B test lift |
| `kpi_scorecard` | Hero metric callouts / target vs actual dashboard | Campaign wrap-up war-room metrics / QBR OKR scorecard / financial highlights |
| `ecosystem_flow` | Multi-node directional network / hub-and-spoke / Venn overlap | Co-branding synergy / omnichannel commerce ecosystem / stakeholder value flow |
| `evidence_showcase` | Case study cards / social mockups / portfolio / team or logo wall | Creator seeding wall / KV & H5 mockups / agency credentials / client logo wall |
| `hero_statement` | High-impact big-type manifesto / single monumental stat / annotated product cutaway | Keynote opening hook / flagship hardware cutaway / single breakout metric |
| `editorial_freeform` | Asymmetric magazine split / art-directed multi-column editorial | Brand manifesto / consumer tension storytelling / before-and-after narrative |

---

## 3. Purpose Aliases (English ↔ CJK), Diagram Families & Slot Counting Rules

- **`business_purpose` Canonical Values & Native English Aliases** (pass either English aliases or canonical CJK tags; never invent arbitrary labels):

  | English `--purpose` / Plan Aliases | Canonical Index Tag | Typical Slide Role |
  |---|---|---|
  | `campaign`, `execution`, `strategy`, `gtm`, `launch` | `执行策略` | Campaign tactics, channel rollout, GTM execution |
  | `insight`, `research`, `audience`, `market`, `pain point` | `洞察分析` | Consumer tensions, market sizing, category insights |
  | `case study`, `case`, `showcase`, `social proof` | `案例展示` | Past campaign results, social proof, benchmark cases |
  | `portfolio`, `works`, `lookbook` | `作品展示` | Visual lookbooks, creative portfolio spreads |
  | `methodology`, `framework`, `model`, `funnel` | `方法论` | Growth flywheels, strategic frameworks, operating models |
  | `kol`, `creator`, `influencer`, `media`, `channel`, `seeding` | `资源介绍` | Creator matrices, media placements, partner resources |
  | `agency`, `about`, `company`, `credentials`, `team` | `公司介绍` | Agency credentials, brand intro, team & awards |
  | `content`, `mockup`, `creative`, `kv` | `内容示例` | Ad creatives, social post mockups, H5 storyboards |
  | `review`, `recap`, `post-mortem`, `roi`, `results` | `结案复盘` | Post-campaign ROI wrap-up, QBR performance recap |
  | `diagram`, `structure`, `architecture` | `结构图示` | Pure structural diagrams & system topologies |

- **`diagram_family` Canonical Enums** (soft-boosted): `flow`, `hierarchy`, `timeline`, `relationship`, `cycle`, `branch`, `radial`, `funnel`, `nested`, `venn`, `matrix`, `comparison`.
- **Slot Counting & `N`-Item Structural Isomorphism**:
  - `targetImages`: Count **only replaceable content photos or standalone UI/mockup frames** (ignore background textures, logos, QR codes, and tiny icons; a single phone mockup containing an internal 9-grid counts as `1`). **When planning from an outline without a fixed photo count, omit `targetImages` entirely** so candidates surface freely (after user selection, if chosen slots exceed available user photos, pause and ask how to source images—never scrape blindly or swap in unapproved AI art). Pass `0` only for strictly imageless slides, or `N` when an exact photo count is fixed.
  - `targetTextSlots` & **`N`-Column Isomorphism**: Number of distinct replaceable card/pillar text blocks (sparse `1–3`, standard `4–6`, dense `7+`). **Match `N` parallel points to an `N`-column or `N`-card layout** (e.g., 4 pillars -> 4 columns or 2×2 grid; never cram items 1 & 2 into column 1 of a 3-column layout).
  - `targetResults`: Count **only achieved post-campaign/project KPI callout slots**; pass `0` for industry forecasts, budget targets, or illustrative figures.

---

## 4. Standard `pages.json` Example & CLI Commands

```json
{
  "deck": {
    "title": "2026 Global Smart Acoustics Launch & IMC Pitch",
    "deliveryMode": "presenting",
    "coverTone": "dark",
    "bodyTone": "light",
    "chromePolicy": "auto",
    "copyPolicy": "distill"
  },
  "pages": [
    {
      "pageId": "p1", "pageBadge": "P1", "pageTitle": "Brand Message House & Core Pillars",
      "archetype": "message_house", "capacityTier": "compact", "purpose": "strategy", "crossDomain": true,
      "targetImages": 0, "targetTextSlots": 4, "targetResults": 0,
      "sourceMarkdown": "Core Thesis: Acoustic engineering meets architectural calm\n- Pillar 1: CNC unibody aluminum resonance control (-38% distortion)\n- Pillar 2: Spatial room-calibration waveguide\n- Pillar 3: Lossless studio-grade wireless link"
    },
    {
      "pageId": "p2", "pageBadge": "P2", "pageTitle": "90-Day Creator Seeding & Launch Wave Calendar",
      "archetype": "swimlane_gantt", "capacityTier": "rich", "purpose": "campaign",
      "crossDomain": false, "targetResults": 0,
      "sourceMarkdownFile": "./work/page_sources/p2_waves.md"
    },
    {
      "pageId": "p3", "pageBadge": "P3", "pageTitle": "Legacy Deck Slide 3 Refresh (Pass Rendered Source PNG)",
      "archetype": "hero_statement", "capacityTier": "headline", "tone": "dark", "crossDomain": true,
      "sourceImagePath": "./work/source_slides/slide_03.png"
    }
  ]
}
```

```bash
# Default interactive selection board (~15KB HTML; auto-selects English UI when pages.json is in English)
node "<SKILL_DIR>/scripts/provider_cli.mjs" batch-search --plan ./pages.json --out ./work/selection_board.html --limit 3

# Silent auto-pick (ONLY when explicitly instructed by user to skip manual selection)
node "<SKILL_DIR>/scripts/provider_cli.mjs" batch-search --plan ./pages.json --auto-pick --blueprint ./work/deck_blueprint.json
```

---

## 5. Cohesive Full-Deck Lookup (`search-decks` -> `deck-outline`)

When the user asks to **reuse a single cohesive multi-slide template deck** rather than mixing single-page layouts across decks, query deck-level metadata first (`<10ms` SQLite aggregation, zero full-table memory scan):

1. **Step 1 · `search-decks`**: `--keywords` (space = AND, comma/`/`/`|` = OR), `--exclude-keywords`, `--tone dark|light|any`, `--min-pages 8`, `--min-aesthetic 3.5`.
2. **Step 2 · `deck-outline`**: Inspect exact slide sequence via `--deck <deckId_or_filename>` and render key page previews on demand (`--pages "1,2,10-14" --fetch-previews --out ./work/deck_preview.html`, optional `--body-only`).
3. **Honest Fallback**: The sanitized public trial DB omits original client filenames and returns `supported: false` cleanly—fall back to Section 4 `batch-search` (or inform the user honestly if `count: 0` on a local library; never force an off-category deck).

---

## 6. `L1 / L2 / L3` Master Chrome Decomposition & Cross-Lingual `<p:pic>` Rules

Before Phase-1 replication, honor `chromeAction` and `copyPolicy` in `deck_blueprint.json` across 3 structural layers:

| Layer | Element Scope | Mandatory Handling Rule |
|---|---|---|
| **L1 · Foreign Contamination Layer** | Original agency/client logos, brand watermarks, legacy project running headers, old page numbers, confidentiality stamps | **Strip 100% in every workflow** |
| **L2 · Outer Chrome Shell** | Heavy 4-sided colored borders, deck-specific corner ornaments, top/bottom ribbons | **Single-slide / same-deck (`keep_l2_strip_l1`)**: preserve 1:1. **Multi-deck mix (`strip_l2_unify_master`)**: strip clashing outer borders and unify master title/footer coordinates (keep subtle hairlines). |
| **L3 · Load-Bearing Structural Skeleton** | Title leader lines, column dividers, message-house roof/pillars, timeline spines, card accent bars, chart axes | **Never delete!** Preserve 1:1 geometry and recolor harmoniously to the target brand palette. |

- **Cross-Lingual Reuse & `<p:pic>` Handling (`ZH Library/Reference -> EN Deck`)**:
  - Library thumbnails and Chinese reference slides serve strictly as **Phase-1 structural skeletons**—replace all text slots with target-language neutral placeholders in Phase 1 (applying `0.85×` CJK->EN `pt` step-down and `vert="vert270"` spine reflow where needed) before populating English copy in Phase 2.
  - Never copy baked Chinese KV headlines, Chinese stickers, or domestic app UI screenshots blindly into an English deck: keep clean product/lifestyle photography (`photo_or_asset_keep`), rebuild stylized headlines as native OOXML typography, and prompt the user to supply localized UI screenshots or neutral placeholders (`makeNeutralPlaceholderPng()`) for platform-specific mockup slots.

> Whenever any slide returns `fallbackRecommended: true` (or when running offline / `YUANMOU_OFFLINE=1`), synthesize it directly from the matching anchor in `references/offline-layout-patterns.md` via `@yuanmou/pptx-kit` native primitives.
