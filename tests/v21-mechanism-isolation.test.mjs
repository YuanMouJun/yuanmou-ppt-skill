import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  compileSlideCapsule,
  linkCapsulesToPptx,
  validateSlideData,
  bindDataToLayout,
  mountPptxToCapsules,
  checkoutMountedSlide,
  applyCheckedOutSlidePatch,
  insertSlideIntoMountedPackage,
  removeSlideFromMountedPackage,
  moveSlideInMountedPackage,
  packMountedPackage,
  applySurgeryPlan,
  readZip,
  generateWireframePlaceholderPng,
  inspectImageBytes,
  FontRegistry,
} from '../packages/pptx-core/index.mjs';

const DECODER = new TextDecoder('utf-8');
const decode = (u8) => DECODER.decode(u8);

function makeBaseContract() {
  return {
    schemaVersion: '2.1',
    brandLabel: 'YUANMOU 2026',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: {
      bg: '#F8FAFC',
      surface: '#FFFFFF',
      textPrimary: '#0F172A',
      textMuted: '#475569',
      accent1: '#FF2442',
      accent2: '#2563EB',
      border: '#E2E8F0',
    },
    fonts: { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
  };
}

test('v2.1 Mechanism 1: Layout + Data unidirectional physical immunity rejects style overrides', () => {
  const badData = {
    schemaVersion: '2.1',
    slots: {
      'slot:title': { text: '合法标题', fill: '#FF0000' },
    },
  };
  const check = validateSlideData(badData);
  assert.equal(check.ok, false);
  assert.ok(check.errors.some((e) => /fill/i.test(e)));

  const layout = {
    schemaVersion: '2.1',
    slideIndex: 1,
    nodes: [
      {
        id: 'hdr',
        slot: 'slot:title',
        type: 'textbox',
        rect: { x: 48, y: 40, w: 960, h: 52 },
        paragraphs: [{ runs: [{ text: '占位标题', fontSize: 26, bold: true, color: '#0F172A' }] }],
      },
    ],
  };
  const goodData = {
    schemaVersion: '2.1',
    slots: {
      'slot:title': { text: 'Q3 品牌增长核心结论' },
    },
    speakerNotes: '来自数据归因模型',
  };
  assert.equal(validateSlideData(goodData).ok, true);
  const bound = bindDataToLayout(layout, goodData);
  const resolved = resolveDeckToSceneGraph({ contract: makeBaseContract(), slides: [bound], fontRegistry: new FontRegistry() }).slides[0];
  assert.equal(resolved.nodes[0].text.lines[0].runs[0].text, 'Q3 品牌增长核心结论');
  assert.equal(resolved.nodes[0].text.lines[0].runs[0].fontSizePt, 26);
  assert.equal(bound.speakerNotes, '来自数据归因模型');
  // Original layout remains frozen and untouched
  assert.equal(Object.isFrozen(layout), true);
  assert.equal(layout.nodes[0].paragraphs[0].runs[0].text, '占位标题');
});

test('v2.1 Mechanism 2: Single-slide capsules + O(N) byte linker emit deduped media, slideLayout2, p14:sectionLst & app.xml', async () => {
  const contract = makeBaseContract();
  const ph = await generateWireframePlaceholderPng({ width: 320, height: 180, label: 'HERO 16:9' });
  const mediaAssets = new Map([['hero.png', inspectImageBytes(ph.bytes, '.png')]]);
  const fontRegistry = new FontRegistry();

  const slide1 = {
    schemaVersion: '2.1',
    slideIndex: 1,
    pageId: 'p01_cover',
    pageType: 'cover',
    section: '封面',
    nodes: [
      { id: 't1', type: 'textbox', rect: { x: 64, y: 80, w: 900, h: 64 }, paragraphs: [{ runs: [{ text: '品牌增长提案', fontSize: 36, bold: true, color: 'theme:textPrimary' }] }] },
      { id: 'img1', type: 'image', src: 'hero.png', rect: { x: 64, y: 180, w: 480, h: 270 } },
    ],
  };
  const slide2 = {
    schemaVersion: '2.1',
    slideIndex: 2,
    pageId: 'p02_strategy',
    pageType: 'content',
    section: '核心策略',
    nodes: [
      { id: 't2', type: 'textbox', rect: { x: 64, y: 56, w: 900, h: 52 }, paragraphs: [{ runs: [{ text: '三步破局路径', fontSize: 26, bold: true, color: 'theme:textPrimary' }] }] },
      { id: 'img2', type: 'image', src: 'hero.png', rect: { x: 64, y: 150, w: 480, h: 270 } },
    ],
  };

  const resolved1 = resolveDeckToSceneGraph({ contract, slides: [slide1], fontRegistry, mediaAssets }).slides[0];
  const resolved2 = resolveDeckToSceneGraph({ contract, slides: [slide2], fontRegistry, mediaAssets }).slides[0];

  const cap1 = await compileSlideCapsule(resolved1, { mediaAssets, pageId: 'p01_cover', section: '封面', useContentLayout: false });
  const cap2 = await compileSlideCapsule(resolved2, { mediaAssets, pageId: 'p02_strategy', section: '核心策略', useContentLayout: true });

  const pptxBytes = await linkCapsulesToPptx([cap1, cap2], {
    theme: contract.palette,
    brandLabel: contract.brandLabel,
    sections: [
      { name: '封面', slideIndices: [0] },
      { name: '核心策略', slideIndices: [1] },
    ],
  });

  const zip = await readZip(pptxBytes);
  // Media deduplication: identical hero.png across 2 slides stored once in ppt/media/
  const mediaEntries = [...zip.keys()].filter((k) => k.startsWith('ppt/media/'));
  assert.equal(mediaEntries.length, 1, `expected 1 deduped media file, got ${mediaEntries.length}`);

  // Shared slideLayout2.xml with dynamic slidenum field
  const layout2Xml = decode(zip.get('ppt/slideLayouts/slideLayout2.xml'));
  assert.ok(layout2Xml.includes('type="slidenum"'), 'slideLayout2.xml must contain dynamic slidenum field');
  assert.ok(layout2Xml.includes('YUANMOU 2026'), 'slideLayout2.xml must embed brandLabel');

  // Native PowerPoint sections (<p14:sectionLst>)
  const presXml = decode(zip.get('ppt/presentation.xml'));
  assert.ok(presXml.includes('p14:sectionLst'), 'presentation.xml must contain p14:sectionLst');
  assert.ok(presXml.includes('核心策略'));

  // docProps/app.xml present with correct Slides count
  const appXml = decode(zip.get('docProps/app.xml'));
  assert.ok(appXml.includes('<Slides>2</Slides>'));
});

test('v2.1 Mechanism 3: Zero-file frozen mount preserves untouched slides byte-for-byte across checkout/insert/move/remove', async () => {
  const contract = makeBaseContract();
  const fontRegistry = new FontRegistry();
  const slides = [1, 2, 3].map((idx) => ({
    schemaVersion: '2.1',
    slideIndex: idx,
    nodes: [
      {
        id: `title_${idx}`,
        type: 'textbox',
        rect: { x: 64, y: 60, w: 900, h: 54 },
        paragraphs: [{ runs: [{ text: `原始第 ${idx} 页标题`, fontSize: 26, bold: true, color: '#0F172A' }] }],
      },
    ],
  }));

  const resolvedDeck = resolveDeckToSceneGraph({ contract, slides, fontRegistry });
  const basePptx = await compileSceneGraphToPptx(resolvedDeck);
  const baseZip = await readZip(basePptx);
  const origSlide1Bytes = baseZip.get('ppt/slides/slide1.xml');
  const origSlide3Bytes = baseZip.get('ppt/slides/slide3.xml');

  const mounted = await mountPptxToCapsules(basePptx);
  assert.equal(mounted.slideOrder.length, 3);
  assert.equal(mounted.canvas.proportionalWidthPx, 1280);

  // Checkout slide 2 & patch text without touching slide 1 or slide 3
  const co = checkoutMountedSlide(mounted, 2);
  assert.equal(co.slideIndex, 2);
  assert.ok(co.textAnchors.length >= 1);
  await applyCheckedOutSlidePatch(mounted, co.pageId, {
    textPatches: [{ targetId: co.textAnchors[0].name, paragraphs: ['精修后的第 2 页标题'] }],
  });

  // Insert a new slide after slide 2
  const newSlideResolved = resolveDeckToSceneGraph({
    contract,
    slides: [{
      schemaVersion: '2.1',
      slideIndex: 1,
      nodes: [{ id: 'ins_t', type: 'textbox', rect: { x: 64, y: 60, w: 900, h: 54 }, paragraphs: [{ runs: [{ text: '新增插入页', fontSize: 26, bold: true, color: '#0F172A' }] }] }],
    }],
    fontRegistry,
  }).slides[0];

  const ins = await insertSlideIntoMountedPackage(mounted, {
    afterPageId: co.pageId,
    resolvedSlide: newSlideResolved,
  });
  assert.equal(mounted.slideOrder.length, 4);
  assert.ok(ins.pageId);

  // Move inserted slide to position 1
  moveSlideInMountedPackage(mounted, ins.pageId, 1);
  assert.equal(mounted.slideOrder[0].pageId, ins.pageId);

  // Remove original slide 3 and pack with GC
  const orig3PageId = mounted.slideOrder.find((s) => s.slidePart === 'ppt/slides/slide3.xml').pageId;
  removeSlideFromMountedPackage(mounted, orig3PageId);
  assert.equal(mounted.slideOrder.length, 3);

  const packed = await packMountedPackage(mounted, { runGc: true });
  const outZip = await readZip(packed.pptxBytes);

  // Untouched slide1.xml must be 100% byte-identical!
  assert.deepEqual(outZip.get('ppt/slides/slide1.xml'), origSlide1Bytes);
  assert.ok(decode(outZip.get('ppt/slides/slide2.xml')).includes('精修后的第 2 页标题'));
  assert.ok(!outZip.has('ppt/slides/slide3.xml'), 'removed slide3.xml must be garbage-collected');
  assert.ok(origSlide3Bytes.byteLength > 0);
});

test('v2.1 Mechanism 4: Surgery engine supports rich-text runs patching, auto-created notesSlide & chart+xlsx deep-copy', async () => {
  const contract = makeBaseContract();
  const fontRegistry = new FontRegistry();
  const resolvedDeck = resolveDeckToSceneGraph({
    contract,
    slides: [
      {
        schemaVersion: '2.1',
        slideIndex: 1,
        nodes: [
          { id: 'headline', type: 'textbox', rect: { x: 64, y: 60, w: 900, h: 54 }, paragraphs: [{ runs: [{ text: '初始标题', fontSize: 26, bold: true, color: '#0F172A' }] }] },
          {
            id: 'rev_chart',
            type: 'chart',
            chartType: 'bar',
            rect: { x: 64, y: 150, w: 640, h: 360 },
            categories: ['Q1', 'Q2'],
            series: [{ name: 'GMV', values: [100, 180] }],
          },
        ],
      },
    ],
    fontRegistry,
  });
  const basePptx = await compileSceneGraphToPptx(resolvedDeck);

  // Select [1, 1] (duplicate slide with chart+xlsx), patch rich-text runs, and auto-create notesSlide
  const res = await applySurgeryPlan(basePptx, {
    selectSlides: [1, 1],
    textPatches: [
      {
        slideIndex: 1,
        targetId: 'headline',
        paragraphs: [
          {
            runs: [
              { text: '重点指标：', bold: true, color: '#FF2442' },
              { text: '同比提升 180%', bold: false, color: '#0F172A' },
            ],
          },
        ],
      },
    ],
    notesPatches: [
      { slideIndex: 1, notes: '自动创建的演讲者备注内容' },
    ],
  });

  const outZip = await readZip(res.pptxBytes);
  const s1Xml = decode(outZip.get('ppt/slides/slide1.xml'));
  assert.ok(s1Xml.includes('重点指标：') && s1Xml.includes('同比提升 180%'));
  assert.ok(s1Xml.includes('FF2442'));

  // Auto-created notesSlide1.xml
  const notes1 = [...outZip.keys()].find((k) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(k));
  assert.ok(notes1, 'notesSlide must be auto-created when absent');
  assert.ok(decode(outZip.get(notes1)).includes('自动创建的演讲者备注内容'));

  // Deep-copied chart+xlsx: duplicating slide 1 must produce 2 independent chart XMLs & 2 xlsx files
  const chartXmls = [...outZip.keys()].filter((k) => /^ppt\/charts\/chart\d+\.xml$/.test(k));
  const xlsxFiles = [...outZip.keys()].filter((k) => /^ppt\/embeddings\/.*\.xlsx$/.test(k));
  assert.equal(chartXmls.length, 2, `expected 2 deep-copied charts, got ${chartXmls.length}`);
  assert.equal(xlsxFiles.length, 2, `expected 2 deep-copied xlsx workbooks, got ${xlsxFiles.length}`);
});
