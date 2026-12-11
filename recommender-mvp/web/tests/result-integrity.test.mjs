import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWebServer } from '../server.mjs';
import { WebSessions } from '../service.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'rogue-result-integrity-'));
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, value) => writeFileSync(path, JSON.stringify(value));
const released = 'reviewed-thirteen-v1';
const url = (port) => 'http://localhost:' + port;
const ids = view => view.feedback_games.map(game => game.appid);
const files = (root, id) => ({ journal: join(root, id, 'web-state.json'), snapshot: join(root, id, 'session.json') });

function client(origin, saved = '') {
  let cookie = saved;
  return {
    get cookie() { return cookie; },
    async request(path, body) {
      const response = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-Recommend-Request': '1' },
        body: body === undefined ? undefined : JSON.stringify(body) });
      const cookies = response.headers.getSetCookie();
      if (cookies.length) cookie = cookies.map(h => h.split(';')[0]).join('; ');
      return { status: response.status, body: await response.json() };
    },
  };
}
function ok(response, status = 200) {
  assert.equal(response.status, status, JSON.stringify(response.body));
  return response.body;
}
async function fixture(t, root = tmp()) {
  // Keep all v1 digest and historical checkpoint expectations unchanged.
  const sessions = new WebSessions({ root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1', activityScopeTesting: true, candidatePolicy: null });
  const server = createWebServer({ sessions, rateLimit: 1000 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { root, origin: url(server.address().port), sessions };
}
async function separateProcess(t, root, defaultReleaseId = 'reviewed-ten-v1') {
  const script = `
    import {createWebServer} from ${JSON.stringify(new URL('../server.mjs', import.meta.url).href)};
    import {WebSessions} from ${JSON.stringify(new URL('../service.mjs', import.meta.url).href)};
    const sessions = new WebSessions({root:process.env.RESULT_TEST_ROOT,synthetic:true});
    const s = createWebServer({sessions,rateLimit:1000});
    s.listen(0, '127.0.0.1', () => console.log(s.address().port));`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, RESULT_TEST_ROOT: root, WEB_DEFAULT_RELEASE: defaultReleaseId },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const exited = once(child, 'exit');
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  };
  t.after(close);
  let stderr = '';
  child.stderr.on('data', value => { stderr += value; });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server not ready ' + stderr)), 20000);
    let line = '';
    child.stdout.on('data', value => {
      line += value;
      if (/^\d+\r?\n/.test(line)) { clearTimeout(timer); resolve(Number.parseInt(line, 10)); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error('Server exited ' + code + ' ' + stderr)); });
    child.on('error', error => { clearTimeout(timer); reject(error); });
  });
  return { origin: url(port), close };
}
const getResult = async c => ok(await c.request('/api/recommendations'));
const seen = (c, v) => c.request('/api/recommendations/viewed', { result_id: v.result_id });
const submit = (c, result, gameIds = [], extra = {}) => c.request('/api/feedback', { revision: result.revision,
  result_id: result.result_id, submission_id: randomUUID(), games: gameIds.map(appid => ({ appid })), service: {}, ...extra });
const answer = async (c, v, value) => ok(await c.request('/api/answers',
  { revision: v.revision, question_id: v.question.id, value }));
async function allLike(c, input = {}) {
  let v = ok(await c.request('/api/session', input), 201);
  for (let n = 0; v.phase === 'questions'; n++) {
    assert(n < 13);
    v = await answer(c, v, v.question.options[0].value);
  }
  assert.equal(v.phase, 'results');
  assert(ids(v).length > 2);
  return v;
}
async function expectChanged(response) {
  const denied = await response;
  assert.equal(denied.status, 500, JSON.stringify(denied.body));
  assert.equal(denied.body.code, 'activity_result_changed');
  assert.deepEqual(Object.keys(denied.body).sort(), ['code','error']);
}

test('normal results, delivery and feedback stay identical across 10→13→10 process restarts', async t => {
  const root = tmp();
  const first = await separateProcess(t, root);
  const a = client(first.origin), ten = await allLike(a);
  assert.deepEqual(await getResult(a), ten);
  ok(await seen(a, ten));
  const older = files(root, ten.attempt_id);
  assert.equal(read(older.journal).catalog_release.id, 'reviewed-ten-v1');
  const original = readFileSync(older.journal, 'utf8');
  await first.close();

  const second = await separateProcess(t, root, released);
  const old = client(second.origin, a.cookie), b = client(second.origin);
  assert.deepEqual(await getResult(old), ten);
  assert.equal(readFileSync(older.journal, 'utf8'), original);
  assert.equal(ok(await b.request('/api/activity-anchors')).games.length, 13);
  const thirteen = await allLike(b);
  const multi = client(second.origin);
  const multiResult = await allLike(multi, { reference_input: { version: 2, anchors: [2379780, 250900],
    library_snapshot: [2379780, 250900, 588650].map(appid => ({ appid, owned: 'yes', played: 'no',
      source: { owned: { kind: 'self_report', user_modified: false }, played: { kind: 'self_report', user_modified: false } } })) } });
  assert.equal(read(files(root, thirteen.attempt_id).journal).catalog_release.id, released);
  assert.notEqual(ten.result_id, thirteen.result_id);
  assert.equal((await seen(old, thirteen)).status, 400);
  assert.equal((await submit(old, ten, [], { result_id: thirteen.result_id })).status, 400);
  assert.equal((await client(second.origin).request('/api/recommendations')).status, 401);
  await second.close();

  const third = await separateProcess(t, root);
  const again = client(third.origin, a.cookie), expanded = client(third.origin, b.cookie);
  assert.deepEqual(await getResult(again), ten);
  assert.deepEqual(await getResult(expanded), thirteen);
  assert.deepEqual(await getResult(client(third.origin, multi.cookie)), multiResult);
  const invalidAppid = 1;
  assert.equal((await submit(expanded, thirteen, [invalidAppid])).status, 400);
  const picked = ids(thirteen).slice(0, 3);
  const complete = ok(await submit(expanded, thirteen, [...picked].reverse()));
  assert.deepEqual(ids(complete), ids(thirteen));
  assert.equal(complete.result_id, thirteen.result_id);
  assert.deepEqual(await getResult(expanded), complete);
  const state = read(files(root, thirteen.attempt_id).journal);
  assert.equal(state.feedback.result_id, thirteen.result_id);
  assert.deepEqual(state.feedback.games.map(game => game.appid), picked);
  assert.equal(state.catalog_release.id, released);
  assert.equal(ok(await expanded.request('/api/activity-anchors')).games.length, 10);
  const expandedFile = files(root, thirteen.attempt_id).journal;
  const forged = { ...state, catalog_release: read(older.journal).catalog_release };
  write(expandedFile, forged);
  const denied = await expanded.request('/api/recommendations');
  assert.equal(denied.status, 401);
  assert.equal(denied.body.code, 'catalog_release_fingerprint_changed');
  assert.deepEqual(read(expandedFile), forged);
});

test('mutated exposure membership, card order, identity or seal fail without writing files', async t => {
  const f = await fixture(t), c = client(f.origin), result = await allLike(c);
  const { journal, snapshot } = files(f.root, result.attempt_id), saved = read(journal);
  const checkpoint = readFileSync(snapshot, 'utf8');
  const corruptions = [
    ['reorder exposures', state => state.exposed_appids.reverse()],
    ['add', state => state.exposed_appids.push(692890)],
    ['remove', state => state.exposed_appids.pop()],
    ['replace', state => { state.exposed_appids[0] = 692890; }],
    ['duplicate', state => { state.exposed_appids[1] = state.exposed_appids[0]; }],
    ['card order', state => state.result_integrity.card_appids.main.reverse()],
    ['count', state => { state.supported_count++; }],
    ['seal', state => { state.result_integrity.sha256 = '0'.repeat(64); }],
    ['missing seal', state => { delete state.result_integrity; }],
    ['pretend legacy', state => { delete state.result_contract; delete state.result_integrity; }],
  ];
  for (const [label, corrupt] of corruptions) {
    const state = structuredClone(saved);
    corrupt(state);
    assert.notDeepEqual(state, saved, label);
    write(journal, state);
    const before = readFileSync(journal, 'utf8');
    await expectChanged(c.request('/api/recommendations'));
    await expectChanged(seen(c, result));
    await expectChanged(submit(c, result));
    assert.equal(readFileSync(journal, 'utf8'), before, label);
    assert.equal(readFileSync(snapshot, 'utf8'), checkpoint, label);
  }
  const wrongResultId = randomUUID();
  write(journal, { ...saved, result_id: wrongResultId });
  await expectChanged(c.request('/api/session'));
  await expectChanged(submit(c, result, [], { result_id: wrongResultId }));
  write(journal, saved);
  assert.deepEqual(await getResult(c), result);
});

test('replay evidence changes are detected even while card statuses and exposures match', async t => {
  const f = await fixture(t), c = client(f.origin), result = await allLike(c);
  const { journal } = files(f.root, result.attempt_id);
  const saved = read(journal), state = structuredClone(saved);
  const presented = state.events.find(e => e.type === 'present' && e.task.key === 'experience:E_REALTIME@1');
  const preference = state.events.find(e => e.type === 'answer' && e.id === presented?.id);
  assert.equal(preference?.value, 'like');
  preference.value = 'neutral';
  const readAsPending = async row => {
    const draft = { ...row, phase: 'questions' };
    delete draft.result_integrity;
    return (await f.sessions.restore(draft)).planner.report();
  };
  const before = await readAsPending(saved), after = await readAsPending(state);
  assert.deepEqual(after.games.map(g => [g.appid, g.status]), before.games.map(g => [g.appid, g.status]));
  assert.notDeepEqual(after.games.map(g => g.positive), before.games.map(g => g.positive));
  write(journal, state);
  await expectChanged(c.request('/api/session'));
  await expectChanged(submit(c, result));
  assert.deepEqual(read(journal), state);
});

test('legacy normal results require original checkpoint and a corroborated result identity', async t => {
  const f = await fixture(t), c = client(f.origin), result = await allLike(c);
  ok(await seen(c, result));
  const { journal, snapshot } = files(f.root, result.attempt_id), saved = read(journal), checkpoint = read(snapshot);
  delete saved.result_contract;
  delete saved.result_integrity;
  delete saved.catalog_release;
  delete checkpoint.web_result;
  delete checkpoint.catalog.release;
  write(journal, saved);
  write(snapshot, checkpoint);
  const original = readFileSync(journal, 'utf8'), originalCheckpoint = readFileSync(snapshot, 'utf8');
  assert.deepEqual(await getResult(c), result);
  assert.equal(readFileSync(journal, 'utf8'), original);
  assert.equal(readFileSync(snapshot, 'utf8'), originalCheckpoint);

  const noMetrics = { ...saved, analytics: { ...saved.analytics, events: saved.analytics.events.slice(0, 1) } };
  for (const state of [noMetrics, { ...saved, result_id: randomUUID() }, { ...saved, exposed_appids: [...saved.exposed_appids].reverse() }]) {
    write(journal, state);
    await expectChanged(c.request('/api/session'));
    assert.deepEqual(read(journal), state);
  }
  write(journal, saved);
  const changed = structuredClone(checkpoint);
  changed.recommendation.games[0].positive.push({ kind: 'unconfirmed fixture evidence' });
  write(snapshot, changed);
  await expectChanged(c.request('/api/session'));
  assert.deepEqual(read(snapshot), changed);
  write(snapshot, checkpoint);
  renameSync(snapshot, snapshot + '.synthetic-backup');
  await expectChanged(c.request('/api/session'));
  await expectChanged(submit(c, result));
  renameSync(snapshot + '.synthetic-backup', snapshot);
  assert.equal(readFileSync(journal, 'utf8'), original);
  assert.deepEqual(await getResult(c), result);
  assert(ok(await submit(c, result)).receipt);
  assert.equal(readFileSync(snapshot, 'utf8'), originalCheckpoint);
});

test('timestamp-derived historical IDs can reuse a corroborated original delivery', async t => {
  const f = await fixture(t), c = client(f.origin), result = await allLike(c);
  const { journal, snapshot } = files(f.root, result.attempt_id), saved = read(journal), old = read(snapshot);
  delete saved.result_contract;
  delete saved.result_integrity;
  delete saved.result_id;
  delete old.web_result;
  write(journal, saved);
  write(snapshot, old);
  const derived = createHash('sha256').update(saved.id + ':' + saved.results_delivered_at).digest('hex');
  assert.deepEqual(await getResult(c), { ...result, result_id: derived });
  const timestampDrift = { ...saved, results_delivered_at: new Date(Date.parse(saved.results_delivered_at) + 1000).toISOString() };
  write(journal, timestampDrift);
  await expectChanged(c.request('/api/session'));
});

test('older scope results retain the web-result-scope digest and feedback rules', async t => {
  const f = await fixture(t), c = client(f.origin);
  let v = ok(await c.request('/api/session', { anchors: [{ appid: 2379780, owned: 'yes', played: 'unknown', source: 'self_report' }] }), 201);
  v = await answer(c, v, 'more');
  const body = { attempt_id: v.attempt_id, revision: v.revision, registry_fingerprint: v.scope_controls.registry_fingerprint,
    action: 'apply', group_key: 'cards@1' };
  const preview = ok(await c.request('/api/activity-scope/preview', body));
  v = ok(await c.request('/api/activity-scope', { ...body, preview_id: preview.preview_id })).session;
  const result = ok(await c.request('/api/recommendations', { revision: v.revision }));
  const { journal } = files(f.root, result.attempt_id);
  const saved = read(journal);
  delete saved.result_contract;
  delete saved.result_integrity;
  assert.equal(saved.result_scope.schema_version, 'web-result-scope/1');
  write(journal, saved);
  assert.deepEqual(await getResult(c), result);
  write(journal, { ...saved, result_scope: { ...saved.result_scope, recommendation_sha256: '0'.repeat(64) } });
  await expectChanged(c.request('/api/session'));
  write(journal, saved);
  assert(ok(await submit(c, result)).receipt);
});
