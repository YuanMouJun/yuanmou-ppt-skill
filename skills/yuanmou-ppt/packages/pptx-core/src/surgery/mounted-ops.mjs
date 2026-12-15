/**
 * ADR-055: 100% Browser-Isomorphic Mounted `.pptx` Revision Primitives.
 *
 * Keeps `surgery/mount.mjs` strictly under its G13c line budget while providing:
 *   1. `extractMountedSkin(mounted)` — derives `skin_deck.json` (palette, fonts,
 *      transparent-over-master flag, shared full-bleed backdrop, detected footer).
 *   2. `applyMountedDeckPatchAst(mounted, patch)` — pure XML AST deck-wide / targeted
 *      font swap (slides + theme1.xml including `script="Hans|Hant"`), style-preserving
 *      cross-slide text replacements, and opt-in edge-band static page renumbering.
 *   3. `insertCapsuleIntoMountedPackage(mounted, opts)` — stitches a lock-verified
 *      `capsule.json` directly into a mounted `.pptx` with optional in-place
 *      `replacePageId` (inheriting the replaced slide's own `slideLayout`, section,
 *      and `pageId`, with `capsule.canvas.heightPx`-aware `emuScale` and zero
 *      duplicate dynamic page numbers).
 *
 * Strictly zero `node:*` imports, zero `Buffer`, zero `process.*`.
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
import { pxToEmu } from '../units.mjs';
import { utf8Decode, utf8Encode, base64ToBytes, sha256Hex } from '../util/bytes.mjs';
import { OOXML_NS } from '../backends/ooxml.mjs';
import { scaleOoxmlAstEmu } from './mount.mjs';

function resolveOpcTargetSafe(sourcePart, relTarget) {
  if (!relTarget || /^(?:https?:|mailto:)/i.test(relTarget)) return null;
  let clean = relTarget.split('#')[0];
  try { clean = decodeURIComponent(clean); } catch { /* keep raw */ }
  if (clean.startsWith('/')) return clean.slice(1);
  const base = sourcePart.split('/').slice(0, -1);
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') base.pop();
    else base.push(seg);
  }
  return base.join('/');
}

function relsPathForPart(partPath) {
  if (!partPath) return '_rels/.rels';
  const idx = partPath.lastIndexOf('/');
  return idx === -1 ? `_rels/${partPath}.rels` : `${partPath.slice(0, idx)}/_rels/${partPath.slice(idx + 1)}.rels`;
}

function normalizeHex6(raw, fallback = null) {
  const s = String(raw || '').trim().replace(/^#/, '').toUpperCase();
  return /^[0-9A-F]{6}$/.test(s) ? `#${s}` : fallback;
}

function readBgInfoFromXml(xmlBytes) {
  if (!xmlBytes) return { hasNonWhiteBg: false, solidHex: null, blipRelId: null };
  const doc = parseXml(utf8Decode(xmlBytes));
  if (!doc.root) return { hasNonWhiteBg: false, solidHex: null, blipRelId: null };
  const bg = findAll(doc.root, 'p:bg')[0];
  if (!bg) return { hasNonWhiteBg: false, solidHex: null, blipRelId: null };
  const blip = findAll(bg, 'a:blip')[0];
  if (blip?.attrs?.['r:embed']) {
    return { hasNonWhiteBg: true, solidHex: null, blipRelId: blip.attrs['r:embed'] };
  }
  if (findAll(bg, 'a:gradFill').length > 0 || findAll(bg, 'a:pattFill').length > 0) {
    return { hasNonWhiteBg: true, solidHex: null, blipRelId: null };
  }
  const srgb = findAll(bg, 'a:srgbClr')[0];
  const hex = normalizeHex6(srgb?.attrs?.val);
  if (hex) {
    return { hasNonWhiteBg: hex !== '#FFFFFF', solidHex: hex, blipRelId: null };
  }
  const bgRef = findAll(bg, 'p:bgRef')[0];
  if (bgRef) {
    const scheme = findAll(bgRef, 'a:schemeClr')[0]?.attrs?.val;
    if (scheme && !/^(?:lt1|bg1)$/i.test(scheme)) {
      return { hasNonWhiteBg: true, solidHex: null, blipRelId: null, schemeColor: scheme };
    }
  }
  return { hasNonWhiteBg: false, solidHex: null, blipRelId: null };
}

function hasFullBleedPicInDoc(doc, widthEmu, heightEmu) {
  const canvasArea = Math.max(1, widthEmu * heightEmu);
  for (const pic of findAll(doc.root, 'p:pic')) {
    const xfrm = findAll(pic, 'a:xfrm')[0];
    const ext = xfrm ? findChild(xfrm, 'a:ext') : null;
    if (!ext) continue;
    const area = Number(ext.attrs.cx || 0) * Number(ext.attrs.cy || 0);
    if (area / canvasArea >= 0.85) {
      const blip = findAll(pic, 'a:blip')[0];
      if (blip?.attrs?.['r:embed']) return blip.attrs['r:embed'];
    }
  }
  return null;
}

function readThemeFonts(files) {
  const latin = [];
  const ea = [];
  for (const [name, bytes] of files.entries()) {
    if (!/^ppt\/theme\/theme\d*\.xml$/i.test(name)) continue;
    const doc = parseXml(utf8Decode(bytes));
    if (!doc.root) continue;
    for (const blockName of ['a:majorFont', 'a:minorFont']) {
      const block = findAll(doc.root, blockName)[0];
      if (!block) continue;
      const lat = findChild(block, 'a:latin')?.attrs?.typeface;
      if (lat && !lat.startsWith('+') && !latin.includes(lat)) latin.push(lat);
      const eaEl = findChild(block, 'a:ea')?.attrs?.typeface;
      if (eaEl && !eaEl.startsWith('+') && !ea.includes(eaEl)) ea.push(eaEl);
      for (const f of findAll(block, 'a:font')) {
        if (/^Hans$/i.test(f.attrs?.script || '') && f.attrs?.typeface && !ea.includes(f.attrs.typeface)) {
          ea.push(f.attrs.typeface);
        }
      }
    }
  }
  return { latin, ea };
}

/**
 * Extract a visual skin contract (`skin_deck.json`) from a mounted `.pptx` so
 * redone/inserted slides inherit original colors, fonts, footer, and master/backdrop.
 */
export function extractMountedSkin(mounted) {
  const files = mounted.files;
  const widthEmu = mounted.canvas?.widthEmu || 12192000;
  const heightEmu = mounted.canvas?.heightEmu || 6858000;
  const proportionalWidthPx = mounted.canvas?.proportionalWidthPx || Math.round((720 * widthEmu) / heightEmu);
  const tc = mounted.meta?.themeColors || {};

  // Check whether masters or referenced layouts provide a visual background
  let transparentOverMaster = false;
  let masterBgColor = null;
  for (const [part, bytes] of files.entries()) {
    if (!/^ppt\/slide(?:Masters|Layouts)\/slide(?:Master|Layout)\d+\.xml$/i.test(part)) continue;
    const info = readBgInfoFromXml(bytes);
    if (info.hasNonWhiteBg) {
      transparentOverMaster = true;
      if (info.solidHex && !masterBgColor) masterBgColor = info.solidHex;
      if (!masterBgColor && info.schemeColor && tc[info.schemeColor]) {
        masterBgColor = normalizeHex6(tc[info.schemeColor]);
      }
    } else if (!transparentOverMaster) {
      const doc = parseXml(utf8Decode(bytes));
      if (doc.root && hasFullBleedPicInDoc(doc, widthEmu, heightEmu)) {
        transparentOverMaster = true;
      }
    }
  }

  const order = mounted.slideOrder || [];
  const sampleEntries = order.length >= 4 ? order.slice(1, -1) : order;
  const eaCounts = new Map();
  const latinCounts = new Map();
  const footerCounts = new Map();
  const backdropCounts = new Map();
  let zeroPaddedHits = 0;
  let unpaddedSingleDigitHits = 0;

  for (const entry of sampleEntries) {
    const sBytes = files.get(entry.slidePart);
    if (!sBytes) continue;
    const sDoc = parseXml(utf8Decode(sBytes));
    if (!sDoc.root) continue;

    for (const rPr of findAll(sDoc.root, 'a:rPr')) {
      const ea = findChild(rPr, 'a:ea')?.attrs?.typeface;
      const lat = findChild(rPr, 'a:latin')?.attrs?.typeface;
      if (ea && !ea.startsWith('+')) eaCounts.set(ea, (eaCounts.get(ea) || 0) + 1);
      if (lat && !lat.startsWith('+')) latinCounts.set(lat, (latinCounts.get(lat) || 0) + 1);
    }

    // Detect repeating bottom-edge footer text (exclude 1-3 digit page numbers)
    for (const sp of findAll(sDoc.root, 'p:sp')) {
      if (findAll(sp, 'a:fld').some((f) => String(f.attrs.type || '').toLowerCase() === 'slidenum')) continue;
      const xfrm = findAll(sp, 'a:xfrm')[0];
      const off = xfrm ? findChild(xfrm, 'a:off') : null;
      const ext = xfrm ? findChild(xfrm, 'a:ext') : null;
      if (!off || !ext) continue;
      const yRatio = Number(off.attrs.y || 0) / heightEmu;
      const hRatio = Number(ext.attrs.cy || 0) / heightEmu;
      if (yRatio <= 0.85 || hRatio >= 0.09) continue;
      const txt = findAll(sp, 'a:t').map((t) => getTextContent(t)).join('').trim();
      if (/^0[1-9]$/.test(txt)) zeroPaddedHits++;
      else if (/^[1-9]$/.test(txt)) unpaddedSingleDigitHits++;
      else if (txt && txt.length >= 4 && !/^\d{1,3}$/.test(txt)) {
        footerCounts.set(txt, (footerCounts.get(txt) || 0) + 1);
      }
    }

    // Only extract per-slide shared full-bleed backdrop when master has no background
    if (!transparentOverMaster) {
      const bgInfo = readBgInfoFromXml(sBytes);
      const rId = bgInfo.blipRelId || hasFullBleedPicInDoc(sDoc, widthEmu, heightEmu);
      if (rId) {
        const relsBytes = files.get(relsPathForPart(entry.slidePart));
        if (relsBytes) {
          const rDoc = parseXml(utf8Decode(relsBytes));
          const rel = findAll(rDoc.root, 'Relationship').find((r) => r.attrs.Id === rId);
          const mediaPart = rel ? resolveOpcTargetSafe(entry.slidePart, rel.attrs.Target) : null;
          const mBytes = mediaPart ? files.get(mediaPart) : null;
          if (mBytes && mBytes.length > 0) {
            const hash = sha256Hex(mBytes);
            const cur = backdropCounts.get(hash) || { count: 0, mediaPart, sha256: hash, bytes: mBytes };
            cur.count++;
            backdropCounts.set(hash, cur);
          }
        }
      }
    }
  }

  const sortFreq = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const themeFonts = readThemeFonts(files);
  const eaFonts = [...new Set([...sortFreq(eaCounts), ...themeFonts.ea, 'PingFang SC', 'Microsoft YaHei'])].slice(0, 3);
  const latinFonts = [...new Set([...sortFreq(latinCounts), ...themeFonts.latin, 'Helvetica Neue', 'Arial'])].slice(0, 3);

  let detectedFooterText = '';
  const minFooterSlides = Math.max(2, Math.ceil(sampleEntries.length * 0.4));
  for (const [txt, cnt] of [...footerCounts.entries()].sort((a, b) => b[1] - a[1])) {
    if (cnt >= minFooterSlides) {
      detectedFooterText = txt;
      break;
    }
  }

  let sharedBackdrop = null;
  if (!transparentOverMaster && backdropCounts.size > 0) {
    const top = [...backdropCounts.values()].sort((a, b) => b.count - a.count)[0];
    const threshold = sampleEntries.length <= 2 ? sampleEntries.length : Math.max(2, Math.ceil(sampleEntries.length * 0.5));
    if (top && top.count >= threshold) {
      const mExt = top.mediaPart.match(/(\.[a-z0-9]+)$/i);
      sharedBackdrop = {
        mediaPart: top.mediaPart,
        ext: mExt ? mExt[1].toLowerCase() : '.png',
        sha256: top.sha256,
        slideHits: top.count,
        bytes: top.bytes,
      };
    }
  }

  const bgHex = masterBgColor || normalizeHex6(tc.lt1, '#FFFFFF');
  const palette = {
    bg: bgHex,
    surface: normalizeHex6(tc.lt2, '#F8FAFC'),
    textPrimary: normalizeHex6(tc.dk1, '#1E293B'),
    textMuted: normalizeHex6(tc.dk2, '#64748B'),
    accent1: normalizeHex6(tc.accent1, '#2563EB'),
    accent2: normalizeHex6(tc.accent2, '#F59E0B'),
    border: '#E2E8F0',
  };

  const skinDeck = {
    schemaVersion: '2.3',
    brandLabel: detectedFooterText || 'Mounted Deck',
    canvas: { widthPx: proportionalWidthPx, heightPx: 720 },
    safeArea: { top: 44, right: 48, bottom: 36, left: 48 },
    colorLock: 'srgb',
    palette,
    fonts: { latin: latinFonts, ea: eaFonts },
    mountedSkin: {
      transparentOverMaster,
      recommendedSlideBackground: transparentOverMaster ? 'transparent' : bgHex,
      hasSharedBackdrop: Boolean(sharedBackdrop),
      sharedBackdropPath: null,
      zeroPaddedPageNum: zeroPaddedHits > unpaddedSingleDigitHits,
    },
    chrome: {
      footer: {
        text: detectedFooterText,
        showPageNumber: !mounted.pageNumberAudit?.hasDynamicSlideNum,
        color: 'auto',
        skipPageTypes: ['cover', 'section', 'ending'],
      },
    },
  };

  return { skinDeck, sharedBackdrop, transparentOverMaster, detectedFooterText, masterBgColor };
}

function setFontChildrenOnProps(prEl, { latin, ea, cs }) {
  const drop = new Set();
  if (latin) drop.add('a:latin');
  if (ea) drop.add('a:ea');
  if (cs) drop.add('a:cs');
  if (drop.size === 0) return false;
  prEl.children = (prEl.children || []).filter((c) => !(c.type === 'element' && drop.has(c.name)));
  if (latin) prEl.children.push(el('a:latin', { typeface: latin }));
  if (ea) prEl.children.push(el('a:ea', { typeface: ea }));
  if (cs) prEl.children.push(el('a:cs', { typeface: cs }));
  enforceChildOrder(prEl);
  return true;
}

function replaceTextInParagraphAst(pNode, findStr, replaceStr) {
  if (!findStr) return 0;
  const runs = findAll(pNode, 'a:r');
  if (runs.length === 0) return 0;
  let hits = 0;
  for (const r of runs) {
    const tEl = findChild(r, 'a:t');
    if (!tEl) continue;
    const cur = getTextContent(tEl);
    if (cur.includes(findStr)) {
      const parts = cur.split(findStr);
      hits += parts.length - 1;
      tEl.children = [{ type: 'text', value: parts.join(replaceStr) }];
    }
  }
  // Cross-run fallback when PowerPoint/WPS splits a phrase across sibling <a:r> nodes
  const tEls = runs.map((r) => findChild(r, 'a:t')).filter(Boolean);
  const full = tEls.map((t) => getTextContent(t)).join('');
  if (full.includes(findStr)) {
    const parts = full.split(findStr);
    hits += parts.length - 1;
    tEls[0].children = [{ type: 'text', value: parts.join(replaceStr) }];
    for (let i = 1; i < tEls.length; i++) tEls[i].children = [{ type: 'text', value: '' }];
  }
  return hits;
}

function auditPageNumbersInline(files, slideParts) {
  let dynamicSlideNumCount = 0;
  let staticNumberCount = 0;
  for (const part of slideParts) {
    const bytes = files.get(part);
    if (!bytes) continue;
    const doc = parseXml(utf8Decode(bytes));
    if (!doc.root) continue;
    if (findAll(doc.root, 'a:fld').some((f) => String(f.attrs.type || '').toLowerCase() === 'slidenum')) {
      dynamicSlideNumCount++;
    } else {
      for (const sp of findAll(doc.root, 'p:sp')) {
        const tx = findChild(sp, 'p:txBody');
        if (!tx) continue;
        const txt = findAll(tx, 'a:t').map((t) => getTextContent(t)).join('').trim();
        if (/^\d{1,3}$/.test(txt)) { staticNumberCount++; break; }
      }
    }
  }
  return { hasDynamicSlideNum: dynamicSlideNumCount > 0, dynamicSlideNumCount, staticNumberCount };
}

/**
 * Pure XML AST deck-wide or scoped batch mutation for mounted `.pptx`:
 *   - `fontSwap`: string or `{ latin, ea, cs }` (updates slides + `theme1.xml` incl. `script="Hans|Hant"`)
 *   - `textReplacements`: `Array<{ find, replace }>` (style-preserving across shapes & tables)
 *   - `renumberStatic`: opt-in edge-band-only static slide renumbering (never touches KPIs/years)
 *   - `excludePageIds` / `includePageIds`: skip freshly replaced slides or scope to subset
 */
export function applyMountedDeckPatchAst(mounted, patch = {}) {
  const files = mounted.files;
  const order = mounted.slideOrder || [];
  const includeSet = Array.isArray(patch.includePageIds) && patch.includePageIds.length > 0
    ? new Set(patch.includePageIds.map(String))
    : null;
  const excludeSet = new Set((patch.excludePageIds || []).map(String));

  let fontSpec = null;
  if (typeof patch.fontSwap === 'string' && patch.fontSwap.trim()) {
    const f = patch.fontSwap.trim();
    fontSpec = { latin: f, ea: f, cs: f };
  } else if (patch.fontSwap && typeof patch.fontSwap === 'object') {
    const fallback = String(patch.fontSwap.all || patch.fontSwap.fontFamily || '').trim();
    const ea = String(patch.fontSwap.ea || fallback).trim() || null;
    const latin = String(patch.fontSwap.latin || fallback || ea || '').trim() || null;
    const cs = String(patch.fontSwap.cs || fallback || latin || '').trim() || null;
    if (ea || latin || cs) fontSpec = { latin, ea, cs };
  }

  const replacements = Array.isArray(patch.textReplacements)
    ? patch.textReplacements.filter((r) => r && typeof r.find === 'string' && r.find.length > 0 && typeof r.replace === 'string')
    : [];
  const doRenumber = patch.renumberStatic === true;

  const widthEmu = mounted.canvas?.widthEmu || 12192000;
  const heightEmu = mounted.canvas?.heightEmu || 6858000;
  const slideCount = order.length;

  let deckZeroPadded = typeof patch.zeroPadded === 'boolean' ? patch.zeroPadded : false;
  if (doRenumber && typeof patch.zeroPadded !== 'boolean') {
    for (const ent of order) {
      const b = files.get(ent.slidePart);
      if (!b) continue;
      const d = parseXml(utf8Decode(b));
      if (!d.root) continue;
      for (const sp of findAll(d.root, 'p:sp')) {
        if (findAll(sp, 'a:fld').some((f) => String(f.attrs.type || '').toLowerCase() === 'slidenum')) continue;
        const xfrm = findAll(sp, 'a:xfrm')[0];
        const off = xfrm ? findChild(xfrm, 'a:off') : null;
        const ext = xfrm ? findChild(xfrm, 'a:ext') : null;
        if (!off || !ext) continue;
        const y = Number(off.attrs.y || 0);
        const w = Number(ext.attrs.cx || 0);
        const h = Number(ext.attrs.cy || 0);
        if (!((y / heightEmu > 0.85) || ((y + h) / heightEmu < 0.12)) || h / heightEmu >= 0.08 || w / widthEmu >= 0.15) continue;
        const tx = findChild(sp, 'p:txBody');
        const txt = tx ? findAll(tx, 'a:t').map((t) => getTextContent(t)).join('').trim() : '';
        if (/^0\d$/.test(txt)) {
          deckZeroPadded = true;
          break;
        }
      }
      if (deckZeroPadded) break;
    }
  }

  const report = {
    slidesUpdated: 0,
    fontRunsUpdated: 0,
    themeFontsUpdated: 0,
    textReplacementsApplied: 0,
    renumbered: [],
  };

  for (let idx = 0; idx < order.length; idx++) {
    const entry = order[idx];
    if (includeSet && !includeSet.has(entry.pageId) && !includeSet.has(String(idx + 1))) continue;
    if (excludeSet.has(entry.pageId) || excludeSet.has(String(idx + 1))) continue;
    const bytes = files.get(entry.slidePart);
    if (!bytes) continue;
    const doc = parseXml(utf8Decode(bytes));
    if (!doc.root) continue;
    let dirty = false;

    if (fontSpec) {
      for (const r of findAll(doc.root, 'a:r')) {
        const tEl = findChild(r, 'a:t');
        if (!tEl || !getTextContent(tEl)) continue;
        let rPr = findChild(r, 'a:rPr');
        if (!rPr) {
          rPr = el('a:rPr', { lang: 'zh-CN', dirty: '0' }, []);
          r.children.unshift(rPr);
        }
        if (setFontChildrenOnProps(rPr, fontSpec)) {
          report.fontRunsUpdated++;
          dirty = true;
        }
      }
      for (const tag of ['a:defRPr', 'a:endParaRPr']) {
        for (const pr of findAll(doc.root, tag)) {
          if (setFontChildrenOnProps(pr, fontSpec)) dirty = true;
        }
      }
    }

    if (replacements.length > 0) {
      for (const pNode of findAll(doc.root, 'a:p')) {
        for (const rep of replacements) {
          const n = replaceTextInParagraphAst(pNode, rep.find, rep.replace);
          if (n > 0) {
            report.textReplacementsApplied += n;
            dirty = true;
          }
        }
      }
    }

    if (doRenumber) {
      const targetNum = idx + 1;
      for (const sp of findAll(doc.root, 'p:sp')) {
        if (findAll(sp, 'a:fld').some((f) => String(f.attrs.type || '').toLowerCase() === 'slidenum')) continue;
        const xfrm = findAll(sp, 'a:xfrm')[0];
        const off = xfrm ? findChild(xfrm, 'a:off') : null;
        const ext = xfrm ? findChild(xfrm, 'a:ext') : null;
        if (!off || !ext) continue;
        const y = Number(off.attrs.y || 0);
        const w = Number(ext.attrs.cx || 0);
        const h = Number(ext.attrs.cy || 0);
        const inBottomBand = y / heightEmu > 0.85;
        const inTopBand = (y + h) / heightEmu < 0.12;
        if (!(inBottomBand || inTopBand) || h / heightEmu >= 0.08 || w / widthEmu >= 0.15) continue;
        const tx = findChild(sp, 'p:txBody');
        if (!tx) continue;
        const tEls = findAll(tx, 'a:t');
        const txt = tEls.map((t) => getTextContent(t)).join('').trim();
        if (!/^0?\d{1,2}$/.test(txt)) continue;
        const parsed = Number(txt);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > Math.max(99, slideCount + 20)) continue;
        const nextLabel = (deckZeroPadded || (txt.length === 2 && txt.startsWith('0')) || (txt.length === 2 && targetNum < 10))
          ? String(targetNum).padStart(2, '0')
          : String(targetNum);
        if (nextLabel !== txt && tEls[0]) {
          tEls[0].children = [{ type: 'text', value: nextLabel }];
          for (let k = 1; k < tEls.length; k++) tEls[k].children = [{ type: 'text', value: '' }];
          report.renumbered.push({ pageId: entry.pageId, slideIndex: targetNum, from: txt, to: nextLabel });
          dirty = true;
        }
        break;
      }
    }

    if (dirty) {
      files.set(entry.slidePart, utf8Encode(serializeXml(doc)));
      entry.dirty = true;
      report.slidesUpdated++;
    }
  }

  // Update theme1.xml fontScheme (including script="Hans|Hant" for PowerPoint/WPS CJK inheritance)
  if (fontSpec && !includeSet && patch.updateTheme !== false) {
    for (const [part, bytes] of files.entries()) {
      if (!/^ppt\/theme\/theme\d*\.xml$/i.test(part)) continue;
      const tDoc = parseXml(utf8Decode(bytes));
      if (!tDoc.root) continue;
      let tDirty = false;
      for (const blockName of ['a:majorFont', 'a:minorFont']) {
        const block = findAll(tDoc.root, blockName)[0];
        if (!block) continue;
        const latEl = findChild(block, 'a:latin');
        if (latEl && fontSpec.latin) { latEl.attrs.typeface = fontSpec.latin; tDirty = true; }
        const eaEl = findChild(block, 'a:ea');
        if (eaEl && fontSpec.ea) { eaEl.attrs.typeface = fontSpec.ea; tDirty = true; }
        const csEl = findChild(block, 'a:cs');
        if (csEl && fontSpec.cs) { csEl.attrs.typeface = fontSpec.cs; tDirty = true; }
        for (const fEl of findAll(block, 'a:font')) {
          if (/^Han[st]$/i.test(fEl.attrs?.script || '') && fontSpec.ea) {
            fEl.attrs.typeface = fontSpec.ea;
            tDirty = true;
          }
        }
      }
      if (tDirty) {
        files.set(part, utf8Encode(serializeXml(tDoc)));
        report.themeFontsUpdated++;
      }
    }
  }

  mounted.pageNumberAudit = auditPageNumbersInline(files, order.map((s) => s.slidePart));
  return report;
}

/**
 * Stitch a lock-verified `capsule.json` directly into a mounted `.pptx` package,
 * optionally replacing `replacePageId` in-place (inheriting its `slideLayout`,
 * section membership, and stable `pageId`, scaling by `capsule.canvas.heightPx`).
 */
export async function insertCapsuleIntoMountedPackage(
  mounted,
  { capsule, replacePageId = null, atIndex = null, afterPageId = null, pageId = null, sectionName = null } = {},
) {
  if (!capsule || typeof capsule.slideXml !== 'string' || !capsule.slideXml.trim()) {
    throw new Error('INVALID_CAPSULE: capsule must contain compiled slideXml');
  }
  const files = mounted.files;
  const presDoc = parseXml(utf8Decode(files.get('ppt/presentation.xml')));
  const presRelsDoc = parseXml(utf8Decode(files.get('ppt/_rels/presentation.xml.rels')));
  const ctDoc = parseXml(utf8Decode(files.get('[Content_Types].xml')));
  const sldIdLst = findAll(presDoc.root, 'p:sldIdLst')[0];

  let replacedIdx = -1;
  let replacedEntry = null;
  let insertIdx = mounted.slideOrder.length;
  if (replacePageId !== null && replacePageId !== undefined) {
    replacedIdx = mounted.slideOrder.findIndex((s) => s.pageId === String(replacePageId) || s.slideIndex === Number(replacePageId));
    if (replacedIdx < 0) throw new Error(`REPLACE_PAGE_NOT_FOUND: slide "${replacePageId}" not found in mounted package`);
    replacedEntry = mounted.slideOrder[replacedIdx];
    insertIdx = replacedIdx;
  } else if (atIndex !== null && atIndex !== undefined) {
    const n = Number(atIndex);
    if (!Number.isInteger(n) || n < 1 || n > mounted.slideOrder.length + 1) {
      throw new Error(`INVALID_AT_INDEX: --at ${atIndex} out of bounds (1..${mounted.slideOrder.length + 1})`);
    }
    insertIdx = n - 1;
  } else if (afterPageId !== null && afterPageId !== undefined) {
    const foundIdx = mounted.slideOrder.findIndex((s) => s.pageId === String(afterPageId) || s.slideIndex === Number(afterPageId));
    if (foundIdx < 0) throw new Error(`AFTER_PAGE_NOT_FOUND: slide "${afterPageId}" not found in mounted package`);
    insertIdx = foundIdx + 1;
  }

  const layoutSource = replacedEntry || mounted.slideOrder[Math.max(0, insertIdx - 1)] || mounted.slideOrder[0] || null;
  let layoutTarget = '../slideLayouts/slideLayout1.xml';
  let clonedSlideNumSp = null;
  if (layoutSource) {
    const nRels = files.get(relsPathForPart(layoutSource.slidePart));
    if (nRels) {
      const rDoc = parseXml(utf8Decode(nRels));
      const layRel = findAll(rDoc.root, 'Relationship').find((r) => r.attrs.Type?.endsWith('/slideLayout'));
      if (layRel?.attrs?.Target) layoutTarget = layRel.attrs.Target;
    }
    const nXml = files.get(layoutSource.slidePart);
    if (nXml) {
      const nDoc = parseXml(utf8Decode(nXml));
      for (const sp of findAll(nDoc.root, 'p:sp')) {
        if (findAll(sp, 'a:fld').some((f) => String(f.attrs.type || '').toLowerCase() === 'slidenum')) {
          clonedSlideNumSp = cloneXml(sp);
          break;
        }
      }
    }
  }

  let nextSlideNum = 1;
  let nextMediaNum = 1;
  let nextChartNum = 1;
  let nextNotesNum = 1;
  const mediaPartByHash = new Map();
  for (const [name, bytes] of files.entries()) {
    let m = name.match(/^ppt\/slides\/slide(\d+)\.xml$/);
    if (m) nextSlideNum = Math.max(nextSlideNum, Number(m[1]) + 1);
    m = name.match(/^ppt\/media\/.*?(\d+)\.[^.]+$/);
    if (m) {
      nextMediaNum = Math.max(nextMediaNum, Number(m[1]) + 1);
      if (bytes instanceof Uint8Array) mediaPartByHash.set(sha256Hex(bytes), name);
    }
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

  const localToGlobalMedia = new Map();
  for (const m of capsule.media || []) {
    const mBytes = m.bytes instanceof Uint8Array ? m.bytes : (typeof m.base64 === 'string' ? base64ToBytes(m.base64) : null);
    if (!mBytes) continue;
    const hash = m.hash || sha256Hex(mBytes);
    let globalPart = mediaPartByHash.get(hash);
    if (!globalPart) {
      const ext = (m.ext || '.png').replace(/^\./, '');
      ensureCtDefault(ext, m.contentType || 'image/png');
      globalPart = `ppt/media/media${nextMediaNum++}.${ext}`;
      files.set(globalPart, mBytes);
      mediaPartByHash.set(hash, globalPart);
    }
    localToGlobalMedia.set(m.localName, globalPart.split('/').pop());
  }

  const localToGlobalChart = new Map();
  for (const c of capsule.charts || []) {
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

  const slideRels = [
    el('Relationship', {
      Id: 'rId1',
      Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
      Target: layoutTarget,
    }),
  ];
  let relIdx = 2;
  let parsedRels = Array.isArray(capsule.rels) ? capsule.rels : [];
  if (parsedRels.length === 0 && typeof capsule.relsXml === 'string' && capsule.relsXml.trim()) {
    const capRelsDoc = parseXml(capsule.relsXml);
    if (capRelsDoc.root) {
      parsedRels = findAll(capRelsDoc.root, 'Relationship').map((r) => {
        const rType = String(r.attrs.Type || '');
        const localName = String(r.attrs.Target || '').split('/').pop();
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
      slideRels.push(el('Relationship', { Id: newRId, Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image', Target: `../media/${targetFile}` }));
    } else if (rel.type === 'chart') {
      const targetChart = localToGlobalChart.get(rel.localName);
      if (!targetChart) continue;
      const newRId = `rId${relIdx++}`;
      rIdMap.set(rel.rId, newRId);
      slideRels.push(el('Relationship', { Id: newRId, Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart', Target: targetChart }));
    }
  }

  let slideXmlStr = capsule.slideXml;
  if (rIdMap.size > 0) {
    for (const [oldRId] of rIdMap.entries()) slideXmlStr = slideXmlStr.replaceAll(`"${oldRId}"`, `"__TMP_${oldRId}__"`);
    for (const [oldRId, newRId] of rIdMap.entries()) slideXmlStr = slideXmlStr.replaceAll(`"__TMP_${oldRId}__"`, `"${newRId}"`);
  }

  const hostHeightEmu = mounted.canvas?.heightEmu || 6858000;
  const capHeightEmu = pxToEmu(capsule.canvas?.heightPx || 720);
  const emuScale = capHeightEmu > 0 ? hostHeightEmu / capHeightEmu : 1;
  let injectedDynamicSlideNum = false;
  const sDoc = parseXml(slideXmlStr);
  if (sDoc.root) {
    if (Math.abs(emuScale - 1) > 1e-4) scaleOoxmlAstEmu(sDoc.root, emuScale);
    const hasOwnSlideNum = findAll(sDoc.root, 'a:fld').some((f) => String(f.attrs.type || '').toLowerCase() === 'slidenum');
    if (clonedSlideNumSp && !hasOwnSlideNum) {
      const spTree = findAll(sDoc.root, 'p:spTree')[0];
      if (spTree) {
        const maxSpId = findAll(sDoc.root, 'p:cNvPr').reduce((m, n) => Math.max(m, Number(n.attrs.id) || 0), 1);
        const cNvPr = findAll(clonedSlideNumSp, 'p:cNvPr')[0];
        if (cNvPr) cNvPr.attrs.id = String(maxSpId + 1);
        spTree.children.push(clonedSlideNumSp);
        injectedDynamicSlideNum = true;
      }
    }
    enforceChildOrder(sDoc.root);
    const serialized = serializeXml(sDoc);
    slideXmlStr = serialized.startsWith('<?xml') ? serialized : `${XML_DECL}${serialized}`;
  }

  const newSlidePart = `ppt/slides/slide${nextSlideNum}.xml`;
  if (capsule.notesXml) {
    const nNum = nextNotesNum++;
    const notesPart = `ppt/notesSlides/notesSlide${nNum}.xml`;
    slideRels.push(el('Relationship', { Id: `rId${relIdx++}`, Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide', Target: `../notesSlides/notesSlide${nNum}.xml` }));
    files.set(notesPart, utf8Encode(capsule.notesXml));
    files.set(
      `ppt/notesSlides/_rels/notesSlide${nNum}.xml.rels`,
      utf8Encode(`${XML_DECL}${serializeXml(el('Relationships', { xmlns: OOXML_NS.rel }, [el('Relationship', { Id: 'rId1', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide', Target: `../slides/slide${nextSlideNum}.xml` })]))}`),
    );
    ensureCtOverride(notesPart, 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml');
  }

  files.set(newSlidePart, utf8Encode(slideXmlStr));
  files.set(relsPathForPart(newSlidePart), utf8Encode(`${XML_DECL}${serializeXml(el('Relationships', { xmlns: OOXML_NS.rel }, slideRels))}`));
  ensureCtOverride(newSlidePart, 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml');

  const maxRelNum = findAll(presRelsDoc.root, 'Relationship').reduce((m, r) => Math.max(m, Number((r.attrs.Id || '').replace(/\D+/g, '')) || 0), 0);
  const presRId = `rId${maxRelNum + 1}`;
  presRelsDoc.root.children.push(el('Relationship', {
    Id: presRId,
    Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
    Target: `slides/slide${nextSlideNum}.xml`,
  }));

  const maxSldId = childElements(sldIdLst, 'p:sldId').reduce((m, s) => Math.max(m, Number(s.attrs.id) || 255), 255);
  const newSldIdStr = String(maxSldId + 1);
  const newSldIdEl = el('p:sldId', { id: newSldIdStr, 'r:id': presRId });

  if (replacedEntry) {
    // Replace <p:sldId> in place & remove old presentation relationship
    const sldElIdx = sldIdLst.children.findIndex((c) => c.type === 'element' && c.name === 'p:sldId' && c.attrs?.id === replacedEntry.sldId);
    if (sldElIdx >= 0) sldIdLst.children.splice(sldElIdx, 1, newSldIdEl);
    else sldIdLst.children.splice(insertIdx, 0, newSldIdEl);
    presRelsDoc.root.children = presRelsDoc.root.children.filter((c) => !(c.type === 'element' && c.attrs?.Id === replacedEntry.presRelId));
    for (const sec of findAll(presDoc.root, 'p14:section')) {
      const secIdLst = findChild(sec, 'p14:sldIdLst');
      if (!secIdLst) continue;
      for (const idEl of secIdLst.children) {
        if (idEl.type === 'element' && idEl.attrs?.id === replacedEntry.sldId) idEl.attrs.id = newSldIdStr;
      }
    }
    mounted.needsGc = true;
  } else {
    sldIdLst.children.splice(insertIdx, 0, newSldIdEl);
    const sections = findAll(presDoc.root, 'p14:section');
    if (sections.length > 0) {
      let targetSec = sectionName ? sections.find((s) => s.attrs.name === sectionName) : null;
      if (!targetSec && layoutSource) {
        targetSec = sections.find((s) => findAll(s, 'p14:sldId').some((idEl) => idEl.attrs.id === layoutSource.sldId));
      }
      if (!targetSec) targetSec = sections[sections.length - 1];
      const secIdLst = findChild(targetSec, 'p14:sldIdLst');
      if (secIdLst) {
        const nIdx = layoutSource ? secIdLst.children.findIndex((c) => c.type === 'element' && c.attrs?.id === layoutSource.sldId) : -1;
        const ref = el('p14:sldId', { id: newSldIdStr });
        if (nIdx >= 0) secIdLst.children.splice(nIdx + 1, 0, ref);
        else secIdLst.children.push(ref);
      }
    }
  }

  files.set('ppt/presentation.xml', utf8Encode(serializeXml(presDoc)));
  files.set('ppt/_rels/presentation.xml.rels', utf8Encode(serializeXml(presRelsDoc)));
  files.set('[Content_Types].xml', utf8Encode(serializeXml(ctDoc)));

  const assignedPageId = pageId || replacedEntry?.pageId || `p_ins_${nextSlideNum}`;
  const newEntry = {
    pageId: assignedPageId,
    slideIndex: insertIdx + 1,
    slidePart: newSlidePart,
    sldId: newSldIdStr,
    presRelId: presRId,
    dirty: true,
    checkedOut: false,
  };
  if (replacedEntry) mounted.slideOrder.splice(replacedIdx, 1, newEntry);
  else mounted.slideOrder.splice(insertIdx, 0, newEntry);
  mounted.slideOrder.forEach((s, i) => { s.slideIndex = i + 1; });

  // Sync docProps/app.xml slide count
  const appBytes = files.get('docProps/app.xml');
  if (appBytes) {
    const appDoc = parseXml(utf8Decode(appBytes));
    const slidesEl = appDoc.root ? findAll(appDoc.root, 'Slides')[0] : null;
    if (slidesEl) {
      slidesEl.children = [{ type: 'text', value: String(mounted.slideOrder.length) }];
      files.set('docProps/app.xml', utf8Encode(serializeXml(appDoc)));
    }
  }
  mounted.pageNumberAudit = auditPageNumbersInline(files, mounted.slideOrder.map((s) => s.slidePart));

  return {
    pageId: assignedPageId,
    slideIndex: insertIdx + 1,
    slidePart: newSlidePart,
    replacedPageId: replacedEntry?.pageId || null,
    inheritedLayout: layoutTarget,
    emuScale: Math.round(emuScale * 10000) / 10000,
    clonedDynamicSlideNum: injectedDynamicSlideNum,
    pageNumberAudit: mounted.pageNumberAudit,
  };
}
