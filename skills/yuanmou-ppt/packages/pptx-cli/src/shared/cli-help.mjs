/**
 * Declarative per-subcommand `--help` specifications for `yuanmou-deck` and `yuanmou-provider`.
 * Kept in `shared/` so `cli/deck.mjs` stays <150 lines with zero heavy static imports,
 * and every `<cli> <subcommand> --help` / `-h` exits 0 with zero filesystem writes.
 */

export const DECK_CLI_HELP = Object.freeze({
  'check-env': {
    summary: 'Inspect Tier-1 LibreOffice/Poppler/Fontconfig render capabilities + passive 24h skill version check.',
    usage: 'deck_cli.mjs check-env',
    flags: [],
    example: 'node scripts/deck_cli.mjs check-env',
  },
  'check-update': {
    summary: 'Check for a newer yuanmou-ppt skill release via China-direct jsDelivr/GitHub mirrors (read-only).',
    usage: 'deck_cli.mjs check-update [--cached] [--mirror <baseUrl>]',
    flags: [
      '--cached             Allow returning 24h local cache instead of live probe',
      '--mirror <baseUrl>   Optional custom mirror base URL (or YUANMOU_UPDATE_MIRROR)',
    ],
    example: 'node scripts/deck_cli.mjs check-update',
  },
  update: {
    summary: 'One-click SHA-256 verified incremental self-update (alias: self-update); preserves *.local.mjs & private configs.',
    usage: 'deck_cli.mjs update [--dry-run] [--force] [--cdn-only] [--mirror <baseUrl>]',
    flags: [
      '--dry-run            Preview files that would be updated/removed without modifying disk',
      '--force              Bypass dirty git worktree guard and sync skill files from CDN mirrors',
      '--cdn-only           Skip git pull and sync directly via China-accessible jsDelivr/GitHub mirrors',
      '--mirror <baseUrl>   Optional custom mirror base URL',
    ],
    example: 'node scripts/deck_cli.mjs update --dry-run',
  },
  'collect-assets': {
    summary: '[M0 Intern] Collect & deduplicate images from folders/.docx/.pptx/.pdf, emitting YuanMouPPT/assets_summary.md + optional .pptx outlines & 4x4 contact sheets.',
    usage: 'deck_cli.mjs collect-assets [--dir <path>] [--docx <file.docx>] [--pptx <file.pptx>] [--pdf <brief.pdf>] [--extract-outline] [--contact-sheet] [--out YuanMouPPT/asset_manifest.json]',
    flags: [
      '--dir, --in <path>   Input directory or .docx/.pptx/.pdf file (repeatable or comma-separated)',
      '--docx <file.docx>   Extract word/media/ with heading & reading-order context (repeatable)',
      '--pptx <file.pptx>   Extract ppt/media/ with source slide numbers (repeatable)',
      '--pdf <file.pdf>     Extract embedded PDF images via Poppler pdfimages with source page numbers (repeatable)',
      '--extract-outline    Also emit YuanMouPPT/prev_deck_outline.json (slide titles, media & external video link warnings)',
      '--contact-sheet      Generate 4x4 labeled PNG contact sheets (YuanMouPPT/asset_contact_sheet_N.png) for 1-glance dirty-image screening',
      '--merge <manifest>   Incrementally merge new images into an existing asset_manifest.json (preserving existing IDs/annotations)',
      '--out <path>         Output manifest path (default: YuanMouPPT/asset_manifest.json; auto-writes sibling assets_summary.md)',
      '--summary-out <path> Optional localized Markdown asset summary path (e.g. YuanMouPPT/可用素材清单.md)',
    ],
    example: 'node scripts/deck_cli.mjs collect-assets --dir inputs/photos --pdf brief.pdf --pptx old.pptx --extract-outline --contact-sheet --out YuanMouPPT/asset_manifest.json',
  },
  'screen-assets': {
    summary: '[M0 Intern] Atomically tag assets as brand_clean (--keep), reference_demo (--demo), or usable=false (--drop) with batch sceneNote annotations (zero inline scripts).',
    usage: 'deck_cli.mjs screen-assets --manifest <YuanMouPPT/asset_manifest.json> [--drop id1,img.jpg] [--demo id2,demo.jpg] [--keep id3] [--notes-json notes.json] [--reason <text>]',
    flags: [
      '--manifest, --in <path>  Path to asset_manifest.json (default: YuanMouPPT/asset_manifest.json)',
      '--drop <ids/names>       Comma-separated asset IDs or filenames to mark usable=false',
      '--demo <ids/names>       Comma-separated reference case / gameplay demo IDs (usable=true, assetRole=reference_demo, content demo slots only)',
      '--keep <ids/names>       Comma-separated clean official brand/venue asset IDs (usable=true, assetRole=brand_clean)',
      '--notes-json <path>      Batch JSON mapping id -> string or { sceneNote, sceneCategory, assetRole }',
      '--notes <text>           Inline semicolon-separated id=sceneNote pairs',
      '--reason <text>          Optional dropReason tag for dropped assets',
      '--note <text>            Optional sceneNote tag for kept/demo assets',
      '--summary-out <path>     Optional localized asset summary output path (auto-inherits manifest.assetsSummaryPath)',
    ],
    example: 'node scripts/deck_cli.mjs screen-assets --manifest YuanMouPPT/asset_manifest.json --drop asset_03 --demo asset_07,asset_08 --notes-json YuanMouPPT/asset_notes.json',
  },
  'search-ref-decks': {
    summary: '[M1 Strategy] Pure-text read-only search across historical decks, contiguous module segments, or 1–3p specialty backfill slides with same-vertical priority (zero images).',
    usage: 'deck_cli.mjs search-ref-decks [--db <sqlite>] [--public-trial] --query "<keywords>" [--scenario <event|pitch|seeding|corporate|editorial|data|product|training>] [--mode decks|segments|pages] [--deck-kind auto|proposal|guide|report|any] [--topic <topic>] [--limit 8]',
    flags: [
      '--db <sqlite>        Optional SQLite index path (defaults to public trial cache unless private provider mounted)',
      '--public-trial       Force zero-login public trial library',
      '--query, --keywords  Search keywords matching deck title, topic, page titles & logic (required)',
      '--scenario <name>    Optional scenario hint for same-category deck prioritization',
      '--mode <decks|segments|pages>  decks (full decks), segments (2–6p contiguous chapters), or pages (1–3p specialty slides for post-outline backfill)',
      '--deck-kind <kind>   auto (default, scenario-aware) | proposal | guide | report | any',
      '--topic <text>       Optional business_topic filter',
      '--min-pages <n>      Minimum slide count per deck (default: 4 for decks, 1 for pages)',
      '--limit <n>          Max reference decks, segments, or pages returned (default: 8)',
    ],
    example: 'node scripts/deck_cli.mjs search-ref-decks --scenario seeding --query "美妆 护肤 小红书 KFS" --limit 8',
  },
  'ref-deck-outline': {
    summary: '[M1 Strategy] Print compact pure-text page-by-page strategy outline & title chain of a reference deck (zero images; 4-tier lossless cap keeps up to 110p+ untruncated).',
    usage: 'deck_cli.mjs ref-deck-outline [--db <sqlite>] [--public-trial] --deck <deckHash_or_prefix> [--pages <start-end>] [--full]',
    flags: [
      '--db <sqlite>        Optional SQLite index path (auto-resolves public trial unless private provider mounted)',
      '--public-trial       Force zero-login public trial library',
      '--deck <hash>        Full 64-char deck hash or >=8-char prefix (required)',
      '--pages <start-end>  Optional page slice (e.g. 1-45 or P31-P60) to inspect any chapter with full 7-col structural metadata while keeping full-deck chapters[]',
      '--full               Emit full verbose per-page JSON instead of compact outlineLines',
    ],
    example: 'node scripts/deck_cli.mjs ref-deck-outline --deck 4ad3a7279edc --pages 1-40',
  },
  'fetch-ref-source': {
    summary: '[M1 Strategy] Pure-text deep extraction of a reference .pptx/.pdf deck into YuanMouPPT/refs_source/<hash>_text.md (compact <=16KB strategy digest by default; --full for raw text).',
    usage: 'deck_cli.mjs fetch-ref-source --deck <hash> [--db <sqlite>] [--file <local.pptx|pdf>] [--out YuanMouPPT/refs_source] [--max-pages 35] [--full]',
    flags: [
      '--deck <hash>        Reference deck hash or prefix from search-ref-decks',
      '--file <path>        Optional local .pptx or .pdf file to extract pure text from directly',
      '--out <dir>          Output directory for source & *_text.md (default: YuanMouPPT/refs_source)',
      '--max-pages <n>      Max pages to extract text from (default: 35)',
      '--full               Emit full untruncated raw page text instead of compact <=16KB strategy digest',
    ],
    example: 'node scripts/deck_cli.mjs fetch-ref-source --deck 6def627bec53 --out YuanMouPPT/refs_source',
  },
  'scaffold-plan': {
    summary: '[M1 Strategy] Clone-First scaffolder: clone a mature Mother Deck (+ optional continuous Donor chapter grafts) directly into a sanitized YuanMouPPT/pages.json draft so M1 adapts instead of hand-rolling from blank.',
    usage: 'deck_cli.mjs scaffold-plan --mother <deckHash> [--graft <deckHash:start-end[@chN|@replace-chN|@end]>] [--drop <pages>] [--direct-reuse <pages>] [--ref-decks <h2,h3>] [--mother-brand <tokens>] [--scenario <sc>] [--out YuanMouPPT/pages.json] [--force]',
    flags: [
      '--mother <hash>      Mother reference deck hash or >=8-char prefix (required)',
      '--graft <spec>       Repeatable continuous chapter/segment graft: <deckHash>:<start>-<end>[@ch<N>|@replace-ch<N>|@end]',
      '--drop <pages>       Comma/range list of mother physical pages to omit (e.g. "10-11,13,18-19")',
      '--direct-reuse <pg>  Opt-in verified generic industry/platform/methodology pages (e.g. "4-9" or "hash:4-10")',
      '--ref-decks <list>   Comma-separated benchmark/eliminated deck hashes to pre-seed borrowedDecks[]',
      '--mother-brand <b>   Optional comma-separated mother brand tokens for zero-leak validation',
      '--scenario <name>    Scenario label (default: seeding)',
      '--out <path>         Output plan path (default: YuanMouPPT/pages.json; refuses overwrite unless --force)',
      '--force              Allow overwriting an existing output file',
    ],
    example: 'node scripts/deck_cli.mjs scaffold-plan --mother 81613d2c33cf --graft 3be245aa2a72:4-10@replace-ch1 --ref-decks adc630f4adfc,757cda76a9e1 --out YuanMouPPT/pages.json',
  },
  'validate-plan': {
    summary: '[M1 Strategy] Validate YuanMouPPT/pages.json (>=3 ref decks + chapter-level structurePlan + optional --verify-db ground-truth page-duty review), auto-emitting YuanMouPPT/outline.md.',
    usage: 'deck_cli.mjs validate-plan --plan <YuanMouPPT/pages.json> [--verify-db [--autofill-source-meta] [--db <sqlite>]] [--min-ref-decks 3] [--offline]',
    flags: [
      '--plan <path>        Path to pages.json (default: YuanMouPPT/pages.json; auto-writes sibling outline.md with chapter skeleton)',
      '--outline-out <path> Optional localized Markdown outline output path (e.g. YuanMouPPT/方案大纲.md)',
      '--verify-db          Opt-in post-outline review: cross-check every borrowed contentPageId against SQLite ground-truth title/layout & list backfillTargets[]',
      '--autofill-source-meta  With --verify-db: restore stripped borrowedFrom.sourceTitle / sourceArchetype from SQLite ground truth',
      '--db <sqlite>        Optional SQLite index path when --verify-db is enabled',
      '--min-ref-decks <n>  Minimum distinct borrowedDecks required for full decks >=6 pages (default: 3)',
      '--offline            Explicitly exempt offline/no-DB plans from >=3 reference deck & structurePlan gates',
    ],
    example: 'node scripts/deck_cli.mjs validate-plan --plan YuanMouPPT/pages.json',
  },
  'audit-gaps': {
    summary: '[M1 Strategy] Cross-audit missing data, missing images vs usable asset_manifest.json (refreshing assets_summary.md), TOC & metrics ledger.',
    usage: 'deck_cli.mjs audit-gaps --plan <YuanMouPPT/pages.json> [--assets YuanMouPPT/asset_manifest.json] [--out YuanMouPPT/gaps_report.json] [--md-out YuanMouPPT/gaps_feedback.md]',
    flags: [
      '--plan <path>        Path to pages.json (default: YuanMouPPT/pages.json)',
      '--assets <path>      Path to asset_manifest.json (default: YuanMouPPT/asset_manifest.json)',
      '--out <path>         JSON report path (default: YuanMouPPT/gaps_report.json)',
      '--md-out <path>      Optional human-readable Markdown gap feedback checklist',
      '--summary-out <path> Optional localized asset summary path (auto-inherits manifest.assetsSummaryPath)',
    ],
    example: 'node scripts/deck_cli.mjs audit-gaps --plan YuanMouPPT/pages.json --assets YuanMouPPT/asset_manifest.json --out YuanMouPPT/gaps_report.json --md-out YuanMouPPT/gaps_feedback.md',
  },
  'plan-workers': {
    summary: '[M3 Designer] Split pages.json + deck_blueprint.json into physically separated 3A skeleton_brief.json & 3B content_brief.json.',
    usage: 'deck_cli.mjs plan-workers --plan <YuanMouPPT/pages.json> [--blueprint YuanMouPPT/deck_blueprint.json] [--assets YuanMouPPT/asset_manifest.json] [--deck YuanMouPPT/deck.json] [--concurrency 4]',
    flags: [
      '--plan <path>        Path to pages.json (default: YuanMouPPT/pages.json)',
      '--blueprint <path>   Path to deck_blueprint.json',
      '--assets <path>      Path to asset_manifest.json',
      '--deck, --contract   Path to deck.json',
      '--out <path>         Output worker plan JSON (default: YuanMouPPT/worker_plan.json)',
      '--concurrency <n>    Max parallel M3 workers (default: 4)',
    ],
    example: 'node scripts/deck_cli.mjs plan-workers --plan YuanMouPPT/pages.json --blueprint YuanMouPPT/deck_blueprint.json --deck YuanMouPPT/deck.json',
  },
  'lock-layout': {
    summary: '[M3 Designer · Stage 3A] Verify pure skeleton layout.json (zero business copy), compute slot char budgets, write cryptographic layout.lock.json & cache IR.',
    usage: 'deck_cli.mjs lock-layout --deck <YuanMouPPT/deck.json> --layout <YuanMouPPT/slides/p01/layout.json> [--page p01] [--compare --ref YuanMouPPT/refs/p01.png]',
    flags: [
      '--deck, --contract   Path to deck.json (default: YuanMouPPT/deck.json)',
      '--layout <path>      Path to pure skeleton layout.json (required)',
      '--out <path>         Custom layout.lock.json output path (default: sibling layout.lock.json)',
      '--page <pageId>      Target pageId',
      '--compare, --render  Render neutral skeleton preview side-by-side against --ref PNG',
      '--ref <png>          Reference template PNG for skeleton comparison',
    ],
    example: 'node scripts/deck_cli.mjs lock-layout --deck YuanMouPPT/deck.json --layout YuanMouPPT/slides/p01/layout.json --compare --ref YuanMouPPT/refs/p01.png',
  },
  'plan-copy-batches': {
    summary: '[M4 Copy Director · Stage 3B] Chunk locked slides into lean 3-slide copy batches (strategy + deck palette + slot budgets, zero layout coordinates).',
    usage: 'deck_cli.mjs plan-copy-batches --plan <YuanMouPPT/pages.json> [--worker-plan YuanMouPPT/worker_plan.json] [--batch-size 3] [--out YuanMouPPT/copy_batches]',
    flags: [
      '--plan <path>        Path to pages.json (default: YuanMouPPT/pages.json)',
      '--worker-plan <path> Path to worker_plan.json (default: YuanMouPPT/worker_plan.json)',
      '--batch-size <n>     Slides per lean copy batch, 2..6 (default: 3)',
      '--out <dir>          Output directory for batch_XX.json files (default: YuanMouPPT/copy_batches)',
    ],
    example: 'node scripts/deck_cli.mjs plan-copy-batches --plan YuanMouPPT/pages.json --batch-size 3',
  },
  'validate-copy': {
    summary: '[M4 Copy Director · Stage 3B] Validate all data.json against outer-box geometry lock, slot budgets & metricsLedger; emits human-readable YuanMouPPT/copy_deck.md.',
    usage: 'deck_cli.mjs validate-copy --plan <YuanMouPPT/pages.json> [--slides-dir YuanMouPPT/slides] [--md-out YuanMouPPT/copy_deck.md] [--strict-budgets]',
    flags: [
      '--plan <path>        Path to pages.json (default: YuanMouPPT/pages.json)',
      '--slides-dir <dir>   Slides root directory (default: YuanMouPPT/slides)',
      '--md-out <path>      Human-readable copy review Markdown (default: YuanMouPPT/copy_deck.md)',
      '--strict-budgets     Treat severe slot budget overflows as hard errors',
    ],
    example: 'node scripts/deck_cli.mjs validate-copy --plan YuanMouPPT/pages.json --md-out YuanMouPPT/copy_deck.md',
  },
  'build-slide': {
    summary: '[M3 Designer] Verify layout.lock.json immutability, compile layout.json + data.json into capsule.json, and optionally render & compare.',
    usage: 'deck_cli.mjs build-slide --deck <YuanMouPPT/deck.json> --layout <layout.json> [--data data.json] [--require-lock] [--page p01] [--compare] [--replica] [--ref ref.png]',
    flags: [
      '--deck, --contract   Path to deck.json (default: YuanMouPPT/deck.json)',
      '--layout <path>      Path to slide layout.json (required)',
      '--data <path>        Slide data.json (outer-box geometry/fills/fonts hard-locked; in-box typography unlocked per ADR-038)',
      '--require-lock       Fail if layout.lock.json is missing or tampered',
      '--unlock-layout      Explicitly bypass lock check when intentionally revising skeleton',
      '--page <pageId>      Target pageId',
      '--out <path>         Output capsule.json path',
      '--compare            Render slide, create side-by-side compare PNG/PDF, and compute edge similarity',
      '--replica            Strict 1:1 replica mode (disables autoFix geometry mutation)',
      '--ref <png>          Explicit reference template PNG path',
      '--ref-dir <dir>      Directory of reference PNGs (default: YuanMouPPT/refs)',
      '--qa-dir <dir>       Output directory for compare PNGs (default: YuanMouPPT/qa)',
      '--harvest            Optionally save verified layout IR into local cache',
    ],
    example: 'node scripts/deck_cli.mjs build-slide --deck YuanMouPPT/deck.json --layout YuanMouPPT/slides/p01/layout.json --data YuanMouPPT/slides/p01/data.json --page p01 --compare --ref YuanMouPPT/refs/p01.png',
  },
  pack: {
    summary: '[M3/M5] Link slide capsules into final .pptx + compare.pdf + optional clean 16:9 PDF; full decks (>=6 slides; mounted >=3 dirty) default Fail-Closed unless --prepare-audit or --draft.',
    usage: 'deck_cli.mjs pack --deck <YuanMouPPT/deck.json> --out <output/final.pptx> [--prepare-audit | --fidelity YuanMouPPT/FIDELITY.md | --draft] [--pdf output/compare.pdf] [--clean-pdf output/final.pdf]',
    flags: [
      '--deck, --manifest   Path to deck.json (default: YuanMouPPT/deck.json)',
      '--mounted <workDir>  Mounted revision mode: pack & audit YuanMouPPT/mounted (produces qa_overview_sheet_*.png + Render-SHA256)',
      '--out <pptx>         Output .pptx path (default: output/final.pptx)',
      '--prepare-audit      Build audit package + compare.pdf + renderedPngPath without emitting a failed receipt',
      '--strict-final       Enforce M5 blind-audit FIDELITY.md + Render-SHA256 + copy_validation.json + anti-cheat + sanitization gates (default ON for >=6 slides / mounted >=3 dirty)',
      '--draft              Explicitly emit a work-in-progress preview bypassing strict final gates (allowed ONLY for "*_draft.pptx", "YuanMouPPT/", "work/", or tmpdir — NEVER final output/ paths)',
      '--fidelity <md>      Path to M5 FIDELITY.md report',
      '--pdf <path>         Output side-by-side QA compare PDF path (MUST differ from --clean-pdf)',
      '--clean-pdf, --deliverable-pdf <path>  Export clean client-facing 16:9 vector PDF via fontconfig-safe LibreOffice (MUST differ from --pdf; NEVER run bare soffice)',
      '--ref-dir <dir>      Reference PNG directory for side-by-side compare PDF',
      '--pages <path>       Optional pages.json for cross-slide TOC/ledger & copy_validation.json audit',
      '--sanitize           Strip authoring metadata and scan forbidden terms',
      '--drop-hidden        Drop hidden slides before final delivery',
      '--strip-notes        Opt-in strip speaker notes XML from final .pptx',
    ],
    example: 'node scripts/deck_cli.mjs pack --deck YuanMouPPT/deck.json --out output/final.pptx --strict-final --pdf output/compare.pdf --clean-pdf output/final.pdf --fidelity YuanMouPPT/FIDELITY.md',
  },
  'qa-audit': {
    summary: '[M5 QA Director] Verify cold-start FIDELITY.md score/P0/Render-SHA256, upstream owner attribution & legacy source-deck leakage.',
    usage: 'deck_cli.mjs qa-audit --fidelity <YuanMouPPT/FIDELITY.md> [--render-sha <64hex>] [--source-terms "BrandA,BrandB"] [--pptx output/final.pptx]',
    flags: [
      '--fidelity <md>      Path to FIDELITY.md (default: YuanMouPPT/FIDELITY.md)',
      '--render-sha <hex>   Expected 64-char Render-SHA256 fingerprint',
      '--source-terms <csv> Comma-separated legacy brand/source terms to verify zero leakage in --pptx',
      '--pptx <path>        Optional compiled .pptx to scan for legacy source-deck term leakage',
    ],
    example: 'node scripts/deck_cli.mjs qa-audit --fidelity YuanMouPPT/FIDELITY.md --render-sha <64hex>',
  },
  'extract-pptx-layout': {
    summary: '[M3 Designer · Stage 3A] Unified pure-JS 1:1 source .pptx + vector .pdf layout extractor (single slide or --from-worker-plan 4-way batch).',
    usage: 'deck_cli.mjs extract-pptx-layout (--pptx <file.pptx> --page <N> | --template-id <id> | --from-worker-plan <worker_plan.json>) [--deck YuanMouPPT/deck.json] [--recolor-accent]',
    flags: [
      '--from-worker-plan <json>  Batch-extract all non-preseeded .pptx & vector .pdf templates from worker_plan.json (4-way deduped concurrency)',
      '--pptx, --in <file>        Local source .pptx or .pdf file',
      '--template-id <id>         Library slide ID (resolves cached or mounted source .pptx / .pdf)',
      '--page <n>                 1-based slide index when using --pptx',
      '--out <layout.json>        Output blank-slot layout.json path (single-slide mode)',
      '--deck <path>              Target deck.json for canvas size & accent palette',
      '--recolor-accent           Neutral-preserving RGB Chroma (>=0.16) multi-hue accent recolor',
      '--lift-repeats             Auto-lift detected static parallel columns/cards into a scalable repeat node',
      '--lift-layout <layout.json> Lift a repeating column/card group inside an existing layout.json (with optional --group-index N)',
      '--concurrency <1..4>       Max parallel extractions in batch mode (default: 4)',
    ],
    example: 'node scripts/deck_cli.mjs extract-pptx-layout --from-worker-plan YuanMouPPT/worker_plan.json --deck YuanMouPPT/deck.json --recolor-accent',
  },
  'pdf-extract-layout': {
    summary: '[M3 Designer] Pure-JS vector PDF extractor (pdftocairo -svg + pdftotext + pdfimages -> layout.json / .pptx).',
    usage: 'deck_cli.mjs pdf-extract-layout --in <file.pdf> --out <YuanMouPPT/pdf-vector> [--pages 1-5] [--compile-pptx]',
    flags: [
      '--in, --pdf <file>   Input PDF file (required)',
      '--out <dir>          Output directory (default: YuanMouPPT/pdf-vector)',
      '--pages <spec>       Optional page range/list (e.g. "1,3-5")',
      '--compile-pptx       Also compile extracted layouts into editable .pptx',
    ],
    example: 'node scripts/deck_cli.mjs pdf-extract-layout --in ref.pdf --out YuanMouPPT/pdf-vector --pages 1-3',
  },
  mount: {
    summary: '[Nelson Mounted Edit] Mount existing .pptx into frozen workspace, exporting sourceSha256, skin_deck.json, full deck_outline.md & single-pass before_overview_sheet_*.png.',
    usage: 'deck_cli.mjs mount --in <source.pptx> --work <YuanMouPPT/mounted> [--no-render]',
    flags: ['--in, --pptx <file>  Source .pptx (required)', '--work, --out <dir>  Mount workspace dir (default: YuanMouPPT/mounted)', '--no-render          Skip single-pass whole-deck before-overview render'],
    example: 'node scripts/deck_cli.mjs mount --in client.pptx --work YuanMouPPT/mounted',
  },
  checkout: {
    summary: '[Nelson Mounted Edit] Export editable textAnchors, tableAnchors (with cells), imageAnchors (with rect) & comments for one slide (reuses mount snapshot instantly).',
    usage: 'deck_cli.mjs checkout --work <YuanMouPPT/mounted> --page <pageId> [--out slide.json] [--force-render]',
    flags: ['--work <dir>         Mounted workspace dir', '--page <id>          Stable pageId (e.g. p03) or 1-based index', '--out <path>         Optional JSON output file', '--force-render       Re-render before snapshot even if already cached by mount'],
    example: 'node scripts/deck_cli.mjs checkout --work YuanMouPPT/mounted --page p03 --out YuanMouPPT/mounted/p03.json',
  },
  apply: {
    summary: '[Nelson Mounted Edit] Apply AST patch to one slide or whole deck (--page all: fontSwap/textReplacements/renumberStatic) with font renderability verification.',
    usage: 'deck_cli.mjs apply --work <YuanMouPPT/mounted> --page <pageId|all> --patch <patch.json> [--out output/edited.pptx] [--compare] [--allow-risky-font]',
    flags: [
      '--work <dir>         Mounted workspace dir',
      '--page <id|all>      Stable pageId (single-slide) or "all" (deck-wide fontSwap / textReplacements / renumberStatic)',
      '--patch <json>       Patch JSON: single={textPatches:[{targetId,paragraphs}],tablePatches:[{targetId,row,col,paragraphs}],imagePatches:[{targetId,src,fit}],notes}; all={fontSwap:"Yuppy SC"|{ea,latin},textReplacements:[{find,replace}],renumberStatic:true,excludePageIds:["p05"]}',
      '--out <pptx>         Output .pptx path',
      '--compare            Render before/after comparison (single-slide)',
      '--allow-risky-font   Allow macOS MobileAsset .ttc fonts despite LibreOffice blank-glyph risk',
      '--sanitize           Sanitize metadata/forbidden terms',
    ],
    example: 'node scripts/deck_cli.mjs apply --work YuanMouPPT/mounted --page all --patch YuanMouPPT/mounted/deck_patch.json --out output/v2.pptx',
  },
  insert: {
    summary: '[Nelson Mounted Edit] Stitch a lock-verified capsule.json into a mounted .pptx (in-place --replace <pageId> or insert --after/--at). Raw --slide is blocked unless --allow-raw.',
    usage: 'deck_cli.mjs insert --work <YuanMouPPT/mounted> --capsule <slides/p05/capsule.json> [--replace <pageId> | --after <pageId> | --at <1based>] [--out output.pptx]',
    flags: [
      '--work <dir>         Mounted workspace dir',
      '--capsule <json>     Lock-verified capsule.json from build-slide --require-lock (preferred; enforces lockVerified && health.ok)',
      '--replace <pageId>   In-place replace target slide (inherits its slideLayout, section & stable pageId; runs GC)',
      '--after <pageId>     Insert after given stable pageId',
      '--at <n>             1-based insertion position',
      '--out <pptx>         Output .pptx path',
    ],
    example: 'node scripts/deck_cli.mjs insert --work YuanMouPPT/mounted --capsule YuanMouPPT/slides/p05/capsule.json --replace p05 --out output/v2.pptx',
  },
  remove: {
    summary: '[M3 Surgery] Remove a slide cleanly from a mounted .pptx (auto-GC orphaned media).',
    usage: 'deck_cli.mjs remove --work <YuanMouPPT/mounted> --page <1|pageId> [--out output.pptx]',
    flags: ['--work <dir>         Mounted workspace dir', '--page <id>          Slide to remove (required)', '--out <pptx>         Output .pptx path'],
    example: 'node scripts/deck_cli.mjs remove --work YuanMouPPT/mounted --page 5 --out output/v2.pptx',
  },
  move: {
    summary: '[M3 Surgery] Reorder a slide inside a mounted .pptx.',
    usage: 'deck_cli.mjs move --work <YuanMouPPT/mounted> --page <1|pageId> --to <1basedIndex> [--out output.pptx]',
    flags: ['--work <dir>         Mounted workspace dir', '--page <id>          Slide to move (required)', '--to <n>             Destination 1-based index (required)', '--out <pptx>         Output .pptx path'],
    example: 'node scripts/deck_cli.mjs move --work YuanMouPPT/mounted --page 8 --to 3 --out output/v2.pptx',
  },
  'inspect-ref': {
    summary: '[M3 Designer] Generate a coordinate-grid overlay PNG for visual reference measurement.',
    usage: 'deck_cli.mjs inspect-ref --in <ref.png> --out <YuanMouPPT/ref_grid.png>',
    flags: ['--in <png>           Input reference PNG', '--out <png>          Grid-overlay PNG output'],
    example: 'node scripts/deck_cli.mjs inspect-ref --in YuanMouPPT/refs/p01.png --out YuanMouPPT/qa/p01_grid.png',
  },
});

export const PROVIDER_CLI_HELP = Object.freeze({
  status: {
    summary: '[M2 Art Director] Check local SQLite index path, FTS5 capabilities, custom provider health, and prune expired (2h TTL) preview cache.',
    usage: 'provider_cli.mjs status [--db <sqlite>] [--public-trial] [--cache-dir <dir>]',
    flags: [
      '--db <sqlite>        SQLite index path (defaults to public trial cache unless private provider mounted)',
      '--public-trial       Force zero-login public trial library & preview CDN (or set YUANMOU_PUBLIC_TRIAL=1; never rename plugin files)',
      '--cache-dir <dir>    Preview cache directory (2h TTL preserved)',
    ],
    example: 'node scripts/provider_cli.mjs status',
  },
  'build-fts': {
    summary: '[M2 Art Director] Build/rebuild full-library CJK Bigram FTS5 index (pages_fts) without deleting any rows.',
    usage: 'provider_cli.mjs build-fts [--db <sqlite>] [--public-trial]',
    flags: ['--db <sqlite>        SQLite index path', '--public-trial       Force public trial DB (or YUANMOU_PUBLIC_TRIAL=1)'],
    example: 'node scripts/provider_cli.mjs build-fts',
  },
  'batch-search': {
    summary: '[M2 Art Director] Same-scenario 4-factor + MMR selection with in-place locked Visual Shells, default-unchecked reselection board & 404 backfill.',
    usage: 'provider_cli.mjs batch-search --plan <YuanMouPPT/pages.json> [--db <sqlite>] [--public-trial] [--scenario <event|pitch|seeding|...>] [--anchor-deck <hash>] [--style-query "<style>"] [--tone light|dark] [--reselect-from selections.json]',
    flags: [
      '--plan <path>        Path to pages.json (default: YuanMouPPT/pages.json)',
      '--db <sqlite>        SQLite index path',
      '--public-trial       Fallback only: force zero-login public trial library & CDN (omit by default so mounted providers resolve automatically)',
      '--scenario <name>    Universal scenario hint (event|pitch|seeding|corporate|editorial|data|product|training)',
      '--deck-scope <csv>   Restrict search to specific deckHash prefixes (eliminates ad-hoc SQL)',
      '--style <profile>    consulting | event | editorial | corporate | seeding | product | data',
      '--tone <light|dark>  Preferred tone polarity (strictly scopes content pages; hero cover/section/ending auto-exempt)',
      '--strict-tone        Strictly require tone polarity match on content pages',
      '--strict-hero-tone   Also enforce --tone on cover/section/ending hero slides',
      '--vector-only        Only recall 0-image vector layouts',
      '--limit <n>          Board cards & preview downloads per page (default: 3)',
      '--recall-pool <n>    Internal pure-text recall pool with auto-backfill on 404 previews (default: 10)',
      '--anchor-deck <hash> Chosen Visual Shell deckHash (locks Cover/Section/Ending in-place without re-picking & soft-boosts qualified body slides)',
      '--prefer-borrowed    Opt-in: preserve explicit M1 borrowedFrom slides at Slot #1 ([M1原案页·换肤]) even across hue/polarity for VI recoloring',
      '--lock-borrowed      Opt-in fast-track: lock healthy M1 mother/grafted content slides in-place (borrowedLocked=true, skipped from audit sheets; defective/blacklisted auto-fallback unlocked), ideal when skipping full-deck selection board',
      '--unlock-agenda      Keep agenda/TOC unlocked for re-picking even if anchor deck has a TOC slide',
      '--style-query <text> Visual color/style terms (e.g. "红金 国风 新春 喜庆") for hero & style matching',
      '--page <id>          Refresh only one page in existing batch_candidates & selection_board',
      '--pages <csv>        Refresh multiple comma-separated pageIds in existing batch_candidates & selection_board',
      '--reselect-from <json> Read { lockedShell, selected, reselect } JSON, auto-exclude rejected cards, refresh ONLY unchecked pages & keep picked pages checked',
      '--keep <csv>         Pin user-retained slideIds side-by-side with fresh alternatives during refresh (e.g. "CP_a,CP_b" or "p05:CP_a,p05:CP_b")',
      '--exclude <csv>      Comma-separated slideIds to exclude when refreshing',
      '--no-previews        Skip downloading preview PNGs',
      '--no-audit-sheets    Skip generating YuanMouPPT/board_audit_sheet_*.png contact sheets',
    ],
    example: 'node scripts/provider_cli.mjs batch-search --plan YuanMouPPT/pages.json --scenario event --anchor-deck 1a2b3c4d --style-query "红金 国风 新春" --tone light --limit 3 --out YuanMouPPT/batch_candidates.json --board YuanMouPPT/selection_board.html',
  },
  'search-shells': {
    summary: '[M2 Art Director] Search or compose curated Visual Shells ([Cover | Agenda | Section | Ending]) & emit shell_trio.png (filters blank previews, prefers complete 4-piece .pptx shells).',
    usage: 'provider_cli.mjs search-shells [--plan <YuanMouPPT/pages.json>] [--db <sqlite>] [--public-trial] [--scenario <event|pitch|...>] [--style-query "<color & style>"] [--limit 3..12] [--decks h1,h2,h3] [--labels "风格A|风格B|风格C"] [--out YuanMouPPT/shells/shells.json]',
    flags: [
      '--plan <path>        Optional pages.json to auto-inherit deckScenario & verify M1/M2 index channel consistency',
      '--public-trial       Fallback only: force zero-login public trial library & CDN (omit by default so mounted providers resolve automatically)',
      '--scenario <name>    Universal scenario hint (event|pitch|seeding|corporate|editorial|data|product|training)',
      '--style-query <text> Color & style terms (e.g. "红金 国风 新春" / "深蓝 科技 极简")',
      '--min-stars <n>      Minimum avg shell stars (default: 2.5)',
      '--limit <n>          Number of distinct visual shell styles to probe (1..12, default: 3)',
      '--decks <csv>        Compose specific curated deckHashes (e.g. h1,h2,h3) into final shell_trio.png with 0 Python',
      '--labels <pipe-sep>  Optional Chinese style titles separated by "|" (e.g. "正红鎏金盛典风|红白现代晚宴风|朱红国潮风")',
      '--exclude-decks <csv> Comma-separated deckHash prefixes to exclude',
      '--out <json>         Output shells JSON path (default: YuanMouPPT/shells/shells.json)',
      '--trio <png>         Combined visual preview sheet path (default: YuanMouPPT/shells/shell_trio.png)',
    ],
    example: 'node scripts/provider_cli.mjs search-shells --scenario event --style-query "红金 国风 新春 喜庆" --limit 6 --out YuanMouPPT/shells/shells.json',
  },
  'search-slides': {
    summary: '[M2 Art Director] Single-page template search across the full library with 4-factor RecSys + MMR.',
    usage: 'provider_cli.mjs search-slides [--db <sqlite>] [--public-trial] [--page-type cover|agenda|section|content|ending] [--scenario <name>] [--deck-scope <csv>] [--style <profile>] [--tone light|dark] [--keywords "<text>"] [--limit 6]',
    flags: [
      '--public-trial       Force zero-login public trial library & CDN (or set YUANMOU_PUBLIC_TRIAL=1)',
      '--page-type <type>   cover | agenda | section | content | ending',
      '--scenario <name>    Universal scenario hint for within-scenario calibration',
      '--deck-scope <csv>   Restrict search to specific deckHash prefixes',
      '--role <cnRole>      Business purpose / page role filter',
      '--archetype <name>   Layout archetype filter',
      '--style <profile>    consulting | event | editorial | corporate | seeding | product | data',
      '--keywords, --query  Visual/structural keywords',
      '--target-images <n>  Desired image slot count',
      '--vector-only        Restrict to 0-image vector layouts',
      '--limit <n>          Candidates to return (default: 6)',
    ],
    example: 'node scripts/provider_cli.mjs search-slides --page-type content --scenario event --keywords "四栏 对比" --limit 6',
  },
  'search-decks': {
    summary: '[M2 Art Director] List high-star complete decks grouped by full_sha256 for visual style anchoring.',
    usage: 'provider_cli.mjs search-decks [--db <sqlite>] [--public-trial] [--min-stars 4] [--tone light|dark] [--limit 10]',
    flags: ['--public-trial       Force zero-login public trial library (or YUANMOU_PUBLIC_TRIAL=1)', '--min-stars <n>      Minimum average stars (default: 4)', '--tone <light|dark>  Tone polarity filter', '--limit <n>          Max decks returned (default: 10)'],
    example: 'node scripts/provider_cli.mjs search-decks --min-stars 4 --tone light --limit 10',
  },
  'deck-outline': {
    summary: '[M2 Art Director] Inspect full slide list of a visual template deck including transferability & layout traits.',
    usage: 'provider_cli.mjs deck-outline --deck <full_sha256> [--db <sqlite>] [--public-trial]',
    flags: ['--deck <hash>        Full 64-char deck hash (required)', '--db <sqlite>        SQLite index path', '--public-trial       Force zero-login public trial library (or YUANMOU_PUBLIC_TRIAL=1)'],
    example: 'node scripts/provider_cli.mjs deck-outline --deck <full_sha256>',
  },
  'build-blueprint': {
    summary: '[M2 Art Director] Freeze user/M2 selections ({ lockedShell, selected, reselect } or flat map) into YuanMouPPT/deck_blueprint.json (with compact deckSeed) & land YuanMouPPT/refs/<pageId>.png.',
    usage: 'provider_cli.mjs build-blueprint --candidates <YuanMouPPT/batch_candidates.json> [--selections YuanMouPPT/selections.json] [--plan YuanMouPPT/pages.json] [--public-trial] --out <YuanMouPPT/deck_blueprint.json> [--refs-out YuanMouPPT/refs]',
    flags: [
      '--candidates <json>  Path to batch_candidates.json (default: YuanMouPPT/batch_candidates.json)',
      '--selections <json>  Copied JSON from selection_board.html ({ lockedShell, selected, reselect } or flat map)',
      '--plan <json>        Optional pages.json path (auto-detected beside candidates/out) to emit compact deckSeed',
      '--public-trial       Force zero-login public trial library & preview CDN (or YUANMOU_PUBLIC_TRIAL=1)',
      '--allow-partial      Allow building blueprint even if selections.json still lists unchecked reselect pages',
      '--out <json>         Output blueprint path (default: YuanMouPPT/deck_blueprint.json)',
      '--refs-out <dir>     Reference PNG landing directory (default: YuanMouPPT/refs)',
    ],
    example: 'node scripts/provider_cli.mjs build-blueprint --candidates YuanMouPPT/batch_candidates.json --selections YuanMouPPT/selections.json --out YuanMouPPT/deck_blueprint.json',
  },
  feedback: {
    summary: '[M2 Art Director] Record objective slide defect blacklist or verified QA score in item_quality.sqlite.',
    usage: 'provider_cli.mjs feedback --slide <slideId> [--blacklist | --unblacklist] [--verified-score <0..100>] [--reason "<text>"]',
    flags: ['--slide <id>         Target slideId (required)', '--blacklist          Permanently exclude broken template', '--verified-score <n> Objective 0..100 QA render score'],
    example: 'node scripts/provider_cli.mjs feedback --slide CP_xxx --blacklist --reason "broken_crop"',
  },
  'sync-index': {
    summary: '[M2 Art Director] Stream-sync remote SQLite template index.',
    usage: 'provider_cli.mjs sync-index [--meta-url <url>] [--db <sqlite>] [--public-trial] [--full]',
    flags: ['--meta-url <url>     Remote index metadata URL', '--public-trial       Sync zero-login public trial index (or YUANMOU_PUBLIC_TRIAL=1)', '--full               Download full index'],
    example: 'node scripts/provider_cli.mjs sync-index --full',
  },
});

export function formatCliHelp(cliName, specs, cmd) {
  const key = cmd === 'search' ? 'search-slides' : cmd;
  const spec = key && key !== 'help' && key !== '--help' && key !== '-h' ? specs[key] : null;
  if (spec) {
    const lines = [
      `${cliName} ${key} — ${spec.summary}`,
      '',
      `Usage:`,
      `  ${spec.usage}`,
    ];
    if (spec.flags?.length) {
      lines.push('', 'Options:');
      for (const f of spec.flags) lines.push(`  ${f}`);
    }
    if (spec.example) {
      lines.push('', 'Example:', `  ${spec.example}`);
    }
    return lines.join('\n');
  }
  const cmds = Object.keys(specs);
  const lines = [
    `Usage: ${cliName} <${cmds.join('|')}> [options]`,
    '',
    'Run `<cli> <subcommand> --help` for exact flags and examples:',
  ];
  for (const c of cmds) {
    lines.push(`  ${c.padEnd(20)} ${specs[c].summary}`);
  }
  return lines.join('\n');
}

export function printDeckCliHelp(cmd) {
  const text = formatCliHelp('yuanmou-deck', DECK_CLI_HELP, cmd);
  console.log(text);
  return { ok: true, help: true, command: cmd || 'help', text };
}

export function printProviderCliHelp(cmd) {
  const text = formatCliHelp('yuanmou-provider', PROVIDER_CLI_HELP, cmd);
  console.log(text);
  return { ok: true, help: true, command: cmd || 'help', text };
}
