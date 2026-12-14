/**
 * Unified `deck.json` / Legacy `deck_contract.json + deck_manifest.json` Path Resolver (v1.0.0).
 * Pure `node:fs` + `node:path`, zero heavy dependencies.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';

export function resolveDeckConfigPath(explicitPath, fallbackBaseDir = process.cwd(), preferManifest = false) {
  if (explicitPath && existsSync(explicitPath)) return path.resolve(explicitPath);
  const base = path.resolve(fallbackBaseDir);
  const candidates = preferManifest
    ? [path.join(base, 'deck.json'), path.join(base, 'deck_manifest.json'), path.join(base, 'deck_contract.json')]
    : [path.join(base, 'deck.json'), path.join(base, 'deck_contract.json'), path.join(base, 'deck_manifest.json')];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return explicitPath ? path.resolve(explicitPath) : candidates[0];
}
