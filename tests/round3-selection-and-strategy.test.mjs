import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  generateWireframePlaceholderPng,
  utf8Encode,
  writeZip,
} from '../packages/pptx-core/index.mjs';
import { runAuditGaps, runFetchRefSource } from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import {
  normalizePageStructuralIntent,
  runProviderCli,
  searchSlidesV2,
  searchVisualShellsV2,
} from '../packages/pptx-cli/src/m2-provider/index.mjs';

test('ADR-025: M1 audit-gaps filters usable:false assets & fetch-ref-source extracts pure text from local .pptx', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r3_m1_'));
  try {
    const planPath = path.join(tmp, 'pages.json');
    const assetsPath = path.join(tmp, 'asset_manifest.json');
    const gapsOut = path.join(tmp, 'gaps_report.json');
    const gapsMd = path.join(tmp, 'gaps_feedback.md');

    await fs.writeFile(assetsPath, JSON.stringify({
      assets: [
        { id: 'asset_01', filename: 'clean1.jpg', usable: true },
        { id: 'asset_02', filename: 'dirty_xhs_cover.jpg', usable: false },
        { id: 'asset_03', filename: 'dirty_watermark.jpg', usable: false },
      ],
    }), 'utf8');
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'content', title: '序厅展示', imageSlotsNeeded: 2 },
      ],
    }), 'utf8');

    const rep = runAuditGaps({ planPath, assetsPath, outPath: gapsOut, mdOutPath: gapsMd });
    assert.equal(rep.availableAssetsCount, 1, 'audit-gaps must count ONLY usable !== false assets');
    assert.equal(rep.screenedOutAssetsCount, 2, 'audit-gaps must track screenedOutAssetsCount');
    const md = await fs.readFile(gapsMd, 'utf8');
    assert.ok(md.includes('1 张（已剔除 2 张带水印/低清脏图）'), 'gaps_feedback.md must show clean vs screened-out counts');

    // Pure-text extraction from a synthetic .pptx file
    const pptxPath = path.join(tmp, 'ref_sample.pptx');
    const zipBytes = await writeZip(new Map([
      ['ppt/slides/slide1.xml', utf8Encode('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第一页策略推导：从被动打工到主动创造</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>')],
      ['ppt/slides/slide2.xml', utf8Encode('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第二页互动机制：18桌分组破冰</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>')],
    ]));
    await fs.writeFile(pptxPath, zipBytes);

    const extRes = await runFetchRefSource({
      localFilePath: pptxPath,
      outDir: path.join(tmp, 'refs_source'),
    });
    assert.equal(extRes.ok, true);
    assert.equal(extRes.extractedPagesCount, 2);
    assert.ok(existsSync(extRes.textMdPath));
    const mdText = await fs.readFile(extRes.textMdPath, 'utf8');
    assert.ok(mdText.includes('从被动打工到主动创造'));
    assert.ok(mdText.includes('18桌分组破冰'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-025: normalizePageStructuralIntent bridges Chinese logicType & custom topology patterns into canonical archetypes', () => {
  const tl = normalizePageStructuralIntent({
    pageType: 'content',
    logicType: '时序',
    topology: { pattern: 'timeline_table', columns: 1, rowCount: 6, density: 'high' },
    title: '16:00-21:00 全流程精确时间轴',
  });
  assert.equal(tl.archetype, 'event_rundown');
  assert.equal(tl.diagramFamily, 'timeline');
  assert.equal(tl.capacityTier, 'tabular');

  const prog = normalizePageStructuralIntent({
    pageType: 'content',
    logicType: '递进',
    topology: { pattern: 'four_stage_progression', columns: 4, cardCount: 4 },
    title: '四批礼遇入场',
  });
  assert.equal(prog.archetype, 'process_pipeline');
  assert.equal(prog.diagramFamily, 'flow');
  assert.ok(prog.minTextSlots >= 4);

  const cmp = normalizePageStructuralIntent({
    pageType: 'content',
    logicType: '对比',
    topology: { pattern: 'split_primary_alt', columns: 2, cardCount: 3 },
    title: '主推方案与备选平替',
  });
  assert.equal(cmp.archetype, 'comparison_table');
  assert.equal(cmp.diagramFamily, 'comparison');

  const mat = normalizePageStructuralIntent({
    pageType: 'content',
    logicType: '并列',
    topology: { pattern: 'three_round_matrix', columns: 3, cardCount: 3 },
    title: '三轮学工清单',
  });
  assert.equal(mat.archetype, 'matrix_grid');
  assert.equal(mat.diagramFamily, 'matrix');
});

test('ADR-026: search-shells (3-style cohesive trio, toc=0 allowed), anchor-deck soft boost, photo-dump penalty, 2★ M1 demotion & board_audit_sheet', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_r3_m2_'));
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
        logic TEXT,
        archetype TEXT,
        diagram_family TEXT,
        aesthetic_tier INTEGER,
        has_logic_structure INTEGER,
        image_slots INTEGER,
        text_slots INTEGER,
        tone_chrome TEXT,
        background TEXT,
        visual_traits TEXT,
        raw_visual TEXT,
        raw_layout TEXT,
        transferability TEXT,
        preview_locator TEXT,
        preview_status TEXT,
        page_status TEXT
      );
    `);

    const mkImg = async (name) => {
      const p = path.join(tmp, `${name}.png`);
      const bytes = (await generateWireframePlaceholderPng({ width: 320, height: 180, label: name.slice(0, 6) })).bytes;
      await fs.writeFile(p, bytes);
      return p;
    };

    const imgA1 = await mkImg('A1');
    const imgA2 = await mkImg('A2');
    const imgA3 = await mkImg('A3');
    const imgA4 = await mkImg('A4');
    const imgB1 = await mkImg('B1');
    const imgB2 = await mkImg('B2');
    const imgB3 = await mkImg('B3');
    const imgC1 = await mkImg('C1');
    const imgC2 = await mkImg('C2');
    const imgC3 = await mkImg('C3');
    const imgBadPhoto = await mkImg('BADP');
    const imgM1Low = await mkImg('M1LOW');
    const imgUniv4 = await mkImg('UNIV4');

    const ins = db.prepare(`INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

    // Deck A: Cohesive Red-Gold Festive Shell (toc=0! cover + section + ending + structured matrix content)
    const hashA = 'a'.repeat(64);
    ins.run('CP_A_cov', hashA, '2025红金国风新春年会活动策划方案.pptx', 1, '封面', '策略规划', '活动策划', '红金新春封面', '封面', 'hero_statement', null, 4, 1, 1, 3, 'dark:frameless', '深红底', '红金 国风 新春 喜庆 折扇', '深红压纹折扇配金字', '居中大标', 'adaptable', imgA1, 'ok', 'ok');
    ins.run('CP_A_sec', hashA, '2025红金国风新春年会活动策划方案.pptx', 5, '章节页', '策略规划', '活动策划', '第一篇章', '过渡', 'hero_statement', null, 4, 1, 0, 2, 'dark:frameless', '深红底', '红金 国风 新春', '红金国风章节过渡', '大字居中', 'adaptable', imgA2, 'ok', 'ok');
    ins.run('CP_A_end', hashA, '2025红金国风新春年会活动策划方案.pptx', 20, '封底', '结案复盘', '活动策划', '感谢观看', '收束', 'hero_statement', null, 4, 1, 0, 2, 'dark:frameless', '深红底', '红金 国风 新春', '红金国风致谢封底', '居中致谢', 'adaptable', imgA3, 'ok', 'ok');
    ins.run('CP_A_mat', hashA, '2025红金国风新春年会活动策划方案.pptx', 8, '正文页', '实操执行', '活动策划', '三轮核心规划', '并列', 'matrix_grid', 'matrix', 3, 1, 0, 6, 'light:header_footer', '浅米白底', '红金 新春 三栏卡片', '暖白底配三张红金圆角卡片', '三栏并列卡片', 'universal', imgA4, 'ok', 'ok');

    // Deck B: Modern Festive Shell (different visual cluster: light warm paper)
    const hashB = 'b'.repeat(64);
    ins.run('CP_B_cov', hashB, '2026新春晚会国潮游园会方案.pdf', 1, '封面', '策略规划', '活动策划', '国潮晚会封面', '封面', 'hero_statement', null, 4, 1, 1, 3, 'light:bordered', '米黄底', '红金 国潮 新春 暖色', '米黄纸纹配朱红主标', '居中主标', 'adaptable', imgB1, 'ok', 'ok');
    ins.run('CP_B_sec', hashB, '2026新春晚会国潮游园会方案.pdf', 6, '章节页', '策略规划', '活动策划', '篇章二', '过渡', 'hero_statement', null, 3, 1, 0, 2, 'light:bordered', '米黄底', '国潮 新春', '米黄红字章节页', '居中', 'adaptable', imgB2, 'ok', 'ok');
    ins.run('CP_B_end', hashB, '2026新春晚会国潮游园会方案.pdf', 18, '致谢', '结案复盘', '活动策划', '致谢', '收束', 'hero_statement', null, 3, 1, 0, 2, 'light:bordered', '米黄底', '国潮 新春', '米黄红字致谢页', '居中', 'adaptable', imgB3, 'ok', 'ok');

    // Deck C: Dark Tech Shell (non-red competing style)
    const hashC = 'c'.repeat(64);
    ins.run('CP_C_cov', hashC, '2025智能云发布会策划.pdf', 1, '封面', '策略规划', '发布会', '科技封面', '封面', 'hero_statement', null, 4, 1, 1, 2, 'dark:logo_corner', '深蓝底', '深蓝 科技 极简', '深蓝科技网格', '左对齐', 'adaptable', imgC1, 'ok', 'ok');
    ins.run('CP_C_sec', hashC, '2025智能云发布会策划.pdf', 4, '章节页', '策略规划', '发布会', '章节', '过渡', 'hero_statement', null, 4, 1, 0, 2, 'dark:logo_corner', '深蓝底', '深蓝 科技', '深蓝章节', '左对齐', 'adaptable', imgC2, 'ok', 'ok');
    ins.run('CP_C_end', hashC, '2025智能云发布会策划.pdf', 15, '封底', '结案复盘', '发布会', '封底', '收束', 'hero_statement', null, 4, 1, 0, 2, 'dark:logo_corner', '深蓝底', '深蓝 科技', '深蓝封底', '居中', 'adaptable', imgC3, 'ok', 'ok');

    // Sloppy 3★ event photo-dump slide (must lose to 4★ universal process_pipeline on a structured progression slide!)
    const hashBad = 'd'.repeat(64);
    ins.run('CP_bad_photo', hashBad, '2025年会现场照片集.pptx', 4, '正文页', '实操执行', '活动策划', '现场照片', '实拍', 'evidence_showcase', null, 3, 0, 2, 2, 'photo:header_footer', '实拍满屏', '活动 年会 现场照片', '满屏照片压两行字', '两张照片', 'scene_specific', imgBadPhoto, 'ok', 'ok');

    // 2★ M1 borrowed photo-caption slide (must be demoted to Slot #3, NEVER hijack default #1!)
    ins.run('CP_m1_low2', hashBad, '2026诺亚生物新春年会方案.pdf', 9, '正文页', '实操执行', '活动策划', '入场签到实拍', '流程', 'evidence_showcase', null, 2, 0, 2, 2, 'photo:header_footer', '实拍满屏', '活动 年会 签到', '满屏实拍压红条', '全屏实拍', 'scene_specific', imgM1Low, 'ok', 'ok');

    // High-craft 4★ universal process_pipeline layout (should beat 3★ photo dump when anchor deck lacks process_pipeline!)
    const hashUniv = 'e'.repeat(64);
    ins.run('CP_univ_proc4', hashUniv, '2025商业项目四阶段实施框架.pptx', 7, '正文页', '实操执行', '项目执行', '四阶段递进实施', '递进', 'process_pipeline', 'flow', 4, 1, 0, 8, 'light:frameless', '白底', '四阶段 S形流程 清晰卡片', '清爽四阶段彩色流程结构', '四阶段水平递进流程', 'universal', imgUniv4, 'ok', 'ok');

    db.close();

    // 1. search-shells finds 3 distinct shells (even with toc=0) and ranks Red-Gold Festive Shell A #1 + builds shell_trio.png!
    const shellsJson = path.join(tmp, 'shells', 'shells.json');
    const trioPng = path.join(tmp, 'shells', 'shell_trio.png');
    const shellRes = await runProviderCli([
      'search-shells',
      '--db', dbPath,
      '--scenario', 'event',
      '--style-query', '红金 国风 新春 喜庆',
      '--limit', '3',
      '--out', shellsJson,
      '--trio', trioPng,
    ]);
    assert.equal(shellRes.ok, true);
    assert.equal(shellRes.shells.length, 3);
    assert.equal(shellRes.shells[0].deckHash, hashA, 'Red-gold festive deck A must rank as Shell A');
    assert.equal(shellRes.shells[0].hasAgenda, false, 'Shell without dedicated TOC slide must still be eligible');
    assert.ok(existsSync(trioPng), 'search-shells must generate combined shell_trio.png');
    assert.ok(existsSync(shellRes.shells[0].stripPngPath), 'search-shells must generate individual shell_A.png strip');

    // 2. Direct searchSlidesV2: on a 4-stage progression content slide, 4★ universal process_pipeline beats 3★ event photo dump!
    const procRes = searchSlidesV2(dbPath, {
      pageType: 'content',
      pageRole: '实操执行',
      archetype: 'process_pipeline',
      diagramFamily: 'flow',
      scenario: 'event',
      preferredTonePolarity: 'light',
      anchorDeckHash: hashA,
      limit: 3,
    });
    assert.equal(procRes.candidates[0].slideId, 'CP_univ_proc4', '4★ universal process_pipeline must beat 3★ photo-dump on structured progression page');

    // 3. batch-search with --anchor-deck locks cohesive Shell A on Cover/Section/Ending, boosts anchor matrix slide,
    //    demotes 2★ M1 photo-dump to Slot #3, and emits board_audit_sheet_1.png!
    const planPath = path.join(tmp, 'pages.json');
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      deckScenario: '活动策划',
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'cover', title: '2027 新春联欢' },
        { pageId: 'p02', slideIndex: 2, pageType: 'section', title: 'PART 01 序厅' },
        {
          pageId: 'p03',
          slideIndex: 3,
          pageType: 'content',
          pageRole: '实操执行',
          logicType: '并列',
          topology: { pattern: 'three_round_matrix', columns: 3, cardCount: 3 },
          title: '三轮核心互动清单',
        },
        {
          pageId: 'p04',
          slideIndex: 4,
          pageType: 'content',
          pageRole: '实操执行',
          logicType: '递进',
          topology: { pattern: 'four_stage_progression', columns: 4, cardCount: 4 },
          title: '四批入职年份礼遇入场',
          borrowedFrom: { deckHash: hashBad, fileName: '诺亚生物.pdf', physicalPage: 9, contentPageId: 'CP_m1_low2', borrowMode: 'frame_and_logic' },
        },
        { pageId: 'p05', slideIndex: 5, pageType: 'ending', title: '感谢观看' },
      ],
    }), 'utf8');

    const candPath = path.join(tmp, 'batch_candidates.json');
    const boardPath = path.join(tmp, 'selection_board.html');
    const batchOut = await runProviderCli([
      'batch-search',
      '--plan', planPath,
      '--db', dbPath,
      '--scenario', 'event',
      '--anchor-deck', hashA,
      '--style-query', '红金 国风 新春',
      '--tone', 'light',
      '--limit', '3',
      '--out', candPath,
      '--board', boardPath,
    ]);
    assert.equal(batchOut.ok, true);
    assert.ok(Array.isArray(batchOut.auditSheets) && batchOut.auditSheets.length >= 1, 'batch-search must auto-generate board_audit_sheet_*.png');
    assert.ok(existsSync(batchOut.auditSheets[0].path), 'board_audit_sheet_1.png must exist on disk');

    const batchDoc = JSON.parse(await fs.readFile(candPath, 'utf8'));
    const byId = new Map(batchDoc.pages.map((p) => [p.pageId, p]));

    // Cohesive Shell A locked on Cover + Section + Ending!
    assert.equal(byId.get('p01').candidates[0].slideId, 'CP_A_cov');
    assert.equal(byId.get('p01').candidates[0].fromAnchorShell, true);
    assert.equal(byId.get('p02').candidates[0].slideId, 'CP_A_sec');
    assert.equal(byId.get('p05').candidates[0].slideId, 'CP_A_end');

    // Anchor deck's qualified matrix slide boosted to #1 on p03!
    assert.equal(byId.get('p03').candidates[0].slideId, 'CP_A_mat');

    // On p04, 4★ universal process_pipeline takes default #1 while 2★ M1 photo-dump is demoted (NOT #1)!
    assert.equal(byId.get('p04').candidates[0].slideId, 'CP_univ_proc4');
    const demotedM1 = byId.get('p04').candidates.find((c) => c.slideId === 'CP_m1_low2');
    assert.ok(demotedM1 && demotedM1.m1DemotedReference === true, '2★ M1 photo-dump must be demoted to reference slot');

    const boardHtml = await fs.readFile(boardPath, 'utf8');
    assert.ok(boardHtml.includes('已锁定主视觉套壳') || boardHtml.includes('主视觉套壳 · 同源'));
    assert.ok(boardHtml.includes('M1策略原页 · 仅参考'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
