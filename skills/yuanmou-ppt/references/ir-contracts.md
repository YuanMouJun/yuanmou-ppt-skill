# M3 单页胶囊 IR 开箱即用速查 (`ir-contracts.md` · v1.0.0)

> **3A 照本速查写 `layout.json` 并跑 `lock-layout` 上锁，勿翻源码**（禁 `script`/`js`/`eval`/`code` 键）。

## 1. 最小可编译样板（3A 纯骨架 + 3B 纯内容）
```json
// layout.json（Stage 3A 纯视觉骨架：锁定几何、色板与空白槽排版基线）
{
  "schemaVersion": "2.3", "pageId": "p01_cover", "slideIndex": 1, "pageType": "cover", "background": "#FFFFFF",
  "nodes": [
    { "id": "hero", "type": "image", "slot": "heroImg", "fit": "cover", "rect": { "x": 820, "y": 0, "w": 460, "h": 720 }, "radius": 0 },
    { "id": "arc", "type": "shape", "shape": "custom", "role": "decor", "rect": { "x": 0, "y": 0, "w": 890, "h": 720 },
      "svgPath": "M 0 0 L 820 0 Q 910 360 820 720 L 0 720 Z",
      "fill": { "type": "linear", "angle": 135, "stops": [{ "pos": 0, "color": "#8E0E1A" }, { "pos": 1, "color": "#B91C1C" }] } },
    { "id": "t1", "type": "textbox", "slot": "title", "rect": { "x": 72, "y": 250, "w": 700, "h": 110 },
      "paragraphs": [{ "align": "center", "runs": [{ "text": "", "fontSize": 48, "fontWeight": 700, "color": "#F59E0B" }] }] },
    { "id": "t2", "type": "textbox", "slot": "subtitle", "optional": true, "rect": { "x": 96, "y": 380, "w": 652, "h": 54 },
      "paragraphs": [{ "align": "center", "runs": [{ "text": "", "fontSize": 22, "bold": true, "color": "#FFFFFF" }] }] }
  ]
}
```
```json
// data.json（Stage 3B：硬锁外框几何/填色/边框/字体族，放开框内字号/粗细/颜色/对齐/行距）
{
  "schemaVersion": "2.3", "pageId": "p01_cover",
  "slots": { "title": "精炼**主标题**", "subtitle": { "text": "一行副标题", "fontSize": 20, "align": "left" }, "heroImg": "/path/to/photo.jpg" },
  "speakerNotes": "补充细节沉淀于此。"
}
```
- **绑定与权责边界（ADR-038）**：`layout.json` 写 `"slot": "key"` 注入 `data.json` `slots[key]`。`data.json` **硬拦外框/主题键**（`rect/x/y/w/h/fill/stroke/radius/padding/shadow/background/layout/columns/gap/staggerY/fontFamily/headerFill/stripeFill/borderColor/highlight`），**放开框内排版**（`fontSize/fontWeight/bold/italic/underline/strike/cap/color/alpha/align/vAlign/lineHeight/letterSpacing/spaceBefore/spaceAfter/bullet`）。支持 `：` 双段拆润、`**em**`/`==hl==`/`*it*`；`optional: true` 传 `null` 裁剪；`image` 缺 `src` 或 `placeholder: true` 生成原生 `<p:pic>`。

## 2. 精确属性语法速查（单图形承载底色与富文本铁律）
- **单图形承载底色与文字**：圆球、卡片、胶囊标签必在**同一 `shape`** 上写 `fill`、`stroke`、`slot`、`slotMeta: { "origText": "原图旧字" }` 与 `paragraphs`（禁底色 `shape` + 悬浮 `textbox` 硬叠；纯字用 `textbox`）。
- **`fill`**：`"#RRGGBB"` | `"theme:accent1"` | `"none"` | `{ "type": "solid", "color": "#0F172A", "alpha": 0.85 }` | `{ "type": "linear"|"radial", "angle": 90, "stops": [{ "pos": 0, "color": "#8B111C" }, { "pos": 1, "color": "#C8102E", "alpha": 0.9 }] }`
- **`stroke` / `shadow`（1:1 忠于原图）**：按 `refs/*.png` 与 `inspect-ref` 实测还原；`stroke`：`"none"` | `{ "color": "#CBD5E1", "width": 1.5, "alpha": 1, "dash": "solid"|"dash"|"sysDash"|"dot"|"sysDot"|"dashDot"|"lgDash", "lineCap": "flat"|"rnd"|"sq", "lineJoin": "round"|"bevel"|"miter" }`；`shadow`：`"none"` | `"soft"` | `"elevated"` | `{ "blurPx": 12, "distPx": 4, "angleDeg": 90, "alpha": 0.12, "color": "#0F172A" }`
- **`shape`（同义键 `preset` / `geometry`）**：`rect` | `roundRect`（`radius` px）| `ellipse`（别名 `circle`/`oval`）| `triangle` | `chevron` | `homePlate`（左平右尖五边形箭头）| `trapezoid` | `line` | `custom`（`svgPath` 支持 `M/L/H/V/C/Q/Z`，局部 `0..w,0..h` 坐标；支持 `flipH`/`flipV`/`adjustmentList`）
- **`textbox` 与完整排版基因**：纯文字用 `textbox`（带底色/边框卡片或胶囊优先用 `shape`）；支持 `padding`、`vAlign`/`valign`（`"top"|"middle"|"bottom"`）、`inlineStyles`、`color: "auto"`、`peerSyncGroup`；run 支持 `fontSize`、`fontWeight`（`300..900`）、`bold`、`italic`、`underline`、`strike`（`true|"dblStrike"`）、`cap`（`"all"|"small"`）、`highlight`（原生 `<a:highlight>` 底色）、`letterSpacing`；段落支持 `align`、`lineHeight`、`spaceBefore`、`spaceAfter`、`bullet: { "kind": "char"|"autoNum" }`；`typeScale`：`title`=26pt、`h1`=22pt、`h2`=18pt、`h3`=15pt、`body`=13pt、`badge`=11.5pt、`caption`=10.5pt
- **`image`**：`fit: "cover"|"contain"|"fill"`、`radius` px；仅模板有相框时用 `frameStyle: "phone"|"browser"|"card"`
- **布局与平行弹性模块**：`stack`/纵向 `flex`（支持 `align`/`alignItems`）子项支持 `height: "auto"`；`group`；**`repeat`**（`layout: "grid"|"row"|"column"` + 可选阶梯错落 `staggerY` / `staggerMode: "step"|"grow-up"` + `itemTemplate` + `variantCycle` + `groupCards: true`，3B 增删项自动在 `rect` 内重排锁风格）；`connector`（`from/to: { nodeId, port }`, `tailEnd: "triangle"`）；`anchorTo`（`top-left-straddle|top-center-straddle|top-right-badge|right-center`）
- **全局页脚**：在 `deck.json` 写 `chrome.footer`（`"color": "auto"` 按底面自动反色并跳过 `cover/section/ending`，勿手画白底条）。

## 3. 原生表/图、12 类图示枚举、6 类商业宏与 64 内置图标
- **12 类 `diagramFamily`**：`flow` | `hierarchy` | `timeline` | `relationship` | `cycle` | `branch` | `radial` | `funnel` | `nested` | `venn` | `matrix` | `comparison`
- **`table`**：3A 定义 `columns`/`headerFill`/`stripeFill`（原表无斑马纹严禁填）/`borderColor`/`fontSize`/`headerStyle`/`firstColStyle`/`cellStyle`；3B 绑定 `{ headers, rows }`
- **`chart`**：`chartType`: `bar|horizontalBar|stackedBar|percentStackedBar|line|area|pie|doughnut|combo|radar`，配 `categories`/`series`/`valueFormat`/`secondaryAxis`/`showGridlines`/`showLegend`/`legendPos`(`t|b|l|r`)/`showCatName`/`showPercent`/`showVal`/`holeSize`/`sliceColors`（饼/环默认自动品牌色阶，紧凑框自动隐图例防塌缩）
- **6 类商业宏**：`flywheel`（`steps`/`centerLabel`/`ringThickness`/`arrowStyle`）、`concentric`（`rings`/`align`）、`quadrant`（`xAxis`/`yAxis`/`quadrantLabels`/`items:[{label,x,y,size}]`）、`pyramid`（`layers`/`apexStyle`/`calloutSide`/`gap`/`radius`）、`funnel`（`stages`/`topWidthRatio`/`bottomWidthRatio`/`calloutSide`）、`image.frameStyle`
- **64 内置线性图标 `icon.name`**：`users`, `user`, `target`, `megaphone`, `funnel`, `trending-up`, `trending-down`, `sparkles`, `shield`, `shopping-bag`, `shopping-cart`, `search`, `video`, `award`, `zap`, `calendar`, `layers`, `check-circle`, `check`, `bar-chart`, `pie-chart`, `globe`, `heart`, `star`, `rocket`, `compass`, `crown`, `flame`, `gift`, `lightbulb`, `lock`, `mail`, `map-pin`, `message-circle`, `phone`, `play`, `plus`, `refresh`, `repeat`, `send`, `settings`, `share`, `sliders`, `smartphone`, `tag`, `thumbs-up`, `truck`, `tv`, `briefcase`, `camera`, `clock`, `cloud`, `code`, `cpu`, `credit-card`, `database`, `dollar-sign`, `eye`, `file-text`, `flag`, `folder`, `hash`, `home`, `link`, `list`, `percent`
- **硬拦截码**：`LAYOUT_LOCK_TAMPERED`、`UNWARRANTED_BOX_CHROME`、`DATA_LAYER_IMMUNITY_VIOLATION`、`UNSLOTTED_BUSINESS_COPY_IN_SKELETON`、`MISSING_REQUIRED_SLOT`、`IMAGE_ASSET_NOT_FOUND`、`TEXT_OVERFLOW`、`NODE_OVERLAP`、`LOW_CONTRAST`。
