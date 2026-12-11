import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSessions } from '../service.mjs';
import { createWebServer, COOKIE } from '../server.mjs';
import { atomicJSON } from '../../user-test/storage.mjs';
import { checkpointFiles } from '../../user-test/storage.mjs';
import { createPilot, startCandidateStage, pilotSnapshot } from '../../user-test/session.mjs';
import { runPilot } from '../../user-test/cli.mjs';
import { cleanup } from '../cleanup.mjs';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { aggregate } from '../analytics.mjs';

const temp = () => mkdtempSync(join(tmpdir(), 'rogue-web-synthetic-'));
async function fixture(t, options = {}) {
  // Original web behavior remains an explicit legacy regression fixture.
  const root = options.root ?? temp(), sessions = new WebSessions({ root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1', candidatePolicy: null, ...options });
  const server = createWebServer({ sessions, creationLimit: 100 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://localhost:${server.address().port}`;
  const client = () => {
    const cookies = new Map();
    function storeCookie(raw) {
      const pair = raw.split(';', 1)[0];
      const separator = pair.indexOf('=');
      if (separator !== -1) cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    const request = async (path, body, method, extra = {}) => {
      const response = await fetch(base + path, { method: method ?? (body === undefined ? 'GET' : 'POST'),
        headers: { cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '), Origin: base,
          'Content-Type': 'application/json', 'X-Recommend-Request': '1', ...extra },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const set = response.headers.get('set-cookie');
      if (set) for (const header of set.split(/,\s*(?=\w+=)/)) storeCookie(header);
      return { status: response.status, body: await response.json(), headers: response.headers };
    };
    return { request, credential: () => cookies.get(COOKIE) ?? '', setCookie: value => { cookies.clear(); storeCookie(value); } };
  };
  return { root, sessions, server, base, client };
}
const answer = (client, view, value) => client.request('/api/answers', { revision: view.revision, question_id: view.question.id, value });
const results = (client, view) => client.request('/api/recommendations', { revision: view.revision });
const feedback = (view, overrides = {}) => ({ revision: view.revision, submission_id: 'synthetic-submission-0001', games: [], service: {}, ...overrides });
async function allLike(client) {
  let response = await client.request('/api/session', {});
  while (response.body.phase === 'questions') response = await answer(client, response.body, response.body.question.options[0].value);
  assert.equal(response.status, 200); return response.body;
}

test('빈 독립 세션, 서버 질문 선택지, 주요 활동 설명, 내부 데이터 비노출', async t => {
  const f = await fixture(t), c = f.client(), r = await c.request('/api/session', {});
  assert.equal(r.status, 201); assert.equal(r.body.phase, 'questions'); assert.deepEqual(r.body.history, []);
  assert.equal(r.body.questions_presented, 1); assert.ok(r.body.question.context.some(r => r.dimension === 'D3'));
  assert.notEqual(r.body.question.title, '게임의 주요 활동');
  assert.deepEqual(r.body.question.options.map(o => o.value), ['like', 'avoid', 'neutral', 'unknown']);
  const serialized = JSON.stringify(r.body);
  assert.doesNotMatch(serialized, /token_hash|response_profile|evidence_ref|\.json|source_profile|document_sha256/);
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const state = f.sessions.read(c.credential());
  const saved = JSON.parse(readFileSync(join(f.root, state.id, 'responses.json')));
  assert.deepEqual(saved.response_profile.questions, {}); assert.deepEqual(saved.response_profile.core_experiences, {});
  assert.equal(state.synthetic, true);
});

const anchor = (appid, owned = 'yes', played = 'yes') => ({ appid, owned, played, source: 'self_report' });

test('대표 게임 목록은 검수 v2 공개 카탈로그의 제목과 AppID만 제공한다', async t => {
  const f = await fixture(t), c = f.client(), list = await c.request('/api/activity-anchors');
  const { features } = await createPilot({ synthetic: true });
  assert.equal(list.status, 200);
  assert.equal(list.body.games.length, 10);
  assert.deepEqual(list.body, { games: features.games.map(({ appid, name }) => ({ appid, name })) });
  assert.equal(list.headers.get('set-cookie'), null);
  assert.equal((await c.request('/api/session')).status, 401);
});

test('대표 입력을 검증하고 동일 시작 키의 재전송은 같은 질문을 돌려준다', async t => {
  const f = await fixture(t), c = f.client();
  await c.request('/api/visit', {});
  for (const anchors of [null, [anchor(1)], [anchor(2379780, 'no', 'no')], [anchor(2379780, 'yes', 'often')],
    [anchor(2379780), anchor(590380)], [{ ...anchor(2379780), source: 'steam' }]]) {
    assert.equal((await c.request('/api/session', { anchors })).status, 400);
  }
  assert.equal(c.credential(), '');
  const start_id = randomUUID();
  const request = { start_id, anchors: [anchor(2379780, 'yes', 'no')] };
  const first = await c.request('/api/session', request);
  assert.equal(first.status, 201);
  const credential = c.credential();
  const retry = await c.request('/api/session', request);
  assert.deepEqual(retry.body, first.body);
  assert.equal(c.credential(), credential);
  assert.equal((await c.request('/api/session', { start_id, anchors: [anchor(2379780)] })).status, 409);
  const saved = f.sessions.read(credential);
  assert.deepEqual(saved.activity_setup.anchors, request.anchors);
  assert.equal(saved.events.length, 1);
  assert.equal(saved.events[0].task.key, 'activity:cards@1');
  assert.equal(first.body.questions_presented, 1);
  assert.equal(first.body.question.kind, 'activity_group');
  assert.doesNotMatch(JSON.stringify(first.body), /registry_fingerprint|activity_setup|response_profile|evidence_ref/);
});

test('활동 응답의 네 가지 의미와 사용한 질문 한 개를 HTTP 경로에서 보존한다', async t => {
  const f = await fixture(t);
  for (const value of ['more', 'not_now', 'unknown', null]) {
    const c = f.client();
    const { body: first } = await c.request('/api/session', { anchors: [anchor(2379780)] });
    assert.equal(first.questions_presented, 1);
    assert.deepEqual(first.question.options.map(o => o.value), ['more', 'not_now', 'unknown']);
    assert.equal((await answer(c, first, 'exclude')).status, 400);
    const response = await answer(c, first, value);
    assert.equal(response.status, 200);
    assert.equal(response.body.questions_presented, 2);
    assert.notEqual(response.body.question.kind, 'activity_group');
    assert.equal(response.body.history[0].value, value);
    assert.equal((await answer(c, first, value)).status, 409);
    const state = f.sessions.read(c.credential());
    assert.equal(state.events.filter(event => event.task?.kind === 'activity_group').length, 1);
    assert.deepEqual(state.events.filter(event => event.type === 'group_response').map(event => event.value), [value]);
    const final = await results(c, response.body);
    assert.equal(final.status, 200);
    assert.equal(final.body.results.main.length + final.body.results.conditional.length, 0);
    assert.equal(final.body.results.needs_review.length, 10);
  }
});

test('보트라토 선택은 활동 노출 없이 기존 질문 열두 개를 사용한다', async t => {
  const f = await fixture(t), c = f.client();
  let { body: view } = await c.request('/api/session', { anchors: [anchor(1942280, 'no', 'yes')] });
  assert.equal(view.question.title, 'Balatro');
  while (view.phase === 'questions') {
    assert.notEqual(view.question.kind, 'activity_group');
    view = (await answer(c, view, null)).body;
  }
  assert.equal(view.questions_presented, 12);
  assert.equal(view.results.needs_review.length, 10);
  assert.equal(f.sessions.read(c.credential()).events.some(event => event.type === 'group_response'), false);
});

const anchorCases = [
  { appid: 2379780, group: 'cards', peer: 646570, steps: [null, 6],
    values: { 2379780: 'like', 266510: 'like', 646570: 'like', E_TURN: 'like', E_BEAT: 'avoid' } },
  { appid: 590380, group: 'positions', peer: 262060, unrelated: 646570, steps: [12, 3],
    values: { 590380: 'like', 262060: 'like', E_TURN: 'like', E_BEAT: 'avoid' } },
  { appid: 250900, group: 'realtime_dungeon', peer: 881100, unrelated: 1868140, steps: [6, 4],
    values: { 881100: 'like', 1868140: 'like', E_REALTIME: 'like', E_MANUAL: 'like' } },
];
for (const { appid, group, peer, unrelated, steps, values } of anchorCases) {
  test(group + '의 웹 질문은 해당 비교 게임을 앞당기고 직접 판정을 유지한다', async t => {
    const f = await fixture(t);
    for (const [index, fine] of [false, true].entries()) {
      const c = f.client();
      let view = (await c.request('/api/session', fine ? { anchors: [anchor(appid)] } : {})).body;
      let found = null;
      while (view.phase === 'questions') {
        const state = f.sessions.read(c.credential());
        const { task } = state.events.find(event => event.id === state.current);
        const q = task.question;
        let value = q.mode === 'single_choice' ? 'comfortable_and_interested' : values[q.appid ?? q.id] ?? 'neutral';
        if (task.kind === 'activity_group') {
          assert.equal(task.key, 'activity:' + group + '@1');
          assert.equal(view.questions_presented, 1);
          value = 'more';
        }
        if (task.kind === 'core_experience' && q.appid === peer) {
          found = view.questions_presented;
          const pilot = await f.sessions.restore(state);
          assert.equal(pilot.planner.report().games.find(game => game.appid === peer).status, 'insufficient');
          if (fine) assert.deepEqual(task.reason.activity_interest.appids, [peer]);
        }
        if (fine && unrelated !== undefined && q.appid === unrelated) assert.equal(task.reason.activity_interest, undefined);
        const response = await answer(c, view, value);
        assert.equal(response.status, 200);
        view = response.body;
      }
      assert.equal(found, steps[index]);
      assert.equal(view.questions_presented, 12);
      assert.equal([...view.results.main, ...view.results.more_supported].some(game => game.appid === peer), found !== null);
    }
  });
}

test('활동 답변 전후 복구와 정정이 웹 세션을 재생하고, 지문 오류는 명시한다', async t => {
  const f = await fixture(t), c = f.client();
  const { body: first } = await c.request('/api/session', { anchors: [anchor(590380, 'no', 'yes')] });
  assert.deepEqual((await c.request('/api/session')).body, first);
  const { body: more } = await answer(c, first, 'more');
  assert.equal(f.sessions.read(c.credential()).events.at(-1).task.question.id, 'E_TURN');
  const restarted = await fixture(t, { root: f.root });
  const restoredClient = restarted.client();
  restoredClient.setCookie(COOKIE + '=' + c.credential());
  assert.deepEqual((await restoredClient.request('/api/session')).body, more);
  const edited = await restoredClient.request('/api/answers', {
    revision: more.revision, question_id: first.question.id, value: 'unknown',
  }, 'PATCH');
  assert.equal(edited.status, 200);
  assert.equal(edited.body.questions_presented, 2);
  assert.equal(edited.body.history[0].value, 'unknown');
  assert.equal(edited.body.question.title, 'Balatro');
  const saved = restarted.sessions.read(c.credential());
  saved.activity_setup.registry_fingerprint = '0'.repeat(64);
  atomicJSON(join(f.root, saved.id), 'web-state.json', saved);
  const stale = await restoredClient.request('/api/session');
  assert.equal(stale.status, 401);
  assert.equal(stale.body.code, 'activity_setup_changed');
  assert.match(stale.body.error, /활동 그룹.*새 세션/);
});

test('영상 사본 없는 구형 노출은 Hand of Fate·Noita의 원래 자료와 질문·이력 계약으로 복구한다', async t => {
  const f = await fixture(t), c = f.client(), found = new Set();
  let view = (await c.request('/api/session', {})).body;
  while (view.phase === 'questions') {
    // Emulate a pre-question-media exposure, preserving its historical expectations.
    const legacy = f.sessions.read(c.credential());
    legacy.events.forEach(event => { delete event.question_media; });
    f.sessions.save(join(f.root, legacy.id), 'web-state.json', legacy);
    view = (await c.request('/api/session')).body;
    const saved = f.sessions.read(c.credential());
    const original = saved.events.find(e => e.id === saved.current).task;
    const q = view.question;
    if (original.kind === 'core_experience' && [266510, 881100].includes(original.question.appid)) {
      const appid = original.question.appid; found.add(appid);
      assert.equal(q.gameplay_help.media.length, 1);
      assert.match(q.gameplay_help.media[0].playback_url, new RegExp(appid === 266510 ? '/2037285/' : '/256804553/'));
      assert.deepEqual(q.options.map(o => o.value), ['like', 'avoid', 'neutral', 'unknown']);
      assert.equal(q.prompt, original.question.prompt);
      assert.deepEqual(q.context, original.question.context.map(({ dimension, description, status, scope }) => ({ dimension, description, status, scope })));
      assert.doesNotMatch(JSON.stringify(q.gameplay_help), /evidence_ref|scene_review|\.json/);
      assert.deepEqual((await c.request('/api/session')).body, view);
      assert.deepEqual(f.sessions.read(c.credential()).events, saved.events);
      assert.equal(saved.phase, 'questions');
    } else assert.equal(q.gameplay_help, null);
    view = (await answer(c, view, q.options[0].value)).body;
  }
  assert.deepEqual([...found].sort(), [266510, 881100]);
  for (const name of ['Hand of Fate', 'Noita']) assert.ok(view.history.find(q => q.title === name)?.gameplay_help.media.length);
  assert.equal(view.holdout_overlap, 'not_checked');
});

test('일부 응답·모름·새로고침 및 서버 객체 재생성 후 세션 복구', async t => {
  const f = await fixture(t), c = f.client();
  const first = (await c.request('/api/session', {})).body;
  const second = (await answer(c, first, 'unknown')).body;
  const reloaded = (await c.request('/api/session')).body;
  assert.deepEqual(reloaded, second); assert.equal(reloaded.history[0].value, 'unknown');
  const restarted = new WebSessions({ root: f.root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1' });
  assert.deepEqual(await restarted.get(c.credential()), second);
  const r = await results(c, second);
  assert.equal(r.status, 200); assert.equal(r.body.phase, 'results');
  assert.equal(r.body.results.main.length, 0);
  const state = f.sessions.read(c.credential()), pilot = await f.sessions.restore(state);
  assert.deepEqual(Object.values(pilotSnapshot(pilot).response_envelope.response_profile.provenance).map(v => v.value), ['unknown']);
  assert.equal(pilotSnapshot(pilot).raw_inputs[0].raw, 'unknown');
});

test('모든 질문 건너뛰기: 최대 12개 노출, 선호 주입 없이 0개 추천과 서비스 평가 저장', async t => {
  const f = await fixture(t), c = f.client(); let r = await c.request('/api/session', {}), calls = 0;
  while (r.body.phase === 'questions') { assert.ok(calls++ < 50); r = await answer(c, r.body, null); assert.equal(r.status, 200); }
  assert.ok(r.body.questions_presented <= 12); assert.equal(r.body.results.main.length, 0);
  const saved = await c.request('/api/feedback', feedback(r.body, { service: { difficulties: '합성 테스트: 실제 사용자 의견 아님' } }));
  assert.equal(saved.status, 200); assert.equal(saved.body.phase, 'complete');
  const state = f.sessions.read(c.credential());
  assert.equal(state.feedback.games.length, 0); assert.equal(state.feedback.process.length, 1);
  assert.equal(state.feedback.kind, 'synthetic_test'); assert.equal(state.feedback.recommendation_input, false);
  const pilot = await f.sessions.restore(state), profile = pilotSnapshot(pilot).response_envelope.response_profile;
  assert.deepEqual(profile.questions, {}); assert.deepEqual(profile.core_experiences, {});
});

test('CLI와 웹의 같은 응답은 동일 질문 순서와 공식 복수 추천 판단을 만든다', async t => {
  const f = await fixture(t), c = f.client(), view = await allLike(c);
  assert.ok(view.results.main.length > 1); assert.ok(view.results.main.every(g => g.status === 'supported'));
  assert.ok(view.results.conditional.every(g => g.status === 'caution'));
  assert.ok(view.results.needs_review.every(g => g.status === 'insufficient'));
  assert.ok(view.results.excluded.every(g => g.status === 'conflict'));
  const pilot = await createPilot({ synthetic: true });
  const cli = await runPilot(pilot, { write: () => {}, read: async prompt => prompt === '번호 또는 명령:' ? null : '1' });
  const webState = f.sessions.read(c.credential()), webPilot = await f.sessions.restore(webState), web = pilotSnapshot(webPilot);
  assert.deepEqual(web.questionnaire.history.map(e => [e.event, e.key, e.response]), cli.questionnaire.history.map(e => [e.event, e.key, e.response]));
  assert.deepEqual(web.recommendation.games, cli.recommendation.games);
  assert.deepEqual(web.recommendation_list, cli.recommendation_list);
  assert.equal(web.catalog.holdout_overlap, 'not_checked');
  assert.equal(view.questions_presented, 12);
});

test('게임 평가·서비스 평가 분리, 이미 플레이한 게임을 새 발견으로 기록하지 않음', async t => {
  const f = await fixture(t), c = f.client(), view = await allLike(c), game = view.feedback_games[0];
  const before = pilotSnapshot(await f.sessions.restore(f.sessions.read(c.credential()))).recommendation;
  const response = await c.request('/api/feedback', feedback(view, { games: [{ appid: game.appid, familiarity: 'played',
    interest: 'yes', wishlist_consideration: 'yes', purchase_consideration: 'no', comment: '합성 게임 의견' }],
    service: { reasons_convincing: 'yes', questions_clear: 'yes', too_many_questions: 'no', interested_game_found: 'yes', improvements: '합성 개선 의견' } }));
  assert.equal(response.status, 200); assert.ok(response.body.receipt.id);
  const state = f.sessions.read(c.credential()), record = state.feedback.games[0];
  assert.deepEqual(state.exposed_appids, view.feedback_games.map(g => g.appid));
  assert.equal(pilotSnapshot(await f.sessions.restore(state)).candidate_flow.metrics.candidates_presented, state.exposed_appids.length);
  assert.equal(record.answers.played, 'yes'); assert.equal(record.answers.known_before, 'yes');
  assert.equal(record.familiarity, 'played'); assert.equal(record.actual_purchase_action, 'not_collected');
  assert.equal(record.answers.wishlist_consideration, 'yes');
  assert.equal(state.feedback.process[0].answers.questions_hard_to_understand, 'no');
  assert.deepEqual(pilotSnapshot(await f.sessions.restore(state)).recommendation, before);
  assert.equal(JSON.parse(readFileSync(join(f.root, state.id, 'feedback.json'))).games.length, 1);
});

test('동시 중복 제출·응답 손실 후 재시도는 한 번만 집계, 다른 제출 키는 충돌', async t => {
  const f = await fixture(t), c = f.client(), first = (await c.request('/api/session', {})).body;
  const view = (await results(c, first)).body, payload = feedback(view);
  const responses = await Promise.all([c.request('/api/feedback', payload), c.request('/api/feedback', payload)]);
  assert.ok(responses.every(r => r.status === 200)); assert.deepEqual(responses[0].body.receipt, responses[1].body.receipt);
  assert.equal((await c.request('/api/feedback', payload)).status, 200);
  assert.equal((await c.request('/api/feedback', { ...payload, submission_id: 'synthetic-different-key' })).status, 409);
  assert.equal(f.sessions.read(c.credential()).feedback.process.length, 1);
});

test('저장 실패 시 완료로 응답하지 않고 같은 입력·키로 재시도 가능', async t => {
  let fail = false;
  const f = await fixture(t, { save: (directory, name, value) => { if (fail) throw new Error('synthetic disk failure'); atomicJSON(directory, name, value); } });
  const c = f.client(), first = (await c.request('/api/session', {})).body;
  const view = (await results(c, first)).body, payload = feedback(view, { service: { difficulties: '보존할 합성 입력' } });
  fail = true; const failure = await c.request('/api/feedback', payload);
  assert.equal(failure.status, 503); assert.doesNotMatch(JSON.stringify(failure.body), /synthetic disk|web-state|\.json/);
  assert.equal((await c.request('/api/session')).body.phase, 'results');
  assert.equal(JSON.parse(readFileSync(join(f.root, f.sessions.read(c.credential()).id, 'feedback.json'))).process.length, 0);
  fail = false; const retry = await c.request('/api/feedback', payload);
  assert.equal(retry.status, 200); assert.equal(f.sessions.read(c.credential()).feedback.process[0].difficulties_raw, payload.service.difficulties);
  assert.equal(f.sessions.read(c.credential()).feedback.process.length, 1);
});

test('확정 저장 이후 보조 JSON 내보내기 실패는 접수를 유지하고 다음 조회에서 복구', async t => {
  let fail = false;
  const f = await fixture(t, { exportFiles: (...args) => { if (fail) throw new Error('synthetic export failure'); checkpointFiles(...args); } });
  const c = f.client(), first = (await c.request('/api/session', {})).body;
  const view = (await results(c, first)).body; fail = true;
  const saved = await c.request('/api/feedback', feedback(view));
  assert.equal(saved.status, 200); assert.equal(saved.body.phase, 'complete');
  const state = f.sessions.read(c.credential()), file = join(f.root, state.id, 'feedback.json');
  assert.equal(state.feedback.process.length, 1); assert.equal(JSON.parse(readFileSync(file)).process.length, 0);
  fail = false; await c.request('/api/session'); assert.equal(JSON.parse(readFileSync(file)).process.length, 1);
});

test('추천 데이터 지문이 바뀐 세션은 기존 응답을 다른 판정에 적용하지 않는다', async t => {
  const f = await fixture(t), c = f.client(); await c.request('/api/session', {});
  const state = f.sessions.read(c.credential()); state.input_fingerprint = 'changed-synthetic-version';
  atomicJSON(join(f.root, state.id), 'web-state.json', state);
  assert.equal((await c.request('/api/session')).status, 401);
  assert.equal((await c.request('/api/session', {})).status, 201);
});

test('두 사용자 동시 응답 격리, 타인의 UUID·잘못된 비밀 쿠키·URL 접근 거부', async t => {
  const f = await fixture(t), a = f.client(), b = f.client(), attacker = f.client();
  const [one, two] = await Promise.all([a.request('/api/session', {}), b.request('/api/session', {})]);
  const [ar, br] = await Promise.all([answer(a, one.body, 'like'), answer(b, two.body, 'avoid')]);
  assert.equal(ar.body.history[0].value, 'like'); assert.equal(br.body.history[0].value, 'avoid');
  assert.notEqual(ar.body.question.id, br.body.question.id);
  assert.equal((await b.request('/api/answers', { revision: br.body.revision, question_id: one.body.question.id, value: 'like' })).status, 400);
  assert.equal((await attacker.request('/api/session')).status, 401);
  const id = f.sessions.read(a.credential()).id;
  attacker.setCookie(`${COOKIE}=${id}`); assert.equal((await attacker.request('/api/session')).status, 401);
  attacker.setCookie(`${COOKIE}=${id}.${'x'.repeat(43)}`); assert.equal((await attacker.request('/api/session')).status, 401);
  assert.equal((await b.request(`/api/session/${id}`)).status, 404);
  assert.equal((await b.request(`/api/session?session_id=${id}`)).status, 400);
  assert.equal((await attacker.request('/api/feedback', feedback(ar.body))).status, 401);
});

test('응답 수정은 같은 노출 예산과 정정 이력을 보존하고 결과 확정 후에는 거부', async t => {
  const f = await fixture(t), c = f.client(), first = (await c.request('/api/session', {})).body;
  const second = (await answer(c, first, 'like')).body;
  const edited = await c.request('/api/answers', { revision: second.revision, question_id: first.question.id, value: 'avoid' }, 'PATCH');
  assert.equal(edited.status, 200); assert.equal(edited.body.questions_presented, second.questions_presented);
  assert.equal(edited.body.history[0].value, 'avoid');
  const pilot = await f.sessions.restore(f.sessions.read(c.credential()));
  assert.ok(pilotSnapshot(pilot).response_envelope.response_profile.history.some(e => e.kind === 'correction'));
  const final = (await results(c, edited.body)).body;
  assert.equal((await c.request('/api/answers', { revision: final.revision, question_id: first.question.id, value: 'like' }, 'PATCH')).status, 400);
});

test('이전 건너뛰기 수정은 같은 값이면 그대로 두고 새 값이면 후속 경로를 재계산한다', async t => {
  const f = await fixture(t), c = f.client(), comparison = f.client();
  const first = (await c.request('/api/session', {})).body;
  const second = (await answer(c, first, null)).body;
  const third = (await answer(c, second, second.question.options[0].value)).body;
  const edit = value => c.request('/api/answers', { revision: third.revision, question_id: first.question.id, value }, 'PATCH');
  assert.equal(third.history[0].editable, true);
  assert.deepEqual((await edit(null)).body, third);
  const revised = await edit('avoid');
  assert.equal(revised.status, 200);
  assert.deepEqual(revised.body.history.map(q => [q.id, q.value]), [[first.question.id, 'avoid']]);
  assert.notEqual(revised.body.question.id, second.question.id);
  assert.equal((await answer(c, third, third.question.options[0].value)).status, 409);
  const clean = (await comparison.request('/api/session', {})).body;
  const cleanSecond = (await answer(comparison, clean, 'avoid')).body;
  assert.equal(revised.body.question.title, cleanSecond.question.title);
  assert.deepEqual((await results(c, revised.body)).body.results, (await results(comparison, cleanSecond)).body.results);
});

test('같은 사람이 다시 시작하면 독립 세션이 생기고 옛 결과·피드백은 보존되며 중복 요청은 같은 세션을 반환한다', async t => {
  const f = await fixture(t), c = f.client();
  const first = (await c.request('/api/session', {})).body;
  const firstState = f.sessions.read(c.credential());
  const answered = (await answer(c, first, 'like')).body;
  const result = (await results(c, answered)).body;
  await c.request('/api/recommendations/viewed', { result_id: result.result_id });
  const submitted = (await c.request('/api/feedback', feedback(result, { service: { difficulties: '시도 A 의견' } }))).body;
  const restart = (view, key = randomUUID()) => c.request('/api/session/handoff', {
    revision: view.revision, attempt_id: view.attempt_id, start_id: key
  });
  const credential = c.credential();
  const key = randomUUID();
  const attempts = await Promise.all([restart(submitted, key), restart(submitted, key)]);
  assert.deepEqual(attempts.map(r => r.status), [201, 201]);
  const second = attempts[0].body;
  assert.deepEqual(attempts[1].body, second);
  assert.notEqual(c.credential(), credential);
  assert.throws(() => f.sessions.read(credential), { status: 401 });
  assert.notEqual(f.sessions.read(c.credential()).id, firstState.id);
  assert.equal((await restart(submitted, key)).status, 409); // Retry after the browser stored the replacement cookie.
  assert.deepEqual((await c.request('/api/session')).body, second);
  assert.equal((await c.request('/api/session/retry', { revision: second.revision })).status, 404);
  assert.notEqual(second.attempt_id, first.attempt_id);
  assert.deepEqual(second.history, []);
  assert.equal(second.receipt, null);
  const oldPath = join(f.root, firstState.id, 'web-state.json');
  const archive = readFileSync(oldPath, 'utf8');
  assert.equal(JSON.parse(archive).receipt.id, submitted.receipt.id);
  assert.equal(JSON.parse(archive).result_id, result.result_id);
  assert.match(archive, /시도 A 의견/);
  assert.equal((await c.request('/api/recommendations/viewed', { result_id: result.result_id })).status, 400);
  const zero = (await results(c, second)).body;
  assert.equal(zero.feedback_games.length, 0);
  assert.notEqual(zero.result_id, result.result_id);
  await c.request('/api/recommendations/viewed', { result_id: zero.result_id });
  assert.ok(result.feedback_games.length > 0);
  assert.equal((await c.request('/api/feedback', feedback(zero, { games: [{ appid: result.feedback_games[0].appid }] }))).status, 400);
  assert.equal((await restart(zero)).status, 201); // Can also restart before submitting.
  assert.equal(readFileSync(oldPath, 'utf8'), archive);
  const stats = aggregate({ root: f.sessions.analytics.root, environment: 'synthetic' }).totals;
  assert.deepEqual([stats.estimated_unique_visitors, stats.recommendation_sessions, stats.recommendation_started,
    stats.recommendation_viewed, stats.feedback_submitted, stats.recommendation_attempt_completion_rate], [1, 3, 3, 2, 1, 2 / 3]);
});

test('기기 넘기기는 이전 쿠키를 폐기하고 새 세션만 복구하며 다른 사용자의 동시 흐름을 보존한다', async t => {
  const f = await fixture(t), c = f.client(), other = f.client(), stale = f.client();
  const first = (await c.request('/api/session', {})).body;
  const independent = (await other.request('/api/session', {})).body;
  const before = f.sessions.read(c.credential());
  const result = (await results(c, first)).body;
  const done = (await c.request('/api/feedback', feedback(result, { service: { improvements: '이전 사용자 의견' } }))).body;
  stale.setCookie(`${COOKIE}=${c.credential()}`);
  const payload = { revision: done.revision, attempt_id: done.attempt_id, start_id: randomUUID() };
  const [handoff, otherAnswer] = await Promise.all([c.request('/api/session/handoff', payload), answer(other, independent, 'like')]);
  assert.equal(handoff.status, 201);
  assert.equal(otherAnswer.body.history[0].value, 'like');
  assert.notEqual(f.sessions.read(c.credential()).id, before.id);
  assert.deepEqual(handoff.body.history, []);
  assert.equal(handoff.body.receipt, null);
  assert.deepEqual((await c.request('/api/session')).body, handoff.body);
  assert.equal((await stale.request('/api/session')).status, 401);
  assert.equal((await stale.request('/api/recommendations')).status, 401);
  assert.equal((await stale.request('/api/session/handoff', { ...payload, start_id: randomUUID() })).status, 401);
  assert.equal((await c.request('/api/recommendations', { revision: 0 }, 'POST', { 'X-Recommend-Attempt': done.attempt_id })).status, 409);
  const saved = JSON.parse(readFileSync(join(f.root, before.id, 'web-state.json'), 'utf8'));
  assert.equal(saved.receipt.id, done.receipt.id);
  assert.match(JSON.stringify(saved.feedback), /이전 사용자 의견/);
  const stats = aggregate({ root: f.sessions.analytics.root, environment: 'synthetic' }).totals;
  assert.deepEqual([stats.estimated_unique_visitors, stats.recommendation_sessions, stats.recommendation_started], [2, 3, 3]);
});

test('기기 넘기기 저장 실패 시 이전 세션 접근과 통계를 유지하고 같은 요청으로 복구한다', async t => {
  let rejectHandoff = true;
  const f = await fixture(t, { save: (directory, name, value) => {
    if (rejectHandoff && value.handoff) throw new Error('synthetic handoff failure');
    atomicJSON(directory, name, value);
  } });
  const c = f.client(), first = (await c.request('/api/session', {})).body;
  const payload = { revision: first.revision, attempt_id: first.attempt_id, start_id: randomUUID() };
  assert.equal((await c.request('/api/session/handoff', payload)).status, 503);
  assert.deepEqual((await c.request('/api/session')).body, first);
  const restored = new WebSessions({ root: f.root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1' });
  assert.equal(aggregate({ root: restored.analytics.root, environment: 'synthetic' }).totals.recommendation_started, 1);
  rejectHandoff = false;
  assert.equal((await c.request('/api/session/handoff', payload)).status, 201);
  assert.equal(aggregate({ root: restored.analytics.root, environment: 'synthetic' }).totals.recommendation_started, 2);
});

test('오래된 탭·중복 답변은 충돌하고 unknown과 건너뛰기를 구분한다', async t => {
  const f = await fixture(t), c = f.client(), view = (await c.request('/api/session', {})).body;
  const concurrent = await Promise.all([answer(c, view, 'unknown'), answer(c, view, null)]);
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 409]);
  assert.equal((await c.request('/api/session')).body.history.length, 1);
});

test('노출되지 않은 게임 평가, 임의 입력·과대 본문·출처 위조·잘못된 JSON 차단', async t => {
  const f = await fixture(t), c = f.client(), first = (await c.request('/api/session', {})).body;
  assert.equal((await answer(c, first, 'fake')).status, 400);
  assert.equal((await c.request('/api/answers', null)).status, 400);
  assert.equal((await c.request('/api/session', {}, undefined, { Origin: 'https://evil.invalid' })).status, 403);
  assert.equal((await c.request('/api/session', {}, undefined, { 'X-Recommend-Request': '' })).status, 403);
  assert.equal((await c.request('/api/session', {}, undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  const badHost = await new Promise(resolve => {
    const req = http.request(f.base + '/api/session', { headers: { Host: 'evil.invalid' } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.end();
  });
  assert.equal(badHost, 403);
  const view = (await results(c, first)).body;
  assert.equal((await c.request('/api/feedback', feedback(view, { games: [{ appid: 250900, familiarity: 'new' }] }))).status, 400);
  assert.equal((await c.request('/api/feedback', feedback(view, { service: { difficulties: 'a'.repeat(2001) } }))).status, 400);
  assert.equal((await c.request('/api/feedback', feedback(view, { service: { reasons_convincing: 'fake' } }))).status, 400);
  assert.equal((await c.request('/api/feedback', feedback(view, { service: { difficulties: 'a'.repeat(40000) } }))).status, 413);
  const malformed = await fetch(f.base + '/api/feedback', { method: 'POST', headers: { Origin: f.base,
    'X-Recommend-Request': '1', 'Content-Type': 'application/json' }, body: '{' }); assert.equal(malformed.status, 400);
});

test('세션 만료·손상 후 안전한 새 세션 시작, Secure 쿠키와 빈도 제한', async t => {
  let now = Date.now(); const f = await fixture(t, { now: () => now, ttl: 1000 }), c = f.client();
  await c.request('/api/session', {}); now += 1001; assert.equal((await c.request('/api/session')).status, 401);
  const fresh = await c.request('/api/session', {}); assert.equal(fresh.status, 201);
  const id = f.sessions.read(c.credential()).id; writeFileSync(join(f.root, id, 'web-state.json'), '{');
  assert.equal((await c.request('/api/session')).status, 401); assert.equal((await c.request('/api/session', {})).status, 201);
  const sessions = new WebSessions({ root: temp(), synthetic: true, defaultReleaseId: 'reviewed-ten-v1' });
  const server = createWebServer({ sessions, secure: true, creationLimit: 1 });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { server.closeAllConnections(); server.close(r); }));
  const base = `http://localhost:${server.address().port}`;
  const request = () => fetch(base + '/api/session', { method: 'POST', headers: { Origin: base, 'X-Recommend-Request': '1', 'Content-Type': 'application/json' }, body: '{}' });
  const a = await request(); assert.match(a.headers.get('set-cookie'), /; Secure$/); assert.equal((await request()).status, 429);
});

test('30일 자동 삭제는 웹 소유 UUID 폴더만 대상으로 하고 CLI 데이터는 보존', async () => {
  const root = temp(), sessions = new WebSessions({ root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1' });
  const created = await sessions.create();
  const state = sessions.read(created.credential), file = join(root, state.id, 'web-state.json');
  state.created_at = '2020-01-01T00:00:00Z'; writeFileSync(file, JSON.stringify(state));
  mkdirSync(join(root, 'cli-participant')); writeFileSync(join(root, 'cli-participant', 'session.json'), '{}');
  assert.deepEqual(cleanup({ root }), [state.id]); assert.ok(existsSync(file));
  assert.deepEqual(cleanup({ root, apply: true }), [state.id]); assert.equal(existsSync(file), false);
  assert.ok(existsSync(join(root, 'cli-participant', 'session.json')));
});
