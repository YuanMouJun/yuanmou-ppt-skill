# 独立零历史盲测评分细则 (`fidelity-rubric.md` · 兼容索引)

> **v1.0.0 六岗架构下已升级为独立 M5 质检总监手册 [`m5-qa-director.md`](./m5-qa-director.md)**。本文件保留为简明兼容摘要，确保旧流程引用无缝衔接。

## 结构化验签头（必须位于 `YuanMouPPT/FIDELITY.md` 前 10 行）
```markdown
# Visual Fidelity Blind Audit Report

Score: 88/100
P0: 0
Round: 1
Render-SHA256: <64位十六进制指纹，来自 pack --prepare-audit 输出>
```

## 标准验签与放行命令
1. **备审（M3 输出左右对照图、高清 `renderedPngPath` 与指纹，不产生失败回执）**：
   ```bash
   node <SKILL_DIR>/scripts/deck_cli.mjs pack --deck YuanMouPPT/deck.json --out output/final.pptx --prepare-audit --pdf output/compare.pdf [--ref-dir YuanMouPPT/refs]
   ```
2. **独立代码验签（M5 质检总监）**：
   ```bash
   node <SKILL_DIR>/scripts/deck_cli.mjs qa-audit --fidelity YuanMouPPT/FIDELITY.md --render-sha <64位Render-SHA256>
   ```
3. **正式封包放行**：
   ```bash
   node <SKILL_DIR>/scripts/deck_cli.mjs pack --deck YuanMouPPT/deck.json --out output/final.pptx --strict-final --sanitize --pdf output/compare.pdf --fidelity YuanMouPPT/FIDELITY.md
   ```

- **放行条件**：`Render-SHA256` 匹配 **且**（`Score >= 80` 且 `P0 == 0`；或 `Round >= 2` 且 `P0 == 0` 且 `Score >= 70` 且 `output/history/` 存在前置失败回执 `*.failed.receipt.json`）。
- 完整 100 分制维度、高清直读规则、P0 红线与上游归责工单格式请查阅 [`m5-qa-director.md`](./m5-qa-director.md)。
