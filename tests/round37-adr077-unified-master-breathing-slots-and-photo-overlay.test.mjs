import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';
import {
  isTrivialPageNumberOrMark,
  normalizePdfSlideIrToSkeleton,
  parseCairoSvgToSlideIr,
} from '../packages/pptx-cli/src/pdf/vector-extractor.mjs';
import {
  applyContentMasterToForeignSlide,
  buildRawNodeManifest,
  evaluateSkeletonIntegrity,
  expandTextboxesBreathingRoom,
  extractContentMasterProfile,
} from '../packages/pptx-cli/src/shared/skeleton-integrity.mjs';
import { extractBrandTokensFromDeckNames } from '../packages/pptx-cli/src/shared/governance-rules.mjs';
import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runLockLayout } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runPlanCopyBatches } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import {
  bindDataToLayout,
  compileSlideCapsule,
  extractPptxSlideToLayoutIr,
  linkCapsulesWithMasterTemplate,
  parseXml,
  readZip,
  resolveDeckToSceneGraph,
  utf8Decode,
  utf8Encode,
  writeZip,
} from '../packages/pptx-core/index.mjs';

function makePhotoPngBytes(w, h) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      // Rich high-frequency multi-hue photographic texture (>=16 color buckets & local texture)
      const r = (x * 17 + y * 31 + ((x ^ y) * 13)) & 255;
      const g = (x * 29 + y * 11 + ((x * y) & 127)) & 255;
      const b = (180 + x * 7 - y * 19) & 255;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = 255;
    }
  }
  return encodePng(w, h, rgba);
}

function makeMaskPngBase64(w, h, r, g, b, a) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h * 4; i += 4) {
    rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
  }
  return `data:image/png;base64,${Buffer.from(encodePng(w, h, rgba)).toString('base64')}`;
}

test('ADR-077 (1): PDF logical textbox coalescing (interior dug-out spans, inline enumerations, lead-colon hanging indents) NEVER fuses adjacent colored pills, strips WeChat watermarks, and expands breathing width safely', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-adr077-text-'));
  try {
    // Two adjacent colored pill badges [甜美] (x=60..116) and [颜值] (x=126..182) — only 10px apart, MUST NOT merge!
    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1280pt" height="720pt" viewBox="0 0 1280 720">
  <rect x="0" y="0" width="1280" height="720" fill="#FFFFFF"/>
  <rect x="60" y="130" width="56" height="36" rx="8" ry="8" fill="#EF4444"/>
  <rect x="126" y="130" width="56" height="36" rx="8" ry="8" fill="#10B981"/>
</svg>`;

    const htmlPage = {
      pageIndex: 1,
      width: 1280,
      height: 720,
      spans: [
        // 7-char ink-tight top header title (w=306px, plenty of empty whitespace to its right!)
        { xMin: 96, yMin: 28, xMax: 402, yMax: 70, width: 306, height: 42, fontSizeRaw: 32, color: '#1E293B', bold: true, text: '本品牌站内洞察', runs: [{ text: '本品牌站内洞察', bold: true, color: '#1E293B' }] },
        // Third-party WeChat aggregator promo watermark (P44 live case) -> MUST be stripped!
        { xMin: 96, yMin: 78, xMax: 420, yMax: 94, width: 324, height: 16, fontSizeRaw: 9, color: '#94A3B8', bold: false, text: '更多方案资料关注微信公众号：何策网', runs: [{ text: '更多方案资料关注微信公众号：何策网', color: '#94A3B8' }] },
        // Two adjacent pill labels on separate colored rects -> MUST stay 2 separate slots!
        { xMin: 70, yMin: 138, xMax: 106, yMax: 158, width: 36, height: 20, fontSizeRaw: 12, color: '#FFFFFF', bold: true, text: '甜美', runs: [{ text: '甜美', bold: true, color: '#FFFFFF' }] },
        { xMin: 136, yMin: 138, xMax: 172, yMax: 158, width: 36, height: 20, fontSizeRaw: 12, color: '#FFFFFF', bold: true, text: '颜值', runs: [{ text: '颜值', bold: true, color: '#FFFFFF' }] },
        // P20-style interior dug-out span: "引领   号电动车消费新风尚" + embedded "9" inside the gap
        { xMin: 96, yMin: 220, xMax: 410, yMax: 248, width: 314, height: 28, fontSizeRaw: 15, color: '#0F172A', bold: false, text: '引领   号电动车消费新风尚', runs: [{ text: '引领   号电动车消费新风尚', color: '#0F172A' }] },
        { xMin: 142, yMin: 220, xMax: 158, yMax: 248, width: 16, height: 28, fontSizeRaw: 16, color: '#DC2626', bold: true, text: '9', runs: [{ text: '9', bold: true, color: '#DC2626' }] },
        // P20-style split inline enumeration: "CPC" + "、组件、CID" + "、小红盟、舆情"
        { xMin: 96, yMin: 280, xMax: 140, yMax: 304, width: 44, height: 24, fontSizeRaw: 14, color: '#0F172A', bold: true, text: 'CPC', runs: [{ text: 'CPC', bold: true, color: '#0F172A' }] },
        { xMin: 146, yMin: 280, xMax: 256, yMax: 304, width: 110, height: 24, fontSizeRaw: 14, color: '#0F172A', bold: false, text: '、组件、CID', runs: [{ text: '、组件、CID', color: '#0F172A' }] },
        { xMin: 262, yMin: 280, xMax: 386, yMax: 304, width: 124, height: 24, fontSizeRaw: 14, color: '#0F172A', bold: false, text: '、小红盟、舆情', runs: [{ text: '、小红盟、舆情', color: '#0F172A' }] },
        // P17-style lead-colon hanging indent where "主 / 题" wrapped onto line 2 with 68px hanging indent!
        { xMin: 96, yMin: 360, xMax: 160, yMax: 384, width: 64, height: 24, fontSizeRaw: 13, color: '#2563EB', bold: true, text: '解决思路：', runs: [{ text: '解决思路：', bold: true, color: '#2563EB' }] },
        { xMin: 164, yMin: 360, xMax: 470, yMax: 384, width: 306, height: 24, fontSizeRaw: 13, color: '#334155', bold: false, text: '扬长避短颜值先行+品牌营销主', runs: [{ text: '扬长避短颜值先行+品牌营销主', color: '#334155' }] },
        { xMin: 164, yMin: 390, xMax: 490, yMax: 414, width: 326, height: 24, fontSizeRaw: 13, color: '#334155', bold: false, text: '题引导+科普测评突出差异化', runs: [{ text: '题引导+科普测评突出差异化', color: '#334155' }] },
      ],
    };

    assert.equal(isTrivialPageNumberOrMark('更多方案资料关注微信公众号：何策网'), true);

    const converted = parseCairoSvgToSlideIr(svg, {
      pageId: 'P17',
      htmlPage,
      assetsOutDir: path.join(tmp, 'assets'),
    });
    const norm = normalizePdfSlideIrToSkeleton(converted, {
      pageId: 'P17',
      pageType: 'content',
      recolorAccent: true,
      targetPalette: { accent1: '#132B78', accent2: '#0EA5E9', bg: '#FFFFFF' },
    });
    assert.equal(norm.ok, true);

    const origTexts = norm.referenceSlots.map((s) => s.origText);
    // 1) WeChat promo watermark stripped completely
    assert.equal(origTexts.some((t) => t.includes('何策网')), false, 'Third-party WeChat watermark must be stripped');
    // 2) Adjacent pills on separate colored rects stayed separate!
    assert.ok(origTexts.includes('甜美'), 'Pill 1 must stay independent');
    assert.ok(origTexts.includes('颜值'), 'Pill 2 must stay independent');
    // 3) Dug-out "9" spliced back into single line!
    assert.ok(origTexts.some((t) => t.includes('引领') && t.includes('9') && t.includes('号电动车消费新风尚')), `Expected dug-out 9 spliced into 1 slot, got: ${JSON.stringify(origTexts)}`);
    assert.equal(origTexts.includes('9'), false, 'Orphan 1-char slot "9" must not remain separate');
    // 4) Inline enumeration merged into 1 slot!
    assert.ok(origTexts.some((t) => t.includes('CPC') && t.includes('组件') && t.includes('小红盟')), `Expected CPC enumeration merged, got: ${JSON.stringify(origTexts)}`);
    // 5) Hanging-indent wrapped sentence ("...营销主" + "题引导...") merged into 1 slot with inline highlight style!
    const mergedParaSlot = norm.referenceSlots.find((s) => s.origText.includes('品牌营销主题引导'));
    assert.ok(mergedParaSlot, `Expected wrapped "主题" merged into 1 paragraph, got: ${JSON.stringify(origTexts)}`);
    const mergedNode = norm.layout.nodes.find((n) => n.slot === mergedParaSlot.slot);
    assert.ok(mergedNode?.inlineStyles?.hl, 'Merged multi-color lead-colon textbox should preserve inlineStyles.hl');

    // 6) Top 7-char title expanded from tight 306px ink box to >=700px breathing width, while pill boxes stayed <=56px inside their pills!
    const titleNode = norm.layout.nodes.find((n) => n.slot === 'title');
    assert.ok(titleNode.rect.w >= 700, `Top header title width (${titleNode.rect.w}) should expand into open right whitespace`);
    const pillSlot = norm.referenceSlots.find((s) => s.origText === '甜美');
    const pillNode = norm.layout.nodes.find((n) => n.slot === pillSlot.slot);
    assert.ok(pillNode.rect.w <= 56, `Pill textbox (${pillNode.rect.w}) must stay bounded inside its 56px colored pill`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-077 (2): photographic multi-layer backdrop splits into unshifted replaceable bg_img + locked translucent overlay, and decor_pic_* is excluded from isRequiredImage', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-adr077-photo-'));
  try {
    const photoBytes = makePhotoPngBytes(240, 160);
    const photoHref = `data:image/png;base64,${Buffer.from(photoBytes).toString('base64')}`;
    const darkMaskHref = makeMaskPngBase64(64, 36, 10, 20, 45, 140);
    const tinyLogoHref = makeMaskPngBase64(24, 24, 220, 30, 30, 255);

    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1280pt" height="720pt" viewBox="0 0 1280 720">
  <image x="0" y="0" width="1280" height="720" xlink:href="${photoHref}"/>
  <image x="0" y="0" width="1280" height="720" xlink:href="${darkMaskHref}"/>
  <image x="1190" y="24" width="48" height="32" xlink:href="${tinyLogoHref}"/>
</svg>`;
    const textPage = {
      width: 1280,
      height: 720,
      blocks: [{ lines: [{ xMin: 320, yMin: 160, xMax: 960, yMax: 210, text: '稳住年轻感 · 日夜分时紧塑' }] }],
    };

    const converted = parseCairoSvgToSlideIr(svg, {
      pageId: 'P20',
      textPage,
      assetsOutDir: path.join(tmp, 'raw'),
    });
    const norm = normalizePdfSlideIrToSkeleton(converted, {
      pageId: 'P20',
      pageType: 'content',
      recolorAccent: true,
      targetPalette: { accent1: '#132B78', bg: '#FFFFFF' },
    });
    assert.equal(norm.ok, true);
    // Real photo MUST NOT be hue-shifted into purple/blue!
    assert.equal(norm.report.backdropHueShifted, false);
    assert.equal(norm.report.backdrops[0].isPhotographic, true);
    assert.equal(norm.report.backdrops[0].replaceableSlot, 'bg_img');

    const bgNode = norm.layout.nodes.find((n) => n.isBackdrop === true);
    const ovNode = norm.layout.nodes.find((n) => String(n.id || '').startsWith('decor_overlay_'));
    const tinyDecor = norm.layout.nodes.find((n) => String(n.id || '').startsWith('decor_pic_'));
    assert.equal(bgNode.slot, 'bg_img');
    assert.equal(bgNode.optional, true);
    assert.ok(ovNode, 'Translucent overlay must be preserved as separate locked layer above bg_img');
    assert.ok(tinyDecor, 'Tiny corner ornament extracted as decor_pic_*');

    // 1) If M4 omits bg_img in data.json, bindDataToLayout preserves default backdrop src cleanly!
    const boundDefault = bindDataToLayout(norm.layout, { slots: { title: '星曜日夜分时抗衰新主张' } });
    assert.ok(boundDefault.nodes.some((n) => n.isBackdrop === true && n.src === bgNode.src), 'Default backdrop must survive when bg_img is omitted');

    // 2) If M4 provides a client hero photo for bg_img, bindDataToLayout swaps bg_img while keeping overlay!
    const boundSwapped = bindDataToLayout(norm.layout, { slots: { title: '星曜日夜分时抗衰新主张', bg_img: '/client/lumistar_kv.jpg' } });
    const swappedBg = boundSwapped.nodes.find((n) => n.isBackdrop === true);
    assert.equal(swappedBg.id, bgNode.id);
    assert.ok(boundSwapped.nodes.some((n) => n.id === ovNode.id), 'Translucent overlay stays locked above swapped client photo');

    // 3) Removing tiny corner decor_pic_* does NOT trip REQUIRED_IMAGE_SLOT_TAMPERED!
    const manifest = buildRawNodeManifest(norm.layout.nodes);
    assert.equal(manifest.find((m) => m.id === tinyDecor.id)?.isRequiredImage, false);
    const cleanedCornerLayout = {
      ...norm.layout,
      nodes: norm.layout.nodes.filter((n) => n.id !== tinyDecor.id),
    };
    const integ = evaluateSkeletonIntegrity(cleanedCornerLayout, {
      ok: true,
      sourceFormat: 'pdf',
      nodeCount: norm.layout.nodes.length,
      imageSlotCount: 0,
      rawNodeManifest: manifest,
    }, { pageType: 'content', metaImageSlotsCount: 0 });
    assert.equal(integ.ok, true, `Removing decor_pic_* corner logo must not trip skeleton gate: ${integ.reasons.join('; ')}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-077 (3): native .pptx dual sub-masters (blank layout vs photo-overlay layout) preserve per-slide slideLayoutN.xml, and foreign donor content slides snap onto anchor Content Master', async () => {
  // Build a minimal 2-layout .pptx where slide 1 uses slideLayout2 (blank light) and slide 2 uses slideLayout5 (photo mood)
  const files = new Map();
  files.set('_rels/.rels', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`));
  files.set('[Content_Types].xml', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout5.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
</Types>`));
  files.set('ppt/presentation.xml', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`));
  files.set('ppt/_rels/presentation.xml.rels', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>`));
  files.set('ppt/slideMasters/slideMaster1.xml', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
</p:sldMaster>`));
  files.set('ppt/slideMasters/_rels/slideMaster1.xml.rels', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`));
  for (const lIdx of [2, 5]) {
    files.set(`ppt/slideLayouts/slideLayout${lIdx}.xml`, utf8Encode(`<?xml version="1.0" encoding="UTF-8"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>`));
    files.set(`ppt/slideLayouts/_rels/slideLayout${lIdx}.xml.rels`, utf8Encode(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`));
  }
  const makeSlideXml = (txt) => `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
    <p:sp>
      <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="914400" y="457200"/><a:ext cx="8000000" cy="600000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="2400" b="1"/><a:t>${txt}</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;
  files.set('ppt/slides/slide1.xml', utf8Encode(makeSlideXml('常规空白底内页')));
  files.set('ppt/slides/_rels/slide1.xml.rels', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout2.xml"/></Relationships>`));
  files.set('ppt/slides/slide2.xml', utf8Encode(makeSlideXml('满版叠图氛围Slogan页')));
  files.set('ppt/slides/_rels/slide2.xml.rels', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout5.xml"/></Relationships>`));

  const masterBytes = await writeZip(files);
  const ext1 = await extractPptxSlideToLayoutIr(masterBytes, { slideIndex: 1, pageId: 'P05', pageType: 'content' });
  const ext2 = await extractPptxSlideToLayoutIr(masterBytes, { slideIndex: 2, pageId: 'P20', pageType: 'content' });
  assert.equal(ext1.layout.sourceSlideLayoutIndex, 2);
  assert.equal(ext2.layout.sourceSlideLayoutIndex, 5);

  const s1Bound = bindDataToLayout(ext1.layout, { slots: { title: '星曜常规洞察页' } });
  const s2Bound = bindDataToLayout(ext2.layout, { slots: { title: '星曜大字宣言页' } });
  const resolved = resolveDeckToSceneGraph({
    contract: { schemaVersion: '2.3', canvas: { widthPx: 1280, heightPx: 720 } },
    slides: [s1Bound, s2Bound],
  });
  const cap1 = await compileSlideCapsule(resolved.slides[0], { pageId: 'P05' });
  const cap2 = await compileSlideCapsule(resolved.slides[1], { pageId: 'P20' });
  const linkedRes = await linkCapsulesWithMasterTemplate([cap1, cap2], masterBytes, {
    masterTemplate: { contentLayoutIndex: 2 },
  });
  const outZip = await readZip(linkedRes.pptxBytes || linkedRes);
  const rel1 = utf8Decode(outZip.get('ppt/slides/_rels/slide1.xml.rels'));
  const rel2 = utf8Decode(outZip.get('ppt/slides/_rels/slide2.xml.rels'));
  assert.match(rel1, /slideLayout2\.xml/);
  assert.match(rel2, /slideLayout5\.xml/, 'Slide 2 must keep its own slideLayout5 sub-master rather than collapsing onto contentLayoutIndex=2');

  // Test Content-Master alignment on foreign donor slide (P45-50 misalignment fix)
  const anchorReadingLayout = {
    pageId: 'P05',
    pageType: 'content',
    background: '#F4F8FC',
    nodes: [
      { id: 'hdr_bar', type: 'shape', preset: 'rect', fill: '#132B78', rect: { x: 48, y: 34, w: 8, h: 38 } },
      { id: 't_main', type: 'textbox', slot: 'title', rect: { x: 68, y: 28, w: 780, h: 48 }, paragraphs: [{ align: 'left', runs: [{ text: '', fontSize: 28, bold: true, color: '#132B78' }] }] },
      { id: 'b1', type: 'textbox', slot: 'slot_01', rect: { x: 68, y: 140, w: 500, h: 100 }, paragraphs: [{ align: 'left', runs: [{ text: '', fontSize: 14, color: '#1E293B' }] }] },
      { id: 'b2', type: 'textbox', slot: 'slot_02', rect: { x: 620, y: 140, w: 500, h: 100 }, paragraphs: [{ align: 'left', runs: [{ text: '', fontSize: 14, color: '#1E293B' }] }] },
    ],
  };
  const masterProf = extractContentMasterProfile(anchorReadingLayout);
  assert.ok(masterProf);

  const foreignDonorLayout = {
    pageId: 'P45',
    pageType: 'content',
    background: '#FFF5F5',
    nodes: [
      { id: 'foreign_bg', type: 'image', isBackdrop: true, src: 'extracted_media/backdrop_01.png', rect: { x: 0, y: 0, w: 1280, h: 720 } },
      { id: 'foreign_pink_hdr', type: 'shape', preset: 'rect', fill: '#FF2442', rect: { x: 0, y: 0, w: 1280, h: 86 } },
      { id: 'ft', type: 'textbox', slot: 'title', rect: { x: 420, y: 44, w: 440, h: 42 }, paragraphs: [{ align: 'center', runs: [{ text: '', fontSize: 22, bold: true, color: '#FFFFFF' }] }] },
      { id: 'f_card1', type: 'shape', preset: 'roundRect', fill: '#FFFFFF', rect: { x: 68, y: 140, w: 540, h: 480 } },
      { id: 'f_txt1', type: 'textbox', slot: 'slot_01', rect: { x: 88, y: 168, w: 500, h: 80 }, paragraphs: [{ align: 'left', runs: [{ text: '', fontSize: 14, color: '#1E293B' }] }] },
      { id: 'f_txt2', type: 'textbox', slot: 'slot_02', rect: { x: 88, y: 270, w: 500, h: 80 }, paragraphs: [{ align: 'left', runs: [{ text: '', fontSize: 14, color: '#1E293B' }] }] },
      { id: 'f_txt3', type: 'textbox', slot: 'slot_03', rect: { x: 88, y: 370, w: 500, h: 80 }, paragraphs: [{ align: 'left', runs: [{ text: '', fontSize: 14, color: '#1E293B' }] }] },
    ],
  };
  const unified = applyContentMasterToForeignSlide(foreignDonorLayout, masterProf);
  assert.equal(unified.applied, true);
  assert.equal(unified.layout.background, '#F4F8FC');
  assert.equal(unified.layout.nodes.some((n) => n.id === 'foreign_bg' || n.id === 'foreign_pink_hdr'), false);
  const snappedTitle = unified.layout.nodes.find((n) => n.slot === 'title');
  assert.deepEqual(snappedTitle.rect, masterProf.titleRect);
  assert.equal(snappedTitle.paragraphs[0].align, 'left');
  assert.equal(snappedTitle.paragraphs[0].runs[0].color, '#132B78');
});

test('ADR-077 (4): M1 flags content-duty mismatch on rewritten collage IDs, M2 keeps 1-star watermarked & 2-star slogan mother slides while pinning mother shell #1 and harvesting all donor brand tokens, and M4 receives pos+style+origText', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-adr077-m124-'));
  try {
    // 1) Brand token extractor catches multi-donor template brand names while excluding client brand
    const brandTokens = extractBrandTokensFromDeckNames([
      '2024奥伊澜矿泉水品牌小红书营销推广案.pdf',
      '时代飞鹰&八马茶业京东电商平台内容营销方案.pdf',
      '2024-2025比亚迪海洋系列新媒体官方账号年度直播运营方案.pptx',
      '2022jakemans年度营销规划方案.pdf',
    ], { excludeCorpus: '星曜紧塑日夜精华 LUMISTAR' });
    assert.ok(brandTokens.includes('奥伊澜'));
    assert.ok(brandTokens.includes('八马'));
    assert.ok(brandTokens.includes('比亚迪'));
    assert.ok(brandTokens.includes('jakemans'));

    // 2) M1 validate-plan warns BORROWED_CONTENT_DUTY_MISMATCH when P15 rewrites a 16-image collage ID into a 0-image matrix_grid topic
    const badPlanPath = path.join(tmp, 'bad_pages.json');
    fs.writeFileSync(badPlanPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      pages: [
        {
          pageId: 'P15',
          slideIndex: 1,
          pageType: 'content',
          pageRole: '洞察诊断',
          archetype: 'matrix_grid',
          title: '品牌底盘与科研实力盘点',
          imageSlotsNeeded: 0,
          onSlideNodes: ['科研实力盘点一', '原料供应链壁垒二'],
          topology: { nodeCount: 2, weightMode: 'balanced', verticalLayers: 2, usesTable: false },
          borrowedFrom: {
            deckHash: '7655772a4a5d',
            contentPageId: 'CP_c9316fd160045204049e',
            physicalPage: 14,
            sourcePageRole: '洞察诊断',
            sourceArchetype: 'evidence_showcase',
            sourceImageSlots: 16,
            borrowMode: 'frame_and_logic',
          },
        },
      ],
    }, null, 2));
    // Test with >=12 pages inheritance active
    const fullPages = Array.from({ length: 12 }, (_, idx) => ({
      pageId: `P${String(idx + 1).padStart(2, '0')}`,
      slideIndex: idx + 1,
      section: '核心洞察',
      pageType: idx === 0 ? 'cover' : (idx === 11 ? 'ending' : 'content'),
      pageRole: '洞察诊断',
      archetype: 'matrix_grid',
      title: `测试命题 ${idx + 1}`,
      imageSlotsNeeded: 0,
      onSlideNodes: ['核心结论事实'],
      topology: { nodeCount: 2, weightMode: 'balanced', verticalLayers: 1, usesTable: false },
      ...(idx >= 1 && idx <= 10 ? {
        borrowedFrom: {
          deckHash: '7655772a4a5d',
          contentPageId: `CP_m_${idx}`,
          physicalPage: idx + 1,
          sourcePageRole: '洞察诊断',
          sourceArchetype: idx === 1 ? 'evidence_showcase' : 'matrix_grid',
          sourceImageSlots: idx === 1 ? 16 : 0,
          borrowMode: 'frame_and_logic',
        },
      } : {}),
    }));
    fs.writeFileSync(badPlanPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      borrowedDecks: [
        { deckHash: '7655772a4a5d', fileName: '2024九号电动车小红书规划案.pdf' },
        { deckHash: 'aaaa1111bbbb', fileName: '参考二.pdf' },
        { deckHash: 'cccc2222dddd', fileName: '参考三.pdf' },
      ],
      structurePlan: {
        mode: 'whole_deck',
        backboneDeckHash: '7655772a4a5d',
        narrativeArc: ['破题到收口主线'],
        chapters: [{ section: '核心洞察', sourceDeckHash: '7655772a4a5d', sourceChapter: 'P2-P11', adaptation: '适配客户' }],
      },
      pages: fullPages,
    }, null, 2));
    const vRes = runValidatePlan({ planPath: badPlanPath });
    assert.ok(vRes.warnings.some((w) => w.includes('BORROWED_CONTENT_DUTY_MISMATCH') && w.includes('P02')));

    // 3) M2 search-shells pins mother deck shell #1, and batch-search --lock-borrowed preserves BOTH 2-star Slogan slide AND 1-star watermarked funnel slide!
    const dbPath = path.join(tmp, 'm2.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        file_name TEXT,
        physical_page INTEGER,
        page_type TEXT,
        page_status TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        raw_title TEXT,
        logic TEXT,
        archetype TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        tone_chrome TEXT,
        background TEXT,
        visual_traits TEXT,
        diagram_family TEXT,
        text_slots INTEGER,
        image_slots INTEGER,
        aesthetic_tier INTEGER,
        transferability INTEGER,
        capacity_tier TEXT,
        search_text TEXT,
        preview_locator TEXT,
        preview_status TEXT
      );
    `);
    const ins = db.prepare(`INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const motherHash = '7655772a4a5d00007655772a4a5d00007655772a4a5d00007655772a4a5d0000';
    const otherHash = '9999888877776666999988887777666699998888777766669999888877776666';
    ins.run('M_cov', motherHash, '2024薇诺娜小红书年度策略规划案.pdf', 1, '封面', '正常', '封面', '种草', '年度规划', null, 'hero_statement', '封面', '浅灰', 'light:blue', '#F4F8FC', '简洁', null, 2, 0, 3, 4, 'compact', '封面 种草', 'p/mc.png', 'ok');
    ins.run('M_sec', motherHash, '2024薇诺娜小红书年度策略规划案.pdf', 4, '章节页', '正常', '章节', '种草', '第一部分', null, 'section_divider', '章节', '浅灰', 'light:blue', '#F4F8FC', '简洁', null, 2, 0, 3, 4, 'compact', '章节 种草', 'p/ms.png', 'ok');
    ins.run('M_std', motherHash, '2024薇诺娜小红书年度策略规划案.pdf', 5, '正文页', '正常', '洞察诊断', '种草', '大盘趋势', 'parallel', 'matrix_grid', '三栏卡片', '浅灰', 'light:blue', '#F4F8FC', '规整', 'matrix', 6, 0, 4, 4, 'standard', '趋势 种草', 'p/m5.png', 'ok');
    ins.run('M_slogan_2star', motherHash, '2024薇诺娜小红书年度策略规划案.pdf', 19, '正文页', '正常', '策略规划', '种草', '核心主张金句', null, 'hero_statement', '深黑底几个大字宣言', '深黑', 'dark:blue', '#0F172A', '极简大字', null, 2, 0, 2, 1, 'compact', '主张 金句', 'p/m19.png', 'ok');
    ins.run('M_funnel_1star_wm', motherHash, '2024薇诺娜小红书年度策略规划案.pdf', 43, '正文页', '正常', '实操执行', '种草', 'FEEDS爆文测试漏斗', 'process', 'funnel_flow', '三层漏斗', '浅灰', 'light:blue', '#F4F8FC', '浅灰底、第三方公众号水印硬伤', 'funnel', 8, 0, 1, 5, 'standard', '漏斗 爆文', 'p/m43.png', 'ok');
    ins.run('M_end', motherHash, '2024薇诺娜小红书年度策略规划案.pdf', 60, '封底', '正常', '封底', '种草', 'THANKS', null, 'ending_thanks', '封底', '浅灰', 'light:blue', '#F4F8FC', '简洁', null, 1, 0, 3, 4, 'compact', '封底', 'p/me.png', 'ok');

    ins.run('O_cov', otherHash, '2024八马茶业京东营销方案.pdf', 1, '封面', '正常', '封面', '种草', '茶业营销', null, 'hero_statement', '高分封面', '浅蓝', 'light:blue', '#FFFFFF', '高定', null, 2, 0, 5, 5, 'compact', '封面 种草 科技蓝', 'p/oc.png', 'ok');
    ins.run('O_sec', otherHash, '2024八马茶业京东营销方案.pdf', 2, '章节页', '正常', '章节', '种草', '章节', null, 'section_divider', '高分章节', '浅蓝', 'light:blue', '#FFFFFF', '高定', null, 2, 0, 5, 5, 'compact', '章节 种草 科技蓝', 'p/os.png', 'ok');
    ins.run('O_body', otherHash, '2024八马茶业京东营销方案.pdf', 8, '正文页', '正常', '实操执行', '种草', '排期总表', 'parallel', 'comparison_table', '全宽排期表格', '浅蓝', 'light:blue', '#FFFFFF', '高定表格', 'matrix', 8, 0, 5, 5, 'tabular', '排期 预算 表格', 'p/ob.png', 'ok');
    ins.run('O_end', otherHash, '2024八马茶业京东营销方案.pdf', 20, '封底', '正常', '封底', '种草', 'THANKS', null, 'ending_thanks', '高分封底', '浅蓝', 'light:blue', '#FFFFFF', '高定', null, 1, 0, 5, 5, 'compact', '封底 科技蓝', 'p/oe.png', 'ok');
    db.close();

    const m2PlanPath = path.join(tmp, 'm2_pages.json');
    fs.writeFileSync(m2PlanPath, JSON.stringify({
      projectName: '星曜紧塑日夜精华',
      deckScenario: 'seeding',
      structurePlan: { mode: 'whole_deck', backboneDeckHash: motherHash.slice(0, 12) },
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '星曜全案' },
        { pageId: 'P20', slideIndex: 2, pageType: 'content', pageRole: '策略规划', archetype: 'hero_statement', title: '核心主张金句', borrowedFrom: { deckHash: motherHash.slice(0, 12), contentPageId: 'M_slogan_2star', borrowMode: 'frame_and_logic' } },
        { pageId: 'P44', slideIndex: 3, pageType: 'content', pageRole: '实操执行', archetype: 'funnel_flow', title: 'Feeds四步爆文漏斗', borrowedFrom: { deckHash: motherHash.slice(0, 12), contentPageId: 'M_funnel_1star_wm', borrowMode: 'frame_and_logic' } },
        { pageId: 'P52', slideIndex: 4, pageType: 'content', pageRole: '实操执行', archetype: 'comparison_table', title: '预算排期总表', topology: { usesTable: true } },
      ],
    }, null, 2));

    const shellsOut = path.join(tmp, 'shells.json');
    const shRes = await runProviderCli(['search-shells', '--db', dbPath, '--plan', m2PlanPath, '--style-query', '科技蓝', '--no-previews', '--out', shellsOut]);
    assert.equal(shRes.shells[0].deckHash, motherHash, 'Mother deck shell must be pinned at #1 for unified shell+content master');
    assert.equal(shRes.shells[0].isMotherDeckShell, true);

    const candOut = path.join(tmp, 'cand.json');
    const boardOut = path.join(tmp, 'board.html');
    const bRes = await runProviderCli(['batch-search', '--db', dbPath, '--plan', m2PlanPath, '--anchor-deck', motherHash.slice(0, 12), '--lock-borrowed', '--no-previews', '--out', candOut, '--board', boardOut]);
    assert.equal(bRes.borrowedLockedCount, 2, 'Both 2-star Slogan slide and 1-star watermarked funnel slide must stay locked!');

    const bpOut = path.join(tmp, 'bp.json');
    const bp = await runProviderCli(['build-blueprint', '--db', dbPath, '--plan', m2PlanPath, '--candidates', candOut, '--out', bpOut]);
    assert.equal(bp.contentMaster?.slideId, 'M_std');
    assert.equal(bp.slides.find((s) => s.pageId === 'P20')?.sameAsAnchorDeck, true);
    assert.equal(bp.slides.find((s) => s.pageId === 'P52')?.sameAsAnchorDeck, false);
    assert.ok(bp.deckSeed.templateForbiddenTerms.includes('薇诺娜'));
    assert.ok(bp.deckSeed.templateForbiddenTerms.includes('八马'));

    // 4) M4 plan-copy-batches forwards pos + style + origText + replaceableBackdropSlot
    const slideDir = path.join(tmp, 'slides', 'P20');
    fs.mkdirSync(path.join(slideDir, 'extracted_media'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'extracted_media'), { recursive: true });
    const dummyBgBytes = makePhotoPngBytes(32, 18);
    fs.writeFileSync(path.join(slideDir, 'extracted_media', 'backdrop_01.png'), dummyBgBytes);
    fs.writeFileSync(path.join(tmp, 'extracted_media', 'backdrop_01.png'), dummyBgBytes);
    const deckJsonPath = path.join(tmp, 'deck.json');
    fs.writeFileSync(deckJsonPath, JSON.stringify({
      schemaVersion: '2.3',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#0F172A', textPrimary: '#FFFFFF', accent1: '#38BDF8' },
      pageOrder: ['P20'],
      slides: [{ pageId: 'P20', slideIndex: 2, pageType: 'content' }],
    }, null, 2));
    const layPath = path.join(slideDir, 'layout.json');
    fs.writeFileSync(layPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P20',
      pageType: 'content',
      _provenance: 'pdf_vector',
      background: '#0F172A',
      nodes: [
        { id: 'bg1', type: 'image', role: 'decor', isBackdrop: true, allowFullBleed: true, slot: 'bg_img', optional: true, replaceableBackdrop: true, src: 'extracted_media/backdrop_01.png', rect: { x: 0, y: 0, w: 1280, h: 720 } },
        { id: 't1', type: 'textbox', slot: 'title', rect: { x: 340, y: 280, w: 600, h: 72 }, paragraphs: [{ align: 'center', runs: [{ text: '', fontSize: 40, bold: true, color: '#FFFFFF' }] }] },
      ],
    }, null, 2));
    fs.writeFileSync(path.join(slideDir, 'reference_slots.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P20',
      refTotalChars: 12,
      slots: [{ slot: 'title', nodeId: 't1', rect: { x: 340, y: 280, w: 600, h: 72 }, spatialZone: 'mid-center', fontSize: 40, fontWeight: 700, align: 'center', origCharCount: 12, origText: '9号电动车24年新品上市' }],
    }, null, 2));
    await runLockLayout({ contractPath: deckJsonPath, layoutPath: layPath, pageId: 'P20', renderPreview: false });

    const singlePlan = path.join(tmp, 'pages.json');
    fs.writeFileSync(singlePlan, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: 'seeding',
      pages: [{ pageId: 'P20', slideIndex: 1, pageType: 'content', title: '日夜分时新主张', onSlideNodes: ['借院线认知立双仓鲜活壁垒'] }],
    }, null, 2));
    const batchesRes = runPlanCopyBatches({ planPath: singlePlan });
    assert.equal(batchesRes.ok, true);
    const b01 = JSON.parse(fs.readFileSync(batchesRes.batches[0].batchPath, 'utf8'));
    const s0 = b01.slides[0];
    assert.equal(s0.replaceableBackdropSlot, 'bg_img');
    assert.match(s0.referenceSlots.title.pos, /mid-center/);
    assert.match(s0.referenceSlots.title.style, /40pt bold center/);
    assert.equal(s0.referenceSlots.title.origText, '9号电动车24年新品上市');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
