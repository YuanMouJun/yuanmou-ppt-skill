/**
 * Host System Font Auto-Loader for `@yuanmou/pptx-cli` (v2.0.0-rc.1).
 *
 * Probes and registers real `.ttf` / `.otf` / `.ttc` system fonts into `FontRegistry`
 * once per process (cached), enabling `'ttf-exact'` glyph-width layout on macOS,
 * Windows, and Linux without bundling copyrighted font files.
 */

import { existsSync, readFileSync } from 'node:fs';
import { FontRegistry } from '../../../pptx-core/index.mjs';

/** @type {Array<{ paths: string[], aliases: string[] }>} */
const SYSTEM_FONT_CANDIDATES = [
  // macOS CJK & Latin
  {
    paths: [
      '/System/Library/Fonts/PingFang.ttc',
      '/System/Library/Fonts/STHeiti Medium.ttc',
      '/System/Library/Fonts/Hiragino Sans GB.ttc',
    ],
    aliases: ['PingFang SC', 'PingFang TC', 'Hiragino Sans GB', 'Microsoft YaHei', 'SimHei', 'Noto Sans CJK SC'],
  },
  {
    paths: [
      '/System/Library/Fonts/Helvetica.ttc',
      '/System/Library/Fonts/Supplemental/Arial.ttf',
      '/Library/Fonts/Arial.ttf',
    ],
    aliases: ['Helvetica', 'Helvetica Neue', 'Arial', 'Inter', 'Calibri'],
  },
  // Windows CJK & Latin
  {
    paths: [
      'C:\\Windows\\Fonts\\msyh.ttc',
      'C:\\Windows\\Fonts\\msyh.ttf',
      'C:\\Windows\\Fonts\\simhei.ttf',
    ],
    aliases: ['Microsoft YaHei', 'PingFang SC', 'SimHei', 'Noto Sans CJK SC'],
  },
  {
    paths: [
      'C:\\Windows\\Fonts\\arial.ttf',
      'C:\\Windows\\Fonts\\calibri.ttf',
      'C:\\Windows\\Fonts\\segoeui.ttf',
    ],
    aliases: ['Arial', 'Inter', 'Helvetica', 'Calibri'],
  },
  // Linux CJK & Latin
  {
    paths: [
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
      '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
      '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
    ],
    aliases: ['Noto Sans CJK SC', 'PingFang SC', 'Microsoft YaHei'],
  },
  {
    paths: [
      '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    ],
    aliases: ['Inter', 'Arial', 'Helvetica', 'DejaVu Sans'],
  },
];

let cachedRegistry = null;
let cachedLoadedPaths = [];

/**
 * Return a process-cached `FontRegistry` preloaded with available system `.ttf`/`.ttc` fonts.
 * @param {any} [contract] Optional deck contract (to alias requested font families onto loaded faces)
 * @returns {FontRegistry}
 */
export function loadSystemFontRegistry(contract) {
  if (!cachedRegistry) {
    const reg = new FontRegistry();
    const loaded = [];
    for (const group of SYSTEM_FONT_CANDIDATES) {
      for (const fontPath of group.paths) {
        if (!existsSync(fontPath)) continue;
        try {
          const buf = readFileSync(fontPath);
          const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
          reg.registerFontBytes(bytes, group.aliases);
          loaded.push(fontPath);
          break; // one face collection per group is enough
        } catch {
          // skip unreadable or unsupported font file
        }
      }
    }
    cachedRegistry = reg;
    cachedLoadedPaths = loaded;
  }

  // Also ensure any custom family names declared in `contract.fonts` resolve cleanly if not already mapped
  if (contract?.fonts) {
    const extraLatin = Array.isArray(contract.fonts.latin) ? contract.fonts.latin : [];
    const extraEA = Array.isArray(contract.fonts.ea) ? contract.fonts.ea : [];
    const fallbackLatin = cachedRegistry.resolveFace('Inter') || cachedRegistry.resolveFace('Arial') || cachedRegistry.resolveFace('Helvetica');
    const fallbackEA = cachedRegistry.resolveFace('PingFang SC') || cachedRegistry.resolveFace('Microsoft YaHei');
    for (const fam of extraLatin) {
      const key = String(fam || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (key && !cachedRegistry._byFamily.has(key) && fallbackLatin) {
        cachedRegistry._byFamily.set(key, [fallbackLatin]);
      }
    }
    for (const fam of extraEA) {
      const key = String(fam || '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (key && !cachedRegistry._byFamily.has(key) && fallbackEA) {
        cachedRegistry._byFamily.set(key, [fallbackEA]);
      }
    }
  }

  return cachedRegistry;
}

export function getLoadedSystemFontPaths() {
  return [...cachedLoadedPaths];
}
