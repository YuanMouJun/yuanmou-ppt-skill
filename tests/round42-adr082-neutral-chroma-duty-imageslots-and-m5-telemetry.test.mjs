import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  extractPptxSlideToLayoutIr,
  isNeutralBlackWhiteGrayHex,
  remapChromaticColorPreservingLightness,
  utf8Encode,
  writeZip,
} from '../packages/pptx-core/index.mjs';
import { detectBorrowedDutyHijack } from '../packages/pptx-cli/src/shared/governance-rules.mjs';
import {
  buildMissingAssetsFulfillmentPlan,
  countLayoutForegroundImageSlots,
  countRenderedForegroundImages,
  evaluateMechanicalAuditBlockers,
} from '../packages/pptx-cli/src/shared/skeleton-integrity.mjs';
import { runValidatePlan } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runLockLayout } from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import { runQaAudit } from '../packages/pptx-cli/src/m5-qa/index.mjs';
import { buildMultiHueRecolorMapper } from '../packages/pptx-cli/src/pdf/vector-extractor.mjs';
import { encodePng, evaluateStage3aVisualFidelity } from '../packages/pptx-cli/src/vision/compare.mjs';

function makePngFile(outPath, w, h, fillFn) {
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fillFn(x, y);
      const i = (y * w + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = 255;
    }
  }
  fs.writeFileSync(outPath, encodePng(w, h, rgba));
}

test('ADR-082 (1): M1 Borrowed-Slide Content-Duty Conservation & Image-Slot Anti-Stripping', () => {
  // Hijacking KFS slide into 60ml Message House -> flagged
  const hijackKfs = detectBorrowedDutyHijack(
    {
      deckHash: '7655772a4a5d',
      contentPageId: 'CP_d29829c825c558c96e55',
      sourceTitle: '策略输出（除KFS策略外，互动场同样是辅助决策场域）',
      borrowMode: 'frame_and_logic',
    },
    {
      title: '核心货盘理念：60ml日夜双仓×皮肉骨三层结构性抗衰',
      coreMessage: '一套两支正常护肤，覆盖角质层至真皮层',
      onSlideNodes: ['皮相层：日用白瓶', '肉相层：夜用黑瓶', '骨相感：轮廓紧塑'],
    },
  );
  assert.equal(hijackKfs.hijacked, true);
  assert.equal(hijackKfs.ruleId, 'KFS');

  // Keeping KFS role intact -> passes
  const keepKfs = detectBorrowedDutyHijack(
    {
      deckHash: '7655772a4a5d',
      contentPageId: 'CP_d29829c825c558c96e55',
      sourceTitle: '策略输出（除KFS策略外，互动场同样是辅助决策场域）',
      borrowMode: 'frame_and_logic',
    },
    {
      title: '策略输出：除 KFS 策略外，互动场同样是功效精华辅助决策场域',
      coreMessage: '以 KFS + Comments 互动场推动抗衰决策闭环',
    },
  );
  assert.equal(keepKfs.hijacked, false);

  // Hijacking SKU selling-point breakdown into pure Nickname comparison -> flagged
  const hijackSku = detectBorrowedDutyHijack(
    {
      deckHash: '7655772a4a5d',
      contentPageId: 'CP_sku01',
      sourceTitle: '基础款低价款：A+系列、F系列、V系列',
      borrowMode: 'frame_and_logic',
    },
    {
      title: '新品 Nickname 三套比选与去医疗化视觉锤',
      coreMessage: '主推双曜瓶昵称记忆点',
    },
  );
  assert.equal(hijackSku.hijacked, true);
  assert.equal(hijackSku.ruleId, 'SKU_SELLING_POINT_VS_NICKNAME');

  // Adapting 小红盟 into full cross-channel Tmall/JD conversion closed-loop -> legitimate equivalence!
  const equivCross = detectBorrowedDutyHijack(
    {
      deckHash: '7655772a4a5d',
      contentPageId: 'CP_1f89b419a0f4b2420fd1',
      sourceTitle: '[2] 小红盟助力品牌转化',
      borrowMode: 'frame_and_logic',
    },
    {
      title: '[2] 站内外营销前后链打通与天猫官旗进店转化',
      coreMessage: '打通小红书种草与站外电商闭环归因',
    },
  );
  assert.equal(equivCross.hijacked, false);

  // Validate-plan warns on BORROWED_DUTY_HIJACKED and BORROWED_IMAGE_SLOTS_STRIPPED
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr082_m1_'));
  try {
    const pages = [];
    pages.push({ pageId: 'P01', slideIndex: 1, section: '封面', pageType: 'cover', title: '测试提案', onSlideNodes: ['副标题'] });
    pages.push({ pageId: 'P02', slideIndex: 2, section: '目录', pageType: 'agenda', title: '目录', onSlideNodes: ['01 洞察', '02 策略'] });
    for (let i = 3; i <= 13; i++) {
      const pid = `P${String(i).padStart(2, '0')}`;
      pages.push({
        pageId: pid,
        slideIndex: i,
        section: i <= 7 ? '01 洞察' : '02 策略',
        pageType: 'content',
        pageRole: i <= 7 ? '洞察诊断' : '策略规划',
        archetype: 'process_pipeline',
        diagramFamily: 'flow',
        logicType: 'process',
        keywords: ['测试', '策略', '精华'],
        title: i === 8 ? '核心货盘理念：60ml日夜双仓皮肉骨' : `常规策略第${i}页：保持KFS种草打法`,
        coreMessage: '核心结论清晰',
        hardEntities: ['60ml'],
        onSlideNodes: ['要点一：事实支撑', '要点二：动作落地'],
        topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 1, usesTable: false },
        imageSlotsNeeded: i === 9 ? 0 : 2,
        borrowedFrom: {
          deckHash: '7655772a4a5d',
          contentPageId: `CP_test_${i}`,
          physicalPage: i,
          sourceTitle: i === 8 ? '策略输出（除KFS策略外，互动场同样是辅助决策场域）' : `人群匹配笔记页${i}`,
          sourcePageRole: i <= 7 ? '洞察诊断' : '策略规划',
          sourceImageSlots: i === 9 ? 6 : 2,
          borrowMode: 'frame_and_logic',
        },
      });
    }
    pages.push({ pageId: 'P14', slideIndex: 14, section: '收官', pageType: 'ending', title: 'THANKS', onSlideNodes: ['感谢聆听'] });

    const planPath = path.join(tmp, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      metricsLedger: { '总预算': '900万' },
      borrowedDecks: [
        { deckHash: '7655772a4a5d', fileName: '参考案A.pdf' },
        { deckHash: 'f1bb4e1987d7', fileName: '参考案B.pdf' },
        { deckHash: '3be245aa2a72', fileName: '参考案C.pdf' },
      ],
      structurePlan: {
        mode: 'backbone_plus_graft',
        backboneDeckHash: '7655772a4a5d',
        scaffoldedFrom: { motherDeckHash: '7655772a4a5d', motherChapters: [] },
        chapters: [
          { section: '01 洞察', sourceDeckHash: '7655772a4a5d', sourceChapter: '洞察', adaptation: '保留' },
          { section: '02 策略', sourceDeckHash: '7655772a4a5d', sourceChapter: '策略', adaptation: '保留' },
        ],
      },
      pages,
    }, null, 2));

    const res = runValidatePlan({ planPath });
    assert.ok(res.warnings.some((w) => w.includes('BORROWED_DUTY_HIJACKED') && w.includes('P08')));
    assert.ok(res.warnings.some((w) => w.includes('BORROWED_IMAGE_SLOTS_STRIPPED') && w.includes('P09')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-082 (2): Neutral Black/White/Gray Preservation in PPTX/PDF Recolor & Stage 3A Monochrome Flood / uniform_white Gates', async () => {
  // 2a. Pure predicate & remapper check
  for (const neutral of ['#FFFFFF', '#000000', '#111827', '#0F172A', '#A5A5A5', '#6C7A89', '#64748B', '#475569', '#F1F5F9', '#E2E8F0']) {
    assert.equal(isNeutralBlackWhiteGrayHex(neutral), true, `${neutral} must be protected as neutral B/W/Gray`);
    assert.equal(remapChromaticColorPreservingLightness(neutral, '#0284C7'), neutral);
  }
  for (const chromatic of ['#C8102E', '#DC2626', '#0284C7', '#D97706', '#16A34A', '#7C3AED']) {
    assert.equal(isNeutralBlackWhiteGrayHex(chromatic), false, `${chromatic} must be detected as chromatic`);
  }

  // 2b. PDF multi-hue mapper preserves cool slate gray (#6C7A89 / #64748B) while remapping red (#E11D48)
  const pdfMapper = buildMultiHueRecolorMapper(
    { accent1: '#0284C7', accent2: '#0EA5E9', chartPalette: ['#0284C7', '#0EA5E9', '#0F766E'] },
    ['#E11D48', '#6C7A89', '#64748B'],
  );
  assert.equal(pdfMapper('#6C7A89'), '#6C7A89');
  assert.equal(pdfMapper('#64748B'), '#64748B');
  assert.equal(pdfMapper('#111827'), '#111827');
  assert.notEqual(pdfMapper('#E11D48'), '#E11D48');

  // 2c. Native .pptx extraction preserves theme <a:accent3> when theme1.xml defines accent3 as neutral gray (#A5A5A5)
  const themeXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office">
  <a:themeElements>
    <a:clrScheme name="Office">
      <a:dk1><a:srgbClr val="000000"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="44546A"/></a:dk2>
      <a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
      <a:accent1><a:srgbClr val="ED7D31"/></a:accent1>
      <a:accent2><a:srgbClr val="E11D48"/></a:accent2>
      <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
      <a:accent4><a:srgbClr val="FFC000"/></a:accent4>
      <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
      <a:accent6><a:srgbClr val="70AD47"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
  </a:themeElements>
</a:theme>`;
  const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="GraySphere"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="914400" y="914400"/><a:ext cx="1828800" cy="1828800"/></a:xfrm>
          <a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>
          <a:solidFill><a:schemeClr val="accent3"/></a:solidFill>
        </p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="OrangeBadge"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="3657600" y="914400"/><a:ext cx="1828800" cy="914400"/></a:xfrm>
          <a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>
          <a:solidFill><a:schemeClr val="accent1"/></a:solidFill>
        </p:spPr>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`;
  const presXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>`;
  const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>`;
  const pptxBytes = await writeZip(new Map([
    ['ppt/presentation.xml', utf8Encode(presXml)],
    ['ppt/_rels/presentation.xml.rels', utf8Encode(presRels)],
    ['ppt/theme/theme1.xml', utf8Encode(themeXml)],
    ['ppt/slides/slide1.xml', utf8Encode(slideXml)],
  ]));
  const extracted = await extractPptxSlideToLayoutIr(pptxBytes, {
    slideIndex: 1,
    recolorAccent: true,
    targetPalette: { accent1: '#0284C7', accent2: '#0EA5E9' },
  });
  const grayNode = extracted.layout.nodes[0];
  const accentNode = extracted.layout.nodes[1];
  assert.equal(grayNode.fill, '#A5A5A5', 'Neutral gray theme accent3 must NOT be dyed to water-blue');
  assert.notEqual(accentNode.fill, '#ED7D31', 'Chromatic orange accent1 must recolor to target VI');

  // 2d. Pixel-level monochromeChromaFlood detection & uniform_white exemption
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr082_vis_'));
  try {
    const neutralRef = path.join(tmp, 'ref_neutral.png');
    const floodedOut = path.join(tmp, 'out_flooded.png');
    const cleanOut = path.join(tmp, 'out_clean.png');
    // Reference: white bg + 3 large slate-gray (#6C7A89) blocks + tiny red badge
    makePngFile(neutralRef, 320, 180, (x, y) => {
      if (y >= 60 && y <= 140 && x >= 30 && x <= 290) return [108, 122, 137]; // #6C7A89 neutral slate
      if (y >= 20 && y <= 32 && x >= 20 && x <= 60) return [200, 30, 30]; // small red accent
      return [255, 255, 255];
    });
    // Bad output: all gray blocks dyed to bright blue #0284C7 (40%+ of canvas)
    makePngFile(floodedOut, 320, 180, (x, y) => {
      if (y >= 50 && y <= 155 && x >= 20 && x <= 300) return [2, 132, 199]; // #0284C7
      return [255, 255, 255];
    });
    // Good output: gray blocks kept #6C7A89, only small badge recolored to #0284C7
    makePngFile(cleanOut, 320, 180, (x, y) => {
      if (y >= 60 && y <= 140 && x >= 30 && x <= 290) return [108, 122, 137];
      if (y >= 20 && y <= 32 && x >= 20 && x <= 60) return [2, 132, 199];
      return [255, 255, 255];
    });

    const badFid = evaluateStage3aVisualFidelity(neutralRef, floodedOut);
    assert.equal(badFid.monochromeChromaFlood, true);
    const goodFid = evaluateStage3aVisualFidelity(neutralRef, cleanOut);
    assert.equal(goodFid.monochromeChromaFlood, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-082 (3): Cheat-Proof Foreground Image-Slot Conservation, 3-Channel Missing-Asset Plan & M5 Mechanical Blocker', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr082_slots_'));
  try {
    const deckPath = path.join(tmp, 'deck.json');
    fs.writeFileSync(deckPath, JSON.stringify({
      schemaVersion: '2.3',
      brandLabel: 'LUMISTAR',
      canvasTonePolicy: 'uniform_white',
      canvas: { widthPx: 1280, heightPx: 720 },
      safeArea: { top: 48, right: 48, bottom: 40, left: 48 },
      palette: { bg: '#FFFFFF', surface: '#F5F6F8', textPrimary: '#111827', textMuted: '#64748B', accent1: '#0284C7', accent2: '#0EA5E9' },
      fonts: { latin: ['Arial'], ea: ['PingFang SC'] },
    }));

    // Cheat #1: Reference has 6 image slots, M3 puts only 1 optional:true decoy
    const p28Dir = path.join(tmp, 'slides', 'P28');
    fs.mkdirSync(p28Dir, { recursive: true });
    fs.writeFileSync(path.join(p28Dir, 'skeleton_brief.json'), JSON.stringify({
      selectedTemplateId: 'CP_p28',
      photoDependency: 'brand_product_photo',
      refImageSlots: 6,
    }));
    const cheat1Layout = path.join(p28Dir, 'layout.json');
    fs.writeFileSync(cheat1Layout, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P28',
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        { id: 't1', type: 'textbox', slot: 'title', rect: { x: 60, y: 36, w: 680, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 28, color: '#111827' }] }], slotMeta: { origText: '人群匹配内容' } },
        { id: 'decoy', type: 'image', slot: 'img1', optional: true, placeholder: true, rect: { x: 960, y: 140, w: 220, h: 160 } },
      ],
    }));
    const lockCheat1 = await runLockLayout({ contractPath: deckPath, layoutPath: cheat1Layout, pageId: 'P28', renderPreview: false });
    assert.equal(lockCheat1.ok, false);
    assert.equal(lockCheat1.errorCode, 'IMAGE_SLOTS_CASTRATED');

    // Cheat #2: Reference has 5 foreground image slots, M3 puts only isBackdrop:true + Unicode ◀ ▶ glyph hack
    const p46Dir = path.join(tmp, 'slides', 'P46');
    fs.mkdirSync(p46Dir, { recursive: true });
    const bgPath = path.join(p46Dir, 'bg.png');
    makePngFile(bgPath, 32, 18, () => [248, 250, 252]);
    fs.writeFileSync(path.join(p46Dir, 'skeleton_brief.json'), JSON.stringify({
      selectedTemplateId: 'CP_p46',
      photoDependency: 'brand_product_photo',
      refImageSlots: 5,
    }));
    const cheat2Layout = path.join(p46Dir, 'layout.json');
    fs.writeFileSync(cheat2Layout, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P46',
      pageType: 'content',
      background: '#FFFFFF',
      nodes: [
        { id: 'bg', type: 'image', src: bgPath, isBackdrop: true, rect: { x: 0, y: 0, w: 1280, h: 720 } },
        { id: 't1', type: 'textbox', slot: 'title', rect: { x: 60, y: 36, w: 680, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 28, color: '#111827' }] }], slotMeta: { origText: '[1] CID策略' } },
      ],
    }));
    const lockCheat2 = await runLockLayout({ contractPath: deckPath, layoutPath: cheat2Layout, pageId: 'P46', renderPreview: false });
    assert.equal(lockCheat2.ok, false);
    assert.equal(lockCheat2.errorCode, 'IMAGE_SLOTS_CASTRATED');

    // Valid conservation: preserves 4 non-optional foreground image slots + checks glyph warning when ◀ ▶ present
    const validNodes = [
      { id: 't1', type: 'textbox', slot: 'title', rect: { x: 60, y: 36, w: 680, h: 48 }, paragraphs: [{ runs: [{ text: '', fontSize: 28, color: '#111827' }] }], slotMeta: { origText: '◀ 人群匹配内容 ▶' } },
      ...[0, 1, 2, 3].map((idx) => ({
        id: `img_${idx}`,
        type: 'image',
        slot: `noteImg${idx + 1}`,
        placeholder: true,
        rect: { x: 80 + idx * 280, y: 180, w: 240, h: 320 },
        slotMeta: { mediaHint: idx === 0 ? '小红书搜索首屏截图' : (idx === 1 ? '小红书爆文笔记封面卡' : (idx === 2 ? '灰豚趋势数据图' : '晨间涂抹护肤场景图')) },
      })),
    ];
    fs.writeFileSync(cheat1Layout, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'P28',
      pageType: 'content',
      background: '#FFFFFF',
      nodes: validNodes,
    }));
    const lockValid = await runLockLayout({ contractPath: deckPath, layoutPath: cheat1Layout, pageId: 'P28', renderPreview: false });
    assert.equal(lockValid.ok, true);
    assert.ok(lockValid.warnings.some((w) => w.includes('VECTOR_ARROW_DEGENERATED_TO_GLYPH')));
    assert.deepEqual(countLayoutForegroundImageSlots({ nodes: validNodes }), { total: 4, required: 4 });
    assert.equal(countRenderedForegroundImages({ nodes: validNodes }, { slots: {} }), 4);

    // 3-Channel Missing-Asset Fulfillment Plan classification
    const plan = buildMissingAssetsFulfillmentPlan(
      [{ pageId: 'P28', layoutObj: { nodes: validNodes }, dataObj: { slots: {} } }],
      { pagesDoc: { pages: [{ pageId: 'P28', title: '核心人群与内容匹配' }] } },
    );
    assert.equal(plan.totalMissingSlots, 4);
    assert.equal(plan.channelCounts.live_platform_capture, 2);
    assert.equal(plan.channelCounts.local_client_or_case, 1);
    assert.equal(plan.channelCounts.ai_brand_visual, 1);
    assert.equal(plan.items[0].captureMode, 'mobile_390x844_search_or_profile_shot');
    assert.equal(plan.items[1].captureMode, 'xhs_single_note_card_slice');

    // M5 qa-audit mechanically rejects a 95/100 PASSED FIDELITY.md when imageSlotCastratedSlides has blocking:true
    const sha = 'a'.repeat(64);
    const qaDir = path.join(tmp, 'qa');
    fs.mkdirSync(qaDir, { recursive: true });
    fs.writeFileSync(path.join(qaDir, 'audit_telemetry.json'), JSON.stringify({
      renderSha256: sha,
      mechanicalFidelityAudit: {
        extractedMutatedSlides: [],
        imageSlotCastratedSlides: [{ pageId: 'P28', refImageSlots: 6, renderedImageSlots: 0, blocking: true }],
        chromaFloodSlides: [],
      },
    }));
    const fidPath = path.join(tmp, 'FIDELITY.md');
    fs.writeFileSync(fidPath, `# Visual Fidelity Blind Audit Report\n\nVerdict: PASSED\nScore: 95/100\nP0: 0\nRound: 1\nRender-SHA256: ${sha}\n`);
    const blockers = evaluateMechanicalAuditBlockers({
      imageSlotCastratedSlides: [{ pageId: 'P28', refImageSlots: 6, renderedImageSlots: 0, blocking: true }],
    });
    assert.equal(blockers.length, 1);
    assert.ok(blockers[0].includes('IMAGE_SLOTS_CASTRATED'));
    const qaRes = runQaAudit({ fidelityPath: fidPath, expectedRenderSha256: sha });
    assert.equal(qaRes.ok, false);
    assert.ok(qaRes.reasons.some((r) => r.includes('IMAGE_SLOTS_CASTRATED')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
