import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { buildRelease } from '../deploy/pickle/build-release.mjs';

async function freePort() {
  const listener = net.createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}

test('release starts through the current link and preserves HTTPS, data protection and restart behavior', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'gamer-pickle-smoke-'));
  let child;
  t.after(async () => {
    await stop();
    rmSync(temp, { recursive: true, force: true });
  });
  const releases = join(temp, 'releases');
  mkdirSync(releases);
  const release = await buildRelease(join(releases, 'smoke'));
  const current = join(temp, 'current');
  // A Windows junction also gives Node distinct linked and resolved paths.
  symlinkSync(release, current, process.platform === 'win32' ? 'junction' : 'dir');
  const data = join(temp, 'data');
  mkdirSync(data);
  const entryPath = 'recommender-mvp/web/server.mjs';
  const entry = join(release, entryPath);
  const linkedEntry = join(current, entryPath);
  const origin = 'https://recommend.example.test';
  const port = await freePort();
  const env = { ...process.env, NODE_ENV: 'production', WEB_ANALYTICS_ENV: 'synthetic',
    WEB_DEFAULT_RELEASE: 'reviewed-ten-v1',
    WEB_HOST: '127.0.0.1', WEB_PORT: String(port), WEB_ORIGIN: origin, WEB_SECURE_COOKIE: '1',
    WEB_DATA_ROOT: data, WEB_BACKEND_HOST: `127.0.0.1:${port}`, WEB_API_LIMIT_PER_MINUTE: '120', WEB_SESSION_LIMIT_PER_HOUR: '20' };
  const run = (args, cwd, override = {}) => spawnSync(process.execPath, args, {
    cwd, env: { ...env, ...override }, encoding: 'utf8', timeout: 15000
  });
  const success = /배포 점검 통과 \(synthetic, 127\.0\.0\.1:\d+, holdout_overlap=not_checked\)/;
  for (const [script, cwd] of [[entry, temp], [linkedEntry, current], [join('current', entryPath), temp]]) {
    const preflight = run([script, '--check'], cwd);
    assert.equal(preflight.status, 0, `${script}: ${preflight.error ?? preflight.stderr}`);
    assert.match(preflight.stdout, success, script);
  }
  for (const override of [{ WEB_DATA_ROOT: release }, { WEB_DATA_ROOT: 'relative-data' },
    { WEB_ORIGIN: 'http://recommend.example.test' }, { WEB_SECURE_COOKIE: '0' }, { WEB_API_LIMIT_PER_MINUTE: '0' }]) {
    for (const script of [entry, linkedEntry]) {
      const rejected = run([script, '--check'], current, override);
      assert.equal(rejected.status, 1, `${script}: ${rejected.error ?? rejected.stderr}`);
      assert.ok(rejected.stderr.trim(), script);
      assert.doesNotMatch(rejected.stdout, success, script);
    }
  }
  const imported = run(['--input-type=module', '--eval',
    `import { createWebServer } from ${JSON.stringify(pathToFileURL(linkedEntry).href)};
    console.log(typeof createWebServer);`, 'missing-entry.mjs'], temp, { WEB_PORT: 'invalid' });
  assert.equal(imported.status, 0, imported.error ?? imported.stderr);
  assert.equal(imported.stdout.trim(), 'function');
  assert.ok(!existsSync(join(data, 'synthetic')));
  const inventory = JSON.parse(readFileSync(join(release, 'RELEASE.json'), 'utf8'));
  assert.equal(inventory.holdout_overlap, 'not_checked');
  assert.ok(inventory.files['recommender-mvp/web/dist/index.html']);
  assert.ok(!Object.keys(inventory.files).some(name => /(?:^|\/)(?:local|\.git|\.env|fixtures)(?:\/|$)/.test(name)));

  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const done = once(child, 'exit');
    child.kill('SIGTERM');
    await done;
  }
  async function start() {
    child = spawn(process.execPath, [linkedEntry], { cwd: current, env, stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => {
      let logs = '';
      const timer = setTimeout(() => reject(new Error(`Server did not start: ${logs}`)), 15000);
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.stderr.on('data', data => { logs += data; });
      child.stdout.on('data', data => {
        if (String(data).includes(origin)) { clearTimeout(timer); resolve(); }
      });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited (${code}): ${logs}`)); });
    });
  }
  function client() {
    const cookies = new Map();
    return (path, body, method = body === undefined ? 'GET' : 'POST', extra = {}) => new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const headers = { Host: new URL(origin).host, Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '), ...extra };
      if (payload !== undefined) Object.assign(headers, { 'Content-Type': 'application/json', 'X-Recommend-Request': '1',
        'Content-Length': Buffer.byteLength(payload), Origin: extra.Origin ?? origin });
      const req = http.request({ host: '127.0.0.1', port, path, method, headers }, res => {
        const setCookies = res.headers['set-cookie'] ?? [];
        for (const raw of setCookies) { const [key, value] = raw.split(';')[0].split('='); cookies.set(key, value); }
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString();
          resolve({ status: res.statusCode, headers: res.headers, setCookies,
            value: text && res.headers['content-type']?.startsWith('application/json') ? JSON.parse(text) : text });
        });
      });
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error('HTTP smoke request timed out')));
      req.end(payload);
    });
  }

  await start();
  const browser = client(), stranger = client();
  const home = await browser('/');
  assert.equal(home.status, 200);
  assert.match(home.value, /\/app\.js/);
  assert.match(home.headers['strict-transport-security'], /max-age/);
  assert.match(home.headers['content-security-policy'], /media-src https:\/\/cdn\.akamai\.steamstatic\.com/);
  assert.equal((await browser('/', undefined, 'HEAD', { Host: env.WEB_BACKEND_HOST })).status, 200);
  assert.equal((await browser('/', undefined, 'GET', { Host: 'wrong.example.test', 'X-Forwarded-Host': new URL(origin).host })).status, 403);
  assert.equal((await browser('/api/session', {}, 'POST', { Host: env.WEB_BACKEND_HOST, Origin: 'http://127.0.0.1' })).status, 403);
  for (const path of ['/api/stats', '/api/analytics', '/RELEASE.json', '/web.env', '/app.js.map', '/local/web-data/']) {
    assert.equal((await stranger(path)).status, 404, path);
  }
  const opened = await browser('/api/session', {}, 'POST', { Host: env.WEB_BACKEND_HOST });
  assert.equal(opened.status, 201);
  assert.equal(opened.setCookies.length, 2);
  for (const cookie of opened.setCookies) assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
  const first = opened.value;
  const answered = await browser('/api/answers', { revision: first.revision, question_id: first.question.id, value: 'like' });
  assert.equal(answered.status, 200);
  const edited = await browser('/api/answers', { revision: answered.value.revision, question_id: first.question.id, value: 'avoid' }, 'PATCH');
  assert.equal(edited.value.history[0].value, 'avoid');
  const result = (await browser('/api/recommendations', { revision: edited.value.revision })).value;
  assert.equal(result.phase, 'results');
  assert.equal(result.holdout_overlap, 'not_checked');
  assert.equal((await browser('/api/recommendations/viewed', { result_id: result.result_id })).status, 200);
  const feedback = { revision: result.revision, submission_id: 'pickle-synthetic-smoke', games: [], service: {} };
  const saved = (await browser('/api/feedback', feedback)).value;
  assert.ok(saved.receipt?.id);
  assert.equal((await browser('/api/feedback', feedback)).value.receipt.id, saved.receipt.id);
  assert.equal((await stranger('/api/session')).status, 401);
  assert.equal((await stranger('/api/feedback', feedback)).status, 401);
  await stop();
  await start();
  const restored = (await browser('/api/session')).value;
  assert.equal(restored.receipt.id, saved.receipt.id);
  assert.equal(restored.result_id, result.result_id);
  const reset = await browser('/api/session/handoff', { revision: restored.revision, attempt_id: restored.attempt_id,
    start_id: '90fc8c75-8c0f-4a02-bc09-769d6602cbd5' });
  assert.equal(reset.status, 201);
  assert.deepEqual(reset.value.history, []);

  const stats = spawnSync(process.execPath, [join(release, 'recommender-mvp/web/stats.mjs')], { cwd: temp, env, encoding: 'utf8' });
  assert.equal(stats.status, 0, stats.stderr);
  const report = JSON.parse(stats.stdout);
  assert.equal(report.environment, 'synthetic');
  assert.equal(report.totals.estimated_unique_visitors, 1);
  assert.equal(report.totals.recommendation_sessions, 2);
  assert.equal(report.totals.recommendation_viewed, 1);
  assert.equal(report.totals.feedback_submitted, 1);
  const anchored = client();
  const catalog = await anchored('/api/activity-anchors');
  assert.equal(catalog.status, 200);
  assert.equal(catalog.value.games.length, 10);
  const activity = await anchored('/api/session', {
    anchors: [{ appid: 590380, owned: 'no', played: 'yes', source: 'self_report' }],
  });
  assert.equal(activity.status, 201);
  assert.equal(activity.value.question.kind, 'activity_group');
  assert.match(activity.value.question.prompt, /Into the Breach/);
  assert.equal((await anchored('/activity-groups/v1.json')).status, 404);
  const next = await anchored('/api/answers', {
    revision: activity.value.revision, question_id: activity.value.question.id, value: 'more',
  });
  assert.equal(next.status, 200);
  assert.equal(next.value.questions_presented, 2);
  assert.equal(next.value.question.kind, 'experience');
  assert.ok(!existsSync(join(data, 'production')));
});
