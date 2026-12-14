# Security & Data Flow (`SECURITY.md`)

`yuanmou-ppt-skill` (`@yuanmou/pptx-kit`) is designed around a **local-first, zero-telemetry architecture**. Every outbound network endpoint, local file path, and credential boundary is explicitly enumerated below so you—or your AI coding agent—can audit the codebase line by line.

---

## 1. Core Local Execution (Zero Network, Zero API Keys, Zero Python)

All core PPTX generation, editing, and verification pipelines run **100% locally** on your machine using built-in Node.js (`>= 22.5`) modules (`node:fs`, `node:zlib`, `node:crypto`, `node:sqlite`) — **0 npm dependencies, 0 Python**, browser-isomorphic `@yuanmou/pptx-core`, and optional local visual renderers (`soffice` / `pdftoppm` / `pdftocairo`):

- Native OOXML presentation creation & 6 commercial vector macros (`flywheel`, `concentric`, `quadrant`, `pyramid`, `funnel`, `device_frame`), SVG `<a:custGeom>`, `<a:alpha>` translucent gradients, `<a:tbl>` merged tables, and embedded `.xlsx` charts
- Existing `.pptx` zero-file frozen mount surgical editing (`mount`, `checkout`, `apply`, `insert`, `move`, `remove`) & Client VI Master Grafting
- Cryptographic 2-stage layout lock (`Stage 3A` geometry lock + `Stage 3B` clean-context copy fill)
- Deterministic static + spatial QA gates (`G01`–`G13`, `H01`–`H04`) & cross-slide consistency audit
- Local visual rendering, 4-slides/sheet QA contact sheets & side-by-side comparison PDF

**Your documents, briefs, `.pptx` files, images, and spreadsheets are NEVER uploaded to any remote server by `@yuanmou/pptx-kit`.**

---

## 2. Exhaustive Outbound Network Endpoints

Network access is strictly **read-only** and limited to the optional features listed below:

| Domain | Triggered When | Direction & Data Sent | Can Be Disabled? |
| :--- | :--- | :--- | :--- |
| `ppt-trial.resourcehub.dpdns.org` | Running `provider_cli.mjs sync-index / search-shells / batch-search / search-slides` or `deck_cli.mjs search-ref-decks` in default zero-login public trial library mode | **Read-only GET/HEAD** for the anonymized public trial index (`ppt-index-trial.db.gz`, zero source `.pptx`/`.pdf` files, zero filenames, salted anonymous cluster IDs only) and slide preview PNGs (`previews/CP_*.png`). Sends only standard HTTP headers + `X-Yuanmou-Client` identifier. Zero user prompt or file content is transmitted. | Yes — set `YUANMOU_OFFLINE=1` or point `YUANMOU_LOCAL_DIR` to a local folder; standalone mode works with zero network calls when you bring your own reference image or `.pptx`. |
| `cdn.jsdelivr.net` / `raw.githubusercontent.com` / `api.github.com` | Explicit user-triggered updates or Gemini lightweight runtime bootstrap | **Read-only GET** for `skill-manifest.json` (version metadata + SHA-256 hashes) and verified release bundles. | Yes — never called during offline deck compilation or editing. |

### Zero Telemetry Guarantee
- No analytics SDKs, no crash reporters, no hidden beacons, no usage tracking.
- No remote code execution (`eval` of downloaded scripts is never performed); release manifests are verified against SHA-256 digests in `skill-manifest.json`.

---

## 3. Local Storage & Deletion Boundaries

All local caches and optional configs are isolated in standard user directories:

| Path | Contents | Safe to Delete? |
| :--- | :--- | :--- |
| `~/.cache/yuanmou-ppt/trial/` | Cached public SQLite layout index (`ppt-index-trial.db` + `.meta.json`) | Yes — `rm -rf ~/.cache/yuanmou-ppt` cleanly resets the trial index cache. |
| `~/.yuanmou-ppt/preview-cache/` | Ephemeral reference preview PNGs (auto-pruned after 2 hours TTL) | Yes — auto-cleaned on every run. |
| `~/.cache/yuanmou-pptx/fontconfig/` | macOS local fontconfig cache for faster headless LibreOffice rendering | Yes. |

---

## 4. Private Local Extensions

If you mount an internal enterprise or personal layout database via the optional gitignored hook (`packages/pptx-cli/src/m2-provider/custom-providers.local.mjs` or `YUANMOU_CUSTOM_PROVIDER`), that file is excluded by `.gitignore`, `skill-manifest.json`, `scripts/dev_gate.mjs` (`G09`), and all release packaging scripts so private credentials or internal paths never leak into public commits.

---

## 5. Reporting a Security Issue

If you spot any unexpected outbound call, path traversal risk, or OOXML packaging bug, please open a GitHub Issue or Security Advisory on `YuanMouJun/yuanmou-ppt-skill`.
