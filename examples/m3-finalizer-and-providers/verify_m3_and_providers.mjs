// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
// End-to-End Verification: Pluggable Provider SPI (`local` / V1 `zsxq` / V2 `yuanmou-cloud` API+R2) + M3 5-Gate `finalizeDeck`

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  Presentation,
  fixed,
  fr,
  buildRoundedTrapezoidPath,
  SlideSourceProvider,
  SLIDE_INDEX_DDL,
  listSourceProviders,
  createSourceProvider,
  registerSourceProvider,
  resolveActiveSourceProvider,
  validateDeckBuffer,
  finalizeDeck,
  auditStructuralCollapse,
  summarizePrioritizedWarnings,
  extractTemplateAssets,
  inspectTemplateDeck,
  ImportedPresentation,
  computeSlideGeometryFingerprint,
  renderDeckToPngs,
  buildZipBuffer,
  readZipBuffer,
  encodeRgbaPng,
  decodePngToRgba,
  createBrushPng,
  applyAlphaMaskToImage,
  KIT_VERSION,
  compareSemver,
  checkSkillUpdate,
  selfUpdateSkill,
  ORTHO_ARCHETYPES,
  PAGE_ROLES_V3,
  BUSINESS_TOPICS_V3,
  normalizeArchetype,
  normalizePurposeTerms,
  normalizeCapacityTier,
  normalizePageRole,
  resolvePrimaryBusinessTopic,
  clearSlideIndexCache,
  querySlideIndexDb,
  queryDecksByFilename,
  queryDeckOutline,
  assembleDeck,
  prepareStarterDeck,
  extractDesignSpec,
  makeBulletList,
  auditMasterSlotIntegrity,
  parsePageSelectionSpec,
  toNeutralPlaceholderText,
  makeNeutralPlaceholderPng,
  compilePdfVectorSpecToMasterPptx,
  placeInRotatedFrame,
  rotatedBoundingBox,
} from "../../packages/pptx-kit/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const OUT_DIR = path.join(__dirname, "output");

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

// ============================================================================
// 1. Test Pluggable Provider SPI (`local`, `zsxq` V1, `yuanmou-cloud` V2 + R2)
// ============================================================================
async function buildSampleIndexDbBuffer(tmpDir) {
  const dbPath = path.join(tmpDir, "sample-slide-index.db");
  const db = new DatabaseSync(dbPath);
  db.exec(SLIDE_INDEX_DDL);
  const ins = db.prepare(`
    INSERT INTO slides (
      slide_uid, sku, deck_title, slide_no, purpose, image_count, text_slots, result_count,
      has_table, has_chart, layout_summary, keywords, style_tags, topic_id, file_id, r2_object_key, preview_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  ins.run(
    "5012_s10",
    "5012",
    "绝味鸭脖2026全域社媒年轻化与私域增粉营销方案",
    10,
    "persona",
    3,
    3,
    1,
    0,
    0,
    "巨型粉白渐变三扇环人群画像",
    "消费者分析 人群画像 圈层 种草热度",
    "gradient-fan pastel red",
    "14425148582544152",
    "888001",
    "templates/5012.pptx",
    "previews/5012_s10.png"
  );
  ins.run(
    "5011_s25",
    "5011",
    "品牌新媒体矩阵搭建与年度内容运营体系通用框架",
    25,
    "data",
    0,
    3,
    2,
    0,
    1,
    "左双色时段卡 + 右柱状分布图",
    "发布时间 流量高峰 投放时段 数据分布",
    "amber chart clean",
    "14425148582544153",
    "888002",
    "templates/5011.pptx",
    "previews/5011_s25.png"
  );
  db.close();
  return fs.readFile(dbPath);
}

async function testPluggableProviders() {
  console.log("=== [A] Verifying Pluggable Data Source Provider SPI ===");
  assert.deepEqual(listSourceProviders(), ["local", "feishu", "zsxq", "yuanmou-cloud"]);

  // A1: `LocalStandaloneProvider` (Offline fallback + co-located SQLite DB + Zero-Login Public R2 Trial auto-sync)
  const local = createSourceProvider("local", { enablePublicTrial: false });
  const localAuth = await local.checkAuth();
  assert.equal(localAuth.authenticated, true);
  assert.equal(localAuth.tier, "free");
  const localEmptySlides = await local.searchSlides({ hasChart: true });
  assert.deepEqual(localEmptySlides, [], "Expected [] when offline LocalStandaloneProvider has no YUANMOU_LOCAL_DIR");

  const localDbDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_local_db_"));
  try {
    const sampleBuf = await buildSampleIndexDbBuffer(localDbDir);
    await fs.writeFile(path.join(localDbDir, "yuanmou-slide-index.db"), sampleBuf);
    const localWithDb = createSourceProvider("local", { localLibraryDir: localDbDir });
    const localDbCharts = await localWithDb.searchSlides({ hasChart: true });
    assert.equal(localDbCharts.length, 1);
    assert.equal(localDbCharts[0].sku, "5011");
    console.log(`  [PASS] local provider: empty fallback + co-located SQLite query verified`);
  } finally {
    await fs.rm(localDbDir, { recursive: true, force: true });
  }

  // A1b: `FeishuDriveProvider` (Sanitized `ppt-index-dist.db.gz` + `diagram_family` + On-Demand Lossless PNG Download & Cache)
  const feishuTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_feishu_test_"));
  const distDbPath = path.join(feishuTmpDir, "ppt-index-dist.db");
  const distDb = new DatabaseSync(distDbPath);
  distDb.exec(`
    CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO metadata VALUES ('db_variant', 'dist_vip');
    CREATE TABLE pages (
      content_page_id TEXT PRIMARY KEY,
      preview_file TEXT NOT NULL,
      business_purpose TEXT,
      business_topic TEXT,
      page_type TEXT,
      layout TEXT,
      logic TEXT,
      local_graphics TEXT,
      visual_traits TEXT,
      background TEXT,
      result_slots INTEGER,
      text_slots INTEGER,
      image_slots INTEGER,
      raw_layout TEXT,
      raw_visual TEXT,
      restore_note TEXT,
      diagram_family TEXT,
      diagram_labels TEXT,
      feishu_file_token TEXT,
      search_text TEXT NOT NULL
    );
  `);
  distDb
    .prepare(
      `INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      "CP_5c8f88c67d22cc4de3a5",
      "CP_5c8f88c67d22cc4de3a5.png",
      "方法论",
      "全域转化漏斗",
      "正文页",
      "左右分栏",
      "递进",
      "漏斗",
      "留白充足",
      "白底",
      0,
      4,
      0,
      "左侧四层圆角倒梯形漏斗 + 右侧四段动作拆解",
      "浅蓝渐变白底",
      "注意倒梯形圆角",
      "funnel",
      "漏斗转化",
      "boxcnFunnelPng001",
      "方法论 全域转化漏斗 漏斗转化 四层倒梯形"
    );
  distDb.close();
  const distDbGz = zlib.gzipSync(await fs.readFile(distDbPath));
  const fakePngBuf = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  let feishuDownloadHits = 0;

  const feishuServer = http.createServer((req, res) => {
    if (req.headers.authorization !== "Bearer test-feishu-user-token") {
      res.writeHead(401);
      res.end("Unauthorized");
      return;
    }
    if (req.url === "/drive/v1/files/boxcnDistIndexGz/download") {
      res.writeHead(200, { "Content-Type": "application/gzip" });
      res.end(distDbGz);
      return;
    }
    if (req.url === "/drive/v1/files/boxcnFunnelPng001/download") {
      feishuDownloadHits += 1;
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(fakePngBuf);
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });
  await new Promise((r) => feishuServer.listen(0, "127.0.0.1", r));
  try {
    const port = feishuServer.address().port;
    const feishu = createSourceProvider("feishu", {
      apiBaseUrl: `http://127.0.0.1:${port}`,
      userAccessToken: "test-feishu-user-token",
      indexFileToken: "boxcnDistIndexGz",
      cacheDir: path.join(feishuTmpDir, "cache"),
    });
    const fAuth = await feishu.checkAuth();
    assert.equal(fAuth.authenticated, true);
    const syncRes = await feishu.syncSlideIndex({ force: true });
    assert.equal(syncRes.synced, true);
    const funnelHits = await feishu.searchSlides({ diagramFamily: "funnel" });
    assert.equal(funnelHits.length, 1);
    assert.equal(funnelHits[0].contentPageId, "CP_5c8f88c67d22cc4de3a5");
    assert.equal(funnelHits[0].feishuFileToken, "boxcnFunnelPng001");

    const dl1 = await feishu.fetchAsset({
      kind: "preview",
      contentPageId: funnelHits[0].contentPageId,
      previewFile: funnelHits[0].previewFile,
      feishuFileToken: funnelHits[0].feishuFileToken,
    });
    assert.equal(dl1.cached, false);
    assert.equal(feishuDownloadHits, 1);

    const dl2 = await feishu.fetchAsset({
      kind: "preview",
      contentPageId: funnelHits[0].contentPageId,
      previewFile: funnelHits[0].previewFile,
      feishuFileToken: funnelHits[0].feishuFileToken,
    });
    assert.equal(dl2.cached, true);
    assert.equal(feishuDownloadHits, 1, "Second fetch must hit local preview cache (0 API calls)");
    console.log("  [PASS] feishu provider: dist.db.gz sync + diagram_family search + lossless PNG cache verified!");
  } finally {
    feishuServer.close();
    await fs.rm(feishuTmpDir, { recursive: true, force: true });
  }

  // A2: `ZsxqPlanetProvider` (V1 Live Auth check — gracefully passes in offline/CI environments too)
  const zsxqCacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_zsxq_cache_"));
  try {
    const zsxq = createSourceProvider("zsxq", { cacheDir: zsxqCacheDir, minIntervalMs: 500 });
    const zsxqAuth = await zsxq.checkAuth();
    console.log("  [INFO] zsxq V1 checkAuth:", JSON.stringify(zsxqAuth));
    const autoV1 = await resolveActiveSourceProvider({ cacheDir: zsxqCacheDir });
    assert.ok(["zsxq", "local", "yuanmou-cloud"].includes(autoV1.mode));
    console.log(`  [PASS] resolveActiveSourceProvider() auto-selected "${autoV1.mode}"`);
  } finally {
    await fs.rm(zsxqCacheDir, { recursive: true, force: true });
  }

  // A3: `YuanmouCloudR2Provider` (V2 Self-Hosted Cloud API + Cloudflare R2 Mock Server)
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_cloud_r2_"));
  const sampleDbBuf = await buildSampleIndexDbBuffer(tmpDir);
  const sampleDbSha = sha256(sampleDbBuf);

  const sampleDeck = Presentation.create({ title: "R2 Cloud Sample" });
  sampleDeck.slides.add().shapes.add({ text: "Delivered from Cloudflare R2 Presigned URL" });
  const samplePptxBuf = (await (await import("../../packages/pptx-kit/index.mjs")).PresentationFile.exportPptx(sampleDeck)).bytes;
  const samplePptxSha = sha256(samplePptxBuf);

  let serverBaseUrl = "";
  const mockServer = http.createServer((req, res) => {
    const u = new URL(req.url, serverBaseUrl);

    // Simulated Cloudflare R2 Presigned Edge Object endpoints (no Bearer header required, signed query token!)
    if (u.pathname === "/r2-bucket/index/yuanmou-slide-index.db") {
      assert.equal(u.searchParams.get("X-Amz-Signature"), "mock_r2_sig_db");
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(sampleDbBuf);
      return;
    }
    if (u.pathname === "/r2-bucket/templates/5012.pptx") {
      assert.equal(u.searchParams.get("X-Amz-Signature"), "mock_r2_sig_5012");
      res.writeHead(200, {
        "Content-Type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      });
      res.end(samplePptxBuf);
      return;
    }

    // Cloud API Gateway endpoints (strictly require Bearer token)
    if (req.headers.authorization !== "Bearer ym_live_test_v2_token") {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }

    if (req.method === "GET" && u.pathname === "/v1/auth/whoami") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ authenticated: true, tier: "vip", identity: "vip_user@yuanmou.cc", expiresAt: "2027-12-31" }));
      return;
    }
    if (req.method === "GET" && u.pathname === "/v1/index/latest") {
      if (req.headers["if-none-match"] === `"${sampleDbSha}"`) {
        res.writeHead(304);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          version: "2026.11.24",
          sha256: sampleDbSha,
          slideCount: 2,
          r2PresignedUrl: `${serverBaseUrl}/r2-bucket/index/yuanmou-slide-index.db?X-Amz-Signature=mock_r2_sig_db`,
        })
      );
      return;
    }
    if (req.method === "POST" && u.pathname === "/v1/assets/presign") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          filename: "5012_cloud_r2.pptx",
          sha256: samplePptxSha,
          bytes: samplePptxBuf.length,
          r2PresignedUrl: `${serverBaseUrl}/r2-bucket/templates/5012.pptx?X-Amz-Signature=mock_r2_sig_5012`,
        })
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const port = mockServer.address().port;
  serverBaseUrl = `http://127.0.0.1:${port}`;

  try {
    const cloudCacheDir = path.join(tmpDir, "cache_cloud_r2_test");

    const autoV2 = await resolveActiveSourceProvider({
      apiBaseUrl: `${serverBaseUrl}/v1`,
      apiKey: "ym_live_test_v2_token",
      r2PublicCdnUrl: `${serverBaseUrl}/cdn`,
      cacheDir: cloudCacheDir,
    });
    assert.equal(autoV2.mode, "yuanmou-cloud", "Expected auto-router to prioritize yuanmou-cloud when apiKey is valid");

    const sync1 = await autoV2.provider.syncSlideIndex();
    assert.equal(sync1.synced, true);
    assert.equal(sync1.cached, false);
    assert.equal(sync1.sha256, sampleDbSha);

    // Second sync hits HTTP 304 ETag cache!
    const sync2 = await autoV2.provider.syncSlideIndex();
    assert.equal(sync2.cached, true);

    // Slot-fingerprint SQLite search over R2-synced `yuanmou-slide-index.db`
    const hits = await autoV2.provider.searchSlides({ purpose: "persona", minImages: 2 });
    assert.equal(hits.length, 1);
    assert.equal(hits[0].sku, "5012");
    assert.equal(hits[0].previewUrl, `${serverBaseUrl}/cdn/previews/5012_s10.png`);

    // Presigned R2 `.pptx` download + second-call local SHA-256 cache hit
    const dl1 = await autoV2.provider.fetchAsset({ kind: "pptx", sku: "5012" });
    assert.equal(dl1.cached, false);
    assert.equal(dl1.sha256, samplePptxSha);
    const dl2 = await autoV2.provider.fetchAsset({ kind: "pptx", sku: "5012", sha256: samplePptxSha });
    assert.equal(dl2.cached, true);

    console.log("  [PASS] yuanmou-cloud V2 (API + Cloudflare R2 presigned download + 304 ETag + SQLite search) verified!");
  } finally {
    mockServer.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  // A4: Custom 3rd-party Provider extension registration
  class CustomEnterpriseProvider extends SlideSourceProvider {
    constructor(opts) {
      super("custom-s3", "Enterprise S3 Vault", opts);
    }
    async checkAuth() {
      return { authenticated: true, tier: "enterprise" };
    }
  }
  registerSourceProvider("custom-s3", CustomEnterpriseProvider);
  const customResolved = await resolveActiveSourceProvider({ provider: "custom-s3" });
  assert.equal(customResolved.auth.tier, "enterprise");
  console.log("  [PASS] Custom provider registration (`registerSourceProvider`) verified!");
}

// ============================================================================
// 2. Test Milestone M3: 5-Gate Atomic Finalizer (`finalizeDeck`)
// ============================================================================
async function testM3Finalizer() {
  console.log("\n=== [B] Verifying Milestone M3 5-Gate Atomic Finalizer (`finalizeDeck`) ===");

  const publishedDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_m3_finalized_"));

  // Build a fresh self-contained 2-slide deck (native shapes + embedded .xlsx chart + native <a:tbl> with verified sum) so `npm run test:m3` works on any clean git clone.
  const cleanDeck = Presentation.create({ title: "M3 Clean Verification Deck" });
  const s1 = cleanDeck.slides.add();
  s1.shapes.add({
    name: "slide1-title",
    position: { left: 60, top: 40, width: 1160, height: 54 },
    text: "全时段曝光与转化呈双峰结构，晚间档期贡献主要增量",
    textStyle: { fontSize: 24, bold: true, color: "#1E293B" },
  });
  s1.charts.add({
    position: { left: 60, top: 120, width: 560, height: 480 },
    type: "bar",
    title: "季度渠道新增对比",
    categories: ["Q1", "Q2", "Q3", "Q4"],
    series: [
      { name: "内容种草", values: [120, 165, 210, 260], color: "#2563EB" },
      { name: "搜索承接", values: [85, 110, 140, 175], color: "#0EA5E9" },
    ],
  });
  s1.tables.add({
    position: { left: 650, top: 140, width: 570, height: 260 },
    columnWidths: [fixed(210), fr(1), fr(1)],
    rows: [
      [
        { text: "投放阶段", fill: "#1E293B", textStyle: { color: "#FFFFFF", bold: true, fontSize: 13 } },
        { text: "预算(万)", fill: "#1E293B", textStyle: { color: "#FFFFFF", bold: true, fontSize: 13 } },
        { text: "占比", fill: "#1E293B", textStyle: { color: "#FFFFFF", bold: true, fontSize: 13 } },
      ],
      ["蓄水种草", "120", "40%"],
      ["大促转化", "180", "60%"],
      ["合计", "300", "100%"],
    ],
  });
  const cleanOutPath = path.join(publishedDir, "clean_verified.pptx");
  const cleanRes = await finalizeDeck({
    deck: cleanDeck,
    outputPath: cleanOutPath,
    antiSlop: "fail",
  });
  assert.equal(cleanRes.validation.passed, true);
  console.log(
    `  [PASS] All 5 gates green -> published ${path.basename(cleanOutPath)} (${cleanRes.bytes} bytes, sha256=${cleanRes.sha256.slice(0, 12)}...)`
  );

  // Verify `.validation.json` receipts were isolated inside `.yuanmou-finalizer/` and NOT mixed into `publishedDir` top-level `.pptx` deliverables!
  const topFiles = await fs.readdir(publishedDir);
  assert.equal(topFiles.some((f) => f.endsWith(".validation.json")), false);
  const receipts = await fs.readdir(path.join(publishedDir, ".yuanmou-finalizer"));
  assert.equal(receipts.length, 1);
  console.log(`  [PASS] Isolated validation receipts verified (${receipts.length} receipt in .yuanmou-finalizer/)`);

  // --- Negative Defect Interception Tests Across All 5 Gates ---
  // Sabotage Test 1: Gate 2 (OOB + Collision) + Gate 4 (Overflow + AI Slop) + Gate 3 (Missing Font) + Gate 5 (Bad Table Sum)
  const badDeck = Presentation.create({ title: "Sabotaged Deck" });
  const sl = badDeck.slides.add();

  // OOB textbox
  sl.shapes.add({
    name: "oob-box",
    position: { left: 1160, top: 40, width: 260, height: 50 },
    text: "越出画布右边界的违规文本框",
  });

  // Two colliding textboxes
  sl.shapes.add({
    name: "collide-A",
    position: { left: 80, top: 120, width: 260, height: 60 },
    text: "第一段核心业务结论文字内容",
  });
  sl.shapes.add({
    name: "collide-B",
    position: { left: 100, top: 130, width: 260, height: 60 },
    text: "第二段直接撞车重叠的文字框",
  });

  // Overflow + AI-Slop + Missing Font
  sl.shapes.add({
    name: "slop-and-overflow",
    geometry: "rect",
    position: { left: 80, top: 240, width: 180, height: 36 },
    text: "这不是传统卖货，而是通过生态闭环打出组合拳全面赋能品牌开启新篇章的超长溢出文案测试段落！",
    textStyle: { fontFamily: "NonExistentMartianFont2099", fontSize: 20 },
  });

  // Table with wrong arithmetic total (`35% + 50% + 15% = 100%`, declared `88%`!)
  sl.tables.add({
    position: { left: 80, top: 340, width: 520, height: 180 },
    totalRow: true,
    values: [
      ["渠道", "预算占比", "目标ROI"],
      ["小红书种草", "35%", "4.2x"],
      ["抖音直播", "50%", "4.8x"],
      ["私域社群", "15%", "3.1x"],
      ["合计", "88%", "4.3x"],
    ],
  });

  // Chart whose workbook will be desynced + `<c:dLbls>` element order sabotaged for Gate 1 & Gate 5!
  sl.charts.add("column", {
    title: "Chart Title",
    position: { left: 660, top: 240, width: 500, height: 280 },
    categories: ["Q1", "Q2"],
    series: [{ name: "营收", values: [100, 200] }],
  });

  const rawBadBuf = (await (await import("../../packages/pptx-kit/index.mjs")).PresentationFile.exportPptx(badDeck)).bytes;
  // Inject a Gate 1 `<c:dLbls>` order violation (`<c:txPr>` AFTER `<c:showVal>`) & workbook value mismatch (`999` vs `100`)
  const zMap = readZipBuffer(rawBadBuf);
  let chart1Xml = zMap.get("ppt/charts/chart1.xml").toString("utf8");
  chart1Xml = chart1Xml.replace(
    /<c:dLbls>[\s\S]*?<\/c:dLbls>/,
    `<c:dLbls><c:showVal val="1"/><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr/></a:p></c:txPr></c:dLbls>`
  );
  chart1Xml = chart1Xml.replace("<c:v>100</c:v>", "<c:v>999</c:v>");
  zMap.set("ppt/charts/chart1.xml", Buffer.from(chart1Xml, "utf8"));
  const sabotagedBuf = buildZipBuffer([...zMap.entries()].map(([name, data]) => ({ name, data })));

  const badReport = await validateDeckBuffer(sabotagedBuf, {
    antiSlop: "fail",
    fontPolicy: "strict",
  });
  assert.equal(badReport.passed, false);
  assert.equal(badReport.gates.package_integrity, "fail");
  assert.equal(badReport.gates.layout_geometry, "fail");
  assert.equal(badReport.gates.font_availability, "fail");
  assert.equal(badReport.gates.text_overflow, "fail");
  assert.equal(badReport.gates.anti_slop, "fail");
  assert.equal(badReport.gates.data_evidence, "fail");
  assert.equal(
    badReport.passed,
    Object.values(badReport.gates).every((v) => v === "pass"),
    "report.passed must strictly match all report.gates entries"
  );

  const codes = new Set(badReport.issues.map((i) => i.code));
  for (const expectedCode of [
    "ooxml_element_order_violation",
    "element_out_of_bounds",
    "text_box_collision",
    "vertical_text_overflow",
    "slop_not_x_but_y_zh",
    "slop_jargon_funeng",
    "unverified_system_font",
    "placeholder_chart_title",
    "chart_workbook_cache_desync",
    "table_total_arithmetic_mismatch",
  ]) {
    assert.ok(codes.has(expectedCode), `Expected finalizer to catch ${expectedCode}`);
  }

  // Ensure `finalizeDeck` refuses to write `blocked.pptx`!
  const blockedOut = path.join(publishedDir, "blocked_should_not_exist.pptx");
  await assert.rejects(
    () => finalizeDeck({ deck: sabotagedBuf, outputPath: blockedOut, antiSlop: "fail", fontPolicy: "strict" }),
    /finalizeDeck blocked delivery/
  );
  const blockedExists = await fs.stat(blockedOut).then(() => true, () => false);
  assert.equal(blockedExists, false, "Blocked deck must NEVER be written to outputPath");

  // Verify `Presentation.toPptxBuffer()`, numeric `fontSize` = pt (explicit `"24px"` = 18pt), and flat run styles
  const unitDeck = Presentation.create({ title: "Unit & Flat Run Test" });
  const us = unitDeck.slides.add({ background: "#FFFFFF" });
  us.shapes.add({
    name: "unit-check",
    position: { left: 64, top: 60, width: 960, height: 80 },
    text: [
      {
        runs: [
          { text: "标题三十二磅 ", bold: true, fontSize: 32, color: "#C82829" },
          { text: "正文十四磅 ", fontSize: 14, color: "#1E293B" },
          { text: "显式二十四像素", fontSize: "24px", color: "#334155" },
        ],
      },
    ],
  });
  const unitBuf = unitDeck.toPptxBuffer();
  const unitXml = readZipBuffer(unitBuf).get("ppt/slides/slide1.xml").toString("utf8");
  assert.ok(unitXml.includes('sz="3200"') && unitXml.includes('b="1"') && unitXml.includes('val="C82829"'));
  assert.ok(unitXml.includes('sz="1400"'));
  assert.ok(unitXml.includes('sz="1800"'));

  // Verify tiny body & table font size gates (<9pt fail, 9-11.9pt warn)
  const tinyWarnDeck = Presentation.create({ title: "Tiny Warn Deck" });
  const tws = tinyWarnDeck.slides.add({ background: "#FFFFFF" });
  tws.shapes.add({
    name: "body-10pt",
    position: { left: 64, top: 120, width: 600, height: 60 },
    text: "这是一段十磅字号的正文内容，应当触发告警而不直接阻断。",
    textStyle: { fontSize: 10, color: "#1E293B" },
  });
  tws.tables.add({
    position: { left: 64, top: 220, width: 600, height: 140 },
    bodyTextStyle: { fontSize: 10.5 },
    values: [["指标", "数值"], ["转化率", "3.8%"]],
  });
  const warnReport = await validateDeckBuffer(tinyWarnDeck.toPptxBuffer(), { antiSlop: "fail" });
  assert.equal(warnReport.passed, true, "10-10.5pt text should warn, not hard fail");
  assert.ok(warnReport.issues.some((i) => i.code === "tiny_body_font_size" && i.severity === "warn"));
  assert.ok(warnReport.issues.some((i) => i.code === "tiny_table_font_size" && i.severity === "warn"));

  const tinyFailDeck = Presentation.create({ title: "Tiny Fail Deck" });
  const tfs = tinyFailDeck.slides.add({ background: "#FFFFFF" });
  tfs.shapes.add({
    name: "body-8pt",
    position: { left: 64, top: 120, width: 600, height: 60 },
    text: "这是一段八磅超小字号的正文内容，投影不可读必须阻断。",
    textStyle: { fontSize: 8, color: "#1E293B" },
  });
  tfs.tables.add({
    position: { left: 64, top: 220, width: 600, height: 140 },
    bodyTextStyle: { fontSize: 8 },
    values: [["指标", "数值"], ["转化率", "3.8%"]],
  });
  const failReport = await validateDeckBuffer(tinyFailDeck.toPptxBuffer(), { antiSlop: "fail" });
  assert.equal(failReport.passed, false, "<9pt text must hard fail");
  assert.ok(failReport.issues.some((i) => i.code === "tiny_body_font_size" && i.severity === "fail"));
  assert.ok(failReport.issues.some((i) => i.code === "tiny_table_font_size" && i.severity === "fail"));
  // Verify single-arg `charts.add({ type, ... })` + `series.color` + flat `left/top/width/height` on shapes & images + flat `text: { text, bold, fontSize, color }`
  const ergDeck = Presentation.create({ title: "API Ergonomics Test" });
  const es = ergDeck.slides.add({ background: "#FFFFFF" });
  es.shapes.add({
    name: "flat-pos-shape",
    left: 80,
    top: 90,
    width: 360,
    height: 60,
    text: { text: "平层坐标与对象样式验证", bold: true, fontSize: 18, color: "#0F3A7D" },
  });
  es.charts.add({
    left: 80,
    top: 200,
    width: 520,
    height: 320,
    type: "bar",
    title: "单参数图表验证",
    categories: ["Q1", "Q2"],
    series: [{ name: "营收", values: [120, 240], color: "#2563EB" }],
  });
  const ergZip = readZipBuffer(ergDeck.toPptxBuffer());
  const ergSlideXml = ergZip.get("ppt/slides/slide1.xml").toString("utf8");
  const ergChartXml = ergZip.get("ppt/charts/chart1.xml").toString("utf8");
  assert.ok(ergSlideXml.includes(`x="${80 * 9525}"`) && ergSlideXml.includes(`y="${90 * 9525}"`), "Shape flat left/top failed");
  assert.ok(ergSlideXml.includes('sz="1800"') && ergSlideXml.includes('b="1"') && ergSlideXml.includes('val="0F3A7D"'), "Shape flat text object style failed");
  assert.ok(ergChartXml.includes("单参数图表验证") && ergChartXml.includes("2563EB") && ergChartXml.includes("<c:v>240</c:v>"), "Single-arg charts.add or series.color failed");

  // Verify `"donut"` chart alias + `ImportedPresentation.save()` + Channel A connector & `text.set(makeBulletList(...))` + overwrite-twice `finalizeDeck`
  es.charts.add("donut", {
    left: 640,
    top: 200,
    width: 480,
    height: 320,
    title: "环形占比",
    categories: ["A", "B"],
    series: [{ name: "份额", values: [60, 40] }],
  });
  const donutZip = readZipBuffer(ergDeck.toPptxBuffer());
  assert.ok(donutZip.get("ppt/charts/chart2.xml").toString("utf8").includes("<c:doughnutChart>"), '"donut" alias did not map to <c:doughnutChart>');

  const impTestPath = path.join(publishedDir, "imp_parity.pptx");
  await ergDeck.save(impTestPath);
  const impLoaded = await Presentation.load(impTestPath);
  const impSlide = impLoaded.slides.getItem(0);
  const targetShape = impSlide.shapes.items.find((x) => x.name === "flat-pos-shape");
  targetShape.text.set([{ runs: [{ text: "第一行" }] }, { runs: [{ text: "第二行" }] }]);
  assert.ok(!targetShape.text.toPlainString().includes("[object Object]"), "Channel A text.set produced [object Object]");
  const boxB = impSlide.shapes.add({ name: "box-b", left: 80, top: 560, width: 200, height: 48, text: "节点B" });
  const conn = impSlide.shapes.add({ geometry: "connector", kind: "straight", from: "flat-pos-shape", to: boxB.id });
  assert.equal(conn.kind, "connector");
  await impLoaded.save(impTestPath); // ImportedPresentation.save() overwrite!
  await finalizeDeck({ candidatePptxPath: impTestPath, outputPath: cleanOutPath, antiSlop: "fail" }); // Overwrite existing cleanOutPath!

  console.log("  [PASS] Unit consistency (pt/px), flat run/text styles, flat coords, single-arg/donut charts, Channel A parity, Presentation/ImportedPresentation.save(), and tiny font gates verified!");

  console.log(
    `  [PASS] Negative sabotage test caught all ${codes.size} defect types across all 5 gates & blocked atomic publish!`
  );
  await fs.rm(publishedDir, { recursive: true, force: true });
}

async function testSkillUpdater() {
  console.log("=== [3/3] Testing China-Direct Version Check & SHA-256 Incremental Self-Update ===");
  assert.equal(compareSemver("0.1.3", "0.1.2"), 1);
  assert.equal(compareSemver("v0.1.3", "0.1.3"), 0);
  assert.equal(compareSemver("0.1.2", "0.2.0"), -1);

  const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, "package.json"), "utf8"));
  const repoManifest = JSON.parse(
    await fs.readFile(path.join(REPO_ROOT, "skills", "yuanmou-ppt", "skill-manifest.json"), "utf8")
  );
  assert.equal(KIT_VERSION, pkg.version, "KIT_VERSION must match package.json.version");
  assert.equal(repoManifest.version, pkg.version, "skill-manifest.json version must match package.json.version");
  assert.ok(Object.keys(repoManifest.files).length >= 25, "skill-manifest.json must index all skill files");

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ym_updater_test_"));
  const pluginDir = path.join(tmpRoot, "plugin");
  const mockSkillDir = path.join(pluginDir, "skills", "yuanmou-ppt");
  const cacheDir = path.join(tmpRoot, "cache");
  await fs.mkdir(path.join(mockSkillDir, "scripts"), { recursive: true });
  await fs.writeFile(path.join(pluginDir, "plugin.json"), JSON.stringify({ name: "yuanmou-ppt", version: "0.1.0" }));
  await fs.writeFile(path.join(mockSkillDir, "SKILL.md"), "---\nname: yuanmou-ppt\nversion: 0.1.0\n---\nOld skill\n");
  await fs.writeFile(path.join(mockSkillDir, "scripts", "legacy.mjs"), "// obsolete file\n");
  await fs.writeFile(
    path.join(mockSkillDir, "skill-manifest.json"),
    JSON.stringify({
      name: "yuanmou-ppt",
      version: "0.1.0",
      files: {
        "SKILL.md": sha256(Buffer.from("---\nname: yuanmou-ppt\nversion: 0.1.0\n---\nOld skill\n")),
        "scripts/legacy.mjs": sha256(Buffer.from("// obsolete file\n")),
      },
    })
  );

  const newSkillMd = Buffer.from("---\nname: yuanmou-ppt\nversion: 9.9.9\n---\nUpdated skill content!\n");
  const newToolMjs = Buffer.from("export const NEW_FEATURE = true;\n");
  let tamperMode = false;

  const remoteManifest = {
    name: "yuanmou-ppt",
    version: "9.9.9",
    highlights: "单元测试增量热更新验证",
    files: {
      "SKILL.md": sha256(newSkillMd),
      "scripts/new_tool.mjs": sha256(newToolMjs),
    },
  };

  const server = http.createServer((req, res) => {
    const u = req.url.split("?")[0];
    if (u.endsWith("/skills/yuanmou-ppt/skill-manifest.json")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(remoteManifest));
      return;
    }
    if (u.endsWith("/skills/yuanmou-ppt/SKILL.md")) {
      res.writeHead(200, { "Content-Type": "text/markdown" });
      res.end(tamperMode ? Buffer.from("TAMPERED CORRUPT CONTENT") : newSkillMd);
      return;
    }
    if (u.endsWith("/skills/yuanmou-ppt/scripts/new_tool.mjs")) {
      res.writeHead(200, { "Content-Type": "text/javascript" });
      res.end(newToolMjs);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const mirrorUrl = `http://127.0.0.1:${port}`;

  try {
    // 1) Passive check + 24h local cache hit
    const chk1 = await checkSkillUpdate({
      currentVersion: "0.1.0",
      skillDir: mockSkillDir,
      cacheDir,
      baseUrlOverride: mirrorUrl,
    });
    assert.equal(chk1.available, true);
    assert.equal(chk1.latestVersion, "9.9.9");

    const chkCached = await checkSkillUpdate({
      currentVersion: "0.1.0",
      skillDir: mockSkillDir,
      cacheDir,
      baseUrlOverride: "http://127.0.0.1:1", // unreachable port proves 24h cache is used!
    });
    assert.equal(chkCached.available, true);
    assert.equal(chkCached.source, "local-cache");

    // 2) Dry run leaves disk untouched
    const dry = await selfUpdateSkill({
      skillDir: mockSkillDir,
      currentVersion: "0.1.0",
      dryRun: true,
      cacheDir,
      baseUrlOverride: mirrorUrl,
    });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.willUpdateCount, 2);
    assert.deepEqual(dry.willRemoveFiles, ["scripts/legacy.mjs"]);

    // 3) SHA-256 tamper rejection leaves existing installation 100% untouched
    tamperMode = true;
    await assert.rejects(
      () =>
        selfUpdateSkill({
          skillDir: mockSkillDir,
          currentVersion: "0.1.0",
          cacheDir,
          baseUrlOverride: mirrorUrl,
        }),
      /SHA-256 mismatch/
    );
    const untouchedMd = await fs.readFile(path.join(mockSkillDir, "SKILL.md"), "utf8");
    assert.ok(untouchedMd.includes("Old skill"), "Tampered update must never overwrite local files");

    // 4) Clean verified incremental update + obsolete file cleanup + colocated plugin.json sync
    tamperMode = false;
    const upd = await selfUpdateSkill({
      skillDir: mockSkillDir,
      currentVersion: "0.1.0",
      cacheDir,
      baseUrlOverride: mirrorUrl,
    });
    assert.equal(upd.ok, true);
    assert.equal(upd.updated, true);
    assert.equal(upd.toVersion, "9.9.9");
    assert.equal((await fs.readFile(path.join(mockSkillDir, "SKILL.md"), "utf8")).includes("Updated skill content!"), true);
    assert.equal(await fs.stat(path.join(mockSkillDir, "scripts", "new_tool.mjs")).then(() => true, () => false), true);
    assert.equal(await fs.stat(path.join(mockSkillDir, "scripts", "legacy.mjs")).then(() => true, () => false), false);
    const updatedPlugin = JSON.parse(await fs.readFile(path.join(pluginDir, "plugin.json"), "utf8"));
    assert.equal(updatedPlugin.version, "9.9.9");

    // 5) User's own Git project repo (`<user-app>/.git` + `<user-app>/skills/yuanmou-ppt`) must NOT be misidentified as `yuanmou-ppt-skill`!
    const userAppRoot = path.join(tmpRoot, "user-company-app");
    const userAppSkill = path.join(userAppRoot, "skills", "yuanmou-ppt");
    await fs.mkdir(path.join(userAppRoot, ".git"), { recursive: true });
    await fs.writeFile(path.join(userAppRoot, "package.json"), JSON.stringify({ name: "my-company-webapp", version: "1.0.0" }));
    await fs.mkdir(userAppSkill, { recursive: true });
    await fs.writeFile(path.join(userAppSkill, "SKILL.md"), "---\nname: yuanmou-ppt\nversion: 0.1.0\n---\nOld\n");
    const userAppUpd = await selfUpdateSkill({
      skillDir: userAppSkill,
      currentVersion: "0.1.0",
      cacheDir,
      baseUrlOverride: mirrorUrl,
      testGitRepoCheck: true,
    });
    assert.equal(userAppUpd.ok, true);
    assert.equal(userAppUpd.method, "cdn-incremental");
    assert.equal(userAppUpd.toVersion, "9.9.9");

    // 6) Multi-round China Git-clone CDN fallback (`git pull` blocked -> Round 1 CDN sync -> Round 2 CDN sync succeeds -> manual edit protected!)
    const cloneRoot = path.join(tmpRoot, "china-git-clone");
    const cloneSkill = path.join(cloneRoot, "skills", "yuanmou-ppt");
    await fs.mkdir(cloneSkill, { recursive: true });
    await fs.writeFile(path.join(cloneRoot, "package.json"), JSON.stringify({ name: "@yuanmou/pptx-kit", version: "0.1.0" }));
    await fs.writeFile(path.join(cloneSkill, "SKILL.md"), "---\nname: yuanmou-ppt\nversion: 0.1.0\n---\nInit\n");
    spawnSync("git", ["init"], { cwd: cloneRoot });
    spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: cloneRoot });
    spawnSync("git", ["config", "user.name", "Test"], { cwd: cloneRoot });
    spawnSync("git", ["remote", "add", "origin", "http://127.0.0.1:1/unreachable.git"], { cwd: cloneRoot });
    spawnSync("git", ["add", "-A"], { cwd: cloneRoot });
    spawnSync("git", ["commit", "-m", "init"], { cwd: cloneRoot });

    // Round 1: `git pull` fails -> falls back to CDN sync (`9.9.9`)
    const r1 = await selfUpdateSkill({
      skillDir: cloneSkill,
      currentVersion: "0.1.0",
      cacheDir,
      baseUrlOverride: mirrorUrl,
      testGitRepoCheck: true,
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.method, "cdn-incremental");

    // Round 2: Remote advances to `10.0.0` -> even though git worktree has Round 1's CDN files, `isDirtyOnlyFromPriorCdnSync` allows Round 2!
    remoteManifest.version = "10.0.0";
    const r2 = await selfUpdateSkill({
      skillDir: cloneSkill,
      currentVersion: "9.9.9",
      cacheDir,
      baseUrlOverride: mirrorUrl,
      testGitRepoCheck: true,
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.toVersion, "10.0.0");

    // Round 3: Developer manually edits `SKILL.md` -> MUST block with `dirty_git_worktree`!
    await fs.appendFile(path.join(cloneSkill, "SKILL.md"), "\n// developer local uncommitted edit\n");
    const r3 = await selfUpdateSkill({
      skillDir: cloneSkill,
      currentVersion: "10.0.0",
      cacheDir,
      baseUrlOverride: mirrorUrl,
      testGitRepoCheck: true,
    });
    assert.equal(r3.ok, false);
    assert.equal(r3.reason, "dirty_git_worktree");

    console.log("  [PASS] Passive 24h cached update check, dry-run, SHA-256 tamper rejection, user-repo isolation & multi-round China git-clone fallback verified!");
  } finally {
    server.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
}

async function testBrushMaskAndTypographyUpgrades() {
  console.log("=== [4/4] Testing v0.1.6 Brush Angle/Multi-Stroke/RefCrop, Typography pt Spacing & Hollow Frame Exemption ===");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_v016_test_"));
  try {
    // 1) PNG encode <-> decode lossless round-trip + true pixel-space diagonal angle on wide 1280x460 canvas
    const bandRes = await createBrushPng({ preset: "ink-band", width: 640, height: 230, angle: -15, color: "#1E293B" });
    const decBand = decodePngToRgba(bandRes.buffer);
    assert.equal(decBand.width, 640);
    assert.equal(decBand.height, 230);
    // Left half centroid Y vs Right half centroid Y must reflect negative upward slope (-15 deg)!
    let leftY = 0, leftN = 0, rightY = 0, rightN = 0;
    for (let y = 0; y < 230; y++) {
      for (let x = 0; x < 640; x++) {
        const a = decBand.rgba[(y * 640 + x) * 4 + 3];
        if (a > 128) {
          if (x < 240) { leftY += y; leftN++; }
          else if (x > 400) { rightY += y; rightN++; }
        }
      }
    }
    const slope = (rightY / rightN - leftY / leftN) / (520 - 120);
    assert.ok(slope < -0.15, `Expected clear upward diagonal slope on wide canvas, got ${slope.toFixed(3)}`);

    // 2) Pure-Node applyAlphaMaskToImage: multi-stroke + 1280x720 refCrop + stray island pruning
    const srcRgba = new Uint8Array(200 * 200 * 4);
    for (let i = 0; i < 200 * 200; i++) {
      srcRgba[i * 4] = 30; srcRgba[i * 4 + 1] = 80; srcRgba[i * 4 + 2] = 180; srcRgba[i * 4 + 3] = 255;
    }
    const srcPngPath = path.join(tmpDir, "src.png");
    await fs.writeFile(srcPngPath, encodeRgbaPng(200, 200, srcRgba));

    // Create a 2560x1440 (2x Retina of 1280x720!) white ref slide with a main dark diamond at (200..400, 200..400 in 1280x720)
    // AND a small disconnected stray caption block at (260..320, 440..452 in 1280x720)
    const rw = 2560, rh = 1440;
    const refRgba = new Uint8Array(rw * rh * 4).fill(255);
    for (let y = 420; y < 780; y++) {
      for (let x = 420; x < 780; x++) {
        if (Math.abs(x - 600) + Math.abs(y - 600) <= 150) {
          const off = (y * rw + x) * 4;
          refRgba[off] = 20; refRgba[off + 1] = 20; refRgba[off + 2] = 20;
        }
      }
    }
    // Stray disconnected caption island near bottom of crop
    for (let y = 880; y < 900; y++) {
      for (let x = 560; x < 640; x++) {
        const off = (y * rw + x) * 4;
        refRgba[off] = 20; refRgba[off + 1] = 20; refRgba[off + 2] = 20;
      }
    }
    const refPngPath = path.join(tmpDir, "ref_retina.png");
    await fs.writeFile(refPngPath, encodeRgbaPng(rw, rh, refRgba));

    const maskedOut = path.join(tmpDir, "masked_ref.png");
    const mRes = await applyAlphaMaskToImage({
      imagePath: srcPngPath,
      refMaskPath: refPngPath,
      refCrop: [180, 180, 240, 285], // 1280x720 canvas coords!
      width: 240,
      height: 285,
      outPath: maskedOut,
    });
    assert.equal(mRes.ok, true);
    assert.equal(mRes.bleedWarning, false);
    const decMasked = decodePngToRgba(await fs.readFile(maskedOut));
    // Center of diamond (~120, 120) must be opaque; bottom stray island (~120, 265) must be pruned transparent!
    assert.ok(decMasked.rgba[(120 * 240 + 120) * 4 + 3] > 240, "Main silhouette center should be opaque");
    assert.equal(decMasked.rgba[(265 * 240 + 120) * 4 + 3], 0, "Disconnected stray caption island must be auto-pruned");

    // 3) `spaceBefore / spaceAfter` in `pt`, `lineSpacing > 6` in `pt`, hollow frame exemption & top-level `finalizeDeck` fields
    const d = Presentation.create({ title: "v0.1.6 Verification" });
    const s = d.slides.add({ background: "#0F172A" });
    s.shapes.add({ name: "外白框", geometry: "rect", position: { left: 64, top: 120, width: 1152, height: 460 }, fill: "none", line: { fill: "#FFFFFF", width: 8 } });
    s.shapes.add({ name: "左上引子", geometry: "textbox", position: { left: 120, top: 168, width: 400, height: 36 }, text: "How about your living room?", textStyle: { fontSize: 15, color: "#E2E8F0" } });
    s.shapes.add({
      name: "主标题",
      geometry: "textbox",
      position: { left: 120, top: 230, width: 1040, height: 280 },
      text: [
        { runs: [{ text: "第一行大字", fontSize: 56, bold: true, color: "#FFFFFF" }], spaceAfter: 12, lineSpacing: 64 },
        { runs: [{ text: "第二行大字", fontSize: 56, bold: true, color: "#FFFFFF" }] },
      ],
      textStyle: { alignment: "center", spaceBefore: 6 },
    });
    const slideXml = readZipBuffer(d.toPptxBuffer()).get("ppt/slides/slide1.xml").toString("utf8");
    assert.ok(slideXml.includes('<a:spcAft><a:spcPts val="1200"/></a:spcAft>'), "spaceAfter: 12 must map to 1200 (12pt)");
    assert.ok(slideXml.includes('<a:spcBef><a:spcPts val="600"/></a:spcBef>'), "textStyle.spaceBefore: 6 must map to 600 (6pt)");
    assert.ok(slideXml.includes('<a:lnSpc><a:spcPts val="6400"/></a:lnSpc>'), "lineSpacing: 64 (>6) must map to 64pt spcPts");

    const finOut = path.join(tmpDir, "fin.pptx");
    const fin = await finalizeDeck({ deck: d, outputPath: finOut, antiSlop: "fail" });
    assert.equal(fin.ok, true);
    assert.equal(fin.passed, true);
    assert.ok(Array.isArray(fin.issues) && Array.isArray(fin.warnings));
    assert.ok(!fin.issues.some((i) => i.code === "nested_textbox_in_shape"), "Hollow outer frame must not trigger nested_textbox_in_shape");

    console.log("  [PASS] True pixel-angle brush, multi-stroke/refCrop stray-island pruning, pt paragraph spacing, hollow-frame exemption & finalizeDeck top-level fields verified!");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

// ============================================================================
// 5. Test Selection Engine 2.0 (`ortho_v3` 5-field + Snapshot Speed + CLI)
// ============================================================================
async function testSelectionEngine2() {
  console.log("=== [E] Verifying Selection Engine 2.0 (ortho_v3, Speed, Auto-Pick, Blueprint, 15KB Board) ===");

  // E1: Alias normalization (zero fragile title regex; clean explicit alias mapping)
  assert.equal(ORTHO_ARCHETYPES.length, 16);
  assert.equal(normalizeArchetype("信息屋"), "message_house");
  assert.equal(normalizeArchetype("Message House"), "message_house");
  assert.equal(normalizeArchetype("营销Timeline"), "swimlane_gantt");
  assert.equal(normalizeArchetype("活动流程"), "event_rundown");
  assert.equal(normalizeArchetype("消融实验"), "comparison_table");
  assert.equal(normalizeArchetype("未知乱写词"), "");
  assert.deepEqual(normalizePurposeTerms("活动策划"), ["执行策略", "资源介绍"]);
  assert.equal(normalizeCapacityTier("表格"), "tabular");
  assert.equal(normalizeCapacityTier("极简"), "headline");

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_sel2_"));
  try {
    const dbPath = path.join(tmpDir, "ppt-index-trial.db");
    const previewsDir = path.join(tmpDir, "previews");
    await fs.mkdir(previewsDir, { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        preview_file TEXT NOT NULL,
        page_status TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        page_type TEXT,
        layout TEXT,
        logic TEXT,
        local_graphics TEXT,
        visual_traits TEXT,
        background TEXT,
        stage_count INTEGER,
        full_screenshot_count INTEGER,
        composite_screenshot_count INTEGER,
        result_slots INTEGER,
        independent_results_area INTEGER,
        mature_case INTEGER,
        white_background INTEGER,
        complex_structure INTEGER,
        gradient_structure INTEGER,
        text_slots INTEGER,
        image_slots INTEGER,
        raw_layout TEXT,
        raw_visual TEXT,
        result_form TEXT,
        restore_note TEXT,
        diagram_family TEXT,
        diagram_labels TEXT,
        search_text TEXT NOT NULL,
        archetype TEXT,
        transferability TEXT,
        capacity_tier TEXT,
        aesthetic_tier INTEGER,
        tone_chrome TEXT
      );
    `);

    const ins = db.prepare(`
      INSERT INTO pages VALUES (
        ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?
      )
    `);

    const seedRows = [
      // 1) Universal S-tier Message House (even though from a marketing deck -> MUST pass crossDomain!)
      ["CP_mh_s", "CP_mh_s.png", "可核", "执行策略", "小红书品牌策略", "正文页", "上下分层", "递进", "屋顶支柱", "留白充足 现代高级", "白底", 3, 0, 0, 0, 0, 0, 1, 1, 0, 4, 0, "顶部核心主张屋顶+中部三支柱+底部RTB基座", "留白充足 层次清晰 现代", "无", "保持三支柱等宽", "hierarchy", "信息屋", "执行策略 小红书 信息屋 Message House 屋顶支柱", "message_house", "universal", "compact", 5, "light:frameless"],
      // 2) Scene-specific Xiaohongshu screenshot wall (MUST be isolated when crossDomain=true!)
      ["CP_xhs_wall", "CP_xhs_wall.png", "可核", "案例展示", "小红书种草笔记", "正文页", "六图网格", "并列", "手机截图", "高密度", "白底", null, 6, 1, 3, 1, 1, 1, 0, 0, 6, 6, "六篇小红书笔记手机截屏墙+右侧达人数据", "高密度 商业感", "量化实证指标", "手机框截屏", null, null, "案例展示 小红书 笔记截图 达人种草", "evidence_showcase", "scene_specific", "rich", 4, "light:bordered+logo"],
      // 3) Dark cinematic keynote hero (MUST win when tone=dark without white_background bias!)
      ["CP_dark_hero", "CP_dark_hero.png", "可核", "作品展示", "硬件发布会", "正文页", "居中主视觉", null, "引线标注", "暗黑极简 质感", "黑底", null, 0, 0, 0, 0, 0, 0, 0, 0, 2, 1, "纯黑底居中产品剖面主视觉+左右参数引线", "暗黑 极简 高级", "无", "保留深色微渐变", null, null, "发布会 暗黑 巨幕 产品剖面", "hero_statement", "adaptable", "headline", 5, "dark:frameless"],
      // 4) Dense operational Event Rundown table (MUST win under copyPolicy=preserve + tabular!)
      ["CP_rundown", "CP_rundown.png", "可核", "执行策略", "线下大会流程", "正文页", "明细表格", "递进", "表格", "整洁 清晰", "白底", 5, 0, 0, 0, 0, 0, 1, 0, 0, 8, 0, "五列活动精确时刻表：时段+环节+执行动作+负责人+道具", "整洁 专业", "无", "原生表格复刻", null, null, "活动流程 Rundown 时刻表 议程 分工", "event_rundown", "universal", "tabular", 5, "light:header_footer"],
      // 5) Watermarked / D-tier bad page (MUST be crushed even if keyword matches!)
      ["CP_bad_wm", "CP_bad_wm.png", "可核", "执行策略", "线下大会流程", "正文页", "明细表格", "递进", "表格", "水印 杂乱 拥挤", "白底", 5, 0, 0, 0, 0, 0, 1, 0, 0, 8, 0, "带水印杂乱活动时刻表", "水印 杂乱 Word式", "无", "", null, null, "活动流程 Rundown 时刻表 议程", "event_rundown", "universal", "tabular", 1, "light:bordered"],
      // 6) Academic comparison / ablation table
      ["CP_ablation", "CP_ablation.png", "可核", "洞察分析", "竞品参数对比", "正文页", "多维对比表", "对比", "表格", "极简 克制", "白底", null, 0, 0, 0, 0, 0, 1, 0, 0, 6, 0, "三线结构多模型指标对比表格+最优行浅蓝高亮", "极简 克制 层次清晰", "无", "三线表对齐", "comparison", "参数对比表", "对比表 参数 消融 实验 指标", "comparison_table", "universal", "tabular", 5, "light:frameless"],
      // 7) Swimlane Gantt timeline
      ["CP_gantt", "CP_gantt.png", "可核", "执行策略", "整合营销节奏", "正文页", "泳道甘特", "递进", "甘特条", "清晰 现代", "白底", 3, 0, 0, 0, 0, 0, 1, 1, 0, 6, 0, "横轴预热-爆发-延续三波段×纵轴四渠道泳道甘特图", "现代 清晰", "无", "波段条对齐", "timeline", "波段甘特图", "营销节奏 传播排期 甘特图 泳道", "swimlane_gantt", "universal", "tabular", 5, "light:frameless"],
      // 8-10) Identical layout clones to test Top-N layout diversity cap
      ["CP_clone_1", "CP_clone_1.png", "可核", "方法论", "策略框架", "正文页", "三列卡片", "并列", "卡片", "干净", "白底", 3, 0, 0, 0, 0, 0, 1, 0, 0, 4, 0, "三列等宽卡片A", "干净 现代", "无", "", null, null, "方法论 策略三列卡片", "editorial_freeform", "universal", "compact", 5, "light:frameless"],
      ["CP_clone_2", "CP_clone_2.png", "可核", "方法论", "策略框架", "正文页", "三列卡片", "并列", "卡片", "干净", "白底", 3, 0, 0, 0, 0, 0, 1, 0, 0, 4, 0, "三列等宽卡片B", "干净 现代", "无", "", null, null, "方法论 策略三列卡片", "editorial_freeform", "universal", "compact", 5, "light:frameless"],
      ["CP_clone_3", "CP_clone_3.png", "可核", "方法论", "策略框架", "正文页", "三列卡片", "并列", "卡片", "干净", "白底", 3, 0, 0, 0, 0, 0, 1, 0, 0, 4, 0, "三列等宽卡片C", "干净 现代", "无", "", null, null, "方法论 策略三列卡片", "editorial_freeform", "universal", "compact", 5, "light:frameless"],
      ["CP_alt_layout", "CP_alt_layout.png", "可核", "方法论", "策略框架", "正文页", "左总右分", "并列", "分割线", "干净", "白底", 3, 0, 0, 0, 0, 0, 1, 0, 0, 4, 0, "左侧核心论断+右侧三段细线要点", "干净 现代", "无", "", null, null, "方法论 策略左总右分", "editorial_freeform", "universal", "compact", 5, "light:frameless"],
    ];

    const tinyPng = encodeRgbaPng(16, 9, new Uint8Array(16 * 9 * 4).fill(200));
    for (const row of seedRows) {
      ins.run(...row);
      await fs.writeFile(path.join(previewsDir, row[1]), tinyPng);
    }
    // Add 300 filler rows to verify snapshot batch speed across 20 pages (<300ms)
    for (let i = 0; i < 300; i++) {
      ins.run(
        `CP_fill_${i}`, `CP_mh_s.png`, "可核", "洞察分析", "常规主题", "正文页",
        `布局${i % 7}`, "并列", "无", "常规", "白底", null, 0, 0, 0, 0, 0, 1, 0, 0, 4, 0,
        "常规图文页", "常规", "无", "", null, null, "常规 洞察", "editorial_freeform", "universal", "compact", 3, "light:frameless"
      );
    }
    db.close();
    clearSlideIndexCache();

    // E2: Cross-domain Message House borrows universal 4A skeleton even from Xiaohongshu deck, isolates scene_specific!
    const mhHits = await querySlideIndexDb(dbPath, {
      archetype: "信息屋",
      capacityTier: "compact",
      crossDomain: true,
      targetImages: 0,
      limit: 3,
      disableDefaultBlacklist: true,
    });
    assert.equal(mhHits[0].contentPageId, "CP_mh_s", "Universal Message House must rank #1 across industries");
    assert.ok(!mhHits.some((h) => h.contentPageId === "CP_xhs_wall"), "scene_specific screenshot wall must not enter crossDomain Top 3");

    // E3: Dark tone ranks dark keynote hero #1 (no hardcoded white_background bias)
    const darkHits = await querySlideIndexDb(dbPath, {
      archetype: "hero_statement",
      tone: "dark",
      crossDomain: true,
      limit: 3,
      disableDefaultBlacklist: true,
    });
    assert.equal(darkHits[0].contentPageId, "CP_dark_hero");

    // E4: copyPolicy=preserve + event_rundown ranks clean tabular rundown #1, crushes watermarked D-tier & headline
    const rundownHits = await querySlideIndexDb(dbPath, {
      archetype: "event_rundown",
      capacityTier: "tabular",
      copyPolicy: "preserve",
      crossDomain: true,
      hasTable: true,
      limit: 3,
      disableDefaultBlacklist: true,
    });
    assert.equal(rundownHits[0].contentPageId, "CP_rundown");
    assert.notEqual(rundownHits[0].capacityTier, "headline");
    assert.ok(rundownHits.every((h) => h.contentPageId !== "CP_bad_wm"), "D-tier watermark page must be demoted");

    // E5: Soft diagramFamily NEVER hard-zeros even when exact family missing
    const softDiagHits = await querySlideIndexDb(dbPath, {
      diagramFamily: "funnel",
      limit: 3,
      disableDefaultBlacklist: true,
    });
    assert.ok(softDiagHits.length > 0, "Soft diagramFamily must gracefully degrade instead of returning 0 rows");

    // E6: Stateless layout-signature diversity cap (at most 2 clones of `三列卡片|editorial_freeform`, pulling `CP_alt_layout` into Top 3)
    const divHits = await querySlideIndexDb(dbPath, {
      archetype: "editorial_freeform",
      purpose: "方法论",
      keywords: "策略",
      limit: 3,
      disableDefaultBlacklist: true,
    });
    const threeColCount = divHits.filter((h) => h.layoutSignature === "三列卡片|editorial_freeform").length;
    assert.ok(threeColCount <= 2, `Expected <=2 identical layout clones in Top 3, got ${threeColCount}`);
    assert.ok(divHits.some((h) => h.contentPageId === "CP_alt_layout"), "Diverse layout variant should surface into Top 3");

    // E7: Plain-text blacklist.txt excludes blocked IDs cleanly
    const blPath = path.join(tmpDir, "blacklist.txt");
    await fs.writeFile(blPath, "# bad slide\nCP_mh_s\n", "utf8");
    const afterBl = await querySlideIndexDb(dbPath, {
      archetype: "message_house",
      blacklistPath: blPath,
      limit: 3,
    });
    assert.ok(!afterBl.some((h) => h.contentPageId === "CP_mh_s"), "Blacklisted ID must be excluded");

    // E8: 20-page in-memory snapshot speed (<300ms!)
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) {
      await querySlideIndexDb(dbPath, {
        archetype: i % 2 === 0 ? "message_house" : "comparison_table",
        crossDomain: true,
        limit: 3,
        disableDefaultBlacklist: true,
      });
    }
    const batchMs = performance.now() - t0;
    assert.ok(batchMs < 300, `Expected 20-page snapshot batch <300ms, got ${batchMs.toFixed(1)}ms`);

    // E9: End-to-end provider_cli.mjs batch-search (`--auto-pick` + `deck_blueprint.json` + lightweight hardlink 15KB HTML board vs `--portable`)
    const planPath = path.join(tmpDir, "pages.json");
    await fs.writeFile(
      planPath,
      JSON.stringify({
        deck: { title: "Selection 2.0 E2E", deliveryMode: "reading", coverTone: "dark", bodyTone: "light", chromePolicy: "auto" },
        pages: [
          { pageId: "p1", pageBadge: "P1", pageTitle: "核心信息屋", archetype: "message_house", capacityTier: "compact", crossDomain: true },
          { pageId: "p2", pageBadge: "P2", pageTitle: "活动时刻表", archetype: "event_rundown", capacityTier: "tabular", copyPolicy: "preserve", crossDomain: true, hasTable: true },
          { pageId: "p3", pageBadge: "P3", pageTitle: "消融实验对比", archetype: "comparison_table", capacityTier: "tabular", crossDomain: true, hasTable: true },
        ],
      }),
      "utf8"
    );

    const cliPath = path.join(REPO_ROOT, "skills/yuanmou-ppt/scripts/provider_cli.mjs");
    const bpOut = path.join(tmpDir, "deck_blueprint.json");
    const boardLite = path.join(tmpDir, "selection_board.html");
    const boardPort = path.join(tmpDir, "selection_board_portable.html");

    const autoRes = spawnSync(
      process.execPath,
      [cliPath, "batch-search", "--provider", "local", "--plan", planPath, "--auto-pick", "--blueprint", bpOut, "--out", boardLite],
      { env: { ...process.env, YUANMOU_LOCAL_DIR: tmpDir, YUANMOU_OFFLINE: "1" }, encoding: "utf8" }
    );
    assert.equal(autoRes.status, 0, `provider_cli batch-search failed:\n${autoRes.stderr}`);
    const autoJson = JSON.parse(autoRes.stdout);
    assert.equal(autoJson.autoPick, true);
    assert.equal(autoJson.pages, 3);
    assert.equal(autoJson.sections[0].pickedContentPageId, "CP_mh_s");
    assert.equal(autoJson.sections[1].pickedContentPageId, "CP_rundown");
    assert.equal(autoJson.sections[2].pickedContentPageId, "CP_ablation");

    const bp = JSON.parse(await fs.readFile(bpOut, "utf8"));
    assert.equal(bp.schemaVersion, "deck_blueprint_v2");
    assert.equal(bp.pages.length, 3);
    assert.equal(bp.pages[1].copyPolicy, "preserve");
    assert.ok(bp.pages[0].chromeRules.L1_alwaysStrip.length >= 3);
    assert.ok(bp.pages[0].refPreviewPath && bp.pages[0].refPreviewPath.endsWith("CP_mh_s.png"));

    const liteHtml = await fs.readFile(boardLite, "utf8");
    assert.ok(liteHtml.includes("./selection_board_assets/"), "Default HTML board must use sibling hardlinked assets");
    assert.ok(!liteHtml.includes("data:image/png;base64,"), "Default HTML board must not bloat with base64");
    assert.ok(Buffer.byteLength(liteHtml, "utf8") < 40 * 1024, "Lightweight HTML board should stay compact (<40KB)");

    const portRes = spawnSync(
      process.execPath,
      [cliPath, "batch-search", "--provider", "local", "--plan", planPath, "--out", boardPort, "--portable"],
      { env: { ...process.env, YUANMOU_LOCAL_DIR: tmpDir, YUANMOU_OFFLINE: "1" }, encoding: "utf8" }
    );
    assert.equal(portRes.status, 0, `provider_cli --portable failed:\n${portRes.stderr}`);
    const portHtml = await fs.readFile(boardPort, "utf8");
    assert.ok(portHtml.includes("data:image/png;base64,"), "--portable board must inline base64 images");

    // E10: Ultra-fast deck-level filename search (`search-decks`) & single-deck outline (`deck-outline`)
    // 10a) Sanitized DB (no file_name / full_sha256) gracefully returns `{ supported: false }` without throwing
    const unsupDecks = await queryDecksByFilename(dbPath, { keywords: "发布会" });
    assert.equal(unsupDecks.supported, false);
    assert.equal(unsupDecks.count, 0);
    const unsupOutline = await queryDeckOutline(dbPath, { deck: "abc123456789" });
    assert.equal(unsupOutline.supported, false);
    const cliUnsup = spawnSync(
      process.execPath,
      [cliPath, "search-decks", "--provider", "local", "--keywords", "发布会"],
      { env: { ...process.env, YUANMOU_LOCAL_DIR: tmpDir, YUANMOU_OFFLINE: "1" }, encoding: "utf8" }
    );
    assert.equal(cliUnsup.status, 0, `CLI search-decks on sanitized DB should not crash:\n${cliUnsup.stderr}`);
    assert.equal(JSON.parse(cliUnsup.stdout).supported, false);

    // 10b) Full local index DB with `file_name` + `full_sha256` + `physical_page` (<50ms direct SQL)
    const fullDir = path.join(tmpDir, "full_local");
    const fullPrevDir = path.join(fullDir, "previews");
    await fs.mkdir(fullPrevDir, { recursive: true });
    const fullDbPath = path.join(fullDir, "ppt-index.db");
    const fdb = new DatabaseSync(fullDbPath);
    fdb.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT NOT NULL,
        file_name TEXT NOT NULL,
        physical_page INTEGER NOT NULL,
        page_type TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        raw_title TEXT,
        layout TEXT,
        raw_layout TEXT,
        preview_file TEXT,
        preview_path TEXT,
        archetype TEXT,
        transferability TEXT,
        capacity_tier TEXT,
        aesthetic_tier INTEGER,
        tone_chrome TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        result_slots INTEGER
      );
    `);
    const fins = fdb.prepare(`INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const fullSeed = [
      // Deck A: Dark flagship hardware Keynote (4 pages)
      ["CP_tv_1", "a1b2c3d4e5f600001111222233334444", "2026旗舰智能电视新品发布会Keynote.pptx", 1, "封面页", "作品展示", "硬件发布会", "光影重构视界", "暗黑居中", "全屏暗黑主视觉", "CP_tv_1.png", "previews/CP_tv_1.png", "hero_statement", "universal", "headline", 5, "dark:frameless", 1, 2, 0],
      ["CP_tv_2", "a1b2c3d4e5f600001111222233334444", "2026旗舰智能电视新品发布会Keynote.pptx", 2, "目录页", "作品展示", "硬件发布会", "三大核心突破", "三列目录", "暗黑三栏目录", "CP_tv_2.png", "previews/CP_tv_2.png", "editorial_freeform", "universal", "compact", 5, "dark:frameless", 0, 3, 0],
      ["CP_tv_3", "a1b2c3d4e5f600001111222233334444", "2026旗舰智能电视新品发布会Keynote.pptx", 3, "正文页", "作品展示", "硬件发布会", "万级分区MiniLED", "左图右数", "左侧控光剖面+右侧4000nits大数字", "CP_tv_3.png", "previews/CP_tv_3.png", "hero_statement", "universal", "headline", 5, "dark:frameless", 1, 3, 0],
      ["CP_tv_4", "a1b2c3d4e5f600001111222233334444", "2026旗舰智能电视新品发布会Keynote.pptx", 4, "正文页", "洞察分析", "硬件发布会", "全系售价与参数对比", "对比表", "三型号核心参数与售价对比表", "CP_tv_4.png", "previews/CP_tv_4.png", "comparison_table", "universal", "tabular", 5, "dark:frameless", 0, 6, 0],
      // Deck B: Marketing agency launch event plan (3 pages, should be excluded by excludeKeywords="营销,结案")
      ["CP_mkt_1", "ff00ee11dd223344556677889900aabb", "某品牌新品发布会全案营销传播方案.pptx", 1, "封面页", "执行策略", "营销方案", "整合传播", "白底封面", "白底营销封面", "CP_mkt_1.png", "previews/CP_mkt_1.png", "hero_statement", "universal", "headline", 4, "light:frameless", 1, 2, 0],
      ["CP_mkt_2", "ff00ee11dd223344556677889900aabb", "某品牌新品发布会全案营销传播方案.pptx", 2, "正文页", "执行策略", "营销方案", "KOL种草节奏", "泳道甘特", "三波段种草排期", "CP_mkt_2.png", "previews/CP_mkt_2.png", "swimlane_gantt", "universal", "tabular", 4, "light:frameless", 0, 6, 0],
      ["CP_mkt_3", "ff00ee11dd223344556677889900aabb", "某品牌新品发布会全案营销传播方案.pptx", 3, "正文页", "结案复盘", "营销方案", "预期曝光KPI", "指标卡", "KPI目标汇总", "CP_mkt_3.png", "previews/CP_mkt_3.png", "kpi_scorecard", "universal", "compact", 4, "light:frameless", 0, 4, 2],
      // Deck C: Tiny 2-page teaser (should be filtered by minPages=3)
      ["CP_tiny_1", "11223344556677889900aabbccddeeff", "电视发布会预告.pptx", 1, "封面页", "作品展示", "预告", "敬请期待", "居中", "预告封面", "CP_tiny_1.png", "previews/CP_tiny_1.png", "hero_statement", "universal", "headline", 5, "dark:frameless", 1, 1, 0],
      ["CP_tiny_2", "11223344556677889900aabbccddeeff", "电视发布会预告.pptx", 2, "封底页", "作品展示", "预告", "谢谢", "居中", "预告封底", "CP_tiny_2.png", "previews/CP_tiny_2.png", "hero_statement", "universal", "headline", 5, "dark:frameless", 0, 1, 0],
    ];
    for (const r of fullSeed) {
      fins.run(...r);
      await fs.writeFile(path.join(fullPrevDir, r[10]), tinyPng);
    }
    fdb.close();

    const tDeck0 = performance.now();
    const deckRes = await queryDecksByFilename(fullDbPath, {
      keywords: "电视,手机 发布会",
      excludeKeywords: "营销,结案",
      tone: "dark",
      minPages: 3,
      limit: 10,
    });
    const deckMs = performance.now() - tDeck0;
    assert.equal(deckRes.supported, true);
    assert.equal(deckRes.count, 1, "AND/OR keywords + excludeKeywords + minPages should isolate the flagship TV Keynote");
    assert.equal(deckRes.decks[0].deckId, "a1b2c3d4e5f6");
    assert.equal(deckRes.decks[0].darkPages, 4);
    assert.ok(deckMs < 50, `Direct SQL deck search should take <50ms, got ${deckMs.toFixed(1)}ms`);

    const outlineSlice = await queryDeckOutline(fullDbPath, {
      deck: "a1b2c3d4e5f6",
      pages: "1,3-4",
    });
    assert.equal(outlineSlice.supported, true);
    assert.equal(outlineSlice.deck.totalPages, 4);
    assert.deepEqual(outlineSlice.pages.map((p) => p.slideNo), [1, 3, 4]);

    const outlineBodyOnly = await queryDeckOutline(fullDbPath, {
      deck: "旗舰智能电视",
      includeNonBody: false,
    });
    assert.deepEqual(outlineBodyOnly.pages.map((p) => p.slideNo), [3, 4]);

    const cliDecks = spawnSync(
      process.execPath,
      [cliPath, "search-decks", "--provider", "local", "--keywords", "发布会", "--exclude-keywords", "营销", "--min-pages", "3"],
      { env: { ...process.env, YUANMOU_LOCAL_DIR: fullDir, YUANMOU_OFFLINE: "1" }, encoding: "utf8" }
    );
    assert.equal(cliDecks.status, 0, `CLI search-decks failed:\n${cliDecks.stderr}`);
    const cliDecksJson = JSON.parse(cliDecks.stdout);
    assert.equal(cliDecksJson.supported, true);
    assert.equal(cliDecksJson.count, 1);

    const deckBoardOut = path.join(fullDir, "deck_preview.html");
    const cliOutline = spawnSync(
      process.execPath,
      [cliPath, "deck-outline", "--provider", "local", "--deck", "a1b2c3d4e5f6", "--pages", "1,3", "--fetch-previews", "--out", deckBoardOut],
      { env: { ...process.env, YUANMOU_LOCAL_DIR: fullDir, YUANMOU_OFFLINE: "1" }, encoding: "utf8" }
    );
    assert.equal(cliOutline.status, 0, `CLI deck-outline failed:\n${cliOutline.stderr}`);
    const cliOutlineJson = JSON.parse(cliOutline.stdout);
    assert.equal(cliOutlineJson.supported, true);
    assert.equal(cliOutlineJson.returnedPages, 2);
    assert.ok(cliOutlineJson.selectionBoardHtml && cliOutlineJson.selectionBoardHtml.endsWith("deck_preview.html"));
    assert.ok(cliOutlineJson.pages[0].localPreviewPath && cliOutlineJson.pages[0].localPreviewPath.endsWith("CP_tv_1.png"));

    console.log(`  [PASS] Selection Engine 2.0 verified! (20-page snapshot: ${batchMs.toFixed(1)}ms, deck-search: ${deckMs.toFixed(1)}ms, auto-pick + blueprint + 15KB board + --portable + search-decks + deck-outline)`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testTwoStageArchitectureV040() {
  console.log("=== [F] Verifying v0.4.0 Two-Stage Architecture (assembleDeck, Master Slot Audit, Rotated Frame, Z-Order Gate, History Archive, inspect-ref) ===");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_v040_arch_"));
  try {
    // F1: Exact rotated child math (`+deg` = clockwise / top leans right)
    const box90 = { left: 100, top: 100, width: 200, height: 400, rotation: 90 };
    const topNotch90 = placeInRotatedFrame(box90, { left: 50, top: 0, width: 100, height: 20 });
    // Center of unrotated notch is (100, 10) vs parent center (100, 200) -> dy = -190.
    // Rotated +90° clockwise: (0, -190) -> (+190, 0), so world center = (200+190, 300) = (390, 300)!
    assert.ok(Math.abs(topNotch90.left + topNotch90.width / 2 - 390) < 0.2, `Expected rotated center X=390, got ${topNotch90.left + topNotch90.width / 2}`);
    assert.ok(Math.abs(topNotch90.top + topNotch90.height / 2 - 300) < 0.2, `Expected rotated center Y=300, got ${topNotch90.top + topNotch90.height / 2}`);
    assert.equal(topNotch90.rotation, 90);

    const aabb12 = rotatedBoundingBox({ left: 100, top: 200, width: 300, height: 500, rotation: 12 });
    assert.ok(aabb12.width > 300 && aabb12.bottom > 700, "Rotated AABB should expand beyond unrotated bounds");

    // Prepare tiny valid PNGs for images
    const makeSolidPng = (r, g, b) => {
      const rgba = new Uint8Array(32 * 32 * 4);
      for (let i = 0; i < 32 * 32; i++) {
        rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = 255;
      }
      return encodeRgbaPng(32, 32, rgba);
    };
    const imgA = path.join(tmpDir, "a.png");
    const imgB = path.join(tmpDir, "b.png");
    const imgC = path.join(tmpDir, "c.png");
    await fs.writeFile(imgA, makeSolidPng(30, 64, 175));
    await fs.writeFile(imgB, makeSolidPng(16, 185, 129));
    await fs.writeFile(imgC, makeSolidPng(220, 38, 38));

    // F2: Build Original Deck (untouched P1 cover & P2 back cover) + Phase-1 Masters Deck (semantic `slot:*` + chart + `+12°` phone!)
    const origDeck = Presentation.create({ title: "Original Untouched Deck" });
    const oc = origDeck.slides.add({ background: "#0F172A" });
    oc.shapes.add({ name: "untouched-cover-title", left: 80, top: 260, width: 900, height: 120, text: "原版封面一像素不动", textStyle: { fontSize: 48, bold: true, color: "#FFFFFF" } });
    const ob = origDeck.slides.add({ background: "#1E293B" });
    ob.shapes.add({ name: "untouched-back-title", left: 80, top: 280, width: 900, height: 100, text: "原版封底一像素不动", textStyle: { fontSize: 44, bold: true, color: "#F8FAFC" } });
    const origPath = path.join(tmpDir, "orig.pptx");
    await origDeck.save(origPath);

    const mastersDeck = Presentation.create({ title: "Phase-1 Masters" });
    const m1 = mastersDeck.slides.add({ background: "#FAF8F3" });
    const phoneBox = { left: 96, top: 140, width: 280, height: 420, rotation: 12 };
    m1.images.add({ name: "slot:hero_img", path: imgA, geometry: "roundRect", borderRadius: 28, ...phoneBox, fit: "cover", line: { fill: "#FFFFFF", width: 8 } });
    m1.shapes.add({ name: "phone-notch", geometry: "roundRect", borderRadius: 6, ...placeInRotatedFrame(phoneBox, { left: 90, top: 14, width: 100, height: 12 }), fill: "#FFFFFF", line: { fill: "none" } });
    m1.shapes.add({ name: "slot:title", left: 460, top: 120, width: 720, height: 70, text: "母版主标题占位", textStyle: { fontSize: 32, bold: true, color: "#E63946" } });
    m1.shapes.add({ name: "slot:body", left: 460, top: 210, width: 720, height: 140, text: "母版正文说明占位文案，保持等长呼吸感。", textStyle: { fontSize: 15, color: "#1E293B" } });
    m1.charts.add("bar", { left: 460, top: 380, width: 700, height: 240, title: "母版图表占位", categories: ["Q1", "Q2"], series: [{ name: "指标", values: [40, 85], fill: "#E63946" }] });
    m1.shapes.add({ name: "footer", left: 48, top: 676, width: 420, height: 26, text: "2026 | 页脚安全置顶", textStyle: { fontSize: 11, color: "#64748B" } });
    const mastersPath = path.join(tmpDir, "masters.pptx");
    await mastersDeck.save(mastersPath);

    // Cross-PPTX lossless assembly: [orig:1, masters:1, masters:1 (cloned twice!), orig:2]
    const assembledPath = path.join(tmpDir, "assembled.pptx");
    const assembled = await assembleDeck({
      base: "orig",
      sources: { orig: origPath, masters: mastersPath },
      slides: [
        { from: "orig", slide: 1 },
        { from: "masters", slide: 1 },
        { from: "masters", slide: 1 },
        { from: "orig", slide: 2 },
      ],
      outPptxPath: assembledPath,
    });
    assert.equal(assembled.slides.count, 4);
    assert.equal(assembled.slides.getItem(0).getSlot("untouched-cover-title").text.toPlainString(), "原版封面一像素不动");
    assert.equal(assembled.slides.getItem(3).getSlot("untouched-back-title").text.toPlainString(), "原版封底一像素不动");

    // Phase-2 pure in-place slot filling (`recolor` + `getSlot` + `replace`)
    const s2 = assembled.slides.getItem(1);
    s2.recolor({ "#E63946": "#0F3A7D" });
    s2.getSlot("slot:title").text.set("正式业务标题：架构升级");
    s2.getSlot("slot:body").text.set("严格在锁死母版槽位内原位填字换图，不破坏任何几何比例。");
    s2.getSlot("slot:hero_img").replace({ path: imgB, fit: "cover" });

    const s3 = assembled.slides.getItem(2);
    s3.getSlot("slot:title").text.set("第二页复用同款母版");
    s3.getSlot("slot:body").text.set("第二页复用同款母版的正式说明文案。");
    s3.getSlot("slot:hero_img").replace({ path: imgC, fit: "cover" });

    const phase2Path = path.join(tmpDir, "phase2_filled.pptx");
    await assembled.save(phase2Path);

    // Validate assembled + filled deck passes ALL 6 gates (zero dangling rels, chart workbooks intact, recolor applied!)
    const p2Buf = await fs.readFile(phase2Path);
    const p2Report = await validateDeckBuffer(p2Buf, { antiSlop: "fail" });
    assert.equal(p2Report.passed, true, `Assembled Phase-2 deck failed gates:\n${JSON.stringify(p2Report.issues, null, 2)}`);
    const s2Xml = readZipBuffer(p2Buf).get("ppt/slides/slide2.xml").toString("utf8");
    assert.ok(s2Xml.includes('val="0F3A7D"'), "slide.recolor must swap #E63946 -> #0F3A7D");

    // F3: Master Slot Integrity Audit (positive + negative sabotage!)
    const auditOk = await auditMasterSlotIntegrity({
      masterPptxPath: mastersPath,
      finalPptxPath: phase2Path,
      slideMap: [
        { slide: 2, masterSlide: 1 },
        { slide: 3, masterSlide: 1 },
      ],
    });
    assert.equal(auditOk.passed, true, `Expected master slot audit to pass: ${JSON.stringify(auditOk.issues)}`);

    // Sabotage: drop the image slot on slide 2 & flip rotation on slide 3!
    const sabMap = readZipBuffer(p2Buf);
    const sabS2 = sabMap.get("ppt/slides/slide2.xml").toString("utf8").replace(/<p:pic\b[\s\S]*?<\/p:pic>/, "");
    sabMap.set("ppt/slides/slide2.xml", Buffer.from(sabS2, "utf8"));
    const sabS3 = sabMap.get("ppt/slides/slide3.xml").toString("utf8").replace(`rot="${12 * 60000}"`, `rot="${348 * 60000}"`);
    sabMap.set("ppt/slides/slide3.xml", Buffer.from(sabS3, "utf8"));
    const sabPath = path.join(tmpDir, "sabotaged_phase2.pptx");
    await fs.writeFile(sabPath, buildZipBuffer([...sabMap.entries()].map(([name, data]) => ({ name, data }))));

    const auditBad = await auditMasterSlotIntegrity({
      masterPptxPath: mastersPath,
      finalPptxPath: sabPath,
      slideMap: [
        { slide: 2, masterSlide: 1 },
        { slide: 3, masterSlide: 1 },
      ],
    });
    assert.equal(auditBad.passed, false);
    const auditCodes = new Set(auditBad.issues.map((i) => i.code));
    assert.ok(auditCodes.has("master_image_slot_dropped"), "Must catch dropped image slot");
    assert.ok(auditCodes.has("master_named_slot_missing"), "Must catch missing named slot");
    assert.ok(auditCodes.has("master_rotation_drifted"), "Must catch flipped rotation angle");

    // F4: Z-order rotated-AABB text occlusion gate (`z_order_text_occluded`)
    const occDeck = Presentation.create({ title: "Z-Order Occlusion Test" });
    const os1 = occDeck.slides.add({ background: "#FFFFFF" });
    // Footer drawn FIRST -> then tilted framed phone card drawn ON TOP covering footer!
    os1.shapes.add({ name: "footer-buried", left: 60, top: 676, width: 320, height: 28, text: "2026 | 页脚被手机压死测试", textStyle: { fontSize: 12, color: "#475569" } });
    os1.images.add({ name: "tilted-phone", path: imgA, left: 100, top: 220, width: 300, height: 490, rotation: 12, fit: "cover", line: { fill: "#FFFFFF", width: 8 } });
    const occReport = await validateDeckBuffer(occDeck.toPptxBuffer(), { antiSlop: "fail" });
    assert.equal(occReport.passed, false, "Foreground framed image burying earlier footer must FAIL validation");
    assert.ok(occReport.issues.some((i) => i.code === "z_order_text_occluded" && i.severity === "fail"));

    // F5: Non-destructive versioned history archival in `finalizeDeck` (`preserveHistory: true`)
    const delivDir = path.join(tmpDir, "deliverables");
    const delivPath = path.join(delivDir, "project_final.pptx");
    const f1 = await finalizeDeck({ candidatePptxPath: origPath, outputPath: delivPath, antiSlop: "fail" });
    assert.equal(f1.archivedPreviousPath, null, "First publish has no previous version to archive");

    // Publish differing v2 -> archives v1 into `deliverables/history/project_final_v1_*.pptx`!
    const f2 = await finalizeDeck({ candidatePptxPath: phase2Path, outputPath: delivPath, antiSlop: "fail" });
    assert.ok(f2.archivedPreviousPath && f2.archivedPreviousPath.includes(`${path.sep}history${path.sep}project_final_v1_`), `Expected v1 archive path, got ${f2.archivedPreviousPath}`);
    assert.equal(sha256(await fs.readFile(f2.archivedPreviousPath)), sha256(await fs.readFile(origPath)), "Archived v1 must match original bytes");

    // Identical re-publish -> no duplicate backup spam!
    const f2Dup = await finalizeDeck({ candidatePptxPath: phase2Path, outputPath: delivPath, antiSlop: "fail" });
    assert.equal(f2Dup.archivedPreviousPath, null, "Re-publishing identical SHA-256 must not create duplicate history entry");

    // Publish differing v3 -> archives v2 as `_v2_`!
    const f3 = await finalizeDeck({ candidatePptxPath: origPath, outputPath: delivPath, antiSlop: "fail" });
    assert.ok(f3.archivedPreviousPath && f3.archivedPreviousPath.includes(`${path.sep}history${path.sep}project_final_v2_`), `Expected v2 archive path, got ${f3.archivedPreviousPath}`);

    // F6: CLI `inspect-ref` grid + exact `+12°` clockwise tilt detection (when Pillow is available)
    const deckCliPath = path.join(REPO_ROOT, "skills/yuanmou-ppt/scripts/deck_cli.mjs");
    const pyCheck = spawnSync("python3", ["-c", "import PIL"], { encoding: "utf8" });
    if (pyCheck.status === 0) {
      const tiltRefPng = path.join(tmpDir, "tilted_ref.png");
      const genTiltPy = `
from PIL import Image, ImageDraw
bg = Image.new("RGBA", (1280, 720), (245, 243, 238, 255))
card = Image.new("RGBA", (260, 440), (30, 64, 175, 255))
d = ImageDraw.Draw(card)
d.rectangle([0, 0, 259, 439], outline=(255, 255, 255, 255), width=12)
# PIL rotate uses counter-clockwise positive; -12 in PIL = +12 deg clockwise in OOXML!
rot = card.rotate(-12, expand=True, resample=Image.Resampling.BICUBIC)
bg.alpha_composite(rot, (60, 140))
bg.convert("RGB").save("${tiltRefPng.replace(/\\/g, "\\\\")}")
`;
      const gRes = spawnSync("python3", ["-c", genTiltPy], { encoding: "utf8" });
      assert.equal(gRes.status, 0, gRes.stderr);

      const inspOut = path.join(tmpDir, "ref_insp");
      const iRes = spawnSync(process.execPath, [deckCliPath, "inspect-ref", "--ref", tiltRefPng, "--out", inspOut], { encoding: "utf8" });
      assert.equal(iRes.status, 0, `deck_cli inspect-ref failed:\n${iRes.stderr}`);
      const inspJson = JSON.parse(iRes.stdout);
      assert.ok(inspJson.gridOverlayPng && (await fs.stat(inspJson.gridOverlayPng)).size > 1000);
      assert.ok(inspJson.layoutSpecJson && (await fs.stat(inspJson.layoutSpecJson)).size > 100);
      const leftZone = inspJson.crops.find((c) => c.name === "left_zone");
      assert.ok(
        leftZone && leftZone.dominantTiltDeg >= 10 && leftZone.dominantTiltDeg <= 14 && leftZone.tiltDirection === "clockwise",
        `Expected left_zone clockwise +12° (±2°), got ${JSON.stringify(leftZone)}`
      );
    }

    // F7: Z-order background contrast lookup, intentional watermark exemption, ECMA-376 roundRect pill math & top-level insets
    {
      const cDeck = Presentation.create({ title: "Contrast & Pill Geometry Test" });
      const cs1 = cDeck.slides.add({ background: "#F3F4F4" });
      // Underlying banner photo + white text on top -> MUST PASS!
      cs1.images.add({ name: "slot:banner_bg", path: imgA, left: 0, top: 0, width: 1280, height: 280, fit: "cover" });
      cs1.shapes.add({
        name: "slot:banner_title",
        geometry: "textbox",
        left: 140,
        top: 120,
        width: 1000,
        height: 60,
        text: "白字压底图应当通过对比度校验",
        textStyle: { fontSize: 36, color: "#FFFFFF", alignment: "center" },
      });
      // Earlier opaque dark card + transparent white textbox -> MUST PASS!
      cs1.shapes.add({ name: "dark-card", geometry: "rect", left: 60, top: 340, width: 400, height: 140, fill: "#0F172A", line: { fill: "none" } });
      cs1.shapes.add({
        name: "white-on-dark-card",
        geometry: "textbox",
        left: 80,
        top: 380,
        width: 360,
        height: 48,
        text: "白字压深色卡片通过校验",
        textStyle: { fontSize: 18, color: "#FFFFFF" },
      });
      // Intentional giant embossed watermark -> MUST PASS!
      cs1.shapes.add({
        name: "slot:bg_watermark",
        geometry: "textbox",
        left: 860,
        top: 300,
        width: 360,
        height: 360,
        text: "韵",
        textStyle: { fontSize: 240, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle", lineSpacing: 1.0 },
      });
      // Wide capsule pill (ECMA-376 corner inset = 0.29289 * r) + small badge with top-level insets -> MUST PASS!
      cs1.shapes.add({
        name: "slot:left_pill",
        geometry: "roundRect",
        borderRadius: 29,
        left: 60,
        top: 540,
        width: 202,
        height: 58,
        fill: "#FF2442",
        line: { fill: "none" },
        text: "左侧类别",
        textStyle: { fontSize: 26, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      cs1.shapes.add({
        name: "slot:brand_badge",
        geometry: "roundRect",
        borderRadius: 15,
        left: 30,
        top: 34,
        width: 72,
        height: 30,
        fill: "#FF2442",
        line: { fill: "none" },
        insets: { left: 2, right: 2, top: 1, bottom: 1 },
        text: "品牌标",
        textStyle: { fontSize: 11.5, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      const cGood = await validateDeckBuffer(cDeck.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(cGood.passed, true, `Expected clean pass on photo/card contrast & pills, got: ${JSON.stringify(cGood.issues)}`);

      // Negative check: white body text directly over empty #FFFFFF slide -> MUST STILL FAIL `low_contrast_text`!
      const badContrast = Presentation.create({ title: "White on White Fail" });
      const bs1 = badContrast.slides.add({ background: "#FFFFFF" });
      bs1.shapes.add({
        name: "invisible-text",
        geometry: "textbox",
        left: 100,
        top: 200,
        width: 500,
        height: 60,
        text: "纯白底色上的隐形白字必须拦截",
        textStyle: { fontSize: 20, color: "#FAFAFA" },
      });
      const cBad = await validateDeckBuffer(badContrast.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(cBad.passed, false);
      assert.ok(cBad.issues.some((i) => i.code === "low_contrast_text" && i.severity === "fail"), "White text on white slide must still fail low_contrast_text");

      // F8: SVG `viewBox: [minX, minY, w, h]` origin normalization + stroke-only `svgPath` strikethrough + rotated-AABB collision
      const svgDeck = Presentation.create({ title: "SVG ViewBox & Strikethrough Test" });
      const ss1 = svgDeck.slides.add({ background: "#FFFFFF" });
      ss1.shapes.add({
        name: "offset-tri",
        svgPath: "M 500 200 L 700 500 L 300 500 Z",
        viewBox: [300, 200, 400, 300],
        left: 300,
        top: 200,
        width: 400,
        height: 300,
        fill: "#B5C7E7",
        line: { fill: "none" },
      });
      ss1.shapes.add({
        name: "slot:strike_txt",
        geometry: "textbox",
        left: 100,
        top: 100,
        width: 220,
        height: 44,
        text: "「旧标签」",
        textStyle: { fontSize: 22, color: "#000000" },
      });
      ss1.shapes.add({
        name: "decor:strike_stroke",
        svgPath: "M 0 24 L 180 4",
        viewBox: [0, 0, 180, 32],
        left: 110,
        top: 104,
        width: 180,
        height: 32,
        fill: "none",
        line: { fill: "#FF0036", width: 4 },
      });
      const svgBuf = svgDeck.toPptxBuffer();
      const svgSlideXml = readZipBuffer(svgBuf).get("ppt/slides/slide1.xml").toString("utf8");
      // Apex (500 - 300 = 200px = 1905000 EMU, 200 - 200 = 0 EMU) MUST be normalized relative to viewBox minX/minY!
      assert.ok(svgSlideXml.includes('<a:moveTo><a:pt x="1905000" y="0"/></a:moveTo>'), "SVG viewBox [minX,minY,w,h] must subtract minX/minY from path points");
      const svgVal = await validateDeckBuffer(svgBuf, { antiSlop: "fail" });
      assert.equal(svgVal.passed, true, `Stroke-only svgPath over text must not trigger nested_textbox_in_shape: ${JSON.stringify(svgVal.issues)}`);
    }

    // F9: v0.5.0 Vector PDF -> Pure Phase-1 Master Compiler (`parsePageSelectionSpec`, `toNeutralPlaceholderText`, `compilePdfVectorSpecToMasterPptx`)
    {
      assert.deepEqual(parsePageSelectionSpec("1-3,8,2,13-14", 50), [1, 2, 3, 8, 13, 14]);
      const neutral = toNeutralPlaceholderText("如果妈妈是一份职业 — 2023 IP!");
      assert.equal(neutral.length, "如果妈妈是一份职业 — 2023 IP!".length);
      assert.ok(!neutral.includes("妈妈") && !neutral.includes("2023"), `Neutral placeholder must strip business copy: ${neutral}`);

      const pdfCompiledPath = path.join(tmpDir, "compiled_masters.pptx");
      const compiledRes = await compilePdfVectorSpecToMasterPptx({
        outPptxPath: pdfCompiledPath,
        placeholdersDir: path.join(tmpDir, "compiled_ph"),
        pages: [
          {
            page: 2,
            pdfKind: "vector",
            slideBgHex: "#FFFFFF",
            expectedImageCount: 1,
            drawings: [
              { x: 650, y: 220, w: 260, h: 60, fill: "#FF0036", fillOpacity: 1, stroke: null, strokeW: 0, opCount: 6, isCapsule: true },
              {
                x: 822,
                y: 22,
                w: 458,
                h: 642,
                fill: "#FF0036",
                fillOpacity: 0.22,
                stroke: null,
                strokeW: 0,
                opCount: 3,
                svgPath: "M 1280 22 L 1280 390 L 878 424 Z",
                viewBox: [822, 22, 458, 642],
              },
            ],
            images: [
              {
                x: 0,
                y: 105,
                w: 620,
                h: 615,
                topRgb: [130, 100, 80],
                botRgb: [60, 44, 34],
                clipSvgPath: "M 329 105 L 620 400 L 323 720 L 0 720 L 0 291 Z",
                clipViewBox: [0, 105, 620, 615],
              },
            ],
            texts: [
              { text: "商业核心标题", x: 640, y: 90, w: 380, h: 64, fontPt: 40, font: "PingFangSC-Semibold", color: "#000000", dir: [1, 0] },
              { text: "CAREER", x: 460, y: 120, w: 80, h: 320, fontPt: 60, font: "STSongti-SC-Regular", color: "#E0E0E0", dir: [0, 1] },
            ],
          },
        ],
      });
      assert.equal(compiledRes.slideCount, 1);
      assert.equal(compiledRes.totalImageSlots, 1);
      assert.equal(compiledRes.totalTextSlots, 2);
      const compBuf = await fs.readFile(pdfCompiledPath);
      const compVal = await validateDeckBuffer(compBuf, { antiSlop: "off", masterMode: true });
      assert.equal(compVal.passed, true, `Compiled vector master must pass masterMode validation: ${JSON.stringify(compVal.issues)}`);
      const compXml = readZipBuffer(compBuf).get("ppt/slides/slide1.xml").toString("utf8");
      assert.ok(compXml.includes('name="slot:img_1"') && compXml.includes("<a:custGeom>"), "Compiled image must keep native custGeom clip");
      assert.ok(compXml.includes('name="decor:text_2"'), "Rotated background text must be tagged decor:* in unified scene model");
      assert.ok(!compXml.includes("商业核心标题"), "Pure Phase-1 compiler must strip original business copy by default");

      // F9b: Upgraded `makeNeutralPlaceholderPng` (regular dashed+icon vs masked no-border vs full-bleed background corner-badge)
      const phStdPath = path.join(tmpDir, "ph_std.png");
      const phMaskPath = path.join(tmpDir, "ph_mask.png");
      const phBgPath = path.join(tmpDir, "ph_bg.png");
      await makeNeutralPlaceholderPng(phStdPath, 400, 260);
      await makeNeutralPlaceholderPng(phMaskPath, 300, 300, { masked: true });
      await makeNeutralPlaceholderPng(phBgPath, 1280, 288, [48, 58, 72], [28, 35, 46]);

      const pxDiffFromGrad = (decoded, x, y, topRgb, botRgb) => {
        const t = y / Math.max(1, decoded.height - 1);
        const er = Math.round(topRgb[0] * (1 - t) + botRgb[0] * t);
        const eg = Math.round(topRgb[1] * (1 - t) + botRgb[1] * t);
        const eb = Math.round(topRgb[2] * (1 - t) + botRgb[2] * t);
        const off = (y * decoded.width + x) * 4;
        return Math.max(
          Math.abs(decoded.rgba[off] - er),
          Math.abs(decoded.rgba[off + 1] - eg),
          Math.abs(decoded.rgba[off + 2] - eb)
        );
      };
      const maxDiffInBox = (decoded, x0, y0, x1, y1, topRgb, botRgb) => {
        let best = 0;
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const d = pxDiffFromGrad(decoded, x, y, topRgb, botRgb);
            if (d > best) best = d;
          }
        }
        return best;
      };

      const dStd = decodePngToRgba(await fs.readFile(phStdPath));
      assert.ok(maxDiffInBox(dStd, 150, 85, 250, 175, [226, 232, 240], [203, 213, 225]) >= 50, "Standard placeholder must draw high-contrast centered picture icon");
      assert.ok(maxDiffInBox(dStd, 8, 8, 40, 20, [226, 232, 240], [203, 213, 225]) >= 35, "Standard placeholder must draw visible dashed inset border");

      const dMask = decodePngToRgba(await fs.readFile(phMaskPath));
      assert.ok(maxDiffInBox(dMask, 100, 100, 200, 200, [226, 232, 240], [203, 213, 225]) >= 50, "Masked placeholder must draw centered picture icon");
      assert.equal(maxDiffInBox(dMask, 6, 6, 40, 25, [226, 232, 240], [203, 213, 225]), 0, "Masked placeholder must omit rectangular dashed border");

      const dBg = decodePngToRgba(await fs.readFile(phBgPath));
      assert.equal(maxDiffInBox(dBg, 580, 100, 700, 190, [48, 58, 72], [28, 35, 46]), 0, "Wide banner/background placeholder must keep center clear for foreground headlines");
      assert.ok(maxDiffInBox(dBg, 1180, 215, 1265, 275, [48, 58, 72], [28, 35, 46]) >= 40, "Wide banner/background placeholder must place corner media badge");
    }

    // F10: Unified Scene Model (`decor:*` role without magic watermark name) + Hard Phase-1/Phase-2 Cryptographic Receipt (`master_verified.json`)
    {
      const decorDeck = Presentation.create({ title: "Unified Decor Role Test" });
      const ds1 = decorDeck.slides.add({ background: "#FFFFFF" });
      // Named `decor:en_accent` (NO "watermark" substring!) sitting behind a foreground card -> MUST PASS via unified `role === "decor"`!
      ds1.shapes.add({
        name: "decor:en_accent",
        geometry: "textbox",
        left: 120,
        top: 120,
        width: 420,
        height: 84,
        text: "EDITORIAL",
        textStyle: { fontSize: 48, color: "#ECECEC" },
      });
      ds1.shapes.add({
        name: "slot:fg_card",
        geometry: "rect",
        left: 140,
        top: 140,
        width: 280,
        height: 120,
        fill: "#0F172A",
        line: { fill: "none" },
        text: "前景主卡片正文内容",
        textStyle: { fontSize: 18, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      const decorVal = await validateDeckBuffer(decorDeck.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(decorVal.passed, true, `Unified decor:* role must exempt decorative bg text cleanly: ${JSON.stringify(decorVal.issues)}`);

      // Cryptographic receipt enforcement in `deck_cli.mjs verify --master ... --require-master-receipt`
      const rDir = path.join(tmpDir, "receipt_gate");
      await fs.mkdir(rDir, { recursive: true });
      const rMaster = path.join(rDir, "masters.pptx");
      const rCand = path.join(rDir, "candidate.pptx");
      await fs.copyFile(mastersPath, rMaster);
      await fs.copyFile(phase2Path, rCand);
      const rMasterSha = sha256(await fs.readFile(rMaster));

      // 1) Missing receipt + `--require-master-receipt` -> MUST FAIL!
      const missRes = spawnSync(
        process.execPath,
        [deckCliPath, "verify", "--pptx", rCand, "--master", rMaster, "--master-map", "2:1", "--require-master-receipt", "--out", path.join(rDir, "qa1")],
        { encoding: "utf8" }
      );
      assert.notEqual(missRes.status, 0, "Missing master_verified.json with --require-master-receipt must fail");
      assert.ok((missRes.stderr || "").includes("MASTER_RECEIPT_MISSING"), `Expected MASTER_RECEIPT_MISSING, got: ${missRes.stderr}`);

      // 2) Receipt with `passed: false` -> MUST FAIL even without `--require-master-receipt`!
      const receiptPath = path.join(rDir, "master_verified.json");
      await fs.writeFile(receiptPath, JSON.stringify({ schema: "yuanmou.master.verified/v1", passed: false, masterSha256: rMasterSha }));
      const failRecRes = spawnSync(
        process.execPath,
        [deckCliPath, "verify", "--pptx", rCand, "--master", rMaster, "--master-map", "2:1", "--out", path.join(rDir, "qa2")],
        { encoding: "utf8" }
      );
      assert.notEqual(failRecRes.status, 0, "Failed Phase-1 receipt must block Phase-2 verify");
      assert.ok((failRecRes.stderr || "").includes("MASTER_RECEIPT_INVALID"), `Expected MASTER_RECEIPT_INVALID, got: ${failRecRes.stderr}`);

      // 3) Stale SHA-256 receipt -> MUST FAIL!
      await fs.writeFile(receiptPath, JSON.stringify({ schema: "yuanmou.master.verified/v1", passed: true, masterSha256: "0".repeat(64) }));
      const staleRes = spawnSync(
        process.execPath,
        [deckCliPath, "verify", "--pptx", rCand, "--master", rMaster, "--master-map", "2:1", "--out", path.join(rDir, "qa3")],
        { encoding: "utf8" }
      );
      assert.notEqual(staleRes.status, 0, "Stale masterSha256 receipt must block Phase-2 verify");
      assert.ok((staleRes.stderr || "").includes("MASTER_RECEIPT_STALE"), `Expected MASTER_RECEIPT_STALE, got: ${staleRes.stderr}`);

      // 4) Unslotted master in `verify-master` -> MUST FAIL `slotContractPassed: false`!
      const unslottedDeck = Presentation.create({ title: "Unslotted Master" });
      const us1 = unslottedDeck.slides.add({ background: "#FFFFFF" });
      us1.shapes.add({ name: "random_box", left: 100, top: 100, width: 400, height: 80, text: "没有命名槽位的假母版", textStyle: { fontSize: 20, color: "#111827" } });
      const unslottedPath = path.join(rDir, "unslotted.pptx");
      await unslottedDeck.save(unslottedPath);
      const vmFail = spawnSync(
        process.execPath,
        [deckCliPath, "verify-master", "--pptx", unslottedPath, "--out", path.join(rDir, "qa_unslotted")],
        { encoding: "utf8" }
      );
      assert.notEqual(vmFail.status, 0, "verify-master must fail when a master slide has 0 slot:* elements");
      const vmJson = JSON.parse(vmFail.stdout);
      assert.equal(vmJson.slotContractPassed, false);
      assert.deepEqual(vmJson.unslottedSlides, [1]);
    }

    console.log("  [PASS] v0.5.0 Two-Stage & Unified Scene Architecture verified! (pdf-to-master compiler, unified scene decor/effectiveBg/aabb model, SVG viewBox minX/minY, cryptographic master_verified.json SHA-256 contract, slotContractPassed hard gate)");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testRedBlueHardeningV060() {
  console.log("=== [G] Verifying v0.6.0 Red-Blue Defensive Hardening (pdf-to-master Fusion/Z-Order/Alpha, decor:* Anti-Abuse, Unicode Emoji, Geometry Invariance, Cross-Canvas/Theme assembleDeck, Default Receipt Gate & Tiny Dummy Photo Block) ===");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_v060_redblue_"));
  const deckCliPath = path.join(REPO_ROOT, "skills/yuanmou-ppt/scripts/deck_cli.mjs");
  try {
    const makeSolidPng = (r, g, b, w = 32, h = 32) => {
      const rgba = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = 255;
      }
      return encodeRgbaPng(w, h, rgba);
    };
    const imgA = path.join(tmpDir, "a.png");
    await fs.writeFile(imgA, makeSolidPng(30, 64, 175));

    // G1: `decor:body_1` long-text & filled-card gate-bypass attack MUST be blocked!
    {
      const abuseDeck = Presentation.create({ title: "Decor Abuse Test" });
      const s1 = abuseDeck.slides.add({ background: "#FFFFFF" });
      // Attack A: 24-char white-on-white body paragraph disguised as `decor:body_1` -> MUST FAIL low_contrast_text!
      s1.shapes.add({
        name: "decor:body_1",
        geometry: "textbox",
        left: 80,
        top: 100,
        width: 600,
        height: 60,
        text: "这是一段恶意改名试图绕过低对比度质检的长正文内容测试",
        textStyle: { fontSize: 18, color: "#FAFAFA" },
      });
      // Attack B: Filled card disguised as `decor:card_1` with low-contrast white text -> MUST FAIL!
      s1.shapes.add({
        name: "decor:card_1",
        geometry: "rect",
        left: 80,
        top: 220,
        width: 240,
        height: 60,
        fill: "#FFFFFF",
        line: { fill: "none" },
        text: "隐形卡片",
        textStyle: { fontSize: 18, color: "#FCFCFC" },
      });
      const abuseVal = await validateDeckBuffer(abuseDeck.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(abuseVal.passed, false, "decor:body_1 long-text & filled-card abuse must fail validation");
      const lcElements = abuseVal.issues.filter((i) => i.code === "low_contrast_text").map((i) => i.element);
      assert.ok(lcElements.includes("decor:body_1"), "Long text disguised as decor:body_1 must be caught");
      assert.ok(lcElements.includes("decor:card_1"), "Filled card disguised as decor:card_1 must be caught");
    }

    // G2: Standard Unicode `\p{Extended_Pictographic}` catches arbitrary emojis (🚀) while exempting corporate ©®™ & trend arrows ↗↘
    {
      const emojiDeck = Presentation.create({ title: "Unicode Emoji Test" });
      const es = emojiDeck.slides.add({ background: "#FFFFFF" });
      es.shapes.add({
        name: "slot:emoji_lead",
        left: 80,
        top: 100,
        width: 500,
        height: 48,
        text: "🚀 火箭启动全链路增长方案",
        textStyle: { fontSize: 18, color: "#111827" },
      });
      const eBad = await validateDeckBuffer(emojiDeck.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(eBad.passed, false);
      assert.ok(eBad.issues.some((i) => i.code === "dirty_emoji_symbol" && i.severity === "fail"), "Unicode emoji 🚀 must trigger fail");

      const corpDeck = Presentation.create({ title: "Corporate Symbols Clean" });
      const cs = corpDeck.slides.add({ background: "#FFFFFF" });
      cs.shapes.add({
        name: "slot:corp_kpi",
        left: 80,
        top: 100,
        width: 600,
        height: 48,
        text: "© 2026 Brand™ 季度转化率 ↗ +12.5% ↔ 稳定增长",
        textStyle: { fontSize: 16, color: "#111827" },
      });
      const eGood = await validateDeckBuffer(corpDeck.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(eGood.passed, true, `Corporate symbols ©®™↗↔ must NOT trigger dirty_emoji_symbol: ${JSON.stringify(eGood.issues)}`);
    }

    // G3: Editorial highlighter bar behind oversized display title passes, while true nested textbox inside container still fails
    {
      const hlDeck = Presentation.create({ title: "Editorial Highlighter Test" });
      const hs = hlDeck.slides.add({ background: "#0F172A" });
      hs.shapes.add({ name: "decor:hl_bar", geometry: "rect", left: 378, top: 402, width: 580, height: 78, fill: "#FF0036", line: { fill: "none" } });
      hs.shapes.add({ name: "slot:hero_txt", geometry: "textbox", left: 340, top: 358, width: 680, height: 135, text: "「核心主张」", textStyle: { fontSize: 80, bold: true, color: "#FFFFFF" } });
      const hlVal = await validateDeckBuffer(hlDeck.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(hlVal.passed, true, `Shorter editorial highlighter strip behind 80pt title must pass: ${JSON.stringify(hlVal.issues)}`);

      const nestDeck = Presentation.create({ title: "True Nested Textbox Fail" });
      const ns = nestDeck.slides.add({ background: "#FFFFFF" });
      ns.shapes.add({ name: "btn_bg", geometry: "roundRect", borderRadius: 20, left: 100, top: 100, width: 260, height: 64, fill: "#FF0036", line: { fill: "none" } });
      ns.shapes.add({ name: "btn_txt", geometry: "textbox", left: 120, top: 112, width: 220, height: 40, text: "分开套框必须拦", textStyle: { fontSize: 18, color: "#FFFFFF" } });
      const nVal = await validateDeckBuffer(nestDeck.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(nVal.passed, false);
      assert.ok(nVal.issues.some((i) => i.code === "nested_textbox_in_shape"), "True textbox nested inside painted container must still fail");
    }

    // G4: `pdf-to-master` container+text fusion + true painter's zOrder + elongated marker stroke + text alpha
    {
      const fusedPath = path.join(tmpDir, "fused_zorder_masters.pptx");
      const res = await compilePdfVectorSpecToMasterPptx({
        outPptxPath: fusedPath,
        placeholdersDir: path.join(tmpDir, "fused_ph"),
        pages: [
          {
            page: 6,
            pdfKind: "vector",
            slideBgHex: "#FFFFFF",
            expectedImageCount: 1,
            images: [{ x: 0, y: 0, w: 1280, h: 720, zOrder: 1, topRgb: [120, 120, 130], botRgb: [60, 60, 70] }],
            drawings: [
              { x: 0, y: 0, w: 1280, h: 720, fill: "#000000", fillOpacity: 0.25, stroke: null, strokeW: 0, opCount: 1, zOrder: 2 },
              { x: 640, y: 200, w: 260, h: 60, fill: "#FF0036", fillOpacity: 1, stroke: null, strokeW: 0, opCount: 6, isCapsule: true, zOrder: 3 },
              { x: 640, y: 340, w: 190, h: 36, fill: "#FF0036", fillOpacity: 1, stroke: null, strokeW: 8, opCount: 333, isStrokePath: true, svgPath: "M 642 368 L 826 346", viewBox: [640, 340, 190, 36], zOrder: 7 },
            ],
            texts: [
              { text: "胶囊标签", x: 690, y: 214, w: 150, h: 32, fontPt: 20, font: "PingFangSC-Semibold", color: "#FFFFFF", dir: [1, 0], zOrder: 4 },
              { text: "「被划掉词」", x: 630, y: 330, w: 210, h: 52, fontPt: 24, font: "PingFangSC-Regular", color: "#FFFFFF", dir: [1, 0], zOrder: 5 },
              { text: "？", x: 320, y: 20, w: 460, h: 660, fontPt: 496, font: "PingFangSC-Regular", color: "#FF0036", alpha: 0.14, dir: [1, 0], zOrder: 6 },
            ],
          },
        ],
      });
      assert.equal(res.slideCount, 1);
      const fBuf = await fs.readFile(fusedPath);
      const fVal = await validateDeckBuffer(fBuf, { antiSlop: "off", masterMode: true });
      assert.equal(fVal.passed, true, `Fused/Z-ordered vector master must pass masterMode with 0 FAILs: ${JSON.stringify(fVal.issues)}`);
      const fXml = readZipBuffer(fBuf).get("ppt/slides/slide1.xml").toString("utf8");
      const posImg = fXml.indexOf('name="slot:img_1"');
      const posScrim = fXml.indexOf('name="decor:vec_1"');
      const posChip = fXml.indexOf('name="slot:chip_1"');
      const posStrikeTxt = fXml.indexOf('name="slot:text_2"');
      const posStroke = fXml.indexOf('name="decor:stroke_2"');
      assert.ok(posImg > 0 && posScrim > posImg, "Scrim (zOrder 2) must be drawn AFTER photo (zOrder 1)");
      assert.ok(posChip > posScrim, "Fused capsule chip (zOrder 3/4) must be emitted as single slot:chip_1 AFTER scrim");
      assert.ok(posStroke > posStrikeTxt, "Elongated marker strikethrough (zOrder 7) must be drawn AFTER text (zOrder 5)");
      assert.ok(fXml.includes('<a:alpha val="14000"/>'), "Translucent text alpha=0.14 must emit <a:alpha val=\"14000\"/>");
    }

    // G5: `auditMasterSlotIntegrity` blocks missing slideMap on mismatched counts & blocks shrinking/dragging slots
    {
      const mDeck = Presentation.create({ title: "Master Geo Lock" });
      const ms = mDeck.slides.add({ background: "#FFFFFF" });
      ms.images.add({ name: "slot:hero_img", path: imgA, left: 80, top: 120, width: 420, height: 480, fit: "cover" });
      ms.shapes.add({ name: "slot:title", left: 560, top: 120, width: 640, height: 80, text: "母版主标题", textStyle: { fontSize: 32, color: "#111827" } });
      const mPath = path.join(tmpDir, "geo_master.pptx");
      await mDeck.save(mPath);

      // 2-slide final deck audited without slideMap against 1-slide master -> MUST FAIL missing_master_slide_map!
      const twoDeck = Presentation.create({ title: "Two Slide Final" });
      twoDeck.slides.add({ background: "#FFFFFF" }).images.add({ name: "slot:hero_img", path: imgA, left: 80, top: 120, width: 420, height: 480 });
      twoDeck.slides.add({ background: "#FFFFFF" }).shapes.add({ name: "unmapped", left: 100, top: 100, width: 400, height: 60, text: "第二页逃逸" });
      const twoPath = path.join(tmpDir, "two_final.pptx");
      await twoDeck.save(twoPath);
      const missMapAudit = await auditMasterSlotIntegrity({ masterPptxPath: mPath, finalPptxPath: twoPath });
      assert.equal(missMapAudit.passed, false);
      assert.ok(missMapAudit.issues.some((i) => i.code === "missing_master_slide_map"), "Must fail missing_master_slide_map when counts differ & slideMap omitted");

      // Shrunk 20x20 dummy hero_img + dragged/collapsed title -> MUST FAIL geometry invariance!
      const shrunkDeck = Presentation.create({ title: "Shrunk Slot Bypass" });
      const ss = shrunkDeck.slides.add({ background: "#FFFFFF" });
      ss.images.add({ name: "slot:hero_img", path: imgA, left: 80, top: 120, width: 20, height: 20, fit: "cover" });
      ss.shapes.add({ name: "slot:title", left: 100, top: 600, width: 200, height: 30, text: "漂移标题", textStyle: { fontSize: 16, color: "#111827" } });
      const shrunkPath = path.join(tmpDir, "shrunk_final.pptx");
      await shrunkDeck.save(shrunkPath);
      const geoAudit = await auditMasterSlotIntegrity({ masterPptxPath: mPath, finalPptxPath: shrunkPath });
      assert.equal(geoAudit.passed, false);
      const gCodes = new Set(geoAudit.issues.map((i) => i.code));
      assert.ok(gCodes.has("master_image_slot_geometry_drifted"), "Must catch shrunk/drifted image slot");
      assert.ok(gCodes.has("master_text_slot_geometry_drifted"), "Must catch collapsed/drifted text slot");
    }

    // G6: `assembleDeck` rejects 4:3 into 16:9, auto-scales 10in->13.333in same-aspect slides, and materializes foreign `<a:schemeClr>`
    {
      const baseDeck = Presentation.create({ title: "Base 16x9 13.333in" });
      baseDeck.slides.add({ background: "#FFFFFF" }).shapes.add({ name: "base_t", left: 80, top: 80, width: 400, height: 60, text: "基准页" });
      const basePath = path.join(tmpDir, "base_16x9.pptx");
      await baseDeck.save(basePath);

      // Build a legacy 10in x 5.625in (9144000 x 5143500 EMU) foreign deck with custom theme accent1=#FF2442 & `<a:schemeClr val="accent1">`
      const legacySrc = Presentation.create({ title: "Legacy 10in Deck" });
      legacySrc.slides.add({ background: "#FFFFFF" }).shapes.add({
        name: "legacy_box",
        left: 96,
        top: 72,
        width: 300,
        height: 90,
        fill: "#112233",
        text: "缩放与主题色验证",
        textStyle: { fontSize: 18, color: "#FFFFFF" },
      });
      const legMap = readZipBuffer(legacySrc.toPptxBuffer());
      legMap.set(
        "ppt/presentation.xml",
        Buffer.from(
          legMap.get("ppt/presentation.xml").toString("utf8").replace(/<p:sldSz\b[^>]+\/>/, '<p:sldSz cx="9144000" cy="5143500" type="screen16x9"/>'),
          "utf8"
        )
      );
      legMap.set(
        "ppt/theme/theme1.xml",
        Buffer.from(
          legMap.get("ppt/theme/theme1.xml").toString("utf8").replace(/<a:accent1>[\s\S]*?<\/a:accent1>/, '<a:accent1><a:srgbClr val="FF2442"/></a:accent1>'),
          "utf8"
        )
      );
      legMap.set(
        "ppt/slides/slide1.xml",
        Buffer.from(
          legMap.get("ppt/slides/slide1.xml").toString("utf8").replace(
            '<a:srgbClr val="112233"/>',
            '<a:schemeClr val="accent1"><a:alpha val="80000"/></a:schemeClr>'
          ),
          "utf8"
        )
      );
      const legacyPath = path.join(tmpDir, "legacy_10in.pptx");
      await fs.writeFile(legacyPath, buildZipBuffer([...legMap.entries()].map(([name, data]) => ({ name, data }))));

      const merged = await assembleDeck({
        base: "base",
        sources: { base: basePath, leg: legacyPath },
        slides: [{ from: "base", slide: 1 }, { from: "leg", slide: 1 }],
      });
      const mergedXml = readZipBuffer(merged.toPptxBuffer()).get("ppt/slides/slide2.xml").toString("utf8");
      // 96px * 9525 * (4/3) = 1219200 EMU; 18pt (1800) * (4/3) = 2400!
      assert.ok(mergedXml.includes(`x="${Math.round(96 * 9525 * (12192000 / 9144000))}"`), "Legacy 10in slide coordinates must auto-scale 1.333x to base 13.333in");
      assert.ok(mergedXml.includes('sz="2400"'), "Legacy 10in font size 18pt must auto-scale to 24pt (2400)");
      assert.ok(mergedXml.includes('<a:srgbClr val="FF2442"><a:alpha val="80000"/></a:srgbClr>'), "Foreign schemeClr must materialize to concrete srgbClr preserving child <a:alpha>");

      // Build a 4:3 incompatible deck (9144000 x 6858000) -> MUST THROW!
      const map43 = readZipBuffer(legacySrc.toPptxBuffer());
      map43.set(
        "ppt/presentation.xml",
        Buffer.from(
          map43.get("ppt/presentation.xml").toString("utf8").replace(/<p:sldSz\b[^>]+\/>/, '<p:sldSz cx="9144000" cy="6858000" type="screen4x3"/>'),
          "utf8"
        )
      );
      const path43 = path.join(tmpDir, "deck_4x3.pptx");
      await fs.writeFile(path43, buildZipBuffer([...map43.entries()].map(([name, data]) => ({ name, data }))));
      await assert.rejects(
        () => assembleDeck({ base: "base", sources: { base: basePath, s43: path43 }, slides: [{ from: "base", slide: 1 }, { from: "s43", slide: 1 }] }),
        /incompatible slide aspect ratio/
      );
    }

    // G7: `verify --master` enforces `master_verified.json` BY DEFAULT (without needing `--require-master-receipt`), and allows explicit `--allow-unverified-master`
    {
      const rDir = path.join(tmpDir, "default_receipt_gate");
      await fs.mkdir(rDir, { recursive: true });
      const mDeck = Presentation.create({ title: "Receipt Master" });
      mDeck.slides.add({ background: "#FFFFFF" }).shapes.add({ name: "slot:t1", left: 80, top: 80, width: 600, height: 60, text: "默认签收校验母版", textStyle: { fontSize: 24, color: "#111827" } });
      const rMaster = path.join(rDir, "masters.pptx");
      await mDeck.save(rMaster);
      const cDeck = Presentation.create({ title: "Receipt Candidate" });
      cDeck.slides.add({ background: "#FFFFFF" }).shapes.add({ name: "slot:t1", left: 80, top: 80, width: 600, height: 60, text: "正式填槽后的页面主标题", textStyle: { fontSize: 24, color: "#111827" } });
      const rCand = path.join(rDir, "candidate.pptx");
      await cDeck.save(rCand);

      // Without receipt AND without `--require-master-receipt` -> MUST FAIL by default!
      const defFail = spawnSync(
        process.execPath,
        [deckCliPath, "verify", "--pptx", rCand, "--master", rMaster, "--out", path.join(rDir, "qa_fail")],
        { encoding: "utf8" }
      );
      assert.notEqual(defFail.status, 0, "verify --master must reject missing master_verified.json BY DEFAULT");
      assert.ok((defFail.stderr || "").includes("MASTER_RECEIPT_MISSING"), `Expected MASTER_RECEIPT_MISSING, got: ${defFail.stderr}`);

      // With explicit `--allow-unverified-master` -> MUST SUCCEED and record `bypassed_explicitly`!
      const allowOk = spawnSync(
        process.execPath,
        [deckCliPath, "verify", "--pptx", rCand, "--master", rMaster, "--allow-unverified-master", "--out", path.join(rDir, "qa_allow")],
        { encoding: "utf8" }
      );
      assert.equal(allowOk.status, 0, `verify --master --allow-unverified-master should succeed: ${allowOk.stderr}`);
      const allowJson = JSON.parse(allowOk.stdout);
      assert.equal(allowJson.masterReceipt.status, "bypassed_explicitly");
      assert.equal(allowJson.twoStageAudit.enforced, true);
    }

    // G8: `verify-master` blocks `tiny_dummy_photo_slot` bypass (1 tiny 20x20 image vs photo-rich ref) when full visual toolchain is available
    {
      const envCheck = spawnSync(process.execPath, [deckCliPath, "check-env", "--no-update-check"], { encoding: "utf8" });
      const envJson = envCheck.status === 0 ? JSON.parse(envCheck.stdout) : null;
      if ((envJson?.mode === "full-visual" || envJson?.mode === "ooxml-preview") && envJson?.toolchain?.hasPillow) {
        const dDir = path.join(tmpDir, "dummy_photo_gate");
        const dRefs = path.join(dDir, "refs");
        await fs.mkdir(dRefs, { recursive: true });
        // Synthesize a photo-rich colorful high-variance reference image (`refPhotoTilePct >> 25%`)
        const photoW = 640, photoH = 360;
        const pRgba = new Uint8Array(photoW * photoH * 4);
        for (let y = 0; y < photoH; y++) {
          for (let x = 0; x < photoW; x++) {
            const off = (y * photoW + x) * 4;
            pRgba[off] = (x * 7 + y * 3 + ((x ^ y) * 11)) & 255;
            pRgba[off + 1] = (x * 5 + y * 13 + ((x * y) >> 3)) & 255;
            pRgba[off + 2] = (x * 11 + y * 7 + ((x + y) * 9)) & 255;
            pRgba[off + 3] = 255;
          }
        }
        await fs.writeFile(path.join(dRefs, "ref_01.png"), encodeRgbaPng(photoW, photoH, pRgba));

        const dummyMaster = Presentation.create({ title: "Tiny Dummy Photo Master" });
        const dm = dummyMaster.slides.add({ background: "#FFFFFF" });
        dm.images.add({ name: "slot:tiny_cheat", path: imgA, left: 20, top: 20, width: 20, height: 20 });
        dm.shapes.add({ name: "slot:title", left: 80, top: 80, width: 600, height: 60, text: "假图占位绕过测试", textStyle: { fontSize: 24, color: "#111827" } });
        const dmPath = path.join(dDir, "dummy_master.pptx");
        await dummyMaster.save(dmPath);

        const dmRes = spawnSync(
          process.execPath,
          [deckCliPath, "verify-master", "--pptx", dmPath, "--ref-dir", dRefs, "--out", path.join(dDir, "qa")],
          { encoding: "utf8" }
        );
        assert.notEqual(dmRes.status, 0, "Tiny 20x20 dummy image on photo-rich ref must fail verify-master");
        const dmJson = JSON.parse(dmRes.stdout);
        assert.equal(dmJson.photoSlotAuditPassed, false);
        assert.equal(dmJson.xrayBatches.length, 0, "verify-master must default to 2-panel side-by-side without generating 3-panel xray batches");
        assert.ok(dmJson.missingPhotoSlotIssues.some((x) => x.code === "tiny_dummy_photo_slot"), `Expected tiny_dummy_photo_slot, got: ${JSON.stringify(dmJson.missingPhotoSlotIssues)}`);
      }
    }

    // G9: Pure raster PDF in `pdf-to-master` cleanly falls back to bitmap route (no fake stub masters.pptx!)
    {
      const pyCheck = spawnSync("python3", ["-c", "import pymupdf, PIL"], { encoding: "utf8" });
      if (pyCheck.status === 0) {
        const rasDir = path.join(tmpDir, "raster_fallback");
        await fs.mkdir(rasDir, { recursive: true });
        const rasPdf = path.join(rasDir, "pure_raster.pdf");
        const mkRasPy = `
from PIL import Image
im = Image.new("RGB", (640, 360), (240, 236, 228))
im.save(${JSON.stringify(rasPdf)}, "PDF")
`;
        assert.equal(spawnSync("python3", ["-c", mkRasPy], { encoding: "utf8" }).status, 0);
        const outDir = path.join(rasDir, "out");
        const p2m = spawnSync(
          process.execPath,
          [deckCliPath, "pdf-to-master", "--pdf", rasPdf, "--pages", "1", "--out", outDir],
          { encoding: "utf8" }
        );
        assert.equal(p2m.status, 0, `pdf-to-master pure raster fallback failed:\n${p2m.stderr}`);
        const p2mJson = JSON.parse(p2m.stdout);
        assert.equal(p2mJson.mode, "fallback_to_bitmap");
        assert.equal(p2mJson.mastersPptx, null);
        assert.equal(await fs.stat(path.join(outDir, "masters.pptx")).then(() => true, () => false), false, "Pure raster PDF must NOT write a fake stub masters.pptx");
        assert.equal(await fs.stat(path.join(outDir, "master_refs", "m01_p01.png")).then(() => true, () => false), true, "Pure raster fallback must export master_refs PNG");
      }
      // Mixed PDF raster page must NOT emit fake slot:* names
      const mixPath = path.join(tmpDir, "mixed_raster.pptx");
      await compilePdfVectorSpecToMasterPptx({
        outPptxPath: mixPath,
        placeholdersDir: path.join(tmpDir, "mixed_ph"),
        pages: [{ page: 1, pdfKind: "raster", slideBgHex: "#FFFFFF" }],
      });
      const mixXml = readZipBuffer(await fs.readFile(mixPath)).get("ppt/slides/slide1.xml").toString("utf8");
      assert.ok(!mixXml.includes('name="slot:'), "Unrebuilt raster page must not emit fake slot:* elements");
    }

    console.log("  [PASS] v0.6.1 Red-Blue Hardening & Pure-Raster Bitmap Fallback verified!");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testTrialIndexLazyRefreshAnd404Recovery() {
  console.log("[8/8] Testing LocalStandaloneProvider lazy 24h TTL + ETag revalidation + offline fallback + 404 recovery...");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym-trial-ttl-"));
  const { gzipSync } = await import("node:zlib");
  const { LocalStandaloneProvider } = await import("../../packages/pptx-kit/index.mjs");

  const dbV1 = Buffer.from("SQLITE_MOCK_DB_V1");
  const dbV2 = Buffer.from("SQLITE_MOCK_DB_V2_UPDATED");
  let currentVersion = 1;
  let headCount = 0;
  let getCount = 0;
  let serverDown = false;

  const server = http.createServer((req, res) => {
    if (serverDown) {
      res.writeHead(503);
      res.end("down");
      return;
    }
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/ppt-index-trial.db.gz") {
      const etag = currentVersion === 1 ? '"etag-v1"' : '"etag-v2"';
      if (req.method === "HEAD") {
        headCount++;
        res.writeHead(200, { ETag: etag });
        res.end();
        return;
      }
      if (req.method === "GET") {
        getCount++;
        const payload = gzipSync(currentVersion === 1 ? dbV1 : dbV2);
        res.writeHead(200, { ETag: etag, "Content-Type": "application/gzip" });
        res.end(payload);
        return;
      }
    }
    if (u.pathname === "/previews/CP_deleted_tier1.png") {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Initial sync downloads V1
    const p1 = new LocalStandaloneProvider({
      cacheDir: tmpDir,
      trialBaseUrl: baseUrl,
      enablePublicTrial: true,
      indexTtlMs: 60_000,
    });
    const s1 = await p1.syncSlideIndex();
    assert.equal(s1.cached, false);
    assert.equal(s1.etag, '"etag-v1"');
    assert.equal(getCount, 1);
    assert.equal(headCount, 0);

    // 2. Within TTL -> 0 network calls!
    const s2 = await p1.syncSlideIndex();
    assert.equal(s2.cached, true);
    assert.equal(s2.source, "public-trial-cache");
    assert.equal(getCount, 1);
    assert.equal(headCount, 0);

    // 3. After TTL with SAME ETag -> HEAD only, 0 full GET downloads!
    const pExpired = new LocalStandaloneProvider({
      cacheDir: tmpDir,
      trialBaseUrl: baseUrl,
      enablePublicTrial: true,
      indexTtlMs: 1,
    });
    await new Promise((r) => setTimeout(r, 15));
    const s3 = await pExpired.syncSlideIndex();
    assert.equal(s3.cached, true);
    assert.equal(s3.revalidated, true);
    assert.equal(s3.source, "public-trial-cache-etag");
    assert.equal(headCount, 1);
    assert.equal(getCount, 1);

    // 4. After TTL when server is down -> graceful offline fallback!
    serverDown = true;
    await new Promise((r) => setTimeout(r, 15));
    const sOffline = await pExpired.syncSlideIndex();
    assert.equal(sOffline.cached, true);
    assert.equal(sOffline.source, "public-trial-cache-offline-fallback");
    assert.equal(getCount, 1);
    serverDown = false;

    // 5. After TTL with CHANGED ETag -> downloads V2 atomically!
    currentVersion = 2;
    const pFresh = new LocalStandaloneProvider({
      cacheDir: tmpDir,
      trialBaseUrl: baseUrl,
      enablePublicTrial: true,
      indexTtlMs: 1,
    });
    await new Promise((r) => setTimeout(r, 15));
    const s4 = await pFresh.syncSlideIndex();
    assert.equal(s4.cached, false);
    assert.equal(s4.etag, '"etag-v2"');
    assert.equal(getCount, 2);
    assert.equal((await fs.readFile(pFresh.trialIndexDbPath)).toString("utf8"), dbV2.toString("utf8"));

    // 6. On 404 preview PNG -> automatically force-refreshes index once and tags PREVIEW_NOT_FOUND
    let err404 = null;
    try {
      await pFresh.fetchAsset({ kind: "preview", contentPageId: "CP_deleted_tier1" });
    } catch (err) {
      err404 = err;
    }
    assert.ok(err404, "Expected 404 preview to throw structured error");
    assert.equal(err404.code, "PREVIEW_NOT_FOUND");
    assert.equal(err404.indexRefreshed, true);
    assert.equal(getCount, 3, "Expected single-flight force refresh on first 404");

    console.log("  [PASS] Lazy 24h TTL + ETag revalidation + offline fallback + 404 auto-refresh verified!");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

// ============================================================================
// 9. Test Dual-Layer Visual Dedup (`preview_sha256` & Trial Fingerprint),
//    Lookbook vs Commercial Isolation, and Left-Hand Board Source Panes
// ============================================================================
async function testVisualDedupLookbookAndBoardSources() {
  console.log("[9/9] Testing visual dedup, lookbook isolation & selection-board source panes...");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "yuanmou-v066-test-"));
  const cliPath = path.join(REPO_ROOT, "skills/yuanmou-ppt/scripts/provider_cli.mjs");
  try {
    // 9.1 DB WITH `preview_sha256` column (master/lite schema)
    const dbShaPath = path.join(tmpDir, "with-sha.db");
    const db1 = new DatabaseSync(dbShaPath);
    db1.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        full_sha256 TEXT,
        physical_page INTEGER,
        file_name TEXT,
        page_type TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        layout TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        diagram_family TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        result_slots INTEGER,
        white_background INTEGER,
        archetype TEXT,
        transferability TEXT,
        capacity_tier TEXT,
        aesthetic_tier INTEGER,
        tone_chrome TEXT,
        preview_file TEXT,
        preview_sha256 TEXT
      );
    `);
    const ins1 = db1.prepare(`
      INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Two identical clones across two renamed decks (same preview_sha256!)
    ins1.run("CP_clone_a", "deck_a", 1, "项目A方案.pdf", "正文页", "案例展示", "品牌推广", "三列对比", "极简浅冷灰纯色背景左置横标右置三竖卡", "极简浅底", "comparison", 0, 4, 0, 1, "comparison_table", "universal", "compact", 5, "light:frameless", "CP_clone_a.png", "sha_identical_001");
    ins1.run("CP_clone_b", "deck_b", 1, "项目B改名方案.pdf", "正文页", "案例展示", "品牌推广", "三列对比", "极简浅冷灰纯色背景左置横标右置三竖卡", "极简浅底", "comparison", 0, 4, 0, 1, "comparison_table", "universal", "compact", 5, "light:frameless", "CP_clone_b.png", "sha_identical_001");
    // Real clean business comparison table (universal, 4-star)
    ins1.run("CP_real_biz", "deck_c", 2, "战略对比分析.pptx", "正文页", "案例展示", "商业竞争分析", "左右对比表", "清晰双栏文字对比表含四个结构维度与顶部结论条", "清爽白底商务", "comparison", 0, 6, 0, 1, "comparison_table", "universal", "tabular", 4, "light:frameless", "CP_real_biz.png", "sha_real_biz_002");
    // High-end silk scarf lookbook (4-star, scene_specific, editorial_freeform)
    ins1.run("CP_lookbook", "deck_d", 5, "茶饮品牌升级画册.pdf", "正文页", "作品展示", "视觉画册", "对开画册", "暖驼底中央置对开花册左页丝巾微距右页纹样插画", "杂志质感高定", null, 2, 2, 0, 1, "editorial_freeform", "scene_specific", "compact", 4, "light:frameless", "CP_lookbook.png", "sha_lookbook_003");
    // Mediocre 3-star editorial slide (universal)
    ins1.run("CP_avg_edit", "deck_e", 3, "常规汇报模板.pptx", "正文页", "方法论", "视觉画册", "左右分栏", "普通左右文字配图排版常规办公模板风格", "普通办公风", null, 1, 4, 0, 1, "editorial_freeform", "universal", "compact", 3, "light:frameless", "CP_avg_edit.png", "sha_avg_edit_004");
    db1.close();

    clearSlideIndexCache();
    // Test A: preview_sha256 deduplicates CP_clone_a / CP_clone_b
    const resDedup = await querySlideIndexDb(dbShaPath, { archetype: "comparison_table", limit: 5 }, "local");
    const cloneHits = resDedup.filter((x) => x.contentPageId === "CP_clone_a" || x.contentPageId === "CP_clone_b");
    assert.equal(cloneHits.length, 1, "Expected identical preview_sha256 clones to be deduplicated to 1 slot");
    assert.ok(cloneHits[0].visualDedupKey === "sha:sha_identical_001");

    // Test B: excludeVisualKeys blocks the sibling clone on the next page!
    const resNextPage = await querySlideIndexDb(
      dbShaPath,
      { archetype: "comparison_table", excludeVisualKeys: [cloneHits[0].visualDedupKey], limit: 5 },
      "local"
    );
    assert.equal(
      resNextPage.some((x) => x.contentPageId === "CP_clone_a" || x.contentPageId === "CP_clone_b"),
      false,
      "Expected excludeVisualKeys to suppress sibling visual clone across pages"
    );

    // Test C: Generic commercial case search suppresses scene_specific lookbook; lookbook query promotes it!
    const resBizCase = await querySlideIndexDb(dbShaPath, { purpose: "案例展示", archetype: "comparison_table", limit: 5 }, "local");
    const idxBiz = resBizCase.findIndex((x) => x.contentPageId === "CP_real_biz");
    const idxLookBiz = resBizCase.findIndex((x) => x.contentPageId === "CP_lookbook");
    assert.ok(idxBiz >= 0 && (idxLookBiz === -1 || idxBiz < idxLookBiz), "Business case search must rank universal business slide ahead of scene_specific lookbook");

    const resLookbook = await querySlideIndexDb(
      dbShaPath,
      { archetype: "editorial_freeform", topic: "视觉画册", allowSceneSpecific: true, crossDomain: true, limit: 5 },
      "local"
    );
    assert.equal(resLookbook[0].contentPageId, "CP_lookbook", "Explicit lookbook query with allowSceneSpecific must promote 4-star high-end lookbook to #1");
    assert.ok(resLookbook[0].matchReasons?.includes("画册/视觉专属"));

    // 9.2 DB WITHOUT `preview_sha256` column (simulating R2 public trial DB!)
    const dbNoShaPath = path.join(tmpDir, "trial-no-sha.db");
    const db2 = new DatabaseSync(dbNoShaPath);
    db2.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        file_name TEXT,
        page_type TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        layout TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        diagram_family TEXT,
        image_slots INTEGER,
        text_slots INTEGER,
        result_slots INTEGER,
        white_background INTEGER,
        archetype TEXT,
        transferability TEXT,
        capacity_tier TEXT,
        aesthetic_tier INTEGER,
        tone_chrome TEXT,
        preview_file TEXT
      );
    `);
    const ins2 = db2.prepare(`INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    ins2.run("CP_t1", "方案一.pdf", "正文页", "案例展示", "品牌", "三列对比", "极简浅冷灰纯色背景左置大悦城横标右侧并列三张竖卡", "极简浅灰底", "comparison", 3, 4, 0, 1, "comparison_table", "universal", "compact", 5, "light:frameless", "CP_t1.png");
    ins2.run("CP_t2", "方案二.pdf", "正文页", "案例展示", "品牌", "三列对比", "极简浅冷灰纯色背景左置大悦城横标右侧并列三张竖卡", "极简浅灰底", "comparison", 3, 4, 0, 1, "comparison_table", "universal", "compact", 5, "light:frameless", "CP_t2.png");
    ins2.run("CP_t3", "方案三.pptx", "正文页", "方法论", "咨询", "四列矩阵", "顶部蓝色标题栏中部四列等宽业务能力卡片与底部总结", "清爽商务白底", "matrix", 0, 6, 0, 1, "matrix_grid", "universal", "compact", 4, "light:frameless", "CP_t3.png");
    db2.close();

    clearSlideIndexCache();
    const resNoSha = await querySlideIndexDb(dbNoShaPath, { archetype: "comparison_table", limit: 5 }, "local");
    const trialCloneHits = resNoSha.filter((x) => x.contentPageId === "CP_t1" || x.contentPageId === "CP_t2");
    assert.equal(trialCloneHits.length, 1, "Expected fallback visual fingerprint to deduplicate clones when preview_sha256 column is absent");
    assert.ok(trialCloneHits[0].visualDedupKey?.startsWith("fp:"));

    // 9.3 CLI end-to-end test: batch-search left source panes (image, inline md, md file, missing warning) + single search --source-md-file
    const localLibDir = path.join(tmpDir, "local_lib");
    const previewsDir = path.join(localLibDir, "previews");
    await fs.mkdir(previewsDir, { recursive: true });
    await fs.copyFile(dbShaPath, path.join(localLibDir, "ppt-index.db"));
    const dummyPng = encodeRgbaPng(16, 9, Buffer.alloc(16 * 9 * 4, 200));
    const srcImgPath = path.join(tmpDir, "src_slide_1.png");
    await fs.writeFile(srcImgPath, dummyPng);
    for (const id of ["CP_clone_a", "CP_clone_b", "CP_real_biz", "CP_lookbook", "CP_avg_edit"]) {
      await fs.writeFile(path.join(previewsDir, `${id}.png`), dummyPng);
    }
    const srcMdFilePath = path.join(tmpDir, "p2_doc.md");
    await fs.writeFile(srcMdFilePath, "原始资料段落：2026 Q3 营收增长 38%，核销率达 72%。", "utf8");

    const planPath = path.join(tmpDir, "plan.json");
    await fs.writeFile(
      planPath,
      JSON.stringify({
        deck: { title: "测试看板源对照" },
        pages: [
          {
            pageId: "p1",
            pageBadge: "P1",
            pageTitle: "原稿图改版页",
            archetype: "comparison_table",
            sourceImagePath: "./src_slide_1.png",
          },
          {
            pageId: "p2",
            pageBadge: "P2",
            pageTitle: "Word原文对照页",
            archetype: "comparison_table",
            copyPolicy: "preserve",
            sourceMarkdownFile: "./p2_doc.md",
          },
          {
            pageId: "p3",
            pageBadge: "P3",
            pageTitle: "一句话策划文案页",
            archetype: "editorial_freeform",
            topic: "视觉画册",
            allowSceneSpecific: true,
            sourceMarkdown: "核心论点：东方丝巾高定视觉升级\n- 材质微距细节\n- 礼盒纹样延展",
          },
          {
            pageId: "p4",
            pageBadge: "P4",
            pageTitle: "缺源告警测试页",
            brief: "仅有简短摘要",
            archetype: "comparison_table",
          },
        ],
      }),
      "utf8"
    );

    const boardHtmlPath = path.join(tmpDir, "board.html");
    const env = { ...process.env, YUANMOU_LOCAL_DIR: localLibDir, YUANMOU_OFFLINE: "1" };
    const batchRes = spawnSync(
      process.execPath,
      [cliPath, "batch-search", "--provider", "local", "--plan", planPath, "--out", boardHtmlPath, "--limit", "3"],
      { encoding: "utf8", env }
    );
    assert.equal(batchRes.status, 0, `batch-search failed: ${batchRes.stderr}`);
    const batchJson = JSON.parse(batchRes.stdout);
    assert.deepEqual(batchJson.missingSourcePages, ["P4"], "Expected missingSourcePages to flag only P4");
    assert.ok(Array.isArray(batchJson.warnings) && batchJson.warnings.length === 1, "Expected structured warning for missing source");

    // Cross-page visual dedup check: P1 picks one clone, P2 must NOT get the sibling clone!
    const p1Ids = batchJson.sections[0].candidates.map((c) => c.contentPageId);
    const p2Ids = batchJson.sections[1].candidates.map((c) => c.contentPageId);
    assert.equal(p1Ids.filter((id) => id.startsWith("CP_clone_")).length, 1);
    assert.equal(p2Ids.filter((id) => id.startsWith("CP_clone_")).length, 0, "Expected batch-search cross-page visual dedup to block sibling clone on P2");

    const boardHtml = await fs.readFile(boardHtmlPath, "utf8");
    assert.ok(boardHtml.includes("原稿页面参考（点击放大）"), "Expected P1 slide image source header");
    assert.ok(boardHtml.includes("原始资料文本（逐字对照）"), "Expected P2 verbatim doc source header");
    assert.ok(boardHtml.includes("原始资料段落：2026 Q3 营收增长 38%"), "Expected P2 markdown file content");
    assert.ok(boardHtml.includes("本页策划文案（拟上屏要点）"), "Expected P3 planned copy source header");
    assert.ok(boardHtml.includes("东方丝巾高定视觉升级"), "Expected P3 inline markdown content");
    assert.ok(boardHtml.includes("原稿/原文未传入（仅摘要）"), "Expected P4 missing-source fallback notice");

    // Single search-slides --source-md-file test
    const singleBoardPath = path.join(tmpDir, "single_board.html");
    const singleRes = spawnSync(
      process.execPath,
      [
        cliPath,
        "search-slides",
        "--provider",
        "local",
        "--archetype",
        "comparison_table",
        "--copy-policy",
        "preserve",
        "--source-md-file",
        srcMdFilePath,
        "--out",
        singleBoardPath,
        "--limit",
        "3",
      ],
      { encoding: "utf8", env }
    );
    assert.equal(singleRes.status, 0, `search-slides failed: ${singleRes.stderr}`);
    const singleJson = JSON.parse(singleRes.stdout);
    assert.equal(singleJson.missingSourcePages, undefined, "Expected no missingSourcePages when --source-md-file is passed");
    const singleHtml = await fs.readFile(singleBoardPath, "utf8");
    assert.ok(singleHtml.includes("原始资料文本（逐字对照）") && singleHtml.includes("2026 Q3 营收增长 38%"));

    console.log("  [PASS] Dual-layer visual dedup, cross-page clone block, lookbook isolation & left-hand board source panes verified!");
  } finally {
    clearSlideIndexCache();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testImportedNotesUnchangedSlotAndNarrowOrphan() {
  console.log("\n=== [10/10] Testing ImportedSlide.notes, unchanged_slot_leak & narrow_shape_orphan_wrap ===");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_v066_gates_"));
  try {
    // 1) Build a Phase-1 master with a long placeholder slot, a short badge slot ("01"), a fixed slot, and an ellipse
    const masterDeck = Presentation.create({ title: "Phase-1 Master" });
    const ms = masterDeck.slides.add({ background: "#F8FAFC" });
    ms.shapes.add({
      name: "slot:badge",
      geometry: "roundRect",
      borderRadius: 6,
      position: { left: 60, top: 40, width: 48, height: 32 },
      fill: "#1E293B",
      line: { fill: "none" },
      text: "01",
      textStyle: { fontSize: 14, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
    });
    ms.shapes.add({
      name: "slot:fixed_brand",
      geometry: "textbox",
      position: { left: 120, top: 40, width: 320, height: 32 },
      text: "渊眸策略官方演示框架体系",
      textStyle: { fontSize: 13, color: "#64748B" },
    });
    ms.shapes.add({
      name: "slot:right_head",
      geometry: "roundRect",
      borderRadius: 8,
      position: { left: 60, top: 100, width: 520, height: 48 },
      fill: "#0F3A7D",
      line: { fill: "none" },
      text: "右卡抬头占位：核心增长路径总结",
      textStyle: { fontSize: 18, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
    });
    ms.shapes.add({
      name: "slot:circle_node",
      geometry: "ellipse",
      position: { left: 120, top: 220, width: 112, height: 112 },
      fill: "#8C6D46",
      line: { fill: "none" },
      text: "占位",
      textStyle: { fontSize: 14, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
    });
    const masterPath = path.join(tmpDir, "masters.pptx");
    await masterDeck.save(masterPath);

    // 2) Assemble Phase-2 deck: leave `slot:right_head` untouched (must trigger unchanged_slot_leak!),
    //    put "门牌地址" in tight ellipse (must trigger narrow_shape_orphan_wrap!), and write multi-line notes!
    const badPhase2 = await assembleDeck({
      base: masterPath,
      sources: { m: masterPath },
      slides: [{ from: "m", slide: 1 }],
    });
    const sBad = badPhase2.slides.getItem(0);
    sBad.getSlot("slot:circle_node").text.set("门牌地址");
    sBad.setNotes("【第一行开场】\n第二行补充细节\n\n第三行收尾");
    const badPath = path.join(tmpDir, "phase2_bad.pptx");
    await badPhase2.save(badPath);

    // Verify speaker notes round-trip & OOXML multi-paragraph structure
    const badZip = readZipBuffer(await fs.readFile(badPath));
    const notesXml = badZip.get("ppt/notesSlides/notesSlide1.xml")?.toString("utf8") || "";
    assert.ok(notesXml.includes("【第一行开场】") && notesXml.includes("第二行补充细节"), "Expected notesSlide1.xml written by ImportedSlide.setNotes");
    assert.ok((notesXml.match(/<a:p>/g) || []).length >= 4, "Expected multi-line notes split into distinct <a:p> paragraphs");
    const ctXml = badZip.get("[Content_Types].xml")?.toString("utf8") || "";
    assert.ok(ctXml.includes('PartName="/ppt/notesSlides/notesSlide1.xml"'), "Expected notesSlide1.xml override in [Content_Types].xml");
    const reloaded = await Presentation.load(badPath);
    assert.equal(reloaded.slides.getItem(0).notes.text, "【第一行开场】\n第二行补充细节\n\n第三行收尾");

    // Verify unchanged_slot_leak catches `slot:right_head` while exempting `slot:badge` ("01") and `slot:fixed_brand`!
    const badMasterAudit = await auditMasterSlotIntegrity({
      masterPptxPath: masterPath,
      finalPptxPath: badPath,
      slideMap: [{ slide: 1, masterSlide: 1 }],
    });
    assert.equal(badMasterAudit.passed, false, "Expected auditMasterSlotIntegrity to fail on unchanged long slot");
    const leakSlots = badMasterAudit.issues.filter((i) => i.code === "unchanged_slot_leak").map((i) => i.slot);
    assert.deepEqual(leakSlots, ["slot:right_head"], "Expected ONLY slot:right_head flagged (badge & slot:fixed_* exempted)");

    // Verify narrow_shape_orphan_wrap catches "门牌地址" inside 104px ellipse (inscribed ~58px)!
    let orphanErr = null;
    try {
      await finalizeDeck({
        candidatePptxPath: badPath,
        outputPath: path.join(tmpDir, "out_bad.pptx"),
        renderSlides: false,
      });
    } catch (e) {
      orphanErr = e;
    }
    assert.ok(orphanErr && orphanErr.validationReport, "Expected finalizeDeck to block narrow_shape_orphan_wrap");
    assert.ok(
      orphanErr.validationReport.issues.some((i) => i.code === "narrow_shape_orphan_wrap" && i.element === "slot:circle_node"),
      "Expected narrow_shape_orphan_wrap on slot:circle_node"
    );

    // 3) Fix both issues & clear notes -> must pass cleanly and remove notesSlide1.xml cleanly!
    const goodPhase2 = await assembleDeck({
      base: masterPath,
      sources: { m: masterPath },
      slides: [{ from: "m", slide: 1 }],
    });
    const sGood = goodPhase2.slides.getItem(0);
    sGood.getSlot("slot:right_head").text.set("四步闭环让本地用户一搜即见");
    sGood.getSlot("slot:circle_node").text.set("门牌号");
    sGood.notes.text = "保留演讲备注行一\n保留演讲备注行二";
    const goodPath = path.join(tmpDir, "phase2_good.pptx");
    await goodPhase2.save(goodPath);

    const goodMasterAudit = await auditMasterSlotIntegrity({
      masterPptxPath: masterPath,
      finalPptxPath: goodPath,
      slideMap: [{ slide: 1, masterSlide: 1 }],
    });
    assert.equal(goodMasterAudit.passed, true, `Expected good masterAudit to pass, got: ${JSON.stringify(goodMasterAudit.issues)}`);

    const goodFin = await finalizeDeck({
      candidatePptxPath: goodPath,
      outputPath: path.join(tmpDir, "out_good.pptx"),
      renderSlides: false,
    });
    assert.equal(goodFin.passed, true, "Expected fixed ellipse (3-char CJK) to pass finalizeDeck");

    // Verify clearing notes removes the part and Content_Types override
    const clearedDeck = await Presentation.load(goodPath);
    clearedDeck.slides.getItem(0).notes.text = "";
    const clearedPath = path.join(tmpDir, "phase2_cleared.pptx");
    await clearedDeck.save(clearedPath);
    const clearedZip = readZipBuffer(await fs.readFile(clearedPath));
    assert.equal(clearedZip.has("ppt/notesSlides/notesSlide1.xml"), false, "Expected cleared notesSlide1.xml removed");
    assert.equal(
      (clearedZip.get("[Content_Types].xml")?.toString("utf8") || "").includes("notesSlide1.xml"),
      false,
      "Expected cleared notesSlide1.xml override removed from [Content_Types].xml"
    );

    // 4) Bidirectional chart gating + subtype preference + no false positive on "三大支柱 / 闭环"
    const chartDbPath = path.join(tmpDir, "chart_gate.db");
    const cdb = new DatabaseSync(chartDbPath);
    cdb.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        file_name TEXT,
        page_status TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        page_type TEXT,
        layout TEXT,
        logic TEXT,
        local_graphics TEXT,
        visual_traits TEXT,
        background TEXT,
        text_slots INTEGER,
        image_slots INTEGER,
        result_slots INTEGER,
        white_background INTEGER,
        raw_title TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        preview_sha256 TEXT,
        archetype TEXT,
        transferability TEXT,
        capacity_tier TEXT,
        aesthetic_tier INTEGER,
        tone_chrome TEXT
      );
    `);
    const ins = cdb.prepare(`
      INSERT INTO pages (
        content_page_id, file_name, page_status, business_purpose, business_topic, page_type,
        layout, logic, local_graphics, visual_traits, background,
        text_slots, image_slots, result_slots, white_background,
        raw_title, raw_layout, raw_visual, preview_sha256,
        archetype, transferability, capacity_tier, aesthetic_tier, tone_chrome
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    // Clean editorial slide mentioning "三大支柱" and "闭环" (MUST NOT be misclassified as hasChart!)
    ins.run("CP_clean_pillar", "d1.pptx", "可核", "执行策略", "战略", "正文页", "三栏卡片", "并列", "三大支柱闭环结构", "极简白底", "浅色", 4, 0, 0, 1, "战略三大支柱与增长闭环", "顶部标题下三大支柱卡片与底部闭环基座", "白底极简高级", "sha_clean_1", "editorial_freeform", "universal", "compact", 5, "light:frameless");
    // Chart-heavy slide mistakenly tagged as editorial_freeform (bar chart)
    ins.run("CP_chart_bar", "d2.pptx", "可核", "洞察分析", "增长", "正文页", "图表分析", "对比", "分组柱状图与折线图", "白底蓝红", "浅色", 4, 0, 0, 1, "2025营收柱状图", "主体满宽分组柱状图叠加同比折线图", "白底商务图表", "sha_bar_2", "editorial_freeform", "universal", "compact", 5, "light:frameless");
    // Pie/ring chart slide properly tagged as dual_chart_insight
    ins.run("CP_chart_pie", "d3.pptx", "可核", "洞察分析", "渠道", "正文页", "双图洞察", "对比", "双层环形图与占比", "白底红灰", "浅色", 4, 0, 0, 1, "各渠道占比环形图", "左侧双层环形图展示各渠道占比，右侧三要点", "白底现代数据", "sha_pie_3", "dual_chart_insight", "universal", "compact", 5, "light:frameless");
    // Zero-chart slide mistakenly tagged as dual_chart_insight (like #24)
    ins.run("CP_zero_chart", "d4.pptx", "可核", "洞察分析", "传播", "正文页", "三栏图标", "并列", "三个线性小图标", "纯白极简", "浅色", 4, 0, 0, 1, "双管齐下三重突围", "纯白底居中三枚线性图标与三段说明文字", "纯白留白", "sha_zero_4", "dual_chart_insight", "universal", "compact", 5, "light:frameless");
    cdb.close();

    // Case A: Normal editorial_freeform without chart intent -> CP_clean_pillar MUST beat CP_chart_bar (and hasChart=false for 支柱/闭环!)
    clearSlideIndexCache();
    const normRes = await querySlideIndexDb(chartDbPath, { archetype: "editorial_freeform", capacityTier: "compact", limit: 4 }, "local");
    assert.equal(normRes[0].contentPageId, "CP_clean_pillar", "Expected clean non-chart slide #1 for normal editorial_freeform");
    assert.equal(normRes[0].hasChart, false, "Expected 三大支柱/闭环 NOT misclassified as hasChart");
    const barInNorm = normRes.find((x) => x.contentPageId === "CP_chart_bar");
    assert.ok(normRes[0].matchScore - barInNorm.matchScore >= 20, "Expected chart slide isolated by ~24pts on normal editorial_freeform");

    // Case B: dual_chart_insight -> CP_chart_pie MUST beat zero-chart CP_zero_chart!
    const dualRes = await querySlideIndexDb(chartDbPath, { archetype: "dual_chart_insight", capacityTier: "compact", limit: 4 }, "local");
    assert.equal(dualRes[0].contentPageId, "CP_chart_pie", "Expected real chart slide #1 for dual_chart_insight");
    const zeroInDual = dualRes.find((x) => x.contentPageId === "CP_zero_chart");
    assert.ok(dualRes[0].matchScore - zeroInDual.matchScore >= 40, "Expected zero-chart fake dual_chart_insight heavily penalized");

    // Case C: pageTitle mentions "各渠道占比环图" even without explicit hasChart -> CP_chart_pie gets subtype boost over CP_chart_bar!
    const titleRes = await querySlideIndexDb(chartDbPath, { archetype: "editorial_freeform", pageTitle: "2026 各渠道占比环图拆解", limit: 4 }, "local");
    assert.equal(titleRes[0].contentPageId, "CP_chart_pie", "Expected pageTitle '环图' to auto-infer chart intent + pie subtype boost");

    console.log("  [PASS] ImportedSlide.notes, unchanged_slot_leak, narrow_shape_orphan_wrap & bidirectional chart gating verified!");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testCrossLingualI18nAndSpecExtractor() {
  console.log("\n=== [11/11] Testing Cross-Lingual i18n, Dual-Script Fonts, Chart Locale, English SQLite & extractDesignSpec ===");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym-i18n-v067-"));
  try {
    // 1) Dual-script font pairing, safe Western fonts (Aptos/Inter/Segoe UI), English chart `.xlsx` ("Category"/"Series 1"), & notes lang
    const enDeck = Presentation.create({
      title: "Q3 Global Launch & IMC Pitch",
      latinFont: "Aptos",
      eaFont: "PingFang SC",
      lang: "en-US",
    });
    const es1 = enDeck.slides.add({ background: "#FFFFFF" });
    es1.shapes.add({
      name: "slot:title",
      geometry: "textbox",
      position: { left: 64, top: 44, width: 1120, height: 56 },
      text: "Creator Seeding Lifted Q3 Paid ROAS by 42% Across North America",
      textStyle: { fontSize: 24, bold: true, color: "#0F172A" },
    });
    es1.shapes.add({
      name: "slot:bullets",
      geometry: "textbox",
      position: { left: 64, top: 132, width: 520, height: 220 },
      text: makeBulletList(
        ["Tier-1 creator whitelisting cut CPA by 28%", "Localized landing pages raised CVR to 4.6%"],
        { fontSize: 14, color: "#334155", lang: "en-US", latinFont: "Inter", eaFont: "PingFang SC" }
      ),
    });
    es1.tables.add({
      position: { left: 64, top: 380, width: 520, height: 220 },
      columnTracks: [fixed(160), fr(1), fr(1)],
      values: [
        ["Channel", "Q2 Baseline", "Q3 Actual"],
        ["Creator Seeding", "2.1x", "3.4x"],
        ["Paid Social", "1.8x", "2.5x"],
      ],
      totalRow: false,
    });
    es1.charts.add("bar", {
      position: { left: 620, top: 140, width: 596, height: 460 },
      title: "Quarterly Reach (M)",
      lang: "en-US",
      categories: ["Q1", "Q2", "Q3"],
      series: [{ values: [120, 185, 240], fill: "#0F3A7D" }],
    });
    es1.notes.text = "Speaker Cues:\n1. Highlight Q3 North America creator whitelisting ROAS.";

    const enBuf = enDeck.toPptxBuffer();
    const enZip = readZipBuffer(enBuf);
    const notes1Xml = enZip.get("ppt/notesSlides/notesSlide1.xml")?.toString("utf8") || "";
    assert.ok(notes1Xml.includes('lang="en-US"'), "English notesSlide1.xml must carry lang=en-US");
    const themeXml = enZip.get("ppt/theme/theme1.xml").toString("utf8");
    assert.ok(themeXml.includes('typeface="Aptos"') && themeXml.includes('typeface="PingFang SC"'), "Theme XML must bind Aptos + PingFang SC");
    const slide1Xml = enZip.get("ppt/slides/slide1.xml").toString("utf8");
    assert.ok(slide1Xml.includes('lang="en-US"'), "English slide runs must carry lang=en-US");
    assert.ok(
      /<a:latin typeface="(?:Aptos|Inter)"\/><a:ea typeface="PingFang SC"\/>/.test(slide1Xml),
      "Slide runs must emit paired <a:latin> + <a:ea> in ECMA-376 order"
    );
    const chart1Xml = enZip.get("ppt/charts/chart1.xml").toString("utf8");
    assert.ok(chart1Xml.includes('<c:lang val="en-US"/>'), "English chart XML must emit <c:lang val='en-US'/>");

    const wbEntry = [...enZip.keys()].find((k) => k.startsWith("ppt/embeddings/") && k.endsWith(".xlsx"));
    assert.ok(wbEntry, "Embedded .xlsx workbook must exist");
    const wbZip = readZipBuffer(enZip.get(wbEntry));
    const wbXmlBlob = [...wbZip.entries()]
      .filter(([k]) => k.endsWith(".xml"))
      .map(([, v]) => v.toString("utf8"))
      .join("\n");
    assert.ok(wbXmlBlob.includes("Category") && wbXmlBlob.includes("Series 1"), "English .xlsx must write 'Category' and 'Series 1'");
    assert.ok(!wbXmlBlob.includes("类别") && !wbXmlBlob.includes("系列 1"), "English .xlsx must not leak Chinese '类别'/'系列 1'");

    const enVal = await validateDeckBuffer(enBuf, { fontPolicy: "fail", antiSlop: "fail" });
    assert.equal(enVal.passed, true, `English deck with Aptos/Inter must pass all gates cleanly: ${JSON.stringify(enVal.issues)}`);

    // 2) English SQLite aliases, zero -14 Latin keyword miss penalty, & bilingual selection_board.html
    assert.ok(normalizePurposeTerms("campaign strategy").includes("执行策略"), "campaign strategy -> 执行策略");
    assert.ok(normalizePurposeTerms("case study").includes("案例展示"), "case study -> 案例展示");
    assert.ok(normalizePurposeTerms("influencer seeding").includes("资源介绍"), "influencer seeding -> 资源介绍");

    const i18nDbPath = path.join(tmpDir, "i18n_index.db");
    const idb = new DatabaseSync(i18nDbPath);
    idb.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        file_name TEXT,
        page_status TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        page_type TEXT,
        layout TEXT,
        logic TEXT,
        local_graphics TEXT,
        visual_traits TEXT,
        background TEXT,
        text_slots INTEGER,
        image_slots INTEGER,
        result_slots INTEGER,
        white_background INTEGER,
        raw_title TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        preview_sha256 TEXT,
        archetype TEXT,
        transferability TEXT,
        capacity_tier TEXT,
        aesthetic_tier INTEGER,
        tone_chrome TEXT
      );
    `);
    const ins = idb.prepare(`
      INSERT INTO pages (
        content_page_id, file_name, page_status, business_purpose, business_topic, page_type,
        layout, logic, local_graphics, visual_traits, background,
        text_slots, image_slots, result_slots, white_background,
        raw_title, raw_layout, raw_visual, preview_sha256,
        archetype, transferability, capacity_tier, aesthetic_tier, tone_chrome
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    ins.run("CP_en_donut", "brand_imc.pptx", "可核", "洞察分析", "品牌传播", "正文页", "双图洞察", "对比", "环形图与占比", "白底现代", "浅色", 4, 0, 0, 1, "渠道占比环形图", "左侧环形图展示占比，右侧结论", "白底高级", "sha_en_1", "dual_chart_insight", "universal", "compact", 5, "light:frameless");
    ins.run("CP_en_strat", "launch_gtm.pptx", "可核", "执行策略", "新品发布", "正文页", "三栏卡片", "并列", "三大策略卡片", "白底极简", "浅色", 4, 0, 0, 1, "新品发布整合营销种草策略", "顶部标题下三大策略卡片", "白底留白", "sha_en_2", "message_house", "universal", "compact", 5, "light:frameless");
    idb.close();

    clearSlideIndexCache();
    const donutHits = await querySlideIndexDb(
      i18nDbPath,
      { archetype: "dual_chart_insight", purpose: "insight", pageTitle: "Channel Mix Donut Breakdown", limit: 4 },
      "local"
    );
    assert.equal(donutHits[0].contentPageId, "CP_en_donut", "English 'donut' + 'insight' must rank CP_en_donut #1");

    const baseNoKw = await querySlideIndexDb(i18nDbPath, { archetype: "message_house", purpose: "strategy", limit: 2 }, "local");
    const missLatinKw = await querySlideIndexDb(
      i18nDbPath,
      { archetype: "message_house", purpose: "strategy", keywords: "unmatchedwesternterm", limit: 2 },
      "local"
    );
    assert.equal(
      missLatinKw[0].matchScore,
      baseNoKw[0].matchScore,
      "Pure-Latin keywords missing CJK searchBlob must NOT incur the -14 miss penalty"
    );
    const expandedKw = await querySlideIndexDb(
      i18nDbPath,
      { archetype: "message_house", purpose: "launch", keywords: "imc seeding", limit: 2 },
      "local"
    );
    assert.ok(
      expandedKw[0].matchScore > baseNoKw[0].matchScore,
      "EN_KEYWORD_EXPANSION_MAP ('imc seeding' -> 整合营销/种草) must boost matching Chinese layouts"
    );

    // Bilingual selection_board.html check via provider_cli.mjs
    const providerCliPath = path.join(REPO_ROOT, "skills/yuanmou-ppt/scripts/provider_cli.mjs");
    const enPlanPath = path.join(tmpDir, "pages_en.json");
    const zhPlanPath = path.join(tmpDir, "pages_zh.json");
    const enBoardPath = path.join(tmpDir, "board_en.html");
    const zhBoardPath = path.join(tmpDir, "board_zh.html");
    await fs.writeFile(
      enPlanPath,
      JSON.stringify({
        deckTitle: "Q3 Global Product Launch",
        pages: [{ page: 1, pageTitle: "Omnichannel GTM Strategy", archetype: "message_house", purpose: "strategy", capacity: "compact" }],
      }),
      "utf8"
    );
    await fs.writeFile(
      zhPlanPath,
      JSON.stringify({
        deckTitle: "年度新品整合营销方案",
        pages: [{ page: 1, pageTitle: "全域种草核心策略", archetype: "message_house", purpose: "执行策略", capacity: "compact" }],
      }),
      "utf8"
    );
    const envWithDb = { ...process.env, YUANMOU_PPT_INDEX_DB: i18nDbPath, YUANMOU_SLIDE_PROVIDER: "local" };
    const enCliRes = spawnSync(process.execPath, [providerCliPath, "batch-search", "--plan", enPlanPath, "--out", enBoardPath], {
      encoding: "utf8",
      env: envWithDb,
    });
    assert.equal(enCliRes.status, 0, `provider_cli EN batch-search failed: ${enCliRes.stderr}`);
    const enBoardHtml = await fs.readFile(enBoardPath, "utf8");
    assert.ok(enBoardHtml.includes("Select Layout") && !enBoardHtml.includes("选此版式"), "English plan must generate English selection_board.html");

    const zhCliRes = spawnSync(process.execPath, [providerCliPath, "batch-search", "--plan", zhPlanPath, "--out", zhBoardPath], {
      encoding: "utf8",
      env: envWithDb,
    });
    assert.equal(zhCliRes.status, 0, `provider_cli ZH batch-search failed: ${zhCliRes.stderr}`);
    const zhBoardHtml = await fs.readFile(zhBoardPath, "utf8");
    assert.ok(zhBoardHtml.includes("选此版式"), "Chinese plan must preserve Chinese selection_board.html");

    // 3) Cross-lingual `extractDesignSpec` + `deck_cli.mjs extract-spec` + `prepareStarterDeck({ targetLang: "en" })`
    const phUiPath = path.join(tmpDir, "ui_screen.png");
    const phPhotoPath = path.join(tmpDir, "hero_photo.png");
    await makeNeutralPlaceholderPng(phUiPath, 280, 540);
    await makeNeutralPlaceholderPng(phPhotoPath, 480, 320);

    const zhSrcDeck = Presentation.create({ title: "品牌全域增长方案", defaultFont: "PingFang SC" });
    const zs1 = zhSrcDeck.slides.add({ background: "#0F172A" });
    zs1.shapes.add({
      name: "slot:cover_title",
      geometry: "textbox",
      position: { left: 72, top: 180, width: 520, height: 140 },
      text: "全域品牌增长战略方案",
      textStyle: { fontSize: 42, bold: true, color: "#FFFFFF" },
    });
    zs1.images.add({ name: "app_ui_screen", path: phUiPath, position: { left: 640, top: 90, width: 280, height: 540 }, fit: "cover" });
    zs1.images.add({ name: "slot:hero_photo", path: phPhotoPath, position: { left: 940, top: 180, width: 280, height: 320 }, fit: "cover" });

    const zs2 = zhSrcDeck.slides.add({ background: "#FFFFFF" });
    zs2.shapes.add({
      name: "slot:tall_spine",
      geometry: "rect",
      position: { left: 32, top: 140, width: 36, height: 240 },
      fill: "#0F3A7D",
      line: { fill: "none" },
      text: "核\n心\n策\n略",
      textStyle: { fontSize: 16, bold: true, color: "#FFFFFF", vert: "eaVert", alignment: "center", verticalAlignment: "middle" },
    });
    zs2.shapes.add({
      name: "slot:short_tag",
      geometry: "roundRect",
      borderRadius: 8,
      position: { left: 120, top: 48, width: 34, height: 76 },
      fill: "#E85D04",
      line: { fill: "none" },
      text: "新\n品",
      textStyle: { fontSize: 14, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
    });
    zs2.shapes.add({
      name: "slot:tight_chip",
      geometry: "roundRect",
      borderRadius: 14,
      position: { left: 320, top: 56, width: 88, height: 32 },
      fill: "#1E293B",
      line: { fill: "none" },
      text: "爆品破圈",
      textStyle: { fontSize: 14, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
    });
    zs2.shapes.add({
      name: "slot:card_title",
      geometry: "textbox",
      position: { left: 120, top: 150, width: 520, height: 48 },
      text: "达人分层种草驱动高潜人群破圈转化",
      textStyle: { fontSize: 22, bold: true, color: "#0F172A", lineSpacing: 1.42 },
    });
    zs2.shapes.add({
      name: "slot:card_body",
      geometry: "textbox",
      position: { left: 120, top: 215, width: 540, height: 180 },
      text: "围绕核心场景打造多维内容矩阵，沉淀品牌人群资产并提升全链路大促转化效率。",
      textStyle: { fontSize: 15, color: "#334155", lineSpacing: 1.45 },
    });

    const zhSrcPath = path.join(tmpDir, "zh_brand_source.pptx");
    await zhSrcDeck.save(zhSrcPath);

    const specOutPath = path.join(tmpDir, "design_spec.json");
    const deckCliPath = path.join(REPO_ROOT, "skills/yuanmou-ppt/scripts/deck_cli.mjs");
    const specCli = spawnSync(
      process.execPath,
      [deckCliPath, "extract-spec", "--source", zhSrcPath, "--target-lang", "en", "--out", specOutPath],
      { encoding: "utf8" }
    );
    assert.equal(specCli.status, 0, `deck_cli extract-spec failed: ${specCli.stderr}`);
    const spec = JSON.parse(await fs.readFile(specOutPath, "utf8"));
    assert.equal(spec.schema, "yuanmou.design.spec/v1");
    assert.equal(spec.source.sourceDominantScript, "zh");
    assert.equal(spec.typography.scaleFactorApplied, 0.85);
    assert.equal(spec.typography.lang, "en-US");
    assert.ok(spec.typography.roles.body.targetPt >= 12, "Stepped-down body font must stay >=12pt");

    const spineContract = spec.slotContracts.find((c) => c.name === "slot:tall_spine");
    const shortTagContract = spec.slotContracts.find((c) => c.name === "slot:short_tag");
    assert.equal(spineContract?.verticalReflow, "eaVert_to_vert270");
    assert.equal(shortTagContract?.verticalReflow, "stack_to_horizontal_pill");
    assert.ok(spineContract.maxWordsEn >= 1 && spineContract.maxUnbrokenWordCharsEn >= 4);

    const uiAudit = spec.imageAudit.find((im) => im.name === "app_ui_screen");
    const photoAudit = spec.imageAudit.find((im) => im.name === "slot:hero_photo");
    assert.equal(uiAudit?.classification, "possible_ui_screenshot_or_baked_kv_review");
    assert.equal(photoAudit?.classification, "photo_or_asset_keep");

    // 4) `prepareStarterDeck` with `{ targetLang: "en" }` pre-lock geometry & typography reflow
    const enStarterPath = path.join(tmpDir, "en_starter.pptx");
    const starterDeck = await prepareStarterDeck({
      pptxPath: zhSrcPath,
      map: {
        outputSlides: [
          { outputSlide: 1, sourceSlide: 1, narrativeRole: "Cover", editTargets: [] },
          { outputSlide: 2, sourceSlide: 2, narrativeRole: "Core Strategy", editTargets: [] },
        ],
      },
      outPptxPath: enStarterPath,
      targetLang: "en",
      latinFont: "Calibri",
      eaFont: "PingFang SC",
    });
    assert.ok(starterDeck.lastLanguageAdaptation.verticalSpinesConverted >= 1, "Expected tall CJK spine converted to vert270");
    assert.ok(starterDeck.lastLanguageAdaptation.horizontalPillsFlipped >= 1, "Expected short vertical tag flipped to horizontal pill");
    assert.ok(starterDeck.lastLanguageAdaptation.chipsWidened >= 1, "Expected tight CJK horizontal chip widened into adjacent whitespace");

    const stSlide2 = starterDeck.slides.getItem(1);
    stSlide2.getSlot("slot:tall_spine").text.set("CORE STRATEGY");
    stSlide2.getSlot("slot:short_tag").text.set("NEW TAG");
    stSlide2.getSlot("slot:tight_chip").text.set("GROWTH");
    stSlide2.getSlot("slot:card_title").text.set("Tiered Creator Seeding Accelerates Funnel Conversion");
    stSlide2.getSlot("slot:card_body").text.set(
      "Build scenario-led content matrices across priority channels to compound qualified audience reach."
    );
    stSlide2.setNotes("Lead with omnichannel creator seeding conversion lift.");
    starterDeck.slides.getItem(0).getSlot("slot:cover_title").text.set("Global Brand Growth Strategy");

    const adaptedBuf = starterDeck.toPptxBuffer();
    const adaptedS2Xml = readZipBuffer(adaptedBuf).get("ppt/slides/slide2.xml").toString("utf8");
    assert.ok(adaptedS2Xml.includes('vert="vert270"'), "Adapted tall spine must use vert='vert270'");
    assert.ok(!adaptedS2Xml.includes('vert="eaVert"'), "Adapted slide must have zero leftover vert='eaVert'");
    assert.ok(adaptedS2Xml.includes('val="118000"'), "Adapted CJK 1.4x line spacing must tighten to 118%");
    assert.ok(adaptedS2Xml.includes('<a:latin typeface="Calibri"/><a:ea typeface="PingFang SC"/>'), "Adapted runs must bind Calibri + PingFang SC");
    const adaptedVal = await validateDeckBuffer(adaptedBuf, { fontPolicy: "fail", antiSlop: "fail" });
    assert.equal(adaptedVal.passed, true, `Adapted EN deck including vert270 spine must pass all gates: ${JSON.stringify(adaptedVal.issues)}`);

    // 5) `compilePdfVectorSpecToMasterPptx` (`targetLang: "en"`) rotated vertical spine fusion (`slot:spine_1`)
    const pdfEnMasterPath = path.join(tmpDir, "pdf_en_masters.pptx");
    const pdfEnRes = await compilePdfVectorSpecToMasterPptx({
      outPptxPath: pdfEnMasterPath,
      placeholdersDir: path.join(tmpDir, "pdf_ph"),
      targetLang: "en",
      latinFont: "Calibri",
      eaFont: "PingFang SC",
      pages: [
        {
          page: 1,
          pdfKind: "vector",
          slideBgHex: "#FFFFFF",
          drawings: [{ x: 28, y: 120, w: 44, h: 260, fill: "#0F3A7D", fillOpacity: 1, zOrder: 1 }],
          images: [],
          texts: [
            { text: "核心策略", x: 34, y: 150, w: 28, h: 190, fontPt: 15, font: "PingFangSC-Semibold", color: "#FFFFFF", dir: [0, -1], zOrder: 2 },
            { text: "年度整合营销传播主线", x: 110, y: 64, w: 320, h: 44, fontPt: 26, font: "PingFangSC-Semibold", color: "#0F172A", dir: [1, 0], zOrder: 3 },
          ],
        },
      ],
    });
    assert.equal(pdfEnRes.pageSummary[0].emittedSpineSlots, 1, "Readable ~90deg PDF sidebar text must emit slot:spine_1");
    const pdfEnBuf = await fs.readFile(pdfEnMasterPath);
    const pdfEnXml = readZipBuffer(pdfEnBuf).get("ppt/slides/slide1.xml").toString("utf8");
    assert.ok(pdfEnXml.includes('name="slot:spine_1"') && pdfEnXml.includes('vert="vert270"'), "PDF spine slot must carry vert='vert270'");
    assert.ok(pdfEnXml.includes('Sample Headline Placeholder Copy') || pdfEnXml.includes('Sample Title Copy'), "EN PDF master must emit English neutral placeholders");
    const pdfEnVal = await validateDeckBuffer(pdfEnBuf, { antiSlop: "off", masterMode: true });
    assert.equal(pdfEnVal.passed, true, `EN PDF master must pass masterMode validation: ${JSON.stringify(pdfEnVal.issues)}`);

    // 6) Negative gates: `narrow_shape_word_clip` (shape + narrow `<a:tbl>` cell) & English AI slop (`slop_jargon_en`, `slop_not_x_but_y_en`)
    const badEnDeck = Presentation.create({ title: "Negative EN Gate Check", latinFont: "Calibri", eaFont: "PingFang SC", lang: "en-US" });
    const bs = badEnDeck.slides.add({ background: "#FFFFFF" });
    bs.shapes.add({
      name: "slot:narrow_circle",
      geometry: "ellipse",
      position: { left: 80, top: 120, width: 84, height: 84 },
      fill: "#0F3A7D",
      line: { fill: "none" },
      text: "Infrastructure",
      textStyle: { fontSize: 13, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
    });
    bs.tables.add({
      position: { left: 220, top: 120, width: 420, height: 140 },
      columnTracks: [fixed(92), fr(1)],
      values: [
        ["Transformation", "Quarterly Benchmark Summary"],
        ["Q1", "Baseline"],
      ],
      totalRow: false,
    });
    bs.shapes.add({
      name: "slot:slop_copy",
      geometry: "textbox",
      position: { left: 80, top: 340, width: 900, height: 80 },
      text: "This paradigm shift is not just a campaign, but rather a synergistic ecosystem.",
      textStyle: { fontSize: 16, color: "#0F172A" },
    });
    const badEnVal = await validateDeckBuffer(badEnDeck.toPptxBuffer(), { antiSlop: "fail" });
    for (const phrase of ["a true game-changer", "this will unlock new horizons", "a rich tapestry of moments"]) {
      const probeDeck = Presentation.create({ title: "Slop Probe", latinFont: "Calibri", eaFont: "PingFang SC", lang: "en-US" });
      probeDeck.slides.add({ background: "#FFFFFF" }).shapes.add({
        name: "slot:probe",
        geometry: "textbox",
        position: { left: 80, top: 200, width: 900, height: 60 },
        text: `Our launch is ${phrase}.`,
        textStyle: { fontSize: 16, color: "#0F172A" },
      });
      const probeVal = await validateDeckBuffer(probeDeck.toPptxBuffer(), { antiSlop: "fail" });
      assert.ok(probeVal.issues.some((i) => i.code === "slop_jargon_en"), `slop_jargon_en must catch "${phrase}" (SKILL.md §4 parity)`);
    }
    assert.equal(badEnVal.passed, false, "Negative EN deck must fail validation");
    const circleClip = badEnVal.issues.find((i) => i.code === "narrow_shape_word_clip" && i.element === "slot:narrow_circle");
    const tableClip = badEnVal.issues.find((i) => i.code === "narrow_shape_word_clip" && i.element === "table");
    const slopJargon = badEnVal.issues.find((i) => i.code === "slop_jargon_en");
    const slopContrast = badEnVal.issues.find((i) => i.code === "slop_not_x_but_y_en");
    assert.ok(circleClip, "Expected narrow_shape_word_clip on 84px ellipse with 'Infrastructure'");
    assert.ok(tableClip, "Expected narrow_shape_word_clip on 92px table column with 'Transformation'");
    assert.ok(slopJargon && slopContrast, "Expected slop_jargon_en and slop_not_x_but_y_en to fire on English AI slop");

    console.log("  [PASS] Cross-lingual i18n, dual-script fonts, English .xlsx chart locale, SQLite EN aliases, extractDesignSpec & narrow_shape_word_clip verified!");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testDiagramFidelityAndMixedPdfV071() {
  console.log("\n=== [12/12] Testing Compact Pill Insets, Exact Non-Rect Collision, sliced_pic_imposter, 4-Guardrail template_collapse_detected & Mixed/Hollow-Frame pdf-to-master ===");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_v071_fidelity_"));
  const deckCliPath = path.join(REPO_ROOT, "skills/yuanmou-ppt/scripts/deck_cli.mjs");
  try {
    const makeSolidPng = (r, g, b) => {
      const rgba = new Uint8Array(64 * 64 * 4);
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = r;
        rgba[i + 1] = g;
        rgba[i + 2] = b;
        rgba[i + 3] = 255;
      }
      return encodeRgbaPng(64, 64, rgba);
    };
    const imgPng = path.join(tmpDir, "tile.png");
    await fs.writeFile(imgPng, makeSolidPng(45, 95, 180));

    // 1) Smart compact pill default insets (96x34px pill with 4 CJK chars passes without explicit insets; 10 chars still blocked!)
    {
      const pillDeck = Presentation.create({ title: "Compact Pill Insets Test" });
      const ps = pillDeck.slides.add({ background: "#FFFFFF" });
      ps.shapes.add({
        name: "slot:compact_pill_ok",
        geometry: "roundRect",
        borderRadius: 17,
        left: 100,
        top: 200,
        width: 96,
        height: 34,
        fill: "#FF2442",
        line: { fill: "none" },
        text: "偏向后端",
        textStyle: { fontSize: 12.5, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      const pillBuf = pillDeck.toPptxBuffer();
      const sXml = readZipBuffer(pillBuf).get("ppt/slides/slide1.xml").toString("utf8");
      assert.ok(sXml.includes('lIns="38100"') && sXml.includes('rIns="38100"'), "Compact 96x34 pill must default to 4px (38100 EMU) horizontal insets");
      const pillVal = await validateDeckBuffer(pillBuf, { antiSlop: "fail" });
      assert.equal(pillVal.passed, true, `96x34 4-char CJK pill must pass all gates with compact default insets, got: ${JSON.stringify(pillVal.issues)}`);

      // Overstuffed 10-char pill MUST still fail (proving validator was not weakened!)
      const badPill = Presentation.create({ title: "Overstuffed Pill Fail" });
      badPill.slides.add({ background: "#FFFFFF" }).shapes.add({
        name: "slot:compact_pill_bad",
        geometry: "roundRect",
        borderRadius: 17,
        left: 100,
        top: 200,
        width: 96,
        height: 34,
        fill: "#FF2442",
        line: { fill: "none" },
        text: "超长十个字胶囊必然溢出",
        textStyle: { fontSize: 12.5, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      const badPillVal = await validateDeckBuffer(badPill.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(badPillVal.passed, false, "Overstuffed 10-char pill must still fail overflow gates");
    }

    // 2) Exact non-rectangular geometry collision: corner outside triangle AABB passes, true center overlap still fails!
    {
      const triOk = Presentation.create({ title: "Triangle Corner Non-Collision" });
      const ts = triOk.slides.add({ background: "#FFFFFF" });
      // Textbox in upper-left empty corner outside the sloped edge of an isosceles triangle [340..940, 120..620]
      ts.shapes.add({
        name: "slot:corner_label",
        geometry: "textbox",
        left: 350,
        top: 135,
        width: 145,
        height: 44,
        text: "左上留白标签",
        textStyle: { fontSize: 15, bold: true, color: "#0F172A" },
      });
      ts.shapes.add({
        name: "decor:pyramid_tri",
        geometry: "triangle",
        left: 340,
        top: 120,
        width: 600,
        height: 500,
        fill: "#FDE2E4",
        line: { fill: "none" },
      });
      const triOkVal = await validateDeckBuffer(triOk.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(triOkVal.passed, true, `Label outside triangle slope must not trigger z_order_text_occluded: ${JSON.stringify(triOkVal.issues)}`);

      // Textbox buried in the true interior of the opaque triangle MUST STILL FAIL!
      const triBad = Presentation.create({ title: "Triangle Interior Occlusion" });
      const tb = triBad.slides.add({ background: "#FFFFFF" });
      tb.shapes.add({
        name: "slot:buried_center",
        geometry: "textbox",
        left: 560,
        top: 420,
        width: 160,
        height: 44,
        text: "被三角正中压死",
        textStyle: { fontSize: 15, bold: true, color: "#0F172A" },
      });
      tb.shapes.add({
        name: "decor:pyramid_tri_bad",
        geometry: "triangle",
        left: 340,
        top: 120,
        width: 600,
        height: 500,
        fill: "#FF2442",
        line: { fill: "none" },
      });
      const triBadVal = await validateDeckBuffer(triBad.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(triBadVal.passed, false);
      assert.ok(triBadVal.issues.some((i) => i.code === "z_order_text_occluded"), "Interior triangle occlusion must still fail z_order_text_occluded");
    }

    // 3) `sliced_pic_imposter`: 4 tiled screenshots covering 100% canvas with 0 text FAILS; KOL/lookbook wall with native copy PASSES!
    {
      const slicedDeck = Presentation.create({ title: "Sliced Screenshot Cheat" });
      const ss = slicedDeck.slides.add({ background: "#FFFFFF" });
      ss.images.add({ name: "tile_tl", path: imgPng, left: 0, top: 0, width: 640, height: 360, fit: "cover" });
      ss.images.add({ name: "tile_tr", path: imgPng, left: 640, top: 0, width: 640, height: 360, fit: "cover" });
      ss.images.add({ name: "tile_bl", path: imgPng, left: 0, top: 360, width: 640, height: 360, fit: "cover" });
      ss.images.add({ name: "tile_br", path: imgPng, left: 640, top: 360, width: 640, height: 360, fit: "cover" });
      const slicedVal = await validateDeckBuffer(slicedDeck.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(slicedVal.passed, false);
      assert.ok(slicedVal.issues.some((i) => i.code === "sliced_pic_imposter"), "4 tiled bitmaps covering 100% canvas with 0 text must fail sliced_pic_imposter");

      // Marketing lookbook / creator note wall with 6 photos + real headline/captions MUST PASS!
      const wallDeck = Presentation.create({ title: "Creator Note Wall" });
      const ws = wallDeck.slides.add({ background: "#FFFFFF" });
      ws.shapes.add({ name: "slot:title", geometry: "textbox", left: 64, top: 36, width: 900, height: 48, text: "High-Converting Creator Seeding Visual Showcase", textStyle: { fontSize: 24, bold: true, color: "#0F172A" } });
      for (let i = 0; i < 6; i++) {
        ws.images.add({ name: `slot:note_${i + 1}`, path: imgPng, left: 64 + i * 194, top: 130, width: 178, height: 420, fit: "cover" });
      }
      const wallVal = await validateDeckBuffer(wallDeck.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(wallVal.passed, true, `Legitimate creator showcase wall must pass: ${JSON.stringify(wallVal.issues)}`);
    }

    // 4) Pure-OOXML 4-guardrail `auditStructuralCollapse` (works even without LibreOffice!)
    {
      const buildFlattenedDeck = (slideCount) => {
        const d = Presentation.create({ title: "Flattened Generic Card Deck" });
        for (let i = 0; i < slideCount; i++) {
          const s = d.slides.add({ background: "#FFFFFF" });
          s.shapes.add({ name: "slot:title", left: 48, top: 36, width: 900, height: 44, text: `第 ${i + 1} 页通用卡片版式`, textStyle: { fontSize: 22, bold: true, color: "#0F172A" } });
          for (let c = 0; c < 3; c++) {
            s.shapes.add({ name: `slot:card_${c + 1}_hdr`, geometry: "rect", left: 48 + c * 400, top: 140, width: 380, height: 44, fill: "#FF2442", text: `模块 ${c + 1}`, textStyle: { fontSize: 15, bold: true, color: "#FFFFFF" } });
            s.shapes.add({ name: `slot:card_${c + 1}_body`, geometry: "rect", left: 48 + c * 400, top: 184, width: 380, height: 440, fill: "#F8FAFC", line: { fill: "#E2E8F0", width: 1 }, text: "通用方块内容占位文案", textStyle: { fontSize: 13, color: "#334155" } });
          }
        }
        return d.toPptxBuffer();
      };
      const flat8Buf = buildFlattenedDeck(8);
      const flat4Buf = buildFlattenedDeck(4);

      const diverseRefMeta = { refCount: 8, avgPairwiseEdgeSimPct: 31.2, diverseRefs: true, nonOrthoRefCount: 6 };
      const uniformRefMeta = { refCount: 8, avgPairwiseEdgeSimPct: 78.4, diverseRefs: false, nonOrthoRefCount: 0 };

      const colFail = auditStructuralCollapse(flat8Buf, { refDiversity: diverseRefMeta });
      assert.equal(colFail.passed, false, "8 flattened rect-only slides against diverse non-ortho refs must fail template_collapse_detected");
      assert.ok(colFail.issues.some((i) => i.code === "template_collapse_detected"));

      // Guardrail 1: 4-slide pilot (<6 content slides) MUST NOT false-fail!
      const pilotOk = auditStructuralCollapse(flat4Buf, { refDiversity: diverseRefMeta });
      assert.equal(pilotOk.passed, true, "Short 4-slide pilot batch must not fail template_collapse_detected");

      // Guardrail 2: Standardized corporate template (uniform refs) MUST NOT false-fail!
      const uniformOk = auditStructuralCollapse(flat8Buf, { refDiversity: uniformRefMeta });
      assert.equal(uniformOk.passed, true, "Uniform corporate reference deck must not fail template_collapse_detected");

      // Faithful diagram deck with varied native non-rect shapes & connectors MUST PASS!
      const richDeck = Presentation.create({ title: "Faithful Diagram Deck" });
      const richShapes = ["chevron", "triangle", "ellipse", "trapezoid", "diamond", "rightArrow", "donut", "hexagon"];
      for (let i = 0; i < 8; i++) {
        const s = richDeck.slides.add({ background: "#FFFFFF" });
        s.shapes.add({ name: "slot:title", left: 48, top: 36, width: 900, height: 44, text: `第 ${i + 1} 页原生图示`, textStyle: { fontSize: 22, bold: true, color: "#0F172A" } });
        s.shapes.add({ name: `slot:diag_${i + 1}`, geometry: richShapes[i], left: 120 + i * 40, top: 180, width: 320, height: 220, fill: "#0F3A7D", text: "图示节点", textStyle: { fontSize: 16, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" } });
        s.shapes.add({ name: `decor:lnk_${i + 1}`, geometry: "connector", kind: "straight", startPoint: { x: 460 + i * 40, y: 290 }, endPoint: { x: 640 + i * 40, y: 290 }, line: { color: "#E85D04", width: 2 }, tail: { type: "triangle" } });
        s.shapes.add({ name: `slot:note_${i + 1}`, left: 660, top: 200, width: 420, height: 180, text: "结构化要点说明文本", textStyle: { fontSize: 14, color: "#1E293B" } });
      }
      const richOk = auditStructuralCollapse(richDeck.toPptxBuffer(), { refDiversity: diverseRefMeta });
      assert.equal(richOk.passed, true, `Faithful diagram deck must pass structural collapse audit: ${JSON.stringify(richOk.issues)}`);
    }

    // 5) Uncapped `parsePageSelectionSpec`, hollow dashed-frame recovery & `mixed_split` PDF pipeline
    {
      assert.equal(parsePageSelectionSpec(null, 27).length, 27, "Omitted --pages must NOT silently truncate at 20 pages");

      const hollowPath = path.join(tmpDir, "hollow_frame_master.pptx");
      await compilePdfVectorSpecToMasterPptx({
        outPptxPath: hollowPath,
        placeholdersDir: path.join(tmpDir, "hollow_ph"),
        pages: [
          {
            page: 1,
            pdfKind: "vector",
            slideBgHex: "#FFFFFF",
            drawings: [
              { x: 120, y: 180, w: 360, h: 140, fill: "#FFFFFF", fillOpacity: 1, zOrder: 1 },
              {
                x: 118,
                y: 178,
                w: 364,
                h: 144,
                fill: null,
                isHollowFrame: true,
                frameStyle: "dashed",
                isRounded: true,
                frameStroke: "#FF4C6C",
                frameStrokeW: 1.8,
                opCount: 637,
                zOrder: 2,
              },
            ],
            images: [],
            texts: [
              { text: "红字位于白色虚线框内", x: 160, y: 230, w: 280, h: 32, fontPt: 16, font: "PingFangSC-Semibold", color: "#FF3A5E", dir: [1, 0], zOrder: 5 },
            ],
          },
        ],
      });
      const hollowBuf = await fs.readFile(hollowPath);
      const hollowXml = readZipBuffer(hollowBuf).get("ppt/slides/slide1.xml").toString("utf8");
      assert.ok(hollowXml.includes('name="decor:frame_') && hollowXml.includes('<a:prstDash val="dash"/>'), "Hollow dashed PDF border must compile as dashed hollow roundRect frame");
      const hollowVal = await validateDeckBuffer(hollowBuf, { antiSlop: "off", masterMode: true });
      assert.equal(hollowVal.passed, true, `Red text inside hollow dashed red frame must pass low_contrast_text: ${JSON.stringify(hollowVal.issues)}`);

      // End-to-end synthetic 2-page mixed PDF (Page 1 vector + dashed frame, Page 2 raster) via `pdf-to-master`
      const pyCheck = spawnSync("python3", ["-c", "import pymupdf, PIL"], { encoding: "utf8" });
      if (pyCheck.status === 0) {
        const mixPdf = path.join(tmpDir, "mixed_2p.pdf");
        const mkPy = `
import pymupdf as fitz
from PIL import Image, ImageDraw
doc = fitz.open()
# Page 1: clean vector slide with white card + dashed red outline + text
p1 = doc.new_page(width=1280, height=720)
p1.draw_rect(fitz.Rect(0, 0, 1280, 720), fill=(1, 1, 1), color=None)
p1.draw_rect(fitz.Rect(80, 140, 520, 340), fill=(1, 1, 1), color=None)
# Simulate PPT/WPS dashed border exported as many filled dash rectangles
sh = p1.new_shape()
for x in range(80, 520, 12):
    sh.draw_rect(fitz.Rect(x, 140, x + 6, 142))
    sh.draw_rect(fitz.Rect(x, 338, x + 6, 340))
for y in range(140, 340, 12):
    sh.draw_rect(fitz.Rect(80, y, 82, y + 6))
    sh.draw_rect(fitz.Rect(518, y, 520, y + 6))
sh.finish(fill=(1.0, 0.30, 0.42), color=None)
sh.commit()
p1.insert_text((120, 220), "Vector Page Title", fontsize=24, color=(1.0, 0.23, 0.37))
p1.insert_text((120, 255), "Second wrapped line", fontsize=24, color=(1.0, 0.23, 0.37))
# Off-canvas pasteboard text (x < 0) must be filtered out instead of clamped onto visible title
p1.insert_text((-260, 40), "HiddenPasteboard", fontsize=20, color=(0, 0, 0))

# Page 2: pure raster slide
p2 = doc.new_page(width=1280, height=720)
im = Image.new("RGB", (640, 360), (245, 240, 235))
d = ImageDraw.Draw(im)
d.polygon([(320, 40), (540, 310), (100, 310)], fill=(230, 60, 80))
tmp_png = ${JSON.stringify(path.join(tmpDir, "ras_p2.png"))}
im.save(tmp_png)
p2.insert_image(fitz.Rect(0, 0, 1280, 720), filename=tmp_png)
doc.save(${JSON.stringify(mixPdf)})
`;
        const mkRes = spawnSync("python3", ["-c", mkPy], { encoding: "utf8" });
        assert.equal(mkRes.status, 0, mkRes.stderr);

        const mixOut = path.join(tmpDir, "mix_out");
        const p2m = spawnSync(process.execPath, [deckCliPath, "pdf-to-master", "--pdf", mixPdf, "--out", mixOut], { encoding: "utf8" });
        assert.equal(p2m.status, 0, `mixed pdf-to-master failed:\n${p2m.stderr}`);
        const p2mJson = JSON.parse(p2m.stdout);
        assert.equal(p2mJson.mode, "mixed_split", `Expected mode="mixed_split", got ${p2mJson.mode}`);
        assert.deepEqual(p2mJson.vectorPages, [1]);
        assert.deepEqual(p2mJson.rasterPages, [2]);
        assert.equal(await fs.stat(p2mJson.mastersVectorPptx).then(() => true, () => false), true);
        assert.equal(await fs.stat(p2mJson.rebuildManifestPath).then(() => true, () => false), true);
        assert.equal(await fs.stat(p2mJson.assemblePlanPath).then(() => true, () => false), true);

        // verify-master on the split vector half MUST PASS with zero low_contrast_text fails!
        const vmRes = spawnSync(
          process.execPath,
          [deckCliPath, "verify-master", "--pptx", p2mJson.mastersVectorPptx, "--ref-dir", p2mJson.vectorRefDir, "--out", path.join(mixOut, "qa_vec")],
          { encoding: "utf8" }
        );
        assert.equal(vmRes.status, 0, `verify-master on mixed_split masters_vector.pptx failed:\n${vmRes.stderr}\n${vmRes.stdout}`);
        const vmJson = JSON.parse(vmRes.stdout);
        assert.equal(vmJson.passed, true);
        const parsedMixSpec = JSON.parse(await fs.readFile(p2mJson.pdfMasterSpecPath, "utf8"));
        assert.ok(
          !parsedMixSpec.pages[0].texts.some((t) => String(t.text || "").includes("HiddenPasteboard")),
          "Off-canvas pasteboard PDF text must be filtered out rather than clamped onto visible canvas"
        );

        // Two-stage bypass guard: `verify --ref-dir` without `--master` or `--source` MUST FAIL with TWO_STAGE_BYPASS_BLOCKED;
        // passing `--allow-single-stage` (or Channel-A `--source`) exempts it cleanly!
        const bypassRes = spawnSync(
          process.execPath,
          [deckCliPath, "verify", "--pptx", p2mJson.mastersVectorPptx, "--ref-dir", p2mJson.vectorRefDir, "--out", path.join(mixOut, "qa_bypass")],
          { encoding: "utf8" }
        );
        assert.notEqual(bypassRes.status, 0, "verify --ref-dir without --master or --source must block two-stage bypass");
        assert.ok((bypassRes.stderr || "").includes("TWO_STAGE_BYPASS_BLOCKED"), `Expected TWO_STAGE_BYPASS_BLOCKED, got: ${bypassRes.stderr}`);

        const singleOkRes = spawnSync(
          process.execPath,
          [deckCliPath, "verify", "--pptx", p2mJson.mastersVectorPptx, "--ref-dir", p2mJson.vectorRefDir, "--allow-single-stage", "--out", path.join(mixOut, "qa_single_ok")],
          { encoding: "utf8" }
        );
        assert.equal(singleOkRes.status, 0, `verify --ref-dir --allow-single-stage should pass:\n${singleOkRes.stderr}`);
      }
    }

    console.log("  [PASS] Compact pill default insets, exact non-rect geometry collision, sliced_pic_imposter, 4-guardrail template_collapse_detected & mixed_split/hollow-frame pdf-to-master verified!");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testSelectionEngine21CascadeAnd3DOrthogonal() {
  console.log("\n=== [13/13] Testing Selection Engine 2.1 (3D Orthogonal Intent×Role×Archetype, Quality-Gated Cascade, Reverse Structural Refinement & v3 Rubric Priority) ===");
  assert.equal(PAGE_ROLES_V3.length, 6);
  assert.ok(BUSINESS_TOPICS_V3.length >= 20);

  // 1) Bilingual 3D orthogonal resolution + Strategy vs Execution SOP split + single primary intent disambiguation
  assert.equal(normalizePageRole("", "小红书 KFS 协同策略模型"), "策略规划");
  assert.equal(normalizePageRole("", "小红书 KFS 选词测文与白名单投流实操 SOP"), "实操执行");
  assert.equal(normalizePageRole("execution"), "实操执行");
  assert.equal(normalizePageRole("strategy"), "策略规划");

  const tGantt = resolvePrimaryBusinessTopic({
    pageTitle: "大促媒介投流与波段排期",
    archetype: "swimlane_gantt",
  });
  assert.equal(tGantt?.id, "campaign_timeline", "Gantt title with media+timeline must resolve uniquely to campaign_timeline");
  const tKfs = resolvePrimaryBusinessTopic({ pageTitle: "小红书 KFS 种草策略与链路", archetype: "process_pipeline" });
  assert.equal(tKfs?.id, "seeding_kfs");
  const tEnKol = resolvePrimaryBusinessTopic({ pageTitle: "Creator & KOL Tiering Strategy", archetype: "pyramid_layers" });
  assert.equal(tEnKol?.id, "kol_strategy");
  const tEnFlight = resolvePrimaryBusinessTopic({ pageTitle: "Q4 Paid Media Flighting Calendar", archetype: "swimlane_gantt" });
  assert.equal(tEnFlight?.id, "campaign_timeline");

  // 2) Build synthetic SQLite pages DB exercising every v3.0 Selection Engine 2.1 invariant
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_sel21_"));
  try {
    const dbPath = path.join(tmpDir, "ppt-index-trial.db");
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE pages (
        content_page_id TEXT PRIMARY KEY,
        preview_file TEXT,
        preview_sha256 TEXT,
        full_sha256 TEXT,
        file_name TEXT,
        physical_page INTEGER,
        page_status TEXT,
        business_purpose TEXT,
        business_topic TEXT,
        page_type TEXT,
        layout TEXT,
        logic TEXT,
        local_graphics TEXT,
        visual_traits TEXT,
        background TEXT,
        stage_count INTEGER,
        result_slots INTEGER,
        independent_results_area INTEGER,
        mature_case INTEGER,
        white_background INTEGER,
        text_slots INTEGER,
        image_slots INTEGER,
        raw_title TEXT,
        raw_layout TEXT,
        raw_visual TEXT,
        result_form TEXT,
        restore_note TEXT,
        field_basis TEXT,
        diagram_family TEXT,
        diagram_labels TEXT,
        search_text TEXT,
        archetype TEXT,
        transferability TEXT,
        capacity_tier TEXT,
        aesthetic_tier INTEGER,
        tone_chrome TEXT
      );
    `);

    const ins = db.prepare(`
      INSERT INTO pages VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const addRow = (row) => {
      const cid = row.cid;
      ins.run(
        cid, `${cid}.png`, `sha_${cid}`, row.deck || `deck_${cid}`, `${row.deck || cid}.pptx`, 1,
        "正常", row.purpose, row.topic, "正文页", row.layout, row.logic || "", row.lg || "",
        row.vis || "现代克制", "白底", 3, row.results || 0, row.indRes || 0, row.mature || 0, 1,
        row.txt ?? 6, row.img ?? 0, row.rawTitle || "", row.rawLayout || row.layout, row.vis || "现代克制",
        "", "", row.fieldBasis || "", row.diagFam || null, "", `${row.topic} ${row.layout} ${row.purpose}`,
        row.arch, row.tr || "universal", row.cap || "compact", row.aes, row.tone || "light:frameless"
      );
    };

    // --- Scenario A: KFS Strategy vs KFS Execution SOP + Reverse Structural Refinement (Slot #2) ---
    // Exact Strategy match (process_pipeline, 5★, v3 certified)
    addRow({
      cid: "CP_KFS_STRAT_PIPE",
      purpose: "策略规划",
      topic: "种草与KFS",
      layout: "KFS三段种草转化链路与搜索闭环模型",
      arch: "process_pipeline",
      aes: 5,
      fieldBasis: "[v3_rubric] 真5星KFS策略模型",
      diagFam: "flow",
      tr: "universal",
      img: 0,
    });
    // Breakthrough Strategy match (matrix_grid, 5★, v3 certified — different archetype, SAME topic + SAME role!)
    addRow({
      cid: "CP_KFS_STRAT_MATRIX",
      purpose: "策略规划",
      topic: "种草与KFS",
      layout: "KFS内容种草与词根搜索三柱结构化配比矩阵",
      arch: "matrix_grid",
      aes: 5,
      fieldBasis: "[v3_rubric] 真5星KFS三柱占比矩阵",
      tr: "universal",
      img: 0,
    });
    // KFS Execution SOP (process_pipeline, 5★ — DIFFERENT role: 实操执行! Must NOT beat Strategy on Strategy page, MUST win on SOP page!)
    addRow({
      cid: "CP_KFS_SOP_STEPS",
      purpose: "实操执行",
      topic: "种草与KFS",
      layout: "KFS选词测文与白名单投流五步实操SOP流程",
      arch: "process_pipeline",
      aes: 5,
      fieldBasis: "[v3_rubric] 真5星KFS实操SOP",
      diagFam: "flow",
      tr: "universal",
      img: 0,
    });
    // Trap 1: KFS Recap with result_slots=4 (MUST be blocked from Slot #2 on planning slide!)
    addRow({
      cid: "CP_KFS_RECAP_TRAP",
      purpose: "结案复盘",
      topic: "种草与KFS",
      layout: "KFS种草总曝光与ROI结案战报四卡",
      arch: "kpi_scorecard",
      aes: 5,
      results: 4,
      indRes: 1,
      mature: 1,
      fieldBasis: "[v3_rubric] 真5星战报",
      tr: "universal",
      img: 0,
    });
    // Trap 2: KFS 10-photo screenshot wall (MUST be blocked from Slot #2 by 3-tier image gate!)
    addRow({
      cid: "CP_KFS_WALL_TRAP",
      purpose: "策略规划",
      topic: "种草与KFS",
      layout: "KFS小红书笔记爆文墙十宫格",
      arch: "evidence_showcase",
      aes: 5,
      tr: "scene_specific",
      img: 10,
    });
    // Pure Universal high-aesthetic fallback for process_pipeline (Slot #3)
    addRow({
      cid: "CP_PURE_PIPE_5S",
      purpose: "策略规划",
      topic: "品牌定位与主张",
      layout: "极简四步战略递进箭头架构",
      arch: "process_pipeline",
      aes: 5,
      fieldBasis: "[v3_rubric] 纯净高定5星",
      diagFam: "flow",
      tr: "universal",
      img: 0,
    });

    // --- Scenario B: Quality-Gated Fallback (ONLY low-aesthetic 3★ exists for KOL; MUST fall back to pure 5★ pyramid!) ---
    addRow({
      cid: "CP_KOL_UGLY_3S",
      purpose: "策略规划",
      topic: "达人KOL/KOC",
      layout: "头腰尾达人KOL金字塔粗糙红绿通案",
      arch: "pyramid_layers",
      aes: 3,
      fieldBasis: "[v3_rubric] 红绿通案封顶3星",
      tr: "universal",
      img: 0,
    });
    // Legacy uncertified 5★ inserted BEFORE v3-certified 5★ (tests anti-table-order & v3 priority!)
    addRow({
      cid: "CP_AAA_LEGACY_PYR_5S",
      purpose: "策略规划",
      topic: "技术与B2B方案",
      layout: "三层通用金字塔结构框架",
      arch: "pyramid_layers",
      aes: 5,
      fieldBasis: "legacy uncertified",
      tr: "universal",
      img: 0,
    });
    addRow({
      cid: "CP_ZZZ_V3_PYR_5S",
      purpose: "策略规划",
      topic: "技术与B2B方案",
      layout: "三层通用金字塔结构框架",
      arch: "pyramid_layers",
      aes: 5,
      fieldBasis: "[v3_rubric] 严审真5星纯净骨架",
      tr: "universal",
      img: 0,
    });
    db.close();

    // Test 2.1: KFS Strategy in interactive Cascade mode -> Slot #1 Exact, Slot #2 Breakthrough (Matrix, traps blocked!), Slot #3 Pure Universal
    const kfsStrat = await querySlideIndexDb(dbPath, {
      pageTitle: "小红书 KFS 种草策略模型",
      pageRole: "策略规划",
      archetype: "process_pipeline",
      capacityTier: "compact",
      targetResults: 0,
      cascadeSelection: true,
      limit: 3,
    });
    assert.equal(kfsStrat.length, 3);
    assert.equal(kfsStrat[0].contentPageId, "CP_KFS_STRAT_PIPE", "Slot #1 must pick KFS Strategy pipeline (not SOP!)");
    assert.equal(kfsStrat[0].selectionSlotRole, "exact_intent");
    assert.equal(kfsStrat[0].v3RubricCertified, true);
    assert.equal(kfsStrat[1].contentPageId, "CP_KFS_STRAT_MATRIX", "Slot #2 must pick KFS Strategy breakthrough matrix (blocking recap/wall traps)");
    assert.equal(kfsStrat[1].selectionSlotRole, "breakthrough_structure");
    assert.equal(kfsStrat[1].structureRefinementSuggested, true);
    assert.equal(kfsStrat[2].contentPageId, "CP_PURE_PIPE_5S", "Slot #3 must pick Pure Universal 5★ fallback");
    assert.equal(kfsStrat[2].selectionSlotRole, "pure_universal");

    // Test 2.2: KFS Execution SOP -> MUST prioritize SOP over Strategy!
    const kfsSop = await querySlideIndexDb(dbPath, {
      pageTitle: "小红书 KFS 选词测文与白名单投流实操 SOP",
      pageRole: "实操执行",
      archetype: "process_pipeline",
      capacityTier: "compact",
      targetResults: 0,
      limit: 2,
    });
    assert.equal(kfsSop[0].contentPageId, "CP_KFS_SOP_STEPS", "Execution SOP slide must rank KFS SOP #1 over KFS Strategy");

    // Test 2.3: Quality-Gated Fallback + v3 Rubric Priority (KOL only has 3★ ugly slide -> MUST fall back to v3-certified 5★ pyramid, NEVER surface 3★!)
    const kolFallback = await querySlideIndexDb(dbPath, {
      pageTitle: "达人 KOL 分层策略",
      pageRole: "策略规划",
      archetype: "pyramid_layers",
      capacityTier: "compact",
      targetResults: 0,
      cascadeSelection: true,
      limit: 3,
    });
    assert.equal(kolFallback[0].contentPageId, "CP_ZZZ_V3_PYR_5S", "Must drop 3★ ugly KOL slide & prefer [v3_rubric] certified 5★ over legacy table-order row!");
    assert.equal(kolFallback[0].selectionSlotRole, "fallback_structure");
    assert.ok(!kolFallback.slice(0, 2).some((x) => x.contentPageId === "CP_KOL_UGLY_3S"), "3★ ugly domain slide must not beat 5★ clean skeletons");

    // Test 2.4: `preserve` policy MUST disable breakthrough switching
    const kfsPreserve = await querySlideIndexDb(dbPath, {
      pageTitle: "小红书 KFS 种草策略模型",
      pageRole: "策略规划",
      archetype: "process_pipeline",
      copyPolicy: "preserve",
      cascadeSelection: true,
      limit: 3,
    });
    assert.ok(!kfsPreserve.some((x) => x.selectionSlotRole === "breakthrough_structure"), "preserve policy must never inject breakthrough_structure");

    // Test 2.5: CLI end-to-end (`batch-search` board badges + `build-blueprint` `structureRefinementRequired: true` when Slot #2 picked!)
    const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../skills/yuanmou-ppt/scripts/provider_cli.mjs");
    const planPath = path.join(tmpDir, "plan21.json");
    const boardPath = path.join(tmpDir, "board21.html");
    const picksPath = path.join(tmpDir, "picks21.json");
    const bpPath = path.join(tmpDir, "bp21.json");
    await fs.writeFile(
      planPath,
      JSON.stringify({
        deck: { title: "2026 种草策略案", copyPolicy: "distill", bodyTone: "light" },
        pages: [
          {
            pageId: "p1",
            pageBadge: "P1",
            pageTitle: "小红书 KFS 种草策略模型",
            pageRole: "策略规划",
            archetype: "process_pipeline",
            capacityTier: "compact",
            targetResults: 0,
            sourceMarkdown: "- K: 优质内容\n- F: 信息流放大\n- S: 搜索承接",
          },
        ],
      }),
      "utf8"
    );
    // Write dummy PNGs so board renders cleanly without network
    for (const cid of ["CP_KFS_STRAT_PIPE", "CP_KFS_STRAT_MATRIX", "CP_PURE_PIPE_5S"]) {
      await fs.writeFile(path.join(tmpDir, `${cid}.png`), Buffer.from("89504e470d0a1a0a", "hex"));
    }
    const bsRes = spawnSync(
      process.execPath,
      [cliPath, "batch-search", "--provider", "local", "--plan", planPath, "--out", boardPath, "--limit", "3"],
      { encoding: "utf8", env: { ...process.env, YUANMOU_LOCAL_DIR: tmpDir, YUANMOU_OFFLINE: "1" } }
    );
    assert.equal(bsRes.status, 0, `batch-search failed:\n${bsRes.stderr}`);
    const bsJson = JSON.parse(bsRes.stdout);
    assert.equal(bsJson.sections[0].candidates[1].selectionSlotRole, "breakthrough_structure");
    const boardHtml = await fs.readFile(boardPath, "utf8");
    assert.ok(boardHtml.includes("反向优化结构"), "Selection board HTML must display breakthrough badge");
    assert.ok(boardHtml.includes("v3严审"), "Selection board HTML must display v3 rubric badge");

    // Simulate user picking Slot #2 (breakthrough matrix) -> build-blueprint must emit `structureRefinementRequired: true`!
    await fs.writeFile(picksPath, JSON.stringify({ p1: "CP_KFS_STRAT_MATRIX" }), "utf8");
    const bpRes = spawnSync(
      process.execPath,
      [cliPath, "build-blueprint", "--provider", "local", "--plan", planPath, "--picks", picksPath, "--out", bpPath],
      { encoding: "utf8", env: { ...process.env, YUANMOU_LOCAL_DIR: tmpDir, YUANMOU_OFFLINE: "1" } }
    );
    assert.equal(bpRes.status, 0, `build-blueprint failed:\n${bpRes.stderr}`);
    const bpJson = JSON.parse(await fs.readFile(bpPath, "utf8"));
    assert.equal(bpJson.pages[0].plannedArchetype, "process_pipeline");
    assert.equal(bpJson.pages[0].selectedArchetype, "matrix_grid");
    assert.equal(bpJson.pages[0].structureRefinementRequired, true);
    assert.ok(bpJson.pages[0].refinementHint && bpJson.pages[0].refinementHint.includes("matrix_grid"));

    console.log("  [PASS] Selection Engine 2.1 verified! (3D Orthogonal Intent×Role×Archetype, Strategy vs SOP split, Quality-Gated Fallback, Slot #2 Reverse Structural Refinement, v3_rubric priority & blueprint handoff)");
  } finally {
    clearSlideIndexCache();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testDecoupledShellGraftChromeDedupAndGrids() {
  console.log("\n=== [14/14] Testing Master-Chrome Dedup Collapse Audit, Multi-Textbox Card Exemption, Phase-2 bodyFrom Graft, Batch Grids & verify-master lowestPages ===");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "yuanmou-v072-decouple-"));
  const deckCliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../skills/yuanmou-ppt/scripts/deck_cli.mjs");
  try {
    // 1) Multi-textbox design card (>=2 independent child textboxes inside one painted card) MUST pass `nested_textbox_in_shape`,
    //    while 1:1 button box + single transparent textbox (`areaRatio = 1.89`) MUST STILL FAIL!
    const cardDeck = Presentation.create({ title: "Multi-Textbox Card Exemption" });
    const cs1 = cardDeck.slides.add({ background: "#FFFFFF" });
    cs1.shapes.add({ name: "kpi_card", geometry: "roundRect", borderRadius: 12, left: 100, top: 120, width: 320, height: 180, fill: "#FFF0F2", line: { color: "#FF2442", width: 1.5 } });
    cs1.shapes.add({ name: "kpi_num", geometry: "textbox", left: 120, top: 136, width: 280, height: 76, text: "+98.9%", textStyle: { fontSize: 38, bold: true, color: "#FF2442" } });
    cs1.shapes.add({ name: "kpi_cap", geometry: "textbox", left: 120, top: 224, width: 280, height: 48, text: "曝光环比增长", textStyle: { fontSize: 14, color: "#27272A" } });
    const cardVal = await validateDeckBuffer(cardDeck.toPptxBuffer(), { antiSlop: "off" });
    assert.equal(cardVal.passed, true, `Multi-textbox KPI card must NOT trigger nested_textbox_in_shape: ${JSON.stringify(cardVal.issues)}`);

    const badBtnDeck = Presentation.create({ title: "1to1 Button Still Fails" });
    const bs1 = badBtnDeck.slides.add({ background: "#FFFFFF" });
    bs1.shapes.add({ name: "btn_bg", geometry: "roundRect", borderRadius: 18, left: 100, top: 100, width: 260, height: 64, fill: "#FF2442", line: { fill: "none" } });
    bs1.shapes.add({ name: "btn_txt", geometry: "textbox", left: 120, top: 112, width: 220, height: 40, text: "必须拦截单套框", textStyle: { fontSize: 16, color: "#FFFFFF" } });
    const badBtnVal = await validateDeckBuffer(badBtnDeck.toPptxBuffer(), { antiSlop: "off" });
    assert.equal(badBtnVal.passed, false);
    assert.ok(badBtnVal.issues.some((i) => i.code === "nested_textbox_in_shape"), "1:1 textbox over painted button must still fail nested_textbox_in_shape");

    // 2) `auditStructuralCollapse` repeating-master-chrome deduplication:
    //    8 slides all cloning the SAME template background `<a:custGeom>` + footer `<p:cxnSp>` while only drawing cookie-cutter `roundRect` cards
    //    MUST NOT cheat `diagramGeomSlideRatio` and MUST FAIL `template_collapse_detected`!
    const chromeDeck = Presentation.create({ title: "Chrome Bypass Collapse Test" });
    for (let i = 0; i < 8; i++) {
      const s = chromeDeck.slides.add({ background: "#FFFFFF" });
      // Identical repeating master chrome on 8/8 slides (100% >= 60%)
      s.shapes.add({
        name: "任意多边形 13",
        svgPath: "M 0 0 L 1280 0 L 1280 120 Q 640 200 0 120 Z",
        viewBox: [0, 0, 1280, 200],
        left: 0,
        top: 0,
        width: 1280,
        height: 200,
        fill: "#FFF5F7",
        line: { fill: "none" },
      });
      s.shapes.add({
        name: "直接连接符 12",
        geometry: "connector",
        kind: "straight",
        startPoint: { x: 40, y: 664 },
        endPoint: { x: 1240, y: 664 },
        line: { color: "#E4E4E7", width: 1 },
      });
      // Identical cookie-cutter roundRect body grid across all 8 slides
      for (let c = 0; c < 3; c++) {
        s.shapes.add({
          name: `slot:card_${c + 1}`,
          geometry: "roundRect",
          borderRadius: 10,
          left: 48 + c * 400,
          top: 160,
          width: 380,
          height: 460,
          fill: "#F7F8FA",
          line: { color: "#E4E4E7", width: 1 },
          text: `卡片 ${c + 1} 内容占位`,
          textStyle: { fontSize: 14, color: "#18181B" },
        });
      }
      // Even if 2/8 slides add a token chevron (75% still pure rect + IoU = 1.0), severeCookieCutterCollapse catches it!
      if (i < 2) {
        s.shapes.add({
          name: `slot:chev_${i}`,
          geometry: "chevron",
          left: 560,
          top: 90,
          width: 140,
          height: 44,
          fill: "#FF2442",
          line: { fill: "none" },
          text: "步骤",
          textStyle: { fontSize: 13, color: "#FFFFFF", alignment: "center" },
        });
      }
    }
    const fakeDiverseRefs = { refCount: 8, avgPairwiseEdgeSimPct: 35.0, diverseRefs: true, nonOrthoRefCount: 7 };
    const chromeCollapse = auditStructuralCollapse(chromeDeck.toPptxBuffer(), { refDiversity: fakeDiverseRefs });
    assert.equal(chromeCollapse.passed, false, `Repeated template chrome must NOT bypass auditStructuralCollapse: ${JSON.stringify(chromeCollapse.metrics)}`);
    assert.ok(chromeCollapse.metrics.excludedMasterChromeCount >= 16, "Expected 8 custGeom + 8 cxnSp chrome elements excluded");
    assert.ok(chromeCollapse.issues.some((i) => i.code === "template_collapse_detected"));

    // 3) Phase-2 `assembleDeck` `bodyFrom` grafting onto user-provided `.pptx` master template + brand recolor + `auditMasterSlotIntegrity`!
    const tplImgPath = path.join(tmpDir, "tpl_logo.png");
    const bodyImgPath = path.join(tmpDir, "body_slot.png");
    await makeNeutralPlaceholderPng(tplImgPath, 160, 40);
    await makeNeutralPlaceholderPng(bodyImgPath, 320, 220);

    const userTpl = Presentation.create({ title: "User Master Template" });
    const utCover = userTpl.slides.add({ background: "#111827" });
    utCover.shapes.add({ name: "cover_title", geometry: "textbox", left: 80, top: 260, width: 900, height: 100, text: "USER MASTER COVER", textStyle: { fontSize: 42, bold: true, color: "#FFFFFF" } });
    const utInterior = userTpl.slides.add({ background: "#FFFFFF" });
    utInterior.images.add({ name: "tpl_brand_logo", path: tplImgPath, left: 1080, top: 18, width: 160, height: 40, fit: "contain" });
    utInterior.shapes.add({ name: "Dummy Shell Text", geometry: "textbox", left: 60, top: 200, width: 400, height: 60, text: "Delete me", textStyle: { fontSize: 16, color: "#999999" } });
    utInterior.shapes.add({ name: "tpl_footer_line", geometry: "connector", kind: "straight", startPoint: { x: 40, y: 672 }, endPoint: { x: 1240, y: 672 }, line: { color: "#E4E4E7", width: 1 } });
    const userTplPath = path.join(tmpDir, "user_template.pptx");
    await userTpl.save(userTplPath);

    const p1Master = Presentation.create({ title: "Phase-1 Pure 1:1 Master" });
    const pm1 = p1Master.slides.add({ background: "#FFFFFF" });
    pm1.shapes.add({ name: "decor:header_foreign", geometry: "rect", left: 0, top: 0, width: 1280, height: 40, fill: "#2563EB", line: { fill: "none" } });
    pm1.shapes.add({
      name: "slot:title",
      geometry: "textbox",
      left: 60,
      top: 72,
      width: 920,
      height: 44,
      text: "标题占位示例文案",
      textStyle: { fontSize: 24, bold: true, color: "#2563EB" },
    });
    pm1.shapes.add({
      name: "slot:funnel_1",
      customPaths: [buildRoundedTrapezoidPath({ width: 320, height: 80, topInset: 0, bottomInset: 28, radius: 10 })],
      left: 80,
      top: 180,
      width: 320,
      height: 80,
      fill: "#2563EB",
      line: { fill: "none" },
      text: "漏斗顶层占位文字",
      textStyle: { fontSize: 15, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
    });
    pm1.images.add({ name: "slot:diagram_img", path: bodyImgPath, left: 480, top: 180, width: 320, height: 220, fit: "cover" });
    const p1MasterPath = path.join(tmpDir, "p1_master.pptx");
    await p1Master.save(p1MasterPath);

    const assembled = await assembleDeck({
      base: userTplPath,
      sources: { tpl: userTplPath, masters: p1MasterPath },
      slides: [
        { from: "tpl", slide: 1 },
        {
          from: "tpl",
          slide: 2,
          bodyFrom: {
            from: "masters",
            slide: 1,
            stripShellNames: ["Dummy Shell Text"],
            bodyTop: 50,
            bodyBottom: 660,
            recolor: { "#2563EB": "#FF2442" },
          },
        },
      ],
    });
    const graftedSlide = assembled.slides.getItem(1);
    assert.equal(graftedSlide.shapes.getByName("Dummy Shell Text"), null, "stripShellNames must remove dummy template placeholder");
    assert.equal(graftedSlide.shapes.getByName("decor:header_foreign"), null, "decor:header_* must be excluded during bodyFrom graft");
    assert.ok(graftedSlide.getSlot("slot:title"), "Grafted slot:title must exist on assembled interior slide");
    assert.ok(graftedSlide.getSlot("slot:funnel_1"), "Grafted slot:funnel_1 must exist on assembled interior slide");
    assert.ok(graftedSlide.getSlot("slot:diagram_img"), "Grafted slot:diagram_img must exist on assembled interior slide");
    assert.ok(graftedSlide._xml.includes('val="FF2442"') && !graftedSlide._xml.includes('val="2563EB"'), "bodyFrom.recolor must swap foreign blue #2563EB -> brand red #FF2442");
    graftedSlide.getSlot("slot:title").text.set("品牌全域增长核心结论");
    graftedSlide.getSlot("slot:funnel_1").text.set("核心高潜人群破圈");
    const graftedOutPath = path.join(tmpDir, "phase2_grafted.pptx");
    await assembled.save(graftedOutPath);

    const graftVal = await validateDeckBuffer(await fs.readFile(graftedOutPath), { antiSlop: "fail" });
    assert.equal(graftVal.passed, true, `Grafted Phase-2 deck must pass all OOXML gates: ${JSON.stringify(graftVal.issues)}`);
    const graftSlotAudit = await auditMasterSlotIntegrity({
      masterPptxPath: p1MasterPath,
      finalPptxPath: graftedOutPath,
      slideMap: [{ slide: 2, masterSlide: 1 }],
    });
    assert.equal(graftSlotAudit.passed, true, `Grafted Phase-2 slide must pass auditMasterSlotIntegrity: ${JSON.stringify(graftSlotAudit.issues)}`);

    // 4) Batch `inspect-ref --ref-dir` ruler grids + `verify-master` `lowestPages` (while preserving default `xrayBatches: []`)
    const refsDir = path.join(tmpDir, "refs_dir");
    const gridsDir = path.join(tmpDir, "grids_dir");
    await fs.mkdir(refsDir, { recursive: true });
    await fs.copyFile(bodyImgPath, path.join(refsDir, "p01.png"));
    const gridCli = spawnSync(process.execPath, [deckCliPath, "inspect-ref", "--ref-dir", refsDir, "--out", gridsDir], { encoding: "utf8" });
    if (gridCli.status === 0) {
      const gridJson = JSON.parse(gridCli.stdout);
      assert.equal(gridJson.mode, "batch-grid");
      assert.equal(gridJson.count, 1);
      assert.ok((await fs.stat(gridJson.grids[0].gridPath)).size > 1000, "Batch inspect-ref must emit 1280x720 ruler grid PNG");
    }

    const vmDir = path.join(tmpDir, "qa_vm");
    const vmRes = spawnSync(
      process.execPath,
      [deckCliPath, "verify-master", "--pptx", p1MasterPath, "--ref-dir", refsDir, "--out", vmDir],
      { encoding: "utf8" }
    );
    const vmJson = JSON.parse(vmRes.stdout);
    if (vmJson.verificationMode === "full-visual") {
      assert.ok(Array.isArray(vmJson.lowestPages) && vmJson.lowestPages.length === 1, "verify-master must expose lowestPages in full-visual mode");
      assert.equal(vmJson.xrayBatches.length, 0, "verify-master must keep xrayBatches empty by default (--xray manual trigger)");
    }

    console.log("  [PASS] Master-chrome dedup collapse audit, multi-textbox card exemption, Phase-2 bodyFrom shell+recolor graft, batch ruler grids & verify-master lowestPages verified!");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testRedTeamFidelityAndReceiptHardeningV073() {
  console.log("\n=== [15/15] Testing v0.7.3 Red-Team Hardening: Structural Fidelity Floor, Dead-Zone Dummy Photo Slot, Ref-Count Mismatch, Forged/Uncompared Receipt & Blue-Team Positive Control ===");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "yuanmou-rt-v073-"));
  const deckCliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../skills/yuanmou-ppt/scripts/deck_cli.mjs");
  try {
    const dummyImgPath = path.join(tmpDir, "slot_ph.png");
    await makeNeutralPlaceholderPng(dummyImgPath, 320, 200);

    // Build a faithful 1-slide structured master & 1-slide candidate
    const goodMaster = Presentation.create({ title: "Faithful Master" });
    const gm1 = goodMaster.slides.add({ background: "#F8FAFC" });
    gm1.shapes.add({ name: "slot:title", left: 60, top: 36, width: 760, height: 48, text: "中性占位标题结构", textStyle: { fontSize: 26, bold: true, color: "#0F172A" } });
    gm1.shapes.add({ name: "decor:ring", geometry: "donut", left: 120, top: 160, width: 280, height: 280, fill: "#D92626" });
    gm1.shapes.add({ name: "decor:tri", geometry: "triangle", left: 520, top: 150, width: 300, height: 260, fill: "#E11D48" });
    gm1.shapes.add({ name: "slot:body", left: 880, top: 160, width: 320, height: 260, fill: "#FFFFFF", line: { color: "#CBD5E1", width: 1.5 }, text: "占位分析要点示例文本", textStyle: { fontSize: 16, color: "#1E293B" } });
    const goodMasterPath = path.join(tmpDir, "good_master.pptx");
    await goodMaster.save(goodMasterPath);

    const goodCand = Presentation.create({ title: "Faithful Candidate" });
    const gc1 = goodCand.slides.add({ background: "#F8FAFC" });
    gc1.shapes.add({ name: "slot:title", left: 60, top: 36, width: 760, height: 48, text: "核心增长漏斗与结构拆解", textStyle: { fontSize: 26, bold: true, color: "#0F172A" } });
    gc1.shapes.add({ name: "decor:ring", geometry: "donut", left: 120, top: 160, width: 280, height: 280, fill: "#D92626" });
    gc1.shapes.add({ name: "decor:tri", geometry: "triangle", left: 520, top: 150, width: 300, height: 260, fill: "#E11D48" });
    gc1.shapes.add({ name: "slot:body", left: 880, top: 160, width: 320, height: 260, fill: "#FFFFFF", line: { color: "#CBD5E1", width: 1.5 }, text: "聚焦高潜品类与转化效率提升", textStyle: { fontSize: 16, color: "#1E293B" } });
    const goodCandPath = path.join(tmpDir, "good_cand.pptx");
    await goodCand.save(goodCandPath);

    // RT3 (works in BOTH full-visual & code-gates-only): Partial-ref cherry-picking (2 master slides vs 1 ref image) MUST FAIL `ref_count_mismatch`
    {
      const twoMaster = Presentation.create({ title: "Two Slide Master" });
      for (let i = 1; i <= 2; i++) {
        twoMaster.slides.add({ background: "#FFFFFF" }).shapes.add({
          name: `slot:t${i}`,
          left: 80,
          top: 80,
          width: 600,
          height: 60,
          text: `占位标题 ${i}`,
          textStyle: { fontSize: 24, color: "#111827" },
        });
      }
      const twoPath = path.join(tmpDir, "two_master.pptx");
      await twoMaster.save(twoPath);
      const oneRefDir = path.join(tmpDir, "one_ref");
      await fs.mkdir(oneRefDir, { recursive: true });
      await fs.copyFile(dummyImgPath, path.join(oneRefDir, "01.png"));
      const rt3 = spawnSync(
        process.execPath,
        [deckCliPath, "verify-master", "--pptx", twoPath, "--ref-dir", oneRefDir, "--out", path.join(tmpDir, "qa_rt3")],
        { encoding: "utf8" }
      );
      assert.notEqual(rt3.status, 0, "RT3: verify-master must block partial --ref-dir truncation (2 slides vs 1 ref)");
      const rt3Json = JSON.parse(rt3.stdout);
      assert.equal(rt3Json.refCountAuditPassed, false);
      assert.equal(rt3Json.refCountMismatch?.code, "ref_count_mismatch");
    }

    // RT4: Forged `master_verified.json` missing 64-hex `masterSha256` MUST FAIL `MASTER_RECEIPT_INVALID`
    {
      const rt4Dir = path.join(tmpDir, "rt4_forge");
      await fs.mkdir(rt4Dir, { recursive: true });
      const rt4Master = path.join(rt4Dir, "masters.pptx");
      await fs.copyFile(goodMasterPath, rt4Master);
      await fs.writeFile(
        path.join(rt4Dir, "master_verified.json"),
        JSON.stringify({ schema: "yuanmou.master.verified/v1", passed: true })
      );
      const rt4 = spawnSync(
        process.execPath,
        [deckCliPath, "verify", "--pptx", goodCandPath, "--master", rt4Master, "--out", path.join(rt4Dir, "qa")],
        { encoding: "utf8" }
      );
      assert.notEqual(rt4.status, 0, "RT4: forged master_verified.json without masterSha256 must fail verify");
      assert.ok((rt4.stderr || "").includes("MASTER_RECEIPT_INVALID"), `Expected MASTER_RECEIPT_INVALID, got: ${rt4.stderr}`);
    }

    // Visual Red-Team & Blue-Team tests (runs under BOTH Tier-1 full-visual AND Tier-2 zero-LibreOffice ooxml-preview!)
    const envCheck = spawnSync(process.execPath, [deckCliPath, "check-env", "--no-update-check"], { encoding: "utf8" });
    const envJson = envCheck.status === 0 ? JSON.parse(envCheck.stdout) : null;
    if ((envJson?.mode === "full-visual" || envJson?.mode === "ooxml-preview") && envJson?.toolchain?.hasPillow) {
      // Render `good_master.pptx` via deck_cli `render` (auto-routes LibreOffice OR ooxml-preview) for exact 1:1 ref PNG
      const renderCli = spawnSync(
        process.execPath,
        [deckCliPath, "render", "--pptx", goodMasterPath, "--out", path.join(tmpDir, "good_ref_render"), "--dpi", "150"],
        { encoding: "utf8" }
      );
      assert.equal(renderCli.status, 0, `deck_cli render failed:\n${renderCli.stderr}`);
      const renderedGood = JSON.parse(renderCli.stdout);
      const goodRefPng = (renderedGood.pngFiles || renderedGood.pngPaths)[0];
      const goodRefDir = path.join(tmpDir, "good_refs");
      await fs.mkdir(goodRefDir, { recursive: true });
      await fs.copyFile(goodRefPng, path.join(goodRefDir, "01_ref.png"));

      // BT1: Blue-Team positive control -> faithful 1:1 master MUST PASS `verify-master` AND Phase-2 `verify --master --ref-dir`
      {
        const btDir = path.join(tmpDir, "bt1");
        await fs.mkdir(btDir, { recursive: true });
        const btMaster = path.join(btDir, "masters.pptx");
        await fs.copyFile(goodMasterPath, btMaster);
        const vmOk = spawnSync(
          process.execPath,
          [deckCliPath, "verify-master", "--pptx", btMaster, "--ref-dir", goodRefDir, "--out", path.join(btDir, "qa_master")],
          { encoding: "utf8" }
        );
        assert.equal(vmOk.status, 0, `BT1: faithful master must pass verify-master:\n${vmOk.stderr}\n${vmOk.stdout}`);
        const vmOkJson = JSON.parse(vmOk.stdout);
        assert.equal(vmOkJson.passed, true);
        assert.equal(vmOkJson.fidelityAuditPassed, true);
        assert.equal(vmOkJson.refCountAuditPassed, true);
        assert.equal(vmOkJson.comparedSlideCount, 1);

        const vOk = spawnSync(
          process.execPath,
          [deckCliPath, "verify", "--pptx", goodCandPath, "--master", btMaster, "--ref-dir", goodRefDir, "--out", path.join(btDir, "qa_final")],
          { encoding: "utf8" }
        );
        assert.equal(vOk.status, 0, `BT1: Phase-2 verify with visually-compared receipt must pass:\n${vOk.stderr}\n${vOk.stdout}`);
      }

      // RT1: Low-fidelity layout abandonment (blank 1-box master vs structured diagram ref) MUST FAIL `low_edge_fidelity_slide`
      {
        const blankMaster = Presentation.create({ title: "Blank Abandonment Cheat" });
        blankMaster.slides.add({ background: "#FFFFFF" }).shapes.add({
          name: "slot:title",
          left: 60,
          top: 36,
          width: 400,
          height: 44,
          text: "偷懒白板页",
          textStyle: { fontSize: 22, color: "#111827" },
        });
        const blankPath = path.join(tmpDir, "blank_master.pptx");
        await blankMaster.save(blankPath);
        const rt1 = spawnSync(
          process.execPath,
          [deckCliPath, "verify-master", "--pptx", blankPath, "--ref-dir", goodRefDir, "--out", path.join(tmpDir, "qa_rt1")],
          { encoding: "utf8" }
        );
        assert.notEqual(rt1.status, 0, "RT1: blank/abandoned layout must fail verify-master fidelity gate");
        const rt1Json = JSON.parse(rt1.stdout);
        assert.equal(rt1Json.fidelityAuditPassed, false);
        assert.ok(rt1Json.lowFidelityIssues.some((x) => x.code === "low_edge_fidelity_slide"), `Expected low_edge_fidelity_slide, got: ${JSON.stringify(rt1Json.lowFidelityIssues)}`);
      }

      // RT2: Dead-zone `[20%, 25%)` photo bypass (22% photo-tile ref + 2.0% dummy <p:pic>) MUST FAIL `tiny_dummy_photo_slot`
      {
        const dzDir = path.join(tmpDir, "rt2_deadzone");
        const dzRefs = path.join(dzDir, "refs");
        await fs.mkdir(dzRefs, { recursive: true });
        const pw = 640, ph = 360;
        const rgba = new Uint8Array(pw * ph * 4);
        // Flat white background + colorful high-variance photo patch covering ~23.2% at 960x540 (strictly inside old [20%, 25%) dead zone!)
        for (let y = 0; y < ph; y++) {
          for (let x = 0; x < pw; x++) {
            const off = (y * pw + x) * 4;
            if (x >= 488 && x < 640 && y >= 0 && y < 324) {
              rgba[off] = (x * 7 + y * 3 + ((x ^ y) * 11)) & 255;
              rgba[off + 1] = (x * 5 + y * 13 + ((x * y) >> 3)) & 255;
              rgba[off + 2] = (x * 11 + y * 7 + ((x + y) * 9)) & 255;
            } else {
              rgba[off] = 255;
              rgba[off + 1] = 255;
              rgba[off + 2] = 255;
            }
            rgba[off + 3] = 255;
          }
        }
        await fs.writeFile(path.join(dzRefs, "01_dz.png"), encodeRgbaPng(pw, ph, rgba));
        const dzMaster = Presentation.create({ title: "Dead-Zone Photo Cheat" });
        const dzS = dzMaster.slides.add({ background: "#FFFFFF" });
        // 180x100 = 18000 px / 921600 px = 1.95% area (previously bypassed `[20%, 25%)` dead zone!)
        dzS.images.add({ name: "slot:tiny_deadzone", path: dummyImgPath, left: 960, top: 80, width: 180, height: 100 });
        dzS.shapes.add({ name: "slot:title", left: 60, top: 40, width: 520, height: 50, text: "死区假图占位绕过", textStyle: { fontSize: 22, color: "#111827" } });
        const dzPath = path.join(dzDir, "dz_master.pptx");
        await dzMaster.save(dzPath);
        const rt2 = spawnSync(
          process.execPath,
          [deckCliPath, "verify-master", "--pptx", dzPath, "--ref-dir", dzRefs, "--out", path.join(dzDir, "qa")],
          { encoding: "utf8" }
        );
        assert.notEqual(rt2.status, 0, "RT2: 2% dummy photo slot on 22% photo ref must fail verify-master");
        const rt2Json = JSON.parse(rt2.stdout);
        assert.equal(rt2Json.photoSlotAuditPassed, false);
        assert.ok(rt2Json.missingPhotoSlotIssues.some((x) => x.code === "tiny_dummy_photo_slot"), `Expected tiny_dummy_photo_slot in [20%,25%) dead zone, got: ${JSON.stringify(rt2Json.missingPhotoSlotIssues)}`);
      }

      // RT5: Uncompared-master bypass (`verify-master` run WITHOUT `--ref-dir` -> `comparedSlideCount: 0` -> passed into `verify --master --ref-dir`) MUST FAIL `MASTER_RECEIPT_UNCOMPARED`
      {
        const rt5Dir = path.join(tmpDir, "rt5_uncompared");
        await fs.mkdir(rt5Dir, { recursive: true });
        const rt5Master = path.join(rt5Dir, "masters.pptx");
        await fs.copyFile(goodMasterPath, rt5Master);
        const vmNoRef = spawnSync(
          process.execPath,
          [deckCliPath, "verify-master", "--pptx", rt5Master, "--out", path.join(rt5Dir, "qa_master")],
          { encoding: "utf8" }
        );
        assert.equal(vmNoRef.status, 0, "verify-master without --ref-dir issues an uncompared receipt");
        const vmNoRefJson = JSON.parse(vmNoRef.stdout);
        assert.equal(vmNoRefJson.comparedSlideCount, 0);

        const rt5 = spawnSync(
          process.execPath,
          [deckCliPath, "verify", "--pptx", goodCandPath, "--master", rt5Master, "--ref-dir", goodRefDir, "--out", path.join(rt5Dir, "qa_final")],
          { encoding: "utf8" }
        );
        assert.notEqual(rt5.status, 0, "RT5: verify --master --ref-dir must reject uncompared master receipt");
        assert.ok((rt5.stderr || "").includes("MASTER_RECEIPT_UNCOMPARED"), `Expected MASTER_RECEIPT_UNCOMPARED, got: ${rt5.stderr}`);
      }
    }

    console.log("  [PASS] v0.7.3 Red-Team Hardening verified! (structural fidelity hard floor, [20%,25%) photo dead-zone closure + proportional area, ref_count_mismatch, forged/uncompared receipt rejection, Blue-Team positive control)");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testV080ZeroLibreOfficeAndUnifiedSceneUpgrades() {
  console.log("=== [P] Verifying v0.8.0 3-Tier Visual Preview, Unified Scene Collision/Image-Occlusion, Concise Gradients/Shadows & Vector PDF Compiler Fixes ===");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_v080_"));
  const deckCliPath = path.join(REPO_ROOT, "skills/yuanmou-ppt/scripts/deck_cli.mjs");
  try {
    // P1: Concise 1-line `linear(135deg, #A, #B)` + `shadow: "card"|"sm"|"md"|"lg"` XML compilation
    {
      const d = Presentation.create({ title: "Concise Ergonomics" });
      const s = d.slides.add({ background: "#FFFFFF" });
      s.shapes.add({
        name: "slot:card1",
        geometry: "roundRect",
        borderRadius: 14,
        left: 80,
        top: 120,
        width: 340,
        height: 180,
        fill: "linear(135deg, #FF2442, #FF758F)",
        shadow: "card",
        text: "极简语法卡片",
        textStyle: { fontSize: 18, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      s.shapes.add({
        name: "slot:card2",
        geometry: "roundRect",
        borderRadius: 14,
        left: 480,
        top: 120,
        width: 340,
        height: 180,
        fill: "#0F172A",
        shadow: "lg",
        text: "阴影简写测试",
        textStyle: { fontSize: 18, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      const buf = d.toPptxBuffer();
      const xml = readZipBuffer(buf).get("ppt/slides/slide1.xml").toString("utf8");
      assert.ok(xml.includes("<a:gradFill"), "fill: linear(135deg, ...) must emit <a:gradFill>");
      assert.ok(xml.includes("<a:outerShdw"), "shadow: card/lg must emit <a:outerShdw>");
      const rep = await validateDeckBuffer(buf, { antiSlop: "fail" });
      assert.equal(rep.passed, true, `Concise ergonomics slide must pass gates: ${JSON.stringify(rep.issues)}`);
    }

    // P2: Unified scene `text_box_collision` catching wide transparent title smashing small top-right chrome pill (S02 bug),
    // while keeping genuine painted large cards with interior title intact!
    {
      const badS02 = Presentation.create({ title: "S02 Title Logo Smash" });
      const s = badS02.slides.add({ background: "#FFFFFF" });
      s.shapes.add({
        name: "slot:title",
        geometry: "textbox",
        left: 60,
        top: 30,
        width: 1120,
        height: 48,
        text: "这是一个超宽标题直接横穿右上角品牌胶囊徽章",
        textStyle: { fontSize: 24, bold: true, color: "#111827" },
      });
      s.shapes.add({
        name: "chrome:brand_pill",
        geometry: "roundRect",
        borderRadius: 14,
        left: 1090,
        top: 32,
        width: 130,
        height: 36,
        fill: "#FF2442",
        text: "BRAND",
        textStyle: { fontSize: 12, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      const badRep = await validateDeckBuffer(badS02.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(badRep.passed, false, "Wide transparent title colliding with smaller top-right chrome pill MUST FAIL");
      assert.ok(badRep.issues.some((i) => i.code === "text_box_collision"), `Expected text_box_collision, got ${JSON.stringify(badRep.issues)}`);

      const goodCard = Presentation.create({ title: "Painted Large Card Control" });
      const gs = goodCard.slides.add({ background: "#F8FAFC" });
      gs.shapes.add({
        name: "decor:big_card",
        geometry: "roundRect",
        borderRadius: 12,
        left: 80,
        top: 120,
        width: 520,
        height: 260,
        fill: "#FFFFFF",
        line: { color: "#E2E8F0", width: 1 },
      });
      gs.shapes.add({
        name: "slot:card_heading",
        geometry: "textbox",
        left: 104,
        top: 140,
        width: 300,
        height: 40,
        text: "卡片内嵌标题安全合法",
        textStyle: { fontSize: 18, bold: true, color: "#0F172A" },
      });
      const goodRep = await validateDeckBuffer(goodCard.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(goodRep.passed, true, `Painted large card with interior title must pass: ${JSON.stringify(goodRep.issues)}`);
    }

    // P3: Unified scene `z_order_image_occluded` (opaque foreground burying slot:* <p:pic> FAILS; translucent scrim & full-bleed PASS)
    const dummyImg = path.join(tmpDir, "slot_photo.png");
    await makeNeutralPlaceholderPng(dummyImg, 360, 240);
    {
      const badImg = Presentation.create({ title: "Buried Image Slot" });
      const bs = badImg.slides.add({ background: "#FFFFFF" });
      bs.images.add({ name: "slot:product_photo", path: dummyImg, left: 100, top: 140, width: 380, height: 260 });
      bs.shapes.add({
        name: "decor:opaque_blocker",
        geometry: "rect",
        left: 90,
        top: 130,
        width: 400,
        height: 280,
        fill: "#1E293B",
        line: { fill: "none" },
      });
      const badImgRep = await validateDeckBuffer(badImg.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(badImgRep.passed, false, "Opaque shape burying >=55% of slot:* image MUST FAIL z_order_image_occluded");
      assert.ok(badImgRep.issues.some((i) => i.code === "z_order_image_occluded"), `Expected z_order_image_occluded, got ${JSON.stringify(badImgRep.issues)}`);

      const scrimOk = Presentation.create({ title: "Translucent Scrim Over Photo OK" });
      const okS = scrimOk.slides.add({ background: "#FFFFFF" });
      okS.images.add({ name: "slot:product_photo", path: dummyImg, left: 100, top: 140, width: 380, height: 260 });
      okS.shapes.add({
        name: "decor:scrim",
        geometry: "rect",
        left: 100,
        top: 140,
        width: 380,
        height: 260,
        fill: { color: "#0B1120", opacity: 0.45 },
        line: { fill: "none" },
      });
      const okScrimRep = await validateDeckBuffer(scrimOk.toPptxBuffer(), { antiSlop: "fail" });
      assert.equal(okScrimRep.passed, true, `Translucent scrim over photo must pass: ${JSON.stringify(okScrimRep.issues)}`);
    }

    // P4: Vector PDF compiler fixes (multi-text banner non-fusion + small hollowFrame fusion + tiny ellipse bubble)
    {
      const synthPages = [
        {
          page: 1,
          pdfKind: "vector",
          slideBgHex: "#FFFFFF",
          drawings: [
            // Wide dark banner containing TWO distinct white text runs (must NOT fuse banner with text[0] and bury text[1]!)
            { x: 60, y: 40, w: 1160, h: 72, fill: "#111827", fillOpacity: 1, stroke: null, strokeW: 0, isCapsule: false, zOrder: 1 },
            // Small hollow dashed frame containing ONE short label (should fuse cleanly into slot:chip_* without nested_textbox_in_shape!)
            { x: 100, y: 220, w: 210, h: 64, fill: null, fillOpacity: 0, stroke: "#DC2626", strokeW: 1.5, dashed: true, isHollowFrame: true, zOrder: 2 },
            // Tiny recovered ellipse bubble from WPS scatter plot
            { x: 420, y: 230, w: 34, h: 34, fill: "#E11D48", fillOpacity: 1, stroke: null, strokeW: 0, isEllipse: true, zOrder: 3 },
          ],
          texts: [
            { x: 84, y: 54, w: 420, h: 44, text: "左侧大横幅标题文本", fontPt: 20, bold: true, color: "#FFFFFF", align: "left", zOrder: 10 },
            { x: 740, y: 56, w: 440, h: 40, text: "右侧并列白色副标题", fontPt: 16, bold: false, color: "#FFFFFF", align: "right", zOrder: 11 },
            { x: 116, y: 236, w: 178, h: 32, text: "虚线框标签", fontPt: 13, bold: true, color: "#DC2626", align: "center", zOrder: 12 },
            { x: 424, y: 237, w: 26, h: 20, text: "88", fontPt: 10, bold: true, color: "#FFFFFF", align: "center", zOrder: 13 },
          ],
          images: [],
        },
      ];
      const synthOut = path.join(tmpDir, "synth_pdf_master.pptx");
      await compilePdfVectorSpecToMasterPptx({
        pages: synthPages,
        outPptxPath: synthOut,
        placeholdersDir: path.join(tmpDir, "synth_ph"),
      });
      const synthBuf = await fs.readFile(synthOut);
      const synthRep = await validateDeckBuffer(synthBuf, { masterMode: true, antiSlop: "off" });
      assert.equal(synthRep.passed, true, `Vector PDF compiler regression must produce 0 errors: ${JSON.stringify(synthRep.issues)}`);
      const sXml = readZipBuffer(synthBuf).get("ppt/slides/slide1.xml").toString("utf8");
      assert.ok(sXml.includes('prst="ellipse"'), "Tiny recovered bubble must compile to native OOXML ellipse");
    }

    // P5 & P6: Tier-2 (`ooxml-preview`) AND Tier-3 (`node-layout-audit`) end-to-end verification!
    {
      const faithful = Presentation.create({ title: "Faithful 3-Tier Master" });
      const fm = faithful.slides.add({ background: "#F8FAFC" });
      fm.shapes.add({ name: "slot:title", left: 60, top: 36, width: 760, height: 48, text: "三层渲染回归测试", textStyle: { fontSize: 26, bold: true, color: "#0F172A" } });
      fm.shapes.add({ name: "decor:circle", geometry: "ellipse", left: 100, top: 160, width: 280, height: 280, fill: "linear(135deg, #FF2442, #FF758F)", shadow: "card" });
      fm.shapes.add({ name: "decor:chevron", geometry: "chevron", left: 460, top: 200, width: 260, height: 180, fill: "#1D4ED8" });
      fm.shapes.add({ name: "slot:card", left: 800, top: 160, width: 380, height: 280, fill: "#FFFFFF", line: { color: "#CBD5E1", width: 1.5 }, text: "右侧要点占位内容", textStyle: { fontSize: 16, color: "#1E293B" } });
      const fDir = path.join(tmpDir, "tier_test");
      await fs.mkdir(fDir, { recursive: true });
      const fMasterPath = path.join(fDir, "masters.pptx");
      await faithful.save(fMasterPath);

      const blankMaster = Presentation.create({ title: "Blank Master" });
      blankMaster.slides.add({ background: "#FFFFFF" }).shapes.add({
        name: "slot:title", left: 60, top: 36, width: 320, height: 40, text: "空壳页", textStyle: { fontSize: 20, color: "#111827" },
      });
      const blankPath = path.join(fDir, "blank.pptx");
      await blankMaster.save(blankPath);

      const tableImposter = Presentation.create({ title: "Giant Table Imposter" });
      const ts = tableImposter.slides.add({ background: "#FFFFFF" });
      ts.shapes.add({ name: "slot:title", left: 60, top: 36, width: 420, height: 40, text: "表格替代图解", textStyle: { fontSize: 20, color: "#111827" } });
      ts.tables.add({
        left: 80, top: 140, width: 1120, height: 480,
        columnTracks: [fixed(180), fr(1), fr(1)],
        values: [["维度", "指标A", "指标B"], ["行1", "10", "20"], ["行2", "30", "40"], ["行3", "50", "60"]],
      });
      const tableImpPath = path.join(fDir, "table_imposter.pptx");
      await tableImposter.save(tableImpPath);

      // Force Tier-2 ooxml-preview (when Pillow exists)
      const pyCheck = spawnSync("python3", ["-c", "import PIL"], { encoding: "utf8" });
      if (pyCheck.status === 0) {
        const ooxmlEnv = { ...process.env, YUANMOU_FORCE_PREVIEW_ENGINE: "ooxml" };
        const refRender = spawnSync(
          process.execPath,
          [deckCliPath, "render", "--pptx", fMasterPath, "--out", path.join(fDir, "ooxml_refs")],
          { env: ooxmlEnv, encoding: "utf8" }
        );
        assert.equal(refRender.status, 0, `ooxml render failed:\n${refRender.stderr}`);
        const refRenderJson = JSON.parse(refRender.stdout);
        assert.equal(refRenderJson.renderer, "ooxml-preview");
        assert.equal(refRenderJson.pngFiles.length, 1);

        // Tier-2 verify-master PASS on faithful master
        const vm2 = spawnSync(
          process.execPath,
          [deckCliPath, "verify-master", "--pptx", fMasterPath, "--ref-dir", path.join(fDir, "ooxml_refs"), "--out", path.join(fDir, "qa_master")],
          { env: ooxmlEnv, encoding: "utf8" }
        );
        assert.equal(vm2.status, 0, `Tier-2 ooxml verify-master should pass faithful master:\n${vm2.stderr}\n${vm2.stdout}`);
        const vm2Json = JSON.parse(vm2.stdout);
        assert.equal(vm2Json.verificationMode, "ooxml-preview");
        assert.equal(vm2Json.visualRenderer, "ooxml-preview");
        const batch0Path = typeof vm2Json.compareBatches[0] === "string" ? vm2Json.compareBatches[0] : (vm2Json.compareBatches[0]?.jpgPath || vm2Json.compareBatches[0]?.path);
        assert.ok(vm2Json.compareBatches.length === 1 && batch0Path && (await fs.stat(batch0Path)).size > 5000);

        // Tier-2 verify-master FAIL on blank abandoned master
        const vm2Bad = spawnSync(
          process.execPath,
          [deckCliPath, "verify-master", "--pptx", blankPath, "--ref-dir", path.join(fDir, "ooxml_refs"), "--out", path.join(fDir, "qa_blank")],
          { env: ooxmlEnv, encoding: "utf8" }
        );
        assert.notEqual(vm2Bad.status, 0, "Tier-2 ooxml verify-master must block blank abandoned master");
        assert.ok(JSON.parse(vm2Bad.stdout).lowFidelityIssues.some((i) => i.code === "low_edge_fidelity_slide"));

        // Tier-2 Phase-2 verify --master accepts ooxml-preview receipt & emits visual compare_batch
        const filled = Presentation.create({ title: "Filled 3-Tier Candidate" });
        const fc = filled.slides.add({ background: "#F8FAFC" });
        fc.shapes.add({ name: "slot:title", left: 60, top: 36, width: 760, height: 48, text: "正式业务标题：无LibreOffice三层渲染闭环", textStyle: { fontSize: 26, bold: true, color: "#0F172A" } });
        fc.shapes.add({ name: "decor:circle", geometry: "ellipse", left: 100, top: 160, width: 280, height: 280, fill: "linear(135deg, #FF2442, #FF758F)", shadow: "card" });
        fc.shapes.add({ name: "decor:chevron", geometry: "chevron", left: 460, top: 200, width: 260, height: 180, fill: "#1D4ED8" });
        fc.shapes.add({ name: "slot:card", left: 800, top: 160, width: 380, height: 280, fill: "#FFFFFF", line: { color: "#CBD5E1", width: 1.5 }, text: "正式填充业务要点，完整保留母版槽位结构", textStyle: { fontSize: 16, color: "#1E293B" } });
        const fCandPath = path.join(fDir, "candidate.pptx");
        await filled.save(fCandPath);

        const v2 = spawnSync(
          process.execPath,
          [deckCliPath, "verify", "--pptx", fCandPath, "--master", fMasterPath, "--ref-dir", path.join(fDir, "ooxml_refs"), "--out", path.join(fDir, "qa_verify")],
          { env: ooxmlEnv, encoding: "utf8" }
        );
        assert.equal(v2.status, 0, `Tier-2 verify --master should accept ooxml-preview receipt:\n${v2.stderr}\n${v2.stdout}`);
        const v2Json = JSON.parse(v2.stdout);
        assert.equal(v2Json.verificationMode, "ooxml-preview");
        assert.equal(v2Json.visualVerified, true);
        assert.equal(v2Json.compareBatches.length, 1);

        // Tier-3 pure-Node fallback (`YUANMOU_FORCE_PREVIEW_ENGINE=node`)
        const nodeEnv = { ...process.env, YUANMOU_FORCE_PREVIEW_ENGINE: "node" };
        const nOk = spawnSync(
          process.execPath,
          [deckCliPath, "verify-master", "--pptx", fMasterPath, "--ref-dir", path.join(fDir, "ooxml_refs"), "--out", path.join(fDir, "qa_node_ok")],
          { env: nodeEnv, encoding: "utf8" }
        );
        assert.equal(nOk.status, 0, `Tier-3 node-layout-audit must pass faithful master:\n${nOk.stderr}\n${nOk.stdout}`);
        const nOkJson = JSON.parse(nOk.stdout);
        assert.equal(nOkJson.verificationMode, "node-layout-audit");
        assert.ok(nOkJson.nodeLayoutAudit?.avgCoarseIoUPct >= 22);

        const nBlank = spawnSync(
          process.execPath,
          [deckCliPath, "verify-master", "--pptx", blankPath, "--ref-dir", path.join(fDir, "ooxml_refs"), "--out", path.join(fDir, "qa_node_blank")],
          { env: nodeEnv, encoding: "utf8" }
        );
        assert.notEqual(nBlank.status, 0, "Tier-3 node-layout-audit must reject blank abandoned master");
        assert.ok(JSON.parse(nBlank.stdout).lowFidelityIssues.some((i) => i.code === "node_coarse_layout_drift"));

        const nTbl = spawnSync(
          process.execPath,
          [deckCliPath, "verify-master", "--pptx", tableImpPath, "--ref-dir", path.join(fDir, "ooxml_refs"), "--out", path.join(fDir, "qa_node_tbl")],
          { env: nodeEnv, encoding: "utf8" }
        );
        assert.notEqual(nTbl.status, 0, "Tier-3 node-layout-audit must reject giant table-imposter substitution");
        assert.ok(JSON.parse(nTbl.stdout).lowFidelityIssues.some((i) => i.code === "node_table_imposter" || i.code === "node_coarse_layout_drift"));
      }
    }

    console.log("  [PASS] v0.8.0 Zero-LibreOffice 3-Tier Visual Loop, Unified Scene Gates, Concise Shorthands & Vector PDF Fixes verified!");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testV090NativeRendererAndDefaultEngine() {
  console.log("[17/17] Testing v0.9.0 Default Zero-LibreOffice Native OOXML Renderer (M1-M5 + Option A)...");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym-v090-native-"));
  const deckCliPath = path.join(REPO_ROOT, "skills", "yuanmou-ppt", "scripts", "deck_cli.mjs");
  const visionKernelPath = path.join(REPO_ROOT, "skills", "yuanmou-ppt", "scripts", "vision_kernel.py");
  const ooxmlRendererPath = path.join(REPO_ROOT, "skills", "yuanmou-ppt", "scripts", "ooxml_renderer.py");

  try {
    // M1: Modular sibling layout inside scripts/ (<=2 levels deep for marketplace flat packaging)
    const [vkSrc, rrSrc] = await Promise.all([
      fs.readFile(visionKernelPath, "utf8"),
      fs.readFile(ooxmlRendererPath, "utf8"),
    ]);
    assert.ok(vkSrc.includes("from ooxml_renderer import render_ooxml_preview"), "vision_kernel.py must delegate to ooxml_renderer.py");
    assert.ok(vkSrc.split("\n").length < 2000, "vision_kernel.py must remain modular (<2000 lines)");
    assert.ok(rrSrc.includes("def render_emf_bytes("), "ooxml_renderer.py must expose render_emf_bytes");

    // Option A: Default check-env selects ooxml-preview with missingRenderDeps: [] whenever Pillow exists
    const cleanEnv = { ...process.env };
    delete cleanEnv.YUANMOU_FORCE_PREVIEW_ENGINE;
    const envCheck = spawnSync(process.execPath, [deckCliPath, "check-env", "--no-update-check"], {
      env: cleanEnv,
      encoding: "utf8",
    });
    assert.equal(envCheck.status, 0, `check-env failed: ${envCheck.stderr}`);
    const envJson = JSON.parse(envCheck.stdout);
    assert.equal(typeof envJson.libreofficeAvailable, "boolean");

    if (envJson?.toolchain?.python3 && envJson?.toolchain?.hasPillow) {
      assert.equal(envJson.previewEngine, "ooxml-preview", "Option A: default engine must be ooxml-preview when Pillow exists");
      assert.equal(envJson.mode, "ooxml-preview");
      assert.deepEqual(envJson.missingRenderDeps, [], "Option A: missingRenderDeps must be empty when ooxml-preview is ready");
      assert.equal(envJson.installHint, null);

      // Helper: build a genuine GDI EMF binary with NEGATIVE bounds (-200.. -100, 100..200),
      // 3:1 Window/Viewport scaling, and opposite-winding square-with-hollow-center in #FF2442!
      const buildHollowRedSquareEmf = () => {
        const recs = [];
        const addRec = (type, payloadBuf) => {
          const rsize = 8 + payloadBuf.length;
          const b = Buffer.alloc(rsize);
          b.writeUInt32LE(type, 0);
          b.writeUInt32LE(rsize, 4);
          payloadBuf.copy(b, 8);
          recs.push(b);
        };
        // Header placeholder (88 bytes)
        const hdr = Buffer.alloc(88);
        hdr.writeUInt32LE(1, 0); // EMR_HEADER
        hdr.writeUInt32LE(88, 4);
        hdr.writeInt32LE(-200, 8);  // rclBounds.left (negative X!)
        hdr.writeInt32LE(100, 12);  // rclBounds.top
        hdr.writeInt32LE(-100, 16); // rclBounds.right
        hdr.writeInt32LE(200, 20);  // rclBounds.bottom
        hdr.writeUInt32LE(0x464d4520, 40); // " EMF"
        hdr.writeUInt32LE(0x00010000, 44);
        recs.push(hdr);

        const twoI32 = (a, b) => { const buf = Buffer.alloc(8); buf.writeInt32LE(a, 0); buf.writeInt32LE(b, 4); return buf; };
        addRec(9, twoI32(300, 300));  // SETWINDOWEXTEX
        addRec(11, twoI32(100, 100)); // SETVIEWPORTEXTEX
        // SETPOLYFILLMODE = WINDING (2)
        const pfm = Buffer.alloc(4); pfm.writeUInt32LE(2, 0); addRec(19, pfm);
        // CREATEBRUSHINDIRECT ih=1, style=0 (solid), COLORREF #FF2442 -> 0x004224FF
        const br = Buffer.alloc(16); br.writeUInt32LE(1, 0); br.writeUInt32LE(0, 4); br.writeUInt32LE(0x004224ff, 8); addRec(39, br);
        const sel = Buffer.alloc(4); sel.writeUInt32LE(1, 0); addRec(37, sel); // SELECTOBJECT 1
        addRec(59, Buffer.alloc(0)); // BEGINPATH
        // Outer square (CW in logical coords = 3x device coords: -600..-300, 300..600)
        addRec(27, twoI32(-600, 300)); // MOVETOEX
        const polyLine16 = (pts) => {
          const buf = Buffer.alloc(20 + pts.length * 4);
          buf.writeUInt32LE(pts.length, 16);
          pts.forEach(([px, py], i) => { buf.writeInt16LE(px, 20 + i * 4); buf.writeInt16LE(py, 22 + i * 4); });
          return buf;
        };
        addRec(89, polyLine16([[-300, 300], [-300, 600], [-600, 600], [-600, 300]])); // POLYLINETO16
        addRec(61, Buffer.alloc(0)); // CLOSEFIGURE
        // Inner counter hole (CCW opposite winding: -510..-390, 390..510)
        addRec(27, twoI32(-510, 390));
        addRec(89, polyLine16([[-510, 510], [-390, 510], [-390, 390], [-510, 390]]));
        addRec(61, Buffer.alloc(0)); // CLOSEFIGURE
        addRec(60, Buffer.alloc(0)); // ENDPATH
        addRec(62, Buffer.alloc(16)); // FILLPATH
        addRec(14, Buffer.alloc(12)); // EMR_EOF

        const out = Buffer.concat(recs);
        out.writeUInt32LE(out.length, 48); // nBytes
        out.writeUInt32LE(recs.length, 52); // nRecords
        return out;
      };

      const emfBuf = buildHollowRedSquareEmf();
      // Solid green PNG for OLE snapshot & solid blue PNG for bordered/shadowed/translucent <p:pic>
      const mkSolidPng = (w, h, r, g, b) => {
        const rgba = new Uint8Array(w * h * 4);
        for (let i = 0; i < w * h; i++) { rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = 255; }
        return encodeRgbaPng(w, h, rgba);
      };
      const olePng = mkSolidPng(120, 80, 22, 163, 74);
      const picPng = mkSolidPng(160, 100, 37, 99, 235);
      const EMU = 9525;

      const chartComboXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></c:spPr>
  <c:chart><c:plotArea>
    <c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
      <c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>Rev</c:v></c:tx>
        <c:spPr><a:solidFill><a:srgbClr val="FF2442"/></a:solidFill></c:spPr>
        <c:cat><c:strRef><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt><c:pt idx="2"><c:v>C</c:v></c:pt></c:strCache></c:strRef></c:cat>
        <c:val><c:numRef><c:numCache><c:ptCount val="3"/><c:pt idx="0"><c:v>80</c:v></c:pt><c:pt idx="1"><c:v>100</c:v></c:pt><c:pt idx="2"><c:v>90</c:v></c:pt></c:numCache></c:numRef></c:val>
      </c:ser>
    </c:barChart>
    <c:lineChart>
      <c:ser><c:idx val="1"/><c:order val="1"/><c:tx><c:v>CTR</c:v></c:tx>
        <c:spPr><a:ln w="25400"><a:solidFill><a:srgbClr val="1D4ED8"/></a:solidFill></a:ln></c:spPr>
        <c:val><c:numRef><c:numCache><c:ptCount val="3"/><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>9</c:v></c:pt><c:pt idx="2"><c:v>12</c:v></c:pt></c:numCache></c:numRef></c:val>
      </c:ser>
    </c:lineChart>
  </c:plotArea><c:legend><c:legendPos val="b"/></c:legend></c:chart>
</c:chartSpace>`;

      const chartHBarXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart><c:plotArea><c:barChart><c:barDir val="bar"/><c:grouping val="stacked"/>
    <c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>S1</c:v></c:tx><c:spPr><a:solidFill><a:srgbClr val="FF2442"/></a:solidFill></c:spPr>
      <c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>X</c:v></c:pt><c:pt idx="1"><c:v>Y</c:v></c:pt></c:strCache></c:strRef></c:cat>
      <c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>60</c:v></c:pt><c:pt idx="1"><c:v>80</c:v></c:pt></c:numCache></c:numRef></c:val>
    </c:ser>
    <c:ser><c:idx val="1"/><c:order val="1"/><c:tx><c:v>S2</c:v></c:tx><c:spPr><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></c:spPr>
      <c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>40</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numCache></c:numRef></c:val>
    </c:ser>
  </c:barChart></c:plotArea><c:legend><c:legendPos val="t"/></c:legend></c:chart>
</c:chartSpace>`;

      const chartPieXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart><c:plotArea><c:doughnutChart>
    <c:ser><c:idx val="0"/><c:order val="0"/>
      <c:dPt><c:idx val="0"/><c:spPr><a:solidFill><a:srgbClr val="FF2442"/></a:solidFill></c:spPr></c:dPt>
      <c:dLbls><c:showPercent val="1"/></c:dLbls>
      <c:cat><c:strRef><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>Core</c:v></c:pt><c:pt idx="1"><c:v>Rest</c:v></c:pt></c:strCache></c:strRef></c:cat>
      <c:val><c:numRef><c:numCache><c:ptCount val="2"/><c:pt idx="0"><c:v>70</c:v></c:pt><c:pt idx="1"><c:v>30</c:v></c:pt></c:numCache></c:numRef></c:val>
    </c:ser>
  </c:doughnutChart></c:plotArea><c:legend><c:legendPos val="r"/></c:legend></c:chart>
</c:chartSpace>`;

      const masterXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="MasterNavyBar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${1280 * EMU}" cy="${56 * EMU}"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></p:spPr>
      </p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="3" name="MasterGhostPh"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="${40 * EMU}" y="${620 * EMU}"/><a:ext cx="${300 * EMU}" cy="${60 * EMU}"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="EF4444"/></a:solidFill></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>GHOST</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sldMaster>`;

      const layoutXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>`;

      const slide1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
       xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"
       xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
  <p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
    <!-- M2 EMF hollow red square at (40, 80, 120, 120) -->
    <p:pic><p:nvPicPr><p:cNvPr id="10" name="EmfLogo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
      <p:spPr><a:xfrm><a:off x="${40 * EMU}" y="${80 * EMU}"/><a:ext cx="${120 * EMU}" cy="${120 * EMU}"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr>
    </p:pic>
    <!-- M2 <mc:AlternateContent><p:oleObj><p:pic> green snapshot at (200, 80, 120, 80) -->
    <mc:AlternateContent><mc:Choice Requires="v">
      <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="11" name="OleObj"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="${200 * EMU}" y="${80 * EMU}"/><a:ext cx="${120 * EMU}" cy="${80 * EMU}"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><p:oleObj><p:pic>
          <p:nvPicPr><p:cNvPr id="12" name="OleSnap"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
          <p:blipFill><a:blip r:embed="rId3"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
          <p:spPr><a:xfrm><a:off x="${200 * EMU}" y="${80 * EMU}"/><a:ext cx="${120 * EMU}" cy="${80 * EMU}"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr>
        </p:pic></p:oleObj></a:graphicData></a:graphic>
      </p:graphicFrame>
    </mc:Choice><mc:Fallback/></mc:AlternateContent>
    <!-- M5 Framed + Shadowed + Translucent <p:pic> at (360, 80, 160, 100) -->
    <p:pic><p:nvPicPr><p:cNvPr id="13" name="FramedPic"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rId4"><a:alphaModFix amt="60000"/></a:blip><a:stretch><a:fillRect/></a:stretch></p:blipFill>
      <p:spPr><a:xfrm><a:off x="${360 * EMU}" y="${80 * EMU}"/><a:ext cx="${160 * EMU}" cy="${100 * EMU}"/></a:xfrm><a:prstGeom prst="rect"/>
        <a:ln w="50800"><a:solidFill><a:srgbClr val="FF2442"/></a:solidFill></a:ln>
        <a:effectLst><a:outerShdw blurRad="127000" dist="95250" dir="5400000"><a:srgbClr val="0F172A"><a:alpha val="60000"/></a:srgbClr></a:outerShdw></a:effectLst>
      </p:spPr>
    </p:pic>
    <!-- M5 Charts: Combo, Horizontal Stacked, Doughnut -->
    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="14" name="Combo"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="${40 * EMU}" y="${240 * EMU}"/><a:ext cx="${360 * EMU}" cy="${260 * EMU}"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId5"/></a:graphicData></a:graphic>
    </p:graphicFrame>
    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="15" name="HBar"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="${430 * EMU}" y="${240 * EMU}"/><a:ext cx="${360 * EMU}" cy="${260 * EMU}"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId6"/></a:graphicData></a:graphic>
    </p:graphicFrame>
    <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="16" name="Pie"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
      <p:xfrm><a:off x="${820 * EMU}" y="${240 * EMU}"/><a:ext cx="${360 * EMU}" cy="${260 * EMU}"/></p:xfrm>
      <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId7"/></a:graphicData></a:graphic>
    </p:graphicFrame>
    <!-- M4 normAutofit + vert="eaVert" + rotated 270deg text -->
    <p:sp><p:nvSpPr><p:cNvPr id="17" name="Autofit"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="${560 * EMU}" y="${80 * EMU}"/><a:ext cx="${260 * EMU}" cy="${100 * EMU}"/></a:xfrm><a:prstGeom prst="rect"/><a:noFill/></p:spPr>
      <p:txBody><a:bodyPr><a:normAutofit fontScale="65000"/></a:bodyPr><a:lstStyle/><a:p><a:r><a:rPr sz="2000" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:rPr><a:t>AutoFit Test 缩放测试</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="18" name="VertText"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm><a:off x="${860 * EMU}" y="${80 * EMU}"/><a:ext cx="${60 * EMU}" cy="${140 * EMU}"/></a:xfrm><a:prstGeom prst="rect"/><a:noFill/></p:spPr>
      <p:txBody><a:bodyPr vert="eaVert"/><a:lstStyle/><a:p><a:r><a:rPr sz="1400" b="1"><a:solidFill><a:srgbClr val="FF2442"/></a:solidFill></a:rPr><a:t>竖排测试</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp><p:nvSpPr><p:cNvPr id="19" name="RotText"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm rot="16200000"><a:off x="${960 * EMU}" y="${110 * EMU}"/><a:ext cx="${160 * EMU}" cy="${36 * EMU}"/></a:xfrm><a:prstGeom prst="rect"/><a:noFill/></p:spPr>
      <p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr sz="1400" b="1"><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill></a:rPr><a:t>ROTATED</a:t></a:r></a:p></p:txBody>
    </p:sp>
  </p:spTree></p:cSld>
</p:sld>`;

      const slide2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld showMasterSp="0" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sld>`;

      const pptxBuf = buildZipBuffer([
        {
          name: "ppt/presentation.xml",
          data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst>
  <p:sldSz cx="${1280 * EMU}" cy="${720 * EMU}"/>
</p:presentation>`),
        },
        {
          name: "ppt/_rels/presentation.xml.rels",
          data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>`),
        },
        { name: "ppt/slideMasters/slideMaster1.xml", data: Buffer.from(masterXml) },
        { name: "ppt/slideLayouts/slideLayout1.xml", data: Buffer.from(layoutXml) },
        {
          name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
          data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`),
        },
        { name: "ppt/slides/slide1.xml", data: Buffer.from(slide1Xml) },
        {
          name: "ppt/slides/_rels/slide1.xml.rels",
          data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/logo.emf"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/ole.png"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/pic.png"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
  <Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart2.xml"/>
  <Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart3.xml"/>
</Relationships>`),
        },
        { name: "ppt/slides/slide2.xml", data: Buffer.from(slide2Xml) },
        {
          name: "ppt/slides/_rels/slide2.xml.rels",
          data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`),
        },
        { name: "ppt/media/logo.emf", data: emfBuf },
        { name: "ppt/media/ole.png", data: olePng },
        { name: "ppt/media/pic.png", data: picPng },
        { name: "ppt/charts/chart1.xml", data: Buffer.from(chartComboXml) },
        { name: "ppt/charts/chart2.xml", data: Buffer.from(chartHBarXml) },
        { name: "ppt/charts/chart3.xml", data: Buffer.from(chartPieXml) },
      ]);
      const testPptx = path.join(tmpDir, "v090_all_features.pptx");
      await fs.writeFile(testPptx, pptxBuf);

      const renderOut = path.join(tmpDir, "rendered");
      const rRes = spawnSync(process.execPath, [deckCliPath, "render", "--pptx", testPptx, "--out", renderOut], {
        env: cleanEnv,
        encoding: "utf8",
      });
      assert.equal(rRes.status, 0, `default render failed:\n${rRes.stderr}\n${rRes.stdout}`);
      const rJson = JSON.parse(rRes.stdout);
      assert.equal(rJson.renderer, "ooxml-preview");
      assert.equal(rJson.pngFiles.length, 2);

      const s1Png = decodePngToRgba(await fs.readFile(rJson.pngFiles[0]));
      const s2Png = decodePngToRgba(await fs.readFile(rJson.pngFiles[1]));
      const pxAt = (img, x, y) => {
        const i = (y * img.width + x) * 4;
        return [img.rgba[i], img.rgba[i + 1], img.rgba[i + 2]];
      };

      // M3: Slide 1 renders master dark navy bar at (60, 20); Slide 2 (showMasterSp="0") hides it!
      const [m1r, m1g, m1b] = pxAt(s1Png, 60, 20);
      assert.ok(m1r < 40 && m1g < 45 && m1b < 65, `M3: Slide 1 must inherit slideMaster navy bar (got rgb=${m1r},${m1g},${m1b})`);
      const [m2r, m2g, m2b] = pxAt(s2Png, 60, 20);
      assert.ok(m2r > 235 && m2g > 235 && m2b > 235, `M3: Slide 2 showMasterSp="0" must suppress master bar (got rgb=${m2r},${m2g},${m2b})`);
      // M3: Master <p:ph> ghost prompt at (120, 650) must NOT render red!
      const [ghr, ghg, ghb] = pxAt(s1Png, 120, 650);
      assert.ok(ghr > 235 && ghg > 235 && ghb > 235, `M3: Master <p:ph> prompt must be skipped (got rgb=${ghr},${ghg},${ghb})`);

      // M2: EMF hollow red square at (40..160, 80..200) -> outer rim (52, 92) is red, inner center (100, 140) is cut out white!
      const [er, eg, eb] = pxAt(s1Png, 52, 92);
      assert.ok(er > 210 && eg < 70 && eb < 90, `M2: EMF outer square must render #FF2442 red (got rgb=${er},${eg},${eb})`);
      const [hr, hg, hb] = pxAt(s1Png, 100, 140);
      assert.ok(hr > 235 && hg > 235 && hb > 235, `M2: EMF opposite-winding hole must be transparent/white (got rgb=${hr},${hg},${hb})`);

      // M2: <mc:AlternateContent><p:oleObj><p:pic> green snapshot at (260, 120)
      const [or, og, ob] = pxAt(s1Png, 260, 120);
      assert.ok(og > 135 && or < 70 && ob < 110, `M2: OLE snapshot must render green (got rgb=${or},${og},${ob})`);

      // M5: Framed + translucent <p:pic> at (360..520, 80..180): red border on edge (362, 130) & blended translucent blue interior (440, 130)
      const [brR, brG] = pxAt(s1Png, 362, 130);
      assert.ok(brR > 200 && brG < 90, `M5: Framed <p:pic> border must render red (got r=${brR},g=${brG})`);
      const [inR, , inB] = pxAt(s1Png, 440, 130);
      assert.ok(inB > 180 && inR >= 75 && inR < 180, `M5: Translucent alphaModFix=60% blue <p:pic> must blend (got r=${inR},b=${inB})`);
      const [shR, shG, shB] = pxAt(s1Png, 440, 188);
      assert.ok(shR < 245 && shG < 245 && shB < 248, `M5: <p:pic> outerShdw must cast visible shadow beneath bottom edge (got rgb=${shR},${shG},${shB})`);

      // M5: Combo chart red bar pixels exist inside (40..400, 240..500)
      let redChartPx = 0;
      for (let y = 260; y < 480; y += 4) {
        for (let x = 60; x < 380; x += 4) {
          const [cr, cg, cb] = pxAt(s1Png, x, y);
          if (cr > 210 && cg < 80 && cb < 100) redChartPx++;
        }
      }
      assert.ok(redChartPx > 30, `M5: Combo chart must paint red bars (got ${redChartPx} sampled red px)`);

      // Option A strict opt-in: when LibreOffice is absent, `--engine libreoffice` must block loudly
      if (!envJson.libreofficeAvailable) {
        const loFail = spawnSync(process.execPath, [deckCliPath, "render", "--pptx", testPptx, "--engine", "libreoffice", "--out", path.join(tmpDir, "lo_out")], {
          env: cleanEnv,
          encoding: "utf8",
        });
        assert.notEqual(loFail.status, 0, "--engine libreoffice must block when LibreOffice is not installed");
        assert.match(`${loFail.stderr}\n${loFail.stdout}`, /ENV GATE BLOCKED/);
      }

      // Red-Team Fix #1: inspect-ref --crops local-background detection for white->pastel gradient shapes nested on colored panels
      {
        const cw = 1280, ch = 720;
        const cRgba = new Uint8Array(cw * ch * 4);
        cRgba.fill(255); // white slide bg
        for (let y = 180; y < 460; y++) {
          for (let x = 380; x < 820; x++) {
            const off = (y * cw + x) * 4;
            cRgba[off] = 250; cRgba[off + 1] = 217; cRgba[off + 2] = 223; cRgba[off + 3] = 255; // #FAD9DF pink panel
          }
        }
        // Nested white->blush horizontal gradient arrow inside pink panel: x=500..640, y=290..330
        for (let y = 290; y < 330; y++) {
          for (let x = 500; x < 640; x++) {
            const t = (x - 500) / 139.0;
            const off = (y * cw + x) * 4;
            cRgba[off] = Math.round(240 + (255 - 240) * t);
            cRgba[off + 1] = Math.round(188 + (255 - 188) * t);
            cRgba[off + 2] = Math.round(196 + (255 - 196) * t);
            cRgba[off + 3] = 255;
          }
        }
        const nestedRef = path.join(tmpDir, "nested_grad_ref.png");
        await fs.writeFile(nestedRef, encodeRgbaPng(cw, ch, cRgba));
        const nestedOut = path.join(tmpDir, "nested_inspect");
        const irRes = spawnSync(
          process.execPath,
          [deckCliPath, "inspect-ref", "--ref", nestedRef, "--out", nestedOut, "--crops", "nestedArrow:470,265,200,90"],
          { env: cleanEnv, encoding: "utf8" }
        );
        assert.equal(irRes.status, 0, `inspect-ref nested gradient failed: ${irRes.stderr}`);
        const irJson = JSON.parse(irRes.stdout);
        const crop = irJson.crops[0];
        assert.equal(crop.localBackgroundHex, "#FAD9DF", "must detect nested pink panel as localBackgroundHex");
        assert.ok(crop.contentBbox && crop.contentBbox[2] <= 155 && crop.contentBbox[3] <= 55, `contentBbox must tightly wrap nested bar (got ${JSON.stringify(crop.contentBbox)})`);
        assert.ok(crop.gradientHint, "must detect white->pastel gradient on colored panel (not drop low-sat whites!)");
        assert.equal(crop.gradientHint.axis, "left-to-right");
      }

      // Red-Team Fix #2: multi-compare 3x3 body-grid localHotspots catches local middle-center drift even when whole-slide edge > 65%
      {
        const hw = 640, hh = 360;
        const mkGridSlide = (shiftCenter) => {
          const buf = new Uint8Array(hw * hh * 4);
          buf.fill(255);
          const drawBox = (x0, y0, w0, h0, r, g, b) => {
            for (let y = y0; y < y0 + h0; y++) {
              for (let x = x0; x < x0 + w0; x++) {
                if (x >= 0 && x < hw && y >= 0 && y < hh) {
                  const o = (y * hw + x) * 4;
                  buf[o] = r; buf[o + 1] = g; buf[o + 2] = b; buf[o + 3] = 255;
                }
              }
            }
          };
          // 8 identical perimeter boxes across top/bottom/left/right
          for (const [bx, by] of [[30, 65], [250, 65], [470, 65], [30, 155], [470, 155], [30, 245], [250, 245], [470, 245]]) {
            drawBox(bx, by, 130, 56, 30, 41, 59);
          }
          // Center tile: intact in ref, erased/shifted out in gen
          if (!shiftCenter) {
            drawBox(250, 155, 130, 56, 220, 38, 38);
          }
          return encodeRgbaPng(hw, hh, buf);
        };
        const hRef = path.join(tmpDir, "hs_ref.png");
        const hGen = path.join(tmpDir, "hs_gen.png");
        await fs.writeFile(hRef, mkGridSlide(false));
        await fs.writeFile(hGen, mkGridSlide(true));
        const mcRes = spawnSync(
          envJson.toolchain.python3,
          [visionKernelPath, "multi-compare", JSON.stringify({ refs: [hRef], gens: [hGen], outDir: path.join(tmpDir, "hs_out"), batchSize: 4 })],
          { encoding: "utf8" }
        );
        assert.equal(mcRes.status, 0, `multi-compare hotspot test failed: ${mcRes.stderr}`);
        const mcJson = JSON.parse(mcRes.stdout);
        assert.ok(mcJson.pairs[0].edgeSimilarityPct > 65, `whole-slide edge should stay high (${mcJson.pairs[0].edgeSimilarityPct}%)`);
        assert.ok(mcJson.localHotspots.length === 1, `localHotspots must flag center mismatch (got ${JSON.stringify(mcJson.localHotspots)})`);
        assert.equal(mcJson.localHotspots[0].region, "middle-center");
        assert.equal(mcJson.localHotspots[0].isHotspot, true);
      }

      // v0.9.1 Hardening: S16-style 12% title-on-title collision + S20 compact filled pill spill + audit-receipt anti-forgery + styleRichness
      {
        const badDeck = Presentation.create({ title: "v0.9.1 Gate Audit" });
        for (let k = 0; k < 4; k++) {
          const sl = badDeck.slides.add({ background: "#FFFFFF" });
          if (k === 0) {
            // S16-style 11.5% title-on-title crash (ix=92, iy=18 on 300x48 & 760x44 textboxes)
            sl.shapes.add({ name: "slot:t1", left: 52, top: 42, width: 300, height: 48, text: "双轨决策与反漏斗", textStyle: { fontSize: 26, bold: true, color: "#111827" } });
            sl.shapes.add({ name: "slot:t2", left: 260, top: 72, width: 760, height: 44, text: "两类人群决策路径与反漏斗破圈", textStyle: { fontSize: 22, bold: true, color: "#27272A" } });
            // S20-style compact filled red pill vertical overflow
            sl.shapes.add({ name: "slot:pill_spill", geometry: "roundRect", left: 396, top: 616, width: 264, height: 58, fill: "#FF3A5E", text: "止损红线：72h低CTR/零激活果断关停\n锁定Top30%赢家笔记与高流转词根", textStyle: { fontSize: 12, bold: true, color: "#FFFFFF" } });
          } else {
            sl.shapes.add({ name: `slot:ok_${k}`, left: 60, top: 60, width: 600, height: 48, text: `正常内容页标题第${k + 1}页`, textStyle: { fontSize: 22, bold: true, color: "#0F172A" } });
          }
        }
        const badPath = path.join(tmpDir, "v091_bad.pptx");
        await badDeck.save(badPath);
        const badBuf = await fs.readFile(badPath);
        const badVal = await validateDeckBuffer(badBuf);
        assert.equal(badVal.passed, false);
        assert.equal(badVal.styleRichness.visualFlatteningSuspected, true, "4 slides with 0 gradients & 0 shadows must set visualFlatteningSuspected");
        assert.ok(badVal.issues.some((i) => i.code === "text_box_collision" && i.slide === 1), "must catch S16-style 12% title line crash");
        assert.ok(badVal.issues.some((i) => i.code === "vertical_text_overflow" && i.element === "slot:pill_spill"), "must catch S20-style compact filled pill overflow");

        // Plant a forged 0-fail receipt and verify `deck_cli.mjs audit-receipt` catches tampering!
        const forgeDir = path.join(tmpDir, ".yuanmou-finalizer");
        await fs.mkdir(forgeDir, { recursive: true });
        await fs.writeFile(
          path.join(forgeDir, `v091_bad.${badVal.sha256.slice(0, 8)}.validation.json`),
          JSON.stringify({ schema: "yuanmou.deck.validation/v1", passed: true, sha256: badVal.sha256, bytes: badBuf.length, failCount: 0, warnCount: 0, issues: [] })
        );
        const ar = spawnSync(process.execPath, [deckCliPath, "audit-receipt", "--pptx", badPath], { env: cleanEnv, encoding: "utf8" });
        assert.notEqual(ar.status, 0, "audit-receipt must reject forged receipt");
        const arJson = JSON.parse(ar.stdout);
        assert.equal(arJson.authentic, false);
        assert.equal(arJson.receiptTampered, true);
      }
    }

    console.log("  [PASS] v0.9.1 Default Zero-LibreOffice Renderer, Anti-Smear/vert270, Tighter Gates & Anti-Forgery Audit verified!");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testV092FourLayerArchitecture() {
  console.log("[18/18] Testing v0.9.2 4-Layer Closed-Loop Architecture (L1 Primitives/Assets, L2 Pure-Node Physics, L3 Real-Pixel Audit, L4 critic-pack)...");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ym_v092_"));
  const deckCliPath = path.join(REPO_ROOT, "skills/yuanmou-ppt/scripts/deck_cli.mjs");
  const cleanEnv = { ...process.env };
  delete cleanEnv.YUANMOU_FORCE_PREVIEW_ENGINE;

  try {
    // Prepare test PNGs: (a) clean 320x100 wide logo PNG, (b) noisy high-frequency black/white text-like stripe photo
    const mkSolidPng = (w, h, r, g, b) => {
      const px = new Uint8Array(w * h * 4);
      for (let i = 0; i < px.length; i += 4) {
        px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
      }
      return encodeRgbaPng(w, h, px);
    };
    const mkNoisyClutterPng = (w, h) => {
      const px = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const isInk = ((x >> 2) ^ (y >> 2)) % 2 === 0;
          const v = isInk ? 18 : 245;
          const o = (y * w + x) * 4;
          px[o] = v; px[o + 1] = v; px[o + 2] = v; px[o + 3] = 255;
        }
      }
      return encodeRgbaPng(w, h, px);
    };
    const logoPng = path.join(tmpDir, "brand_logo.png");
    const noisyPng = path.join(tmpDir, "handwritten_note.png");
    await fs.writeFile(logoPng, mkSolidPng(320, 48, 220, 38, 38));
    await fs.writeFile(noisyPng, mkNoisyClutterPng(320, 180));

    // --- L1: Engine Primitives (media.mjs stretch guard + charts.mjs pie default labels + extractTemplateAssets) ---
    {
      const badFitDeck = Presentation.create({ title: "Invalid Fit" });
      const s = badFitDeck.slides.add({ background: "#FFFFFF" });
      s.images.add({ name: "img_bad_fit", path: logoPng, left: 60, top: 60, width: 320, height: 48, fit: "fill" });
      assert.throws(() => badFitDeck.toPptxBuffer(), /Invalid image fit "fill"/, "Unknown fit value must throw immediately");

      const silentStretchDeck = Presentation.create({ title: "Silent Stretch" });
      const s2 = silentStretchDeck.slides.add({ background: "#FFFFFF" });
      // 320x48 (ratio 6.67) stretched into 320x160 (ratio 2.0 => 3.33x distortion) without allowDistort
      s2.images.add({ name: "img_stretch", path: logoPng, left: 60, top: 60, width: 320, height: 160, fit: "stretch" });
      assert.throws(() => silentStretchDeck.toPptxBuffer(), /aspect distortion/, "Silent >1.25x stretch must throw without allowDistort: true");

      // Pie chart default must emit showCatName="1" (no blind pies by default!)
      const pieDeck = Presentation.create({ title: "Smart Pie" });
      const sp = pieDeck.slides.add({ background: "#FFFFFF" });
      sp.charts.add("pie", {
        left: 100, top: 120, width: 420, height: 320, title: "份额分布",
        categories: ["A类", "B类", "C类"],
        series: [{ name: "占比", values: [45, 35, 20] }],
      });
      const pieZip = readZipBuffer(pieDeck.toPptxBuffer());
      const pieChartXml = pieZip.get("ppt/charts/chart1.xml")?.toString("utf8") || "";
      assert.ok(pieChartXml.includes('<c:showCatName val="1"/>'), "Pie chart must default showCatName=1 so slices are never anonymous");
      const pieVal = await validateDeckBuffer(pieDeck.toPptxBuffer());
      assert.equal(pieVal.issues.some((i) => i.code === "blind_pie_chart"), false, "Default pie chart must pass blind_pie_chart");

      // extractTemplateAssets + CLI `extract-assets`
      const tplDeck = Presentation.create({ title: "Template Assets" });
      for (let i = 0; i < 2; i++) {
        const ts = tplDeck.slides.add({ background: "#FFFFFF" });
        ts.images.add({ name: `decor:logo_${i + 1}`, path: logoPng, left: 1020, top: 24, width: 200, height: 30, fit: "contain" });
        ts.shapes.add({ name: `slot:h_${i + 1}`, left: 60, top: 30, width: 400, height: 40, text: `页面标题 ${i + 1}`, textStyle: { fontSize: 20, bold: true, color: "#111827" } });
      }
      const tplPath = path.join(tmpDir, "tpl_source.pptx");
      await tplDeck.save(tplPath);
      const assetsDir = path.join(tmpDir, "extracted_assets");
      const eaCli = spawnSync(process.execPath, [deckCliPath, "extract-assets", "--source", tplPath, "--out", assetsDir], { env: cleanEnv, encoding: "utf8" });
      assert.equal(eaCli.status, 0, `extract-assets failed: ${eaCli.stderr}`);
      const eaJson = JSON.parse(eaCli.stdout);
      assert.equal(eaJson.schema, "yuanmou.template.assets/v1");
      assert.equal(eaJson.assetCount, 1, "Identical logos across 2 slides must deduplicate to 1 canonical asset");
      assert.equal(eaJson.recommendedLogos.length, 1, "Top-right recurring logo must be classified in recommendedLogos");
      assert.ok((await fs.stat(eaJson.recommendedLogos[0].extractedPath)).size > 50);
    }

    // --- L2: Pure-Node Unified Physics Kernel (negative sabotage + positive control) ---
    {
      const l2Bad = Presentation.create({ title: "L2 Sabotage" });
      const s1 = l2Bad.slides.add({ background: "#FFFFFF" });
      // (1) 2.2x stretched screenshot (using allowDistort: true to simulate external/manual distortion)
      s1.images.add({ name: "slot:squashed_chart", path: logoPng, left: 60, top: 440, width: 240, height: 96, fit: "stretch", allowDistort: true });
      // (2) Wide title ink crashing into top-right corner logo
      s1.images.add({ name: "decor:top_logo", path: logoPng, left: 1000, top: 28, width: 220, height: 33, fit: "contain" });
      s1.shapes.add({
        name: "slot:wide_title",
        left: 60, top: 24, width: 1120, height: 42,
        text: "【② 人群破圈】6,968 万「社交人群」核心画像 × 独居校园职场交叉渗透与投放增长矩阵全解析",
        textStyle: { fontSize: 22, bold: true, color: "#111827" },
      });
      // (3) Rotated 42deg text occluded by opaque red circle WITH text drawn after it
      s1.shapes.add({
        name: "slot:spoke_1",
        left: 454, top: 280, width: 164, height: 50, rotation: -42,
        text: "单篇1252评沉淀口碑\n游戏博主共鸣7.14%",
        textStyle: { fontSize: 12, color: "#111827" },
      });
      s1.shapes.add({
        name: "slot:node_1", geometry: "ellipse",
        left: 416, top: 188, width: 132, height: 132, fill: "#FF2442",
        text: "01 种草千评帖", textStyle: { fontSize: 14, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      // (4) Table row vertical overflow (2 wrapped lines crammed into 32px row)
      s1.tables.add({
        left: 660, top: 180, width: 540, height: 100,
        rowHeights: [32, 32, 32],
        columnTracks: [fixed(120), fr(1), fr(1)],
        values: [
          ["赛道", "AIPS渗透(前→后)与多行撑破", "增量明细"],
          ["泛社交", "6.1%→20.6% (+239%)\n第二行继续撑破行高溢出", "增1,547万"],
          ["垂类", "7.3%→24.9% (+243%)", "增2,685万"],
        ],
      });
      // (5) Explicit blind pie chart (both showCategory=false AND hasLegend=false)
      const s2 = l2Bad.slides.add({ background: "#FFFFFF" });
      s2.charts.add("pie", {
        left: 100, top: 120, width: 380, height: 300, title: "盲饼图测试",
        hasLegend: false,
        dataLabels: { showValue: true, showCategory: false },
        categories: ["A", "B", "C"],
        series: [{ name: "S", values: [50, 30, 20] }],
      });

      const badVal = await validateDeckBuffer(l2Bad.toPptxBuffer());
      const failCodes = new Set(badVal.issues.filter((i) => i.severity === "fail").map((i) => i.code));
      assert.ok(failCodes.has("image_aspect_distortion"), `Expected image_aspect_distortion, got ${[...failCodes]}`);
      assert.ok(failCodes.has("text_pic_collision"), `Expected text_pic_collision (title->logo), got ${[...failCodes]}`);
      assert.ok(failCodes.has("z_order_text_occluded"), `Expected z_order_text_occluded (rotated spoke->red circle), got ${[...failCodes]}`);
      assert.ok(failCodes.has("table_row_vertical_overflow"), `Expected table_row_vertical_overflow, got ${[...failCodes]}`);
      assert.ok(failCodes.has("blind_pie_chart"), `Expected blind_pie_chart, got ${[...failCodes]}`);

      // Positive control: short title inside wide textbox whose EMPTY right space overlaps corner logo must NOT false-fail!
      const posDeck = Presentation.create({ title: "L2 Positive Control" });
      const ps = posDeck.slides.add({ background: "#FFFFFF" });
      ps.images.add({ name: "decor:top_logo", path: logoPng, left: 1000, top: 28, width: 220, height: 33, fit: "contain" });
      ps.shapes.add({ name: "slot:short_title", left: 60, top: 24, width: 1120, height: 42, text: "核心策略洞察", textStyle: { fontSize: 22, bold: true, color: "#111827" } });
      ps.shapes.add({
        name: "slot:grad_card", geometry: "roundRect", borderRadius: 12,
        left: 60, top: 120, width: 360, height: 64,
        fill: "linear(135deg, #FF2442, #FF6B81)", shadow: "card",
        text: "平滑红粉渐变标题卡（零误报对照）",
        textStyle: { fontSize: 16, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      const posVal = await validateDeckBuffer(posDeck.toPptxBuffer());
      assert.equal(posVal.failCount, 0, `Positive control must have 0 L2 fails, got: ${JSON.stringify(posVal.issues.filter((i) => i.severity === "fail"))}`);
    }

    // --- L3 (Pre-Text Real-Pixel Audit) & L4 (`critic-pack`) when Python+Pillow is present ---
    const envCheck = spawnSync(process.execPath, [deckCliPath, "check-env", "--no-update-check"], { env: cleanEnv, encoding: "utf8" });
    const envJson = JSON.parse(envCheck.stdout);
    if (envJson.toolchain?.python3 && envJson.toolchain?.hasPillow) {
      const l3Deck = Presentation.create({ title: "L3 Pixel Audit & L4 Critic Pack" });
      // Slide 1: cluttered photo under translucent red card + pale pink low-contrast banner + clean smooth gradient control
      const ls1 = l3Deck.slides.add({ background: "#FFFFFF" });
      ls1.images.add({ name: "slot:clutter_bg", path: noisyPng, left: 80, top: 120, width: 320, height: 180, fit: "cover" });
      ls1.shapes.add({
        name: "slot:clutter_card", geometry: "roundRect", borderRadius: 10,
        left: 80, top: 120, width: 320, height: 180,
        fill: { color: "#B91C1C", opacity: 0.52 },
        text: "守品牌 SOV > 80%\n品牌+靠谱吗/虚拟伴侣词",
        textStyle: { fontSize: 15, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      ls1.shapes.add({
        name: "slot:pale_banner", geometry: "roundRect", borderRadius: 14,
        left: 460, top: 120, width: 480, height: 42,
        fill: "#F9D8E2",
        text: "智能出价提纯：保浅优深 × 无 API 新客兜底",
        textStyle: { fontSize: 14, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      ls1.shapes.add({
        name: "slot:clean_grad_ctrl", geometry: "roundRect", borderRadius: 12,
        left: 460, top: 200, width: 480, height: 56,
        fill: "linear(90deg, #D91B3A, #FF4D6D)", shadow: "card",
        text: "平滑渐变高对比正对照卡片（必须零误报）",
        textStyle: { fontSize: 15, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
      });
      // Add 5 more clean slides so totalSlides === 6 (>=6 triggers recommendedSubagentCritic: true)
      for (let k = 2; k <= 6; k++) {
        const sk = l3Deck.slides.add({ background: "#FFFFFF" });
        sk.shapes.add({ name: `slot:title_${k}`, left: 64, top: 48, width: 640, height: 48, text: `第 ${k} 页：干净达标内容页`, textStyle: { fontSize: 22, bold: true, color: "#0F172A" } });
        sk.shapes.add({
          name: `slot:card_${k}`, geometry: "roundRect", borderRadius: 12,
          left: 64, top: 140, width: 520, height: 160,
          fill: "linear(135deg, #1E3A8A, #2563EB)", shadow: "sm",
          text: `第 ${k} 页核心结论与高对比度正文验证`,
          textStyle: { fontSize: 15, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
        });
      }
      const l3Path = path.join(tmpDir, "l3_l4_deck.pptx");
      await l3Deck.save(l3Path);

      const cpOut = path.join(tmpDir, "critic_pack_out");
      const cpRes = spawnSync(process.execPath, [deckCliPath, "critic-pack", "--pptx", l3Path, "--out", cpOut, "--batch-size", "5"], { env: cleanEnv, encoding: "utf8" });
      assert.equal(cpRes.status, 0, `critic-pack failed: ${cpRes.stderr}`);
      const cpJson = JSON.parse(cpRes.stdout);
      assert.equal(cpJson.schema, "yuanmou.critic.pack/v1");
      assert.equal(cpJson.totalSlides, 6);
      assert.equal(cpJson.recommendedSubagentCritic, true, ">=6 slides must set recommendedSubagentCritic: true");
      assert.equal(cpJson.maxCriticRounds, 2);
      assert.equal(cpJson.batches.length, 2, "6 slides with batchSize=5 must split into 2 batches (5 + 1)");
      const b1Issues = cpJson.batches[0].issues;
      assert.ok(b1Issues.some((i) => i.code === "pixel_busy_background" && i.element === "slot:clutter_card"), `Expected pixel_busy_background on clutter_card, got ${JSON.stringify(b1Issues)}`);
      assert.ok(b1Issues.some((i) => i.code === "pixel_low_contrast" && i.element === "slot:pale_banner"), `Expected pixel_low_contrast on pale_banner, got ${JSON.stringify(b1Issues)}`);
      assert.equal(b1Issues.some((i) => i.element === "slot:clean_grad_ctrl"), false, "Smooth red-pink gradient card must have ZERO false positives");
      assert.equal(cpJson.batches[1].failCount, 0, "Clean slide 6 gradient card must have ZERO pixel/L2 false positives");
      const promptTxt = await fs.readFile(cpJson.promptPath, "utf8");
      assert.ok(promptTxt.includes("Cold-Start Red-Team Visual Critic") && promptTxt.includes("max **2**"), "CRITIC_PROMPT.md must include cold-start critic protocol and 2-round circuit breaker");
    }

    console.log("  [PASS] v0.9.2 4-Layer Architecture verified! (L1 stretch/pie/extract-assets, L2 unified physics kernel, L3 pre-text pixel clutter/contrast audit with 0% gradient false positives, L4 critic-pack)");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testV093HardeningAndWorkflowUpgrades() {
  console.log("[19/19] Testing v0.9.3 Gate Precision, Fingerprint Exemptions, Dual-Metric Edge Audit, Shard Receipts, PDF Assets & local-board...");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "yuanmou-v093-"));
  const deckCliPath = path.join(REPO_ROOT, "skills/yuanmou-ppt/scripts/deck_cli.mjs");
  const visionKernelPath = path.join(REPO_ROOT, "skills/yuanmou-ppt/scripts/vision_kernel.py");
  const cleanEnv = { ...process.env, YUANMOU_SKIP_UPDATE_CHECK: "1" };

  try {
    // 1) Engine Static Gates Precision: slop_bullet_chain, rotated aabb, small circle badge, donut ring, compact label, headline_orphan_wrap & collision coords
    const gDeck = Presentation.create({ title: "v0.9.3 Gate Precision" });
    const gs1 = gDeck.slides.add({ background: "#FFFFFF" });
    // Multi-line vertical list with `•` must NOT trigger slop_bullet_chain
    gs1.shapes.add({
      name: "slot:multiline_bullets",
      left: 60, top: 80, width: 320, height: 140,
      text: "• 第一点：聚焦核心场景\n• 第二点：强化内容转化\n• 第三点：沉淀复购资产",
      textStyle: { fontSize: 14, color: "#0F172A" },
    });
    // Concise single-line Chinese title with `·` must NOT trigger slop_bullet_chain
    gs1.shapes.add({
      name: "slot:short_middot_title",
      left: 60, top: 24, width: 420, height: 36,
      text: "趋势 · 人群 · 精细化打法",
      textStyle: { fontSize: 16, bold: true, color: "#0F172A" },
    });
    // Rotated 90° vertical label near right edge: unrotated left+width (1140+240=1380 > 1280), rotated AABB right = 1260+18 = 1278 <= 1280 -> MUST PASS!
    gs1.shapes.add({
      name: "slot:rotated_90_ok",
      left: 1120, top: 260, width: 240, height: 36,
      rotation: 90,
      text: "竖排侧边标识栏",
      textStyle: { fontSize: 12, color: "#334155", alignment: "center", verticalAlignment: "middle" },
    });
    // Small circle 1-2 char badges (`+`, `01`) -> MUST PASS without inscribed_width_overflow
    gs1.shapes.add({
      name: "slot:badge_plus",
      geometry: "ellipse",
      left: 440, top: 100, width: 34, height: 34,
      fill: "#FF2442",
      text: "+",
      textStyle: { fontSize: 16, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
    });
    gs1.shapes.add({
      name: "slot:badge_01",
      geometry: "ellipse",
      left: 490, top: 100, width: 36, height: 36,
      fill: "#0F3A7D",
      text: "01",
      textStyle: { fontSize: 14, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" },
    });
    // Hollow `donut` ring with centered transparent textbox -> MUST PASS (exempt from nested_textbox_in_shape)
    gs1.shapes.add({
      name: "decor:ring_donut",
      geometry: "donut",
      left: 580, top: 100, width: 160, height: 160,
      fill: "#FF2442",
    });
    gs1.shapes.add({
      name: "slot:ring_label",
      geometry: "textbox",
      left: 610, top: 150, width: 100, height: 60,
      text: "82%\n渗透率",
      textStyle: { fontSize: 14, bold: true, color: "#0F172A", alignment: "center", verticalAlignment: "middle" },
    });
    // Compact 10.5pt short label (<=14 chars) -> MUST NOT trigger tiny_body_font_size warning
    gs1.shapes.add({
      name: "slot:compact_10pt",
      left: 60, top: 260, width: 180, height: 28,
      text: "同比增速 +34%",
      textStyle: { fontSize: 10.5, color: "#475569" },
    });
    // Long 10.5pt body (>14 chars) -> MUST STILL warn tiny_body_font_size
    gs1.shapes.add({
      name: "slot:long_10pt_body",
      left: 60, top: 310, width: 420, height: 48,
      text: "这是一段超过十四个字符的小字号正文说明用于验证依然保留警告提示",
      textStyle: { fontSize: 10.5, color: "#475569" },
    });

    const gVal = await validateDeckBuffer(gDeck.toPptxBuffer(), { antiSlop: "fail", fontPolicy: "off" });
    assert.equal(gVal.passed, true, `Clean v0.9.3 positive controls must pass, got: ${JSON.stringify(gVal.issues.filter((i) => i.severity === "fail"))}`);
    assert.equal(gVal.issues.some((i) => i.code === "slop_bullet_chain"), false, "Multiline list & short CJK · title must not trigger slop_bullet_chain");
    assert.equal(gVal.issues.some((i) => i.code === "element_out_of_bounds"), false, "90° rotated label inside canvas AABB must not trigger element_out_of_bounds");
    assert.equal(gVal.issues.some((i) => i.code === "inscribed_width_overflow"), false, "Small circle <=2 char badges must not trigger inscribed_width_overflow");
    assert.equal(gVal.issues.some((i) => i.code === "nested_textbox_in_shape"), false, "Hollow donut ring with centered textbox must not trigger nested_textbox_in_shape");
    assert.equal(gVal.issues.some((i) => i.element === "slot:compact_10pt" && i.code === "tiny_body_font_size"), false, "Compact 10.5pt <=14-char label must be exempt from tiny_body_font_size warn");
    assert.equal(gVal.issues.some((i) => i.element === "slot:long_10pt_body" && i.code === "tiny_body_font_size"), true, "Long 10.5pt body must still emit tiny_body_font_size warn");

    // Negative controls: real inline `•` chain, headline_orphan_wrap (>=20pt), collision coords, and rotated AABB overflow
    const negDeck = Presentation.create({ title: "v0.9.3 Negative Controls" });
    const ns1 = negDeck.slides.add({ background: "#FFFFFF" });
    ns1.shapes.add({
      name: "slot:bad_inline_slop",
      left: 60, top: 40, width: 460, height: 36,
      text: "核心洞察 • 策略打法 • 复购闭环",
      textStyle: { fontSize: 14, color: "#0F172A" },
    });
    // 24pt = 32px/char; 7 chars = 224px; box width 196px (wrapW ~207px) -> remainder ~17px (~0.53*fontPx), last char "法" orphans onto line 2 -> MUST FAIL headline_orphan_wrap!
    ns1.shapes.add({
      name: "slot:bad_headline_orphan",
      left: 60, top: 100, width: 196, height: 96,
      text: "增长策略核心法",
      textStyle: { fontSize: 24, bold: true, color: "#0F172A" },
    });
    // Colliding boxes -> verify error message carries `(x,y wxh)` coords
    ns1.shapes.add({ name: "slot:col_a", left: 60, top: 240, width: 220, height: 50, text: "左侧重叠文案块", textStyle: { fontSize: 14, color: "#0F172A" } });
    ns1.shapes.add({ name: "slot:col_b", left: 120, top: 245, width: 220, height: 50, text: "右侧重叠文案块", textStyle: { fontSize: 14, color: "#0F172A" } });
    // Rotated AABB genuinely sticking off top edge (top=10, height=30, width=220, rot=90 -> aabb.top = 25 - 110 = -85 < -12) -> MUST FAIL element_out_of_bounds
    ns1.shapes.add({ name: "slot:rot_oob", left: 600, top: 10, width: 220, height: 30, rotation: 90, text: "越界旋转文本", textStyle: { fontSize: 12, color: "#0F172A" } });

    const negVal = await validateDeckBuffer(negDeck.toPptxBuffer(), { antiSlop: "fail", fontPolicy: "off" });
    assert.equal(negVal.passed, false);
    assert.ok(negVal.issues.some((i) => i.code === "slop_bullet_chain" && i.element === "slot:bad_inline_slop"), "Real inline A • B • C must still fail slop_bullet_chain");
    assert.ok(negVal.issues.some((i) => i.code === "headline_orphan_wrap" && i.severity === "fail" && i.element === "slot:bad_headline_orphan"), `>=20pt 1-char orphan wrap must fail headline_orphan_wrap, got: ${JSON.stringify(negVal.issues)}`);
    const colIssue = negVal.issues.find((i) => i.code === "text_box_collision");
    assert.ok(colIssue && /\(60,240 220x50\)/.test(colIssue.message) && /\(120,245 220x50\)/.test(colIssue.message), `text_box_collision must include (x,y wxh) coords, got: ${colIssue?.message}`);
    assert.ok(negVal.issues.some((i) => i.code === "element_out_of_bounds" && i.element === "slot:rot_oob"), "Rotated AABB sticking outside canvas must fail element_out_of_bounds");

    // 2) Master/Layout Dark Background Inheritance + Cryptographic Template Fingerprint Exemption + Tamper Detection
    const fullPngPath = path.join(tmpDir, "full_cover.png");
    await makeNeutralPlaceholderPng(fullPngPath, 640, 360);
    const tplRawDeck = Presentation.create({ title: "Corporate Brand Template" });
    // Slide 1: dark master bg inheritance + nested textbox on painted circle (like corporate TOC)
    const ts1 = tplRawDeck.slides.add();
    ts1.shapes.add({ name: "TOC Circle", geometry: "ellipse", left: 80, top: 140, width: 80, height: 80, fill: "#FF2442" });
    ts1.shapes.add({ name: "TOC Num", geometry: "textbox", left: 90, top: 155, width: 60, height: 50, text: "01", textStyle: { fontSize: 22, bold: true, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" } });
    ts1.shapes.add({ name: "Dark Master Title", geometry: "textbox", left: 200, top: 150, width: 520, height: 60, text: "模板默认标题占位", textStyle: { fontSize: 26, bold: true, color: "#FFFFFF" } });
    // Slide 2: pure-graphic THANKS back cover (full-bleed pic, 0 editable text)
    const ts2 = tplRawDeck.slides.add();
    ts2.images.add({ name: "THANKS Graphic", path: fullPngPath, left: 0, top: 0, width: 1280, height: 720, fit: "cover" });

    // Strip `@yuanmou/pptx-kit` marker + inject dark `#0F172A` <p:bg> on slideMaster1.xml + strip slide1 <p:bg> so it acts as a genuine external PowerPoint corporate template
    const tplZip = readZipBuffer(tplRawDeck.toPptxBuffer());
    tplZip.set("docProps/app.xml", Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft PowerPoint</Application></Properties>', "utf8"));
    tplZip.set("docProps/core.xml", Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><dc:creator xmlns:dc="http://purl.org/dc/elements/1.1/">Brand Studio</dc:creator></cp:coreProperties>', "utf8"));
    tplZip.set("ppt/theme/theme1.xml", Buffer.from(tplZip.get("ppt/theme/theme1.xml").toString("utf8").replace("Yuanmou Clean Theme", "Corporate Brand Theme"), "utf8"));
    const mXml = tplZip.get("ppt/slideMasters/slideMaster1.xml").toString("utf8").replace(/<p:bg>[\s\S]*?<\/p:bg>/, '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>');
    tplZip.set("ppt/slideMasters/slideMaster1.xml", Buffer.from(mXml, "utf8"));
    const s1NoBg = tplZip.get("ppt/slides/slide1.xml").toString("utf8").replace(/<p:bg>[\s\S]*?<\/p:bg>/, "");
    tplZip.set("ppt/slides/slide1.xml", Buffer.from(s1NoBg, "utf8"));
    const extTplPath = path.join(tmpDir, "external_corporate_tpl.pptx");
    await fs.writeFile(extTplPath, buildZipBuffer([...tplZip.entries()].map(([name, data]) => ({ name, data }))));

    // String overload for inspectTemplateDeck("path.pptx")!
    const strInsp = await inspectTemplateDeck(extTplPath);
    assert.equal(strInsp.manifest.slideCount, 2, "inspectTemplateDeck(stringPath) must work cleanly");

    // Clone untouched slides from external template via assembleDeck & edit text in place
    const clonedDeck = await assembleDeck({
      base: "tpl",
      sources: { tpl: extTplPath },
      slides: [{ from: "tpl", slide: 1 }, { from: "tpl", slide: 2 }],
    });
    clonedDeck.slides.getItem(0).getSlot("Dark Master Title").text.set("真实业务目录标题");
    const clonedBuf = clonedDeck.toPptxBuffer();
    const clonedVal = await validateDeckBuffer(clonedBuf, { antiSlop: "fail", fontPolicy: "off" });
    assert.equal(clonedVal.passed, true, `Pure-text-edited external template clones must pass (dark master bg + nested TOC + graphic THANKS), got: ${JSON.stringify(clonedVal.issues.filter((i) => i.severity === "fail"))}`);
    assert.equal(clonedVal.issues.some((i) => i.code === "low_contrast_text"), false, "White text over dark slideMaster bg must NOT fail low_contrast_text");
    assert.equal(clonedVal.issues.some((i) => i.code === "nested_textbox_in_shape"), false, "Verified template clone must exempt original TOC nested textbox");
    assert.equal(clonedVal.issues.some((i) => i.code === "full_bleed_pic_imposter"), false, "Verified pure-graphic THANKS clone must exempt full_bleed_pic_imposter");

    // Tamper test: mutate Slide 1 geometry (add a new shape) -> fingerprint breaks -> nested_textbox_in_shape MUST re-trigger!
    const tamperedZip = readZipBuffer(clonedBuf);
    const tamperedS1 = tamperedZip.get("ppt/slides/slide1.xml").toString("utf8").replace(
      "</p:spTree>",
      '<p:sp><p:nvSpPr><p:cNvPr id="999" name="tamper_box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="900000" y="900000"/><a:ext cx="900000" cy="400000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="112233"/></a:solidFill></p:spPr></p:sp></p:spTree>'
    );
    tamperedZip.set("ppt/slides/slide1.xml", Buffer.from(tamperedS1, "utf8"));
    const tamperedVal = await validateDeckBuffer(buildZipBuffer([...tamperedZip.entries()].map(([name, data]) => ({ name, data }))), { antiSlop: "fail", fontPolicy: "off" });
    assert.ok(tamperedVal.issues.some((i) => i.code === "nested_textbox_in_shape"), "Tampering with cloned slide geometry MUST invalidate fingerprint and re-enable nested_textbox_in_shape!");

    // 3) charts.mjs `fills` alias + non-negative bar zero baseline + bodyFrom.recolor `<a:schemeClr>` + summarizePrioritizedWarnings
    const chartDeck = Presentation.create({ title: "v0.9.3 Charts" });
    const cs1 = chartDeck.slides.add({ background: "#FFFFFF" });
    cs1.charts.add("pie", {
      left: 60, top: 100, width: 420, height: 340,
      title: "渠道分布",
      categories: ["小红书", "抖音", "微信"],
      series: [{ name: "占比", values: [48, 32, 20], fills: ["#FF2442", "#0F3A7D", "#059669"] }],
    });
    cs1.charts.add("bar", {
      left: 540, top: 100, width: 620, height: 340,
      title: "季度增长",
      categories: ["Q1", "Q2", "Q3"],
      series: [{ name: "渗透", values: [317, 337, 341], fill: "#FF2442" }],
    });
    const chartZip = readZipBuffer(chartDeck.toPptxBuffer());
    const chart1Xml = chartZip.get("ppt/charts/chart1.xml").toString("utf8");
    const chart2Xml = chartZip.get("ppt/charts/chart2.xml").toString("utf8");
    assert.ok(chart1Xml.includes('val="FF2442"') && chart1Xml.includes('val="0F3A7D"') && chart1Xml.includes('val="059669"'), "charts.mjs `fills` alias must emit per-slice <c:dPt> colors");
    assert.ok(chart2Xml.includes('<c:min val="0"/>'), "Non-negative bar chart without yAxis.min must default to <c:min val=\"0\"/>");

    // bodyFrom.recolor `<a:schemeClr>` key test
    const schemeBodyDeck = Presentation.create({ title: "Scheme Body" });
    schemeBodyDeck.slides.add({ background: "#FFFFFF" }).shapes.add({
      name: "slot:scheme_card",
      left: 100, top: 200, width: 300, height: 120,
      fill: "#0F3A7D",
      text: "主题色卡片",
      textStyle: { fontSize: 16, color: "#FFFFFF" },
    });
    const sbZip = readZipBuffer(schemeBodyDeck.toPptxBuffer());
    sbZip.set("ppt/slides/slide1.xml", Buffer.from(sbZip.get("ppt/slides/slide1.xml").toString("utf8").replace('<a:srgbClr val="0F3A7D"/>', '<a:schemeClr val="accent1"/>'), "utf8"));
    const schemeBodyPath = path.join(tmpDir, "scheme_body.pptx");
    await fs.writeFile(schemeBodyPath, buildZipBuffer([...sbZip.entries()].map(([name, data]) => ({ name, data }))));
    const graftedScheme = await assembleDeck({
      base: "tpl",
      sources: { tpl: extTplPath, body: schemeBodyPath },
      slides: [{ from: "tpl", slide: 1, bodyFrom: { from: "body", slide: 1, recolor: { accent1: "#FF2442" } } }],
    });
    const graftedS1Xml = readZipBuffer(graftedScheme.toPptxBuffer()).get("ppt/slides/slide1.xml").toString("utf8");
    assert.ok(graftedS1Xml.includes('val="FF2442"') && !graftedS1Xml.includes('val="accent1"'), "bodyFrom.recolor must support schemeClr keys like accent1");

    // summarizePrioritizedWarnings priority sorting & warnByCode totals
    const fakeWarns = [
      ...Array.from({ length: 15 }, (_, k) => ({ severity: "warn", code: "tiny_body_font_size", slide: k + 1, message: "tiny" })),
      { severity: "warn", code: "widow_orphan_line", slide: 3, message: "widow" },
      { severity: "warn", code: "low_contrast_text", slide: 2, message: "contrast" },
    ];
    const warnSummary = summarizePrioritizedWarnings(fakeWarns, 5);
    assert.equal(warnSummary.warnByCode.tiny_body_font_size, 15);
    assert.equal(warnSummary.warnByCode.widow_orphan_line, 1);
    assert.equal(warnSummary.warnings[0].code, "widow_orphan_line", "High-risk widow_orphan_line must sort ahead of tiny_body_font_size");
    assert.equal(warnSummary.warnings[1].code, "low_contrast_text", "High-risk low_contrast_text must sort ahead of tiny_body_font_size");

    // 4) Dual-Metric Photo-Masked Edge Similarity + Red-Team Anti-Cheat Cap + Sibling Receipt & Stale Cleanup + Shard Receipt Aggregation
    const pyCheck = spawnSync("python3", ["-c", "import PIL"], { encoding: "utf8" });
    if (pyCheck.status === 0) {
      // Synthesize a photo-rich reference (left half: noisy high-texture photo; right half: clean structural cards)
      // and a master render (left half: clean gray neutral placeholder box; right half: identical structural cards)
      const refPhotoPath = path.join(tmpDir, "ref_photo_rich.png");
      const genMasterPath = path.join(tmpDir, "gen_master_clean.png");
      const refTextOnlyPath = path.join(tmpDir, "ref_text_only.png");
      const synthRes = spawnSync(
        "python3",
        [
          "-c",
          `
import random
from PIL import Image, ImageDraw
W, H = 960, 540
rng = random.Random(42)
ref = Image.new("RGB", (W, H), (255, 255, 255))
gen = Image.new("RGB", (W, H), (255, 255, 255))
txt = Image.new("RGB", (W, H), (255, 255, 255))
dr_r, dr_g, dr_t = ImageDraw.Draw(ref), ImageDraw.Draw(gen), ImageDraw.Draw(txt)
# Right-half identical structural bars on ref & gen
for y in (60, 180, 300, 420):
    dr_r.rectangle([500, y, 910, y+70], fill=(240,244,248), outline=(30,41,59), width=3)
    dr_g.rectangle([500, y, 910, y+70], fill=(240,244,248), outline=(30,41,59), width=3)
    dr_t.rectangle([500, y, 910, y+70], fill=(240,244,248), outline=(30,41,59), width=3)
# Left-half noisy high-texture photo on ref, neutral gray placeholder on gen
px = ref.load()
for py in range(40, 500):
    for px_i in range(40, 460):
        c1 = (px_i * 7 + py * 13 + rng.randint(0, 90)) % 255
        c2 = (px_i * 11 + py * 5 + rng.randint(0, 90)) % 255
        c3 = (px_i * 3 + py * 17 + rng.randint(0, 90)) % 255
        px[px_i, py] = (c1, c2, c3)
dr_g.rectangle([40, 40, 460, 500], fill=(226, 232, 240), outline=(148, 163, 184), width=2)
ref.save(${JSON.stringify(refPhotoPath)})
gen.save(${JSON.stringify(genMasterPath)})
txt.save(${JSON.stringify(refTextOnlyPath)})
`,
        ],
        { encoding: "utf8" }
      );
      assert.equal(synthRes.status, 0, `Synth image failed: ${synthRes.stderr}`);

      // 4a) Legitimate photo mask on photo-rich ref -> structureEdgeSimilarityPct must jump dramatically over rawEdgeSimilarityPct & NOT be capped
      const mcOut = path.join(tmpDir, "mc_dual");
      const mcRes = spawnSync(
        "python3",
        [visionKernelPath, "multi-compare", "-"],
        {
          input: JSON.stringify({
            refs: [refPhotoPath, refTextOnlyPath],
            gens: [genMasterPath, genMasterPath],
            outDir: mcOut,
            picMaskBoxes: [
              [[40 / 960, 40 / 540, 460 / 960, 500 / 540]], // legitimate ~36% photo slot on ~37% photo ref
              [[0.02, 0.02, 0.85, 0.95]], // cheating ~77% dummy pic mask on ~0% photo text-only ref!
            ],
          }),
          encoding: "utf8",
        }
      );
      assert.equal(mcRes.status, 0, `multi-compare dual metric failed: ${mcRes.stderr}`);
      const mcJson = JSON.parse(mcRes.stdout);
      const pPhoto = mcJson.pairs[0];
      const pCheat = mcJson.pairs[1];
      assert.equal(pPhoto.structureMaskCapped, false, "Legitimate photo placeholder mask must NOT be capped");
      assert.ok(pPhoto.structureEdgeSimilarityPct > pPhoto.rawEdgeSimilarityPct + 15, `Photo-masked structureEdgeSimilarityPct (${pPhoto.structureEdgeSimilarityPct}%) must clearly beat rawEdgeSimilarityPct (${pPhoto.rawEdgeSimilarityPct}%)`);
      assert.equal(pPhoto.edgeSimilarityPct, pPhoto.structureEdgeSimilarityPct, "Uncapped effective edgeSimilarityPct must equal structureEdgeSimilarityPct");
      assert.equal(pCheat.structureMaskCapped, true, "Excessive mask on non-photo slide MUST trigger anti-cheat structureMaskCapped: true");
      assert.equal(pCheat.edgeSimilarityPct, pCheat.rawEdgeSimilarityPct, "Capped cheat slide MUST fall back to rawEdgeSimilarityPct");

      // 4b) verify-master sibling receipt mirroring + stale sibling cleanup + assemble shard aggregation
      const shardDir1 = path.join(tmpDir, "shard1");
      const shardDir2 = path.join(tmpDir, "shard2");
      await fs.mkdir(shardDir1, { recursive: true });
      await fs.mkdir(shardDir2, { recursive: true });
      const makeCleanMaster = async (outPath) => {
        const md = Presentation.create({ title: "Clean Shard" });
        const ms = md.slides.add({ background: "#FFFFFF" });
        ms.shapes.add({ name: "slot:title", left: 64, top: 40, width: 640, height: 48, text: "母版标题占位文本", textStyle: { fontSize: 22, bold: true, color: "#0F172A" } });
        ms.shapes.add({ name: "slot:card_1", geometry: "roundRect", borderRadius: 12, left: 64, top: 140, width: 520, height: 220, fill: "#1E3A8A", text: "母版卡片内容占位", textStyle: { fontSize: 16, color: "#FFFFFF", alignment: "center", verticalAlignment: "middle" } });
        await md.save(outPath);
        return outPath;
      };
      const s1Pptx = await makeCleanMaster(path.join(shardDir1, "m1.pptx"));
      const s2Pptx = await makeCleanMaster(path.join(shardDir2, "m2.pptx"));
      // Render self-matching refs via ooxml-preview so verify-master passes 100% cleanly
      const r1Dir = path.join(shardDir1, "refs");
      const r2Dir = path.join(shardDir2, "refs");
      spawnSync("python3", [visionKernelPath, "render-ooxml-preview", "-"], { input: JSON.stringify({ pptxPath: s1Pptx, outDir: r1Dir, width: 1280, height: 720 }), encoding: "utf8" });
      spawnSync("python3", [visionKernelPath, "render-ooxml-preview", "-"], { input: JSON.stringify({ pptxPath: s2Pptx, outDir: r2Dir, width: 1280, height: 720 }), encoding: "utf8" });

      const vm1 = spawnSync(process.execPath, [deckCliPath, "verify-master", "--pptx", s1Pptx, "--ref-dir", r1Dir, "--out", path.join(shardDir1, "custom_qa")], { env: cleanEnv, encoding: "utf8" });
      assert.equal(vm1.status, 0, `verify-master shard1 failed: ${vm1.stderr}\n${vm1.stdout}`);
      const sib1 = path.join(shardDir1, "master_verified.json");
      const sib1Exists = await fs.access(sib1).then(() => true).catch(() => false);
      assert.equal(sib1Exists, true, "verify-master PASS must mirror master_verified.json beside masters.pptx even when --out is a custom dir");

      const vm2 = spawnSync(process.execPath, [deckCliPath, "verify-master", "--pptx", s2Pptx, "--ref-dir", r2Dir, "--out", path.join(shardDir2, "custom_qa")], { env: cleanEnv, encoding: "utf8" });
      assert.equal(vm2.status, 0, `verify-master shard2 failed: ${vm2.stderr}\n${vm2.stdout}`);

      // Assemble both verified shards -> must emit aggregated master_verified.json!
      const mergedDir = path.join(tmpDir, "merged_masters");
      await fs.mkdir(mergedDir, { recursive: true });
      const asmPlanPath = path.join(mergedDir, "asm_shards.json");
      await fs.writeFile(asmPlanPath, JSON.stringify({
        base: "s1",
        sources: { s1: s1Pptx, s2: s2Pptx },
        slides: [{ from: "s1", slide: 1 }, { from: "s2", slide: 1 }],
      }), "utf8");
      const mergedPptx = path.join(mergedDir, "masters_all.pptx");
      const asmRes = spawnSync(process.execPath, [deckCliPath, "assemble", "--plan", asmPlanPath, "--out", mergedPptx], { env: cleanEnv, encoding: "utf8" });
      assert.equal(asmRes.status, 0, `assemble shards failed: ${asmRes.stderr}`);
      const asmJson = JSON.parse(asmRes.stdout);
      assert.equal(asmJson.shardReceiptStatus, "verified_aggregated", "Assembling verified shards must emit aggregated receipt");
      const aggReceipt = JSON.parse(await fs.readFile(asmJson.aggregatedReceiptPath, "utf8"));
      assert.equal(aggReceipt.passed, true);
      assert.equal(aggReceipt.aggregatedFromShards, true);
      assert.equal(aggReceipt.masterSha256, asmJson.assembledSha256);

      // Stale sibling receipt cleanup check: mutate shard1 ref to a totally mismatched blank image -> verify-master FAILS -> stale sibling master_verified.json MUST be deleted!
      const badRefDir = path.join(shardDir1, "bad_refs");
      await fs.mkdir(badRefDir, { recursive: true });
      await fs.copyFile(refPhotoPath, path.join(badRefDir, "slide_01.png"));
      const vmFail = spawnSync(process.execPath, [deckCliPath, "verify-master", "--pptx", s1Pptx, "--ref-dir", badRefDir, "--out", path.join(shardDir1, "custom_qa_fail")], { env: cleanEnv, encoding: "utf8" });
      assert.notEqual(vmFail.status, 0, "Mismatched ref must fail verify-master");
      const sib1StillThere = await fs.access(sib1).then(() => true).catch(() => false);
      assert.equal(sib1StillThere, false, "Failing verify-master MUST delete stale sibling master_verified.json!");

      // 5) local-board with --tpl anchor locking
      const lbPlanPath = path.join(tmpDir, "local_plan.json");
      const lbOutHtml = path.join(tmpDir, "local_board.html");
      await fs.writeFile(lbPlanPath, JSON.stringify({
        deck: { title: "Local Board Test", lang: "zh-CN" },
        pages: [
          { pageId: "p1", pageTitle: "封面页", role: "cover", tplSlide: 1, sourceMarkdown: "主标题：Nova Brand 2026" },
          { pageId: "p2", pageTitle: "正文矩阵页", role: "body", sourceMarkdown: "四象限分析", candidates: [{ image: refPhotoPath, label: "本地参考图" }] },
          { pageId: "p3", pageTitle: "封底页", role: "closing", tplSlide: 2 },
        ],
      }), "utf8");
      const lbRes = spawnSync(process.execPath, [deckCliPath, "local-board", "--tpl", extTplPath, "--plan", lbPlanPath, "--out", lbOutHtml], { env: cleanEnv, encoding: "utf8" });
      assert.equal(lbRes.status, 0, `local-board failed: ${lbRes.stderr}\n${lbRes.stdout}`);
      const lbJson = JSON.parse(lbRes.stdout);
      assert.equal(lbJson.ok, true);
      assert.equal(lbJson.lockedAnchorPages.length, 2, "local-board must auto-lock cover & closing anchor pages to official .pptx template");
      const lbHtml = await fs.readFile(lbOutHtml, "utf8");
      assert.ok(lbHtml.includes("tpl:slide1") && lbHtml.includes("tpl:slide2"), "local-board HTML must render locked template clone cards");

      // 6) pdf-extract-assets lossless RGBA extraction (only when PyMuPDF is installed)
      const fitzCheck = spawnSync("python3", ["-c", "import fitz"], { encoding: "utf8" });
      if (fitzCheck.status === 0) {
        const testPdfPath = path.join(tmpDir, "rgba_asset_test.pdf");
        const mkPdf = spawnSync(
          "python3",
          [
            "-c",
            `
import fitz
from PIL import Image, ImageDraw
im = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
ImageDraw.Draw(im).ellipse([20, 20, 180, 180], fill=(255, 36, 66, 255))
png_p = ${JSON.stringify(path.join(tmpDir, "circle_alpha.png"))}
im.save(png_p)
doc = fitz.open()
pg = doc.new_page(width=960, height=540)
pg.insert_image(fitz.Rect(100, 80, 300, 280), filename=png_p)
doc.save(${JSON.stringify(testPdfPath)})
doc.close()
`,
          ],
          { encoding: "utf8" }
        );
        assert.equal(mkPdf.status, 0, `Create test RGBA PDF failed: ${mkPdf.stderr}`);
        const assetsOut = path.join(tmpDir, "pdf_rgba_assets");
        const exRes = spawnSync("python3", [visionKernelPath, "pdf-extract-assets", "-"], {
          input: JSON.stringify({ pdfPath: testPdfPath, pages: [1], outDir: assetsOut }),
          encoding: "utf8",
        });
        assert.equal(exRes.status, 0, `pdf-extract-assets failed: ${exRes.stderr}`);
        const exJson = JSON.parse(exRes.stdout);
        assert.equal(exJson.available, true);
        assert.ok(exJson.totalPlacements >= 1, "pdf-extract-assets must extract embedded RGBA graphic");
        const a0 = exJson.pages[0].assets[0];
        assert.equal(a0.hasAlpha, true, "Extracted PDF asset must preserve alpha channel");
        assert.equal(a0.hasTransparentPixels, true, "Extracted PDF asset must preserve real transparent pixels");
        assert.ok(Math.abs(a0.x - 133.3) < 5 && Math.abs(a0.w - 266.7) < 5, `Expected 1280x720 mapped bbox ~(133, 107, 267x267), got ${JSON.stringify(a0)}`);
      }
    }

    console.log("  [PASS] v0.9.3 Gate Precision, Fingerprint Exemptions, Dual-Metric Edge Audit, Shard Receipts, PDF RGBA Assets & local-board verified!");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  await testPluggableProviders();
  await testM3Finalizer();
  await testSkillUpdater();
  await testBrushMaskAndTypographyUpgrades();
  await testSelectionEngine2();
  await testTwoStageArchitectureV040();
  await testRedBlueHardeningV060();
  await testTrialIndexLazyRefreshAnd404Recovery();
  await testVisualDedupLookbookAndBoardSources();
  await testImportedNotesUnchangedSlotAndNarrowOrphan();
  await testCrossLingualI18nAndSpecExtractor();
  await testDiagramFidelityAndMixedPdfV071();
  await testSelectionEngine21CascadeAnd3DOrthogonal();
  await testDecoupledShellGraftChromeDedupAndGrids();
  await testRedTeamFidelityAndReceiptHardeningV073();
  await testV080ZeroLibreOfficeAndUnifiedSceneUpgrades();
  await testV090NativeRendererAndDefaultEngine();
  await testV092FourLayerArchitecture();
  await testV093HardeningAndWorkflowUpgrades();
  console.log("\nALL 19 PROVIDER SPI + M3 FINALIZER + SKILL UPDATER + SELECTION ENGINE 2.1 + CROSS-LINGUAL I18N + DIAGRAM FIDELITY + RED-TEAM + ZERO-LIBREOFFICE + V0.9.2 4-LAYER + V0.9.3 HARDENING TESTS PASSED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
