import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FontRegistry,
  resolveDeckToSceneGraph,
  compileSceneGraphToPptx,
  readZip,
} from '../packages/pptx-core/index.mjs';
import {
  runLockLayout,
  runBuildSlide,
  runPackCapsules,
} from '../packages/pptx-cli/src/m3-capsule/build-and-pack.mjs';
import {
  runMountPptx,
  runApplyMountedSlide,
  runRemoveMountedSlide,
  runMoveMountedSlide,
} from '../packages/pptx-cli/src/m3-capsule/mounted.mjs';
import { runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';

const decoder = new TextDecoder();

test('Round 15 (ADR-049): dynamic <a:fld type="slidenum"> on main slides, static A1 on appendix, omitted footer.text does NOT resurrect brandLabel, and empty chrome skips border', async () => {
  const fontRegistry = new FontRegistry();
  const contract = {
    schemaVersion: '2.3',
    brandLabel: 'PRIVATE_BRAND_DO_NOT_LEAK',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#2563EB' },
    chrome: {
      footer: {
        showPageNumber: true,
        color: 'auto',
        skipPageTypes: ['cover', 'section', 'ending'],
      },
    },
  };
  const resolved = resolveDeckToSceneGraph({
    contract,
    slides: [
      {
        schemaVersion: '2.3',
        pageId: 'p01_main',
        pageType: 'content',
        slideIndex: 5,
        nodes: [{ id: 'h1', type: 'textbox', rect: { x: 48, y: 48, w: 600, h: 60 }, paragraphs: [{ runs: [{ text: 'Core Strategy', fontSize: 28 }] }] }],
      },
      {
        schemaVersion: '2.3',
        pageId: 'p02_app',
        pageType: 'appendix',
        isAppendix: true,
        slideIndex: 1,
        nodes: [{ id: 'h2', type: 'textbox', rect: { x: 48, y: 48, w: 600, h: 60 }, paragraphs: [{ runs: [{ text: 'Appendix Detail', fontSize: 28 }] }] }],
      },
    ],
    fontRegistry,
  });

  assert.equal(resolved.slides[0].nodes.some((n) => n.id === '__chrome_footer__'), false, 'omitted footer.text must NOT emit __chrome_footer__ from brandLabel');
  assert.equal(resolved.slides[0].nodes.some((n) => n.id === '__chrome_page_num__'), true, 'page number node must still render');

  const pptxBytes = await compileSceneGraphToPptx(resolved, {
    brandLabel: contract.brandLabel,
    suppressMasterFooter: true,
  });
  const zip = await readZip(pptxBytes);
  const s1Xml = decoder.decode(zip.get('ppt/slides/slide1.xml'));
  const s2Xml = decoder.decode(zip.get('ppt/slides/slide2.xml'));

  assert.match(s1Xml, /<a:fld[^>]*type="slidenum"[^>]*>[\s\S]*?<a:t>05<\/a:t><\/a:fld>/, 'main slide must emit native dynamic <a:fld type="slidenum"> with cached display text');
  assert.equal(s1Xml.includes('PRIVATE_BRAND_DO_NOT_LEAK'), false, 'omitted footer.text must NOT leak contract.brandLabel onto slide1');
  assert.equal(s2Xml.includes('type="slidenum"'), false, 'appendix slide A1 badge must stay static <a:r>');
  assert.ok(s2Xml.includes('<a:t>A1</a:t>'), 'appendix slide must preserve A1 badge text');

  // Empty chrome (no text + showPageNumber: false) must NOT draw orphan borderTopColor line
  const emptyChromeResolved = resolveDeckToSceneGraph({
    contract: {
      ...contract,
      chrome: { footer: { text: '', showPageNumber: false, borderTopColor: '#CBD5E1' } },
    },
    slides: [
      {
        schemaVersion: '2.3',
        pageId: 'p01_empty_chrome',
        pageType: 'content',
        slideIndex: 1,
        nodes: [{ id: 'h1', type: 'textbox', rect: { x: 48, y: 48, w: 400, h: 50 }, paragraphs: [{ runs: [{ text: 'Clean Slide', fontSize: 24 }] }] }],
      },
    ],
    fontRegistry,
  });
  assert.equal(emptyChromeResolved.slides[0].nodes.some((n) => n.id === '__chrome_footer_line__'), false, 'borderTopColor must not draw when footer has neither text nor page number');
});

test('Round 15 (ADR-049): opt-in --strip-notes removes notesSlides in pack & mounted apply while default sanitize/strictFinal preserves them + mounted remove/move refresh pageNumberAudit', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-r15-notes-'));
  const workDir = path.join(tmp, 'YuanMouPPT');
  mkdirSync(workDir, { recursive: true });
  const deckPath = path.join(workDir, 'deck.json');
  writeFileSync(deckPath, JSON.stringify({
    schemaVersion: '2.3',
    brandLabel: 'ACME',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#2563EB' },
    chrome: { footer: { text: '', showPageNumber: true, color: 'auto' } },
    pageOrder: ['P01', 'P02', 'P03'],
  }), 'utf8');

  for (const [idx, pid] of ['P01', 'P02', 'P03'].entries()) {
    const sDir = path.join(workDir, 'slides', pid);
    mkdirSync(sDir, { recursive: true });
    const lPath = path.join(sDir, 'layout.json');
    const dPath = path.join(sDir, 'data.json');
    writeFileSync(lPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: pid,
      pageType: 'content',
      slideIndex: idx + 1,
      nodes: [
        { id: 't1', type: 'textbox', slot: 'title', rect: { x: 48, y: 48, w: 600, h: 60 }, paragraphs: [{ runs: [{ text: 'Title', fontSize: 28 }] }] },
      ],
    }), 'utf8');
    await runLockLayout({ contractPath: deckPath, layoutPath: lPath, pageId: pid });
    writeFileSync(dPath, JSON.stringify({
      schemaVersion: '2.3',
      pageId: pid,
      slots: { title: `Slide ${idx + 1} Executive Summary` },
      speakerNotes: `Keynote talk track for ${pid}.`,
    }), 'utf8');
    await runBuildSlide({ contractPath: deckPath, layoutPath: lPath, dataPath: dPath, outPath: path.join(sDir, 'capsule.json'), pageId: pid, requireLock: true });
  }

  // 1) Default sanitize WITHOUT stripNotes MUST preserve speaker notes
  const keptOut = path.join(tmp, 'kept.pptx');
  const keptRes = await runPackCapsules({ manifestPath: deckPath, outPptx: keptOut, sanitize: true });
  assert.equal(keptRes.ok, true);
  const keptZip = await readZip(new Uint8Array(readFileSync(keptOut)));
  assert.ok([...keptZip.keys()].some((k) => k.startsWith('ppt/notesSlides/notesSlide')), 'sanitize without stripNotes must preserve intentional speakerNotes');

  // 2) Explicit stripNotes: true MUST remove all notesSlides, rels, and Content_Types overrides
  const strippedOut = path.join(tmp, 'stripped.pptx');
  const strippedRes = await runPackCapsules({ manifestPath: deckPath, outPptx: strippedOut, sanitize: true, stripNotes: true });
  assert.equal(strippedRes.ok, true);
  assert.equal(strippedRes.sanitizeReport.notesRemovedCount, 3);
  const strippedZip = await readZip(new Uint8Array(readFileSync(strippedOut)));
  assert.equal([...strippedZip.keys()].some((k) => k.startsWith('ppt/notesSlides/')), false, 'stripNotes must delete all ppt/notesSlides/* parts');
  const ctXml = decoder.decode(strippedZip.get('[Content_Types].xml'));
  assert.equal(ctXml.toLowerCase().includes('/notesslides/'), false, '[Content_Types].xml must have zero notesSlides overrides');
  for (const [k, v] of strippedZip.entries()) {
    if (k.endsWith('.rels')) {
      assert.equal(decoder.decode(v).toLowerCase().includes('notesslide'), false, `${k} must not retain notesSlide relationships`);
    }
  }

  // 3) Mounted remove + move refresh pageNumberAudit (and recognize dynamic slidenum!), and apply --strip-notes cleans notes
  const mountDir = path.join(tmp, 'mounted');
  const mRes = await runMountPptx({ inPptx: keptOut, workDir: mountDir });
  assert.equal(mRes.pageNumberAudit.hasDynamicSlideNum, true, 'compiled deck with <a:fld type="slidenum"> must audit as dynamic');
  assert.equal(mRes.pageNumberAudit.dynamicSlideNumCount, 3);
  assert.equal(mRes.pageNumberAudit.staticNumberCount, 0);

  await runMoveMountedSlide({ workDir: mountDir, page: '3', toIndex: 1 });
  const stateAfterMove = JSON.parse(readFileSync(path.join(mountDir, 'mount_state.json'), 'utf8'));
  assert.equal(stateAfterMove.pageNumberAudit.hasDynamicSlideNum, true);
  assert.equal(stateAfterMove.pageNumberAudit.dynamicSlideNumCount, 3);

  await runRemoveMountedSlide({ workDir: mountDir, page: '2' });
  const stateAfterRem = JSON.parse(readFileSync(path.join(mountDir, 'mount_state.json'), 'utf8'));
  assert.equal(stateAfterRem.slideOrder.length, 2);
  assert.equal(stateAfterRem.pageNumberAudit.hasDynamicSlideNum, true);
  assert.equal(stateAfterRem.pageNumberAudit.dynamicSlideNumCount, 2, 'remove must refresh state.pageNumberAudit from 3 -> 2');

  const patchPath = path.join(tmp, 'noop_patch.json');
  writeFileSync(patchPath, JSON.stringify({ textPatches: [] }), 'utf8');
  const mountedStrippedOut = path.join(tmp, 'mounted_stripped.pptx');
  const appRes = await runApplyMountedSlide({
    workDir: mountDir,
    page: '1',
    patchPath,
    outPptx: mountedStrippedOut,
    stripNotes: true,
  });
  assert.equal(appRes.ok, true);
  assert.ok(appRes.sanitizeReport.notesRemovedCount >= 1);
  const mountedZip = await readZip(new Uint8Array(readFileSync(mountedStrippedOut)));
  assert.equal([...mountedZip.keys()].some((k) => k.startsWith('ppt/notesSlides/')), false, 'mounted apply --strip-notes must delete all notesSlides');
});

test('Round 15 (ADR-049): unmasked TOC_SECTION_DRIFT in validate-copy (sectionTitle) & pack (compiled XML vs pages.json), plus calibrated 180-char DENSITY_OVER_TEMPLATE floor', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ym-r15-toc-density-'));
  const workDir = path.join(tmp, 'YuanMouPPT');
  mkdirSync(workDir, { recursive: true });
  const deckPath = path.join(workDir, 'deck.json');
  writeFileSync(deckPath, JSON.stringify({
    schemaVersion: '2.3',
    canvas: { widthPx: 1280, heightPx: 720 },
    palette: { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#2563EB' },
    pageOrder: ['P02', 'P03', 'P04'],
  }), 'utf8');

  const planPath = path.join(workDir, 'pages.json');
  writeFileSync(planPath, JSON.stringify({
    schemaVersion: '2.3',
    deckScenario: 'corporate',
    copyPolicy: 'distill',
    pages: [
      { pageId: 'P02', slideIndex: 2, pageType: 'agenda', title: '方案目录' },
      { pageId: 'P03', slideIndex: 3, pageType: 'section', title: '现场执行与落地保障' },
      { pageId: 'P04', slideIndex: 4, pageType: 'content', title: '核心机制说明' },
    ],
  }), 'utf8');

  // P02 Agenda
  const p02Dir = path.join(workDir, 'slides', 'P02');
  mkdirSync(p02Dir, { recursive: true });
  writeFileSync(path.join(p02Dir, 'layout.json'), JSON.stringify({
    schemaVersion: '2.3', pageId: 'P02', pageType: 'agenda', slideIndex: 2,
    nodes: [{ id: 'toc', type: 'textbox', slot: 'body', rect: { x: 48, y: 48, w: 600, h: 200 }, paragraphs: [{ runs: [{ text: '目录', fontSize: 20 }] }] }],
  }), 'utf8');
  await runLockLayout({ contractPath: deckPath, layoutPath: path.join(p02Dir, 'layout.json'), pageId: 'P02' });
  writeFileSync(path.join(p02Dir, 'data.json'), JSON.stringify({
    schemaVersion: '2.3', pageId: 'P02',
    slots: { body: '01 总体策划思路\n02 现场执行与落地保障' },
  }), 'utf8');

  // P03 Section divider using `sectionTitle` slot ("Backup") while pages.json still says "现场执行与落地保障"
  const p03Dir = path.join(workDir, 'slides', 'P03');
  mkdirSync(p03Dir, { recursive: true });
  writeFileSync(path.join(p03Dir, 'layout.json'), JSON.stringify({
    schemaVersion: '2.3', pageId: 'P03', pageType: 'section', slideIndex: 3,
    nodes: [
      { id: 'num', type: 'textbox', slot: 'num', rect: { x: 48, y: 48, w: 120, h: 60 }, paragraphs: [{ runs: [{ text: '04', fontSize: 32 }] }] },
      { id: 'sec', type: 'textbox', slot: 'sectionTitle', rect: { x: 48, y: 120, w: 500, h: 80 }, paragraphs: [{ runs: [{ text: 'Section', fontSize: 36 }] }] },
    ],
  }), 'utf8');
  await runLockLayout({ contractPath: deckPath, layoutPath: path.join(p03Dir, 'layout.json'), pageId: 'P03' });
  writeFileSync(path.join(p03Dir, 'data.json'), JSON.stringify({
    schemaVersion: '2.3', pageId: 'P03',
    slots: { num: '04', sectionTitle: 'Backup' },
  }), 'utf8');

  // P04 Content with 45-char template baseline + 135-char Read-Ahead explanation (must NOT trigger DENSITY_OVER_TEMPLATE)
  const p04Dir = path.join(workDir, 'slides', 'P04');
  mkdirSync(p04Dir, { recursive: true });
  writeFileSync(path.join(p04Dir, 'layout.json'), JSON.stringify({
    schemaVersion: '2.3', pageId: 'P04', pageType: 'content', slideIndex: 4,
    nodes: [{ id: 'b', type: 'textbox', slot: 'body', slotMeta: { origCharCount: 45 }, rect: { x: 48, y: 48, w: 680, h: 420 }, paragraphs: [{ runs: [{ text: '正文', fontSize: 16 }] }] }],
  }), 'utf8');
  await runLockLayout({ contractPath: deckPath, layoutPath: path.join(p04Dir, 'layout.json'), pageId: 'P04' });
  const readAheadText = '现场采用两段式入场签到与分组机制：前 20 分钟完成扫码核验并领取任务手环，随后按部门混编入座开展破冰共创，既避免入口排队拥堵，又让跨团队成员在正式开场前建立自然互动，确保全员 100% 参与并直接衔接主论坛议程。';
  assert.ok(readAheadText.length > 100 && readAheadText.length < 180);
  writeFileSync(path.join(p04Dir, 'data.json'), JSON.stringify({
    schemaVersion: '2.3', pageId: 'P04',
    slots: { body: readAheadText },
  }), 'utf8');

  const valRes = runValidateCopy({ planPath, slidesDir: path.join(workDir, 'slides') });
  assert.equal(valRes.ok, false, 'validate-copy must NOT let pages.json title mask drifted sectionTitle "Backup"');
  assert.equal(valRes.crossSlideAudit.tocDrift.some((t) => t.sectionPageId === 'P03'), true);
  assert.equal(valRes.warnings.some((w) => w.includes('DENSITY_OVER_TEMPLATE')), false, '135-char Read-Ahead explanation must NOT warn under 180-char floor');

  // >180-char wall triggers DENSITY_OVER_TEMPLATE WITHOUT scolding to push into speakerNotes
  writeFileSync(path.join(p04Dir, 'data.json'), JSON.stringify({
    schemaVersion: '2.3', pageId: 'P04',
    slots: { body: `${readAheadText}此外在茶歇与晚宴转场阶段安排三名专职场控引导动线并同步大屏倒计时提醒，配合主控台音视频双链路备份与现场应急保障包，确保每一个衔接节点零等待、零失误顺利推进完成。` },
  }), 'utf8');
  const denseRes = runValidateCopy({ planPath, slidesDir: path.join(workDir, 'slides') });
  const densityWarn = denseRes.warnings.find((w) => w.includes('DENSITY_OVER_TEMPLATE'));
  assert.ok(densityWarn, '>180-char text wall must still trigger DENSITY_OVER_TEMPLATE');
  assert.equal(densityWarn.includes('speakerNotes'), false, 'DENSITY_OVER_TEMPLATE warning must no longer tell Nora to hide content in speakerNotes');

  // Build capsules and verify runPackCapsules(--strict-final) ALSO catches unmasked TOC_SECTION_DRIFT from compiled XML!
  for (const pid of ['P02', 'P03', 'P04']) {
    await runBuildSlide({
      contractPath: deckPath,
      layoutPath: path.join(workDir, 'slides', pid, 'layout.json'),
      dataPath: path.join(workDir, 'slides', pid, 'data.json'),
      outPath: path.join(workDir, 'slides', pid, 'capsule.json'),
      pageId: pid,
      requireLock: true,
    });
  }
  const packRes = await runPackCapsules({
    manifestPath: deckPath,
    outPptx: path.join(tmp, 'out.pptx'),
    strictFinal: true,
    pagesPath: planPath,
  });
  assert.equal(packRes.ok, false, 'pack --strict-final must catch TOC_SECTION_DRIFT from compiled XML even when pages.json matches TOC');
  assert.equal(packRes.errorCode, 'TOC_SECTION_DRIFT');
});
