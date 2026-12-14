/**
 * @yuanmou/pptx-cli v1.0.0 — Node.js >= 22.5 Host & Tool Adapter Layer.
 */

export * from './src/render/pipeline.mjs';
export * from './src/pdf/poppler.mjs';
export * from './src/vision/compare.mjs';
export * from './src/m0-intake/index.mjs';
export * from './src/m1-strategy/index.mjs';
export * from './src/m2-provider/index.mjs';
export * from './src/m3-capsule/index.mjs';
export * from './src/m4-copy/index.mjs';
export {
  BLIND_EVAL_STANDARD,
  parseUpstreamOwnerAttribution,
  scanPptxSourceTermLeakage,
  runQaAudit,
  runQaAuditFull,
} from './src/m5-qa/index.mjs';
export * from './src/font/system-fonts.mjs';
export * from './src/cli/deck.mjs';
