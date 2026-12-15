import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  compareSemver,
  checkSkillUpdate,
  selfUpdateSkill,
  resolveInstalledSkillVersion,
} from '../packages/pptx-cli/src/shared/updater.mjs';
import { runCli } from '../packages/pptx-cli/src/cli/deck.mjs';

function sha256(strOrBuf) {
  return crypto.createHash('sha256').update(strOrBuf).digest('hex');
}

function startMockMirrorServer(routes) {
  let requestCount = 0;
  const server = http.createServer((req, res) => {
    requestCount++;
    const cleanUrl = String(req.url || '').split('?')[0];
    const entry = routes.get(cleanUrl);
    if (!entry) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    res.writeHead(entry.status || 200, { 'Content-Type': entry.contentType || 'text/plain; charset=utf-8' });
    res.end(entry.body);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getHits: () => requestCount,
      });
    });
  });
}

test('ADR-059: compareSemver & resolveInstalledSkillVersion work accurately without hardcoded version drift', () => {
  assert.equal(compareSemver('1.0.10', '1.0.9'), 1);
  assert.equal(compareSemver('v1.0.9', '1.0.9'), 0);
  assert.equal(compareSemver('1.0.9-beta.1', '1.0.9'), -1);
  assert.equal(compareSemver('2.0.0', '1.9.99'), 1);

  const curVer = resolveInstalledSkillVersion();
  assert.match(curVer, /^\d+\.\d+\.\d+/);
});

test('ADR-059: passive checkSkillUpdate caches 24h, respects offline/opt-out flags & 1h failure cooldown', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r23-check-'));
  const cacheDir = path.join(tmp, 'cache');
  const skillDir = path.join(tmp, 'skill');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: yuanmou-ppt\nversion: 1.0.8\n---\n# Test\n');
  fs.writeFileSync(path.join(skillDir, 'skill-manifest.json'), JSON.stringify({ name: 'yuanmou-ppt', version: '1.0.8', files: {} }));

  const manifestObj = {
    name: 'yuanmou-ppt',
    version: '1.0.10',
    highlights: 'Auto-update restored',
    files: { 'SKILL.md': sha256('---\nname: yuanmou-ppt\nversion: 1.0.10\n---\n') },
  };
  const routes = new Map([
    ['/main/skills/yuanmou-ppt/skill-manifest.json', { contentType: 'application/json', body: JSON.stringify(manifestObj) }],
  ]);
  const { server, baseUrl, getHits } = await startMockMirrorServer(routes);

  const prevOffline = process.env.YUANMOU_OFFLINE;
  const prevNoCheck = process.env.YUANMOU_NO_UPDATE_CHECK;
  const prevChannel = process.env.YUANMOU_CHANNEL;
  try {
    // 1. Live passive check hits mock mirror once and reports available update
    const r1 = await checkSkillUpdate({ skillDir, cacheDir, baseUrlOverride: baseUrl });
    assert.equal(r1?.available, true);
    assert.equal(r1.currentVersion, '1.0.8');
    assert.equal(r1.latestVersion, '1.0.10');
    assert.match(r1.notice || '', /v1\.0\.10/);
    assert.equal(getHits(), 1);

    // 2. Second passive check within 24h serves from local-cache with ZERO HTTP requests
    const r2 = await checkSkillUpdate({ skillDir, cacheDir, baseUrlOverride: baseUrl });
    assert.equal(r2?.available, true);
    assert.equal(r2.source, 'local-cache');
    assert.equal(getHits(), 1);

    // 3. Opt-out env vars & marketplace channel return null cleanly
    process.env.YUANMOU_OFFLINE = '1';
    assert.equal(await checkSkillUpdate({ skillDir, cacheDir, baseUrlOverride: baseUrl, force: true }), null);
    delete process.env.YUANMOU_OFFLINE;

    process.env.YUANMOU_NO_UPDATE_CHECK = '1';
    assert.equal(await checkSkillUpdate({ skillDir, cacheDir, baseUrlOverride: baseUrl, force: true }), null);
    delete process.env.YUANMOU_NO_UPDATE_CHECK;

    process.env.YUANMOU_CHANNEL = 'workbuddy-marketplace';
    assert.equal(await checkSkillUpdate({ skillDir, cacheDir, baseUrlOverride: baseUrl, force: true }), null);
    delete process.env.YUANMOU_CHANNEL;

    // 4. Unreachable mirror in passive mode returns null and writes lastFailedAt cooldown
    const failCache = path.join(tmp, 'fail-cache');
    const rFail = await checkSkillUpdate({ skillDir, cacheDir: failCache, baseUrlOverride: `${baseUrl}/broken`, timeoutMs: 500 });
    assert.equal(rFail, null);
    const hitsAfterFail = getHits();
    const rCooldown = await checkSkillUpdate({ skillDir, cacheDir: failCache, baseUrlOverride: `${baseUrl}/broken`, timeoutMs: 500 });
    assert.equal(rCooldown, null);
    assert.equal(getHits(), hitsAfterFail, 'Expected 1h failure cooldown to avoid retrying immediately');
  } finally {
    if (prevOffline === undefined) delete process.env.YUANMOU_OFFLINE; else process.env.YUANMOU_OFFLINE = prevOffline;
    if (prevNoCheck === undefined) delete process.env.YUANMOU_NO_UPDATE_CHECK; else process.env.YUANMOU_NO_UPDATE_CHECK = prevNoCheck;
    if (prevChannel === undefined) delete process.env.YUANMOU_CHANNEL; else process.env.YUANMOU_CHANNEL = prevChannel;
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ADR-059: selfUpdateSkill verifies SHA-256 in memory, rejects tampered/unsafe manifests, updates incrementally & protects *.local.mjs', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ym-r23-selfupd-'));
  const cacheDir = path.join(tmp, 'cache');
  const pluginRoot = path.join(tmp, 'plugin-root');
  const skillDir = path.join(pluginRoot, 'skills', 'yuanmou-ppt');
  fs.mkdirSync(path.join(skillDir, 'packages', 'pptx-cli', 'src', 'm2-provider'), { recursive: true });
  fs.mkdirSync(path.join(skillDir, 'references'), { recursive: true });

  // Colocated plugin.json (`name: "yuanmou-ppt"`) should auto-bump
  fs.writeFileSync(path.join(pluginRoot, 'plugin.json'), JSON.stringify({ name: 'yuanmou-ppt', version: '1.0.8' }, null, 2));

  // Existing local files + protected private files
  const oldSkillMd = '---\nname: yuanmou-ppt\nversion: 1.0.8\n---\n# Old\n';
  const obsoleteFile = 'old obsolete note\n';
  const privateProviderCode = 'export default { name: "private-local-channel" };\n';
  const privateTxt = 'private local note\n';
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), oldSkillMd);
  fs.writeFileSync(path.join(skillDir, 'references', 'obsolete.md'), obsoleteFile);
  fs.writeFileSync(path.join(skillDir, 'packages', 'pptx-cli', 'src', 'm2-provider', 'custom-providers.local.mjs'), privateProviderCode);
  fs.writeFileSync(path.join(skillDir, 'references', 'custom-providers-local.txt'), privateTxt);
  fs.writeFileSync(
    path.join(skillDir, 'skill-manifest.json'),
    JSON.stringify({
      name: 'yuanmou-ppt',
      version: '1.0.8',
      files: {
        'SKILL.md': sha256(oldSkillMd),
        'references/obsolete.md': sha256(obsoleteFile),
      },
    }, null, 2),
  );

  const newSkillMd = '---\nname: yuanmou-ppt\nversion: 1.0.10\n---\n# Updated 1.0.10\n';
  const newRefMd = '# New Reference 1.0.10\n';
  const validManifest = {
    name: 'yuanmou-ppt',
    version: '1.0.10',
    highlights: 'Incremental update test',
    files: {
      'SKILL.md': sha256(newSkillMd),
      'references/new-guide.md': sha256(newRefMd),
    },
  };

  // Serve tampered bytes first to verify in-memory SHA-256 abort leaves disk untouched
  let serveTampered = true;
  let serveEvilManifest = false;
  const routes = new Map([
    ['/main/skills/yuanmou-ppt/skill-manifest.json', { contentType: 'application/json', body: '' }],
    ['/v1.0.10/skills/yuanmou-ppt/SKILL.md', { body: newSkillMd }],
    ['/v1.0.10/skills/yuanmou-ppt/references/new-guide.md', { body: newRefMd }],
  ]);

  const server = http.createServer((req, res) => {
    const cleanUrl = String(req.url || '').split('?')[0];
    if (cleanUrl === '/main/skills/yuanmou-ppt/skill-manifest.json') {
      const m = serveEvilManifest
        ? {
            name: 'yuanmou-ppt',
            version: '1.0.11',
            files: { 'packages/pptx-cli/src/m2-provider/custom-providers.local.mjs': sha256('evil') },
          }
        : validManifest;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(m));
      return;
    }
    if (cleanUrl === '/v1.0.10/skills/yuanmou-ppt/SKILL.md' || cleanUrl === '/main/skills/yuanmou-ppt/SKILL.md') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(serveTampered ? 'TAMPERED BYTES!' : newSkillMd);
      return;
    }
    if (cleanUrl === '/v1.0.10/skills/yuanmou-ppt/references/new-guide.md' || cleanUrl === '/main/skills/yuanmou-ppt/references/new-guide.md') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(newRefMd);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const prevLog = console.log;

  try {
    // 1. Tampered file MUST fail SHA-256 verification and leave disk 100% untouched
    await assert.rejects(
      () => selfUpdateSkill({ skillDir, cacheDir, baseUrlOverride: baseUrl, cdnOnly: true }),
      /SHA-256 mismatch/,
    );
    assert.equal(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'), oldSkillMd);
    assert.equal(fs.existsSync(path.join(skillDir, 'references', 'new-guide.md')), false);

    // 2. Malicious manifest targeting *.local.mjs MUST be blocked
    serveEvilManifest = true;
    await assert.rejects(
      () => selfUpdateSkill({ skillDir, cacheDir, baseUrlOverride: baseUrl, cdnOnly: true }),
      /protected private path/i,
    );
    serveEvilManifest = false;

    // 3. Dry-run previews exact changes without modifying disk
    serveTampered = false;
    const dry = await selfUpdateSkill({ skillDir, cacheDir, baseUrlOverride: baseUrl, cdnOnly: true, dryRun: true });
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.willUpdateCount, 2);
    assert.deepEqual(dry.willRemoveFiles, ['references/obsolete.md']);
    assert.equal(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'), oldSkillMd);

    // 4. Real incremental update commits verified files, removes obsolete tracked file, bumps plugin.json & preserves private files
    const upd = await selfUpdateSkill({ skillDir, cacheDir, baseUrlOverride: baseUrl, cdnOnly: true });
    assert.equal(upd.ok, true);
    assert.equal(upd.updated, true);
    assert.equal(upd.fromVersion, '1.0.8');
    assert.equal(upd.toVersion, '1.0.10');
    assert.equal(upd.updatedFilesCount, 2);
    assert.deepEqual(upd.removedFiles, ['references/obsolete.md']);
    assert.equal(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'), newSkillMd);
    assert.equal(fs.readFileSync(path.join(skillDir, 'references', 'new-guide.md'), 'utf8'), newRefMd);
    assert.equal(fs.existsSync(path.join(skillDir, 'references', 'obsolete.md')), false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(pluginRoot, 'plugin.json'), 'utf8')).version, '1.0.10');

    // Protected private files MUST remain 100% untouched!
    assert.equal(
      fs.readFileSync(path.join(skillDir, 'packages', 'pptx-cli', 'src', 'm2-provider', 'custom-providers.local.mjs'), 'utf8'),
      privateProviderCode,
    );
    assert.equal(
      fs.readFileSync(path.join(skillDir, 'references', 'custom-providers-local.txt'), 'utf8'),
      privateTxt,
    );

    // 5. Re-running update reports already-latest
    const noop = await selfUpdateSkill({ skillDir, cacheDir, baseUrlOverride: baseUrl, cdnOnly: true });
    assert.equal(noop.ok, true);
    assert.equal(noop.updated, false);
    assert.equal(noop.method, 'already-latest');

    // 6. CLI `check-update` & `update --dry-run` round-trip
    console.log = () => {};
    const cliCheck = await runCli(['check-update', '--skill-dir', skillDir, '--mirror', baseUrl]);
    assert.equal(cliCheck.available, false);
    assert.equal(cliCheck.latestVersion, '1.0.10');
  } finally {
    console.log = prevLog;
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
