import { mkdirSync, readFileSync, readdirSync, existsSync, lstatSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { atomicJSON } from '../user-test/storage.mjs';

export const VISITOR_COOKIE = 'rogue_browser';
const RETENTION = 30 * 86400000, IDLE = 30 * 60000;
const hash = value => createHash('sha256').update(value).digest('hex');
const iso = time => new Date(time).toISOString();
const read = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/;
export function handoffCommitted(root, state) {
  if (!state.replaces) return true;
  return uuid.test(state.replaces) && read(join(root, state.replaces, 'web-state.json'))?.handoff?.next_id === state.id;
}

// No shared append file or global counter: each browser/session has its own
// atomically replaced document. Operations are synchronous inside the one Node
// process, in addition to WebSessions' per-session queue.
export class Analytics {
  constructor({ root, environment, now = () => Date.now() }) {
    this.root = resolve(root); this.environment = environment; this.now = now;
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const marker = read(join(this.root, 'environment.json'));
    if (marker && marker.environment !== environment) throw new Error('Analytics environment mismatch');
    if (!marker) atomicJSON(this.root, 'environment.json', { schema_version: 'web-analytics/1', environment });
    for (const name of ['visitors', 'sessions']) mkdirSync(join(this.root, name), { recursive: true, mode: 0o700 });
  }
  visit(token) {
    if (!/^[\w-]{43}$/.test(token ?? '')) token = randomBytes(32).toString('base64url');
    const visitor_id = hash(token), directory = join(this.root, 'visitors'), time = this.now();
    const row = read(join(directory, `${visitor_id}.json`)) ?? {
      schema_version: 'web-visitor/1', environment: this.environment, visitor_id, visits: [] };
    row.visits = row.visits.filter(v => time - Date.parse(v.at) < RETENTION);
    if (!row.visits.length || time - Date.parse(row.last_seen) >= IDLE) row.visits.push({ id: randomUUID(), type: 'visit', at: iso(time) });
    row.last_seen = iso(time);
    atomicJSON(directory, `${visitor_id}.json`, row);
    return { token, visitor_id, visit_id: row.visits.at(-1).id };
  }
  begin(identity, id, at) {
    return { schema_version: 'web-session-metrics/1', environment: this.environment, id, created_at: at,
      visitor_id: identity?.visitor_id ?? null, visit_id: identity?.visit_id ?? null,
      events: [{ id: `${id}:start`, attempt_id: id, type: 'recommendation_started', at }], responses: [] };
  }
  viewed(state) {
    const metrics = state.analytics;
    if (!metrics || metrics.events.some(e => e.type === 'recommendation_viewed' && e.result_id === state.result_id)) return;
    const at = iso(this.now()), game_count = state.exposed_appids.length;
    metrics.events.push({ id: `${state.result_id}:view`, type: 'recommendation_viewed', at,
      attempt_id: state.attempt_id ?? state.id, result_id: state.result_id, game_count, supported_count: state.supported_count });
    if (game_count === 0) metrics.events.push({ id: `${state.result_id}:empty`, type: 'recommendation_empty', at,
      attempt_id: state.attempt_id ?? state.id, result_id: state.result_id });
  }
  feedback(state) {
    if (!state.analytics || state.analytics.events.some(e => e.id === state.receipt.id)) return;
    const event = { id: state.receipt.id, type: 'feedback_submitted', at: state.receipt.saved_at,
      attempt_id: state.attempt_id ?? state.id, result_id: state.result_id };
    state.analytics.events.push(event);
    state.analytics.responses.push(...state.feedback.games.map(g => ({ appid: g.appid,
      feedback_id: event.id, interest: g.web_optional.interest, familiarity: g.web_optional.familiarity })));
  }
  publish(state) {
    if (!state.analytics) return; // Never import historical/developer sessions.
    if (state.analytics.environment !== this.environment || state.synthetic !== (this.environment === 'synthetic'))
      throw new Error('Session analytics environment mismatch');
    atomicJSON(join(this.root, 'sessions'), `${state.id}.json`, state.analytics);
  }
  // Repair a projection interrupted after the authoritative web-state commit.
  // Called by the owner/server, never needed by the statistics-only reader.
  repair(sessionRoot) {
    if (!existsSync(sessionRoot)) return;
    for (const entry of readdirSync(sessionRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !uuid.test(entry.name)) continue;
      const file = join(sessionRoot, entry.name, 'web-state.json');
      if (!existsSync(file) || lstatSync(file).isSymbolicLink()) continue;
      const state = read(file);
      if (state?.id === entry.name && this.now() - Date.parse(state.created_at) < RETENTION && handoffCommitted(sessionRoot, state)) this.publish(state);
    }
  }
  cleanup({ apply = false } = {}) {
    const removed = [], time = this.now();
    for (const kind of ['sessions', 'visitors']) for (const [file, row] of documents(this.root, kind, this.environment)) {
      const stale = kind === 'sessions' ? time - Date.parse(row.created_at) >= RETENTION : time - Date.parse(row.last_seen) >= RETENTION;
      if (stale) { if (apply) unlinkSync(file); removed.push(file); }
      else if (kind === 'visitors' && apply) {
        row.visits = row.visits.filter(v => time - Date.parse(v.at) < RETENTION);
        atomicJSON(join(this.root, kind), file.split(/[\\/]/).at(-1), row);
      }
    }
    return removed;
  }
}

function documents(root, kind, environment) {
  const directory = join(root, kind);
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).filter(e => e.isFile() &&
    (kind === 'sessions' ? uuid.test(e.name.replace(/\.json$/, '')) : /^[a-f\d]{64}\.json$/.test(e.name)))
    .map(e => { const file = join(directory, e.name); return [file, read(file)]; })
    .filter(([, row]) => row?.environment === environment);
}
const rate = (n, d) => d ? n / d : null;
export function aggregate({ root, environment, now = Date.now(), from = null, to = null, timezone = 'Asia/Seoul' }) {
  const marker = read(join(root, 'environment.json'));
  if (!marker || marker.environment !== environment) throw new Error('통계 경로/환경을 확인해 주세요.');
  const date = at => new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
  const included = at => Number.isFinite(Date.parse(at)) && now - Date.parse(at) < RETENTION && Date.parse(at) <= now && (!from || date(at) >= from) && (!to || date(at) <= to);
  const visits = documents(root, 'visitors', environment).flatMap(([, row]) => row.visits
    .filter(v => included(v.at)).map(v => ({ ...v, visitor_id: row.visitor_id })));
  const sessions = documents(root, 'sessions', environment).map(([, row]) => row).filter(s => now - Date.parse(s.created_at) < RETENTION);
  const events = sessions.flatMap(s => s.events.filter(e => included(e.at)).map(e => ({ ...e, session_id: s.id, visit_id: s.visit_id })));
  const summarize = selected => {
    const byType = type => selected.filter(e => e.type === type);
    const starts = byType('recommendation_started'), views = byType('recommendation_viewed'), feedback = byType('feedback_submitted');
    const startSessions = new Set(starts.map(e => e.session_id)), viewed = new Set(views.map(e => e.session_id)), submitted = new Set(feedback.map(e => e.session_id));
    const startedAttempts = new Set(starts.map(e => e.attempt_id ?? e.session_id));
    const viewedAttempts = new Set(views.map(e => e.attempt_id ?? e.session_id));
    return { recommendation_started: starts.length, recommendation_sessions: startSessions.size,
      visits_with_recommendation: new Set(starts.map(e => e.visit_id).filter(Boolean)).size,
      recommendation_viewed: views.length, viewed_sessions: viewed.size, recommendation_empty: byType('recommendation_empty').length,
      displayed_games: views.reduce((n, e) => n + e.game_count, 0), supported_games: views.reduce((n, e) => n + e.supported_count, 0),
      feedback_submitted: feedback.length, feedback_sessions: submitted.size,
      recommendation_completion_rate: rate([...startSessions].filter(id => viewed.has(id)).length, startSessions.size),
      recommendation_attempt_completion_rate: rate([...startedAttempts].filter(id => viewedAttempts.has(id)).length, startedAttempts.size),
      feedback_rate_among_viewed_sessions: rate([...viewed].filter(id => submitted.has(id)).length, viewed.size) };
  };
  const days = [...new Set([...visits.map(v => date(v.at)), ...events.map(e => date(e.at))])].sort();
  const games = new Map();
  for (const s of sessions) {
    const submitted = s.events.filter(e => e.type === 'feedback_submitted');
    const includedFeedback = new Set(submitted.filter(e => included(e.at)).map(e => e.id));
    for (const response of s.responses) {
      if (!includedFeedback.has(response.feedback_id ?? submitted[0]?.id)) continue;
      const row = games.get(response.appid) ?? { appid: response.appid, interest_yes: 0, interest_no: 0, interest_unknown: 0, interest_unanswered: 0, new_positive: 0, known_positive: 0 };
      row[`interest_${response.interest ?? 'unanswered'}`]++;
      if (response.interest === 'yes' && response.familiarity === 'new') row.new_positive++;
      if (response.interest === 'yes' && ['known_unplayed', 'played'].includes(response.familiarity)) row.known_positive++;
      games.set(row.appid, row);
    }
  }
  return { schema_version: 'web-statistics/1', generated_at: iso(now), environment, timezone, from, to, retention_days: 30,
    unique_visitors_label: '추정 순 방문자 수', holdout_overlap: 'not_checked',
    totals: { visits: visits.length, estimated_unique_visitors: new Set(visits.map(v => v.visitor_id)).size, ...summarize(events) },
    daily: days.map(day => { const rows = visits.filter(v => date(v.at) === day); return { date: day, visits: rows.length,
      estimated_unique_visitors: new Set(rows.map(v => v.visitor_id)).size, ...summarize(events.filter(e => date(e.at) === day)) }; }),
    games: [...games.values()].sort((a, b) => a.appid - b.appid),
    limitations: ['최근 30일 보관 기록만 집계합니다. 달력 날짜는 지정 시간대 기준입니다.',
      '방문은 30분 비활동 후 새 방문입니다. 쿠키 삭제·기기 변경·차단으로 사람 수와 다릅니다.',
      '결과 확인은 보이는 탭의 결과 화면 표시 확인이며 실제 읽음·만족·구매를 뜻하지 않습니다.',
      '기간/날짜별 비율은 해당 기간에 발생한 이벤트 세션의 교집합입니다. 날짜를 넘긴 흐름은 전체 기간 비율과 다릅니다.'] };
}

export function csv(rows, keys = Object.keys(rows[0] ?? {})) {
  if (!keys.length) return '';
  const cell = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return '\ufeff' + [keys, ...rows.map(row => keys.map(k => row[k]))].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
