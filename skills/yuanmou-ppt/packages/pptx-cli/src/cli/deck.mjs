#!/usr/bin/env node
/**
 * @yuanmou/pptx-cli v1.0.0 — True Lazy-Loading Thin CLI Dispatcher (<150 lines).
 * Top-level imports ONLY `node:fs`, `node:path`, and lightweight pure helpers.
 * Each subcommand dynamically `await import(...)`s ONLY its own 4A stage module (M0..M5).
 */

import { existsSync } from 'node:fs';
import path from 'node:path';
import { isDirectCliRun, parseFidelityReport, evaluateBlindEvalTrigger, resolveAutoMasterLockPath } from '../shared/fidelity-helpers.mjs';
export { parseFidelityReport, evaluateBlindEvalTrigger, resolveAutoMasterLockPath };
const MULTI_FLAGS = new Set(['dir', 'in', 'docx', 'pptx', 'pdf']);
function parseArgs(argv) {
  const cmd = argv[0] || 'help';
  const flags = {};
  const multi = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { flags.help = true; continue; }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      const val = (!next || next.startsWith('--') || next === '-h') ? true : (i++, next);
      flags[key] = val;
      if (MULTI_FLAGS.has(key) && typeof val === 'string') (multi[key] ||= []).push(val);
    }
  }
  return { cmd, flags, multi };
}

export async function runCli(argv = process.argv.slice(2)) {
  const { cmd, flags, multi } = parseArgs(argv);
  if (cmd === 'help' || cmd === '--help' || cmd === '-h' || flags.help) {
    return (await import('../shared/cli-help.mjs')).printDeckCliHelp(cmd);
  }
  if (flags['allow-single-stage'] || flags['allow-unverified-master']) {
    throw new Error('FORBIDDEN: --allow-single-stage and --allow-unverified-master were permanently removed in v2.0.');
  }
  const emit = (res, failOnNotOk = false) => {
    console.log(JSON.stringify(res, null, 2));
    if (failOnNotOk && res && res.ok === false) process.exitCode = 1;
    return res;
  };
  const defaultDeckFile = (legacy) => (existsSync('YuanMouPPT/deck.json') ? 'YuanMouPPT/deck.json' : (existsSync('work/deck.json') ? 'work/deck.json' : `YuanMouPPT/${legacy}`));
  if (cmd === 'check-env') {
    const envRes = (await import('../render/pipeline.mjs')).checkEnvironment();
    const update = await (await import('../shared/updater.mjs')).checkSkillUpdate().catch(() => null);
    return emit({ ...envRes, ...(update ? { update } : {}) });
  }
  if (cmd === 'check-update' || cmd === 'version-check') {
    const { checkSkillUpdate } = await import('../shared/updater.mjs');
    const res = await checkSkillUpdate({ force: flags.cached !== true, skillDir: flags['skill-dir'] ? String(flags['skill-dir']) : undefined, baseUrlOverride: flags.mirror ? String(flags.mirror) : undefined });
    return emit(res || { ok: true, skipped: true, reason: 'offline_or_marketplace' });
  }
  if (cmd === 'update' || cmd === 'self-update') {
    const { selfUpdateSkill } = await import('../shared/updater.mjs');
    return emit(await selfUpdateSkill({ skillDir: flags['skill-dir'] ? String(flags['skill-dir']) : undefined, dryRun: Boolean(flags['dry-run']), force: Boolean(flags.force), cdnOnly: Boolean(flags['cdn-only']), baseUrlOverride: flags.mirror ? String(flags.mirror) : undefined }), true);
  }
  if (cmd === 'collect-assets' || cmd === 'screen-assets') {
    const m0 = await import('../m0-intake/index.mjs');
    if (cmd === 'screen-assets') return emit(m0.runScreenAssets({ manifestPath: String(flags.manifest || flags.in || 'YuanMouPPT/asset_manifest.json'), drop: flags.drop || '', keep: flags.keep || '', demo: flags.demo || '', reason: flags.reason ? String(flags.reason) : null, note: flags.note ? String(flags.note) : null, notesJsonPath: flags['notes-json'] ? String(flags['notes-json']) : null, notes: flags.notes ? String(flags.notes) : null, summaryOutPath: flags['summary-out'] ? String(flags['summary-out']) : null }));
    return emit(await m0.runCollectAssets({ dirs: [...(multi.dir || []), ...(multi.in || [])], docxFiles: multi.docx || [], pptxFiles: multi.pptx || [], pdfFiles: multi.pdf || [], outPath: flags.out ? String(flags.out) : (flags.merge ? String(flags.merge) : 'YuanMouPPT/asset_manifest.json'), mergePath: flags.merge ? String(flags.merge) : null, extractOutline: Boolean(flags['extract-outline']), outlineOutPath: flags['outline-out'] ? String(flags['outline-out']) : null, summaryOutPath: flags['summary-out'] ? String(flags['summary-out']) : null, contactSheet: Boolean(flags['contact-sheet']) }));
  }
  if (cmd === 'search-ref-decks' || cmd === 'ref-deck-outline' || cmd === 'fetch-ref-source') {
    const m1 = await import('../m1-strategy/index.mjs');
    const forcePublicTrial = Boolean(flags['public-trial']) || process.env.YUANMOU_PUBLIC_TRIAL === '1';
    if (cmd === 'search-ref-decks') return emit(await m1.runSearchRefDecks({ dbPath: String(flags.db || ''), query: String(flags.query || flags.keywords || ''), topic: flags.topic ? String(flags.topic) : null, scenario: flags.scenario ? String(flags.scenario) : null, minPages: flags['min-pages'] ? Number(flags['min-pages']) : 4, limit: flags.limit ? Number(flags.limit) : 8, forcePublicTrial }));
    if (cmd === 'ref-deck-outline') {
      const fullRes = await m1.runRefDeckOutline({ dbPath: String(flags.db || ''), deckHash: String(flags.deck || flags['deck-hash'] || ''), compact: !flags.full, forcePublicTrial });
      console.log(JSON.stringify(flags.full ? fullRes : { ok: fullRes.ok, mode: fullRes.mode, compact: true, structureOnlyNotice: fullRes.structureOnlyNotice, deckHash: fullRes.deckHash, fileName: fullRes.fileName, ...(fullRes.sourceFileId ? { sourceFileId: fullRes.sourceFileId } : {}), slideCount: fullRes.slideCount, chapters: fullRes.chapters, outlineLines: fullRes.outlineLines, pages: fullRes.pages }, null, 2));
      return fullRes;
    }
    return emit(await m1.runFetchRefSource({ dbPath: String(flags.db || ''), deckHash: String(flags.deck || flags['deck-hash'] || ''), outDir: flags.out ? String(flags.out) : 'YuanMouPPT/refs_source', localFilePath: flags.file ? String(flags.file) : null, maxPages: flags['max-pages'] ? Number(flags['max-pages']) : 35, full: Boolean(flags.full), forcePublicTrial }), true);
  }
  if (cmd === 'validate-plan') {
    const { runValidatePlan } = await import('../m1-strategy/index.mjs');
    return emit(runValidatePlan({ planPath: String(flags.plan || 'YuanMouPPT/pages.json'), minRefDecks: flags['min-ref-decks'] ? Number(flags['min-ref-decks']) : 3, allowFewRefs: Boolean(flags.offline || flags['allow-few-refs']), outlineOutPath: flags['outline-out'] ? String(flags['outline-out']) : null }), true);
  }
  if (cmd === 'audit-gaps') {
    const { runAuditGaps } = await import('../m1-strategy/index.mjs');
    return emit(runAuditGaps({ planPath: String(flags.plan || 'YuanMouPPT/pages.json'), assetsPath: flags.assets ? String(flags.assets) : 'YuanMouPPT/asset_manifest.json', outPath: flags.out ? String(flags.out) : 'YuanMouPPT/gaps_report.json', mdOutPath: flags['md-out'] ? String(flags['md-out']) : null, summaryOutPath: flags['summary-out'] ? String(flags['summary-out']) : null }));
  }
  if (cmd === 'plan-workers') {
    const { runPlanWorkers } = await import('../m3-capsule/workers.mjs');
    return emit(runPlanWorkers({ planPath: String(flags.plan || 'YuanMouPPT/pages.json'), blueprintPath: flags.blueprint ? String(flags.blueprint) : undefined, assetsPath: flags.assets ? String(flags.assets) : undefined, contractPath: flags.deck ? String(flags.deck) : (flags.contract ? String(flags.contract) : undefined), outPath: flags.out ? String(flags.out) : 'YuanMouPPT/worker_plan.json', maxConcurrency: flags.concurrency ? Number(flags.concurrency) : 4, legacyBrief: Boolean(flags['legacy-brief']) }));
  }
  if (cmd === 'lock-layout') {
    const { runLockLayout } = await import('../m3-capsule/build-and-pack.mjs');
    const contractPath = String(flags.deck || flags.contract || defaultDeckFile('deck_contract.json'));
    const layoutPath = String(flags.layout || '');
    if (!layoutPath) throw new Error('lock-layout requires --layout <layout.json>');
    return emit(await runLockLayout({ contractPath, layoutPath, outLockPath: flags.out ? String(flags.out) : null, pageId: flags.page ? String(flags.page) : null, refPng: flags.ref ? String(flags.ref) : null, refDir: flags['ref-dir'] ? String(flags['ref-dir']) : null, qaDir: flags['qa-dir'] ? String(flags['qa-dir']) : null, renderPreview: Boolean(flags.compare || flags.render), dbPath: flags.db ? String(flags.db) : null }), true);
  }
  if (cmd === 'plan-copy-batches') {
    const { runPlanCopyBatches } = await import('../m4-copy/index.mjs');
    return emit(runPlanCopyBatches({ planPath: String(flags.plan || 'YuanMouPPT/pages.json'), workerPlanPath: flags['worker-plan'] ? String(flags['worker-plan']) : null, outDir: flags.out ? String(flags.out) : null, batchSize: flags['batch-size'] ? Number(flags['batch-size']) : 3 }));
  }
  if (cmd === 'validate-copy') {
    const { runValidateCopy } = await import('../m4-copy/index.mjs');
    return emit(runValidateCopy({ planPath: String(flags.plan || 'YuanMouPPT/pages.json'), slidesDir: flags['slides-dir'] ? String(flags['slides-dir']) : null, outMdPath: flags['md-out'] ? String(flags['md-out']) : null, strictBudgets: Boolean(flags['strict-budgets']) }), true);
  }
  if (cmd === 'build-slide') {
    const { runBuildSlide, runBuildSlidesFromWorkerPlan } = await import('../m3-capsule/build-and-pack.mjs');
    const contractPath = String(flags.deck || flags.contract || defaultDeckFile('deck_contract.json'));
    if (flags['from-worker-plan']) return emit(await runBuildSlidesFromWorkerPlan({ contractPath, workerPlanPath: String(flags['from-worker-plan']), pages: flags.pages ? String(flags.pages) : null, concurrency: flags.concurrency ? Number(flags.concurrency) : 4, compare: Boolean(flags.compare), replica: Boolean(flags.replica), refDir: flags['ref-dir'] ? String(flags['ref-dir']) : null, qaDir: flags['qa-dir'] ? String(flags['qa-dir']) : null, harvest: Boolean(flags.harvest), dbPath: flags.db ? String(flags.db) : null, requireLock: flags['unlock-layout'] ? false : true, unlockLayout: Boolean(flags['unlock-layout']) }), true);
    const layoutPath = String(flags.layout || '');
    if (!layoutPath) throw new Error('build-slide requires --layout <layout.json> or --from-worker-plan <worker_plan.json>');
    const dataPath = flags.data ? String(flags.data) : undefined;
    const pageId = flags.page ? String(flags.page) : undefined;
    const outPath = flags.out ? String(flags.out) : (dataPath ? path.join(path.dirname(path.resolve(dataPath)), 'capsule.json') : (pageId && path.basename(path.dirname(path.resolve(layoutPath))) !== pageId ? path.join(path.dirname(path.resolve(contractPath)), 'slides', pageId, 'capsule.json') : path.join(path.dirname(path.resolve(layoutPath)), 'capsule.json')));
    return emit(await runBuildSlide({ contractPath, layoutPath, dataPath, outPath, pageId, compare: Boolean(flags.compare), replica: Boolean(flags.replica), refPng: flags.ref ? String(flags.ref) : null, refDir: flags['ref-dir'] ? String(flags['ref-dir']) : null, qaDir: flags['qa-dir'] ? String(flags['qa-dir']) : null, comparePdfOut: flags['compare-pdf'] ? String(flags['compare-pdf']) : null, harvest: Boolean(flags.harvest), dbPath: flags.db ? String(flags.db) : null, lockPath: flags.lock ? String(flags.lock) : null, requireLock: Boolean(flags['require-lock']), unlockLayout: Boolean(flags['unlock-layout']) }), true);
  }
  if (cmd === 'pack') {
    const m5 = await import('../m5-qa/index.mjs');
    if (flags.mounted) {
      const { runPackMountedPptx } = await import('../m3-capsule/mounted.mjs');
      return emit(await runPackMountedPptx({ workDir: String(flags.mounted), outPptx: String(flags.out || 'output/final.pptx'), strictFinal: Boolean(flags['strict-final']), allowDraft: Boolean(flags.draft), prepareAudit: Boolean(flags['prepare-audit']), pdfOut: flags.pdf ? String(flags.pdf) : null, cleanPdfOut: flags['clean-pdf'] || flags['deliverable-pdf'] ? String(flags['clean-pdf'] || flags['deliverable-pdf']) : null, qaDir: flags['qa-dir'] ? String(flags['qa-dir']) : null, fidelityPath: flags.fidelity ? String(flags.fidelity) : null, parseFidelityReportFn: m5.parseFidelityReport, evaluateBlindEvalTriggerFn: m5.evaluateBlindEvalTrigger, blindAuditHostUnsupported: Boolean(flags['blind-audit-host-unsupported']), sanitize: Boolean(flags.sanitize), dropHidden: Boolean(flags['drop-hidden']), stripNotes: Boolean(flags['strip-notes']) }), true);
    }
    const { runPackCapsules } = await import('../m3-capsule/build-and-pack.mjs');
    const manifestPath = String(flags.deck || flags.manifest || defaultDeckFile('deck_manifest.json'));
    return emit(await runPackCapsules({ manifestPath, outPptx: String(flags.out || 'output/final.pptx'), strictFinal: Boolean(flags['strict-final']), allowDraft: Boolean(flags.draft), prepareAudit: Boolean(flags['prepare-audit']), pdfOut: flags.pdf ? String(flags.pdf) : null, cleanPdfOut: flags['clean-pdf'] || flags['deliverable-pdf'] ? String(flags['clean-pdf'] || flags['deliverable-pdf']) : null, refDir: flags['ref-dir'] ? String(flags['ref-dir']) : null, qaDir: flags['qa-dir'] ? String(flags['qa-dir']) : null, fidelityPath: flags.fidelity ? String(flags.fidelity) : null, parseFidelityReportFn: m5.parseFidelityReport, evaluateBlindEvalTriggerFn: m5.evaluateBlindEvalTrigger, blindAuditHostUnsupported: Boolean(flags['blind-audit-host-unsupported']), sanitize: Boolean(flags.sanitize), dropHidden: Boolean(flags['drop-hidden']), stripNotes: Boolean(flags['strip-notes']), dbPath: flags.db ? String(flags.db) : null, pagesPath: flags.pages ? String(flags.pages) : null }), true);
  }
  if (cmd === 'qa-audit') {
    const { runQaAuditFull } = await import('../m5-qa/index.mjs');
    const sourceTerms = flags['source-terms'] ? String(flags['source-terms']).split(',').map((s) => s.trim()).filter(Boolean) : [];
    return emit(await runQaAuditFull({ fidelityPath: flags.fidelity ? String(flags.fidelity) : 'YuanMouPPT/FIDELITY.md', expectedRenderSha256: flags['render-sha'] ? String(flags['render-sha']) : null, pptxPath: flags.pptx ? String(flags.pptx) : null, sourceTerms }), true);
  }
  if (cmd === 'pdf-extract-layout') {
    const { extractVectorPdfToLayout } = await import('../pdf/vector-extractor.mjs');
    const inPdf = String(flags.in || flags.pdf || '');
    if (!inPdf) throw new Error('pdf-extract-layout requires --in <file.pdf> --out <outDir>');
    return emit(await extractVectorPdfToLayout({ pdfPath: inPdf, outDir: String(flags.out || 'YuanMouPPT/pdf-vector'), pages: flags.pages ? String(flags.pages) : undefined, compilePptx: Boolean(flags['compile-pptx']) }));
  }
  if (cmd === 'extract-pptx-layout') {
    const { runExtractPptxLayout } = await import('../m3-capsule/extract-pptx.mjs');
    return emit(await runExtractPptxLayout({ pptxPath: flags.pptx || flags.in ? String(flags.pptx || flags.in) : null, templateId: flags['template-id'] ? String(flags['template-id']) : null, workerPlanPath: flags['from-worker-plan'] ? String(flags['from-worker-plan']) : null, liftLayoutPath: flags['lift-layout'] ? String(flags['lift-layout']) : null, liftRepeats: Boolean(flags['lift-repeats']), groupIndex: flags['group-index'] ? Number(flags['group-index']) : 0, dbPath: flags.db ? String(flags.db) : null, page: flags.page ? Number(flags.page) : 1, outLayoutPath: flags.out ? String(flags.out) : null, deckPath: flags.deck ? String(flags.deck) : null, pageId: flags['page-id'] ? String(flags['page-id']) : null, pageType: flags['page-type'] ? String(flags['page-type']) : 'content', recolorAccent: Boolean(flags['recolor-accent']), concurrency: flags.concurrency ? Number(flags.concurrency) : 4, forcePublicTrial: Boolean(flags['public-trial']) || process.env.YUANMOU_PUBLIC_TRIAL === '1' }), true);
  }
  if (cmd === 'mount' || cmd === 'checkout' || cmd === 'apply' || cmd === 'insert' || cmd === 'remove' || cmd === 'move') {
    return emit(await (await import('../m3-capsule/mounted.mjs')).runMountedCli(cmd, flags), true);
  }
  const legacyRes = await (await import('../m3-capsule/legacy-v20.mjs')).runLegacyV20Command({ cmd, flags, parseFidelityReportFn: parseFidelityReport, evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger, resolveAutoMasterLockPathFn: resolveAutoMasterLockPath });
  if (legacyRes !== null) return legacyRes;
  return (await import('../shared/cli-help.mjs')).printDeckCliHelp('help');
}

if (isDirectCliRun(import.meta.url, process.argv[1])) {
  runCli().catch((err) => { console.error(`[yuanmou-deck] ERROR: ${err.message}`); process.exit(1); });
}
