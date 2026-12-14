/**
 * Browser-Isomorphism Guard Test for `packages/pptx-core/`.
 *
 * Enforces the hard architectural boundary:
 *   1. ZERO `node:*` imports anywhere in `packages/pptx-core/`.
 *   2. ZERO `Buffer` global usage (must use `Uint8Array` + `DataView`).
 *   3. ZERO `process.` or CommonJS `require(` usage.
 *   4. All core modules import cleanly with `globalThis.Buffer` temporarily hidden.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE_DIR = path.resolve(__dirname, '../packages/pptx-core');

function collectMjsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...collectMjsFiles(full));
    else if (entry.endsWith('.mjs')) out.push(full);
  }
  return out;
}

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

test('pptx-core has zero node:* imports, zero Buffer, zero process, zero require', () => {
  const files = collectMjsFiles(CORE_DIR);
  assert.ok(files.length >= 6, `Expected >= 6 core .mjs files, found ${files.length}`);

  const violations = [];
  for (const file of files) {
    const rel = path.relative(CORE_DIR, file);
    const code = stripComments(readFileSync(file, 'utf8'));

    if (/from\s+['"]node:/.test(code) || /import\s*\(\s*['"]node:/.test(code)) {
      violations.push(`${rel}: forbidden node:* import`);
    }
    if (/\bBuffer\b/.test(code)) {
      violations.push(`${rel}: forbidden Buffer reference (use Uint8Array)`);
    }
    if (/\bprocess\s*\./.test(code)) {
      violations.push(`${rel}: forbidden process.* reference`);
    }
    if (/\brequire\s*\(/.test(code)) {
      violations.push(`${rel}: forbidden CommonJS require()`);
    }
  }

  assert.deepEqual(violations, [], `Isomorphism violations:\n${violations.join('\n')}`);
});

test('pptx-core imports and executes cleanly with globalThis.Buffer removed', async () => {
  const savedBuffer = globalThis.Buffer;
  try {
    // @ts-ignore
    delete globalThis.Buffer;
    const core = await import('../packages/pptx-core/index.mjs');
    assert.equal(typeof core.parseXml, 'function');
    assert.equal(typeof core.writeZip, 'function');
    assert.equal(typeof core.readZip, 'function');
    assert.equal(typeof core.parseFontBytes, 'function');
    assert.equal(typeof core.sha256Hex, 'function');

    const hex = core.sha256Hex('yuanmou-pptx-v2');
    assert.equal(hex.length, 64);

    const zipBytes = await core.writeZip([
      { name: 'hello.txt', data: '你好世界 PPTX v2.0' },
    ]);
    assert.ok(zipBytes instanceof Uint8Array);
    const extracted = await core.readZip(zipBytes);
    assert.equal(core.utf8Decode(extracted.get('hello.txt')), '你好世界 PPTX v2.0');
  } finally {
    globalThis.Buffer = savedBuffer;
  }
});
