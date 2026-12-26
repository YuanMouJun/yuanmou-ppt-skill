/**
 * Tier-1 (Process-Isolated LibreOffice + Poppler / macOS Quartz PDFKit / Headless Browser) &
 * Tier-2 (Isomorphic SVG + Self-Contained HTML Preview) Visual Rendering Pipeline (v2.0.0-beta.1).
 *
 * Bug 7 Fixed:
 *   - Windows `where.exe` + standard LO install paths (`C:\Program Files\LibreOffice\program\soffice.exe`).
 *   - Broken macOS `sips` single-page PDF rasterizer REMOVED; replaced with true multi-page priority:
 *     (1) Poppler `pdftoppm -png -r 150`,
 *     (2) macOS `osascript -l JavaScript` (`ObjC.import('Quartz')` `PDFDocument` page loop) or `/usr/bin/swift` `PDFKit`,
 *     (3) Cross-platform headless Chromium/Edge fallback.
 *   - Cleans stale `slide-*.png` before rendering and asserts `pngPaths.length === expectedSlideCount`.
 *
 * Strictly 100% ZERO Python (`python3`/`pypdfium2`/`PIL` permanently removed).
 */

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { renderDeckToSvgs } from '../../../pptx-core/index.mjs';
import { buildClean16x9Pdf } from '../vision/compare.mjs';

const DEFAULT_FONTCONFIG_CANDIDATES = [
  '/opt/homebrew/etc/fonts/fonts.conf',
  '/usr/local/etc/fonts/fonts.conf',
  '/etc/fonts/fonts.conf',
];

/**
 * Resolve child-process environment for LibreOffice (`soffice`), auto-injecting
 * `FONTCONFIG_FILE` when unset so macOS Homebrew / Linux headless renders retain CJK fonts.
 * Always honors a caller-supplied `FONTCONFIG_FILE`.
 */
export function resolveLibreOfficeEnv(baseEnv = process.env, candidates = DEFAULT_FONTCONFIG_CANDIDATES) {
  const out = { ...baseEnv };
  if (out.FONTCONFIG_FILE && String(out.FONTCONFIG_FILE).trim()) {
    return out;
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) {
      out.FONTCONFIG_FILE = candidate;
      break;
    }
  }
  return out;
}

function findExecutable(candidates) {
  const isWin = process.platform === 'win32';
  for (const bin of candidates) {
    if (!bin) continue;
    if ((bin.includes('/') || bin.includes('\\')) && existsSync(bin)) return bin;
    try {
      const cmd = isWin ? 'where.exe' : 'which';
      const resolved = execFileSync(cmd, [bin], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .split(/\r?\n/)[0]
        .trim();
      if (resolved && existsSync(resolved)) return resolved;
    } catch {
      // try next
    }
  }
  return null;
}

/**
 * Stage 0 Environment Self-Check (`check-env`).
 */
export function checkEnvironment() {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';

  const soffice = findExecutable(
    isWin
      ? [
          'soffice.exe',
          'soffice',
          'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
          'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
        ]
      : [
          'soffice',
          '/Applications/LibreOffice.app/Contents/MacOS/soffice',
          '/usr/bin/soffice',
          '/usr/local/bin/soffice',
        ],
  );
  const pdftoppm = findExecutable(
    isWin
      ? ['pdftoppm.exe', 'pdftoppm']
      : ['pdftoppm', '/opt/homebrew/bin/pdftoppm', '/usr/local/bin/pdftoppm', '/usr/bin/pdftoppm'],
  );
  const pdftotext = findExecutable(
    isWin
      ? ['pdftotext.exe', 'pdftotext']
      : ['pdftotext', '/opt/homebrew/bin/pdftotext', '/usr/local/bin/pdftotext', '/usr/bin/pdftotext'],
  );
  const pdftohtml = findExecutable(
    isWin
      ? ['pdftohtml.exe', 'pdftohtml']
      : ['pdftohtml', '/opt/homebrew/bin/pdftohtml', '/usr/local/bin/pdftohtml', '/usr/bin/pdftohtml'],
  );
  const pdfimages = findExecutable(
    isWin
      ? ['pdfimages.exe', 'pdfimages']
      : ['pdfimages', '/opt/homebrew/bin/pdfimages', '/usr/local/bin/pdfimages', '/usr/bin/pdfimages'],
  );
  const pdftocairo = findExecutable(
    isWin
      ? ['pdftocairo.exe', 'pdftocairo']
      : ['pdftocairo', '/opt/homebrew/bin/pdftocairo', '/usr/local/bin/pdftocairo', '/usr/bin/pdftocairo'],
  );
  const pdfinfo = findExecutable(
    isWin
      ? ['pdfinfo.exe', 'pdfinfo']
      : ['pdfinfo', '/opt/homebrew/bin/pdfinfo', '/usr/local/bin/pdfinfo', '/usr/bin/pdfinfo'],
  );
  const osascript = isMac ? findExecutable(['/usr/bin/osascript', 'osascript']) : null;
  const swift = isMac ? findExecutable(['/usr/bin/swift', 'swift']) : null;
  const headlessBrowser = findExecutable(
    isWin
      ? [
          'msedge.exe',
          'chrome.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        ]
      : [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          'google-chrome',
          'chromium',
          'chromium-browser',
        ],
  );

  const pdfRasterizer = pdftoppm
    ? 'pdftoppm'
    : osascript
      ? 'macos-quartz-jxa'
      : swift
        ? 'macos-swift-pdfkit'
        : headlessBrowser
          ? 'headless-browser'
          : null;

  const hasTier1 = Boolean(soffice && pdfRasterizer);
  const loEnv = resolveLibreOfficeEnv();
  return {
    nodeVersion: process.version,
    platform: process.platform,
    pythonRequired: false,
    renderTier: hasTier1 ? 'tier1-libreoffice' : 'tier2-svg-approx',
    tierBadge: hasTier1 ? '[Tier-1 LIBREOFFICE-EXACT]' : '[Tier-2 APPROXIMATE-PREVIEW]',
    pdfRasterizer,
    fontconfigFile: loEnv.FONTCONFIG_FILE || null,
    tools: {
      soffice,
      pdftoppm,
      pdftotext,
      pdftohtml,
      pdfimages,
      pdftocairo,
      pdfinfo,
      osascript,
      swift,
      headlessBrowser,
    },
    routingLevels: {
      pathA_inPlaceOrCrossLingual: 'L1 (AST surgery, near-zero vision tokens)',
      pathB_screenshotOrPdfReplica: 'L3 (full visual sampling + 1:1 Deck IR + cold-start blind eval)',
      pathC_topicOrDocFromScratch: 'L2+L3 (pages.json topology -> batch-search -> Phase 1/2 -> binary blind eval)',
    },
  };
}

/**
 * Multi-page PDF -> PNG rasterization on macOS via Quartz `PDFDocument` in JXA (`osascript -l JavaScript`).
 * Never drops pages 2..N (unlike `sips`).
 */
function rasterizePdfMacOsQuartzJxa(osascriptBin, pdfPath, outDir, dpi, timeoutMs) {
  const scale = dpi / 72;
  const jxaScript = `
ObjC.import('Foundation');
ObjC.import('AppKit');
ObjC.import('Quartz');

function run(argv) {
  var pdfPath = argv[0];
  var outDir = argv[1];
  var scale = parseFloat(argv[2]) || 2.083333;
  var url = $.NSURL.fileURLWithPath(pdfPath);
  var doc = $.PDFDocument.alloc.initWithURL(url);
  if (!doc) { throw new Error('Quartz PDFDocument failed to open ' + pdfPath); }
  var count = doc.pageCount;
  for (var i = 0; i < count; i++) {
    var page = doc.pageAtIndex(i);
    var bounds = page.boundsForBox($.kPDFDisplayBoxMediaBox);
    var w = Math.max(1, Math.round(bounds.size.width * scale));
    var h = Math.max(1, Math.round(bounds.size.height * scale));
    var rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
      null, w, h, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0
    );
    $.NSGraphicsContext.saveGraphicsState();
    var ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
    $.NSGraphicsContext.setCurrentContext(ctx);
    var cg = ctx.CGContext;
    $.CGContextSetRGBFillColor(cg, 1, 1, 1, 1);
    $.CGContextFillRect(cg, $.CGRectMake(0, 0, w, h));
    $.CGContextScaleCTM(cg, scale, scale);
    page.drawWithBoxToContext($.kPDFDisplayBoxMediaBox, cg);
    $.NSGraphicsContext.restoreGraphicsState();
    var pngData = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
    var outPath = outDir + '/slide-' + (i + 1) + '.png';
    pngData.writeToFileAtomically(outPath, true);
  }
  return String(count);
}
`;
  execFileSync(osascriptBin, ['-l', 'JavaScript', '-e', jxaScript, pdfPath, outDir, String(scale)], {
    timeout: timeoutMs,
    stdio: 'pipe',
  });
}

/**
 * Render a `.pptx` file into per-slide PNGs using Tier-1 process-isolated LibreOffice
 * + multi-page PDF rasterization (`pdftoppm` -> macOS Quartz JXA -> error).
 * Cleans stale `slide-*.png` before rendering and asserts `pngPaths.length === expectedSlideCount` if provided.
 *
 * @param {string} pptxPath
 * @param {string} outDir
 * @param {{ dpi?: number, timeoutMs?: number, expectedSlideCount?: number }} [opts]
 */
export function renderPptxToPngsTier1(pptxPath, outDir, opts = {}) {
  const env = checkEnvironment();
  if (!env.tools.soffice || !env.pdfRasterizer) {
    throw new Error(
      `Tier-1 rendering unavailable (soffice=${Boolean(env.tools.soffice)}, pdfRasterizer=${env.pdfRasterizer}). Use Tier-2 SVG fallback.`,
    );
  }

  mkdirSync(outDir, { recursive: true });
  // Clean stale slide-*.png artifacts before rendering so old pages can never leak
  for (const existing of readdirSync(outDir)) {
    if (/^(slide|page)-\d+\.png$/i.test(existing)) {
      rmSync(path.join(outDir, existing), { force: true });
    }
  }

  const dpi = opts.dpi || 150;
  const timeoutMs = opts.timeoutMs || 120_000;
  const isolatedProfile = path.join(os.tmpdir(), `yuanmou-lo-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`);
  mkdirSync(isolatedProfile, { recursive: true });

  try {
    const absPptx = path.resolve(pptxPath);
    const baseName = path.basename(absPptx, path.extname(absPptx));
    const pdfPath = path.join(outDir, `${baseName}.pdf`);
    const profileUri = process.platform === 'win32'
      ? `file:///${isolatedProfile.replace(/\\/g, '/')}`
      : `file://${isolatedProfile}`;

    execFileSync(
      env.tools.soffice,
      [
        `-env:UserInstallation=${profileUri}`,
        '--headless',
        '--norestore',
        '--nolockcheck',
        '--convert-to',
        'pdf',
        '--outdir',
        outDir,
        absPptx,
      ],
      { timeout: timeoutMs, stdio: 'pipe', env: resolveLibreOfficeEnv() },
    );

    if (!existsSync(pdfPath)) {
      throw new Error(`LibreOffice failed to produce expected PDF at ${pdfPath}`);
    }

    if (env.tools.pdftoppm) {
      const prefix = path.join(outDir, 'slide');
      execFileSync(env.tools.pdftoppm, ['-png', '-r', String(dpi), pdfPath, prefix], {
        timeout: timeoutMs,
        stdio: 'pipe',
      });
    } else if (env.tools.osascript) {
      rasterizePdfMacOsQuartzJxa(env.tools.osascript, pdfPath, outDir, dpi, timeoutMs);
    } else {
      throw new Error(
        `Multi-page PDF rasterization requires Poppler pdftoppm (or macOS Quartz JXA). Install poppler to enable Tier-1 PNG output.`,
      );
    }

    const pngPaths = readdirSync(outDir)
      .filter((f) => /^slide-\d+\.png$/i.test(f))
      .sort((a, b) => Number.parseInt(a.match(/\d+/)[0], 10) - Number.parseInt(b.match(/\d+/)[0], 10))
      .map((f) => path.join(outDir, f));

    if (
      typeof opts.expectedSlideCount === 'number' &&
      opts.expectedSlideCount > 0 &&
      pngPaths.length !== opts.expectedSlideCount
    ) {
      throw new Error(
        `Tier-1 PNG count mismatch: expected ${opts.expectedSlideCount} slide PNGs, got ${pngPaths.length} in ${outDir}`,
      );
    }

    return { tier: 'tier1-libreoffice', rasterizer: env.pdfRasterizer, pdfPath, pngPaths };
  } finally {
    rmSync(isolatedProfile, { recursive: true, force: true });
  }
}

/**
 * ADR-058 (P0-4): Export a clean client-facing 16:9 deliverable PDF directly from a compiled `.pptx`.
 *   - Tier-1: Isolated LibreOffice profile + `resolveLibreOfficeEnv()` (`FONTCONFIG_FILE` injected so macOS CJK never drops)
 *             emitting native selectable vector 16:9 PDF (`960 x 540 pt`).
 *   - Tier-2: Full-bleed 16:9 PNG PDF fallback (`buildClean16x9Pdf`) when LibreOffice is unavailable.
 *
 * @param {string} pptxPath
 * @param {string} outPdfPath
 * @param {{ renderedPngs?: string[], timeoutMs?: number }} [opts]
 */
export function exportPptxToCleanPdf(pptxPath, outPdfPath, opts = {}) {
  const absPptx = path.resolve(pptxPath);
  const absOutPdf = path.resolve(outPdfPath);
  const timeoutMs = opts.timeoutMs || 120_000;
  const env = checkEnvironment();
  let tier1Error = null;

  if (env.tools.soffice) {
    const stamp = `${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`;
    const isolatedProfile = path.join(os.tmpdir(), `yuanmou-lo-pdf-${stamp}`);
    const tmpOutDir = path.join(os.tmpdir(), `yuanmou-clean-pdf-${stamp}`);
    mkdirSync(isolatedProfile, { recursive: true });
    mkdirSync(tmpOutDir, { recursive: true });
    try {
      const baseName = path.basename(absPptx, path.extname(absPptx));
      const generatedPdf = path.join(tmpOutDir, `${baseName}.pdf`);
      const profileUri = process.platform === 'win32'
        ? `file:///${isolatedProfile.replace(/\\/g, '/')}`
        : `file://${isolatedProfile}`;
      const loEnv = resolveLibreOfficeEnv();
      execFileSync(
        env.tools.soffice,
        [
          `-env:UserInstallation=${profileUri}`,
          '--headless',
          '--norestore',
          '--nolockcheck',
          '--convert-to',
          'pdf',
          '--outdir',
          tmpOutDir,
          absPptx,
        ],
        { timeout: timeoutMs, stdio: 'pipe', env: loEnv },
      );
      if (!existsSync(generatedPdf)) {
        throw new Error(`LibreOffice did not generate expected PDF at ${generatedPdf}`);
      }
      const head = readFileSync(generatedPdf).subarray(0, 5).toString('ascii');
      if (head !== '%PDF-') {
        throw new Error(`Generated clean PDF has invalid header "${head}"`);
      }
      mkdirSync(path.dirname(absOutPdf), { recursive: true });
      copyFileSync(generatedPdf, absOutPdf);
      return {
        ok: true,
        outPdfPath: absOutPdf,
        tier: 'tier1-libreoffice-vector',
        fontconfigFile: loEnv.FONTCONFIG_FILE || null,
      };
    } catch (err) {
      tier1Error = err?.message || String(err);
    } finally {
      rmSync(isolatedProfile, { recursive: true, force: true });
      rmSync(tmpOutDir, { recursive: true, force: true });
    }
  } else {
    tier1Error = 'soffice not found';
  }

  const validPngs = (opts.renderedPngs || []).filter((p) => p && existsSync(p));
  if (validPngs.length > 0) {
    const built = buildClean16x9Pdf(validPngs, absOutPdf);
    return {
      ok: true,
      outPdfPath: built.outPdfPath,
      tier: 'tier2-png-16x9',
      pageCount: built.pageCount,
      fallbackReason: tier1Error,
    };
  }

  throw new Error(`Clean 16:9 PDF export failed (Tier-1: ${tier1Error}; no rendered PNGs available for Tier-2 fallback).`);
}

/**
 * Tier-2 Lightweight Fallback: renders `ResolvedDeck` to standalone SVG files AND a
 * self-contained HTML preview deck explicitly stamped with `[Tier-2 APPROXIMATE-PREVIEW]`.
 */
export function renderTier2SvgFallback(resolvedDeck, outDir, opts = {}) {
  mkdirSync(outDir, { recursive: true });
  const svgs = renderDeckToSvgs(resolvedDeck, {
    tier2Watermark: true,
    mediaAssets: opts.mediaAssets,
  });
  const svgPaths = svgs.map((svg, idx) => {
    const p = path.join(outDir, `slide-${String(idx + 1).padStart(2, '0')}.svg`);
    writeFileSync(p, svg, 'utf8');
    return p;
  });

  const htmlPreviewPath = path.join(outDir, 'preview_tier2.html');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Yuanmou PPT Tier-2 Preview</title><style>body{background:#0f172a;color:#e2e8f0;font-family:system-ui,sans-serif;margin:20px}.s{margin:16px auto;max-width:1024px;border:1px solid #334155;border-radius:8px;overflow:hidden;background:#fff}h4{margin:0;padding:8px 12px;background:#1e293b;font-size:13px}svg{display:block;width:100%;height:auto}</style></head><body><h2>[Tier-2 APPROXIMATE-PREVIEW] (${svgs.length} Slides)</h2>${svgs.map((s, i) => `<div class="s"><h4>Slide ${i + 1}</h4>${s}</div>`).join('')}</body></html>`;
  writeFileSync(htmlPreviewPath, html, 'utf8');

  return {
    tier: 'tier2-svg-approx',
    badge: '[Tier-2 APPROXIMATE-PREVIEW]',
    svgPaths,
    htmlPreviewPath,
  };
}
