/**
 * Pure XML AST Template Surgery Engine (Path A / `clone` / `graft` — v2.0.0-rc.1).
 *
 * Full Path A AST Surgery + Master Template `clone` / `graft` Compilation + Reverse-Parse:
 *   (a) `selectSlidesAst`: subset / reorder / clone slides + `pruneUnreachableOpcParts` GC
 *   (b) Cross-`<a:r>` text surgery across `<p:sp>`, nested `<p:grpSp>`, `<a:tbl>` cells,
 *       plus `eaVert -> vert270` cross-lingual orientation fix
 *   (c) Mask-preserving `<p:pic>` `cover` swap with isolated `rId` & new `ppt/media/*` + `imageAudit`
 *   (d) In-place chart XML + embedded `.xlsx` dual-write sync, `notesSlides` update, C14N recolor lock,
 *       HSL-space `lumMod`/`lumOff`, and 2D affine flattening for rotated/flipped `<p:grpSp>`
 *   (e) `parsePptxSlideAstToResolvedSlide` / `parsePptxToResolvedDeck` (incl. full `<a:tbl>` cells parsing)
 *   (f) `compileDeckWithMasterTemplate`: true `mode: "clone"` & `mode: "graft"` client VI master compilation.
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
  canonicalizeXml,
  cloneXml,
  XML_DECL,
} from '../xml/ast.mjs';
import { readZip, writeZip } from '../zip/zip.mjs';
import { emuToPx, pxToEmu } from '../units.mjs';
import { utf8Decode, utf8Encode, sha256Hex } from '../util/bytes.mjs';
import { DEFAULT_THEME_COLORS, resolveColorToRGBA } from '../color/eval.mjs';
import { FontRegistry, layoutParagraphs } from '../font/metrics.mjs';
import { makeResolvedBox, computeGeometryFingerprint, computeGeometryLockSnapshot } from '../compiler/resolve.mjs';
import { computeImagePlacementAndCrop, inspectImageBytes } from '../media.mjs';
import {
  OOXML_NS,
  buildEmbeddedChartXlsx,
  buildChartXml,
  compileResolvedNodesToSpTreeChildren,
  fillEl,
} from '../backends/ooxml.mjs';

function resolveOpcTarget(sourcePart, relTarget) {
  if (!relTarget || relTarget.startsWith('http://') || relTarget.startsWith('https://') || relTarget.startsWith('mailto:')) {
    return null;
  }
  let cleanTarget = relTarget.split('#')[0];
  try {
    cleanTarget = decodeURIComponent(cleanTarget);
  } catch {
    // preserve raw target if malformed percent-encoding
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

/**
 * HSL-space OOXML `lumMod` & `lumOff` transform (spec §20.1.2.3.18–19).
 */
export function applyOoxmlColorTransformsHsl(hex6, { lumMod, lumOff } = {}) {
  const clean = String(hex6 || '#000000').replace(/^#/, '');
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  let l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }

  if (typeof lumMod === 'number' && Number.isFinite(lumMod)) {
    l = l * (lumMod / 100000);
  }
  if (typeof lumOff === 'number' && Number.isFinite(lumOff)) {
    l = l + lumOff / 100000;
  }
  l = Math.max(0, Math.min(1, l));

  const hue2rgb = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };

  let rr, gg, bb;
  if (s === 0) {
    rr = gg = bb = l;
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    rr = hue2rgb(p, q, h + 1 / 3);
    gg = hue2rgb(p, q, h);
    bb = hue2rgb(p, q, h - 1 / 3);
  }

  const toHex = (v) => Math.round(Math.max(0, Math.min(255, v * 255))).toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(rr)}${toHex(gg)}${toHex(bb)}`;
}

/**
 * 2D Affine flattening for nested/rotated/flipped `<p:grpSp>` transforms.
 */
export function flattenGroupTransform(groupXfrm, childRect) {
  const sx = groupXfrm.chW > 0 ? groupXfrm.w / groupXfrm.chW : 1;
  const sy = groupXfrm.chH > 0 ? groupXfrm.h / groupXfrm.chH : 1;

  let lx = (childRect.x - groupXfrm.chX) * sx;
  let ly = (childRect.y - groupXfrm.chY) * sy;
  const lw = childRect.w * sx;
  const lh = childRect.h * sy;

  if (groupXfrm.flipH) lx = groupXfrm.w - (lx + lw);
  if (groupXfrm.flipV) ly = groupXfrm.h - (ly + lh);

  const gcx = groupXfrm.x + groupXfrm.w / 2;
  const gcy = groupXfrm.y + groupXfrm.h / 2;
  const ccx = groupXfrm.x + lx + lw / 2;
  const ccy = groupXfrm.y + ly + lh / 2;

  const rad = ((groupXfrm.rotDeg || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = ccx - gcx;
  const dy = ccy - gcy;
  const rcx = gcx + dx * cos - dy * sin;
  const rcy = gcy + dx * sin + dy * cos;

  return {
    x: Math.round((rcx - lw / 2) * 100) / 100,
    y: Math.round((rcy - lh / 2) * 100) / 100,
    w: Math.round(lw * 100) / 100,
    h: Math.round(lh * 100) / 100,
    rotDeg: ((groupXfrm.rotDeg || 0) + (childRect.rotDeg || 0)) % 360,
  };
}

/**
 * Extract theme color map (`dk1`..`folHlink`) from `ppt/theme/theme1.xml` AST.
 */
export function extractThemeColorMapAst(files) {
  /** @type {Record<string, string>} */
  const map = {};
  const themeBytes = files.get('ppt/theme/theme1.xml');
  if (!themeBytes) return map;
  const doc = parseXml(utf8Decode(themeBytes));
  if (!doc.root) return map;
  const clrSchemes = findAll(doc.root, 'a:clrScheme');
  if (clrSchemes.length === 0) return map;
  for (const entry of childElements(clrSchemes[0])) {
    const key = entry.name.replace(/^a:/, '');
    const srgb = findChild(entry, 'a:srgbClr');
    const sys = findChild(entry, 'a:sysClr');
    const val = srgb?.attrs?.val || sys?.attrs?.lastClr;
    if (val) map[key] = `#${val.toUpperCase()}`;
  }
  return map;
}

/**
 * Inspect an existing `.pptx` `Uint8Array` via real XML AST to extract
 * slide list, canvas size, theme colors, text anchors, table anchors, and image anchors.
 */
export async function inspectPptxTemplate(pptxBytes) {
  const files = await readZip(pptxBytes);
  const presBytes = files.get('ppt/presentation.xml');
  if (!presBytes) throw new Error('Invalid PPTX: missing ppt/presentation.xml');

  const presDoc = parseXml(utf8Decode(presBytes));
  const sldSz = findAll(presDoc.root, 'p:sldSz')[0];
  const widthPx = sldSz ? emuToPx(Number(sldSz.attrs.cx)) : 1280;
  const heightPx = sldSz ? emuToPx(Number(sldSz.attrs.cy)) : 720;

  const presRelsBytes = files.get('ppt/_rels/presentation.xml.rels');
  /** @type {Map<string, string>} */
  const presRelMap = new Map();
  if (presRelsBytes) {
    const rDoc = parseXml(utf8Decode(presRelsBytes));
    for (const rel of findAll(rDoc.root, 'Relationship')) {
      presRelMap.set(rel.attrs.Id, resolveOpcTarget('ppt/presentation.xml', rel.attrs.Target));
    }
  }

  const sldIds = findAll(presDoc.root, 'p:sldId');
  const commentAuthorMap = new Map();
  const authorsBytes = files.get('ppt/commentAuthors.xml');
  if (authorsBytes) {
    const aDoc = parseXml(utf8Decode(authorsBytes));
    if (aDoc.root) {
      for (const au of [...findAll(aDoc.root, 'p:cmAuthor'), ...findAll(aDoc.root, 'p188:author')]) {
        const id = au.attrs.id || au.attrs.userId || '';
        const name = au.attrs.name || au.attrs.initials || id;
        if (id) commentAuthorMap.set(id, name);
      }
    }
  }
  const slides = [];
  for (let i = 0; i < sldIds.length; i++) {
    const rId = sldIds[i].attrs['r:id'];
    const slidePart = presRelMap.get(rId);
    if (!slidePart || !files.has(slidePart)) continue;
    const sDoc = parseXml(utf8Decode(files.get(slidePart)));

    const textAnchors = [];
    for (const sp of findAll(sDoc.root, 'p:sp')) {
      const cNvPr = findAll(sp, 'p:cNvPr')[0];
      const txBody = findChild(sp, 'p:txBody');
      if (!txBody) continue;
      const text = getTextContent(txBody).trim();
      const xfrm = findAll(sp, 'a:xfrm')[0];
      const off = xfrm ? findChild(xfrm, 'a:off') : null;
      const ext = xfrm ? findChild(xfrm, 'a:ext') : null;
      textAnchors.push({
        id: cNvPr?.attrs?.id || '',
        name: cNvPr?.attrs?.name || '',
        text,
        charCount: text.length,
        rect: off && ext
          ? {
              x: emuToPx(Number(off.attrs.x)),
              y: emuToPx(Number(off.attrs.y)),
              w: emuToPx(Number(ext.attrs.cx)),
              h: emuToPx(Number(ext.attrs.cy)),
            }
          : null,
      });
    }

    const tableAnchors = [];
    for (const gf of findAll(sDoc.root, 'p:graphicFrame')) {
      const cNvPr = findAll(gf, 'p:cNvPr')[0];
      const tbl = findAll(gf, 'a:tbl')[0];
      if (!tbl) continue;
      const rows = childElements(tbl, 'a:tr');
      const cells = rows.map((tr) =>
        childElements(tr, 'a:tc').map((tc) => {
          const t = findAll(tc, 'a:t').map((elT) => getTextContent(elT)).join('').trim();
          return t.length > 60 ? `${t.slice(0, 60)}…` : t;
        }),
      );
      tableAnchors.push({
        id: cNvPr?.attrs?.id || '',
        name: cNvPr?.attrs?.name || '',
        rowCount: rows.length,
        colCount: rows[0] ? childElements(rows[0], 'a:tc').length : 0,
        cells,
      });
    }

    const imageAnchors = [];
    for (const pic of findAll(sDoc.root, 'p:pic')) {
      const cNvPr = findAll(pic, 'p:cNvPr')[0];
      const blip = findAll(pic, 'a:blip')[0];
      const srcRectEl = findAll(pic, 'a:srcRect')[0];
      const xfrm = findAll(pic, 'a:xfrm')[0];
      const off = xfrm ? findChild(xfrm, 'a:off') : null;
      const ext = xfrm ? findChild(xfrm, 'a:ext') : null;
      imageAnchors.push({
        id: cNvPr?.attrs?.id || '',
        name: cNvPr?.attrs?.name || '',
        embedRelId: blip?.attrs?.['r:embed'] || '',
        hasMask: Boolean(srcRectEl),
        rect: off && ext
          ? {
              x: Math.round(emuToPx(Number(off.attrs.x))),
              y: Math.round(emuToPx(Number(off.attrs.y))),
              w: Math.round(emuToPx(Number(ext.attrs.cx))),
              h: Math.round(emuToPx(Number(ext.attrs.cy))),
            }
          : null,
      });
    }

    const hidden = sDoc.root?.attrs?.show === '0';
    const comments = [];
    const sRelsBytes = files.get(relsPathForPart(slidePart));
    if (sRelsBytes) {
      const srDoc = parseXml(utf8Decode(sRelsBytes));
      for (const rel of findAll(srDoc.root, 'Relationship')) {
        const rType = String(rel.attrs.Type || '').toLowerCase();
        const rTarget = String(rel.attrs.Target || '');
        if (!rType.includes('comment') && !rTarget.toLowerCase().includes('comment')) continue;
        const cmPart = resolveOpcTarget(slidePart, rTarget);
        if (!cmPart || !files.has(cmPart)) continue;
        const cmDoc = parseXml(utf8Decode(files.get(cmPart)));
        if (!cmDoc.root) continue;
        // Legacy PPTX comments: <p:cm authorId="..." dt="..."> <p:pos x y/> <p:text>...</p:text>
        for (const cm of findAll(cmDoc.root, 'p:cm')) {
          const authorId = cm.attrs.authorId || '';
          const author = commentAuthorMap.get(authorId) || (authorId ? `Author ${authorId}` : 'Unknown');
          const createdAt = cm.attrs.dt || '';
          const textEl = findChild(cm, 'p:text');
          const text = textEl ? getTextContent(textEl).trim() : '';
          const posEl = findChild(cm, 'p:pos');
          const rawX = posEl ? Number(posEl.attrs.x || 0) : 0;
          const rawY = posEl ? Number(posEl.attrs.y || 0) : 0;
          const posPx = {
            x: Math.round((rawX > 20000 ? emuToPx(rawX) : rawX / 6) * 100) / 100,
            y: Math.round((rawY > 20000 ? emuToPx(rawY) : rawY / 6) * 100) / 100,
          };
          comments.push({ author, text, createdAt, posPx });
        }
        // Modern PPTX comments: <p188:cm> / <cm> with <p188:txBody> or <a:t>
        for (const cm of [...findAll(cmDoc.root, 'p188:cm'), ...findAll(cmDoc.root, 'cm')]) {
          const authorId = cm.attrs.authorId || '';
          const author = commentAuthorMap.get(authorId) || (authorId ? `Author ${authorId}` : 'Unknown');
          const createdAt = cm.attrs.created || cm.attrs.dt || '';
          const textParts = findAll(cm, 'a:t').map((t) => getTextContent(t)).filter(Boolean);
          const text = textParts.join('').trim();
          const posEl = findChild(cm, 'p188:pos') || findChild(cm, 'pos');
          const rawX = posEl ? Number(posEl.attrs.x || 0) : 0;
          const rawY = posEl ? Number(posEl.attrs.y || 0) : 0;
          const posPx = {
            x: Math.round((rawX > 20000 ? emuToPx(rawX) : rawX / 6) * 100) / 100,
            y: Math.round((rawY > 20000 ? emuToPx(rawY) : rawY / 6) * 100) / 100,
          };
          if (text || authorId) {
            comments.push({ author, text, createdAt, posPx });
          }
        }
      }
    }

    slides.push({
      slideIndex: i + 1,
      partPath: slidePart,
      hidden,
      comments,
      textAnchors,
      tableAnchors,
      imageAnchors,
    });
  }

  const totalCommentsCount = slides.reduce((sum, s) => sum + (s.comments?.length || 0), 0);
  const hiddenSlides = slides.filter((s) => s.hidden).map((s) => s.slideIndex);

  return {
    widthPx,
    heightPx,
    slideCount: slides.length,
    totalCommentsCount,
    hiddenSlides,
    themeColors: extractThemeColorMapAst(files),
    slides,
  };
}

/**
 * Step (a): Subset, reorder, or clone slides in a `.pptx` ZIP map via pure XML AST.
 */
export function selectSlidesAst(files, selectIndices) {
  const presBytes = files.get('ppt/presentation.xml');
  const relsBytes = files.get('ppt/_rels/presentation.xml.rels');
  if (!presBytes || !relsBytes) throw new Error('Invalid PPTX: missing presentation.xml or rels');

  const presDoc = parseXml(utf8Decode(presBytes));
  const relsDoc = parseXml(utf8Decode(relsBytes));
  const ctBytes = files.get('[Content_Types].xml');
  const ctDoc = ctBytes ? parseXml(utf8Decode(ctBytes)) : null;

  const sldIdLst = findAll(presDoc.root, 'p:sldIdLst')[0];
  if (!sldIdLst) throw new Error('Invalid PPTX: missing p:sldIdLst');

  const existingSldIds = childElements(sldIdLst, 'p:sldId');
  const existingRels = findAll(relsDoc.root, 'Relationship');
  const relById = new Map(existingRels.map((r) => [r.attrs.Id, r]));

  let maxSlideNum = 0;
  for (const name of files.keys()) {
    const m = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
    if (m) maxSlideNum = Math.max(maxSlideNum, Number(m[1]));
  }
  let maxRelNum = existingRels.reduce((m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0), 0);
  let maxSldIdVal = existingSldIds.reduce((m, s) => Math.max(m, Number(s.attrs.id) || 255), 255);

  const usedOrigIndices = new Set();
  const newSldIdNodes = [];

  for (const oneBasedIdx of selectIndices) {
    const origNode = existingSldIds[oneBasedIdx - 1];
    if (!origNode) continue;
    const origRel = relById.get(origNode.attrs['r:id']);
    if (!origRel) continue;

    if (!usedOrigIndices.has(oneBasedIdx)) {
      usedOrigIndices.add(oneBasedIdx);
      newSldIdNodes.push(cloneXml(origNode));
    } else {
      const origPart = resolveOpcTarget('ppt/presentation.xml', origRel.attrs.Target);
      const origXml = files.get(origPart);
      if (!origXml) continue;

      maxSlideNum++;
      maxRelNum++;
      maxSldIdVal++;
      const newSlidePart = `ppt/slides/slide${maxSlideNum}.xml`;
      files.set(newSlidePart, new Uint8Array(origXml));

      const origRelsPath = relsPathForPart(origPart);
      const origSlideRels = files.get(origRelsPath);
      if (origSlideRels) {
        const clonedRelsDoc = parseXml(utf8Decode(origSlideRels));
        for (const rel of findAll(clonedRelsDoc.root, 'Relationship')) {
          const relType = rel.attrs.Type || '';
          if (relType.endsWith('/chart')) {
            const origChartPart = resolveOpcTarget(origPart, rel.attrs.Target);
            if (origChartPart && files.has(origChartPart)) {
              let nextC = 1;
              for (const k of files.keys()) {
                const cm = k.match(/^ppt\/charts\/chart(\d+)\.xml$/);
                if (cm) nextC = Math.max(nextC, Number(cm[1]) + 1);
              }
              const newChartPart = `ppt/charts/chart${nextC}.xml`;
              files.set(newChartPart, new Uint8Array(files.get(origChartPart)));
              rel.attrs.Target = `../charts/chart${nextC}.xml`;
              const origChartRels = files.get(relsPathForPart(origChartPart));
              if (origChartRels) {
                const cRelsDoc = parseXml(utf8Decode(origChartRels));
                for (const cRel of findAll(cRelsDoc.root, 'Relationship')) {
                  if (cRel.attrs.Type?.endsWith('/package') || String(cRel.attrs.Target || '').endsWith('.xlsx')) {
                    const origXlsx = resolveOpcTarget(origChartPart, cRel.attrs.Target);
                    if (origXlsx && files.has(origXlsx)) {
                      const newXlsx = `ppt/embeddings/chart${nextC}.xlsx`;
                      files.set(newXlsx, new Uint8Array(files.get(origXlsx)));
                      cRel.attrs.Target = `../embeddings/chart${nextC}.xlsx`;
                    }
                  }
                }
                files.set(relsPathForPart(newChartPart), utf8Encode(serializeXml(cRelsDoc)));
              }
              if (ctDoc?.root) {
                ctDoc.root.children.push(el('Override', { PartName: `/${newChartPart}`, ContentType: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml' }));
              }
            }
          } else if (relType.endsWith('/notesSlide')) {
            const origNotesPart = resolveOpcTarget(origPart, rel.attrs.Target);
            if (origNotesPart && files.has(origNotesPart)) {
              let nextN = 1;
              for (const k of files.keys()) {
                const nm = k.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/);
                if (nm) nextN = Math.max(nextN, Number(nm[1]) + 1);
              }
              const newNotesPart = `ppt/notesSlides/notesSlide${nextN}.xml`;
              files.set(newNotesPart, new Uint8Array(files.get(origNotesPart)));
              rel.attrs.Target = `../notesSlides/notesSlide${nextN}.xml`;
              files.set(relsPathForPart(newNotesPart), utf8Encode(`${XML_DECL}${serializeXml(el('Relationships', { xmlns: OOXML_NS.rel }, [el('Relationship', { Id: 'rId1', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide', Target: `../slides/slide${maxSlideNum}.xml` })]))}`));
              if (ctDoc?.root) {
                ctDoc.root.children.push(el('Override', { PartName: `/${newNotesPart}`, ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml' }));
              }
            }
          }
        }
        files.set(relsPathForPart(newSlidePart), utf8Encode(serializeXml(clonedRelsDoc)));
      }

      const newRId = `rId${maxRelNum}`;
      relsDoc.root.children.push(
        el('Relationship', {
          Id: newRId,
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
          Target: `slides/slide${maxSlideNum}.xml`,
        }),
      );

      if (ctDoc?.root) {
        ctDoc.root.children.push(
          el('Override', {
            PartName: `/${newSlidePart}`,
            ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
          }),
        );
      }

      newSldIdNodes.push(el('p:sldId', { id: String(maxSldIdVal), 'r:id': newRId }));
    }
  }

  const keptRIds = new Set(newSldIdNodes.map((n) => n.attrs['r:id']));
  relsDoc.root.children = relsDoc.root.children.filter((c) => {
    if (c.type !== 'element' || c.name !== 'Relationship') return true;
    if (c.attrs.Type?.endsWith('/slide')) {
      return keptRIds.has(c.attrs.Id);
    }
    return true;
  });

  sldIdLst.children = newSldIdNodes;
  files.set('ppt/presentation.xml', utf8Encode(serializeXml(presDoc)));
  files.set('ppt/_rels/presentation.xml.rels', utf8Encode(serializeXml(relsDoc)));
  if (ctDoc) files.set('[Content_Types].xml', utf8Encode(serializeXml(ctDoc)));

  return { newSlideCount: newSldIdNodes.length };
}

/**
 * Step (b1): Cross-`<a:r>` lossless text replacement on a `<p:sp>` or `<a:tc>` AST node.
 */
export function patchShapeTextAst(containerEl, newParagraphTexts) {
  const txBody = findChild(containerEl, 'p:txBody') || findChild(containerEl, 'a:txBody');
  if (!txBody) return false;

  const existingParas = childElements(txBody, 'a:p');
  const templateP = existingParas[0];
  const templatePPr = templateP ? findChild(templateP, 'a:pPr') : null;
  const templateFirstRun = templateP ? findChild(templateP, 'a:r') : null;
  const templateRPr = templateFirstRun ? findChild(templateFirstRun, 'a:rPr') : null;

  txBody.children = txBody.children.filter((c) => !(c.type === 'element' && c.name === 'a:p'));

  for (let i = 0; i < newParagraphTexts.length; i++) {
    const paraSpec = newParagraphTexts[i];
    const existingP = existingParas[i];
    const pPr = existingP ? findChild(existingP, 'a:pPr') : templatePPr;
    const firstR = existingP ? findChild(existingP, 'a:r') : templateFirstRun;
    const baseRPr = firstR ? findChild(firstR, 'a:rPr') : templateRPr;

    const pChildren = [];
    if (pPr) pChildren.push(cloneXml(pPr));

    if (paraSpec && typeof paraSpec === 'object' && Array.isArray(paraSpec.runs)) {
      for (const rSpec of paraSpec.runs) {
        const rPr = baseRPr ? cloneXml(baseRPr) : el('a:rPr', { lang: 'zh-CN', dirty: '0' });
        if (typeof rSpec.bold === 'boolean') rPr.attrs.b = rSpec.bold ? '1' : '0';
        if (typeof rSpec.italic === 'boolean') rPr.attrs.i = rSpec.italic ? '1' : '0';
        if (typeof rSpec.fontSizePt === 'number') rPr.attrs.sz = String(Math.round(rSpec.fontSizePt * 100));
        if (rSpec.color && typeof rSpec.color === 'string') {
          const hex = rSpec.color.replace(/^#/, '').toUpperCase();
          rPr.children = rPr.children.filter((c) => !(c.type === 'element' && c.name === 'a:solidFill'));
          rPr.children.unshift(el('a:solidFill', {}, [el('a:srgbClr', { val: hex })]));
          enforceChildOrder(rPr);
        }
        if (rSpec.fontFamily && typeof rSpec.fontFamily === 'string') {
          const fam = rSpec.fontFamily.trim();
          if (fam) {
            rPr.children = rPr.children.filter((c) => !(c.type === 'element' && (c.name === 'a:latin' || c.name === 'a:ea' || c.name === 'a:cs')));
            rPr.children.push(el('a:latin', { typeface: fam }), el('a:ea', { typeface: fam }), el('a:cs', { typeface: fam }));
            enforceChildOrder(rPr);
          }
        }
        pChildren.push(el('a:r', {}, [rPr, el('a:t', {}, [String(rSpec.text ?? '')])]));
      }
    } else {
      const runChildren = [];
      if (baseRPr) runChildren.push(cloneXml(baseRPr));
      runChildren.push(el('a:t', {}, [String(paraSpec ?? '')]));
      pChildren.push(el('a:r', {}, runChildren));
    }

    const pNode = el('a:p', {}, pChildren);
    enforceChildOrder(pNode);
    txBody.children.push(pNode);
  }

  enforceChildOrder(txBody);
  return true;
}

/**
 * Step (b2): Patch specific `(rowIdx, colIdx)` cell inside an `<a:tbl>` AST node.
 */
export function patchTableCellTextAst(tblEl, rowIdx, colIdx, newParagraphTexts) {
  const rows = childElements(tblEl, 'a:tr');
  const tr = rows[rowIdx];
  if (!tr) return false;
  const cells = childElements(tr, 'a:tc');
  const tc = cells[colIdx];
  if (!tc) return false;
  return patchShapeTextAst(tc, newParagraphTexts);
}

/**
 * Step (b3): Convert `vert="eaVert"` to `vert="vert270"` on `<a:bodyPr>` for ZH->EN reflow.
 */
export function fixEaVertOrientationAst(root) {
  let fixed = 0;
  for (const bodyPr of findAll(root, 'a:bodyPr')) {
    if (bodyPr.attrs.vert === 'eaVert') {
      bodyPr.attrs.vert = 'vert270';
      fixed++;
    }
  }
  return fixed;
}

/**
 * Step (c): Replace image target on `<p:pic>` AST node with isolated `rId` and
 * mask-preserving `cover` `<a:srcRect>` recalculation.
 */
export function patchPicImageAst(picEl, newRelId, preserveMask = true, opts = {}) {
  const blipFill = findChild(picEl, 'p:blipFill') || findChild(picEl, 'a:blipFill');
  if (!blipFill) return false;
  const blip = findChild(blipFill, 'a:blip');
  if (!blip) return false;
  blip.attrs['r:embed'] = newRelId;

  if (opts.srcRect) {
    blipFill.children = blipFill.children.filter((c) => !(c.type === 'element' && c.name === 'a:srcRect'));
    const sr = opts.srcRect;
    blipFill.children.push(
      el('a:srcRect', {
        l: String(sr.l || 0),
        t: String(sr.t || 0),
        r: String(sr.r || 0),
        b: String(sr.b || 0),
      }),
    );
  } else if (!preserveMask) {
    blipFill.children = blipFill.children.filter((c) => !(c.type === 'element' && c.name === 'a:srcRect'));
  }

  enforceChildOrder(blipFill);
  return true;
}

/**
 * Step (d1): In-place update of native `<c:chart>` series categories & numeric values
 * inside `ppt/charts/chartN.xml`.
 */
export function patchChartXmlDataAst(chartXmlBytes, { categories, series }) {
  const doc = parseXml(utf8Decode(chartXmlBytes));
  if (!doc.root) return null;

  const serNodes = findAll(doc.root, 'c:ser');
  for (let sIdx = 0; sIdx < serNodes.length; sIdx++) {
    const ser = serNodes[sIdx];
    const spec = series?.[sIdx];
    if (!spec) continue;

    if (spec.name !== undefined) {
      const tx = findChild(ser, 'c:tx');
      if (tx) {
        const vNodes = findAll(tx, 'c:v');
        if (vNodes[0]) vNodes[0].children = [{ type: 'text', value: String(spec.name) }];
      }
    }

    if (Array.isArray(categories) && categories.length > 0) {
      const cat = findChild(ser, 'c:cat');
      const strCache = cat ? findAll(cat, 'c:strCache')[0] : null;
      if (strCache) {
        strCache.children = [
          el('c:ptCount', { val: String(categories.length) }),
          ...categories.map((c, idx) => el('c:pt', { idx: String(idx) }, [el('c:v', {}, [String(c)])])),
        ];
      }
    }

    if (Array.isArray(spec.values) && spec.values.length > 0) {
      const val = findChild(ser, 'c:val');
      const numCache = val ? findAll(val, 'c:numCache')[0] : null;
      if (numCache) {
        const fmt = findChild(numCache, 'c:formatCode');
        numCache.children = [
          ...(fmt ? [cloneXml(fmt)] : []),
          el('c:ptCount', { val: String(spec.values.length) }),
          ...spec.values.map((v, idx) => el('c:pt', { idx: String(idx) }, [el('c:v', {}, [String(v)])])),
        ];
      }
    }
  }

  return utf8Encode(serializeXml(doc));
}

/**
 * Sync the embedded `ppt/embeddings/*.xlsx` workbook linked by `chartN.xml.rels`
 * so Microsoft PowerPoint never reverts chart numbers when double-clicked.
 */
async function syncEmbeddedChartXlsxAst(files, chartPart, chartPatch) {
  const chartRelsPath = relsPathForPart(chartPart);
  const relsBytes = files.get(chartRelsPath);
  if (!relsBytes) return false;
  const relsDoc = parseXml(utf8Decode(relsBytes));
  const pkgRel = findAll(relsDoc.root, 'Relationship').find(
    (r) => r.attrs.Type?.endsWith('/package') || String(r.attrs.Target || '').toLowerCase().endsWith('.xlsx'),
  );
  if (!pkgRel) return false;
  const xlsxPart = resolveOpcTarget(chartPart, pkgRel.attrs.Target);
  if (!xlsxPart) return false;
  const xlsxBytes = await buildEmbeddedChartXlsx({
    categories: chartPatch.categories || [],
    series: (chartPatch.series || []).map((s, idx) => ({
      name: s.name ?? `Series ${idx + 1}`,
      values: s.values || [],
    })),
  });
  files.set(xlsxPart, xlsxBytes);
  return true;
}

/**
 * Step (d2): Update or create `ppt/notesSlides/notesSlideN.xml` for a slide.
 */
export function patchSlideNotesAst(files, slidePart, notesText) {
  const slideRelsPath = relsPathForPart(slidePart);
  const relsBytes = files.get(slideRelsPath);
  const relsDoc = relsBytes
    ? parseXml(utf8Decode(relsBytes))
    : parseXml(`${XML_DECL}<Relationships xmlns="${OOXML_NS.rel}"/>`);
  const notesRel = findAll(relsDoc.root, 'Relationship').find((r) => r.attrs.Type?.endsWith('/notesSlide'));
  const lines = String(notesText || '').split(/\r?\n/);

  if (notesRel) {
    const notesPart = resolveOpcTarget(slidePart, notesRel.attrs.Target);
    const notesBytes = notesPart ? files.get(notesPart) : null;
    if (notesBytes) {
      const notesDoc = parseXml(utf8Decode(notesBytes));
      const bodySp = findAll(notesDoc.root, 'p:sp').find((sp) => {
        const ph = findAll(sp, 'p:ph')[0];
        return ph?.attrs?.type === 'body';
      }) || findAll(notesDoc.root, 'p:sp')[0];
      if (bodySp && patchShapeTextAst(bodySp, lines)) {
        files.set(notesPart, utf8Encode(serializeXml(notesDoc)));
        return true;
      }
    }
  }

  let nextN = 1;
  for (const k of files.keys()) {
    const m = k.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/);
    if (m) nextN = Math.max(nextN, Number(m[1]) + 1);
  }
  const newNotesPart = `ppt/notesSlides/notesSlide${nextN}.xml`;
  const existingRels = findAll(relsDoc.root, 'Relationship');
  const maxR = existingRels.reduce((m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0), 0);
  const newRId = `rId${maxR + 1}`;
  relsDoc.root.children.push(
    el('Relationship', {
      Id: newRId,
      Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
      Target: `../notesSlides/notesSlide${nextN}.xml`,
    }),
  );
  files.set(slideRelsPath, utf8Encode(serializeXml(relsDoc)));

  const notesXml = `${XML_DECL}${serializeXml(
    el('p:notes', { 'xmlns:a': OOXML_NS.a, 'xmlns:r': OOXML_NS.r, 'xmlns:p': OOXML_NS.p }, [
      el('p:cSld', {}, [
        el('p:spTree', {}, [
          el('p:nvGrpSpPr', {}, [el('p:cNvPr', { id: '1', name: '' }), el('p:cNvGrpSpPr'), el('p:nvPr')]),
          el('p:grpSpPr'),
          el('p:sp', {}, [
            el('p:nvSpPr', {}, [
              el('p:cNvPr', { id: '2', name: 'Notes Placeholder' }),
              el('p:cNvSpPr', { txBox: '1' }),
              el('p:nvPr', {}, [el('p:ph', { type: 'body', idx: '1' })]),
            ]),
            el('p:spPr'),
            el('p:txBody', {}, [
              el('a:bodyPr'),
              el('a:lstStyle'),
              ...lines.map((line) => el('a:p', {}, [el('a:r', {}, [el('a:rPr', { lang: 'zh-CN' }), el('a:t', {}, [line])])])),
            ]),
          ]),
        ]),
      ]),
    ]),
  )}`;
  files.set(newNotesPart, utf8Encode(notesXml));
  const slideFileName = slidePart.split('/').pop();
  files.set(
    relsPathForPart(newNotesPart),
    utf8Encode(`${XML_DECL}${serializeXml(el('Relationships', { xmlns: OOXML_NS.rel }, [el('Relationship', { Id: 'rId1', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide', Target: `../slides/${slideFileName}` })]))}`),
  );
  const ctBytes = files.get('[Content_Types].xml');
  if (ctBytes) {
    const ctDoc = parseXml(utf8Decode(ctBytes));
    if (ctDoc.root && !findAll(ctDoc.root, 'Override').some((o) => o.attrs.PartName === `/${newNotesPart}`)) {
      ctDoc.root.children.push(el('Override', { PartName: `/${newNotesPart}`, ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml' }));
      files.set('[Content_Types].xml', utf8Encode(serializeXml(ctDoc)));
    }
  }
  return true;
}

/**
 * Remap `<a:schemeClr val="...">` elements inside an XML AST to concrete `<a:srgbClr>`.
 */
export function remapThemeColorsAst(target, schemeToHex6) {
  const root = target.type === 'document' ? target.root : target;
  if (!root) return 0;
  let count = 0;
  for (const node of findAll(root, 'a:schemeClr')) {
    const key = node.attrs.val;
    if (key && Object.prototype.hasOwnProperty.call(schemeToHex6, key)) {
      node.name = 'a:srgbClr';
      node.attrs.val = schemeToHex6[key].replace(/^#/, '').toUpperCase();
      count++;
    }
  }
  return count;
}

/**
 * OPC Reachability GC Slimming: removes unreachable parts and prunes `[Content_Types].xml`.
 */
export function pruneUnreachableOpcParts(files) {
  const reachable = new Set(['[Content_Types].xml', '_rels/.rels']);
  if (files.has('docProps/core.xml')) reachable.add('docProps/core.xml');
  if (files.has('docProps/app.xml')) reachable.add('docProps/app.xml');
  const queue = [''];

  while (queue.length > 0) {
    const part = queue.shift();
    const relsPath = relsPathForPart(part);
    const relsBytes = files.get(relsPath);
    if (!relsBytes) continue;
    reachable.add(relsPath);
    const relDoc = parseXml(utf8Decode(relsBytes));
    if (!relDoc.root) continue;
    for (const rel of findAll(relDoc.root, 'Relationship')) {
      if (rel.attrs.TargetMode === 'External') continue;
      const targetPart = resolveOpcTarget(part || 'root', rel.attrs.Target);
      if (targetPart && files.has(targetPart) && !reachable.has(targetPart)) {
        reachable.add(targetPart);
        queue.push(targetPart);
      }
    }
  }

  const removedParts = [];
  for (const name of Array.from(files.keys())) {
    if (!reachable.has(name)) {
      files.delete(name);
      removedParts.push(name);
    }
  }

  const ctBytes = files.get('[Content_Types].xml');
  if (ctBytes && removedParts.length > 0) {
    const ctDoc = parseXml(utf8Decode(ctBytes));
    if (ctDoc.root) {
      ctDoc.root.children = ctDoc.root.children.filter((c) => {
        if (c.type !== 'element' || c.name !== 'Override') return true;
        const partName = (c.attrs.PartName || '').replace(/^\/+/, '');
        return reachable.has(partName);
      });
      files.set('[Content_Types].xml', utf8Encode(serializeXml(ctDoc)));
    }
  }

  return { keptCount: files.size, removedParts };
}

/**
 * Cryptographic C14N Recolor-Only Lock.
 */
export function verifyRecolorOnlyC14N(beforeXml, afterXml) {
  const a = canonicalizeXml(parseXml(beforeXml), { stripColors: true });
  const b = canonicalizeXml(parseXml(afterXml), { stripColors: true });
  return a === b;
}

/**
 * Helper to extract solid color from an OOXML element (`<a:solidFill>`) with HSL `lumMod`/`lumOff`.
 */
function extractSolidFillFromAst(parentEl, themeColors) {
  const solid = findChild(parentEl, 'a:solidFill');
  if (!solid) return undefined;
  const srgb = findChild(solid, 'a:srgbClr');
  const scheme = findChild(solid, 'a:schemeClr');
  const colorNode = srgb || scheme;
  if (!colorNode) return undefined;

  let hex = srgb
    ? `#${String(srgb.attrs.val || '000000').toUpperCase()}`
    : (themeColors[scheme.attrs.val] || DEFAULT_THEME_COLORS[scheme.attrs.val] || '#111827');

  const lumModEl = findChild(colorNode, 'a:lumMod');
  const lumOffEl = findChild(colorNode, 'a:lumOff');
  if (lumModEl || lumOffEl) {
    hex = applyOoxmlColorTransformsHsl(hex, {
      lumMod: lumModEl ? Number(lumModEl.attrs.val) : undefined,
      lumOff: lumOffEl ? Number(lumOffEl.attrs.val) : undefined,
    });
  }

  const alphaEl = findChild(colorNode, 'a:alpha');
  const alpha = alphaEl ? Number(alphaEl.attrs.val) / 100000 : 1;
  return { kind: 'solid', color: resolveColorToRGBA(hex, themeColors, alpha) };
}

/**
 * Step (e): Reverse-parse an OOXML slide XML AST (including nested `<p:grpSp>` affine flattening
 * AND real `<a:tbl>` cell text + fill parsing) into a `ResolvedSlide` for Gates `G04–G08` & `G11`.
 */
export function parsePptxSlideAstToResolvedSlide(files, slidePart, { slideIndex = 1, widthPx = 1280, heightPx = 720, themeColors = {}, fontRegistry = new FontRegistry() } = {}) {
  const xmlBytes = files.get(slidePart);
  if (!xmlBytes) throw new Error(`Slide part not found: ${slidePart}`);
  const doc = parseXml(utf8Decode(xmlBytes));
  const spTree = findAll(doc.root, 'p:spTree')[0];
  const mergedTheme = { ...DEFAULT_THEME_COLORS, ...themeColors };

  const bgPr = findAll(doc.root, 'p:bgPr')[0];
  const bgFill = (bgPr && extractSolidFillFromAst(bgPr, mergedTheme)) || {
    kind: 'solid',
    color: resolveColorToRGBA('#FFFFFF', mergedTheme, 1),
  };

  const nodes = [];
  let zIdx = 0;

  const parseTxBody = (txBody, box) => {
    const bodyPr = findChild(txBody, 'a:bodyPr');
    const padL = bodyPr?.attrs?.lIns !== undefined ? emuToPx(Number(bodyPr.attrs.lIns)) : 6;
    const padT = bodyPr?.attrs?.tIns !== undefined ? emuToPx(Number(bodyPr.attrs.tIns)) : 4;
    const padR = bodyPr?.attrs?.rIns !== undefined ? emuToPx(Number(bodyPr.attrs.rIns)) : 6;
    const padB = bodyPr?.attrs?.bIns !== undefined ? emuToPx(Number(bodyPr.attrs.bIns)) : 4;

    const paras = childElements(txBody, 'a:p');
    if (paras.length === 0) return undefined;
    const normParas = [];
    const mapAlgn = (algn) => {
      if (algn === 'ctr') return 'center';
      if (algn === 'r') return 'right';
      if (algn === 'just') return 'justify';
      return 'left';
    };
    for (const p of paras) {
      const pPr = findChild(p, 'a:pPr');
      const align = mapAlgn(pPr?.attrs?.algn);
      const runs = [];
      for (const r of childElements(p, 'a:r')) {
        const t = getTextContent(findChild(r, 'a:t') || r);
        const rPr = findChild(r, 'a:rPr');
        const sz = rPr?.attrs?.sz ? Number(rPr.attrs.sz) / 100 : 14;
        const fill = rPr ? extractSolidFillFromAst(rPr, mergedTheme) : null;
        const latinEl = rPr ? findChild(rPr, 'a:latin') : null;
        const eaEl = rPr ? findChild(rPr, 'a:ea') : null;
        runs.push({
          text: t,
          fontFamily: latinEl?.attrs?.typeface || 'Inter',
          fontFamilyEA: eaEl?.attrs?.typeface || 'PingFang SC',
          fontSizePt: sz,
          bold: rPr?.attrs?.b === '1',
          italic: rPr?.attrs?.i === '1',
          underline: false,
          color: fill?.color || resolveColorToRGBA('#111827', mergedTheme, 1),
          letterSpacingPx: 0,
        });
      }
      if (runs.length > 0) {
        normParas.push({ align, lineHeight: 1.25, spaceBefore: 0, spaceAfter: 0, runs });
      }
    }
    if (normParas.length === 0) return undefined;
    const layout = layoutParagraphs(
      normParas,
      {
        x: box.xPx + padL,
        y: box.yPx + padT,
        w: Math.max(4, box.wPx - padL - padR),
        h: Math.max(4, box.hPx - padT - padB),
      },
      'top',
      fontRegistry,
    );
    return { ...layout, padPx: { top: padT, right: padR, bottom: padB, left: padL } };
  };

  const walkTree = (container, groupStack) => {
    for (const child of childElements(container)) {
      if (child.name === 'p:grpSp') {
        const grpSpPr = findChild(child, 'p:grpSpPr');
        const xfrm = grpSpPr ? findChild(grpSpPr, 'a:xfrm') : null;
        const off = xfrm ? findChild(xfrm, 'a:off') : null;
        const ext = xfrm ? findChild(xfrm, 'a:ext') : null;
        const chOff = xfrm ? findChild(xfrm, 'a:chOff') : null;
        const chExt = xfrm ? findChild(xfrm, 'a:chExt') : null;
        const gXfrm = off && ext
          ? {
              x: emuToPx(Number(off.attrs.x)),
              y: emuToPx(Number(off.attrs.y)),
              w: emuToPx(Number(ext.attrs.cx)),
              h: emuToPx(Number(ext.attrs.cy)),
              chX: chOff ? emuToPx(Number(chOff.attrs.x)) : 0,
              chY: chOff ? emuToPx(Number(chOff.attrs.y)) : 0,
              chW: chExt ? emuToPx(Number(chExt.attrs.cx)) : emuToPx(Number(ext.attrs.cx)),
              chH: chExt ? emuToPx(Number(chExt.attrs.cy)) : emuToPx(Number(ext.attrs.cy)),
              rotDeg: xfrm?.attrs?.rot ? Number(xfrm.attrs.rot) / 60000 : 0,
              flipH: xfrm?.attrs?.flipH === '1',
              flipV: xfrm?.attrs?.flipV === '1',
            }
          : null;
        walkTree(child, gXfrm ? [...groupStack, gXfrm] : groupStack);
        continue;
      }

      if (child.name === 'p:sp' || child.name === 'p:pic' || child.name === 'p:graphicFrame') {
        const cNvPr = findAll(child, 'p:cNvPr')[0];
        const rawName = String(cNvPr?.attrs?.name || '');
        const slotMatch = rawName.match(/^(.*?)\s*\[(slot:[^\]]+)\]\s*$/);
        const id = slotMatch
          ? (slotMatch[1].trim() || cNvPr?.attrs?.id || `node_${zIdx}`)
          : (rawName || cNvPr?.attrs?.id || `node_${zIdx}`);
        const slot = slotMatch ? slotMatch[2].trim() : undefined;
        const spPr = findChild(child, 'p:spPr');
        const xfrm = (spPr ? findChild(spPr, 'a:xfrm') : null) || findChild(child, 'p:xfrm');
        const off = xfrm ? findChild(xfrm, 'a:off') : null;
        const ext = xfrm ? findChild(xfrm, 'a:ext') : null;
        if (!off || !ext) continue;

        let rect = {
          x: emuToPx(Number(off.attrs.x)),
          y: emuToPx(Number(off.attrs.y)),
          w: emuToPx(Number(ext.attrs.cx)),
          h: emuToPx(Number(ext.attrs.cy)),
          rotDeg: xfrm?.attrs?.rot ? Number(xfrm.attrs.rot) / 60000 : 0,
        };
        for (let g = groupStack.length - 1; g >= 0; g--) {
          rect = flattenGroupTransform(groupStack[g], rect);
        }
        const box = makeResolvedBox(rect.x, rect.y, rect.w, rect.h, rect.rotDeg);

        if (child.name === 'p:sp') {
          const fill = spPr ? extractSolidFillFromAst(spPr, mergedTheme) : undefined;
          const ln = spPr ? findChild(spPr, 'a:ln') : null;
          const lnFill = ln ? extractSolidFillFromAst(ln, mergedTheme) : undefined;
          const stroke = ln && lnFill ? { color: lnFill.color, widthPx: ln.attrs.w ? emuToPx(Number(ln.attrs.w)) : 1, dash: 'solid' } : undefined;
          const prstGeom = spPr ? findChild(spPr, 'a:prstGeom') : null;
          const txBody = findChild(child, 'p:txBody');
          const text = txBody ? parseTxBody(txBody, box) : undefined;
          const nvSpPr = findChild(child, 'p:nvSpPr');
          const cNvSpPr = nvSpPr ? findChild(nvSpPr, 'p:cNvSpPr') : null;
          const isTxBox = cNvSpPr?.attrs?.txBox === '1' || (!fill && !stroke && Boolean(text));
          nodes.push(Object.freeze({
            id,
            ...(slot ? { slot } : {}),
            zIndex: zIdx++,
            box,
            kind: isTxBox ? 'textbox' : 'shape',
            preset: prstGeom?.attrs?.prst || 'rect',
            fill,
            stroke,
            text,
          }));
        } else if (child.name === 'p:pic') {
          nodes.push(Object.freeze({
            id,
            ...(slot ? { slot } : {}),
            zIndex: zIdx++,
            box,
            kind: 'image',
            mediaHash: sha256Hex(id),
            mimeType: 'image/png',
            naturalWidthPx: box.wPx,
            naturalHeightPx: box.hPx,
          }));
        } else if (child.name === 'p:graphicFrame') {
          const tblEl = findAll(child, 'a:tbl')[0];
          if (tblEl) {
            const tblGrid = findChild(tblEl, 'a:tblGrid');
            const gridCols = tblGrid ? childElements(tblGrid, 'a:gridCol') : [];
            const colWidthsPx = gridCols.map((gc) => (gc.attrs.w ? emuToPx(Number(gc.attrs.w)) : box.wPx / Math.max(1, gridCols.length)));
            const trEls = childElements(tblEl, 'a:tr');
            const rowHeightsPx = trEls.map((tr) => (tr.attrs.h ? emuToPx(Number(tr.attrs.h)) : box.hPx / Math.max(1, trEls.length)));

            const cells = [];
            let cy = box.yPx;
            for (let r = 0; r < trEls.length; r++) {
              const rh = rowHeightsPx[r] || 32;
              const tcEls = childElements(trEls[r], 'a:tc');
              let cx = box.xPx;
              for (let c = 0; c < tcEls.length; c++) {
                const tc = tcEls[c];
                const baseColW = colWidthsPx[c] || (box.wPx / Math.max(1, tcEls.length));
                if (tc.attrs.hMerge === '1' || tc.attrs.vMerge === '1') {
                  cx += baseColW;
                  continue;
                }
                const colSpan = Math.max(1, Number(tc.attrs.gridSpan) || 1);
                const rowSpan = Math.max(1, Number(tc.attrs.rowSpan) || 1);
                let cw = 0;
                for (let k = 0; k < colSpan; k++) cw += colWidthsPx[c + k] || baseColW;
                let ch = 0;
                for (let k = 0; k < rowSpan; k++) ch += rowHeightsPx[r + k] || rh;

                const cellBox = makeResolvedBox(cx, cy, cw, ch, 0);
                const tcPr = findChild(tc, 'a:tcPr');
                const cellFill = tcPr ? extractSolidFillFromAst(tcPr, mergedTheme) : undefined;
                const tcTxBody = findChild(tc, 'a:txBody');
                const cellText = tcTxBody ? parseTxBody(tcTxBody, cellBox) : undefined;
                cells.push(Object.freeze({
                  row: r,
                  col: c,
                  rowSpan,
                  colSpan,
                  box: cellBox,
                  fill: cellFill,
                  text: cellText,
                }));
                cx += baseColW;
              }
              cy += rh;
            }

            nodes.push(Object.freeze({
              id,
              ...(slot ? { slot } : {}),
              zIndex: zIdx++,
              box,
              kind: 'table',
              colWidthsPx,
              rowHeightsPx,
              cells,
            }));
          } else {
            nodes.push(Object.freeze({
              id,
              ...(slot ? { slot } : {}),
              zIndex: zIdx++,
              box,
              kind: 'chart',
              cells: [],
              series: [],
              categories: [],
            }));
          }
        }
      }
    }
  };

  if (spTree) walkTree(spTree, []);

  return Object.freeze({
    slideIndex,
    phase: 'phase2',
    mode: 'clone',
    background: bgFill,
    nodes: Object.freeze(nodes),
    surgeryOps: Object.freeze([]),
    geometryFingerprint: computeGeometryFingerprint(nodes),
    geometryLockSnapshot: computeGeometryLockSnapshot(nodes),
    speakerNotes: '',
  });
}

/**
 * Reverse-parse an entire `.pptx` `Uint8Array` into a `ResolvedDeck` for `G04–G08` & `G11` QA.
 */
export async function parsePptxToResolvedDeck(pptxBytes, opts = {}) {
  const files = await readZip(pptxBytes);
  const meta = await inspectPptxTemplate(pptxBytes);
  const fontRegistry = opts.fontRegistry || new FontRegistry();
  const slides = meta.slides.map((s) =>
    parsePptxSlideAstToResolvedSlide(files, s.partPath, {
      slideIndex: s.slideIndex,
      widthPx: meta.widthPx,
      heightPx: meta.heightPx,
      themeColors: meta.themeColors,
      fontRegistry,
    }),
  );
  return Object.freeze({
    schemaVersion: '2.0',
    widthPx: meta.widthPx,
    heightPx: meta.heightPx,
    widthEmu: pxToEmu(meta.widthPx),
    heightEmu: pxToEmu(meta.heightPx),
    slides: Object.freeze(slides),
    theme: Object.freeze(meta.themeColors),
    fontReport: Object.freeze([]),
  });
}

/**
 * Step (f): True Master Template Compilation for `mode: "clone"` & `mode: "graft"` (and mixed `compose`).
 * Uses client VI `masterPptxBytes` as OPC base, preserves master/layout/background/shell chrome,
 * executes `surgeryOps` for `clone`, clears body & injects compiled OOXML nodes for `graft`,
 * prunes unreachable OPC parts, and reverse-parses the resulting PPTX for hard-gate convergence.
 *
 * @param {{
 *   resolvedDeck: any,
 *   masterPptxBytes: Uint8Array,
 *   mediaAssets?: Map<string, { width: number, height: number, contentType: string, ext: string, hash: string, bytes: Uint8Array }>,
 *   contract?: any,
 *   fontRegistry?: FontRegistry,
 * }} input
 */
export async function compileDeckWithMasterTemplate({
  resolvedDeck,
  masterPptxBytes,
  mediaAssets = new Map(),
  contract = {},
  fontRegistry = new FontRegistry(),
}) {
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

  const sldIdLst = findAll(presDoc.root, 'p:sldIdLst')[0];
  if (!sldIdLst) throw new Error('Invalid masterTemplate PPTX: missing p:sldIdLst');

  const existingSldIds = childElements(sldIdLst, 'p:sldId');
  const existingPresRels = findAll(presRelsDoc.root, 'Relationship');
  const presRelById = new Map(existingPresRels.map((r) => [r.attrs.Id, r]));

  // Snapshot original master slide XMLs and their .rels before mutating
  /** @type {Array<{ part: string, xml: Uint8Array, rels: Uint8Array | null }>} */
  const masterSlides = existingSldIds.map((node) => {
    const rel = presRelById.get(node.attrs['r:id']);
    const part = rel ? resolveOpcTarget('ppt/presentation.xml', rel.attrs.Target) : null;
    const xml = part ? files.get(part) : null;
    const rels = part ? files.get(relsPathForPart(part)) || null : null;
    return { part, xml: xml ? new Uint8Array(xml) : null, rels: rels ? new Uint8Array(rels) : null };
  });

  // Find default slideLayout target for pure compose slides
  let defaultLayoutTarget = '../slideLayouts/slideLayout1.xml';
  for (const name of files.keys()) {
    const m = name.match(/^ppt\/slideLayouts\/(slideLayout\d+\.xml)$/);
    if (m) { defaultLayoutTarget = `../slideLayouts/${m[1]}`; break; }
  }

  // Track max part numbers to avoid any collision
  let nextSlideNum = 1;
  let nextMediaNum = 1;
  let nextChartNum = 1;
  let nextNotesNum = 1;
  for (const name of files.keys()) {
    let m = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
    if (m) nextSlideNum = Math.max(nextSlideNum, Number(m[1]) + 1);
    m = name.match(/^ppt\/media\/media(\d+)\./);
    if (m) nextMediaNum = Math.max(nextMediaNum, Number(m[1]) + 1);
    m = name.match(/^ppt\/charts\/chart(\d+)\.xml$/);
    if (m) nextChartNum = Math.max(nextChartNum, Number(m[1]) + 1);
    m = name.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/);
    if (m) nextNotesNum = Math.max(nextNotesNum, Number(m[1]) + 1);
  }

  const ensureContentTypeDefault = (ext, contentType) => {
    const cleanExt = ext.replace(/^\./, '').toLowerCase();
    const exists = findAll(ctDoc.root, 'Default').some((d) => String(d.attrs.Extension || '').toLowerCase() === cleanExt);
    if (!exists) {
      ctDoc.root.children.unshift(el('Default', { Extension: cleanExt, ContentType: contentType }));
    }
  };
  const ensureContentTypeOverride = (partName, contentType) => {
    const norm = partName.startsWith('/') ? partName : `/${partName}`;
    const exists = findAll(ctDoc.root, 'Override').some((o) => o.attrs.PartName === norm);
    if (!exists) {
      ctDoc.root.children.push(el('Override', { PartName: norm, ContentType: contentType }));
    }
  };

  // Media registry by hash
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
    ensureContentTypeDefault(ext, asset.contentType || 'image/png');
    const partPath = `ppt/media/media${nextMediaNum++}.${ext}`;
    files.set(partPath, asset.bytes);
    mediaPartByHash.set(hash, partPath);
    return partPath;
  };

  const allocChartPart = async (chartNode) => {
    const cNum = nextChartNum++;
    const chartPart = `ppt/charts/chart${cNum}.xml`;
    const xlsxPart = `ppt/embeddings/chart${cNum}.xlsx`;
    const xlsxBytes = await buildEmbeddedChartXlsx(chartNode);
    files.set(xlsxPart, xlsxBytes);
    files.set(chartPart, utf8Encode(buildChartXml(chartNode, 'rId1')));
    files.set(
      `ppt/charts/_rels/chart${cNum}.xml.rels`,
      utf8Encode(`${XML_DECL}${serializeXml(
        el('Relationships', { xmlns: OOXML_NS.rel }, [
          el('Relationship', {
            Id: 'rId1',
            Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package',
            Target: `../embeddings/chart${cNum}.xlsx`,
          }),
        ]),
      )}`),
    );
    ensureContentTypeDefault('xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    ensureContentTypeOverride(chartPart, 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml');
    return `../charts/chart${cNum}.xml`;
  };

  let maxPresRelNum = existingPresRels.reduce((m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0), 0);
  let nextSldIdVal = existingSldIds.reduce((m, s) => Math.max(m, Number(s.attrs.id) || 255), 255) + 1;

  // Remove old slide rels from presentation.xml.rels (will add newly assembled ones)
  presRelsDoc.root.children = presRelsDoc.root.children.filter((c) => {
    if (c.type !== 'element' || c.name !== 'Relationship') return true;
    return !c.attrs.Type?.endsWith('/slide');
  });

  const newSldIdNodes = [];
  const audit = { clonedCount: 0, graftedCount: 0, composedCount: 0, gcRemoved: [] };
  const safeArea = contract?.safeArea || { top: 56, right: 48, bottom: 40, left: 48 };
  const canvasW = resolvedDeck.widthPx || 1280;
  const canvasH = resolvedDeck.heightPx || 720;

  for (const slide of resolvedDeck.slides) {
    const newSlideNum = nextSlideNum++;
    const newSlidePart = `ppt/slides/slide${newSlideNum}.xml`;
    const newSlideRelsPath = relsPathForPart(newSlidePart);

    let slideDoc;
    let slideRelsDoc;

    if (slide.mode === 'clone' || slide.mode === 'graft') {
      const srcIdx = Math.max(1, slide.sourceSlideIndex || 1) - 1;
      const masterEntry = masterSlides[srcIdx] || masterSlides[0];
      if (!masterEntry || !masterEntry.xml) {
        throw new Error(`Master template slideIndex ${slide.sourceSlideIndex} not found`);
      }
      slideDoc = parseXml(utf8Decode(masterEntry.xml));
      slideRelsDoc = masterEntry.rels
        ? parseXml(utf8Decode(masterEntry.rels))
        : parseXml(`${XML_DECL}<Relationships xmlns="${OOXML_NS.rel}"/>`);

      // Strip old notesSlide rel from cloned master to avoid shared notes collision
      slideRelsDoc.root.children = slideRelsDoc.root.children.filter(
        (c) => !(c.type === 'element' && c.name === 'Relationship' && c.attrs.Type?.endsWith('/notesSlide')),
      );

      // Apply theme color remaps if declared
      const remapOps = (slide.surgeryOps || []).filter((op) => op.op === 'remapThemeColor');
      if (remapOps.length > 0) {
        const map = {};
        for (const op of remapOps) map[op.fromScheme] = op.toColor.hex6;
        remapThemeColorsAst(slideDoc.root, map);
      }

      if (slide.mode === 'clone') {
        audit.clonedCount++;
        // Execute patchText & patchImage surgeryOps on cloned master slide
        for (const op of slide.surgeryOps || []) {
          if (op.op === 'patchText') {
            const newLines = (op.text?.paragraphs || []).map((p) => (p.runs || []).map((r) => r.text).join(''));
            for (const sp of findAll(slideDoc.root, 'p:sp')) {
              const cNvPr = findAll(sp, 'p:cNvPr')[0];
              if (cNvPr && (cNvPr.attrs.id === String(op.targetId) || cNvPr.attrs.name === String(op.targetId))) {
                patchShapeTextAst(sp, newLines.length ? newLines : ['']);
                break;
              }
            }
          } else if (op.op === 'patchImage') {
            const mediaPart = ensureMediaPart(op.mediaHash);
            if (!mediaPart) continue;
            const asset = mediaByHash.get(op.mediaHash);
            const existingRels = findAll(slideRelsDoc.root, 'Relationship');
            const maxR = existingRels.reduce((m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0), 0);
            const newRId = `rId${maxR + 1}`;
            slideRelsDoc.root.children.push(
              el('Relationship', {
                Id: newRId,
                Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
                Target: `../media/${mediaPart.split('/').pop()}`,
              }),
            );
            for (const pic of findAll(slideDoc.root, 'p:pic')) {
              const cNvPr = findAll(pic, 'p:cNvPr')[0];
              if (cNvPr && (cNvPr.attrs.id === String(op.targetId) || cNvPr.attrs.name === String(op.targetId))) {
                const xfrm = findAll(pic, 'a:xfrm')[0];
                const extEl = xfrm ? findChild(xfrm, 'a:ext') : null;
                const frameW = extEl ? emuToPx(Number(extEl.attrs.cx)) : (asset?.width || 400);
                const frameH = extEl ? emuToPx(Number(extEl.attrs.cy)) : (asset?.height || 300);
                const placement = asset
                  ? computeImagePlacementAndCrop({
                      sourceWidth: asset.width,
                      sourceHeight: asset.height,
                      bytes: asset.bytes,
                      frame: { x: 0, y: 0, w: frameW, h: frameH },
                      fit: op.fit || 'cover',
                    })
                  : null;
                patchPicImageAst(pic, newRId, op.preserveMask !== false, placement ? { srcRect: placement.srcRect } : {});
                break;
              }
            }
          }
        }
      } else {
        // mode === 'graft': clear body elements inside safeArea while keeping master shell chrome (header/footer/logo)
        audit.graftedCount++;
        const spTree = findAll(slideDoc.root, 'p:spTree')[0];
        if (spTree) {
          const isInsideBodySafeArea = (nodeEl) => {
            if (nodeEl.name === 'p:nvGrpSpPr' || nodeEl.name === 'p:grpSpPr') return false;
            const spPr = findChild(nodeEl, 'p:spPr');
            const xfrm = (spPr ? findChild(spPr, 'a:xfrm') : null) || findChild(nodeEl, 'p:xfrm') || findAll(nodeEl, 'a:xfrm')[0];
            const off = xfrm ? findChild(xfrm, 'a:off') : null;
            const ext = xfrm ? findChild(xfrm, 'a:ext') : null;
            if (!off || !ext) return true;
            const x = emuToPx(Number(off.attrs.x));
            const y = emuToPx(Number(off.attrs.y));
            const w = emuToPx(Number(ext.attrs.cx));
            const h = emuToPx(Number(ext.attrs.cy));
            const cx = x + w / 2;
            const cy = y + h / 2;
            // Keep header/footer/corner chrome whose center lies outside safeArea vertical interior
            const inBodyY = cy >= safeArea.top && cy <= canvasH - safeArea.bottom;
            const inBodyX = cx >= safeArea.left * 0.5 && cx <= canvasW - safeArea.right * 0.5;
            return inBodyY && inBodyX;
          };

          spTree.children = spTree.children.filter((c) => c.type !== 'element' || !isInsideBodySafeArea(c));

          let maxShapeId = 1;
          for (const cNvPr of findAll(spTree, 'p:cNvPr')) {
            const n = Number(cNvPr.attrs.id);
            if (Number.isInteger(n) && n > maxShapeId) maxShapeId = n;
          }
          const existingRels = findAll(slideRelsDoc.root, 'Relationship');
          const maxR = existingRels.reduce((m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0), 0);

          const newRelItems = [];
          const graftedChildren = await compileResolvedNodesToSpTreeChildren({
            nodes: slide.nodes,
            shapeIdCounter: { value: maxShapeId + 1 },
            relIdCounter: { value: maxR + 1 },
            slideRelItems: newRelItems,
            ensureMediaPart,
            allocChartPart,
          });
          spTree.children.push(...graftedChildren);
          slideRelsDoc.root.children.push(...newRelItems);
        }
      }
    } else {
      // mode === 'compose' inside master-backed deck
      audit.composedCount++;
      const slideRelItems = [
        el('Relationship', {
          Id: 'rId1',
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
          Target: defaultLayoutTarget,
        }),
      ];
      const compiledNodes = await compileResolvedNodesToSpTreeChildren({
        nodes: slide.nodes,
        shapeIdCounter: { value: 2 },
        relIdCounter: { value: 2 },
        slideRelItems,
        ensureMediaPart,
        allocChartPart,
      });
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
          el('p:bg', {}, [el('p:bgPr', {}, [fillEl(slide.background), el('a:effectLst')])]),
          spTree,
        ]),
        el('p:clrMapOvr', {}, [el('a:masterClrMapping')]),
      ]);
      enforceChildOrder(sldRoot);
      slideDoc = { type: 'document', declaration: XML_DECL, children: [sldRoot], root: sldRoot };
      slideRelsDoc = { type: 'document', declaration: XML_DECL, children: [el('Relationships', { xmlns: OOXML_NS.rel }, slideRelItems)], root: null };
      slideRelsDoc.root = slideRelsDoc.children[0];
    }

    // Optional speakerNotes
    if (slide.speakerNotes && slide.speakerNotes.trim()) {
      const nNum = nextNotesNum++;
      const notesPart = `ppt/notesSlides/notesSlide${nNum}.xml`;
      const existingRels = findAll(slideRelsDoc.root, 'Relationship');
      const maxR = existingRels.reduce((m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0), 0);
      const rId = `rId${maxR + 1}`;
      slideRelsDoc.root.children.push(
        el('Relationship', {
          Id: rId,
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
          Target: `../notesSlides/notesSlide${nNum}.xml`,
        }),
      );
      files.set(
        notesPart,
        utf8Encode(`${XML_DECL}${serializeXml(
          el('p:notes', { 'xmlns:a': OOXML_NS.a, 'xmlns:r': OOXML_NS.r, 'xmlns:p': OOXML_NS.p }, [
            el('p:cSld', {}, [
              el('p:spTree', {}, [
                el('p:nvGrpSpPr', {}, [el('p:cNvPr', { id: '1', name: '' }), el('p:cNvGrpSpPr'), el('p:nvPr')]),
                el('p:grpSpPr'),
                el('p:sp', {}, [
                  el('p:nvSpPr', {}, [
                    el('p:cNvPr', { id: '2', name: 'Notes Placeholder' }),
                    el('p:cNvSpPr', { txBox: '1' }),
                    el('p:nvPr', {}, [el('p:ph', { type: 'body', idx: '1' })]),
                  ]),
                  el('p:spPr'),
                  el('p:txBody', {}, [
                    el('a:bodyPr'),
                    el('a:lstStyle'),
                    ...slide.speakerNotes.split(/\r?\n/).map((line) =>
                      el('a:p', {}, [el('a:r', {}, [el('a:rPr', { lang: 'zh-CN' }), el('a:t', {}, [line])])]),
                    ),
                  ]),
                ]),
              ]),
            ]),
          ]),
        )}`),
      );
      files.set(
        `ppt/notesSlides/_rels/notesSlide${nNum}.xml.rels`,
        utf8Encode(`${XML_DECL}${serializeXml(
          el('Relationships', { xmlns: OOXML_NS.rel }, [
            el('Relationship', {
              Id: 'rId1',
              Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
              Target: `../slides/slide${newSlideNum}.xml`,
            }),
          ]),
        )}`),
      );
      ensureContentTypeOverride(notesPart, 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml');
    }

    files.set(newSlidePart, utf8Encode(serializeXml(slideDoc)));
    files.set(newSlideRelsPath, utf8Encode(serializeXml(slideRelsDoc)));
    ensureContentTypeOverride(newSlidePart, 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml');

    const presRId = `rId${++maxPresRelNum}`;
    presRelsDoc.root.children.push(
      el('Relationship', {
        Id: presRId,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
        Target: `slides/slide${newSlideNum}.xml`,
      }),
    );
    newSldIdNodes.push(el('p:sldId', { id: String(nextSldIdVal++), 'r:id': presRId }));
  }

  sldIdLst.children = newSldIdNodes;
  files.set('ppt/presentation.xml', utf8Encode(serializeXml(presDoc)));
  files.set('ppt/_rels/presentation.xml.rels', utf8Encode(serializeXml(presRelsDoc)));
  files.set('[Content_Types].xml', utf8Encode(serializeXml(ctDoc)));

  const gc = pruneUnreachableOpcParts(files);
  audit.gcRemoved = gc.removedParts;

  const pptxBytes = await writeZip(files);
  const parsedDeck = await parsePptxToResolvedDeck(pptxBytes, { fontRegistry });
  // Preserve pre-compile geometryLockSnapshot (incl. repeatContainers & controlled body nodes)
  // on `graft` slides so G10 locks body geometry while G01-G09/G11 audit the merged full slide.
  const mergedSlides = parsedDeck.slides.map((parsedSlide, idx) => {
    const origSlide = resolvedDeck.slides[idx];
    if (!origSlide) return parsedSlide;
    if (origSlide.mode === 'graft') {
      return Object.freeze({
        ...parsedSlide,
        phase: origSlide.phase,
        mode: 'graft',
        graftTransform: origSlide.graftTransform || null,
        geometryFingerprint: origSlide.geometryFingerprint,
        geometryLockSnapshot: origSlide.geometryLockSnapshot,
      });
    }
    return Object.freeze({
      ...parsedSlide,
      phase: origSlide.phase,
      mode: origSlide.mode,
    });
  });
  const mergedDeck = Object.freeze({ ...parsedDeck, slides: Object.freeze(mergedSlides) });
  return { pptxBytes, resolvedDeck: mergedDeck, audit };
}

/**
 * Execute a full `surgery_plan.json` (Path A) on an existing `.pptx` `Uint8Array`.
 */
export async function applySurgeryPlan(pptxBytes, plan, imageBytesMap = new Map()) {
  const files = await readZip(pptxBytes);
  const audit = {
    selectedSlides: null,
    textPatched: 0,
    tableCellsPatched: 0,
    imagesSwapped: 0,
    imageAudit: [],
    chartsPatched: 0,
    chartsXlsxSynced: 0,
    notesPatched: 0,
    eaVertFixed: 0,
    colorsRemapped: 0,
    gcRemoved: [],
  };

  if (Array.isArray(plan.selectSlides) && plan.selectSlides.length > 0) {
    audit.selectedSlides = selectSlidesAst(files, plan.selectSlides);
  }

  const tempBytes = await writeZip(files);
  const meta = await inspectPptxTemplate(tempBytes);
  const slidePartByIndex = new Map(meta.slides.map((s) => [s.slideIndex, s.partPath]));

  const dirtySlides = new Set();
  const docCache = new Map();
  const getSlideDoc = (slideIndex) => {
    const part = slidePartByIndex.get(slideIndex);
    if (!part || !files.has(part)) return null;
    if (!docCache.has(part)) docCache.set(part, parseXml(utf8Decode(files.get(part))));
    return { part, doc: docCache.get(part) };
  };

  if (plan.fixEaVertToVert270 || plan.themeColorRemap) {
    for (const s of meta.slides) {
      const entry = getSlideDoc(s.slideIndex);
      if (!entry) continue;
      if (plan.fixEaVertToVert270) {
        const n = fixEaVertOrientationAst(entry.doc.root);
        if (n > 0) { audit.eaVertFixed += n; dirtySlides.add(entry.part); }
      }
      if (plan.themeColorRemap) {
        const n = remapThemeColorsAst(entry.doc.root, plan.themeColorRemap);
        if (n > 0) { audit.colorsRemapped += n; dirtySlides.add(entry.part); }
      }
    }
  }

  for (const tp of plan.textPatches || []) {
    const entry = getSlideDoc(tp.slideIndex);
    if (!entry) continue;
    for (const sp of findAll(entry.doc.root, 'p:sp')) {
      const cNvPr = findAll(sp, 'p:cNvPr')[0];
      if (cNvPr && (cNvPr.attrs.id === String(tp.targetId) || cNvPr.attrs.name === String(tp.targetId))) {
        if (patchShapeTextAst(sp, tp.paragraphs)) {
          audit.textPatched++;
          dirtySlides.add(entry.part);
        }
        break;
      }
    }
  }

  for (const tblPatch of plan.tablePatches || []) {
    const entry = getSlideDoc(tblPatch.slideIndex);
    if (!entry) continue;
    for (const gf of findAll(entry.doc.root, 'p:graphicFrame')) {
      const cNvPr = findAll(gf, 'p:cNvPr')[0];
      if (!cNvPr || (cNvPr.attrs.id !== String(tblPatch.targetId) && cNvPr.attrs.name !== String(tblPatch.targetId))) continue;
      const tbl = findAll(gf, 'a:tbl')[0];
      if (tbl && patchTableCellTextAst(tbl, tblPatch.row, tblPatch.col, tblPatch.paragraphs)) {
        audit.tableCellsPatched++;
        dirtySlides.add(entry.part);
      }
      break;
    }
  }

  let mediaSeq = 1;
  for (const ip of plan.imagePatches || []) {
    const entry = getSlideDoc(ip.slideIndex);
    const imgBytes = imageBytesMap.get(ip.imageKey || ip.src);
    if (!entry || !imgBytes) continue;

    for (const pic of findAll(entry.doc.root, 'p:pic')) {
      const cNvPr = findAll(pic, 'p:cNvPr')[0];
      if (!cNvPr || (cNvPr.attrs.id !== String(ip.targetId) && cNvPr.attrs.name !== String(ip.targetId))) continue;

      const info = inspectImageBytes(imgBytes, ip.ext || '.png');
      const ext = info.contentType === 'image/jpeg' ? 'jpg' : 'png';
      const newMediaName = `image_surgery_${Date.now()}_${mediaSeq++}.${ext}`;
      const newMediaPart = `ppt/media/${newMediaName}`;
      files.set(newMediaPart, imgBytes);

      const sRelsPath = relsPathForPart(entry.part);
      const sRelsDoc = files.has(sRelsPath)
        ? parseXml(utf8Decode(files.get(sRelsPath)))
        : parseXml('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>');
      const existingRels = findAll(sRelsDoc.root, 'Relationship');
      const maxR = existingRels.reduce((m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0), 0);
      const newRId = `rId${maxR + 1}`;
      sRelsDoc.root.children.push(
        el('Relationship', {
          Id: newRId,
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
          Target: `../media/${newMediaName}`,
        }),
      );
      files.set(sRelsPath, utf8Encode(serializeXml(sRelsDoc)));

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
      dirtySlides.add(entry.part);
      audit.imagesSwapped++;
      audit.imageAudit.push({
        slideIndex: ip.slideIndex,
        targetId: ip.targetId,
        newRelId: newRId,
        newMediaPart,
        preservedMask: ip.preserveMask !== false,
        sourceSize: { w: info.width, h: info.height },
        frameSize: { w: Math.round(frameW), h: Math.round(frameH) },
        srcRect: placement.srcRect,
      });
      break;
    }
  }

  // Step (d1): Chart XML + embedded .xlsx dual-write sync
  for (const cp of plan.chartPatches || []) {
    const part = slidePartByIndex.get(cp.slideIndex);
    if (!part) continue;
    const sRelsBytes = files.get(relsPathForPart(part));
    if (!sRelsBytes) continue;
    const sRelsDoc = parseXml(utf8Decode(sRelsBytes));
    const chartRels = findAll(sRelsDoc.root, 'Relationship').filter((r) => r.attrs.Type?.endsWith('/chart'));
    const targetRel = chartRels[cp.chartIndex || 0];
    if (!targetRel) continue;
    const chartPart = resolveOpcTarget(part, targetRel.attrs.Target);
    if (!chartPart || !files.has(chartPart)) continue;
    const updated = patchChartXmlDataAst(files.get(chartPart), cp);
    if (updated) {
      files.set(chartPart, updated);
      audit.chartsPatched++;
      if (await syncEmbeddedChartXlsxAst(files, chartPart, cp)) {
        audit.chartsXlsxSynced++;
      }
    }
  }

  for (const np of plan.notesPatches || []) {
    const part = slidePartByIndex.get(np.slideIndex);
    if (part && patchSlideNotesAst(files, part, np.notes)) {
      audit.notesPatched++;
    }
  }

  for (const part of dirtySlides) {
    files.set(part, utf8Encode(serializeXml(docCache.get(part))));
  }

  const gc = pruneUnreachableOpcParts(files);
  audit.gcRemoved = gc.removedParts;

  const outBytes = await writeZip(files);
  const resolvedDeck = await parsePptxToResolvedDeck(outBytes);
  return { pptxBytes: outBytes, audit, resolvedDeck };
}

/**
 * Backwards-compatible wrapper for simple in-place text patches.
 */
export async function applyInPlaceTextSurgery(pptxBytes, textPatches) {
  const res = await applySurgeryPlan(pptxBytes, { textPatches });
  return { pptxBytes: res.pptxBytes, patchedCount: res.audit.textPatched, gcRemoved: res.audit.gcRemoved };
}
