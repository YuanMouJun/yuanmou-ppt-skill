/**
 * @yuanmou/pptx-core — 100% Browser-Isomorphic Pure ESM OOXML/PPTX Compiler Kernel.
 * Zero `node:*` imports, zero `Buffer`, zero third-party npm dependencies.
 */

export * from './src/util/bytes.mjs';
export * from './src/xml/ast.mjs';
export * from './src/zip/zip.mjs';
export * from './src/font/metrics.mjs';
export * from './src/units.mjs';
export * from './src/color/eval.mjs';
export * from './src/tokens.mjs';
export * from './src/geometry.mjs';
export * from './src/media.mjs';
export * from './src/icons/catalog.mjs';
export * from './src/ir/grouping.mjs';
export * from './src/ir/validator.mjs';
export * from './src/compiler/autofix.mjs';
export * from './src/compiler/macros.mjs';
export * from './src/compiler/resolve.mjs';
export * from './src/backends/svg.mjs';
export * from './src/backends/ooxml.mjs';
export * from './src/surgery/engine.mjs';
export * from './src/surgery/mount.mjs';
export * from './src/surgery/mounted-ops.mjs';
export * from './src/surgery/extract-layout.mjs';
export * from './src/qa/gates.mjs';
