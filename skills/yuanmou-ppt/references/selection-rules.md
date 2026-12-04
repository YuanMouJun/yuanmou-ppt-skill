# Yuanmou Selection Engine 2.1 · 3D Orthogonal Taxonomy & Quality-Gated Cascade Rules

> Drives `<SKILL_DIR>/scripts/provider_cli.mjs` bidirectional layout matching (**3D Orthogonal Brief Fingerprint: Business Topic × Page Role × Archetype ⇄ `13,000+` Curated Slide Index**) across **Marketing Campaigns (IMC), Brand Strategy, Product Launches (GTM), Creator/KOL Seeding, Agency Pitch Decks**, as well as Executive Reviews, B2B Solutions, Investor Decks, Training, and Research—handing off cleanly into Channel B via `deck_blueprint.json`.

---

## 1. Mandatory Pre-Search Content Triage (3D Orthogonal Intent + High-Aesthetic Cascade)

Before running `batch-search`, lock 5 deck- and slide-level fingerprints:

1. **Delivery Mode & Cover/Body Tone Decoupling**
   - `deliveryMode`: `presenting` (keynote screen: bold visual anchors, concise copy) vs `reading` (leave-behind PDF / pitch doc: conclusion-first Action Titles, self-contained evidence).
   - **Always decouple cover tone from body tone**: `deck.coverTone` may be `dark` or `photo`, while `deck.bodyTone` defaults to `light` (set `bodyTone: "dark"` only for full dark-mode hardware/tech keynotes).
2. **3D Orthogonal Slide Coordinates (`intent` × `pageRole` × `archetype`)**
   - **Business Topic (`intent` / `topic`, 20 clean domains)**: Purely what business topic the slide discusses (e.g., `seeding_kfs`, `kol_strategy`, `media_paid_ads`, `campaign_timeline`, `audience_insight`, `brand_strategy`, `product_gtm`, `offline_event`, `b2b_tech_solution`). Automatically resolved as a **single primary intent** from `intent` / `topic` / `pageTitle` (+ `archetype` disambiguation, both ZH & EN) so multi-keyword briefs never cross-talk.
   - **Page Role (`pageRole`, 6 orthogonal roles — strictly separates Strategy vs Execution SOP)**:
     - `洞察诊断` (`insight`) · `策略规划` (`strategy`) · `实操执行` (`execution` / SOP / flighting / screening criteria) · `内容示例` (`creative` / mockup) · `案例与资源` (`case` / resource) · `结案复盘` (`recap` / ROI).
   - **Structural Archetype (`archetype`, 16 canonical enums)**: Geometric skeleton topology (Section 2).
3. **Quality-Gated 3-Slot Cascade (`Selection Engine 2.1` Interactive Boards)**
   - **Zero Low-Aesthetic Compromise**: Body slides lacking true visual logic structure are capped at `<= 3★` and **never** receive domain-matching boosts. When a domain lacks qualified `>= 4★` high-craft templates, the engine **cleanly falls back to high-craft structural skeletons** rather than surfacing cluttered low-aesthetic decks.
   - **3-Slot Interactive Portfolio (auto-enabled in `batch-search` interactive `distill` mode when `!crossDomain` & `limit >= 3`; automatically disabled in `preserve` / `--auto-pick` / `crossDomain`)**:
     - **Slot #1 (`exact_intent` / `fallback_structure`)**: Same Business Topic + Same Page Role + **Same Archetype** + `>= 4★` (falls back cleanly to pure high-craft same-structure skeleton if domain supply is weak).
     - **Slot #2 (`breakthrough_structure` 💡 Reverse Structural Refinement)**: Locks **Same Business Topic + Same Page Role + `>= 4★` + strict factual/chart/image guards**, while **relaxing `archetype`** to surface a stronger 4A structural framing. If the user selects Slot #2, `deck_blueprint.json` flags **`structureRefinementRequired: true`** — refine the slide's analytical dimensions to fit the chosen superior skeleton (never fabricate data) before Phase-1 redraw.
     - **Slot #3 (`pure_universal`)**: Same Page Role + Same Archetype + `universal` high-craft skeleton (zero cross-category visual baggage).
   - **`[v3_rubric]` Priority & Anti-Table-Order Bias**: High-aesthetic slides certified under the v3 visual rubric rank ahead of uncertified legacy rows; tie-breaking uses a deterministic hash instead of raw DB row order.
4. **Copy Policy (`copyPolicy`) × Capacity Tier (`capacityTier`)**
   - `copyPolicy: "distill"` (**Default for agency pitches, brand strategy, launches, investor & executive decks**): **Layout-first -> distill and sharpen copy to fit the chosen layout's rhythm**. Prefer `compact` / `headline` 4–5★ skeletons instead of letting verbose raw notes drag the deck into dense text walls.
   - `copyPolicy: "preserve"` (**High-retention mode for campaign execution manuals, event rundowns, tender specs, ablation tables, or faithful slide refreshes**): **Information-first -> target `rich` / `tabular`** (automatically penalizes sparse `headline` posters and disables Slot #2 structure switching). When a single slide packs `>=2` independent complex structures, proactively **split into two slides** rather than shrinking fonts.
5. **Marketing Showcase Unlock (`allowSceneSpecific`) vs Cross-Domain Skeletons (`crossDomain`) & Interactive Board**
   - **Marketing, Creator Seeding & Lookbook Decks**: Keep `crossDomain: false` for social/IMC campaigns, or pass `allowSceneSpecific: true` for brand visual lookbooks or creator mockup walls.
   - **Executive, B2B, Academic & Non-Social Decks**: Pass `crossDomain: true` to prioritize `universal` skeletons while isolating platform-specific screenshot walls.
   - **Dual-Level Visual De-Duplication & Bidirectional Chart Isolation**: Automatically deduplicates identical slides via `preview_sha256`/fingerprint, and isolates statistical charts (`dual_chart_insight` / `hasChart: true`) from conceptual slides.
   - **Interactive Selection Board (Default Standard Route — Mandatory Left-Side Source Context)**: Generates a `<20KB` instant HTML board (`selection_board.html`, auto-switching EN/ZH UI; add `--portable` when sharing externally) with Slot Role badges (`🎯 Domain Match`, `💡 Structure Upgrade`, `✨ Pure Universal`, `✓ v3 Curated`). Every page in `pages.json` **must** pass `sourceImagePath` or `sourceMarkdown` / `sourceMarkdownFile`. Wait for user confirmation before Phase-1 redraw.
   - **Silent Auto-Pick (`--auto-pick`, Explicit Opt-In Only)**: Use only when explicitly instructed (`<0.3s` deterministic `#1` anchor pick without cross-structure switching).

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
