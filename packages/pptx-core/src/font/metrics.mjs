/**
 * Pure JS Browser-Isomorphic OpenType/TrueType (.ttf / .otf / .ttc) Font Metrics
 * & Exact CJK/Latin Mixed Line-Wrapping Engine (v2.0.0-beta.1).
 *
 * Bug 4 Fixed:
 *   - Chinese Kinsoku (避头尾) punctuation binding (`，。、；：？！）》」】』”’％‰…—` bound to preceding char;
 *     `（《「【『“‘￥＄` bound to following char).
 *   - Single-line literal glyph box height (`~1.05 * maxFontSizePx`) when `rawLines.length === 1`
 *     without inflating by trailing multi-line leading.
 *
 * Parses SFNT tables (`head`, `hhea`, `maxp`, `hmtx`, `cmap` format 4 & 12, `name`)
 * directly from `Uint8Array` — zero `node:*`, zero `Buffer`, zero npm deps.
 */

const utf16BeDecoder = new TextDecoder('utf-16be');
const latin1Decoder = new TextDecoder('iso-8859-1');

const KINSOKU_NO_START = new Set([
  '，', '。', '、', '；', '：', '？', '！', '）', '》', '」', '】', '』', '”', '’', '％', '‰', '…', '—',
  ',', '.', ';', ':', '?', '!', ')', ']', '}', '%',
]);
const KINSOKU_NO_END = new Set([
  '（', '《', '「', '【', '『', '“', '‘', '￥', '＄', '(', '[', '{',
]);

function parseSfntFace(bytes, sfntOffset) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numTables = view.getUint16(sfntOffset + 4, false);

  const tables = new Map();
  for (let i = 0; i < numTables; i++) {
    const rec = sfntOffset + 12 + i * 16;
    const tag = String.fromCharCode(bytes[rec], bytes[rec + 1], bytes[rec + 2], bytes[rec + 3]);
    tables.set(tag, {
      offset: view.getUint32(rec + 8, false),
      length: view.getUint32(rec + 12, false),
    });
  }

  const head = tables.get('head');
  const hhea = tables.get('hhea');
  const maxp = tables.get('maxp');
  const hmtx = tables.get('hmtx');
  const cmap = tables.get('cmap');
  if (!head || !hhea || !maxp || !hmtx || !cmap) {
    throw new Error('Invalid SFNT font: missing required table (head/hhea/maxp/hmtx/cmap)');
  }

  const unitsPerEm = view.getUint16(head.offset + 18, false) || 1000;
  const ascender = view.getInt16(hhea.offset + 4, false);
  const descender = view.getInt16(hhea.offset + 6, false);
  const lineGap = view.getInt16(hhea.offset + 8, false);
  const numberOfHMetrics = view.getUint16(hhea.offset + 34, false);
  const glyphCount = view.getUint16(maxp.offset + 4, false);

  const advances = new Uint16Array(Math.max(glyphCount, numberOfHMetrics, 1));
  let lastAdvance = Math.round(unitsPerEm * 0.5);
  for (let i = 0; i < numberOfHMetrics && i < advances.length; i++) {
    lastAdvance = view.getUint16(hmtx.offset + i * 4, false);
    advances[i] = lastAdvance;
  }
  for (let i = numberOfHMetrics; i < advances.length; i++) {
    advances[i] = lastAdvance;
  }

  const cmapLookup = parseCmap(view, cmap.offset);
  const nameTbl = tables.get('name');
  const names = nameTbl ? parseNameTable(bytes, view, nameTbl.offset) : { family: '', subfamily: '', fullName: '' };
  const defaultAdvance = advances[0] || Math.round(unitsPerEm * 0.5);

  return {
    family: names.family,
    subfamily: names.subfamily,
    fullName: names.fullName || names.family,
    unitsPerEm,
    ascender,
    descender,
    lineGap,
    defaultAdvance,
    glyphCount,
    getAdvanceUnits(codePoint) {
      const gid = cmapLookup(codePoint);
      if (gid === 0 && codePoint !== 0) return -1;
      return gid < advances.length ? advances[gid] : lastAdvance;
    },
  };
}

function parseCmap(view, cmapOffset) {
  const numSubtables = view.getUint16(cmapOffset + 2, false);
  let format12Offset = -1;
  let format4Offset = -1;

  for (let i = 0; i < numSubtables; i++) {
    const rec = cmapOffset + 4 + i * 8;
    const platformId = view.getUint16(rec, false);
    const encodingId = view.getUint16(rec + 2, false);
    const subOffset = cmapOffset + view.getUint32(rec + 4, false);
    const format = view.getUint16(subOffset, false);

    const isUnicode = platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10));
    if (!isUnicode) continue;
    if (format === 12) format12Offset = subOffset;
    else if (format === 4 && format4Offset === -1) format4Offset = subOffset;
  }

  if (format12Offset !== -1) {
    const numGroups = view.getUint32(format12Offset + 12, false);
    const starts = new Uint32Array(numGroups);
    const ends = new Uint32Array(numGroups);
    const glyphStarts = new Uint32Array(numGroups);
    for (let i = 0; i < numGroups; i++) {
      const g = format12Offset + 16 + i * 12;
      starts[i] = view.getUint32(g, false);
      ends[i] = view.getUint32(g + 4, false);
      glyphStarts[i] = view.getUint32(g + 8, false);
    }
    return (cp) => {
      let lo = 0;
      let hi = numGroups - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (cp < starts[mid]) hi = mid - 1;
        else if (cp > ends[mid]) lo = mid + 1;
        else return glyphStarts[mid] + (cp - starts[mid]);
      }
      return 0;
    };
  }

  if (format4Offset !== -1) {
    const segCount = view.getUint16(format4Offset + 6, false) >>> 1;
    const endCodesOff = format4Offset + 14;
    const startCodesOff = endCodesOff + segCount * 2 + 2;
    const idDeltaOff = startCodesOff + segCount * 2;
    const idRangeOff = idDeltaOff + segCount * 2;

    const endCodes = new Uint16Array(segCount);
    const startCodes = new Uint16Array(segCount);
    const idDeltas = new Int16Array(segCount);
    const idRanges = new Uint16Array(segCount);
    for (let i = 0; i < segCount; i++) {
      endCodes[i] = view.getUint16(endCodesOff + i * 2, false);
      startCodes[i] = view.getUint16(startCodesOff + i * 2, false);
      idDeltas[i] = view.getInt16(idDeltaOff + i * 2, false);
      idRanges[i] = view.getUint16(idRangeOff + i * 2, false);
    }

    return (cp) => {
      if (cp > 0xffff) return 0;
      let lo = 0;
      let hi = segCount - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if (cp > endCodes[mid]) lo = mid + 1;
        else if (cp < startCodes[mid]) hi = mid - 1;
        else {
          const range = idRanges[mid];
          if (range === 0) return (cp + idDeltas[mid]) & 0xffff;
          const glyphIdxOff = idRangeOff + mid * 2 + range + (cp - startCodes[mid]) * 2;
          const rawGid = view.getUint16(glyphIdxOff, false);
          return rawGid === 0 ? 0 : (rawGid + idDeltas[mid]) & 0xffff;
        }
      }
      return 0;
    };
  }

  return () => 0;
}

function parseNameTable(bytes, view, nameOffset) {
  const count = view.getUint16(nameOffset + 2, false);
  const stringOffset = nameOffset + view.getUint16(nameOffset + 4, false);
  let family = '';
  let prefFamily = '';
  let subfamily = '';
  let fullName = '';

  for (let i = 0; i < count; i++) {
    const rec = nameOffset + 6 + i * 12;
    const platformId = view.getUint16(rec, false);
    const nameId = view.getUint16(rec + 6, false);
    if (nameId !== 1 && nameId !== 2 && nameId !== 4 && nameId !== 16) continue;
    const length = view.getUint16(rec + 8, false);
    const offset = stringOffset + view.getUint16(rec + 10, false);
    if (offset + length > bytes.byteLength) continue;

    let str = '';
    if (platformId === 3 || platformId === 0) {
      str = utf16BeDecoder.decode(bytes.subarray(offset, offset + length));
    } else if (platformId === 1) {
      str = latin1Decoder.decode(bytes.subarray(offset, offset + length));
    } else {
      continue;
    }

    if (nameId === 16 && (!prefFamily || platformId === 3)) prefFamily = str;
    else if (nameId === 1 && (!family || platformId === 3)) family = str;
    else if (nameId === 2 && (!subfamily || platformId === 3)) subfamily = str;
    else if (nameId === 4 && (!fullName || platformId === 3)) fullName = str;
  }

  return { family: prefFamily || family, subfamily, fullName };
}

export function parseFontBytes(bytes) {
  if (bytes.byteLength < 12) throw new Error('Font buffer too small');
  const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (tag === 'ttcf') {
    const numFonts = view.getUint32(8, false);
    const faces = [];
    for (let i = 0; i < numFonts; i++) {
      const off = view.getUint32(12 + i * 4, false);
      try {
        faces.push(parseSfntFace(bytes, off));
      } catch {
        // skip malformed subface
      }
    }
    if (faces.length === 0) throw new Error('TTC collection contained no valid SFNT faces');
    return faces;
  }

  return [parseSfntFace(bytes, 0)];
}

export function isCJKCodePoint(cp) {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0x2460 && cp <= 0x24ff) ||
    (cp >= 0x3200 && cp <= 0x32ff) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0x20000 && cp <= 0x2a6df)
  );
}

export function heuristicCharWidthEm(cp, bold = false) {
  const b = bold ? 1.05 : 1.0;
  if (cp === 0x20 || cp === 0x09) return 0.28 * b;
  if (isCJKCodePoint(cp)) return 1.0 * b;
  if (cp >= 0x30 && cp <= 0x39) return 0.56 * b;
  if (cp >= 0x41 && cp <= 0x5a) {
    if (cp === 0x49 || cp === 0x4a) return 0.34 * b;
    if (cp === 0x4d || cp === 0x57) return 0.86 * b;
    return 0.68 * b;
  }
  if (cp >= 0x61 && cp <= 0x7a) {
    if (cp === 0x69 || cp === 0x6c || cp === 0x6a || cp === 0x66 || cp === 0x74 || cp === 0x72) return 0.32 * b;
    if (cp === 0x6d || cp === 0x77) return 0.82 * b;
    return 0.54 * b;
  }
  if (cp === 0x2e || cp === 0x2c || cp === 0x3a || cp === 0x3b || cp === 0x21 || cp === 0x27) return 0.28 * b;
  return 0.56 * b;
}

function normFontKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export class FontRegistry {
  constructor() {
    this._byFamily = new Map();
  }

  registerFontBytes(bytes, aliases = []) {
    const faces = parseFontBytes(bytes);
    for (const face of faces) {
      const keys = new Set([normFontKey(face.family), normFontKey(face.fullName), ...aliases.map(normFontKey)]);
      for (const k of keys) {
        if (!k) continue;
        const arr = this._byFamily.get(k) || [];
        arr.push(face);
        this._byFamily.set(k, arr);
      }
    }
    return faces;
  }

  resolveFace(family, bold = false, italic = false) {
    const list = this._byFamily.get(normFontKey(family));
    if (!list || list.length === 0) return null;
    if (list.length === 1) return list[0];

    let best = list[0];
    let bestScore = -1;
    for (const f of list) {
      const sf = f.subfamily.toLowerCase();
      const isBold = sf.includes('bold') || sf.includes('semibold') || sf.includes('heavy') || sf.includes('black');
      const isItalic = sf.includes('italic') || sf.includes('oblique');
      const score = (isBold === bold ? 2 : 0) + (isItalic === italic ? 1 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = f;
      }
    }
    return best;
  }

  measureRun(text, style) {
    const fontPx = style.fontSizePt * (96 / 72);
    const letterSpacing = style.letterSpacingPx || 0;
    const wantBold = Boolean(style.bold || (typeof style.fontWeight === 'number' && style.fontWeight >= 600));
    const latinFace = this.resolveFace(style.fontFamily, wantBold, style.italic);
    const eaFace = style.fontFamilyEA ? this.resolveFace(style.fontFamilyEA, wantBold, style.italic) : latinFace;
    const isBoldFace = (face) => {
      if (!face) return false;
      const sf = String(face.subfamily || '').toLowerCase();
      return sf.includes('bold') || sf.includes('semibold') || sf.includes('heavy') || sf.includes('black');
    };

    let widthPx = 0;
    let exactHits = 0;
    let totalChars = 0;

    for (const ch of text) {
      const cp = ch.codePointAt(0) ?? 0x20;
      totalChars++;
      const face = isCJKCodePoint(cp) ? (eaFace || latinFace) : (latinFace || eaFace);
      if (face) {
        const adv = face.getAdvanceUnits(cp);
        if (adv >= 0) {
          // ADR-040: When bold is requested but only a single-weight regular face is loaded (e.g. macOS STHeiti Medium),
          // apply a 1.06x synthetic-bold safety factor to match LibreOffice/PowerPoint bold glyph widening.
          const boldScale = wantBold && !isBoldFace(face) ? 1.06 : 1.0;
          widthPx += (adv / face.unitsPerEm) * fontPx * boldScale + letterSpacing;
          exactHits++;
          continue;
        }
      }
      widthPx += heuristicCharWidthEm(cp, wantBold) * fontPx + letterSpacing;
    }

    if (totalChars > 0 && letterSpacing !== 0) {
      widthPx -= letterSpacing;
    }

    return {
      widthPx,
      metricSource: totalChars > 0 && exactHits === totalChars ? 'ttf-exact' : 'fallback-heuristic',
    };
  }
}

/**
 * Tokenize a styled run into wrappable units with Chinese Kinsoku (避头尾) punctuation binding.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenizeForWrap(text) {
  const raw = [];
  let buf = '';
  for (const ch of text) {
    if (ch === '\n') {
      if (buf) { raw.push(buf); buf = ''; }
      raw.push('\n');
      continue;
    }
    const cp = ch.codePointAt(0) ?? 0x20;
    if (ch === ' ' || ch === '\t') {
      if (buf) { raw.push(buf); buf = ''; }
      raw.push(ch);
    } else if (isCJKCodePoint(cp) || KINSOKU_NO_START.has(ch) || KINSOKU_NO_END.has(ch)) {
      if (buf) { raw.push(buf); buf = ''; }
      raw.push(ch);
    } else {
      buf += ch;
    }
  }
  if (buf) raw.push(buf);

  const tokens = [];
  let pendingPrefix = '';
  for (let i = 0; i < raw.length; i++) {
    const tok = raw[i];
    if (tok === '\n' || tok === ' ' || tok === '\t') {
      if (pendingPrefix) {
        tokens.push(pendingPrefix);
        pendingPrefix = '';
      }
      tokens.push(tok);
      continue;
    }
    if (KINSOKU_NO_END.has(tok)) {
      pendingPrefix += tok;
      continue;
    }
    if (KINSOKU_NO_START.has(tok) && !pendingPrefix && tokens.length > 0) {
      const prev = tokens[tokens.length - 1];
      if (prev !== '\n' && prev !== ' ' && prev !== '\t') {
        tokens[tokens.length - 1] = prev + tok;
        continue;
      }
    }
    tokens.push(pendingPrefix + tok);
    pendingPrefix = '';
  }
  if (pendingPrefix) tokens.push(pendingPrefix);
  return tokens;
}

export function layoutParagraphs(paragraphs, contentBoxPx, vAlign, registry) {
  const maxW = Math.max(1, contentBoxPx.w);
  const rawLines = [];
  let allExact = true;

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const para = paragraphs[pIdx];
    const align = para.align || 'left';
    const lineHeightRatio = para.lineHeight || 1.25;
    const spaceBeforePx = pIdx === 0 ? 0 : (para.spaceBefore || 0) * (96 / 72);
    const spaceAfterPx = (para.spaceAfter || 0) * (96 / 72);

    let curRuns = [];
    let curW = 0;
    let curMaxFontPx = 0;
    let paraLineCount = 0;

    const flushLine = (isLastOfPara) => {
      const baseFontPx = curMaxFontPx || (para.runs[0]?.fontSizePt || 14) * (96 / 72);
      const lhPx = baseFontPx * lineHeightRatio;
      rawLines.push({
        paraIndex: pIdx,
        lineHeightPx: lhPx,
        baseFontPx,
        widthPx: curW,
        align,
        runs: curRuns,
        spaceBeforePx: paraLineCount === 0 ? spaceBeforePx : 0,
        spaceAfterPx: isLastOfPara ? spaceAfterPx : 0,
      });
      curRuns = [];
      curW = 0;
      curMaxFontPx = 0;
      paraLineCount++;
    };

    const appendPiece = (run, text, wPx) => {
      const fontPx = run.fontSizePt * (96 / 72);
      if (fontPx > curMaxFontPx) curMaxFontPx = fontPx;
      const last = curRuns[curRuns.length - 1];
      if (
        last &&
        last.fontFamily === run.fontFamily &&
        last.fontFamilyEA === run.fontFamilyEA &&
        last.fontSizePt === run.fontSizePt &&
        last.bold === run.bold &&
        last.fontWeight === run.fontWeight &&
        last.italic === run.italic &&
        last.underline === run.underline &&
        last.strike === run.strike &&
        last.cap === run.cap &&
        last.color.hex6 === run.color.hex6 &&
        last.color.a === run.color.a &&
        (last.highlight?.hex6 || null) === (run.highlight?.hex6 || null) &&
        last.schemeClr === run.schemeClr &&
        last.autoColor === run.autoColor &&
        last.spcHundredthsPt === run.spcHundredthsPt
      ) {
        last.text += text;
        last.widthPx += wPx;
      } else {
        curRuns.push({
          text,
          xPx: 0,
          widthPx: wPx,
          fontFamily: run.fontFamily,
          fontFamilyEA: run.fontFamilyEA,
          fontSizePt: run.fontSizePt,
          bold: run.bold,
          ...(run.fontWeight !== undefined ? { fontWeight: run.fontWeight } : {}),
          italic: run.italic,
          underline: run.underline,
          ...(run.strike ? { strike: run.strike } : {}),
          ...(run.cap ? { cap: run.cap } : {}),
          color: run.color,
          ...(run.highlight ? { highlight: run.highlight } : {}),
          ...(run.schemeClr ? { schemeClr: run.schemeClr } : {}),
          ...(run.autoColor ? { autoColor: true } : {}),
          ...(run.spcHundredthsPt !== undefined ? { spcHundredthsPt: run.spcHundredthsPt } : {}),
        });
      }
      curW += wPx;
    };

    for (const run of para.runs) {
      const tokens = tokenizeForWrap(run.text);
      for (const tok of tokens) {
        if (tok === '\n') {
          flushLine(false);
          continue;
        }
        const m = registry.measureRun(tok, run);
        if (m.metricSource !== 'ttf-exact') allExact = false;

        if (curW === 0 && tok === ' ' && paraLineCount > 0) continue;

        if (curW > 0 && curW + m.widthPx > maxW + 0.5) {
          flushLine(false);
          if (tok === ' ') continue;
        }

        if (curW === 0 && m.widthPx > maxW + 0.5 && tok.length > 1) {
          for (const ch of tok) {
            const cm = registry.measureRun(ch, run);
            if (cm.metricSource !== 'ttf-exact') allExact = false;
            if (curW > 0 && curW + cm.widthPx > maxW + 0.5) {
              flushLine(false);
            }
            appendPiece(run, ch, cm.widthPx);
          }
        } else {
          appendPiece(run, tok, m.widthPx);
        }
      }
    }

    flushLine(true);
  }

  let totalHeightPx = 0;
  if (rawLines.length === 1) {
    const single = rawLines[0];
    const singleHeight = Math.min(single.lineHeightPx, single.baseFontPx * 1.05);
    single.lineHeightPx = singleHeight;
    totalHeightPx = single.spaceBeforePx + singleHeight + single.spaceAfterPx;
  } else {
    for (const line of rawLines) {
      totalHeightPx += line.spaceBeforePx + line.lineHeightPx + line.spaceAfterPx;
    }
  }

  let yOffset = 0;
  if (vAlign === 'middle' && totalHeightPx < contentBoxPx.h) {
    yOffset = (contentBoxPx.h - totalHeightPx) / 2;
  } else if (vAlign === 'bottom' && totalHeightPx < contentBoxPx.h) {
    yOffset = contentBoxPx.h - totalHeightPx;
  }

  let cursorY = contentBoxPx.y + yOffset;
  const lines = rawLines.map((line) => {
    cursorY += line.spaceBeforePx;
    let startX = contentBoxPx.x;
    if (line.align === 'center') {
      startX = contentBoxPx.x + Math.max(0, (contentBoxPx.w - line.widthPx) / 2);
    } else if (line.align === 'right') {
      startX = contentBoxPx.x + Math.max(0, contentBoxPx.w - line.widthPx);
    }
    let rx = startX;
    const positionedRuns = line.runs.map((r) => {
      const out = { ...r, xPx: rx };
      rx += r.widthPx;
      return out;
    });
    const yBaselinePx = cursorY + line.lineHeightPx * 0.82;
    cursorY += line.lineHeightPx + line.spaceAfterPx;
    return {
      paraIndex: line.paraIndex,
      yBaselinePx,
      lineHeightPx: line.lineHeightPx,
      widthPx: line.widthPx,
      align: line.align,
      runs: positionedRuns,
    };
  });

  return {
    contentBoxPx,
    vAlign,
    measuredHeightPx: Math.round(totalHeightPx * 100) / 100,
    overflowPx: Math.max(0, Math.round((totalHeightPx - contentBoxPx.h) * 100) / 100),
    metricSource: allExact && rawLines.length > 0 ? 'ttf-exact' : 'fallback-heuristic',
    paragraphs: paragraphs.map((p) => ({
      align: p.align || 'left',
      lineHeight: p.lineHeight || 1.25,
      spaceBefore: p.spaceBefore || 0,
      spaceAfter: p.spaceAfter || 0,
      ...(p.bullet ? { bullet: p.bullet } : {}),
      runs: (p.runs || []).map((r) => ({ ...r })),
    })),
    lines,
  };
}

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;

/**
 * Single-ruler LibreOffice CJK multi-line overflow calibration (ADR-046).
 * LibreOffice renders CJK fonts (PingFang SC / Noto Sans CJK / YaHei) at natural `hhea` line height
 * (~1.35x vs 1.25x nominal, +8% per wrapped line) when `>= 2` CJK lines stack inside a box.
 * Shared by both Stage 3B (`validate-copy`) and Stage 3A/3C (`G05` / `H01`) so M3 and M4 never disagree.
 */
export function computeLibreOfficeEffectiveOverflowPx(textLayout) {
  if (!textLayout || !Array.isArray(textLayout.lines) || textLayout.lines.length === 0) return 0;
  const baseOverflow = Math.max(0, Number(textLayout.overflowPx) || 0);
  const boxH = Number(textLayout.contentBoxPx?.h);
  if (textLayout.lines.length < 2 || !(boxH > 0)) return baseOverflow;
  let cjkLineCount = 0;
  let cjkExtraPx = 0;
  for (const ln of textLayout.lines) {
    const txt = (ln.runs || []).map((r) => r.text || '').join('');
    if (CJK_CHAR_RE.test(txt)) {
      cjkLineCount++;
      cjkExtraPx += (Number(ln.lineHeightPx) || 0) * 0.08;
    }
  }
  if (cjkLineCount < 2) return baseOverflow;
  const effHeight = (Number(textLayout.measuredHeightPx) || 0) + cjkExtraPx;
  const effOverflow = Math.max(0, Math.round((effHeight - boxH) * 100) / 100);
  return Math.max(baseOverflow, effOverflow);
}
