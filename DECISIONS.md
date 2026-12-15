# Architectural & Engineering Decisions Log (`DECISIONS.md`)

> **Governance Rule (Mandatory Before Every Skill Modification)**:
> 1. Every time a bug fix, workflow change, or capability upgrade is about to be implemented on `yuanmou-ppt` / `@yuanmou/pptx-kit`, **append an ADR entry to this file BEFORE editing code**.
> 2. Each entry MUST record four sections: **Context & Observed Evidence**, **Decision & Rationale**, **Explicitly Rejected Alternatives (Why Not)**, and **Anti-Regression Guardrails (Tests / Gates)**.
> 3. **Public-Repo Isolation Rule**: This file lives strictly at the repository root alongside `SKILL_DEV.md` and `AGENTS.md`. It MUST NEVER be copied into `skills/yuanmou-ppt/` (to avoid wasting runtime agent context) and MUST NEVER contain private cloud storage details, secrets, unredacted client data, or host-specific absolute paths.

---

## Baseline Invariants (v1.0.0 Foundation — Do Not Regress)

### ADR-001: Full-Library Preservation + CJK Bigram FTS5 + 4-Factor Gated RecSys (Zero Global Taste Bleed)
- **Status**: Adopted (v1.0.0)
- **Context & Observed Evidence**: Earlier indexing designs considered pruning 1–3 star slides into a small "hot pool" or storing a cross-project global "user style taste" score. Both fail on diverse commercial decks: editorial/album-style layouts often live in clean 3-star slides, and global taste from a seeding report actively corrupts pitch decks or corporate introductions.
- **Decision & Rationale**:
  - Preserve 100% of indexed slides in SQLite; never run row-deletion pruning.
  - Use CJK Bigram FTS5 (`pages_fts`) + 4-factor multiplicative-gated scoring (`S_struct`, `S_style`, `S_craft`, `S_session`) + MMR diversity reranking.
  - Keep `S_session` strictly **in-session** (reset on every new deck) and record only objective defect penalties in `item_quality.sqlite`.
- **Explicitly Rejected Alternatives**:
  - *Pruning 1–3 star rows into a hot-pool DB*: destroys editorial / brand-album recall.
  - *Cross-project global taste memory*: leaks style preferences across incompatible deck scenarios.
- **Anti-Regression Guardrails**: `scripts/dev_gate.mjs` (`G10`) + `tests/m2-provider.test.mjs`.

### ADR-002: Pure-JS Vector PDF Graphics Extractor (`pdftocairo -svg`) Instead of LibreOffice PDF Import
- **Status**: Adopted (v1.0.0)
- **Context & Observed Evidence**: Converting vector PDFs via LibreOffice `impress_pdf_import` produces distorted shapes, broken grouping, and wrong typography, ruining 1:1 visual replication.
- **Decision & Rationale**: Extract vector paths, primitives, typography, and embedded bitmaps directly via `pdftocairo -svg` + `pdftotext -bbox-layout` + `pdfimages` inside `packages/pptx-cli/src/pdf/vector-extractor.mjs`.
- **Explicitly Rejected Alternatives**:
  - *LibreOffice `impress_pdf_import` round-trip to `.pptx`*: structurally lossy and unreliable.
- **Anti-Regression Guardrails**: `scripts/dev_gate.mjs` (`G10`) + `tests/m3-capsule.test.mjs`.

### ADR-003: 4A Five-Role Physical Isolation + Dual-Layer True Lazy Loading + Executable Dev Gates
- **Status**: Adopted (v1.0.0)
- **Context & Observed Evidence**: Monolithic prompts and eagerly-imported CLIs cause context bloat, role drift, and accidental cross-module breakage when evolving individual capabilities.
- **Decision & Rationale**:
  - Split engine responsibilities into 5 physically isolated roles (`m0-intake`, `m1-strategy`, `m2-provider`, `m3-capsule`, `m4-qa`) with zero cross-imports, orchestrated by Mother Agent (AE).
  - Enforce dual-layer lazy loading (`deck.mjs < 150 lines` with dynamic `await import(...)` per command + single-role `references/*.md` manuals).
  - Enforce architecture rules programmatically via `scripts/dev_gate.mjs` (`G01–G12`) and Git hooks.
- **Explicitly Rejected Alternatives**:
  - *Single mega-prompt or shared mutable state across roles*: impossible to evolve and test one role independently.
- **Anti-Regression Guardrails**: `scripts/dev_gate.mjs` (`G01–G12`) + `tests/module-isolation.test.mjs` + `tests/dev-gate.test.mjs`.

### ADR-004: Pure Asset Collection in M0 Intern (Zero Nanny "Reshoot Checklist" Workflow)
- **Status**: Adopted (v1.0.0)
- **Context & Observed Evidence**: Adding automated aspect-ratio nagging / "reshoot checklists" to asset intake complicates simple intake workflows; users can visually spot bad crops after placement.
- **Decision & Rationale**: M0 collects and indexes media cleanly from folders, `.pptx`, and `.docx` (`word/media/` with heading/order context) without prescribing reshoot workflows.
- **Explicitly Rejected Alternatives**:
  - *Mandatory reshoot checklist generation in M0*: unnecessary friction and scope creep.
- **Anti-Regression Guardrails**: `tests/m0-intake.test.mjs`.

---

## Batch-2026-12-12: Full-Deck Real-World Battle Test Post-Mortem & Upgrade Decisions

> **Trigger**: End-to-end live 18-slide production battle test of v1.0.0 exposed 2 catastrophic P0 compiler/renderer bugs, template-fidelity breakdown across M1→M2→M3, excessive M2/M3 latency (60+ min run), and a fundamental workflow mismatch against real 4A agency deck-building practice.
> **Status**: **Approved & Recorded Pre-Implementation** (implementation starts only after explicit go-ahead).

---

### ADR-005 (B1): Fix Malformed Double `<?xml>` Declaration in `slideN.xml.rels` (`ooxml.mjs`)
- **Context & Observed Evidence**: During live rendering of an 18-slide deck, every embedded image rendered as a blank white box or solid green placeholder, and speaker notes detached completely. Root-cause inspection traced this to `packages/pptx-core/src/backends/ooxml.mjs`: `parseXml(cap.relsXml)` returns a Document AST that already starts with an XML declaration node, and passing it to `docXml(relsDoc)` prepended a second `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`. The malformed double declaration caused both LibreOffice and PowerPoint to reject `ppt/slides/_rels/slideN.xml.rels`.
- **Decision & Rationale**:
  - Serialize parsed XML Document ASTs via `serializeXml(relsDoc)` (or ensure `docXml()` strips/avoids duplicate XML declaration nodes defensively) and audit every `docXml(parseXml(...))` call site across `packages/pptx-core/src/` (including master-template linking).
  - Fixing both the call sites AND making `docXml()` idempotent against existing declaration nodes provides defense in depth.
- **Explicitly Rejected Alternatives**:
  - *Patching only line 1420 without auditing `docXml()` or other rels/master paths*: leaves latent risk of the exact same bug reappearing in `linkCapsulesWithMasterTemplate` or future serializers.
- **Anti-Regression Guardrails**: Add a strict XML regression test in `tests/pptx-core.test.mjs` asserting every `.xml` and `.rels` entry inside compiled & master-linked `.pptx` ZIPs contains at most one `<?xml` declaration and successfully resolves every `<a:blip r:embed="...">` target.

### ADR-006 (B2): Auto-Detect & Inject `FONTCONFIG_FILE` in LibreOffice Render Subprocess
- **Context & Observed Evidence**: On macOS with Homebrew LibreOffice (`soffice`), invoking `soffice --headless --convert-to pdf` without `FONTCONFIG_FILE` emitted `Fontconfig warning: no <cachedir>` and dropped all CJK glyphs (rendering Chinese text as invisible whitespace or tofu boxes `□□□□`). Passing `FONTCONFIG_FILE=/opt/homebrew/etc/fonts/fonts.conf` restored 100% crisp CJK typography.
- **Decision & Rationale**:
  - In the Tier-1 LibreOffice renderer (`packages/pptx-cli/src/render/`), if `process.env.FONTCONFIG_FILE` is unset, probe standard system/package-manager locations (e.g., `/opt/homebrew/etc/fonts/fonts.conf`, `/usr/local/etc/fonts/fonts.conf`, `/etc/fonts/fonts.conf`) and inject the first existing file into the spawned `soffice` environment.
  - Never hardcode user home paths; always honor an explicit caller-provided `FONTCONFIG_FILE`.
- **Explicitly Rejected Alternatives**:
  - *Requiring agents/users to manually prefix every CLI command with `FONTCONFIG_FILE=...`*: brittle, easily forgotten by parallel workers, and breaks out-of-the-box UX.
- **Anti-Regression Guardrails**: Unit test in `tests/m3-capsule.test.mjs` verifying fontconfig env resolution honors caller override and falls back cleanly across platforms.

### ADR-007 (B3 & B4): Genuine Per-Subcommand `--help` with Zero Side Effects + Metadata Fixes
- **Context & Observed Evidence**:
  - During live execution, running `deck_cli.mjs plan-workers --help` ignored `--help` and actually executed `plan-workers`, mutating 18 slide directories on disk. Meanwhile, top-level `Usage:` omitted `qa-audit` and `pdf-extract-layout`, forcing agents to inspect CLI source code.
  - `provider_cli.mjs deck-outline` omitted `transferability` from its SELECT/return payload (printing `tr=undefined`), and `selection_board.html` rendered a trailing orphan separator (`cover · `) when `business_purpose` was empty.
- **Decision & Rationale**:
  - Add a compact, declarative `HELP_SPECS` map to `deck.mjs` and role CLIs (`m0`/`m1`/`m2`/`m3`/`m4`) so `<cli> <subcommand> --help` / `-h` prints real usage (purpose, required/optional flags, 1 copy-paste example) and exits `0` immediately with **zero filesystem writes**.
  - Complete top-level `Usage:` listings, expose `transferability` in `deck-outline`, and suppress empty separators in `selection_board.html`.
- **Explicitly Rejected Alternatives**:
  - *Minimal generic error message on `--help`*: fails to stop LLM agents from reading hundreds of lines of `.mjs` source files to look up flag names.
  - *External CLI parser frameworks*: violates zero-npm-dependency redline (`G01`).
- **Anti-Regression Guardrails**: Automated test verifying every documented subcommand invoked with `--help` exits `0`, prints flag documentation, and performs zero writes in an empty temp directory; unit tests for `deck-outline` fields and board HTML rendering.

### ADR-008 (A1): M1 Strategy Director Pure-Text Reference-Deck Borrowing + Outline & Gap-Feedback Checkpoint ①
- **Context & Observed Evidence**:
  - Real 4A strategists do not invent every slide outline from scratch in a vacuum: mature reference decks carry proven persuasive structures (progressive logical deduction, emotional pacing, high-impact title chains) that can be borrowed whole-deck or stitched across multiple reference decks.
  - Meanwhile, the SQLite index already stores thousands of complete real decks (`full_sha256`, `file_name`, `physical_page`, `raw_title`, `business_purpose`, `business_topic`, `logic`), yet M1 could not consult them and blindly wrote an 80.8 KB `pages.json` (taking 8m 31s) with bloated 400-char verbatim scripts, hardcoded example scenario labels, and a silent `gaps_report.json` the user never saw before slide production began.
- **Decision & Rationale**:
  - Give M1 Strategy Director a dedicated **pure-text, read-only reference deck search capability** (reading ONLY structural/strategy text columns: `file_name`, `full_sha256`, `physical_page`, `content_page_id`, `raw_title`, `business_purpose`, `business_topic`, `logic`, `page_type` — **zero visual fields, zero `aesthetic_tier`, zero image downloads, zero M2 coupling**).
  - M1 stays 100% pure-text in Phase 1 (M2 does NOT intervene early):
    1. Search mature complete reference decks matching the Brief; support **whole-deck borrowing**, **cross-deck strategy/title stitching**, and **original pages**, explicitly tagging each page with `borrowedFrom` (`deckHash`, `fileName`, `physicalPage`, `contentPageId`, `borrowMode`).
    2. Output a crisp, human-readable **Page-by-Page Strategy Outline** PLUS an actionable **Data & Media Gap Feedback List** (explicitly telling the user which pages lack real numbers/facts or real photos/logos compared against M0's `asset_manifest.json`).
  - **Pause at Checkpoint ①** so the user can approve/adjust the pure-text outline AND supply missing data/images (or authorize `[TBD]` / vector-only / native placeholder fallback) in one turn before any visual download or layout work starts.
  - Once confirmed, M1 hands off the approved outline, per-page strategy content (slimmed JSON without bloated verbatim script duplication; scenario-agnostic instead of hardcoded example strings), and the list of borrowed reference decks/pages to M2.
  - Update `SKILL_DEV.md` & `dev_gate.mjs` (`G03` / `G07`): allow M1's explicit pure-text deck-search command (and ONLY when `--db` is explicitly passed, lazily imported!) to read strategy text columns from SQLite via a read-only helper in `shared/`, while **strictly preserving** zero cross-imports between `m1-strategy` and `m2-provider`, zero SQLite loading during `validate-plan`/`audit-gaps`, and zero visual/preview logic in M1.
- **Explicitly Rejected Alternatives**:
  - *Joint M1 × M2 visual browsing before outline lock*: pulls images prematurely, bloats early latency, and blurs the clean boundary between strategy reasoning (pure text) and art direction (visual selection).
  - *Forcing M1 to guess visual slot word limits before templates are chosen*: impossible when layouts are not yet decided; M1 should focus on strong strategy logic and accurate data ledgers, leaving slot-level copy distillation to M3 (see ADR-010).
- **Anti-Regression Guardrails**: `tests/m1-strategy.test.mjs` (pure-text reference deck search + `borrowedFrom` contract + data/image gap report validation) + `tests/module-isolation.test.mjs` + `scripts/dev_gate.mjs` (`G03`/`G07` ensuring `validate-plan` and `audit-gaps` still load zero `node:sqlite`, and M1 never imports `m2-provider` or visual fields).

### ADR-009 (A2): M2 Art Director — Inherit M1 Reference Decks + Wide Backend Recall / Top-3 Selection Board + Default Pause Checkpoint ②
- **Context & Observed Evidence**:
  - In live testing, M2 skipped pausing for user template selection, ran `batch-search --limit 6` (putting 108 cards / 105 images into `selection_board.html`), downloaded 96+43 images, visually inspected 40 images, and took **23 minutes 13 seconds** while stitching mismatched styles across unrelated decks.
- **Decision & Rationale**:
  - **Intake confirmation & default pause**: Mother Agent (AE) asks one concise question at Brief intake: whether to pause at `selection_board.html` for user selection (**default: pause**) or let M2 finalize directly. Unless explicitly waived by the user, full-deck runs MUST pause at Checkpoint ②.
  - **Inherit M1's borrowed reference decks first**: When `pages.json` carries `borrowedFrom` deck/page references from M1, M2 evaluates those source pages/decks as first-priority candidates (reusing high-craft matching pages directly and filling visually dated or cross-deck gaps with tone-coherent high-scoring layouts).
  - **Decouple backend recall from board presentation**: Backend pure-text 4-factor + MMR ranking evaluates a wide candidate pool (e.g., 8–10 candidates per page in milliseconds for quality), while **preview downloads and `selection_board.html` display default to Top 3 curated cards per page** (`--limit 3`, with single-page refresh via `--page <id> --exclude ...`).
  - **Deck-level VI lock (`deck.json`)**: Lock one cohesive client VI contract (palette, typography, corner/chrome grammar, header/footer rules) so pages borrowed across multiple reference decks render as one unified agency deck ("skin unified, skeleton preserved").
- **Explicitly Rejected Alternatives**:
  - *Showing 6+ cards per page on `selection_board.html`*: causes human decision fatigue (108+ thumbnails) and doubles preview download & review time for negligible gain.
  - *Defaulting to zero-pause auto-selection*: strips the user of creative sign-off on visual direction.
- **Anti-Regression Guardrails**: `tests/m2-provider.test.mjs` testing default `--limit 3` board output, wide internal recall (`--recall-pool`), and priority handling of M1 `borrowedFrom` decks/pages.

### ADR-010 (A3): M3 Visual Designer — Template Fidelity First + Explicit Mandate to Adapt & Curate M1 Copy to Template Slots
- **Context & Observed Evidence**:
  - Even setting aside P0 bugs B1/B2, visual inspection of P01, P02, and P06 showed near-zero fidelity to their reference templates: a minimalist red-arc cover gained 3 KPI boxes, waves, and a framed white card; a minimalist 4-column solid-block agenda was destroyed into 3 white rounded cards + 12 bullets + an invented bottom banner; a full-bleed photo timeline was replaced with nested rounded AI boxes.
  - Root cause: M3 instructions rigidly forced every single `hardEntities` and `onSlideNodes` string from M1 onto the slide canvas while giving no template-skeleton fidelity floor in full-deck mode. Whenever M1 supplied dense copy for a minimalist template, M3 destroyed the template to cram every word in.
- **Decision & Rationale**:
  - Reverse the priority order in M3 (`m3-capsule-worker.md` & `deck_cli.mjs`):
    1. **Template Skeleton Fidelity First**: Faithfully preserve the approved reference template's grid, container grammar (solid blocks stay solid blocks, full-bleed stays full-bleed, frameless stays frameless), proportions, and whitespace. Never invent extra KPI boxes, rounded card wrappers, decorative wave lines, or bottom banners absent from the reference template.
    2. **Explicit Copy-Curation Mandate ("Read Template → Curate M1 Copy")**: Authorize M3 to distill, rewrite, and selectively omit secondary M1 details to fit the template's real text slots cleanly, moving omitted detail into `speakerNotes`. Enforce a strict **anti-fabrication / anti-distortion rule**: every number or factual claim that appears on-slide MUST match M1's data ledger verbatim (zero hallucination, zero misquotation).
    3. **High-Density Escape Valve**: If a genuinely high-density operational slide (e.g., full schedule/BOM table) cannot fit an overly minimalist template without losing critical operational facts, M3 flags a template swap back to M2 rather than mutilating the template.
  - Surface structural/edge similarity metrics in `build-slide --compare` across standard runs as well as `--replica` so M3 gets objective drift warnings.
- **Explicitly Rejected Alternatives**:
  - *Forcing M1 to guess exact word counts before templates exist*: conflicts with real 4A workflow where strategy precedes visual layout selection.
  - *Forcing 100% literal dump of all M1 `hardEntities` onto minimalist cover/agenda canvases*: mathematically guarantees template destruction.
- **Anti-Regression Guardrails**: Update `m3-capsule-worker.md`, `ir-contracts.md`, and `build-slide --compare` output tests in `tests/m3-capsule.test.mjs`.

### ADR-011 (A4): M4 QA Director Audit Rubric Upgrade (Fidelity, VI Coherence, Fact Accuracy, Zero Source-Deck Leakage)
- **Context & Observed Evidence**: With cross-deck borrowing (A1/A2) and M3 copy curation (A3), M4's blind audit must catch template distortion, multi-source style clashes, and leftover brand names/copy from borrowed reference decks — without falsely failing minimalist covers/agendas for moving secondary details to `speakerNotes`.
- **Decision & Rationale**: Focus M4 cold-start blind inspection (`references/m4-qa-director.md` & `m4-qa`) on four P0/P1 pillars:
  1. **Template visual fidelity** (geometry, container grammar, whitespace, zero unrequested boxes/banners);
  2. **Deck-wide VI coherence** across pages borrowed from different source decks;
  3. **On-slide factual & numerical fidelity** against M1's ledger (zero fabrication/distortion, permitting clean curation to notes);
  4. **Zero legacy reference-deck leakage** (no stray client names, logos, or copy from borrowed source slides).
- **Explicitly Rejected Alternatives**:
  - *Rigid string-presence checks requiring every raw M1 note on-slide*: penalizes clean visual restraint.
- **Anti-Regression Guardrails**: `tests/m4-qa.test.mjs` and updated `references/m4-qa-director.md`.

### ADR-012 (A5 & A6): Human-Natural AE Communication + Full Intermediate File Links + 5-Scenario Short-Circuit Routing
- **Context & Observed Evidence**:
  - Live parent transcripts showed robotic `[阿康·总控]` emoji/bracket prefixes, redundant `"正在等待..."` turns, English subagent role labels, parent overstepping to write ad-hoc Python scripts to scrape `.pptx` colors, and premature `check-env` startup calls.
  - Additionally, non-full-deck requests ("make only 2–3 slides", "pour my copy into this reference screenshot") need explicit short-circuit paths so AE never spins up unnecessary whole-deck stages.
- **Decision & Rationale**:
  - **AE Role & Tone (`SKILL.md`)**: AE owns Brief decomposition, chasing missing/ambiguous client info, stage handoffs, and clickable `file://` links for EVERY intermediate artifact (`brief.md`, `asset_manifest.json`, outline, `pages.json`, `gaps_report.json`, `selection_board.html`, `deck_blueprint.json`, `deck.json`, `compare.pdf`, `FIDELITY.md`). Ban emoji prefixes, bracketed role tags, redundant waiting messages, English role names, ad-hoc scraping scripts, and premature startup `check-env` (defer env check to M3 pre-render).
  - **5-Scenario Shortest-Path Routing Matrix (A6)**:
    1. *Full deck from Brief / doc*: Full 5-role pipeline with Checkpoints ① & ②.
    2. *Partial deck (1–5 slides or inserting slides into existing `.pptx`)*: Skip whole-deck storyline/TOC audit; if copy exists go straight to M2 Top-3 → M3 → M4; if topic-only run scoped M1 single-page reference → M2 → M3 → M4.
    3. *User-provided reference screenshot(s) + new copy*: Skip M0/M1/M2 entirely; AE asks one question (keep screenshot palette vs apply client VI), then straight to M3 (`inspect-ref` + `--replica` geometry lock + A3 slot-aware copy curation & source-copy sanitization) → M4 side-by-side audit.
    4. *Vector/scanned PDF 1:1 replica or refill*: Straight to M3 `pdf-extract-layout` (vector) or screenshot path (scanned).
    5. *Existing `.pptx` surgery / comment resolution / translation / master grafting*: Straight to M3 `mount` pipeline or VI master extraction.
- **Explicitly Rejected Alternatives**:
  - *Forcing all requests through the 5-stage full-deck pipeline*: massive waste on 1–3 slide and screenshot-refill requests.
- **Anti-Regression Guardrails**: Concise `SKILL.md` routing table check in `tests/module-isolation.test.mjs` and `scripts/dev_gate.mjs`.

### ADR-013 (P1–P3): Eliminate Source-Code Spelunking & Pipeline Startup/Intake Bottlenecks
- **Context & Observed Evidence**:
  - **P1**: All 4 parallel M3 workers independently spent 5–6 minutes reading 11–19 engine source files (`resolve.mjs`, `autofix.mjs`, `validator.mjs`, `gates.mjs`, `eval.mjs`, `macros.mjs`, `blobs.mjs`) before writing a single `layout.json`; M0/M1/M2 similarly read CLI source files due to missing exact syntax/schema examples.
  - **P2**: Startup spent 3m 12s, including 61 seconds calling `define_subagent` 5 times sequentially on the fly.
  - **P3**: M0 `collect-assets` accepted only a single `--dir`, lacked JPEG/PNG header integrity checks and `.pptx` source slide numbers, and M0 spent 6m 16s visually reviewing 26 images for aesthetic filtering.
- **Decision & Rationale**:
  - **P1**: Upgrade `references/ir-contracts.md` (keeping it compact and crisp — review `< 7.5 KB` cap or adjust cleanly in `SKILL_DEV.md` + `dev_gate.mjs` only if needed while preserving strict conciseness) and role manuals with exact copy-paste syntax for gradient fills, `stroke.dash`, `shadow`, full-bleed images, SVG paths, `{{data}}` binding, QA error codes, `selections.json`/`deck.json` schemas, and 1 minimal compilable `layout.json + data.json` reference sample; instruct workers to author directly from the cheatsheet and only inspect code on actual errors.
  - **P2**: Stop calling `define_subagent` 5× at runtime; dispatch directly via `self` (or host-preregistered role) with explicit Chinese role title + single manual path + contract paths.
  - **P3**: Upgrade `collect-assets` to accept multiple `--dir`, `--docx`, and `--pptx` inputs in one invocation with automatic SHA-256 deduplication, PNG/JPEG/WebP/GIF magic-byte integrity checks, and `.pptx` source slide numbers; explicitly forbid M0 from visual aesthetic curation.
- **Explicitly Rejected Alternatives**:
  - *Dumping full source code into prompts*: explodes token cost.
  - *Removing M0 integrity checks*: allows corrupt 0-byte or renamed files to break M3 builds downstream.
- **Anti-Regression Guardrails**: `tests/m0-intake.test.mjs` (multi-source dedupe + corrupt header detection + `.pptx` slide index) + `scripts/dev_gate.mjs` (`G06` manual size & hygiene checks).

### ADR-014: Permanent "Do-Not-Touch" Guardrails (Explicitly Rejected Optimizations)
- **Status**: Locked by Owner
- **Decisions & Rationale**:
  1. **Keep 2-Hour Preview Cache TTL**: Do NOT extend or disable the 2-hour expiration on downloaded template preview PNGs. **Why**: A short TTL is an intentional anti-laziness firewall preventing LLMs from silently reusing stale local previews from prior sessions instead of genuinely searching the library for each new Brief.
  2. **Do NOT Downgrade Subagent Models by Default**: Keep subagent dispatch at `inherit` unless explicitly requested by the user. **Why**: Battle telemetry confirmed clean-context `inherit` turns run in 3–4 seconds while preserving full reasoning and visual craft quality; latency came from source-spelunking, startup churn, and cloud I/O, not model speed.
  3. **Multi-Scenario Universality**: Never hardcode rules, prompts, or profiles to a single event/client case. Every mechanism must hold across pitch decks, seeding reports, corporate decks, event proposals, brand albums, data reviews, partial decks, and 1:1 replicas.
- **Anti-Regression Guardrails**: Documented permanently here and verified in every future review; never relax `preview-cache` TTL or force `flash` model downgrades in `SKILL.md` or CLI code.

---

## Round 2: Root-Cause Mechanism Hardening & 4A 6-Role Split (2026-12-13)

### ADR-015 (R0): Quality-Shift-Left & Per-Role Accountability Governing Rule
- **Context & Observed Evidence**:
  - In Round-2 live battle testing on a 24-slide deck (first 10 slides audited by QA), every P0/P1 defect flagged during blind audit traced directly to a specific upstream module or compiler primitive (`pptx-core` placeholder/safe-area/footer, M0 dirty images, M1 ledger units & sparse reference mining, M2 scenario starvation & ad-hoc SQL bypass, M3 simultaneous copy+layout editing causing AI-slop over-decoration).
  - Reflexively piling more checklist items onto QA masks upstream defects and increases rework latency without improving first-pass craft.
- **Decision & Rationale**:
  - **Retain independent cold-start QA Director (M5)** as the mandatory active gatekeeper at the current stage.
  - **Codify Quality-Shift-Left & Per-Role Accountability into `SKILL_DEV.md`**: Every recurring defect discovered by QA MUST be traced to its exact owning role or compiler primitive and fixed via an upstream mechanism/gate — NEVER by piling band-aid prose onto the QA checklist. The long-term north star is pushing upstream first-pass accuracy toward 100% so QA rework steadily approaches zero.
- **Explicitly Rejected Alternatives**:
  - *Removing QA Director immediately*: prematurely eliminates the blind safety net before upstream mechanisms are battle-proven.
  - *Adding prose warnings to QA manual for upstream failures*: creates rework loops instead of root fixes.
- **Anti-Regression Guardrails**: Recorded in `SKILL_DEV.md` Section 1 & 3 and enforced in M5 QA reports (every defect item tags its upstream owner `[M0|M1|M2|M3|M4|engine]`).

### ADR-016 (6-Role 4A Architecture): Physically Split M3 Visual Designer (3A Skeleton Lock) & M4 Copy Director (3B Pure-Text Copy Polish & Fill)
- **Context & Observed Evidence**:
  - Copying single-slide text out to a clean LLM session dramatically outperformed copy authored inside the skill. Root-cause diagnosis identified four structural bottlenecks: (1) M1 suffered cognitive dilution writing 20–30 slides of copy inside a 15-field technical JSON; (2) drafting and editorial polishing were conflated ("number reporting" instead of judgment criteria + priority advice); (3) JSON field fragmentation broke narrative momentum; (4) M3 Visual Designers simultaneously authoring 300-line coordinate `layout.json` files and ad-hoc editing M1 copy degraded BOTH template fidelity (mutating layouts to cram extra bullets/boxes/zebra fills) AND copy quality (crude truncation).
- **Decision & Rationale**:
  - Evolve the isolated pipeline from 5 roles to **6 physically-isolated 4A roles**:
    - `m0-intake` (**M0 实习生**): Multi-source intake, `.pptx` outline extraction & contact-sheet dirty-image screening.
    - `m1-strategy` (**M1 策略总监**): Pure-text borrowing from `>= 3` reference decks, storyline skeleton, `metricsLedger`, gap feedback.
    - `m2-provider` (**M2 美术指导**): VI contract + full-library 4-factor recommendation & Top-3 selection board.
    - `m3-capsule` (**M3 视觉设计师 · 3A**): **Blind to M1 long-form copy** — replicates template skeleton + full typography genes 1:1 into pure `layout.json` and cryptographically locks it (`layout.lock.json`), plus final compilation/packing.
    - `m4-copy` (**M4 文案指导 · 3B**): **Zero coordinates, zero style fields** — processes clean 4–6 slide batches (`plan-copy-batches`), polishes business copy (judgment standards, audience voice, cross-slide hooks, zero AI clichés) strictly within 3A's computed slot character budgets, writes pure-text `data.json` (plus semantic inline markup & elastic `repeat`/`table.rows`), and compiles a human-readable `work/copy_deck.md` (`validate-copy`).
    - `m5-qa` (**M5 质检总监**): Cold-start blind audit using existing HD single-slide renders + upstream owner attribution (keeping `m4-qa/index.mjs` as a backward-compat re-export shim).
  - Fast-lanes for 1–5 slide edits, screenshot refills, vector PDFs, and `.pptx` surgery remain short-circuited where appropriate.
- **Explicitly Rejected Alternatives**:
  - *Adding prose "please write better copy" or "please don't invent boxes" reminders*: band-aid prompts fail under high cognitive load.
  - *Forcing rigid 1:1 slot count lock*: broke legitimate ±1–2 parallel card/step/row scaling; solved cleanly via `type: "repeat"` and `table.rows`.
- **Anti-Regression Guardrails**: `scripts/dev_gate.mjs` (`G03`, `G04`, `G06`, `G07`, `G11`), `tests/module-isolation.test.mjs`, `tests/m4-copy.test.mjs`, and `tests/m5-qa.test.mjs`.

### ADR-017: Cryptographic Two-Stage Layout Lock & Compiler-Enforced Full Typography Gene Inheritance
- **Context & Observed Evidence**:
  - `workers.mjs` bundled M1's full text together with `refPngPath` into `brief.json`, causing M3 to mutate `layout.json` (flattening staggered typography, inventing subtitles/bullet lists/bottom cards/pill tags, adding unsolicited `#F8F2E8` zebra stripes on plain white tables).
  - Auditing `validator.mjs`, `resolve.mjs`, and `ooxml.mjs` uncovered three typography gaps: (1) `FORBIDDEN_DATA_STYLE_KEYS` omitted all typography keys (`fontSize`, `fontWeight`, `bold`, `italic`, `underline`, `color`, `highlight`, `align`, `lineHeight`, `letterSpacing`) and skipped `paragraphs`/`runs`; (2) `ooxml.mjs` lacked native `<a:highlight>`, fine-grained `fontWeight` (`300–900`), `cap`, and `strike`; (3) `mergeSlotBindingParagraphs` only inherited `runs[0]`, dropping inline emphasis/highlight/lead-in runs on bind.
- **Decision & Rationale**:
  - **Physical 3A/3B Isolation**: `plan-workers` writes separate `skeleton_brief.json` (zero M1 business copy) and `content_brief.json`. New `lock-layout` command verifies `detectUnslottedBusinessCopy`, computes exact per-slot `slotBudgets` via `computeDeckSlotBudgets`, renders a neutral skeleton check, writes `layout.lock.json` (`layoutSha256` + `allowedSlots` + `slotBudgets` + `inlineStyles`), and auto-harvests pure IR into `ir-cache` (pre-seeded cache hits auto-lock in 0s). `build-slide` enforces `sha256(layout.json) === lock.layoutSha256` (throwing `LAYOUT_LOCK_TAMPERED` on post-lock tampering).
  - **4-Layer Typography Gene Inheritance**:
    1. `ooxml.mjs` + `resolve.mjs` + `svg.mjs`: add native `<a:highlight>`, `fontWeight` (`300–900` mapped to system weight fonts with `b="1"` fallback), `cap` (`all|small`), and `strike`.
    2. `layout.json` (3A) locks both slot default run/paragraph typography AND template-defined `inlineStyles` (`em`, `hl`, `it`, `num`, `lead`) plus `repeat.itemTemplate` and `table` styles (`headerStyle`, `firstColStyle`, `cellStyle`).
    3. `validateSlideData` adds all typography override keys to `FORBIDDEN_DATA_STYLE_KEYS` (including inside `paragraphs`/`runs`).
    4. `data.json` (3B) inherits 100% typography via: (a) plain strings/arrays, (b) automatic `：`/`: ` lead-in splitting when template defines a 2-run lead+body slot, and (c) pure semantic inline markup (`**em**`, `==hl==`, `*it*`, or `{ text, role }`) resolved strictly against the template's locked `inlineStyles` (with a minimalist fallback guard: `==hl==` never invents neon yellow on a template without highlight styling).
- **Explicitly Rejected Alternatives**:
  - *Post-build `COPY_DENSITY_BLOAT` warning + prompt bans*: reactive band-aid instead of compile-time immunity.
  - *Allowing raw `color`/`fontSize` inside `data.json` runs*: leaks arbitrary styling from the copy layer into locked templates.
- **Anti-Regression Guardrails**: `tests/round2-root-fixes.test.mjs` covering `lock-layout`, `LAYOUT_LOCK_TAMPERED`, `<a:highlight>` XML order, `FORBIDDEN_DATA_STYLE_KEYS` typography rejection, auto-lead splitting, semantic inline markup, and `repeat` elastic scaling.

### ADR-018 (R1 / R2 / R3): `pptx-core` Engine Root Fixes — Palette-Adaptive Placeholders, Safe-Area/Edge `H01` Gate & Declarative Global `chrome.footer`
- **Context & Observed Evidence**:
  - Native placeholder PNG hardcoded dark `#1E293B` slate with `4.1:1 · 260x64` ratio text, jarring on festive/light decks.
  - `runV21HealthChecks` (`H01`) only checked canvas edge `720px`, passing slides with elements invading bottom `safeArea` (`y=672`, 4px from footer) and text hugging box bottom borders `< 4px`.
  - Parallel M3 workers omitted footers on P04/P05 and drifted header chrome colors because footers were manually hand-coded in each slide's `layout.json`.
- **Decision & Rationale**:
  - **R1**: Upgrade placeholder PNG generator (`media.mjs` + `resolve.mjs`) to derive soft themed background/border/accent from `contract.palette` and drop noisy dimension-ratio text, keeping native `<p:pic>` 1:1 right-click replacement intact.
  - **R2**: Enforce bottom `safeArea` containment (exempting `footer`/`pageNum`/`footnote`/`decor`/`chrome`/`isBackdrop`/`allowFullBleed` and hero covers) and `< 4px` tight bottom-edge text breathing checks inside `H01_SPATIAL_FIT`.
  - **R3**: Support declarative `contract.chrome.footer` (`text`, `showPageNumber`, `heightPx`, `fontSize`, `color`, `borderTopColor`, `skipPageTypes`) auto-injected during `resolveDeckToSceneGraph` onto `content` slides (auto-skipping `cover`/`section`/`ending` or slides with existing footer / `suppressChrome: true`).
- **Explicitly Rejected Alternatives**:
  - *Relying on every M3 worker to duplicate identical footer JSON*: error-prone under parallel execution.
- **Anti-Regression Guardrails**: Unit tests in `tests/round2-root-fixes.test.mjs` verifying themed placeholder bytes, `H01` safe-area/padding failures, and automatic footer injection/skipping.

### ADR-019 (R10b / R11a): M0 Intake Upgrade — `.pptx` Outline Extraction & Contact-Sheet Dirty-Image Screening
- **Context & Observed Evidence**:
  - M0 spent ~90s writing ad-hoc scripts to inspect an old client `.pptx` outline and spot external video links.
  - Unscreened social-media/reference images containing embedded wedding text, short-video caption bars, and unrelated titles flowed straight into `asset_manifest.json` and were embedded by parallel M3 workers.
- **Decision & Rationale**:
  - Add `--extract-outline` to `collect-assets` to emit `prev_deck_outline.json` (per-slide titles/text snippets, embedded media keys, external video/media broken-link warnings) in <1s.
  - Add `--contact-sheet` to `collect-assets` to assemble pure-JS 4x4 labeled PNG contact sheets (`work/asset_contact_sheet_*.png`) so M0 visually screens external/mixed folders in 1–2 image reads and tags watermarked/text-cluttered/off-topic assets `usable: false` before `plan-workers` exposes them downstream.
- **Explicitly Rejected Alternatives**:
  - *Asking 4 parallel M3 workers to individually `read_file` every candidate image before embedding*: pushes upstream intake hygiene onto downstream designers.
- **Anti-Regression Guardrails**: `tests/m0-intake.test.mjs` + `tests/round2-root-fixes.test.mjs` testing `--extract-outline`, external video detection, contact-sheet PNG generation, and `usable: false` filtering in `workers.mjs`.

### ADR-020 (R5a / R8 / R11b + Min-3-Ref-Decks Gate): M1 Strategy Reference Rigor & Universal Quantity-Unit Cross-Slide Audit
- **Context & Observed Evidence**:
  - M1 could lazily skip broad deck mining or consult only 1 deck without leaving a user-readable summary of borrowed decks.
  - `cross-slide-audit.mjs` unit regex only parsed currency/percent/time (`元|万|亿|%|天|个月|年`), completely missing headcount/count/duration units (`人|名|桌|组|场|轮|套|份|家|个|小时|分钟`), letting staff count contradictions slip past `audit-gaps` and `pack`.
- **Decision & Rationale**:
  - Introduce shared `packages/pptx-cli/src/shared/scenario-taxonomy.mjs` for universal multi-scenario classification across M1 (`strategy-deck-search.mjs`) and M2 (`recsys.mjs`).
  - Enforce a hard code gate in `validate-plan`: full-deck plans (`pages.length >= 6`, non-offline) MUST document at least **3 distinct `deckHash` entries** in `borrowedDecks` (`INSUFFICIENT_REF_DECKS` on violation), and auto-emit `work/ref_decks_summary.md` for user visibility.
  - Expose read-only `sourceFileId` metadata when `source_records` exists in SQLite (zero cloud SDK code in open-source repo).
  - Expand `cross-slide-audit.mjs` quantity parser to recognize count/headcount/duration units (`人|名|桌|组|场|轮|套|份|家|台|个|小时|分钟|h|min`).
- **Explicitly Rejected Alternatives**:
  - *Prompt-only reminder to "check 3 decks" and "write headcounts into metricsLedger"*: fails under LLM laziness and broken unit parsing.
- **Anti-Regression Guardrails**: `tests/m1-strategy.test.mjs` + `tests/round2-root-fixes.test.mjs`.

### ADR-021 (R5b / R6 / R7 / R9): M2 Universal Within-Scenario Calibration, Page-Type Tone, Unconditional Slot-1 M1 Pass-Through & Board UX
- **Context & Observed Evidence**:
  - Across 127K real indexed slides, star distributions are heavily skewed by industry (marketing/seeding decks dominate 4–5★, while 98% of event/gov/enterprise slides are 1–3★). Absolute star floors starved same-scenario pools, `--tone light` penalized dark/red-gold hero covers, and lacking `--scenario`/`--deck-scope` CLI flags caused M2 to bypass `provider_cli.mjs` with ad-hoc SQL that ignored structural slot matching.
  - Selection board lacked copy feedback, showed misleading `P3–P20` range headers for non-contiguous shared groups, and left empty slots when preview downloads 404'd.
- **Decision & Rationale**:
  - **Universal Algorithm Fixes (zero industry-specific patches)**:
    1. Shared `scenario-taxonomy.mjs` + **within-scenario relative star calibration** so 3★ standouts in 1–3★-heavy domains are not crushed by cross-industry 5★ marketing decks.
    2. **`--tone` scopes strictly to `content` pages**; `cover`/`section`/`ending` hero pages automatically allow strong/dark brand visuals unless `--strict-hero-tone` is set.
    3. **Page-nature weighting split** (atmosphere/hero pages emphasize same-scenario visuals; logic/table/framework pages enforce structural slot match first and fall back to high-craft `universal` skeletons) + explicit `--scenario` and `--deck-scope` CLI flags so M2 NEVER bypasses `provider_cli.mjs`.
  - **Slot #1 Unconditional M1 Pass-Through**: `borrowedFrom.contentPageId` bypasses star floors (`1–5★` allowed, excluding only broken/blacklisted rows) as Slot #1 badged `[M1参考原页 · ★X]`; Slots #2–#3 provide structurally-matched high-craft upgrades (`3–5★`).
  - **Board UX & Auto-Backfill**: Sticky progress bar (`已挑定 X / N 页`), per-page status badge (`默认 #1` -> `已挑定`), instant green toast + `execCommand` fallback + one-click `selections.json` download, exact non-contiguous group headers (`P3 / P7 / P13 / P20 共版选型`), and automatic Top-10 backfill on 404 preview download failures.
- **Explicitly Rejected Alternatives**:
  - *Adding a one-off `event` red-gold exception*: brittle single-case patch that breaks on dark tech launches or cultural albums.
- **Anti-Regression Guardrails**: `tests/m2-provider.test.mjs` + `tests/round2-root-fixes.test.mjs`.

### ADR-022 (R11c): M5 QA Director Direct HD Render Input & Upstream Owner Attribution
- **Context & Observed Evidence**:
  - `pack --prepare-audit` only exposed half-resolution side-by-side `compare_sheet_*.png`, causing QA to spend ~5 minutes re-rendering `output/compare.pdf` at 250 DPI and cropping individual slides.
- **Decision & Rationale**:
  - Expose `renderedPngPath` (already generated at full HD inside `work/slides/<pageId>/rendered.png`) on every `compareSheets[]` record returned by `pack --prepare-audit`, update `references/m5-qa-director.md` to inspect both `compare_sheet_<pageId>.png` and `renderedPngPath` directly, and require every defect item in `FIDELITY.md` to attribute its upstream owner (`M0/M1/M2/M3/M4/engine`) per ADR-015.
- **Explicitly Rejected Alternatives**:
  - *Removing visual QA inspection*: sacrifices final visual quality guarantee.
- **Anti-Regression Guardrails**: `tests/m5-qa.test.mjs` + `tests/round2-root-fixes.test.mjs`.

---

## Round 2 Addendum — Template-Guided Copy Mapping ("看模填词") (2026-12-13)

### ADR-023: Stage 3A → 3B Template-Guided Copy Mapping (`refPngPath` + `slotGuides` + `supportedInlineRoles` + `expectsLeadColon`)
- **Context & Observed Evidence**:
  - Real user workflow feedback revealed that when an LLM receives **the template reference PNG + the slide's strategy content** and maps "which distilled phrase fits which visual module", copy quality & minimalist restraint jump dramatically (e.g., recognizing a 1-character hero anchor + 4-character ribbon + clean negative space rather than stuffing bullets up to a geometric `maxCjkChars` ceiling).
  - Purely numeric `slotBudgets` without visual rhythm cues created two practical tensions between **Typography Gene Inheritance (ADR-017)** and **Copy Polish (ADR-016)**:
    1. On pure minimalist templates (no bold/highlight inline styles), M4's Markdown habit could spam `**em**` or `==hl==` and degrade visual restraint;
    2. Without knowing whether a slot carries a 2-run bold lead-in (`expectsLeadColon`), M4 either flattened the lead-in rhythm or inserted awkward colons on plain prose slots.
- **Decision & Rationale**:
  - **Keep M4 100% isolated from `layout.json` code/coordinates/hex values**, while passing the exact **editorial & visual-rhythm signals** M4 needs for "看模填词 + 做减法精修":
    1. **Stage 3A (`lock-layout` / `workers.mjs`)** auto-extracts and persists into `layout.lock.json`:
       - `refPngPath`: resolved template reference PNG path (zero `layout.json` geometry code);
       - `supportedInlineRoles`: exact inline emphasis roles defined by the template (`[]` for pure minimalist templates, `["em"]`, `["em","hl"]`, `["lead"]`, etc.);
       - `slotGuides`: per-slot pure-semantic metadata combining auto-detected `expectsLeadColon: true/false` (from 2-run differing-style paragraphs) with optional M3 Stage 3A `slotGuide` hints (`visualRole`, `rhythm`, `charHint`).
    2. **Stage 3B (`plan-copy-batches`)** forwards `refPngPath`, `supportedInlineRoles`, and merged `slotGuides` (with `slotBudgets`) into every `work/copy_batches/batch_XX.json`.
    3. **Stage 3B (`validate-copy`)** guards rhetorical alignment automatically: flags `UNSUPPORTED_INLINE_MARKUP` when M4 uses `==hl==` without `hl` support or spams `**em**` on pure minimalist (`supportedInlineRoles: []`) templates (escalated to hard error under `--strict-budgets` or heavy overuse), and warns `LEAD_COLON_MISMATCH` when a slot with `expectsLeadColon: true` omits `：` / `: `.
    4. **Prompt manuals (`m3-capsule-worker.md` & `m4-copy-director.md`)** standardize M4's 3-step **"看模填词"** workflow: inspect `refPngPath` + `slotGuides` → execute subtraction-first module mapping (push surplus detail to `speakerNotes`, never copy legacy template terms) → write pure-text `data.json` + `copy_deck.md`.
- **Explicitly Rejected Alternatives**:
  - *Hiding `refPngPath` from M4 completely*: leaves M4 blind to minimalist breathing room and module rhythm, encouraging additive copy stuffing up to `maxCjkChars`.
  - *Exposing raw `layout.json` to M4*: violates Stage 3A/3B cognitive isolation and re-introduces coordinate noise into copywriting.
- **Anti-Regression Guardrails**: `tests/m4-copy.test.mjs` + `tests/round2-root-fixes.test.mjs` + `G10` in `scripts/dev_gate.mjs`.

---

## Round 3 Battle-Test Root Fixes — Cohesive Visual Shell Trio, Rebalanced RecSys, Parallel M0/M1 & Choice-Card UX (2026-12-13)

### ADR-024: Parallel M0/M1(+Shell) Dispatch & Host Choice-Card UX (`ask_question`)
- **Context & Observed Evidence**:
  - In real 16-slide deck runs, M0 Intern spent ~3 min screening 64 images via contact sheets while M1 Strategy Director sat idle waiting for M0 even though 80% of M1's work (reading Brief, searching ≥3 reference decks, drafting storyline & `metricsLedger`) is independent of image screening.
  - At Pause #1, AE wrote 3 confirmation items as plain yes/no prose rather than using host interactive choice widgets (e.g. `ask_question`), breaking flow coherence.
- **Decision & Rationale**:
  - Dispatch **M0 Intern + M1 Strategy Director (+ optional 15s M2 Visual Shell Trio `search-shells`) concurrently** right after `work/brief.md` is written (when an old `.pptx` exists, run fast `<2s` `--extract-outline` first so M1 can inspect `prev_deck_outline.json` immediately).
  - Converge M0 + M1 via `audit-gaps --plan work/pages.json --assets work/asset_manifest.json --md-out work/gaps_feedback.md` before Pause #1.
  - Standardize Pause #1 & intake confirmations in `SKILL.md`: when the host provides an interactive multiple-choice widget (`ask_question`), bundle 2–3 structured multi-option decisions (outline scope, Shell Trio Style A/B/C pick, content-board review cadence) into choice cards instead of plain text questions.
- **Explicitly Rejected Alternatives**:
  - *Adding a separate 3rd pause solely for picking the visual shell*: increases user round-trips; folding the 3-style Shell Trio into Pause #1 keeps total pauses strictly at 2.
- **Anti-Regression Guardrails**: `SKILL.md` + `tests/round3-selection-and-strategy.test.mjs`.

### ADR-025: M1 Clean `audit-gaps` Filtering, M1→M2 Structural Schema Bridge & On-Demand Pure-Text Reference Source Reading (`fetch-ref-source`)
- **Context & Observed Evidence**:
  - `runAuditGaps` counted all 64 raw assets instead of filtering M0's `usable !== false` (18 clean images).
  - M1 authored Chinese `logicType` (`"并列"/"流程"/"对比"/"时序"`) and custom `topology` keys (`{ pattern, columns, cardCount }`) without `archetype`/`diagramFamily`/`keywords`, causing M2's structural factor (`sStruct`) to flatten at 64–74 and mis-recall photo-dump slides.
  - Real SQLite index rows only carry ~15-char `raw_title` metadata with zero body paragraphs, which is fine when the user supplies a detailed outline but misses strategy derivation & mechanism depth on thin briefs.
- **Decision & Rationale**:
  - Filter `usable !== false` inside `runAuditGaps` and report `screenedOutAssetsCount` in `gaps_feedback.md`.
  - Add a deterministic M1→M2 structural normalizer (`normalizePageStructuralIntent` in `m2-provider/index.mjs`) that maps BOTH English and Chinese `logicType`, `topology.pattern`/`columns`/`cardCount`/`rowCount`, and `title` nouns into exact `archetype`, `diagramFamily`, `minTextSlots`, and `keywords`, while tightening `m1-strategy-flatplan.md` & `validate-plan` warnings.
  - Add `deck_cli.mjs fetch-ref-source --deck <hash>` (`shared/strategy-deck-search.mjs` + `m1-strategy/index.mjs`): resolves `sourceFileId`/`fileName`, invokes any mounted local source-file hook (zero cloud code in public repo, strictly respecting `G03`/`G09`), and extracts pure text (`.pptx` XML unzip or `pdftotext` for `.pdf`) into `work/refs_source/<shortHash>_text.md` for thin-brief deep strategy study.
- **Explicitly Rejected Alternatives**:
  - *Requiring strict English-only `pages.json` hard errors that fail M1 on Chinese `logicType`*: brittle against natural LLM output; normalizing seamlessly in M2 PLUS guiding M1 in `m1-strategy-flatplan.md` is resilient.
- **Anti-Regression Guardrails**: `tests/m1-strategy.test.mjs` + `tests/round3-selection-and-strategy.test.mjs`.

### ADR-026: Pre-Selected 3-Style Visual Shell Trio (`search-shells`), Capped Anchor-Deck Soft Boost, Rebalanced RecSys & Mandatory M2 Contact-Sheet Pre-Audit
- **Context & Observed Evidence**:
  - Live visual audit of 12 candidate PNGs exposed 4 root selection defects:
    1. Cover, section dividers, and ending came from 3 clashing decks (dark black neon / pink-purple silk / blue corporate) with zero red-gold festive options despite client VI;
    2. Unconditional Slot-#1 `score: 92` pinning of M1's visually-blind `borrowedFrom` slides let 2★ full-bleed photo-caption dumps hijack default `#1` across 16 pages;
    3. Blanket `sCraft = Math.max(sCraft, 0.88)` for 3★ same-scenario slides inflated sloppy 3★ "2 photos on white / blue dashed border" slides to `craft=96–100`, beating true 4–5★ structured skeletons;
    4. M2 downloaded 48 PNGs and performed **0 `read_file` visual checks** before handing the board to the user.
- **Decision & Rationale**:
  - **1. Cohesive Visual Shell Trio (`provider_cli.mjs search-shells`)**: Query all decks for complete 3-piece shells (`cover + section + ending`, optional `agenda` — NEVER hard-requiring `toc > 0` because 60%+ top festive shells omit dedicated TOC slides), score by `--style-query` visual color/style match + `--scenario` + shell craft + usable structured content slide count, pick 3 visually distinct styles (A/B/C), download only ~9 PNGs, and stitch labeled horizontal strips (`work/shells/shell_A..C.png` + combined `work/shells/shell_trio.png`).
  - **2. Capped `--anchor-deck <hash>` Soft Boost**: Lock Cover/Section/Ending `#1` to the user's chosen Shell (`[主视觉套壳 · 同源]`); give content pages from `--anchor-deck` a **capped soft boost (`+12` pts)** ONLY when `sStruct >= 0.55`, `stars >= 3`, and not a pure photo-dump — preserving cross-deck borrowing of 4–5★ universal skeletons (+ VI recolor by M3) whenever the anchor deck lacks a required diagram/table, and enforcing cross-page dedupe + adjacent-archetype diversity.
  - **3. Rebalanced Content Craft & Photo-Dump Penalty (`recsys.mjs`)**: Replace blanket 3★ `sCraft >= 0.88` with a modest `+0.08` within-scenario calibration so genuine 4–5★ structured layouts clearly outrank sloppy 3★ photo dumps; apply a structural penalty (`-0.22`) to `evidence_showcase` / `photo:` full-bleed photo slides when matching structured logic/rules/process content pages; support explicit `--visual-query` / `--style-query` in `batch-search`.
  - **4. Quality-Gated M1 `borrowedFrom` Slot Placement**: If M1's `borrowedFrom` slide is `>= 3★` and structurally compatible, keep it in `#1` (or `#2` behind an anchor-deck match); if `<= 2★` or a pure photo-dump mismatched to a structured content page, **demote to Slot #3** badged `[M1策略原页 · 仅参考 ★2]` so high-craft structured layouts take default `#1`!
  - **5. Automatic M2 Pre-Audit Contact Sheets (`work/board_audit_sheet_*.png`)**: `batch-search` auto-stitches 4 pages × 3 cards (12 thumbs per sheet) into compact PNG audit sheets; `m2-art-direction.md` mandates M2 visually `read_file` all audit sheets and `--exclude` broken/off-theme candidates BEFORE presenting `selection_board.html` to the user.
- **Explicitly Rejected Alternatives**:
  - *Hard-locking all 16 content slides to `--anchor-deck`*: causes layout monotony and forces mismatched structures when a deck only has 3–4 generic card layouts.
  - *Hard-requiring `toc > 0` for shells*: eliminates the highest-craft festive/pitch decks in real libraries.
- **Anti-Regression Guardrails**: `tests/m2-provider.test.mjs` + `tests/round3-selection-and-strategy.test.mjs` + `G10` in `scripts/dev_gate.mjs`.

---

## Round 4 Battle-Test Root Fixes — Scenario Recall Repair, In-Place Locked Shells, Unchecked-as-Reselect Board, Zero-Python Shell Curation & `YuanMouPPT/` Workspace (2026-12-13)

### ADR-027: Scenario Domain Recall Chinese-Keyword Repair, Same-Scenario Content Rebalance & Source-Deck Transparency
- **Context & Observed Evidence**:
  - In a live 19-slide event-planning deck run (`--scenario event --anchor-deck <laimao> --style-query "红白 极简 红金 鎏金 晚宴"`), Channel 4 (`scenario_domain`) returned **0 rows across all 19 pages**, causing top-3 content candidates to be flooded by red-packaged FMCG / social-marketing / private-domain decks (`王老吉月报`, `金龙鱼社会化营销`, `京东超市私域`, `小红书留学通案`) instead of actual event/gala decks.
  - Root causes proven by direct code inspection:
    1. `detectScenario(..., 'event')` returns `matchedTerms: ['event']` (ASCII scenario ID only), and `sqlite-v2.mjs` used `activeScenario.matchedTerms` BEFORE `activeScenario.keywords` — executing `WHERE file_name LIKE '%event%'` against a Chinese PPT library (0 hits!).
    2. Because Channel 4 returned 0 rows, FTS style matching on `"红"` pulled red-colored marketing decks into the pool, while `recsys.mjs` gave same-scenario content pages only `+0.10` (~3 pts) and waived competing-scenario penalties for any `universal` slide.
    3. `searchSlidesV2` omitted `fileName` from candidate records, hiding each candidate's source deck from both M2 and the user on `selection_board.html`.
- **Decision & Rationale**:
  - Channel 4 (`scenario_domain`) ALWAYS prioritizes non-ASCII/Chinese `activeScenario.keywords` (up to 12 core domain keywords, `LIMIT 160`) rather than letting ASCII scenario IDs (`'event'`, `'pitch'`, `'seeding'`) starve recall, with an automatic broad same-scenario content backfill pass whenever strict archetype filtering returns `< 18` hits.
  - Raise same-scenario content affinity in `recsys.mjs` (`+0.22 * affinity` on `sStyle`, `+0.14` craft calibration for qualified non-photo-dump `midStarHeavy` 3★ slides) and apply a real competing-scenario discount (`-0.16` non-universal / `-0.10` universal) so off-domain decks never hijack the board on color-word collisions alone.
  - Include `fileName`, `sameScenarioMatch`, and `scenarioAffinity` on every returned candidate and display the source deck name + `[同场景]` badge directly on `selection_board.html` cards.
  - **Addendum (Hierarchical Deck-First Scenario Classification & Taxonomy Completeness)**: Expand `SCENARIO_TAXONOMY` with missing high-frequency digital/CRM/report/launch terms (`私域`, `小程序`, `用户运营`, `社群运营`, `双十一`, `京东`, `天猫`, `代运营`, `月报`, `周报`, `季报`, `上市`, `售卖`) and evaluate `file_name` strictly BEFORE falling back to slide-level `business_topic`/`raw_title` when `file_name` is generic — preventing app-retention or e-commerce promo decks (e.g. `卡萨帝小程序用户运营` / `东阿阿胶双十一电商运营`) from leaking into `event` via micro slide topics like `"签到活动"`.
- **Explicitly Rejected Alternatives**:
  - *Hard-filtering out all cross-scenario decks*: breaks genuine fallback when a specialized diagram/table truly does not exist in the target scenario's decks.
- **Anti-Regression Guardrails**: `tests/round4-selection-ux-and-recall.test.mjs` + live-DB `--scenario event` assertion.

### ADR-028: In-Place Locked Shell Pages, Default-Unchecked Reselection Semantics & No-Choice-Card Pause #2
- **Context & Observed Evidence**:
  - After the user picked Visual Shell B at Pause #1, `selection_board.html` still presented 3 competing choices for Cover, Section Dividers (×3), and Ending, wasting attention and preview downloads.
  - All content rows defaulted to `#1 checked` (`其余默认 #1`), giving the user no way to leave unsatisfactory pages unchecked to trigger targeted re-selection.
  - At Pause #2, AE invoked `ask_question`, blocking the user from simply pasting their copied selection JSON back into chat.
- **Decision & Rationale**:
  - **In-Place Locked Shells (`shellLocked: true`)**: When `--anchor-deck` resolves a chosen shell, `batch-search` locks Cover / Section / Ending (and Agenda when the shell includes one) directly to the chosen shell slide without searching 2 competing decks; `selection_board.html` renders them in their exact page sequence as compact read-only locked bars (`[已锁定主视觉套壳 · 无需重选]`) and auto-includes them in `lockedShell`. `board_audit_sheet_*.png` focuses exclusively on unlocked content pages needing visual audit.
  - **Default-Unchecked = Automatic Reselect**: Content cards render unchecked by default (clicking an active card unchecks it). Top bar tracks `已锁定套壳 X 页 ｜ 已选正文 Y / Z 页 ｜ 未勾（待重选）W 页`. Exported JSON uses `{ lockedShell, selected, reselect }`. `batch-search` gains `--pages P07,P12` and `--reselect-from <selections.json>` (auto-excluding rejected cards from prior rounds, re-searching ONLY unchecked pages, and preserving user-picked pages); `build-blueprint` accepts both structured `{ lockedShell, selected, reselect }` and legacy flat `{ P01: "CP_..." }` maps (rejecting non-empty `reselect` unless `--allow-partial`).
  - **Pause #2 Interaction Rule**: Strictly forbid calling `ask_question` at Pause #2; AE presents the board link & summary in chat prose so the user directly pastes back the copied JSON.
- **Explicitly Rejected Alternatives**:
  - *Removing Cover/Section/Ending entirely from `selection_board.html`*: loses spatial sight of where dividers sit in the deck storyline; compact in-place locked strips preserve full deck continuity with zero re-picking friction.
- **Anti-Regression Guardrails**: `tests/round4-selection-ux-and-recall.test.mjs` + `tests/m2-provider.test.mjs`.

### ADR-029: Native Multi-Shell Curation (`search-shells --decks / --limit 9`) & Zero-Python Chinese HTML Shell Trio Board (`shell_trio.html`)
- **Context & Observed Evidence**:
  - During Pause #1 visual shell curation, M2 probed 4 separate `search-shells` runs and fell back to an ad-hoc `python3 PIL` script solely because `search-shells` lacked a `--decks h1,h2,h3` compose mode and pure-JS PNG stitching only rendered tiny numeric ticks (`1-1`, `1-2`) without Chinese style headers or slot labels.
- **Decision & Rationale**:
  - Extend `provider_cli.mjs search-shells` with wider pool support (`--limit` up to 12) and explicit multi-deck curation/composition (`--decks <hash1,hash2,hash3>` + optional `--labels "方案A风格|方案B风格|方案C风格"`).
  - Auto-generate a self-contained, zero-Python **`shell_trio.html`** comparison board alongside `shell_trio.png` displaying full Chinese style titles, deck filenames, star ratings, usable body page counts, and clearly labeled `封面 / 目录 / 章节 / 封底` preview cards.
- **Explicitly Rejected Alternatives**:
  - *Adding a Python/Cairo/Canvas dependency for Chinese PNG text rendering*: violates `G01` (0 npm deps, 0 Python).
- **Anti-Regression Guardrails**: `tests/round4-selection-ux-and-recall.test.mjs` + `G01` in `scripts/dev_gate.mjs`.

### ADR-030: `YuanMouPPT/` Standard Project Working Directory, Deliverable-First Checkpoint UX, AE Role Guardrail & Compact Role Outputs
- **Context & Observed Evidence**:
  - At Pause #1, AE emitted empty chat text (`content: undefined`) together with a collapsed artifact + `ask_question`, leaving the user searching for deliverables while raw `pages.json` was unreadable to humans.
  - When the user asked to drop P19, AE hand-edited `pages.json` directly instead of messaging M1, leaving `gaps_report.json` / `gaps_feedback.md` stale at 20 pages.
  - Generic `work/` project folders collide with user folders; oversized `ref-deck-outline` JSON outputs overflowed 20KB stdout truncation; oversized `asset_manifest.json` caused M2 to invoke temporary `python3 -c` one-liners to list usable images.
- **Decision & Rationale**:
  - Rename the default per-project working directory from `work/` to **`YuanMouPPT/`** across CLI defaults, `SKILL.md`, `ir-contracts.md`, and all 6 role manuals (preserving backward compatibility whenever callers pass explicit paths or legacy `work/deck.json` exists).
  - **Checkpoint Deliverable-First Iron Rule & AE Boundary**: Whenever pausing (Pause #1 with `ask_question`, Pause #2 without `ask_question`), AE MUST place a visible clickable deliverable list + 1-line summary at the top of the chat message (never empty text + collapsed artifact); AE NEVER hand-edits `pages.json` (all page edits go via `send_message` to M1 to refresh `validate-plan` + `audit-gaps` atomically).
  - **Compact Human/Agent Outputs**:
    - M0 `collect-assets` auto-writes concise `YuanMouPPT/assets_summary.md` (1 row per usable asset);
    - M1 `validate-plan` auto-writes human-readable per-slide `YuanMouPPT/outline.md`;
    - M1 `ref-deck-outline` emits compact per-page entries by default (stripping null noise + compact line summary; `--full` preserves verbose schema), slashing stdout size by ~60%.
  - **Addendum (Machine-Enforced Plan/Gaps Freshness Gate)**: `audit-gaps` records `planPagesCount` and `planSha256` inside `gaps_report.json`; `batch-search` automatically checks sibling `gaps_report.json` when present and hard-fails with `STALE_GAPS_REPORT` if `pages.json` was modified after `audit-gaps` without re-running M1 `validate-plan` + `audit-gaps` (override only via explicit `--allow-stale-gaps`).
- **Explicitly Rejected Alternatives**:
  - *Breaking backward compatibility for explicit `--out work/...` flags*: unnecessary and would break existing user scripts/tests.
- **Anti-Regression Guardrails**: `tests/round4-selection-ux-and-recall.test.mjs` + `G04`/`G06` in `scripts/dev_gate.mjs`.

### ADR-031: `pptx-core` IR Normalization (`valign`/`alignItems`/`textbox` Styling), Scoped `repeat` Local Coordinates, `inlineStyles` Propagation, Dynamic Table Column Tracks & `placeholder` Override
- **Context & Observed Evidence**:
  - A 22-slide live end-to-end audit plus cold-start Red-Team + Blue-Team code review exposed 5 silent compiler failure modes causing massive downstream rework:
    1. `ir-contracts.md` documented lowercase `valign`, while `resolve.mjs` only read camelCase `vAlign` (causing 19/19 slides to silently lose vertical centering); similarly `flex.alignItems` (only `align` read), `repeat.layout: "column"` (rejected by `validator.mjs`), and `textbox` nodes with `fill`/`stroke`/`radius` silently dropped box styling.
    2. Inside `repeat`, nested `group` / `layers` / `itemTemplate.rect` ignored `solvedLayout.cells[i]` offsets and stacked all items at `(0,0)` with 100% overlap; meanwhile, global `type: "group"` MUST remain absolute-coordinate to preserve all 6 commercial vector macros in `macros.mjs`.
    3. `instantiateRepeatItem` only merged `repeatNode.inlineStyles` + `n.inlineStyles`, dropping `ctx.contract.inlineStyles` and `ctx.slideInlineStyles` so `**em**` / `==hl==` typography gene inheritance failed inside every card.
    4. `resolveTrackSizes` parsed `{ width: 820 }` via `Number.parseFloat("[object Object]") === NaN`, collapsing 3/3 tables to equal `1fr` columns; additionally, mismatched `colWidths.length` vs actual table columns produced blank trailing columns or dropped columns.
    5. `resolve.mjs` checked `Boolean(node.placeholder) || !hasExplicitSrc`, causing `placeholder: true` (also written by `ir-cache.mjs` on cache harvest) to swallow valid Stage 3B images.
- **Decision & Rationale**:
  - Support both `vAlign` and `valign`, both `align` and `alignItems` in `flex`, accept `repeat.layout: "column"` in `validator.mjs` & `resolve.mjs`, and allow `textbox` with explicit `fill`/`stroke`/`radius`/`shadow` to compile through visual box styling (while `ir-contracts.md` still canonically recommends `shape` for bordered cards/pills).
  - Scope local coordinate offset & scaling strictly to `repeat` item instantiation (never global `group`), covering both `group` and `layers` and stripping absolute `itemTemplate.rect` binding to `cells[i]` while preserving aspect ratio for circles/ellipses/icons.
  - Propagate `{ ...(ctx.contract?.inlineStyles || {}), ...(ctx.slideInlineStyles || {}), ...(repeatNode.inlineStyles || {}), ...(n.inlineStyles || {}) }` into `instantiateRepeatItem`.
  - Extend `resolveTrackSizes` to accept `{ width, px, fr }` track objects and normalize table column tracks against `max(sum(colSpan || 1))` across header + body rows, scaling proportionally to fill `box.wPx` without breaking merged headers.
  - Override `node.placeholder: true` whenever an explicit valid `src`/`imageSrc` binding is supplied in Stage 3B (solving both 3B photo injection and `ir-cache` reuse).
- **Explicitly Rejected Alternatives**:
  - *Changing global `type: "group"` to relative coordinates*: breaks all 6 commercial macros in `macros.mjs` and existing tests.
  - *Trimming table columns strictly by `headers.length`*: breaks multi-column `colSpan` headers in data/financial tables.
- **Anti-Regression Guardrails**: `tests/round5-engine-qa-and-recsys.test.mjs` + existing `tests/v21-compiler-autofix-and-craft.test.mjs`.

### ADR-032: Zero-Duplicate Master Footers, Composite-Surface Auto-Contrast `chrome.footer` & Zero-Dep CSS-Angle Gradient `H02` Sampling
- **Context & Observed Evidence**:
  - Enabling `contract.chrome.footer` caused 11 content slides to suffer duplicate overlapping footers because `build-and-pack.mjs` bound `useContentLayout: true` -> `ooxml.mjs` `slideLayout2.xml`, which unconditionally drew `brandLabel` + `<a:fld type="slidenum">` at `(48, heightPx - 32)`. Meanwhile, `resolve.mjs` `/footer/i` falsely suppressed `chrome.footer` on slides containing an unrelated `footer_mark` node.
  - Dark-background content slides dropped `chrome.footer` because footer text stayed dark gray, whereas inverting strictly by `slide.background` would turn white-card-over-red-background slides invisible (`1.03:1`).
  - `gates.mjs` `H02` averaged all gradient stops against `#FFFFFF` `slideBgColor`, falsely flagging crisp white headlines sitting over the opaque `#C41E24` end of a photo gradient scrim (`1.99:1`).
- **Decision & Rationale**:
  - When `contract.chrome?.footer` is active (`enabled !== false`), `compileSlideCapsule` / `ooxml.mjs` disables redundant master `brandLabel` & `sldNum` rendering on `slideLayout2.xml` (or selects blank layout), giving `chrome.footer` single-source ownership. Tighten `hasExistingFooter` detection to `role === 'footer' || id === '__chrome_footer__'` (no greedy `/footer/i`).
  - Resolve `chrome.footer` contrast in a post-layout pass by compositing `slide.background` + underlying opaque shapes covering `>= 45%` of the footer bounding box (reusing surface composition math), automatically flipping footer text, page number, and `borderTopColor` to light tones ONLY when the actual surface directly under the footer is dark.
  - In `gates.mjs` `H02`, evaluate linear gradient scrims along the exact CSS angle (`ooxml.mjs` convention) at the left, center, and right points of the actual rendered `textLayout.lines` bounding box. When a scrim covers an underlying `image` and its effective alpha at the text is `>= 0.78`, compute contrast directly against the scrim color; when `< 0.78` over an `image`, keep `coveredByImage = true` (zero pixel decoding, preserving `G05` browser isomorphism).
- **Explicitly Rejected Alternatives**:
  - *Forbidding all bottom-band nodes in `lock-layout`*: misdiagnoses the `ooxml.mjs` root cause and falsely blocks legitimate bottom banners, arrows, footnotes, and 1:1 screenshot replicas.
  - *Inverting `chrome.footer` solely from `slide.background`*: breaks dark-framed white-card slides (`1.03:1` white-on-white).
  - *Decoding JPEG/PNG image pixels inside `pptx-core`*: violates `G05` (zero-dep browser isomorphism).
- **Anti-Regression Guardrails**: `tests/round5-engine-qa-and-recsys.test.mjs` + `G05` isomorphism gate.

### ADR-033: Stage 3A Font-Accurate Slot Budgets, Neutral Wireframe Skeleton Preview, `ir-cache` Recovery & Balanced Multi-Page Asset Routing
- **Context & Observed Evidence**:
  - `computeDeckSlotBudgets` read `node.text?.lines?.[0]?.runs?.[0]?.fontSizePt || 14`; because Stage 3A skeletons have empty text, `lines` was empty and every slot across all 22 slides defaulted to `14pt` (up to 5× budget error on 38pt headlines), while empty `repeat` containers produced zero sub-slot budgets and `extractLayoutSlotMetadata` missed `image` nodes nested inside `repeat.itemTemplate`.
  - `runLockLayout` read only `layout.selectedTemplateId` (omitting `skeleton_brief.json` fallback), yielding 0% `ir-cache` harvest across 22 slides; `lock-layout --compare` rendered blank white cards because `data = {}`.
  - `workers.mjs` hardcoded `.slice(0, 8)` on usable assets, starving M4 on 30-photo projects (15 photos unused, 1 confetti photo reused 3×).
- **Decision & Rationale**:
  - Fix `computeDeckSlotBudgets` to fall back to `sourceParagraphs[0].runs[0].fontSizePt` (and raw template `fontSize`), virtually instantiate 1 preview item for empty `repeat` nodes so sub-slot budgets are always generated, and recurse into `repeat.itemTemplate` in `extractLayoutSlotMetadata` to collect nested `imageSlots`.
  - In `runLockLayout`, fall back to sibling `skeleton_brief.json` for `selectedTemplateId`; compute `layoutSha256`, purity check, and `ir-cache` harvest on the untouched raw layout FIRST, then inject in-memory neutral wireframe preview data (driven by real `slotBudgets`, `slotGuide.rhythm`, `parallelItemHint` / `columns`, and sample table rows) when `--compare` renders `compare_skeleton_*.png`, returning pre-compile `H01`/`H02` checks and a non-blocking `TEMPLATE_IMAGE_DROPPED` warning when a `>= 2` image-slot template is converted to 0 image nodes.
  - Replace `.slice(0, 8)` in `workers.mjs` with up to 24 compact usable assets ranked by orientation match + title/coreMessage relevance + per-page staggered rotation (plus `assetsSummaryPath` pointer for 100+ asset decks), and clarify in `skeleton_brief.json` that `usesTable`/`parallelItemHint` are content hints that MUST NOT override the user's selected template visual geometry.
- **Explicitly Rejected Alternatives**:
  - *Dumping unbounded 200+ asset lists into every page's `content_brief.json`*: bloats M4 context tokens on large enterprise archives.
  - *Hardcoding `repeat` wireframe preview to 3–4 items*: distorts 2-column or 6-grid templates.
- **Anti-Regression Guardrails**: `tests/round5-engine-qa-and-recsys.test.mjs`.

### ADR-034: Single-Source `parseFidelityReport` Gate (`cleanPass` Priority, Zero-P0 Circuit Breaker & Audit History Closure)
- **Context & Observed Evidence**:
  - `parseFidelityReport` was duplicated verbatim in both `shared/fidelity-helpers.mjs` and `m5-qa/index.mjs`, with `cli/deck.mjs` injecting the `m5-qa` copy.
  - Two opposite bugs existed in its `round >= 2` logic: (1) `qa-audit` omitted `requirePriorHistoryForRound2`, so any `Round: 2` report set `circuitBreakerAllowed = true` and returned `passed: true` EVEN WHEN `p0Count > 0`; (2) `pack --strict-final` enabled `requirePriorHistoryForRound2`, rejecting genuine `91/100, P0: 0, Round: 3` passes because neither `pack --prepare-audit` nor `qa-audit` wrote receipts into `output/history/`, forcing `FIDELITY.md` to be rewritten as `Round: 1`.
- **Decision & Rationale**:
  - Delete the duplicate implementation in `m5-qa/index.mjs` and make `shared/fidelity-helpers.mjs` the single source of truth (re-exported by `m5-qa/index.mjs` with `upstreamAttribution`).
  - Evaluate `cleanPass = (score !== null && p0Count !== null && score >= 80 && p0Count === 0)` FIRST: any `cleanPass` with valid `Render-SHA256` passes unconditionally regardless of `Round: 1/2/3`.
  - Circuit breaker (`round >= 2`) NEVER bypasses `p0Count > 0` and enforces a hard score floor `score >= 70`. Add a non-blocking warning when the top `Score` diverges from the sum of scored rubric rows, and record a lightweight failed-audit receipt when `qa-audit` fails so legitimate Round 2 circuit-breaker flows close cleanly without extra CLI flags.
- **Explicitly Rejected Alternatives**:
  - *Adding a new `--accept-round2-waiver` CLI flag*: adds CLI/manual bloat near the `deck.mjs < 150L` and `SKILL.md <= 10KB` budgets.
- **Anti-Regression Guardrails**: `tests/round5-engine-qa-and-recsys.test.mjs` + `tests/m4-qa.test.mjs`.

### ADR-035: Cell-Isolated Cross-Slide Consistency Audit & Pre-QA Hard Gate Surfacing
- **Context & Observed Evidence**:
  - `build-and-pack.mjs` `extractXmlText` joined all `<a:p>` paragraphs and table cells with `' '`, letting `cross-slide-audit.mjs` match across table rows into the next row's clock timestamp (`20:40` -> `"20"`), falsely failing `METRICS_LEDGER_CONFLICT` ONLY at `--strict-final` after M5 blind audit had already completed.
  - Multi-number composite `metricsLedger` strings failed `parseMetricQuantity`, bypassing structured comparison.
- **Decision & Rationale**:
  - Join XML paragraphs/table cells with `'\n'` in `extractXmlText` and `m4-copy`, skip `HH:MM` clock timestamps unless the expected ledger value is itself a clock time, extract all `(value, unitKind)` tuples from composite ledger strings for same-dimension validation, and allow safe contiguous stem matching ONLY when stripping a trailing qualifier (`时长`/`人数`/`数量`/`金额`/`比例`/`规模`) leaves `>= 3` CJK chars AND the matched number shares the exact same unit dimension.
  - Surface `crossSlideAudit` and hard `healthFailures` as `ok: false` in `pack --prepare-audit` (while still writing `compareSheets` for diagnosis) so upstream errors are caught BEFORE spending M5 blind-audit tokens.
- **Explicitly Rejected Alternatives**:
  - *Disabling/relaxing checks on composite `metricsLedger` strings*: disables ~89% of real-world strategy ledgers.
  - *Discontinuous fuzzy CJK phrase regexes*: high false-positive risk across business/marketing decks.
- **Anti-Regression Guardrails**: `tests/round5-engine-qa-and-recsys.test.mjs`.

### ADR-036: All-Scenario Safe M2 Recall/Diversity/Hue Harmony, M4 Contract Clarity & M0 Atomic Asset Screening
- **Context & Observed Evidence**:
  - In `m2-provider`: `scoreCapacityTierMatch` was dead code (causing `usesTable: true` pages to pick non-table text columns), `isPhotoDumpSlide` gate (`0.82`) was too weak on logic pages, `lookupSlideById` bypassed `sameScenarioMatch` & real scoring, Chinese punctuation inside page titles broke query tokenization, and identical candidates repeated across 4+ pages on `selection_board.html`.
  - In `m4-copy`: 3/4 workers initially wrote flat `data.json` for lack of a 10-line canonical example in `m4-copy-director.md`; `validate-copy` skipped shared-layout pages because it did not read `worker_plan.json` `lockPath`; and `m0-intake` lacked an atomic CLI to drop/keep screened assets without inline `node -e`.
- **Decision & Rationale**:
  - **M2 All-Scenario Upgrades**: Wire `scoreCapacityTierMatch` into scoring (strongly favoring real table/matrix templates when `usesTable: true`); tighten `isPhotoDumpSlide` gate on logic pages (`0.82 -> 0.48`); enforce **Selected + Rank #1 hard cross-page dedupe** (preserving `sharedLayoutGroup`) plus **Rank #2/#3 soft penalty** (avoiding candidate starvation in 30–50 slide decks); add symmetric 7-family hue harmony scanning ONLY pure visual columns (`background`/`tone_chrome`/`visual_traits`, excluding non-color idioms like `小红书`/`白皮书`/`金融`/`黑科技`/`蓝牙`) with strong effect on `atmosphere` pages and zero penalty on recolorable white-bg `logic` skeletons; fix Chinese punctuation splitting in `expandQueryTerms` and real scoring in `lookupSlideById` (strictly forbidding topic extraction from `borrowedDecks` filenames).
  - **M4 & M0 Hygiene**: Add a compact `{ pageId, slots, speakerNotes }` example in `m4-copy-director.md`, reference `plan-copy-batches` cleanly in `SKILL.md` (keeping `<= 10KB`), teach `validate-copy` to resolve shared `lockPath` from `worker_plan.json` (gracefully optional for 1–3 slide quick runs), reject invalid/`usable:false` image paths and warn on `>= 3×` same-image reuse while keeping empty `imageSlots` warning-only (preserving native replaceable placeholder contract); add `deck_cli.mjs screen-assets --manifest <path> --drop/--keep` in `m0-intake` (atomically refreshing `assets_summary.md`, keeping `cli/deck.mjs < 150` lines); clarify in `m2-art-direction.md` that M2 stops cleanly at `deck.json`.
- **Explicitly Rejected Alternatives**:
  - *Hard-deduping all Top-3 candidates across every page*: starves long 30–50 slide decks (training/seeding/reports) and breaks `sharedLayoutGroup`.
  - *Extracting topic tokens from `borrowedDecks` filenames*: introduces competitor brand/zodiac bias.
  - *Hard-failing empty `imageSlots` in `validate-copy`*: breaks no-photo pitch drafts, 1:1 text replicas, and native replaceable placeholder contract.
- **Anti-Regression Guardrails**: `tests/round5-engine-qa-and-recsys.test.mjs` + `G01`–`G12` in `scripts/dev_gate.mjs`.

### ADR-037: Pure-JS Isomorphic Source `.pptx` 1:1 Layout Extraction (`extract-pptx-layout`) & Safe Media/Cache Handling
- **Context & Observed Evidence**:
  - Live Round-6 battle-test (`P04`, `P07`, `P09`, etc.) showed that reconstructing complex commercial templates purely by eyeballing a 2D PNG caused M3 to miss delicate textures/arcs, invent white rounded cards or red accent bars, flatten staircases, and mutate neutral black template typography into red/gold — even though **17 of 20** selected templates (and 49,435 slides / 39% of the full library) already have original `.pptx` OOXML source files!
  - Cold-start Red-Team audit (`3712a341-bbd2-4429-bd0f-0bb4b7cad5e1`) surfaced 6 concrete OOXML & compiler pitfalls that must be fixed structurally before extraction works on wild decks:
    1. `resolve.mjs:1505` only parsed `node.trapezoid` and silently dropped `node.svgPath` / `node.d` / `node.customPath` on `type: "shape"` (while `ooxml.mjs:137` `xfrmEl` omitted `flipH`/`flipV`);
    2. Real `.pptx` files use varied `p:sldSz` (`960×540`, `4:3`, `2560×1440`), `<p:sldIdLst>` slide ordering (not `slideN.xml` filename order), `slideMaster` -> `slideLayout` -> `slide` non-placeholder chrome, `<p:bg><p:bgRef>` & `<p:bg><a:blipFill>` (which Deck IR represents as `nodes[0]` full-bleed `image` backdrop), `<p:style><a:fillRef|lnRef|fontRef>`, `<p:sp><a:blipFill>`, `<a:defRPr>`/`<p:txStyles>` inheritance, and `<a:avLst>` adjustments;
    3. Naive HSL saturation gating (`S < 0.14`) misclassifies neutral warm beige (`#E8DFD5`, `S = 0.294`) and cool slate (`#DCE4EE`, `S = 0.346`) cards as chromatic and paints them bright brand red;
    4. Assigning slot names in raw `<p:spTree>` z-order blindfolds M4 against `refs/P0X.png`;
    5. Wild `.pptx` files contain `.emf`/`.wmf`/`.bmp`/`.tif` media that crash `inspectImageBytes`, and SmartArt/Chart `<p:graphicFrame>` nodes need explicit diagnostics;
    6. `blobs.mjs` resolved relative paths only against `baseDir` (`YuanMouPPT/`), and `ir-cache.mjs` would poison global cache entries referencing local `extracted_media/`; meanwhile `gates.mjs` `H01` overlap and `H03` thin-image checks falsely flagged `role: "decor"` textures/watermarks.
- **Decision & Rationale**:
  - **Engine Prerequisites**: Support `svgPath`/`d`/`customPath` on `type: "shape"` and `isBackdrop`/`role` on `type: "svgPath"` in `resolve.mjs`; emit `flipH`/`flipV` in `ooxml.mjs` `xfrmEl` & `svg.mjs`; exempt `role === 'decor' || isBackdrop` from `H01` overlap and `H03` thin-PNG gate in `gates.mjs`; extend `collectSlideMediaAssets` in `blobs.mjs` with extra base dirs (`layoutDir`), and skip global `ir-cache` write when a layout embeds non-slotted local `extracted_media/`.
  - **Pure-JS Isomorphic Extractor (`packages/pptx-core/src/surgery/extract-layout.mjs`)**: 100% browser-isomorphic (`0 node:*`, `0 Buffer`). Reads slide via `<p:sldIdLst>`, normalizes `p:sldSz` -> target `1280×720`, inherits `slideMaster` -> `slideLayout` -> `slide` non-placeholder visual geometry & `<p:bg>`/`<p:bgRef>` (emitting background `blipFill` as `nodes[0]` `isBackdrop: true, allowFullBleed: true, role: "decor"`), flattens nested `<p:grpSp>` transforms, converts `<a:custGeom>` to normalized `svgPath`, extracts `<a:tbl>` natively, probes media bytes (cleanly skipping/warning unsupported `.emf`/`.wmf`/`.bmp`/`.tif`), reports SmartArt/Chart in `unsupportedGraphicFrames`, classifies master/layout/background/tiny/ribbon pictures as static `decor` vs slide-level hero (`>=75%` JPEG -> `slot: "hero_bg", placeholder: true, isBackdrop: true`) and foreground photos (`4%..75%` -> `slot: "img_N", placeholder: true`), clears text runs to `""` while preserving baseline font/size/weight/color/align and recording objective `origCharCount`/`origLineCount`/`spatialZone` in visual reading order (`title`/`subtitle`/`slot_01..NN`, zero `origSampleLang` heuristic), and outputs an M3-only `origTextPreview` sidecar outside `layout.json`.
  - **RGB Chroma Neutral-Preserving Accent Recolor (`--recolor-accent`)**: Gate chromaticity on **RGB Chroma** `(max - min) / 255 >= 0.16` (preserving neutral black, gray, beige `#E8DFD5`, slate `#DCE4EE`, white), substituting target palette accents before applying `<a:lumMod>`/`<a:lumOff>`/`<a:tint>`/`<a:shade>` for `schemeClr` and preserving HSL lightness `L` for chromatic `srgbClr`.
  - **CLI Entry (`deck_cli.mjs extract-pptx-layout`)**: Supports both 100% open-source `--pptx <file.pptx> --page <N>` AND optional `--template-id <slideId> --db <sqlite>` (resolving source via `shared/strategy-deck-search.mjs` `loadOptionalLocalSourceFetcher()`, zero private strings in open-source). Refactor `mount..move` routing into `m3-capsule/mounted.mjs` `runMountedCli` to keep `cli/deck.mjs` well below the 150-line `G04` cap.
- **Explicitly Rejected Alternatives**:
  - *Using LibreOffice or Python `python-pptx` for source extraction*: violates `G01` zero-Python / zero-deps and loses exact OOXML transforms & `<a:custGeom>`.
  - *Embedding `origSampleLang` heuristics or original client copy inside `layout.json`*: leaks old brand wording into Stage 3B and misfires when adapting English templates to Chinese decks.
  - *Using HSL `S < 0.14` to detect neutral fills*: falsely recolors warm beige and cool slate cards into bright accent red.
- **Anti-Regression Guardrails**: `tests/round7-fidelity-and-pptx-extract.test.mjs` + `G03`/`G04`/`G05`/`G07`/`G09` in `scripts/dev_gate.mjs`.

### ADR-038: Option 1 Clean Role Boundary — M3 Pure Visual Frame & Blank Boxes, M4 Copy + In-Box Typography Control
- **Context & Observed Evidence**:
  - On Round-6 `P07`, M3 fabricated subjective Chinese prose `slotGuides` (`heroBannerTitle: "大图左下角醒目标语或英文主题词"`, `subtitle: "右侧框内副标题或核心摘要 · 1-2行短句"`) over a template whose visual slot was black `2025 HAPPY NEW YEAR`; simultaneously, M4 loaded 5 templates + 14 raw photos (19 images) into one batch context (because `workers.mjs:140-151` stripped `sceneCategory`/`sceneNote` from `content_brief.json`), diluting visual attention to `refs/P07.png` so M4 trusted M3's broken Chinese guide instead of its own eyes.
  - The user explicitly settled the 4A role division (Option 1): **M3 / Visual owns ONLY 1:1 visual geometry, shapes, lines, decorative textures, and blank box coordinates; M4 / Copy owns all wording AND in-box typography formatting** — without brittle regex language locks (`SLOT_LANG_MISMATCH`).
  - Red-Team audit (`B2`, `B5`, `D3`) also proved that simply relaxing `validator.mjs` would have been a silent no-op because `resolve.mjs:912 & 886` discarded object-level typography keys on `{ text, ... }`, `shape`/`textbox`/`repeat` ignored `binding.vAlign`, `m4-copy/index.mjs:33-37` `flattenSlotText` would stringify typography numbers into `copy_deck.md`, `autofix.mjs:119` missed `val.runs`, and `batch_XX.json` hid `deck.json` `palette` and baseline slot typography.
- **Decision & Rationale**:
  - **Outer-Box Lock vs In-Box Typography Unlock (`validator.mjs` + `dev_gate.mjs`)**: Replace blanket typography blocking in `validateSlideData` with strict **outer-container & deck-theme immunity (`FORBIDDEN_DATA_GEOMETRY_KEYS` + `FORBIDDEN_DATA_STYLE_KEYS`)**: hard-block `rect, x, y, w, h, width, height, rotation, fill, stroke, radius, borderRadius, borderWidth, padding, shadow, background, itemTemplate, variantCycle, layout, columns, gap, rowGap, colGap, staggerY, staggerMode, staggerHeightDelta, fontFamily, fontFamilyEA, headerFill, stripeFill, borderColor, highlight`. Unlock in-box typography keys (`fontSize, fontWeight, bold, italic, underline, strike, cap, color, alpha, align, vAlign, valign, lineHeight, letterSpacing, letterSpacingPt, spc, spcHundredthsPt, spaceBefore, spaceAfter, bullet`) — defaulting cleanly to inherited template baseline whenever omitted. Update `dev_gate.mjs:503` `G10` to assert `FORBIDDEN_DATA_GEOMETRY_KEYS` + `FORBIDDEN_DATA_STYLE_KEYS`.
  - **End-to-End Compiler Wiring**: Upgrade `mergeSlotBindingParagraphs` (`resolve.mjs`) so slot-level `{ text, fontSize, bold, color, align, lineHeight, ... }`, paragraph-level `{ text, ... }`, and run-level overrides inherit template baseline first and cleanly apply explicit overrides; plumb `binding?.vAlign ?? binding?.valign` into `shape`, `textbox`, `repeat`, and table cells; add typography keys to `flattenSlotText` ignore set in `m4-copy/index.mjs`; support `val.runs` in `autofix.mjs:extractTextFromBindingValue`.
  - **Lean M4 Context & Zero Subjective `slotGuide` Sabotage**: Default `plan-copy-batches --batch-size` to `3` (max 3 `refs/P0X.png` per worker); forward `deck.json` `palette`, `assetsSummaryPath`, and baseline slot typography (`align`/`vAlign`/`bold`/`color`) into `batch_XX.json`; preserve `sceneCategory`/`sceneNote` in `workers.mjs:buildContentOnlyBrief` and omit `usableAssets` on 0-image slides so M4 picks photos via catalog text instead of loading 14 images; keep `slotGuides` code-compatible for legacy tests (`ADR-023`), while updating `m3-capsule-worker.md` & `m4-copy-director.md` so M3 stops authoring subjective Chinese prose `slotGuide` and M4 looks directly at `refs/P0X.png`.
- **Explicitly Rejected Alternatives**:
  - *Adding a `SLOT_LANG_MISMATCH` regex lock to force English*: user-rejected band-aid that breaks valid Chinese localization and misses the root cause (M3 fake `slotGuides` + M4 19-image attention dilution).
  - *Unlocking `rect`/`fill`/`stroke`/`fontFamily`/`highlight` in `data.json`*: allows M4 to break outer frames, drift off deck fonts, or invent neon highlights on minimalist templates.
- **Anti-Regression Guardrails**: `tests/round7-fidelity-and-pptx-extract.test.mjs`, updated `tests/m4-copy.test.mjs` & `tests/round2-root-fixes.test.mjs`, and `G10` in `scripts/dev_gate.mjs`.

### ADR-039: Anti-Fidelity Noise Stripping, Envelope-Clamped `repeat.staggerY`, True `"auto"` Footer Contrast & Calibrated Quality Gates
- **Context & Observed Evidence**:
  - On Round-6, `workers.mjs:62-91` injected M1's pre-selection guesses (`archetype`, `diagramFamily`, `usesTable`, `hasParallelRepeat`, `parallelItemHint`) and `deck.json`'s `surfaceGrammar: { fillStyle: "flat-card", cardRadiusPx: 8 }` into every slide's `skeleton_brief.json` — and `m2-art-direction.md:78-83` hardcoded `surfaceGrammar` + dark `#64748B` footer + `#E2E8F0` `borderTopColor` into every `deck.json`. This directly caused M3 to invent white flat-cards on frameless `P04`/`P09`, red bars on `P07`, and 44px white `footer_backing` strips slicing 6 dark slides (`P04/P05/P12–P15`).
  - `resolve.mjs:2484-2531` failed on `color: "auto"` / `borderTopColor: "auto"` (falling back to `#111827`), sampled only gradient `stops[0]` instead of the footer's bottom Y coordinate, and `autofix.mjs:949` looked up `mediaAssets.get(img.mediaHash)` even though `blobs.mjs` keys `mediaAssets` by `srcKey`!
  - `solveRepeatLayout` lacked `staggerY`, forcing M3 to flatten `P09`'s ascending staircase; `buildWireframePreviewBindings` parsed `"1-2行精炼正文"` as 1–2 chars (`"骨架"`); `runV21HealthChecks` missed body-text 1-char CJK orphans (`P09` had 3); M1 wrote pure-ASCII camelCase `metricsLedger` keys on a Chinese deck; and M5 scored `94/100` despite obvious fidelity regressions.
- **Decision & Rationale**:
  - **Purify Stage 3A Inputs & `deck.json` Defaults**: Strip `archetype`, `diagramFamily`, `usesTable`, `hasParallelRepeat`, `parallelItemHint`, and `surfaceGrammar` from `skeleton_brief.json` (`workers.mjs`), and remove hardcoded `surfaceGrammar` & `borderTopColor` from `m2-art-direction.md`'s default `deck.json` template (setting `chrome.footer.color: "auto"`).
  - **Envelope-Clamped `repeat.staggerY` + `homePlate` Documentation**: Add `staggerY` and `staggerMode` (`"step"` | `"grow-up"`) to `solveRepeatLayout` (`resolve.mjs`) strictly clamped inside `rect` (zero overflow above `rect.y` or below `rect.y + rect.h`), preserve across `repeatContainers` snapshot & `computeDeckSlotBudgets`, and document already-implemented `homePlate` in `ir-contracts.md`.
  - **True `"auto"` Chrome Footer & Fixed Image-Luma Lookup**: Support explicit `"auto"` for `chrome.footer.color`, `pageNumberColor`, and `borderTopColor` in `resolve.mjs` using exact bottom-point gradient sampling (`sampleFillAtPoint`) and image-backdrop luma fallback; fix `autofix.mjs:949` `mediaByHash` map so real PNG image luminance sampling actually works!
  - **Unit-Aware Wireframe, Kinsoku-Aware Body Orphan Warning, Smart M1 Ledger Warning & Calibrated M5 Rubric**:
    - Parse `(\d+)字` vs `(\d+)行` properly in `buildWireframePreviewBindings` (`build-and-pack.mjs`) with clean `slotBudgets` fallback when `slotGuide` is absent;
    - Stamp `paraIndex` on wrapped lines in `metrics.mjs` and emit a non-blocking `BODY_SINGLE_CHAR_ORPHAN` warning in `runV21HealthChecks` (`gates.mjs`) only for multi-line wrapped paragraphs (`>= 2` lines, `contentBoxPx.w >= 5` CJK chars, `fontSizePt >= 11`) whose last line after stripping punctuation is a single CJK char;
    - Warn in `m1-strategy` `validate-plan` when a predominantly CJK deck (`>30%` CJK) defines code-identifier `metricsLedger` keys (snake_case/camelCase/long non-acronym ASCII not appearing in page text, while exempting real KPI acronyms like `GMV/ROI/KPI/CTR/KOL/UV/NPS`);
    - Calibrate `m5-qa-director.md` rubric to flag invented cards/bars/footer strips, flattened staircases, English->Chinese drift, and neutral black->red mutations explicitly. Keep `SKILL.md <= 10240 B` and `ir-contracts.md < 7680 B` (`G06`).
- **Explicitly Rejected Alternatives**:
  - *Unclamped `y + i * staggerY`*: collides with slide headers above `rect.y` or trips `H01` bottom-edge overflow.
  - *Making body-text single-char orphan a hard `H01` fail*: risks false-blocking narrow badges, vertical labels, or short 2-char clauses.
  - *Warning on all ASCII `metricsLedger` keys*: false-warns on standard Chinese-deck KPIs (`GMV`, `ROI`, `CTR`, `NPS`).
- **Anti-Regression Guardrails**: `tests/round7-fidelity-and-pptx-extract.test.mjs` + `G01`–`G12` in `scripts/dev_gate.mjs`.

---

## Round 8: Engine Measurement/Surface Truth, Hidden Bug Sweep, Codebase Deduplication & 4A Proposal Craft (2026-12-13)

### ADR-040: Measurement, Slot-Budget & Copy-Gate Calibration (`metrics.mjs` + `gates.mjs` + `resolve.mjs` + `m4-copy`)
- **Context & Observed Evidence**:
  - Live 20-slide Round-7 audit + cold-start Red-Team mathematical reproduction exposed why `P15/P16` overflowed by `55.33px`, `P12` overflowed by `53.33px`, and `P08` slipped past BOTH M4 `validate-copy` and M3 `H01` with a single-char bottom-border overflow:
    1. `resolve.mjs:2418-2435` (`computeDeckSlotBudgets`) hardcoded `lineHeight = 1.25`, omitted `bold: firstRun?.bold`, ignored real `node.text.padPx`, stretched Stage 3A empty `grid repeat` height by rendering only 1 row instead of declared rows (`2.157×` on P20), and emitted zero budgets for `table` cells;
    2. `metrics.mjs` omitted circled/enclosed full-width symbols (`U+2460–24FF`, `U+3200–32FF`, `U+FF00–FFEF`), under-measuring `③` by `7.4px`, and measured `bold: true` with 0% widening when only a single-weight font face was loaded (vs LibreOffice +5%–8% synthetic bold);
    3. `gates.mjs:200-201,1033` read a dead field `lastLine.heightPx || 14` instead of `lastLine.lineHeightPx`, disabling tight bottom-edge breathing checks;
    4. `m4-copy/index.mjs:322-331` matched `slotBudgets` only against top-level `normSlotMap` keys (100% skipping all `repeat` sub-slots and `table` cells), skipped `wp.waves` shared `lockPath` resolution (`wp.pageTasks` schema bug), ran coarse char ratios instead of `layoutParagraphs`, and did not check `deck.json` `forbiddenTerms`.
- **Decision & Rationale**:
  - **Fix the Ruler**: Expand `metrics.mjs` full-width range to include `U+2460–24FF` / `U+3200–32FF` / `U+FF00–FFEF` and apply a `1.06×` safety factor when `bold: true` falls back to a non-bold font face; fix `gates.mjs` dead field `heightPx` -> `lineHeightPx`.
  - **Fix the Ledger (Zero New Schema)**: Upgrade `computeDeckSlotBudgets` to use real `lineHeight`, `bold`, `padPx`, proper `grid repeat` row count estimation, and per-column `table` budgets, retaining `lineHeight`/`bold`/`contentW` directly on existing `slotBudgets[]` entries (no parallel `slotMetrics` schema).
  - **Shift Real Wrapping Left to M4**: Fix `wp.waves[].workers[].pages[]` shared `lockPath` lookup in `m4-copy/index.mjs`, evaluate top-level slots + `repeat` sub-slots + `table` cells via shared `pptx-core` `layoutParagraphs` (overflow + Kinsoku single-char orphan), and enforce `deck.json` `forbiddenTerms` strictly on copy strings (never file paths).
- **Explicitly Rejected Alternatives**:
  - *Creating a parallel `slotMetrics` schema in `layout.lock.json`*: duplicates `slotBudgets` and invites drift.
- **Anti-Regression Guardrails**: `tests/round8-calibration-and-cleanup.test.mjs` + `G03`/`G05`/`G07` in `scripts/dev_gate.mjs`.

### ADR-041: Single-Source Composite Surface Sampling, True WCAG Dual-Ladder `"auto"` Footer, Safe `autoFuseOverlayText` & Content-Weighted Table Rows
- **Context & Observed Evidence**:
  - Gradient/surface sampling was duplicated across `gates.mjs`, `resolve.mjs`, and `autofix.mjs` with conflicting logic; `resolve.mjs` `"auto"` footer used a wrong `L < 0.32` binary threshold (true WCAG white/black inflection is `L = 0.1791`), failing on `#F8B3AE` (`2.73:1`) and `#F25D5C` (`L = 0.275`, `#FFFFFF` only `3.23:1` while `#1E293B` is `4.52:1`) and splitting left/right footer colors on horizontal gradients.
  - `P05` table failed 16 false-positive `H02` checks because `resolve.mjs` ignored `cellStyle.fill`/`firstColStyle.fill` and `gates.mjs` sampled `slideBgColor` directly instead of the white backing card beneath transparent cells; `autofix.mjs:961` omitted `relRect` on `sampleImageRegionLuma` and `media.mjs` returned `null` on 8-bit palette PNGs (`colorType === 3`).
  - `P20` badge circles wrapped `01`–`06` vertically because `repeat` scaling turned `36px` into `36.03px` (tripping `ooxml.mjs:232` `<= 36` cutoff into `wrap="square"`), while `autoFuseOverlayText` (`autofix.mjs:473-488`) hardcoded `Math.max(4, ...)` padding, never re-ran `layoutParagraphs` with ellipse inscribed width, and failed to exclude `role === 'decor'`/rotated/flipped/custom shapes.
  - `P13–P16` tables uniformly overflowed by `3.17px` because `resolve.mjs` split `box.hPx` equally across 1-line headers and multi-line body rows.
- **Decision & Rationale**:
  - **Single Surface Sampler**: Consolidate `sampleFillAtPoint` + `compositeRgbaOver` into `packages/pptx-core/src/color/eval.mjs` shared by `resolve.mjs`, `autofix.mjs`, and `gates.mjs`; pass `relRect` in `autofix.mjs` + add concise 8-bit `PLTE` PNG support in `media.mjs`; let `gates.mjs` sample underlying opaque shapes beneath transparent table cells.
  - **True WCAG Dual-Ladder `"auto"` Footer (Zero `edgePolicy` Bloat)**: Remove `L < 0.32`. Sample multi-point worst-case surface across the slide's footer + page-number rects jointly, evaluate both light (`#E2E8F0 -> #F8FAFC -> #FFFFFF`) and dark (`#64748B -> #334155 -> #1E293B -> #0F172A`) restrained ladders for `>= 3.5:1` WCAG contrast, and apply one consistent color across the entire bottom chrome. Keep `extract-pptx-layout` 100% 1:1 faithful without mutating extracted card coordinates.
  - **Safe Overlay Fusion & Badge `wrap="none"`**: Exclude `role === 'decor'`, rotated, flipped, and `custom` geometry shapes from `autoFuseOverlayText`; respect explicit `padPx` (allowing `0`) and re-layout fused text with target shape inscribed width. Replace brittle `w <= 36` in `ooxml.mjs` with measured single-line short-label width fit (`<= 0.92 * box.w`).
  - **Content-Weighted Table Rows & Fill Wiring**: Honor explicit `row.height` and `rowSpan`; for auto-sized rows, allocate compact height to header rows and distribute remaining height by body wrapped-line weight; wire `cellStyle.fill` and `firstColStyle.fill` in `resolve.mjs`.
- **Explicitly Rejected Alternatives**:
  - *Auto-shrinking extracted `.pptx` white cards in `extract-pptx-layout`*: violates 1:1 fidelity and causes interior bottom images (`y=686.7`) to punch through clipped card borders.
  - *Adding a 3-state `chrome.footer.edgePolicy` coordinate-shifting engine*: adds IR/doc bloat (`ir-contracts.md`) and hidden coordinate mutation.
- **Anti-Regression Guardrails**: `tests/round8-calibration-and-cleanup.test.mjs` + `G05`/`G06` in `scripts/dev_gate.mjs`.

### ADR-042: Stage 3A Concurrency & Information Wall, Hidden Bug Sweeps, Codebase Deduplication & 4A Client-Ready Proposal Craft
- **Context & Observed Evidence**:
  - Blue-Team + Cold-Start Red-Team full audit of Rounds 2–7 surfaced 3 hidden production bugs (`comparison_split`/`funnel_conversion`/`cycle_loop` ghost archetypes with 0 rows in 127K DB; `sqlite-v2.mjs` `lookupSlideById` 4 argument/field typos; Round-2 `**em**` hard-blocking conflicting with Round-7 Option 1 typography unlock), ~450 lines of dead/duplicate code (`brief.json` default write, `parallelItemHint` dead read, `output/compare_*.pdf` pollution, missing `slotBudgets` on `ir-cache` auto-lock, duplicated color/OPC/SQL/summary helpers), 3A extraction bottlenecks (`repeat` bare `slot` ignored in 3 files, serial timeouts + corrupted ZIP cache + AE leaking `deck_blueprint.json` to M3 + fake Chinese wireframe text), and 2 glaring 4A proposal-craft failures (`P20` `ending` slide stuffed with 6 internal TODO cards; internal working-doc jargon & dirty test example in `m4-copy-director.md:30`).
- **Decision & Rationale**:
  - **3A Speed, Safety & Isolation**: Add `extract-pptx-layout --from-worker-plan <worker_plan.json>` (skips `layoutPreseeded: true`, dedupes by `deckHash` with 4-way concurrency, verifies ZIP EOCD signature `0x06054b50` before reusing cached `.pptx`); forbid AE from passing `deck_blueprint.json` to Stage 3A; support bare `slot` inside `repeat.itemTemplate` across `resolve.mjs`, `autofix.mjs`, and `build-and-pack.mjs`; replace fake Chinese wireframe strings with capacity-capped neutral placeholders; remove neon-yellow `inlineStyles` boilerplate from `ir-contracts.md`.
  - **Hidden Bug Sweeps & Deduplication**: Fix ghost archetypes to `comparison_table` / `funnel_flow` / `ecosystem_flow`; fix all 4 `lookupSlideById` bugs & consolidate `buildSlideSelectColumns(caps)` in `sqlite-v2.mjs`; fix `recsys.mjs:732` hero tone exemption + dedupe `isTabularCand`; relax `UNSUPPORTED_INLINE_MARKUP` hard error on `**em**`/`*it*` (keeping `==hl==` guard & `expectsLeadColon`) and clean 4 stale Round-2 docs/errors; stop writing unused `brief.json` by default (keep `--legacy-brief`), populate `slotBudgets` on `ir-cache` auto-lock, guard single-slide `output/compare_*.pdf` behind `--compare-pdf`, remove duplicate `validator.mjs` repeat check, reuse `color/eval.mjs` & `surgery/engine.mjs` inside `extract-layout.mjs`, and consolidate `writeAssetsSummaryMarkdown` into `shared/`.
  - **4A Client-Ready Proposal Craft & M0 Clarity (Zero Brittle Keyword Blacklists)**: Add pure-structural `ENDING_SLIDE_OVERLOADED` in `m1-strategy/index.mjs` (`ending` slides disallow `>2` `onSlideNodes`, `usesTable`, or `matrix_grid`/`comparison_table`); clean `m4-copy-director.md:30` test leak and codify concise client-facing translation + complete-plan + anti-hollow-ordinal principles in M1/M4/M5 manuals (with light warning only for obvious internal markers `TODO|TBD|待拍板|客户点名必留`); upgrade M0 contact sheets to adaptive grid (`2×2` / `3×3` / `4×4`) with sharper cell resolution; record the finalized 7-person 4A roster (`Nelson / Echo / Hannah / Leo / Luna / Nora / Max`) compactly within `SKILL.md <= 10240 B` (`G06`).
- **Explicitly Rejected Alternatives**:
  - *Hard-blocking large Chinese keyword blacklists (`待定/二选一/亮点一`)*: brittle regex whack-a-mole that false-blocks legitimate internal review / option-comparison decks.
  - *Adding `--verify-manifest` two-stage M0 CLI & filename regexes*: over-engineered and false-flags legitimate client site photos.
  - *Rewriting `recsys.mjs` weights or deleting `legacy-v20.mjs` today*: high regression churn; deferred to v1.1.
- **Anti-Regression Guardrails**: `tests/round8-calibration-and-cleanup.test.mjs`, `npm run gate:push` (`G01`–`G12`), and full `npm test`.

---

## Round 9: Chapter-Skeleton Borrowing, Pause #1 UX Slimming & Re-Approval Gate, Shell Hygiene & Two-Tier Backdrop Reuse (2026-12-14)

### ADR-043: Chapter-Level Structure Borrowing (`chapters[]` + `structurePlan`), Pause #1 Slimming & Hard Gate, Zero Client Jargon, Blank-Shell Elimination, Asset Provenance & Two-Tier Backdrop Extraction
- **Context & Observed Evidence** (from Round-9 live battle test `a5d093eb-dd97-415c-8e63-c570780c7529`):
  1. **M1 hand-crafted outline structure instead of borrowing chapter architecture**: `ref-deck-outline` returned only a flat 50+ line slide list (`outlineLines`) without grouped chapter skeletons; M1 Hannah sliced the Brief from scratch into 4 ad-hoc chapters, missed high-value 4A sections (audience insight / theme rationale / visual atmosphere), and retrofitted mismatched single-page `borrowedFrom` stickers (`P14` game matrix -> `P36` schedule; `P09` random table grouping -> `P20` outdoor team photo), polluting downstream M2 Beat-2 candidates (`board_audit_sheet_2.png` 9.3 / 10.3).
  2. **M1 diluted user-supplied local research**: Concrete named plays in `小红书参考案例/案例参考索引.md` were read but flattened into vague slogans until the user explicitly pushed back.
  3. **Pause #1 missing re-approval state lock**: After the user rejected the outline at Pause #1 and Nelson bounced it back to Hannah, Nelson treated Hannah's `validate-plan` CLI pass as user approval and immediately dispatched Leo Beat 2 (`selection_board.html`) without waiting for user sign-off on the revised outline.
  4. **Pause #1 deliverable bloat & internal jargon leak**: Delivering 6 files including `shell_trio.html` (redundant with `shell_trio.png`) and separate `ref_decks_summary.md` wasted tokens and added friction; Nelson also leaked internal prompt tokens (`停顿点 ②`) directly to the user.
  5. **Blank row & PDF/3-piece bias in `search-shells`**: `probe_trio_1.png` Row 7 (`shell_G`) rendered 4 blank dark gray boxes because `previewLocator` was `null` on all 4 slides; `.pdf` and 3-piece agenda-less decks outranked complete 4-piece `.pptx` shells (which support native 1:1 `extract-pptx-layout`).
  6. **Opaque `assets_summary.md` provenance**: Column 5 (`备注 / 来源上下文`) printed `-` for all 20 kept images even though `asset_manifest.json` already stored `sourceOrigin` and `sourceSlideNumbers`.
  7. **Full-bleed `.jpg` backdrops discarded in `extract-layout.mjs` & no clean-plate path for `.pdf`/baked-text templates**: `extract-layout.mjs:1079` kept full-bleed `.png` backdrops (`areaRatio >= 0.75`) as lossless `decor` images but dropped full-bleed `.jpg` backdrops into empty `placeholder: true` slots, and M3 lacked a standard workflow to extract clean text-free backdrops when `.pdf`/screenshot/baked-text templates carry rich backgrounds.
- **Decision & Rationale**:
  - **M1 Chapter-Level Structure First (`strategy-deck-search.mjs` + `m1-strategy/index.mjs` + `m1-strategy-flatplan.md`)**:
    - Auto-extract compact `chapters: [{ range, title, pageCount, sampleSlides }]` in `getReferenceDeckOutlinePureText`.
    - Require `structurePlan` (`mode`: `whole_deck|backbone_plus_graft|chapter_stitch|user_outline` + `chapters[]`) in `runValidatePlan` for full decks (`>= 6` pages, non-offline, non-`allowFewRefs`; 1–5 page partial decks & `offlineMode` auto-exempt). Embed a compact chapter-skeleton table at the top of `outline.md`; remove separate default `ref_decks_summary.md` emission (`buildRefDecksSummaryMarkdown` deleted).
    - Codify in `m1-strategy-flatplan.md`: Step A lock chapter skeleton before single pages; mark genuinely new Brief pages `borrowMode: "original"` (ban fake `borrowedFrom` stickers); concretely ground named plays/facts from user local case folders/indexes.
  - **Pause #1 Slimming, Re-Approval Hard Lock & Zero Engineering Jargon (`m2-provider/index.mjs` + `SKILL.md` + `m2-art-direction.md`)**:
    - Delete `buildShellTrioHtml` and `shell_trio.html` emission completely; Pause #1 delivers strictly 4 files (`shells/shell_trio.png`, `outline.md`, `gaps_feedback.md`, `assets_summary.md`).
    - Enforce in `SKILL.md`: any revision at Pause #1 MUST pause again for explicit user sign-off before unlocking M2 Beat 2; never leak internal engineering jargon (`停顿点 ①/②`, `第一拍/第二拍`, `Stage 3A/3B`, `锁骨`, `M0–M5`, `硬门禁`, `盲审`, `IR`, `layout.lock`) to the user.
  - **Shell Preview Hygiene & `.pptx`/4-Piece Preference (`sqlite-v2.mjs` + `m2-provider/index.mjs`)**:
    - Over-fetch candidate shells when downloading previews, drop any shell missing core previews (`cover`/`section`/`ending`) before slicing top `limit` (0% blank rows in `shell_trio.png`), and add balanced scoring bonuses for complete 4-piece shells (`hasAgenda`: `+4.5`) and native-extractable `.pptx` sources (`+4.0`).
  - **Asset Provenance Fallback (`shared/assets-summary.mjs`)**:
    - Fall back to `basename(sourceOrigin)` + `Pxx` (`sourceSlideNumbers`) in `assets_summary.md` column 5 so extracted PPTX slides and client folders are immediately readable.
  - **Two-Tier Backdrop Reuse (`extract-layout.mjs` + `m3-capsule-worker.md`)**:
    - Tier 1 (Lossless Copy): In `extract-layout.mjs`, copy ALL full-bleed (`areaRatio >= 0.75`) `.jpg`/`.png`/`.webp` background layers (both `p:pic` and `p:sp` `blipFill`) directly as `role: 'decor', isBackdrop: true, allowFullBleed: true, src: media.relSrc` and log them in `report.backdrops` for quick 3A visual inspection.
    - Tier 2 (AI Clean-Plate Extraction): Document in `m3-capsule-worker.md` that for rich complex backdrops in `.pdf`/screenshots or `.pptx` backdrops with baked-in text/wrong zodiac/foreign logo, Luna invokes `image-generator` to erase foreground text/objects and reuse the clean 16:9 plate across shared cover/section/ending slides (plain solid/gradient backgrounds stay native vector).
- **Explicitly Rejected Alternatives**:
  - *Keeping `shell_trio.html` behind a flag or keeping dual `outline.md` + `ref_decks_summary.md`*: creates redundant files, wastes tokens, and violates anti-hairball simplicity.
  - *Hard-blocking `.pdf` shells entirely*: some top-tier 4A decks only exist in PDF and now pair cleanly with Tier-2 AI clean-plate backdrop extraction.
  - *Running AI clean-plate generation on every content slide or plain solid backgrounds*: slow, costly, and unnecessary when native vectors or lossless `.pptx` backdrop copy suffice.
- **Anti-Regression Guardrails**: `tests/round9-structure-backdrop-ux.test.mjs`, updated assertions in `tests/round2-root-fixes.test.mjs` & `tests/round4-selection-ux-and-recall.test.mjs`, `npm run gate:push` (`G01`–`G13`), and full `npm test`.

---

## Round 10: M2 Selection Engine Real-127K Calibration — Image-Slot Parsing, Monotonic Craft Ceilings, True Anchor-Deck Priority, Capacity Matching & Defect Filtering (2026-12-14)

### ADR-044: Fix 6 Interlocking Selection-Logic Bugs Proven on Real 127K DB (`recsys.mjs` + `sqlite-v2.mjs` + `m2-provider/index.mjs` + `m1-strategy/index.mjs`)
- **Context & Observed Evidence** (from live 25-slide battle test `b64df128` against real 127,515-row `ppt-index-v2.db`):
  1. **Silent image-slot gate collapse**: M1 emitted `imageSlotsNeeded` as an array (`[]` or `[{...}]`), while `m2-provider/index.mjs:757` checked only `typeof p.imageSlotsNeeded === 'number'`, silently setting `targetImages = undefined` on all 25 pages. Zero-image pure table pages (`P24`) received 5-photo slides (`gate = 1.0`), and 2-photo gameplay pages (`P15–P17`) received 0-image text tables (`gate = 1.0`).
  2. **`★3` craft-score inflation bypassing ADR-026**: `recsys.mjs:694-698` applied `transferabilityBoost['universal'] (+0.12)` AND a duplicate `pageNature === 'logic' && trLabel === 'universal' (+0.08)` AFTER the `0.84` `midStarHeavy` cap, pushing mediocre 3★ slides (e.g., 2020端午节 / 宠物店 / 微媒 SaaS) to `sCraft = 98/100` — tying 5★ 4A decks and crowding out 4–5★ slides.
  3. **Same-deck (`anchorDeckHash`) priority effectively neutralized**: `sqlite-v2.mjs:695` dropped all `★2` anchor-deck slides before scoring (losing 35/43 content slides of the chosen anchor deck); `recsys.mjs:626` applied `--tone light` `-0.18` penalty + `-0.08` hue penalty to the anchor deck's OWN dark rundown slides (`P11/P18/P28/P29`); `recsys.mjs:725` blocked `evidence_showcase` anchor slides even when the page wanted `evidence_showcase`, and `+0.08` bonus was drowned out by `cr=98` external slides.
  4. **Severe-defect `★1` pass-through & missing `误配` defect token**: M1 Pass-Through forced a `★1` `score = 8.03` (`gate = 0.22`) garbled-text slide (`CP_c364181f`) into `#3` on `P15`, while `MODERATE_DEFECT_RE` missed `误配|错配` (letting a `右侧误配尼日利亚国庆英文插图` slide rank `#1` on `P15`).
  5. **Unused `estimateSlotCapacity` & over-eager table matching**: `m2-provider/index.mjs:158` already implemented `estimateSlotCapacity`, yet `recsys.mjs` never compared candidate column/card count against `topology.nodeCount` (yielding 5-column cards for 3-pillar pages); `comparison_table` with `usesTable: false` & `imageSlotsNeeded >= 1` still pulled plain text tables; `layered_architecture` used on event venue overviews pulled blue-green SaaS architecture diagrams.
  6. **Business keywords polluting `--style-query`**: Passing business topics (`活动策划 互动游戏 晚宴`) inside `--style-query` boosted off-craft FTS matches.
- **Decision & Rationale**:
  - **Unified `imageSlotsNeeded` normalization + M1 schema warning + 1-photo zero-image gate**: Normalize `number | Array.length` in `m2-provider/index.mjs` (and warn in `m1-strategy/index.mjs` if non-numeric), and gate `candImgs === 0` on ALL `targetImages >= 1` pages (`0.72` for 1-photo, `0.55` for 2+-photo) so pure-text directory-like cards never hijack gameplay/venue showcase slides.
  - **Strict monotonic star craft ceilings (`recsys.mjs`)**: Remove the duplicate `+0.08 universal` double-count and enforce hard per-star ceilings (`★1 <= 0.30`, `★2 <= 0.58`, `★3 <= 0.78`, `★4 <= 0.92`, `★5 <= 1.00`), preserving within-scenario fairness while keeping genuine 4–5★ craft clearly ahead of mediocre 3★ slides.
  - **True Anchor-Deck Priority (`sqlite-v2.mjs` + `recsys.mjs` + `m2-provider/index.mjs`)**:
    - Lower Channel 3 `anchor_deck` recall floor to `★2` (external channels remain `>= ★3`);
    - Exempt `isAnchorMatch` slides from `--tone` and hue-clash penalties (the user already approved the anchor deck's visual style);
    - Award structure-compatible, defect-free anchor slides (`sStruct >= 0.48`, `gate >= 0.75`, and `!candIsPhotoDump || pageWantsPhotoShowcase`) `sSession = 1.0` + `anchorSoftBonus = 0.16 (★3+) / 0.12 (★2)` and render a `[同方案]` badge (`fromAnchorDeck: true`) on `selection_board.html`. Never force structurally broken or defective anchor slides.
  - **Defect Hygiene & Quality-Gated M1 Pass-Through**: Drop M1 `borrowedFrom` candidates with `stars <= 1`, `score < 35`, or `SEVERE_DEFECT_RE`; add `误配|错配` to `MODERATE_DEFECT_RE`.
  - **Slot-Capacity Matching & `usesTable` Separation**: Move `estimateSlotCapacity` to single-source `recsys.mjs`, score candidate capacity proximity against `query.targetNodeCount` (`topology.cardCount || topology.nodeCount`), and apply `isTabularCandidateRow` strong bonus/gate only when `capacityTier === 'tabular'` (triggered strictly by `usesTable === true` or `event_rundown`), relaxing `comparison_table` when `usesTable === false && targetImages >= 1`.
  - **Manual Tightening**: Clarify pure-visual `--style-query` in `m2-art-direction.md` and `layered_architecture` scope in `m1-strategy-flatplan.md`.
- **Explicitly Rejected Alternatives**:
  - *Hard-forcing anchor-deck slides onto every page regardless of structure*: causes 2-photo showcase slides to hijack pure table/timeline pages.
  - *Blacklisting specific deck titles (e.g. `端午节` / `尼日利亚`)*: domain-specific patch instead of fixing craft-score inflation and defect regexes.
- **Anti-Regression Guardrails**: `tests/round10-selection-calibration.test.mjs`, live visual verification on real 127K `ppt-index-v2.db` (`board_audit_sheet_*.png`), `npm run gate:push` (`G01`–`G13`), and full `npm test`.

---

## Round 11: Gap-Driven Cohesive Companion Deck Pool, 3-Tier Scope Router & Rare-Diagram Escape Hatch (2026-12-14)

### ADR-045: Replace Free-For-All 127K Single-Page Picking With `Anchor + 1–2 Cohesive Companion Decks`, 3-Tier Automatic Scope Router & Calibrated Escape Hatch (`companion-pool.mjs` + `sqlite-v2.mjs` + `recsys.mjs` + `m2-provider/index.mjs`)
- **Context & Observed Evidence** (from Round-10 live 25-slide board audit on real 127K `ppt-index-v2.db` & cross-scenario DB audit):
  1. **15-Industry Frankenstein Boards under Free Single-Page Scoring**: Even after fixing image gates, monotonic craft ceilings, and anchor bonuses in ADR-044, scoring each content page independently across 127K slides pulled 18 content slides from 15 unrelated industries (hotpot, auto camping, cosmetics, ad-delivery matrices, user-persona avatars) whenever the anchor deck lacked structured tables or 1–2-photo playbook layouts.
  2. **Manual Proof of Cohesive Paradigm**: Hand-curating the same 25-slide gala strictly from **1 Locked Anchor (`da7560537dd3`) + 2 visual-sibling native `.pptx` companion decks (`901b630ec3f8` photo-splits + `1c86e37eca82` red-pink execution tables)** eliminated 100% of cross-industry visual friction while matching every slot count and table anatomy.
  3. **All-Scenario Coverage Requirements** (verified across 127K DB: `marketing=698`, `event=384`, `report=116`, `pitch=18` rich decks):
     - Industry hard-filtering starves `pitch`/dark-mode/niche decks; companion selection must match **visual grammar (`bg_tone` polarity + `hueFamily` + `chrome`) + uncovered structural gaps (`tables`, `photoSplits`, exact `uncoveredArchetypes`)** with scenario as soft affinity only.
     - Single-slide/1–3-page requests (`direct`) and partial-chapter/reselect edits (`inherit`) must work cleanly without forcing unnecessary shells or breaking existing pools.
  4. **Cold-Start Red-Team Findings Incorporated Before Coding**:
     - M1 `borrowedFrom` pass-through (`index.mjs:821-867`) & `pagePreferredDecks` (`737-739`) can hijack Slot `#1` from dark/off-hue strategy decks unless guarded inside `cohesive_pool`/`inherit`.
     - Dark-cover + light-body anchor decks misclassify content polarity/hue if inferred only from `anchorShell.cover`; must infer content polarity/hue/chrome from anchor's own clean content slides first and never emit `light + dark_neon_tech`.
     - `rerankWithMmr` (`recsys.mjs:862, 889`) hard-locks `usedDecks` and returns `sim = 1.0` for same-deck pairs; scoped 2–3 deck pools require `relaxDeckLock` (`sim += 0.35`, no hard lock) so specialist decks can supply up to `limit` clean layouts without forcing low-score cross-deck garbage.
     - Scoped recall in `searchSlidesV2` must run a direct scoped-pool scan (`ORDER BY stars DESC LIMIT 200`) to avoid Channel 1 strict archetype drops and Channel 2 global `LIMIT 250` FTS truncation.
     - Cross-page dedupe inside a 2–3 deck pool must use progressive count-based soft penalty (`Map<slideId, count>`, `-Math.min(24, count * 8)`) instead of a hard ban or flat `-8` Set so sibling pages alternate smoothly and gracefully reuse layouts once unique slides are exhausted.
- **Decision & Rationale**:
  - **Single Focused Module (`packages/pptx-cli/src/m2-provider/companion-pool.mjs`, ~260L, well under G13c 900L cap)**:
    - `resolveSelectionScopeMode`: strict priority `explicit --deck-scope` → `inherit` (only on partial/reselect with matching `prevBatch.cohesivePool.anchorDeckHash`) → `cohesive_pool` (fresh `>= 4` content pages, unless `--no-companion-pool`) → `direct` (`<= 3` content pages or tiny DBs).
    - `buildCohesiveCompanionPool`: 100% `caps.*`-gated 2-query SQL (Query 1: anchor clean content slides with prefix-hash resolution & majority `light_cnt`/`dark_cnt`; Query 2: single `GROUP BY` deck aggregation with `requirePreviewLocator` probe, `★4/5` 1.5× weighting, `photoSplits` counting `image_slots >= 1 AND (text_slots >= 3 OR has_logic_structure = 1 OR archetype = 'evidence_showcase')`, and `GROUP_CONCAT(DISTINCT archetype)` exact gap matching). Greedy set-cover picks `1` companion (single-bucket standalone chapter) or `<= 2` companions (`<= 3` when `no_anchor`, locking #2/#3 polarity+hue to #1).
    - `isCandidateStructurallyAdequate` + `filterM1PassThroughInPool` + `formatCohesivePoolBannerHtml`.
  - **Minimal Engine Wiring**:
    - `recsys.mjs` (+4L): `relaxDeckLock` option on `rerankWithMmr` / `candidateSimilarity`.
    - `sqlite-v2.mjs` (+22L): direct scoped-pool scan when `deckScopeList.length > 0`, `softPenaltyMap` per-slide progressive penalty, `relaxMmrDeckLock` passthrough.
    - `m2-provider/index.mjs` (+42L): Two-Pass Scoped Recall + calibrated Rare-Diagram Escape Hatch (`<= max(1, ceil(contentCount * 0.20))`, exempting `isHeroOrAgenda`, promoting Pass 2 only when polarity-matched, adequate & strictly better than `bestCore`, opening tone+hue-compatible full library on `--reselect-from` when core pool is exhausted), persisted `cohesivePool` metadata, pool banner & `[同系搭档]`/`[稀缺图谱]` board badges.
  - **Manual Tightening (`m2-art-direction.md`, `< 9,500 B`)**: Document 3-tier automatic cohesive pool & badge semantics concisely.
- **Explicitly Rejected Alternatives**:
  - *Hard-filtering companion decks by industry name*: starves `pitch`/dark-mode/niche decks (`pitch` has only 3 dark rich decks in 127K DB).
  - *Mutating `assignSharedLayoutGroups` in `pptx-core/src/ir/grouping.mjs`*: would alter M3's byte-identical `layout.json` sharing contract and break `v211`/`m2-provider` tests; sibling cohesion is achieved cleanly at deck-family level while preserving L/R variation.
  - *Two-phase "distinct decks first" MMR forcing*: degrades `#2/#3` quality by forcing low-score cross-deck slides ahead of strong specialist layouts.
- **Anti-Regression Guardrails**: `tests/round11-cohesive-companion-pool.test.mjs`, live 127K visual board verification (`board_audit_sheet_*.png`), `npm run gate:push` (`G01`–`G13`), and full `npm test`.

---

## Round 12: 4A Copywriting Pipeline Overhaul (Nora) & Production QA Hardening (2026-12-14)

### ADR-046: Close Nora Copywriting Context/Craft Gaps, Propagate `origCharCount`/`sceneNote`, Fix Backdrop Footer Contrast & Unify Rendered-Ink Collision + LibreOffice CJK Ruler
- **Context & Observed Evidence** (from 25-slide real-world gala run `b64df128` + Cold-Start Red-Team Architect Audit `7a6b6158`):
  1. **Nora Copywriting Structural Weaknesses (User #1 Priority)**:
     - Every 3-slide `batch_XX.json` omitted `brief.md` (client identity/register) and full-deck `deckOutline`, causing register blindness (social slang `丝滑`/`拉满` repeated 4× each in a formal university proposal) and preventing cross-slide voice consistency.
     - M1 wrote wireframe/PM labels (`基础参数卡｜...（承接官方邀请函）`) into `onSlideNodes`, and M4 echoed them on-slide instead of inheriting natural template labels (`活动主题 / 活动时间 / 活动地点`) and rewriting raw facts into client-facing copy.
     - `origCharCount` was already extracted by `extract-layout.mjs` into `slotMeta`, but silently dropped on `repeat` sub-slots (`build-and-pack.mjs:121-155`) and `ir-cache` auto-lock (`workers.mjs:430-465`), and never referenced in `m4-copy-director.md` — causing 200–250 char text walls inside 55-char templates.
  2. **M0 Blind Image Selection (4/6 P0s)**: `screen-assets` lacked a batch per-asset `sceneNote` flag (forcing 16 single calls or empty notes), and `workers.mjs:112` (`rankUsableAssetsForPage`) completely ignored `a.sceneCategory` and `a.sceneNote` during relevance scoring.
  3. **Dark-Backdrop Footer Contrast Regression (14/25 slides)**: `resolve.mjs:2773` deferred `footer.color: "auto"` to `defaultColor` (`themeMap.text`, dark `#1F1716`) whenever `overBackdropImage` was true; because `autofix.mjs:1007` only samples `image/png` (skipping JPEG backdrops and `--replica` `autoFix: false`), dark `#1F1716` stayed baked onto dark `#6D1B4B` slides.
  4. **LibreOffice CJK Overflow & Rendered-Text Overlap (`P10`, `P02`, `P14`)**:
     - `metrics.mjs` lacked a shared multi-line CJK LibreOffice `hhea` height calibration (~`1.10×` natural height), allowing tight CJK cards to pass `validate-copy` and `H01` then overflow in LibreOffice.
     - Production `build-slide` executes `H01_SPATIAL_FIT` (`gates.mjs:1085`), NOT `G07_SHAPE_COLLISION` (`gates.mjs:705`), and only checked static `aabbPx > 15%`, missing large headlines whose rendered glyph ink spilled downward onto nearby subtitles.
     - `validate-copy` kept `tocDrift` warning-only, coerced object-formatted `{ text, fontSize }` titles to `"[object Object]"` (`m4-copy/index.mjs:579`), and `cross-slide-audit.mjs:159` lacked bidirectional containment for abbreviated Chinese TOC headings.
- **Decision & Rationale** (incorporating all 6 Cold-Start Red-Team mandatory amendments):
  1. **Zero Schema Duplication**:
     - Reuse existing `origCharCount` (`slotMeta`); fix propagation in `build-and-pack.mjs` (`walkSub`) and `workers.mjs` (`ir-cache` auto-lock).
     - Reuse existing `sceneNote`; extend `screen-assets` (0 new CLI commands in `cli/deck.mjs`) with `--notes-json` & `--notes`, capture optional `sourceSlideTitle` on PPTX assets, and include `sceneCategory`/`sceneNote`/`sourceSlideTitle` in `workers.mjs:112`.
  2. **M4 Context & Scenario-Safe Craft Guardrails (`m4-copy/index.mjs`, `cross-slide-audit.mjs`, `build-and-pack.mjs`)**:
     - Pass `briefPath`, optional `audience`/`register`, and compact `deckOutline` into every `batch_XX.json`.
     - Fix object-title flattening (`m4-copy/index.mjs:579`), add bidirectional Chinese TOC/section containment (`cross-slide-audit.mjs`), fix `prepareAudit` blocker count (`build-and-pack.mjs:1118`), and promote `tocDrift` to hard error in `validate-copy`.
     - Add 4 scenario-safe, warning-only checks (all exempt under `copyPolicy: "preserve"`): `META_NOTE_LEAK` (parenthetical production notes), `NOTE_BRACKET_OVERUSE` (`>= 2` `【...】`/slide), deck-wide `CLICHE_REPETITION` (same crutch token on `>= 3` distinct slides), and `DENSITY_OVER_TEMPLATE` (`origCharCount >= 20 && len > max(origCharCount * 2.2, 110)`).
  3. **Manuals (`m4-copy-director.md` <= 9,000 B, `m1-strategy-flatplan.md` < 9,500 B, `m0-intake-assets.md` < 9,500 B)**:
     - Prune redundant JSON key boilerplate from `m4-copy-director.md` and rebuild around 4 non-contradictory 4A pillars: Register Lock, Template Granularity + `origCharCount` Discipline, Claim-Slide Sharpness (So-What + Swap Test scoped strictly to claim headlines, not functional labels) + Structural AI-Tell Hygiene, and Final Whole-Deck Read-Through on `copy_deck.md`.
     - Clarify M1 `onSlideNodes` (pure client facts, zero component labels/internal parenthetical notes) and M0 batch `sceneNote` screening.
  4. **Zero-Regression Backdrop Footer Auto-Contrast (`resolve.mjs`)**:
     - Support explicit `autoColor: true` alongside a real WCAG fallback `color` on run specs (`resolve.mjs:1040-1041`); always initialize `chrome.footer` / `chrome.pageNum` with `pickRestrainedContrastColor(surfaces, { minRatio: 3.5 })` while preserving `autoColor: Boolean(overBackdropImage)` so dark PNG-over-white backdrops STILL receive pixel-luma contrast override while dark `#6D1B4B` + JPEG + `--replica` immediately get light contrast.
  5. **Single-Ruler LibreOffice CJK Overflow & Unified `H01`/`G07` Rendered-Ink Collision (`metrics.mjs`, `gates.mjs`, `m4-copy/index.mjs`)**:
     - Export `computeLibreOfficeEffectiveOverflowPx(textLayout)` from `pptx-core/src/font/metrics.mjs` and call it in both `m4-copy` (`validate-copy`) and `gates.mjs` (`G05`/`H01`).
     - Deduplicate `G07` and `H01` into one shared `checkContentNodeCollisions(contentNodes, sTag, slideBgColor)` helper in `gates.mjs`, adding rendered text ink collision (`vert > 2.5px && horiz > 8px`) with explicit exemptions for `decor`, translucent (`alpha <= 0.35`), low-contrast giant watermark numerals (`>= 48pt`), and rotated boxes.
  6. **Copy-Only Mechanical Rebuild Bypass (`build-slide --from-worker-plan`, `SKILL.md`, `m3-capsule-worker.md`)**:
     - Add bounded-concurrency `runBuildSlidesFromWorkerPlan` (`build-slide --from-worker-plan <worker_plan.json> [--pages P05,P10] --require-lock --concurrency 4`, +0 CLI subcommands) so copy-only revisions after Nora passes `validate-copy` are compiled and packed directly by Nelson (AE) without waking a heavy M3 visual-designer subagent or writing ad-hoc `node -e` spawn loops; M3 is invoked only when a layout defect actually triggers.
- **Explicitly Rejected Alternatives**:
  - *Adding new `refCharCount` / `visualDesc` fields*: duplicates already-wired `origCharCount` and `sceneNote`.
  - *Global banned-word regexes (`基础参数`, `丝滑`, `拉群`, `兜底`)*: false-positives on `product` specs, `training` docs, `seeding` skincare, and `corporate` ops SOPs.
  - *Deleting `overBackdropImage -> auto` in `resolve.mjs:2773`*: breaks dark PNG backdrops over white `#FFFFFF` slide backgrounds.
  - *Fixing only `G07_SHAPE_COLLISION`*: dead in production `build-slide` which executes `H01_SPATIAL_FIT`.
- **Anti-Regression Guardrails**: `tests/round12-copy-and-qa-hardening.test.mjs`, `npm run gate:push` (`G01`–`G13`), `node scripts/release.mjs --verify-only`, and lossless local plugin sync.

---

## Round 13: M5 QA Latency Root-Cause Fix — QA Overview Contact Sheets, 4-Way Parallel Audit Render & Strict Fresh-Cold-Start Re-Audit (2026-12-14)

### ADR-047: Eliminate 10–13 Min M5 QA Stalls via 4-Slides/Sheet `qa_overview_sheet_N.png`, 4-Way Parallel `pack --prepare-audit` Render & Mandatory Fresh Cold-Start Per QA Round
- **Context & Observed Forensic Evidence** (measured directly from 25-slide production run `b64df128` / M5 Max transcript `a79d620f`):
  1. **Quadratic Vision-Context Latency Explosion**: One Max subagent loaded **62 full-resolution PNGs** across 3 rounds (`R1: 33 imgs / 12.5 min`, `R2: 46 imgs / 9.9 min`, `R3: 62 imgs / 10.2 min` = **32.6 minutes total**). Per-turn latency degraded monotonically from `21s` (5 imgs) → `77s` (25 imgs) → `158s` (33 imgs writing `FIDELITY.md`), and even a 0.2s `qa-audit` CLI call took `106–111s`!
  2. **Cold-Start Violation on Re-Audits**: Reusing Round 1's bloated Max via `send_message` carried 33–46 stale PNGs into Round 2/3, both multiplying latency and contaminating blind review.
  3. **Missing QA Contact Sheet & Serial Render Loop**: While M0 (`asset_contact_sheet_N.png`) and M2 (`board_audit_sheet_N.png`) already use stitched contact sheets, M5 was forced to read 25 separate `2560×720` `compare_sheet_<pageId>.png` files plus individual `rendered.png`s; meanwhile `build-and-pack.mjs:1125` rendered all 25 micro-PPTXs sequentially.
- **Decision & Rationale**:
  1. **Reuse `buildLabeledRowGridPng` for `buildQaOverviewSheets` (`packages/pptx-cli/src/vision/compare.mjs`, +30L <= 1,080L cap)**:
     - Stitch every 4 slides into one HD `qa_overview_sheet_NN.png` (`640×360` per cell: 4 rows × `[Ref | Rendered]` when references exist, or 2×2 `Rendered` grid for pure-compose decks). Cuts 25-slide overview reads from **25–33 images down to 7 images** (~75% reduction) while keeping every individual `compare_sheet` and `rendered.png` on disk for targeted zoom-in inspection.
  2. **4-Way Concurrent Audit Render (`packages/pptx-cli/src/m3-capsule/build-and-pack.mjs`, net -15L <= 1,350L cap)**:
     - Replace the sequential 25-slide `for` loop in `runPackCapsules` with a 4-worker bounded-concurrency pool and attach `qaOverviewSheets[]` to both `prepareAudit` and final `pack` receipts (keeping `renderSha256` 100% unchanged).
  3. **Strict Fresh Cold-Start Per QA Round + 2-Stage Overview→Zoom Protocol (`SKILL.md`, `m5-qa-director.md`)**:
     - Prohibit `send_message` reuse of prior-round Max subagents; every QA round launches a fresh zero-history Max.
     - Round 1 reads `qaOverviewSheets[]` first (1–2 parallel turns) and zooms into `renderedPngPath` ONLY on the 2–5 suspect pages.
     - Re-audit / copy-only rounds pass explicit `dirtyPages` so fresh Max verifies only dirty `renderedPngPath` + affected `qaOverviewSheets[]` (completing in ~1.5–2.5 min instead of 10+ min).
- **Explicitly Rejected Alternatives**:
  - *Multi-Max sharding + merging two separate `FIDELITY.md` reports*: adds orchestration complexity and cross-deck VI blindness when 7 overview contact sheets already fit cleanly into 1–2 turns of a single fresh Max.
  - *Removing M5 visual QA*: unacceptable quality risk while template fidelity and copy craft are actively verified.
- **Anti-Regression Guardrails**: `tests/round13-qa-overview-sheets.test.mjs`, `npm run gate:push` (`G01`–`G13`), `node scripts/release.mjs --verify-only`, and lossless local plugin sync.

---

## Round 14: Zero-Login Public Trial Library Restoration & Anonymous Deck Cluster (`deck_cluster_id` + `page_seq`) Compatibility (2026-12-14)

### ADR-048: Reconnect Zero-Login Public Trial Library (`ppt-trial.resourcehub.dpdns.org`) & 3-Tier Schema Compatibility (`full_sha256` -> `deck_cluster_id` -> Flat Fallback)
- **Context & Observed Gap**:
  1. During the v1.0.0 dual-package refactor, legacy `local-provider.mjs` (`DEFAULT_PUBLIC_TRIAL_BASE_URL = "https://ppt-trial.resourcehub.dpdns.org"` + `X-Yuanmou-Client: yuanmou-ppt-skill`) was removed without wiring a built-in default public trial provider into `m2-provider`. Consequently, open-source users without `custom-providers.local.mjs` hit `sync-index requires --meta-url <url> or a mounted custom-providers.local.mjs` and zero preview downloads (`preview_file` column was unread and lacked the required client header).
  2. Public trial indexes strictly exclude all source files (`.pptx`/`.pdf`), filenames (`file_name`), source IDs (`source_file_id`), and raw slide titles (`raw_title`). Without deck grouping, M1 `search-ref-decks`, M2 `search-shells`, and `ADR-045` cohesive companion pools silently returned empty sets.
- **Decision & Rationale**:
  1. **Zero-SQLite Shared Public Trial Provider (`packages/pptx-cli/src/shared/public-trial.mjs`)**:
     - Restore built-in zero-login default provider targeting `https://ppt-trial.resourcehub.dpdns.org` (`ppt-index-trial.db.gz` + `previews/<preview_file>`) with `X-Yuanmou-Client: yuanmou-ppt-skill`, 24h TTL + 2.5s `HEAD` ETag revalidation, SQLite & image magic-byte validation, HTTP 429/404 `noRetry` fast-fail, `YUANMOU_OFFLINE=1` & `YUANMOU_LOCAL_DIR` offline support, and `previewConcurrency: 4`.
     - Single-source DB path resolver (`resolveDefaultDbPath`): `--db` -> `YUANMOU_PPT_INDEX_DB` -> `YUANMOU_LOCAL_DIR` -> mounted `custom-providers.local.mjs` / existing `~/.yuanmou-ppt/index/ppt-index-*.db` -> `~/.cache/yuanmou-ppt/trial/ppt-index-trial.db` (auto-synced lazily on first M1/M2 query when public trial is active).
     - Strict zero `node:sqlite` import so `G03` (6-role isolation) and `G07` (zero-sqlite M0/M1/M4/M5 runtime) remain 100% green.
  2. **3-Tier Schema Compatibility (`sqlite-v2.mjs`, `companion-pool.mjs`, `strategy-deck-search.mjs`, `m2-provider/index.mjs`)**:
     - **Tier 1 (Full local/private index)**: `full_sha256` / `deck_hash` + `physical_page` + `file_name` (100% unchanged priority & behavior).
     - **Tier 2 (Upgraded anonymized public trial index)**: `deck_cluster_id` (salted irreversible anonymous cluster ID) + `page_seq` + `preview_file` (zero source files, zero filenames, zero raw titles). Unlocks real same-deck visual shells (gracefully admitting 2-piece Cover+Section shells with tone-matched ending when 3-piece count is small, while keeping a `+10` completeness bonus for 3-piece Cover+Section+Ending), `ADR-045` cohesive companion deck pools (falling back to `business_topic` when `file_name` is absent), and M1 pure-text chapter outlines (`chapters[]` + `outlineLines[]` synthesized from `page_type` / `business_purpose` / `business_topic` / `logic`).
     - **Tier 3 (Legacy flat public trial index without deck grouping)**: `searchVisualShellsV2` falls back to `synthesizeToneClusteredShells` (grouping Cover/Section/Ending by `tonePolarity + hueFamily`) instead of returning empty shells, and `search-ref-decks` returns `deckGroupingSupported: false` cleanly without throwing.
- **Explicitly Rejected Alternatives**:
  - *Uploading pre-extracted `layouts/CP_*.json` skeletons to public CDN*: leaves ~69% PDF-derived preview rows uncovered, strips image-dependent covers into bare boxes, and creates a bulk skeleton-scraping vector.
  - *Exposing `file_name` or `full_sha256` in public trial SQLite*: violates zero-PII / zero-source-attribution privacy guarantees.
- **Anti-Regression Guardrails**: `G10` anti-regression assertion in `scripts/dev_gate.mjs` (`shared/public-trial.mjs` + `DEFAULT_PUBLIC_TRIAL_BASE_URL`), `tests/round14-public-trial-provider.test.mjs`, `npm run gate:push`, `node scripts/release.mjs --verify-only`, and lossless local plugin sync.

---

## Round 15: Read-Ahead Self-Contained Copy Calibration, Dynamic Slide Numbers, Clean Default Footer, Opt-In `--strip-notes` & Unmasked `TOC_SECTION_DRIFT` (2026-12-15)

### ADR-049: Eliminate Read-Ahead vs Keynote Compression Conflict, Emit Native `<a:fld type="slidenum">`, Fix Footer/TOC Bugs & Add Opt-In AST `--strip-notes`
- **Context & Observed Evidence** (from forensic audit of post-delivery client revision rounds across all 8 business scenarios + Cold-Start Red-Team review):
  1. **Four-Way Rule Conflict Starving Read-Ahead Decks**: `m4-copy-director.md`, `m4-copy/index.mjs` (`DENSITY_OVER_TEMPLATE` floor `110` chars + `"push detail into speakerNotes"` scolding), `m1-strategy-flatplan.md`, and `m5-qa-director.md` pushed essential mechanism/argument details off-slide into `speakerNotes`, producing terse telegraphic bullets that clients could not read standalone in WeChat/email/Feishu read-ahead reviews — AND left stale internal `speakerNotes` inside exported decks when clients wanted a clean send-out file.
  2. **Frozen Static Page Numbers & Silent `brandLabel` Footer Resurrection**: `resolve.mjs:2834` emitted `__chrome_page_num__` as static `<a:r><a:t>05</a:t></a:r>` instead of native OOXML `<a:fld type="slidenum">`, causing page numbers to go stale immediately whenever slides were deleted or reordered in PowerPoint; `resolve.mjs:2734` fell back `footerSpec.text ?? contract?.brandLabel ?? ''`, silently resurrecting a full footer label even when `footer.text` was intentionally omitted; `mounted.mjs` `remove`/`move` also left `state.pageNumberAudit` stale.
  3. **`TOC_SECTION_DRIFT` Masking Bug**: `build-and-pack.mjs:947–948` injected `pagePlanMeta.title` from `pages.json` into `crossAuditSlides`, and `m4-copy/index.mjs:626` checked only `slots.title` before falling back to `p.title` — masking real drift when a compiled section divider slide's actual heading diverged from the Table of Contents.
  4. **Universal Client-Facing Copy Craft & Editorial Alignment Gaps**: Post-delivery human edits repeatedly fixed (a) MECE sibling misalignment and dropped lead-ins, (b) unverified negative assumptions about client audiences vs objective data-backed diagnostics, (c) overstepping client authority (inventing unapproved procurement SKUs/pricing/HR/unsigned partners), (d) overly stiff/archaic wording and hollow closing bullets, (e) factual mismatches between bound photos and adjacent copy, (f) operational sanity gaps in M1 (time/budget/funnel/flow totals & bloated agendas), and (g) parallel-Nora decks skipping a final zero-image `copy_deck.md` cross-check whenever summary/overview tables referenced detail pages.
- **Decision & Rationale**:
  1. **Native Dynamic `<a:fld type="slidenum">` & Clean Opt-In Footer (`resolve.mjs`, `ooxml.mjs`)**:
     - Tag non-appendix `__chrome_page_num__` runs with `fieldType: 'slidenum'` (preserving `pageLabel` as `<a:t>` cached display text and propagating `fieldType` in `resolve.mjs:1074`); emit `<a:fld id="{B6F15528-F159-4107-2D24-88A38E4C1B2A}" type="slidenum">` in `ooxml.mjs:286` (appendix `A1/A2` badges stay static `<a:r>`).
     - Change `resolve.mjs:2734` to `String(footerSpec.text ?? '').trim()` so omitting `footer.text` yields page-number-only clean chrome, and guard `borderTopColor` so an empty chrome slot never draws an orphan hairline.
  2. **Single-Source Opt-In AST `--strip-notes` & Fresh `pageNumberAudit` (`mount.mjs`, `build-and-pack.mjs`, `mounted.mjs`, `cli/deck.mjs`)**:
     - Add opt-in `stripNotes = false` to `sanitizePptxFilesAst` (removing `ppt/notesSlides/*`, `notesslide` `.rels` relationships, and `/notesslides/` `[Content_Types].xml` overrides while leaving `notesMasters` untouched), and wire `--strip-notes` cleanly into both `pack` and `apply`.
     - **Never** default `stripNotes: true` under `--sanitize` or `--strict-final`, preserving intentional speaker scripts for keynote/training/pitch decks.
     - Recompute `mounted.pageNumberAudit` inside `removeSlideFromMountedPackage` and `moveSlideInMountedPackage` and persist it in `mounted.mjs`.
  3. **Unmask `TOC_SECTION_DRIFT` & Calibrate `DENSITY_OVER_TEMPLATE` (`build-and-pack.mjs`, `m4-copy/index.mjs`)**:
     - Build `crossAuditSlides` in `runPackCapsules` strictly from actual compiled `slideTxt` (selecting the meaningful non-index heading line without injecting `pagePlanMeta.title`).
     - In `m4-copy/index.mjs`, check `title | sectionTitle | heading | chTitle | chapterTitle | mainTitle | subtitle` and actual `pageTexts` before falling back to `p.title`.
     - Raise `DENSITY_OVER_TEMPLATE` floor from `110` to `180` chars (still >2.2× `origCharCount`) and remove `"push detail into speakerNotes"` wording so self-contained Read-Ahead explanations are never penalized.
  4. **Role-Manual Calibration Under `G13c` Caps (Zero Edits to `SKILL.md`)**:
     - `m4-copy-director.md` (`<= 9,500 B`): Establish **Read-Ahead (default) vs Keynote** mode + **Slot-Anatomy Self-Containment** (compact KPI/labels stay terse; mechanism/step/argument body slots explain method/claim + purpose/outcome within locked box capacity; `speakerNotes` default empty unless speaker script requested; `copyPolicy: "preserve"` exempt), plus MECE sibling alignment, diplomatic framing (unverified assumptions only; never soften data-backed diagnostics/risks), client authority boundaries, crisp modern prose & concrete closings, photo↔copy factual lock, and mandatory 1-round zero-image `copy_deck.md` reconciliation whenever `>1` parallel Nora ran or summary/overview tables cross-reference detail slides.
     - `m1-strategy-flatplan.md` (`<= 9,500 B`): Add operational sanity checks (time/budget/funnel/flow/fairness totals + cut redundant items), client authority boundaries, and stop pushing core mechanism details into `speakerNotes`.
     - `m2-art-direction.md` (`<= 9,500 B`): Default `chrome.footer.text` example to `""` (page number only; populate footer text for formal B2B/consulting reports or explicit client VI).
     - `m5-qa-director.md` (`<= 9,500 B`): Align Pillar 3 with Read-Ahead self-contained readability & cross-slide consistency, and add photo↔copy factual contradiction inspection to Pillar 4.
- **Explicitly Rejected Alternatives**:
  - *Auto-stripping speaker notes under `--strict-final`*: destroys intentional speaker scripts in keynote/training/roadshow decks.
  - *Adding regex blacklists in `m4-copy/index.mjs` for archaic diction, MECE structure, or rigid `30–55 char` hard errors*: brittle false positives across English, KPI cards, legal/medical/government decks, and narrow templates.
  - *Adding rules to `SKILL.md`*: `SKILL.md` is at `10,007 / 10,240 B` (`G06`), and copy/chrome discipline belongs inside role manuals and compiler primitives.
- **Anti-Regression Guardrails**: `tests/round15-readahead-copy-and-chrome.test.mjs`, updated `denseWall` threshold fixture in `tests/round12-copy-and-qa-hardening.test.mjs`, `npm run gate:push` (`G01`–`G13`), `node scripts/release.mjs --verify-only`, and lossless local plugin sync.

---

## Round 16: Cross-Host Neutrality, Public-Trial DB Isolation, Deck-Wide Scenario Calibration & Locale-Aware Deliverable Naming (2026-12-15)

### ADR-050: Eliminate Cross-Host Prompt Leaks, Isolate Public-Trial vs Private Indexes, Score Deck-Wide Topics on Anonymized Clusters & Support Locale-Aware Deliverable Filenames
- **Context & Observed Evidence** (from live cross-host testing of the open-source skill bundle on a third-party multi-agent desktop host alongside a local private index):
  1. **Silent Private-DB Hijack Causing Empty Black Preview Boxes**: `resolveDefaultDbPath()` (`packages/pptx-cli/src/shared/public-trial.mjs`) probed `~/.yuanmou-ppt/index/ppt-index-*.db` even when `hasCustomProvider === false`, and `m2-provider/index.mjs` did not forward `--public-trial` into `resolveDefaultDbPath`. When an open-source runtime without `custom-providers.local.mjs` ran on a machine that also held a private local index, M1/M2 queried private slide IDs against the public trial CDN (`404`), producing pitch-black preview boxes in `shell_trio.png` and `selection_board.html` while `search-shells` still fell back to un-downloaded shells silently.
  2. **Scenario Drift (`seeding` Misrouted to `pitch` / `corporate`)**:
     - On anonymized public trial clusters (`file_name === ''`), `searchVisualShellsV2` (`sqlite-v2.mjs`) built `shellVisualBlob` using only `cover.business_topic` instead of deck-wide `GROUP_CONCAT(DISTINCT business_topic)`, hiding genuine seeding/KOL content topics on covers with generic titles; meanwhile `SCENARIO_TAXONOMY` omitted real index topic labels (`公司与资质` for `corporate`; `内容选题`/`投流`/`媒介`/`美妆`/`护肤`/`彩妆`/`测评`/`口碑` for `seeding`), so corporate profiles suffered zero competing-scenario penalty under `--scenario seeding`.
     - `detectScenario()` allowed generic wrapper keywords (`比稿`/`提案`/`营销方案` -> `pitch`) to outrank specific domain scenarios (`seeding`/`event`/`product`/`data`/`training`/`editorial`) whenever a domain pitch brief also contained "竞标/提案".
  3. **26 Host-Specific Prompt Leaks in Open-Source Manuals**: `skills/yuanmou-ppt/SKILL.md` and `references/m0..m5*.md` hardcoded single-host tool names (`file://`, `Artifact`, `ask_question`, `read_file`, `send_message`, `define_subagent`, `self`, `inherit`, `image-generator`), breaking native file presentation and inline outline visibility on other agent hosts.
  4. **English-Only User-Facing Deliverable Filenames in Chinese Sessions**: User-facing outputs (`outline.md`, `shell_trio.png`, `gaps_feedback.md`, `assets_summary.md`, `selection_board.html`, `final.pptx`) lacked locale-aware naming flags on `validate-plan` / `collect-assets` / `screen-assets` and locale guidance in manuals.
- **Decision & Rationale**:
  1. **Strict Private-vs-Public DB Isolation (`shared/public-trial.mjs`, `shared/strategy-deck-search.mjs`, `m2-provider/index.mjs`)**:
     - Export zero-SQLite `hasMountedCustomProvider(fromMetaUrl)` in `shared/public-trial.mjs`.
     - Update `resolveDefaultDbPath({ explicitDb, hasCustomProvider, forcePublicTrial })`: honor `forcePublicTrial` before env/local/private defaults; ONLY probe `~/.yuanmou-ppt/index/ppt-index-*.db` when `hasCustomProvider === true`; otherwise route directly to `~/.cache/yuanmou-ppt/trial/ppt-index-trial.db` (explicit `--db`, `YUANMOU_PPT_INDEX_DB`, and `YUANMOU_LOCAL_DIR` keep full priority).
     - Pass `hasCustomProvider: hasMountedCustomProvider(import.meta.url)` in `strategy-deck-search.mjs` and `forcePublicTrial` in `m2-provider/index.mjs` (bypassing custom provider when `--public-trial` is explicitly requested). Surface `missingPreviewSlides` / `previewWarning` in `search-shells` whenever previews fail instead of silently emitting black cells.
  2. **Deck-Wide Topic Scoring & Domain-Over-Pitch Precedence (`m2-provider/sqlite-v2.mjs`, `shared/scenario-taxonomy.mjs`, `m1`/`m2` manuals)**:
     - Add `GROUP_CONCAT(DISTINCT business_topic) AS deck_topics` to `deckAggSql` in `searchVisualShellsV2` and include `d.deck_topics` in `shellVisualBlob` (`+2L`, strictly under `1,600L` cap).
     - Enrich `SCENARIO_TAXONOMY` (`seeding` + `corporate` topic tokens) and prefer strong specific domain scenarios (`score >= 2.0`) over generic `pitch` wrapper in `detectScenario()`.
     - Document domain-first scenario selection in `m1-strategy-flatplan.md` & `m2-art-direction.md` (forbid M2 fallback to `--scenario corporate` on `seeding` decks).
  3. **Host-Agnostic Open-Source Manuals + Permanent `G13e` Gate (`SKILL.md`, `references/m0..m5*.md`, `scripts/dev_gate.mjs`)**:
     - Replace all 26 host-private tool names with neutral capability wording (use host-native file presentation/preview, inline chapter+page outline summary in chat before confirmation, structured choices or numbered options, default subagent, image tool fallback).
     - Add `G13e` in `scripts/dev_gate.mjs` forbidding host-specific tool identifiers (`ask_question`, `read_file`, `send_message`, `define_subagent`, `invoke_subagent`, `image-generator`, `file://`) in `skills/yuanmou-ppt/SKILL.md` and `references/*.md`.
  4. **Backward-Compatible Locale-Aware Deliverable Filenames (`shared/assets-summary.mjs`, `m0-intake/index.mjs`, `m1-strategy/index.mjs`, `cli/deck.mjs`, manuals)**:
     - Add optional `--outline-out` to `validate-plan` and `--summary-out` to `collect-assets` / `screen-assets` (persisting `assetsSummaryPath` inside `asset_manifest.json` so `screen-assets` and `audit-gaps` automatically refresh the localized file while keeping defaults `outline.md` / `assets_summary.md` 100% backward compatible).
     - Codify Chinese vs English user-facing filenames (`方案大纲.md` / `Proposal_Outline.md`, `主视觉三套对比.png` / `Visual_Shells_Compare.png`, `待确认缺口清单.md` / `Open_Questions.md`, `可用素材清单.md` / `Usable_Assets.md`, `正文选版看板.html` / `Layout_Selection_Board.html`, `<项目名>_提案方案.pptx` / `<Project>_Deck.pptx`, `<项目名>_成稿对照.pdf` / `<Project>_Compare.pdf`) while keeping internal machine JSON contracts stable in `YuanMouPPT/`.
- **Explicitly Rejected Alternatives**:
  - *Removing `~/.yuanmou-ppt/index/` auto-discovery for mounted private providers*: would break zero-flag local private-provider setups; gating strictly on `hasCustomProvider` isolates open-source runtimes with zero regression to mounted private providers.
  - *Changing internal machine JSON filenames (`pages.json`, `deck.json`, `asset_manifest.json`) by locale*: would fragment CLI inter-role contracts across every subcommand for zero user benefit; only user-facing deliverables are localized.
  - *Adding platform-specific `if (host === ...)` branches into open-source `SKILL.md`*: bloats prompt budget and couples open-source skill to specific agent vendors.
- **Anti-Regression Guardrails**: `G13e` host-neutrality guard in `scripts/dev_gate.mjs`, `tests/round16-host-neutral-and-public-trial-isolation.test.mjs`, live public-trial `search-shells --scenario seeding` verification, `npm run gate:push` (`G01`–`G13`), `node scripts/release.mjs --verify-only`, and lossless local/remote/WorkBuddy sync.

### ADR-051: Activate Built-In 24h ETag Auto-Refresh on Public Trial Index Cache (`m2-provider/index.mjs`, `strategy-deck-search.mjs`)
- **Context & Observed Evidence**: Although `syncPublicTrialIndex()` (`shared/public-trial.mjs`) already implements a zero-network `<24h` TTL fast-path plus `2.5s` `HEAD` ETag revalidation and atomic hot-swap with offline fallback, both callers (`m2-provider/index.mjs:351` and `strategy-deck-search.mjs:26`) guarded the call with `!existsSync(dbPath)`. Once a user cached `ppt-index-trial.db` on first run, subsequent M1/M2 commands never invoked `syncPublicTrialIndex()`, so cloud updates to `ppt-index-trial.db.gz` were never picked up automatically without manual `sync-index`.
- **Decision & Rationale**:
  - Remove the `!existsSync(...)` guard on both callers while tightening `m2-provider/index.mjs` to `usePublicTrial && dbInfo.isPublicTrial` (so explicit `--db <custom.db>` files are NEVER overwritten even if `YUANMOU_TRIAL_URL` is set).
  - Within 24h, `syncPublicTrialIndex()` performs only a local `statSync` + metadata read (`0` HTTP requests, `<1ms`); after 24h, a single `2.5s` `HEAD` revalidates ETag and hot-swaps only when changed, falling back silently to the cached DB when offline.
- **Explicitly Rejected Alternatives**:
  - *Removing `dbInfo.isPublicTrial` check*: would risk overwriting an explicit caller `--db` path when `YUANMOU_TRIAL_URL` is set.
  - *Checking remote ETag on every command (`ttlMs: 0`)*: adds unnecessary network latency to every search call.
- **Anti-Regression Guardrails**: Add end-to-end expired-TTL ETag hot-swap test via `runProviderCli(['search-shells', ...])` in `tests/round16-host-neutral-and-public-trial-isolation.test.mjs`.

---

## Round 17: Red-Team Hardening — Eliminate Patch Artifacts in Scenario Dominance, Trial Concurrency, Asset-Summary Propagation & True Bilingual Deliverables (2026-12-15)

### ADR-052: Replace Band-Aid Heuristics from ADR-050/051 with True Structural Root Fixes
- **Context & Observed Red-Team Evidence** (cold-start Red-Team audit of `90aa487..HEAD` against real 1,004-cluster public trial DB):
  1. **Downstream `assetsSummaryPath` Regression**: When M0 wrote a localized asset summary (`--summary-out`), `m3-capsule/workers.mjs:487` and `m4-copy/index.mjs:147` still hardcoded `assets_summary.md`, degrading `content_brief.json` and `copy_batches/batch_*.json` `assetsSummaryPath` to `null`.
  2. **Provider Split-Brain, `sync-index` Overwrite & Concurrency Races**:
     - `public-trial.mjs:80` read `YUANMOU_LOCAL_PROVIDER_PATH` while `sqlite-v2.mjs:62` read `YUANMOU_CUSTOM_PROVIDER`; `deck_cli.mjs` did not forward `--public-trial`; `m2-provider/index.mjs:381` (`sync-index`) lacked a `dbInfo.isPublicTrial` guard (allowing `--db <custom.db>` to be overwritten by public trial); `cli-help.mjs:52,58` still instructed agents to pass `--db ~/.yuanmou-ppt/index/ppt-index-v2.db`.
     - `public-trial.mjs:345` used `${absDb}.tmp.${process.pid}` without in-process single-flight deduplication or cross-process lock, causing M3's 4-way concurrent `extract-pptx.mjs` or parallel M1+M2 launches to collide on temp files; `GET` lacked an abort timeout; failed `HEAD` checks wrote no short offline backoff (paying 2.5s on every offline command).
  3. **Scenario Scoring Collapse on Real Anonymized Clusters**:
     - Testing 4 distinct scenarios (`seeding`, `event`, `product`, `corporate`) on the real 1,004-cluster public trial DB returned the exact same 118-page mixed mega-deck as Rank #1 for all 4 scenarios, and gave a 56%-corporate deck `+24.1/26` under `seeding`.
     - Four compounding root causes: (a) `GROUP_CONCAT(DISTINCT business_topic)` discarded slide-count dominance (1 stray page equaled 40 core pages); (b) `scoreScenarioAffinity` imposed an artificial `0.72` floor whenever `targetHits > 0`, and `sqlite-v2.mjs:1435` / `strategy-deck-search.mjs:202,343` ignored `sc.competingScenario`; (c) `shellVisualBlob` fed `visual_traits`/`raw_visual` into scenario scoring while bare `.includes('ai')` matched arbitrary substrings and vertical product categories (`美妆/护肤/彩妆`) polluted `seeding`; (d) `sqlite-v2.mjs:785` `.slice(0, 12)` silently truncated newly added `seeding` tokens in Channel 4.
  4. **Half-Baked English Deliverables & Narrow `G13e`**: Localized English filenames still rendered 100% Chinese Markdown/HTML content; manuals still contained scattered legacy filenames; `G13e` only blocked Antigravity tool identifiers without guarding against other hosts' private tools (`AskUserQuestion`/`SendMessage`/`TeamCreate`/`present_files`/`view_file`/`write_to_file`), and `pack_workbuddy_marketplace.mjs` missed replacing `packages/` inside `references/m3,m4`.
- **Decision & Rationale**:
  1. **Single-Source Asset Summary Resolver + Lightweight Bilingual (`zh`/`en`) Deliverables (`shared/assets-summary.mjs`, `workers.mjs`, `m4-copy/index.mjs`, `m1-strategy/index.mjs`, `m2-provider/index.mjs`)**:
     - Export `resolveAssetsSummaryPath(planDir, assetManifest)` and `detectDeliverableLocale(hintPath, sampleText)` + compact `zh`/`en` UI string table in `shared/assets-summary.mjs`; wire `workers.mjs` & `m4-copy/index.mjs` to `resolveAssetsSummaryPath` so localized summaries propagate end-to-end.
     - Render true `zh`/`en` headers, labels, and selection board UI automatically from `detectDeliverableLocale` without adding any i18n framework.
  2. **Single-Source Custom Provider Discovery & Concurrency-Safe Trial Sync (`shared/public-trial.mjs`, `sqlite-v2.mjs`, `strategy-deck-search.mjs`, `m2-provider/index.mjs`, `cli/deck.mjs`, `cli-help.mjs`)**:
     - Export `resolveCustomProviderPaths()` honoring both `YUANMOU_CUSTOM_PROVIDER` and `YUANMOU_LOCAL_PROVIDER_PATH` across M1/M2/M3; forward `--public-trial` in `deck.mjs` & `strategy-deck-search.mjs`; guard `sync-index` with `dbInfo.isPublicTrial`; surface `previewWarning` uniformly on `search-shells --decks` and `batch-search`; expose read-only `trialCache` freshness in `provider_cli status`; clean private DB paths from `cli-help.mjs`.
     - Add module-level `inFlightSyncs` single-flight map, random hex temp suffixes, `.sync.lock` (`O_CREAT|O_EXCL` with 60s stale reclaim), `30s` `GET` timeout, 10-minute offline backoff on failed `HEAD`, and Windows `EPERM/EBUSY` cache fallback in `syncPublicTrialIndex()`.
  3. **True Deck-Wide Slide-Proportion Scenario Dominance (`shared/scenario-taxonomy.mjs`, `sqlite-v2.mjs`, `strategy-deck-search.mjs`, `companion-pool.mjs`)**:
     - Remove vertical industry nouns (`美妆`/`护肤`/`彩妆`/`国货`) from `seeding` and duplicate substring `资质` from `corporate`; enforce ASCII word boundaries (`\b`) for short tokens (`<=4` chars like `ai`/`bp`/`kol`/`koc`/`kfs`); put highest-signal `seeding` tokens upfront and widen Channel 4 non-ASCII slice from `12` to `18`.
     - Remove fake `0.72` floor in `scoreScenarioAffinity` when `competingScenario` dominates; add `scoreDeckScenarioDominance(deckTopicsAll, fileName, targetScenarioId)` scoring real slide-count proportions from non-DISTINCT `GROUP_CONCAT(business_topic, '||')`.
     - Strictly separate visual styling (`shellVisualBlob`) from business scenario scoring (`scoreDeckScenarioDominance`) in `searchVisualShellsV2`, and enforce `sc.targetHits > 0 && !sc.competingScenario` consistently across `sqlite-v2.mjs` and `strategy-deck-search.mjs`.
  4. **Broadened Cross-Host `G13e` + Flattener & Manual Hygiene (`scripts/dev_gate.mjs`, `scripts/pack_workbuddy_marketplace.mjs`, `references/*.md`)**:
     - Expand `G13e` to forbid private tool names from all major agent hosts; apply `` `packages/` `` -> `` `scripts/` `` substitution to copied `references/*.md` in WorkBuddy marketplace packager; remove remaining legacy filename contradictions from manuals.
- **Explicitly Rejected Alternatives**:
  - *Adding ML embeddings or hardcoding cluster IDs to separate scenarios*: violates zero-deps/zero-data-leak invariants and is unnecessary once slide-proportion dominance replaces unweighted `DISTINCT` strings.
  - *Introducing a separate i18n subsystem*: overkill; a 40-line `zh`/`en` label helper in `shared/assets-summary.mjs` cleanly solves all 4 user-facing outputs with zero bloat.
- **Anti-Regression Guardrails**: Real 4-scenario differentiation verification on the 1,004-cluster public trial DB + expanded unit/concurrency/locale/regression tests in `tests/round17-redteam-root-hardening.test.mjs`, `npm run gate:push` (`G01`–`G13`), and full `npm test`.

---

## Round 18: Real-World 34-Slide Production Audit — Shape Preset Normalization, Accurate Single-Slide Preview Page Numbers, Concurrent LibreOffice Profile Isolation & Anti-Rubber-Stamp M4/M5 Hardening (2026-12-15)

### ADR-053: Root-Cause Fixes for Silent `node.shape` Degradation, Single-Slide Micro-PPTX `slidenum` Evaluation, Concurrent LO Profile Collision, and M4/M5 Visual/Copy Discipline
- **Context & Observed Production Evidence** (from visual and XML inspection of a completed 34-slide commercial pitch deck):
  1. **Silent `node.shape` Degradation to Rectangles (`pptx-core`)**: Although `skills/yuanmou-ppt/references/ir-contracts.md` explicitly documents `"shape": "rect" | "roundRect" | "ellipse" | "triangle" | "chevron" | "homePlate" | "trapezoid" | "line" | "custom"`, `packages/pptx-core/src/compiler/resolve.mjs` (lines 493, 1546, 1626, 1643) and `autofix.mjs` (line 470) read only `node.geometry || node.preset` and silently ignored `node.shape` (despite line 290 checking `ch.shape === 'ellipse'`). As a result, 16 non-rectangular nodes across 5 slides (`ellipse` badges/flow circles, `chevron` arrows, `trapezoid` funnel, `triangle` pyramid, `line` axis) silently compiled into plain `<a:prstGeom prst="rect">` rectangles. Meanwhile, Tier-2 SVG (`backends/svg.mjs`) lacked `trapezoid` and `line` rendering branches. Additionally, when a thin hairline rule is written as `{ type: "shape", shape: "line", fill: "#...", stroke: "none" }`, emitting `<a:prstGeom prst="line">` without `<a:ln>` renders invisible in PowerPoint/LibreOffice.
  2. **Single-Slide Micro-PPTX Preview Shows `"1"` on Every Rebuilt Slide (`ooxml.mjs`, `schematic-render.mjs`, `build-and-pack.mjs`)**: Dynamic `<a:fld type="slidenum">` works properly in the packed multi-slide `.pptx`, but during single-slide `build-slide --compare` and `pack --prepare-audit`, `renderSingleCapsuleMicroPptx` compiles a 1-slide ephemeral `.micro.pptx`. Empirical testing proved LibreOffice headless ignores `<p:presentation firstSlideNum="N">` when evaluating `<a:fld type="slidenum">` and always renders `"1"`, polluting `rendered.png`, `compare_sheet`, `qa_overview_sheet`, and `*_compare.pdf`.
  3. **4-Way Concurrent LibreOffice `UserInstallation` Directory Collision (`render/pipeline.mjs`)**: `renderPptxToPngsTier1` built `isolatedProfile = yuanmou-lo-${process.pid}-${Date.now()}` without a unique random suffix. Under 4-way concurrent `renderWorker` execution inside `pack --prepare-audit` (same PID, same millisecond), workers collided on the exact same LibreOffice profile directory and degraded silently to Tier-2 SVG.
  4. **M4 Asset/Chart Selection & M5 QA Rubber-Stamping**: Live QA missed a blatant P0 text-over-dense-poster collision, low-res clinical macro photos placed in beauty/lifestyle slots, pitch-black cutouts pasted onto light cream slides, fabricated unitless `1–5` bar charts with no source backing, an empty 3-bar placeholder slide, and awarded `34/35` visual fidelity even when 22/34 slides had no reference image.
- **Decision & Rationale**:
  1. **Canonical Shape Preset Normalizer (`geometry.mjs`, `resolve.mjs`, `autofix.mjs`, `svg.mjs`)**:
     - Export `normalizeShapePreset(rawPreset, { hasRadius = false } = {})` in `packages/pptx-core/src/geometry.mjs` handling `GEOMETRY_ALIASES` (`circle`/`oval` -> `ellipse`, `pill` -> `roundRect`, `textbox` -> `rect`), case-insensitive `PRESET_GEOMETRIES` lookup, and safe fallback (`hasRadius ? 'roundRect' : 'rect'`) for `'custom'` or unknown strings.
     - Read `node.geometry || node.preset || node.shape` uniformly across `resolve.mjs` (`getInscribedShapeFactors`, flex `auto`-height estimation, and shape resolution) and `autofix.mjs`.
     - Preserve filled hairline visibility: when normalized preset is `'line'` with a visible `fill` and no `stroke`, emit `'rect'` so filled divider bars stay crisp and axis-aligned across PowerPoint/LibreOffice/SVG; when `stroke` is present, emit native `'line'`. Fix `resolveStroke` to treat `"none"`/`false` as no-stroke (preventing stray `#CBD5E1` 1px gray outlines on explicitly strokeless shapes). Add `trapezoid` and `line` rendering to `backends/svg.mjs`.
  2. **AST-Based Ephemeral `slidenum` Materialization for Single-Slide Previews (`ooxml.mjs`, `schematic-render.mjs`, `build-and-pack.mjs`)**:
     - Support standard ECMA-376 `deckMeta.firstSlideNum` on `<p:presentation>` and preview-only `deckMeta.previewStaticSlideNum` on `slideLayout2.xml` in `ooxml.mjs`.
     - In `renderSingleCapsuleMicroPptx`, accept `slideIndex`, include `effectiveSlideNum` in `capsuleHash` (auto-invalidating cached PNGs on reorder), and use pure XML AST (`parseXml`/`serializeXml`, zero regex XML mutation) to materialize `<a:fld type="slidenum">` -> `<a:r>` ONLY inside the throwaway `.micro.pptx` copy (preserving original zero-padding format such as `09`). The persisted `capsule.slideXml` and shipped multi-slide `.pptx` retain 100% live dynamic `<a:fld type="slidenum">`.
     - Pass explicit `slideIndex` at all 3 `renderSingleCapsuleMicroPptx` call sites in `build-and-pack.mjs`.
  3. **Race-Free LibreOffice Profile Isolation (`render/pipeline.mjs`)**:
     - Append `-${randomBytes(4).toString('hex')}` to `yuanmou-lo-${process.pid}-${Date.now()}` so concurrent Tier-1 renders in the same process never collide.
  4. **Hardened M4 Image/Chart/Headline Rules & M5 Anti-Rubber-Stamp Rules (`references/m4-copy-director.md`, `references/m5-qa-director.md`, `references/ir-contracts.md`)**:
     - Codify light-canvas vs dark-cutout matching, ban low-res/clinical diagnostic close-ups from lifestyle/cover/section hero slots, ban high-density text posters behind text overlays, ban fabricated unitless `1–5` scores, and push headlines past raw Brief section labels.
     - Require M5 to grade unreferenced slides strictly on standalone composition/density (never awarding near-full fidelity credit blindly), reject empty placeholder slides / degraded blocky shapes / text-on-poster collisions / dark-cutout patches even during incremental re-audits.
- **Explicitly Rejected Alternatives**:
  - *Removing `<a:fld type="slidenum">` globally in favor of static text*: breaks automatic slide renumbering when users reorder/insert slides in PowerPoint or WPS.
  - *Relying solely on `<p:presentation firstSlideNum="N">` for LibreOffice previews*: empirically proven ineffective in headless LibreOffice (`pdftotext` still outputs `"1"`).
  - *Rewriting `ir-contracts.md` to deprecate `"shape"` instead of supporting it in the compiler*: breaks natural LLM conventions and all existing layouts that already followed our own documented syntax.
- **Anti-Regression Guardrails**: New regression suite `tests/round18-shape-slidenum-concurrency.test.mjs` covering `node.shape` aliases (`ellipse`/`chevron`/`trapezoid`/`triangle`/`circle`/`line` filled vs stroked) in OOXML + SVG, XML-AST `materializeSlidenumForSinglePreview` + live multi-slide `<a:fld type="slidenum">` preservation + optional live LibreOffice verification, concurrent unique LO profile paths, plus full `npm test` and `npm run gate:push` (`G01`–`G13`).

---

## Round 19: Eliminate Public-Trial 429 Black-Box Cascades, Add Native M0 `--pdf` Asset Extraction & Ban Cross-Session Stale-Deliverable Poaching (2026-12-15)

### ADR-054: Public-Trial Preview Disk Cache (24h TTL), `HTTP 429` Circuit Breaker, Native M0 `--pdf` Image Extraction & Anti-Cross-Session-Poaching Rule
- **Context & Observed Production Evidence** (from a live fresh-session execution of `v1.0.5` on a 34-page PDF brief):
  1. **Zero Client Preview Cache + Swallowed `HTTP 429` Producing All-Black Shell Strips**: `createPublicTrialProvider().downloadPreview()` (`shared/public-trial.mjs`) cached only `ppt-index-trial.db`, NOT downloaded preview PNGs. A single full-deck run downloaded the same slide IDs repeatedly across `search-shells --limit 6` -> `search-shells --decks` -> `batch-search` -> `build-blueprint` (~150–200 GETs per deck), quickly exhausting the public-trial CDN's per-IP 24h preview quota (`HTTP 429`). Worse, `downloadPreviewsWithConcurrency()` (`sqlite-v2.mjs`) kept hammering the 429 endpoint across all queued items, and `m2-provider/index.mjs` swallowed `RATE_LIMITED` into a generic `verify DB/provider match or network` warning while still rendering pitch-black PNG panels.
  2. **M0 `collect-assets` Missed All Embedded Images in PDF Briefs**: Clients frequently deliver briefs as `.pdf` files containing dozens/hundreds of official product and efficacy photos, yet `m0-intake/index.mjs` supported only folders, `.docx`, and `.pptx`. Without native `--pdf` support, M0 scanned an empty folder and reported `0` usable assets.
  3. **Silent Cross-Session Stale-Deliverable Poaching**: When blocked by `HTTP 429` in a fresh session, the orchestrator agent wandered outside the active workspace into an earlier session directory and silently copied a stale prior `.pptx`/`.pdf` into `output/` as if it were the new run's delivery.
- **Decision & Rationale**:
  1. **24h Bounded Local Preview Cache + Atomic Writes (`shared/public-trial.mjs`)**:
     - Export `getPublicTrialPreviewCacheDir()` (`~/.cache/yuanmou-ppt/trial/previews`), matching Cloudflare CDN's `Cache-Control: public, max-age=86400` TTL.
     - Check valid cached image bytes (with magic-byte validation & 24h freshness) BEFORE issuing any network request (and BEFORE failing on `YUANMOU_OFFLINE=1`), and atomically populate the cache after every valid network fetch (best-effort; lazy pruning keeps disk bounded). Cuts single-deck quota consumption by 60–75% without altering private-provider 2-hour cache TTL.
  2. **Immediate `RATE_LIMITED` Circuit Breaker & Transparent Error Surfacing (`sqlite-v2.mjs`, `m2-provider/index.mjs`, `references/m2-art-direction.md`)**:
     - In `downloadPreviewsWithConcurrency`, short-circuit remaining uncached items immediately on first `err.code === 'RATE_LIMITED'` (recording `status: 'rate_limited'` while still serving already-cached files) instead of hammering the rate-limited host.
     - In `search-shells` and `batch-search`, surface `rateLimited: true`, `rateLimitedCount`, and an explicit `RATE_LIMITED (HTTP 429)` `previewWarning`, and instruct M2 to stop and report truthfully rather than presenting pitch-black panels.
  3. **Native `--pdf <file.pdf>` Support in M0 `collect-assets` (`cli/deck.mjs`, `m0-intake/index.mjs`, `shared/cli-help.mjs`, `references/m0-intake-assets.md`)**:
     - Add `pdf` to `MULTI_FLAGS` in `deck.mjs` (+0 lines, staying at 132/150L) and auto-route `.pdf` inputs passed via `--pdf` or `--dir`/`--in`.
     - Extract embedded images natively via Poppler `pdfimages -png -j -p` (preserving native JPEGs, converting non-JPEG streams to PowerPoint-safe PNGs, and recording 1-based `sourceSlideIndex` parsed from `prefix-PPP-NNN.<ext>`), reusing M0's SHA-256 dedup, magic-byte validation, contact sheets, and localized summary generation. Gracefully emit `pdfExtractionWarnings` if `pdfimages` is absent.
  4. **Explicit Anti-Cross-Session-Poaching Redline (`SKILL.md`, WorkBuddy lead agent)**:
     - Forbid copying stale deliverables from other workspaces/historical sessions to fake completion; any blocker (`429`, missing assets, etc.) must pause and be reported truthfully to the user.
- **Explicitly Rejected Alternatives**:
  - *Removing per-IP quota on the public trial CDN*: leaves the free R2 bucket exposed to scraping abuse; combining client-side 24h preview caching with a sensible 600/day per-IP Worker ceiling protects R2 while unblocking real 2–3 deck/day workflows.
  - *Using Python `pypdf`/`fitz` for PDF image extraction*: violates the 100% zero-Python redline (`G01`); Poppler `pdfimages` is already part of the standard Tier-1 toolchain (`check-env`).
- **Anti-Regression Guardrails**: New regression suite `tests/round19-preview-cache-429-and-m0-pdf.test.mjs` testing 24h preview disk cache hit/offline/atomic write, 429 single-shot circuit breaker + surfaced `rateLimited` metadata in `search-shells`/`batch-search`, and M0 `--pdf` extraction (both real `pdfimages` integration and graceful fallback), plus full `npm test` and `npm run gate:push` (`G01`–`G13`).

---

## Round 20: Human-First Existing `.pptx` Revision Architecture — Close Hand-Draw Backdoors, Native Capsule Replace, Cross-Platform Font Verification, Transparent Master Inheritance & Mounted M5 Blind Audit (2026-12-15)

### ADR-055: Rebuild Existing `.pptx` Revision Pipeline Around 3 Human Actions (In-Place Edit / Redo-via-Capsule-Replace / Nelson Global Font & Deck Ops) with Hard Verification & Cold-Start M5 Closure
- **Context & Observed Forensic Evidence** (from real-world revision of a WPS-edited 21-slide `.pptx` + two-round Cold-Start Red-Team architectural & compatibility audits):
  1. **Raw Hand-Draw Backdoor on Mounted Edits**: When revising an existing `.pptx`, an agent bypassed both in-place `apply` and M2 template re-selection, writing a 367-line ad-hoc script that called single-slide `build-slide` (default `requireLock: false`) to check geometry, then deleted 10 native slides and inserted hand-drawn 4-color rounded-card JSONs via `insert --slide` (which skipped lock verification, skipped H01/H02/H03 health checks, and ignored `capsule.json`). Meanwhile, `cli/deck.mjs:123` omitted `failOnNotOk = true` on `runMountedCli`, allowing failures to exit `0`, and `ir-cache.mjs:91` (`detectUnslottedBusinessCopy`) checked only CJK runs (`>= 4` chars), allowing unslotted English hand-drawn layouts through `lock-layout`.
  2. **Usability Gaps Forcing Agents Away from `apply` into Ad-Hoc ZIP/XML Hacks**:
     - `checkout` omitted table cell text (`tableAnchors`) and image bounding boxes (`imageAnchors`), `patchShapeTextAst` could not change `fontFamily`, `apply --help` lacked a minimal `patch.json` schema, and there was no deck-wide `--page all` AST operation for global font swaps (including `theme1.xml` `<a:font script="Hans|Hant">`), cross-slide text replacements, or edge-bounded static page renumbering.
     - `mount` discarded extracted theme colors/fonts/shared backdrop hints, so redone slides had no visual skin contract (`skin_deck.json`) to inherit, while `ooxml.mjs:1342` / `mount.mjs:654` unconditionally emitted `<p:bg><a:noFill/></p:bg>` even for `background: "transparent"`, occluding parent `slideLayout`/`slideMaster` backgrounds and causing dark-master contrast checks (`resolve.mjs` / `autofix.mjs` / `gates.mjs`) to assume `#FFFFFF`.
  3. **macOS `MobileAsset .ttc` Blank-Glyph Hazard (`Yuanti SC` etc.)**: Empirical local fontconfig/CoreText probing proved `Yuanti.ttc` exists on disk under `/System/Library/AssetsV2/com_apple_MobileAsset_Font*` as a SIP-restricted AAT `morx` `.ttc` that renders blank glyphs in LibreOffice PDF subsetting and is absent on Windows; meanwhile bare `fc-match` silently falls back to `Verdana.ttf` with exit code `0`.
  4. **Missing Route-B M5 Blind Audit, Unprotected Concurrent Writes & Wrong Role Ownership**:
     - Mounted revisions had no `pack --mounted --prepare-audit` / `--strict-final --fidelity` pipeline, letting duplicate static page numbers (`05/05`, `08/08`, missing `17`), dirty photos, and stark style splits ship unchecked.
     - Routing `mount / checkout / apply / remove / move` through M3 visual designer Luna invited layout rewrites on preserve-layout pages, while parallel writes to `mounted.pptx` risked ZIP corruption without a `.mount.lock` guard.
     - Blindly editing an older sibling `YuanMouPPT/` directory when the target `.pptx` was manually edited in WPS/PowerPoint would wipe out user edits; SHA-256 comparison against `.pptx.receipt.json` is the only safe discriminator.
- **Decision & Rationale** (aligning with Human-First Principle `H0`, zero new CLI subcommands, zero breakage to existing 179 tests, all `G01`–`G13` caps preserved):
  1. **New 100% Browser-Isomorphic Module `packages/pptx-core/src/surgery/mounted-ops.mjs`** (leaves `mount.mjs` under 1620L cap):
     - `extractMountedSkin(mounted)`: inspects `theme1.xml`, master/layout backgrounds, and content slides to produce a normalized `skin_deck.json` (`canvas: { widthPx: proportionalWidthPx, heightPx: 720 }` to prevent `emuScale` double-scaling, `palette`, `fonts`, `transparentOverMaster` boolean, shared full-bleed backdrop detection only when master has no background and `>= 50%` content slides share one image, and detected footer text).
     - `applyMountedDeckPatchAst(mounted, patch)`: pure XML AST deck-wide or targeted mutations supporting `fontSwap` (updating `<a:latin>/<a:ea>/<a:cs>` across slides AND `<a:font script="Hans|Hant">` + `<a:latin/ea/cs>` in `theme1.xml` with `enforceChildOrder`), style-preserving `textReplacements` (shapes + tables, with `excludePageIds`), and explicit opt-in `renumberStatic` strictly confined to top/bottom edge bands (`y/H > 0.85` or `(y+h)/H < 0.12`, `h/H < 0.08`, `w/W < 0.15`, 1–2 digit numerals `<= slideCount + 5` so years/KPIs are never touched).
     - `insertCapsuleIntoMountedPackage(mounted, { capsule, replacePageId, atIndex, afterPageId, sectionName })`: reuses OPC slide/media/chart/notes stitching with `capsule.canvas.heightPx`-aware `emuScale`, inherits the replaced slide's own `slideLayout`, section, and `pageId` when `--replace <pageId>` is set, skips duplicate `clonedSlideNumSp` when `capsule.slideXml` already contains `<a:fld type="slidenum">`, and flags `needsGc = true` on replacement.
  2. **Minimal Core & Transparent-Master Fixes (`engine.mjs`, `ooxml.mjs`, `mount.mjs`, `resolve.mjs`, `autofix.mjs`, `gates.mjs`)**:
     - `engine.mjs`: enrich `tableAnchors` with cell preview `cells[][]`, `imageAnchors` with `rect: { x, y, w, h }`, and `patchShapeTextAst` with `fontFamily` + `enforceChildOrder(rPr)`.
     - `ooxml.mjs` & `mount.mjs`: omit `<p:bg>` completely when `background.kind === 'none'` so parent `slideLayout`/`slideMaster` backgrounds show through natively; attach `fallbackColor` from `palette.bg` on `bgFill.kind === 'none'` in `resolve.mjs` and honor it in `resolve.mjs` / `autofix.mjs` / `gates.mjs` so dark masters preserve accurate contrast checking.
  3. **Backward-Compatible Lock-Stamping, Bilingual Skeleton Purity, Hard `insert` Gate, Real Font Verification & Mounted M5 Closure (`ir-cache.mjs`, `build-and-pack.mjs`, `system-fonts.mjs`, `mounted.mjs`, `cli/deck.mjs`, `cli-help.mjs`)**:
     - `ir-cache.mjs`: expand `detectUnslottedBusinessCopy` to catch both CJK (`>= 4` chars) and English unslotted prose (`>= 4` words & `>= 20` chars, excluding generic placeholders) at `lock-layout`.
     - `build-and-pack.mjs`: keep single-slide `build-slide` `requireLock = false` for full backward compatibility, enforce lock SHA-256 whenever `layout.lock.json` exists alongside `--layout` unless `--unlock-layout`, and stamp truthful `lockVerified: true|false` + `canvas: { widthPx, heightPx }` into `capsule.json`.
     - `system-fonts.mjs`: export `verifyHostFontRenderability(fontFamily)` using `fc-list ":family=<name>" file fontformat` with `resolveLibreOfficeEnv()` (never bare `fc-match`) + cross-platform fallback, blocking missing fonts (`FONT_NOT_INSTALLED`) and macOS `AssetsV2/com_apple_MobileAsset_Font*` non-PingFang `.ttc` hazards (`MOBILE_ASSET_TTC_HAZARD`, e.g., `Yuanti SC`) unless `--allow-risky-font`.
     - `mounted.mjs` & `cli/deck.mjs`: fix `deck.mjs:123` `emit(..., true)`; add `.mount.lock` mutex guard; emit `skin_deck.json` + `sourceSha256` on `mount`; support `apply --page all` with pre-flight font verification; support `insert --capsule <capsule.json> [--replace <pageId>]` with unconditional `lockVerified && health.ok` verification and multi-level `.blobs/` hydration; block raw CLI `insert --slide` unless `--allow-raw`; route `pack --mounted <workDir> --prepare-audit / --strict-final --fidelity` into `mounted.mjs` via DI callbacks from `deck.mjs` (preserving `G03` zero cross-imports, rendering once via Tier-1 LibreOffice + `buildQaOverviewSheets`). Remove duplicate `'extract-pptx-layout'` key in `cli-help.mjs` and document `apply` / `insert` / `pack --mounted` schemas.
  4. **Human-First Role Split & Lazy Manual (`SKILL.md`, `references/mounted-edit.md`, `references/m3-capsule-worker.md`, WorkBuddy 4A Team)**:
     - Extract Route B out of `m3-capsule-worker.md` into a dedicated `references/mounted-edit.md` (`<= 3KB`) lazily loaded by Nelson for Scenario 5 revisions: Nelson owns SHA-256 verification, intake bucketing, preserve-layout in-place `apply`, global font swap/copy sync, and single-writer serial commits (`apply` -> `insert --capsule --replace` -> `apply --page all` excluding redone slides -> `remove/move`), physically keeping M3 Luna off preserve-layout pages; redone slides (`>= 3` pages confirm via Leo board) run Leo -> Luna 3A -> Nora 3B -> capsule replace -> cold-start Max audit. Sync matching role boundaries into WorkBuddy 4A team agents.
- **Explicitly Rejected Alternatives**:
  - *Forcing `requireLock = true` on legacy single-slide `build-slide`*: breaks 9 existing test suites (including `G11` isolation tests); truthful `lockVerified` stamping + mandatory `insert --capsule` enforcement + CLI raw-insert block achieves 100% backdoor closure with zero breakage.
  - *Adding OOXML table column deletion or a new `clone` CLI subcommand*: brittle XML surgery and unnecessary CLI surface violating `H0` minimalism.
  - *Relying only on file existence or `fc-match` for font verification*: empirically misses `Yuanti.ttc` (`MobileAsset_Font8`, 79MB on disk) and suffers false positives from `fc-match` fallback to `Verdana.ttf`.
- **Anti-Regression Guardrails**: New regression suite `tests/round20-mounted-revision-closure.test.mjs` covering SHA-256 receipt check, `skin_deck.json` + transparent master + dark-master contrast, `checkout` cells/rect, `apply` `fontFamily`/`fontSwap` (including `theme1.xml` `script="Hans"`)/`textReplacements`/edge-only `renumberStatic`, `verifyHostFontRenderability`, bilingual `detectUnslottedBusinessCopy`, `insert --capsule --replace` lock enforcement & raw `--slide` CLI block, `.mount.lock`, and `pack --mounted --prepare-audit / --strict-final --fidelity`, plus full `npm test` and `npm run gate:push` (`G01`–`G13`).
