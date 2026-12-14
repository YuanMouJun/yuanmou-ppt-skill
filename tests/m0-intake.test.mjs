import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCollectAssets } from '../packages/pptx-cli/src/m0-intake/index.mjs';
import { generateWireframePlaceholderPng, utf8Encode, writeZip } from '../packages/pptx-core/index.mjs';

test('M0 Intake: collect-assets classifies orientation, logo_cutout, and low_res_warn accurately', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m0_test_'));
  try {
    const assetsDir = path.join(tmp, 'assets');
    await fs.mkdir(assetsDir, { recursive: true });

    const landscapePng = (await generateWireframePlaceholderPng({ width: 800, height: 450, label: 'Hero' })).bytes;
    const portraitPng = (await generateWireframePlaceholderPng({ width: 200, height: 360, label: 'Phone' })).bytes;
    const logoPng = (await generateWireframePlaceholderPng({ width: 240, height: 240, label: 'Brand' })).bytes;

    await fs.writeFile(path.join(assetsDir, 'hero_banner.png'), landscapePng);
    await fs.writeFile(path.join(assetsDir, 'kol_feed.png'), portraitPng);
    await fs.writeFile(path.join(assetsDir, 'brand_logo.png'), logoPng);

    const outPath = path.join(tmp, 'work', 'asset_manifest.json');
    const summary = await runCollectAssets({ dir: assetsDir, outPath });

    assert.equal(summary.schemaVersion, '2.3');
    assert.equal(summary.totalCount, 3);
    assert.equal(summary.countsByCategory.landscape, 1);
    assert.equal(summary.countsByCategory.portrait, 1);
    assert.equal(summary.countsByCategory.logo_cutout, 1);
    assert.ok(summary.lowResWarnCount >= 2, 'images with short edge < 400px should trigger low_res_warn');

    const saved = JSON.parse(await fs.readFile(outPath, 'utf8'));
    assert.equal(saved.assets.length, 3);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('M0 Intake (Intern): collect-assets extracts .docx media with heading/caption context and reports unsupported .emf media', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ym_m0_docx_'));
  try {
    const img1 = (await generateWireframePlaceholderPng({ width: 960, height: 540, label: 'Chart1' })).bytes;
    const img2 = (await generateWireframePlaceholderPng({ width: 500, height: 500, label: 'Square2' })).bytes;
    const fakeEmf = new Uint8Array([0x01, 0x00, 0x00, 0x00, 0x45, 0x4d, 0x46]);

    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.png"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
</Relationships>`;
    const docXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>一、核心市场趋势</w:t></w:r></w:p>
    <w:p><w:r><a:blip r:embed="rId1"/></w:r></w:p>
    <w:p><w:r><w:t>图1：核心人群渗透增长曲线</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>二、产品视觉样本</w:t></w:r></w:p>
    <w:p><w:r><a:blip r:embed="rId2"/></w:r><w:r><w:t>图2：核心单品主图</w:t></w:r></w:p>
  </w:body>
</w:document>`;

    const docxBytes = await writeZip([
      { name: 'word/document.xml', data: utf8Encode(docXml) },
      { name: 'word/_rels/document.xml.rels', data: utf8Encode(relsXml) },
      { name: 'word/media/image2.png', data: img1 },
      { name: 'word/media/image1.png', data: img2 },
      { name: 'word/media/chart_raw.emf', data: fakeEmf },
    ]);
    const docxPath = path.join(tmp, 'brief.docx');
    await fs.writeFile(docxPath, docxBytes);

    const outPath = path.join(tmp, 'work', 'asset_manifest.json');
    const summary = await runCollectAssets({ dir: docxPath, outPath });

    assert.equal(summary.extractedFromDocx, docxPath);
    assert.equal(summary.totalCount, 2);
    assert.equal(summary.assets[0].filename, 'image2.png', 'should preserve document appearance order');
    assert.equal(summary.assets[0].docOrder, 1);
    assert.equal(summary.assets[0].docHeading, '一、核心市场趋势');
    assert.equal(summary.assets[0].contextCaption, '图1：核心人群渗透增长曲线');
    assert.equal(summary.assets[1].filename, 'image1.png');
    assert.equal(summary.assets[1].docOrder, 2);
    assert.equal(summary.assets[1].docHeading, '二、产品视觉样本');
    assert.equal(summary.unsupportedMediaCount, 1);
    assert.equal(summary.unsupportedMedia[0].filename, 'chart_raw.emf');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
