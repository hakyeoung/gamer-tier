import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { WebSessions } from '../service.mjs';
import { createWebServer } from '../server.mjs';
import { Analytics, aggregate, csv } from '../analytics.mjs';
import { presentationFor } from '../presentation.mjs';
import { webConfig } from '../config.mjs';
import { atomicJSON } from '../../user-test/storage.mjs';

async function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rogue-metrics-synthetic-'));
  let time = Date.parse('2026-11-17T01:00:00Z');
  const sessions = new WebSessions({ root: join(root, 'sessions'), synthetic: true, defaultReleaseId: 'reviewed-ten-v1',
    now: () => time, ...options });
  const server = createWebServer({ sessions, creationLimit: 100, rateLimit: 1000 });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { server.closeAllConnections(); server.close(r); }));
  const base = `http://localhost:${server.address().port}`;
  const client = () => {
    const cookies = new Map();
    return { cookies, request: async (path, body, method) => {
      const response = await fetch(base + path, { method: method ?? (body === undefined ? 'GET' : 'POST'),
        headers: { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '), Origin: base,
          'Content-Type': 'application/json', 'X-Recommend-Request': '1' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      for (const cookie of response.headers.getSetCookie()) { const [k, v] = cookie.split(';')[0].split('='); cookies.set(k, v); }
      return { status: response.status, value: await response.json() };
    } };
  };
  return { root, sessions, client, advance: ms => { time += ms; }, report: () => aggregate({ root: sessions.analytics.root, environment: 'synthetic', now: time }) };
}
async function finish(c, like = false) {
  let r = (await c.request('/api/session', {})).value;
  if (like) while (r.phase === 'questions') r = (await c.request('/api/answers', { revision: r.revision, question_id: r.question.id, value: r.question.options[0].value })).value;
  else r = (await c.request('/api/recommendations', { revision: r.revision })).value;
  return r;
}

test('방문·새로고침·재방문·추정 브라우저 수와 실행 세션 수를 구분한다', async t => {
  const f = await fixture(t), a = f.client(), b = f.client();
  await a.request('/api/visit', {});
  await Promise.all(Array.from({ length: 8 }, () => a.request('/api/visit', {})));
  assert.equal(f.report().totals.visits, 1);
  const key = randomUUID();
  const starts = await Promise.all(Array.from({ length: 4 }, () => a.request('/api/session', { start_id: key })));
  assert.ok(starts.every(r => r.status === 201));
  assert.ok(starts.every(r => r.value.created_at === starts[0].value.created_at));
  assert.equal(f.report().totals.recommendation_started, 1);
  await a.request('/api/session', { start_id: randomUUID() });
  await b.request('/api/visit', {});
  assert.deepEqual([f.report().totals.visits, f.report().totals.estimated_unique_visitors, f.report().totals.recommendation_started], [2, 2, 2]);
  assert.equal(f.report().totals.visits_with_recommendation, 1);
  f.advance(31 * 60000); await a.request('/api/visit', {});
  assert.equal(f.report().totals.visits, 3); assert.equal(f.report().totals.estimated_unique_visitors, 2);
});

test('API 결과 조회는 확인이 아니며 서버 결과 토큰의 화면 확인만 멱등 집계한다', async t => {
  const f = await fixture(t), a = f.client(), b = f.client(), r = await finish(a);
  assert.equal(f.report().totals.recommendation_viewed, 0);
  assert.equal(f.report().totals.recommendation_empty, 0);
  await a.request('/api/recommendations'); await a.request('/api/session');
  assert.equal(f.report().totals.recommendation_viewed, 0);
  assert.equal((await b.request('/api/recommendations/viewed', { result_id: r.result_id })).status, 401);
  assert.equal((await a.request('/api/recommendations/viewed', { result_id: randomUUID() })).status, 400);
  const viewed = await Promise.all(Array.from({ length: 6 }, () => a.request('/api/recommendations/viewed', { result_id: r.result_id })));
  assert.ok(viewed.every(v => v.status === 200));
  assert.equal(f.report().totals.recommendation_viewed, 1); assert.equal(f.report().totals.recommendation_empty, 1);
  assert.equal(f.report().totals.recommendation_completion_rate, 1);
  const saved = (await a.request('/api/feedback', { revision: r.revision, submission_id: 'synthetic-feedback-key', games: [], service: {} })).value;
  await a.request('/api/feedback', { revision: r.revision, submission_id: 'synthetic-feedback-key', games: [], service: {} });
  assert.ok(saved.receipt); assert.equal(f.report().totals.feedback_submitted, 1);
  assert.equal(f.report().totals.feedback_rate_among_viewed_sessions, 1);
});

test('여러 게임 표시와 새 발견의 긍정·기존 인지의 긍정·무응답을 분리한다', async t => {
  const f = await fixture(t), c = f.client(), r = await finish(c, true);
  assert.ok(r.feedback_games.length >= 4);
  await c.request('/api/recommendations/viewed', { result_id: r.result_id });
  const games = r.feedback_games.slice(0, 4).map((g, i) => ({ appid: g.appid,
    ...[{ familiarity: 'new', interest: 'yes' }, { familiarity: 'played', interest: 'yes' }, { familiarity: 'new', interest: 'unknown' }, {}][i] }));
  const payload = { revision: r.revision, submission_id: 'synthetic-feedback-game', games, service: { improvements: 'PRIVATE RAW COMMENT' } };
  assert.equal((await c.request('/api/feedback', payload)).status, 200);
  const report = f.report();
  assert.equal(report.totals.displayed_games, r.feedback_games.length);
  assert.equal(report.games.reduce((n, g) => n + g.new_positive, 0), 1);
  assert.equal(report.games.reduce((n, g) => n + g.known_positive, 0), 1);
  assert.equal(report.games.reduce((n, g) => n + g.interest_unknown, 0), 1);
  assert.equal(report.games.reduce((n, g) => n + g.interest_unanswered, 0), 1);
  const files = readdirSync(join(f.sessions.analytics.root, 'sessions'));
  assert.doesNotMatch(files.map(file => readFileSync(join(f.sessions.analytics.root, 'sessions', file), 'utf8')).join(''), /PRIVATE RAW COMMENT|token_hash|reason_raw|questions_clear/);
});

test('서로 다른 사용자 동시 기록·서버 재생성·투영 복구에 기록 손실이 없다', async t => {
  const f = await fixture(t), clients = Array.from({ length: 10 }, f.client);
  const views = await Promise.all(clients.map(c => finish(c)));
  await Promise.all(clients.map((c, i) => c.request('/api/recommendations/viewed', { result_id: views[i].result_id })));
  const before = f.report();
  assert.equal(before.totals.visits, 10); assert.equal(before.totals.recommendation_started, 10); assert.equal(before.totals.recommendation_viewed, 10);
  const projection = join(f.sessions.analytics.root, 'sessions', readdirSync(join(f.sessions.analytics.root, 'sessions'))[0]);
  rmSync(projection);
  assert.equal(f.report().totals.recommendation_viewed, 9);
  new WebSessions({ root: f.sessions.root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1', now: f.sessions.now });
  assert.deepEqual(f.report(), before);
  const retry = new WebSessions({ root: f.sessions.root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1', now: f.sessions.now });
  await retry.acknowledge(clients[0].cookies.get('rogue_pilot'), { result_id: views[0].result_id });
  assert.deepEqual(f.report(), before);
});

test('운영·개발·합성 경로와 환경 마커를 분리하고 클라이언트 분류 지정은 거절한다', async t => {
  const f = await fixture(t), c = f.client();
  assert.equal((await c.request('/api/visit', { environment: 'production' })).status, 400);
  assert.equal((await c.request('/api/session', { synthetic: false })).status, 400);
  assert.notEqual(webConfig({}).root, webConfig({ NODE_ENV: 'production' }).root);
  assert.throws(() => webConfig({ WEB_ANALYTICS_ENV: 'production' }));
  assert.throws(() => new Analytics({ root: f.sessions.analytics.root, environment: 'production' }));
  assert.throws(() => aggregate({ root: f.sessions.analytics.root, environment: 'production' }));
  for (const path of ['/api/stats', '/api/analytics', '/analytics/sessions', '/local/user-tests', '/web-state.json', '/stats.mjs']) assert.equal((await c.request(path)).status, 404);
});

test('한국 날짜 경계·기간 집계·CSV/JSON CLI 내보내기와 30일 삭제', async t => {
  const f = await fixture(t), c = f.client();
  await c.request('/api/visit', {}); f.advance(14 * 3600000); await c.request('/api/visit', {});
  const report = f.report(); assert.equal(report.daily.length, 2);
  assert.deepEqual(report.daily.map(d => d.date), ['2026-11-17', '2026-11-18']);
  const utc = aggregate({ root: f.sessions.analytics.root, environment: 'synthetic', now: Date.parse('2026-11-17T15:00:00Z'), timezone: 'UTC' });
  assert.equal(utc.daily.length, 1);
  const filtered = aggregate({ root: f.sessions.analytics.root, environment: 'synthetic', now: Date.parse('2026-11-17T15:00:00Z'), from: '2026-11-18', to: '2026-11-18' });
  assert.equal(filtered.totals.visits, 1);
  assert.equal(report.totals.estimated_unique_visitors, 1);
  assert.match(csv(report.daily), /"date","visits"/); assert.match(csv([{ text: '쉼표, "인용"' }]), /"쉼표, ""인용"""/);
  const env = { ...process.env, WEB_ANALYTICS_ENV: 'synthetic', WEB_DATA_ROOT: f.root };
  // CLI uses an intentionally separate, server-selected environment directory.
  const config = webConfig(env), metrics = new Analytics({ root: config.analyticsRoot, environment: 'synthetic' }); metrics.visit();
  const output = join(f.root, 'daily.csv');
  const run = spawnSync(process.execPath, ['recommender-mvp/web/stats.mjs', '--format', 'csv', '--output', output], { env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr); assert.match(readFileSync(output, 'utf8'), /"date","visits"/);
  const json = spawnSync(process.execPath, ['recommender-mvp/web/stats.mjs'], { env, encoding: 'utf8' });
  assert.equal(JSON.parse(json.stdout).environment, 'synthetic');
  const emptyGames = spawnSync(process.execPath, ['recommender-mvp/web/stats.mjs', '--format', 'csv', '--table', 'games'], { env, encoding: 'utf8' });
  assert.equal(emptyGames.status, 0); assert.match(emptyGames.stdout, /"environment","appid","interest_yes"/);
  f.advance(31 * 86400000); assert.equal(f.report().totals.visits, 0);
  assert.ok(f.sessions.analytics.cleanup({ apply: true }).length > 0);
  assert.equal(readdirSync(join(f.sessions.analytics.root, 'visitors')).length, 0);
});

test('표시 전용 설명·영상은 기존 검수 한계를 유지하고 엔진 입력과 분리한다', () => {
  const hof = presentationFor(266510), noita = presentationFor(881100), isaac = presentationFor(250900);
  assert.match(hof.activities.join(' '), /카드/); assert.match(hof.activities.join(' '), /공격·반격·회피/);
  assert.match(noita.activities.join(' '), /주문 구성/); assert.match(noita.activities.join(' '), /환경 대응/);
  assert.match(isaac.activities.join(' '), /이동과|이동.*공격/); assert.match(isaac.limits, /중첩.*미확인|확정하지/);
  assert.equal(noita.media[0].scenes[2].start, 35.5);
  assert.ok([hof, noita].every(g => g.media[0].playback_url.startsWith('https://cdn.akamai.steamstatic.com/')));
  hof.activities.length = 0; assert.ok(presentationFor(266510).activities.length > 0); assert.equal(presentationFor(0), null);
});

test('확정 저장 실패는 통계에 반영되지 않고 동일 시작·화면 확인 키로 재시도할 수 있다', async t => {
  let fail = true;
  const f = await fixture(t, { save: (...args) => { if (fail) throw new Error('synthetic failure'); atomicJSON(...args); } });
  const c = f.client(); await c.request('/api/visit', {});
  const payload = { start_id: randomUUID() };
  assert.equal((await c.request('/api/session', payload)).status, 503);
  assert.equal(f.report().totals.recommendation_started, 0);
  fail = false;
  const first = (await c.request('/api/session', payload)).value;
  assert.equal(f.report().totals.recommendation_started, 1);
  const identity = f.sessions.analytics.visit(c.cookies.get('rogue_browser'));
  const restarted = new WebSessions({ root: f.sessions.root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1', now: f.sessions.now });
  await restarted.create(identity, payload.start_id);
  assert.equal(f.report().totals.recommendation_started, 1);
  const r = (await c.request('/api/recommendations', { revision: first.revision })).value;
  fail = true;
  assert.equal((await c.request('/api/recommendations/viewed', { result_id: r.result_id })).status, 503);
  assert.equal(f.report().totals.recommendation_viewed, 0);
  fail = false;
  assert.equal((await c.request('/api/recommendations/viewed', { result_id: r.result_id })).status, 200);
  assert.equal(f.report().totals.recommendation_viewed, 1);
});
