import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeZip, readZip } from '../packages/pptx-core/src/zip/zip.mjs';
import { sha256Hex, utf8Decode, utf8Encode } from '../packages/pptx-core/src/util/bytes.mjs';

test('pure-JS sha256Hex matches node:crypto SHA-256 exactly', () => {
  const samples = ['', 'abc', 'yuanmou-ppt v2.0 渊眸策略', 'x'.repeat(4096)];
  for (const s of samples) {
    const expected = createHash('sha256').update(s, 'utf8').digest('hex');
    assert.equal(sha256Hex(s), expected);
  }
});

test('Web CompressionStream PKZIP round-trip with UTF-8 filenames, deflate, and store', async () => {
  const bigXml = '<p:sld>' + '<p:sp id="1">渊眸策略 OOXML 测试内容</p:sp>'.repeat(200) + '</p:sld>';
  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

  const zipBytes = await writeZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types/>' },
    { name: 'ppt/slides/slide1.xml', data: bigXml },
    { name: 'ppt/media/图片1.png', data: fakePng },
  ]);

  assert.ok(zipBytes.byteLength < utf8Encode(bigXml).byteLength, 'Expected deflate compression to shrink XML');

  const files = await readZip(zipBytes);
  assert.equal(files.size, 3);
  assert.equal(utf8Decode(files.get('[Content_Types].xml')), '<?xml version="1.0"?><Types/>');
  assert.equal(utf8Decode(files.get('ppt/slides/slide1.xml')), bigXml);
  assert.deepEqual(files.get('ppt/media/图片1.png'), fakePng);
});
