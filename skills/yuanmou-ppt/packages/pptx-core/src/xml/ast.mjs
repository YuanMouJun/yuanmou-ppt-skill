/**
 * Zero-dependency, 100% browser-isomorphic Real XML AST Parser, DOM Manipulator,
 * ECMA-376 Child-Order Enforcer, and C14N Canonicalizer.
 *
 * Eliminates all regex-based XML mutation across OOXML/PPTX files.
 */

export const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/**
 * @typedef {{ type: 'element', name: string, attrs: Record<string, string>, children: XmlNode[] }} XmlElement
 * @typedef {{ type: 'text', value: string }} XmlText
 * @typedef {{ type: 'cdata', value: string }} XmlCdata
 * @typedef {{ type: 'comment', value: string }} XmlComment
 * @typedef {{ type: 'pi', target: string, data: string }} XmlPI
 * @typedef {XmlElement | XmlText | XmlCdata | XmlComment | XmlPI} XmlNode
 * @typedef {{ type: 'document', declaration: string | null, children: XmlNode[], root: XmlElement | null }} XmlDocument
 */

const ENTITY_DECODE = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** @param {string} str @returns {string} */
export function escapeXmlText(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** @param {string} str @returns {string} */
export function escapeXmlAttr(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** @param {string} str @returns {string} */
export function unescapeXml(str) {
  if (!str.includes('&')) return str;
  return str.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, code) => {
    if (code[0] === '#') {
      const cp = code[1] === 'x' || code[1] === 'X'
        ? parseInt(code.slice(2), 16)
        : parseInt(code.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return Object.prototype.hasOwnProperty.call(ENTITY_DECODE, code) ? ENTITY_DECODE[code] : m;
  });
}

/**
 * Create an XML Element AST node.
 * @param {string} name
 * @param {Record<string, string | number | boolean | null | undefined>} [attrs]
 * @param {(XmlNode | string | null | undefined)[]} [children]
 * @returns {XmlElement}
 */
export function el(name, attrs = {}, children = []) {
  /** @type {Record<string, string>} */
  const cleanAttrs = {};
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) {
        cleanAttrs[k] = String(v);
      }
    }
  }
  /** @type {XmlNode[]} */
  const cleanChildren = [];
  for (const child of children) {
    if (child === null || child === undefined) continue;
    if (typeof child === 'string') {
      cleanChildren.push({ type: 'text', value: child });
    } else {
      cleanChildren.push(child);
    }
  }
  return { type: 'element', name, attrs: cleanAttrs, children: cleanChildren };
}

/** @param {string} value @returns {XmlText} */
export function textNode(value) {
  return { type: 'text', value: String(value) };
}

/**
 * Parse an XML string into a full-fidelity AST Document.
 * Preserves namespaces, attribute ordering, text whitespace, CDATA, comments, and PIs.
 * @param {string} xml
 * @returns {XmlDocument}
 */
export function parseXml(xml) {
  const src = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
  const len = src.length;
  let pos = 0;

  /** @type {XmlDocument} */
  const doc = { type: 'document', declaration: null, children: [], root: null };
  /** @type {XmlElement[]} */
  const stack = [];

  const append = (/** @type {XmlNode} */ node) => {
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    } else {
      doc.children.push(node);
      if (node.type === 'element' && !doc.root) {
        doc.root = node;
      }
    }
  };

  while (pos < len) {
    const lt = src.indexOf('<', pos);
    if (lt === -1) {
      if (pos < len) {
        const raw = src.slice(pos);
        if (stack.length > 0 || raw.trim().length > 0) {
          append({ type: 'text', value: unescapeXml(raw) });
        }
      }
      break;
    }

    if (lt > pos) {
      const raw = src.slice(pos, lt);
      if (stack.length > 0 || raw.trim().length > 0) {
        append({ type: 'text', value: unescapeXml(raw) });
      }
    }

    pos = lt;

    // Comment <!-- ... -->
    if (src.startsWith('<!--', pos)) {
      const end = src.indexOf('-->', pos + 4);
      if (end === -1) throw new SyntaxError(`Unclosed XML comment at offset ${pos}`);
      append({ type: 'comment', value: src.slice(pos + 4, end) });
      pos = end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (src.startsWith('<![CDATA[', pos)) {
      const end = src.indexOf(']]>', pos + 9);
      if (end === -1) throw new SyntaxError(`Unclosed CDATA section at offset ${pos}`);
      append({ type: 'cdata', value: src.slice(pos + 9, end) });
      pos = end + 3;
      continue;
    }

    // DOCTYPE <!DOCTYPE ...> (skip safely)
    if (src.startsWith('<!DOCTYPE', pos) || src.startsWith('<!doctype', pos)) {
      const end = src.indexOf('>', pos + 9);
      if (end === -1) throw new SyntaxError(`Unclosed DOCTYPE at offset ${pos}`);
      pos = end + 1;
      continue;
    }

    // Processing instruction <? ... ?>
    if (src.startsWith('<?', pos)) {
      const end = src.indexOf('?>', pos + 2);
      if (end === -1) throw new SyntaxError(`Unclosed processing instruction at offset ${pos}`);
      const inner = src.slice(pos + 2, end).trim();
      const spIdx = inner.search(/\s/);
      const target = spIdx === -1 ? inner : inner.slice(0, spIdx);
      const data = spIdx === -1 ? '' : inner.slice(spIdx + 1).trim();
      if (target === 'xml' && stack.length === 0 && !doc.declaration) {
        doc.declaration = src.slice(pos, end + 2);
      } else {
        append({ type: 'pi', target, data });
      }
      pos = end + 2;
      continue;
    }

    // Closing tag </name>
    if (src.startsWith('</', pos)) {
      const end = src.indexOf('>', pos + 2);
      if (end === -1) throw new SyntaxError(`Unclosed closing tag at offset ${pos}`);
      const closeName = src.slice(pos + 2, end).trim();
      const top = stack.pop();
      if (!top) {
        throw new SyntaxError(`Unexpected closing tag </${closeName}> at offset ${pos}`);
      }
      if (top.name !== closeName) {
        throw new SyntaxError(`Mismatched closing tag </${closeName}>, expected </${top.name}> at offset ${pos}`);
      }
      pos = end + 1;
      continue;
    }

    // Opening or self-closing tag <name attr="val" ...>
    pos += 1; // skip '<'
    const nameStart = pos;
    while (pos < len) {
      const ch = src.charCodeAt(pos);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 47 || ch === 62) break;
      pos++;
    }
    const name = src.slice(nameStart, pos);
    if (!name) throw new SyntaxError(`Empty tag name at offset ${lt}`);

    /** @type {Record<string, string>} */
    const attrs = {};
    let selfClosing = false;

    while (pos < len) {
      // skip whitespace
      while (pos < len) {
        const ch = src.charCodeAt(pos);
        if (ch === 32 || ch === 9 || ch === 10 || ch === 13) pos++;
        else break;
      }
      if (pos >= len) throw new SyntaxError(`Unexpected EOF inside tag <${name}>`);

      if (src.charCodeAt(pos) === 47 && src.charCodeAt(pos + 1) === 62) { // '/>'
        selfClosing = true;
        pos += 2;
        break;
      }
      if (src.charCodeAt(pos) === 62) { // '>'
        pos += 1;
        break;
      }

      // Attribute name
      const attrStart = pos;
      while (pos < len) {
        const ch = src.charCodeAt(pos);
        if (ch === 61 || ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 47 || ch === 62) break;
        pos++;
      }
      const attrName = src.slice(attrStart, pos);
      if (!attrName) throw new SyntaxError(`Invalid attribute inside <${name}> at offset ${pos}`);

      while (pos < len) {
        const ch = src.charCodeAt(pos);
        if (ch === 32 || ch === 9 || ch === 10 || ch === 13) pos++;
        else break;
      }

      if (src.charCodeAt(pos) !== 61) {
        // Boolean attribute fallback
        attrs[attrName] = '';
        continue;
      }
      pos += 1; // skip '='

      while (pos < len) {
        const ch = src.charCodeAt(pos);
        if (ch === 32 || ch === 9 || ch === 10 || ch === 13) pos++;
        else break;
      }

      const quote = src.charCodeAt(pos);
      if (quote !== 34 && quote !== 39) {
        throw new SyntaxError(`Unquoted attribute value for ${attrName} in <${name}> at offset ${pos}`);
      }
      pos += 1;
      const valStart = pos;
      const valEnd = src.indexOf(quote === 34 ? '"' : "'", pos);
      if (valEnd === -1) {
        throw new SyntaxError(`Unclosed attribute value for ${attrName} in <${name}>`);
      }
      attrs[attrName] = unescapeXml(src.slice(valStart, valEnd));
      pos = valEnd + 1;
    }

    /** @type {XmlElement} */
    const node = { type: 'element', name, attrs, children: [] };
    append(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (stack.length > 0) {
    throw new SyntaxError(`Unclosed XML element <${stack[stack.length - 1].name}>`);
  }

  return doc;
}

/**
 * Serialize an XmlDocument or XmlNode back to XML string.
 * @param {XmlDocument | XmlNode} node
 * @param {{ includeDeclaration?: boolean, sortAttrs?: boolean }} [opts]
 * @returns {string}
 */
export function serializeXml(node, opts = {}) {
  const sortAttrs = Boolean(opts.sortAttrs);

  const renderNode = (/** @type {XmlNode} */ n) => {
    switch (n.type) {
      case 'text':
        return escapeXmlText(n.value);
      case 'cdata':
        return `<![CDATA[${n.value}]]>`;
      case 'comment':
        return `<!--${n.value}-->`;
      case 'pi':
        return n.data ? `<?${n.target} ${n.data}?>` : `<?${n.target}?>`;
      case 'element': {
        let attrEntries = Object.entries(n.attrs);
        if (sortAttrs && attrEntries.length > 1) {
          attrEntries = attrEntries.slice().sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        }
        let attrStr = '';
        for (const [k, v] of attrEntries) {
          attrStr += ` ${k}="${escapeXmlAttr(v)}"`;
        }
        if (n.children.length === 0) {
          return `<${n.name}${attrStr}/>`;
        }
        let inner = '';
        for (const c of n.children) {
          inner += renderNode(c);
        }
        return `<${n.name}${attrStr}>${inner}</${n.name}>`;
      }
      default:
        return '';
    }
  };

  if (node.type === 'document') {
    const parts = [];
    if (opts.includeDeclaration !== false) {
      parts.push(node.declaration || XML_DECL);
    }
    for (const c of node.children) {
      parts.push(renderNode(c));
    }
    return parts.join('');
  }
  return renderNode(node);
}

/**
 * Deep clone an XML node or document.
 * @template {XmlDocument | XmlNode} T
 * @param {T} node
 * @returns {T}
 */
export function cloneXml(node) {
  if (node.type === 'document') {
    const children = node.children.map((c) => cloneXml(c));
    const root = /** @type {XmlElement | null} */ (children.find((c) => c.type === 'element') || null);
    return /** @type {T} */ ({ type: 'document', declaration: node.declaration, children, root });
  }
  if (node.type === 'element') {
    return /** @type {T} */ ({
      type: 'element',
      name: node.name,
      attrs: { ...node.attrs },
      children: node.children.map((c) => cloneXml(c)),
    });
  }
  return /** @type {T} */ ({ ...node });
}

// ---------------------------------------------------------------------------
// DOM Traversal & Query Helpers (Zero XPath bloat, exact AST operations)
// ---------------------------------------------------------------------------

/** @param {string} qname @returns {string} */
export function localName(qname) {
  const idx = qname.indexOf(':');
  return idx === -1 ? qname : qname.slice(idx + 1);
}

/** @param {XmlElement} parent @param {string} [name] @returns {XmlElement[]} */
export function childElements(parent, name) {
  /** @type {XmlElement[]} */
  const out = [];
  for (const c of parent.children) {
    if (c.type === 'element' && (!name || c.name === name)) {
      out.push(c);
    }
  }
  return out;
}

/** @param {XmlElement} parent @param {string} name @returns {XmlElement | null} */
export function findChild(parent, name) {
  for (const c of parent.children) {
    if (c.type === 'element' && c.name === name) return c;
  }
  return null;
}

/** @param {XmlElement} root @param {string} name @returns {XmlElement[]} */
export function findAll(root, name) {
  /** @type {XmlElement[]} */
  const out = [];
  const walk = (/** @type {XmlElement} */ elNode) => {
    for (const c of elNode.children) {
      if (c.type === 'element') {
        if (c.name === name) out.push(c);
        walk(c);
      }
    }
  };
  walk(root);
  return out;
}

/** @param {XmlElement} root @param {(el: XmlElement) => boolean} predicate @returns {XmlElement[]} */
export function queryElements(root, predicate) {
  /** @type {XmlElement[]} */
  const out = [];
  const walk = (/** @type {XmlElement} */ elNode) => {
    if (predicate(elNode)) out.push(elNode);
    for (const c of elNode.children) {
      if (c.type === 'element') walk(c);
    }
  };
  walk(root);
  return out;
}

/** @param {XmlElement} node @returns {string} */
export function getTextContent(node) {
  let out = '';
  const walk = (/** @type {XmlNode} */ n) => {
    if (n.type === 'text' || n.type === 'cdata') out += n.value;
    else if (n.type === 'element') {
      for (const c of n.children) walk(c);
    }
  };
  walk(node);
  return out;
}

/** @param {XmlElement} parent @param {string} name @returns {number} count removed */
export function removeChildrenByName(parent, name) {
  const before = parent.children.length;
  parent.children = parent.children.filter((c) => !(c.type === 'element' && c.name === name));
  return before - parent.children.length;
}

/**
 * Find or create a direct child element; if schema order is known, inserts in ECMA-376 position.
 * @param {XmlElement} parent
 * @param {string} name
 * @param {Record<string, string>} [defaultAttrs]
 * @returns {XmlElement}
 */
export function ensureChild(parent, name, defaultAttrs = {}) {
  const existing = findChild(parent, name);
  if (existing) return existing;
  const created = el(name, defaultAttrs, []);
  parent.children.push(created);
  enforceChildOrder(parent);
  return created;
}

// ---------------------------------------------------------------------------
// ECMA-376 Strict Child Element Ordering Rules
// ---------------------------------------------------------------------------

/**
 * Canonical ECMA-376 Part 1 child element sequences for OOXML PresentationML & DrawingML.
 * Elements not listed keep their relative order at the end.
 */
export const ECMA376_CHILD_ORDER = Object.freeze({
  'p:presentation': [
    'p:sldMasterIdLst', 'p:notesMasterIdLst', 'p:handoutMasterIdLst', 'p:sldIdLst',
    'p:sldSz', 'p:notesSz', 'p:smartTags', 'p:embeddedFontLst', 'p:custShowLst',
    'p:photoAlbum', 'p:custDataLst', 'p:kinsoku', 'p:defaultTextStyle',
    'p:modifyVerifier', 'p:extLst',
  ],
  'p:sld': ['p:cSld', 'p:clrMapOvr', 'p:transition', 'p:timing', 'p:extLst'],
  'p:cSld': ['p:bg', 'p:spTree', 'p:custDataLst', 'p:controls', 'p:extLst'],
  'p:sp': ['p:nvSpPr', 'p:spPr', 'p:style', 'p:txBody', 'p:extLst'],
  'p:pic': ['p:nvPicPr', 'p:blipFill', 'p:spPr', 'p:style', 'p:extLst'],
  'p:cxnSp': ['p:nvCxnSpPr', 'p:spPr', 'p:style', 'p:extLst'],
  'p:graphicFrame': ['p:nvGraphicFramePr', 'p:xfrm', 'a:graphic', 'p:extLst'],
  'p:grpSp': ['p:nvGrpSpPr', 'p:grpSpPr', 'p:sp', 'p:grpSp', 'p:graphicFrame', 'p:cxnSp', 'p:pic', 'p:contentPart', 'p:extLst'],
  'p:spPr': [
    'a:xfrm',
    'a:custGeom', 'a:prstGeom',
    'a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill',
    'a:ln',
    'a:effectLst', 'a:effectDag',
    'a:scene3d', 'a:sp3d',
    'a:extLst',
  ],
  'p:txBody': ['a:bodyPr', 'a:lstStyle', 'a:p'],
  'a:txBody': ['a:bodyPr', 'a:lstStyle', 'a:p'],
  'a:p': ['a:pPr', 'a:r', 'a:br', 'a:fld', 'a:endParaRPr'],
  'a:pPr': [
    'a:lnSpc', 'a:spcBef', 'a:spcAft',
    'a:buClrTx', 'a:buClr', 'a:buSzTx', 'a:buSzPct', 'a:buSzPts',
    'a:buFontTx', 'a:buFont', 'a:buNone', 'a:buAutoNum', 'a:buChar', 'a:buBlip',
    'a:tabLst', 'a:defRPr', 'a:extLst',
  ],
  'a:r': ['a:rPr', 'a:t'],
  'a:rPr': [
    'a:ln',
    'a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill',
    'a:effectLst', 'a:effectDag',
    'a:highlight',
    'a:uLnTx', 'a:uLn', 'a:uFillTx', 'a:uFill',
    'a:latin', 'a:ea', 'a:cs', 'a:sym',
    'a:hlinkClick', 'a:hlinkMouseOver', 'a:rtl', 'a:extLst',
  ],
  'a:defRPr': [
    'a:ln',
    'a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill',
    'a:effectLst', 'a:effectDag',
    'a:highlight',
    'a:uLnTx', 'a:uLn', 'a:uFillTx', 'a:uFill',
    'a:latin', 'a:ea', 'a:cs', 'a:sym',
    'a:hlinkClick', 'a:hlinkMouseOver', 'a:rtl', 'a:extLst',
  ],
  'a:tcPr': [
    'a:lnL', 'a:lnR', 'a:lnT', 'a:lnB', 'a:lnTlToBr', 'a:lnBlToTr',
    'a:cell3D',
    'a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill',
    'a:headers', 'a:extLst',
  ],
  'a:ln': [
    'a:noFill', 'a:solidFill', 'a:gradFill', 'a:pattFill',
    'a:prstDash', 'a:custDash',
    'a:round', 'a:bevel', 'a:miter',
    'a:headEnd', 'a:tailEnd', 'a:extLst',
  ],
  'a:blipFill': ['a:blip', 'a:srcRect', 'a:tile', 'a:stretch'],
  'p:blipFill': ['a:blip', 'a:srcRect', 'a:tile', 'a:stretch'],
  'a:xfrm': ['a:off', 'a:ext'],
  'a:grpSpPr': ['a:xfrm', 'a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill', 'a:effectLst', 'a:effectDag', 'a:scene3d', 'a:extLst'],
});

/**
 * Stable-sort direct element children of `parent` according to ECMA-376 sequence rules.
 * Non-element nodes (comments/whitespace) are preserved.
 * @param {XmlElement} parent
 * @returns {boolean} true if any reordering occurred
 */
export function enforceChildOrder(parent) {
  const order = ECMA376_CHILD_ORDER[parent.name];
  if (!order) return false;
  // For container nodes whose children have meaningful z-order (e.g. p:grpSp shapes),
  // only enforce header/footer ordering (nvGrpSpPr, grpSpPr before shapes, extLst after).
  const rank = (/** @type {XmlNode} */ n) => {
    if (n.type !== 'element') return -1;
    if (parent.name === 'p:grpSp') {
      if (n.name === 'p:nvGrpSpPr') return 0;
      if (n.name === 'p:grpSpPr') return 1;
      if (n.name === 'p:extLst') return 100;
      return 50; // keep z-order of shapes/pics/connectors intact
    }
    const idx = order.indexOf(n.name);
    return idx === -1 ? order.length : idx;
  };

  let changed = false;
  const indexed = parent.children.map((node, origIdx) => ({ node, origIdx, r: rank(node) }));
  // Only sort elements; if whitespace/comments exist, sort element slots in place
  const elemPositions = [];
  const elems = [];
  for (let i = 0; i < indexed.length; i++) {
    if (indexed[i].node.type === 'element') {
      elemPositions.push(i);
      elems.push(indexed[i]);
    }
  }
  elems.sort((a, b) => (a.r !== b.r ? a.r - b.r : a.origIdx - b.origIdx));
  for (let i = 0; i < elemPositions.length; i++) {
    const pos = elemPositions[i];
    if (parent.children[pos] !== elems[i].node) {
      parent.children[pos] = elems[i].node;
      changed = true;
    }
  }
  return changed;
}

/**
 * Validate ECMA-376 child element order recursively across a document or element.
 * @param {XmlDocument | XmlElement} target
 * @returns {{ path: string, parent: string, child: string, after: string }[]}
 */
export function validateChildOrder(target) {
  /** @type {{ path: string, parent: string, child: string, after: string }[]} */
  const violations = [];
  const root = target.type === 'document' ? target.root : target;
  if (!root) return violations;

  const walk = (/** @type {XmlElement} */ node, /** @type {string} */ path) => {
    const order = ECMA376_CHILD_ORDER[node.name];
    if (order) {
      let maxRank = -1;
      let maxName = '';
      for (const c of node.children) {
        if (c.type !== 'element') continue;
        let r;
        if (node.name === 'p:grpSp') {
          r = c.name === 'p:nvGrpSpPr' ? 0 : c.name === 'p:grpSpPr' ? 1 : c.name === 'p:extLst' ? 100 : 50;
        } else {
          r = order.indexOf(c.name);
        }
        if (r !== -1) {
          if (r < maxRank) {
            violations.push({ path, parent: node.name, child: c.name, after: maxName });
          } else {
            maxRank = r;
            maxName = c.name;
          }
        }
      }
    }
    let idx = 0;
    for (const c of node.children) {
      if (c.type === 'element') {
        walk(c, `${path}/${c.name}[${idx++}]`);
      }
    }
  };

  walk(root, `/${root.name}`);
  return violations;
}

// ---------------------------------------------------------------------------
// C14N Canonicalization (for Recolor-Only Lock & Structural Fingerprinting)
// ---------------------------------------------------------------------------

/**
 * Produce a deterministic canonical XML string (sorted attributes, stripped comments &
 * insignificant inter-element whitespace). Optionally strips color elements so that
 * C14N recolor-only locks can verify that geometry & text remained 100% untouched.
 *
 * @param {XmlDocument | XmlElement} target
 * @param {{ stripColors?: boolean }} [opts]
 * @returns {string}
 */
export function canonicalizeXml(target, opts = {}) {
  const root = target.type === 'document' ? target.root : target;
  if (!root) return '';
  const stripColors = Boolean(opts.stripColors);
  const COLOR_TAGS = new Set(['a:srgbClr', 'a:schemeClr', 'a:prstClr', 'a:hslClr', 'a:scrgbClr', 'a:sysClr']);

  const clean = (/** @type {XmlElement} */ node) => {
    /** @type {XmlElement} */
    const out = { type: 'element', name: node.name, attrs: { ...node.attrs }, children: [] };
    for (const c of node.children) {
      if (c.type === 'comment' || c.type === 'pi') continue;
      if (c.type === 'text') {
        // Preserve text inside <a:t> or other leaf text nodes; drop pure whitespace between elements
        const hasElementSiblings = node.children.some((s) => s.type === 'element');
        if (hasElementSiblings && c.value.trim() === '') continue;
        out.children.push({ type: 'text', value: c.value });
      } else if (c.type === 'cdata') {
        out.children.push({ type: 'text', value: c.value });
      } else if (c.type === 'element') {
        if (stripColors && COLOR_TAGS.has(c.name)) {
          out.children.push({ type: 'element', name: 'color:REDACTED', attrs: {}, children: [] });
        } else {
          out.children.push(clean(c));
        }
      }
    }
    return out;
  };

  return serializeXml(clean(root), { includeDeclaration: false, sortAttrs: true });
}
