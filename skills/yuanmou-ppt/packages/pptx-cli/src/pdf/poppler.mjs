/**
 * Zero-Python External PDF Ingestion via Native Poppler (`pdftoppm`, `pdftotext -bbox-layout`,
 * `pdfimages -list / -p -png`) and LibreOffice (`impress_pdf_import`) (v2.0.0-beta.1).
 *
 * Bug 8 Fixed:
 *   - Uses `pdftotext -bbox-layout` parsed via `@yuanmou/pptx-core`'s real XML AST (`parseXml`)
 *     to return structured per-page `<block>/<line>/<word xMin yMin xMax yMax>` geometry.
 *   - Uses `pdfimages -list` + `pdfimages -p -png` sorted numerically by page & index,
 *     tagging `image` vs `smask`/`stencil` and filtering thin raster strips (`<= 4px`).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseXml, findAll, getTextContent } from '../../../pptx-core/index.mjs';
import { checkEnvironment } from '../render/pipeline.mjs';

function extractNodeText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.value ?? node.text ?? '';
  return getTextContent(node);
}

/**
 * Parse `pdftotext -bbox-layout` XHTML output into structured pages -> blocks -> lines -> words.
 * Pure JS using `pptx-core`'s XML AST parser (zero regex XML hacking).
 * @param {string} xhtml
 */
export function parsePdfBboxLayoutXml(xhtml) {
  if (!xhtml || !xhtml.trim()) return [];
  // Strip DOCTYPE if present before XML AST parsing
  const cleaned = xhtml.replace(/<!DOCTYPE[^>]*>/i, '');
  const root = parseXml(cleaned);
  const pageEls = findAll(root, 'page');
  return pageEls.map((pageEl, idx) => {
    const width = Number(pageEl.attrs?.width || 0);
    const height = Number(pageEl.attrs?.height || 0);
    const blocks = findAll(pageEl, 'block').map((blk) => {
      const lines = findAll(blk, 'line').map((ln) => {
        const words = findAll(ln, 'word').map((w) => ({
          text: extractNodeText(w),
          xMin: Number(w.attrs?.xMin || 0),
          yMin: Number(w.attrs?.yMin || 0),
          xMax: Number(w.attrs?.xMax || 0),
          yMax: Number(w.attrs?.yMax || 0),
        }));
        return {
          xMin: Number(ln.attrs?.xMin || 0),
          yMin: Number(ln.attrs?.yMin || 0),
          xMax: Number(ln.attrs?.xMax || 0),
          yMax: Number(ln.attrs?.yMax || 0),
          text: words.map((w) => w.text).join(' '),
          words,
        };
      });
      return {
        xMin: Number(blk.attrs?.xMin || 0),
        yMin: Number(blk.attrs?.yMin || 0),
        xMax: Number(blk.attrs?.xMax || 0),
        yMax: Number(blk.attrs?.yMax || 0),
        text: lines.map((l) => l.text).join('\n'),
        lines,
      };
    });
    return {
      pageIndex: idx + 1,
      width,
      height,
      text: blocks.map((b) => b.text).join('\n\n'),
      blocks,
    };
  });
}

/**
 * ADR-062 (P0-2): Parse `pdftohtml -xml -nodrm -i` output via `@yuanmou/pptx-core` XML AST (`parseXml`),
 * extracting exact per-span font size, bold/italic weight, family, color, and bounding box.
 * Zero regex XML parsing; pure JS ESM.
 * @param {string} xmlStr
 */
export function parsePdfToHtmlXml(xmlStr) {
  if (!xmlStr || !String(xmlStr).trim()) return [];
  const cleaned = String(xmlStr).replace(/<!DOCTYPE[^>]*>/i, '');
  let rootDoc;
  try {
    rootDoc = parseXml(cleaned);
  } catch {
    return [];
  }
  const pageEls = findAll(rootDoc, 'page');
  const globalFontSpecs = new Map();
  for (const fsEl of findAll(rootDoc, 'fontspec')) {
    const id = String(fsEl.attrs?.id ?? '');
    if (!id) continue;
    globalFontSpecs.set(id, {
      id,
      size: Number(fsEl.attrs?.size || 12),
      family: String(fsEl.attrs?.family || ''),
      color: String(fsEl.attrs?.color || '#000000').toUpperCase(),
    });
  }

  const collectStyledRuns = (node, state, out) => {
    if (!node) return;
    if (typeof node === 'string') {
      if (node.length > 0) out.push({ text: node, ...state });
      return;
    }
    if (node.type === 'text') {
      const val = node.value ?? node.text ?? '';
      if (val.length > 0) out.push({ text: val, ...state });
      return;
    }
    if (node.type === 'element') {
      const tag = String(node.name || '').toLowerCase();
      const nextState = {
        ...state,
        bold: state.bold || tag === 'b' || tag === 'strong',
        italic: state.italic || tag === 'i' || tag === 'em',
      };
      for (const ch of node.children || []) {
        collectStyledRuns(ch, nextState, out);
      }
    }
  };

  return pageEls.map((pageEl, idx) => {
    const pageNumber = Number(pageEl.attrs?.number || (idx + 1));
    const width = Number(pageEl.attrs?.width || 0);
    const height = Number(pageEl.attrs?.height || 0);
    const localFontSpecs = new Map(globalFontSpecs);
    for (const fsEl of findAll(pageEl, 'fontspec')) {
      const id = String(fsEl.attrs?.id ?? '');
      if (!id) continue;
      localFontSpecs.set(id, {
        id,
        size: Number(fsEl.attrs?.size || 12),
        family: String(fsEl.attrs?.family || ''),
        color: String(fsEl.attrs?.color || '#000000').toUpperCase(),
      });
    }

    const spans = [];
    for (const tEl of findAll(pageEl, 'text')) {
      const top = Number(tEl.attrs?.top ?? 0);
      const left = Number(tEl.attrs?.left ?? 0);
      const w = Number(tEl.attrs?.width ?? 0);
      const h = Number(tEl.attrs?.height ?? 0);
      const fontId = String(tEl.attrs?.font ?? '');
      const fSpec = localFontSpecs.get(fontId) || { size: 12, family: '', color: '#000000' };
      const familyBold = /(?:bold|heavy|black|semibold|demibold|medium|\bBD\b)/i.test(fSpec.family);
      const familyItalic = /(?:italic|oblique)/i.test(fSpec.family);
      const runs = [];
      for (const ch of tEl.children || []) {
        collectStyledRuns(ch, {
          bold: familyBold,
          italic: familyItalic,
          fontSizeRaw: fSpec.size,
          color: /^#[0-9A-F]{6}$/i.test(fSpec.color) ? fSpec.color.toUpperCase() : '#0F172A',
          family: fSpec.family,
        }, runs);
      }
      const rawText = runs.map((r) => r.text).join('');
      if (!rawText.trim()) continue;
      spans.push({
        xMin: left,
        yMin: top,
        xMax: left + Math.max(1, w),
        yMax: top + Math.max(1, h),
        width: Math.max(1, w),
        height: Math.max(1, h),
        fontId,
        fontSizeRaw: fSpec.size,
        family: fSpec.family,
        color: /^#[0-9A-F]{6}$/i.test(fSpec.color) ? fSpec.color.toUpperCase() : '#0F172A',
        bold: familyBold || runs.some((r) => r.bold),
        italic: familyItalic || runs.some((r) => r.italic),
        text: rawText,
        runs,
      });
    }

    return {
      pageIndex: pageNumber,
      width,
      height,
      spans,
    };
  });
}

/**
 * Parse `pdfimages -list` tabular stdout into structured records distinguishing `image` vs `smask`/`stencil`.
 * @param {string} stdout
 */
export function parsePdfImagesList(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).filter((l) => l.trim());
  const rows = [];
  for (const line of lines) {
    if (/^\s*page\s+num/i.test(line) || /^[-=\s]+$/.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5 || !/^\d+$/.test(cols[0]) || !/^\d+$/.test(cols[1])) continue;
    const page = Number.parseInt(cols[0], 10);
    const num = Number.parseInt(cols[1], 10);
    const type = cols[2].toLowerCase(); // image | smask | mask | stencil
    const width = Number.parseInt(cols[3], 10) || 0;
    const height = Number.parseInt(cols[4], 10) || 0;
    const isThinStrip = width <= 4 || height <= 4;
    rows.push({
      page,
      num,
      type,
      width,
      height,
      isMask: type === 'smask' || type === 'mask' || type === 'stencil',
      isThinStrip,
    });
  }
  return rows.sort((a, b) => (a.page - b.page) || (a.num - b.num));
}

/**
 * Sample reference PDF pages into PNGs and extract structured bbox layout via Poppler.
 * @param {string} pdfPath
 * @param {string} outDir
 * @param {{ dpi?: number, firstPage?: number, lastPage?: number }} [opts]
 */
export function samplePdfWithPoppler(pdfPath, outDir, opts = {}) {
  const env = checkEnvironment();
  if (!env.tools.pdftoppm) {
    throw new Error('Poppler `pdftoppm` not found. Install poppler (e.g. `brew install poppler`).');
  }
  mkdirSync(outDir, { recursive: true });
  for (const existing of readdirSync(outDir)) {
    if (/^page-\d+\.png$/i.test(existing)) rmSync(path.join(outDir, existing), { force: true });
  }

  const absPdf = path.resolve(pdfPath);
  const dpi = opts.dpi || 150;

  const args = ['-png', '-r', String(dpi)];
  if (opts.firstPage) args.push('-f', String(opts.firstPage));
  if (opts.lastPage) args.push('-l', String(opts.lastPage));
  args.push(absPdf, path.join(outDir, 'page'));

  execFileSync(env.tools.pdftoppm, args, { timeout: 120_000, stdio: 'pipe' });

  const pngPaths = readdirSync(outDir)
    .filter((f) => /^page-\d+\.png$/i.test(f))
    .sort((a, b) => Number.parseInt(a.match(/\d+/)[0], 10) - Number.parseInt(b.match(/\d+/)[0], 10))
    .map((f) => path.join(outDir, f));

  let pagesLayout = [];
  let pagesText = [];
  if (env.tools.pdftotext) {
    const tArgs = ['-bbox-layout'];
    if (opts.firstPage) tArgs.push('-f', String(opts.firstPage));
    if (opts.lastPage) tArgs.push('-l', String(opts.lastPage));
    tArgs.push(absPdf, '-');
    const xmlOut = execFileSync(env.tools.pdftotext, tArgs, { encoding: 'utf8', timeout: 60_000 });
    pagesLayout = parsePdfBboxLayoutXml(xmlOut);
    pagesText = pagesLayout.map((p) => p.text);
  }

  return {
    pdfPath: absPdf,
    pageCount: pngPaths.length,
    pngPaths,
    pagesText,
    pagesLayout,
  };
}

/**
 * Extract embedded raster assets from a PDF as lossless PNGs via Poppler `pdfimages -list` + `-p -png`
 * sorted in numeric page/index order, tagging `smask`/`stencil` and filtering thin raster strips.
 * @param {string} pdfPath
 * @param {string} outDir
 */
export function extractPdfImagesPoppler(pdfPath, outDir) {
  const env = checkEnvironment();
  if (!env.tools.pdfimages) {
    throw new Error('Poppler `pdfimages` not found. Install poppler (`brew install poppler`).');
  }
  mkdirSync(outDir, { recursive: true });
  const absPdf = path.resolve(pdfPath);

  const listStdout = execFileSync(env.tools.pdfimages, ['-list', absPdf], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  const catalog = parsePdfImagesList(listStdout);

  const prefix = path.join(outDir, 'asset');
  execFileSync(env.tools.pdfimages, ['-p', '-png', absPdf, prefix], {
    timeout: 120_000,
    stdio: 'pipe',
  });

  const extractedFiles = readdirSync(outDir)
    .filter((f) => /^asset-\d+-\d+\.png$/i.test(f))
    .sort((a, b) => {
      const ma = a.match(/^asset-(\d+)-(\d+)\.png$/i);
      const mb = b.match(/^asset-(\d+)-(\d+)\.png$/i);
      return (Number(ma[1]) - Number(mb[1])) || (Number(ma[2]) - Number(mb[2]));
    })
    .map((f) => {
      const m = f.match(/^asset-(\d+)-(\d+)\.png$/i);
      const page = Number(m[1]);
      const num = Number(m[2]);
      const meta = catalog.find((c) => c.page === page && c.num === num) || null;
      return {
        path: path.join(outDir, f),
        page,
        num,
        type: meta?.type || 'image',
        width: meta?.width || null,
        height: meta?.height || null,
        isMask: meta?.isMask || false,
        isThinStrip: meta?.isThinStrip || false,
      };
    });

  const usableAssets = extractedFiles.filter((a) => !a.isMask && !a.isThinStrip);
  return {
    outDir,
    assetCount: usableAssets.length,
    totalExtracted: extractedFiles.length,
    assets: usableAssets.map((a) => a.path),
    details: extractedFiles,
  };
}

/**
 * Direct editable PDF -> PPTX conversion via LibreOffice `impress_pdf_import`.
 */
export function importPdfToPptxViaLibreOffice(pdfPath, outDir) {
  const env = checkEnvironment();
  if (!env.tools.soffice) {
    throw new Error('LibreOffice `soffice` not found for impress_pdf_import.');
  }
  mkdirSync(outDir, { recursive: true });
  const isolatedProfile = path.join(os.tmpdir(), `yuanmou-lo-pdf-${process.pid}-${Date.now()}`);
  mkdirSync(isolatedProfile, { recursive: true });

  try {
    const absPdf = path.resolve(pdfPath);
    const profileUri = process.platform === 'win32'
      ? `file:///${isolatedProfile.replace(/\\/g, '/')}`
      : `file://${isolatedProfile}`;
    execFileSync(
      env.tools.soffice,
      [
        `-env:UserInstallation=${profileUri}`,
        '--headless',
        '--norestore',
        '--infilter=impress_pdf_import',
        '--convert-to',
        'pptx',
        '--outdir',
        outDir,
        absPdf,
      ],
      { timeout: 120_000, stdio: 'pipe' },
    );
    const outPath = path.join(outDir, `${path.basename(absPdf, path.extname(absPdf))}.pptx`);
    if (!existsSync(outPath)) {
      throw new Error(`LibreOffice impress_pdf_import did not emit ${outPath}`);
    }
    return { pptxPath: outPath };
  } finally {
    rmSync(isolatedProfile, { recursive: true, force: true });
  }
}
