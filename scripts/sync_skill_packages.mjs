#!/usr/bin/env node
/**
 * Syncs canonical `packages/pptx-core/` and `packages/pptx-cli/` into
 * `skills/yuanmou-ppt/packages/` so the Skill folder is 100% self-contained
 * when zipped or installed into external Agent directories.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

async function copyPkg(name) {
  const src = path.join(REPO_ROOT, 'packages', name);
  const dest = path.join(REPO_ROOT, 'skills', 'yuanmou-ppt', 'packages', name);
  await fs.rm(dest, { recursive: true, force: true });
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.cp(src, dest, {
    recursive: true,
    filter: (p) => {
      const base = path.basename(p);
      return base !== '.DS_Store' && base !== 'node_modules' && !base.endsWith('.py') && !base.endsWith('.pyc');
    },
  });
}

export async function syncSkillPackages() {
  // Ensure legacy pptx-kit is removed from bundled skill packages
  await fs.rm(path.join(REPO_ROOT, 'skills', 'yuanmou-ppt', 'packages', 'pptx-kit'), { recursive: true, force: true });
  await copyPkg('pptx-core');
  await copyPkg('pptx-cli');
  return { ok: true, synced: ['pptx-core', 'pptx-cli'] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  syncSkillPackages()
    .then((res) => console.log(JSON.stringify(res)))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
