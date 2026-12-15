/**
 * Host System Font Auto-Loader for `@yuanmou/pptx-cli` (v2.0.0-rc.1).
 *
 * Probes and registers real `.ttf` / `.otf` / `.ttc` system fonts into `FontRegistry`
 * once per process (cached), enabling `'ttf-exact'` glyph-width layout on macOS,
 * Windows, and Linux without bundling copyrighted font files.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FontRegistry } from '../../../pptx-core/index.mjs';
import { resolveLibreOfficeEnv } from '../render/pipeline.mjs';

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

const MOBILE_ASSET_TTC_RE = /\/AssetsV2\/com_apple_MobileAsset_Font[^/]*\/.*\.ttc$/i;
const SAFE_CJK_CANDIDATES = ['PingFang SC', 'Hiragino Sans GB', 'Heiti SC', 'Songti SC', 'Yuppy SC', 'Wawati SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Source Han Sans SC'];

function queryFcListByFamily(familyName, env) {
  try {
    const escaped = String(familyName).replace(/([:\\-])/g, '\\$1');
    const out = execFileSync('fc-list', [`:family=${escaped}`, 'file', 'fontformat'], {
      env,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const hits = [];
    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const sep = line.indexOf(':');
      const file = (sep >= 0 ? line.slice(0, sep) : line).trim();
      const format = sep >= 0 ? line.slice(sep + 1).trim() : '';
      if (!file || !existsSync(file)) continue;
      try {
        if (statSync(file).size > 4096) hits.push({ file, format });
      } catch { /* ignore unreadable */ }
    }
    return { available: true, hits };
  } catch {
    return { available: false, hits: [] };
  }
}

function scanPlatformFontDirsForFamily(familyName) {
  const norm = String(familyName || '').toLowerCase().replace(/[\s_-]+/g, '');
  if (!norm) return [];
  const dirs = process.platform === 'win32'
    ? ['C:\\Windows\\Fonts', path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Windows', 'Fonts')]
    : [
        '/System/Library/Fonts',
        '/System/Library/Fonts/Supplemental',
        '/Library/Fonts',
        path.join(os.homedir(), 'Library', 'Fonts'),
        '/usr/share/fonts',
        '/usr/local/share/fonts',
      ];
  const hits = [];
  for (const dir of dirs) {
    if (!dir || !existsSync(dir)) continue;
    try {
      for (const name of readdirSync(dir)) {
        if (!/\.(?:ttf|otf|ttc)$/i.test(name)) continue;
        const baseNorm = name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[\s_-]+/g, '');
        if (baseNorm.includes(norm) || norm.includes(baseNorm)) {
          const full = path.join(dir, name);
          if (statSync(full).size > 4096) hits.push({ file: full, format: path.extname(name).slice(1) });
        }
      }
    } catch { /* ignore */ }
  }
  return hits;
}

export function listSafeHostCjkFonts(env = resolveLibreOfficeEnv()) {
  const safe = [];
  for (const cand of SAFE_CJK_CANDIDATES) {
    const res = queryFcListByFamily(cand, env);
    const hits = res.available ? res.hits : scanPlatformFontDirsForFamily(cand);
    if (hits.length === 0) continue;
    const allMobileTtc = hits.every((h) => MOBILE_ASSET_TTC_RE.test(h.file) && !/pingfang/i.test(path.basename(h.file)));
    if (!allMobileTtc) safe.push(cand);
  }
  return safe;
}

/**
 * ADR-055: Real cross-platform font renderability check for LibreOffice & PowerPoint.
 * Uses `fc-list ":family=<name>"` under `resolveLibreOfficeEnv()` (never bare `fc-match`,
 * which silently falls back to Verdana.ttf with exit 0), and blocks macOS `MobileAsset .ttc`
 * AAT fonts (e.g. `Yuanti SC`, `Kaiti SC`, `Baoli SC`) that render blank glyphs in LO PDF export.
 */
export function verifyHostFontRenderability(fontFamily, { allowRiskyFont = false, env = resolveLibreOfficeEnv(), _probeFn = null } = {}) {
  const fam = String(fontFamily || '').trim();
  if (!fam) {
    return { ok: false, code: 'FONT_EMPTY', fontFamily: fam, error: 'Font family name cannot be empty.' };
  }
  const probed = typeof _probeFn === 'function' ? _probeFn(fam, env) : queryFcListByFamily(fam, env);
  const hits = probed.available ? probed.hits : scanPlatformFontDirsForFamily(fam);
  if (!hits || hits.length === 0) {
    const recommendedSafeFonts = typeof _probeFn === 'function' ? SAFE_CJK_CANDIDATES.slice(0, 5) : listSafeHostCjkFonts(env);
    return {
      ok: false,
      code: 'FONT_NOT_INSTALLED',
      fontFamily: fam,
      resolvedFiles: [],
      recommendedSafeFonts,
      error: `Font "${fam}" is not installed on this host (verified via exact family lookup). Use an installed font such as: ${recommendedSafeFonts.join(', ') || 'PingFang SC, Microsoft YaHei'}.`,
    };
  }
  const resolvedFiles = hits.map((h) => h.file);
  const isNonPingFangMobileTtc = hits.every(
    (h) => MOBILE_ASSET_TTC_RE.test(h.file) && !/pingfang/i.test(path.basename(h.file)),
  );
  if (isNonPingFangMobileTtc) {
    const recommendedSafeFonts = typeof _probeFn === 'function' ? SAFE_CJK_CANDIDATES.slice(0, 5) : listSafeHostCjkFonts(env);
    if (!allowRiskyFont) {
      return {
        ok: false,
        code: 'MOBILE_ASSET_TTC_HAZARD',
        fontFamily: fam,
        resolvedFiles,
        recommendedSafeFonts,
        error: `Font "${fam}" resolves only to macOS MobileAsset .ttc (${resolvedFiles[0]}), which causes blank glyphs in LibreOffice PDF subsetting and is absent on Windows. Choose a verified safe font (${recommendedSafeFonts.join(', ')}) or pass --allow-risky-font.`,
      };
    }
    return { ok: true, warning: 'MOBILE_ASSET_TTC_HAZARD', fontFamily: fam, resolvedFiles };
  }
  return { ok: true, fontFamily: fam, resolvedFiles };
}
