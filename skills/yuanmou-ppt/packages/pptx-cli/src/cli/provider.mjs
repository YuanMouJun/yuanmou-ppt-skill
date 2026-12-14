#!/usr/bin/env node
/**
 * @yuanmou/pptx-cli v1.0.0 — Thin Forwarder to `src/m2-provider/index.mjs`.
 * Preserves 100% backward compatibility for CLI execution and direct test imports.
 */

import { isDirectCliRun } from '../shared/fidelity-helpers.mjs';

export {
  assignSharedLayoutGroups,
  estimateSlotCapacity,
  buildSelectionBoardHtml,
  runProviderCli,
} from '../m2-provider/index.mjs';

if (isDirectCliRun(import.meta.url, process.argv[1])) {
  import('../m2-provider/index.mjs')
    .then(({ runProviderCli }) => runProviderCli())
    .catch((err) => {
      console.error(`[yuanmou-provider] ERROR: ${err.message}`);
      process.exit(1);
    });
}
