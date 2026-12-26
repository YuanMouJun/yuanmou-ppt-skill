/**
 * M0 Intern / Intake & Asset Collector Module (v1.0.0 — Multi-Source + Integrity + Slide Index).
 * Pure image collection from multiple folders, `.pptx`, and `.docx` archives.
 * Strictly isolated: zero imports from m1-strategy, m2-provider, m3-capsule, m4-qa, or node:sqlite.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  findAll,
  findChild,
  getTextContent,
  inspectImageBytes,
  parseXml,
  readZip,
  sha256Hex,
  utf8Decode,
} from '../../../pptx-core/index.mjs';
import { buildAssetContactSheets, decodePng } from '../vision/compare.mjs';
import { IMAGE_EXT_RE } from '../shared/blobs.mjs';
import { writeAssetsSummaryMarkdown } from '../shared/assets-summary.mjs';

const UNSUPPORTED_OFFICE_MEDIA_RE = /\.(emf|wmf|bmp|tiff?|pict|eps)$/i;

/**
 * Magic-byte header integrity check for image files so corrupt/0-byte/misnamed files
 * never silently poison downstream M3 compilation.
 */
export function validateImageMagicBytes(u8, ext) {
  if (!u8 || u8.byteLength === 0) return { ok: false, reason: 'empty_0_bytes' };
  const e = String(ext || '').toLowerCase();
  if (e === '.png') {
    const ok = u8.byteLength >= 24 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47
      && u8[4] === 0x0d && u8[5] === 0x0a && u8[6] === 0x1a && u8[7] === 0x0a;
    return ok ? { ok: true } : { ok: false, reason: 'invalid_png_signature' };
  }
  if (e === '.jpg' || e === '.jpeg') {
    const ok = u8.byteLength >= 4 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff;
    return ok ? { ok: true } : { ok: false, reason: 'invalid_jpeg_signature' };
  }
  if (e === '.gif') {
    const ok = u8.byteLength >= 6 && u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38;
    return ok ? { ok: true } : { ok: false, reason: 'invalid_gif_signature' };
  }
  if (e === '.webp') {
    const ok = u8.byteLength >= 12
      && u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46
      && u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50;
    return ok ? { ok: true } : { ok: false, reason: 'invalid_webp_signature' };
  }
  if (e === '.svg') {
    const head = utf8Decode(u8.subarray(0, Math.min(512, u8.byteLength))).trimStart();
    const ok = head.includes('<svg') || head.startsWith('<?xml');
    return ok ? { ok: true } : { ok: false, reason: 'invalid_svg_markup' };
  }
  return { ok: true };
}

function extractDocxMediaContext(zip) {
  /** @type {Map<string, { docOrder: number, docHeading: string | null, contextCaption: string | null }>} */
  const metaByMediaKey = new Map();
  const relsBytes = zip.get('word/_rels/document.xml.rels');
  const docBytes = zip.get('word/document.xml');
  if (!relsBytes || !docBytes) return metaByMediaKey;

  try {
    const relsDoc = parseXml(utf8Decode(relsBytes));
    const rIdToMediaKey = new Map();
    for (const rel of findAll(relsDoc.root, 'Relationship')) {
      const id = rel.attrs?.Id;
      const target = String(rel.attrs?.Target || '').replace(/^\//, '');
      if (!id || !target) continue;
      const normalized = target.startsWith('word/') ? target : `word/${target.replace(/^\.\//, '')}`;
      if (normalized.startsWith('word/media/')) {
        rIdToMediaKey.set(id, normalized);
      }
    }

    const docXml = parseXml(utf8Decode(docBytes));
    const body = findAll(docXml.root, 'w:body')[0] || docXml.root;
    const paragraphs = findAll(body, 'w:p');
    let currentHeading = null;
    let docOrder = 0;

    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      const pText = findAll(p, 'w:t').map((t) => getTextContent(t)).join('').trim();
      const pPr = findChild(p, 'w:pPr');
      const pStyle = pPr ? findChild(pPr, 'w:pStyle') : null;
      const styleVal = String(pStyle?.attrs?.['w:val'] || '');
      const isHeading = /^(Heading|标题|\d+$)/i.test(styleVal) || (pPr && Boolean(findChild(pPr, 'w:outlineLvl')));
      if (isHeading && pText) {
        currentHeading = pText.slice(0, 100);
      }

      const rIds = [];
      for (const blip of findAll(p, 'a:blip')) {
        const rid = blip.attrs?.['r:embed'] || blip.attrs?.['r:link'];
        if (rid) rIds.push(rid);
      }
      for (const imgData of findAll(p, 'v:imagedata')) {
        const rid = imgData.attrs?.['r:id'];
        if (rid) rIds.push(rid);
      }
      if (rIds.length === 0) continue;

      let caption = pText || null;
      if (!caption && i + 1 < paragraphs.length) {
        const nextText = findAll(paragraphs[i + 1], 'w:t').map((t) => getTextContent(t)).join('').trim();
        if (nextText && nextText.length <= 120) caption = nextText;
      }
      if (caption && caption.length > 120) caption = `${caption.slice(0, 119)}…`;

      for (const rid of rIds) {
        const mediaKey = rIdToMediaKey.get(rid);
        if (!mediaKey || metaByMediaKey.has(mediaKey)) continue;
        docOrder++;
        metaByMediaKey.set(mediaKey, {
          docOrder,
          docHeading: currentHeading,
          contextCaption: caption,
        });
      }
    }
  } catch {
    // Graceful fallback: return whatever context was parsed without blocking extraction
  }
  return metaByMediaKey;
}

/**
 * Map `ppt/media/*` keys to 1-based source slide numbers via `ppt/slides/_rels/slideN.xml.rels`.
 */
function extractPptxMediaSlideMap(zip) {
  /** @type {Map<string, number[]>} */
  const slidesByMedia = new Map();
  const relKeys = [...zip.keys()]
    .filter((k) => /^ppt\/slides\/_rels\/slide(\d+)\.xml\.rels$/i.test(k))
    .sort((a, b) => Number(a.match(/slide(\d+)/i)[1]) - Number(b.match(/slide(\d+)/i)[1]));

  for (const rk of relKeys) {
    const slideNum = Number(rk.match(/slide(\d+)/i)[1]);
    try {
      const relsDoc = parseXml(utf8Decode(zip.get(rk)));
      for (const rel of findAll(relsDoc.root, 'Relationship')) {
        const target = String(rel.attrs?.Target || '');
        if (!target.includes('media/')) continue;
        const base = path.posix.basename(target);
        const mediaKey = `ppt/media/${base}`;
        if (!slidesByMedia.has(mediaKey)) slidesByMedia.set(mediaKey, []);
        const list = slidesByMedia.get(mediaKey);
        if (!list.includes(slideNum)) list.push(slideNum);
      }
    } catch {
      // skip malformed rels
    }
  }
  return slidesByMedia;
}

function detectWhiteBgFourCorners(u8, ext) {
  if (ext !== '.png') return false;
  try {
    const img = decodePng(u8);
    if (!img || img.width < 4 || img.height < 4 || !img.rgba) return false;
    const { width, height, rgba } = img;
    const inset = width >= 8 && height >= 8 ? 1 : 0;
    const pts = [
      [inset, inset],
      [width - 1 - inset, inset],
      [inset, height - 1 - inset],
      [width - 1 - inset, height - 1 - inset],
    ];
    for (const [x, y] of pts) {
      const idx = (y * width + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const a = rgba[idx + 3];
      if (!(a >= 245 && r >= 245 && g >= 245 && b >= 245)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function inspectAssetFile(fullPath, entryName, baseDir, indexNum, sourceMeta = {}) {
  const raw = readFileSync(fullPath);
  const u8 = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  const ext = path.extname(entryName).toLowerCase();
  const magic = validateImageMagicBytes(u8, ext);
  if (!magic.ok) {
    return {
      corrupt: true,
      filename: entryName,
      path: fullPath,
      ext,
      bytes: u8.byteLength,
      reason: magic.reason,
      ...sourceMeta,
    };
  }
  let width = 0;
  let height = 0;
  try {
    const info = inspectImageBytes(u8, ext);
    width = info.width;
    height = info.height;
  } catch {
    // fallback for webp or exotic formats
  }
  const aspectRatio = width > 0 && height > 0 ? Math.round((width / height) * 100) / 100 : null;
  const isLogo = /logo|brand|icon|badge|mark/i.test(entryName) && (ext === '.png' || ext === '.svg');
  let category = 'square';
  if (isLogo) category = 'logo_cutout';
  else if (aspectRatio !== null && aspectRatio >= 1.25) category = 'landscape';
  else if (aspectRatio !== null && aspectRatio <= 0.85) category = 'portrait';

  const whiteBgProduct = detectWhiteBgFourCorners(u8, ext);
  const lowResWarn = width > 0 && height > 0 && Math.min(width, height) < 400;

  return {
    corrupt: false,
    id: `asset_${String(indexNum).padStart(2, '0')}`,
    filename: entryName,
    path: fullPath,
    relPath: path.relative(baseDir, fullPath),
    ext,
    width,
    height,
    aspectRatio,
    category,
    orientation: category,
    white_bg_product: whiteBgProduct,
    low_res_warn: lowResWarn,
    bytes: u8.byteLength,
    sha256: sha256Hex(u8),
    ...sourceMeta,
  };
}

function normalizeInputList(val) {
  if (!val) return [];
  const raw = Array.isArray(val) ? val : [val];
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    for (const seg of item.split(',').map((s) => s.trim()).filter(Boolean)) {
      out.push(seg);
    }
  }
  return out;
}

/**
 * ADR-019 (R11a): Extract per-slide outline, text snippets, embedded media, and external video/link warnings
 * from an input `.pptx` archive in <1s so M0 never writes ad-hoc parsing scripts.
 */
export function extractPptxOutline(zip, sourcePath) {
  const slideKeys = [...zip.keys()]
    .filter((k) => /^ppt\/slides\/slide(\d+)\.xml$/i.test(k))
    .sort((a, b) => Number(a.match(/slide(\d+)/i)[1]) - Number(b.match(/slide(\d+)/i)[1]));

  const slides = [];
  const externalMediaWarnings = [];

  for (const sk of slideKeys) {
    const slideIndex = Number(sk.match(/slide(\d+)/i)[1]);
    let title = '';
    let textSnippet = '';
    try {
      const sDoc = parseXml(utf8Decode(zip.get(sk)));
      const paras = findAll(sDoc.root, 'a:p')
        .map((p) => findAll(p, 'a:t').map((t) => getTextContent(t)).join('').trim())
        .filter(Boolean);
      title = (paras[0] || '').slice(0, 80);
      textSnippet = paras.join(' / ').slice(0, 180);
    } catch { /* ignore malformed slide XML */ }

    const relKey = `ppt/slides/_rels/slide${slideIndex}.xml.rels`;
    const mediaFiles = [];
    const externalLinks = [];
    if (zip.has(relKey)) {
      try {
        const relsDoc = parseXml(utf8Decode(zip.get(relKey)));
        for (const rel of findAll(relsDoc.root, 'Relationship')) {
          const target = String(rel.attrs?.Target || '');
          const type = String(rel.attrs?.Type || '');
          const isExternal = String(rel.attrs?.TargetMode || '').toLowerCase() === 'external';
          const isVideoOrAudio = /video|audio|media/i.test(type) || /\.(mp4|mov|avi|wmv|mkv|mp3|wav|m4a)$/i.test(target);
          if (isExternal || (isVideoOrAudio && !target.includes('media/'))) {
            const entry = { slideIndex, type: isVideoOrAudio ? 'external_video_or_audio' : 'external_link', target };
            externalLinks.push(entry);
            if (isVideoOrAudio) externalMediaWarnings.push(entry);
          } else if (target.includes('media/')) {
            mediaFiles.push(path.posix.basename(target));
          }
        }
      } catch { /* ignore malformed rels */ }
    }
    slides.push({
      slideIndex,
      title: title || `(Slide ${slideIndex})`,
      textSnippet,
      mediaCount: mediaFiles.length,
      mediaFiles,
      ...(externalLinks.length > 0 ? { externalLinks } : {}),
    });
  }
  return {
    sourceFile: sourcePath,
    slideCount: slides.length,
    externalMediaWarnings,
    slides,
  };
}

function findPdfImagesBin() {
  const isWin = process.platform === 'win32';
  const candidates = isWin
    ? ['pdfimages.exe', 'pdfimages']
    : ['pdfimages', '/opt/homebrew/bin/pdfimages', '/usr/local/bin/pdfimages', '/usr/bin/pdfimages'];
  for (const bin of candidates) {
    if ((bin.includes('/') || bin.includes('\\')) && existsSync(bin)) return bin;
    try {
      const resolved = execFileSync(isWin ? 'where.exe' : 'which', [bin], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).split(/\r?\n/)[0].trim();
      if (resolved && existsSync(resolved)) return resolved;
    } catch { /* try next */ }
  }
  return null;
}

export async function runCollectAssets({
  dir,
  dirs = [],
  docxFiles = [],
  pptxFiles = [],
  pdfFiles = [],
  outPath,
  mergePath = null,
  extractOutline = false,
  outlineOutPath = null,
  summaryOutPath = null,
  contactSheet = false,
}) {
  const inputList = [
    ...normalizeInputList(dir),
    ...normalizeInputList(dirs),
    ...normalizeInputList(docxFiles),
    ...normalizeInputList(pptxFiles),
    ...normalizeInputList(pdfFiles),
  ];
  const uniqueInputs = [...new Set(inputList.map((p) => path.resolve(p)))];
  if (uniqueInputs.length === 0) {
    uniqueInputs.push(path.resolve('assets'));
  }

  const assets = [];
  const corruptAssets = [];
  const unsupportedMedia = [];
  /** @type {Map<string, any>} */
  const bySha = new Map();
  let duplicatesSkipped = 0;

  // ADR-062 (P0-3): Incremental `--merge <manifest.json>` support — preserves all existing IDs,
  // `usable` flags, `sceneNote`, `sceneCategory`, `assetRole`, `dropReason`, and SHA deduplication.
  const effectiveMergePath = mergePath ? path.resolve(String(mergePath)) : null;
  let mergedBaseCount = 0;
  let maxExistingIdNum = 0;
  const newlyAddedAssets = [];
  if (effectiveMergePath && existsSync(effectiveMergePath)) {
    try {
      const prevManifest = JSON.parse(readFileSync(effectiveMergePath, 'utf8'));
      for (const prevAsset of prevManifest.assets || []) {
        if (!prevAsset || typeof prevAsset !== 'object') continue;
        const clone = { ...prevAsset };
        assets.push(clone);
        if (clone.sha256) bySha.set(clone.sha256, clone);
        const mId = String(clone.id || '').match(/(\d+)$/);
        if (mId) maxExistingIdNum = Math.max(maxExistingIdNum, Number.parseInt(mId[1], 10));
        mergedBaseCount++;
      }
      if (typeof prevManifest.duplicatesSkipped === 'number') {
        duplicatesSkipped = prevManifest.duplicatesSkipped;
      }
    } catch {
      // Ignore unreadable merge manifest and proceed cleanly
    }
  }
  const effectiveOutPath = outPath || effectiveMergePath;
  let nextIdNum = Math.max(maxExistingIdNum, assets.length);

  let scannedDir = uniqueInputs[0];
  const extractedFromPptx = [];
  const extractedFromDocx = [];
  const extractedFromPdf = [];
  const pdfExtractionWarnings = [];
  let pdfSmasksSkipped = 0;
  let pdfRealImageCount = 0;
  let pdfAutoNoiseFiltered = 0;
  const scannedSources = [];
  const pptxOutlines = [];

  const registerItem = (inspected) => {
    if (inspected.corrupt) {
      const { corrupt: _c, ...rest } = inspected;
      corruptAssets.push(rest);
      return;
    }
    const { corrupt: _c, ...clean } = inspected;
    const prev = bySha.get(clean.sha256);
    if (prev) {
      // Idempotent self-merge: re-scanning the exact same file path must not pollute duplicateSources or inflate counters
      if (path.resolve(clean.path) === path.resolve(prev.path)) {
        return;
      }
      duplicatesSkipped++;
      if (!Array.isArray(prev.duplicateSources)) prev.duplicateSources = [];
      if (!prev.duplicateSources.some((p) => path.resolve(p) === path.resolve(clean.path))) {
        prev.duplicateSources.push(clean.path);
      }
      if (Array.isArray(clean.sourceSlideNumbers)) {
        const merged = new Set([...(prev.sourceSlideNumbers || []), ...clean.sourceSlideNumbers]);
        prev.sourceSlideNumbers = [...merged].sort((a, b) => a - b);
        prev.sourceSlideIndex = prev.sourceSlideNumbers[0];
      }
      return;
    }
    nextIdNum++;
    clean.id = `asset_${String(nextIdNum).padStart(2, '0')}`;
    clean.usable = true;
    bySha.set(clean.sha256, clean);
    assets.push(clean);
    if (effectiveMergePath) newlyAddedAssets.push(clean);
  };

  for (let srcIdx = 0; srcIdx < uniqueInputs.length; srcIdx++) {
    const absInput = uniqueInputs[srcIdx];
    scannedSources.push(absInput);

    if (existsSync(absInput) && statSync(absInput).isFile() && /\.doc$/i.test(absInput)) {
      throw new Error(`Legacy binary .doc is not supported directly: ${absInput}. Convert to .docx first (e.g. soffice --headless --convert-to docx).`);
    }

    if (existsSync(absInput) && statSync(absInput).isFile() && /\.(pptx|docx)$/i.test(absInput)) {
      const isDocx = /\.docx$/i.test(absInput);
      const mediaPrefix = isDocx ? 'word/media/' : 'ppt/media/';
      const baseSlug = path.basename(absInput, path.extname(absInput)).replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '_').slice(0, 32);
      const extractFolderName = uniqueInputs.length === 1
        ? (isDocx ? 'extracted_docx_media' : 'extracted_pptx_media')
        : `${isDocx ? 'extracted_docx_media' : 'extracted_pptx_media'}_${srcIdx + 1}_${baseSlug}`;
      const raw = readFileSync(absInput);
      const zip = await readZip(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
      const extractDir = effectiveOutPath
        ? path.join(path.dirname(path.resolve(effectiveOutPath)), extractFolderName)
        : path.join(path.dirname(absInput), extractFolderName);
      mkdirSync(extractDir, { recursive: true });
      if (uniqueInputs.length === 1) scannedDir = extractDir;
      if (isDocx) extractedFromDocx.push(absInput);
      else extractedFromPptx.push(absInput);

      const docxContext = isDocx ? extractDocxMediaContext(zip) : new Map();
      const pptxSlideMap = !isDocx ? extractPptxMediaSlideMap(zip) : new Map();
      const pptxOutlineObj = !isDocx ? extractPptxOutline(zip, absInput) : null;
      if (pptxOutlineObj && extractOutline) {
        pptxOutlines.push(pptxOutlineObj);
      }
      const pptxSlideTitleByNum = new Map();
      for (const sl of pptxOutlineObj?.slides || []) {
        if (sl?.slideIndex && sl?.title) {
          pptxSlideTitleByNum.set(sl.slideIndex, String(sl.title).trim().slice(0, 48));
        }
      }
      const allMediaKeys = [...zip.keys()].filter((k) => k.startsWith(mediaPrefix)).sort();
      const mediaKeys = [];
      for (const k of allMediaKeys) {
        if (IMAGE_EXT_RE.test(k)) {
          mediaKeys.push(k);
        } else if (UNSUPPORTED_OFFICE_MEDIA_RE.test(k)) {
          const rawBytes = zip.get(k);
          unsupportedMedia.push({
            filename: path.basename(k),
            ext: path.extname(k).toLowerCase(),
            zipPath: k,
            sourceFile: absInput,
            bytes: rawBytes?.byteLength ?? 0,
          });
        }
      }

      if (isDocx) {
        mediaKeys.sort((a, b) => {
          const oa = docxContext.get(a)?.docOrder ?? Number.MAX_SAFE_INTEGER;
          const ob = docxContext.get(b)?.docOrder ?? Number.MAX_SAFE_INTEGER;
          if (oa !== ob) return oa - ob;
          return a.localeCompare(b, undefined, { numeric: true });
        });
      } else {
        mediaKeys.sort((a, b) => {
          const sa = pptxSlideMap.get(a)?.[0] ?? Number.MAX_SAFE_INTEGER;
          const sb = pptxSlideMap.get(b)?.[0] ?? Number.MAX_SAFE_INTEGER;
          if (sa !== sb) return sa - sb;
          return a.localeCompare(b, undefined, { numeric: true });
        });
      }

      for (const k of mediaKeys) {
        const name = path.basename(k);
        const dest = path.join(extractDir, name);
        writeFileSync(dest, zip.get(k));
        try {
          const extra = { sourceType: isDocx ? 'docx' : 'pptx', sourceOrigin: absInput };
          const ctx = docxContext.get(k);
          if (ctx) {
            extra.docOrder = ctx.docOrder;
            if (ctx.docHeading) extra.docHeading = ctx.docHeading;
            if (ctx.contextCaption) extra.contextCaption = ctx.contextCaption;
          }
          const slideNums = pptxSlideMap.get(k);
          if (slideNums && slideNums.length > 0) {
            extra.sourceSlideIndex = slideNums[0];
            extra.sourceSlideNumbers = slideNums;
            const st = pptxSlideTitleByNum.get(slideNums[0]);
            if (st) extra.sourceSlideTitle = st;
          }
          registerItem(inspectAssetFile(dest, name, extractDir, assets.length + 1, extra));
        } catch {
          // skip unreadable media
        }
      }
    } else if (existsSync(absInput) && statSync(absInput).isFile() && /\.pdf$/i.test(absInput)) {
      // ADR-054: Native Poppler pdfimages extraction preserving source page numbers (`img-PPP-NNN.<ext>`)
      const pdfimagesBin = findPdfImagesBin();
      if (!pdfimagesBin) {
        pdfExtractionWarnings.push(`pdfimages_unavailable: install poppler to extract embedded images from ${path.basename(absInput)}`);
      } else {
        const baseSlug = path.basename(absInput, path.extname(absInput)).replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '_').slice(0, 32);
        const extractFolderName = uniqueInputs.length === 1
          ? 'extracted_pdf_media'
          : `extracted_pdf_media_${srcIdx + 1}_${baseSlug}`;
        const extractDir = effectiveOutPath
          ? path.join(path.dirname(path.resolve(effectiveOutPath)), extractFolderName)
          : path.join(path.dirname(absInput), extractFolderName);
        mkdirSync(extractDir, { recursive: true });
        if (uniqueInputs.length === 1) scannedDir = extractDir;
        extractedFromPdf.push(absInput);
        try {
          // ADR-058 (P1-1 Layer 1): Query `pdfimages -list` first to build `num -> type` map so alpha `smask`/`mask`/`stencil` objects are dropped unconditionally
          const pdfObjTypeByNum = new Map();
          try {
            const listOut = execFileSync(pdfimagesBin, ['-list', absInput], {
              timeout: 30_000,
              encoding: 'utf8',
              stdio: ['ignore', 'pipe', 'pipe'],
            });
            for (const line of String(listOut || '').split(/\r?\n/)) {
              const lm = line.match(/^\s*(\d+)\s+(\d+)\s+(image|smask|mask|stencil)\b/i);
              if (lm) pdfObjTypeByNum.set(Number.parseInt(lm[2], 10), lm[3].toLowerCase());
            }
          } catch {
            // Older poppler or malformed list output: fall back to keeping extracted files
          }

          execFileSync(pdfimagesBin, ['-png', '-j', '-p', absInput, path.join(extractDir, 'img')], {
            timeout: 60_000,
            stdio: 'pipe',
          });
          const extractedFiles = readdirSync(extractDir)
            .filter((f) => IMAGE_EXT_RE.test(f))
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
          for (const entry of extractedFiles) {
            const full = path.join(extractDir, entry);
            const m = entry.match(/^img-(\d+)-(\d+)\.[^.]+$/i);
            const pageNum = m ? Number.parseInt(m[1], 10) : null;
            const imgNum = m ? Number.parseInt(m[2], 10) : null;
            const objType = imgNum !== null && pdfObjTypeByNum.has(imgNum) ? pdfObjTypeByNum.get(imgNum) : 'image';
            if (objType !== 'image') {
              pdfSmasksSkipped++;
              try { unlinkSync(full); } catch { /* ignore */ }
              continue;
            }
            pdfRealImageCount++;
            try {
              const extra = {
                sourceType: 'pdf',
                sourceOrigin: absInput,
                ...(pageNum && Number.isFinite(pageNum) ? { sourceSlideIndex: pageNum, sourceSlideNumbers: [pageNum] } : {}),
              };
              registerItem(inspectAssetFile(full, entry, extractDir, assets.length + 1, extra));
            } catch {
              // skip unreadable extracted image
            }
          }
        } catch (err) {
          pdfExtractionWarnings.push(`pdfimages_failed (${path.basename(absInput)}): ${err.message}`);
        }
      }
    } else if (existsSync(absInput) && statSync(absInput).isFile() && IMAGE_EXT_RE.test(absInput)) {
      try {
        registerItem(
          inspectAssetFile(absInput, path.basename(absInput), path.dirname(absInput), assets.length + 1, {
            sourceType: 'file',
            sourceOrigin: absInput,
          }),
        );
      } catch {
        // skip unreadable file
      }
    } else {
      const walk = (d) => {
        if (!existsSync(d)) return;
        for (const entry of readdirSync(d).sort()) {
          const full = path.join(d, entry);
          const st = statSync(full);
          if (st.isDirectory()) {
            if (!entry.startsWith('.')) walk(full);
          } else if (IMAGE_EXT_RE.test(entry)) {
            try {
              registerItem(
                inspectAssetFile(full, entry, absInput, assets.length + 1, {
                  sourceType: 'folder',
                  sourceOrigin: absInput,
                }),
              );
            } catch {
              // skip unreadable file
            }
          }
        }
      };
      walk(absInput);
    }
  }

  // ADR-058 (P1-1 Layer 2) + ADR-060: Auto-filter tiny PDF fragments, decorative rules & repeating corner badges,
  // and semantically tag repeating full-bleed PDF master backdrops as `assetRole: 'page_backdrop'` (kept usable for hero/bg, demoted on content slides).
  let pdfPageBackdropTagged = 0;
  if (pdfRealImageCount >= 8) {
    let maxPdfSlideSeen = 0;
    for (const a of assets) {
      if (a.sourceType !== 'pdf') continue;
      for (const sNum of a.sourceSlideNumbers || []) {
        if (Number(sNum) > maxPdfSlideSeen) maxPdfSlideSeen = Number(sNum);
      }
      if (Number(a.sourceSlideIndex || 0) > maxPdfSlideSeen) maxPdfSlideSeen = Number(a.sourceSlideIndex);
    }
    for (const a of assets) {
      if (a.sourceType !== 'pdf' || a.usable === false) continue;
      const w = Number(a.width || 0);
      const h = Number(a.height || 0);
      const maxDim = Math.max(w, h);
      const minDim = Math.min(w, h);
      const aspect = minDim > 0 ? maxDim / minDim : 999;
      const bytes = Number(a.bytes || 0);
      const appearances = Array.isArray(a.sourceSlideNumbers) ? a.sourceSlideNumbers.length : 1;
      const isTinyFragment = maxDim > 0 && (maxDim < 120 || minDim < 48);
      const isThinDecorBar = maxDim > 0 && aspect >= 6 && minDim < 100;
      const isMicroNoise = bytes > 0 && bytes < 2048 && maxDim > 0 && maxDim < 200;
      const isRepeatingCornerBadge = appearances >= 6 && minDim > 0 && minDim < 200;
      if (isTinyFragment || isThinDecorBar || isMicroNoise || isRepeatingCornerBadge) {
        a.usable = false;
        a.dropReason = 'pdf_auto_noise';
        pdfAutoNoiseFiltered++;
        continue;
      }
      const isRepeatingFullBleedBackdrop = appearances >= 5
        && (maxPdfSlideSeen <= 0 || (appearances / maxPdfSlideSeen) >= 0.3)
        && w >= 960
        && h >= 540
        && w > h
        && aspect >= 1.2
        && aspect <= 2.3;
      if (isRepeatingFullBleedBackdrop && !a.assetRole) {
        a.assetRole = 'page_backdrop';
        pdfPageBackdropTagged++;
      }
    }
  }

  let outlineWrittenPath = null;
  if (extractOutline && pptxOutlines.length > 0) {
    const targetOutlinePath = outlineOutPath
      ? path.resolve(outlineOutPath)
      : (effectiveOutPath ? path.join(path.dirname(path.resolve(effectiveOutPath)), 'prev_deck_outline.json') : path.resolve('YuanMouPPT/prev_deck_outline.json'));
    mkdirSync(path.dirname(targetOutlinePath), { recursive: true });
    writeFileSync(targetOutlinePath, JSON.stringify({
      schemaVersion: '2.3',
      outlines: pptxOutlines,
    }, null, 2), 'utf8');
    outlineWrittenPath = targetOutlinePath;
  }

  // ADR-058 (P1-1 Layer 3) + ADR-062 (P0-3): Build contact sheets from newly merged usable assets without overwriting prior sheets
  let contactSheets = [];
  const usableSheetAssets = effectiveMergePath && newlyAddedAssets.length > 0
    ? newlyAddedAssets.filter((a) => a.usable !== false)
    : assets.filter((a) => a.usable !== false);
  if (contactSheet && usableSheetAssets.length > 0) {
    const csDir = effectiveOutPath ? path.dirname(path.resolve(effectiveOutPath)) : path.resolve('YuanMouPPT');
    let startIndex = 1;
    if (effectiveMergePath && existsSync(csDir)) {
      let maxIdx = 0;
      for (const f of readdirSync(csDir)) {
        const m = f.match(/^asset_contact_sheet_(\d+)\.png$/i);
        if (m) maxIdx = Math.max(maxIdx, Number.parseInt(m[1], 10));
      }
      if (maxIdx > 0) startIndex = maxIdx + 1;
    }
    const sheetOpts = {
      ...(usableSheetAssets.length > 64 ? { cols: 5, rows: 5, cellW: 300, cellH: 200 } : {}),
      startIndex,
    };
    contactSheets = buildAssetContactSheets(usableSheetAssets, csDir, sheetOpts);
  }

  let assetsSummaryPath = null;
  if (effectiveOutPath || summaryOutPath) {
    const sumDir = effectiveOutPath ? path.dirname(path.resolve(effectiveOutPath)) : path.dirname(path.resolve(summaryOutPath));
    assetsSummaryPath = writeAssetsSummaryMarkdown(assets, sumDir, {
      duplicatesSkipped,
      corruptCount: corruptAssets.length,
      summaryOutPath,
    });
  }

  const summary = {
    schemaVersion: '2.3',
    scannedDir,
    ...(scannedSources.length > 1 ? { scannedSources } : {}),
    ...(extractedFromPptx.length === 1
      ? { extractedFromPptx: extractedFromPptx[0] }
      : extractedFromPptx.length > 1
        ? { extractedFromPptx }
        : {}),
    ...(extractedFromDocx.length === 1
      ? { extractedFromDocx: extractedFromDocx[0] }
      : extractedFromDocx.length > 1
        ? { extractedFromDocx }
        : {}),
    ...(extractedFromPdf.length === 1
      ? { extractedFromPdf: extractedFromPdf[0] }
      : extractedFromPdf.length > 1
        ? { extractedFromPdf }
        : {}),
    ...(pdfExtractionWarnings.length > 0 ? { pdfExtractionWarnings } : {}),
    ...(pdfSmasksSkipped > 0 ? { pdfSmasksSkipped } : {}),
    ...(pdfAutoNoiseFiltered > 0 ? { pdfAutoNoiseFiltered } : {}),
    totalCount: assets.length,
    usableCount: assets.filter((a) => a.usable !== false).length,
    ...(effectiveMergePath ? { mergedBaseCount, newlyAddedCount: newlyAddedAssets.length, newlyAddedIds: newlyAddedAssets.map((a) => a.id) } : {}),
    duplicatesSkipped,
    corruptCount: corruptAssets.length,
    ...(corruptAssets.length > 0 ? { corruptAssets } : {}),
    whiteBgProductCount: assets.filter((a) => a.white_bg_product).length,
    lowResWarnCount: assets.filter((a) => a.low_res_warn).length,
    ...(unsupportedMedia.length > 0 ? { unsupportedMediaCount: unsupportedMedia.length, unsupportedMedia } : {}),
    ...(outlineWrittenPath ? { outlinePath: outlineWrittenPath, pptxOutlines } : {}),
    ...(contactSheets.length > 0 ? { contactSheets } : {}),
    ...(assetsSummaryPath ? { assetsSummaryPath } : {}),
    countsByCategory: {
      landscape: assets.filter((a) => a.category === 'landscape').length,
      portrait: assets.filter((a) => a.category === 'portrait').length,
      square: assets.filter((a) => a.category === 'square').length,
      logo_cutout: assets.filter((a) => a.category === 'logo_cutout').length,
    },
    assets,
  };
  if (effectiveOutPath) {
    mkdirSync(path.dirname(path.resolve(effectiveOutPath)), { recursive: true });
    writeFileSync(effectiveOutPath, JSON.stringify(summary, null, 2), 'utf8');
  }
  return summary;
}

/**
 * ADR-036: Atomic visual screening CLI for M0 Intern (`deck_cli.mjs screen-assets`).
 * Marks specified asset IDs/filenames as `usable: false` (`--drop`) or `usable: true` (`--keep`),
 * updates `usableCount` & `countsByCategory`, and atomically regenerates `assets_summary.md` (zero inline `node -e`).
 */
export function runScreenAssets({
  manifestPath = 'YuanMouPPT/asset_manifest.json',
  drop = [],
  keep = [],
  demo = [],
  reason = null,
  note = null,
  notesJsonPath = null,
  notes = null,
  summaryOutPath = null,
}) {
  const absManifest = path.resolve(manifestPath);
  if (!existsSync(absManifest)) {
    throw new Error(`asset_manifest.json not found: ${absManifest}`);
  }
  const manifest = JSON.parse(readFileSync(absManifest, 'utf8'));
  const assets = Array.isArray(manifest.assets) ? manifest.assets : [];
  const parseList = (v) => (Array.isArray(v) ? v : String(v || '').split(','))
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const dropSet = new Set(parseList(drop).map((s) => s.toLowerCase()));
  const keepSet = new Set(parseList(keep).map((s) => s.toLowerCase()));
  const demoSet = new Set(parseList(demo).map((s) => s.toLowerCase()));

  // ADR-046 / ADR-057: Batch per-asset visual `sceneNote` / `sceneCategory` / `assetRole` annotation
  const normalizeRole = (r) => {
    const low = String(r || '').trim().toLowerCase();
    if (low === 'reference_demo' || low === 'demo' || low === 'case_demo') return 'reference_demo';
    if (low === 'brand_clean' || low === 'brand' || low === 'official') return 'brand_clean';
    return '';
  };
  const perAssetNotes = new Map();
  const registerNoteEntry = (rawKey, rawVal) => {
    const k = String(rawKey || '').trim().toLowerCase();
    if (!k) return;
    if (typeof rawVal === 'string') {
      const s = rawVal.trim();
      if (s) perAssetNotes.set(k, { sceneNote: s });
    } else if (rawVal && typeof rawVal === 'object') {
      const sn = String(rawVal.sceneNote ?? rawVal.note ?? '').trim();
      const sc = String(rawVal.sceneCategory ?? rawVal.category ?? '').trim();
      const ar = normalizeRole(rawVal.assetRole ?? rawVal.role ?? '');
      if (sn || sc || ar) perAssetNotes.set(k, { ...(sn ? { sceneNote: sn } : {}), ...(sc ? { sceneCategory: sc } : {}), ...(ar ? { assetRole: ar } : {}) });
    }
  };
  if (notesJsonPath) {
    const absNotes = path.resolve(notesJsonPath);
    if (!existsSync(absNotes)) throw new Error(`notes-json file not found: ${absNotes}`);
    const parsedNotes = JSON.parse(readFileSync(absNotes, 'utf8'));
    if (Array.isArray(parsedNotes)) {
      for (const item of parsedNotes) {
        if (item && typeof item === 'object') registerNoteEntry(item.id || item.filename, item);
      }
    } else if (parsedNotes && typeof parsedNotes === 'object') {
      for (const [k, v] of Object.entries(parsedNotes)) registerNoteEntry(k, v);
    }
  }
  if (typeof notes === 'string' && notes.trim()) {
    for (const seg of notes.split(/[;\n]+/)) {
      const eqIdx = seg.indexOf('=');
      if (eqIdx <= 0) continue;
      registerNoteEntry(seg.slice(0, eqIdx), seg.slice(eqIdx + 1));
    }
  }

  const dropped = [];
  const kept = [];
  const demos = [];
  const annotated = [];
  const matchedTokens = new Set();

  for (const a of assets) {
    const idLow = String(a.id || '').toLowerCase();
    const fnLow = String(a.filename || '').toLowerCase();
    const noteSpec = perAssetNotes.get(idLow) || perAssetNotes.get(fnLow) || null;
    if (dropSet.has(idLow) || dropSet.has(fnLow)) {
      a.usable = false;
      if (reason) a.dropReason = String(reason);
      dropped.push(a.id || a.filename);
      if (dropSet.has(idLow)) matchedTokens.add(idLow);
      if (dropSet.has(fnLow)) matchedTokens.add(fnLow);
    } else {
      if (demoSet.has(idLow) || demoSet.has(fnLow)) {
        a.usable = true;
        a.assetRole = 'reference_demo';
        delete a.dropReason;
        if (note) a.sceneNote = String(note);
        demos.push(a.id || a.filename);
        if (demoSet.has(idLow)) matchedTokens.add(idLow);
        if (demoSet.has(fnLow)) matchedTokens.add(fnLow);
      } else if (keepSet.has(idLow) || keepSet.has(fnLow)) {
        a.usable = true;
        if (!a.assetRole) a.assetRole = 'brand_clean';
        delete a.dropReason;
        if (note) a.sceneNote = String(note);
        kept.push(a.id || a.filename);
        if (keepSet.has(idLow)) matchedTokens.add(idLow);
        if (keepSet.has(fnLow)) matchedTokens.add(fnLow);
      }
      if (noteSpec) {
        if (noteSpec.sceneNote) a.sceneNote = noteSpec.sceneNote;
        if (noteSpec.sceneCategory) a.sceneCategory = noteSpec.sceneCategory;
        if (noteSpec.assetRole) {
          a.assetRole = noteSpec.assetRole;
          if (noteSpec.assetRole === 'reference_demo' && a.usable === false) {
            a.usable = true;
            delete a.dropReason;
          }
          if (noteSpec.assetRole === 'reference_demo' && !demos.includes(a.id || a.filename)) {
            demos.push(a.id || a.filename);
          }
        }
        annotated.push(a.id || a.filename);
        if (perAssetNotes.has(idLow)) matchedTokens.add(idLow);
        if (perAssetNotes.has(fnLow)) matchedTokens.add(fnLow);
      }
    }
  }

  const unmatched = [...dropSet, ...keepSet, ...demoSet, ...perAssetNotes.keys()].filter((t) => !matchedTokens.has(t));
  const usableAssets = assets.filter((a) => a.usable !== false);
  manifest.usableCount = usableAssets.length;
  manifest.referenceDemoCount = usableAssets.filter((a) => a.assetRole === 'reference_demo').length;
  manifest.countsByCategory = {
    landscape: usableAssets.filter((a) => a.category === 'landscape').length,
    portrait: usableAssets.filter((a) => a.category === 'portrait').length,
    square: usableAssets.filter((a) => a.category === 'square').length,
    logo_cutout: usableAssets.filter((a) => a.category === 'logo_cutout').length,
  };

  const outDir = path.dirname(absManifest);
  const assetsSummaryPath = writeAssetsSummaryMarkdown(assets, outDir, {
    duplicatesSkipped: manifest.duplicatesSkipped ?? 0,
    corruptCount: manifest.corruptCount ?? 0,
    summaryOutPath: summaryOutPath || manifest.assetsSummaryPath || null,
  });
  manifest.assetsSummaryPath = assetsSummaryPath;
  writeFileSync(absManifest, JSON.stringify(manifest, null, 2), 'utf8');

  return {
    ok: true,
    role: 'm0-asset-intake-intern',
    manifestPath: absManifest,
    assetsSummaryPath,
    totalCount: assets.length,
    usableCount: usableAssets.length,
    droppedCount: dropped.length,
    dropped,
    keptCount: kept.length,
    kept,
    ...(demos.length > 0 ? { demoCount: demos.length, demo: demos } : {}),
    ...(annotated.length > 0 ? { annotatedCount: annotated.length, annotated } : {}),
    ...(unmatched.length > 0 ? { unmatched } : {}),
  };
}
