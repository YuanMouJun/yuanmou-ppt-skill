// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * ADR-048: Zero-Login Public Trial Library Provider & Single-Source DB Path Resolver.
 *
 * Strictly ZERO `node:sqlite` import (keeps M0/M1/M4/M5 runtime zero-sqlite under G07
 * and 6-role physical isolation under G03). Shared cleanly by both `m2-provider/` and
 * `shared/strategy-deck-search.mjs`.
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  closeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGunzip } from 'node:zlib';

export const DEFAULT_PUBLIC_TRIAL_BASE_URL = 'https://ppt-trial.resourcehub.dpdns.org';
export const TRIAL_CLIENT_HEADER_NAME = 'X-Yuanmou-Client';
export const TRIAL_CLIENT_HEADER_VALUE = 'yuanmou-ppt-skill';
export const DEFAULT_TRIAL_INDEX_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_TRIAL_PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_TRIAL_PREVIEW_MAX_FILES = 1200;
export const DEFAULT_TRIAL_HEAD_TIMEOUT_MS = 2500;
export const DEFAULT_TRIAL_GET_TIMEOUT_MS = 30_000;
export const DEFAULT_TRIAL_OFFLINE_BACKOFF_MS = 10 * 60 * 1000;
const LOCK_STALE_MS = 60_000;
/** @type {Map<string, Promise<any>>} */
const inFlightSyncs = new Map();

const LOCAL_COLOCATED_DB_NAMES = [
  'ppt-index-v2.db',
  'ppt-index-dist.db',
  'ppt-index-trial.db',
  'ppt-index-lite.db',
  'ppt-index.db',
  'yuanmou-slide-index.db',
];

const PRIVATE_INDEX_DB_NAMES = ['ppt-index-v2.db', 'ppt-index.db', 'ppt-index-lite.db'];

export function isPublicTrialDisabled() {
  return process.env.YUANMOU_OFFLINE === '1' || process.env.YUANMOU_PUBLIC_TRIAL === '0';
}

export function isPublicTrialForced(explicitFlag = false) {
  return Boolean(explicitFlag || process.env.YUANMOU_PUBLIC_TRIAL === '1');
}

export function getPublicTrialBaseUrl(overrideUrl) {
  return String(overrideUrl || process.env.YUANMOU_TRIAL_URL || DEFAULT_PUBLIC_TRIAL_BASE_URL).replace(/\/+$/, '');
}

export function getDefaultPrivateDbPath() {
  return path.join(os.homedir(), '.yuanmou-ppt', 'index', 'ppt-index-v2.db');
}

export function getDefaultTrialDbPath() {
  return path.join(os.homedir(), '.cache', 'yuanmou-ppt', 'trial', 'ppt-index-trial.db');
}

export function getPublicTrialPreviewCacheDir() {
  return path.join(os.homedir(), '.cache', 'yuanmou-ppt', 'trial', 'previews');
}

function readFreshCachedPreview(cacheDir, fname, ttlMs) {
  if (!cacheDir || !fname) return null;
  const cachedPath = path.join(cacheDir, fname);
  if (!existsSync(cachedPath)) return null;
  try {
    const st = statSync(cachedPath);
    if (!st.isFile() || st.size < 16) return null;
    if (ttlMs > 0 && Date.now() - st.mtimeMs > ttlMs) {
      try { rmSync(cachedPath, { force: true }); } catch { /* ignore */ }
      return null;
    }
    const bytes = new Uint8Array(readFileSync(cachedPath));
    return isValidImageBytes(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

function writeCachedPreviewBestEffort(cacheDir, fname, bytes, maxFiles = DEFAULT_TRIAL_PREVIEW_MAX_FILES) {
  if (!cacheDir || !fname || !bytes?.byteLength) return;
  try {
    mkdirSync(cacheDir, { recursive: true });
    const target = path.join(cacheDir, fname);
    const tmp = `${target}.tmp.${process.pid}.${randomBytes(3).toString('hex')}`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, target);
    const entries = readdirSync(cacheDir).filter((f) => !f.includes('.tmp.'));
    if (entries.length > maxFiles) {
      const oldest = entries
        .map((f) => {
          const p = path.join(cacheDir, f);
          try { return { p, mtimeMs: statSync(p).mtimeMs }; } catch { return null; }
        })
        .filter(Boolean)
        .sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const victim of oldest.slice(0, Math.max(1, oldest.length - maxFiles))) {
        try { rmSync(victim.p, { force: true }); } catch { /* ignore */ }
      }
    }
  } catch {
    // Best-effort cache write: never fail preview download on read-only FS
  }
}

export function findColocatedLocalDb(localDir = process.env.YUANMOU_LOCAL_DIR) {
  if (!localDir || !String(localDir).trim()) return null;
  const dir = path.resolve(String(localDir).trim());
  if (!existsSync(dir)) return null;
  for (const name of LOCAL_COLOCATED_DB_NAMES) {
    const full = path.join(dir, name);
    if (existsSync(full)) return full;
  }
  return null;
}

/**
 * Single-source candidate paths for a mounted local private provider (`custom-providers.local.mjs`),
 * unifying `YUANMOU_CUSTOM_PROVIDER` and `YUANMOU_LOCAL_PROVIDER_PATH` across M1/M2/M3 (ADR-052).
 */
export function resolveCustomProviderPaths(fromMetaUrl = import.meta.url, overridePath = null) {
  const here = path.dirname(fileURLToPath(fromMetaUrl));
  return [...new Set([
    overridePath,
    process.env.YUANMOU_CUSTOM_PROVIDER,
    process.env.YUANMOU_LOCAL_PROVIDER_PATH,
    path.resolve(here, '..', 'm2-provider', 'custom-providers.local.mjs'),
    path.resolve(here, '..', 'providers', 'custom-providers.local.mjs'),
    path.resolve(here, 'custom-providers.local.mjs'),
  ].filter(Boolean).map((p) => path.resolve(String(p))))];
}

/**
 * Pure filesystem check (zero `node:sqlite`) for whether a local private provider
 * (`custom-providers.local.mjs`) is mounted next to this runtime.
 */
export function hasMountedCustomProvider(fromMetaUrl = import.meta.url, overridePath = null) {
  return resolveCustomProviderPaths(fromMetaUrl, overridePath).some((p) => existsSync(p));
}

/**
 * Single-source DB path resolution across M1 strategy search & M2 provider CLI (ADR-048 / ADR-050):
 *   1. Explicit `--db <path>`
 *   2. Explicit `--public-trial` (`forcePublicTrial: true`) -> always `~/.cache/yuanmou-ppt/trial/ppt-index-trial.db`
 *   3. `YUANMOU_PPT_INDEX_DB` (if present on disk)
 *   4. `YUANMOU_LOCAL_DIR` colocated SQLite DB (100% offline local library)
 *   5. Mounted `custom-providers.local.mjs` (`hasCustomProvider: true`) -> `~/.yuanmou-ppt/index/ppt-index-*.db`
 *   6. Default zero-login public trial cache `~/.cache/yuanmou-ppt/trial/ppt-index-trial.db`
 *      (NEVER silently hijacks `~/.yuanmou-ppt/index/` without a mounted private provider, preventing 404 black boxes!)
 */
export function resolveDefaultDbPath({ explicitDb = null, hasCustomProvider = false, forcePublicTrial = false } = {}) {
  const rawExplicit = explicitDb && String(explicitDb).trim() ? path.resolve(String(explicitDb).trim()) : null;
  if (rawExplicit) {
    const isTrialPath = rawExplicit === path.resolve(getDefaultTrialDbPath());
    return {
      dbPath: rawExplicit,
      source: isTrialPath ? 'public-trial' : 'explicit',
      isPublicTrial: isTrialPath,
    };
  }
  if (isPublicTrialForced(forcePublicTrial)) {
    return {
      dbPath: getDefaultTrialDbPath(),
      source: 'public-trial',
      isPublicTrial: true,
    };
  }
  if (process.env.YUANMOU_PPT_INDEX_DB && existsSync(process.env.YUANMOU_PPT_INDEX_DB)) {
    const envPath = path.resolve(process.env.YUANMOU_PPT_INDEX_DB);
    return { dbPath: envPath, source: 'env', isPublicTrial: false };
  }
  const colocated = findColocatedLocalDb();
  if (colocated) {
    return { dbPath: colocated, source: 'local-dir', isPublicTrial: false };
  }
  if (hasCustomProvider) {
    const privateDir = path.join(os.homedir(), '.yuanmou-ppt', 'index');
    for (const name of PRIVATE_INDEX_DB_NAMES) {
      const cand = path.join(privateDir, name);
      if (existsSync(cand)) {
        return { dbPath: cand, source: 'private-provider', isPublicTrial: false };
      }
    }
    return { dbPath: path.join(privateDir, 'ppt-index-v2.db'), source: 'private-provider', isPublicTrial: false };
  }
  return {
    dbPath: getDefaultTrialDbPath(),
    source: 'public-trial',
    isPublicTrial: true,
  };
}

function isValidSqliteFile(filePath) {
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const head = Buffer.alloc(16);
    const n = readSync(fd, head, 0, 16, 0);
    return n === 16 && head.toString('utf8', 0, 15) === 'SQLite format 3';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function isValidImageBytes(bytes) {
  if (!bytes || bytes.length < 12) return false;
  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true;
  // WEBP: RIFF....WEBP
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return true;
  return false;
}

function buildRateLimitError(detail = '') {
  const err = new Error(
    `[RATE_LIMITED] 公共体验图库触发频控限流（单 IP 每日限额 / 突发频控）。${detail ? ` ${detail}` : ''} 请稍后重试、改用本地自有参考图/母版，或设置 YUANMOU_OFFLINE=1 进入纯离线模式。`,
  );
  err.code = 'RATE_LIMITED';
  err.noRetry = true;
  return err;
}

function readTrialMeta(metaPath) {
  if (!existsSync(metaPath)) return null;
  try {
    return JSON.parse(readFileSync(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

function writeTrialMeta(metaPath, meta) {
  try {
    mkdirSync(path.dirname(metaPath), { recursive: true });
    const tmp = `${metaPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    writeFileSync(tmp, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    renameSync(tmp, metaPath);
  } catch {
    // non-fatal sidecar metadata error
  }
}

/**
 * Read-only freshness inspection for `provider_cli status` (zero network).
 */
export function readTrialCacheInfo(localDbPath = getDefaultTrialDbPath(), ttlMs = DEFAULT_TRIAL_INDEX_TTL_MS) {
  const absDb = path.resolve(localDbPath);
  if (!existsSync(absDb)) return null;
  const meta = readTrialMeta(`${absDb}.meta.json`);
  const st = statSync(absDb);
  const lastCheckedAt = Number(meta?.lastCheckedAt || st.mtimeMs || 0);
  const ageMs = Math.max(0, Date.now() - lastCheckedAt);
  return {
    syncedAt: meta?.syncedAt || new Date(st.mtimeMs).toISOString(),
    lastCheckedAt: lastCheckedAt ? new Date(lastCheckedAt).toISOString() : null,
    etag: meta?.etag || null,
    stale: ttlMs > 0 && ageMs >= ttlMs,
    nextCheckAfter: meta?.nextCheckAfter ? new Date(meta.nextCheckAfter).toISOString() : null,
  };
}

async function acquireSyncLock(lockPath, maxWaitMs = 4000) {
  const start = Date.now();
  mkdirSync(path.dirname(lockPath), { recursive: true });
  while (Date.now() - start < maxWaitMs) {
    try {
      const fd = openSync(lockPath, 'wx');
      closeSync(fd);
      return true;
    } catch (err) {
      if (err?.code !== 'EEXIST') return false;
      try {
        const st = statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
  }
  return false;
}

/**
 * Sync `ppt-index-trial.db.gz` from public CDN with:
 * - In-process single-flight deduplication (`inFlightSyncs`) + cross-process `.sync.lock`
 * - 24h TTL zero-HTTP fast path + 2.5s `HEAD` ETag revalidation + 10m offline backoff
 * - 30s `GET` abort timeout + random-suffix atomic gunzip + SQLite header validation
 * - Graceful offline / Windows `EPERM/EBUSY` cache fallback (ADR-048 / ADR-051 / ADR-052).
 */
export async function syncPublicTrialIndex(opts = {}) {
  const absDb = path.resolve(opts.localDbPath || getDefaultTrialDbPath());
  const key = `${absDb}::${opts.force ? 'force' : 'auto'}::${opts.trialBaseUrl || ''}`;
  if (inFlightSyncs.has(key)) return inFlightSyncs.get(key);
  const promise = syncPublicTrialIndexImpl(opts, absDb).finally(() => {
    inFlightSyncs.delete(key);
  });
  inFlightSyncs.set(key, promise);
  return promise;
}

async function syncPublicTrialIndexImpl({
  trialBaseUrl = getPublicTrialBaseUrl(),
  force = false,
  fetchImpl = globalThis.fetch,
  ttlMs = DEFAULT_TRIAL_INDEX_TTL_MS,
  timeoutMs = DEFAULT_TRIAL_HEAD_TIMEOUT_MS,
  getTimeoutMs = DEFAULT_TRIAL_GET_TIMEOUT_MS,
  offlineBackoffMs = DEFAULT_TRIAL_OFFLINE_BACKOFF_MS,
} = {}, absDb) {
  const metaPath = `${absDb}.meta.json`;
  const hasCache = existsSync(absDb) && isValidSqliteFile(absDb);

  if (isPublicTrialDisabled()) {
    if (hasCache) {
      return {
        ok: true,
        status: 'offline-cached',
        source: 'public-trial-cache-offline',
        dbPath: absDb,
        dbBytes: statSync(absDb).size,
      };
    }
    return {
      ok: false,
      status: 'offline-unavailable',
      source: 'offline',
      dbPath: absDb,
      message: 'YUANMOU_OFFLINE=1 is set and no cached public trial index exists.',
    };
  }

  const baseUrl = getPublicTrialBaseUrl(trialBaseUrl);
  const baseIndexUrl = `${baseUrl}/ppt-index-trial.db.gz`;
  const headers = { [TRIAL_CLIENT_HEADER_NAME]: TRIAL_CLIENT_HEADER_VALUE };

  if (!force && hasCache) {
    const st = statSync(absDb);
    const meta = readTrialMeta(metaPath);
    const now = Date.now();
    const lastCheckedAt = Number(meta?.lastCheckedAt || st.mtimeMs || 0);
    if ((ttlMs > 0 && now - lastCheckedAt < ttlMs) || (meta?.nextCheckAfter && now < Number(meta.nextCheckAfter))) {
      return {
        ok: true,
        status: 'up-to-date',
        source: 'public-trial-cache',
        dbPath: absDb,
        dbBytes: st.size,
        etag: meta?.etag || null,
        bytesDownloaded: 0,
      };
    }
  }

  const lockPath = `${absDb}.sync.lock`;
  const lockAcquired = await acquireSyncLock(lockPath);
  try {
    const hasCacheNow = existsSync(absDb) && isValidSqliteFile(absDb);
    if (!force && hasCacheNow) {
      const st = statSync(absDb);
      const meta = readTrialMeta(metaPath);
      const now = Date.now();
      const lastCheckedAt = Number(meta?.lastCheckedAt || st.mtimeMs || 0);
      if ((ttlMs > 0 && now - lastCheckedAt < ttlMs) || (meta?.nextCheckAfter && now < Number(meta.nextCheckAfter))) {
        return {
          ok: true,
          status: 'up-to-date',
          source: 'public-trial-cache',
          dbPath: absDb,
          dbBytes: st.size,
          etag: meta?.etag || null,
          bytesDownloaded: 0,
        };
      }
      try {
        const headRes = await fetchImpl(baseIndexUrl, {
          method: 'HEAD',
          headers,
          signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
        });
        if (headRes.ok) {
          const remoteEtag = headRes.headers?.get?.('etag') || null;
          if (remoteEtag && meta?.etag && remoteEtag === meta.etag) {
            writeTrialMeta(metaPath, { ...meta, etag: remoteEtag, lastCheckedAt: now, nextCheckAfter: null });
            return {
              ok: true,
              status: 'up-to-date',
              revalidated: true,
              source: 'public-trial-cache-etag',
              dbPath: absDb,
              dbBytes: st.size,
              etag: remoteEtag,
              bytesDownloaded: 0,
            };
          }
        } else {
          if (offlineBackoffMs > 0) writeTrialMeta(metaPath, { ...(meta || {}), nextCheckAfter: now + offlineBackoffMs });
          return {
            ok: true,
            status: 'offline-fallback',
            source: 'public-trial-cache-offline-fallback',
            dbPath: absDb,
            dbBytes: st.size,
            etag: meta?.etag || null,
          };
        }
      } catch {
        if (offlineBackoffMs > 0) writeTrialMeta(metaPath, { ...(meta || {}), nextCheckAfter: now + offlineBackoffMs });
        return {
          ok: true,
          status: 'offline-fallback',
          source: 'public-trial-cache-offline-fallback',
          dbPath: absDb,
          dbBytes: st.size,
          etag: meta?.etag || null,
        };
      }
    }

    const getUrl = force ? `${baseIndexUrl}?t=${Date.now()}` : baseIndexUrl;
    let res;
    try {
      res = await fetchImpl(getUrl, {
        headers: { ...headers, ...(force ? { 'Cache-Control': 'no-cache' } : {}) },
        signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(getTimeoutMs) : undefined,
      });
    } catch (err) {
      if (!force && hasCacheNow) {
        return {
          ok: true,
          status: 'offline-fallback',
          source: 'public-trial-cache-offline-fallback',
          dbPath: absDb,
          dbBytes: statSync(absDb).size,
        };
      }
      throw new Error(`Failed to reach public trial library (${baseUrl}): ${err?.message || err}`);
    }

    if (res.status === 429) {
      if (!force && hasCacheNow) {
        return {
          ok: true,
          status: 'offline-fallback',
          source: 'public-trial-cache-offline-fallback',
          dbPath: absDb,
          dbBytes: statSync(absDb).size,
        };
      }
      throw buildRateLimitError('Index sync returned HTTP 429.');
    }
    if (!res.ok) {
      if (!force && hasCacheNow) {
        return {
          ok: true,
          status: 'offline-fallback',
          source: 'public-trial-cache-offline-fallback',
          dbPath: absDb,
          dbBytes: statSync(absDb).size,
        };
      }
      throw new Error(`Failed to fetch public trial index (${res.status}) from ${baseIndexUrl}`);
    }

    mkdirSync(path.dirname(absDb), { recursive: true });
    const tmpPath = `${absDb}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    try {
      const rawBuf = Buffer.from(await res.arrayBuffer());
      const isGzip = rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b;
      if (isGzip) {
        await pipeline(Readable.from([rawBuf]), createGunzip(), createWriteStream(tmpPath));
      } else {
        writeFileSync(tmpPath, rawBuf);
      }
      if (!isValidSqliteFile(tmpPath)) {
        throw new Error('Downloaded public trial index is not a valid SQLite database (possible proxy/WAF HTML response).');
      }
      try {
        renameSync(tmpPath, absDb);
      } catch (renErr) {
        if (!force && hasCacheNow && (renErr?.code === 'EPERM' || renErr?.code === 'EBUSY')) {
          rmSync(tmpPath, { force: true });
          return {
            ok: true,
            status: 'cache-busy-fallback',
            source: 'public-trial-cache-busy',
            dbPath: absDb,
            dbBytes: statSync(absDb).size,
          };
        }
        throw renErr;
      }
      const dbBytes = statSync(absDb).size;
      const sha256 = createHash('sha256').update(readFileSync(absDb)).digest('hex');
      const etag = res.headers?.get?.('etag') || null;
      const now = Date.now();
      writeTrialMeta(metaPath, {
        etag,
        sha256,
        dbBytes,
        lastCheckedAt: now,
        nextCheckAfter: null,
        syncedAt: new Date(now).toISOString(),
        source: 'public-trial-r2',
        url: baseIndexUrl,
      });
      return {
        ok: true,
        status: 'updated',
        source: 'public-trial-r2',
        dbPath: absDb,
        dbBytes,
        etag,
        sha256,
      };
    } catch (err) {
      rmSync(tmpPath, { force: true });
      throw err;
    }
  } finally {
    if (lockAcquired) {
      try { rmSync(lockPath, { force: true }); } catch { /* ignore */ }
    }
  }
}

/**
 * Create the built-in zero-login Public Trial Provider implementing the exact same
 * `downloadPreview(item)` / `syncIndex(...)` contract as `custom-providers.local.mjs`.
 */
export function createPublicTrialProvider({
  trialBaseUrl = getPublicTrialBaseUrl(),
  localDir = process.env.YUANMOU_LOCAL_DIR || '',
  previewCacheDir,
  previewCacheTtlMs = DEFAULT_TRIAL_PREVIEW_TTL_MS,
  fetchImpl = globalThis.fetch,
} = {}) {
  const baseUrl = getPublicTrialBaseUrl(trialBaseUrl);
  const absLocalDir = localDir && String(localDir).trim() ? path.resolve(String(localDir).trim()) : null;
  const isLoopbackUrl = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(baseUrl);
  const effectivePreviewCacheDir = previewCacheDir !== undefined
    ? previewCacheDir
    : (isLoopbackUrl ? null : getPublicTrialPreviewCacheDir());
  const absPreviewCacheDir = effectivePreviewCacheDir && String(effectivePreviewCacheDir).trim()
    ? path.resolve(String(effectivePreviewCacheDir).trim())
    : null;

  return {
    name: 'public-trial',
    isPublicTrial: true,
    previewConcurrency: 4,
    trialBaseUrl: baseUrl,
    previewCacheDir: absPreviewCacheDir,

    async syncIndex(opts = {}) {
      return syncPublicTrialIndex({
        trialBaseUrl: baseUrl,
        fetchImpl,
        ...opts,
      });
    },

    async downloadPreview(item) {
      const locator = item?.previewLocator ? String(item.previewLocator).trim() : '';
      // 1. Local file path (synthetic tests or offline colocated previews)
      if (locator && !/^https?:\/\//i.test(locator) && existsSync(locator)) {
        return new Uint8Array(readFileSync(locator));
      }

      const rawName = item?.previewFile || (locator && !/^https?:\/\//i.test(locator) ? locator : '') || `${item?.slideId || ''}.png`;
      const fname = path.basename(String(rawName).replace(/\\/g, '/'));
      if (absLocalDir && fname) {
        for (const p of [path.join(absLocalDir, 'previews', fname), path.join(absLocalDir, fname)]) {
          if (existsSync(p)) return new Uint8Array(readFileSync(p));
        }
      }

      // 2. Client-side 24h preview cache (ADR-054: avoids re-downloading identical thumbnails across probe/board/blueprint)
      const cachedBytes = readFreshCachedPreview(absPreviewCacheDir, fname, previewCacheTtlMs);
      if (cachedBytes) return cachedBytes;

      if (isPublicTrialDisabled()) {
        const err = new Error('Offline mode (YUANMOU_OFFLINE=1): remote preview download disabled.');
        err.noRetry = true;
        throw err;
      }

      const targetUrl = /^https?:\/\//i.test(locator)
        ? locator
        : `${baseUrl}/previews/${encodeURIComponent(fname)}`;
      const headers = targetUrl.startsWith(baseUrl)
        ? { [TRIAL_CLIENT_HEADER_NAME]: TRIAL_CLIENT_HEADER_VALUE }
        : {};
      const res = await fetchImpl(targetUrl, {
        headers,
        signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(20000) : undefined,
      });
      if (res.status === 429) {
        throw buildRateLimitError(`Preview ${fname} returned HTTP 429.`);
      }
      if (res.status === 404) {
        const err = new Error(`Public trial preview not found (404): ${fname}`);
        err.code = 'PREVIEW_NOT_FOUND';
        err.noRetry = true;
        throw err;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!isValidImageBytes(bytes)) {
        const err = new Error(`Invalid image payload for ${fname} (expected PNG/JPEG/WEBP magic bytes)`);
        err.noRetry = true;
        throw err;
      }
      writeCachedPreviewBestEffort(absPreviewCacheDir, fname, bytes);
      return bytes;
    },
  };
}
