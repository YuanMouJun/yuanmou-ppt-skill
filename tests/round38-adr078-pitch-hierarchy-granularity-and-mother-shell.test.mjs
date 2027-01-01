import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encodePng } from '../packages/pptx-cli/src/vision/compare.mjs';
import {
  scaffoldPlanFromMotherDeckPureText,
  searchReferenceDecksPureText,
} from '../packages/pptx-cli/src/shared/strategy-deck-search.mjs';
import {
  buildHumanOutlineMarkdown,
  runAuditGaps,
  runValidatePlan,
} from '../packages/pptx-cli/src/m1-strategy/index.mjs';
import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';
import { runPlanCopyBatches } from '../packages/pptx-cli/src/m4-copy/index.mjs';

function makeSolidPng(w, h, [r, g, b]) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return encodePng(w, h, rgba);
}

test('ADR-078 (1): pure-text search rewards full-lifecycle multi-chapter pitch proposals over flat shallow decks (zero avgStars leak) and scaffold-plan supports @before-ch<N>::CustomTitle', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr078_search_'));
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
        text_slots INTEGER,
        image_slots INTEGER,
        aesthetic_tier INTEGER,
        page_status TEXT
      );
    `);
    const ins = db.prepare('INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');

    // Deck Shallow: 24p flat 3-chapter deck (no Brief Recap, no Competitor teardown, no Budget/KPI)
    const hashShallow = '1'.repeat(64);
    for (let p = 1; p <= 24; p++) {
      const pt = p === 1 ? '封面' : ([3, 10, 18].includes(p) ? '章节页' : (p === 24 ? '封底' : '正文页'));
      const title = pt === '章节页' ? `Part ${p} 护肤种草常规介绍` : `小红书护肤精华种草日常页面 ${p}`;
      ins.run(`CP_sh_${p}`, hashShallow, '2024某品牌小红书常规方案.pdf', p, pt, '策略规划', '小红书种草', title, '并列', 'matrix_grid', 'matrix', 4, 0, 2, 'ok');
    }

    // Deck DeepPitch: 66p 8-section full-lifecycle competitive pitch (Brief Recap + Competitor + Audience/Content + Budget/KPI)
    const hashDeep = '2'.repeat(64);
    const secPages = new Map([
      [3, '01 市场与竞品洞察'],
      [12, '1.2 标杆竞品深度拆解'],
      [20, '02 品牌诊断与总领策略'],
      [28, '2.2 人群分层与买点转译'],
      [38, '03 小红书KFS与场景内容'],
      [48, '3.2 赛马测试与转化链路'],
      [56, '04 SEO舆情护航'],
      [61, '05 预算报价与KPI预估'],
    ]);
    for (let p = 1; p <= 66; p++) {
      let pt = '正文页';
      let title = `小红书护肤精华种草执行页 ${p}`;
      if (p === 1) { pt = '封面'; title = '2025护肤精华小红书年度推广方案'; }
      else if (p === 2) { pt = '正文页'; title = 'Brief Recap 项目命题与核心挑战解码'; }
      else if (secPages.has(p)) { pt = '章节页'; title = secPages.get(p); }
      else if (p >= 13 && p <= 16) { title = `核心竞品深度拆解与投放对标 ${p}`; }
      else if (p >= 29 && p <= 36) { title = `核心人群画像与日夜场景内容策略 ${p}`; }
      else if (p >= 62 && p <= 65) { title = `全年预算分配报价表与KPI效果预估 ${p}`; }
      else if (p === 66) { pt = '致谢'; title = '感谢观看'; }
      ins.run(`CP_dp_${p}`, hashDeep, '2025标杆护肤品牌小红书年度推广方案.pdf', p, pt, '策略规划', '小红书种草', title, '递进', 'process_pipeline', 'flow', 5, 0, 4, 'ok');
    }

    // Donor segment deck for @before-ch2::CustomTitle test
    const hashDonor = '3'.repeat(64);
    for (let p = 1; p <= 6; p++) {
      ins.run(
        `CP_dn_${p}`,
        hashDonor,
        '2024美妆竞品深挖专案.pdf',
        p,
        p === 2 ? '章节页' : '正文页',
        '洞察诊断',
        '竞品对标',
        p === 2 ? '标杆竞品深挖' : `标杆竞品灰豚漏斗与爆文拆解 ${p}`,
        '对比',
        'comparison_table',
        'comparison',
        6,
        0,
        4,
        'ok',
      );
    }
    db.close();

    const searchRes = await searchReferenceDecksPureText(dbPath, {
      scenario: 'seeding',
      query: '小红书 护肤 精华 种草',
      limit: 5,
    });
    assert.equal(searchRes.ok, true);
    assert.equal('avgStars' in searchRes.decks[0], false, 'must never leak visual avgStars in M1 pure-text search');
    const deepEntry = searchRes.decks.find((d) => d.deckHash === hashDeep);
    const shallowEntry = searchRes.decks.find((d) => d.deckHash === hashShallow);
    assert.ok(deepEntry && shallowEntry);
    assert.equal(deepEntry.pitchPillars?.length, 4, 'deep pitch deck must detect all 4 lifecycle pillars');
    assert.ok(
      deepEntry.matchScore > shallowEntry.matchScore,
      `expected 66p 8-section full-lifecycle pitch (${deepEntry.matchScore}) to outrank 24p flat shallow deck (${shallowEntry.matchScore})`,
    );

    const scaf = await scaffoldPlanFromMotherDeckPureText(dbPath, {
      motherDeckHash: hashShallow.slice(0, 12),
      grafts: [`${hashDonor.slice(0, 12)}:2-4@before-ch2::02 标杆竞品深度拆解`],
      scenario: 'seeding',
    });
    assert.ok(scaf.plan && scaf.summary, 'scaffoldPlanFromMotherDeckPureText must return plan and summary');
    const graftedSlides = scaf.plan.pages.filter((pg) => pg.section === '02 标杆竞品深度拆解');
    assert.equal(graftedSlides.length, 3, 'expected 3 grafted slides under custom section title before ch2');
    const firstCh2Idx = scaf.plan.pages.findIndex((pg) => pg.borrowedFrom?.deckHash === hashShallow.slice(0, 12) && pg.borrowedFrom?.physicalPage === 10);
    const firstGraftIdx = scaf.plan.pages.findIndex((pg) => pg.section === '02 标杆竞品深度拆解');
    assert.ok(firstGraftIdx > 0 && firstGraftIdx < firstCh2Idx, 'grafted chapter must appear strictly before mother ch2');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-078 (2): two-level section + subsection hierarchy, cross-subsection reordering freedom, secondary sectionLevel:2 TOC exemption, and pitch granularity warnings', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr078_m1_'));
  try {
    // Write brief.md with 12 deliverables + asset_manifest.json with 24 usable assets
    const briefLines = ['# 项目 Brief', '', '## Brief 必交清单'];
    for (let i = 1; i <= 12; i++) briefLines.push(`- [必交] 核心竞标交付模块 ${i}`);
    fs.writeFileSync(path.join(tmp, 'brief.md'), briefLines.join('\n'), 'utf8');
    fs.writeFileSync(
      path.join(tmp, 'asset_manifest.json'),
      JSON.stringify({
        assets: Array.from({ length: 24 }, (_, i) => ({
          id: `asset_${i + 1}`,
          usable: true,
          assetRole: 'reference_demo',
          width: 900,
          height: 500,
        })),
      }),
      'utf8',
    );

    const borrowedDecks = [
      { deckHash: 'aaaa1111aaaa', fileName: '2025护肤年度全案A.pdf', usage: '主干母体' },
      { deckHash: 'bbbb2222bbbb', fileName: '2024美妆双11全指南B.pdf', usage: '整章嫁接' },
      { deckHash: 'cccc3333cccc', fileName: '2024小红书年度规划C.pdf', usage: '整章嫁接' },
    ];

    const mkContent = (idx, section, subsection, physPage, hash = 'aaaa1111aaaa') => ({
      pageId: `P${String(idx).padStart(2, '0')}`,
      slideIndex: idx,
      section,
      ...(subsection ? { subsection } : {}),
      pageType: 'content',
      pageRole: '洞察诊断',
      archetype: 'matrix_grid',
      diagramFamily: 'matrix',
      logicType: 'parallel',
      title: `模块深度拆解结论 ${idx}`,
      coreMessage: `核心商业推导 ${idx}`,
      hardEntities: ['¥399/盒'],
      onSlideNodes: [`实证论据 A${idx}`, `实证论据 B${idx}`],
      topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 1, usesTable: false },
      imageSlotsNeeded: 0,
      borrowedFrom: {
        deckHash: hash,
        contentPageId: `CP_${idx}_${physPage}`,
        physicalPage: physPage,
        borrowMode: 'frame_and_logic',
      },
    });

    // Case A: Reordered mother pages across distinct subsections (P26-28 in 1.2 BEFORE P17-19 in 1.3) + sectionLevel:2 sub-divider
    const pagesA = [
      {
        pageId: 'P01', slideIndex: 1, section: '封面', pageType: 'cover', archetype: 'hero_statement', diagramFamily: null,
        title: '星曜紧塑日夜精华 2027 推广全案', hardEntities: ['星曜护肤'], onSlideNodes: ['2027 年度推广全案'],
        topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, usesTable: false }, imageSlotsNeeded: 0,
      },
      {
        pageId: 'P02', slideIndex: 2, section: '目录', pageType: 'agenda', archetype: 'process_pipeline', diagramFamily: 'flow',
        title: '目录 CONTENTS', hardEntities: ['01 市场与竞品洞察', '02 全链路执行'],
        onSlideNodes: ['01 市场与竞品洞察', '02 全链路执行'],
        topology: { nodeCount: 2, weightMode: 'balanced', verticalLayers: 1, usesTable: false }, imageSlotsNeeded: 0,
      },
      {
        pageId: 'P03', slideIndex: 3, section: '01 市场与竞品洞察', pageType: 'section', sectionLevel: 1, archetype: 'hero_statement', diagramFamily: null,
        title: '01 市场与竞品洞察', hardEntities: ['01 市场与竞品洞察'], onSlideNodes: ['01 市场与竞品洞察'],
        topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, usesTable: false }, imageSlotsNeeded: 0,
      },
      // Subsection 1.1 borrows mother P26, P27, P28
      mkContent(4, '01 市场与竞品洞察', '1.1 标杆竞品深挖', 26),
      mkContent(5, '01 市场与竞品洞察', '1.1 标杆竞品深挖', 27),
      mkContent(6, '01 市场与竞品洞察', '1.1 标杆竞品深挖', 28),
      // Secondary sub-chapter divider (sectionLevel: 2, NOT listed on P02 TOC -> must NOT trigger TOC_SECTION_DRIFT!)
      {
        pageId: 'P07', slideIndex: 7, section: '01 市场与竞品洞察', subsection: '1.2 本品资产与双面舆情排雷',
        pageType: 'section', sectionLevel: 2, archetype: 'hero_statement', diagramFamily: null,
        title: '1.2 本品资产与双面舆情排雷', hardEntities: ['双面舆情'], onSlideNodes: ['1.2 本品资产与双面舆情排雷'],
        topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, usesTable: false }, imageSlotsNeeded: 0,
      },
      // Subsection 1.2 borrows mother P16, P17, P20 (lower physicalPage than 26..28, but in a distinct subsection!)
      mkContent(8, '01 市场与竞品洞察', '1.2 本品资产与双面舆情排雷', 16),
      mkContent(9, '01 市场与竞品洞察', '1.2 本品资产与双面舆情排雷', 17),
      mkContent(10, '01 市场与竞品洞察', '1.2 本品资产与双面舆情排雷', 20),
      {
        pageId: 'P11', slideIndex: 11, section: '02 全链路执行', pageType: 'section', sectionLevel: 1, archetype: 'hero_statement', diagramFamily: null,
        title: '02 全链路执行', hardEntities: ['02 全链路执行'], onSlideNodes: ['02 全链路执行'],
        topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, usesTable: false }, imageSlotsNeeded: 0,
      },
      mkContent(12, '02 全链路执行', '2.1 KFS种草矩阵', 30),
      mkContent(13, '02 全链路执行', '2.1 KFS种草矩阵', 31),
      {
        pageId: 'P14', slideIndex: 14, section: '封底', pageType: 'ending', archetype: 'hero_statement', diagramFamily: null,
        title: '感谢聆听', hardEntities: [], onSlideNodes: ['感谢聆听'],
        topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, usesTable: false }, imageSlotsNeeded: 0,
      },
    ];

    const planAPath = path.join(tmp, 'pages_a.json');
    const planAObj = {
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      borrowedDecks,
      structurePlan: {
        mode: 'backbone_plus_graft',
        backboneDeckHash: 'aaaa1111aaaa',
        scaffoldedFrom: { motherDeckHash: 'aaaa1111aaaa', motherChapters: [] },
        chapters: [
          {
            section: '01 市场与竞品洞察',
            subsections: ['1.1 标杆竞品深挖', '1.2 本品资产与双面舆情排雷'],
            sourceDeckHash: 'aaaa1111aaaa',
            sourceChapter: 'P16-P28',
            adaptation: '按正向因果先拆竞品再诊本品',
          },
          {
            section: '02 全链路执行',
            subsections: ['2.1 KFS种草矩阵'],
            sourceDeckHash: 'aaaa1111aaaa',
            sourceChapter: 'P30-P31',
            adaptation: '落地执行',
          },
        ],
      },
      briefDeliverables: Array.from({ length: 12 }, (_, i) => ({ requirement: `模块${i + 1}`, mappedPageIds: ['P04'] })),
      pages: pagesA,
    };
    fs.writeFileSync(planAPath, JSON.stringify(planAObj, null, 2), 'utf8');

    const valA = runValidatePlan({ planPath: planAPath });
    assert.equal(valA.ok, true, `unexpected errors: ${valA.errors.join('; ')}`);
    assert.equal(
      valA.warnings.some((w) => w.includes('BORROWED_ORDER_SCRAMBLED')),
      false,
      `reordering across distinct subsections must NOT emit BORROWED_ORDER_SCRAMBLED: ${valA.warnings.join('; ')}`,
    );
    const mdA = buildHumanOutlineMarkdown(planAObj);
    assert.ok(mdA.includes('（含：1.1 标杆竞品深挖 / 1.2 本品资产与双面舆情排雷）'));
    assert.ok(mdA.includes('[1.1 标杆竞品深挖] 模块深度拆解结论 4'));
    assert.ok(mdA.includes('section(子节)'));

    const gapsA = runAuditGaps({
      planPath: planAPath,
      assetsPath: path.join(tmp, 'asset_manifest.json'),
      outPath: path.join(tmp, 'gaps_a.json'),
    });
    assert.equal(gapsA.crossSlideAudit.tocDrift.length, 0, 'sectionLevel:2 sub-divider must NOT trigger TOC_SECTION_DRIFT');

    const copyBatches = runPlanCopyBatches({ planPath: planAPath, outDir: path.join(tmp, 'copy_batches') });
    assert.equal(copyBatches.ok, true);
    const b1 = JSON.parse(fs.readFileSync(path.join(tmp, 'copy_batches', 'batch_02.json'), 'utf8'));
    assert.equal(b1.slides[0].subsection, '1.1 标杆竞品深挖');
    assert.ok(b1.deckOutline.some((line) => line.includes('/ 1.1 标杆竞品深挖')));

    // Case B: 32-page compressed deck with a 15-page flat chapter (0 subsections), 12 deliverables & 24 usable assets
    const flatPages = [
      pagesA[0],
      pagesA[1],
      pagesA[2],
      ...Array.from({ length: 15 }, (_, idx) => mkContent(idx + 4, '01 市场与竞品洞察', null, idx + 4)),
      pagesA[10],
      ...Array.from({ length: 12 }, (_, idx) => mkContent(idx + 20, '02 全链路执行', null, idx + 30)),
      { ...pagesA[13], pageId: 'P32', slideIndex: 32 },
    ];
    const planBPath = path.join(tmp, 'pages.json');
    fs.writeFileSync(planBPath, JSON.stringify({ ...planAObj, pages: flatPages }, null, 2), 'utf8');
    const valB = runValidatePlan({ planPath: planBPath });
    assert.ok(valB.warnings.some((w) => w.includes('FLAT_LONG_CHAPTER_NO_SUBSECTIONS')));
    assert.ok(valB.warnings.some((w) => w.includes('PITCH_GRANULARITY_COMPRESSED')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-078 (3): M2 search-shells ignores reference_demo screenshots for hasHdHeroAssets, penalizes phone/water-bottle cutout shells, and warns when --decks omits Mother Deck shell', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr078_m2_'));
  try {
    const imgPath = path.join(tmp, 'prev.png');
    fs.writeFileSync(imgPath, makeSolidPng(320, 180, [235, 242, 252]));
    const dbPath = path.join(tmp, 'm2.db');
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
        archetype TEXT,
        aesthetic_tier INTEGER,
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
    const ins = db.prepare('INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');

    const addDeck = (hash, fileName, covLayout, secLayout, stars = 4) => {
      ins.run(`CP_${hash.slice(0,4)}_1`, hash, fileName, 1, '封面', '策略规划', '小红书种草', '提案封面', 'hero_statement', stars, 1, 3, 'light:frameless', '蓝白渐变', '蓝白 极简 科研', covLayout, covLayout, 'adaptable', imgPath, 'ok', 'ok');
      ins.run(`CP_${hash.slice(0,4)}_2`, hash, fileName, 2, '章节页', '策略规划', '小红书种草', '第一部分', 'hero_statement', stars, 0, 2, 'light:frameless', '蓝白渐变', '蓝白 极简', secLayout, secLayout, 'universal', imgPath, 'ok', 'ok');
      ins.run(`CP_${hash.slice(0,4)}_3`, hash, fileName, 3, '正文页', '策略规划', '小红书种草', '策略页', 'matrix_grid', stars, 0, 6, 'light:header_footer', '白底', '蓝白', '三栏卡片', '三栏卡片', 'universal', imgPath, 'ok', 'ok');
      ins.run(`CP_${hash.slice(0,4)}_4`, hash, fileName, 4, '封底', '结案复盘', '小红书种草', '致谢', 'hero_statement', stars, 0, 1, 'light:frameless', '蓝白渐变', '蓝白', '极简致谢', '极简致谢', 'universal', imgPath, 'ok', 'ok');
    };

    const hashMother = 'm'.repeat(64);
    const hashPhone = 'p'.repeat(64);
    const hashClean = 'c'.repeat(64);
    addDeck(hashMother, '2025护肤母体全案.pdf', '柔粉渐变纯文字居中封面', '柔粉章节页', 3);
    addDeck(hashPhone, '2025小米手机小红书种草案.pptx', '左白右蓝斜置银白闪钻智能手机背面特写', '简约章节页', 4);
    addDeck(hashClean, '2025功效护肤小红书策略案.pdf', '极简院线深蓝流线几何封面无实物抠图', '深蓝几何章节页', 4);
    db.close();

    const ymDir = path.join(tmp, 'YuanMouPPT');
    fs.mkdirSync(ymDir, { recursive: true });
    const manifestPath = path.join(ymDir, 'asset_manifest.json');
    // Only reference_demo Huitun screenshots >=800px (0 brand_clean!)
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        assets: [
          { id: 'asset_01', usable: true, assetRole: 'reference_demo', width: 966, height: 532 },
          { id: 'asset_02', usable: true, assetRole: 'reference_demo', width: 1200, height: 600 },
        ],
      }),
      'utf8',
    );
    const planPath = path.join(ymDir, 'pages.json');
    fs.writeFileSync(
      planPath,
      JSON.stringify({
        schemaVersion: '2.3',
        copyPolicy: 'distill',
        deckScenario: 'seeding',
        structurePlan: { mode: 'backbone_plus_graft', backboneDeckHash: hashMother.slice(0, 12), chapters: [] },
        pages: [],
      }),
      'utf8',
    );

    const probeRes = await runProviderCli([
      'search-shells',
      '--db', dbPath,
      '--plan', planPath,
      '--assets', manifestPath,
      '--scenario', 'seeding',
      '--style-query', '蓝白 极简 科研',
      '--limit', '3',
      '--out', path.join(ymDir, 'shells', 'probe.json'),
      '--trio', path.join(ymDir, 'shells', 'probe.png'),
    ]);
    assert.equal(probeRes.ok, true);
    assert.equal(probeRes.shells[0].deckHash, hashMother, 'Mother deck shell must stay pinned at #1');
    assert.equal(probeRes.shells[0].isMotherDeckShell, true);
    const phoneSh = probeRes.shells.find((s) => s.deckHash === hashPhone);
    const cleanSh = probeRes.shells.find((s) => s.deckHash === hashClean);
    assert.ok(phoneSh?.requiresHdHeroAsset, 'smartphone cutout shell must be flagged requiresHdHeroAsset');
    assert.ok(cleanSh.score > phoneSh.score, `clean non-cutout shell (${cleanSh.score}) must outrank phone cutout shell (${phoneSh.score}) when brand_clean === 0`);

    // Curated --decks omitting mother deck shell -> emits motherShellOmittedWarning
    const omitRes = await runProviderCli([
      'search-shells',
      '--db', dbPath,
      '--plan', planPath,
      '--decks', `${hashPhone.slice(0, 12)},${hashClean.slice(0, 12)}`,
      '--out', path.join(ymDir, 'shells', 'curated.json'),
      '--trio', path.join(ymDir, 'shells', 'curated.png'),
    ]);
    assert.equal(omitRes.ok, true);
    assert.ok(
      String(omitRes.motherShellOmittedWarning || '').includes('MOTHER_SHELL_OMITTED'),
      'expected MOTHER_SHELL_OMITTED warning when --decks drops the anchored Mother Deck shell',
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
