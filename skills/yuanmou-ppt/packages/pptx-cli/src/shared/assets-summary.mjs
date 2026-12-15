// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * Single-source `assets_summary.md` writer shared by M0 (`m0-intake`) and M1 (`m1-strategy`) (ADR-042).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function writeAssetsSummaryMarkdown(assets, outDir, stats = {}) {
  const assetsSummaryPath = stats.summaryOutPath
    ? path.resolve(String(stats.summaryOutPath))
    : path.join(outDir, 'assets_summary.md');
  mkdirSync(path.dirname(assetsSummaryPath), { recursive: true });
  const rawList = Array.isArray(assets) ? assets : [];
  const usableAssets = rawList.filter((a) => a && a.usable !== false);
  const screenedOut = rawList.length - usableAssets.length;
  const metaBits = [
    `总收集：${rawList.length} 张`,
    `可用：${usableAssets.length} 张`,
    ...(screenedOut > 0 ? [`已剔除脏图：${screenedOut} 张`] : []),
    ...(typeof stats.duplicatesSkipped === 'number' ? [`去重：${stats.duplicatesSkipped} 张`] : []),
    ...(typeof stats.corruptCount === 'number' ? [`损坏：${stats.corruptCount} 张`] : []),
  ];
  const mdLines = [
    `# 可用图片素材速查表 (${path.basename(assetsSummaryPath)})`,
    '',
    `- ${metaBits.join('｜')}`,
    '',
    '| ID | 方向/分类 | 尺寸 | 文件名 | 备注 / 来源上下文 |',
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
        a.sceneCategory,
        a.sceneNote,
        a.sourceSlideTitle,
        a.docHeading,
        a.contextCaption,
        a.white_bg_product ? '白底产品图' : null,
        a.low_res_warn ? '低清预警' : null,
        sourceCtx,
      ].filter(Boolean).join(' · ').replace(/\|/g, '/');
      return `| ${a.id} | ${a.category || a.orientation || '-'} | ${a.width ?? '?'}×${a.height ?? '?'} | ${String(a.filename || '').replace(/\|/g, '/')} | ${note || '-'} |`;
    }),
  ];
  writeFileSync(assetsSummaryPath, `${mdLines.join('\n')}\n`, 'utf8');
  return assetsSummaryPath;
}
