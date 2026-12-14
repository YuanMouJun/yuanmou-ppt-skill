import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runPlanCopyBatches, runValidateCopy } from '../packages/pptx-cli/src/m4-copy/index.mjs';
import { runLockLayout } from '../packages/pptx-cli/src/m3-capsule/index.mjs';

test('M4 Copy Director: plan-copy-batches chunks clean 4-6 slide batches with slot budgets & zero layout coordinates', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m4_copy_'));
  try {
    const workDir = path.join(tmp, 'work');
    await fs.mkdir(path.join(workDir, 'slides', 'p01'), { recursive: true });
    const pages = Array.from({ length: 7 }, (_, i) => ({
      pageId: `p0${i + 1}`,
      slideIndex: i + 1,
      pageType: i === 0 ? 'cover' : 'content',
      title: `第${i + 1}页策略结论`,
      coreMessage: `核心判断标准 ${i + 1}`,
      hardEntities: [`核心指标${i + 1}`],
    }));
    const planPath = path.join(workDir, 'pages.json');
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: '活动策划',
      metricsLedger: { '总控组': '5人', '参与总人数': '180人' },
      pages,
    }), 'utf8');

    // Stage 3A lock file on p01 (contains slot budgets, NO layout coordinates)
    await fs.writeFile(path.join(workDir, 'slides', 'p01', 'layout.lock.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      layoutSha256: 'a'.repeat(64),
      allowedSlots: ['title', 'subtitle'],
      requiredSlots: ['title'],
      optionalSlots: ['subtitle'],
      inlineStyles: { em: { bold: true, color: '#C8102E' } },
      slotBudgets: [{ slot: 'title', maxCjkChars: 16, maxLines: 1, fontSizePt: 36 }],
    }), 'utf8');

    const res = runPlanCopyBatches({ planPath, batchSize: 4 });
    assert.equal(res.ok, true);
    assert.equal(res.batchCount, 2);
    assert.equal(res.batches[0].slideCount, 4);
    assert.equal(res.batches[1].slideCount, 3);

    const b1 = JSON.parse(await fs.readFile(res.batches[0].batchPath, 'utf8'));
    assert.equal(b1.slides[0].lockStatus, 'locked');
    assert.equal(b1.slides[0].slotBudgets[0].maxCjkChars, 16);
    assert.ok(b1.nextSlideHook?.pageId === 'p05', 'Batch 1 must include nextSlideHook for narrative continuity');
    assert.equal(b1.slides[0].nodes, undefined, 'Batch must NEVER leak layout.json geometry nodes to M4 Copy Director');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('M4 Copy Director: validate-copy blocks typography overrides, catches headcount conflicts & emits copy_deck.md', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m4_val_'));
  try {
    const workDir = path.join(tmp, 'work');
    const p1Dir = path.join(workDir, 'slides', 'p01');
    const p2Dir = path.join(workDir, 'slides', 'p02');
    await fs.mkdir(p1Dir, { recursive: true });
    await fs.mkdir(p2Dir, { recursive: true });

    const planPath = path.join(workDir, 'pages.json');
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: '活动策划',
      metricsLedger: { '总控组': '5人' },
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'content', title: '执行分工' },
        { pageId: 'p02', slideIndex: 2, pageType: 'content', title: '人力排班' },
      ],
    }), 'utf8');

    await fs.writeFile(path.join(p1Dir, 'layout.lock.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      allowedSlots: ['title', 'body'],
      requiredSlots: ['title'],
      slotBudgets: [{ slot: 'title', maxCjkChars: 18 }],
    }), 'utf8');

    // Clean p01 + conflicting headcount & illegal outer-box fill/fontFamily in p02 (ADR-038: in-box typography allowed, outer geometry/theme locked)
    await fs.writeFile(path.join(p1Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      slots: { title: '现场**总控组**5人协同执行', body: '零折腾纯享快乐，按桌分组破冰' },
      speakerNotes: '总控组共 5 人分工覆盖全流程。',
    }), 'utf8');
    await fs.writeFile(path.join(p2Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slots: { title: { text: '总控组 4人 排班表', fill: '#FF0000', fontFamily: 'Comic Sans MS' } },
    }), 'utf8');

    const bad = runValidateCopy({ planPath });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.includes('DATA_LAYER_IMMUNITY_VIOLATION') && e.includes('fill')));
    assert.ok(bad.errors.some((e) => e.includes('DATA_LAYER_IMMUNITY_VIOLATION') && e.includes('fontFamily')));
    assert.ok(bad.errors.some((e) => e.includes('总控组') && e.includes('4人')));
    assert.ok(existsSync(bad.copyDeckMdPath), 'validate-copy must emit human-readable copy_deck.md');

    // Fix p02 to valid copy + legal in-box typography override matching ledger
    await fs.writeFile(path.join(p2Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slots: { title: { text: '总控组 5人 现场排班与分工闭环', fontSize: 18, bold: true, align: 'left' } },
    }), 'utf8');

    const okRes = runValidateCopy({ planPath });
    assert.equal(okRes.ok, true, `Expected valid copy, got errors: ${JSON.stringify(okRes.errors)}`);
    const md = await fs.readFile(okRes.copyDeckMdPath, 'utf8');
    assert.ok(md.includes('现场总控组5人协同执行'), 'copy_deck.md must strip semantic markup for human reading');
    assert.ok(md.includes('总控组 5人 现场排班与分工闭环'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('ADR-023: Template-Guided Copy Mapping ("看模填词") forwards refPngPath, slotGuides & supportedInlineRoles and guards minimalist markup + lead-colon alignment', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_adr023_'));
  try {
    const workDir = path.join(tmp, 'work');
    const p1Dir = path.join(workDir, 'slides', 'p01');
    const p2Dir = path.join(workDir, 'slides', 'p02');
    const refsDir = path.join(workDir, 'refs');
    await fs.mkdir(p1Dir, { recursive: true });
    await fs.mkdir(p2Dir, { recursive: true });
    await fs.mkdir(refsDir, { recursive: true });

    // Minimal valid 1x1 PNG reference template image
    const refPng1 = path.join(refsDir, 'p01.png');
    await fs.writeFile(refPng1, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));

    const deckJsonPath = path.join(workDir, 'deck.json');
    await fs.writeFile(deckJsonPath, JSON.stringify({
      schemaVersion: '2.3',
      canvas: { widthPx: 1280, heightPx: 720 },
      palette: { bg: '#FFFFFF', textPrimary: '#111827', accent1: '#B91C1C' },
      fonts: { latin: ['Inter'], ea: ['PingFang SC'] },
      playlist: ['p01', 'p02'],
    }), 'utf8');

    const planPath = path.join(workDir, 'pages.json');
    await fs.writeFile(planPath, JSON.stringify({
      schemaVersion: '2.3',
      copyPolicy: 'distill',
      deckScenario: '活动策划',
      pages: [
        { pageId: 'p01', slideIndex: 1, pageType: 'content', title: '三大策划铁律' },
        { pageId: 'p02', slideIndex: 2, pageType: 'content', title: '执行分工要点' },
      ],
    }), 'utf8');

    // p01: Pure minimalist layout (NO inlineStyles -> supportedInlineRoles: []) + slotGuide on hero_char
    const layout1Path = path.join(p1Dir, 'layout.json');
    await fs.writeFile(layout1Path, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      slideIndex: 1,
      pageType: 'content',
      nodes: [
        {
          id: 'hero',
          type: 'textbox',
          slot: 'slot:hero_char',
          slotGuide: { visualRole: '超大居中单字视觉锚点', rhythm: '严格1字' },
          rect: { x: 200, y: 180, w: 180, h: 180 },
          paragraphs: [{ align: 'center', runs: [{ text: '', fontSize: 72, fontWeight: 700, color: '#8B111C' }] }],
        },
        {
          id: 'sub',
          type: 'textbox',
          slot: 'slot:thesis',
          slotGuide: { visualRole: '底部克制单句总结', rhythm: '12-18字素字' },
          rect: { x: 160, y: 520, w: 960, h: 64 },
          paragraphs: [{ align: 'center', runs: [{ text: '', fontSize: 16, color: '#334155' }] }],
        },
      ],
    }), 'utf8');

    // p02: Lead-in 2-run paragraph (expectsLeadColon: true -> supportedInlineRoles includes "lead")
    const layout2Path = path.join(p2Dir, 'layout.json');
    await fs.writeFile(layout2Path, JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slideIndex: 2,
      pageType: 'content',
      nodes: [
        {
          id: 'lead_box',
          type: 'textbox',
          slot: 'slot:rule',
          rect: { x: 64, y: 120, w: 960, h: 120 },
          paragraphs: [{
            runs: [
              { text: '领词：', bold: true, color: '#B91C1C', fontSize: 15 },
              { text: '', color: '#334155', fontSize: 15 },
            ],
          }],
        },
      ],
    }), 'utf8');

    const lock1 = await runLockLayout({ contractPath: deckJsonPath, layoutPath: layout1Path, pageId: 'p01', refPng: refPng1 });
    assert.equal(lock1.ok, true);
    const lock2 = await runLockLayout({ contractPath: deckJsonPath, layoutPath: layout2Path, pageId: 'p02' });
    assert.equal(lock2.ok, true);

    const batches = runPlanCopyBatches({ planPath, batchSize: 4 });
    const b1 = JSON.parse(await fs.readFile(batches.batches[0].batchPath, 'utf8'));
    const s1 = b1.slides.find((s) => s.pageId === 'p01');
    const s2 = b1.slides.find((s) => s.pageId === 'p02');

    assert.equal(s1.refPngPath, refPng1, 'ADR-023: M4 batch must carry template refPngPath for visual rhythm inspection');
    assert.deepEqual(s1.supportedInlineRoles, [], 'Pure minimalist template must declare supportedInlineRoles=[]');
    assert.equal(s1.slotGuides.hero_char.visualRole, '超大居中单字视觉锚点');
    assert.equal(s1.slotGuides.hero_char.rhythm, '严格1字');
    assert.equal(s1.nodes, undefined, 'M4 batch must still carry ZERO layout.json coordinates/nodes');

    assert.ok(s2.supportedInlineRoles.includes('lead'), '2-run differing-style slot must auto-declare lead role');
    assert.equal(s2.slotGuides.rule.expectsLeadColon, true, '2-run differing-style slot must set expectsLeadColon=true');
    assert.equal(s2.slotBudgets[0].expectsLeadColon, true, 'slotBudgets must merge slotGuides fields cleanly');

    // Heavy **/***/== spam on pure minimalist p01 -> hard error; missing colon on p02 -> LEAD_COLON_MISMATCH warning
    await fs.writeFile(path.join(p1Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      slots: {
        hero_char: '**享**',
        thesis: '坚持**零折腾**与**全员参与**以及==纯享快乐==',
      },
    }), 'utf8');
    await fs.writeFile(path.join(p2Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slots: { rule: '入场十五分钟内完成拍照打卡与抽签分组' },
    }), 'utf8');

    const bad = runValidateCopy({ planPath });
    assert.equal(bad.ok, false, 'Heavy Markdown spam (>2 markers) on pure minimalist template must fail validation');
    assert.ok(bad.errors.some((e) => e.includes('UNSUPPORTED_INLINE_MARKUP')));
    assert.ok(bad.warnings.some((w) => w.includes('LEAD_COLON_MISMATCH')));

    // Clean template-guided copy -> 0 errors, 0 rhetorical warnings
    await fs.writeFile(path.join(p1Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p01',
      slots: { hero_char: '享', thesis: '零折腾纯享快乐，把舞台还给每一位辅导员' },
      speakerNotes: '完整背景说明移入演讲备注，保持画面极简留白。',
    }), 'utf8');
    await fs.writeFile(path.join(p2Dir, 'data.json'), JSON.stringify({
      schemaVersion: '2.3',
      pageId: 'p02',
      slots: { rule: '入场破冰：15分钟内完成拍照打卡与按桌抽签' },
    }), 'utf8');

    const clean = runValidateCopy({ planPath });
    assert.equal(clean.ok, true, `Expected clean ADR-023 copy to pass, got: ${JSON.stringify(clean.errors)}`);
    assert.equal(clean.warnings.filter((w) => w.includes('UNSUPPORTED_INLINE_MARKUP') || w.includes('LEAD_COLON_MISMATCH')).length, 0);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
