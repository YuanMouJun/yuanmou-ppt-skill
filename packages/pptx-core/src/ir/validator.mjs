/**
 * Deck IR v2 Validator & Content Logic Topology Hard-Blocker (v2.0.0-alpha.2).
 * 100% browser-isomorphic, zero dependencies.
 */

export const VALID_PAGE_TYPES = new Set(['cover', 'agenda', 'section', 'content', 'ending']);

const CN_PAGE_TYPE_ALIASES = {
  '封面': 'cover',
  '目录': 'agenda',
  '章节页': 'section',
  '过渡页': 'section',
  '正文页': 'content',
  '内容页': 'content',
  '封底': 'ending',
  '致谢': 'ending',
  '尾页': 'ending',
  '附录': 'content',
  '附录页': 'content',
  toc: 'agenda',
  closing: 'ending',
  summary: 'content',
  appendix: 'content',
};

export const VALID_V3_PAGE_ROLES = new Set([
  '洞察诊断',
  '策略规划',
  '实操执行',
  '内容示例',
  '案例与资源',
  '结案复盘',
]);

export const VALID_V3_ARCHETYPES = new Set([
  'message_house',
  'layered_architecture',
  'swimlane_gantt',
  'event_rundown',
  'milestone_roadmap',
  'process_pipeline',
  'funnel_flow',
  'pyramid_layers',
  'matrix_grid',
  'comparison_table',
  'dual_chart_insight',
  'kpi_scorecard',
  'ecosystem_flow',
  'evidence_showcase',
  'hero_statement',
  'editorial_freeform',
]);

export const VALID_V3_DIAGRAM_FAMILIES = new Set([
  'flow',
  'hierarchy',
  'timeline',
  'relationship',
  'cycle',
  'branch',
  'radial',
  'funnel',
  'nested',
  'venn',
  'matrix',
  'comparison',
]);

const LEGACY_EN_PAGE_ROLES = new Set(['cover', 'agenda', 'section', 'content', 'summary', 'ending']);
const VALID_SLIDE_MODES = new Set(['compose', 'clone', 'graft']);
const VALID_NODE_TYPES = new Set([
  'flex', 'grid', 'stack', 'layers', 'repeat', 'group',
  'shape', 'textbox', 'image', 'table', 'chart', 'connector', 'svgPath', 'icon',
  'flywheel', 'concentric', 'quadrant', 'pyramid', 'funnel',
]);
const VALID_REPEAT_LAYOUTS = new Set(['grid', 'row', 'column']);
const VALID_ANCHOR_POSITIONS = new Set([
  'top-left-straddle', 'top-center-straddle', 'top-right-badge', 'right-center',
  'top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right', 'left-center', 'center',
]);
const VALID_PORTS = new Set(['top', 'right', 'bottom', 'left', 'center']);
const FORBIDDEN_SCRIPT_KEYS = new Set(['script', 'js', 'eval', 'code', 'customJs', 'renderFn']);

export const FORBIDDEN_REPEAT_STYLE_KEYS = new Set([
  'fill', 'stroke', 'radius', 'borderRadius', 'borderWidth',
  'rect', 'x', 'y', 'w', 'h', 'width', 'height', 'rotation', 'padding', 'shadow', 'background',
]);

const FORBIDDEN_REPEAT_BINDING_KEYS = new Set([
  ...FORBIDDEN_REPEAT_STYLE_KEYS,
  'itemTemplate', 'variantCycle', 'layout', 'columns', 'gap', 'rowGap', 'colGap',
  'staggerY', 'staggerMode', 'staggerHeightDelta',
]);

const TIMELINE_ARCHETYPES = new Set(['milestone_roadmap', 'process_pipeline']);

/**
 * Calibrated parallel-item topology rule shared by `validatePagesPlan` and `G11`.
 * - Multi-row grids (`verticalLayers >= 2`, `nodeCount <= 9`) -> ALLOWED.
 * - Timelines / roadmaps (`milestone_roadmap` / `process_pipeline`, `nodeCount <= 8`) -> ALLOWED.
 * - Single-row heavy parallel cards (`nodeCount >= 7`) OR full-slide parallel items (`nodeCount >= 10`)
 *   without `usesTable: true` -> BLOCKED.
 *
 * @param {{ pageType?: string, pageRole?: string, archetype?: string, topology?: any }} page
 * @returns {{ blocked: boolean, reason: string | null }}
 */
export function evaluateParallelTopology(page) {
  const topo = page?.topology;
  if (!topo || typeof topo !== 'object' || topo.usesTable) {
    return { blocked: false, reason: null };
  }
  const normalizedType = normalizePageType(page.pageType ?? page.pageRole)
    || (VALID_V3_PAGE_ROLES.has(page.pageRole) ? 'content' : null);
  if (normalizedType !== 'content') {
    return { blocked: false, reason: null };
  }

  const nodeCount = Number(topo.nodeCount || 0);
  const verticalLayers = Number(topo.verticalLayers || 1);
  const archetype = String(page.archetype || '');

  if (nodeCount >= 10) {
    return {
      blocked: true,
      reason: `nodeCount=${nodeCount} (>=10) parallel items must use a native table (usesTable: true) or split slides`,
    };
  }
  if (nodeCount >= 7) {
    const isMultiRowGrid = verticalLayers >= 2 && nodeCount <= 9;
    const isTimeline = TIMELINE_ARCHETYPES.has(archetype) && nodeCount <= 8;
    if (!isMultiRowGrid && !isTimeline) {
      return {
        blocked: true,
        reason: `single-row heavy parallel cards (nodeCount=${nodeCount} >= 7, archetype="${archetype}", verticalLayers=${verticalLayers}) must use a native table (usesTable: true), multi-row grid (verticalLayers >= 2, <=9), or split slides`,
      };
    }
  }
  return { blocked: false, reason: null };
}

/**
 * Normalize `pageType` (supports canonical EN values + CN aliases).
 * @param {string | undefined | null} raw
 * @returns {'cover' | 'agenda' | 'section' | 'content' | 'ending' | null}
 */
export function normalizePageType(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (VALID_PAGE_TYPES.has(lower)) return /** @type {any} */ (lower);
  if (Object.prototype.hasOwnProperty.call(CN_PAGE_TYPE_ALIASES, trimmed)) {
    return /** @type {any} */ (CN_PAGE_TYPE_ALIASES[trimmed]);
  }
  if (Object.prototype.hasOwnProperty.call(CN_PAGE_TYPE_ALIASES, lower)) {
    return /** @type {any} */ (CN_PAGE_TYPE_ALIASES[lower]);
  }
  return null;
}

/**
 * Check whether a page entry represents an Appendix slide.
 * @param {any} page
 * @returns {boolean}
 */
export function isAppendixPage(page) {
  if (!page || typeof page !== 'object') return false;
  if (page.isAppendix === true) return true;
  const raw = String(page.pageType || '').trim().toLowerCase();
  return raw === 'appendix' || raw === '附录' || raw === '附录页';
}

/**
 * Validate `work/deck_contract.json` (or `work/deck.json`).
 * @param {any} contract
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateDeckContract(contract) {
  const errors = [];
  if (!contract || typeof contract !== 'object') {
    return { ok: false, errors: ['deck_contract must be a JSON object'] };
  }
  if (contract.schemaVersion !== '2.0' && contract.schemaVersion !== '2.1' && contract.schemaVersion !== '2.2' && contract.schemaVersion !== '2.3') {
    errors.push(`deck_contract.schemaVersion must be "2.0", "2.1", "2.2", or "2.3", got "${contract.schemaVersion}"`);
  }
  if (!contract.canvas || typeof contract.canvas.widthPx !== 'number' || typeof contract.canvas.heightPx !== 'number') {
    errors.push('deck_contract.canvas.widthPx and heightPx must be numbers');
  }
  if (!contract.palette || !contract.palette.bg || !contract.palette.textPrimary || !contract.palette.accent1) {
    errors.push('deck_contract.palette must define bg, textPrimary, and accent1');
  }
  if (!contract.fonts || !Array.isArray(contract.fonts.latin) || !Array.isArray(contract.fonts.ea)) {
    errors.push('deck_contract.fonts.latin and fonts.ea must be non-empty string arrays');
  }
  if (!contract.safeArea || typeof contract.safeArea.top !== 'number' || typeof contract.safeArea.left !== 'number') {
    errors.push('deck_contract.safeArea must define top/right/bottom/left margins');
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Validate `work/pages.json` with decoupled `pageType` vs 6 CN `v3_rubric` `pageRole`,
 * real 16 `archetype` & 12 `diagramFamily` (nullable) enums,
 * `hardEntities` lock, and inline Content Logic Topology hard blocks.
 *
 * @param {any} plan
 * @returns {{ ok: boolean, errors: string[], warnings: string[] }}
 */
export function validatePagesPlan(plan) {
  const errors = [];
  const warnings = [];
  if (!plan || typeof plan !== 'object') {
    return { ok: false, errors: ['pages.json must be a JSON object'], warnings };
  }
  if (plan.schemaVersion !== '2.0' && plan.schemaVersion !== '2.1' && plan.schemaVersion !== '2.2' && plan.schemaVersion !== '2.3') {
    errors.push(`pages.json schemaVersion must be "2.0", "2.1", "2.2", or "2.3", got "${plan.schemaVersion}"`);
  }
  if (plan.copyPolicy !== 'distill' && plan.copyPolicy !== 'preserve') {
    errors.push(`pages.json copyPolicy must be "distill" or "preserve"`);
  }
  if (plan.metricsLedger !== undefined && plan.metricsLedger !== null) {
    if (Array.isArray(plan.metricsLedger) || typeof plan.metricsLedger !== 'object') {
      errors.push('INVALID_METRICS_LEDGER: pages.json metricsLedger must be a flat key-value object (e.g. { "全年预算": "900万元" }), not an array or primitive');
    } else {
      for (const [k, v] of Object.entries(plan.metricsLedger)) {
        if (v !== null && v !== undefined && typeof v !== 'string' && typeof v !== 'number') {
          errors.push(`INVALID_METRICS_LEDGER: metricsLedger["${k}"] must be a string or number scalar, got ${Array.isArray(v) ? 'array' : typeof v}`);
        }
      }
    }
  }
  if (!Array.isArray(plan.pages) || plan.pages.length === 0) {
    errors.push('pages.json must contain a non-empty pages array');
    return { ok: false, errors, warnings };
  }

  for (const p of plan.pages) {
    const tag = `slide[${p.slideIndex ?? '?'}]`;

    // Decoupled pageType vs v3_rubric pageRole validation
    let normalizedType = normalizePageType(p.pageType);
    if (p.pageType !== undefined) {
      if (!normalizedType) {
        errors.push(`${tag}: invalid pageType "${p.pageType}" (expected cover|agenda|section|content|ending or CN alias)`);
      }
      if (p.pageRole !== undefined && p.pageRole !== null && p.pageRole !== '') {
        if (!VALID_V3_PAGE_ROLES.has(p.pageRole) && !LEGACY_EN_PAGE_ROLES.has(p.pageRole)) {
          errors.push(`${tag}: invalid v3_rubric pageRole "${p.pageRole}" (expected one of: ${Array.from(VALID_V3_PAGE_ROLES).join(', ')})`);
        }
      } else if (normalizedType === 'content') {
        warnings.push(`${tag}: content page is missing v3_rubric pageRole (e.g. 洞察诊断/策略规划/实操执行/内容示例/案例与资源/结案复盘)`);
      }
    } else {
      normalizedType = normalizePageType(p.pageRole);
      if (!normalizedType && !VALID_V3_PAGE_ROLES.has(p.pageRole)) {
        errors.push(`${tag}: invalid pageRole "${p.pageRole}" (and pageType is omitted)`);
      }
      if (!normalizedType && VALID_V3_PAGE_ROLES.has(p.pageRole)) {
        normalizedType = 'content';
      }
    }

    if (p.hardEntities !== undefined && !Array.isArray(p.hardEntities)) {
      errors.push(`${tag}: hardEntities must be a string array when provided`);
    }

    if (!p.archetype || typeof p.archetype !== 'string') {
      // M1 Strategy Director may emit pure logicType / visualRelation and delegate visual archetype to M2 Art Director
      if (!p.logicType && !p.visualRelation) {
        errors.push(`${tag}: missing archetype (or provide M1 logicType/visualRelation for M2 Art Director mapping)`);
      }
    } else if (!VALID_V3_ARCHETYPES.has(p.archetype)) {
      errors.push(`${tag}: invalid v3_rubric archetype "${p.archetype}" (expected one of: ${Array.from(VALID_V3_ARCHETYPES).join(', ')})`);
    }

    // diagramFamily is legally null for cover/agenda/ending/table/hero_statement
    if (p.diagramFamily !== null && p.diagramFamily !== undefined && p.diagramFamily !== '') {
      if (typeof p.diagramFamily !== 'string' || !VALID_V3_DIAGRAM_FAMILIES.has(p.diagramFamily)) {
        errors.push(`${tag}: invalid v3_rubric diagramFamily "${p.diagramFamily}" (expected null or one of: ${Array.from(VALID_V3_DIAGRAM_FAMILIES).join(', ')})`);
      }
    }
    const topo = p.topology;
    if (!topo || typeof topo !== 'object') {
      errors.push(`${tag}: missing inline topology object`);
      continue;
    }

    const isContent = normalizedType === 'content';

    // Hard block 1: Calibrated parallel-item topology rule
    const parallelCheck = evaluateParallelTopology(p);
    if (parallelCheck.blocked) {
      errors.push(`${tag}: TOPOLOGY_BLOCK — ${parallelCheck.reason}`);
    }

    // Hard block 2: >= 4 nesting depth
    if (topo.maxNestingDepth >= 4) {
      errors.push(
        `${tag}: TOPOLOGY_BLOCK — maxNestingDepth=${topo.maxNestingDepth} (>=4) must be split across slides or moved to speakerNotes`,
      );
    }

    if (isContent && (topo.verticalLayers || 1) < 2 && topo.nodeCount >= 4 && !topo.usesTable) {
      warnings.push(`${tag}: content slide with ${topo.nodeCount} nodes has verticalLayers < 2 (weak mosaic hierarchy)`);
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Recursively verify that a `repeat` item payload contains ONLY pure content
 * (no style/geometry override keys such as `fill`, `stroke`, `radius`, `borderWidth`, `rect`).
 * @param {any} val
 * @param {string} path
 * @param {string[]} errors
 */
export function validateRepeatItemPayload(val, path, errors) {
  if (val === null || val === undefined || typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return;
  }
  if (Array.isArray(val)) {
    val.forEach((el, idx) => validateRepeatItemPayload(el, `${path}[${idx}]`, errors));
    return;
  }
  if (typeof val === 'object') {
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_SCRIPT_KEYS.has(k)) {
        errors.push(`${path}: FORBIDDEN JS escape-hatch key "${k}" is strictly banned in Deck IR v2`);
      } else if (FORBIDDEN_REPEAT_STYLE_KEYS.has(k)) {
        errors.push(`${path}: REPEAT_STYLE_LOCK_VIOLATION — style/geometry override key "${k}" is forbidden inside repeat items`);
      } else {
        validateRepeatItemPayload(v, `${path}.${k}`, errors);
      }
    }
  }
}

/**
 * Validate a single paginated Slide IR (`work/phase1|phase2/slides/slide-XX.json`).
 * Strictly rejects any JS escape-hatch properties. Supports `skeletonFrom` + `recolor` + `repeat`.
 * @param {any} slide
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateSlideIR(slide) {
  const errors = [];
  if (!slide || typeof slide !== 'object') {
    return { ok: false, errors: ['Slide IR must be a JSON object'] };
  }
  if (slide.schemaVersion !== '2.0' && slide.schemaVersion !== '2.1' && slide.schemaVersion !== '2.2' && slide.schemaVersion !== '2.3') {
    errors.push(`slide.schemaVersion must be "2.0", "2.1", "2.2", or "2.3", got "${slide.schemaVersion}"`);
  }
  if (slide.phase !== 'phase1' && slide.phase !== 'phase2') {
    errors.push(`slide.phase must be "phase1" or "phase2"`);
  }
  if (!Number.isInteger(slide.slideIndex) || slide.slideIndex < 1) {
    errors.push(`slide.slideIndex must be a positive integer`);
  }
  if (!VALID_SLIDE_MODES.has(slide.mode)) {
    errors.push(`slide.mode must be "compose", "clone", or "graft"`);
  }
  if ((slide.mode === 'clone' || slide.mode === 'graft') && !Number.isInteger(slide.sourceSlideIndex)) {
    errors.push(`slide.mode="${slide.mode}" requires integer sourceSlideIndex`);
  }
  if (slide.skeletonFrom !== undefined && (typeof slide.skeletonFrom !== 'string' || !slide.skeletonFrom.trim())) {
    errors.push('slide.skeletonFrom must be a non-empty relative path string');
  }
  if (slide.recolor !== undefined && (typeof slide.recolor !== 'object' || slide.recolor === null || Array.isArray(slide.recolor))) {
    errors.push('slide.recolor must be a key-value color remap object');
  }

  const seenIds = new Set();
  const checkNode = (node, path, localSeen = seenIds) => {
    if (!node || typeof node !== 'object') {
      errors.push(`${path}: node must be an object`);
      return;
    }
    for (const k of Object.keys(node)) {
      if (FORBIDDEN_SCRIPT_KEYS.has(k)) {
        errors.push(`${path}: FORBIDDEN JS escape-hatch key "${k}" is strictly banned in Deck IR v2`);
      }
    }
    if (!node.id || typeof node.id !== 'string') {
      errors.push(`${path}: missing string id`);
    } else if (localSeen.has(node.id)) {
      errors.push(`${path}: duplicate node id "${node.id}"`);
    } else {
      localSeen.add(node.id);
    }
    if (!VALID_NODE_TYPES.has(node.type)) {
      errors.push(`${path}: unknown node type "${node.type}"`);
    }
    if (node.type === 'icon' && (!node.name || typeof node.name !== 'string')) {
      errors.push(`${path}: icon node requires string "name"`);
    }
    if (node.type === 'repeat') {
      if (node.layout !== undefined && !VALID_REPEAT_LAYOUTS.has(node.layout)) {
        errors.push(`${path}: repeat.layout must be "grid", "row", or "column", got "${node.layout}"`);
      }
      if (!node.itemTemplate || typeof node.itemTemplate !== 'object' || Array.isArray(node.itemTemplate)) {
        errors.push(`${path}: repeat node requires an itemTemplate object`);
      } else {
        checkNode(node.itemTemplate, `${path}.itemTemplate`, new Set());
      }
      if (node.items !== undefined) {
        if (!Array.isArray(node.items)) {
          errors.push(`${path}: repeat.items must be an array`);
        } else {
          node.items.forEach((it, idx) => {
            if (!it || typeof it !== 'object' || Array.isArray(it)) {
              errors.push(`${path}.items[${idx}]: must be a plain record object`);
            } else {
              validateRepeatItemPayload(it, `${path}.items[${idx}]`, errors);
            }
          });
        }
      }
    }
    if (node.anchorTo !== undefined) {
      if (!node.anchorTo || typeof node.anchorTo !== 'object' || typeof node.anchorTo.targetId !== 'string') {
        errors.push(`${path}: anchorTo must be an object with string targetId`);
      } else if (node.anchorTo.position && !VALID_ANCHOR_POSITIONS.has(node.anchorTo.position)) {
        errors.push(`${path}: invalid anchorTo.position "${node.anchorTo.position}"`);
      }
    }
    if (node.type === 'connector') {
      for (const endKey of ['from', 'to']) {
        const end = node[endKey];
        if (!end || typeof end !== 'object') {
          errors.push(`${path}: connector.${endKey} is required`);
        } else if (end.nodeId !== undefined) {
          if (typeof end.nodeId !== 'string' || !end.nodeId.trim()) {
            errors.push(`${path}: connector.${endKey}.nodeId must be a non-empty string`);
          }
          if (end.port !== undefined && !VALID_PORTS.has(end.port)) {
            errors.push(`${path}: connector.${endKey}.port "${end.port}" invalid (top|right|bottom|left|center)`);
          }
        } else if (typeof end.x !== 'number' || typeof end.y !== 'number') {
          errors.push(`${path}: connector.${endKey} must provide { x, y } or { nodeId, port }`);
        }
      }
    }
    if (node.slot !== undefined && !/^slot:[a-zA-Z0-9_.-]+$/.test(node.slot)) {
      errors.push(`${path}: invalid slot name "${node.slot}" (must match slot:*)`);
    }
    if (Array.isArray(node.children)) {
      node.children.forEach((child, idx) => checkNode(child, `${path}.children[${idx}]`, localSeen));
    }
  };

  if (Array.isArray(slide.nodes)) {
    slide.nodes.forEach((n, idx) => checkNode(n, `nodes[${idx}]`, seenIds));
  }

  // Enforce strict pure-content lock on repeat `slotBindings`
  if (slide.slotBindings && typeof slide.slotBindings === 'object') {
    for (const [slotKey, binding] of Object.entries(slide.slotBindings)) {
      if (!binding || typeof binding !== 'object') continue;
      if (Array.isArray(binding) || Array.isArray(binding.items)) {
        const itemsArr = Array.isArray(binding) ? binding : binding.items;
        if (!Array.isArray(binding)) {
          for (const k of Object.keys(binding)) {
            if (FORBIDDEN_REPEAT_BINDING_KEYS.has(k)) {
              errors.push(`slotBindings["${slotKey}"]: REPEAT_STYLE_LOCK_VIOLATION — "${k}" cannot be overridden in Phase 2 repeat binding`);
            }
          }
        }
        itemsArr.forEach((it, idx) => {
          if (!it || typeof it !== 'object' || Array.isArray(it)) {
            errors.push(`slotBindings["${slotKey}"].items[${idx}]: must be a plain content record`);
          } else {
            validateRepeatItemPayload(it, `slotBindings["${slotKey}"].items[${idx}]`, errors);
          }
        });
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

// ADR-038 (Option 1 Role Boundary):
// M3 locks outer boxes, geometry, container styling, deck font families & table chrome;
// M4 owns copy AND in-box text typography (inheriting template baseline whenever omitted).
export const UNLOCKED_DATA_TYPOGRAPHY_KEYS = new Set([
  'fontSize', 'fontWeight', 'bold', 'italic', 'underline', 'strike', 'cap',
  'color', 'alpha', 'align', 'vAlign', 'valign',
  'lineHeight', 'letterSpacing', 'letterSpacingPt', 'spc', 'spcHundredthsPt',
  'spaceBefore', 'spaceAfter', 'bullet',
]);

export const FORBIDDEN_DATA_GEOMETRY_KEYS = new Set([
  'rect', 'fill', 'stroke', 'radius', 'borderRadius', 'borderWidth',
  'x', 'y', 'w', 'h', 'width', 'height', 'rotation', 'padding', 'shadow', 'background',
  'itemTemplate', 'variantCycle', 'layout', 'columns', 'gap', 'rowGap', 'colGap',
  'staggerY', 'staggerMode', 'staggerHeightDelta',
  'fontFamily', 'fontFamilyEA', 'textStyle', 'inlineStyles', 'highlight',
  'headerFill', 'stripeFill', 'borderColor', 'headerStyle', 'firstColStyle', 'cellStyle',
]);

export const FORBIDDEN_DATA_STYLE_KEYS = FORBIDDEN_DATA_GEOMETRY_KEYS;

/**
 * v2.3 / ADR-038: Validate `YuanMouPPT/slides/<pageId>/data.json`.
 * Physically prevents data-layer payloads from mutating outer boxes, geometry, fills/strokes,
 * repeat layout, deck font families, or table chrome (`FORBIDDEN_DATA_GEOMETRY_KEYS`), while
 * unlocking in-box text typography (`UNLOCKED_DATA_TYPOGRAPHY_KEYS`) for M4 Copy Director.
 * @param {any} data
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateSlideData(data) {
  const errors = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, errors: ['slide data must be a JSON object'] };
  }
  for (const k of Object.keys(data)) {
    if (FORBIDDEN_SCRIPT_KEYS.has(k)) {
      errors.push(`data: FORBIDDEN JS escape-hatch key "${k}"`);
    }
  }
  if (data.slots !== undefined && (typeof data.slots !== 'object' || data.slots === null || Array.isArray(data.slots))) {
    errors.push('data.slots must be an object mapping slot names to content payloads');
  }
  if (data.slotBindings !== undefined && (typeof data.slotBindings !== 'object' || data.slotBindings === null || Array.isArray(data.slotBindings))) {
    errors.push('data.slotBindings must be an object mapping slot names to content payloads');
  }
  if (data.recolor !== undefined && (typeof data.recolor !== 'object' || data.recolor === null || Array.isArray(data.recolor))) {
    errors.push('data.recolor must be a key-value color remap object');
  }
  const hasSlotsObj = data.slots && typeof data.slots === 'object' && !Array.isArray(data.slots);
  const hasBindingsObj = data.slotBindings && typeof data.slotBindings === 'object' && !Array.isArray(data.slotBindings);
  if (hasSlotsObj || hasBindingsObj) {
    const inspectSlotVal = (val, path) => {
      if (val === null || val === undefined || typeof val !== 'object') return;
      if (Array.isArray(val)) {
        val.forEach((el, idx) => {
          const isQuadrantItem = el && typeof el === 'object' && !Array.isArray(el)
            && typeof el.x === 'number' && typeof el.y === 'number'
            && el.x >= -1 && el.x <= 1 && el.y >= -1 && el.y <= 1;
          if (isQuadrantItem) {
            const rest = { ...el };
            delete rest.x;
            delete rest.y;
            validateRepeatItemPayload(rest, `${path}[${idx}]`, errors);
          } else {
            inspectSlotVal(el, `${path}[${idx}]`);
          }
        });
        return;
      }
      for (const [k, v] of Object.entries(val)) {
        if (FORBIDDEN_SCRIPT_KEYS.has(k)) {
          errors.push(`${path}: FORBIDDEN JS escape-hatch key "${k}"`);
        } else if (FORBIDDEN_DATA_STYLE_KEYS.has(k)) {
          errors.push(`${path}: DATA_LAYER_IMMUNITY_VIOLATION — outer-box/theme key "${k}" is forbidden in data.json (inherit from template layout.json instead)`);
        } else if (k === 'items' && Array.isArray(v)) {
          v.forEach((it, idx) => {
            const isQuadrantItem = it && typeof it === 'object' && !Array.isArray(it)
              && typeof it.x === 'number' && typeof it.y === 'number'
              && it.x >= -1 && it.x <= 1 && it.y >= -1 && it.y <= 1;
            if (isQuadrantItem) {
              const rest = { ...it };
              delete rest.x;
              delete rest.y;
              inspectSlotVal(rest, `${path}.items[${idx}]`);
            } else {
              inspectSlotVal(it, `${path}.items[${idx}]`);
            }
          });
        } else if (k === 'paragraphs' || k === 'runs' || k === 'table' || k === 'rows' || k === 'steps' || k === 'rings') {
          inspectSlotVal(v, `${path}.${k}`);
        } else if (k === 'chart' || k === 'series') {
          if (Array.isArray(v)) {
            v.forEach((el, idx) => {
              if (el && typeof el === 'object') {
                for (const ek of Object.keys(el)) {
                  if (FORBIDDEN_SCRIPT_KEYS.has(ek)) errors.push(`${path}.${k}[${idx}]: FORBIDDEN key "${ek}"`);
                }
              }
            });
          } else if (v && typeof v === 'object') {
            for (const ek of Object.keys(v)) {
              if (FORBIDDEN_SCRIPT_KEYS.has(ek)) errors.push(`${path}.${k}: FORBIDDEN key "${ek}"`);
            }
          }
        } else if (v && typeof v === 'object') {
          inspectSlotVal(v, `${path}.${k}`);
        }
      }
    };
    if (hasSlotsObj) {
      for (const [slotKey, slotVal] of Object.entries(data.slots)) {
        inspectSlotVal(slotVal, `slots["${slotKey}"]`);
      }
    }
    if (hasBindingsObj) {
      for (const [slotKey, slotVal] of Object.entries(data.slotBindings)) {
        inspectSlotVal(slotVal, `slotBindings["${slotKey}"]`);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * v2.1.0: Validate `work/deck.json` manifest (design contract + playlist + sections + authorizedGaps).
 * @param {any} deck
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateDeckManifestV21(deck) {
  const errors = [];
  if (!deck || typeof deck !== 'object') {
    return { ok: false, errors: ['deck.json must be a JSON object'] };
  }
  const base = validateDeckContract({
    schemaVersion: deck.schemaVersion || '2.1',
    canvas: deck.canvas || { widthPx: 1280, heightPx: 720 },
    palette: deck.palette,
    fonts: deck.fonts || { latin: ['Inter', 'Arial'], ea: ['PingFang SC', 'Microsoft YaHei'] },
    safeArea: deck.safeArea || { top: 40, right: 48, bottom: 36, left: 48 },
  });
  errors.push(...base.errors);
  if (!Array.isArray(deck.playlist)) {
    errors.push('deck.json must contain a playlist string array');
  } else {
    const seen = new Set();
    for (const id of deck.playlist) {
      if (typeof id !== 'string' || !id.trim()) {
        errors.push('deck.json playlist entries must be non-empty pageId strings');
      } else if (seen.has(id)) {
        errors.push(`deck.json playlist contains duplicate pageId "${id}"`);
      } else {
        seen.add(id);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}
