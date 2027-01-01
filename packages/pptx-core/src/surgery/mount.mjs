/**
 * v2.1.0 Zero-File Frozen Mount & Single-Slide Capsule Edit Engine for Existing `.pptx`.
 *
 * Guarantees:
 *   - Mounting an existing `.pptx` keeps untouched slides 100% byte-identical.
 *   - Single-slide `checkout` + `applyCheckedOutSlidePatch` mutates ONLY that slide.
 *   - `insertSlideIntoMountedPackage` computes proportional canvas (`720 * cx / cy`),
 *     inherits neighbor `slideLayoutM.xml` & `<p:clrMap>`, clones dynamic `<a:fld type="slidenum">`,
 *     registers the new slide into `<p14:sectionLst>` when present, updates `docProps/app.xml`,
 *     and reports embedded-font fallback & `pageNumberAudit`.
 *   - OPC GC runs ONLY on explicit delete/clone or `{ runGc: true }` so untouched assets are never harmed.
 *
 * 100% browser-isomorphic: zero `node:*`, zero `Buffer`.
 */

import {
  parseXml,
  serializeXml,
  el,
  findChild,
  findAll,
  childElements,
  getTextContent,
  enforceChildOrder,
  cloneXml,
  XML_DECL,
} from '../xml/ast.mjs';
import { readZip, writeZip } from '../zip/zip.mjs';
import { emuToPx, pxToEmu } from '../units.mjs';
import { utf8Decode, utf8Encode, base64ToBytes, sha256Hex } from '../util/bytes.mjs';
import { computeImagePlacementAndCrop, inspectImageBytes } from '../media.mjs';
import {
  OOXML_NS,
  buildEmbeddedChartXlsx,
  buildChartXml,
  compileResolvedNodesToSpTreeChildren,
  fillEl,
} from '../backends/ooxml.mjs';
import {
  inspectPptxTemplate,
  patchShapeTextAst,
  patchTableCellTextAst,
  patchPicImageAst,
  patchChartXmlDataAst,
  patchSlideNotesAst,
  pruneUnreachableOpcParts,
} from './engine.mjs';

function resolveOpcTargetSafe(sourcePart, relTarget) {
  if (!relTarget || relTarget.startsWith('http://') || relTarget.startsWith('https://') || relTarget.startsWith('mailto:')) {
    return null;
  }
  let cleanTarget = relTarget.split('#')[0];
  try {
    cleanTarget = decodeURIComponent(cleanTarget);
  } catch {
    // preserve raw target
  }
  if (cleanTarget.startsWith('/')) return cleanTarget.slice(1);
  const baseParts = sourcePart.split('/').slice(0, -1);
  for (const seg of cleanTarget.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') baseParts.pop();
    else baseParts.push(seg);
  }
  return baseParts.join('/');
}

function relsPathForPart(partPath) {
  if (!partPath) return '_rels/.rels';
  const idx = partPath.lastIndexOf('/');
  if (idx === -1) return `_rels/${partPath}.rels`;
  return `${partPath.slice(0, idx)}/_rels/${partPath.slice(idx + 1)}.rels`;
}

function updateAppXmlSlideCount(files, slideCount) {
  const appBytes = files.get('docProps/app.xml');
  if (appBytes) {
    const doc = parseXml(utf8Decode(appBytes));
    if (doc.root) {
      let slidesEl = findAll(doc.root, 'Slides')[0];
      if (slidesEl) {
        slidesEl.children = [{ type: 'text', value: String(slideCount) }];
      } else {
        doc.root.children.push(el('Slides', {}, [String(slideCount)]));
      }
      files.set('docProps/app.xml', utf8Encode(serializeXml(doc)));
      return;
    }
  }
  const xml = `${XML_DECL}${serializeXml(
    el('Properties', { xmlns: OOXML_NS.ep, 'xmlns:vt': OOXML_NS.vt }, [
      el('Application', {}, ['Yuanmou PPTX Kit v1.0.0']),
      el('Slides', {}, [String(slideCount)]),
    ]),
  )}`;
  files.set('docProps/app.xml', utf8Encode(xml));
}

const EXT_TO_CONTENT_TYPE = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

function inferImageExtension(info, fallbackExt = '.png') {
  const ct = String(info?.contentType || '').toLowerCase();
  if (ct === 'image/jpeg' || ct === 'image/jpg') return 'jpg';
  if (ct === 'image/gif') return 'gif';
  if (ct === 'image/webp') return 'webp';
  if (ct === 'image/svg+xml') return 'svg';
  if (ct === 'image/png') return 'png';
  const clean = String(fallbackExt || 'png').replace(/^\./, '').toLowerCase();
  return EXT_TO_CONTENT_TYPE[clean] ? clean : 'png';
}

export function scaleOoxmlAstEmu(node, scale) {
  if (!node || typeof node !== 'object' || node.type !== 'element' || !Number.isFinite(scale) || Math.abs(scale - 1) < 1e-6) {
    return;
  }
  const scaleIntAttr = (attrName) => {
    if (node.attrs && node.attrs[attrName] !== undefined) {
      const n = Number(node.attrs[attrName]);
      if (Number.isFinite(n)) node.attrs[attrName] = String(Math.round(n * scale));
    }
  };
  switch (node.name) {
    case 'a:off':
    case 'a:chOff':
    case 'a:pt':
      scaleIntAttr('x');
      scaleIntAttr('y');
      break;
    case 'a:ext':
    case 'a:chExt':
      scaleIntAttr('cx');
      scaleIntAttr('cy');
      break;
    case 'a:ln':
    case 'a:lnL':
    case 'a:lnR':
    case 'a:lnT':
    case 'a:lnB':
    case 'a:gridCol':
      scaleIntAttr('w');
      break;
    case 'a:tr':
      scaleIntAttr('h');
      break;
    case 'a:path':
      scaleIntAttr('w');
      scaleIntAttr('h');
      break;
    case 'a:outerShdw':
      scaleIntAttr('blurRad');
      scaleIntAttr('dist');
      break;
    case 'a:bodyPr':
      scaleIntAttr('lIns');
      scaleIntAttr('tIns');
      scaleIntAttr('rIns');
      scaleIntAttr('bIns');
      break;
    case 'a:pPr':
      scaleIntAttr('marL');
      scaleIntAttr('indent');
      break;
    case 'a:rPr':
    case 'a:endParaRPr':
      scaleIntAttr('sz');
      scaleIntAttr('spc');
      break;
    default:
      break;
  }
  if (Array.isArray(node.children)) {
    for (const ch of node.children) scaleOoxmlAstEmu(ch, scale);
  }
}

function auditPageNumbers(files, slideParts) {
  let dynamicSlideNumCount = 0;
  let staticNumberCount = 0;
  for (const part of slideParts) {
    const bytes = files.get(part);
    if (!bytes) continue;
    const doc = parseXml(utf8Decode(bytes));
    if (!doc.root) continue;
    const flds = findAll(doc.root, 'a:fld').filter((f) => String(f.attrs.type || '').toLowerCase() === 'slidenum');
    if (flds.length > 0) dynamicSlideNumCount++;
    else {
      // Check small corner shapes containing purely numeric 1-3 digit text
      for (const sp of findAll(doc.root, 'p:sp')) {
        const tx = findChild(sp, 'p:txBody');
        if (!tx) continue;
        const txt = findAll(tx, 'a:t').map((t) => getTextContent(t)).join('').trim();
        if (/^\d{1,3}$/.test(txt)) {
          staticNumberCount++;
          break;
        }
      }
    }
  }
  return {
    hasDynamicSlideNum: dynamicSlideNumCount > 0,
    dynamicSlideNumCount,
    staticNumberCount,
  };
}

/**
 * Mount an existing `.pptx` `Uint8Array` into a zero-mutation frozen package state.
 */
export async function mountPptxToCapsules(pptxBytes) {
  const files = await readZip(pptxBytes);
  const meta = await inspectPptxTemplate(pptxBytes);
  const presBytes = files.get('ppt/presentation.xml');
  const presRelsBytes = files.get('ppt/_rels/presentation.xml.rels');
  if (!presBytes || !presRelsBytes) throw new Error('Invalid PPTX: missing presentation.xml or rels');

  const presDoc = parseXml(utf8Decode(presBytes));
  const presRelsDoc = parseXml(utf8Decode(presRelsBytes));
  const sldSz = findAll(presDoc.root, 'p:sldSz')[0];
  const widthEmu = sldSz ? Number(sldSz.attrs.cx) : pxToEmu(1280);
  const heightEmu = sldSz ? Number(sldSz.attrs.cy) : pxToEmu(720);
  const proportionalWidthPx = heightEmu > 0 ? Math.round((720 * widthEmu) / heightEmu) : 1280;

  const relById = new Map(findAll(presRelsDoc.root, 'Relationship').map((r) => [r.attrs.Id, r]));
  const sldIds = findAll(presDoc.root, 'p:sldId');

  const slideOrder = [];
  for (let i = 0; i < sldIds.length; i++) {
    const sNode = sldIds[i];
    const rId = sNode.attrs['r:id'];
    const rel = relById.get(rId);
    const slidePart = rel ? resolveOpcTargetSafe('ppt/presentation.xml', rel.attrs.Target) : null;
    if (!slidePart) continue;
    slideOrder.push({
      pageId: `p${String(i + 1).padStart(2, '0')}`,
      slideIndex: i + 1,
      slidePart,
      sldId: String(sNode.attrs.id),
      presRelId: rId,
      dirty: false,
      checkedOut: false,
    });
  }

  // Detect embedded fonts
  const embeddedFonts = [];
  for (const name of files.keys()) {
    if (name.startsWith('ppt/fonts/') && name.endsWith('.fntdata')) {
      embeddedFonts.push(name);
    }
  }

  const pageNumberAudit = auditPageNumbers(files, slideOrder.map((s) => s.slidePart));

  return {
    files,
    meta,
    canvas: {
      widthPx: meta.widthPx,
      heightPx: meta.heightPx,
      widthEmu,
      heightEmu,
      proportionalWidthPx,
      proportionalHeightPx: 720,
    },
    slideOrder,
    embeddedFonts,
    needsFontFallback: embeddedFonts.length > 0,
    pageNumberAudit,
    totalCommentsCount: meta.totalCommentsCount || 0,
    hiddenSlides: meta.hiddenSlides || [],
    needsGc: false,
  };
}

function findMountedEntry(mounted, pageIdOrIndex) {
  if (typeof pageIdOrIndex === 'number') {
    return mounted.slideOrder[pageIdOrIndex - 1] || null;
  }
  const byId = mounted.slideOrder.find((s) => s.pageId === pageIdOrIndex);
  if (byId) return byId;
  const num = Number(pageIdOrIndex);
  if (Number.isInteger(num) && num >= 1) return mounted.slideOrder[num - 1] || null;
  return null;
}

/**
 * Checkout a single slide from a mounted package without touching any other slide.
 */
export function checkoutMountedSlide(mounted, pageIdOrIndex) {
  const entry = findMountedEntry(mounted, pageIdOrIndex);
  if (!entry) throw new Error(`Slide not found in mounted package: ${pageIdOrIndex}`);
  entry.checkedOut = true;
  const slideMeta = mounted.meta.slides.find((s) => s.partPath === entry.slidePart) || {
    textAnchors: [],
    tableAnchors: [],
    imageAnchors: [],
    comments: [],
    hidden: false,
  };
  const slideXmlBytes = mounted.files.get(entry.slidePart);
  return {
    pageId: entry.pageId,
    slideIndex: entry.slideIndex,
    slidePart: entry.slidePart,
    hidden: Boolean(slideMeta.hidden),
    comments: slideMeta.comments || [],
    slideXml: slideXmlBytes ? utf8Decode(slideXmlBytes) : '',
    textAnchors: slideMeta.textAnchors || [],
    tableAnchors: slideMeta.tableAnchors || [],
    imageAnchors: slideMeta.imageAnchors || [],
  };
}

/**
 * Apply targeted edits to a single checked-out slide inside the mounted package.
 * All other slides remain 100% byte-identical.
 */
export async function applyCheckedOutSlidePatch(mounted, pageIdOrIndex, patch = {}, imageBytesMap = new Map()) {
  const entry = findMountedEntry(mounted, pageIdOrIndex);
  if (!entry) throw new Error(`Slide not found in mounted package: ${pageIdOrIndex}`);
  const slideXmlBytes = mounted.files.get(entry.slidePart);
  if (!slideXmlBytes) throw new Error(`Missing slide part: ${entry.slidePart}`);

  const doc = parseXml(utf8Decode(slideXmlBytes));
  let mutated = false;
  const report = { pageId: entry.pageId, textPatched: 0, tableCellsPatched: 0, imagesSwapped: 0, chartsPatched: 0, notesPatched: false };

  for (const tp of patch.textPatches || []) {
    for (const sp of findAll(doc.root, 'p:sp')) {
      const cNvPr = findAll(sp, 'p:cNvPr')[0];
      if (cNvPr && (cNvPr.attrs.id === String(tp.targetId) || cNvPr.attrs.name === String(tp.targetId))) {
        if (patchShapeTextAst(sp, tp.paragraphs)) {
          report.textPatched++;
          mutated = true;
        }
        break;
      }
    }
  }

  for (const tblPatch of patch.tablePatches || []) {
    for (const gf of findAll(doc.root, 'p:graphicFrame')) {
      const cNvPr = findAll(gf, 'p:cNvPr')[0];
      if (!cNvPr || (cNvPr.attrs.id !== String(tblPatch.targetId) && cNvPr.attrs.name !== String(tblPatch.targetId))) continue;
      const tbl = findAll(gf, 'a:tbl')[0];
      if (tbl && patchTableCellTextAst(tbl, tblPatch.row, tblPatch.col, tblPatch.paragraphs)) {
        report.tableCellsPatched++;
        mutated = true;
      }
      break;
    }
  }

  let maxMediaNum = 0;
  for (const name of mounted.files.keys()) {
    const m = name.match(/^ppt\/media\/.*?(\d+)\.[^.]+$/);
    if (m) maxMediaNum = Math.max(maxMediaNum, Number(m[1]));
  }
  const ctBytesForMedia = mounted.files.get('[Content_Types].xml');
  const ctDocForMedia = ctBytesForMedia ? parseXml(utf8Decode(ctBytesForMedia)) : null;
  let ctDirty = false;
  for (const ip of patch.imagePatches || []) {
    const imgBytes = imageBytesMap.get(ip.imageKey || ip.src);
    if (!imgBytes) continue;
    for (const pic of findAll(doc.root, 'p:pic')) {
      const cNvPr = findAll(pic, 'p:cNvPr')[0];
      if (!cNvPr || (cNvPr.attrs.id !== String(ip.targetId) && cNvPr.attrs.name !== String(ip.targetId))) continue;
      const info = inspectImageBytes(imgBytes, ip.ext || '.png');
      const ext = inferImageExtension(info, ip.ext || '.png');
      const contentType = info.contentType || EXT_TO_CONTENT_TYPE[ext] || 'image/png';
      const newMediaName = `media${++maxMediaNum}.${ext}`;
      const newMediaPart = `ppt/media/${newMediaName}`;
      mounted.files.set(newMediaPart, imgBytes);
      if (ctDocForMedia && !findAll(ctDocForMedia.root, 'Default').some((d) => String(d.attrs.Extension || '').toLowerCase() === ext)) {
        ctDocForMedia.root.children.unshift(el('Default', { Extension: ext, ContentType: contentType }));
        ctDirty = true;
      }

      const sRelsPath = relsPathForPart(entry.slidePart);
      const sRelsDoc = mounted.files.has(sRelsPath)
        ? parseXml(utf8Decode(mounted.files.get(sRelsPath)))
        : parseXml(`${XML_DECL}<Relationships xmlns="${OOXML_NS.rel}"/>`);
      const maxR = findAll(sRelsDoc.root, 'Relationship').reduce((m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0), 0);
      const newRId = `rId${maxR + 1}`;
      sRelsDoc.root.children.push(
        el('Relationship', {
          Id: newRId,
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
          Target: `../media/${newMediaName}`,
        }),
      );
      mounted.files.set(sRelsPath, utf8Encode(serializeXml(sRelsDoc)));

      const xfrm = findAll(pic, 'a:xfrm')[0];
      const extEl = xfrm ? findChild(xfrm, 'a:ext') : null;
      const frameW = extEl ? emuToPx(Number(extEl.attrs.cx)) : info.width;
      const frameH = extEl ? emuToPx(Number(extEl.attrs.cy)) : info.height;
      const placement = computeImagePlacementAndCrop({
        sourceWidth: info.width,
        sourceHeight: info.height,
        frame: { x: 0, y: 0, w: frameW, h: frameH },
        fit: ip.fit || 'cover',
      });
      patchPicImageAst(pic, newRId, ip.preserveMask !== false, { srcRect: placement.srcRect });
      report.imagesSwapped++;
      mutated = true;
      break;
    }
  }

  for (const cp of patch.chartPatches || []) {
    const sRelsBytes = mounted.files.get(relsPathForPart(entry.slidePart));
    if (!sRelsBytes) continue;
    const sRelsDoc = parseXml(utf8Decode(sRelsBytes));
    const chartRels = findAll(sRelsDoc.root, 'Relationship').filter((r) => r.attrs.Type?.endsWith('/chart'));
    const targetRel = chartRels[cp.chartIndex || 0];
    if (!targetRel) continue;
    const chartPart = resolveOpcTargetSafe(entry.slidePart, targetRel.attrs.Target);
    if (!chartPart || !mounted.files.has(chartPart)) continue;
    const updated = patchChartXmlDataAst(mounted.files.get(chartPart), cp);
    if (updated) {
      mounted.files.set(chartPart, updated);
      // Dual-write linked embedded ppt/embeddings/*.xlsx workbook so PowerPoint 'Edit Data' stays 100% synced
      const cRelsPath = relsPathForPart(chartPart);
      const cRelsBytes = mounted.files.get(cRelsPath);
      if (cRelsBytes) {
        const cRelsDoc = parseXml(utf8Decode(cRelsBytes));
        const pkgRel = findAll(cRelsDoc.root, 'Relationship').find(
          (r) => r.attrs.Type?.endsWith('/package') || String(r.attrs.Target || '').toLowerCase().endsWith('.xlsx'),
        );
        if (pkgRel?.attrs?.Target) {
          const xlsxPart = resolveOpcTargetSafe(chartPart, pkgRel.attrs.Target);
          if (xlsxPart) {
            const updChartDoc = parseXml(utf8Decode(updated));
            const serEls = findAll(updChartDoc.root, 'c:ser');
            let finalCategories = Array.isArray(cp.categories) ? cp.categories.map(String) : [];
            if (finalCategories.length === 0 && serEls[0]) {
              const catCache = findAll(serEls[0], 'c:cat')[0];
              if (catCache) {
                finalCategories = findAll(catCache, 'c:pt').map((pt) => {
                  const vEl = findChild(pt, 'c:v');
                  return vEl ? getTextContent(vEl) : '';
                });
              }
            }
            const finalSeries = serEls.map((serEl, sIdx) => {
              const txEl = findChild(serEl, 'c:tx');
              const txV = txEl ? findAll(txEl, 'c:v')[0] : null;
              const sName = cp.series?.[sIdx]?.name ?? (txV ? getTextContent(txV) : `Series ${sIdx + 1}`);
              const valEl = findChild(serEl, 'c:val');
              const vals = valEl
                ? findAll(valEl, 'c:pt').map((pt) => {
                    const vEl = findChild(pt, 'c:v');
                    const raw = vEl ? getTextContent(vEl) : '0';
                    const n = Number(raw);
                    return Number.isFinite(n) ? n : 0;
                  })
                : (cp.series?.[sIdx]?.values || []);
              return { name: String(sName), values: vals };
            });
            if (finalSeries.length > 0 || finalCategories.length > 0) {
              mounted.files.set(xlsxPart, await buildEmbeddedChartXlsx({ categories: finalCategories, series: finalSeries }));
              report.embeddedXlsxSynced = (report.embeddedXlsxSynced || 0) + 1;
            }
          }
        }
      }
      report.chartsPatched++;
      mutated = true;
    }
  }

  if (typeof patch.notes === 'string') {
    if (patchSlideNotesAst(mounted.files, entry.slidePart, patch.notes)) {
      report.notesPatched = true;
      mutated = true;
    }
  }

  if (ctDirty && ctDocForMedia) {
    mounted.files.set('[Content_Types].xml', utf8Encode(serializeXml(ctDocForMedia)));
  }
  if (mutated) {
    mounted.files.set(entry.slidePart, utf8Encode(serializeXml(doc)));
    entry.dirty = true;
  }
  return report;
}

/**
 * Insert a newly compiled `ResolvedSlide` into a mounted `.pptx` package at `atIndex` (1-based)
 * or after `afterPageId` (or at end if both omitted). Scales compiled EMU/font coordinates to match
 * `mounted.canvas.heightEmu`, inherits neighbor `slideLayoutM.xml`, clones dynamic `<a:fld type="slidenum">`,
 * registers in `<p14:sectionLst>` when present, and updates `docProps/app.xml`.
 */
export async function insertSlideIntoMountedPackage(
  mounted,
  { atIndex = null, afterPageId = null, pageId = null, resolvedSlide, mediaAssets = new Map(), sectionName = null } = {},
) {
  const files = mounted.files;
  const presDoc = parseXml(utf8Decode(files.get('ppt/presentation.xml')));
  const presRelsDoc = parseXml(utf8Decode(files.get('ppt/_rels/presentation.xml.rels')));
  const ctDoc = parseXml(utf8Decode(files.get('[Content_Types].xml')));
  const sldIdLst = findAll(presDoc.root, 'p:sldIdLst')[0];

  // Determine insertion position & neighbor slide
  let insertIdx = mounted.slideOrder.length;
  if (atIndex !== null && atIndex !== undefined) {
    const n = Number(atIndex);
    if (!Number.isInteger(n) || n < 1 || n > mounted.slideOrder.length + 1) {
      throw new Error(`INVALID_AT_INDEX: --at ${atIndex} out of bounds (1..${mounted.slideOrder.length + 1})`);
    }
    insertIdx = n - 1;
  } else if (afterPageId !== null && afterPageId !== undefined) {
    const foundIdx = mounted.slideOrder.findIndex((s) => s.pageId === afterPageId || s.slideIndex === Number(afterPageId));
    if (foundIdx < 0) {
      throw new Error(`AFTER_PAGE_NOT_FOUND: target slide "${afterPageId}" does not exist in mounted package`);
    }
    insertIdx = foundIdx + 1;
  }
  const neighbor = mounted.slideOrder[Math.max(0, insertIdx - 1)] || mounted.slideOrder[0] || null;

  // Inherit neighbor slideLayout target & optional dynamic slidenum shape
  let layoutTarget = '../slideLayouts/slideLayout1.xml';
  let clonedSlideNumSp = null;
  if (neighbor) {
    const nRelsBytes = files.get(relsPathForPart(neighbor.slidePart));
    if (nRelsBytes) {
      const nRelsDoc = parseXml(utf8Decode(nRelsBytes));
      const layRel = findAll(nRelsDoc.root, 'Relationship').find((r) => r.attrs.Type?.endsWith('/slideLayout'));
      if (layRel?.attrs?.Target) layoutTarget = layRel.attrs.Target;
    }
    const nXmlBytes = files.get(neighbor.slidePart);
    if (nXmlBytes) {
      const nDoc = parseXml(utf8Decode(nXmlBytes));
      for (const sp of findAll(nDoc.root, 'p:sp')) {
        const fld = findAll(sp, 'a:fld').find((f) => String(f.attrs.type || '').toLowerCase() === 'slidenum');
        if (fld) {
          clonedSlideNumSp = cloneXml(sp);
          break;
        }
      }
    }
  }

  let nextSlideNum = 1;
  let nextMediaNum = 1;
  let nextChartNum = 1;
  for (const name of files.keys()) {
    let m = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
    if (m) nextSlideNum = Math.max(nextSlideNum, Number(m[1]) + 1);
    m = name.match(/^ppt\/media\/media(\d+)\./);
    if (m) nextMediaNum = Math.max(nextMediaNum, Number(m[1]) + 1);
    m = name.match(/^ppt\/charts\/chart(\d+)\.xml$/);
    if (m) nextChartNum = Math.max(nextChartNum, Number(m[1]) + 1);
  }

  const ensureCtDefault = (ext, contentType) => {
    const clean = ext.replace(/^\./, '').toLowerCase();
    if (!findAll(ctDoc.root, 'Default').some((d) => String(d.attrs.Extension || '').toLowerCase() === clean)) {
      ctDoc.root.children.unshift(el('Default', { Extension: clean, ContentType: contentType }));
    }
  };
  const ensureCtOverride = (partName, contentType) => {
    const norm = partName.startsWith('/') ? partName : `/${partName}`;
    if (!findAll(ctDoc.root, 'Override').some((o) => o.attrs.PartName === norm)) {
      ctDoc.root.children.push(el('Override', { PartName: norm, ContentType: contentType }));
    }
  };

  const mediaByHash = new Map();
  for (const asset of mediaAssets.values()) {
    if (asset?.hash && asset?.bytes) mediaByHash.set(asset.hash, asset);
  }
  const mediaPartByHash = new Map();
  const ensureMediaPart = (hash) => {
    if (mediaPartByHash.has(hash)) return mediaPartByHash.get(hash);
    const asset = mediaByHash.get(hash);
    if (!asset) return null;
    const ext = (asset.ext || '.png').replace(/^\./, '');
    ensureCtDefault(ext, asset.contentType || 'image/png');
    const partPath = `ppt/media/media${nextMediaNum++}.${ext}`;
    files.set(partPath, asset.bytes);
    mediaPartByHash.set(hash, partPath);
    return partPath;
  };
  const allocChartPart = async (chartNode) => {
    const cNum = nextChartNum++;
    const chartPart = `ppt/charts/chart${cNum}.xml`;
    const xlsxPart = `ppt/embeddings/chart${cNum}.xlsx`;
    files.set(xlsxPart, await buildEmbeddedChartXlsx(chartNode));
    files.set(chartPart, utf8Encode(buildChartXml(chartNode, 'rId1')));
    files.set(
      `ppt/charts/_rels/chart${cNum}.xml.rels`,
      utf8Encode(`${XML_DECL}${serializeXml(el('Relationships', { xmlns: OOXML_NS.rel }, [el('Relationship', { Id: 'rId1', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package', Target: `../embeddings/chart${cNum}.xlsx` })]))}`),
    );
    ensureCtDefault('xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    ensureCtOverride(chartPart, 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml');
    return `../charts/chart${cNum}.xml`;
  };

  const slideRelItems = [
    el('Relationship', {
      Id: 'rId1',
      Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
      Target: layoutTarget,
    }),
  ];
  const shapeIdCounter = { value: 2 };
  const relIdCounter = { value: 2 };
  const compiledNodes = await compileResolvedNodesToSpTreeChildren({
    nodes: resolvedSlide?.nodes || [],
    shapeIdCounter,
    relIdCounter,
    slideRelItems,
    ensureMediaPart,
    allocChartPart,
  });

  const hostHeightEmu = mounted.canvas?.heightEmu || 6858000;
  const emuScale = hostHeightEmu / 6858000;
  if (Math.abs(emuScale - 1) > 1e-4) {
    for (const n of compiledNodes) scaleOoxmlAstEmu(n, emuScale);
  }

  if (clonedSlideNumSp) {
    const cNvPr = findAll(clonedSlideNumSp, 'p:cNvPr')[0];
    if (cNvPr) cNvPr.attrs.id = String(shapeIdCounter.value++);
    compiledNodes.push(clonedSlideNumSp);
  }

  const spTree = el('p:spTree', {}, [
    el('p:nvGrpSpPr', {}, [el('p:cNvPr', { id: '1', name: '' }), el('p:cNvGrpSpPr'), el('p:nvPr')]),
    el('p:grpSpPr', {}, [
      el('a:xfrm', {}, [
        el('a:off', { x: '0', y: '0' }),
        el('a:ext', { cx: '0', cy: '0' }),
        el('a:chOff', { x: '0', y: '0' }),
        el('a:chExt', { cx: '0', cy: '0' }),
      ]),
    ]),
    ...compiledNodes,
  ]);
  const sldRoot = el('p:sld', { 'xmlns:a': OOXML_NS.a, 'xmlns:r': OOXML_NS.r, 'xmlns:p': OOXML_NS.p }, [
    el('p:cSld', {}, [
      ...(resolvedSlide?.background?.kind === 'none' ? [] : [el('p:bg', {}, [el('p:bgPr', {}, [fillEl(resolvedSlide?.background), el('a:effectLst')])])]),
      spTree,
    ]),
    el('p:clrMapOvr', {}, [el('a:masterClrMapping')]),
  ]);
  enforceChildOrder(sldRoot);

  const newSlidePart = `ppt/slides/slide${nextSlideNum}.xml`;
  files.set(newSlidePart, utf8Encode(`${XML_DECL}${serializeXml(sldRoot)}`));
  files.set(relsPathForPart(newSlidePart), utf8Encode(`${XML_DECL}${serializeXml(el('Relationships', { xmlns: OOXML_NS.rel }, slideRelItems))}`));
  ensureCtOverride(newSlidePart, 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml');

  // Register in presentation.xml + presentation.xml.rels
  const existingRels = findAll(presRelsDoc.root, 'Relationship');
  const maxRelNum = existingRels.reduce((m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0), 0);
  const presRId = `rId${maxRelNum + 1}`;
  presRelsDoc.root.children.push(
    el('Relationship', {
      Id: presRId,
      Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
      Target: `slides/slide${nextSlideNum}.xml`,
    }),
  );

  const existingSldIdEls = childElements(sldIdLst, 'p:sldId');
  const maxSldId = existingSldIdEls.reduce((m, s) => Math.max(m, Number(s.attrs.id) || 255), 255);
  const newSldIdStr = String(maxSldId + 1);
  const newSldIdEl = el('p:sldId', { id: newSldIdStr, 'r:id': presRId });
  sldIdLst.children.splice(insertIdx, 0, newSldIdEl);

  // Register into <p14:sectionLst> if present in presentation.xml
  const sections = findAll(presDoc.root, 'p14:section');
  if (sections.length > 0) {
    let targetSec = sectionName ? sections.find((s) => s.attrs.name === sectionName) : null;
    if (!targetSec && neighbor) {
      targetSec = sections.find((s) => findAll(s, 'p14:sldId').some((idEl) => idEl.attrs.id === neighbor.sldId));
    }
    if (!targetSec) targetSec = sections[sections.length - 1];
    const secIdLst = findChild(targetSec, 'p14:sldIdLst');
    if (secIdLst) {
      const nIdx = neighbor ? secIdLst.children.findIndex((c) => c.type === 'element' && c.attrs?.id === neighbor.sldId) : -1;
      const newSecRef = el('p14:sldId', { id: newSldIdStr });
      if (nIdx >= 0) secIdLst.children.splice(nIdx + 1, 0, newSecRef);
      else secIdLst.children.push(newSecRef);
    }
  }

  files.set('ppt/presentation.xml', utf8Encode(serializeXml(presDoc)));
  files.set('ppt/_rels/presentation.xml.rels', utf8Encode(serializeXml(presRelsDoc)));
  files.set('[Content_Types].xml', utf8Encode(serializeXml(ctDoc)));

  const assignedPageId = pageId || `p_ins_${nextSlideNum}`;
  mounted.slideOrder.splice(insertIdx, 0, {
    pageId: assignedPageId,
    slideIndex: insertIdx + 1,
    slidePart: newSlidePart,
    sldId: newSldIdStr,
    presRelId: presRId,
    dirty: true,
    checkedOut: false,
  });
  mounted.slideOrder.forEach((s, i) => { s.slideIndex = i + 1; });
  updateAppXmlSlideCount(files, mounted.slideOrder.length);
  mounted.pageNumberAudit = auditPageNumbers(files, mounted.slideOrder.map((s) => s.slidePart));

  return {
    pageId: assignedPageId,
    slideIndex: insertIdx + 1,
    slidePart: newSlidePart,
    inheritedLayout: layoutTarget,
    clonedDynamicSlideNum: Boolean(clonedSlideNumSp),
    pageNumberAudit: mounted.pageNumberAudit,
  };
}

/**
 * Remove a slide from a mounted package (marks `needsGc = true` so orphaned parts are pruned on pack).
 */
export function removeSlideFromMountedPackage(mounted, pageIdOrIndex) {
  const entry = findMountedEntry(mounted, pageIdOrIndex);
  if (!entry) throw new Error(`Slide not found in mounted package: ${pageIdOrIndex}`);
  const files = mounted.files;
  const presDoc = parseXml(utf8Decode(files.get('ppt/presentation.xml')));
  const presRelsDoc = parseXml(utf8Decode(files.get('ppt/_rels/presentation.xml.rels')));
  const sldIdLst = findAll(presDoc.root, 'p:sldIdLst')[0];

  sldIdLst.children = sldIdLst.children.filter((c) => !(c.type === 'element' && c.attrs?.id === entry.sldId));
  presRelsDoc.root.children = presRelsDoc.root.children.filter((c) => !(c.type === 'element' && c.attrs?.Id === entry.presRelId));

  for (const sec of findAll(presDoc.root, 'p14:section')) {
    const lst = findChild(sec, 'p14:sldIdLst');
    if (lst) lst.children = lst.children.filter((c) => !(c.type === 'element' && c.attrs?.id === entry.sldId));
  }

  mounted.slideOrder = mounted.slideOrder.filter((s) => s.pageId !== entry.pageId);
  mounted.slideOrder.forEach((s, i) => { s.slideIndex = i + 1; });
  mounted.needsGc = true;

  files.set('ppt/presentation.xml', utf8Encode(serializeXml(presDoc)));
  files.set('ppt/_rels/presentation.xml.rels', utf8Encode(serializeXml(presRelsDoc)));
  updateAppXmlSlideCount(files, mounted.slideOrder.length);
  mounted.pageNumberAudit = auditPageNumbers(files, mounted.slideOrder.map((s) => s.slidePart));

  return { removedPageId: entry.pageId, remainingCount: mounted.slideOrder.length, pageNumberAudit: mounted.pageNumberAudit };
}

/**
 * Move a slide to a new 1-based position inside a mounted package (syncing `<p14:sectionLst>`).
 */
export function moveSlideInMountedPackage(mounted, pageIdOrIndex, targetOneBasedIndex) {
  const entry = findMountedEntry(mounted, pageIdOrIndex);
  if (!entry) throw new Error(`Slide not found in mounted package: ${pageIdOrIndex}`);
  const fromIdx = mounted.slideOrder.findIndex((s) => s.pageId === entry.pageId);
  const toIdx = Math.max(0, Math.min(mounted.slideOrder.length - 1, Number(targetOneBasedIndex) - 1));

  const [moved] = mounted.slideOrder.splice(fromIdx, 1);
  mounted.slideOrder.splice(toIdx, 0, moved);
  mounted.slideOrder.forEach((s, i) => { s.slideIndex = i + 1; });

  const presDoc = parseXml(utf8Decode(mounted.files.get('ppt/presentation.xml')));
  const sldIdLst = findAll(presDoc.root, 'p:sldIdLst')[0];
  const nodeById = new Map(childElements(sldIdLst, 'p:sldId').map((n) => [n.attrs.id, n]));
  sldIdLst.children = mounted.slideOrder.map((s) => nodeById.get(s.sldId)).filter(Boolean);

  const sections = findAll(presDoc.root, 'p14:section');
  if (sections.length > 0) {
    const orderRank = new Map(mounted.slideOrder.map((s, idx) => [s.sldId, idx]));
    const anchorNeighbor = mounted.slideOrder[toIdx > 0 ? toIdx - 1 : Math.min(1, mounted.slideOrder.length - 1)];
    let targetSec = null;
    for (const sec of sections) {
      const lst = findChild(sec, 'p14:sldIdLst');
      if (!lst) continue;
      if (anchorNeighbor && childElements(lst, 'p14:sldId').some((n) => n.attrs.id === anchorNeighbor.sldId)) {
        targetSec = sec;
      }
      lst.children = lst.children.filter((c) => !(c.type === 'element' && c.attrs?.id === moved.sldId));
    }
    if (!targetSec) targetSec = sections[0];
    const targetLst = findChild(targetSec, 'p14:sldIdLst');
    if (targetLst) {
      targetLst.children.push(el('p14:sldId', { id: moved.sldId }));
    }
    for (const sec of sections) {
      const lst = findChild(sec, 'p14:sldIdLst');
      if (!lst) continue;
      lst.children = childElements(lst, 'p14:sldId').sort(
        (a, b) => (orderRank.get(a.attrs.id) ?? 999999) - (orderRank.get(b.attrs.id) ?? 999999),
      );
    }
  }

  mounted.files.set('ppt/presentation.xml', utf8Encode(serializeXml(presDoc)));
  mounted.pageNumberAudit = auditPageNumbers(mounted.files, mounted.slideOrder.map((s) => s.slidePart));

  return { pageId: entry.pageId, newSlideIndex: toIdx + 1, pageNumberAudit: mounted.pageNumberAudit };
}

/**
 * Extract a single slide from a mounted `.pptx` package as a standalone 1-slide micro-PPTX
 * `Uint8Array`, keeping only its referenced slideLayout / slideMaster / theme / media / charts.
 * 100% browser-isomorphic (zero `node:*`, zero `Buffer`).
 */
export async function extractSingleMountedSlideMicroPptx(mounted, pageIdOrIndex) {
  const entry = findMountedEntry(mounted, pageIdOrIndex);
  if (!entry) throw new Error(`Slide not found in mounted package: ${pageIdOrIndex}`);

  const clonedFiles = new Map();
  for (const [k, v] of mounted.files.entries()) {
    clonedFiles.set(k, v);
  }

  const presDoc = parseXml(utf8Decode(clonedFiles.get('ppt/presentation.xml')));
  const presRelsDoc = parseXml(utf8Decode(clonedFiles.get('ppt/_rels/presentation.xml.rels')));
  const sldIdLst = findAll(presDoc.root, 'p:sldIdLst')[0];
  if (sldIdLst) {
    sldIdLst.children = childElements(sldIdLst, 'p:sldId').filter((c) => c.attrs?.id === entry.sldId);
  }
  for (const sec of findAll(presDoc.root, 'p14:section')) {
    const lst = findChild(sec, 'p14:sldIdLst');
    if (lst) lst.children = childElements(lst, 'p14:sldId').filter((c) => c.attrs?.id === entry.sldId);
  }
  presRelsDoc.root.children = presRelsDoc.root.children.filter((c) => {
    if (c.type !== 'element') return false;
    if (c.attrs?.Type?.endsWith('/slide')) return c.attrs.Id === entry.presRelId;
    return true;
  });

  clonedFiles.set('ppt/presentation.xml', utf8Encode(serializeXml(presDoc)));
  clonedFiles.set('ppt/_rels/presentation.xml.rels', utf8Encode(serializeXml(presRelsDoc)));
  updateAppXmlSlideCount(clonedFiles, 1);
  pruneUnreachableOpcParts(clonedFiles);

  return writeZip(clonedFiles);
}

/**
 * v2.2.0: Inject a compact bottom-right Appendix badge (`A-01`, `A-02`...) into a slide AST.
 */
export function injectAppendixBadgeAst(slideDoc, badgeText, emuScale = 1) {
  const spTree = findAll(slideDoc.root, 'p:spTree')[0];
  if (!spTree) return false;
  let maxId = 1;
  for (const cNvPr of findAll(spTree, 'p:cNvPr')) {
    const n = Number(cNvPr.attrs.id);
    if (Number.isInteger(n) && n > maxId) maxId = n;
  }
  const badgeSp = el('p:sp', {}, [
    el('p:nvSpPr', {}, [
      el('p:cNvPr', { id: String(maxId + 1), name: `AppendixBadge_${badgeText}` }),
      el('p:cNvSpPr'),
      el('p:nvPr'),
    ]),
    el('p:spPr', {}, [
      el('a:xfrm', {}, [
        el('a:off', { x: String(pxToEmu(1188)), y: String(pxToEmu(684)) }),
        el('a:ext', { cx: String(pxToEmu(52)), cy: String(pxToEmu(20)) }),
      ]),
      el('a:prstGeom', { prst: 'roundRect' }, [el('a:avLst', {}, [el('a:gd', { name: 'adj', fmla: 'val 50000' })])]),
      el('a:solidFill', {}, [el('a:srgbClr', { val: 'E2E8F0' })]),
      el('a:ln', { w: '0' }, [el('a:noFill')]),
    ]),
    el('p:txBody', {}, [
      el('a:bodyPr', { lIns: '25400', tIns: '12700', rIns: '25400', bIns: '12700', anchor: 'ctr' }),
      el('a:lstStyle'),
      el('a:p', {}, [
        el('a:pPr', { algn: 'ctr' }),
        el('a:r', {}, [
          el('a:rPr', { lang: 'en-US', sz: '950', b: '1', dirty: '0' }, [
            el('a:solidFill', {}, [el('a:srgbClr', { val: '475569' })]),
          ]),
          el('a:t', {}, [String(badgeText)]),
        ]),
      ]),
    ]),
  ]);
  if (Math.abs(emuScale - 1) > 1e-4) {
    scaleOoxmlAstEmu(badgeSp, emuScale);
  }
  spTree.children.push(badgeSp);
  return true;
}

/**
 * v2.2.0: Pitch Sanitization & Metadata Scrubbing on a PPTX OPC `files` map.
 * - Strips all `ppt/comments/*` & `ppt/commentAuthors.xml` plus their `.rels` and `[Content_Types].xml` entries.
 * - Resets `docProps/core.xml` `dc:creator` & `cp:lastModifiedBy` to `brandLabel || "Yuanmou PPT"`.
 * - Optionally removes hidden slides (`<p:sld show="0">`) and runs OPC GC.
 */
export function sanitizePptxFilesAst(files, {
  sanitizeComments = true,
  dropHidden = false,
  stripNotes = false,
  brandLabel = 'Yuanmou PPT',
} = {}) {
  let commentsRemovedCount = 0;
  let notesRemovedCount = 0;
  const hiddenSlidesDropped = [];
  let coreMetadataReset = false;
  let gcRemoved = [];

  if (sanitizeComments) {
    for (const part of Array.from(files.keys())) {
      if (part.startsWith('ppt/comments/') || part === 'ppt/commentAuthors.xml') {
        files.delete(part);
        commentsRemovedCount++;
      }
    }
    for (const part of Array.from(files.keys())) {
      if (!part.endsWith('.rels')) continue;
      const bytes = files.get(part);
      if (!bytes) continue;
      const rDoc = parseXml(utf8Decode(bytes));
      if (!rDoc.root) continue;
      const before = rDoc.root.children.length;
      rDoc.root.children = rDoc.root.children.filter((c) => {
        if (c.type !== 'element' || c.name !== 'Relationship') return true;
        const rType = String(c.attrs.Type || '').toLowerCase();
        const rTarget = String(c.attrs.Target || '').toLowerCase();
        return !rType.includes('comment') && !rTarget.includes('comment');
      });
      if (rDoc.root.children.length !== before) {
        files.set(part, utf8Encode(serializeXml(rDoc)));
      }
    }
    const ctBytes = files.get('[Content_Types].xml');
    if (ctBytes) {
      const ctDoc = parseXml(utf8Decode(ctBytes));
      if (ctDoc.root) {
        const before = ctDoc.root.children.length;
        ctDoc.root.children = ctDoc.root.children.filter((c) => {
          if (c.type !== 'element' || c.name !== 'Override') return true;
          return !String(c.attrs.PartName || '').toLowerCase().includes('comment');
        });
        if (ctDoc.root.children.length !== before) {
          files.set('[Content_Types].xml', utf8Encode(serializeXml(ctDoc)));
        }
      }
    }
    const cleanBrand = String(brandLabel || 'Yuanmou PPT');
    const coreBytes = files.get('docProps/core.xml');
    if (coreBytes) {
      const cDoc = parseXml(utf8Decode(coreBytes));
      if (cDoc.root) {
        let hasCreator = false;
        let hasModBy = false;
        for (const ch of childElements(cDoc.root)) {
          if (ch.name === 'dc:creator') {
            ch.children = [{ type: 'text', value: cleanBrand }];
            hasCreator = true;
          } else if (ch.name === 'cp:lastModifiedBy') {
            ch.children = [{ type: 'text', value: cleanBrand }];
            hasModBy = true;
          }
        }
        if (!hasCreator) cDoc.root.children.push(el('dc:creator', {}, [cleanBrand]));
        if (!hasModBy) cDoc.root.children.push(el('cp:lastModifiedBy', {}, [cleanBrand]));
        files.set('docProps/core.xml', utf8Encode(serializeXml(cDoc)));
        coreMetadataReset = true;
      }
    } else {
      const coreXml = `${XML_DECL}${serializeXml(
        el('cp:coreProperties', {
          'xmlns:cp': 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
          'xmlns:dc': 'http://purl.org/dc/elements/1.1/',
        }, [
          el('dc:creator', {}, [cleanBrand]),
          el('cp:lastModifiedBy', {}, [cleanBrand]),
        ]),
      )}`;
      files.set('docProps/core.xml', utf8Encode(coreXml));
      coreMetadataReset = true;
    }
    // Ensure docProps/core.xml is registered in _rels/.rels and [Content_Types].xml
    const rootRelsBytes = files.get('_rels/.rels');
    if (rootRelsBytes) {
      const rDoc = parseXml(utf8Decode(rootRelsBytes));
      if (rDoc.root) {
        const coreRelType = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';
        const hasCoreRel = findAll(rDoc.root, 'Relationship').some(
          (r) => r.attrs.Type === coreRelType || String(r.attrs.Target || '').replace(/^\//, '') === 'docProps/core.xml',
        );
        if (!hasCoreRel) {
          const maxR = findAll(rDoc.root, 'Relationship').reduce((m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0), 0);
          rDoc.root.children.push(el('Relationship', {
            Id: `rId${maxR + 1}`,
            Type: coreRelType,
            Target: 'docProps/core.xml',
          }));
          files.set('_rels/.rels', utf8Encode(serializeXml(rDoc)));
        }
      }
    }
    const ctCoreBytes = files.get('[Content_Types].xml');
    if (ctCoreBytes) {
      const ctDoc = parseXml(utf8Decode(ctCoreBytes));
      if (ctDoc.root) {
        const hasCoreOv = findAll(ctDoc.root, 'Override').some((o) => o.attrs.PartName === '/docProps/core.xml');
        if (!hasCoreOv) {
          ctDoc.root.children.push(el('Override', {
            PartName: '/docProps/core.xml',
            ContentType: 'application/vnd.openxmlformats-package.core-properties+xml',
          }));
          files.set('[Content_Types].xml', utf8Encode(serializeXml(ctDoc)));
        }
      }
    }
  }

  if (dropHidden) {
    const presBytes = files.get('ppt/presentation.xml');
    const presRelsBytes = files.get('ppt/_rels/presentation.xml.rels');
    if (presBytes && presRelsBytes) {
      const presDoc = parseXml(utf8Decode(presBytes));
      const presRelsDoc = parseXml(utf8Decode(presRelsBytes));
      const sldIdLst = findAll(presDoc.root, 'p:sldIdLst')[0];
      if (sldIdLst) {
        const relById = new Map(findAll(presRelsDoc.root, 'Relationship').map((r) => [r.attrs.Id, r]));
        const droppedSldIds = new Set();
        const droppedRelIds = new Set();
        const sldIdEls = childElements(sldIdLst, 'p:sldId');
        for (let i = 0; i < sldIdEls.length; i++) {
          const sEl = sldIdEls[i];
          const rel = relById.get(sEl.attrs['r:id']);
          const sPart = rel ? resolveOpcTargetSafe('ppt/presentation.xml', rel.attrs.Target) : null;
          if (!sPart || !files.has(sPart)) continue;
          const sDoc = parseXml(utf8Decode(files.get(sPart)));
          if (sDoc.root?.attrs?.show === '0') {
            droppedSldIds.add(sEl.attrs.id);
            droppedRelIds.add(sEl.attrs['r:id']);
            hiddenSlidesDropped.push(i + 1);
          }
        }
        if (droppedSldIds.size > 0) {
          sldIdLst.children = sldIdLst.children.filter((c) => !(c.type === 'element' && droppedSldIds.has(c.attrs?.id)));
          presRelsDoc.root.children = presRelsDoc.root.children.filter((c) => !(c.type === 'element' && droppedRelIds.has(c.attrs?.Id)));
          for (const sec of findAll(presDoc.root, 'p14:section')) {
            const lst = findChild(sec, 'p14:sldIdLst');
            if (lst) lst.children = lst.children.filter((c) => !(c.type === 'element' && droppedSldIds.has(c.attrs?.id)));
          }
          files.set('ppt/presentation.xml', utf8Encode(serializeXml(presDoc)));
          files.set('ppt/_rels/presentation.xml.rels', utf8Encode(serializeXml(presRelsDoc)));
          updateAppXmlSlideCount(files, childElements(sldIdLst, 'p:sldId').length);
          const gc = pruneUnreachableOpcParts(files);
          gcRemoved = gc.removedParts;
        }
      }
    }
  }

  if (stripNotes) {
    for (const part of Array.from(files.keys())) {
      if (part.startsWith('ppt/notesSlides/')) {
        files.delete(part);
        if (!part.includes('/_rels/')) notesRemovedCount++;
      }
    }
    for (const part of Array.from(files.keys())) {
      if (!part.endsWith('.rels')) continue;
      const rDoc = parseXml(utf8Decode(files.get(part)));
      if (!rDoc.root) continue;
      const before = rDoc.root.children.length;
      rDoc.root.children = rDoc.root.children.filter((c) => c.type !== 'element' || c.name !== 'Relationship' || (!String(c.attrs.Type || '').toLowerCase().includes('notesslide') && !String(c.attrs.Target || '').toLowerCase().includes('notesslide')));
      if (rDoc.root.children.length !== before) files.set(part, utf8Encode(serializeXml(rDoc)));
    }
    const ctNotesBytes = files.get('[Content_Types].xml');
    if (ctNotesBytes) {
      const ctDoc = parseXml(utf8Decode(ctNotesBytes));
      if (ctDoc.root) {
        const before = ctDoc.root.children.length;
        ctDoc.root.children = ctDoc.root.children.filter((c) => c.type !== 'element' || c.name !== 'Override' || !String(c.attrs.PartName || '').toLowerCase().includes('/notesslides/'));
        if (ctDoc.root.children.length !== before) files.set('[Content_Types].xml', utf8Encode(serializeXml(ctDoc)));
      }
    }
  }

  return { commentsRemovedCount, notesRemovedCount, hiddenSlidesDropped, coreMetadataReset, gcRemoved };
}

/**
 * v2.2.0: Scan all slide text (`<a:t>`), tables, chart categories/series (`<c:v>`),
 * and speaker notes (`notesSlides`) in a PPTX OPC `files` map for `forbiddenTerms`.
 */
export function scanForbiddenTermsInPptxFiles(files, forbiddenTerms = []) {
  const terms = Array.isArray(forbiddenTerms)
    ? forbiddenTerms.map((t) => String(t || '').trim()).filter(Boolean)
    : [];
  if (terms.length === 0) return { ok: true, matches: [] };

  const matches = [];
  const checkText = (partPath, fullText) => {
    if (!fullText) return;
    const lower = fullText.toLowerCase();
    for (const term of terms) {
      const idx = lower.indexOf(term.toLowerCase());
      if (idx !== -1) {
        const start = Math.max(0, idx - 20);
        const end = Math.min(fullText.length, idx + term.length + 20);
        matches.push({
          term,
          partPath,
          snippet: fullText.slice(start, end),
        });
      }
    }
  };

  for (const [partPath, bytes] of files.entries()) {
    if (!bytes) continue;
    if (/^ppt\/(slides\/slide|notesSlides\/notesSlide|slideMasters\/slideMaster|slideLayouts\/slideLayout)\d+\.xml$/.test(partPath)) {
      const doc = parseXml(utf8Decode(bytes));
      if (!doc.root) continue;
      const text = findAll(doc.root, 'a:t').map((t) => getTextContent(t)).join(' ');
      checkText(partPath, text);
    } else if (/^ppt\/comments\/comment\d+\.xml$/.test(partPath)) {
      const doc = parseXml(utf8Decode(bytes));
      if (!doc.root) continue;
      const text = [
        ...findAll(doc.root, 'p:text').map((t) => getTextContent(t)),
        ...findAll(doc.root, 'a:t').map((t) => getTextContent(t)),
      ].join(' ');
      checkText(partPath, text);
    } else if (/^ppt\/charts\/chart\d+\.xml$/.test(partPath)) {
      const doc = parseXml(utf8Decode(bytes));
      if (!doc.root) continue;
      const text = findAll(doc.root, 'c:v').map((v) => getTextContent(v)).join(' ');
      checkText(partPath, text);
    }
  }

  return { ok: matches.length === 0, matches };
}

function buildSectionExtLstForMaster(sections, slideSldIds) {
  if (!Array.isArray(sections) || sections.length === 0 || slideSldIds.length === 0) return null;
  const secNodes = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    let ids = [];
    if (Array.isArray(sec.slideIndices) && sec.slideIndices.length > 0) {
      ids = sec.slideIndices
        .map((idx) => slideSldIds[idx])
        .filter((id) => id !== undefined);
    } else {
      const startIdx = Math.max(0, (sec.startSlideIndex || 1) - 1);
      const endIdx = i + 1 < sections.length
        ? Math.max(startIdx, (sections[i + 1].startSlideIndex || slideSldIds.length + 1) - 1)
        : slideSldIds.length;
      ids = slideSldIds.slice(startIdx, endIdx);
    }
    if (ids.length === 0) continue;
    const hex = sha256Hex(`${sec.title || sec.name || 'Section'}:${i}`).toUpperCase();
    const guid = `{${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}}`;
    secNodes.push(
      el('p14:section', { name: String(sec.title || sec.name || `Section ${i + 1}`), id: guid }, [
        el('p14:sldIdLst', {}, ids.map((id) => el('p14:sldId', { id: String(id) }))),
      ]),
    );
  }
  if (secNodes.length === 0) return null;
  return el('p:extLst', {}, [
    el('p:ext', { uri: '{521415D9-36F7-43E2-AB2F-B90AF26B5E84}' }, [
      el('p14:sectionLst', { 'xmlns:p14': 'http://schemas.microsoft.com/office/powerpoint/2010/main' }, secNodes),
    ]),
  ]);
}

/**
 * v2.2.0: Link compiled Slide Capsules onto a client VI master `.pptx` template.
 * Preserves `ppt/slideMasters/*`, `ppt/slideLayouts/*`, `ppt/theme/*`, master media & fonts,
 * clears sample slides, binds each capsule's `pageType` to the configured `slideLayoutM.xml`,
 * scales EMU/font sizes proportionally by `sldSz.cy / 6858000` via `scaleOoxmlAstEmu`,
 * creates trailing `Appendix / 附录` section & optional `A-01, A-02...` badges, and supports sanitization.
 */
export async function linkCapsulesWithMasterTemplate(capsules, masterPptxBytes, deckMeta = {}) {
  const files = await readZip(masterPptxBytes);
  const presBytes = files.get('ppt/presentation.xml');
  const presRelsBytes = files.get('ppt/_rels/presentation.xml.rels');
  const ctBytes = files.get('[Content_Types].xml');
  if (!presBytes || !presRelsBytes || !ctBytes) {
    throw new Error('Invalid masterTemplate PPTX: missing presentation.xml / rels / [Content_Types].xml');
  }

  const presDoc = parseXml(utf8Decode(presBytes));
  const presRelsDoc = parseXml(utf8Decode(presRelsBytes));
  const ctDoc = parseXml(utf8Decode(ctBytes));

  const sldSz = findAll(presDoc.root, 'p:sldSz')[0];
  const hostHeightEmu = sldSz ? Number(sldSz.attrs.cy) : 6858000;
  const emuScale = hostHeightEmu > 0 ? hostHeightEmu / 6858000 : 1;

  const availableLayouts = new Set();
  let fallbackLayout = '../slideLayouts/slideLayout1.xml';
  for (const name of files.keys()) {
    const m = name.match(/^ppt\/slideLayouts\/slideLayout(\d+)\.xml$/);
    if (m) {
      availableLayouts.add(Number(m[1]));
      if (fallbackLayout === '../slideLayouts/slideLayout1.xml') {
        fallbackLayout = `../slideLayouts/slideLayout${m[1]}.xml`;
      }
    }
  }
  const masterCfg = deckMeta.masterTemplate || {};
  const resolveLayoutForPageType = (pageType, sourceSlideLayoutIndex = null, sameAsMaster = true) => {
    if (sameAsMaster !== false && Number.isInteger(sourceSlideLayoutIndex) && availableLayouts.has(sourceSlideLayoutIndex)) {
      return `../slideLayouts/slideLayout${sourceSlideLayoutIndex}.xml`;
    }
    const pt = String(pageType || 'content').toLowerCase();
    let idx = masterCfg.contentLayoutIndex;
    if (pt === 'cover') idx = masterCfg.coverLayoutIndex ?? idx;
    else if (pt === 'section') idx = masterCfg.sectionLayoutIndex ?? idx;
    else if (pt === 'ending' || pt === 'closing') idx = masterCfg.endingLayoutIndex ?? idx;
    if (Number.isInteger(idx) && availableLayouts.has(idx)) {
      return `../slideLayouts/slideLayout${idx}.xml`;
    }
    return fallbackLayout;
  };

  const existingPresRels = findAll(presRelsDoc.root, 'Relationship');
  for (const rel of existingPresRels) {
    if (rel.attrs.Type?.endsWith('/slide')) {
      const oldPart = resolveOpcTargetSafe('ppt/presentation.xml', rel.attrs.Target);
      if (oldPart) {
        files.delete(oldPart);
        files.delete(relsPathForPart(oldPart));
      }
    }
  }
  presRelsDoc.root.children = presRelsDoc.root.children.filter(
    (c) => !(c.type === 'element' && c.name === 'Relationship' && c.attrs.Type?.endsWith('/slide')),
  );
  ctDoc.root.children = ctDoc.root.children.filter(
    (c) => !(c.type === 'element' && c.name === 'Override' && /^\/ppt\/slides\/slide\d+\.xml$/.test(String(c.attrs.PartName || ''))),
  );

  let nextMediaNum = 1;
  let nextChartNum = 1;
  let nextNotesNum = 1;
  for (const name of files.keys()) {
    let m = name.match(/^ppt\/media\/.*?(\d+)\.[^.]+$/);
    if (m) nextMediaNum = Math.max(nextMediaNum, Number(m[1]) + 1);
    m = name.match(/^ppt\/charts\/chart(\d+)\.xml$/);
    if (m) nextChartNum = Math.max(nextChartNum, Number(m[1]) + 1);
    m = name.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/);
    if (m) nextNotesNum = Math.max(nextNotesNum, Number(m[1]) + 1);
  }

  const ensureCtDefault = (ext, contentType) => {
    const clean = ext.replace(/^\./, '').toLowerCase();
    if (!findAll(ctDoc.root, 'Default').some((d) => String(d.attrs.Extension || '').toLowerCase() === clean)) {
      ctDoc.root.children.unshift(el('Default', { Extension: clean, ContentType: contentType }));
    }
  };
  const ensureCtOverride = (partName, contentType) => {
    const norm = partName.startsWith('/') ? partName : `/${partName}`;
    if (!findAll(ctDoc.root, 'Override').some((o) => o.attrs.PartName === norm)) {
      ctDoc.root.children.push(el('Override', { PartName: norm, ContentType: contentType }));
    }
  };

  let maxPresRelNum = findAll(presRelsDoc.root, 'Relationship').reduce(
    (m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0),
    0,
  );
  const mediaPartByHash = new Map();
  const sldIdNodes = [];
  const slideSldIds = [];
  let appendixCounter = 0;

  for (let i = 0; i < capsules.length; i++) {
    const cap = capsules[i];
    const slideNum = i + 1;
    const sldId = 256 + i;
    slideSldIds.push(sldId);
    const slidePart = `ppt/slides/slide${slideNum}.xml`;
    const layoutTarget = resolveLayoutForPageType(cap.pageType, cap.sourceSlideLayoutIndex, cap.sameAsMaster);

    let slideXmlStr = cap.slideXml;
    const slideRels = [
      el('Relationship', {
        Id: 'rId1',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
        Target: layoutTarget,
      }),
    ];
    let relIdx = 2;

    const localToGlobalMedia = new Map();
    for (const m of cap.media || []) {
      const mBytes = m.bytes instanceof Uint8Array ? m.bytes : (typeof m.base64 === 'string' ? base64ToBytes(m.base64) : null);
      if (!mBytes) continue;
      let globalPart = mediaPartByHash.get(m.hash);
      if (!globalPart) {
        const ext = (m.ext || '.png').replace(/^\./, '');
        ensureCtDefault(ext, m.contentType || 'image/png');
        globalPart = `ppt/media/media${nextMediaNum++}.${ext}`;
        files.set(globalPart, mBytes);
        mediaPartByHash.set(m.hash, globalPart);
      }
      localToGlobalMedia.set(m.localName, globalPart.split('/').pop());
    }

    const localToGlobalChart = new Map();
    for (const c of cap.charts || []) {
      const cNum = nextChartNum++;
      const chartPart = `ppt/charts/chart${cNum}.xml`;
      const xlsxPart = `ppt/embeddings/chart${cNum}.xlsx`;
      const xBytes = c.xlsxBytes instanceof Uint8Array ? c.xlsxBytes : (typeof c.xlsxBase64 === 'string' ? base64ToBytes(c.xlsxBase64) : null);
      if (xBytes) {
        files.set(xlsxPart, xBytes);
        ensureCtDefault('xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      }
      files.set(chartPart, utf8Encode(c.chartXml));
      files.set(
        `ppt/charts/_rels/chart${cNum}.xml.rels`,
        utf8Encode(`${XML_DECL}${serializeXml(el('Relationships', { xmlns: OOXML_NS.rel }, [el('Relationship', { Id: 'rId1', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package', Target: `../embeddings/chart${cNum}.xlsx` })]))}`),
      );
      ensureCtOverride(chartPart, 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml');
      localToGlobalChart.set(c.localName, `../charts/chart${cNum}.xml`);
    }

    let parsedRels = Array.isArray(cap.rels) ? cap.rels : [];
    if (parsedRels.length === 0 && typeof cap.relsXml === 'string' && cap.relsXml.trim()) {
      const capRelsDoc = parseXml(cap.relsXml);
      if (capRelsDoc.root) {
        parsedRels = findAll(capRelsDoc.root, 'Relationship').map((r) => {
          const rType = String(r.attrs.Type || '');
          const target = String(r.attrs.Target || '');
          const localName = target.split('/').pop();
          if (rType.endsWith('/image')) return { rId: r.attrs.Id, type: 'image', localName };
          if (rType.endsWith('/chart')) return { rId: r.attrs.Id, type: 'chart', localName };
          return null;
        }).filter(Boolean);
      }
    }
    const rIdMap = new Map();
    for (const rel of parsedRels) {
      if (rel.type === 'image') {
        const targetFile = localToGlobalMedia.get(rel.localName);
        if (!targetFile) continue;
        const newRId = `rId${relIdx++}`;
        rIdMap.set(rel.rId, newRId);
        slideRels.push(el('Relationship', {
          Id: newRId,
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
          Target: `../media/${targetFile}`,
        }));
      } else if (rel.type === 'chart') {
        const targetChart = localToGlobalChart.get(rel.localName);
        if (!targetChart) continue;
        const newRId = `rId${relIdx++}`;
        rIdMap.set(rel.rId, newRId);
        slideRels.push(el('Relationship', {
          Id: newRId,
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
          Target: targetChart,
        }));
      }
    }

    if (rIdMap.size > 0) {
      for (const [oldRId] of rIdMap.entries()) {
        slideXmlStr = slideXmlStr.replaceAll(`"${oldRId}"`, `"__TMP_${oldRId}__"`);
      }
      for (const [oldRId, newRId] of rIdMap.entries()) {
        slideXmlStr = slideXmlStr.replaceAll(`"__TMP_${oldRId}__"`, `"${newRId}"`);
      }
    }

    const sDoc = parseXml(slideXmlStr);
    if (sDoc.root) {
      // Inherit client master background by stripping default <p:bg> unless explicitly preserved
      if (masterCfg.inheritMasterBackground !== false && !cap.preserveSlideBg) {
        const cSld = findChild(sDoc.root, 'p:cSld');
        if (cSld && Array.isArray(cSld.children)) {
          cSld.children = cSld.children.filter((c) => !(c.type === 'element' && c.name === 'p:bg'));
        }
      }
      if (Math.abs(emuScale - 1) > 1e-4) {
        scaleOoxmlAstEmu(sDoc.root, emuScale);
      }
      if (cap.isAppendix && deckMeta.appendixNumbering) {
        appendixCounter++;
        const badgeText = `A-${String(appendixCounter).padStart(2, '0')}`;
        injectAppendixBadgeAst(sDoc, badgeText, emuScale);
      }
      slideXmlStr = serializeXml(sDoc);
    }

    if (cap.notesXml) {
      const nNum = nextNotesNum++;
      const notesPart = `ppt/notesSlides/notesSlide${nNum}.xml`;
      const newRId = `rId${relIdx++}`;
      slideRels.push(el('Relationship', {
        Id: newRId,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
        Target: `../notesSlides/notesSlide${nNum}.xml`,
      }));
      files.set(notesPart, utf8Encode(cap.notesXml));
      files.set(
        `ppt/notesSlides/_rels/notesSlide${nNum}.xml.rels`,
        utf8Encode(`${XML_DECL}${serializeXml(el('Relationships', { xmlns: OOXML_NS.rel }, [el('Relationship', { Id: 'rId1', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide', Target: `../slides/slide${slideNum}.xml` })]))}`),
      );
      ensureCtOverride(notesPart, 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml');
    }

    files.set(slidePart, utf8Encode(slideXmlStr));
    files.set(relsPathForPart(slidePart), utf8Encode(`${XML_DECL}${serializeXml(el('Relationships', { xmlns: OOXML_NS.rel }, slideRels))}`));
    ensureCtOverride(slidePart, 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml');

    const presRId = `rId${++maxPresRelNum}`;
    presRelsDoc.root.children.push(el('Relationship', {
      Id: presRId,
      Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
      Target: `slides/slide${slideNum}.xml`,
    }));
    sldIdNodes.push(el('p:sldId', { id: String(sldId), 'r:id': presRId }));
  }

  let sldIdLst = findAll(presDoc.root, 'p:sldIdLst')[0];
  if (!sldIdLst) {
    sldIdLst = el('p:sldIdLst', {}, []);
    presDoc.root.children.push(sldIdLst);
  }
  sldIdLst.children = sldIdNodes;

  // Unconditionally strip stale master <p14:sectionLst> extensions referencing old sample slides
  const existingExtLst = findChild(presDoc.root, 'p:extLst');
  if (existingExtLst) {
    existingExtLst.children = existingExtLst.children.filter((c) => {
      if (c.type !== 'element' || c.name !== 'p:ext') return true;
      return findAll(c, 'p14:sectionLst').length === 0;
    });
    if (childElements(existingExtLst).length === 0) {
      presDoc.root.children = presDoc.root.children.filter((c) => c !== existingExtLst);
    }
  }

  const appendixIndices = [];
  for (let i = 0; i < capsules.length; i++) {
    if (capsules[i]?.isAppendix) appendixIndices.push(i);
  }
  const appendixSet = new Set(appendixIndices);

  const rawSections = Array.isArray(deckMeta.sections) ? deckMeta.sections : [];
  const effectiveSections = [];
  for (let i = 0; i < rawSections.length; i++) {
    const sec = rawSections[i];
    let indices;
    if (Array.isArray(sec.slideIndices)) {
      indices = sec.slideIndices.filter((idx) => idx >= 0 && idx < capsules.length && !appendixSet.has(idx));
    } else {
      const startIdx = Math.max(0, (sec.startSlideIndex || 1) - 1);
      const endIdx = i + 1 < rawSections.length
        ? Math.max(startIdx, (rawSections[i + 1].startSlideIndex || capsules.length + 1) - 1)
        : capsules.length;
      indices = [];
      for (let k = startIdx; k < Math.min(endIdx, capsules.length); k++) {
        if (!appendixSet.has(k)) indices.push(k);
      }
    }
    if (indices.length > 0) {
      effectiveSections.push({ title: sec.title || sec.name || `Section ${i + 1}`, slideIndices: indices });
    }
  }
  if (appendixIndices.length > 0) {
    if (effectiveSections.length === 0) {
      const mainIndices = [];
      for (let i = 0; i < capsules.length; i++) {
        if (!appendixSet.has(i)) mainIndices.push(i);
      }
      if (mainIndices.length > 0) {
        effectiveSections.push({ title: 'Main Deck / 正文', slideIndices: mainIndices });
      }
    }
    effectiveSections.push({ title: 'Appendix / 附录', slideIndices: appendixIndices });
  }
  if (effectiveSections.length > 0) {
    const extLst = buildSectionExtLstForMaster(effectiveSections, slideSldIds);
    if (extLst) {
      const targetExtLst = findChild(presDoc.root, 'p:extLst');
      if (targetExtLst) {
        targetExtLst.children.push(...childElements(extLst));
      } else {
        presDoc.root.children.push(extLst);
      }
    }
  }

  enforceChildOrder(presDoc.root);
  files.set('ppt/presentation.xml', utf8Encode(serializeXml(presDoc)));
  files.set('ppt/_rels/presentation.xml.rels', utf8Encode(serializeXml(presRelsDoc)));
  files.set('[Content_Types].xml', utf8Encode(serializeXml(ctDoc)));
  updateAppXmlSlideCount(files, capsules.length);

  // Prune orphaned media/notes/charts left behind by removed sample slides while preserving masters/layouts/theme
  pruneUnreachableOpcParts(files);

  if (deckMeta.sanitize || deckMeta.stripNotes) {
    sanitizePptxFilesAst(files, {
      sanitizeComments: Boolean(deckMeta.sanitize),
      dropHidden: Boolean(deckMeta.dropHidden),
      stripNotes: Boolean(deckMeta.stripNotes),
      brandLabel: deckMeta.brandLabel || 'Yuanmou PPT',
    });
  }

  const pptxBytes = await writeZip(files);
  return {
    pptxBytes,
    scaleFactor: emuScale,
    canvas: {
      widthEmu: sldSz ? Number(sldSz.attrs.cx) : pxToEmu(1280),
      heightEmu: hostHeightEmu,
    },
    slideCount: capsules.length,
  };
}

/**
 * Pack a mounted package back into `.pptx` `Uint8Array`.
 * Only runs OPC GC when `runGc === true` or slides were deleted (`mounted.needsGc`),
 * preserving untouched slides and parts byte-for-byte.
 * v2.2.0: Supports `{ sanitize, dropHidden, brandLabel, forbiddenTerms, strictFinal }`.
 */
export async function packMountedPackage(mounted, {
  runGc = false,
  sanitize = false,
  dropHidden = false,
  stripNotes = false,
  brandLabel = 'Yuanmou PPT',
  forbiddenTerms = [],
  strictFinal = false,
} = {}) {
  let sanitization = null;
  if (sanitize || dropHidden || stripNotes) {
    sanitization = sanitizePptxFilesAst(mounted.files, {
      sanitizeComments: Boolean(sanitize),
      dropHidden: Boolean(dropHidden),
      stripNotes: Boolean(stripNotes),
      brandLabel,
    });
    if (sanitization.hiddenSlidesDropped.length > 0) {
      const droppedSet = new Set(sanitization.hiddenSlidesDropped);
      mounted.slideOrder = mounted.slideOrder.filter((s) => !droppedSet.has(s.slideIndex));
      mounted.slideOrder.forEach((s, i) => { s.slideIndex = i + 1; });
    }
  }

  if (strictFinal && !dropHidden) {
    const remainingHidden = [];
    for (const s of mounted.slideOrder) {
      const sBytes = mounted.files.get(s.slidePart);
      if (!sBytes) continue;
      const sDoc = parseXml(utf8Decode(sBytes));
      if (sDoc.root?.attrs?.show === '0') {
        remainingHidden.push(s.pageId || s.slidePart);
      }
    }
    if (remainingHidden.length > 0) {
      const err = new Error(`HIDDEN_SLIDE_LEAK_IN_STRICT_FINAL: ${remainingHidden.length} hidden slide(s) still present (${remainingHidden.join(', ')}); pass --drop-hidden before final export`);
      err.code = 'HIDDEN_SLIDE_LEAK_IN_STRICT_FINAL';
      err.hiddenSlides = remainingHidden;
      throw err;
    }
  }

  const forbiddenScan = scanForbiddenTermsInPptxFiles(mounted.files, forbiddenTerms);
  if (strictFinal && !forbiddenScan.ok) {
    const sample = forbiddenScan.matches.slice(0, 3).map((m) => `"${m.term}" @ ${m.partPath}`).join(', ');
    const err = new Error(`FORBIDDEN_TERM_LEAK: ${forbiddenScan.matches.length} forbidden term match(es): ${sample}`);
    err.code = 'FORBIDDEN_TERM_LEAK';
    err.matches = forbiddenScan.matches;
    throw err;
  }

  let gcRemoved = sanitization?.gcRemoved || [];
  if (runGc || mounted.needsGc) {
    const gc = pruneUnreachableOpcParts(mounted.files);
    gcRemoved = [...gcRemoved, ...gc.removedParts];
    mounted.needsGc = false;
  }
  const pptxBytes = await writeZip(mounted.files);
  return {
    pptxBytes,
    slideCount: mounted.slideOrder.length,
    dirtyPages: mounted.slideOrder.filter((s) => s.dirty).map((s) => s.pageId),
    gcRemoved,
    pageNumberAudit: mounted.pageNumberAudit,
    ...(sanitization ? { sanitization } : {}),
    forbiddenScan,
  };
}
