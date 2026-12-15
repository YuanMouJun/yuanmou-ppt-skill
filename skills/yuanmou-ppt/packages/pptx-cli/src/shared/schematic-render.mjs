/**
 * AST-Based Schematic PNG Rasterizer & Single-Slide Micro-PPTX Renderer (v1.0.0).
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import {
  linkCapsulesToPptx,
  linkCapsulesWithMasterTemplate,
  renderSlideToSvg,
  parseXml,
  serializeXml,
  el,
  findAll,
  getTextContent,
  sha256Hex,
} from '../../../pptx-core/index.mjs';
import { checkEnvironment, renderPptxToPngsTier1 } from '../render/pipeline.mjs';
import { encodePng } from '../vision/compare.mjs';

const EMU_PER_PX = 9525;

const DEFAULT_SCHEME_PALETTE = {
  dk1: '111827',
  tx1: '111827',
  lt1: 'FFFFFF',
  bg1: 'FFFFFF',
  dk2: '1E293B',
  tx2: '1E293B',
  lt2: 'F8FAFC',
  bg2: 'F8FAFC',
  accent1: '2563EB',
  accent2: '0EA5E9',
  accent3: '10B981',
  accent4: 'F59E0B',
  accent5: 'EF4444',
  accent6: '8B5CF6',
  hlink: '2563EB',
  folHlink: '7C3AED',
};

function parseHexRgb(hex6, fallback = [255, 255, 255]) {
  const s = String(hex6 || '').replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return fallback;
  return [
    Number.parseInt(s.slice(0, 2), 16),
    Number.parseInt(s.slice(2, 4), 16),
    Number.parseInt(s.slice(4, 6), 16),
  ];
}

function resolveAstColorRgb(node, schemeMap = {}, fallback = null) {
  if (!node) return fallback;
  const srgb = findAll(node, 'a:srgbClr')[0];
  if (srgb?.attrs?.val) return parseHexRgb(srgb.attrs.val, fallback || [255, 255, 255]);
  const scheme = findAll(node, 'a:schemeClr')[0];
  if (scheme?.attrs?.val) {
    const key = String(scheme.attrs.val);
    const hex = schemeMap[key] || DEFAULT_SCHEME_PALETTE[key];
    if (hex) return parseHexRgb(hex, fallback || [255, 255, 255]);
  }
  return fallback;
}

function drawFilledRect(rgba, imgW, imgH, x0, y0, w, h, r, g, b, borderRgb = null) {
  const xStart = Math.max(0, Math.floor(x0));
  const yStart = Math.max(0, Math.floor(y0));
  const xEnd = Math.min(imgW, Math.ceil(x0 + w));
  const yEnd = Math.min(imgH, Math.ceil(y0 + h));
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      const idx = (y * imgW + x) * 4;
      const isBorder = borderRgb && (x === xStart || x === xEnd - 1 || y === yStart || y === yEnd - 1);
      rgba[idx] = isBorder ? borderRgb[0] : r;
      rgba[idx + 1] = isBorder ? borderRgb[1] : g;
      rgba[idx + 2] = isBorder ? borderRgb[2] : b;
      rgba[idx + 3] = 255;
    }
  }
}

function buildSchemeMap(themePalette = {}) {
  const map = { ...DEFAULT_SCHEME_PALETTE };
  const aliases = {
    bg: ['lt1', 'bg1'],
    surface: ['lt2', 'bg2'],
    textPrimary: ['dk1', 'tx1'],
    textMuted: ['dk2', 'tx2'],
  };
  for (const [k, v] of Object.entries(themePalette || {})) {
    const hex = typeof v === 'string' ? v.replace(/^#/, '') : (typeof v?.hex6 === 'string' ? v.hex6.replace(/^#/, '') : null);
    if (!hex || !/^[0-9a-fA-F]{6}$/.test(hex)) continue;
    map[k] = hex.toUpperCase();
    if (aliases[k]) {
      for (const a of aliases[k]) map[a] = hex.toUpperCase();
    }
  }
  return map;
}

/**
 * Pure-Node AST-based real schematic rasterizer for OOXML `slideXml` -> 640x360 PNG.
 */
export function renderSlideXmlToSchematicPng(slideXml, widthPx = 1280, heightPx = 720, themePalette = {}) {
  const outW = 640;
  const outH = Math.max(240, Math.round((heightPx / Math.max(1, widthPx)) * outW));
  const sx = outW / Math.max(1, widthPx);
  const sy = outH / Math.max(1, heightPx);
  const rgba = new Uint8Array(outW * outH * 4);
  const schemeMap = buildSchemeMap(themePalette);

  let doc = null;
  try {
    doc = parseXml(String(slideXml || ''));
  } catch {
    doc = null;
  }

  const bgNode = doc ? findAll(doc, 'p:bg')[0] : null;
  const bgRgb = resolveAstColorRgb(bgNode, schemeMap, [248, 250, 252]);
  drawFilledRect(rgba, outW, outH, 0, 0, outW, outH, bgRgb[0], bgRgb[1], bgRgb[2]);

  if (!doc) return encodePng(outW, outH, rgba);

  const spTree = findAll(doc, 'p:spTree')[0];
  if (!spTree) return encodePng(outW, outH, rgba);

  const mapBox = (xfrmEl, parentTf) => {
    if (!xfrmEl) return null;
    const off = (xfrmEl.children || []).find((c) => c?.name === 'a:off');
    const ext = (xfrmEl.children || []).find((c) => c?.name === 'a:ext');
    if (!off || !ext) return null;
    const xEmu = Number(off.attrs?.x ?? 0);
    const yEmu = Number(off.attrs?.y ?? 0);
    const cxEmu = Number(ext.attrs?.cx ?? 0);
    const cyEmu = Number(ext.attrs?.cy ?? 0);
    if (cxEmu <= 0 || cyEmu <= 0) return null;
    const gx = parentTf.offX + (xEmu - parentTf.chOffX) * parentTf.scaleX;
    const gy = parentTf.offY + (yEmu - parentTf.chOffY) * parentTf.scaleY;
    const gw = cxEmu * parentTf.scaleX;
    const gh = cyEmu * parentTf.scaleY;
    return {
      xPx: gx / EMU_PER_PX,
      yPx: gy / EMU_PER_PX,
      wPx: gw / EMU_PER_PX,
      hPx: gh / EMU_PER_PX,
    };
  };

  const walkContainer = (container, parentTf) => {
    for (const child of container.children || []) {
      if (!child || typeof child !== 'object') continue;
      if (child.name === 'p:grpSp') {
        const grpSpPr = (child.children || []).find((c) => c?.name === 'p:grpSpPr');
        const xfrm = grpSpPr ? (grpSpPr.children || []).find((c) => c?.name === 'a:xfrm') : null;
        let nextTf = parentTf;
        if (xfrm) {
          const off = (xfrm.children || []).find((c) => c?.name === 'a:off');
          const ext = (xfrm.children || []).find((c) => c?.name === 'a:ext');
          const chOff = (xfrm.children || []).find((c) => c?.name === 'a:chOff');
          const chExt = (xfrm.children || []).find((c) => c?.name === 'a:chExt');
          const gOffX = Number(off?.attrs?.x ?? 0);
          const gOffY = Number(off?.attrs?.y ?? 0);
          const gExtX = Number(ext?.attrs?.cx ?? 0);
          const gExtY = Number(ext?.attrs?.cy ?? 0);
          const gChOffX = Number(chOff?.attrs?.x ?? gOffX);
          const gChOffY = Number(chOff?.attrs?.y ?? gOffY);
          const gChExtX = Number(chExt?.attrs?.cx ?? gExtX);
          const gChExtY = Number(chExt?.attrs?.cy ?? gExtY);
          const localScaleX = gChExtX > 0 && gExtX > 0 ? gExtX / gChExtX : 1;
          const localScaleY = gChExtY > 0 && gExtY > 0 ? gExtY / gChExtY : 1;
          nextTf = {
            offX: parentTf.offX + (gOffX - parentTf.chOffX) * parentTf.scaleX,
            offY: parentTf.offY + (gOffY - parentTf.chOffY) * parentTf.scaleY,
            chOffX: gChOffX,
            chOffY: gChOffY,
            scaleX: parentTf.scaleX * localScaleX,
            scaleY: parentTf.scaleY * localScaleY,
          };
        }
        walkContainer(child, nextTf);
        continue;
      }

      if (child.name !== 'p:sp' && child.name !== 'p:pic' && child.name !== 'p:graphicFrame') continue;
      const spPr = (child.children || []).find((c) => c?.name === 'p:spPr');
      const xfrm = child.name === 'p:graphicFrame'
        ? (child.children || []).find((c) => c?.name === 'p:xfrm')
        : (spPr ? (spPr.children || []).find((c) => c?.name === 'a:xfrm') : null);
      const box = mapBox(xfrm, parentTf);
      if (!box || box.wPx <= 1 || box.hPx <= 1) continue;

      const solidFill = spPr ? (spPr.children || []).find((c) => c?.name === 'a:solidFill') : null;
      const gradFill = spPr ? (spPr.children || []).find((c) => c?.name === 'a:gradFill') : null;
      const tNodes = findAll(child, 'a:t');
      const hasText = tNodes.some((tn) => getTextContent(tn).trim().length > 0);

      let rgb = resolveAstColorRgb(solidFill || gradFill, schemeMap, null);
      let borderRgb = [148, 163, 184];

      if (!rgb) {
        if (child.name === 'p:pic') {
          rgb = [203, 213, 225];
          borderRgb = [100, 116, 139];
        } else if (child.name === 'p:graphicFrame') {
          rgb = [219, 234, 254];
          borderRgb = [59, 130, 246];
        } else if (hasText) {
          rgb = [Math.max(0, bgRgb[0] - 12), Math.max(0, bgRgb[1] - 12), Math.max(0, bgRgb[2] - 10)];
          borderRgb = [180, 190, 205];
        } else {
          continue;
        }
      }

      drawFilledRect(
        rgba,
        outW,
        outH,
        box.xPx * sx,
        box.yPx * sy,
        Math.max(2, box.wPx * sx),
        Math.max(2, box.hPx * sy),
        rgb[0],
        rgb[1],
        rgb[2],
        borderRgb,
      );

      if (hasText) {
        const txBody = (child.children || []).find((c) => c?.name === 'p:txBody');
        const tRgb = resolveAstColorRgb(txBody, schemeMap, [15, 23, 42]);
        const barW = Math.max(8, Math.min(box.wPx * sx * 0.65, box.wPx * sx - 8));
        const barH = Math.max(2, Math.min(6, box.hPx * sy * 0.25));
        drawFilledRect(
          rgba,
          outW,
          outH,
          box.xPx * sx + 4,
          box.yPx * sy + Math.max(2, (box.hPx * sy - barH) / 2),
          barW,
          barH,
          tRgb[0],
          tRgb[1],
          tRgb[2],
        );
      }
    }
  };

  walkContainer(spTree, { offX: 0, offY: 0, chOffX: 0, chOffY: 0, scaleX: 1, scaleY: 1 });
  return encodePng(outW, outH, rgba);
}

function detectHeadlessBrowserBinary() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function tryRasterizeSvgWithHeadlessChrome(svgPath, outPngPath, widthPx = 1280, heightPx = 720) {
  const browser = detectHeadlessBrowserBinary();
  if (!browser) return false;
  try {
    execFileSync(
      browser,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        `--window-size=${Math.round(widthPx)},${Math.round(heightPx)}`,
        `--screenshot=${path.resolve(outPngPath)}`,
        `file://${path.resolve(svgPath)}`,
      ],
      { stdio: 'ignore', timeout: 8000 },
    );
    return existsSync(outPngPath) && statSync(outPngPath).size > 200;
  } catch {
    return false;
  }
}

/**
 * Materialize dynamic `<a:fld type="slidenum">` fields into static `<a:r>` runs using pure XML AST
 * ONLY inside ephemeral single-slide micro-PPTX previews (ADR-053).
 * LibreOffice headless ignores `<p:presentation firstSlideNum="N">` and evaluates `<a:fld type="slidenum">`
 * as `"1"` on 1-slide decks; the persisted `capsule.slideXml` and final packed `.pptx` stay untouched.
 */
export function materializeSlidenumForSinglePreview(slideXml, slideNum) {
  if (!slideXml || typeof slideXml !== 'string' || !slideXml.includes('slidenum')) return slideXml;
  const num = Number(slideNum) > 0 ? Math.trunc(Number(slideNum)) : 1;
  let doc;
  try {
    doc = parseXml(slideXml);
  } catch {
    return slideXml;
  }
  if (!doc?.root) return slideXml;
  let changed = false;
  const visit = (node) => {
    if (!node || !Array.isArray(node.children)) return;
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i];
      if (child?.type !== 'element') continue;
      if (child.name === 'a:fld' && String(child.attrs?.type || '').toLowerCase() === 'slidenum') {
        const origText = getTextContent(child).trim();
        const label = (/^0\d+$/.test(origText) && num < 10 ** (origText.length - 1))
          ? String(num).padStart(origText.length, '0')
          : String(num);
        const rPr = child.children.find((c) => c?.type === 'element' && c.name === 'a:rPr') || null;
        node.children[i] = el('a:r', {}, [...(rPr ? [rPr] : []), el('a:t', {}, [label])]);
        changed = true;
      } else {
        visit(child);
      }
    }
  };
  visit(doc.root);
  return changed ? serializeXml(doc) : slideXml;
}

export async function renderSingleCapsuleMicroPptx(capsule, {
  slideWorkDir,
  slideIndex = null,
  palette = {},
  theme = {},
  fonts = null,
  brandLabel = '',
  widthPx = 1280,
  heightPx = 720,
  widthEmu = 12192000,
  heightEmu = 6858000,
  masterPptxBytes = null,
  masterTemplate = null,
  resolvedSlide = null,
  mediaAssets = null,
  force = false,
} = {}) {
  const absDir = path.resolve(slideWorkDir);
  mkdirSync(absDir, { recursive: true });
  const renderedPngPath = path.join(absDir, 'rendered.png');
  const hashPath = path.join(absDir, 'rendered.sha256');
  const svgPath = path.join(absDir, 'slide.svg');

  const effectiveSlideNum = Number(slideIndex) > 0
    ? Math.trunc(Number(slideIndex))
    : (Number(capsule?.resolvedSlideMeta?.slideIndex) > 0 ? Math.trunc(Number(capsule.resolvedSlideMeta.slideIndex)) : 1);
  const mediaSig = (capsule.media || []).map((m) => m.hash || '').join(',');
  const chartsSig = (capsule.charts || []).map((c) => sha256Hex(c.chartXml || '')).join(',');
  const masterSig = masterPptxBytes ? sha256Hex(masterPptxBytes).slice(0, 12) : '';
  const capsuleHash = sha256Hex(
    `${capsule.slideXml || ''}|${capsule.relsXml || ''}|${mediaSig}|${chartsSig}|${brandLabel || ''}|${masterSig}|${effectiveSlideNum}|${JSON.stringify(palette || {})}|${JSON.stringify(theme || {})}|${JSON.stringify(fonts || {})}`,
  );

  if (!force && existsSync(renderedPngPath) && existsSync(hashPath)) {
    const prevHash = readFileSync(hashPath, 'utf8').trim();
    if (prevHash === capsuleHash) {
      return {
        pngPath: renderedPngPath,
        svgPath: existsSync(svgPath) ? svgPath : null,
        sha256: capsuleHash,
        cached: true,
        tier: 'cached',
      };
    }
  }

  const previewSlideXml = materializeSlidenumForSinglePreview(capsule.slideXml, effectiveSlideNum);
  const previewCapsule = previewSlideXml === capsule.slideXml ? capsule : { ...capsule, slideXml: previewSlideXml };

  let microPptxBytes;
  if (masterPptxBytes) {
    const linked = await linkCapsulesWithMasterTemplate([previewCapsule], masterPptxBytes, {
      masterTemplate: masterTemplate || {},
      brandLabel,
      appendixNumbering: false,
    });
    microPptxBytes = linked.pptxBytes;
  } else {
    microPptxBytes = await linkCapsulesToPptx([previewCapsule], {
      palette,
      theme,
      fonts,
      brandLabel,
      widthPx,
      heightPx,
      widthEmu,
      heightEmu,
      firstSlideNum: effectiveSlideNum,
      previewStaticSlideNum: effectiveSlideNum,
    });
  }

  const microPptxPath = path.join(absDir, '.micro.pptx');
  const tmpRenderDir = path.join(absDir, '.micro-render');
  writeFileSync(microPptxPath, microPptxBytes);

  let tier = 'tier2-schematic-png';
  let tier1Error = null;

  try {
    const env = checkEnvironment();
    if (env.renderTier === 'tier1-libreoffice') {
      const res = renderPptxToPngsTier1(microPptxPath, tmpRenderDir, { expectedSlideCount: 1 });
      if (res.pngPaths?.[0] && existsSync(res.pngPaths[0])) {
        copyFileSync(res.pngPaths[0], renderedPngPath);
        tier = 'tier1-libreoffice';
      }
    }
  } catch (err) {
    tier1Error = err.message;
  } finally {
    try { rmSync(microPptxPath, { force: true }); } catch { /* ignore */ }
    try { rmSync(tmpRenderDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  let writtenSvgPath = null;
  if (tier !== 'tier1-libreoffice') {
    if (resolvedSlide) {
      try {
        const svgStr = renderSlideToSvg(resolvedSlide, { mediaAssets, widthPx, heightPx });
        writeFileSync(svgPath, svgStr, 'utf8');
        writtenSvgPath = svgPath;
        if (tryRasterizeSvgWithHeadlessChrome(svgPath, renderedPngPath, widthPx, heightPx)) {
          tier = 'tier2-svg-chrome';
        }
      } catch {
        // fall through to AST schematic PNG
      }
    }
    if (tier !== 'tier2-svg-chrome') {
      const pngBytes = renderSlideXmlToSchematicPng(capsule.slideXml, widthPx, heightPx, { ...palette, ...theme });
      writeFileSync(renderedPngPath, pngBytes);
      tier = writtenSvgPath ? 'tier2-svg-schematic' : 'tier2-schematic-png';
    }
  }

  writeFileSync(hashPath, capsuleHash, 'utf8');
  return {
    pngPath: renderedPngPath,
    svgPath: writtenSvgPath,
    sha256: capsuleHash,
    cached: false,
    tier,
    ...(tier1Error ? { tier1FallbackReason: tier1Error } : {}),
  };
}
