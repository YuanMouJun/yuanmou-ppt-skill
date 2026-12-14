import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  resolveDeckToSceneGraph,
  compileSlideCapsule,
  linkCapsulesToPptx,
  linkCapsulesWithMasterTemplate,
  validateSlideData,
  runAll11HardGates,
  runV21HealthChecks,
  parseXml,
  validateChildOrder,
  findAll,
  readZip,
  writeZip,
  scanForbiddenTermsInPptxFiles,
  generateWireframePlaceholderPng,
} from '../packages/pptx-core/index.mjs';
import { isDirectCliRun } from '../packages/pptx-cli/src/shared/fidelity-helpers.mjs';
import { runCrossSlideAudit } from '../packages/pptx-cli/src/shared/cross-slide-audit.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import {
  buildCompactPageBrief,
  runBuildSlide,
  runMountPptx,
  runInsertMountedSlide,
  runMoveMountedSlide,
  runRemoveMountedSlide,
  runCheckoutPptx,
} from '../packages/pptx-cli/src/m3-capsule/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

test('Seal 1: isDirectCliRun handles percent-encoded/spaced paths & install.mjs imports pipeline.mjs cleanly', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym seal spaces '));
  try {
    const scriptPath = path.join(tmp, 'entry script.mjs');
    await fs.writeFile(scriptPath, 'export const ok = true;\n', 'utf8');
    const metaUrl = pathToFileURL(scriptPath).href;
    assert.equal(isDirectCliRun(metaUrl, scriptPath), true);
    assert.equal(isDirectCliRun(metaUrl, path.join(tmp, 'other.mjs')), false);
    assert.equal(isDirectCliRun(metaUrl, ''), false);

    const installCode = await fs.readFile(path.join(REPO_ROOT, 'scripts', 'install.mjs'), 'utf8');
    assert.ok(installCode.includes('../packages/pptx-cli/src/render/pipeline.mjs'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('Seal 2: validateSlideData rejects slotBindings style mutation; inline text shorthand & minimal deck.json build cleanly', async () => {
  const bad = validateSlideData({
    pageId: 'p01',
    slotBindings: { 'slot:headline': { text: 'OK', fill: '#FF0000' } },
  });
  assert.equal(bad.ok, false, 'Must reject style key fill inside slotBindings');

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_seal2_'));
  try {
    const deckPath = path.join(tmp, 'deck.json');
    const layoutPath = path.join(tmp, 'layout.json');
    const dataPath = path.join(tmp, 'data.json');
    const outPath = path.join(tmp, 'capsule.json');

    await fs.writeFile(
      deckPath,
      JSON.stringify({
        schemaVersion: '2.3',
        palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB' },
        slidesDir: '.',
        pageOrder: ['p01'],
      }),
      'utf8'
    );
    await fs.writeFile(
      layoutPath,
      JSON.stringify({
        id: 'p01',
        pageType: 'content',
        nodes: [
          {
            id: 'h1',
            slot: 'slot:title',
            type: 'textbox',
            rect: { x: 60, y: 60, w: 600, h: 80 },
            text: 'Placeholder',
            fontSize: 28,
            bold: true,
            color: '#0F172A',
          },
        ],
      }),
      'utf8'
    );
    await fs.writeFile(
      dataPath,
      JSON.stringify({ pageId: 'p01', slotBindings: { 'slot:title': '短写文本与最小契约验证' } }),
      'utf8'
    );

    const res = await runBuildSlide({
      contractPath: deckPath,
      layoutPath,
      dataPath,
      pageId: 'p01',
      outPath,
    });
    assert.equal(res.ok, true);
    assert.ok(existsSync(outPath));
    const cap = JSON.parse(await fs.readFile(outPath, 'utf8'));
    assert.ok(cap.slideXml.includes('短写文本与最小契约验证'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('Seal 3: Flywheel tight boxes, quadrant label collision avoidance, framed image slot binding & surface-aware G08/H02 contrast', async () => {
  const pngBytes = (await generateWireframePlaceholderPng({ width: 400, height: 260, label: 'Hero' })).bytes;
  const contract = {
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', surface: '#F8FAFC', textPrimary: '#0F172A', textMuted: '#475569', accent1: '#1E3A8A', accent2: '#0F766E', border: '#CBD5E1' },
    fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
  };
  const resolved = resolveDeckToSceneGraph({
    contract,
    slides: [
      {
        id: 'p_macro',
        pageType: 'content',
        slotBindings: {
          'slot:fw': [
            { label: '拉新', desc: '公域触达' },
            { label: '留存', desc: '私域运营' },
            { label: '转化', desc: '搜索收口' },
          ],
          'slot:browser': { url: 'yuanmou.local/demo' },
        },
        nodes: [
          {
            id: 'fw',
            slot: 'slot:fw',
            type: 'flywheel',
            rect: { x: 40, y: 80, w: 360, h: 360 },
            ringThickness: 72,
            variantCycle: ['#1E3A8A', '#0F766E', '#7C2D12'],
            centerLabel: '增长飞轮',
          },
          {
            id: 'qd',
            type: 'quadrant',
            rect: { x: 440, y: 80, w: 420, h: 320 },
            quadrantLabels: ['高潜象限', '领导象限', '观察象限', '稳健象限'],
            items: [{ label: '左上贴角气泡', x: -0.95, y: 0.95, size: 12 }],
          },
          {
            id: 'br',
            slot: 'slot:browser',
            type: 'image',
            frameStyle: 'browser',
            bytes: pngBytes,
            rect: { x: 900, y: 80, w: 320, h: 220 },
          },
          {
            id: 'bg_img',
            type: 'image',
            isBackdrop: true,
            bytes: pngBytes,
            rect: { x: 900, y: 340, w: 320, h: 160 },
          },
          {
            id: 'over_img_txt',
            type: 'textbox',
            rect: { x: 920, y: 380, w: 280, h: 60 },
            text: '图上白字不误报',
            fontSize: 18,
            bold: true,
            color: '#FFFFFF',
          },
        ],
      },
    ],
  });

  const slide = resolved.slides[0];
  const sector0 = slide.nodes.find((n) => n.id === 'fw__sector_0');
  assert.ok(sector0, 'fw__sector_0 must exist');
  assert.ok(sector0.box.wPx < 360 || sector0.box.hPx < 360, 'Flywheel sector must use tight bounding box instead of full 360x360');

  const qLabelTl = slide.nodes.find((n) => n.id === 'qd__qlabel_tl');
  const bLabel0 = slide.nodes.find((n) => n.id === 'qd__blabel_0');
  assert.ok(qLabelTl && bLabel0);
  const overlapX = Math.max(0, Math.min(qLabelTl.box.aabbPx.maxX, bLabel0.box.aabbPx.maxX) - Math.max(qLabelTl.box.aabbPx.minX, bLabel0.box.aabbPx.minX));
  const overlapY = Math.max(0, Math.min(qLabelTl.box.aabbPx.maxY, bLabel0.box.aabbPx.maxY) - Math.max(qLabelTl.box.aabbPx.minY, bLabel0.box.aabbPx.minY));
  assert.equal(overlapX * overlapY, 0, 'Quadrant bubble label must not overlap quadrant corner label');

  const cap = await compileSlideCapsule(slide, { contract, deckMeta: resolved.meta });
  assert.ok(cap.slideXml.includes('yuanmou.local/demo'), 'Browser frame must bind URL from slotBindings');

  const gRes = await runAll11HardGates({ resolvedDeck: resolved });
  const g08 = gRes.gates.find((g) => g.gate === 'G08_WCAG_CONTRAST');
  assert.equal(g08.status, 'pass', `G08 should not false-fail on dark flywheel sector or image overlay: ${JSON.stringify(g08.issues)}`);

  const hRes = await runV21HealthChecks({ resolvedDeck: resolved });
  const h02 = hRes.checks.find((c) => c.check === 'H02_EXPLICIT_CONTRAST');
  assert.equal(h02.status, 'pass', `H02 should not false-fail on dark flywheel sector or image overlay: ${JSON.stringify(h02.issues)}`);
});

test('Seal 4: m2-provider build-blueprint resolves cross-page sharedLayoutGroup selections & inherits lead template', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_seal4_'));
  try {
    const candPath = path.join(tmp, 'batch_candidates.json');
    const selPath = path.join(tmp, 'selections.json');
    const bpOut = path.join(tmp, 'deck_blueprint.json');

    await fs.writeFile(
      candPath,
      JSON.stringify({
        schemaVersion: '2.3',
        pages: [
          {
            pageId: 'p01',
            slideIndex: 1,
            title: '案例1',
            sharedLayoutGroup: 'grp_case',
            isSharedGroupLead: true,
            candidates: [
              { slideId: 'TPL_LEAD_A', rawLayout: '左图右文', stars: 5 },
              { slideId: 'TPL_LEAD_B', rawLayout: '三列卡片', stars: 5 },
            ],
          },
          {
            pageId: 'p02',
            slideIndex: 2,
            title: '案例2',
            sharedLayoutGroup: 'grp_case',
            isSharedGroupLead: false,
            candidates: [{ slideId: 'TPL_OTHER', rawLayout: '单栏', stars: 4 }],
          },
          {
            pageId: 'p03',
            slideIndex: 3,
            title: '案例3',
            sharedLayoutGroup: 'grp_case',
            isSharedGroupLead: false,
            candidates: [{ slideId: 'TPL_OTHER_2', rawLayout: '单栏', stars: 4 }],
          },
        ],
      }),
      'utf8'
    );
    await fs.writeFile(
      selPath,
      JSON.stringify({ p01: 'TPL_LEAD_B', p02: 'TPL_LEAD_B' }),
      'utf8'
    );

    const bp = await runProviderCli([
      'build-blueprint',
      '--candidates',
      candPath,
      '--selections',
      selPath,
      '--out',
      bpOut,
    ]);
    assert.equal(bp.slides[0].selectedTemplateId, 'TPL_LEAD_B');
    assert.equal(bp.slides[1].selectedTemplateId, 'TPL_LEAD_B', 'p02 must resolve TPL_LEAD_B via global candidateById');
    assert.equal(bp.slides[2].selectedTemplateId, 'TPL_LEAD_B', 'p03 without explicit selection must inherit lead template');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('Seal 5: Mounted PPTX insert/move/remove persist pageId, sync workingPptx, and refresh hiddenSlides', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_seal5_'));
  try {
    const contract = {
      schemaVersion: '2.3',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB' },
      fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
    };
    const resolved = resolveDeckToSceneGraph({
      contract,
      slides: [
        { id: 's1', pageType: 'cover', nodes: [{ id: 't1', type: 'textbox', rect: { x: 80, y: 120, w: 600, h: 60 }, text: 'Slide One', fontSize: 24, color: '#0F172A' }] },
        { id: 's2', pageType: 'content', nodes: [{ id: 't2', type: 'textbox', rect: { x: 80, y: 120, w: 600, h: 60 }, text: 'Slide Two', fontSize: 24, color: '#0F172A' }] },
      ],
    });
    const c1 = await compileSlideCapsule(resolved.slides[0], { contract, deckMeta: resolved.meta });
    const c2 = await compileSlideCapsule(resolved.slides[1], { contract, deckMeta: resolved.meta });
    const baseBytes = await linkCapsulesToPptx([c1, c2], { contract });

    const zip = await readZip(baseBytes);
    const dec = new TextDecoder();
    zip.set('ppt/slides/slide2.xml', new TextEncoder().encode(dec.decode(zip.get('ppt/slides/slide2.xml')).replace('<p:sld ', '<p:sld show="0" ')));
    const inPptx = path.join(tmp, 'in.pptx');
    await fs.writeFile(inPptx, await writeZip(zip));

    const workDir = path.join(tmp, 'mounted');
    const mRes = await runMountPptx({ inPptx, workDir });
    assert.deepEqual(mRes.hiddenSlides, [2]);

    const newSlidePath = path.join(tmp, 'new_slide.json');
    await fs.writeFile(
      newSlidePath,
      JSON.stringify({
        id: 'p_inserted',
        pageType: 'content',
        nodes: [{ id: 'ti', type: 'textbox', rect: { x: 80, y: 120, w: 600, h: 60 }, text: 'Inserted Page', fontSize: 24, color: '#0F172A' }],
      }),
      'utf8'
    );

    const outSub = path.join(tmp, 'nested', 'after_insert.pptx');
    const insRes = await runInsertMountedSlide({ workDir, slideJsonPath: newSlidePath, atIndex: 1, outPptx: outSub });
    assert.equal(insRes.ok, true);
    assert.ok(existsSync(outSub));

    const co = await runCheckoutPptx({ workDir, page: insRes.pageId });
    assert.equal(co.pageId, insRes.pageId);

    const outMove = path.join(tmp, 'nested2', 'after_move.pptx');
    await runMoveMountedSlide({ workDir, page: '3', toIndex: 1, outPptx: outMove });
    const stateAfterMove = JSON.parse(await fs.readFile(path.join(workDir, 'mount_state.json'), 'utf8'));
    assert.deepEqual(stateAfterMove.hiddenSlides, [1]);

    const outRem = path.join(tmp, 'nested3', 'after_rem.pptx');
    await runRemoveMountedSlide({ workDir, page: '1', outPptx: outRem });
    const stateAfterRem = JSON.parse(await fs.readFile(path.join(workDir, 'mount_state.json'), 'utf8'));
    assert.deepEqual(stateAfterRem.hiddenSlides, []);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('Seal 6: linkCapsulesWithMasterTemplate strips stale master sections, deduplicates appendix, and passes p:presentation ECMA-376 child order', async () => {
  const contract = {
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#0F172A', accent1: '#2563EB' },
    fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
  };
  const resolvedMaster = resolveDeckToSceneGraph({
    contract,
    slides: [
      { id: 'm1', pageType: 'cover', nodes: [{ id: 'mt1', type: 'textbox', rect: { x: 80, y: 120, w: 600, h: 60 }, text: 'Old Sample 1', fontSize: 24, color: '#0F172A' }] },
      { id: 'm2', pageType: 'content', nodes: [{ id: 'mt2', type: 'textbox', rect: { x: 80, y: 120, w: 600, h: 60 }, text: 'Old Sample 2', fontSize: 24, color: '#0F172A' }] },
    ],
  });
  const m1 = await compileSlideCapsule(resolvedMaster.slides[0], { contract, deckMeta: resolvedMaster.meta });
  const m2 = await compileSlideCapsule(resolvedMaster.slides[1], { contract, deckMeta: resolvedMaster.meta });
  const masterBytes = await linkCapsulesToPptx([m1, m2], {
    contract,
    sections: [{ name: 'Stale Master Section', slideIndices: [0, 1] }],
  });

  const resolvedNew = resolveDeckToSceneGraph({
    contract,
    slides: [
      { id: 'p01', pageType: 'cover', nodes: [{ id: 'n1', type: 'textbox', rect: { x: 80, y: 120, w: 600, h: 60 }, text: 'Main 1', fontSize: 24, color: '#0F172A' }] },
      { id: 'p02', pageType: 'content', nodes: [{ id: 'n2', type: 'textbox', rect: { x: 80, y: 120, w: 600, h: 60 }, text: 'Appendix 1', fontSize: 24, color: '#0F172A' }] },
    ],
  });
  const capMain = await compileSlideCapsule(resolvedNew.slides[0], { contract, deckMeta: resolvedNew.meta });
  const capApp = { ...(await compileSlideCapsule(resolvedNew.slides[1], { contract, deckMeta: resolvedNew.meta })), isAppendix: true };

  const linkedNoSec = await linkCapsulesWithMasterTemplate([capMain], masterBytes, {});
  const zipNoSec = await readZip(linkedNoSec.pptxBytes);
  const presNoSecXml = new TextDecoder().decode(zipNoSec.get('ppt/presentation.xml'));
  assert.ok(!presNoSecXml.includes('Stale Master Section'), 'Stale master sectionLst must be stripped');
  assert.deepEqual(validateChildOrder(parseXml(presNoSecXml)), []);

  const linkedWithApp = await linkCapsulesWithMasterTemplate([capMain, capApp], masterBytes, {
    sections: [{ title: '正文', slideIndices: [0, 1] }],
  });
  const zipWithApp = await readZip(linkedWithApp.pptxBytes);
  const presDoc = parseXml(new TextDecoder().decode(zipWithApp.get('ppt/presentation.xml')));
  assert.deepEqual(validateChildOrder(presDoc), []);
  const secSldIds = findAll(presDoc.root, 'p14:sldId').map((n) => n.attrs.id);
  assert.equal(secSldIds.length, new Set(secSldIds).size, 'No slideId may appear in two sections simultaneously');
});

test('Seal 7: Cross-slide unit normalization, master/layout/comment forbidden scan & strict <4KB brief fallback', () => {
  const auditPass = runCrossSlideAudit({
    metricsLedger: { GMV: '5000万' },
    slides: [
      { pageId: 'p01', pageType: 'content', text: '2026年全年GMV目标 0.5亿元，围绕 GMV 3大核心抓手展开' },
    ],
  });
  assert.equal(auditPass.ok, true, `Equivalent units/calendar years/counters must pass: ${JSON.stringify(auditPass.metricsConflicts)}`);

  const auditFail = runCrossSlideAudit({
    metricsLedger: { GMV: '5000万' },
    slides: [{ pageId: 'p02', pageType: 'content', text: '预计GMV达到 3000万' }],
  });
  assert.equal(auditFail.ok, false);
  assert.equal(auditFail.metricsConflicts.length, 1);

  const enc = new TextEncoder();
  const fakeFiles = new Map([
    ['ppt/slideMasters/slideMaster1.xml', enc.encode('<p:sldMaster><a:t>竞品保密水印</a:t></p:sldMaster>')],
    ['ppt/slideLayouts/slideLayout1.xml', enc.encode('<p:sldLayout><a:t>竞品保密水印</a:t></p:sldLayout>')],
    ['ppt/comments/comment1.xml', enc.encode('<p:cmLst><p:cm><p:text>竞品保密水印</p:text></p:cm></p:cmLst>')],
  ]);
  const scan = scanForbiddenTermsInPptxFiles(fakeFiles, ['竞品保密水印']);
  assert.equal(scan.ok, false);
  assert.equal(scan.matches.length, 3, 'Must detect forbidden terms in slideMasters, slideLayouts, and comments');

  const huge = '超长字符串测试内容'.repeat(400);
  const briefJson = buildCompactPageBrief({
    page: {
      pageId: 'p99',
      slideIndex: 99,
      title: '极限体积测试',
      hardEntities: Array.from({ length: 12 }, (_, i) => `实体_${i}_${'长文本'.repeat(15)}`),
      bulletPoints: Array.from({ length: 8 }, (_, i) => `要点_${i}_${'长文本'.repeat(25)}`),
      onSlideNodes: Array.from({ length: 12 }, (_, i) => `节点_${i}_${'长文本'.repeat(20)}`),
      narrativeScript: huge,
    },
    bp: { raw_layout: huge, raw_visual: huge, slot_v2: huge },
    assets: [{ id: 'a1', filename: 'x.png', path: '/tmp/x.png', orientation: 'landscape', width: 800, height: 600 }],
    globalSpec: { brandLabel: 'TEST', palette: { bg: '#FFF' } },
    leadId: 'p99',
    layoutPath: 'work/slides/p99/layout.json',
    layoutPreseeded: false,
    hasPrecompiledIr: false,
  });
  assert.ok(Buffer.byteLength(briefJson, 'utf8') < 4096, `briefJson must stay < 4096 bytes, got ${Buffer.byteLength(briefJson, 'utf8')}`);
  const parsedBrief = JSON.parse(briefJson);
  assert.ok(Array.isArray(parsedBrief.assets), 'brief.assets must remain an array even after trimming');
});
