import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { FontRegistry, layoutParagraphs, parseFontBytes } from '../packages/pptx-core/src/font/metrics.mjs';
import { resolveColorToRGBA } from '../packages/pptx-core/src/color/eval.mjs';

test('pure-JS font parser reads real system .ttc/.ttf font bytes and wraps accurately', () => {
  const candidates = [
    '/System/Library/Fonts/Helvetica.ttc',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  ];
  const fontPath = candidates.find((p) => existsSync(p));
  assert.ok(fontPath, 'Expected at least one system TTF/TTC font for verification');

  const raw = readFileSync(fontPath);
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  const faces = parseFontBytes(bytes);
  assert.ok(faces.length >= 1);
  assert.ok(faces[0].unitsPerEm >= 256);
  assert.ok(faces[0].glyphCount > 50);

  const reg = new FontRegistry();
  reg.registerFontBytes(bytes, ['TestSans']);

  const m = reg.measureRun('Hello World', { fontFamily: 'TestSans', fontSizePt: 18 });
  assert.equal(m.metricSource, 'ttf-exact');
  assert.ok(m.widthPx > 80 && m.widthPx < 200, `Unexpected widthPx=${m.widthPx}`);

  const color = resolveColorToRGBA('slate-900');
  const layout = layoutParagraphs(
    [
      {
        align: 'left',
        lineHeight: 1.3,
        runs: [
          {
            text: 'Agency-grade Editable PPTX Compiler Kernel for Modern Marketing Strategy',
            fontFamily: 'TestSans',
            fontFamilyEA: 'TestSans',
            fontSizePt: 18,
            bold: false,
            italic: false,
            underline: false,
            color,
          },
        ],
      },
    ],
    { x: 40, y: 40, w: 220, h: 160 },
    'top',
    reg,
  );

  assert.equal(layout.metricSource, 'ttf-exact');
  assert.ok(layout.lines.length >= 3, `Expected >= 3 wrapped lines, got ${layout.lines.length}`);
  for (const line of layout.lines) {
    assert.ok(line.widthPx <= 221, `Line width ${line.widthPx} exceeded box width 220`);
  }
});
