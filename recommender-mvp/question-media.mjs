// Optional presentation data only. This module does not import any answer recorder.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const mediaRoot = new URL('./question-media/', import.meta.url);
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const required = (ok, message) => { if (!ok) throw new Error(message); };
export const storeURL = appid => `https://store.steampowered.com/app/${appid}/?l=english`;
const appID = value => Number.isSafeInteger(value) && value > 0;
const safeStream = (value, appid) => {
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
    u.hostname.endsWith('.steamstatic.com') && u.pathname.startsWith(`/store_trailers/${appid}/`); } catch { return false; }
};
export function questionFingerprint(question, kind) {
  return sha256(JSON.stringify(kind === 'general'
    ? { id: question.id, version: question.version, prompt: question.prompt, targets: question.targets }
    : { appid: question.appid, evidence_ref: question.evidence_ref, prompt: question.prompt, text: question.text, scope: question.scope }));
}
export function normalizeSteamMovies(appid, payload) {
  required(appID(appid), 'Invalid Steam App ID');
  const entry = payload?.[String(appid)];
  required(entry?.success === true && entry.data && typeof entry.data === 'object' && (entry.data.movies === undefined || Array.isArray(entry.data.movies)), 'Steam movie list unavailable');
  const ids = new Set();
  const movies = (entry.data.movies ?? []).map(movie => {
    required(appID(movie.id) && !ids.has(movie.id) && typeof movie.name === 'string', 'Invalid or duplicate Steam movie'); ids.add(movie.id);
    const streams = Object.fromEntries(['hls_h264', 'dash_h264', 'dash_av1'].filter(k => safeStream(movie[k], appid)).map(k => [k, movie[k]]));
    return { id: movie.id, name: movie.name, thumbnail: movie.thumbnail ?? null, highlight: movie.highlight === true,
      streams, category: null, category_basis: 'not_exposed_in_observed_appdetails_response' };
  });
  return { appid, status: 'available', store_url: storeURL(appid), movies };
}
export async function fetchSteamMovies(appid, { fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  required(appID(appid), 'Invalid Steam App ID');
  const source_url = `https://store.steampowered.com/api/appdetails?appids=${appid}&filters=basic,movies&cc=us&l=english`;
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(source_url, { signal: controller.signal });
    required(response.ok, `Steam HTTP ${response.status}`);
    return { ...normalizeSteamMovies(appid, await response.json()), source_url, observed_at: new Date().toISOString(), mode: 'live_metadata_only' };
  } catch(error) {
    return { appid, status: 'unavailable', store_url: storeURL(appid), source_url, movies: [], reason: error.message, mode: 'live_metadata_only' };
  } finally { clearTimeout(timer); }
}
export function validateQuestionMediaCatalog(doc) {
  required(doc?.schema_version === 'question-media/1' && doc.version === 1 && Array.isArray(doc.references) &&
    Object.keys(doc).every(k => ['schema_version', 'version', 'references'].includes(k)), 'Invalid optional media catalog');
  const ids = new Set();
  for (const ref of doc.references) {
    required(Object.keys(ref).every(k => ['id', 'target', 'appid', 'game_name', 'movie', 'focus', 'guidance', 'review', 'source'].includes(k)), 'Unknown media field (responses and preferences are forbidden)');
    required(typeof ref.id === 'string' && !ids.has(ref.id), 'Duplicate media reference'); ids.add(ref.id);
    required(appID(ref.appid) && typeof ref.game_name === 'string' && ref.game_name.trim(), 'Invalid media game');
    const t = ref.target;
    required(t && Object.keys(t).every(k => ['kind', 'question_id', 'version', 'semantic_key', 'appid', 'evidence_ref', 'question_fingerprint'].includes(k)) &&
      ['general', 'core'].includes(t.kind) && /^[a-f0-9]{64}$/.test(t.question_fingerprint), 'Invalid media question target');
    required(t.kind === 'general' ? typeof t.question_id === 'string' && t.version > 0 && typeof t.semantic_key === 'string' && !t.appid && !t.evidence_ref
      : t.question_id === 'core-experience/1' && t.appid === ref.appid && typeof t.evidence_ref === 'string' && !t.semantic_key, 'Media target scope mismatch');
    required(appID(ref.movie?.id) && typeof ref.movie.name === 'string' && Object.keys(ref.movie).every(k => ['id', 'name', 'streams', 'duration_seconds'].includes(k)), 'Invalid movie identity');
    required(Object.entries(ref.movie.streams ?? {}).length > 0 && Object.entries(ref.movie.streams).every(([k,v]) => ['hls_h264','dash_h264','dash_av1'].includes(k) && safeStream(v,ref.appid)), 'Only observed official Steam streams allowed');
    required(typeof ref.focus === 'string' && ref.focus.trim() && typeof ref.guidance === 'string' && ref.guidance.trim(), 'Media focus/guidance required');
    required(ref.movie.duration_seconds === undefined || (Number.isFinite(ref.movie.duration_seconds) && ref.movie.duration_seconds > 0), 'Invalid reviewed duration');
    const review = ref.review;
    required(review && ['reviewed','partial','unreviewed'].includes(review.status) && typeof review.scope === 'string' &&
      typeof review.checked_on === 'string' && Array.isArray(review.segments) && Array.isArray(review.claims) && Array.isArray(review.limits) && review.limits.length, 'Media review scope required');
    required(review.status !== 'unreviewed' || review.segments.length === 0, 'Unreviewed media cannot assert verified timestamps');
    for (const s of review.segments) required(Number.isFinite(s.start_seconds) && s.start_seconds >= 0 && Number.isFinite(s.end_seconds) &&
      s.end_seconds >= s.start_seconds && (ref.movie.duration_seconds === undefined || s.end_seconds <= ref.movie.duration_seconds) && typeof s.observation === 'string' && s.method === 'sampled_frames' &&
      Array.isArray(s.sample_seconds) && s.sample_seconds.length && s.sample_seconds.every(n => Number.isFinite(n) && n >= s.start_seconds && n <= s.end_seconds), 'Unverified or invalid media segment');
    for (const c of review.claims) required(typeof c.feature === 'string' && ['observed','partial','not_established'].includes(c.status) && typeof c.basis === 'string', 'Invalid media claim');
    required(ref.source?.store_url === storeURL(ref.appid) && /^[a-f0-9]{64}$/.test(ref.source.metadata_sha256) &&
      /^\.\.\/experiments\/steam-question-media-2026-11-15\/\d+\.store-movies\.json$/.test(ref.source.metadata_document), 'Invalid store source');
  }
  return doc;
}
export function loadQuestionMediaCatalog(path = new URL('v1.json', mediaRoot)) {
  try { return { status: 'available', catalog: validateQuestionMediaCatalog(JSON.parse(readFileSync(path, 'utf8'))) }; }
  catch(error) { return { status: 'unavailable', catalog: { schema_version: 'question-media/1', version: 1, references: [] }, reason: error.message }; }
}
export function loadReviewedMovieSnapshots(catalog) {
  const result = {};
  for (const ref of catalog.references) if (!result[ref.appid]) {
    try {
      const bytes = readFileSync(new URL(ref.source.metadata_document, mediaRoot));
      required(sha256(bytes) === ref.source.metadata_sha256, 'Movie snapshot changed');
      const snapshot = JSON.parse(bytes);
      required(snapshot.appid === ref.appid, 'Snapshot App ID mismatch');
      result[ref.appid] = { ...normalizeSteamMovies(ref.appid, { [ref.appid]: { success: true, data: snapshot } }),
        observed_on: snapshot.observed_on, mode: 'reviewed_snapshot_not_live' };
    } catch(error) { result[ref.appid] = { status: 'unavailable', movies: [], reason: error.message }; }
  }
  return result;
}
export function buildQuestionMediaView({ question, kind, catalogState = loadQuestionMediaCatalog(), moviesByAppid = null, playbackByReference = {} }) {
  const original = structuredClone(question), state = catalogState;
  const catalog = state.status === 'available' ? state.catalog : { references: [] };
  if (state.status === 'available') validateQuestionMediaCatalog(catalog);
  const metadata = moviesByAppid ?? loadReviewedMovieSnapshots(catalog);
  const fingerprint = questionFingerprint(question, kind);
  const references = catalog.references.filter(ref => ref.target.kind === kind && (kind === 'general'
    ? ref.target.question_id === question.id : ref.target.appid === question.appid)).map(ref => {
    const list = metadata[ref.appid], movie = list?.movies?.find(m => m.id === ref.movie.id);
    let status = 'matched';
    if (ref.target.question_fingerprint !== fingerprint || (kind === 'general' && (ref.target.version !== question.version ||
      !question.semantic_keys?.includes(ref.target.semantic_key))) || (kind === 'core' && ref.target.evidence_ref !== question.evidence_ref)) status = 'question_changed';
    else if (list?.status !== 'available') status = 'metadata_unavailable';
    else if (!movie) status = 'movie_removed';
    else if (movie.name !== ref.movie.name || Object.entries(ref.movie.streams).some(([k,v]) => movie.streams[k] !== v)) status = 'movie_changed';
    const validReview = status === 'matched' && ref.review.status !== 'unreviewed';
    return { reference_id: ref.id, appid: ref.appid, game_name: ref.game_name, store_url: ref.source.store_url,
      movie_id: ref.movie.id, movie_name: movie?.name ?? ref.movie.name, matching_status: status,
      metadata_mode: list?.mode ?? 'unavailable', playback_status: playbackByReference[ref.id] === 'unavailable' ? 'unavailable' : 'not_checked_this_run',
      stream_urls: status === 'matched' ? structuredClone(movie.streams) : {},
      focus: ref.focus, guidance: ref.guidance, review_status: validReview ? ref.review.status : 'unreviewed',
      review_scope: ref.review.scope, checked_on: ref.review.checked_on,
      segments: validReview ? structuredClone(ref.review.segments) : [], claims: validReview ? structuredClone(ref.review.claims) : [],
      limits: [...ref.review.limits, ...(status === 'matched' ? [] : ['현행 질문·영상과의 일치가 확인되지 않아 과거 검수 시점을 적용하지 않음.'])] };
  });
  return { schema_version: 'question-media-view/1', original_question: original, kind,
    media_status: references.length ? 'references_available' : state.status === 'available' ? 'unlinked' : 'unavailable', references,
    answers_or_features_modified: false, watching_is_optional: true };
}
const time = seconds => `${Math.floor(seconds / 60).toString().padStart(2,'0')}:${Math.floor(seconds % 60).toString().padStart(2,'0') + (seconds % 1 ? String(seconds % 1).slice(1) : '')}`;
export function formatQuestionMedia(view) {
  const lines = ['\n선택적 영상 도움말', '영상 시청 여부·재생 실패는 선호 응답으로 기록하지 않습니다. 질문 대상 활동에 집중해 주세요.'];
  if (!view.references.length) return [...lines, view.media_status === 'unlinked' ? '연결된 검수 영상 없음. 위 질문만으로 답할 수 있습니다.' : '영상 정보를 불러오지 못했습니다. 위 질문만으로 답할 수 있습니다.'].join('\n');
  for (const r of view.references) {
    lines.push(`\n${r.game_name} · ${r.movie_name} (Steam 영상 ID ${r.movie_id})`, `Steam 상점: ${r.store_url}`,
      `상점 영상 목록에서 위 제목을 선택해 주세요.`, `집중할 요소: ${r.focus}`, r.guidance,
      `검수: ${r.review_status} · ${r.checked_on} · ${r.review_scope}`, `연결 상태: ${r.matching_status} / 재생: ${r.playback_status === 'unavailable' ? '재생 불가 — 상점 링크 또는 기존 텍스트 질문 사용' : '이번 실행 미확인'}`);
    for (const s of r.segments) lines.push(`확인 시점 ${time(s.start_seconds)}–${time(s.end_seconds)} (샘플 화면 검수, 연속 입력 관찰 아님): ${s.observation}`);
    for (const c of r.claims) if (c.status !== 'observed') lines.push(`영상만으로 미확정: ${c.feature} — ${c.basis}`);
    lines.push(...r.limits.map(text => `한계: ${text}`), '재생할 수 없으면 영상을 건너뛰고 기존 질문에 답해 주세요.');
  }
  return lines.join('\n');
}


