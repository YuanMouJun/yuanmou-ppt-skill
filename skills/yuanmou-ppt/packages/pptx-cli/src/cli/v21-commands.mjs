/**
 * Backward-compatibility re-export shim for legacy imports of `v21-commands.mjs` (v1.0.0).
 * NOTE: `cli/deck.mjs` NEVER imports this file — it dynamically imports `m0-intake`, `m1-strategy`, `m3-capsule`.
 */

export { runCollectAssets } from '../m0-intake/index.mjs';
export { runAuditGaps, runCrossSlideAudit, runValidatePlan } from '../m1-strategy/index.mjs';
export { runPlanWorkers, buildCompactPageBrief } from '../m3-capsule/workers.mjs';
export { runBuildSlide, runPackCapsules } from '../m3-capsule/build-and-pack.mjs';
export {
  runMountPptx,
  runCheckoutPptx,
  runApplyMountedSlide,
  runInsertMountedSlide,
  runRemoveMountedSlide,
  runMoveMountedSlide,
  applyCheckedOutSlidePatch,
} from '../m3-capsule/mounted.mjs';
export {
  getIrCacheDir,
  sanitizeLayoutForIrCache,
  saveIrToLocalCache,
  loadIrFromLocalCache,
  harvestTemplateIr,
} from '../shared/ir-cache.mjs';
export { resolveDeckConfigPath } from '../shared/config-loader.mjs';
export { renderSlideXmlToSchematicPng, renderSingleCapsuleMicroPptx } from '../shared/schematic-render.mjs';
