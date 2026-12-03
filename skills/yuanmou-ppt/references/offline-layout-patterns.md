# Yuanmou Offline Editorial & Strategy Layout Grammar (`Offline Layout Patterns`)

> Used **only** in **pure offline environments (`YUANMOU_OFFLINE=1` or no network)**, when the user explicitly declines template search, or when Selection Engine 2.0 returns `fallbackRecommended: true` (e.g., dense ablation tables, pitch-black hardware launch cutaways, or executive Bento one-pagers).
> **Core Principle**: These cards define **proportional grids, whitespace discipline, dual-script typographic scales, and native OOXML structural grammar**—never rigid cookie-cutter rounded boxes. Compute column/row tracks dynamically from actual item counts (`fr/fixed` tables, `svgPath` vectors, and crisp `1px` hairline dividers).

---

## Global Canvas & Dual-Script Typography Baseline (`1280×720` Canvas)

- **Safe Margins**: Left/right `64px`; top header zone `top: 40..124px`; primary body canvas `top: 144..648px` (net `1152×504px`); bottom source/footnote bar `top: 676px` (`10–11pt` muted slate).
- **Typographic Scale & Dual-Script Font Pairing**:
  - Always pair `latinFont` (`"Calibri"`, `"Arial"`, or `"Aptos"`) with `eaFont` (`"PingFang SC"` or `"Microsoft YaHei"`).
  - Slide Action Title: `22–26pt Bold` (EN) / `24–28pt Bold` (ZH); Eyebrow / kicker tag: `11–12pt Bold` (uppercase with subtle tracking in EN); Card/module header: `14–16pt Bold` (EN, line spacing `1.18`) / `15–17pt Bold` (ZH, line spacing `1.35`); Body & `<a:tbl>` cells: **`>=12pt`** (never shrink below `12pt` to cram copy); Hero KPI stat: `36–56pt Bold`.
- **Color Restraint**: Limit each deck to **1 primary brand color + 1 accent color + 2 neutral slate/surface steps**; establish hierarchy via **`1px` hairlines + subtle surface contrast (`#FFFFFF` vs `#F8FAFC`)**, never heavy rainbow borders.

---

## <a id="pattern-keynote-hero"></a>1. Dark Launch Keynote Hero / Annotated Hardware Cutaway (`hero_statement`)

- **Best For**: Flagship product launches, brand manifesto hooks, single monumental breakout metrics, annotated hardware/packaging cutaways.
- **Visual Grammar**:
  - Canvas: Deep obsidian (`#090D16` or `135°` subtle linear gradient `#0B1120 -> #152238`), crisp white `#F8FAFC` + muted `#94A3B8` copy + 1 metallic/brand accent (`#D4AF37` champagne gold or `#38BDF8` electric cyan).
  - **Manifesto Hero**: Left-aligned or dead-center; keep **1 punchy 6–12 word headline (`44–60pt Bold`) + 1 concise subhead (`16pt`) + 1 `48×3px` accent rule**, preserving `>=60%` open negative space.
  - **Annotated Cutaway**: Center the dark-blended hero product (`width: 420–520px`), flank left and right with `2–3` callout groups (`15pt Bold` label + `12.5pt` spec line), and pin exact hardware features using `connector` hairlines + `6px` solid anchor dots.

---

## <a id="pattern-message-house"></a>2. Brand Message House / Strategic Pillars (`message_house` / `pyramid_layers`)

- **Best For**: Brand Message House, IMC campaign core strategy, GTM value proposition, research "Thesis + Pillars + Foundation".
- **Three-Tier Vertical Proportions (`504px` body height)**:
  1. **Roof Thesis (`height: 108px`)**: Shallow trapezoid or solid primary-color full-width banner (`width: 1152px`), centering the overarching brand promise (`18–22pt Bold`) and one-line sub-definition.
  2. **`N` Core Pillars (`height: 276px`, `gap: 20px`)**: Divide evenly into `3` or `4` columns (`colW = (1152 - (N-1)*20) / N`); style each pillar with a **`4px` top primary accent bar + `#F8FAFC` light surface (no heavy border)** containing pillar index + concise title + `2–3` proof bullets (`makeBulletList`).
  3. **Foundation / RTB Base (`height: 88px`, `16px` below pillars)**: Full-width dark slate or tinted base bar—left label (`REASONS TO BELIEVE` / `ENABLERS`) + `3–4` horizontal proof metrics separated by `1px` vertical dividers.

---

## <a id="pattern-layered-architecture"></a>3. Multi-Tier MarTech / Platform Architecture (`layered_architecture` / `ecosystem_flow`)

- **Best For**: MarTech/CDP data stacks, omnichannel commerce ecosystems, B2B solution architectures, governance frameworks.
- **Structural Grammar (Core Horizontal Stack + Optional Side Guardrails)**:
  - With cross-cutting side pillars (e.g., Compliance / Security / Analytics), reserve `116px` vertical guardrails on left/right (use `vert="vert270"` spine labels in English, never 1-letter-per-line vertical stacks!) and place `3–4` horizontal layers across the `888px` center (`1152px` if no sidebars).
  - Each horizontal layer: `148px` dark layer header on the left + tinted container on the right dynamically split into `3–5` capability pills (**each micro-module MUST combine `fill + text` on a single `<p:sp>`, never nested textboxes**).
  - Connect layers with clean `12px` gaps or minimal directional connectors in stepped monochromatic shades.

---

## <a id="pattern-swimlane-gantt"></a>4. IMC Campaign Wave Swimlanes / GTM Roadmap (`swimlane_gantt` / `milestone_roadmap`)

- **Best For**: Integrated marketing flighting calendars (Tease / Launch / Sustain), creator seeding waves, Q1–Q4 GTM roadmaps, brand milestones.
- **Swimlane Gantt Grammar**:
  - Phase Header Row: `168px` left channel column + `3–4` equal phase columns (`Phase 1: Tease / Phase 2: Drop / Phase 3: Sustain`), primary dark header fill + subtle vertical dashed phase guides spanning full height.
  - `3–5` Horizontal Channel Swimlanes: Alternating `#FFFFFF` and `#F8FAFC` bands; place solid/translucent capsule bars (`height: 36–44px`, text directly inside the `<p:sp>`) aligned to exact start/end phases.
  - Optional `48px` bottom KPI milestone strip summarizing phase deliverables/ROAS targets.
- **Milestone Timeline Grammar**: One `2px` horizontal spine + `4–5` alternating top/bottom nodes (`8px` solid anchor circle + vertical hairline + bold period/date header + 2-line milestone summary).

---

## <a id="pattern-event-rundown"></a>5. Launch Event Rundown / Execution Owner Matrix (`event_rundown`)

- **Best For**: Press launch / livestream rundowns, experiential event cues, agency production & owner schedules (`copyPolicy: "preserve"`).
- **Native Table Grammar**:
  - Build directly via `s.tables.add({ columnTracks: [fixed(128), fixed(188), fr(2.2), fr(1.3), fixed(136)], ... })` so every cell remains natively editable.
  - **Clean Table Styling**: Zero outer heavy black box—use crisp `1px` light horizontal row rules, dark primary header row (`13pt Bold` white text), `#F8FAFC` even-row zebra tint, and a soft accent highlight (`#EFF6FF`) on keynote/hero moments. Keep all cell copy `>=12pt`; split tables exceeding `8–9` rows across two slides.

---

## <a id="pattern-process-pipeline"></a>6. Campaign Mechanic Pipeline / Full-Funnel Conversion (`process_pipeline` / `funnel_flow`)

- **Best For**: Viral campaign mechanics, creator seeding workflows, user acquisition loops, research method pipelines, conversion funnels.
- **Horizontal Pipeline Grammar**:
  - `4–5` sequential stages: top chevron/trapezoid step headers (`buildRoundedTrapezoidPath` or `01..05` badges) linked by `connector` arrows; bottom aligned Swiss hairline columns (`1px` top rule + core action + deliverable chip), with an optional bottom feedback loop arrow.
- **Funnel Grammar**:
  - Left `44%`: `3–4` centered progressively narrowing rounded trapezoids (`buildRoundedTrapezoidPath` in stepped brand hues). Right `52%`: horizontally aligned stage definitions, channel tactics, and conversion rates connected via dashed leader lines.

---

## <a id="pattern-comparison-ablation"></a>7. Competitive Benchmark / Spec Matrix / Do-vs-Don't Split (`comparison_table`)

- **Best For**: Brand/SKU competitive benchmarks, pricing/media tier matrices, research ablation tables, training "✅ Best Practice vs ❌ Pitfall" contrasts.
- **Three-Line Swiss Table Grammar**:
  - Top/bottom `1.5–2px` rules + `1px` header rule + subtle row hairlines; highlight **Our Brand / Best Config** across the entire row with a soft primary tint and bold accent numerals; reserve a `44px` bottom Action Takeaway callout bar.
- **Two-Column Contrast Grammar**: Left `556px` vs right `556px` (`40px` center gutter), pairing muted coral/slate pain-point bars on the left 1-to-1 with brand-blue/emerald solution bars on the right.

---

## <a id="pattern-dual-chart-insight"></a>8. Dual-Chart Insight / KPI Scorecard / Executive Bento / Editorial Split

- **<a id="pattern-dual-chart-insight"></a>Dual-Chart Insight (`dual_chart_insight`)**: Left `58%` native `.xlsx`-backed `s.charts.add()` chart (bar/line/donut with localized `lang`); right `38%` structured insight rail (`1` bold headline takeaway + `2` metric callout cards + `1` attribution note), plus bottom data-source footnote.
- **<a id="pattern-kpi-scorecard"></a>Campaign & QBR KPI Scorecard (`kpi_scorecard`)**: Top row of `3–4` frameless metric blocks (`2px` top accent bar + `40pt Bold` hero stat + YoY/ROAS pill badge); bottom row pairing a `55%` trend chart on the left with `42%` key drivers & next actions on the right.
- **<a id="pattern-executive-bento"></a>Executive One-Pager Bento (`matrix_grid`)**: Asymmetric `12-col × 2-row` grid of `4–5` modules (e.g., top-left `7` cols core thesis + top-right `5` cols hero KPIs; bottom `4+4+4` cols roadmap, budget/resources, and risk guardrails), `16px` uniform gaps on `#F8FAFC` cards with exactly `1` dark inverted focal card.
- **<a id="pattern-editorial-split"></a>Magazine Editorial Split (`editorial_freeform` / `evidence_showcase`)**: Golden-ratio asymmetric split (left `42%` full-height masked hero photography + right `54%` generous whitespace headline and `3` structured narrative blocks)—never dull 50/50 boxy halves.
