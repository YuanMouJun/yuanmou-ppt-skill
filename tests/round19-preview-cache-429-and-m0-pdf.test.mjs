import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import {
  createPublicTrialProvider,
  getPublicTrialPreviewCacheDir,
} from '../packages/pptx-cli/src/shared/public-trial.mjs';
import {
  downloadPreviewsWithConcurrency,
} from '../packages/pptx-cli/src/m2-provider/sqlite-v2.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runCollectAssets } from '../packages/pptx-cli/src/m0-intake/index.mjs';
import { runCli } from '../packages/pptx-cli/src/cli/deck.mjs';
import { checkEnvironment } from '../packages/pptx-cli/src/render/pipeline.mjs';

const VALID_PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

/** Build a minimal valid 1-page PDF 1.4 containing a real 32x32 RGB Flate image XObject. */
function buildMinimalPdfWithEmbeddedImage(width = 32, height = 32) {
  const rawRgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    rawRgb[i * 3] = 200;
    rawRgb[i * 3 + 1] = 160;
    rawRgb[i * 3 + 2] = 60;
  }
  const flate = zlib.deflateSync(rawRgb);
  const content = Buffer.from(`q ${width} 0 0 ${height} 10 10 cm /Im0 Do Q\n`);
  const parts = [];
  const offsets = [0];
  let len = 0;
  const push = (buf) => {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'binary');
    parts.push(b);
    len += b.length;
  };
  push('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');
  const addObj = (id, bodyChunks) => {
    offsets[id] = len;
    push(`${id} 0 obj\n`);
    for (const c of bodyChunks) push(c);
    push('\nendobj\n');
  };
  addObj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  addObj(2, ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>']);
  addObj(3, ['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>']);
  addObj(4, [
    `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${flate.length} >>\nstream\n`,
    flate,
    '\nendstream',
  ]);
  addObj(5, [
    `<< /Length ${content.length} >>\nstream\n`,
    content,
    'endstream',
  ]);
  const xrefPos = len;
  push(`xref\n0 6\n0000000000 65535 f \n`);
  for (let i = 1; i <= 5; i++) {
    push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return Buffer.concat(parts);
}

test('ADR-054: public-trial provider caches downloaded previews for 24h and serves cache offline', async () => {
  assert.match(getPublicTrialPreviewCacheDir(), /\.cache[\\/]yuanmou-ppt[\\/]trial[\\/]previews$/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r19-cache-'));
  const prevOffline = process.env.YUANMOU_OFFLINE;
  try {
    let fetchCalls = 0;
    const provider = createPublicTrialProvider({
      trialBaseUrl: 'https://trial.example.test',
      previewCacheDir: tmp,
      previewCacheTtlMs: 24 * 60 * 60 * 1000,
      fetchImpl: async () => {
        fetchCalls++;
        return new Response(VALID_PNG_1X1, { status: 200, headers: { 'content-type': 'image/png' } });
      },
    });

    // 1st call fetches from network and populates disk cache
    const b1 = await provider.downloadPreview({ slideId: 'CP_cache_01', previewFile: 'CP_cache_01.png' });
    assert.equal(fetchCalls, 1);
    assert.equal(b1.byteLength, VALID_PNG_1X1.byteLength);
    assert.ok(fs.existsSync(path.join(tmp, 'CP_cache_01.png')));

    // 2nd call hits disk cache (0 network calls)
    const b2 = await provider.downloadPreview({ slideId: 'CP_cache_01', previewFile: 'CP_cache_01.png' });
    assert.equal(fetchCalls, 1);
    assert.equal(b2.byteLength, VALID_PNG_1X1.byteLength);

    // Offline mode still serves already-cached thumbnail cleanly
    process.env.YUANMOU_OFFLINE = '1';
    const b3 = await provider.downloadPreview({ slideId: 'CP_cache_01', previewFile: 'CP_cache_01.png' });
    assert.equal(fetchCalls, 1);
    assert.equal(b3.byteLength, VALID_PNG_1X1.byteLength);

    // Expired cache entry re-fetches once online
    delete process.env.YUANMOU_OFFLINE;
    const past = new Date(Date.now() - 48 * 60 * 60 * 1000);
    fs.utimesSync(path.join(tmp, 'CP_cache_01.png'), past, past);
    await provider.downloadPreview({ slideId: 'CP_cache_01', previewFile: 'CP_cache_01.png' });
    assert.equal(fetchCalls, 2);
  } finally {
    if (prevOffline === undefined) delete process.env.YUANMOU_OFFLINE;
    else process.env.YUANMOU_OFFLINE = prevOffline;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-054: downloadPreviewsWithConcurrency trips circuit breaker on HTTP 429 and search-shells surfaces rateLimited', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r19-429-'));
  const cacheDir = path.join(tmp, 'cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  // Pre-seed 1 cached slide so we verify cached items still succeed after circuit trips
  fs.writeFileSync(path.join(cacheDir, 'CP_cached.png'), VALID_PNG_1X1);

  let attempts = 0;
  const items = [
    { slideId: 'CP_1', previewFile: 'CP_1.png' },
    { slideId: 'CP_2', previewFile: 'CP_2.png' },
    { slideId: 'CP_cached', previewFile: 'CP_cached.png' },
    { slideId: 'CP_3', previewFile: 'CP_3.png' },
    { slideId: 'CP_4', previewFile: 'CP_4.png' },
  ];
  const dl = await downloadPreviewsWithConcurrency(items, cacheDir, {
    concurrency: 1,
    downloader: async () => {
      attempts++;
      const err = new Error('HTTP 429');
      err.code = 'RATE_LIMITED';
      err.noRetry = true;
      throw err;
    },
  });
  assert.equal(attempts, 1, 'circuit breaker must stop issuing network downloads after first RATE_LIMITED');
  assert.equal(dl.filter((r) => r.status === 'rate_limited').length, 4);
  assert.equal(dl.find((r) => r.slideId === 'CP_cached')?.status, 'cached');

  // End-to-end search-shells against a real local HTTP 429 mock server
  let serverHits = 0;
  const server = http.createServer((req, res) => {
    serverHits++;
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'daily_trial_quota_exceeded' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const prevTrialUrl = process.env.YUANMOU_TRIAL_URL;
  const prevLog = console.log;
  console.log = () => {};
  try {
    const dbPath = path.join(tmp, 'ppt-index-trial.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        deck_cluster_id TEXT,
        page_seq INTEGER,
        page_type TEXT,
        business_topic TEXT,
        archetype TEXT,
        aesthetic_tier INTEGER,
        transferability INTEGER,
        tone_chrome TEXT,
        background TEXT,
        visual_traits TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        preview_file TEXT,
        page_status TEXT
      );
    `);
    const ins = db.prepare(`INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('CP_s1_cov', 'dk_test429', 1, '封面', '达人种草', 'hero_statement', 4, 4, 'light:frameless', '米白', '极简', '封面布局', '简洁', 'CP_s1_cov_r19_test.png', 'ready');
    ins.run('CP_s1_sec', 'dk_test429', 2, '章节页', '达人种草', 'hero_statement', 4, 4, 'light:frameless', '米白', '极简', '章节布局', '简洁', 'CP_s1_sec_r19_test.png', 'ready');
    ins.run('CP_s1_c1', 'dk_test429', 3, '内容页', '达人种草', 'matrix_grid', 4, 4, 'light:frameless', '米白', '极简', '正文布局', '简洁', 'CP_s1_c1_r19_test.png', 'ready');
    ins.run('CP_s1_end', 'dk_test429', 4, '致谢', '达人种草', 'hero_statement', 4, 4, 'light:frameless', '米白', '极简', '封底布局', '简洁', 'CP_s1_end_r19_test.png', 'ready');
    db.close();

    process.env.YUANMOU_TRIAL_URL = `http://127.0.0.1:${port}`;
    const res = await runProviderCli([
      'search-shells',
      '--public-trial',
      '--db', dbPath,
      '--scenario', 'seeding',
      '--limit', '3',
      '--out', path.join(tmp, 'shells.json'),
      '--trio', path.join(tmp, 'trio.png'),
    ]);
    assert.equal(res.rateLimited, true);
    assert.ok(res.rateLimitedCount >= 1);
    assert.match(String(res.previewWarning || ''), /RATE_LIMITED \(HTTP 429\)/);
    assert.ok(serverHits <= 4, `Expected circuit breaker to stop hammering 429 server (hits=${serverHits})`);
  } finally {
    console.log = prevLog;
    if (prevTrialUrl === undefined) delete process.env.YUANMOU_TRIAL_URL;
    else process.env.YUANMOU_TRIAL_URL = prevTrialUrl;
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-054: M0 collect-assets natively extracts embedded PDF images with page numbers via --pdf', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r19-pdf-'));
  const prevLog = console.log;
  console.log = () => {};
  try {
    const pdfPath = path.join(tmp, 'sample_brief.pdf');
    fs.writeFileSync(pdfPath, buildMinimalPdfWithEmbeddedImage(40, 32));
    const manifestPath = path.join(tmp, 'asset_manifest.json');
    const summaryPath = path.join(tmp, '可用素材清单.md');

    const env = checkEnvironment();
    const res = await runCli([
      'collect-assets',
      '--pdf', pdfPath,
      '--out', manifestPath,
      '--summary-out', summaryPath,
    ]);
    assert.ok(fs.existsSync(manifestPath));
    assert.ok(fs.existsSync(summaryPath));

    if (env.tools.pdfimages) {
      assert.equal(res.extractedFromPdf, pdfPath);
      assert.equal(res.totalCount, 1);
      assert.equal(res.usableCount, 1);
      assert.equal(res.assets[0].sourceType, 'pdf');
      assert.equal(res.assets[0].sourceSlideIndex, 1);
      assert.equal(res.assets[0].width, 40);
      assert.equal(res.assets[0].height, 32);
    } else {
      assert.ok(Array.isArray(res.pdfExtractionWarnings) && res.pdfExtractionWarnings.length >= 1);
    }

    // Also verify runCollectAssets direct API handles .pdf passed via dirs
    const res2 = await runCollectAssets({
      dirs: [pdfPath],
      outPath: path.join(tmp, 'm2.json'),
    });
    if (env.tools.pdfimages) {
      assert.equal(res2.totalCount, 1);
      assert.equal(res2.assets[0].sourceType, 'pdf');
    }
  } finally {
    console.log = prevLog;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
