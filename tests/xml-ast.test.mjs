import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseXml,
  serializeXml,
  el,
  enforceChildOrder,
  validateChildOrder,
  canonicalizeXml,
  findChild,
  getTextContent,
} from '../packages/pptx-core/src/xml/ast.mjs';

test('parseXml & serializeXml preserve namespaces, entities, and CDATA', () => {
  const src = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    '<p:cSld><p:spTree><p:sp><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>A &amp; B &lt; 100%</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>' +
    '</p:sld>';
  const doc = parseXml(src);
  assert.equal(doc.root.name, 'p:sld');
  const tNodes = getTextContent(doc.root);
  assert.equal(tNodes, 'A & B < 100%');
  assert.equal(serializeXml(doc), src);
});

test('ECMA-376 child order validation and automatic enforcement', () => {
  // Deliberately out of order: a:ln before a:solidFill before a:xfrm
  const badSpPr = el('p:spPr', {}, [
    el('a:ln', { w: '12700' }, [el('a:noFill')]),
    el('a:solidFill', {}, [el('a:srgbClr', { val: '2563EB' })]),
    el('a:prstGeom', { prst: 'rect' }, [el('a:avLst')]),
    el('a:xfrm', {}, [el('a:off', { x: '0', y: '0' }), el('a:ext', { cx: '1000', cy: '1000' })]),
  ]);

  const beforeViolations = validateChildOrder(badSpPr);
  assert.ok(beforeViolations.length >= 2, 'Expected schema order violations before fix');

  const changed = enforceChildOrder(badSpPr);
  assert.equal(changed, true);

  const afterViolations = validateChildOrder(badSpPr);
  assert.deepEqual(afterViolations, []);
  assert.deepEqual(
    badSpPr.children.map((c) => c.name),
    ['a:xfrm', 'a:prstGeom', 'a:solidFill', 'a:ln'],
  );
});

test('C14N stripColors canonicalization proves recolor-only lock', () => {
  const slideA = parseXml('<p:sp><p:spPr><a:solidFill><a:srgbClr val="112233"/></a:solidFill></p:spPr><p:txBody><a:p><a:r><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>');
  const slideB = parseXml('<p:sp><p:spPr><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr></a:solidFill></p:spPr><p:txBody><a:p><a:r><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>');
  const slideC = parseXml('<p:sp><p:spPr><a:solidFill><a:srgbClr val="112233"/></a:solidFill></p:spPr><p:txBody><a:p><a:r><a:t>Changed</a:t></a:r></a:p></p:txBody></p:sp>');

  assert.equal(
    canonicalizeXml(slideA, { stripColors: true }),
    canonicalizeXml(slideB, { stripColors: true }),
  );
  assert.notEqual(
    canonicalizeXml(slideA, { stripColors: true }),
    canonicalizeXml(slideC, { stripColors: true }),
  );
});
