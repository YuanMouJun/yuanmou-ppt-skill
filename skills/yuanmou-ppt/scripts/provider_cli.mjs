#!/usr/bin/env node
/**
 * Self-contained Skill entry shim for `@yuanmou/pptx-cli` v2.0 `provider` CLI.
 * Resolves bundled `../packages/pptx-cli/` first (standalone install/zip),
 * falling back to repo root `../../../packages/pptx-cli/` during development.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bundled = path.resolve(__dirname, '../packages/pptx-cli/src/cli/provider.mjs');
const repoDev = path.resolve(__dirname, '../../../packages/pptx-cli/src/cli/provider.mjs');
const target = existsSync(bundled) ? bundled : repoDev;

const { runProviderCli } = await import(pathToFileURL(target).href);
runProviderCli(process.argv.slice(2)).catch((err) => {
  console.error(`[provider_cli] ERROR: ${err.message}`);
  process.exit(1);
});
