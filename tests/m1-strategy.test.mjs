import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runValidatePlan, runAuditGaps } from '../packages/pptx-cli/src/m1-strategy/index.mjs';

test('M1 Strategy: validate-plan accepts schemaVersion 2.3 and audit-gaps detects metricsLedger conflict & appendix', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m1_test_'));
  try {
    const planPath = path.join(tmp, 'pages.json');
    await fs.writeFile(
      planPath,
      JSON.stringify({
        schemaVersion: '2.3',
        copyPolicy: 'distill',
        tonePolarity: 'light',
        metricsLedger: { 总预算: '3200万' },
        authorizedGaps: ['历史复购率'],
        pages: [
          {
            pageId: 'p01_cover',
            slideIndex: 1,
            pageType: 'cover',
            pageRole: '策略规划',
            title: '2026 新品整合营销提案',
            archetype: 'hero_statement',
            diagramFamily: null,
            hardEntities: ['新品上市'],
            topology: { nodeCount: 1, weightMode: 'focal', verticalLayers: 1, maxNestingDepth: 1, usesTable: false },
          },
          {
            pageId: 'p02_budget',
            slideIndex: 2,
            pageType: 'content',
            pageRole: '实操执行',
            title: '总预算 2800万 覆盖三大核心渠道',
            archetype: 'matrix_grid',
            diagramFamily: 'comparison',
            hardEntities: ['小红书', '抖音', '电商站内'],
            missingData: ['历史复购率'],
            imageSlotsNeeded: 2,
            topology: { nodeCount: 3, weightMode: 'balanced', verticalLayers: 2, maxNestingDepth: 2, usesTable: false },
          },
          {
            pageId: 'p03_appendix',
            slideIndex: 3,
            pageType: 'appendix',
            isAppendix: true,
            pageRole: '案例与资源',
            title: '附录：历史案例数据参考',
            archetype: 'comparison_table',
            diagramFamily: null,
            hardEntities: ['历史案例A'],
            topology: { nodeCount: 2, weightMode: 'balanced', verticalLayers: 1, maxNestingDepth: 1, usesTable: true },
          },
        ],
      }),
      'utf8'
    );

    const val = runValidatePlan({ planPath });
    assert.equal(val.ok, true, `validate-plan should pass: ${JSON.stringify(val.errors)}`);

    const outPath = path.join(tmp, 'gaps_report.json');
    const report = runAuditGaps({ planPath, assetsPath: null, outPath });
    assert.equal(report.schemaVersion, '2.3');
    assert.equal(report.dataGaps.length, 1);
    assert.equal(report.imageNeeds.length, 1);
    assert.equal(report.imageNeeds[0].autoPlaceholderFallback, true);
    assert.ok(
      report.crossSlideAudit.issues.some((e) => e.code === 'METRICS_LEDGER_CONFLICT'),
      'audit-gaps must catch METRICS_LEDGER_CONFLICT between ledger 3200万 and page 2800万'
    );

    // Pure-strategy M1 output: omits tonePolarity & visual archetype, passing logicType for M2 Art Director
    const pureStrategyPath = path.join(tmp, 'pure_strategy_pages.json');
    await fs.writeFile(
      pureStrategyPath,
      JSON.stringify({
        schemaVersion: '2.3',
        copyPolicy: 'distill',
        deckScenario: '画册大片',
        pages: [
          {
            pageId: 'p01_story',
            slideIndex: 1,
            pageType: 'content',
            pageRole: '洞察诊断',
            title: '东方美学复兴成为新一代消费情绪锚点',
            logicType: '视觉叙事',
            hardEntities: ['东方美学', 'Z世代'],
            topology: { nodeCount: 2, weightMode: 'focal', verticalLayers: 2, maxNestingDepth: 1, usesTable: false },
          },
        ],
      }),
      'utf8'
    );
    const pureVal = runValidatePlan({ planPath: pureStrategyPath });
    assert.equal(pureVal.ok, true, `M1 pure strategy plan without archetype should pass: ${JSON.stringify(pureVal.errors)}`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
