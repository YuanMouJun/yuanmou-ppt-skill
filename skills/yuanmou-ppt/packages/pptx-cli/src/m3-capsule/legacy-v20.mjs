/**
 * M3 Legacy v2.0.0 Compatible Commands (`inspect`, `inspect-ref`, `make-placeholder`,
 * `surgery`, `compile`, `verify-master`, `verify`, `pdf-sample`, `pdf-images`, `pdf-import`, `harvest-ir`).
 * Strictly isolated: zero static imports from m0-intake, m1-strategy, m2-provider, or node:sqlite.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  validateDeckContract,
  validateSlideIR,
  resolveDeckToSceneGraph,
  computeDeckSlotBudgets,
  compileSceneGraphToPptx,
  compileDeckWithMasterTemplate,
  runAll11HardGates,
  inspectPptxTemplate,
  applySurgeryPlan,
  inspectImageBytes,
  sha256Hex,
} from '../../../pptx-core/index.mjs';
import { loadSystemFontRegistry } from '../font/system-fonts.mjs';
import { checkEnvironment, renderPptxToPngsTier1, renderTier2SvgFallback } from '../render/pipeline.mjs';
import { samplePdfWithPoppler, extractPdfImagesPoppler, importPdfToPptxViaLibreOffice } from '../pdf/poppler.mjs';
import {
  compareSlidePngs,
  buildComparePdf,
  buildCompareSheetPng,
  buildTier2FallbackComparePdf,
  inspectRefImage,
  makePlaceholderPng,
} from '../vision/compare.mjs';

function readdirSyncSafe(p) {
  try {
    readdirSync(p);
    return true;
  } catch {
    return false;
  }
}

function loadPagesPlanIfExists(explicitPagesPath, contractPath) {
  const candidates = [
    explicitPagesPath,
    contractPath ? path.resolve(path.dirname(path.resolve(contractPath)), 'pages.json') : null,
    path.resolve('YuanMouPPT/pages.json'),
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) {
      try { return JSON.parse(readFileSync(p, 'utf8')); } catch { /* ignore */ }
    }
  }
  return undefined;
}

function parseCropsFlag(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw.split(';').map((s) => s.trim()).filter(Boolean).map((entry) => {
    const [name, coords] = entry.split(':');
    const [x, y, w, h] = String(coords || '').split(',').map(Number);
    return { name: name || 'crop', x: x || 0, y: y || 0, w: w || 100, h: h || 100 };
  });
}

function parseAvoidBoxesFlag(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw.split(';').map((s) => s.trim()).filter(Boolean).map((entry) => {
    const [x, y, w, h] = entry.split(',').map(Number);
    return { x: x || 0, y: y || 0, w: w || 0, h: h || 0 };
  });
}

/** Load `deck_contract.json` + all `slide-XX.json` files (resolving `skeletonFrom` relative paths). */
export function loadDeckWorkDir(contractPath, slidesDir) {
  const contract = JSON.parse(readFileSync(contractPath, 'utf8'));
  const contractCheck = validateDeckContract(contract);
  if (!contractCheck.ok) {
    throw new Error(`Invalid deck_contract.json:\n  - ${contractCheck.errors.join('\n  - ')}`);
  }

  const files = readdirSync(slidesDir)
    .filter((f) => /^slide-\d+\.json$/i.test(f))
    .sort((a, b) => Number.parseInt(a.match(/\d+/)[0], 10) - Number.parseInt(b.match(/\d+/)[0], 10));

  if (files.length === 0) {
    throw new Error(`No slide-XX.json files found in ${slidesDir}`);
  }

  const slides = [];
  const mediaAssets = new Map();
  const baseDir = path.dirname(path.resolve(contractPath));

  const IMAGE_PATH_RE = /\.(png|jpe?g|gif|svg|webp)$/i;
  const resolveMediaPath = (src) => {
    if (path.isAbsolute(src)) return existsSync(src) ? src : null;
    const fromBase = path.resolve(baseDir, src);
    if (existsSync(fromBase)) return fromBase;
    const fromCwd = path.resolve(process.cwd(), src);
    if (existsSync(fromCwd)) return fromCwd;
    return null;
  };
  const tryLoadMedia = (src) => {
    if (typeof src !== 'string') return;
    const key = src.trim();
    if (!key || mediaAssets.has(key)) return;
    const abs = resolveMediaPath(key);
    if (abs) {
      const raw = readFileSync(abs);
      mediaAssets.set(key, inspectImageBytes(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength), path.extname(abs)));
    }
  };
  const scanAnyValue = (val) => {
    if (!val) return;
    if (typeof val === 'string') {
      if (IMAGE_PATH_RE.test(val.trim())) tryLoadMedia(val);
      return;
    }
    if (Array.isArray(val)) {
      val.forEach(scanAnyValue);
      return;
    }
    if (typeof val === 'object') {
      if (typeof val.imageSrc === 'string') tryLoadMedia(val.imageSrc);
      if (typeof val.src === 'string') tryLoadMedia(val.src);
      for (const v of Object.values(val)) scanAnyValue(v);
    }
  };

  const scanMedia = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'image' && node.src) tryLoadMedia(node.src);
    if (node.type === 'repeat') {
      if (node.itemTemplate) scanMedia(node.itemTemplate);
      if (Array.isArray(node.items)) scanAnyValue(node.items);
    }
    if (Array.isArray(node.children)) node.children.forEach(scanMedia);
  };

  for (const f of files) {
    const absSlidePath = path.join(slidesDir, f);
    const s = JSON.parse(readFileSync(absSlidePath, 'utf8'));
    const check = validateSlideIR(s);
    if (!check.ok) {
      throw new Error(`Invalid ${f}:\n  - ${check.errors.join('\n  - ')}`);
    }

    if (s.skeletonFrom) {
      const skelAbs = path.resolve(path.dirname(absSlidePath), s.skeletonFrom);
      if (!existsSync(skelAbs)) {
        throw new Error(`${f}: skeletonFrom target not found: ${skelAbs}`);
      }
      const skel = JSON.parse(readFileSync(skelAbs, 'utf8'));
      s._skeletonNodes = Array.isArray(skel.nodes) ? skel.nodes : [];
      s._skeletonBackground = skel.background;
      s._skeletonNodes.forEach(scanMedia);
    }

    if (Array.isArray(s.nodes)) s.nodes.forEach(scanMedia);
    if (Array.isArray(s.imagePatches)) {
      for (const ip of s.imagePatches) {
        if (ip && typeof ip.src === 'string' && ip.src) {
          tryLoadMedia(ip.src);
        }
      }
    }
    if (s.slotBindings && typeof s.slotBindings === 'object') {
      scanAnyValue(s.slotBindings);
    }
    slides.push(s);
  }

  return { contract, slides, mediaAssets };
}

export async function compileDeckBytes({ contract, slides, resolvedDeck, mediaAssets, fontRegistry, contractPath }) {
  const needsMaster = slides.some((s) => s.mode === 'clone' || s.mode === 'graft');
  const masterRel = contract?.masterTemplate?.path || null;
  if (masterRel) {
    const baseDir = contractPath ? path.dirname(path.resolve(contractPath)) : process.cwd();
    const masterAbs = path.isAbsolute(masterRel) ? masterRel : path.resolve(baseDir, masterRel);
    if (!existsSync(masterAbs)) {
      throw new Error(`contract.masterTemplate.path not found: ${masterAbs}`);
    }
    const raw = readFileSync(masterAbs);
    const masterPptxBytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const res = await compileDeckWithMasterTemplate({
      resolvedDeck,
      masterPptxBytes,
      mediaAssets,
      contract,
      fontRegistry,
    });
    return { pptxBytes: res.pptxBytes, qaResolvedDeck: res.resolvedDeck, masterAudit: res.audit };
  }
  if (needsMaster) {
    throw new Error('Slide uses mode "clone" or "graft" but contract.masterTemplate.path is not set.');
  }
  const pptxBytes = await compileSceneGraphToPptx(resolvedDeck, { mediaAssets });
  return { pptxBytes, qaResolvedDeck: resolvedDeck, masterAudit: null };
}

export async function runDeckDiagnostic({ contractPath, slidesDir, pagesPath, masterLockPath, resolveAutoMasterLockPathFn }) {
  const t0 = performance.now();
  const { contract, slides, mediaAssets } = loadDeckWorkDir(contractPath, slidesDir);
  const pagesPlan = loadPagesPlanIfExists(pagesPath, contractPath);
  const effectiveLockPath = typeof resolveAutoMasterLockPathFn === 'function'
    ? resolveAutoMasterLockPathFn({ explicitLockPath: masterLockPath, contractPath, slidesDir, slides })
    : masterLockPath;
  const masterLock = effectiveLockPath && existsSync(effectiveLockPath)
    ? JSON.parse(readFileSync(effectiveLockPath, 'utf8'))
    : null;

  const fontRegistry = loadSystemFontRegistry(contract);
  const resolvedDeck = resolveDeckToSceneGraph({ contract, slides, fontRegistry, mediaAssets });
  const qa = await runAll11HardGates({
    resolvedDeck,
    lockedPhase1Fingerprints: masterLock?.fingerprints,
    lockedMasterSnapshots: masterLock?.snapshots,
    pagesPlan,
  });
  return {
    mode: 'diagnostic-readonly',
    emittedPptx: false,
    signedReceipt: false,
    masterLockPath: effectiveLockPath || null,
    elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
    slideCount: slides.length,
    qa,
  };
}

export async function runLegacyV20Command({
  cmd,
  flags,
  parseFidelityReportFn,
  evaluateBlindEvalTriggerFn,
  resolveAutoMasterLockPathFn,
}) {
  if (cmd === 'inspect') {
    const pptxPath = String(flags.in || flags.pptx || '');
    if (!pptxPath) throw new Error('inspect requires --in <file.pptx>');
    const raw = readFileSync(pptxPath);
    const meta = await inspectPptxTemplate(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
    console.log(JSON.stringify(meta, null, 2));
    return meta;
  }

  if (cmd === 'inspect-ref') {
    const inPath = String(flags.in || flags.ref || '');
    const outDir = String(flags.out || 'YuanMouPPT/ref-inspect');
    if (!inPath) throw new Error('inspect-ref requires --in <image-file-or-dir> --out <dir>');
    const crops = parseCropsFlag(flags.crops ? String(flags.crops) : '');
    const eraseBoxes = parseAvoidBoxesFlag(flags.erase ? String(flags.erase) : '');
    const saveCrops = Boolean(flags['save-crops']);
    const cleanBackdrop = Boolean(flags['clean-backdrop']);
    const targetHex = flags['target-hex'] ? String(flags['target-hex']) : null;
    const noDefaultCrops = Boolean(flags['no-default-crops']);
    const targets = existsSync(inPath) && readdirSyncSafe(inPath)
      ? readdirSync(inPath).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort().map((f) => path.join(inPath, f))
      : [inPath];
    const reports = targets.map((p) => inspectRefImage(p, outDir, { crops, saveCrops, cleanBackdrop, eraseBoxes, targetHex, noDefaultCrops }));
    const out = { ok: true, count: reports.length, reports };
    console.log(JSON.stringify(out, null, 2));
    return out;
  }

  if (cmd === 'make-placeholder') {
    const outPath = String(flags.out || 'YuanMouPPT/placeholder.png');
    const res = makePlaceholderPng({
      width: flags.w ? Number(flags.w) : 480,
      height: flags.h ? Number(flags.h) : 320,
      outPath,
      bgHex: flags.bg ? String(flags.bg) : '#E2E8F0',
      accentHex: flags.accent ? String(flags.accent) : '#64748B',
      avoidBoxes: parseAvoidBoxesFlag(flags.avoid ? String(flags.avoid) : ''),
    });
    console.log(JSON.stringify({ ok: true, ...res }, null, 2));
    return res;
  }

  if (cmd === 'surgery') {
    const inPptx = String(flags.in || '');
    const planPath = String(flags.plan || 'YuanMouPPT/surgery_plan.json');
    const outPptx = String(flags.out || 'output/surgery_out.pptx');
    const assetsDir = flags.assets ? path.resolve(String(flags.assets)) : path.dirname(path.resolve(planPath));
    if (!inPptx) throw new Error('surgery requires --in <source.pptx> --plan <surgery_plan.json> --out <out.pptx>');

    const rawPptx = readFileSync(inPptx);
    const plan = JSON.parse(readFileSync(planPath, 'utf8'));
    const imageBytesMap = new Map();
    for (const ip of plan.imagePatches || []) {
      const key = ip.imageKey || ip.src;
      if (!key || imageBytesMap.has(key)) continue;
      const abs = path.isAbsolute(key) ? key : path.resolve(assetsDir, key);
      if (existsSync(abs)) {
        const b = readFileSync(abs);
        imageBytesMap.set(key, new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
      }
    }

    const res = await applySurgeryPlan(new Uint8Array(rawPptx.buffer, rawPptx.byteOffset, rawPptx.byteLength), plan, imageBytesMap);
    const qa = await runAll11HardGates({ resolvedDeck: res.resolvedDeck, pptxBytes: res.pptxBytes });
    mkdirSync(path.dirname(path.resolve(outPptx)), { recursive: true });
    writeFileSync(outPptx, res.pptxBytes);
    const summary = {
      ok: qa.ok,
      outPath: path.resolve(outPptx),
      sha256: sha256Hex(res.pptxBytes),
      slideCount: res.resolvedDeck.slides.length,
      audit: res.audit,
      qa,
    };
    console.log(JSON.stringify(summary, null, 2));
    if (!qa.ok) process.exitCode = 1;
    return summary;
  }

  if (cmd === 'compile' || flags.diagnostic) {
    const contractPath = String(flags.contract || 'YuanMouPPT/deck_contract.json');
    const slidesDir = String(flags.slides || 'YuanMouPPT/phase2/slides');
    const pagesPath = flags.pages ? String(flags.pages) : 'YuanMouPPT/pages.json';
    const masterLockPath = flags['master-lock'] ? String(flags['master-lock']) : undefined;

    if (flags.diagnostic) {
      const diag = await runDeckDiagnostic({
        contractPath, slidesDir, pagesPath, masterLockPath, resolveAutoMasterLockPathFn,
      });
      console.log(JSON.stringify(diag, null, 2));
      if (!diag.qa.ok) process.exitCode = 1;
      return diag;
    }

    const outPath = String(flags.out || 'output/deck.pptx');
    const { contract, slides, mediaAssets } = loadDeckWorkDir(contractPath, slidesDir);
    const fontRegistry = loadSystemFontRegistry(contract);
    const resolvedDeck = resolveDeckToSceneGraph({ contract, slides, fontRegistry, mediaAssets });
    const { pptxBytes, masterAudit } = await compileDeckBytes({
      contract, slides, resolvedDeck, mediaAssets, fontRegistry, contractPath,
    });
    mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    writeFileSync(outPath, pptxBytes);

    let budgetsPath = null;
    if (flags['emit-budgets']) {
      budgetsPath = path.resolve(String(flags['emit-budgets']));
      const pagesPlanForBudgets = loadPagesPlanIfExists(flags.pages ? String(flags.pages) : undefined, contractPath);
      mkdirSync(path.dirname(budgetsPath), { recursive: true });
      writeFileSync(budgetsPath, JSON.stringify(computeDeckSlotBudgets(resolvedDeck, fontRegistry, pagesPlanForBudgets), null, 2), 'utf8');
    }

    const result = { outPath, bytes: pptxBytes.byteLength, sha256: sha256Hex(pptxBytes), slides: slides.length, budgetsPath, masterAudit };
    console.log(JSON.stringify(result, null, 2));
    return result;
  }

  if (cmd === 'verify-master') {
    if (!flags['ref-dir']) {
      throw new Error('verify-master strictly requires --ref-dir <dir> (zero bypass allowed).');
    }
    const contractPath = String(flags.contract || 'YuanMouPPT/deck_contract.json');
    const slidesDir = String(flags.slides || 'YuanMouPPT/phase1/slides');
    const outLock = String(flags.out || 'YuanMouPPT/phase1/master_lock.json');
    const budgetsOut = String(flags['budgets-out'] || path.join(path.dirname(path.resolve(outLock)), 'slot_budgets.json'));
    const pagesPlan = loadPagesPlanIfExists(flags.pages ? String(flags.pages) : undefined, contractPath);

    const { contract, slides, mediaAssets } = loadDeckWorkDir(contractPath, slidesDir);
    const fontRegistry = loadSystemFontRegistry(contract);
    const resolvedDeck = resolveDeckToSceneGraph({ contract, slides, fontRegistry, mediaAssets });
    const { pptxBytes, qaResolvedDeck } = await compileDeckBytes({
      contract, slides, resolvedDeck, mediaAssets, fontRegistry, contractPath,
    });
    const qa = await runAll11HardGates({ resolvedDeck: qaResolvedDeck, pptxBytes });
    if (!qa.ok) {
      console.log(JSON.stringify({ ok: false, qa }, null, 2));
      process.exitCode = 1;
      return { ok: false, qa };
    }
    const fingerprints = {};
    const snapshots = {};
    for (const s of resolvedDeck.slides) {
      fingerprints[s.slideIndex] = s.geometryFingerprint;
      snapshots[s.slideIndex] = s.geometryLockSnapshot;
    }
    const lockPayload = {
      schemaVersion: '2.0',
      refDir: path.resolve(String(flags['ref-dir'])),
      masterPptxSha256: sha256Hex(pptxBytes),
      fingerprints,
      snapshots,
      slotBudgetsPath: path.resolve(budgetsOut),
      lockedAt: new Date().toISOString(),
    };
    mkdirSync(path.dirname(path.resolve(outLock)), { recursive: true });
    writeFileSync(outLock, JSON.stringify(lockPayload, null, 2), 'utf8');

    const budgets = computeDeckSlotBudgets(resolvedDeck, fontRegistry, pagesPlan);
    mkdirSync(path.dirname(path.resolve(budgetsOut)), { recursive: true });
    writeFileSync(budgetsOut, JSON.stringify(budgets, null, 2), 'utf8');

    console.log(JSON.stringify({ ok: true, lockPath: outLock, slotBudgetsPath: budgetsOut, ...lockPayload }, null, 2));
    return { ok: true, lockPayload, budgets };
  }

  if (cmd === 'verify') {
    const contractPath = String(flags.contract || 'YuanMouPPT/deck_contract.json');
    const slidesDir = String(flags.slides || 'YuanMouPPT/phase2/slides');
    const outPptx = String(flags.out || 'output/final.pptx');
    const outPdf = String(flags.pdf || 'output/compare.pdf');
    const refDir = flags['ref-dir'] ? path.resolve(String(flags['ref-dir'])) : null;
    const explicitLockPath = flags['master-lock'] ? String(flags['master-lock']) : undefined;
    const pagesPath = flags.pages ? String(flags.pages) : undefined;

    const { contract, slides, mediaAssets } = loadDeckWorkDir(contractPath, slidesDir);
    const pagesPlan = loadPagesPlanIfExists(pagesPath, contractPath);
    const masterLockPath = resolveAutoMasterLockPathFn({ explicitLockPath, contractPath, slidesDir, slides });
    const masterLock = masterLockPath && existsSync(masterLockPath)
      ? JSON.parse(readFileSync(masterLockPath, 'utf8'))
      : null;

    const fontRegistry = loadSystemFontRegistry(contract);
    const resolvedDeck = resolveDeckToSceneGraph({ contract, slides, fontRegistry, mediaAssets });
    const { pptxBytes, qaResolvedDeck } = await compileDeckBytes({
      contract, slides, resolvedDeck, mediaAssets, fontRegistry, contractPath,
    });
    const qa = await runAll11HardGates({
      resolvedDeck: qaResolvedDeck,
      pptxBytes,
      lockedPhase1Fingerprints: masterLock?.fingerprints,
      lockedMasterSnapshots: masterLock?.snapshots,
      pagesPlan,
    });

    if (!qa.ok) {
      console.log(JSON.stringify({ ok: false, stage: 'hard-gates', qa }, null, 2));
      process.exitCode = 1;
      return { ok: false, qa };
    }

    const absOutPptx = path.resolve(outPptx);
    const historyDir = path.join(path.dirname(absOutPptx), 'history');
    const hasPriorFailedReceipt = existsSync(historyDir)
      && readdirSync(historyDir).some((f) => /\.failed\.receipt\.json$/i.test(f));

    mkdirSync(path.dirname(absOutPptx), { recursive: true });
    const tmpPptxForRender = `${absOutPptx}.staging.pptx`;
    writeFileSync(tmpPptxForRender, pptxBytes);
    const pptxSha256 = sha256Hex(pptxBytes);

    const env = checkEnvironment();
    const renderDir = path.join(path.dirname(absOutPptx), '.render-verify');
    const qaSheetDir = path.resolve(String(flags['qa-dir'] || 'YuanMouPPT/qa'));
    let renderResult;
    let compareReport = null;
    let compareSheets = [];
    let effectiveTier = env.renderTier;
    let effectiveBadge = env.tierBadge;
    let tier1FallbackReason = null;

    if (env.renderTier === 'tier1-libreoffice') {
      try {
        renderResult = renderPptxToPngsTier1(tmpPptxForRender, renderDir, { expectedSlideCount: slides.length });
        const refPngs = refDir && existsSync(refDir)
          ? readdirSync(refDir).filter((f) => /\.png$/i.test(f)).sort().map((f) => path.join(refDir, f))
          : [];
        const pdfPages = renderResult.pngPaths.map((p, idx) => ({
          renderedPng: p,
          refPng: refPngs[idx] || undefined,
        }));
        buildComparePdf(pdfPages, outPdf);
        compareSheets = renderResult.pngPaths.map((p, idx) => {
          const sheetOut = path.join(qaSheetDir, `compare_sheet_${String(idx + 1).padStart(2, '0')}.png`);
          const s = buildCompareSheetPng({ refPngPath: refPngs[idx] || null, renderedPngPath: p, outPath: sheetOut });
          return { slideIndex: idx + 1, path: s.outPath, sha256: sha256Hex(s.bytes) };
        });
        if (refPngs.length > 0) {
          compareReport = renderResult.pngPaths.map((p, idx) =>
            refPngs[idx] ? compareSlidePngs(refPngs[idx], p, path.join(renderDir, 'diff')) : null,
          );
        }
      } catch (err) {
        effectiveTier = 'tier2-svg-approx';
        effectiveBadge = '[Tier-2 APPROXIMATE-PREVIEW]';
        tier1FallbackReason = err.message;
        renderResult = renderTier2SvgFallback(resolvedDeck, renderDir, { mediaAssets });
        buildTier2FallbackComparePdf(resolvedDeck, outPdf, { tier1Reason: tier1FallbackReason });
      }
    } else {
      renderResult = renderTier2SvgFallback(resolvedDeck, renderDir, { mediaAssets });
      buildTier2FallbackComparePdf(resolvedDeck, outPdf, { tier1Reason: 'Tier-1 LibreOffice/Poppler not installed' });
    }

    const renderFingerprintInput = compareSheets.length > 0
      ? compareSheets.map((s) => `${s.slideIndex}:${s.sha256}`).join('|')
      : `${pptxSha256}|${(renderResult.svgPaths || []).map((p) => sha256Hex(readFileSync(p))).join('|')}`;
    const renderSha256 = sha256Hex(renderFingerprintInput);

    const blindEval = evaluateBlindEvalTriggerFn({
      slideCount: slides.length,
      isReplica: Boolean(refDir),
      isPathALocalEdit: Boolean(flags['path-a']),
    });
    let fidelityAudit = { required: blindEval.trigger, status: 'exempt', renderSha256 };

    if (blindEval.trigger) {
      if (flags['blind-audit-host-unsupported']) {
        fidelityAudit = {
          required: true,
          status: 'host-unsupported-waiver',
          waiverFlag: '--blind-audit-host-unsupported',
          renderSha256,
        };
      } else {
        const fidelityPath = flags.fidelity ? String(flags.fidelity) : null;
        if (!fidelityPath || !existsSync(fidelityPath)) {
          mkdirSync(historyDir, { recursive: true });
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          writeFileSync(
            path.join(historyDir, `verify.${stamp}.failed.receipt.json`),
            JSON.stringify({ stage: 'fidelity-gate', renderSha256, compareSheets, reason: 'missing-fidelity-md' }, null, 2),
            'utf8',
          );
          const errOut = {
            ok: false,
            stage: 'fidelity-gate',
            renderSha256,
            compareSheets,
            error: `Blind audit required (${blindEval.reason}). Supply --fidelity <work/FIDELITY.md> containing "Render-SHA256: ${renderSha256}" or explicit --blind-audit-host-unsupported.`,
          };
          console.log(JSON.stringify(errOut, null, 2));
          process.exitCode = 1;
          return errOut;
        }
        const parsed = parseFidelityReportFn(readFileSync(fidelityPath, 'utf8'), {
          expectedRenderSha256: renderSha256,
          requirePriorHistoryForRound2: true,
          hasPriorFailedReceipt,
        });
        fidelityAudit = {
          required: true,
          status: parsed.passed ? 'passed' : 'failed',
          fidelityPath: path.resolve(fidelityPath),
          expectedRenderSha256: renderSha256,
          ...parsed,
        };
        if (!parsed.passed) {
          mkdirSync(historyDir, { recursive: true });
          const stamp = new Date().toISOString().replace(/[:.]/g, '-');
          writeFileSync(
            path.join(historyDir, `verify.${stamp}.failed.receipt.json`),
            JSON.stringify({ stage: 'fidelity-gate', renderSha256, compareSheets, fidelityAudit }, null, 2),
            'utf8',
          );
          console.log(JSON.stringify({ ok: false, stage: 'fidelity-gate', renderSha256, compareSheets, fidelityAudit }, null, 2));
          process.exitCode = 1;
          return { ok: false, renderSha256, compareSheets, fidelityAudit };
        }
      }
    }

    let archivedPrior = null;
    if (existsSync(absOutPptx)) {
      mkdirSync(historyDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const base = path.basename(absOutPptx, '.pptx');
      archivedPrior = path.join(historyDir, `${base}.${stamp}.pptx`);
      copyFileSync(absOutPptx, archivedPrior);
    }

    writeFileSync(absOutPptx, pptxBytes);
    try { copyFileSync(absOutPptx, tmpPptxForRender); } catch { /* ignore */ }

    const receipt = {
      schemaVersion: '2.0',
      verifiedAt: new Date().toISOString(),
      pptxPath: absOutPptx,
      pptxSha256,
      renderSha256,
      archivedPrior,
      renderTier: effectiveTier,
      tierBadge: effectiveBadge,
      tier1FallbackReason,
      previewFiles: renderResult.pngPaths || renderResult.svgPaths || [],
      compareSheets,
      htmlPreviewPath: renderResult.htmlPreviewPath || null,
      comparePdfPath: path.resolve(outPdf),
      qa: { ok: qa.ok, passedCount: qa.passedCount, totalGates: qa.totalGates },
      compareReport,
      blindEval,
      fidelityAudit,
    };
    writeFileSync(`${absOutPptx}.receipt.json`, JSON.stringify(receipt, null, 2), 'utf8');
    writeFileSync(`${absOutPptx}.validation.json`, JSON.stringify(receipt, null, 2), 'utf8');
    console.log(JSON.stringify(receipt, null, 2));
    return receipt;
  }

  if (cmd === 'pdf-sample') {
    const res = samplePdfWithPoppler(String(flags.in || ''), String(flags.out || 'YuanMouPPT/pdf-sample'));
    console.log(JSON.stringify(res, null, 2));
    return res;
  }

  if (cmd === 'pdf-images') {
    const res = extractPdfImagesPoppler(String(flags.in || ''), String(flags.out || 'YuanMouPPT/pdf-assets'));
    console.log(JSON.stringify(res, null, 2));
    return res;
  }

  if (cmd === 'pdf-import') {
    const res = importPdfToPptxViaLibreOffice(String(flags.in || ''), String(flags.out || 'YuanMouPPT/pdf-import'));
    console.log(JSON.stringify(res, null, 2));
    return res;
  }

  if (cmd === 'harvest-ir') {
    const dbPath = String(flags.db || '');
    const slideId = String(flags['slide-id'] || '');
    const irPath = String(flags.ir || '');
    if (!dbPath || !slideId || !irPath) {
      throw new Error('harvest-ir requires --db <sqlite> --slide-id <CP_...> --ir <slide.json>');
    }
    const slideIr = JSON.parse(readFileSync(irPath, 'utf8'));
    const { harvestPrecompiledIr } = await import('../m2-provider/sqlite-v2.mjs');
    const res = harvestPrecompiledIr({ dbPath, slideId, slideIr });
    console.log(JSON.stringify(res, null, 2));
    return res;
  }

  return null;
}
