import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { runLockLayout, runBuildSlide, runPackCapsules } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { auditCookieCutterLayouts, auditPlannedImagesDropped, findRefPngSlideImageViolations } from '../packages/pptx-cli/src/m3-capsule/anti-cheat.mjs';
import { runMountPptx, runCheckoutPptx, runApplyMountedSlide, runPackMountedPptx } from '../packages/pptx-cli/src/m3-capsule/mounted.mjs';
import { runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import { parseFidelityReport, evaluateBlindEvalTrigger } from '../packages/pptx-cli/src/shared/fidelity-helpers.mjs';
import { isPublicTrialForced, resolveDefaultDbPath } from '../packages/pptx-cli/src/shared/public-trial.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { searchVisualShellsV2 } from '../packages/pptx-cli/src/m2-provider/sqlite-v2.mjs';
import { buildClean16x9Pdf, encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';
import { checkEnvironment, exportPptxToCleanPdf } from '../packages/pptx-cli/src/render/pipeline.mjs';
import { runCollectAssets } from '../packages/pptx-cli/src/m0-intake/index.mjs';

function makeSolidPng(w = 64, h = 64, r = 180, g = 90, b = 110) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return encodePng(w, h, rgba);
}

function makeDeckJson(pageOrder) {
  return {
    schemaVersion: '2.3',
    brandLabel: 'AuraBeauty',
    canvas: { widthPx: 1280, heightPx: 720 },
    safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
    palette: {
      bg: '#FFFFFF',
      surface: '#FFF7F5',
      textPrimary: '#1F1716',
      textMuted: '#64748B',
      accent1: '#D9777F',
      accent2: '#C59A5B',
      border: '#E5E7EB',
    },
    fonts: { latin: ['Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
    slidesDir: './slides',
    pageOrder,
  };
}

function makeCookieCutterLayout(pageId, cardCount = 4, { withTable = false, sharedLayoutGroup = null, selectedTemplateId = null } = {}) {
  const cards = [];
  const cols = cardCount === 3 ? 3 : 2;
  const rows = Math.ceil(cardCount / cols);
  const cw = Math.floor(1100 / cols) - 20;
  const ch = Math.floor(380 / rows) - 20;
  for (let i = 0; i < cardCount; i++) {
    const c = i % cols;
    const r = Math.floor(i / cols);
    const x = 64 + c * (cw + 20);
    const y = 140 + r * (ch + 20);
    cards.push({
      id: `card_${i + 1}`,
      type: 'shape',
      shape: 'roundRect',
      radius: 12,
      rect: { x, y, w: cw, h: ch },
      fill: '#FFFFFF',
      stroke: '#E5E7EB',
    });
    cards.push({
      id: `txt_${i + 1}`,
      type: 'textbox',
      slot: `slot:body_${i + 1}`,
      rect: { x: x + 16, y: y + 16, w: cw - 32, h: ch - 32 },
      fontSize: 13,
      color: '#1F1716',
    });
  }
  const nodes = [
    { id: 'bar', type: 'shape', shape: 'rect', decor: true, rect: { x: 64, y: 52, w: 80, h: 6 }, fill: '#D9777F' },
    { id: 'title', type: 'textbox', slot: 'slot:title', rect: { x: 64, y: 66, w: 1000, h: 48 }, fontSize: 26, bold: true, color: '#1F1716' },
    ...cards,
  ];
  if (withTable) {
    nodes.push({
      id: 'tbl_1',
      type: 'table',
      slot: 'slot:tbl',
      rect: { x: 64, y: 540, w: 1120, h: 120 },
      columns: [{ width: 280 }, { width: 280 }, { width: 280 }, { width: 280 }],
    });
  }
  return {
    schemaVersion: '2.3',
    pageId,
    pageType: 'content',
    ...(sharedLayoutGroup ? { sharedLayoutGroup } : {}),
    ...(selectedTemplateId ? { selectedTemplateId } : {}),
    nodes,
  };
}

function makeSimpleTextLayout(pageId, pageType = 'content', { selectedTemplateId = null, withTable = false } = {}) {
  const nodes = [
    { id: 'title', type: 'textbox', slot: 'slot:title', rect: { x: 64, y: 64, w: 1120, h: 60 }, fontSize: 26, bold: true, color: '#1F1716' },
    { id: 'body', type: 'textbox', slot: 'slot:body', rect: { x: 64, y: 150, w: 1120, h: 260 }, fontSize: 16, color: '#334155' },
  ];
  if (withTable) {
    nodes.push({
      id: 'tbl_main',
      type: 'table',
      slot: 'slot:tbl',
      rect: { x: 64, y: 440, w: 1120, h: 160 },
      columns: [{ width: 280 }, { width: 280 }, { width: 280 }, { width: 280 }],
    });
  }
  return {
    schemaVersion: '2.3',
    pageId,
    pageType,
    ...(selectedTemplateId ? { selectedTemplateId } : {}),
    nodes,
  };
}

async function buildSixSlideWorkspace(tmp, { cookieCutter = false, withTableOnLast = false, imageSlotsNeeded = 0, usableAssets = 0 } = {}) {
  const ymDir = path.join(tmp, 'YuanMouPPT');
  const slidesDir = path.join(ymDir, 'slides');
  fs.mkdirSync(slidesDir, { recursive: true });
  const pageIds = ['p01', 'p02', 'p03', 'p04', 'p05', 'p06'];
  const deckPath = path.join(ymDir, 'deck.json');
  fs.writeFileSync(deckPath, JSON.stringify(makeDeckJson(pageIds), null, 2));

  const pages = pageIds.map((pid, idx) => ({
    pageId: pid,
    slideIndex: idx + 1,
    pageType: 'content',
    title: `核心增长策略模块 ${idx + 1}`,
    ...(imageSlotsNeeded > 0 && idx < 2 ? { imageSlotsNeeded } : {}),
  }));
  const pagesPath = path.join(ymDir, 'pages.json');
  fs.writeFileSync(pagesPath, JSON.stringify({ schemaVersion: '2.3', deckScenario: 'seeding', pages }, null, 2));

  if (usableAssets > 0) {
    const imgPath = path.join(ymDir, 'client_photo.png');
    fs.writeFileSync(imgPath, makeSolidPng(240, 180));
    const assets = Array.from({ length: usableAssets }, (_, i) => ({
      id: `asset_0${i + 1}`,
      filename: `photo_${i + 1}.png`,
      path: imgPath,
      usable: true,
      width: 240,
      height: 180,
    }));
    fs.writeFileSync(path.join(ymDir, 'asset_manifest.json'), JSON.stringify({ schemaVersion: '2.3', assets }, null, 2));
  }

  const cardCounts = [4, 4, 4, 3, 6, 4];
  for (let i = 0; i < pageIds.length; i++) {
    const pid = pageIds[i];
    const sDir = path.join(slidesDir, pid);
    fs.mkdirSync(sDir, { recursive: true });
    const layoutPath = path.join(sDir, 'layout.json');
    const dataPath = path.join(sDir, 'data.json');
    const capsulePath = path.join(sDir, 'capsule.json');

    const layoutObj = cookieCutter
      ? makeCookieCutterLayout(pid, cardCounts[i], { withTable: withTableOnLast && i === pageIds.length - 1, selectedTemplateId: `CP_TPL_${i + 1}` })
      : makeSimpleTextLayout(pid, 'content', { selectedTemplateId: `CP_TPL_${i + 1}`, withTable: i === pageIds.length - 1 });
    fs.writeFileSync(layoutPath, JSON.stringify(layoutObj, null, 2));

    const lockRes = await runLockLayout({ contractPath: deckPath, layoutPath, pageId: pid });
    assert.equal(lockRes.ok, true, JSON.stringify(lockRes));

    const slotBindings = cookieCutter
      ? {
          title: `核心增长策略模块 ${i + 1}`,
          ...Object.fromEntries(Array.from({ length: cardCounts[i] }, (_, c) => [`body_${c + 1}`, `第 ${i + 1} 页要点 ${c + 1}：聚焦小红书高转化内容。`])),
          ...(withTableOnLast && i === pageIds.length - 1 ? { tbl: { headers: ['维度', '指标', '目标', '责任人'], rows: [['种草', 'CTR', '5.2%', '内容组']] } } : {}),
        }
      : {
          title: `核心增长策略模块 ${i + 1}`,
          body: `第 ${i + 1} 页聚焦核心人群种草路径与投放节奏。`,
          ...(i === pageIds.length - 1 ? { tbl: { headers: ['阶段', '指标', '目标', '负责人'], rows: [['蓄水', '曝光', '500万', '媒介组']] } } : {}),
        };
    fs.writeFileSync(dataPath, JSON.stringify({ schemaVersion: '2.3', pageId: pid, slots: slotBindings }, null, 2));

    const buildRes = await runBuildSlide({
      contractPath: deckPath,
      layoutPath,
      dataPath,
      outPath: capsulePath,
      pageId: pid,
      requireLock: true,
    });
    assert.equal(buildRes.ok, true, JSON.stringify(buildRes));
  }
  return { ymDir, deckPath, pagesPath, slidesDir };
}

/** Build a synthetic multi-image PDF 1.4 with RGB images, an explicit /SMask alpha mask, a tiny fragment, and a thin decorative bar. */
function buildSyntheticPdfWithSmaskAndNoise() {
  const objects = [];
  const addObj = (bodyChunks) => {
    objects.push(bodyChunks);
    return objects.length;
  };
  const catalogNum = addObj(['']); // 1
  const pagesNum = addObj(['']);   // 2
  const pageNum = addObj(['']);    // 3

  const xObjRefs = [];
  const drawOps = [];
  let imIdx = 0;

  const addRgbImage = (w, h, r, g, b, withSmask = false) => {
    let smaskObjNum = null;
    if (withSmask) {
      const alpha = Buffer.alloc(w * h, 200);
      const alphaFlate = zlib.deflateSync(alpha);
      smaskObjNum = addObj([
        `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${alphaFlate.length} >>\nstream\n`,
        alphaFlate,
        '\nendstream',
      ]);
    }
    const rgb = Buffer.alloc(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      // slight pixel variation so every image has a distinct SHA-256 and >2KB compressed payload for real photos
      rgb[i * 3] = (r + (i % 97)) & 255;
      rgb[i * 3 + 1] = (g + ((i * 3) % 89)) & 255;
      rgb[i * 3 + 2] = (b + ((i * 7) % 83)) & 255;
    }
    const flate = zlib.deflateSync(rgb);
    const smaskPart = smaskObjNum ? ` /SMask ${smaskObjNum} 0 R` : '';
    const imgObj = addObj([
      `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8${smaskPart} /Filter /FlateDecode /Length ${flate.length} >>\nstream\n`,
      flate,
      '\nendstream',
    ]);
    const name = `/Im${imIdx++}`;
    xObjRefs.push(`${name} ${imgObj} 0 R`);
    drawOps.push(`q 50 0 0 50 ${imIdx * 10} 10 cm ${name} Do Q`);
  };

  // 7 clean real photos (240x180), first 2 carrying /SMask alpha masks -> 2 smasks
  for (let i = 0; i < 7; i++) {
    addRgbImage(240, 180, 30 + i * 25, 60 + i * 17, 90 + i * 13, i < 2);
  }
  // 1 tiny icon fragment (36x36 -> maxDim < 120, filtered as pdf_auto_noise)
  addRgbImage(36, 36, 120, 40, 80, false);
  // 1 thin decorative bar (600x20 -> aspect 30 >= 6 && minDim 20 < 100, filtered as pdf_auto_noise)
  addRgbImage(600, 20, 210, 180, 140, false);

  const content = Buffer.from(`${drawOps.join('\n')}\n`, 'ascii');
  const contentNum = addObj([`<< /Length ${content.length} >>\nstream\n`, content, 'endstream']);

  objects[catalogNum - 1] = [`<< /Type /Catalog /Pages ${pagesNum} 0 R >>`];
  objects[pagesNum - 1] = [`<< /Type /Pages /Kids [${pageNum} 0 R] /Count 1 >>`];
  objects[pageNum - 1] = [
    `<< /Type /Page /Parent ${pagesNum} 0 R /MediaBox [0 0 960 540] /Resources << /XObject << ${xObjRefs.join(' ')} >> >> /Contents ${contentNum} 0 R >>`,
  ];

  const parts = [];
  const offsets = [0];
  let len = 0;
  const push = (buf) => {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'binary');
    parts.push(b);
    len += b.length;
  };
  push('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');
  for (let i = 0; i < objects.length; i++) {
    offsets[i + 1] = len;
    push(`${i + 1} 0 obj\n`);
    for (const c of objects[i]) push(c);
    push('\nendobj\n');
  }
  const xrefPos = len;
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= objects.length; i++) {
    push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogNum} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return Buffer.concat(parts);
}

test('ADR-058 P0-1: pack defaults Fail-Closed (>=6 slides), enforces fresh copy_validation.json & --draft output whitelist', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r22-p01-'));
  try {
    const { ymDir, deckPath, pagesPath, slidesDir } = await buildSixSlideWorkspace(tmp);

    // 1. Bare pack (strictFinal=false, allowDraft=false) on >=6 slides defaults Fail-Closed -> blocks on missing copy_validation.json
    const blockedNoCopyVal = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: path.join(tmp, 'output', 'final.pptx'),
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(blockedNoCopyVal.ok, false);
    assert.equal(blockedNoCopyVal.errorCode, 'MISSING_OR_STALE_COPY_VALIDATION');

    // 2. Run M4 validate-copy -> emits copy_validation.json with dataSha256
    const valRes = runValidateCopy({ planPath: pagesPath, slidesDir });
    assert.equal(valRes.ok, true, JSON.stringify(valRes));
    assert.ok(fs.existsSync(path.join(ymDir, 'copy_validation.json')));

    // 3. Mutate p03/data.json -> copy_validation.json becomes stale -> pack blocks with stale error
    const p03DataPath = path.join(slidesDir, 'p03', 'data.json');
    const p03Data = JSON.parse(fs.readFileSync(p03DataPath, 'utf8'));
    p03Data.slots.body = '修改后的全新文案内容，未重新跑 validate-copy。';
    fs.writeFileSync(p03DataPath, JSON.stringify(p03Data, null, 2));

    const blockedStale = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: path.join(tmp, 'output', 'final.pptx'),
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(blockedStale.ok, false);
    assert.equal(blockedStale.errorCode, 'MISSING_OR_STALE_COPY_VALIDATION');
    assert.equal(blockedStale.copyValidation?.reason, 'stale');

    // 4. Re-validate copy -> bare pack now blocks at fidelity-gate (default Fail-Closed without needing --strict-final!)
    const valRes2 = runValidateCopy({ planPath: pagesPath, slidesDir });
    assert.equal(valRes2.ok, true);

    const blockedNoFidelity = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: path.join(tmp, 'output', 'final.pptx'),
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(blockedNoFidelity.ok, false);
    assert.equal(blockedNoFidelity.stage, 'fidelity-gate');
    assert.equal(fs.existsSync(path.join(tmp, 'output', 'final.pptx')), false);

    // 5. --draft rejects final-looking output paths (output/final.pptx and repo root final.pptx) without silently rewriting
    const forbiddenDraft1 = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: path.join(tmp, 'output', 'final.pptx'),
      allowDraft: true,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(forbiddenDraft1.ok, false);
    assert.equal(forbiddenDraft1.errorCode, 'DRAFT_OUT_PATH_FORBIDDEN');

    const forbiddenDraft2 = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: path.join(tmp, 'final.pptx'),
      allowDraft: true,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(forbiddenDraft2.ok, false);
    assert.equal(forbiddenDraft2.errorCode, 'DRAFT_OUT_PATH_FORBIDDEN');

    // 6. --draft allows *_draft.pptx and YuanMouPPT/*.pptx
    const allowedDraft1 = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: path.join(tmp, 'output', 'pitch_draft.pptx'),
      allowDraft: true,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(allowedDraft1.ok, true, JSON.stringify(allowedDraft1));
    assert.equal(allowedDraft1.allowDraft, true);
    assert.equal(allowedDraft1.strictFinal, false);
    assert.ok(fs.existsSync(path.join(tmp, 'output', 'pitch_draft.pptx')));

    const allowedDraft2 = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: path.join(ymDir, 'preview.pptx'),
      allowDraft: true,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(allowedDraft2.ok, true, JSON.stringify(allowedDraft2));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-058 P0-1: mounted pack defaults Fail-Closed (>=3 dirty) and catches forged Render-SHA256 in FIDELITY.md (mounted.mjs:734 fix)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r22-mounted-'));
  try {
    const { deckPath, pagesPath, slidesDir } = await buildSixSlideWorkspace(tmp);
    runValidateCopy({ planPath: pagesPath, slidesDir });
    const seedPptx = path.join(tmp, 'YuanMouPPT', 'seed.pptx');
    const seedPack = await runPackCapsules({ manifestPath: deckPath, outPptx: seedPptx, allowDraft: true });
    assert.equal(seedPack.ok, true);

    const workDir = path.join(tmp, 'YuanMouPPT', 'mounted');
    const mountRes = await runMountPptx({ inPptx: seedPptx, workDir, renderOverview: false });
    assert.equal(mountRes.ok, true);

    // Dirty 3 slides via real in-place checkout + textPatches
    for (const pid of ['p01', 'p02', 'p03']) {
      const checked = await runCheckoutPptx({ workDir, page: pid, noRender: true });
      const targetId = checked.textAnchors?.[0]?.id;
      assert.ok(targetId, `Missing textAnchor on ${pid}`);
      const pJson = path.join(tmp, `patch_${pid}.json`);
      fs.writeFileSync(pJson, JSON.stringify({
        textPatches: [{ targetId, paragraphs: [{ runs: [{ text: `升级版增长策略 ${pid}` }] }] }],
      }));
      const aRes = await runApplyMountedSlide({ workDir, page: pid, patchPath: pJson });
      assert.equal(aRes.ok, true, JSON.stringify(aRes));
    }

    // Prepare audit to get real renderSha256
    const outFinal = path.join(tmp, 'output', 'mounted_final.pptx');
    const prep = await runPackMountedPptx({
      workDir,
      outPptx: outFinal,
      prepareAudit: true,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(prep.ok, true);
    assert.ok(/^[0-9a-f]{64}$/.test(prep.renderSha256));

    // Bare mounted pack (>=3 dirty) without fidelity blocks at fidelity-gate
    const bareBlocked = await runPackMountedPptx({
      workDir,
      outPptx: outFinal,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(bareBlocked.ok, false);
    assert.equal(bareBlocked.stage, 'fidelity-gate');

    // Forged Render-SHA256 MUST be caught by parseFidelityReportFn(md, { expectedRenderSha256 })!
    const forgedFid = path.join(tmp, 'YuanMouPPT', 'FIDELITY_forged.md');
    fs.writeFileSync(forgedFid, [
      'Score: 96/100',
      'P0: 0',
      'Round: 1',
      `Render-SHA256: ${'0'.repeat(64)}`,
    ].join('\n'));
    const forgedBlocked = await runPackMountedPptx({
      workDir,
      outPptx: outFinal,
      strictFinal: true,
      fidelityPath: forgedFid,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(forgedBlocked.ok, false);
    assert.equal(forgedBlocked.stage, 'fidelity-gate');
    assert.ok(forgedBlocked.errors.some((e) => /Render-SHA256 mismatch/i.test(e)), JSON.stringify(forgedBlocked));

    // --draft blocks output/final.pptx but permits output/v2_draft.pptx
    const badDraft = await runPackMountedPptx({
      workDir,
      outPptx: outFinal,
      allowDraft: true,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(badDraft.ok, false);
    assert.equal(badDraft.errorCode, 'DRAFT_OUT_PATH_FORBIDDEN');

    const okDraft = await runPackMountedPptx({
      workDir,
      outPptx: path.join(tmp, 'output', 'v2_draft.pptx'),
      allowDraft: true,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(okDraft.ok, true, JSON.stringify(okDraft));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-058 P0-2: Anti-cheat Gates A (COOKIE_CUTTER_LAYOUT_CLONE), B (ALL_PLANNED_IMAGES_DROPPED), C (REF_PNG_USED_AS_SLIDE_IMAGE) & lock selectedTemplateId inheritance', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r22-p02-'));
  try {
    // Gate A Positive: 6 content slides splitting 2x2 / 3x1 / 3x2 identical cards with 0 hetero elements -> BLOCKED
    const { ymDir, deckPath, pagesPath, slidesDir } = await buildSixSlideWorkspace(tmp, {
      cookieCutter: true,
      withTableOnLast: false,
      imageSlotsNeeded: 1,
      usableAssets: 2,
    });
    runValidateCopy({ planPath: pagesPath, slidesDir });

    const prepBlocked = await runPackCapsules({
      manifestPath: deckPath,
      outPptx: path.join(tmp, 'output', 'final.pptx'),
      prepareAudit: true,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(prepBlocked.ok, false);
    assert.equal(prepBlocked.stage, 'audit-prepare-blocked');
    assert.equal(prepBlocked.cookieCutterAudit?.errorCode, 'COOKIE_CUTTER_LAYOUT_CLONE');
    assert.equal(prepBlocked.plannedImagesAudit?.errorCode, 'ALL_PLANNED_IMAGES_DROPPED');
    assert.ok(prepBlocked.preAuditBlockers.some((b) => b.includes('COOKIE_CUTTER_LAYOUT_CLONE')));
    assert.ok(prepBlocked.preAuditBlockers.some((b) => b.includes('ALL_PLANNED_IMAGES_DROPPED')));

    // Gate A Negative 1: When even 1 slide includes a heterogeneous element (native table), Gate A passes (fast direct + pack verification)
    const tmpHetero = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r22-hetero-'));
    try {
      const w2 = await buildSixSlideWorkspace(tmpHetero, { cookieCutter: true, withTableOnLast: true });
      runValidateCopy({ planPath: w2.pagesPath, slidesDir: w2.slidesDir });
      // Bare strict pack passes anti-cheat gate and advances straight to fidelity-gate (proving Gate A did NOT fire)
      const strictNext = await runPackCapsules({
        manifestPath: w2.deckPath,
        outPptx: path.join(tmpHetero, 'output', 'final.pptx'),
        parseFidelityReportFn: parseFidelityReport,
        evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
      });
      assert.equal(strictNext.stage, 'fidelity-gate', JSON.stringify(strictNext));
    } finally {
      fs.rmSync(tmpHetero, { recursive: true, force: true });
    }

    // Gate A Negative 2: sharedLayoutGroup deduplication reduces 6 slides to <6 independent units -> passes
    const sharedMeta = ['p01', 'p02', 'p03', 'p04', 'p05', 'p06'].map((pid) => ({
      pageId: pid,
      pageType: 'content',
      layoutPath: path.join(slidesDir, pid, 'layout.json'),
    }));
    const pagesMetaMap = new Map([
      ['p01', { pageType: 'content', sharedLayoutGroup: 'grp_a' }],
      ['p02', { pageType: 'content', sharedLayoutGroup: 'grp_a' }],
      ['p03', { pageType: 'content', sharedLayoutGroup: 'grp_a' }],
      ['p04', { pageType: 'content', sharedLayoutGroup: 'grp_a' }],
      ['p05', { pageType: 'content' }],
      ['p06', { pageType: 'content' }],
    ]);
    const sharedCheck = auditCookieCutterLayouts({ rawCapsulesMeta: sharedMeta, pagesMetaById: pagesMetaMap, baseDir: ymDir });
    assert.equal(sharedCheck.ok, true);
    assert.equal(sharedCheck.checkedUnits, 3);

    // Gate B Negative: 1 placeholder image satisfies planned image check
    const bNeg = auditPlannedImagesDropped({
      baseDir: ymDir,
      pagesDoc: JSON.parse(fs.readFileSync(pagesPath, 'utf8')),
      resolvedPagesPath: pagesPath,
      capsules: [{ media: [] }],
      allPlaceholdersGuide: [{ pageId: 'p01', nodeId: 'img1' }],
    });
    assert.equal(bNeg.ok, true);

    // Gate C: REF_PNG_USED_AS_SLIDE_IMAGE blocked in both lock-layout and build-slide
    const refsDir = path.join(ymDir, 'refs');
    fs.mkdirSync(refsDir, { recursive: true });
    const fakeRef = path.join(refsDir, 'p01.png');
    fs.writeFileSync(fakeRef, makeSolidPng(32, 32));

    const badRefLayoutPath = path.join(ymDir, 'slides', 'p01', 'bad_ref_layout.json');
    fs.writeFileSync(badRefLayoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      nodes: [
        { id: 'bg_ref', type: 'image', src: 'YuanMouPPT/refs/p01.png', rect: { x: 0, y: 0, w: 1280, h: 720 } },
      ],
    }, null, 2));
    const lockBlocked = await runLockLayout({ contractPath: deckPath, layoutPath: badRefLayoutPath, pageId: 'p01' });
    assert.equal(lockBlocked.ok, false);
    assert.equal(lockBlocked.errorCode, 'REF_PNG_USED_AS_SLIDE_IMAGE');

    // Also caught when injected via data.json slots in build-slide
    const imgSlotLayoutPath = path.join(ymDir, 'slides', 'p01', 'img_slot_layout.json');
    fs.writeFileSync(imgSlotLayoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      nodes: [
        { id: 'hero_img', type: 'image', slot: 'slot:hero', rect: { x: 64, y: 120, w: 480, h: 320 } },
        { id: 't', type: 'textbox', slot: 'slot:title', rect: { x: 64, y: 52, w: 600, h: 48 }, fontSize: 24 },
      ],
    }, null, 2));
    const imgLock = await runLockLayout({ contractPath: deckPath, layoutPath: imgSlotLayoutPath, pageId: 'p01' });
    assert.equal(imgLock.ok, true);
    const badDataPath = path.join(ymDir, 'slides', 'p01', 'bad_ref_data.json');
    fs.writeFileSync(badDataPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      slots: { title: '测试页', hero: fakeRef },
    }, null, 2));
    const buildBlocked = await runBuildSlide({
      contractPath: deckPath,
      layoutPath: imgSlotLayoutPath,
      dataPath: badDataPath,
      pageId: 'p01',
      unlockLayout: true,
    });
    assert.equal(buildBlocked.ok, false);
    assert.equal(buildBlocked.errorCode, 'REF_PNG_USED_AS_SLIDE_IMAGE');
    assert.ok(findRefPngSlideImageViolations({ slotBindings: { hero: '../../refs/p01.png' } }, { baseDir: ymDir }).length === 1);

    // selectedTemplateId inheritance from layout.lock.json into capsule.json
    const inheritDir = path.join(ymDir, 'slides', 'p99');
    fs.mkdirSync(inheritDir, { recursive: true });
    const inLayout = path.join(inheritDir, 'layout.json');
    const inSkel = path.join(inheritDir, 'skeleton_brief.json');
    const inData = path.join(inheritDir, 'data.json');
    const inCap = path.join(inheritDir, 'capsule.json');
    fs.writeFileSync(inSkel, JSON.stringify({ selectedTemplateId: 'CP_INHERITED_999' }));
    fs.writeFileSync(inLayout, JSON.stringify(makeSimpleTextLayout('p99', 'content'), null, 2));
    const inLock = await runLockLayout({ contractPath: deckPath, layoutPath: inLayout, pageId: 'p99' });
    assert.equal(inLock.ok, true);
    assert.equal(inLock.selectedTemplateId, 'CP_INHERITED_999');
    fs.writeFileSync(inData, JSON.stringify({ schemaVersion: '2.3', pageId: 'p99', slots: { title: '继承校验', body: '正文内容' } }));
    const inBuild = await runBuildSlide({ contractPath: deckPath, layoutPath: inLayout, dataPath: inData, outPath: inCap, pageId: 'p99', requireLock: true });
    assert.equal(inBuild.ok, true);
    const savedCap = JSON.parse(fs.readFileSync(inCap, 'utf8'));
    assert.equal(savedCap.selectedTemplateId, 'CP_INHERITED_999');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-058 P0-3: YUANMOU_PUBLIC_TRIAL=1 forces public trial & provider status surfaces custom checkHealth() failure', async () => {
  const prevForce = process.env.YUANMOU_PUBLIC_TRIAL;
  const prevLog = console.log;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r22-p03-'));
  try {
    process.env.YUANMOU_PUBLIC_TRIAL = '1';
    assert.equal(isPublicTrialForced(false), true);
    const resolved = resolveDefaultDbPath({ hasCustomProvider: true, forcePublicTrial: false });
    assert.equal(resolved.source, 'public-trial');
    assert.equal(resolved.isPublicTrial, true);

    delete process.env.YUANMOU_PUBLIC_TRIAL;
    assert.equal(isPublicTrialForced(false), false);

    // Custom provider with failing checkHealth() surfaces non-destructive fallbackHint
    const fakeProviderPath = path.join(tmp, 'fake-provider.mjs');
    fs.writeFileSync(fakeProviderPath, `
      export default {
        name: 'sandbox-private-test',
        async checkHealth() { return { ok: false, reason: 'gdrive binary unavailable in sandbox' }; },
      };
    `);
    console.log = () => {};
    const statusRes = await runProviderCli(['status', '--custom-provider', fakeProviderPath, '--db', path.join(tmp, 'nonexistent.db')]);
    assert.equal(statusRes.ok, true);
    assert.equal(statusRes.providerMode, 'custom');
    assert.equal(statusRes.providerHealthy, false);
    assert.match(String(statusRes.healthReason || ''), /gdrive binary unavailable/i);
    assert.match(String(statusRes.fallbackHint || ''), /--public-trial.*YUANMOU_PUBLIC_TRIAL=1.*NEVER rename/i);
  } finally {
    console.log = prevLog;
    if (prevForce === undefined) delete process.env.YUANMOU_PUBLIC_TRIAL;
    else process.env.YUANMOU_PUBLIC_TRIAL = prevForce;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-058 P0-4: buildClean16x9Pdf & pack --clean-pdf export valid 16:9 deliverable PDF', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r22-p04-'));
  try {
    // Direct Tier-2 buildClean16x9Pdf produces exact 960x540 (16:9) PDF
    const p1 = path.join(tmp, 's1.png');
    const p2 = path.join(tmp, 's2.png');
    fs.writeFileSync(p1, makeSolidPng(320, 180, 220, 120, 130));
    fs.writeFileSync(p2, makeSolidPng(320, 180, 80, 140, 210));
    const tier2Pdf = path.join(tmp, 'tier2_clean.pdf');
    const built = buildClean16x9Pdf([p1, p2], tier2Pdf);
    assert.equal(built.pageCount, 2);
    const pdfRaw = fs.readFileSync(tier2Pdf, 'latin1');
    assert.ok(pdfRaw.startsWith('%PDF-1.4'));
    assert.ok(pdfRaw.includes('/MediaBox [0 0 960 540]'));

    // End-to-end runPackCapsules with cleanPdfOut (uses Tier-1 LibreOffice when available or Tier-2 fallback)
    const ymDir = path.join(tmp, 'YuanMouPPT');
    const sDir = path.join(ymDir, 'slides', 'p01');
    fs.mkdirSync(sDir, { recursive: true });
    const deckPath = path.join(ymDir, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify(makeDeckJson(['p01']), null, 2));
    const layoutPath = path.join(sDir, 'layout.json');
    const dataPath = path.join(sDir, 'data.json');
    const capsulePath = path.join(sDir, 'capsule.json');
    fs.writeFileSync(layoutPath, JSON.stringify(makeSimpleTextLayout('p01', 'content'), null, 2));
    await runLockLayout({ contractPath: deckPath, layoutPath, pageId: 'p01' });
    fs.writeFileSync(dataPath, JSON.stringify({ schemaVersion: '2.3', pageId: 'p01', slots: { title: '中文16比9纯净PDF导出测试', body: '验证字体注入与矢量PDF输出正常。' } }));
    await runBuildSlide({ contractPath: deckPath, layoutPath, dataPath, outPath: capsulePath, pageId: 'p01', requireLock: true });

    const outPptx = path.join(tmp, 'output', 'clean_test.pptx');
    const outCleanPdf = path.join(tmp, 'output', 'clean_test.pdf');
    const packed = await runPackCapsules({
      manifestPath: deckPath,
      outPptx,
      cleanPdfOut: outCleanPdf,
      pdfOut: path.join(tmp, 'output', 'compare.pdf'),
    });
    assert.equal(packed.ok, true, JSON.stringify(packed));
    assert.equal(packed.cleanPdfPath, path.resolve(outCleanPdf));
    assert.ok(fs.existsSync(outCleanPdf));
    assert.equal(fs.readFileSync(outCleanPdf).subarray(0, 5).toString('ascii'), '%PDF-');

    const env = checkEnvironment();
    if (env.tools.soffice) {
      assert.equal(packed.cleanPdfExport?.tier, 'tier1-libreoffice-vector');
    } else {
      assert.equal(packed.cleanPdfExport?.tier, 'tier2-png-16x9');
    }

    // Also direct exportPptxToCleanPdf API smoke test
    const directPdf = path.join(tmp, 'direct_clean.pdf');
    const exp = exportPptxToCleanPdf(outPptx, directPdf, { renderedPngs: [p1] });
    assert.equal(exp.ok, true);
    assert.ok(fs.existsSync(directPdf));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-058 P1-1: M0 collect-assets --pdf drops smask alpha channels & filters auto-noise on >=8 real PDF images', async () => {
  const env = checkEnvironment();
  if (!env.tools.pdfimages) return;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r22-p11-'));
  try {
    const pdfPath = path.join(tmp, 'multi_smask_brief.pdf');
    fs.writeFileSync(pdfPath, buildSyntheticPdfWithSmaskAndNoise());
    const manifestPath = path.join(tmp, 'YuanMouPPT', 'asset_manifest.json');
    const res = await runCollectAssets({
      pdfFiles: [pdfPath],
      outPath: manifestPath,
      contactSheet: true,
    });
    assert.equal(res.pdfSmasksSkipped, 2, `Expected 2 /SMask objects skipped, got ${res.pdfSmasksSkipped}`);
    assert.equal(res.pdfAutoNoiseFiltered, 2, `Expected 2 noise images (36x36 + 600x20) auto-filtered, got ${res.pdfAutoNoiseFiltered}`);
    assert.equal(res.totalCount, 9);
    assert.equal(res.usableCount, 7);
    const noiseAssets = res.assets.filter((a) => a.dropReason === 'pdf_auto_noise');
    assert.equal(noiseAssets.length, 2);
    // Contact sheet must only include usable assets (7, excluding the 2 pdf_auto_noise items)
    assert.equal(res.contactSheets.length, 1);
    assert.equal(res.contactSheets[0].assetIds.length, 7);
    for (const id of res.contactSheets[0].assetIds) {
      const found = res.assets.find((a) => a.id === id);
      assert.equal(found?.usable, true);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-058 P1-2: Public-trial shell recall fixes rank beauty seeding/product pink-gold shells ahead of generic corporate shells', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r22-p12-'));
  const dbPath = path.join(tmp, 'trial-shells.db');
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        deck_cluster_id TEXT,
        page_seq INTEGER,
        aesthetic_tier INTEGER,
        page_type TEXT,
        business_topic TEXT,
        visual_traits TEXT,
        background TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        tone_chrome TEXT,
        preview_file TEXT,
        page_status TEXT,
        preview_status TEXT
      );
    `);
    const ins = db.prepare(`
      INSERT INTO pages (
        content_page_id, deck_cluster_id, page_seq, aesthetic_tier, page_type,
        business_topic, visual_traits, background, raw_layout, raw_visual, tone_chrome,
        preview_file, page_status, preview_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '正常', '就绪')
    `);

    // Cluster A: 2-piece (Cover+Section, borrows Ending) pure product-launch beauty deck with 粉金 in cover.raw_layout (tests -4 soft penalty vs -12 corporate & 0 vs +2.5 borrowedEnding)
    ins.run('CP_A_1', 'cluster_beauty_2p', 1, 5, '封面', '新品发布', '通透 轻奢', '浅底留白', '粉金渐变大片居中标题封面', '柔光玫瑰金', 'light_clean', 'CP_A_1.png');
    ins.run('CP_A_2', 'cluster_beauty_2p', 2, 4, '章节页', '产品卖点', '浅粉 金线', '白底', '章节过渡页', '香槟金细线', 'light_clean', 'CP_A_2.png');
    for (let i = 3; i <= 10; i++) {
      ins.run(`CP_A_${i}`, 'cluster_beauty_2p', i, 4, '正文页', '新品发布', '通透', '白底', '图文布局', '粉金点缀', 'light_clean', `CP_A_${i}.png`);
    }

    // Cluster B: 3-piece corporate profile matching only generic filler words (高级 简约 现代)
    ins.run('CP_B_1', 'cluster_corp_3p', 1, 5, '封面', '公司与资质', '高级 简约 现代 质感 专业 大气', '浅灰', '企业介绍封面', '商务蓝灰', 'light_clean', 'CP_B_1.png');
    ins.run('CP_B_2', 'cluster_corp_3p', 2, 5, '章节页', '公司与资质', '高级 简约 现代', '白底', '企业章节', '蓝灰', 'light_clean', 'CP_B_2.png');
    ins.run('CP_B_3', 'cluster_corp_3p', 3, 5, '封底', '公司与资质', '高级 简约', '白底', '致谢页', '蓝灰', 'light_clean', 'CP_B_3.png');
    for (let i = 4; i <= 11; i++) {
      ins.run(`CP_B_${i}`, 'cluster_corp_3p', i, 4, '正文页', '公司与资质', '高级 简约', '白底', '企业介绍正文', '蓝灰', 'light_clean', `CP_B_${i}.png`);
    }

    // Cluster C: 3-piece seeding beauty deck (also supplies tone-matched ending)
    ins.run('CP_C_1', 'cluster_seeding_3p', 1, 5, '封面', '小红书种草', '粉金 裸粉 轻奢', '浅粉渐变', '美妆种草主视觉封面', '香槟金', 'light_clean', 'CP_C_1.png');
    ins.run('CP_C_2', 'cluster_seeding_3p', 2, 4, '章节页', '内容选题', '裸粉 留白', '浅粉', '种草章节页', '粉金线条', 'light_clean', 'CP_C_2.png');
    ins.run('CP_C_3', 'cluster_seeding_3p', 3, 4, '封底', '达人投放', '粉金 优雅', '浅粉', '种草封底页', '香槟金', 'light_clean', 'CP_C_3.png');
    for (let i = 4; i <= 10; i++) {
      ins.run(`CP_C_${i}`, 'cluster_seeding_3p', i, 4, '正文页', '小红书种草', '裸粉', '白底', '种草案例', '粉金', 'light_clean', `CP_C_${i}.png`);
    }
    db.close();

    const res = searchVisualShellsV2(dbPath, {
      scenario: 'seeding',
      styleQuery: '粉金 香槟金 高级 简约 现代',
      limit: 3,
    });
    assert.equal(res.shells.length, 3);
    assert.equal(res.shells[0].deckHash, 'cluster_seeding_3p');
    assert.equal(res.shells[1].deckHash, 'cluster_beauty_2p', `Expected 2-piece beauty product cluster ahead of corporate filler cluster, got: ${JSON.stringify(res.shells.map((s) => ({ h: s.deckHash, sc: s.score, bd: s.scoreBreakdown })))}`);
    assert.equal(res.shells[1].scoreBreakdown.scenario, -4);
    assert.equal(res.shells[2].deckHash, 'cluster_corp_3p');
    assert.equal(res.shells[2].scoreBreakdown.scenario, -12);
    assert.ok(res.shells[1].score > res.shells[2].score + 5);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
