import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CatalogReleases, DEFAULT_RELEASE_ID } from '../../catalog-releases.mjs';
import { createDevelopmentSession } from '../../development-session.mjs';
import { loadExperienceQuestions } from '../../experience-questions.mjs';
import { recommendGames } from '../../recommendation.mjs';
import { importResponseProfile } from '../../response-profile.mjs';
import { compareRaw } from '../../experiments/isolated-13-fine-2026-11-23/experiment.mjs';
import { scenarios } from '../../experiments/isolated-13-fine-2026-11-23/scenarios.mjs';
import { webConfig } from '../config.mjs';
import { createWebServer } from '../server.mjs';
import { WebSessions } from '../service.mjs';

const tenId = 'reviewed-ten-v1', thirteenId = 'reviewed-thirteen-v1';
const monsterTrain = 1102190;
const idOf = release => release.receipt.id;
const bytes = path => readFile(path, 'utf8');
const readState = async (root, view) => JSON.parse(await bytes(statePath(root, view.attempt_id)));
const statePath = (root, id) => join(root, id, 'web-state.json');
const temporary = () => mkdtemp(join(tmpdir(), 'catalog-release-test-'));
const originFor = port => 'http://localhost:' + port;
const hash = input => createHash('sha256').update(input).digest('hex');

function client(origin, initialCookie = '') {
  let credential = initialCookie;
  return {
    get credential() { return credential; },
    async request(path, body) {
      const result = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { Origin: origin, Cookie: credential, 'X-Recommend-Request': '1', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body) });
      if (result.headers.getSetCookie().length) credential = result.headers.getSetCookie().map(row => row.split(';')[0]).join('; ');
      return { status: result.status, body: await result.json() };
    },
  };
}
function ok(response, status = 200) {
  assert.equal(response.status, status, JSON.stringify(response.body));
  return response.body;
}
const view = async c => ok(await c.request('/api/session'));
const start = async (c, appid) => ok(await c.request('/api/session', appid === undefined ? {}
  : { anchors: [{ appid, owned: 'yes', played: 'unknown', source: 'self_report' }] }), 201);
const answer = async (c, v, value) => ok(await c.request('/api/answers',
  { revision: v.revision, question_id: v.question.id, value: value ?? v.question.options[0].value }));
async function scope(c, v, action, key) {
  const input = { attempt_id: v.attempt_id, revision: v.revision,
    registry_fingerprint: v.scope_controls.registry_fingerprint, action,
    ...(typeof key === 'number' ? { appid: key } : { group_key: key }) };
  const preview = ok(await c.request('/api/activity-scope/preview', input));
  return ok(await c.request('/api/activity-scope', { ...input, preview_id: preview.preview_id })).session;
}

async function listen(t, root, options = {}) {
  const sessions = new WebSessions({ root, synthetic: true, defaultReleaseId: tenId, activityScopeTesting: true, ...options });
  const server = createWebServer({ sessions, rateLimit: 1000, creationLimit: 50 });
  await new Promise(resolve => server.listen(0, 'localhost', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return originFor(server.address().port);
}

async function processServer(t, root, id) {
  const script = `
    import {webConfig} from ${JSON.stringify(new URL('../config.mjs', import.meta.url).href)};
    import {createWebServer} from ${JSON.stringify(new URL('../server.mjs', import.meta.url).href)};
    import {WebSessions} from ${JSON.stringify(new URL('../service.mjs', import.meta.url).href)};
    const config = webConfig();
    const sessions = new WebSessions({...config,synthetic:true, activityScopeTesting:true});
    const server = createWebServer({sessions,rateLimit:1000});
    server.listen(0, 'localhost', () => console.log(server.address().port));`;
  const env = { ...process.env, WEB_ANALYTICS_ENV: 'synthetic', WEB_DATA_ROOT: root };
  if (id === undefined) delete env.WEB_DEFAULT_RELEASE;
  else env.WEB_DEFAULT_RELEASE = id;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script],
    { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const stopped = once(child, 'exit');
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await stopped;
  };
  t.after(close);
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Release test server start timed out: ' + stderr)), 18000);
    let ready = '';
    child.stdout.on('data', chunk => {
      ready += chunk;
      if (!/^\d+\r?\n/.test(ready)) return;
      clearTimeout(timer);
      resolve(Number.parseInt(ready, 10));
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error('Release test server exited: ' + code + ' ' + stderr)); });
    child.on('error', error => { clearTimeout(timer); reject(error); });
  });
  return { origin: originFor(port), close };
}

test('default release and independent roster, question and group fingerprints match reviewed data', async () => {
  assert.equal(DEFAULT_RELEASE_ID, thirteenId);
  assert.equal(webConfig({}).defaultReleaseId, thirteenId);
  const releases = new CatalogReleases();
  const [ten, thirteen] = await Promise.all([releases.load(tenId), releases.load(thirteenId)]);
  assert.deepEqual([idOf(ten), idOf(thirteen)], [tenId, thirteenId]);
  assert.equal(ten.features.games.length, 10);
  assert.deepEqual(thirteen.features.games.slice(0, 10), ten.features.games);
  assert.deepEqual(thirteen.features.games.slice(10).map(g => g.appid), [588650, 692890, 1102190]);
  assert.deepEqual(thirteen.registry.groupKeysByAppid.get(monsterTrain), ['cards@1', 'positions@1', 'turncombat@1']);
  const questions = pack => loadExperienceQuestions(pack.input.bank, { version: 2 }).questions;
  assert.deepEqual(questions(thirteen).filter(q => !q.id.startsWith('E_X13_')), questions(ten));
  assert.equal(questions(thirteen).filter(q => q.id.startsWith('E_X13_')).length, 3);
  const runtime = { createDevelopmentSession, importResponseProfile, recommendGames, loadExperienceQuestions };
  const env = r => ({ ...r, runtime });
  for (const scenario of scenarios) assert(compareRaw(env(ten), env(thirteen), scenario).equal);
});

test('10→13→10 across separate process restarts keeps legacy and explicit releases pinned', async t => {
  const root = await temporary();
  const sessionDirectory = join(root, 'synthetic', 'sessions');
  const first = await processServer(t, root, tenId);
  const a = client(first.origin);
  assert.equal(ok(await a.request('/api/activity-anchors')).games.length, 10);
  let legacy = await start(a, 2379780);
  legacy = await answer(a, legacy, 'more');
  legacy = await answer(a, legacy, 'like');
  const legacyPath = statePath(sessionDirectory, legacy.attempt_id);
  const oldState = await readState(sessionDirectory, legacy);
  assert.equal(oldState.catalog_release.id, tenId);
  delete oldState.catalog_release; // The exact legacy on-disk contract.
  await writeFile(legacyPath, JSON.stringify(oldState));
  const legacyBytes = await bytes(legacyPath);
  await first.close();

  const expanded = await processServer(t, root);
  const continuing = client(expanded.origin, a.credential), b = client(expanded.origin);
  assert.equal(ok(await b.request('/api/activity-anchors')).games.length, 13);
  assert.deepEqual(await view(continuing), legacy);
  assert.equal(await bytes(legacyPath), legacyBytes);
  legacy = await answer(continuing, legacy);
  assert.equal((await readState(sessionDirectory, legacy)).input_fingerprint, oldState.input_fingerprint);
  assert.equal((await readState(sessionDirectory, legacy)).catalog_release, undefined);
  let newer = await start(b, monsterTrain);
  newer = await answer(b, newer, 'more');
  newer = await answer(b, newer);
  const thirteenState = await readState(sessionDirectory, newer);
  assert.equal(thirteenState.catalog_release.id, thirteenId);
  assert.notEqual(thirteenState.catalog_release.fingerprints.groups, oldState.activity_setup.registry_fingerprint);
  await expanded.close();

  const rollback = await processServer(t, root, tenId);
  assert.deepEqual(await view(client(rollback.origin, a.credential)), legacy);
  const original13 = client(rollback.origin, b.credential), new10 = client(rollback.origin);
  assert.deepEqual(await view(original13), newer);
  const before = await bytes(statePath(sessionDirectory, newer.attempt_id));
  assert.deepEqual(await view(original13), newer);
  assert.equal(await bytes(statePath(sessionDirectory, newer.attempt_id)), before);
  newer = await answer(original13, newer);
  assert.deepEqual((await readState(sessionDirectory, newer)).catalog_release, thirteenState.catalog_release);
  const fresh = await start(new10, 2379780);
  assert.equal((await readState(sessionDirectory, fresh)).catalog_release.id, tenId);
  assert.equal(ok(await new10.request('/api/activity-anchors')).games.length, 10);
});

test('concurrent mixed-release sessions preserve scope, results, and feedback on one server', async t => {
  const root = await temporary(), oldOrigin = await listen(t, root, { defaultReleaseId: tenId });
  const source = client(oldOrigin);
  let old = await start(source, 2379780);
  const origin = await listen(t, root, { defaultReleaseId: thirteenId });
  const a = client(origin, source.credential), b = client(origin);
  let fresh = await start(b, 590380);
  assert.deepEqual(await view(a), old);
  [old, fresh] = await Promise.all([answer(a, old, 'more'), answer(b, fresh, 'more')]);
  async function positive(c, v, target) {
    for (let n = 0; n < 10; n++) {
      if (v.history.some(q => q.kind === 'core_experience' && q.title === target && q.value === 'like')) return v;
      v = await answer(c, v, v.question.options.some(o => o.value === 'like') ? 'like' : undefined);
    }
    assert.fail('Expected target core ' + target);
  }
  [old, fresh] = await Promise.all([positive(a, old, 'Slay the Spire'), positive(b, fresh, 'Monster Train')]);
  [old, fresh] = await Promise.all([scope(a, old, 'apply', 'cards@1'), scope(b, fresh, 'apply', 'positions@1')]);
  assert(!old.activity_scope.hidden_games.some(g => g.appid === monsterTrain));
  assert(fresh.activity_scope.hidden_games.some(g => g.appid === monsterTrain));
  [old, fresh] = await Promise.all([scope(a, old, 'restore_game', 646570), scope(b, fresh, 'restore_game', monsterTrain)]);
  assert.deepEqual(await view(a), old);
  assert.deepEqual(await view(b), fresh);
  const finish = async (c, v) => ok(await c.request('/api/recommendations', { revision: v.revision }));
  [old, fresh] = await Promise.all([finish(a, old), finish(b, fresh)]);
  assert(old.feedback_games.some(g => g.appid === 646570));
  assert(fresh.feedback_games.some(g => g.appid === monsterTrain));
  assert(!old.feedback_games.some(g => g.appid === monsterTrain));
  assert.deepEqual(await view(a), old);
  assert.deepEqual(await view(b), fresh);
  const send = (c, v, appid) => c.request('/api/feedback', { revision: v.revision, result_id: v.result_id,
    submission_id: randomUUID(), games: [{ appid, familiarity: 'new' }], service: {} });
  assert.equal((await send(a, old, monsterTrain)).status, 400);
  const receipts = await Promise.all([send(a, old, 646570), send(b, fresh, monsterTrain)]);
  assert(receipts.every(row => ok(row).receipt));
  assert.equal((await readState(root, old)).catalog_release.id, tenId);
  assert.equal((await readState(root, fresh)).catalog_release.id, thirteenId);
});

test('unavailable, mismatched and unidentified session data fail closed without file writes', async t => {
  const root = await temporary(), origin = await listen(t, root);
  const c = client(origin), originalView = await start(c, 250900);
  const filename = statePath(root, originalView.attempt_id), saved = await readState(root, originalView);
  const wrong = (await new CatalogReleases().load(thirteenId)).receipt;
  const mutations = [
    [row => { row.catalog_release.id = 'no-such-release'; }, 'catalog_release_unavailable'],
    [row => { row.catalog_release.id = '../reviewed-ten-v1'; }, 'catalog_release_unavailable'],
    [row => { row.catalog_release = wrong; }, 'catalog_release_fingerprint_changed'],
    [row => { row.catalog_release.manifest_sha256 = '0'.repeat(64); }, 'catalog_release_fingerprint_changed'],
    [row => { row.catalog_release.fingerprints.question_registry = '0'.repeat(64); }, 'catalog_release_fingerprint_changed'],
    [row => { delete row.catalog_release; row.input_fingerprint = wrong.fingerprints.web_input; }, 'catalog_release_unidentified'],
    [row => { row.activity_setup.registry_fingerprint = wrong.fingerprints.groups; }, 'activity_setup_changed'],
  ];
  for (const [change, code] of mutations) {
    const row = structuredClone(saved); change(row);
    const expectedBytes = JSON.stringify(row);
    await writeFile(filename, expectedBytes);
    const denied = await c.request('/api/session');
    assert.equal(denied.status, 401);
    assert.equal(denied.body.code, code);
    assert.equal(await bytes(filename), expectedBytes);
  }
  await writeFile(filename, JSON.stringify(saved));
  assert.deepEqual(await view(c), originalView);
  assert.equal((await c.request('/api/session', { release_id: thirteenId })).status, 400);
  assert.equal((await c.request('/api/session', { catalog_path: 'catalog.json' })).status, 400);
});

test('missing and different release data fail at creation and replay without choosing another release', async t => {
  const root = await temporary();
  const origin = await listen(t, root, { defaultReleaseId: thirteenId });
  const c = client(origin), saved = await start(c, monsterTrain);
  const filename = statePath(root, saved.attempt_id), before = await bytes(filename);
  const fileSuffix = '/inputs/692890.features.json';
  for (const [corrupt, code] of [
    [() => { throw Object.assign(new Error('Missing fixture'), { code: 'ENOENT' }); }, 'catalog_release_input_missing'],
    [buffer => Buffer.concat([buffer, Buffer.from(' ')]), 'catalog_release_fingerprint_changed'],
  ]) {
    const releases = new CatalogReleases({ read: url => url.pathname.endsWith(fileSuffix)
      ? corrupt(readFileSync(url)) : readFileSync(url) });
    const replayServer = await listen(t, root, { releases });
    const denied = await client(replayServer, c.credential).request('/api/session');
    assert.equal(denied.status, 401);
    assert.equal(denied.body.code, code);
    assert.equal(await bytes(filename), before);
    const newServer = await listen(t, root, { releases, defaultReleaseId: thirteenId });
    const response = await client(newServer).request('/api/session', {});
    assert.equal(response.status, 503);
    assert.equal(response.body.code, code);
  }
});

test('trusted pins with a broken control mapping still fail the release contract', async t => {
  const repo = new URL('../../../', import.meta.url);
  const indexPath = 'recommender-mvp/catalog-releases/index.json';
  const index = JSON.parse(readFileSync(new URL(indexPath, repo), 'utf8'));
  const row = index.releases.find(release => release.id === thirteenId);
  const manifest = JSON.parse(readFileSync(new URL(row.document, repo), 'utf8'));
  const pin = manifest.expansion.control_questions;
  const controls = JSON.parse(readFileSync(new URL(pin.document, repo), 'utf8'));
  controls.questions[0].evidence_ref = 'invalid_reviewed_evidence';
  const broken = Buffer.from(JSON.stringify(controls));
  pin.sha256 = hash(broken);
  const repinned = Buffer.from(JSON.stringify(manifest));
  row.sha256 = hash(repinned);
  const pins = new Map([[new URL(indexPath, repo).href, Buffer.from(JSON.stringify(index))],
    [new URL(row.document, repo).href, repinned], [new URL(pin.document, repo).href, broken]]);
  const releases = new CatalogReleases({ read: url => pins.get(url.href) ?? readFileSync(url) });
  const origin = await listen(t, await temporary(), { releases, defaultReleaseId: thirteenId });
  const invalid = await client(origin).request('/api/activity-anchors');
  assert.equal(invalid.status, 503);
  assert.equal(invalid.body.code, 'catalog_release_invalid');
});
