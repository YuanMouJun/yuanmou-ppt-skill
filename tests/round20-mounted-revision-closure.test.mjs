import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  resolveDeckToSceneGraph,
  compileSlideCapsule,
  linkCapsulesToPptx,
  runV21HealthChecks,
  readZip,
  parseXml,
  findAll,
  getTextContent,
  utf8Decode,
  sha256Hex,
} from '../packages/pptx-core/index.mjs';
import { detectUnslottedBusinessCopy } from '../packages/pptx-cli/src/shared/ir-cache.mjs';
import { verifyHostFontRenderability } from '../packages/pptx-cli/src/font/system-fonts.mjs';
import { runLockLayout, runBuildSlide } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import {
  runMountPptx,
  runCheckoutPptx,
  runApplyMountedSlide,
  runInsertMountedSlide,
  runPackMountedPptx,
} from '../packages/pptx-cli/src/m3-capsule/mounted.mjs';
import { parseFidelityReport, evaluateBlindEvalTrigger } from '../packages/pptx-cli/src/m5-qa/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DECK_CLI = path.join(REPO_ROOT, 'packages', 'pptx-cli', 'src', 'cli', 'deck.mjs');

// Minimal valid 1x1 PNG bytes
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
);

async function buildSampleMountedPptx(dir) {
  const imgPath = path.join(dir, 'sample.png');
  fs.writeFileSync(imgPath, TINY_PNG);
  const mediaAssets = new Map([
    [imgPath, { bytes: new Uint8Array(TINY_PNG), hash: sha256Hex(new Uint8Array(TINY_PNG)), ext: '.png', contentType: 'image/png', width: 1, height: 1 }],
  ]);
  const contract = {
    schemaVersion: '2.3',
    brandLabel: 'Acme Pitch',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#1E293B', textMuted: '#64748B', accent1: '#C81622', accent2: '#D98218', border: '#E2E8F0' },
    fonts: { latin: ['Helvetica Neue', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
  };
  const slides = [
    {
      schemaVersion: '2.3',
      pageId: 'p01',
      slideIndex: 1,
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        { id: 't1', type: 'textbox', rect: { x: 60, y: 40, w: 700, h: 48 }, paragraphs: [{ runs: [{ text: '旧表述首屏标题 2027', fontSize: 24, bold: true, color: '#1E293B' }] }] },
        { id: 'kpi1', type: 'textbox', rect: { x: 60, y: 220, w: 120, h: 60 }, paragraphs: [{ runs: [{ text: '18', fontSize: 36, bold: true, color: '#C81622' }] }] },
        { id: 'yr1', type: 'textbox', rect: { x: 1120, y: 665, w: 90, h: 24 }, paragraphs: [{ runs: [{ text: '2027', fontSize: 10, color: '#64748B' }] }] },
        { id: 'pg1', type: 'textbox', rect: { x: 1200, y: 665, w: 48, h: 24 }, paragraphs: [{ align: 'right', runs: [{ text: '09', fontSize: 10, color: '#64748B' }] }] },
      ],
    },
    {
      schemaVersion: '2.3',
      pageId: 'p02',
      slideIndex: 2,
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        { id: 't2', type: 'textbox', rect: { x: 60, y: 40, w: 700, h: 48 }, paragraphs: [{ runs: [{ text: '第二页 旧表述 详情', fontSize: 24, bold: true, color: '#1E293B' }] }] },
        { id: 'tbl2', type: 'table', rect: { x: 60, y: 120, w: 620, h: 220 }, headers: ['栏目', '说明'], rows: [['模块A', '旧表述内容A'], ['模块B', '保留内容B']] },
        { id: 'img2', type: 'image', src: imgPath, rect: { x: 720, y: 120, w: 480, h: 320 } },
        { id: 'pg2', type: 'textbox', rect: { x: 1200, y: 665, w: 48, h: 24 }, paragraphs: [{ align: 'right', runs: [{ text: '09', fontSize: 10, color: '#64748B' }] }] },
      ],
    },
    {
      schemaVersion: '2.3',
      pageId: 'p03',
      slideIndex: 3,
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        { id: 't3', type: 'textbox', rect: { x: 60, y: 40, w: 700, h: 48 }, paragraphs: [{ runs: [{ text: '第三页 旧表述 收尾', fontSize: 24, bold: true, color: '#1E293B' }] }] },
        { id: 'pg3', type: 'textbox', rect: { x: 1200, y: 665, w: 48, h: 24 }, paragraphs: [{ align: 'right', runs: [{ text: '07', fontSize: 10, color: '#64748B' }] }] },
      ],
    },
  ];
  const resolved = resolveDeckToSceneGraph({ contract, slides, mediaAssets });
  const capsules = [];
  for (const s of resolved.slides) {
    capsules.push(await compileSlideCapsule(s, { mediaAssets, pageId: s.id }));
  }
  const pptxBytes = await linkCapsulesToPptx(capsules, { palette: contract.palette, fonts: contract.fonts, widthPx: 1280, heightPx: 720 });
  const pptxPath = path.join(dir, 'source.pptx');
  fs.writeFileSync(pptxPath, pptxBytes);
  return { pptxPath, imgPath };
}

test('ADR-055.1: transparent slide background omits <p:bg> and preserves dark-master contrast via palette.bg fallbackColor', async () => {
  const contract = {
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#0F172A', surface: '#1E293B', textPrimary: '#FFFFFF', textMuted: '#CBD5E1', accent1: '#38BDF8', accent2: '#F59E0B', border: '#334155' },
  };
  const slide = {
    schemaVersion: '2.3',
    pageId: 'p_dark_transparent',
    slideIndex: 1,
    pageType: 'content',
    background: 'transparent',
    nodes: [
      { id: 'headline', type: 'textbox', rect: { x: 64, y: 64, w: 800, h: 56 }, paragraphs: [{ runs: [{ text: 'Dark Master Inherited Headline', fontSize: 28, bold: true, color: '#FFFFFF' }] }] },
    ],
  };
  const resolved = resolveDeckToSceneGraph({ contract, slides: [slide] });
  assert.equal(resolved.slides[0].background.kind, 'none');
  assert.equal(resolved.slides[0].background.fallbackColor?.hex6, '#0F172A');

  // White text on dark transparent master MUST pass H03 contrast and stay light (not flipped to dark!)
  const health = await runV21HealthChecks({ resolvedDeck: resolved, dirtySlideIndices: [1] });
  assert.equal(health.ok, true, JSON.stringify(health));
  const runColor = resolved.slides[0].nodes[0].text.lines[0].runs[0].color.hex6;
  assert.equal(runColor, '#FFFFFF');

  const cap = await compileSlideCapsule(resolved.slides[0], { pageId: 'p_dark_transparent' });
  assert.equal(cap.slideXml.includes('<p:bg>'), false, 'transparent background must omit <p:bg> so slideLayout/slideMaster background shows through');
});

test('ADR-055.2: detectUnslottedBusinessCopy blocks BOTH CJK and English unslotted prose while allowing generic placeholders and slotted nodes', () => {
  const badEn = detectUnslottedBusinessCopy({
    nodes: [{ id: 'en_card', type: 'textbox', paragraphs: [{ runs: [{ text: 'Annual revenue growth reached forty percent across EMEA retail partners' }] }] }],
  });
  assert.equal(badEn.clean, false);
  assert.equal(badEn.offendingNodes[0].id, 'en_card');

  const badZh = detectUnslottedBusinessCopy({
    nodes: [{ id: 'zh_card', type: 'textbox', paragraphs: [{ runs: [{ text: '全员互动游戏规则与分桌机制详解' }] }] }],
  });
  assert.equal(badZh.clean, false);

  const goodPlaceholder = detectUnslottedBusinessCopy({
    nodes: [
      { id: 'ph_en', type: 'textbox', paragraphs: [{ runs: [{ text: 'Section Title Placeholder 01' }] }] },
      { id: 'slotted', type: 'textbox', slot: 'slot:body', paragraphs: [{ runs: [{ text: 'Annual revenue growth reached forty percent across EMEA retail partners' }] }] },
    ],
  });
  assert.equal(goodPlaceholder.clean, true);
});

test('ADR-055.3: verifyHostFontRenderability blocks missing fonts & macOS MobileAsset .ttc hazards while allowing safe .otf/PingFang', () => {
  const missing = verifyHostFontRenderability('NonExistentFontXYZ_999', {
    _probeFn: () => ({ available: true, hits: [] }),
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'FONT_NOT_INSTALLED');

  const yuantiBlocked = verifyHostFontRenderability('Yuanti SC', {
    _probeFn: () => ({
      available: true,
      hits: [{ file: '/System/Library/AssetsV2/com_apple_MobileAsset_Font8/abc.asset/AssetData/Yuanti.ttc', format: 'TrueType' }],
    }),
  });
  assert.equal(yuantiBlocked.ok, false);
  assert.equal(yuantiBlocked.code, 'MOBILE_ASSET_TTC_HAZARD');

  const yuantiAllowed = verifyHostFontRenderability('Yuanti SC', {
    allowRiskyFont: true,
    _probeFn: () => ({
      available: true,
      hits: [{ file: '/System/Library/AssetsV2/com_apple_MobileAsset_Font8/abc.asset/AssetData/Yuanti.ttc', format: 'TrueType' }],
    }),
  });
  assert.equal(yuantiAllowed.ok, true);
  assert.equal(yuantiAllowed.warning, 'MOBILE_ASSET_TTC_HAZARD');

  const yuppySafe = verifyHostFontRenderability('Yuppy SC', {
    _probeFn: () => ({
      available: true,
      hits: [{ file: '/System/Library/AssetsV2/com_apple_MobileAsset_Font8/xyz.asset/AssetData/YuppySC-Regular.otf', format: 'CFF' }],
    }),
  });
  assert.equal(yuppySafe.ok, true);

  const pingfangSafe = verifyHostFontRenderability('PingFang SC', {
    _probeFn: () => ({
      available: true,
      hits: [{ file: '/System/Library/AssetsV2/com_apple_MobileAsset_Font8/pf.asset/AssetData/PingFang.ttc', format: 'CFF' }],
    }),
  });
  assert.equal(pingfangSafe.ok, true);
});

test('ADR-055.4: End-to-end mounted revision (skin_deck + checkout cells/rect + apply --page all + capsule --replace + raw CLI block + .mount.lock + pack --mounted M5 gate)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-round20-'));
  try {
    const { pptxPath, imgPath } = await buildSampleMountedPptx(tmp);
    const workDir = path.join(tmp, 'YuanMouPPT', 'mounted');

    // 1. Mount exports sourceSha256 + skin_deck.json (heightPx=720 + zeroPaddedPageNum) + full deck_outline.md + single-pass before_overview_sheet_*.png
    const mRes = await runMountPptx({ inPptx: pptxPath, workDir });
    assert.equal(mRes.ok, true);
    assert.match(mRes.sourceSha256, /^[0-9a-f]{64}$/);
    assert.equal(fs.existsSync(mRes.skinDeckPath), true);
    assert.equal(fs.existsSync(mRes.deckOutlinePath), true);
    const outlineMd = fs.readFileSync(mRes.deckOutlinePath, 'utf8');
    assert.ok(outlineMd.includes('旧表述首屏标题') && outlineMd.includes('第二页 旧表述 详情') && outlineMd.includes('第三页 旧表述 收尾'));
    assert.ok(Array.isArray(mRes.beforeOverviewSheets) && mRes.beforeOverviewSheets.length >= 1);
    assert.equal(fs.existsSync(mRes.beforeOverviewSheets[0].path), true);
    assert.equal(fs.existsSync(path.join(workDir, 'snapshots', 'p02_before.png')), true);
    const skinDeck = JSON.parse(fs.readFileSync(mRes.skinDeckPath, 'utf8'));
    assert.equal(skinDeck.canvas.heightPx, 720);
    assert.equal(skinDeck.mountedSkin.zeroPaddedPageNum, true);

    // 2. Checkout returns enriched tableAnchors.cells & imageAnchors.rect and reuses mount's before snapshot instantly
    const co = await runCheckoutPptx({ workDir, page: 'p02' });
    assert.equal(co.ok, true);
    assert.equal(co.reusedBeforeSnapshot, true);
    assert.equal(co.tableAnchors.length, 1);
    assert.deepEqual(co.tableAnchors[0].cells[0], ['栏目', '说明']);
    assert.equal(co.tableAnchors[0].cells[1][1], '旧表述内容A');
    assert.equal(co.imageAnchors.length, 1);
    assert.ok(co.imageAnchors[0].rect && co.imageAnchors[0].rect.w > 400);

    // 3. CLI blocks raw `insert --slide` with non-zero exit code when --allow-raw is absent
    const rawSlidePath = path.join(tmp, 'raw_slide.json');
    fs.writeFileSync(rawSlidePath, JSON.stringify({ schemaVersion: '2.3', pageId: 'raw', nodes: [] }));
    const rawCli = spawnSync('node', [DECK_CLI, 'insert', '--work', workDir, '--slide', rawSlidePath], { encoding: 'utf8' });
    assert.notEqual(rawCli.status, 0, 'CLI insert --slide without --allow-raw MUST exit non-zero');
    assert.ok(rawCli.stdout.includes('RAW_SLIDE_INSERT_BLOCKED'));

    // 4. Build an unlocked capsule -> insert --capsule MUST reject UNVERIFIED_CAPSULE_INSERT
    const slidesDir = path.join(tmp, 'YuanMouPPT', 'slides', 'p02');
    fs.mkdirSync(slidesDir, { recursive: true });
    const layoutPath = path.join(slidesDir, 'layout.json');
    const dataPath = path.join(slidesDir, 'data.json');
    fs.writeFileSync(layoutPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slideIndex: 2,
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        { id: 'hdr', type: 'textbox', slot: 'slot:title', rect: { x: 60, y: 40, w: 720, h: 50 }, paragraphs: [{ runs: [{ text: '标题占位', fontSize: 26, bold: true, color: '#C81622' }] }] },
        { id: 'pic', type: 'image', slot: 'slot:hero', rect: { x: 60, y: 120, w: 480, h: 320 }, placeholder: true },
      ],
    }, null, 2));
    fs.writeFileSync(dataPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slotBindings: {
        'slot:title': '重做后的第二页标题',
        'slot:hero': { src: imgPath, fit: 'cover' },
      },
    }, null, 2));

    const unlockedCapPath = path.join(slidesDir, 'unlocked_capsule.json');
    const unlockedRes = await runBuildSlide({ contractPath: mRes.skinDeckPath, layoutPath, dataPath, outPath: unlockedCapPath, pageId: 'p02' });
    assert.equal(unlockedRes.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(unlockedCapPath, 'utf8')).lockVerified, false);

    const rejIns = await runInsertMountedSlide({ workDir, capsulePath: unlockedCapPath, replacePageId: 'p02' });
    assert.equal(rejIns.ok, false);
    assert.equal(rejIns.errorCode, 'UNVERIFIED_CAPSULE_INSERT');

    // 5. Lock layout (Stage 3A) -> build-slide --require-lock -> insert --capsule --replace p02 succeeds & hydrates multi-level .blobs/
    const lockRes = await runLockLayout({ contractPath: mRes.skinDeckPath, layoutPath, pageId: 'p02' });
    assert.equal(lockRes.ok, true);
    const lockedCapPath = path.join(slidesDir, 'capsule.json');
    const lockedRes = await runBuildSlide({ contractPath: mRes.skinDeckPath, layoutPath, dataPath, outPath: lockedCapPath, pageId: 'p02', requireLock: true });
    assert.equal(lockedRes.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(lockedCapPath, 'utf8')).lockVerified, true);

    const repRes = await runInsertMountedSlide({ workDir, capsulePath: lockedCapPath, replacePageId: 'p02' });
    assert.equal(repRes.ok, true);
    assert.equal(repRes.mode, 'capsule-replace');
    assert.equal(repRes.replacedPageId, 'p02');
    assert.equal(repRes.pageId, 'p02');
    assert.equal(repRes.slideCount, 3);

    // ADR-056 regression lock: replaced slideXml MUST contain strictly ONE <?xml declaration (never duplicate!)
    const zAfterReplace = await readZip(new Uint8Array(fs.readFileSync(path.join(workDir, 'mounted.pptx'))));
    const repXml = utf8Decode(zAfterReplace.get(repRes.slidePart));
    assert.equal((repXml.match(/<\?xml\b/g) || []).length, 1, `Expected strictly 1 XML declaration in ${repRes.slidePart}, got:\n${repXml.slice(0, 160)}`);

    // 6. Deck-wide apply --page all: fontSwap (with theme1.xml Hans) + textReplacements (excluding p02) + edge-only renumberStatic
    const deckPatchPath = path.join(workDir, 'deck_patch.json');
    fs.writeFileSync(deckPatchPath, JSON.stringify({
      fontSwap: { ea: 'PingFang SC', latin: 'Helvetica Neue' },
      textReplacements: [{ find: '旧表述', replace: '新口径' }],
      excludePageIds: ['p02'],
      renumberStatic: true,
    }, null, 2));
    const safeFontMock = () => ({ ok: true, fontFamily: 'mock', resolvedFiles: ['/fake/font.ttf'] });
    const deckApply = await runApplyMountedSlide({ workDir, page: 'all', patchPath: deckPatchPath, _fontVerifyFn: safeFontMock });
    assert.equal(deckApply.ok, true);
    assert.ok(deckApply.textReplacementsApplied >= 2);
    assert.ok(deckApply.themeFontsUpdated >= 1);
    assert.deepEqual(
      deckApply.renumbered.map((r) => ({ pageId: r.pageId, to: r.to })),
      [{ pageId: 'p01', to: '01' }, { pageId: 'p03', to: '03' }],
    );

    // Inspect mutated PPTX XML: KPI "18" & year "2027" MUST stay untouched; theme1 Hans updated; p01/p03 updated
    const zFiles = await readZip(new Uint8Array(fs.readFileSync(path.join(workDir, 'mounted.pptx'))));
    const s1Txt = findAll(parseXml(utf8Decode(zFiles.get('ppt/slides/slide1.xml'))).root, 'a:t').map((t) => getTextContent(t)).join('|');
    assert.ok(s1Txt.includes('新口径首屏标题 2027'), `expected replaced text & preserved year, got: ${s1Txt}`);
    assert.ok(s1Txt.includes('18'), 'KPI numeral 18 must NEVER be touched by renumberStatic');
    assert.ok(s1Txt.includes('01'), 'edge page numeral must be renumbered from 09 -> 01');
    const themeXml = utf8Decode(zFiles.get('ppt/theme/theme1.xml'));
    assert.ok(themeXml.includes('PingFang SC'), 'theme1.xml must receive updated EA/Hans font');

    // 7. Active .mount.lock prevents concurrent corruption
    const lockFile = path.join(workDir, '.mount.lock');
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 99999, at: new Date().toISOString() }));
    await assert.rejects(
      () => runApplyMountedSlide({ workDir, page: 'all', patchPath: deckPatchPath, _fontVerifyFn: safeFontMock }),
      /MOUNT_LOCK_BUSY/,
    );
    fs.unlinkSync(lockFile);

    // 8. Route-B M5 blind-audit closure: pack --mounted --prepare-audit -> strict-final fails w/o FIDELITY -> passes with valid FIDELITY + writes receipt
    const outPptx = path.join(tmp, 'output', 'v2.pptx');
    const prep = await runPackMountedPptx({
      workDir,
      outPptx,
      prepareAudit: true,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(prep.ok, true);
    assert.equal(prep.stage, 'audit-prepared');
    assert.match(prep.renderSha256, /^[0-9a-f]{64}$/);
    assert.ok(prep.qaOverviewSheets.length >= 1 && fs.existsSync(prep.qaOverviewSheets[0].path));

    // Missing FIDELITY.md must block strict-final (dirtyPages has 3 slides: p01, p02, p03)
    const blocked = await runPackMountedPptx({
      workDir,
      outPptx,
      strictFinal: true,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.stage, 'fidelity-gate');

    // Valid FIDELITY.md with matching 64-hex Render-SHA256 releases & writes .receipt.json
    const fidelityPath = path.join(tmp, 'YuanMouPPT', 'FIDELITY.md');
    fs.writeFileSync(fidelityPath, [
      'Score: 93/100',
      'P0: 0',
      'Round: 1',
      `Render-SHA256: ${prep.renderSha256}`,
      '',
      'All mounted revisions verified clean.',
    ].join('\n'));
    const released = await runPackMountedPptx({
      workDir,
      outPptx,
      strictFinal: true,
      sanitize: true,
      fidelityPath,
      parseFidelityReportFn: parseFidelityReport,
      evaluateBlindEvalTriggerFn: evaluateBlindEvalTrigger,
    });
    assert.equal(released.ok, true, JSON.stringify(released));
    assert.equal(fs.existsSync(outPptx), true);
    assert.equal(fs.existsSync(`${outPptx}.receipt.json`), true);
    const receipt = JSON.parse(fs.readFileSync(`${outPptx}.receipt.json`, 'utf8'));
    assert.equal(receipt.sha256, released.sha256);
    assert.equal(receipt.renderSha256, prep.renderSha256);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
