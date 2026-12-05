import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { calculateActivityScope } from '../../activity-discovery.mjs';
import { loadActivityGroups } from '../../activity-groups.mjs';
import { slotKey } from '../../experience-questions.mjs';
import { createPilot, pilotSnapshot } from '../../user-test/session.mjs';
import { atomicJSON } from '../../user-test/storage.mjs';
import { aggregate } from '../analytics.mjs';
import { createWebServer, COOKIE } from '../server.mjs';
import { WebSessions } from '../service.mjs';

const previewPath = '/api/activity-scope/preview';
const applyPath = '/api/activity-scope';
const anchor = appid => ({ appid, owned: 'yes', played: 'unknown', source: 'self_report' });
const appids = games => games.map(game => game.appid);

async function fixture(t, options = {}) {
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'rogue-scope-synthetic-'));
  // Preserve the historical explicit-scope contract. N intersection is tested separately.
  const sessions = new WebSessions({ root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1', activityScopeTesting: true, candidatePolicy: null, ...options });
  const server = createWebServer({ sessions });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = 'http://localhost:' + server.address().port;
  const client = (credential = '') => {
    const request = async (path, body, method = body === undefined ? 'GET' : 'POST', headers = {}) => {
      const response = await fetch(base + path, { method, headers: { Origin: base, 'Content-Type': 'application/json',
        'X-Recommend-Request': '1', cookie: COOKIE + '=' + credential, ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const cookie = response.headers.get('set-cookie')?.split(';', 1)[0];
      if (cookie?.startsWith(COOKIE + '=')) credential = cookie.slice(COOKIE.length + 1);
      return { status: response.status, body: await response.json() };
    };
    return { request, credential: () => credential };
  };
  return { root, sessions, client };
}

async function start(client, appid) {
  const response = await client.request('/api/session', appid ? { anchors: [anchor(appid)] } : {});
  assert.equal(response.status, 201, response.body.error);
  return response.body;
}
const answer = (client, view, value) => client.request('/api/answers', { revision: view.revision, question_id: view.question.id, value });
const input = (state, group_key) => ({ attempt_id: state.attempt_id, revision: state.revision, group_key,
  registry_fingerprint: state.activity_setup?.registry_fingerprint ?? '0'.repeat(64) });
const confirmation = (request, preview_id) => ({ ...request, action: 'apply', preview_id });
const stored = (fixture, client) => fixture.sessions.read(client.credential());
const journal = (fixture, state) => readFileSync(join(fixture.root, state.id, 'web-state.json'));
const events = state => state.events.filter(event => event.type === 'scope_applied');
const timeline = state => state.events.filter(event => ['scope_applied', 'scope_revoked', 'game_restored', 'restore_revoked'].includes(event.type));

async function propose(f, client, action, target) {
  const request = { ...input(stored(f, client)), action };
  if (typeof target === 'string') request.group_key = target;
  else { delete request.group_key; request.appid = target; }
  const response = await client.request(previewPath, request);
  assert.equal(response.status, 200, action + ' ' + target + ' ' + response.body.error);
  return { preview: response.body, request: { ...request, preview_id: response.body.preview_id } };
}

async function change(f, client, action, target) {
  const { preview, request } = await propose(f, client, action, target);
  const response = await client.request(applyPath, request);
  assert.equal(response.status, 200, response.body.error);
  assert.deepEqual(response.body.scope, preview.scope);
  assert.equal(response.body.session.question?.id ?? null, preview.question_plan.next_question?.id ?? null);
  return { preview, request, applied: response.body };
}

const shown = state => state.events.find(event => event.type === 'present' && event.id === state.current);
const edit = (client, view, id, value) => client.request('/api/answers', { revision: view.revision, question_id: id, value }, 'PATCH');
const verdict = (pilot, appid) => pilot.planner.report().games.find(game => game.appid === appid).status;
const resultPath = '/api/recommendations';
const finalize = (client, view) => client.request(resultPath, { revision: view.revision });
const acknowledge = (client, view) => client.request(resultPath + '/viewed', { result_id: view.result_id });
const feedback = (view, games = []) => ({ revision: view.revision, result_id: view.result_id,
  submission_id: 'synthetic-scope-result-feedback', games, service: {} });
const resultCards = view => Object.fromEntries(Object.entries(view.results).map(([key, games]) => [key, appids(games)]));
const checkpoint = (f, c) => JSON.parse(readFileSync(join(f.root, stored(f, c).id, 'session.json'), 'utf8'));
const statistics = f => aggregate({ root: f.sessions.analytics.root, environment: 'synthetic' }).totals;

// Place a real planner candidate on screen to reach a specific edge case
// without using the entire question budget on unrelated questions.
async function showCandidate(f, client, key) {
  const state = stored(f, client);
  state.events = state.events.filter(event => event.id !== state.current);
  const pilot = await f.sessions.restore(state);
  const task = pilot.planner.plan().candidates.find(task => task.key === key || task.question.appid === key);
  assert(task, 'Missing valid candidate: ' + key);
  f.sessions.present(state, pilot, task, 0);
  atomicJSON(join(f.root, state.id), 'web-state.json', state);
  return f.sessions.view(state, pilot);
}

async function seedMixedResult(f, client) {
  const initial = await start(client, 266510);
  assert.equal((await answer(client, initial, 'more')).status, 200);
  let view;
  for (const [key, value] of [
    ['experience:E_REALTIME@1', 'like'], ['experience:E_MANUAL@2', 'like'], ['experience:E_TURN@1', 'like'],
    ['experience:E_AUTO_MOVE@2', 'avoid'], ...[590380, 646570, 2379780, 266510, 250900, 1942280].map(appid => [appid, 'like']),
  ]) {
    const response = await answer(client, await showCandidate(f, client, key), value);
    assert.equal(response.status, 200, response.body.error);
    view = response.body;
  }
  assert.equal(view.phase, 'questions');
  return view;
}

test('4-D: 권한 있는 질문 뷰만 검수 그룹·관심·복구 상태를 표시용 데이터로 받는다', async t => {
  const f = await fixture(t), c = f.client();
  const ordinary = f.client();
  assert.equal((await start(ordinary)).scope_controls, undefined);
  const disabled = await fixture(t, { activityScopeTesting: false });
  const publicClient = disabled.client();
  const publicView = await start(publicClient, 266510);
  assert.equal(publicView.scope_controls, undefined);
  assert.equal(publicView.activity_scope, undefined);
  assert.equal((await publicClient.request(previewPath, input(stored(disabled, publicClient), 'cards@1'))).status, 404);
  assert.equal((await publicClient.request('/api/session?activityScopeTesting=true')).status, 400);
  assert.equal((await publicClient.request('/api/session', { activityScopeTesting: true })).status, 400);

  const initial = await start(c, 266510);
  assert.deepEqual(initial.scope_controls.anchor, { appid: 266510, name: 'Hand of Fate' });
  assert.deepEqual(initial.scope_controls.groups.map(group => [group.key, appids(group.members)]),
    [['cards@1', [266510, 646570, 2379780]], ['realtime_combat@1', [250900, 266510, 881100]]]);
  assert(initial.scope_controls.groups.every(group => group.scope.length && group.summary.length && !group.active && !group.interested));
  assert(!JSON.stringify(initial).includes('evidence_ref'));
  assert.equal(initial.scope_controls.registry_fingerprint, stored(f, c).activity_setup.registry_fingerprint);
  assert.equal((await c.request(previewPath, { ...input(stored(f, c), 'cards@1'), attempt_id: publicView.attempt_id })).status, 409);
  assert.equal((await c.request(previewPath, input(stored(f, c), 'positions@1'))).status, 403);
  const interested = await answer(c, initial, 'more');
  assert.equal(interested.body.scope_controls.groups[0].interested, true);
  const scoped = await change(f, c, 'apply', 'cards@1');
  assert.equal(scoped.applied.session.scope_controls.groups[0].active, true);
  const restored = await change(f, c, 'restore_game', 266510);
  const result = await finalize(c, restored.applied.session);
  assert.equal(result.status, 200);
  assert.equal(result.body.scope_controls, undefined);
  assert.deepEqual(result.body.hidden_summary.group_titles, [{ key: 'cards@1', title: initial.scope_controls.groups[0].title }]);
  assert.deepEqual(result.body.hidden_summary.restored_games, [initial.scope_controls.anchor]);
  assert.equal(result.body.hidden_summary.visible_count, 8);
});

test('A, D: 위치 전술 그룹의 회원만 미리 계산하며 미리보기 도중 시도와 질문 예산은 그대로다', async t => {
  const f = await fixture(t), c = f.client(), view = await start(c, 590380);
  const state = stored(f, c), bytes = journal(f, state);
  const snapshot = pilotSnapshot(await f.sessions.restore(state));
  const req = input(state, 'positions@1');
  const preview = await c.request(previewPath, req);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.revision, view.revision);
  assert.equal(preview.body.reviewed_feature_version, 2);
  assert.equal(preview.body.registry_fingerprint, req.registry_fingerprint);
  assert.deepEqual({ key: preview.body.group.key, version: preview.body.group.version }, { key: 'positions@1', version: 1 });
  const scope = preview.body.scope;
  assert.deepEqual(scope.hidden_games, [
    { appid: 262060, name: 'Darkest Dungeon', excluded_by: ['positions@1'], interested_in: [] },
    { appid: 590380, name: 'Into the Breach', excluded_by: ['positions@1'], interested_in: [] },
  ]);
  assert.equal(scope.remaining_count, 8);
  assert(appids(scope.remaining_games).includes(646570));
  assert.equal(scope.anchor_excluded, true);
  assert.deepEqual(await c.request(previewPath, req), preview);
  assert.deepEqual(journal(f, state), bytes);
  assert.deepEqual((await c.request('/api/session')).body, view);
  assert.deepEqual(pilotSnapshot(await f.sessions.restore(stored(f, c))), snapshot);
  assert.deepEqual(events(stored(f, c)), []);
  const applied = await c.request(applyPath, confirmation(req, preview.body.preview_id));
  assert.equal(applied.status, 200);
  assert.equal(applied.body.revision, view.revision + 1);
  assert.deepEqual(applied.body.scope, scope);
  const appliedEvents = events(stored(f, c));
  assert(Number.isFinite(Date.parse(appliedEvents[0]?.at)));
  assert.deepEqual(appliedEvents, [{
    type: 'scope_applied', source: 'explicit_activity_scope', scope_policy: 'exclude_verified_activity_groups/1',
    attempt_id: req.attempt_id, from_revision: req.revision, group_key: req.group_key, group_version: 1,
    registry_fingerprint: req.registry_fingerprint, preview_id: preview.body.preview_id, at: appliedEvents[0].at,
  }]);
});

test('B: 여러 그룹의 합집합, 모든 제외 이유, 결정론적 계산과 복구용 입력을 지원한다', async () => {
  const pilot = await createPilot({ synthetic: true });
  const registry = loadActivityGroups({ bank: pilot.input.bank, features: pilot.features, featureInput: pilot.featureInput });
  const keys = ['realtime_combat@1', 'cards@1'];
  const scopes = excludedGroupKeys => calculateActivityScope({ registry, excludedGroupKeys, interestedGroupKeys: ['cards@1'] });
  const scope = scopes(keys);
  assert.deepEqual(scopes([keys[1], keys[0], keys[1]]), scope);
  assert.deepEqual(appids(scope.hidden_games), [250900, 266510, 646570, 881100, 2379780]);
  const handOfFate = { appid: 266510, excluded_by: ['cards@1', 'realtime_combat@1'], interested_in: ['cards@1'] };
  assert.deepEqual(scope.hidden_games.find(game => game.appid === 266510), handOfFate);
  const restored = calculateActivityScope({ registry, excludedGroupKeys: keys, interestedGroupKeys: ['cards@1'], restoredAppids: [266510] });
  assert.deepEqual(restored.restored_games, [handOfFate]);
  assert(!appids(restored.hidden_games).includes(266510));
  assert(restored.remaining_appids.includes(266510));
  assert.throws(() => scopes(['unreviewed@1']), /Unknown activity group/);
});

test('B, C: 카드 선호와 실시간 전투 제외의 중첩을 설명하고 직접 core 응답을 유지한다', async t => {
  const f = await fixture(t), c = f.client();
  let view = await start(c, 266510);
  assert.equal(view.question.kind, 'activity_group');
  let response = await answer(c, view, 'more');
  assert.equal(response.status, 200);
  view = response.body;
  while (view.phase === 'questions' && view.question.kind !== 'core_experience') {
    response = await answer(c, view, view.question.options[0].value);
    assert.equal(response.status, 200);
    view = response.body;
  }
  assert.equal(view.question?.kind, 'core_experience');
  assert.equal((await answer(c, view, 'like')).status, 200);
  const before = stored(f, c);
  const baseline = pilotSnapshot(await f.sessions.restore(before));
  assert.equal(baseline.activity_discovery.group_key, 'cards@1');
  assert.equal(baseline.activity_discovery.response, 'more');
  assert(baseline.raw_inputs.some(row => row.target === view.question.id && row.raw === 'like'));
  const realtime = input(before, 'realtime_combat@1');
  const preview = await c.request(previewPath, realtime);
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body.interest_overlap_appids, [266510]);
  assert.deepEqual(preview.body.scope.hidden_games.find(game => game.appid === 266510), {
    appid: 266510, name: 'Hand of Fate', excluded_by: ['realtime_combat@1'], interested_in: ['cards@1'],
  });
  assert.equal((await c.request(applyPath, confirmation(realtime, preview.body.preview_id))).status, 200);
  const cards = input(stored(f, c), 'cards@1');
  const second = await c.request(previewPath, cards);
  assert.equal(second.status, 200);
  assert.deepEqual(second.body.existing_exclusion_overlap_appids, [266510]);
  assert.deepEqual(second.body.newly_hidden_appids, [646570, 2379780]);
  assert.equal(second.body.scope.hidden_games.length, 5);
  assert.deepEqual(second.body.scope.hidden_games.filter(game => game.appid === 266510).map(game => game.excluded_by),
    [['cards@1', 'realtime_combat@1']]);
  const applied = await c.request(applyPath, confirmation(cards, second.body.preview_id));
  assert.equal(applied.status, 200);
  assert.deepEqual(applied.body.scope, second.body.scope);
  const after = stored(f, c);
  assert.deepEqual(after.events.slice(0, -2), before.events);
  assert.deepEqual(pilotSnapshot(await f.sessions.restore(after)), baseline);
});

test('E: 권한, 시도, 그룹 버전, 지문과 현재 revision을 검증한다', async t => {
  const f = await fixture(t), c = f.client();
  const view = await start(c, 590380);
  const state = stored(f, c), req = input(state, 'positions@1');
  assert.equal((await f.client().request(previewPath, req)).status, 401);
  assert.equal((await c.request(previewPath, req, 'POST', { Origin: 'http://example.invalid' })).status, 403);
  assert.equal((await c.request(previewPath, { ...req, group_key: 'cards@1' })).status, 403);
  assert.equal((await c.request(previewPath, { ...req, group_key: 'positions@2' })).status, 403);
  assert.equal((await c.request(previewPath, { ...req, appids: [646570] })).status, 400);
  assert.equal((await c.request(previewPath, { ...req, attempt_id: randomUUID() })).body.code, 'activity_scope_stale');
  assert.equal((await c.request(previewPath, { ...req, registry_fingerprint: '0'.repeat(64) })).body.code, 'activity_scope_stale');
  const preview = await c.request(previewPath, req);
  assert.equal(preview.status, 200);
  const apply = confirmation(req, preview.body.preview_id);
  assert.equal((await c.request(applyPath, { ...apply, group_key: 'turncombat@1' })).body.code, 'activity_scope_stale');
  assert.equal((await c.request(applyPath, { ...apply, action: 'restore' })).status, 400);
  assert.equal((await answer(c, view, 'not_now')).status, 200);
  assert.deepEqual(events(stored(f, c)), []);
  const stale = await c.request(applyPath, apply);
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'activity_scope_stale');
  const refreshed = await c.request(previewPath, input(stored(f, c), req.group_key));
  assert.equal(refreshed.status, 200);
  assert.notEqual(refreshed.body.preview_id, preview.body.preview_id);
  assert.deepEqual(refreshed.body.interest_overlap_appids, []);
  assert.equal((await c.request('/api/recommendations', { revision: refreshed.body.revision })).status, 200);
  assert.equal((await c.request(applyPath, confirmation(input(stored(f, c), req.group_key), refreshed.body.preview_id))).status, 409);
});

test('F: 저장 실패 후 재시도, 같은 요청의 멱등성, 다른 탭 간 충돌을 보장한다', async t => {
  let fail = false, scopeWrites = 0;
  const f = await fixture(t, { save(directory, name, value) {
    if (events(value).length) {
      if (fail) throw new Error('synthetic disk failure');
      scopeWrites++;
    }
    atomicJSON(directory, name, value);
  } });
  const c = f.client();
  await start(c, 266510);
  const tab = f.client(c.credential());
  const state = stored(f, c), bytes = journal(f, state);
  const cards = input(state, 'cards@1'), combat = input(state, 'realtime_combat@1');
  const p1 = await c.request(previewPath, cards), p2 = await tab.request(previewPath, combat);
  assert.equal(p1.status, 200);
  assert.equal(p2.status, 200);
  const a1 = confirmation(cards, p1.body.preview_id), a2 = confirmation(combat, p2.body.preview_id);
  fail = true;
  assert.equal((await c.request(applyPath, a1)).status, 503);
  assert.deepEqual(journal(f, state), bytes);
  fail = false;
  const attempts = await Promise.all([c.request(applyPath, a1), tab.request(applyPath, a2)]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 409]);
  assert.equal(attempts.find(response => response.status === 409).body.code, 'activity_scope_stale');
  const winner = attempts.findIndex(response => response.status === 200);
  const repeated = await Promise.all([c.request(applyPath, [a1, a2][winner]), tab.request(applyPath, [a1, a2][winner])]);
  assert.deepEqual(repeated, [attempts[winner], attempts[winner]]);
  assert.equal(scopeWrites, 1);
  assert.equal(events(stored(f, c)).length, 1);
  assert.equal(stored(f, c).revision, state.revision + 1);
});

test('G: 재시작 후 같은 범위를 복원하고, 미사용 미리보기와 변조된 버전·지문을 거부한다', async t => {
  const f = await fixture(t), c = f.client();
  await start(c, 590380);
  const req = input(stored(f, c), 'positions@1'), preview = await c.request(previewPath, req);
  assert.equal(preview.status, 200);
  const apply = confirmation(req, preview.body.preview_id), applied = await c.request(applyPath, apply);
  assert.equal(applied.status, 200);
  const state = stored(f, c), next = input(state, 'turncombat@1');
  const unused = await c.request(previewPath, next);
  assert.equal(unused.status, 200);
  const restarted = await fixture(t, { root: f.root }), restored = restarted.client(c.credential());
  assert.deepEqual(await restored.request(applyPath, apply), applied);
  const replayed = await restarted.sessions.restore(stored(restarted, restored));
  assert.deepEqual(replayed.activity.describeScope(replayed.activityScope), preview.body.scope);
  assert.equal((await restored.request(applyPath, confirmation(next, unused.body.preview_id))).body.code, 'activity_scope_stale');
  const repreview = await restored.request(previewPath, next);
  assert.deepEqual(repreview.body.scope, unused.body.scope);
  assert.notEqual(repreview.body.preview_id, unused.body.preview_id);
  for (const tamper of [
    changed => { changed.activity_setup.registry_fingerprint = '0'.repeat(64); },
    changed => { events(changed)[0].registry_fingerprint = '0'.repeat(64); },
    changed => { events(changed)[0].group_version = 2; },
  ]) {
    const changed = structuredClone(state);
    tamper(changed);
    atomicJSON(join(f.root, state.id), 'web-state.json', changed);
    const denied = await restored.request(previewPath, next);
    assert.equal(denied.status, 401);
    assert.equal(denied.body.code, 'activity_setup_changed');
  }
});

test('H: 기본 비활성, 유효한 결과 전 피드백 차단, 새 시도 및 기존 피드백의 독립성을 확인한다', async t => {
  assert.throws(() => new WebSessions({ activityScopeTesting: true }), /explicitly opted-in synthetic/);
  const f = await fixture(t), c = f.client();
  const disabled = await fixture(t, { root: f.root, activityScopeTesting: false });
  const normal = disabled.client();
  const normalView = await start(normal, 590380), normalReq = input(stored(disabled, normal), 'positions@1');
  assert.equal((await normal.request(previewPath, normalReq)).status, 404);
  assert.equal((await normal.request(applyPath, confirmation(normalReq, '0'.repeat(64)))).status, 404);
  assert.equal((await normal.request('/api/session', { activityScopeTesting: true })).status, 400);
  const result = await normal.request('/api/recommendations', { revision: normalView.revision });
  assert.equal(result.body.phase, 'results');
  const submit = revision => ({ revision, submission_id: 'synthetic-scope-check-1234', games: [], service: {} });
  const feedback = await normal.request('/api/feedback', submit(result.body.revision));
  assert.equal(feedback.body.phase, 'complete');
  assert.equal(feedback.body.holdout_overlap, 'not_checked');

  const noAnchor = f.client();
  await start(noAnchor);
  assert.equal((await noAnchor.request(previewPath, input(stored(f, noAnchor), 'positions@1'))).status, 403);
  await start(c, 590380);
  const req = input(stored(f, c), 'positions@1');
  const preview = await c.request(previewPath, req);
  assert.equal(preview.status, 200);
  const applied = await c.request(applyPath, confirmation(req, preview.body.preview_id));
  assert.equal(applied.status, 200);
  const { revision } = applied.body;
  const scopeState = stored(f, c), bytes = journal(f, scopeState);
  assert.deepEqual((await c.request('/api/session')).body, applied.body.session);
  const disabledClient = disabled.client(c.credential());
  for (const call of [
    ['/api/recommendations', { revision }], ['/api/recommendations/viewed', { result_id: 'unfiltered' }],
    ['/api/feedback', submit(revision)],
  ]) {
    const response = await disabledClient.request(...call);
    assert.equal(response.status, 409, call[0]);
    assert.equal(response.body.code, 'activity_scope_paused');
  }
  assert.equal((await c.request('/api/feedback', submit(revision))).status, 400);
  assert.equal((await acknowledge(c, { result_id: 'unfiltered' })).status, 400);
  assert.equal((await disabledClient.request('/api/question')).body.code, 'activity_scope_paused');
  assert.equal((await answer(disabledClient, applied.body.session, null)).body.code, 'activity_scope_paused');
  assert.deepEqual(journal(f, scopeState), bytes);
  const independent = await c.request('/api/session/handoff', { revision, attempt_id: req.attempt_id, start_id: randomUUID() });
  assert.equal(independent.status, 201);
  assert.notEqual(independent.body.attempt_id, req.attempt_id);
  assert.notEqual(independent.body.question.kind, 'activity_group');
  assert.deepEqual(events(stored(f, c)), []);
  assert.equal(stored(f, c).activity_setup, undefined);
});

test('4-B A–C, G: 복구 예외와 그룹 철회는 독립적이며 기존 core avoid는 보존된다', async t => {
  const f = await fixture(t), c = f.client(), initial = await start(c, 266510);
  assert.equal((await answer(c, initial, 'more')).status, 200);
  const direct = await showCandidate(f, c, 266510);
  assert.equal((await answer(c, direct, 'avoid')).status, 200);
  const before = pilotSnapshot(await f.sessions.restore(stored(f, c)));
  assert.equal(verdict(await f.sessions.restore(stored(f, c)), 266510), 'conflict');
  await change(f, c, 'apply', 'cards@1');
  const combat = await change(f, c, 'apply', 'realtime_combat@1');
  assert.deepEqual(combat.preview.before_scope.hidden_games.find(game => game.appid === 266510).excluded_by, ['cards@1']);
  assert.deepEqual(combat.applied.scope.hidden_games.find(game => game.appid === 266510).excluded_by, ['cards@1', 'realtime_combat@1']);
  const restore = await change(f, c, 'restore_game', 266510);
  assert.deepEqual(appids(restore.preview.newly_visible_games), [266510]);
  assert.deepEqual(restore.applied.scope.active_exclusion_keys, ['cards@1', 'realtime_combat@1']);
  assert.deepEqual(restore.applied.scope.restored_appids, [266510]);
  assert.deepEqual(restore.applied.scope.restored_games[0].excluded_by, ['cards@1', 'realtime_combat@1']);
  assert(!restore.preview.question_plan.candidates.some(task => task.key.startsWith('core:266510:')));
  assert.deepEqual((await c.request(applyPath, restore.request)).body, restore.applied);
  const restored = await f.sessions.restore(stored(f, c));
  assert.equal(verdict(restored, 266510), 'conflict');
  assert.deepEqual(pilotSnapshot(restored).recommendation, before.recommendation);
  assert.deepEqual(pilotSnapshot(restored).raw_inputs, before.raw_inputs);
  const removed = await change(f, c, 'remove_restore', 266510);
  assert.deepEqual(removed.preview.newly_hidden_appids, [266510]);
  assert.deepEqual(removed.applied.scope.restored_appids, []);
  const revoked = await change(f, c, 'revoke_group', 'cards@1');
  assert.deepEqual(appids(revoked.preview.newly_visible_games), [646570, 2379780]);
  assert.deepEqual(revoked.preview.still_hidden_games.find(game => game.appid === 266510).excluded_by, ['realtime_combat@1']);
  assert.deepEqual((await c.request(applyPath, revoked.request)).body, revoked.applied);
  const reopened = await change(f, c, 'revoke_group', 'realtime_combat@1');
  assert.deepEqual(reopened.applied.scope.hidden_games, []);
  assert.equal((await c.request('/api/feedback', feedback(reopened.applied.session))).status, 400);
  assert.deepEqual(timeline(stored(f, c)).map(event => event.type),
    ['scope_applied', 'scope_applied', 'game_restored', 'restore_revoked', 'scope_revoked', 'scope_revoked']);
});

test('4-B D: 카드 제외 뒤에도 공유 E_TURN의 미응답 노출과 이미 받은 응답이 유지된다', async t => {
  const f = await fixture(t), c = f.client(), initial = await start(c, 266510);
  assert.equal((await answer(c, initial, 'more')).status, 200);
  const pending = await showCandidate(f, c, 'experience:E_TURN@1');
  const { applied } = await change(f, c, 'apply', 'cards@1');
  assert.equal(applied.session.question.id, pending.question.id);
  assert.equal(applied.session.questions_presented, pending.questions_presented);
  assert.equal((await answer(c, applied.session, 'like')).status, 200);
  await change(f, c, 'apply', 'realtime_combat@1');
  const state = stored(f, c), pilot = await f.sessions.restore(state);
  const plan = pilot.planner.plan();
  assert.equal(state.events.filter(event => event.task?.key === 'experience:E_TURN@1').length, 1);
  assert.deepEqual(pilotSnapshot(pilot).raw_inputs.map(row => [row.target, row.raw]), [[pending.question.id, 'like']]);
  assert(!plan.candidates.some(task => task.key === 'experience:E_TURN@1'));
  const hidden = new Set(appids(pilot.activityScope.hidden_games));
  assert(plan.uncertainty_policy.paths.every(path => !hidden.has(path.appid)));
  assert(plan.remaining_blockers.every(gap => !hidden.has(gap.appid)));
  assert(plan.candidates.every(task => !(task.question.bindings ?? []).some(binding => hidden.has(binding.appid))));
});

test('4-B E: 제외로 폐기된 미응답 core는 빈 응답으로 저장되지 않고 다시 물을 수 있다', async t => {
  const f = await fixture(t), c = f.client(), initial = await start(c, 266510);
  assert.equal((await answer(c, initial, 'more')).status, 200);
  const pending = await showCandidate(f, c, 2379780);
  const before = stored(f, c), bytes = journal(f, before);
  const proposal = await propose(f, c, 'apply', 'cards@1');
  assert.notEqual(proposal.preview.question_plan.next_question?.id, pending.question.id);
  assert.deepEqual(journal(f, before), bytes);
  const response = await c.request(applyPath, proposal.request);
  assert.equal(response.status, 200);
  const state = stored(f, c), pilot = await f.sessions.restore(state);
  assert(!state.events.some(event => event.id === pending.question.id));
  assert.deepEqual(pilotSnapshot(pilot).raw_inputs, []);
  assert(!pilot.planner.plan().candidates.some(task => task.question.appid === 2379780));
  const restored = await change(f, c, 'restore_game', 2379780);
  assert(restored.preview.question_plan.candidates.some(task => task.key.startsWith('core:2379780:')));
  const beforeRestore = await f.sessions.restore(stored(f, c));
  assert.equal(verdict(beforeRestore, 2379780), verdict(pilot, 2379780));
});

test('4-B F: E_ORIENTATION 일부 응답을 보존하고 복구 후 남은 대상에 노출 예산을 재사용한다', async t => {
  const f = await fixture(t), c = f.client(), initial = await start(c, 646570);
  assert.equal((await answer(c, initial, 'unknown')).status, 200);
  const orientation = await showCandidate(f, c, 'experience:E_ORIENTATION@1');
  const second = await answer(c, orientation, 'neutral');
  assert.equal(second.status, 200);
  assert.equal(second.body.questions_presented, orientation.questions_presented);
  assert.equal(slotKey(shown(stored(f, c)).task.question.targets[1]), 'Q04/Q04_b');
  const firstScope = await change(f, c, 'apply', 'cards@1');
  assert.equal(firstScope.applied.session.question.id, second.body.question.id);
  const both = await change(f, c, 'apply', 'turncombat@1');
  assert.notEqual(both.applied.session.question?.id, second.body.question.id);
  const restricted = stored(f, c), pilot = await f.sessions.restore(restricted);
  assert.equal(restricted.events.filter(event => event.task?.key === 'experience:E_ORIENTATION@1').length, 1);
  assert(!restricted.events.some(row => row.id === second.body.question.id));
  assert.deepEqual(pilotSnapshot(pilot).raw_inputs.map(row => row.raw), ['neutral']);
  assert(!pilot.planner.plan().candidates.some(task => task.key === 'experience:E_ORIENTATION@1'));
  const restored = await change(f, c, 'restore_game', 646570);
  assert.deepEqual(restored.preview.question_plan.candidates.find(task => task.key === 'experience:E_ORIENTATION@1')?.targets, ['Q04/Q04_b']);
  const secondFacet = await showCandidate(f, c, 'experience:E_ORIENTATION@1');
  assert.equal(slotKey(shown(stored(f, c)).task.question.targets[0]), 'Q04/Q04_b');
  assert(secondFacet.questions_presented <= restored.applied.session.questions_presented);
  const completed = await answer(c, secondFacet, 'like');
  assert.equal(completed.status, 200);
  const replayed = await f.sessions.restore(stored(f, c));
  assert.deepEqual(pilotSnapshot(replayed).raw_inputs.map(row => row.raw), ['neutral', 'like']);
  assert.equal(replayed.planner.history.filter(row => row.event === 'presented' && row.key === 'experience:E_ORIENTATION@1').length, 1);
});

test('4-B H: 일반 응답과 활동 응답을 정정해도 독립 범위 이벤트를 순서대로 재생한다', async t => {
  const f = await fixture(t), c = f.client(), introduction = await start(c, 266510);
  assert.equal((await answer(c, introduction, 'more')).status, 200);
  await change(f, c, 'apply', 'cards@1');
  const shared = await showCandidate(f, c, 'experience:E_TURN@1');
  assert.equal((await answer(c, shared, 'like')).status, 200);
  await change(f, c, 'restore_game', 2379780);
  const combat = await change(f, c, 'apply', 'realtime_combat@1');
  const later = await answer(c, combat.applied.session, 'neutral');
  assert.equal(later.status, 200);
  const scopeHistory = timeline(stored(f, c));
  const edited = await edit(c, later.body, shared.question.id, 'avoid');
  assert.equal(edited.status, 200, edited.body.error);
  let state = stored(f, c);
  assert.deepEqual(timeline(state), scopeHistory);
  assert.deepEqual(state.events.filter(event => ['scope_applied', 'game_restored', 'answer', 'edit'].includes(event.type))
    .map(event => event.value ?? event.type), ['scope_applied', 'like', 'avoid', 'game_restored', 'scope_applied']);
  let view = edited.body;
  for (const value of ['unknown', 'not_now', null]) {
    const revised = await edit(c, view, introduction.question.id, value);
    assert.equal(revised.status, 200, revised.body.error);
    view = revised.body;
    state = stored(f, c);
    assert.deepEqual(timeline(state), scopeHistory);
    assert.deepEqual(state.events.filter(event => event.type === 'group_response').map(event => event.value), [value]);
    assert.deepEqual(view.activity_scope.active_exclusion_keys, ['cards@1', 'realtime_combat@1']);
    assert.deepEqual(view.activity_scope.restored_appids, [2379780]);
    assert(view.activity_scope.hidden_games.every(game => game.interested_in.length === 0));
    assert(!state.events.some(event => event.id === shared.question.id));
    assert.deepEqual(view, (await c.request('/api/session')).body);
  }
  const editedResult = await finalize(c, view);
  assert.equal(editedResult.status, 200, editedResult.body.error);
  assert.deepEqual(editedResult.body.hidden_summary.appids, [250900, 266510, 646570, 881100]);
  assert.deepEqual(checkpoint(f, c).raw_inputs, []);
});

test('4-B I: 새 이벤트와 기존 4-A 저널의 범위 및 질문 경로가 재시작 후 복원된다', async t => {
  const f = await fixture(t), c = f.client(), initial = await start(c, 266510);
  assert.equal((await answer(c, initial, 'more')).status, 200);
  const pending = await showCandidate(f, c, 2379780), old = stored(f, c);
  const excluded = await change(f, c, 'apply', 'cards@1');
  const saved = stored(f, c);
  // Old 4-A journals ended with the scope event and still stored the old question.
  const legacy = { ...old, revision: saved.revision, events: [...old.events, timeline(saved)[0]] };
  atomicJSON(join(f.root, old.id), 'web-state.json', legacy);
  const legacyBytes = journal(f, legacy);
  const one = await c.request('/api/session');
  assert.equal(one.status, 200);
  assert.notEqual(one.body.question?.id, pending.question.id);
  assert.deepEqual(one.body.activity_scope, excluded.applied.scope);
  assert.deepEqual(journal(f, legacy), legacyBytes);
  const restarted = await fixture(t, { root: f.root }), other = restarted.client(c.credential());
  assert.deepEqual(await other.request('/api/session'), one);
  await change(restarted, other, 'restore_game', 2379780);
  await change(restarted, other, 'revoke_group', 'cards@1');
  await change(restarted, other, 'apply', 'cards@1');
  const final = await change(restarted, other, 'remove_restore', 2379780);
  const before = stored(restarted, other), beforePilot = await restarted.sessions.restore(before);
  const again = await fixture(t, { root: f.root }), afterClient = again.client(c.credential());
  assert.deepEqual((await afterClient.request('/api/session')).body, final.applied.session);
  assert.deepEqual((await afterClient.request(applyPath, final.request)).body, final.applied);
  const after = stored(again, afterClient);
  assert.deepEqual(timeline(after), timeline(before));
  assert.deepEqual(pilotSnapshot(await again.sessions.restore(after)), pilotSnapshot(beforePilot));
});

test('4-B J: 철회 및 복구 확정의 실패·경쟁·변조가 기존 저널과 경로를 보존한다', async t => {
  let fail = false;
  const f = await fixture(t, { save(directory, name, value) {
    if (fail) throw new Error('synthetic disk failure');
    atomicJSON(directory, name, value);
  } });
  const c = f.client();
  await start(c, 266510);
  await change(f, c, 'apply', 'cards@1');
  const before = stored(f, c), bytes = journal(f, before);
  const tab = f.client(c.credential());
  const restore = await propose(f, c, 'restore_game', 266510), revoke = await propose(f, tab, 'revoke_group', 'cards@1');
  fail = true;
  assert.equal((await c.request(applyPath, restore.request)).status, 503);
  assert.deepEqual(journal(f, before), bytes);
  fail = false;
  assert.equal((await c.request(applyPath, { ...restore.request, appid: 646570 })).body.code, 'activity_scope_stale');
  assert.equal((await c.request(applyPath, { ...restore.request, appid: 999999999 })).status, 403);
  assert.equal((await c.request(applyPath, { ...revoke.request, group_key: 'cards@2' })).status, 403);
  assert.equal((await c.request(applyPath, { ...restore.request, registry_fingerprint: '0'.repeat(64) })).body.code, 'activity_scope_stale');
  assert.deepEqual(journal(f, before), bytes);
  const choices = await Promise.all([c.request(applyPath, restore.request), tab.request(applyPath, revoke.request)]);
  assert.deepEqual(choices.map(row => row.status).sort(), [200, 409]);
  assert.equal(choices.find(row => row.status === 409).body.code, 'activity_scope_stale');
  const winner = choices.findIndex(row => row.status === 200);
  assert.deepEqual(await c.request(applyPath, [restore.request, revoke.request][winner]), choices[winner]);
  assert.equal(timeline(stored(f, c)).length, 2);
  assert.equal(stored(f, c).revision, before.revision + 1);
});

test('4-B K: 남은 후보가 없으면 scope_review로 일시 정지하고 범위를 완화하면 다시 질문한다', async t => {
  const f = await fixture(t), c = f.client(), initial = await start(c, 646570);
  assert.equal((await answer(c, initial, 'unknown')).status, 200);
  await change(f, c, 'apply', 'cards@1');
  const scoped = await change(f, c, 'apply', 'turncombat@1');
  let paused;
  for (const appid of appids(scoped.applied.scope.remaining_games)) {
    const next = await showCandidate(f, c, appid);
    const response = await answer(c, next, 'avoid');
    assert.equal(response.status, 200, response.body.error);
    paused = response.body;
  }
  assert.equal(paused.phase, 'questions');
  assert.equal(paused.question, null);
  assert.equal(paused.question_pause, 'scope_review');
  assert.equal((await c.request('/api/feedback', feedback(paused))).status, 400);
  assert.equal((await c.request('/api/answers', { revision: paused.revision, question_id: null, value: null })).status, 400);
  const resumed = await change(f, c, 'restore_game', 2379780);
  assert.equal(resumed.applied.session.question.kind, 'core_experience');
  assert.equal(shown(stored(f, c)).task.question.appid, 2379780);
  assert.equal(resumed.applied.session.questions_presented, paused.questions_presented + 1);
  const narrowed = await change(f, c, 'remove_restore', 2379780);
  assert.equal(narrowed.applied.session.question_pause, 'scope_review');
  const empty = await finalize(c, narrowed.applied.session);
  assert.equal(empty.status, 200, empty.body.error);
  assert.equal(empty.body.phase, 'results');
  assert.equal(empty.body.supported_count, 0);
  assert.deepEqual(empty.body.exposed_appids, []);
  assert.deepEqual(empty.body.feedback_games, []);
  assert.deepEqual(empty.body.hidden_summary.appids, [262060, 266510, 590380, 646570, 2379780]);
  const snapshot = checkpoint(f, c);
  assert.equal(snapshot.recommendation.games.length, 10);
  assert.equal(snapshot.candidate_flow.metrics.candidates_presented, 0);
  assert(!snapshot.candidate_flow.events.some(event => event.type === 'cards_presented'));
  const pilot = await f.sessions.restore(stored(f, c));
  const projected = pilotSnapshot(pilot, { visibleAppids: [] });
  assert.deepEqual(projected.recommendation, snapshot.recommendation);
  assert.deepEqual(projected.recommendation_list.visible_appids, []);
  for (const section of Object.keys(empty.body.results)) assert.deepEqual(projected.recommendation_list[section], []);
  assert.equal((await acknowledge(c, empty.body)).status, 200);
  assert.equal(statistics(f).recommendation_empty, 1);
  assert.equal(statistics(f).displayed_games, 0);
  assert.equal(statistics(f).supported_games, 0);
  assert.equal((await c.request('/api/feedback', feedback(empty.body, [{ appid: 2379780 }]))).status, 400);
  assert.equal((await c.request('/api/feedback', feedback(empty.body))).body.phase, 'complete');
});

test('4-C: 범위 변경 이력이 있는 시도도 12개 질문을 마치면 같은 투영으로 자동 확정한다', async t => {
  const f = await fixture(t), c = f.client();
  const initial = await start(c, 266510);
  assert.equal((await answer(c, initial, 'more')).status, 200);
  await change(f, c, 'apply', 'cards@1');
  const cleared = await change(f, c, 'revoke_group', 'cards@1');
  let view = cleared.applied.session;
  while (view.question) {
    const response = await answer(c, view, null);
    assert.equal(response.status, 200, response.body.error);
    view = response.body;
  }
  assert.equal(view.phase, 'results');
  assert.equal(view.questions_presented, 12);
  assert.equal(view.question_pause, undefined);
  assert.equal(stored(f, c).result_scope.trigger, 'question_limit');
  assert.deepEqual(view.hidden_summary.appids, []);
  assert.equal((await finalize(c, view)).body.code, 'activity_result_finalized');
  assert.equal((await c.request('/api/feedback', feedback(view))).body.phase, 'complete');
});

test('4-C A, F–H, J: 동일 응답의 카드와 노출 필터링, 피드백 및 재시작 복구가 일치한다', async t => {
  const f = await fixture(t), ordinary = f.client(), scoped = f.client();
  const ordinaryResult = await finalize(ordinary, await seedMixedResult(f, ordinary));
  assert.equal(ordinaryResult.status, 200);
  assert.equal(stored(f, ordinary).result_scope, undefined);
  const ordinaryCheckpoint = checkpoint(f, ordinary);
  assert.deepEqual(appids(ordinaryResult.body.feedback_games), [250900, 2379780, 646570, 590380, 266510, 1942280]);
  await seedMixedResult(f, scoped);
  const cards = await change(f, scoped, 'apply', 'cards@1');
  const result = await finalize(scoped, cards.applied.session);
  assert.equal(result.status, 200, result.body.error);
  const view = result.body, state = stored(f, scoped), saved = checkpoint(f, scoped);
  assert.deepEqual(saved.recommendation, ordinaryCheckpoint.recommendation);
  assert.equal(saved.recommendation.games.length, 10);
  assert.deepEqual(view.hidden_summary.appids, [266510, 646570, 2379780]);
  for (const key of Object.keys(view.results)) {
    assert.deepEqual(resultCards(view)[key], resultCards(ordinaryResult.body)[key].filter(appid => !view.hidden_summary.appids.includes(appid)));
    assert.deepEqual(appids(saved.recommendation_list[key]), resultCards(view)[key]);
  }
  assert.deepEqual(state.result_scope.card_appids, resultCards(view));
  assert.deepEqual(state.result_scope.visible_appids, saved.recommendation_list.visible_appids);
  assert.deepEqual(state.result_scope.active_exclusion_keys, ['cards@1']);
  assert.deepEqual(state.result_scope.restored_appids, []);
  assert.equal(state.result_scope.registry_fingerprint, state.activity_setup.registry_fingerprint);
  assert.equal(state.result_scope.result_id, view.result_id);
  assert.equal(state.result_scope.attempt_id, view.attempt_id);
  assert.equal(state.result_scope.revision, view.revision);
  assert.equal(view.supported_count, 2);
  assert.equal(view.results.conditional.length, 1);
  assert.deepEqual(view.exposed_appids, [250900, 590380, 1942280]);
  assert.deepEqual(view.exposed_appids, appids(view.feedback_games));
  assert.deepEqual(view.exposed_appids, state.exposed_appids);
  assert.deepEqual(view.exposed_appids, saved.web_result.exposed_appids);
  assert.equal(saved.web_result.supported_count, 2);
  assert.deepEqual(saved.candidate_flow.events.filter(event => event.type === 'cards_presented').map(event => event.appids), [view.exposed_appids]);
  assert.equal(statistics(f).recommendation_viewed, 0);
  assert.equal((await acknowledge(ordinary, ordinaryResult.body)).status, 200);
  assert.equal((await acknowledge(scoped, view)).status, 200);
  assert.equal((await acknowledge(scoped, view)).status, 200);
  assert.equal((await acknowledge(scoped, ordinaryResult.body)).status, 400);
  const beforeFeedback = statistics(f);
  assert.equal(beforeFeedback.recommendation_viewed, 2);
  assert.equal(beforeFeedback.displayed_games, 9);
  assert.equal(beforeFeedback.supported_games, 7);
  const metric = stored(f, scoped).analytics.events.find(event => event.type === 'recommendation_viewed');
  assert.deepEqual([metric.result_id, metric.game_count, metric.supported_count], [view.result_id, 3, 2]);

  const restarted = await fixture(t, { root: f.root }), c = restarted.client(scoped.credential());
  assert.deepEqual((await c.request(resultPath)).body, view);
  assert.deepEqual(statistics(restarted), beforeFeedback);
  assert.equal((await edit(c, view, view.history.at(0).id, 'unknown')).body.code, 'activity_result_finalized');
  for (const request of [
    { ...input(state, 'cards@1'), action: 'revoke_group', revision: view.revision },
    { attempt_id: view.attempt_id, registry_fingerprint: state.activity_setup.registry_fingerprint,
      action: 'restore_game', appid: 266510, revision: view.revision },
  ]) assert.equal((await c.request(previewPath, request)).body.code, 'activity_result_finalized');
  for (const game of [2379780, 881100]) {
    assert.equal((await c.request('/api/feedback', feedback(view, [{ appid: game }]))).status, 400);
  }
  const payload = feedback(view, [{ appid: 1942280, interest: 'yes', familiarity: 'new' }]);
  assert.equal((await c.request('/api/feedback', { ...payload, result_id: ordinaryResult.body.result_id })).status, 400);
  assert.equal((await c.request('/api/feedback', { ...payload, result_id: undefined })).status, 400);
  assert.equal((await c.request('/api/feedback', payload, 'POST', { 'X-Recommend-Attempt': ordinaryResult.body.attempt_id })).status, 409);
  const submitted = await Promise.all([c.request('/api/feedback', payload), c.request('/api/feedback', payload)]);
  assert.equal(submitted[0].status, 200);
  assert.deepEqual(submitted[1], submitted[0]);
  assert.equal(submitted[0].body.phase, 'complete');
  assert.equal(submitted[0].body.result_id, view.result_id);
  assert.equal((await c.request('/api/feedback', { ...payload, games: [{ appid: 266510 }] })).status, 400);
  assert.equal((await c.request('/api/feedback', { ...payload, submission_id: 'different-synthetic-submission' })).status, 409);
  const finished = stored(restarted, c), exported = JSON.parse(readFileSync(join(f.root, finished.id, 'feedback.json'), 'utf8'));
  assert.deepEqual(finished.result_scope, state.result_scope);
  assert.deepEqual(exported, finished.feedback);
  assert.equal(exported.result_id, view.result_id);
  assert.deepEqual(appids(exported.games), [1942280]);
  assert.deepEqual(exported.games[0].recommendation_at_feedback, saved.recommendation_list);
  assert.deepEqual(exported.process[0].recommendation_at_feedback, saved.recommendation_list);
  assert.equal(statistics(restarted).feedback_submitted, 1);
  const afterRestart = await fixture(t, { root: f.root });
  assert.deepEqual((await afterRestart.client(c.credential()).request('/api/session')).body, submitted[0].body);
});

test('4-C B: 겹친 두 그룹의 회원을 한 번만 숨기고 충분·조건부 추천 노출을 집계한다', async t => {
  const f = await fixture(t), c = f.client();
  await seedMixedResult(f, c);
  await change(f, c, 'apply', 'cards@1');
  const overlap = await change(f, c, 'apply', 'realtime_combat@1');
  const result = await finalize(c, overlap.applied.session);
  assert.equal(result.status, 200, result.body.error);
  const view = result.body;
  assert.deepEqual(view.hidden_summary.appids, [250900, 266510, 646570, 881100, 2379780]);
  const handOfFate = view.hidden_summary.games.filter(game => game.appid === 266510);
  assert.deepEqual(handOfFate.map(game => game.excluded_by), [['cards@1', 'realtime_combat@1']]);
  assert.deepEqual(handOfFate[0].interested_in, ['cards@1']);
  assert.deepEqual(view.exposed_appids, [590380, 1942280]);
  assert.equal(view.supported_count, 1);
  assert.equal((await acknowledge(c, view)).status, 200);
  assert.deepEqual([statistics(f).displayed_games, statistics(f).supported_games], [2, 1]);
});

test('4-C C, D: 철회로 복귀한 카드와 복구된 Hand of Fate의 원시 판정을 각각 보존한다', async t => {
  const f = await fixture(t), c = f.client();
  await seedMixedResult(f, c);
  await change(f, c, 'apply', 'cards@1');
  await change(f, c, 'apply', 'realtime_combat@1');
  const oneLess = await change(f, c, 'revoke_group', 'cards@1');
  assert.deepEqual(appids(oneLess.preview.newly_visible_games), [646570, 2379780]);
  assert.deepEqual(oneLess.preview.still_hidden_games.find(game => game.appid === 266510).excluded_by, ['realtime_combat@1']);
  const restored = await change(f, c, 'restore_game', 266510);
  const result = await finalize(c, restored.applied.session);
  assert.equal(result.status, 200, result.body.error);
  assert.deepEqual(result.body.hidden_summary.appids, [250900, 881100]);
  assert.deepEqual(resultCards(result.body).main, [2379780, 646570, 590380, 266510]);
  assert.deepEqual(result.body.exposed_appids, [2379780, 646570, 590380, 266510, 1942280]);
  assert.deepEqual(stored(f, c).result_scope.restored_appids, [266510]);

  const avoided = f.client(), intro = await start(avoided, 266510);
  assert.equal((await answer(avoided, intro, 'more')).status, 200);
  assert.equal((await answer(avoided, await showCandidate(f, avoided, 266510), 'avoid')).status, 200);
  await change(f, avoided, 'apply', 'cards@1');
  await change(f, avoided, 'apply', 'realtime_combat@1');
  const restoredAvoid = await change(f, avoided, 'restore_game', 266510);
  const avoidResult = await finalize(avoided, restoredAvoid.applied.session);
  assert.equal(avoidResult.status, 200, avoidResult.body.error);
  assert.deepEqual(resultCards(avoidResult.body).excluded, [266510]);
  assert.equal(checkpoint(f, avoided).recommendation.games.find(game => game.appid === 266510).status, 'conflict');
  assert(!avoidResult.body.exposed_appids.includes(266510));
  assert(!appids(avoidResult.body.feedback_games).includes(266510));
});

test('4-C I: 결과 커밋 실패와 다중 탭 재시도에서 원자성을 보장하고 손상된 고정 범위를 거부한다', async t => {
  let failResult = false, commits = 0;
  const f = await fixture(t, { save(directory, name, value) {
    if (value.result_scope) {
      if (failResult) throw new Error('synthetic result storage failure');
      commits++;
    }
    atomicJSON(directory, name, value);
  } });
  const c = f.client();
  await start(c, 266510);
  const cards = await change(f, c, 'apply', 'cards@1');
  const before = stored(f, c), bytes = journal(f, before), exportBefore = checkpoint(f, c);
  const revoke = await propose(f, c, 'revoke_group', 'cards@1');
  assert.equal((await finalize(c, { revision: cards.applied.revision - 1 })).status, 409);
  assert.equal((await c.request(resultPath, { revision: before.revision, visible_appids: [266510] })).status, 400);
  failResult = true;
  assert.equal((await finalize(c, cards.applied.session)).status, 503);
  assert.deepEqual(journal(f, before), bytes);
  assert.deepEqual(checkpoint(f, c), exportBefore);
  assert.equal(statistics(f).recommendation_viewed, 0);
  failResult = false;
  const tab = f.client(c.credential());
  const [first, second] = await Promise.all([finalize(c, cards.applied.session), finalize(tab, cards.applied.session)]);
  assert.equal(first.status, 200);
  assert.deepEqual(second, first);
  assert.equal(commits, 1);
  const fixed = stored(f, c), finalizedBytes = journal(f, fixed);
  assert.equal((await c.request(applyPath, revoke.request)).body.code, 'activity_result_finalized');
  assert.deepEqual(journal(f, fixed), finalizedBytes);
  const restarted = await fixture(t, { root: f.root }), resumed = restarted.client(c.credential());
  assert.deepEqual(await finalize(resumed, cards.applied.session), first);
  const disabled = await fixture(t, { root: f.root, activityScopeTesting: false });
  assert.equal((await disabled.client(c.credential()).request('/api/session')).body.code, 'activity_scope_paused');
  for (const change of [
    state => { state.result_scope.registry_fingerprint = '0'.repeat(64); },
    state => { state.result_scope.visible_appids.push(266510); },
    state => { state.exposed_appids.push(266510); },
    state => { state.result_scope.card_appids.needs_review.reverse(); },
    state => { state.result_scope.recommendation_sha256 = '0'.repeat(64); },
    state => { delete state.result_scope; },
  ]) {
    const broken = structuredClone(fixed);
    change(broken);
    atomicJSON(join(f.root, fixed.id), 'web-state.json', broken);
    const brokenBytes = journal(f, fixed);
    const response = await resumed.request(resultPath);
    assert.equal(response.status, 500);
    assert.equal(response.body.code, 'activity_result_changed');
    assert.deepEqual(journal(f, fixed), brokenBytes);
  }
  const unauthenticated = await restarted.client().request(resultPath);
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.body.code, undefined);
  atomicJSON(join(f.root, fixed.id), 'web-state.json', fixed);
  assert.deepEqual((await resumed.request('/api/session')).body, first.body);
});
