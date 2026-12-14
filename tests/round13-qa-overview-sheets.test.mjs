import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

import { buildQaOverviewSheets } from '../packages/pptx-cli/src/vision/compare.mjs';
import { runBuildSlide, runLockLayout, runPackCapsules } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';

function makeSolidPng(w, h, r, g, b) {
  const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); return c >>> 0; });
  const crc32 = (buf) => { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    t.copy(out, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(Buffer.concat([t, data])), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 3);
    raw[row] = 0;
    for (let x = 0; x < w; x++) { raw[row + 1 + x * 3] = r; raw[row + 2 + x * 3] = g; raw[row + 3 + x * 3] = b; }
  }
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
}

test('Round 13 (ADR-047): buildQaOverviewSheets stitches 4 slides/sheet in both ref_vs_rendered and rendered_grid modes', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-r13-qa-'));
  const refPng = path.join(tmp, 'ref.png');
  const outPng = path.join(tmp, 'out.png');
  writeFileSync(refPng, makeSolidPng(32, 18, 220, 40, 40));
  writeFileSync(outPng, makeSolidPng(32, 18, 40, 90, 220));

  // 9 slides with refs -> ceil(9/4) = 3 sheets in ref_vs_rendered mode (2 cols x 4 rows)
  const withRefs = Array.from({ length: 9 }, (_, i) => ({
    pageId: `P${String(i + 1).padStart(2, '0')}`,
    slideIndex: i + 1,
    refPngPath: refPng,
    renderedPngPath: outPng,
  }));
  const sheetsA = buildQaOverviewSheets({ compareSheets: withRefs, outDir: path.join(tmp, 'qa_a'), cellW: 320, cellH: 180 });
  assert.equal(sheetsA.length, 3);
  assert.equal(sheetsA[0].mode, 'ref_vs_rendered');
  assert.deepEqual(sheetsA[0].pageIds, ['P01', 'P02', 'P03', 'P04']);
  assert.deepEqual(sheetsA[2].pageIds, ['P09']);
  assert.equal(existsSync(sheetsA[0].path), true);

  // 5 pure-compose slides without refs -> 2 sheets in rendered_grid mode (2x2)
  const noRefs = Array.from({ length: 5 }, (_, i) => ({
    pageId: `P${String(i + 1).padStart(2, '0')}`,
    slideIndex: i + 1,
    refPngPath: null,
    renderedPngPath: outPng,
  }));
  const sheetsB = buildQaOverviewSheets({ compareSheets: noRefs, outDir: path.join(tmp, 'qa_b'), cellW: 320, cellH: 180 });
  assert.equal(sheetsB.length, 2);
  assert.equal(sheetsB[0].mode, 'rendered_grid');
  assert.equal(existsSync(sheetsB[1].path), true);
});

test('Round 13 (ADR-047): pack --prepare-audit renders 4-way concurrently and emits qaOverviewSheets alongside intact renderSha256', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-r13-pack-'));
  const workDir = path.join(tmp, 'YuanMouPPT');
  const deckPath = path.join(workDir, 'deck.json');
  mkdirSync(workDir, { recursive: true });
  const slidesManifest = [];
  for (let idx = 1; idx <= 5; idx++) {
    const pid = `P${String(idx).padStart(2, '0')}`;
    const sDir = path.join(workDir, 'slides', pid);
    mkdirSync(sDir, { recursive: true });
    const lPath = path.join(sDir, 'layout.json');
    const dPath = path.join(sDir, 'data.json');
    const capPath = path.join(sDir, 'capsule.json');
    writeFileSync(lPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: pid,
      slideIndex: idx,
      nodes: [{ id: 't', type: 'textbox', slot: 'title', rect: { x: 48, y: 48, w: 600, h: 52 }, paragraphs: [{ runs: [{ text: '标题', fontSize: 28, bold: true }] }] }],
    }), 'utf8');
    writeFileSync(dPath, JSON.stringify({ schemaVersion: '2.3', pageId: pid, slots: { title: `测试页 ${pid}` } }), 'utf8');
    slidesManifest.push({ pageId: pid, slideIndex: idx, capsule: capPath });
  }
  writeFileSync(deckPath, JSON.stringify({
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#B91C1C' },
    pageOrder: slidesManifest.map((s) => s.pageId),
  }), 'utf8');

  for (let idx = 1; idx <= 5; idx++) {
    const pid = `P${String(idx).padStart(2, '0')}`;
    const sDir = path.join(workDir, 'slides', pid);
    await runLockLayout({ contractPath: deckPath, layoutPath: path.join(sDir, 'layout.json'), pageId: pid });
    await runBuildSlide({
      contractPath: deckPath,
      layoutPath: path.join(sDir, 'layout.json'),
      dataPath: path.join(sDir, 'data.json'),
      outPath: path.join(sDir, 'capsule.json'),
      pageId: pid,
      requireLock: true,
    });
  }

  const prep = await runPackCapsules({
    manifestPath: deckPath,
    outPptx: path.join(tmp, 'output', 'final.pptx'),
    prepareAudit: true,
  });
  assert.equal(prep.ok, true);
  assert.equal(prep.compareSheets.length, 5);
  assert.equal(prep.qaOverviewSheets.length, 2, '5 slides must stitch into 2 overview sheets (4+1)');
  assert.equal(existsSync(prep.qaOverviewSheets[0].path), true);
  assert.match(prep.renderSha256, /^[0-9a-f]{64}$/);
});
