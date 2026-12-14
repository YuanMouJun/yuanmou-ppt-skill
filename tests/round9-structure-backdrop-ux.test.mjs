import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  extractPptxSlideToLayoutIr,
  writeZip,
  utf8Encode,
} from '../packages/pptx-core/index.mjs';
import { runValidatePlan, runRefDeckOutline } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { writeAssetsSummaryMarkdown } from '../packages/pptx-cli/src/shared/assets-summary.mjs';
import { searchVisualShellsV2 } from '../packages/pptx-cli/src/m2-provider/sqlite-v2.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';

// Minimal valid 1x1 JPEG bytes (SOI + APP0 + SOF0 1x1 + EOI sufficient for inspectImageBytes)
function makeTinyJpegBytes() {
  return new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x01, 0x01, 0x11, 0x00, // SOF0: 720h x 1280w
    0xff, 0xd9, // EOI
  ]);
}

function makeTinyPngBytes() {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
}

test('ADR-043: ref-deck-outline extracts chapter tree & validate-plan enforces structurePlan on full decks', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r9_m1_'));
  try {
    const dbPath = path.join(tmp, 'test.db');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        file_name TEXT,
        physical_page INTEGER,
        page_type TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        raw_title TEXT,
        logic TEXT
      );
    `);
    const dh = 'a1b2c3d4e5f600001111222233334444';
    const ins = db.prepare(`INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins.run('CP_01', dh, '2026盛典策划方案.pptx', 1, '封面', '封面', '活动', '2026盛典', 'hierarchy');
    ins.run('CP_02', dh, '2026盛典策划方案.pptx', 2, '目录', '目录', '活动', '目录', 'parallel');
    ins.run('CP_03', dh, '2026盛典策划方案.pptx', 3, '章节页', '过渡', '活动', '第一章 主题洞察与活动概况', 'hierarchy');
    ins.run('CP_04', dh, '2026盛典策划方案.pptx', 4, '正文页', '洞察', '活动', '年轻员工情绪洞察', 'parallel');
    ins.run('CP_05', dh, '2026盛典策划方案.pptx', 5, '正文页', '概况', '活动', '全景时间轴总表', 'timeline');
    ins.run('CP_06', dh, '2026盛典策划方案.pptx', 6, '章节页', '过渡', '活动', '第二章 氛围呈现与互动玩法', 'hierarchy');
    ins.run('CP_07', dh, '2026盛典策划方案.pptx', 7, '正文页', '氛围', '活动', '序厅红金签到打卡区', 'parallel');
    ins.run('CP_08', dh, '2026盛典策划方案.pptx', 8, '正文页', '互动', '活动', '餐间四轮游戏矩阵', 'matrix');
    ins.run('CP_09', dh, '2026盛典策划方案.pptx', 9, '封底', '致谢', '活动', '谢谢观看', 'hierarchy');
    db.close();

    const outline = await runRefDeckOutline({ dbPath, deckHash: dh.slice(0, 12) });
    assert.equal(outline.ok, true);
    assert.ok(Array.isArray(outline.chapters) && outline.chapters.length === 2, `Expected 2 chapters, got ${JSON.stringify(outline.chapters)}`);
    assert.equal(outline.chapters[0].range, 'P03-P05');
    assert.ok(outline.chapters[0].title.includes('第一章'));
    assert.equal(outline.chapters[1].range, 'P06-P08');
    assert.ok(outline.chapters[1].sampleSlides.includes('序厅红金签到打卡区'));

    // Full deck (>=6 pages) WITHOUT structurePlan MUST fail MISSING_STRUCTURE_PLAN
    const pages6 = Array.from({ length: 6 }, (_, i) => ({
      pageId: `P0${i + 1}`,
      slideIndex: i + 1,
      pageType: i === 0 ? 'cover' : i === 5 ? 'ending' : 'content',
      pageRole: '策略规划',
      logicType: 'parallel',
      title: `第${i + 1}页`,
      topology: { nodeCount: 2, weightMode: 'balanced', verticalLayers: 2, maxNestingDepth: 1, usesTable: false },
    }));
    const planPath = path.join(tmp, 'pages.json');
    const borrowedDecks = [
      { deckHash: '11111111aaaa', fileName: 'A.pptx', usage: '主干参考' },
      { deckHash: '22222222bbbb', fileName: 'B.pptx', usage: '互动嫁接' },
      { deckHash: '33333333cccc', fileName: 'C.pptx', usage: '保障对照' },
    ];
    await fs.writeFile(planPath, JSON.stringify({ schemaVersion: '2.3', copyPolicy: 'distill', borrowedDecks, pages: pages6 }));
    const failNoStruct = runValidatePlan({ planPath });
    assert.equal(failNoStruct.ok, false);
    assert.ok(failNoStruct.errors.some((e) => e.includes('MISSING_STRUCTURE_PLAN')));

    // Partial 3-page deck auto-exempts structurePlan
    const partialPath = path.join(tmp, 'partial.json');
    await fs.writeFile(partialPath, JSON.stringify({ schemaVersion: '2.3', copyPolicy: 'distill', pages: pages6.slice(0, 3) }));
    assert.equal(runValidatePlan({ planPath: partialPath }).ok, true);

    // Full deck with user_outline mode passes cleanly
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'preserve',
      borrowedDecks,
      structurePlan: { mode: 'user_outline', chapters: [] },
      pages: pages6,
    }));
    const okUser = runValidatePlan({ planPath });
    assert.equal(okUser.ok, true, `user_outline must pass: ${JSON.stringify(okUser.errors)}`);
    assert.equal(existsSync(path.join(tmp, 'ref_decks_summary.md')), false, 'No redundant ref_decks_summary.md');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-043: search-shells filters blank-preview shells, prefers 4-piece .pptx shells & skips shell_trio.html', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r9_shells_'));
  try {
    const dbPath = path.join(tmp, 'shells.db');
    const okPng = path.join(tmp, 'ok.png');
    writeFileSync(okPng, makeTinyPngBytes());
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        file_name TEXT,
        physical_page INTEGER,
        page_type TEXT,
        aesthetic_tier INTEGER,
        archetype TEXT,
        tone_chrome TEXT,
        background TEXT,
        visual_traits TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        business_topic TEXT,
        preview_locator TEXT,
        transferability INTEGER
      );
    `);
    const ins = db.prepare(`INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    // Deck 1: Blank preview_locator (NULL) with 5-star cover — MUST be filtered out!
    const hBlank = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    ins.run('CP_B1', hBlank, '空预览高星活动.pptx', 1, '封面', 5, 'hero_statement', 'dark:frameless', '红底', '红金国风新春', '', '', '新春活动', null, 5);
    ins.run('CP_B2', hBlank, '空预览高星活动.pptx', 2, '章节页', 5, 'hero_statement', 'dark:frameless', '红底', '红金国风', '', '', '新春活动', null, 5);
    ins.run('CP_B3', hBlank, '空预览高星活动.pptx', 3, '封底', 5, 'hero_statement', 'dark:frameless', '红底', '红金国风', '', '', '新春活动', null, 5);

    // Deck 2: 3-piece PDF shell (no agenda)
    const hPdf = 'cccccccccccccccccccccccccccccccc';
    ins.run('CP_P1', hPdf, '红金新春盛典.pdf', 1, '封面', 4, 'hero_statement', 'dark:frameless', '红底', '红金国风新春', '', '', '新春活动', okPng, 5);
    ins.run('CP_P2', hPdf, '红金新春盛典.pdf', 2, '章节页', 4, 'hero_statement', 'dark:frameless', '红底', '红金国风', '', '', '新春活动', okPng, 5);
    ins.run('CP_P3', hPdf, '红金新春盛典.pdf', 3, '封底', 4, 'hero_statement', 'dark:frameless', '红底', '红金国风', '', '', '新春活动', okPng, 5);

    // Deck 3: Complete 4-piece PPTX shell (same 4-star rating) — MUST beat 3-piece PDF!
    const hPptx = 'dddddddddddddddddddddddddddddddd';
    ins.run('CP_X1', hPptx, '红金新春盛典.pptx', 1, '封面', 4, 'hero_statement', 'light:card', '红底', '红金国风新春', '', '', '新春活动', okPng, 5);
    ins.run('CP_X2', hPptx, '红金新春盛典.pptx', 2, '目录', 4, 'process_pipeline', 'light:card', '白底', '红金目录', '', '', '新春活动', okPng, 5);
    ins.run('CP_X3', hPptx, '红金新春盛典.pptx', 3, '章节页', 4, 'hero_statement', 'light:card', '红底', '红金国风', '', '', '新春活动', okPng, 5);
    ins.run('CP_X4', hPptx, '红金新春盛典.pptx', 4, '封底', 4, 'hero_statement', 'light:card', '红底', '红金国风', '', '', '新春活动', okPng, 5);
    db.close();

    const searchRes = searchVisualShellsV2(dbPath, { scenario: 'event', styleQuery: '红金 国风 新春', limit: 3 });
    assert.equal(searchRes.shells.length, 2, 'Blank-preview deck must be excluded');
    assert.equal(searchRes.shells[0].deckHash, hPptx, 'Complete 4-piece .pptx shell must outrank 3-piece .pdf shell');
    assert.equal(searchRes.shells[0].sourceFormat, 'pptx');
    assert.equal(searchRes.shells[1].deckHash, hPdf);
    assert.equal(searchRes.shells[1].sourceFormat, 'pdf');

    const outJson = path.join(tmp, 'shells', 'shells.json');
    const trioPng = path.join(tmp, 'shells', 'shell_trio.png');
    const cliRes = await runProviderCli([
      'search-shells', '--db', dbPath, '--scenario', 'event', '--style-query', '红金 国风 新春',
      '--limit', '2', '--out', outJson, '--trio', trioPng,
    ]);
    assert.equal(cliRes.ok, true);
    assert.equal(cliRes.trioHtmlPath, undefined);
    assert.equal(existsSync(path.join(tmp, 'shells', 'shell_trio.html')), false);
    assert.ok(existsSync(trioPng));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-043: assets_summary.md includes sourceOrigin/slide provenance & extract-layout copies full-bleed JPG backdrops losslessly', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r9_asset_bg_'));
  try {
    // 1. Provenance fallback in assets_summary.md
    const summaryPath = writeAssetsSummaryMarkdown([
      {
        id: 'asset_01',
        filename: 'client_kv.jpg',
        orientation: 'portrait',
        width: 473,
        height: 1024,
        sourceOrigin: '/tmp/work/client_assets',
        usable: true,
      },
      {
        id: 'asset_32',
        filename: 'image2.png',
        orientation: 'landscape',
        width: 1440,
        height: 1080,
        sourceOrigin: '/tmp/work/旧版年会方案.pptx',
        sourceSlideNumbers: [2],
        usable: true,
      },
    ], tmp);
    const md = readFileSync(summaryPath, 'utf8');
    assert.ok(md.includes('client_assets'), 'Column 5 must show folder sourceOrigin');
    assert.ok(md.includes('旧版年会方案.pptx · P02'), 'Column 5 must show PPTX sourceOrigin + slide number');

    // 2. Full-bleed .jpg <p:pic> in source .pptx is losslessly copied as decor backdrop (NOT discarded as empty placeholder)
    const files = new Map();
    files.set('ppt/presentation.xml', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?>
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
        <p:sldSz cx="12192000" cy="6858000"/>
      </p:presentation>`));
    files.set('ppt/_rels/presentation.xml.rels', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
      </Relationships>`));
    files.set('ppt/slides/slide1.xml', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:cSld><p:spTree>
          <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
          <p:grpSpPr/>
          <p:pic>
            <p:nvPicPr><p:cNvPr id="2" name="SilkBackdrop"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
            <p:blipFill><a:blip r:embed="rIdBg"/></p:blipFill>
            <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr>
          </p:pic>
          <p:sp>
            <p:nvSpPr><p:cNvPr id="3" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="914400" y="2000000"/><a:ext cx="9000000" cy="1200000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr>
            <p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="4400" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>盛典主标题</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:spTree></p:cSld>
      </p:sld>`));
    files.set('ppt/slides/_rels/slide1.xml.rels', utf8Encode(`<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rIdBg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/silk_bg.jpg"/>
      </Relationships>`));
    files.set('ppt/media/silk_bg.jpg', makeTinyJpegBytes());

    const pptxBytes = await writeZip(files);
    const extracted = await extractPptxSlideToLayoutIr(pptxBytes, { page: 1, pageId: 'p01_cover', pageType: 'cover' });
    assert.equal(extracted.ok, true);
    const bgNode = extracted.layout.nodes.find((n) => n.isBackdrop === true && n.type === 'image');
    assert.ok(bgNode, 'Full-bleed JPG must be emitted as lossless isBackdrop image node');
    assert.equal(bgNode.role, 'decor');
    assert.equal(bgNode.placeholder, undefined, 'Full-bleed JPG backdrop must NOT be discarded as empty placeholder');
    assert.ok(bgNode.src && bgNode.src.endsWith('.jpg'), `Expected extracted .jpg src, got ${bgNode.src}`);
    assert.equal(extracted.report.backdrops.length, 1);
    assert.equal(extracted.report.backdrops[0].source, 'p:pic:fullBleed');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
