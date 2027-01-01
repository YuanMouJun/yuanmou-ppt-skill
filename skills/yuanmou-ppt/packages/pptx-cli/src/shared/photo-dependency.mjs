// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * ADR-080: Strictly M2/3A-scoped slide photo dependency classifier.
 * NEVER imported or exposed in M1 Strategy Director (`m1-strategy`), keeping M1 100% free of visual noise.
 * Zero `node:sqlite`, zero cross-role imports (G03 / G07 compliant).
 *
 * Categories:
 *   - `zero_photo`: Pure vector shapes, gradient spheres/circles ("3灰蓝大圆"), solid/gradient cards, pure typography/Slogan slides.
 *                   Stage 3A MUST NEVER dig dashed image placeholder boxes on `zero_photo` slides.
 *   - `baked_diagram_or_table`: Flattened/rasterized flowchart, dual-circle loop, architecture chart, or table screenshot inside PDF.
 *                               Stage 3A MUST reconstruct with native editable shapes/connectors or native `table` against `CP_*.png`.
 *   - `demo_or_icon`: Generic platform UI icons, phone mockup frames, small badges/avatars/QR/logos without brand product photography.
 *                     Preserve clean generic icons/frames while stripping 4-corner donor/agency logos.
 *   - `brand_product_photo`: Former-brand physical product shots, bottle/car/device cutouts, human models, KOL portraits, or brand case photos.
 *                            NEVER keep former-brand product/model photos — fill matching client assets or render a VI Image Guidance Card.
 */

const VALID_PHOTO_DEPS = new Set([
  'zero_photo',
  'demo_or_icon',
  'brand_product_photo',
  'baked_diagram_or_table',
]);

const BAKED_DIAGRAM_OR_TABLE_RE = /(?:整页位图|整张位图|整页截图|扫描版|扫描页|流程图截图|表格截图|图表截图|双圆闭环|营销前后链|焊死文字)/i;
const BRAND_PRODUCT_PHOTO_RE = /(?:产品图|产品实拍|产品特写|瓶身|包装图|实物图|实拍图|模特|人物写真|人物实拍|手部|达人照片|达人实拍|车主|车型实拍|笔记截图|小红书截图|种草截图|案例截图|门店实拍|现场照片|场景实拍|海报拼贴|多图拼贴)/i;
const GENERIC_ICON_OR_UI_RE = /(?:小图标|线性图标|矢量图标|平台图标|UI示意|手机样机|手机外框|二维码|徽标|角标|头像示意|装饰圆|灰蓝大圆|渐变圆|几何色块)/i;
const STRUCTURAL_DIAGRAM_ARCHS = new Set([
  'comparison_table',
  'funnel_flow',
  'ecosystem_flow',
  'process_pipeline',
  'layered_architecture',
  'event_rundown',
]);

/**
 * Deterministically classify a slide row's photo dependency for M2 / Stage 3A.
 * Respects precomputed `photo_dependency` / `photoDependency` column when valid,
 * and computes identically on the fly for legacy / public-trial / unit-test databases.
 */
export function classifySlidePhotoDependency(row = {}) {
  if (!row || typeof row !== 'object') return 'zero_photo';
  const existing = String(row.photo_dependency ?? row.photoDependency ?? '').trim();
  if (VALID_PHOTO_DEPS.has(existing)) return existing;

  const imgSlots = Number(row.image_slots ?? row.imageSlots ?? 0) || 0;
  const fullShots = Number(row.full_screenshot_count ?? row.fullScreenshotCount ?? 0) || 0;
  const compShots = Number(row.composite_screenshot_count ?? row.compositeScreenshotCount ?? 0) || 0;
  const rawLayout = String(row.raw_layout ?? row.rawLayout ?? '');
  const rawVisual = String(row.raw_visual ?? row.rawVisual ?? '');
  const localGraphics = String(row.local_graphics ?? row.localGraphics ?? '');
  const restoreNote = String(row.restore_note ?? row.restoreNote ?? '');
  const diagramLabels = String(row.diagram_labels ?? row.diagramLabels ?? '');
  const arch = String(row.archetype ?? '').trim().toLowerCase();
  const fileName = String(row.file_name ?? row.fileName ?? '');
  const visualBlob = `${rawLayout} ${rawVisual} ${localGraphics} ${restoreNote}`;

  if (BAKED_DIAGRAM_OR_TABLE_RE.test(visualBlob)) {
    return 'baked_diagram_or_table';
  }

  if (imgSlots <= 0) {
    if (
      /\.pdf$/i.test(fileName)
      && STRUCTURAL_DIAGRAM_ARCHS.has(arch)
      && (diagramLabels.length >= 6 || /流程图|双圆|闭环图|预算表|排期表|对比表/.test(visualBlob))
      && (fullShots >= 1 || /位图|截图|栅格/.test(visualBlob))
    ) {
      return 'baked_diagram_or_table';
    }
    return 'zero_photo';
  }

  // imgSlots >= 1
  if (
    STRUCTURAL_DIAGRAM_ARCHS.has(arch)
    && imgSlots === 1
    && fullShots >= 1
    && !BRAND_PRODUCT_PHOTO_RE.test(visualBlob)
    && (diagramLabels.length >= 4 || /流程图|架构图|链路图|表格/.test(visualBlob))
  ) {
    return 'baked_diagram_or_table';
  }

  if (BRAND_PRODUCT_PHOTO_RE.test(visualBlob) || compShots >= 1 || imgSlots >= 3 || arch === 'evidence_showcase') {
    return 'brand_product_photo';
  }

  if (imgSlots <= 2 && GENERIC_ICON_OR_UI_RE.test(visualBlob)) {
    return 'demo_or_icon';
  }

  return imgSlots === 1 ? 'demo_or_icon' : 'brand_product_photo';
}
