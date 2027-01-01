// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * Single-source user-facing asset summary writer, locale detector & compact zh/en UI strings
 * shared cleanly by M0 (`m0-intake`), M1 (`m1-strategy`), M2 (`m2-provider`), M3 (`m3-capsule`) & M4 (`m4-copy`) (ADR-042 / ADR-052).
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const EXPLICIT_EN_NAME_RE = /^(?:Proposal_Outline|Open_Questions|Usable_Assets|Layout_Selection_Board|Visual_Shells_Compare)/i;
const DEFAULT_TECH_NAME_RE = /^(?:outline|gaps_feedback|assets_summary|selection_board|shell_trio)\.(?:md|html|png)$/i;

/**
 * Lightweight deliverable locale detector (`'zh' | 'en'`, ADR-052):
 * - CJK characters in output filename -> `'zh'`
 * - Explicit localized English deliverable filename -> `'en'`
 * - Otherwise inspect `sampleText` CJK ratio (`>= 0.08` -> `'zh'`, clear Latin prose -> `'en'`, empty -> `'zh'`).
 */
export function detectDeliverableLocale(hintPath = '', sampleText = '') {
  const base = hintPath ? path.basename(String(hintPath)) : '';
  if (/[\u4e00-\u9fff]/.test(base)) return 'zh';
  if (EXPLICIT_EN_NAME_RE.test(base)) return 'en';
  const txt = String(sampleText || '');
  const nonWs = txt.replace(/\s+/g, '');
  if (nonWs.length > 0) {
    const cjk = (nonWs.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (nonWs.match(/[A-Za-z]/g) || []).length;
    if (cjk / nonWs.length >= 0.08) return 'zh';
    if (latin >= 12 && cjk === 0) return 'en';
  }
  if (base && !DEFAULT_TECH_NAME_RE.test(base) && /^[A-Za-z0-9._-]+$/.test(base)) {
    return 'en';
  }
  return 'zh';
}

/**
 * Single-source resolver for M0's asset summary Markdown across M3 (`workers.mjs`) & M4 (`m4-copy/index.mjs`).
 * Reads `assetManifest.assetsSummaryPath` first (preserving localized `可用素材清单.md` / `Usable_Assets.md`),
 * then probes standard localized & legacy filenames inside `planDir`.
 */
export function resolveAssetsSummaryPath(planDir, assetManifest = null) {
  const fromManifest = assetManifest?.assetsSummaryPath ? path.resolve(String(assetManifest.assetsSummaryPath)) : null;
  if (fromManifest && existsSync(fromManifest)) return fromManifest;
  const dir = path.resolve(String(planDir || 'YuanMouPPT'));
  for (const name of ['可用素材清单.md', 'Usable_Assets.md', 'assets_summary.md']) {
    const cand = path.join(dir, name);
    if (existsSync(cand)) return cand;
  }
  return null;
}

export function getBoardLocaleStrings(locale = 'zh') {
  if (locale === 'en') {
    return {
      lang: 'en',
      title: 'Yuanmou Layout Selection Board',
      heading: 'Layout Selection Board (Unchecked by default — pick layouts you like; leave unchecked to re-select)',
      hint: 'Cover / Section / Ending shells are locked in place; click a selected card again to uncheck.',
      noImg: 'No preview available',
      noImgOffline: 'No preview (offline mode)',
      vecBadge: '[Vector · 0 images]',
      picBadge: (n) => `[${n} image slot${n > 1 ? 's' : ''} · placeholder if missing]`,
      trLabel: 'Transferability',
      scoreLabel: 'Score',
      anchorShellBadge: (st) => `[Visual Shell · ★${st}]`,
      anchorDeckBadge: (st) => `[Same Deck · ★${st}]`,
      compBadge: '[Cohesive Partner]',
      escBadge: '[Specialty Diagram]',
      scenBadge: '[Same Scenario]',
      m1Demoted: (st) => `[M1 Ref · Tone/Craft Demoted ★${st}]`,
      m1Badge: (st) => `[M1 Ref Deck · ★${st}]`,
      srcPrefix: 'Source: ',
      lockedPill: 'Shell Locked · No Re-select',
      lockedMeta: ' · Locked in place (no re-selection needed)',
      borrowedLockedPill: 'Locked Mother Layout · Recolor',
      borrowedLockedMeta: ' · Mother layout locked (M3 recolors to chosen VI)',
      pickedPill: 'Selected ✓',
      reselectPill: 'Unchecked (Re-select)',
      copyBtn: 'Copy Selections JSON',
      copiedBtn: 'Copied ✓',
      fallbackBtn: 'Generated (copy JSON below)',
      downloadBtn: 'Download selections.json',
      progHtml: (l, p, s, u) => `Locked Shells <b class="ok">${l}</b> ｜ Selected <b>${p}</b> / ${s} ｜ Re-select <b class="warn">${u}</b>`,
      progJs: `'Locked Shells <b class="ok">'+locked+'</b> ｜ Selected <b>'+picked+'</b> / '+selectable+' ｜ Re-select <b class="warn">'+unsel+'</b>'`,
      toastReselect: `'Copied! '+doneCnt+' locked/selected, '+r.reselect.length+' unchecked ('+r.reselect.join(', ')+') → paste back to auto re-select only those pages'`,
      toastDone: `'Copied all '+doneCnt+' selections! Paste back into chat to start building slides'`,
      toastFallback: `'Selections JSON ready — click "Download selections.json" on the right'`,
      toastDownload: `'Downloaded selections.json ('+(Object.keys(r.lockedShell).length+Object.keys(r.selected).length)+' locked/selected, '+r.reselect.length+' to re-select)'`,
      splitBtn: 'Split individual pages',
      m1RefPrefix: 'M1 Ref: ',
      entPrefix: 'Key facts',
      sharedGroup: 'Shared Layout',
      sharedGroupHeading: 'Shared Layout',
      groupCount: (n) => `${n} slides`,
      poolPrefix: 'Cohesive Visual Pool',
      poolAnchor: 'Anchor Shell',
      poolPartner: 'Cohesive Partner',
      poolEscape: 'Specialty Escape',
    };
  }
  return {
    lang: 'zh-CN',
    title: 'Yuanmou v1.0.0 选版看板',
    heading: '美术指导选版看板（默认不勾选 · 满意点选，留空即要求重选该页）',
    hint: '封面/章节/封底已原位固定无需重选；点击已选卡片可取消勾选',
    noImg: '暂无缩略图',
    noImgOffline: '暂无缩略图（离线模式）',
    vecBadge: '[纯矢量 0 图]',
    picBadge: (n) => `[含 ${n} 个配图槽 · 缺图自动留可替换占位框]`,
    trLabel: '可迁移性',
    scoreLabel: '推荐分',
    anchorShellBadge: (st) => `[主视觉套壳 · 同源 ★${st}]`,
    anchorDeckBadge: (st) => `[同方案 · ★${st}]`,
    compBadge: '[同系搭档]',
    escBadge: '[稀缺图谱]',
    scenBadge: '[同场景]',
    m1Demoted: (st) => `[M1策略原页 · 仅参考 ★${st}]`,
    m1Badge: (st) => `[M1参考原页 · ★${st}]`,
    srcPrefix: '来源：',
    lockedPill: '已锁定主视觉套壳 · 无需重选',
    lockedMeta: ' · 主视觉套壳已原位锁定（无需重选）',
    borrowedLockedPill: '已锁母体原版·换肤',
    borrowedLockedMeta: ' · 沿用母体原版式（M3 自动换套壳 VI 配色与字体）',
    pickedPill: '已挑定 ✓',
    reselectPill: '未勾（将重选）',
    copyBtn: '复制选版结果',
    copiedBtn: '已复制 ✓',
    fallbackBtn: '已生成（请全选下方 JSON）',
    downloadBtn: '下载 selections.json',
    progHtml: (l, p, s, u) => `已锁定套壳 <b class="ok">${l}</b> 页 ｜ 已选正文 <b>${p}</b> / ${s} 页 ｜ 未勾待重选 <b class="warn">${u}</b> 页`,
    progJs: `'已锁定套壳 <b class="ok">'+locked+'</b> 页 ｜ 已选正文 <b>'+picked+'</b> / '+selectable+' 页 ｜ 未勾待重选 <b class="warn">'+unsel+'</b> 页'`,
    toastReselect: `'已复制！已定 '+doneCnt+' 页，另有 '+r.reselect.length+' 页（'+r.reselect.join(', ')+'）未勾选 → 贴回对话将自动只重选这 '+r.reselect.length+' 页'`,
    toastDone: `'已复制全部 '+doneCnt+' 页定版结果！直接粘贴回对话即可进入正式制作'`,
    toastFallback: `'已生成选版 JSON，可点击右侧「下载 selections.json」'`,
    toastDownload: `'已下载 selections.json（已定 '+(Object.keys(r.lockedShell).length+Object.keys(r.selected).length)+' 页，待重选 '+r.reselect.length+' 页）'`,
    splitBtn: '拆开单独选',
    m1RefPrefix: 'M1 参考：',
    entPrefix: '硬实体',
    sharedGroup: '共享版式',
    sharedGroupHeading: '共版选型',
    groupCount: (n) => `共 ${n} 页`,
    poolPrefix: '同系视觉选版池',
    poolAnchor: '主套壳',
    poolPartner: '同系搭档',
    poolEscape: '稀缺图谱',
  };
}

export function writeAssetsSummaryMarkdown(assets, outDir, stats = {}) {
  const assetsSummaryPath = stats.summaryOutPath
    ? path.resolve(String(stats.summaryOutPath))
    : path.join(outDir, 'assets_summary.md');
  mkdirSync(path.dirname(assetsSummaryPath), { recursive: true });
  const rawList = Array.isArray(assets) ? assets : [];
  const usableAssets = rawList.filter((a) => a && a.usable !== false);
  const demoCount = usableAssets.filter((a) => a.assetRole === 'reference_demo').length;
  const screenedOut = rawList.length - usableAssets.length;
  const sampleText = usableAssets.slice(0, 8).map((a) => [a.sceneNote, a.docHeading, a.sourceSlideTitle].filter(Boolean).join(' ')).join(' ');
  const locale = stats.locale || detectDeliverableLocale(assetsSummaryPath, sampleText);
  const isEn = locale === 'en';
  const metaBits = isEn
    ? [
        `Collected: ${rawList.length}`,
        `Usable: ${usableAssets.length}`,
        ...(demoCount > 0 ? [`Ref Demos: ${demoCount}`] : []),
        ...(screenedOut > 0 ? [`Screened out: ${screenedOut}`] : []),
        ...(typeof stats.duplicatesSkipped === 'number' ? [`Deduplicated: ${stats.duplicatesSkipped}`] : []),
        ...(typeof stats.corruptCount === 'number' ? [`Corrupt: ${stats.corruptCount}`] : []),
      ]
    : [
        `总收集：${rawList.length} 张`,
        `可用：${usableAssets.length} 张`,
        ...(demoCount > 0 ? [`参考Demo：${demoCount} 张`] : []),
        ...(screenedOut > 0 ? [`已剔除：${screenedOut} 张`] : []),
        ...(typeof stats.duplicatesSkipped === 'number' ? [`去重：${stats.duplicatesSkipped} 张`] : []),
        ...(typeof stats.corruptCount === 'number' ? [`损坏：${stats.corruptCount} 张`] : []),
      ];
  const mdLines = [
    isEn ? `# Usable Image Assets (${path.basename(assetsSummaryPath)})` : `# 可用图片素材速查表 (${path.basename(assetsSummaryPath)})`,
    '',
    `- ${metaBits.join(' | ')}`,
    '',
    isEn ? '| ID | Orientation / Type | Dimensions | Filename | Visual Note / Source |' : '| ID | 方向/分类 | 尺寸 | 文件名 | 备注 / 来源上下文 |',
    '|---|---|---|---|---|',
    ...usableAssets.map((a) => {
      const slideTag = Array.isArray(a.sourceSlideNumbers) && a.sourceSlideNumbers.length > 0
        ? `P${a.sourceSlideNumbers.map((n) => String(n).padStart(2, '0')).join('/P')}`
        : (Number.isFinite(Number(a.sourceSlideIndex)) ? `P${String(a.sourceSlideIndex).padStart(2, '0')}` : null);
      const originLabel = a.sourceOrigin ? path.basename(String(a.sourceOrigin)) : null;
      const sourceCtx = originLabel
        ? (slideTag ? `${originLabel} · ${slideTag}` : originLabel)
        : slideTag;
      const note = [
        a.assetRole === 'reference_demo' ? (isEn ? '[Ref Demo · demo slots only]' : '[参考Demo·仅限示意槽]') : null,
        a.assetRole === 'page_backdrop' ? (isEn ? '[Repeating Page Backdrop · hero/bg only]' : '[重复页底纹·仅限背景]') : null,
        a.sceneCategory,
        a.sceneNote,
        a.sourceSlideTitle,
        a.docHeading,
        a.contextCaption,
        a.white_bg_product ? (isEn ? 'white-bg product' : '白底产品图') : null,
        a.low_res_warn ? (isEn ? 'low-res warning' : '低清预警') : null,
        sourceCtx,
      ].filter(Boolean).join(' · ').replace(/\|/g, '/');
      return `| ${a.id} | ${a.category || a.orientation || '-'} | ${a.width ?? '?'}×${a.height ?? '?'} | ${String(a.filename || '').replace(/\|/g, '/')} | ${note || '-'} |`;
    }),
  ];
  writeFileSync(assetsSummaryPath, `${mdLines.join('\n')}\n`, 'utf8');
  return assetsSummaryPath;
}
