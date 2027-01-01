import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

import { runProviderCli } from '../packages/pptx-cli/src/m2-provider/index.mjs';

function createAdr068FixtureDb(dbPath, qualityDbPath) {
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
  const anchor = 'aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111';
  const mother = 'bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222bbbb2222';
  const partner = 'cccc3333cccc3333cccc3333cccc3333cccc3333cccc3333cccc3333cccc3333';

  // Anchor Visual Shell deck (4-piece)
  ins.run('CP_sh_cov', anchor, '2026祖玛珑高定套壳.pptx', 1, '封面', '正常', null, '美妆', '封面', null, 'hero_statement', '极简封面', '白底黑金', 'light_clean', '#FFFFFF', 'minimal', null, 2, 0, 5, 5, 'compact', '封面 美妆 白底', null, 'ok');
  ins.run('CP_sh_toc', anchor, '2026祖玛珑高定套壳.pptx', 2, '目录', '正常', null, '美妆', '目录', null, 'process_pipeline', '四章目录', '白底黑金', 'light_clean', '#FFFFFF', 'minimal', 'flow', 4, 0, 5, 5, 'compact', '目录 美妆', null, 'ok');
  ins.run('CP_sh_sec', anchor, '2026祖玛珑高定套壳.pptx', 3, '章节页', '正常', null, '美妆', '第一章', null, 'hero_statement', '章节页', '白底黑金', 'light_clean', '#FFFFFF', 'minimal', null, 2, 0, 5, 5, 'compact', '章节 美妆', null, 'ok');
  ins.run('CP_sh_end', anchor, '2026祖玛珑高定套壳.pptx', 4, '封底', '正常', null, '美妆', '谢谢', null, 'hero_statement', '封底', '白底黑金', 'light_clean', '#FFFFFF', 'minimal', null, 1, 0, 5, 5, 'compact', '封底 美妆', null, 'ok');

  // Mother Deck: 2 healthy 4-star + 1 direct_reuse 4-star + 1 physically broken slide + 1 blacklisted 4-star
  ins.run('CP_m_ok1', mother, '2024施丹兰小红书方案.pdf', 4, '正文页', '正常', '洞察诊断', '行业趋势', '小红书心智优势', 'parallel', 'matrix_grid', '双栏对比', '浅色留白', 'light_clean', '#FFFFFF', 'clean', 'matrix', 4, 0, 4, 4, 'standard', '小红书 平台 心智', null, 'ok');
  ins.run('CP_m_dr', mother, '2024施丹兰小红书方案.pdf', 5, '正文页', '正常', '洞察诊断', '平台生态', '小红书评测优势', 'parallel', 'matrix_grid', '三栏结构', '浅色留白', 'light_clean', '#FFFFFF', 'clean', 'matrix', 3, 0, 4, 4, 'standard', '小红书 评测 平台', null, 'ok');
  ins.run('CP_m_ok2', mother, '2024施丹兰小红书方案.pdf', 6, '正文页', '正常', '策略规划', '种草策略', '达人金字塔', 'hierarchy', 'layered_architecture', '金字塔', '浅色留白', 'light_clean', '#FFFFFF', 'clean', 'hierarchy', 4, 0, 4, 4, 'standard', '达人 金字塔 策略', null, 'ok');
  ins.run('CP_m_low', mother, '2024施丹兰小红书方案.pdf', 7, '正文页', '受阻：破图', '策略规划', '种草', '物理损坏回退页', 'parallel', 'matrix_grid', '杂乱', '黑块破图', 'dark', '#111111', 'noisy', 'matrix', 4, 0, 1, 1, 'standard', '策略 低星', null, '缺失');
  ins.run('CP_m_blk', mother, '2024施丹兰小红书方案.pdf', 8, '正文页', '正常', '策略规划', '种草', '黑名单页', 'parallel', 'matrix_grid', '双栏', '浅色', 'light_clean', '#FFFFFF', 'clean', 'matrix', 4, 0, 4, 4, 'standard', '策略 黑名单', null, 'ok');

  // Healthy library fallback & original slides
  for (let i = 1; i <= 4; i++) {
    ins.run(`CP_lib_${i}`, partner, '2025美妆种草精选.pptx', i, '正文页', '正常', '策略规划', '策略', `精选版式 ${i}`, 'parallel', 'matrix_grid', '四栏卡片', '白底现代', 'light_clean', '#FFFFFF', 'clean', 'matrix', 4, 0, 5, 5, 'standard', '策略 美妆 卡片 矩阵 四栏 合规 预算', null, 'ok');
  }
  db.close();

  const qdb = new DatabaseSync(qualityDbPath);
  qdb.exec(`
    CREATE TABLE item_quality (
      slide_id TEXT PRIMARY KEY,
      blacklisted INTEGER NOT NULL DEFAULT 0,
      blacklist_reason TEXT,
      verified_score REAL,
      exposures INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
  `);
  qdb.prepare(`INSERT INTO item_quality VALUES (?,?,?,?,?,?)`).run('CP_m_blk', 1, 'test_blacklist', null, 3, new Date().toISOString());
  qdb.close();
  return { anchor, mother };
}

test('ADR-068: --lock-borrowed locks healthy mother/direct_reuse pages in-place, auto-falls back 1-star & blacklisted, leaves originals selectable, and supports no-selections build-blueprint', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr068_'));
  try {
    const dbPath = path.join(tmp, 'idx.db');
    const qualityDbPath = path.join(tmp, 'quality.db');
    const { anchor, mother } = createAdr068FixtureDb(dbPath, qualityDbPath);

    const planPath = path.join(tmp, 'pages.json');
    fs.writeFileSync(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      borrowedDecks: [
        { deckHash: mother, fileName: '2024施丹兰小红书方案.pdf', usage: '主干母体' },
      ],
      structurePlan: {
        mode: 'backbone_plus_graft',
        backboneDeckHash: mother.slice(0, 12),
        scaffoldedFrom: { motherDeckHash: mother.slice(0, 12), motherContentCount: 5 },
      },
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '封面', archetype: 'hero_statement', imageSlotsNeeded: 0 },
        { pageId: 'P02', slideIndex: 2, pageType: 'agenda', title: '目录', archetype: 'process_pipeline', imageSlotsNeeded: 0 },
        { pageId: 'P03', slideIndex: 3, pageType: 'section', title: '第一章', archetype: 'hero_statement', imageSlotsNeeded: 0 },
        { pageId: 'P04', slideIndex: 4, pageType: 'content', pageRole: '洞察诊断', title: '平台心智', archetype: 'matrix_grid', diagramFamily: 'matrix', imageSlotsNeeded: 0, borrowedFrom: { deckHash: mother.slice(0, 12), contentPageId: 'CP_m_ok1', physicalPage: 4, borrowMode: 'frame_and_logic' } },
        { pageId: 'P05', slideIndex: 5, pageType: 'content', pageRole: '洞察诊断', title: '评测优势', archetype: 'matrix_grid', diagramFamily: 'matrix', imageSlotsNeeded: 0, borrowedFrom: { deckHash: mother.slice(0, 12), contentPageId: 'CP_m_dr', physicalPage: 5, borrowMode: 'direct_reuse' } },
        { pageId: 'P06', slideIndex: 6, pageType: 'content', pageRole: '策略规划', title: '达人金字塔', archetype: 'layered_architecture', diagramFamily: 'hierarchy', imageSlotsNeeded: 0, borrowedFrom: { deckHash: mother.slice(0, 12), contentPageId: 'CP_m_ok2', physicalPage: 6, borrowMode: 'frame_and_logic' } },
        { pageId: 'P07', slideIndex: 7, pageType: 'content', pageRole: '策略规划', title: '低星回退页', archetype: 'matrix_grid', diagramFamily: 'matrix', imageSlotsNeeded: 0, borrowedFrom: { deckHash: mother.slice(0, 12), contentPageId: 'CP_m_low', physicalPage: 7, borrowMode: 'frame_and_logic' } },
        { pageId: 'P08', slideIndex: 8, pageType: 'content', pageRole: '策略规划', title: '黑名单回退页', archetype: 'matrix_grid', diagramFamily: 'matrix', imageSlotsNeeded: 0, borrowedFrom: { deckHash: mother.slice(0, 12), contentPageId: 'CP_m_blk', physicalPage: 8, borrowMode: 'frame_and_logic' } },
        { pageId: 'P09', slideIndex: 9, pageType: 'content', pageRole: '策略规划', title: '合规指南（原创）', archetype: 'matrix_grid', diagramFamily: 'matrix', imageSlotsNeeded: 0 },
        { pageId: 'P10', slideIndex: 10, pageType: 'ending', title: '谢谢', archetype: 'hero_statement', imageSlotsNeeded: 0 },
      ],
    }, null, 2));

    const outJson = path.join(tmp, 'batch.json');
    const outBoard = path.join(tmp, 'board.html');
    const res = await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--quality-db', qualityDbPath,
      '--plan', planPath,
      '--scenario', 'seeding',
      '--anchor-deck', anchor,
      '--lock-borrowed',
      '--no-previews',
      '--out', outJson,
      '--board', outBoard,
    ]);

    assert.equal(res.ok, true);
    assert.equal(res.lockBorrowed, true);
    assert.equal(res.shellLockedCount, 4, 'cover, agenda, section, ending locked');
    assert.equal(res.borrowedLockedCount, 3, 'P04, P05 (direct_reuse), P06 locked in-place');
    assert.equal(res.selectablePagesCount, 3, 'P07 (1-star), P08 (blacklisted), P09 (original) remain selectable');
    assert.equal(res.allPagesLocked, false);
    assert.deepEqual(res.borrowedFallbackPageIds.sort(), ['P07', 'P08']);

    const html = fs.readFileSync(outBoard, 'utf8');
    assert.ok(html.includes('已锁母体原版·换肤'), 'board must render locked mother badge');
    const lockedAttrCount = (html.match(/data-shell-locked="1"/g) || []).length;
    assert.equal(lockedAttrCount, 7, '4 shells + 3 mother slides should share data-shell-locked="1"');

    const batch = JSON.parse(fs.readFileSync(outJson, 'utf8'));
    assert.equal(batch.lockBorrowed, true);
    const p5 = batch.pages.find((x) => x.pageId === 'P05');
    assert.equal(p5.borrowedLocked, true);
    assert.equal(p5.candidates[0].m1DirectReuse, true);
    assert.equal(p5.candidates[0].m1BorrowedRecolor, true);

    // build-blueprint WITHOUT --selections works seamlessly
    const bpOut = path.join(tmp, 'deck_blueprint.json');
    const bp = await runProviderCli(['build-blueprint', '--candidates', outJson, '--out', bpOut, '--plan', planPath]);
    assert.equal(bp.slides.length, 10);
    const bpDoc = JSON.parse(fs.readFileSync(bpOut, 'utf8'));
    assert.equal(bpDoc.slides.find((x) => x.pageId === 'P04').selectedTemplateId, 'CP_m_ok1');
    assert.equal(bpDoc.slides.find((x) => x.pageId === 'P05').selectedTemplateId, 'CP_m_dr');
    assert.equal(bpDoc.slides.find((x) => x.pageId === 'P06').selectedTemplateId, 'CP_m_ok2');
    assert.notEqual(bpDoc.slides.find((x) => x.pageId === 'P07').selectedTemplateId, 'CP_m_low');
    assert.notEqual(bpDoc.slides.find((x) => x.pageId === 'P08').selectedTemplateId, 'CP_m_blk');

    // Default run WITHOUT --lock-borrowed preserves full selection board (borrowedLockedCount === 0)
    const outDefault = path.join(tmp, 'batch_default.json');
    const resDef = await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--quality-db', qualityDbPath,
      '--plan', planPath,
      '--scenario', 'seeding',
      '--anchor-deck', anchor,
      '--no-previews',
      '--out', outDefault,
      '--board', path.join(tmp, 'board_default.html'),
    ]);
    assert.equal(resDef.borrowedLockedCount, 0);
    assert.equal(resDef.selectablePagesCount, 6);

    // All-borrowed healthy deck -> allPagesLocked === true, auditSheets empty
    const allLockedPlan = path.join(tmp, 'all_locked.json');
    fs.writeFileSync(allLockedPlan, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: 'seeding',
      pages: [
        { pageId: 'P01', slideIndex: 1, pageType: 'cover', title: '封面', archetype: 'hero_statement', imageSlotsNeeded: 0 },
        { pageId: 'P02', slideIndex: 2, pageType: 'content', pageRole: '洞察诊断', title: '平台心智', archetype: 'matrix_grid', imageSlotsNeeded: 0, borrowedFrom: { deckHash: mother.slice(0, 12), contentPageId: 'CP_m_ok1', physicalPage: 4, borrowMode: 'frame_and_logic' } },
        { pageId: 'P03', slideIndex: 3, pageType: 'ending', title: '谢谢', archetype: 'hero_statement', imageSlotsNeeded: 0 },
      ],
    }, null, 2));
    const resAll = await runProviderCli([
      'batch-search',
      '--db', dbPath,
      '--quality-db', qualityDbPath,
      '--plan', allLockedPlan,
      '--scenario', 'seeding',
      '--anchor-deck', anchor,
      '--lock-borrowed',
      '--no-previews',
      '--out', path.join(tmp, 'all_batch.json'),
      '--board', path.join(tmp, 'all_board.html'),
    ]);
    assert.equal(resAll.allPagesLocked, true);
    assert.equal(resAll.selectablePagesCount, 0);
    assert.equal(resAll.auditSheets.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-068 CLI help: batch-search --help documents --lock-borrowed with zero writes', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const provCli = path.join(repoRoot, 'skills', 'yuanmou-ppt', 'scripts', 'provider_cli.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym_adr068_help_'));
  try {
    const out = execFileSync(process.execPath, [provCli, 'batch-search', '--help'], { cwd: tmp, encoding: 'utf8' });
    assert.ok(out.includes('--lock-borrowed'));
    assert.equal(fs.readdirSync(tmp).length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
