/**
 * Backend A: `Resolved SceneGraph -> ECMA-376 Real XML AST -> .pptx (Uint8Array)` (v2.1.0).
 *
 * Strictly uses `xml/ast.mjs` (`el`, `enforceChildOrder`, `serializeXml`) and
 * `zip/zip.mjs` (`writeZip`). ZERO regex XML construction, ZERO `node:*`, ZERO `Buffer`.
 */

import { el, enforceChildOrder, parseXml, serializeXml, findAll, XML_DECL } from '../xml/ast.mjs';
import { writeZip } from '../zip/zip.mjs';
import { degToOoxmlAngle, pxToEmu, resolveBorderRadius } from '../units.mjs';
import { mapConnectorKindToPreset } from '../geometry.mjs';
import { utf8Encode } from '../util/bytes.mjs';
import { materializeSlidePlaceholdersAndAutoContrast } from '../compiler/autofix.mjs';

export const OOXML_NS = Object.freeze({
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  p14: 'http://schemas.microsoft.com/office/powerpoint/2010/main',
  c: 'http://schemas.openxmlformats.org/drawingml/2006/chart',
  rel: 'http://schemas.openxmlformats.org/package/2006/relationships',
  ct: 'http://schemas.openxmlformats.org/package/2006/content-types',
  ss: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  ep: 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties',
  vt: 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes',
});

const NS = OOXML_NS;

function docXml(rootEl) {
  if (rootEl?.type === 'document') {
    return serializeXml(rootEl, { includeDeclaration: true });
  }
  const body = serializeXml(rootEl);
  return body.startsWith('<?xml') ? body : `${XML_DECL}${body}`;
}

/** 26-base spreadsheet column letter (`0 -> A`, `25 -> Z`, `26 -> AA`). */
export function colIndexToLetter(idx) {
  let n = idx + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Build `<a:schemeClr val="...">` or `<a:srgbClr val="RRGGBB">` with optional `<a:alpha>`. */
function clrEl(rgba, schemeClr) {
  const sc = schemeClr || rgba?.schemeClr || null;
  const children = [];
  if (typeof rgba?.a === 'number' && rgba.a < 0.999) {
    children.push(el('a:alpha', { val: Math.round(Math.max(0, Math.min(1, rgba.a)) * 100000) }));
  }
  if (sc && typeof sc === 'string') {
    return el('a:schemeClr', { val: sc }, children);
  }
  const hex = (rgba?.hex6 || '#111827').replace(/^#/, '').toUpperCase();
  return el('a:srgbClr', { val: hex }, children);
}

/** Build OOXML fill element from `ResolvedFill`. */
export function fillEl(fill) {
  if (!fill || fill.kind === 'none') return el('a:noFill');
  if (fill.kind === 'solid') return el('a:solidFill', {}, [clrEl(fill.color, fill.schemeClr)]);
  if (fill.kind === 'linear' || fill.kind === 'radial') {
    const stops = (fill.stops || []).map((s) =>
      el('a:gs', { pos: Math.round(Math.max(0, Math.min(1, s.pos)) * 100000) }, [clrEl(s.color, s.schemeClr)]),
    );
    const geom = fill.kind === 'radial'
      ? el('a:path', { path: 'circle' }, [el('a:fillToRect', { l: 50000, t: 50000, r: 50000, b: 50000 })])
      : el('a:lin', { ang: degToOoxmlAngle(((fill.angleDeg ?? 90) - 90 + 360) % 360), scaled: '1' });
    return el('a:gradFill', { rotWithShape: '1' }, [el('a:gsLst', {}, stops), geom]);
  }
  return el('a:noFill');
}

const CAP_MAP = { round: 'rnd', square: 'sq', flat: 'flat', rnd: 'rnd', sq: 'sq' };
const VALID_PRST_DASH = new Set(['solid', 'dot', 'dash', 'lgDash', 'dashDot', 'lgDashDot', 'lgDashDotDot', 'sysDash', 'sysDot', 'sysDashDot', 'sysDashDotDot']);

function normalizePrstDash(raw) {
  if (!raw || raw === 'none' || raw === 'solid') return 'solid';
  const s = String(raw).trim();
  if (VALID_PRST_DASH.has(s)) return s;
  // Map SVG/CSS numeric dasharrays (e.g. "6 5", "2,2", "10 4") to valid ECMA-376 presets
  const nums = s.split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (nums.length >= 2) {
    if (nums[0] <= 2.5) return 'dot';
    if (nums[0] >= 9) return 'lgDash';
    if (nums.length >= 4) return 'dashDot';
    return 'dash';
  }
  if (/dot/i.test(s) && /dash/i.test(s)) return 'dashDot';
  if (/dot/i.test(s)) return 'dot';
  if (/dash/i.test(s)) return 'dash';
  return 'solid';
}

/** Build `<a:ln>` from `ResolvedStroke` (supports `lineCap`, `lineJoin`, arrows, `schemeClr`, ECMA-376 order). */
export function strokeEl(stroke, headEnd, tailEnd) {
  if (!stroke && !headEnd && !tailEnd) {
    return el('a:ln', { w: '0' }, [el('a:noFill')]);
  }
  const children = [
    stroke ? el('a:solidFill', {}, [clrEl(stroke.color, stroke.schemeClr)]) : el('a:noFill'),
    el('a:prstDash', { val: normalizePrstDash(stroke?.dash) }),
  ];
  if (stroke?.lineJoin === 'round') children.push(el('a:round'));
  else if (stroke?.lineJoin === 'bevel') children.push(el('a:bevel'));
  else if (stroke?.lineJoin === 'miter') children.push(el('a:miter', { lim: '800000' }));

  if (headEnd && headEnd !== 'none') children.push(el('a:headEnd', { type: headEnd, w: 'med', len: 'med' }));
  if (tailEnd && tailEnd !== 'none') children.push(el('a:tailEnd', { type: tailEnd, w: 'med', len: 'med' }));

  const lnAttrs = { w: stroke?.widthEmu ?? 12700, cmpd: 'sng', algn: 'ctr' };
  if (stroke?.lineCap && CAP_MAP[stroke.lineCap]) {
    lnAttrs.cap = CAP_MAP[stroke.lineCap];
  }
  const ln = el('a:ln', lnAttrs, children);
  enforceChildOrder(ln);
  return ln;
}

/** Build `<a:effectLst>` with optional soft `<a:outerShdw>`. */
function effectLstEl(shadow) {
  if (!shadow || shadow === 'none' || shadow === false || shadow?.preset === 'none') return null;
  const resolvedShadow = shadow === 'soft'
    ? { blurPx: 12, distPx: 4, angleDeg: 90, alpha: 0.12, color: { hex6: '#0F172A' } }
    : shadow === 'elevated'
      ? { blurPx: 20, distPx: 8, angleDeg: 90, alpha: 0.2, color: { hex6: '#0F172A' } }
      : shadow;
  const blurRad = Math.max(0, pxToEmu(resolvedShadow.blurPx ?? resolvedShadow.blur ?? 12));
  const dist = Math.max(0, pxToEmu(resolvedShadow.distPx ?? resolvedShadow.dist ?? 4));
  const dir = degToOoxmlAngle(resolvedShadow.angleDeg ?? resolvedShadow.angle ?? 90);
  const alpha = typeof resolvedShadow.alpha === 'number' ? resolvedShadow.alpha : (resolvedShadow.color?.a ?? 0.14);
  const rawHex = typeof resolvedShadow.color === 'string' ? resolvedShadow.color : resolvedShadow.color?.hex6;
  const hex = (rawHex || '#0F172A').replace(/^#/, '').toUpperCase();
  return el('a:effectLst', {}, [
    el('a:outerShdw', {
      blurRad: String(blurRad),
      dist: String(dist),
      dir: String(dir),
      algn: 'tl',
      rotWithShape: '0',
    }, [
      el('a:srgbClr', { val: hex }, [
        el('a:alpha', { val: String(Math.round(Math.max(0, Math.min(1, alpha)) * 100000)) }),
      ]),
    ]),
  ]);
}

/** Build `<a:xfrm>` from `ResolvedBox`. */
function xfrmEl(box) {
  const attrs = {};
  if (box.rotationDeg) attrs.rot = degToOoxmlAngle(box.rotationDeg);
  if (box.flipH) attrs.flipH = '1';
  if (box.flipV) attrs.flipV = '1';
  return el('a:xfrm', attrs, [
    el('a:off', { x: box.xEmu, y: box.yEmu }),
    el('a:ext', { cx: Math.max(1, box.wEmu), cy: Math.max(1, box.hEmu) }),
  ]);
}

/** Build `<a:xfrm>` for a connector with `flipH` / `flipV` and zero-extent horizontal/vertical support. */
function connectorXfrmEl(fromPx, toPx) {
  const x = Math.min(fromPx.x, toPx.x);
  const y = Math.min(fromPx.y, toPx.y);
  const dx = Math.abs(toPx.x - fromPx.x);
  const dy = Math.abs(toPx.y - fromPx.y);
  const attrs = {};
  if (toPx.x < fromPx.x) attrs.flipH = '1';
  if (toPx.y < fromPx.y) attrs.flipV = '1';
  return el('a:xfrm', attrs, [
    el('a:off', { x: pxToEmu(x), y: pxToEmu(y) }),
    el('a:ext', { cx: pxToEmu(dx), cy: pxToEmu(dy) }),
  ]);
}

/** Build `<a:custGeom>` from normalized `PathCommand[]` (in local px coordinates). */
function custGeomEl(commands, wPx, hPx) {
  const wEmu = Math.max(1, pxToEmu(wPx));
  const hEmu = Math.max(1, pxToEmu(hPx));
  const pathChildren = [];

  for (const cmd of commands) {
    if (cmd.op === 'M') {
      pathChildren.push(el('a:moveTo', {}, [el('a:pt', { x: pxToEmu(cmd.coords[0]), y: pxToEmu(cmd.coords[1]) })]));
    } else if (cmd.op === 'L') {
      pathChildren.push(el('a:lnTo', {}, [el('a:pt', { x: pxToEmu(cmd.coords[0]), y: pxToEmu(cmd.coords[1]) })]));
    } else if (cmd.op === 'C') {
      pathChildren.push(el('a:cubicBezTo', {}, [
        el('a:pt', { x: pxToEmu(cmd.coords[0]), y: pxToEmu(cmd.coords[1]) }),
        el('a:pt', { x: pxToEmu(cmd.coords[2]), y: pxToEmu(cmd.coords[3]) }),
        el('a:pt', { x: pxToEmu(cmd.coords[4]), y: pxToEmu(cmd.coords[5]) }),
      ]));
    } else if (cmd.op === 'Q') {
      pathChildren.push(el('a:quadBezTo', {}, [
        el('a:pt', { x: pxToEmu(cmd.coords[0]), y: pxToEmu(cmd.coords[1]) }),
        el('a:pt', { x: pxToEmu(cmd.coords[2]), y: pxToEmu(cmd.coords[3]) }),
      ]));
    } else if (cmd.op === 'Z') {
      pathChildren.push(el('a:close'));
    }
  }

  return el('a:custGeom', {}, [
    el('a:avLst'),
    el('a:gdLst'),
    el('a:ahLst'),
    el('a:cxnLst'),
    el('a:rect', { l: '0', t: '0', r: 'r', b: 'b' }),
    el('a:pathLst', {}, [el('a:path', { w: wEmu, h: hEmu }, pathChildren)]),
  ]);
}

const ALIGN_MAP = { left: 'l', center: 'ctr', right: 'r', justify: 'just' };
const VALIGN_MAP = { top: 't', middle: 'ctr', bottom: 'b' };
const PORT_INDEX_MAP = { top: '0', left: '1', bottom: '2', right: '3' };

function resolvePortIdx(port) {
  if (typeof port === 'number' && port >= 0 && port <= 3) return String(Math.floor(port));
  if (typeof port === 'string') {
    const k = port.toLowerCase();
    if (k in PORT_INDEX_MAP) return PORT_INDEX_MAP[k];
    if (/^[0-3]$/.test(k)) return k;
  }
  return '0';
}

/**
 * Build `<p:txBody>` or `<a:txBody>` from `ResolvedTextLayout`:
 *   - Strictly emits ONE `<a:p>` per logical paragraph (`textLayout.paragraphs`) so PowerPoint
 *     performs native reflow when clients edit text.
 *   - Supports `<a:rPr spc="..."/>` letter-spacing, `<a:schemeClr>`, and native hanging-indent
 *     `<a:buChar>` / `<a:buAutoNum>` bullets.
 */
function txBodyEl(textLayout, box, tagName = 'p:txBody') {
  const pad = textLayout?.padPx || { top: 0, right: 0, bottom: 0, left: 0 };
  const padL = Math.max(0, pxToEmu(pad.left ?? 0));
  const padT = Math.max(0, pxToEmu(pad.top ?? 0));
  const padR = Math.max(0, pxToEmu(pad.right ?? 0));
  const padB = Math.max(0, pxToEmu(pad.bottom ?? 0));

  const isSingleLine = (textLayout?.lines?.length || 0) <= 1;
  const singleLineObj = isSingleLine ? textLayout?.lines?.[0] : null;
  const singleLineText = singleLineObj?.runs ? singleLineObj.runs.map((r) => r.text || '').join('').trim() : '';
  const isCompactBadgeNoWrap = Boolean(
    isSingleLine &&
      box &&
      singleLineText.length > 0 &&
      singleLineText.length <= 4 &&
      box.hPx <= 56 &&
      box.wPx > 0 &&
      (singleLineObj?.widthPx || 0) <= box.wPx * 0.92,
  );
  const useNoWrap = Boolean(
    textLayout &&
      isSingleLine &&
      ((box && box.hPx <= 36) || isCompactBadgeNoWrap || (textLayout.isAngledShape && box && box.wPx <= 140)),
  );

  const bodyPr = el('a:bodyPr', {
    wrap: useNoWrap ? 'none' : 'square',
    lIns: padL,
    tIns: padT,
    rIns: padR,
    bIns: padB,
    anchor: VALIGN_MAP[textLayout?.vAlign || 'top'] || 't',
  }, [el('a:noAutofit')]);

  const makeRunNodes = (r) => {
    const makeRPr = () => {
      const rPrAttrs = {
        lang: 'zh-CN',
        sz: Math.round(r.fontSizePt * 100),
        b: (r.bold || (typeof r.fontWeight === 'number' && r.fontWeight >= 600)) ? '1' : '0',
        i: r.italic ? '1' : '0',
        u: r.underline ? 'sng' : 'none',
        dirty: '0',
      };
      if (r.strike) {
        rPrAttrs.strike = r.strike === 'dblStrike' ? 'dblStrike' : 'sngStrike';
      }
      if (r.cap === 'all' || r.cap === 'small') {
        rPrAttrs.cap = r.cap;
      }
      if (typeof r.spcHundredthsPt === 'number' && Number.isFinite(r.spcHundredthsPt) && r.spcHundredthsPt !== 0) {
        rPrAttrs.spc = String(Math.round(r.spcHundredthsPt));
      }
      const rPrChildren = [
        el('a:solidFill', {}, [clrEl(r.color, r.schemeClr)]),
        ...(r.highlight ? [el('a:highlight', {}, [clrEl(r.highlight)])] : []),
        el('a:latin', { typeface: r.fontFamily }),
        el('a:ea', { typeface: r.fontFamilyEA }),
        el('a:cs', { typeface: r.fontFamily }),
      ];
      const rPr = el('a:rPr', rPrAttrs, rPrChildren);
      enforceChildOrder(rPr);
      return rPr;
    };

    if (r.fieldType === 'slidenum') {
      return [el('a:fld', { id: '{B6F15528-F159-4107-2D24-88A38E4C1B2A}', type: 'slidenum' }, [makeRPr(), el('a:t', {}, [String(r.text ?? '')])])];
    }
    const parts = String(r.text ?? '').split('\n');
    const nodes = [];
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) nodes.push(el('a:br', {}, [makeRPr()]));
      nodes.push(el('a:r', {}, [makeRPr(), el('a:t', {}, [parts[i]])]));
    }
    return nodes;
  };

  const paraEls = [];
  const logicalParas = Array.isArray(textLayout?.paragraphs) && textLayout.paragraphs.length > 0
    ? textLayout.paragraphs
    : null;

  if (logicalParas) {
    for (const para of logicalParas) {
      const pPrAttrs = { algn: ALIGN_MAP[para.align] || 'l' };
      const pPrChildren = [];
      if (para.lineHeight && para.lineHeight !== 1.25) {
        pPrChildren.push(el('a:lnSpc', {}, [el('a:spcPct', { val: String(Math.round(para.lineHeight * 100000)) })]));
      }
      if (para.spaceBefore > 0) {
        pPrChildren.push(el('a:spcBef', {}, [el('a:spcPts', { val: String(Math.round(para.spaceBefore * 100)) })]));
      }
      if (para.spaceAfter > 0) {
        pPrChildren.push(el('a:spcAft', {}, [el('a:spcPts', { val: String(Math.round(para.spaceAfter * 100)) })]));
      }
      if (para.bullet) {
        const bSpec = typeof para.bullet === 'object' ? para.bullet : { type: 'char', char: typeof para.bullet === 'string' ? para.bullet : '•' };
        const bKind = bSpec.type || bSpec.kind || 'char';
        const marLPx = bSpec.marLPx ?? 18;
        const indentPx = bSpec.indentPx ?? 14;
        pPrAttrs.marL = String(pxToEmu(marLPx));
        pPrAttrs.indent = String(-pxToEmu(indentPx));
        if (bKind === 'autoNum' || bSpec.autoNumType) {
          const autoAttrs = { type: bSpec.autoNumType || 'arabicPeriod' };
          if (bSpec.startAt) autoAttrs.startAt = String(bSpec.startAt);
          pPrChildren.push(el('a:buAutoNum', autoAttrs));
        } else if (bKind === 'none') {
          pPrChildren.push(el('a:buNone'));
        } else {
          pPrChildren.push(el('a:buChar', { char: bSpec.char || '•' }));
        }
      }
      const pPr = el('a:pPr', pPrAttrs, pPrChildren);
      enforceChildOrder(pPr);
      const runEls = (para.runs || []).flatMap(makeRunNodes);
      paraEls.push(el('a:p', {}, [pPr, ...runEls]));
    }
  } else if (textLayout && textLayout.lines && textLayout.lines.length > 0) {
    for (const line of textLayout.lines) {
      const pPr = el('a:pPr', { algn: ALIGN_MAP[line.align] || 'l' });
      const runEls = (line.runs || []).flatMap(makeRunNodes);
      paraEls.push(el('a:p', {}, [pPr, ...runEls]));
    }
  } else {
    paraEls.push(el('a:p', {}, [el('a:endParaRPr', { lang: 'zh-CN', sz: '1400' })]));
  }

  return el(tagName, {}, [bodyPr, el('a:lstStyle'), ...paraEls]);
}

/** Build embedded real `.xlsx` workbook `Uint8Array` for a native PowerPoint chart. */
export async function buildEmbeddedChartXlsx(chartNode) {
  const categories = chartNode.categories || [];
  const series = chartNode.series || [];

  const rowEls = [];
  const headerCells = [
    el('c', { r: 'A1', t: 'inlineStr' }, [el('is', {}, [el('t', {}, ['Category'])])]),
    ...series.map((s, idx) =>
      el('c', { r: `${colIndexToLetter(idx + 1)}1`, t: 'inlineStr' }, [el('is', {}, [el('t', {}, [String(s.name ?? `Series ${idx + 1}`)])])]),
    ),
  ];
  rowEls.push(el('row', { r: '1' }, headerCells));

  for (let r = 0; r < categories.length; r++) {
    const rowNum = r + 2;
    const cells = [
      el('c', { r: `A${rowNum}`, t: 'inlineStr' }, [el('is', {}, [el('t', {}, [String(categories[r])])])]),
      ...series.map((s, sIdx) =>
        el('c', { r: `${colIndexToLetter(sIdx + 1)}${rowNum}` }, [el('v', {}, [String(s.values?.[r] ?? 0)])]),
      ),
    ];
    rowEls.push(el('row', { r: String(rowNum) }, cells));
  }

  const sheetXml = docXml(el('worksheet', { xmlns: NS.ss }, [el('sheetData', {}, rowEls)]));
  const workbookXml = docXml(
    el('workbook', { xmlns: NS.ss, 'xmlns:r': NS.r }, [
      el('sheets', {}, [el('sheet', { name: 'Sheet1', sheetId: '1', 'r:id': 'rId1' })]),
    ]),
  );
  const wbRels = docXml(
    el('Relationships', { xmlns: NS.rel }, [
      el('Relationship', {
        Id: 'rId1',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet',
        Target: 'worksheets/sheet1.xml',
      }),
    ]),
  );
  const rootRels = docXml(
    el('Relationships', { xmlns: NS.rel }, [
      el('Relationship', {
        Id: 'rId1',
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
        Target: 'xl/workbook.xml',
      }),
    ]),
  );
  const ctXml = docXml(
    el('Types', { xmlns: NS.ct }, [
      el('Default', { Extension: 'rels', ContentType: 'application/vnd.openxmlformats-package.relationships+xml' }),
      el('Default', { Extension: 'xml', ContentType: 'application/xml' }),
      el('Override', { PartName: '/xl/workbook.xml', ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml' }),
      el('Override', { PartName: '/xl/worksheets/sheet1.xml', ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml' }),
    ]),
  );

  return writeZip([
    { name: '[Content_Types].xml', data: ctXml },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
  ]);
}

/**
 * Build native OOXML `<c:chartSpace>` AST for:
 * `bar | horizontalBar | stackedBar | percentStackedBar | line | area | pie | doughnut | combo | radar`.
 * Supports `valueFormat` (`<c:numFmt>`) and light-gray `<c:majorGridlines>`.
 */
export function buildChartXml(chartNode, xlsxRelId, eaFontFamily = null) {
  const {
    chartType,
    categories,
    series,
    sliceColors,
    showLegend,
    legendPos = 'b',
    showDataLabels,
    showVal: showValProp,
    showPercent: showPercentProp,
    showCatName: showCatNameProp,
    holeSize = 55,
    labelFontSizePt = 9,
    legendFontSizePt = 9,
    valueFormat = 'General',
    showGridlines = true,
  } = chartNode;
  const isPieLike = chartType === 'pie' || chartType === 'doughnut';
  const lastRow = categories.length + 1;
  const chartTypeface = chartNode.fontFamilyEA || chartNode.fontFamily || eaFontFamily || 'PingFang SC';

  const makeChartTxPr = (fontPt = 9, hex = '334155', bold = false) => {
    const sz = String(Math.round(Math.max(6, Math.min(20, Number(fontPt) || 9)) * 100));
    return el('c:txPr', {}, [
      el('a:bodyPr', { wrap: 'none', lIns: '0', tIns: '0', rIns: '0', bIns: '0' }),
      el('a:lstStyle'),
      el('a:p', {}, [
        el('a:pPr', {}, [
          el('a:defRPr', { sz, b: bold ? '1' : '0' }, [
            el('a:solidFill', {}, [el('a:srgbClr', { val: hex })]),
            el('a:latin', { typeface: chartTypeface }),
            el('a:ea', { typeface: chartTypeface }),
          ]),
        ]),
        el('a:endParaRPr', { lang: 'zh-CN' }),
      ]),
    ]);
  };

  const effShowVal = showValProp !== undefined ? Boolean(showValProp) : (!isPieLike && Boolean(showDataLabels));
  const effShowPercent = showPercentProp !== undefined ? Boolean(showPercentProp) : (isPieLike && showDataLabels !== false);
  const effShowCatName = Boolean(showCatNameProp);
  const hasAnyLabel = effShowVal || effShowPercent || effShowCatName;

  // ADR-062 (P0-1): Authoritative <c:dLbls> lives inside each <c:ser> (after <c:dPt>/<c:spPr>, before <c:cat>)
  // per ECMA-376 & native Office/WPS behavior. Placing per-point <c:dLbl> only at chart-level while omitting
  // <c:ser><c:dLbls> causes WPS Presentation on open/save to wipe chart-level labels and synthesize a default
  // <c:ser><c:dLbls> with all 6 show* flags flipped to 1 (exploding labels across the ring/bar).
  const buildSeriesDLbls = (s) => {
    if (!hasAnyLabel) {
      return el('c:dLbls', {}, [el('c:delete', { val: '1' })]);
    }
    const kids = [];
    if (isPieLike) {
      // Per-slice WCAG contrast label color so dark slices get crisp white text
      // and narrow dark slices whose label extends onto white canvas get a subtle white halo.
      // LibreOffice resets omitted show* flags inside per-point <c:dLbl> to 1, so repeat all 6 flags explicitly.
      const vals = (s?.values || []).map((v) => Math.max(0, Number(v) || 0));
      const totalVal = vals.reduce((a, b) => a + b, 0) || 1;
      const colors = Array.isArray(sliceColors) && sliceColors.length > 0 ? sliceColors : [s?.color].filter(Boolean);
      const ptCount = Math.max(categories.length, vals.length);
      for (let i = 0; i < ptCount; i++) {
        const c = colors[i % colors.length];
        if (!c) continue;
        const lum = (0.2126 * (c.r ?? 0) + 0.7152 * (c.g ?? 0) + 0.0722 * (c.b ?? 0)) / 255;
        const share = (vals[i] || 0) / totalVal;
        if (lum < 0.38) {
          const useWhiteText = share >= 0.16 && !(chartType === 'doughnut' && effShowCatName && share < 0.25);
          const dLblKids = [el('c:idx', { val: String(i) })];
          if (!useWhiteText) {
            dLblKids.push(
              el('c:spPr', {}, [
                el('a:solidFill', {}, [el('a:srgbClr', { val: 'FFFFFF' }, [el('a:alpha', { val: '90000' })])]),
              ]),
            );
          }
          dLblKids.push(
            makeChartTxPr(labelFontSizePt, useWhiteText ? 'FFFFFF' : '1E293B', true),
            el('c:showLegendKey', { val: '0' }),
            el('c:showVal', { val: effShowVal ? '1' : '0' }),
            el('c:showCatName', { val: effShowCatName ? '1' : '0' }),
            el('c:showSerName', { val: '0' }),
            el('c:showPercent', { val: effShowPercent ? '1' : '0' }),
            el('c:showBubbleSize', { val: '0' }),
          );
          if (effShowCatName && (effShowPercent || effShowVal)) {
            dLblKids.push(el('c:separator', {}, [' ']));
          }
          kids.push(el('c:dLbl', {}, dLblKids));
        }
      }
    }
    if (valueFormat && valueFormat !== 'General') {
      kids.push(el('c:numFmt', { formatCode: valueFormat, sourceLinked: '0' }));
    }
    kids.push(makeChartTxPr(labelFontSizePt, '1E293B', isPieLike));
    if (chartType === 'pie') {
      // ECMA-376 allows c:dLblPos on pieChart (not doughnutChart)
      kids.push(el('c:dLblPos', { val: 'bestFit' }));
    }
    kids.push(
      el('c:showLegendKey', { val: '0' }),
      el('c:showVal', { val: effShowVal ? '1' : '0' }),
      el('c:showCatName', { val: effShowCatName ? '1' : '0' }),
      el('c:showSerName', { val: '0' }),
      el('c:showPercent', { val: effShowPercent ? '1' : '0' }),
      el('c:showBubbleSize', { val: '0' }),
    );
    if (isPieLike && effShowCatName && (effShowPercent || effShowVal)) {
      kids.push(el('c:separator', {}, [' ']));
    }
    if (isPieLike) {
      kids.push(el('c:showLeaderLines', { val: '1' }));
    }
    return el('c:dLbls', {}, kids);
  };

  // Chart-level <c:dLbls> holds only clean fallback boolean switches (zero per-point <c:dLbl> or <c:txPr>).
  const chartLevelDLblsChildren = [
    el('c:showLegendKey', { val: '0' }),
    el('c:showVal', { val: effShowVal ? '1' : '0' }),
    el('c:showCatName', { val: effShowCatName ? '1' : '0' }),
    el('c:showSerName', { val: '0' }),
    el('c:showPercent', { val: effShowPercent ? '1' : '0' }),
    el('c:showBubbleSize', { val: '0' }),
  ];
  if (isPieLike && hasAnyLabel) {
    chartLevelDLblsChildren.push(el('c:showLeaderLines', { val: '1' }));
  }
  const dLbls = el('c:dLbls', {}, chartLevelDLblsChildren);

  const makeSerEl = (s, idx, forLine = false) => {
    const col = colIndexToLetter(idx + 1);
    const catPts = categories.map((cat, i) => el('c:pt', { idx: String(i) }, [el('c:v', {}, [cat])]));
    const valPts = s.values.map((v, i) => el('c:pt', { idx: String(i) }, [el('c:v', {}, [String(v)])]));
    const serChildren = [
      el('c:idx', { val: String(idx) }),
      el('c:order', { val: String(idx) }),
      el('c:tx', {}, [
        el('c:strRef', {}, [
          el('c:f', {}, [`Sheet1!$${col}$1`]),
          el('c:strCache', {}, [el('c:ptCount', { val: '1' }), el('c:pt', { idx: '0' }, [el('c:v', {}, [s.name])])]),
        ]),
      ]),
    ];

    if (isPieLike) {
      // Emit explicit per-slice <c:dPt> colors and NEVER set series-level <c:spPr> on pie/doughnut,
      // preventing PowerPoint single-color collapse and LibreOffice off-brand green/orange theme fallback.
      const ptCount = Math.max(categories.length, (s.values || []).length);
      const colors = Array.isArray(sliceColors) && sliceColors.length > 0 ? sliceColors : [s.color];
      for (let i = 0; i < ptCount; i++) {
        const c = colors[i % colors.length] || s.color;
        serChildren.push(
          el('c:dPt', {}, [
            el('c:idx', { val: String(i) }),
            el('c:bubble3D', { val: '0' }),
            el('c:spPr', {}, [
              el('a:solidFill', {}, [clrEl(c)]),
              el('a:ln', { w: '9525' }, [el('a:solidFill', {}, [el('a:srgbClr', { val: 'FFFFFF' })])]),
            ]),
          ]),
        );
      }
    } else {
      const spPrChildren = forLine
        ? [el('a:ln', { w: '25400' }, [el('a:solidFill', {}, [clrEl(s.color, s.schemeClr)])])]
        : [el('a:solidFill', {}, [clrEl(s.color, s.schemeClr)])];
      serChildren.push(el('c:spPr', {}, spPrChildren));
    }

    serChildren.push(
      buildSeriesDLbls(s),
      el('c:cat', {}, [
        el('c:strRef', {}, [
          el('c:f', {}, [`Sheet1!$A$2:$A$${lastRow}`]),
          el('c:strCache', {}, [el('c:ptCount', { val: String(categories.length) }), ...catPts]),
        ]),
      ]),
      el('c:val', {}, [
        el('c:numRef', {}, [
          el('c:f', {}, [`Sheet1!$${col}$2:$${col}$${lastRow}`]),
          el('c:numCache', {}, [el('c:formatCode', {}, [valueFormat]), el('c:ptCount', { val: String(s.values.length) }), ...valPts]),
        ]),
      ]),
    );
    return el('c:ser', {}, serChildren);
  };

  const makeGridlines = () =>
    el('c:majorGridlines', {}, [
      el('c:spPr', {}, [
        el('a:ln', { w: '9525' }, [el('a:solidFill', {}, [el('a:srgbClr', { val: 'E2E8F0' })])]),
      ]),
    ]);

  const makeAxes = (isHoriz = false) => {
    const catAx = el('c:catAx', {}, [
      el('c:axId', { val: '1' }),
      el('c:scaling', {}, [el('c:orientation', { val: 'minMax' })]),
      el('c:delete', { val: '0' }),
      el('c:axPos', { val: isHoriz ? 'l' : 'b' }),
      el('c:majorTickMark', { val: 'none' }),
      el('c:tickLblPos', { val: 'nextTo' }),
      makeChartTxPr(labelFontSizePt, '334155', false),
      el('c:crossAx', { val: '2' }),
      el('c:crosses', { val: 'autoZero' }),
    ]);
    const valAxChildren = [
      el('c:axId', { val: '2' }),
      el('c:scaling', {}, [el('c:orientation', { val: 'minMax' })]),
      el('c:delete', { val: '0' }),
      el('c:axPos', { val: isHoriz ? 'b' : 'l' }),
    ];
    if (showGridlines) valAxChildren.push(makeGridlines());
    if (valueFormat && valueFormat !== 'General') {
      valAxChildren.push(el('c:numFmt', { formatCode: valueFormat, sourceLinked: '0' }));
    }
    valAxChildren.push(
      el('c:majorTickMark', { val: 'none' }),
      el('c:tickLblPos', { val: 'nextTo' }),
      makeChartTxPr(labelFontSizePt, '64748B', false),
      el('c:crossAx', { val: '1' }),
      el('c:crosses', { val: 'autoZero' }),
    );
    const valAx = el('c:valAx', {}, valAxChildren);
    return [catAx, valAx];
  };

  let plotAreaChildren;
  if (isPieLike) {
    const serEls = series.map((s, i) => makeSerEl(s, i, false));
    const tag = chartType === 'doughnut' ? 'c:doughnutChart' : 'c:pieChart';
    const extra = chartType === 'doughnut'
      ? [el('c:firstSliceAng', { val: '0' }), el('c:holeSize', { val: String(holeSize) })]
      : [el('c:firstSliceAng', { val: '0' })];
    const plotLayout = showLegend
      ? (legendPos === 'r'
          ? el('c:layout', {}, [
              el('c:manualLayout', {}, [
                el('c:layoutTarget', { val: 'inner' }),
                el('c:xMode', { val: 'edge' }),
                el('c:yMode', { val: 'edge' }),
                el('c:x', { val: '0.03' }),
                el('c:y', { val: '0.06' }),
                el('c:w', { val: '0.56' }),
                el('c:h', { val: '0.88' }),
              ]),
            ])
          : legendPos === 'b'
            ? el('c:layout', {}, [
                el('c:manualLayout', {}, [
                  el('c:layoutTarget', { val: 'inner' }),
                  el('c:xMode', { val: 'edge' }),
                  el('c:yMode', { val: 'edge' }),
                  el('c:x', { val: '0.06' }),
                  el('c:y', { val: '0.04' }),
                  el('c:w', { val: '0.88' }),
                  el('c:h', { val: '0.68' }),
                ]),
              ])
            : el('c:layout'))
      : el('c:layout', {}, [
          el('c:manualLayout', {}, [
            el('c:layoutTarget', { val: 'inner' }),
            el('c:xMode', { val: 'edge' }),
            el('c:yMode', { val: 'edge' }),
            el('c:x', { val: '0.08' }),
            el('c:y', { val: '0.06' }),
            el('c:w', { val: '0.84' }),
            el('c:h', { val: '0.88' }),
          ]),
        ]);
    plotAreaChildren = [plotLayout, el(tag, {}, [el('c:varyColors', { val: '1' }), ...serEls, dLbls, ...extra])];
  } else if (chartType === 'radar') {
    const serEls = series.map((s, i) => makeSerEl(s, i, true));
    const radarEl = el('c:radarChart', {}, [
      el('c:radarStyle', { val: 'marker' }),
      ...serEls,
      dLbls,
      el('c:axId', { val: '1' }),
      el('c:axId', { val: '2' }),
    ]);
    plotAreaChildren = [el('c:layout'), radarEl, ...makeAxes(false)];
  } else if (chartType === 'combo') {
    const barSeries = [];
    const lineSeries = [];
    const barVals = [];
    const lineVals = [];
    const hasExplicit = series.some((s) => s.seriesType === 'line' || s.seriesType === 'bar');
    series.forEach((s, idx) => {
      const isLine = hasExplicit ? s.seriesType === 'line' : (series.length > 1 && idx === series.length - 1);
      if (isLine) {
        lineSeries.push(makeSerEl(s, idx, true));
        for (const v of s.values || []) if (Number.isFinite(v)) lineVals.push(Math.abs(v));
      } else {
        barSeries.push(makeSerEl(s, idx, false));
        for (const v of s.values || []) if (Number.isFinite(v)) barVals.push(Math.abs(v));
      }
    });
    const maxBar = barVals.length > 0 ? Math.max(...barVals) : 0;
    const maxLine = lineVals.length > 0 ? Math.max(...lineVals) : 0;
    const magnitudeRatio = (maxBar > 0 && maxLine > 0) ? Math.max(maxBar / maxLine, maxLine / maxBar) : 1;
    const useSecondaryAxis = barSeries.length > 0 && lineSeries.length > 0 && (
      chartNode.secondaryAxis === true || (chartNode.secondaryAxis !== false && magnitudeRatio >= 10)
    );
    const charts = [];
    if (barSeries.length > 0) {
      charts.push(el('c:barChart', {}, [
        el('c:barDir', { val: 'col' }),
        el('c:grouping', { val: 'clustered' }),
        ...barSeries,
        dLbls,
        el('c:axId', { val: '1' }),
        el('c:axId', { val: '2' }),
      ]));
    }
    if (lineSeries.length > 0) {
      charts.push(el('c:lineChart', {}, [
        el('c:grouping', { val: 'standard' }),
        ...lineSeries,
        dLbls,
        el('c:axId', { val: useSecondaryAxis ? '3' : '1' }),
        el('c:axId', { val: useSecondaryAxis ? '4' : '2' }),
      ]));
    }
    const axes = [...makeAxes(false)];
    if (useSecondaryAxis) {
      axes.push(
        el('c:catAx', {}, [
          el('c:axId', { val: '3' }),
          el('c:scaling', {}, [el('c:orientation', { val: 'minMax' })]),
          el('c:delete', { val: '1' }),
          el('c:axPos', { val: 't' }),
          el('c:majorTickMark', { val: 'none' }),
          el('c:tickLblPos', { val: 'none' }),
          el('c:crossAx', { val: '4' }),
          el('c:crosses', { val: 'autoZero' }),
        ]),
        el('c:valAx', {}, [
          el('c:axId', { val: '4' }),
          el('c:scaling', {}, [el('c:orientation', { val: 'minMax' })]),
          el('c:delete', { val: '0' }),
          el('c:axPos', { val: 'r' }),
          el('c:majorTickMark', { val: 'none' }),
          el('c:tickLblPos', { val: 'nextTo' }),
          makeChartTxPr(labelFontSizePt, '64748B', false),
          el('c:crossAx', { val: '3' }),
          el('c:crosses', { val: 'max' }),
        ]),
      );
    }
    plotAreaChildren = [el('c:layout'), ...charts, ...axes];
  } else {
    const isLine = chartType === 'line';
    const isArea = chartType === 'area';
    const isHoriz = chartType === 'horizontalBar';
    const isStacked = chartType === 'stackedBar';
    const isPctStacked = chartType === 'percentStackedBar';
    const serEls = series.map((s, i) => makeSerEl(s, i, isLine));
    const chartEl = isLine
      ? el('c:lineChart', {}, [el('c:grouping', { val: 'standard' }), ...serEls, dLbls, el('c:axId', { val: '1' }), el('c:axId', { val: '2' })])
      : isArea
        ? el('c:areaChart', {}, [el('c:grouping', { val: 'standard' }), ...serEls, dLbls, el('c:axId', { val: '1' }), el('c:axId', { val: '2' })])
        : el('c:barChart', {}, [
            el('c:barDir', { val: isHoriz ? 'bar' : 'col' }),
            el('c:grouping', { val: isPctStacked ? 'percentStacked' : isStacked ? 'stacked' : 'clustered' }),
            ...serEls,
            dLbls,
            ...(isStacked || isPctStacked ? [el('c:overlap', { val: '100' })] : []),
            el('c:axId', { val: '1' }),
            el('c:axId', { val: '2' }),
          ]);

    plotAreaChildren = [el('c:layout'), chartEl, ...makeAxes(isHoriz)];
  }

  const chartChildren = [el('c:autoTitleDeleted', { val: '1' }), el('c:plotArea', {}, plotAreaChildren)];
  if (showLegend) {
    const posVal = ['r', 'b', 't', 'l'].includes(legendPos) ? legendPos : 'b';
    chartChildren.push(
      el('c:legend', {}, [
        el('c:legendPos', { val: posVal }),
        el('c:overlay', { val: '0' }),
        makeChartTxPr(legendFontSizePt, '334155', false),
      ]),
    );
  }

  return docXml(
    el('c:chartSpace', { 'xmlns:c': NS.c, 'xmlns:a': NS.a, 'xmlns:r': NS.r }, [
      el('c:roundedCorners', { val: '0' }),
      el('c:chart', {}, chartChildren),
      el('c:externalData', { 'r:id': xlsxRelId }, [el('c:autoUpdate', { val: '0' })]),
    ]),
  );
}

/**
 * Compile a single `ResolvedNode` into its OOXML element.
 */
async function compileSingleNodeToEl({
  node,
  spId,
  nodeIdToSpId,
  relIdCounter,
  slideRelItems,
  ensureMediaPart,
  allocChartPart,
}) {
  const spName = node.displayName || (node.slot ? `${node.id} [${node.slot}]` : node.id);

  if (node.kind === 'shape' || node.kind === 'svgPath') {
    let geomEl;
    if (node.kind === 'svgPath') {
      geomEl = custGeomEl(node.commands, node.box.wPx, node.box.hPx);
    } else if (node.customPath && node.customPath.length > 0) {
      geomEl = custGeomEl(node.customPath, node.box.wPx, node.box.hPx);
    } else {
      const avLstChildren = [];
      if (Array.isArray(node.adjustmentList) && node.adjustmentList.length > 0) {
        for (const gd of node.adjustmentList) {
          if (gd && gd.name && (gd.fmla != null || gd.val != null)) {
            const fmla = gd.fmla != null ? String(gd.fmla) : `val ${Math.round(Number(gd.val))}`;
            avLstChildren.push(el('a:gd', { name: String(gd.name), fmla }));
          }
        }
      } else if (node.adjustmentList && typeof node.adjustmentList === 'object') {
        for (const [k, v] of Object.entries(node.adjustmentList)) {
          const fmla = typeof v === 'string' && v.startsWith('val ') ? v : `val ${Math.round(Number(v))}`;
          avLstChildren.push(el('a:gd', { name: k, fmla }));
        }
      } else if (node.preset === 'roundRect' && node.radiusPx > 0) {
        const { adj } = resolveBorderRadius(node.radiusPx, node.box.wPx, node.box.hPx);
        avLstChildren.push(el('a:gd', { name: 'adj', fmla: `val ${adj}` }));
      }
      geomEl = el('a:prstGeom', { prst: node.preset || 'rect' }, [el('a:avLst', {}, avLstChildren)]);
    }

    const spPrChildren = [
      xfrmEl(node.box),
      geomEl,
      fillEl(node.fill),
      strokeEl(node.stroke),
    ];
    const eff = effectLstEl(node.shadow);
    if (eff) spPrChildren.push(eff);
    const spPr = el('p:spPr', {}, spPrChildren);
    enforceChildOrder(spPr);

    const spChildren = [
      el('p:nvSpPr', {}, [el('p:cNvPr', { id: spId, name: spName }), el('p:cNvSpPr'), el('p:nvPr')]),
      spPr,
    ];
    if (node.kind === 'shape' && node.text) {
      spChildren.push(txBodyEl(node.text, node.box, 'p:txBody'));
    }
    const sp = el('p:sp', {}, spChildren);
    enforceChildOrder(sp);
    return sp;
  }

  if (node.kind === 'textbox') {
    const spPr = el('p:spPr', {}, [
      xfrmEl(node.box),
      el('a:prstGeom', { prst: 'rect' }, [el('a:avLst')]),
      el('a:noFill'),
    ]);
    enforceChildOrder(spPr);
    const sp = el('p:sp', {}, [
      el('p:nvSpPr', {}, [el('p:cNvPr', { id: spId, name: spName }), el('p:cNvSpPr', { txBox: '1' }), el('p:nvPr')]),
      spPr,
      txBodyEl(node.text, node.box, 'p:txBody'),
    ]);
    enforceChildOrder(sp);
    return sp;
  }

  if (node.kind === 'connector') {
    const rawType = node.connectorType || 'straightConnector1';
    const prst = rawType.endsWith('Connector1') || rawType.endsWith('Connector3') ? rawType : mapConnectorKindToPreset(rawType);
    const spPr = el('p:spPr', {}, [
      connectorXfrmEl(node.fromPx, node.toPx),
      el('a:prstGeom', { prst }, [el('a:avLst')]),
      strokeEl(node.stroke, node.headEnd, node.tailEnd),
    ]);
    enforceChildOrder(spPr);

    const cNvCxnChildren = [];
    if (node.fromNodeId && nodeIdToSpId.has(node.fromNodeId)) {
      cNvCxnChildren.push(el('a:stCxn', { id: nodeIdToSpId.get(node.fromNodeId), idx: resolvePortIdx(node.fromPort) }));
    }
    if (node.toNodeId && nodeIdToSpId.has(node.toNodeId)) {
      cNvCxnChildren.push(el('a:endCxn', { id: nodeIdToSpId.get(node.toNodeId), idx: resolvePortIdx(node.toPort) }));
    }

    return el('p:cxnSp', {}, [
      el('p:nvCxnSpPr', {}, [
        el('p:cNvPr', { id: spId, name: spName }),
        el('p:cNvCxnSpPr', {}, cNvCxnChildren),
        el('p:nvPr'),
      ]),
      spPr,
    ]);
  }

  if (node.kind === 'image') {
    const partPath = ensureMediaPart(node.mediaHash);
    if (!partPath) return null;
    const rId = `rId${relIdCounter.value++}`;
    slideRelItems.push(
      el('Relationship', {
        Id: rId,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
        Target: `../media/${partPath.split('/').pop()}`,
      }),
    );
    const blipChildren = node.alpha < 0.999
      ? [el('a:alphaModFix', { amt: String(Math.round(node.alpha * 100000)) })]
      : [];
    const blipFillChildren = [el('a:blip', { 'r:embed': rId }, blipChildren)];
    if (node.srcRect && (node.srcRect.l || node.srcRect.t || node.srcRect.r || node.srcRect.b)) {
      blipFillChildren.push(el('a:srcRect', { l: node.srcRect.l, t: node.srcRect.t, r: node.srcRect.r, b: node.srcRect.b }));
    }
    blipFillChildren.push(el('a:stretch', {}, [el('a:fillRect')]));

    const prst = node.cropPreset === 'ellipse' ? 'ellipse' : (node.cropPreset === 'roundRect' || node.radiusPx > 0) ? 'roundRect' : 'rect';
    const imgAvLstChildren = [];
    if (prst === 'roundRect' && node.radiusPx > 0) {
      const { adj } = resolveBorderRadius(node.radiusPx, node.box.wPx, node.box.hPx);
      imgAvLstChildren.push(el('a:gd', { name: 'adj', fmla: `val ${adj}` }));
    }
    const spPrChildren = [xfrmEl(node.box), el('a:prstGeom', { prst }, [el('a:avLst', {}, imgAvLstChildren)])];
    const eff = effectLstEl(node.shadow);
    if (eff) spPrChildren.push(eff);
    const spPr = el('p:spPr', {}, spPrChildren);
    enforceChildOrder(spPr);

    const pic = el('p:pic', {}, [
      el('p:nvPicPr', {}, [
        el('p:cNvPr', { id: spId, name: spName }),
        el('p:cNvPicPr', {}, [el('a:picLocks', { noChangeAspect: '1' })]),
        el('p:nvPr'),
      ]),
      el('p:blipFill', {}, blipFillChildren),
      spPr,
    ]);
    enforceChildOrder(pic);
    return pic;
  }

  if (node.kind === 'table') {
    const gridCols = node.colWidthsPx.map((w) => el('a:gridCol', { w: pxToEmu(w) }));
    const numRows = node.rowHeightsPx.length;
    const numCols = node.colWidthsPx.length;

    const cellMap = new Map();
    for (const c of node.cells) cellMap.set(`${c.row}:${c.col}`, c);
    /** @type {Map<string, { originRow: number, originCol: number }>} */
    const covered = new Map();

    const trEls = [];
    for (let r = 0; r < numRows; r++) {
      const tcEls = [];
      for (let c = 0; c < numCols; c++) {
        const key = `${r}:${c}`;
        const cell = cellMap.get(key);
        const tcAttrs = {};
        if (cell) {
          if (cell.colSpan > 1) tcAttrs.gridSpan = String(cell.colSpan);
          if (cell.rowSpan > 1) tcAttrs.rowSpan = String(cell.rowSpan);
          for (let rr = r; rr < r + cell.rowSpan; rr++) {
            for (let cc = c; cc < c + cell.colSpan; cc++) {
              if (rr !== r || cc !== c) {
                covered.set(`${rr}:${cc}`, { originRow: r, originCol: c });
              }
            }
          }
        } else if (covered.has(key)) {
          const { originRow, originCol } = covered.get(key);
          if (r === originRow && c > originCol) {
            tcAttrs.hMerge = '1';
          } else if (r > originRow && c === originCol) {
            tcAttrs.vMerge = '1';
          } else if (r > originRow && c > originCol) {
            tcAttrs.vMerge = '1';
            tcAttrs.hMerge = '1';
          }
        }

        const borderLn = (tag) => el(tag, { w: pxToEmu(node.borderWidthPx) }, [el('a:solidFill', {}, [clrEl(node.borderColor)])]);
        const tcPr = el('a:tcPr', { anchor: 'ctr' }, [
          borderLn('a:lnL'),
          borderLn('a:lnR'),
          borderLn('a:lnT'),
          borderLn('a:lnB'),
          fillEl(cell?.fill),
        ]);
        enforceChildOrder(tcPr);

        tcEls.push(
          el('a:tc', tcAttrs, [
            txBodyEl(cell?.text, cell?.box || node.box, 'a:txBody'),
            tcPr,
          ]),
        );
      }
      trEls.push(el('a:tr', { h: pxToEmu(node.rowHeightsPx[r]) }, tcEls));
    }

    const tbl = el('a:tbl', {}, [el('a:tblPr', { firstRow: '1', bandRow: '0' }), el('a:tblGrid', {}, gridCols), ...trEls]);
    return el('p:graphicFrame', {}, [
      el('p:nvGraphicFramePr', {}, [el('p:cNvPr', { id: spId, name: spName }), el('p:cNvGraphicFramePr'), el('p:nvPr')]),
      el('p:xfrm', {}, [el('a:off', { x: node.box.xEmu, y: node.box.yEmu }), el('a:ext', { cx: node.box.wEmu, cy: node.box.hEmu })]),
      el('a:graphic', {}, [
        el('a:graphicData', { uri: 'http://schemas.openxmlformats.org/drawingml/2006/table' }, [tbl]),
      ]),
    ]);
  }

  if (node.kind === 'chart') {
    const chartRelTarget = await allocChartPart(node);
    const rId = `rId${relIdCounter.value++}`;
    slideRelItems.push(
      el('Relationship', {
        Id: rId,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart',
        Target: chartRelTarget,
      }),
    );
    return el('p:graphicFrame', {}, [
      el('p:nvGraphicFramePr', {}, [el('p:cNvPr', { id: spId, name: spName }), el('p:cNvGraphicFramePr'), el('p:nvPr')]),
      el('p:xfrm', {}, [el('a:off', { x: node.box.xEmu, y: node.box.yEmu }), el('a:ext', { cx: node.box.wEmu, cy: node.box.hEmu })]),
      el('a:graphic', {}, [
        el('a:graphicData', { uri: NS.c }, [el('c:chart', { 'xmlns:c': NS.c, 'xmlns:r': NS.r, 'r:id': rId })]),
      ]),
    ]);
  }

  return null;
}

/**
 * Compile an array of `ResolvedNode` objects into OOXML `<p:spTree>` child AST elements.
 * Supports native `<p:grpSp>` grouping (by `node.groupId`) and `<a:stCxn>`/`<a:endCxn>` snap connectors.
 */
export async function compileResolvedNodesToSpTreeChildren({
  nodes,
  shapeIdCounter,
  relIdCounter,
  slideRelItems,
  ensureMediaPart,
  allocChartPart,
}) {
  const list = nodes || [];
  // Pre-allocate spIds so connectors can bind to target shapes regardless of z-order.
  /** @type {Map<string, string>} */
  const nodeIdToSpId = new Map();
  const nodeSpIds = list.map((n) => {
    const id = String(shapeIdCounter.value++);
    if (n?.id) nodeIdToSpId.set(n.id, id);
    return id;
  });

  // Partition consecutive or matching groupId runs into native <p:grpSp> buckets while preserving order.
  /** @type {Map<string, { grpId: string, name: string, items: Array<{ node: any, spId: string }> }>} */
  const groupBuckets = new Map();
  /** @type {Array<{ type: 'single', node: any, spId: string } | { type: 'group', groupId: string }>} */
  const renderOrder = [];

  for (let i = 0; i < list.length; i++) {
    const node = list[i];
    const spId = nodeSpIds[i];
    if (node.groupId) {
      if (!groupBuckets.has(node.groupId)) {
        groupBuckets.set(node.groupId, {
          grpId: String(shapeIdCounter.value++),
          name: node.groupName || node.groupId,
          items: [],
        });
        renderOrder.push({ type: 'group', groupId: node.groupId });
      }
      groupBuckets.get(node.groupId).items.push({ node, spId });
    } else {
      renderOrder.push({ type: 'single', node, spId });
    }
  }

  const out = [];
  for (const entry of renderOrder) {
    if (entry.type === 'single') {
      const compiled = await compileSingleNodeToEl({
        node: entry.node,
        spId: entry.spId,
        nodeIdToSpId,
        relIdCounter,
        slideRelItems,
        ensureMediaPart,
        allocChartPart,
      });
      if (compiled) out.push(compiled);
    } else {
      const bucket = groupBuckets.get(entry.groupId);
      const childEls = [];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const item of bucket.items) {
        const compiled = await compileSingleNodeToEl({
          node: item.node,
          spId: item.spId,
          nodeIdToSpId,
          relIdCounter,
          slideRelItems,
          ensureMediaPart,
          allocChartPart,
        });
        if (compiled) childEls.push(compiled);
        const b = item.node.box;
        if (b) {
          minX = Math.min(minX, b.xEmu);
          minY = Math.min(minY, b.yEmu);
          maxX = Math.max(maxX, b.xEmu + b.wEmu);
          maxY = Math.max(maxY, b.yEmu + b.hEmu);
        }
      }
      if (childEls.length === 0) continue;
      if (!Number.isFinite(minX)) {
        minX = 0; minY = 0; maxX = 1; maxY = 1;
      }
      const cx = Math.max(1, maxX - minX);
      const cy = Math.max(1, maxY - minY);
      out.push(
        el('p:grpSp', {}, [
          el('p:nvGrpSpPr', {}, [
            el('p:cNvPr', { id: bucket.grpId, name: bucket.name }),
            el('p:cNvGrpSpPr'),
            el('p:nvPr'),
          ]),
          el('p:grpSpPr', {}, [
            el('a:xfrm', {}, [
              el('a:off', { x: String(minX), y: String(minY) }),
              el('a:ext', { cx: String(cx), cy: String(cy) }),
              el('a:chOff', { x: String(minX), y: String(minY) }),
              el('a:chExt', { cx: String(cx), cy: String(cy) }),
            ]),
          ]),
          ...childEls,
        ]),
      );
    }
  }

  return out;
}

/** Build `slideLayout2.xml` (Content Layout with shared chrome & dynamic `<a:fld type="slidenum">`). */
function buildContentSlideLayoutXml(deckMeta = {}) {
  const widthPx = deckMeta.widthPx ?? 1280;
  const heightPx = deckMeta.heightPx ?? 720;
  const footerColor = (deckMeta.footerColorHex || '64748B').replace(/^#/, '');
  const brandLabel = deckMeta.brandLabel || '';
  const latinFont = deckMeta.fonts?.latin?.[0] || 'Inter';
  const eaFont = deckMeta.fonts?.ea?.[0] || 'PingFang SC';
  const suppressMasterFooter = Boolean(
    deckMeta.suppressMasterFooter ||
    (deckMeta.chrome?.footer && typeof deckMeta.chrome.footer === 'object' && deckMeta.chrome.footer.enabled !== false),
  );

  const children = [
    el('p:nvGrpSpPr', {}, [el('p:cNvPr', { id: '1', name: '' }), el('p:cNvGrpSpPr'), el('p:nvPr')]),
    el('p:grpSpPr'),
  ];

  if (!suppressMasterFooter && brandLabel) {
    children.push(
      el('p:sp', {}, [
        el('p:nvSpPr', {}, [el('p:cNvPr', { id: '2', name: 'Footer Brand' }), el('p:cNvSpPr', { txBox: '1' }), el('p:nvPr')]),
        el('p:spPr', {}, [
          el('a:xfrm', {}, [
            el('a:off', { x: pxToEmu(48), y: pxToEmu(heightPx - 32) }),
            el('a:ext', { cx: pxToEmu(400), cy: pxToEmu(20) }),
          ]),
          el('a:prstGeom', { prst: 'rect' }, [el('a:avLst')]),
          el('a:noFill'),
        ]),
        el('p:txBody', {}, [
          el('a:bodyPr', { wrap: 'none', lIns: '0', tIns: '0', rIns: '0', bIns: '0' }),
          el('a:lstStyle'),
          el('a:p', {}, [
            el('a:pPr', { algn: 'l' }),
            el('a:r', {}, [
              el('a:rPr', { lang: 'zh-CN', sz: '900', dirty: '0' }, [
                el('a:solidFill', {}, [el('a:srgbClr', { val: footerColor })]),
                el('a:latin', { typeface: latinFont }),
                el('a:ea', { typeface: eaFont }),
                el('a:cs', { typeface: latinFont }),
              ]),
              el('a:t', {}, [brandLabel]),
            ]),
          ]),
        ]),
      ]),
    );
  }

  // Dynamic slide number field (<a:fld type="slidenum">) — omitted when declarative `chrome.footer` owns page chrome (ADR-032)
  if (!suppressMasterFooter) {
    children.push(
      el('p:sp', {}, [
        el('p:nvSpPr', {}, [
          el('p:cNvPr', { id: '3', name: 'Slide Number Placeholder' }),
          el('p:cNvSpPr', { txBox: '1' }),
          el('p:nvPr', {}, [el('p:ph', { type: 'sldNum', sz: 'quarter', idx: '12' })]),
        ]),
        el('p:spPr', {}, [
          el('a:xfrm', {}, [
            el('a:off', { x: pxToEmu(widthPx - 96), y: pxToEmu(heightPx - 32) }),
            el('a:ext', { cx: pxToEmu(48), cy: pxToEmu(20) }),
          ]),
          el('a:prstGeom', { prst: 'rect' }, [el('a:avLst')]),
          el('a:noFill'),
        ]),
        el('p:txBody', {}, [
          el('a:bodyPr', { wrap: 'none', lIns: '0', tIns: '0', rIns: '0', bIns: '0' }),
          el('a:lstStyle'),
          el('a:p', {}, [
            el('a:pPr', { algn: 'r' }),
            ...(Number(deckMeta.previewStaticSlideNum) > 0
              ? [
                  el('a:r', {}, [
                    el('a:rPr', { lang: 'zh-CN', sz: '900', dirty: '0' }, [
                      el('a:solidFill', {}, [el('a:srgbClr', { val: footerColor })]),
                      el('a:latin', { typeface: latinFont }),
                      el('a:ea', { typeface: eaFont }),
                      el('a:cs', { typeface: latinFont }),
                    ]),
                    el('a:t', {}, [String(Math.trunc(Number(deckMeta.previewStaticSlideNum)))]),
                  ]),
                ]
              : [
                  el('a:fld', { id: '{B6F15528-F159-4107-2D24-88A38E4C1B2A}', type: 'slidenum' }, [
                    el('a:rPr', { lang: 'zh-CN', sz: '900', dirty: '0' }, [
                      el('a:solidFill', {}, [el('a:srgbClr', { val: footerColor })]),
                      el('a:latin', { typeface: latinFont }),
                      el('a:ea', { typeface: eaFont }),
                      el('a:cs', { typeface: latinFont }),
                    ]),
                    el('a:t', {}, ['‹#›']),
                  ]),
                ]),
          ]),
        ]),
      ]),
    );
  }

  return docXml(
    el('p:sldLayout', { 'xmlns:a': NS.a, 'xmlns:r': NS.r, 'xmlns:p': NS.p, type: 'obj', preserve: '1' }, [
      el('p:cSld', { name: 'Content' }, [el('p:spTree', {}, children)]),
      el('p:clrMapOvr', {}, [el('a:masterClrMapping')]),
    ]),
  );
}

/** Build deterministic GUID string for `<p14:section id="...">`. */
function sectionGuid(idx) {
  const hex = (0x1000 + idx).toString(16).toUpperCase().padStart(4, '0');
  return `{YUANMOU2-2100-4000-8000-00000000${hex}}`;
}

/** Build `<p:extLst>` containing `<p14:sectionLst>` when sections are present. */
function buildSectionExtLst(sections, slideIds) {
  if (!Array.isArray(sections) || sections.length === 0) return null;
  const secEls = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const ids = (sec.slideIndices || [])
      .map((idx) => slideIds[idx])
      .filter(Boolean)
      .map((id) => el('p14:sldId', { id: String(id) }));
    if (ids.length === 0) continue;
    secEls.push(
      el('p14:section', { name: String(sec.name || `Section ${i + 1}`), id: sec.id || sectionGuid(i + 1) }, [
        el('p14:sldIdLst', {}, ids),
      ]),
    );
  }
  if (secEls.length === 0) return null;
  return el('p:extLst', {}, [
    el('p:ext', { uri: '{521415D9-36F7-43E2-AB2F-B90AF26B5E84}' }, [
      el('p14:sectionLst', { 'xmlns:p14': NS.p14 }, secEls),
    ]),
  ]);
}

/** Build `docProps/app.xml` with accurate `<Slides>` count. */
function buildAppPropsXml(slideCount) {
  return docXml(
    el('Properties', { xmlns: NS.ep, 'xmlns:vt': NS.vt }, [
      el('Application', {}, ['Yuanmou PPTX Kit v2.2.0']),
      el('Slides', {}, [String(slideCount)]),
    ]),
  );
}

/** Build sanitized `docProps/core.xml` with clean brand author metadata. */
function buildCorePropsXml(brandLabel = 'Yuanmou PPT') {
  const clean = String(brandLabel || 'Yuanmou PPT').trim() || 'Yuanmou PPT';
  return docXml(
    el('cp:coreProperties', {
      'xmlns:cp': 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
      'xmlns:dc': 'http://purl.org/dc/elements/1.1/',
      'xmlns:dcterms': 'http://purl.org/dc/terms/',
      'xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
    }, [
      el('dc:creator', {}, [clean]),
      el('cp:lastModifiedBy', {}, [clean]),
    ]),
  );
}

/** Inject a subtle bottom-right `A-01, A-02...` appendix numbering badge into a slide XML string. */
function injectAppendixBadgeIntoSlideXml(slideXml, badgeLabel, widthEmu = 12192000, heightEmu = 6858000) {
  const sldDoc = parseXml(slideXml);
  const spTree = findAll(sldDoc, 'p:spTree')[0];
  if (!spTree) return slideXml;
  const wEmu = 640000;
  const hEmu = 240000;
  const xEmu = Math.max(0, widthEmu - wEmu - 360000);
  const yEmu = Math.max(0, heightEmu - hEmu - 180000);
  const maxId = findAll(spTree, 'p:cNvPr').reduce((m, n) => Math.max(m, Number(n.attrs?.id) || 0), 100);
  const badgeSp = el('p:sp', {}, [
    el('p:nvSpPr', {}, [
      el('p:cNvPr', { id: String(maxId + 1), name: `AppendixBadge_${badgeLabel}` }),
      el('p:cNvSpPr', { txBox: '1' }),
      el('p:nvPr'),
    ]),
    el('p:spPr', {}, [
      el('a:xfrm', {}, [
        el('a:off', { x: String(xEmu), y: String(yEmu) }),
        el('a:ext', { cx: String(wEmu), cy: String(hEmu) }),
      ]),
      el('a:prstGeom', { prst: 'roundRect' }, [el('a:avLst', {}, [el('a:gd', { name: 'adj', fmla: 'val 50000' })])]),
      el('a:solidFill', {}, [el('a:srgbClr', { val: 'F1F5F9' })]),
      el('a:ln', { w: '6350' }, [el('a:solidFill', {}, [el('a:srgbClr', { val: 'CBD5E1' })])]),
    ]),
    el('p:txBody', {}, [
      el('a:bodyPr', { wrap: 'none', lIns: '45720', tIns: '22860', rIns: '45720', bIns: '22860', anchor: 'ctr' }, [el('a:noAutofit')]),
      el('a:lstStyle'),
      el('a:p', {}, [
        el('a:pPr', { algn: 'ctr' }),
        el('a:r', {}, [
          el('a:rPr', { lang: 'en-US', sz: '900', b: '1', dirty: '0' }, [
            el('a:solidFill', {}, [el('a:srgbClr', { val: '475569' })]),
            el('a:latin', { typeface: 'Inter' }),
          ]),
          el('a:t', {}, [badgeLabel]),
        ]),
      ]),
    ]),
  ]);
  spTree.children.push(badgeSp);
  return serializeXml(sldDoc, { includeDeclaration: true });
}

/**
 * Compile a single `ResolvedSlide` into a self-contained, immutable Slide Capsule
 * (v2.1.0 pure-function single-slide compilation unit).
 *
 * @param {any} resolvedSlide
 * @param {{ mediaAssets?: Map<string, any>, pageId?: string, section?: string, useContentLayout?: boolean }} [opts]
 */
export async function compileSlideCapsule(resolvedSlide, opts = {}) {
  const workingMedia = new Map(opts.mediaAssets ? opts.mediaAssets.entries() : []);
  const initialMediaByHash = new Map();
  for (const asset of workingMedia.values()) {
    if (asset?.hash && asset?.bytes) initialMediaByHash.set(asset.hash, asset);
  }
  let activeSlide = resolvedSlide;
  const needsMaterialize = (resolvedSlide?.nodes || []).some(
    (n) => (n.kind === 'image' && n.isPlaceholder && !initialMediaByHash.has(n.mediaHash))
      || n.text?.lines?.some((l) => l.runs?.some((r) => r.autoColor))
      || n.text?.paragraphs?.some((p) => p.runs?.some((r) => r.autoColor)),
  );
  if (needsMaterialize) {
    const mat = await materializeSlidePlaceholdersAndAutoContrast(resolvedSlide, { mediaAssets: workingMedia });
    activeSlide = mat.slide;
  }
  const mediaByHash = new Map();
  for (const asset of workingMedia.values()) {
    if (asset?.hash && asset?.bytes) mediaByHash.set(asset.hash, asset);
  }
  resolvedSlide = activeSlide;
  const usedMedia = [];
  const mediaLocalByHash = new Map();
  let mediaSeq = 1;

  const ensureMediaPart = (hash) => {
    if (mediaLocalByHash.has(hash)) return mediaLocalByHash.get(hash);
    const asset = mediaByHash.get(hash);
    if (!asset) return null;
    const ext = (asset.ext || '.png').replace(/^\./, '');
    const localName = `media_local_${mediaSeq++}.${ext}`;
    const partPath = `ppt/media/${localName}`;
    mediaLocalByHash.set(hash, partPath);
    usedMedia.push({
      localName,
      hash,
      ext,
      contentType: asset.contentType || 'image/png',
      bytes: asset.bytes,
    });
    return partPath;
  };

  let slideEaFont = opts.fonts?.ea?.[0] || null;
  let slideLatinFont = opts.fonts?.latin?.[0] || null;
  if (!slideEaFont || !slideLatinFont) {
    for (const nd of resolvedSlide.nodes || []) {
      const paras = nd?.text?.paragraphs || nd?.text?.lines || [];
      for (const p of paras) {
        for (const r of p?.runs || []) {
          if (!slideEaFont && r?.fontFamilyEA) slideEaFont = r.fontFamilyEA;
          if (!slideLatinFont && r?.fontFamily) slideLatinFont = r.fontFamily;
        }
      }
      if (slideEaFont && slideLatinFont) break;
    }
  }
  slideEaFont = slideEaFont || 'PingFang SC';
  slideLatinFont = slideLatinFont || 'Inter';

  const charts = [];
  const allocChartPart = async (chartNode) => {
    const idx = charts.length + 1;
    const localName = `chart_local_${idx}.xml`;
    const xlsxBytes = await buildEmbeddedChartXlsx(chartNode);
    const chartXml = buildChartXml(chartNode, 'rId1', slideEaFont);
    charts.push({ localName, chartXml, xlsxBytes });
    return `../charts/${localName}`;
  };

  const useContent = Boolean(opts.useContentLayout ?? resolvedSlide.useContentLayout);
  const layoutTarget = useContent ? '../slideLayouts/slideLayout2.xml' : '../slideLayouts/slideLayout1.xml';

  const slideRelItems = [
    el('Relationship', {
      Id: 'rId1',
      Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
      Target: layoutTarget,
    }),
  ];
  const relIdCounter = { value: 2 };
  const shapeIdCounter = { value: 2 };

  const compiledNodes = await compileResolvedNodesToSpTreeChildren({
    nodes: resolvedSlide.nodes,
    shapeIdCounter,
    relIdCounter,
    slideRelItems,
    ensureMediaPart,
    allocChartPart,
  });

  // ADR-080: Render native editable Chinese/English VI guidance captions on Image Guidance Cards (`isPlaceholder`)
  // while stripping any draft/leak prefixes (`待补`) so `PLACEHOLDER_LEAK_RE` is never tripped and 1-click picture swap stays intact.
  const guidanceCaptionEls = [];
  const bgCol = resolvedSlide.background?.kind === 'solid'
    ? resolvedSlide.background.color
    : resolvedSlide.background?.stops?.[0]?.color || resolvedSlide.background?.fallbackColor || { r: 255, g: 255, b: 255 };
  const slideDark = ((0.2126 * (bgCol.r ?? 255) + 0.7152 * (bgCol.g ?? 255) + 0.0722 * (bgCol.b ?? 255)) / 255) < 0.45;
  const captionHex = slideDark ? 'CBD5E1' : '475569';
  for (const n of resolvedSlide.nodes || []) {
    if (!n || n.kind !== 'image' || !n.isPlaceholder || n.isBackdrop) continue;
    const bx = Number(n.box?.xPx ?? 0);
    const by = Number(n.box?.yPx ?? 0);
    const bw = Number(n.box?.wPx ?? 0);
    const bh = Number(n.box?.hPx ?? 0);
    if (bw < 96 || bh < 64) continue;
    const capX = bx + 8;
    const capW = Math.max(64, bw - 16);
    const capH = Math.min(44, Math.max(24, Math.round(bh * 0.36)));
    const capY = by + bh - capH - Math.max(6, Math.round(bh * 0.08));
    const hasForegroundOverlap = (resolvedSlide.nodes || []).some((other) => {
      if (!other || other.id === n.id || (other.zIndex ?? 0) <= (n.zIndex ?? 0)) return false;
      if (!other.text?.lines?.length && other.kind !== 'table') return false;
      const ox = Number(other.box?.xPx ?? 0);
      const oy = Number(other.box?.yPx ?? 0);
      const ow = Number(other.box?.wPx ?? 0);
      const oh = Number(other.box?.hPx ?? 0);
      return Math.min(capX + capW, ox + ow) > Math.max(capX, ox) + 4
        && Math.min(capY + capH, oy + oh) > Math.max(capY, oy) + 4;
    });
    if (hasForegroundOverlap) continue;
    let cleanDesc = String(n.placeholderLabel || '')
      .replace(/^(?:slot:)/i, '')
      .replace(/^(?:\[?待补(?:充)?\]?|【?待补(?:充)?】?|实拍待补|待填入|待填|TBD|TODO)[:：\s·\-]*/gi, '')
      .replace(/\[(?:待补|待补充|待填|待填入|待确认|TBD|TODO)[^\]]*\]/gi, '')
      .replace(/【(?:待补|待补充|待填|待填入|待确认|TBD|TODO)[^】]*】/gi, '')
      .trim();
    if (!cleanDesc || /^(?:img|image|photo|pic|slot|media|asset|node)[_-]?\d*$/i.test(cleanDesc)) {
      cleanDesc = '品牌产品或场景画面';
    }
    const displayCaption = /^(?:配图建议|建议配图|画面建议)[:：]/.test(cleanDesc)
      ? cleanDesc.slice(0, 34)
      : `配图建议：${cleanDesc.slice(0, 28)}`;
    const szHundredths = bw >= 180 ? '950' : '850';
    guidanceCaptionEls.push(
      el('p:sp', {}, [
        el('p:nvSpPr', {}, [
          el('p:cNvPr', { id: String(shapeIdCounter.value++), name: `ImageGuidance_${n.id}` }),
          el('p:cNvSpPr', { txBox: '1' }),
          el('p:nvPr'),
        ]),
        el('p:spPr', {}, [
          el('a:xfrm', {}, [
            el('a:off', { x: pxToEmu(capX), y: pxToEmu(capY) }),
            el('a:ext', { cx: pxToEmu(capW), cy: pxToEmu(capH) }),
          ]),
          el('a:prstGeom', { prst: 'rect' }, [el('a:avLst')]),
          el('a:noFill'),
        ]),
        el('p:txBody', {}, [
          el('a:bodyPr', { wrap: 'square', lIns: '38100', tIns: '19050', rIns: '38100', bIns: '19050', anchor: 'ctr' }, [el('a:noAutofit')]),
          el('a:lstStyle'),
          el('a:p', {}, [
            el('a:pPr', { algn: 'ctr' }),
            el('a:r', {}, [
              el('a:rPr', { lang: 'zh-CN', sz: szHundredths, dirty: '0' }, [
                el('a:solidFill', {}, [el('a:srgbClr', { val: captionHex })]),
                el('a:latin', { typeface: slideLatinFont }),
                el('a:ea', { typeface: slideEaFont }),
              ]),
              el('a:t', {}, [displayCaption]),
            ]),
          ]),
        ]),
      ]),
    );
  }

  const spTreeChildren = [
    el('p:nvGrpSpPr', {}, [el('p:cNvPr', { id: '1', name: '' }), el('p:cNvGrpSpPr'), el('p:nvPr')]),
    el('p:grpSpPr', {}, [
      el('a:xfrm', {}, [
        el('a:off', { x: '0', y: '0' }),
        el('a:ext', { cx: '0', cy: '0' }),
        el('a:chOff', { x: '0', y: '0' }),
        el('a:chExt', { cx: '0', y: '0' }),
      ]),
    ]),
    ...compiledNodes,
    ...guidanceCaptionEls,
  ];

  let notesXml = null;
  if (resolvedSlide.speakerNotes && resolvedSlide.speakerNotes.trim()) {
    const rId = `rId${relIdCounter.value++}`;
    slideRelItems.push(
      el('Relationship', {
        Id: rId,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
        Target: '../notesSlides/notesSlide_local_1.xml',
      }),
    );
    notesXml = docXml(
      el('p:notes', { 'xmlns:a': NS.a, 'xmlns:r': NS.r, 'xmlns:p': NS.p }, [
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
                ...resolvedSlide.speakerNotes.split(/\r?\n/).map((line) =>
                  el('a:p', {}, [el('a:r', {}, [el('a:rPr', { lang: 'zh-CN' }), el('a:t', {}, [line])])]),
                ),
              ]),
            ]),
          ]),
        ]),
      ]),
    );
  }

  const cSldChildren = [
    ...(resolvedSlide.background?.kind === 'none' ? [] : [el('p:bg', {}, [el('p:bgPr', {}, [fillEl(resolvedSlide.background), el('a:effectLst')])])]),
    el('p:spTree', {}, spTreeChildren),
  ];
  const sldRoot = el('p:sld', { 'xmlns:a': NS.a, 'xmlns:r': NS.r, 'xmlns:p': NS.p }, [
    el('p:cSld', {}, cSldChildren),
    el('p:clrMapOvr', {}, [el('a:masterClrMapping')]),
  ]);
  enforceChildOrder(sldRoot);

  return {
    pageId: opts.pageId || resolvedSlide.pageId || resolvedSlide.id || 'slide',
    pageType: resolvedSlide.pageType || null,
    ...(Number.isInteger(resolvedSlide.sourceSlideLayoutIndex) ? { sourceSlideLayoutIndex: resolvedSlide.sourceSlideLayoutIndex } : {}),
    section: opts.section || resolvedSlide.section || null,
    layoutTarget,
    slideXml: docXml(sldRoot),
    relsXml: docXml(el('Relationships', { xmlns: NS.rel }, slideRelItems)),
    media: usedMedia,
    charts,
    notesXml,
  };
}

/**
 * O(N) Pure-Isomorphic Byte Linker: merges an ordered array of Slide Capsules into a
 * valid `.pptx` `Uint8Array` with hash-deduplicated media, sequential chart/notes IDs,
 * `slideLayout2.xml` shared chrome, and native `<p14:sectionLst>` collapsible sections.
 */
export async function linkCapsulesToPptx(capsules, deckMeta = {}) {
  const pkg = new Map();
  const overrides = [];
  const defaultExts = new Map([
    ['rels', 'application/vnd.openxmlformats-package.relationships+xml'],
    ['xml', 'application/xml'],
    ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ]);

  const mediaPartByHash = new Map();
  let mediaSeq = 1;
  let chartSeq = 1;
  let notesSeq = 1;

  const slideRelsEntries = [];
  const sldIdLstChildren = [];
  const assignedSlideIds = [];
  let hasContentLayoutSlide = false;
  let appendixSeq = 0;
  const widthEmu = deckMeta.widthEmu ?? 12192000;
  const heightEmu = deckMeta.heightEmu ?? 6858000;

  for (let sIdx = 0; sIdx < capsules.length; sIdx++) {
    const cap = capsules[sIdx];
    const slideNum = sIdx + 1;
    if (cap.layoutTarget && cap.layoutTarget.includes('slideLayout2.xml')) {
      hasContentLayoutSlide = true;
    }

    // Build local->global target remap for this capsule
    const targetRemap = new Map();

    for (const m of cap.media || []) {
      let globalPart = mediaPartByHash.get(m.hash);
      if (!globalPart) {
        const ext = (m.ext || 'png').replace(/^\./, '');
        defaultExts.set(ext, m.contentType || 'image/png');
        globalPart = `ppt/media/media${mediaSeq++}.${ext}`;
        pkg.set(globalPart, m.bytes);
        mediaPartByHash.set(m.hash, globalPart);
      }
      targetRemap.set(`../media/${m.localName}`, `../media/${globalPart.split('/').pop()}`);
    }

    for (const ch of cap.charts || []) {
      const cNum = chartSeq++;
      const chartPart = `ppt/charts/chart${cNum}.xml`;
      const xlsxPart = `ppt/embeddings/chart${cNum}.xlsx`;
      pkg.set(xlsxPart, ch.xlsxBytes);
      pkg.set(chartPart, ch.chartXml);
      pkg.set(
        `ppt/charts/_rels/chart${cNum}.xml.rels`,
        docXml(
          el('Relationships', { xmlns: NS.rel }, [
            el('Relationship', {
              Id: 'rId1',
              Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package',
              Target: `../embeddings/chart${cNum}.xlsx`,
            }),
          ]),
        ),
      );
      overrides.push({ PartName: `/${chartPart}`, ContentType: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml' });
      targetRemap.set(`../charts/${ch.localName}`, `../charts/chart${cNum}.xml`);
    }

    if (cap.notesXml) {
      const nNum = notesSeq++;
      const notesPart = `ppt/notesSlides/notesSlide${nNum}.xml`;
      pkg.set(notesPart, cap.notesXml);
      pkg.set(
        `ppt/notesSlides/_rels/notesSlide${nNum}.xml.rels`,
        docXml(
          el('Relationships', { xmlns: NS.rel }, [
            el('Relationship', {
              Id: 'rId1',
              Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
              Target: `../slides/slide${slideNum}.xml`,
            }),
          ]),
        ),
      );
      overrides.push({ PartName: `/${notesPart}`, ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml' });
      targetRemap.set('../notesSlides/notesSlide_local_1.xml', `../notesSlides/notesSlide${nNum}.xml`);
    }

    // Remap slide rels AST
    const relsDoc = parseXml(cap.relsXml);
    for (const rel of findAll(relsDoc, 'Relationship')) {
      const t = rel.attrs.Target;
      if (targetRemap.has(t)) rel.attrs.Target = targetRemap.get(t);
    }

    let slideXml = cap.slideXml;
    if (cap.isAppendix && deckMeta.appendixNumbering) {
      appendixSeq += 1;
      const badgeLabel = `A-${String(appendixSeq).padStart(2, '0')}`;
      slideXml = injectAppendixBadgeIntoSlideXml(slideXml, badgeLabel, widthEmu, heightEmu);
    }

    pkg.set(`ppt/slides/slide${slideNum}.xml`, slideXml);
    pkg.set(`ppt/slides/_rels/slide${slideNum}.xml.rels`, serializeXml(relsDoc, { includeDeclaration: true }));
    overrides.push({ PartName: `/ppt/slides/slide${slideNum}.xml`, ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml' });

    const presRelId = `rId${slideNum + 2}`;
    const sldId = 255 + slideNum;
    assignedSlideIds.push(sldId);
    slideRelsEntries.push(
      el('Relationship', {
        Id: presRelId,
        Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
        Target: `slides/slide${slideNum}.xml`,
      }),
    );
    sldIdLstChildren.push(el('p:sldId', { id: String(sldId), 'r:id': presRelId }));
  }

  // Derive sections from deckMeta.sections or capsule.section tags, with first-class Appendix section
  const appendixIndices = [];
  for (let i = 0; i < capsules.length; i++) {
    if (capsules[i].isAppendix) appendixIndices.push(i);
  }
  const appendixSet = new Set(appendixIndices);

  let sections = Array.isArray(deckMeta.sections) && deckMeta.sections.length > 0
    ? deckMeta.sections.map((s) => ({ ...s, slideIndices: (s.slideIndices || []).filter((idx) => !appendixSet.has(idx)) })).filter((s) => s.slideIndices.length > 0)
    : null;
  if (!sections && (capsules.some((c) => c.section) || appendixIndices.length > 0)) {
    const grouped = [];
    for (let i = 0; i < capsules.length; i++) {
      if (appendixSet.has(i)) continue;
      const name = capsules[i].section || (appendixIndices.length > 0 ? '主提案' : '默认章节');
      if (grouped.length === 0 || grouped[grouped.length - 1].name !== name) {
        grouped.push({ name, slideIndices: [i] });
      } else {
        grouped[grouped.length - 1].slideIndices.push(i);
      }
    }
    sections = grouped;
  }
  if (appendixIndices.length > 0) {
    sections = sections || [];
    sections.push({ name: 'Appendix / 附录', slideIndices: appendixIndices });
  }

  const theme = deckMeta.theme || {};
  const pal = deckMeta.palette || {};
  const pickThemeHex = (keys, fallback) => {
    for (const k of keys) {
      const tv = theme?.[k];
      if (typeof tv === 'string' && /^#?[0-9a-fA-F]{6}$/.test(tv.trim())) return tv.trim().replace(/^#/, '').toUpperCase();
      if (tv && typeof tv.hex6 === 'string') return tv.hex6.replace(/^#/, '').toUpperCase();
      const pv = pal?.[k];
      if (typeof pv === 'string' && /^#?[0-9a-fA-F]{6}$/.test(pv.trim())) return pv.trim().replace(/^#/, '').toUpperCase();
      if (pv && typeof pv.hex6 === 'string') return pv.hex6.replace(/^#/, '').toUpperCase();
    }
    return fallback;
  };
  const themeClr = (tag, keys, fallback) => el(`a:${tag}`, {}, [el('a:srgbClr', { val: pickThemeHex(keys, fallback) })]);
  pkg.set(
    'ppt/theme/theme1.xml',
    docXml(
      el('a:theme', { 'xmlns:a': NS.a, name: 'YuanmouV2Theme' }, [
        el('a:themeElements', {}, [
          el('a:clrScheme', { name: 'YuanmouV2' }, [
            themeClr('dk1', ['dk1', 'textPrimary', 'tx1'], '111827'),
            themeClr('lt1', ['lt1', 'bg', 'bg1'], 'FFFFFF'),
            themeClr('dk2', ['dk2', 'textMuted', 'textSecondary', 'tx2'], '1E293B'),
            themeClr('lt2', ['lt2', 'surface', 'surfaceAlt', 'bg2'], 'F8FAFC'),
            themeClr('accent1', ['accent1'], '2563EB'),
            themeClr('accent2', ['accent2'], '0EA5E9'),
            themeClr('accent3', ['accent3'], '10B981'),
            themeClr('accent4', ['accent4'], 'F59E0B'),
            themeClr('accent5', ['accent5'], 'EF4444'),
            themeClr('accent6', ['accent6'], '8B5CF6'),
            themeClr('hlink', ['hlink', 'accent2', 'accent1'], '2563EB'),
            themeClr('folHlink', ['folHlink', 'accent6', 'accent1'], '7C3AED'),
          ]),
          el('a:fontScheme', { name: 'YuanmouV2Fonts' }, [
            el('a:majorFont', {}, [
              el('a:latin', { typeface: deckMeta.fonts?.latin?.[0] || 'Inter' }),
              el('a:ea', { typeface: deckMeta.fonts?.ea?.[0] || 'PingFang SC' }),
              el('a:cs', { typeface: deckMeta.fonts?.latin?.[0] || 'Inter' }),
            ]),
            el('a:minorFont', {}, [
              el('a:latin', { typeface: deckMeta.fonts?.latin?.[0] || 'Inter' }),
              el('a:ea', { typeface: deckMeta.fonts?.ea?.[0] || 'PingFang SC' }),
              el('a:cs', { typeface: deckMeta.fonts?.latin?.[0] || 'Inter' }),
            ]),
          ]),
          el('a:fmtScheme', { name: 'YuanmouV2Fmt' }, [
            el('a:fillStyleLst', {}, [el('a:solidFill', {}, [el('a:schemeClr', { val: 'phClr' })])]),
            el('a:lnStyleLst', {}, [el('a:ln', { w: '9525' }, [el('a:solidFill', {}, [el('a:schemeClr', { val: 'phClr' })])])]),
            el('a:effectStyleLst', {}, [el('a:effectStyle', {}, [el('a:effectLst')])]),
            el('a:bgFillStyleLst', {}, [el('a:solidFill', {}, [el('a:schemeClr', { val: 'phClr' })])]),
          ]),
        ]),
      ]),
    ),
  );

  const emptySpTree = () => el('p:spTree', {}, [
    el('p:nvGrpSpPr', {}, [el('p:cNvPr', { id: '1', name: '' }), el('p:cNvGrpSpPr'), el('p:nvPr')]),
    el('p:grpSpPr'),
  ]);

  pkg.set(
    'ppt/slideLayouts/slideLayout1.xml',
    docXml(
      el('p:sldLayout', { 'xmlns:a': NS.a, 'xmlns:r': NS.r, 'xmlns:p': NS.p, type: 'blank', preserve: '1' }, [
        el('p:cSld', { name: 'Blank' }, [emptySpTree()]),
        el('p:clrMapOvr', {}, [el('a:masterClrMapping')]),
      ]),
    ),
  );
  pkg.set(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    docXml(
      el('Relationships', { xmlns: NS.rel }, [
        el('Relationship', {
          Id: 'rId1',
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
          Target: '../slideMasters/slideMaster1.xml',
        }),
      ]),
    ),
  );

  // Always emit slideLayout2.xml (Content layout with shared chrome & dynamic slidenum)
  pkg.set('ppt/slideLayouts/slideLayout2.xml', buildContentSlideLayoutXml(deckMeta));
  pkg.set(
    'ppt/slideLayouts/_rels/slideLayout2.xml.rels',
    docXml(
      el('Relationships', { xmlns: NS.rel }, [
        el('Relationship', {
          Id: 'rId1',
          Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
          Target: '../slideMasters/slideMaster1.xml',
        }),
      ]),
    ),
  );

  pkg.set(
    'ppt/slideMasters/slideMaster1.xml',
    docXml(
      el('p:sldMaster', { 'xmlns:a': NS.a, 'xmlns:r': NS.r, 'xmlns:p': NS.p }, [
        el('p:cSld', {}, [emptySpTree()]),
        el('p:clrMap', { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2', accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4', accent5: 'accent5', accent6: 'accent6', hlink: 'hlink', folHlink: 'folHlink' }),
        el('p:sldLayoutIdLst', {}, [
          el('p:sldLayoutId', { id: '2147483649', 'r:id': 'rId1' }),
          el('p:sldLayoutId', { id: '2147483650', 'r:id': 'rId3' }),
        ]),
      ]),
    ),
  );
  pkg.set(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    docXml(
      el('Relationships', { xmlns: NS.rel }, [
        el('Relationship', { Id: 'rId1', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout', Target: '../slideLayouts/slideLayout1.xml' }),
        el('Relationship', { Id: 'rId2', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme', Target: '../theme/theme1.xml' }),
        el('Relationship', { Id: 'rId3', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout', Target: '../slideLayouts/slideLayout2.xml' }),
      ]),
    ),
  );

  const presChildren = [
    el('p:sldMasterIdLst', {}, [el('p:sldMasterId', { id: '2147483648', 'r:id': 'rId1' })]),
    el('p:sldIdLst', {}, sldIdLstChildren),
    el('p:sldSz', { cx: String(deckMeta.widthEmu ?? 12192000), cy: String(deckMeta.heightEmu ?? 6858000) }),
    el('p:notesSz', { cx: '6858000', cy: '9144000' }),
  ];
  const secExtLst = buildSectionExtLst(sections, assignedSlideIds);
  if (secExtLst) presChildren.push(secExtLst);

  const presAttrs = {
    'xmlns:a': NS.a,
    'xmlns:r': NS.r,
    'xmlns:p': NS.p,
    ...(Number(deckMeta.firstSlideNum) > 1 ? { firstSlideNum: String(Math.trunc(Number(deckMeta.firstSlideNum))) } : {}),
  };
  pkg.set(
    'ppt/presentation.xml',
    docXml(el('p:presentation', presAttrs, presChildren)),
  );
  pkg.set(
    'ppt/_rels/presentation.xml.rels',
    docXml(
      el('Relationships', { xmlns: NS.rel }, [
        el('Relationship', { Id: 'rId1', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster', Target: 'slideMasters/slideMaster1.xml' }),
        el('Relationship', { Id: 'rId2', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme', Target: 'theme/theme1.xml' }),
        ...slideRelsEntries,
      ]),
    ),
  );

  pkg.set('docProps/app.xml', buildAppPropsXml(capsules.length));
  const rootRelsChildren = [
    el('Relationship', { Id: 'rId1', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument', Target: 'ppt/presentation.xml' }),
    el('Relationship', { Id: 'rId2', Type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties', Target: 'docProps/app.xml' }),
  ];
  if (deckMeta.sanitize) {
    pkg.set('docProps/core.xml', buildCorePropsXml(deckMeta.brandLabel || 'Yuanmou PPT'));
    rootRelsChildren.push(
      el('Relationship', { Id: 'rId3', Type: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', Target: 'docProps/core.xml' }),
    );
  }
  pkg.set('_rels/.rels', docXml(el('Relationships', { xmlns: NS.rel }, rootRelsChildren)));

  const ctChildren = [
    ...Array.from(defaultExts.entries()).map(([Extension, ContentType]) => el('Default', { Extension, ContentType })),
    el('Override', { PartName: '/ppt/presentation.xml', ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml' }),
    el('Override', { PartName: '/ppt/slideMasters/slideMaster1.xml', ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml' }),
    el('Override', { PartName: '/ppt/slideLayouts/slideLayout1.xml', ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml' }),
    el('Override', { PartName: '/ppt/slideLayouts/slideLayout2.xml', ContentType: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml' }),
    el('Override', { PartName: '/ppt/theme/theme1.xml', ContentType: 'application/vnd.openxmlformats-officedocument.theme+xml' }),
    el('Override', { PartName: '/docProps/app.xml', ContentType: 'application/vnd.openxmlformats-officedocument.extended-properties+xml' }),
    ...(deckMeta.sanitize ? [el('Override', { PartName: '/docProps/core.xml', ContentType: 'application/vnd.openxmlformats-package.core-properties+xml' })] : []),
    ...overrides.map((o) => el('Override', o)),
  ];
  pkg.set('[Content_Types].xml', docXml(el('Types', { xmlns: NS.ct }, ctChildren)));

  void hasContentLayoutSlide;
  const entries = Array.from(pkg.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, data]) => ({
      name,
      data: typeof data === 'string' ? utf8Encode(data) : data,
    }));

  return writeZip(entries);
}

/**
 * Compile a `ResolvedDeck` SceneGraph into a complete valid `.pptx` `Uint8Array`.
 * Internally delegates to the v2.1.0 capsule compiler + O(N) byte linker so both
 * single-slide and full-deck paths share one single source of truth.
 *
 * @param {any} resolvedDeck
 * @param {{ mediaAssets?: Map<string, { width: number, height: number, contentType: string, ext: string, hash: string, bytes: Uint8Array }>, sections?: Array<{ name: string, slideIndices: number[] }>, brandLabel?: string }} [opts]
 * @returns {Promise<Uint8Array>}
 */
export async function compileSceneGraphToPptx(resolvedDeck, opts = {}) {
  const hasChromeFooter = Boolean(
    opts.suppressMasterFooter ||
    (opts.chrome?.footer && opts.chrome.footer.enabled !== false) ||
    (resolvedDeck.slides || []).some((s) => (s.nodes || []).some((n) => n.id === '__chrome_footer__' || n.id === '__chrome_page_num__')),
  );
  const capsules = [];
  for (let i = 0; i < (resolvedDeck.slides || []).length; i++) {
    const slide = resolvedDeck.slides[i];
    capsules.push(
      await compileSlideCapsule(slide, {
        mediaAssets: opts.mediaAssets,
        pageId: slide.id || `slide-${i + 1}`,
        section: slide.section || null,
        useContentLayout: hasChromeFooter ? false : Boolean(slide.useContentLayout ?? resolvedDeck.useContentLayout),
      }),
    );
  }
  return linkCapsulesToPptx(capsules, {
    theme: resolvedDeck.theme,
    fonts: opts.fonts || resolvedDeck.fonts || null,
    widthPx: resolvedDeck.widthPx,
    heightPx: resolvedDeck.heightPx,
    widthEmu: resolvedDeck.widthEmu,
    heightEmu: resolvedDeck.heightEmu,
    sections: opts.sections || resolvedDeck.sections || null,
    brandLabel: opts.brandLabel || resolvedDeck.brandLabel || '',
    suppressMasterFooter: hasChromeFooter,
  });
}
