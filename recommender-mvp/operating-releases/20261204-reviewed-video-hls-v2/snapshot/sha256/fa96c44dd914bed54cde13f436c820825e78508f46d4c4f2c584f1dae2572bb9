import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { RATINGS } from './policy.mjs';
import { importRecommendationAnswers, answerCoreExperience } from './recommendation.mjs';
import { slotKey, questionVersion, loadExperienceQuestions } from './experience-questions.mjs';
import { loadInformationExperiences, informationSlot } from './information-experiences.mjs';

const kinds = ['current_user', 'synthetic', 'historical', 'unattributed'];
const sources = ['user_report', 'direct_cli_input', 'synthetic_test', 'historical_scenario', 'unattributed_legacy', 'user_correction'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const required = (value, message) => { if (!value) throw new Error(message); };
const validSource = source => object(source) && sources.includes(source.kind) &&
  (source.reference === undefined || typeof source.reference === 'string');
const entries = session => [
  ...[...session.answers].flatMap(([qid, value]) => typeof value === 'string' ? [[qid, value]]
    : Object.entries(value).map(([facet, response]) => [`${qid}/${facet}`, response])),
  ...[...(session.coreExperienceAnswers ?? [])].map(([appid, answer]) => [`core:${appid}:${answer.evidence_ref}`, answer.response]),
  ...[...(session.experienceAnswers ?? [])].map(([id, response]) => [informationSlot(id), response]),
];
const recordVersion = key => key.startsWith('core:') ? 'core-experience/1' : key.startsWith('experience:')
  ? `experience-questions/2:${loadInformationExperiences().find(e => informationSlot(e.id) === key).question_id}@1` : questionVersion;

export function initializeResponseProfile(session, metadata = null) {
  if (session.responseProfile) return session.responseProfile;
  const populated = entries(session).length > 0;
  const digest = createHash('sha256').update(JSON.stringify(entries(session).sort())).digest('hex').slice(0, 16);
  const base = metadata ?? (populated
    ? { id: `unattributed:${digest}`, version: 1, kind: 'unattributed', source: { kind: 'unattributed_legacy' } }
    : { id: `interactive:${randomUUID()}`, version: 1, kind: 'current_user', source: { kind: 'direct_cli_input' } });
  required(object(base) && typeof base.id === 'string' && base.id.trim() && Number.isSafeInteger(base.version) && base.version > 0 &&
    kinds.includes(base.kind) && validSource(base.source) &&
    Object.keys(base).every(key => ['id', 'version', 'kind', 'source'].includes(key)), '프로필 ID/버전/종류/출처 오류');
  required(base.kind !== 'synthetic' || base.source.kind === 'synthetic_test', '가상 프로필의 출처 불일치');
  required(base.kind !== 'historical' || base.source.kind === 'historical_scenario', '역사 프로필의 출처 불일치');
  required(base.kind !== 'unattributed' || base.source.kind === 'unattributed_legacy', '출처 없는 프로필의 출처 불일치');
  required(base.kind !== 'current_user' || ['user_report', 'direct_cli_input', 'user_correction'].includes(base.source.kind), '현재 사용자 프로필의 출처 불일치');
  session.responseProfile = { ...structuredClone(base), entries: {}, history: [] };
  for (const [key, value] of entries(session)) session.responseProfile.entries[key] = {
    value, question_version: recordVersion(key),
    scope_ref: key, source: structuredClone(base.source), revision: base.version,
  };
  return session.responseProfile;
}

export function importResponseProfile(session, payload, features = undefined) {
  const versioned = payload?.schema_version === 'response-profile/1';
  if (payload?.schema_version && !versioned) throw new Error('지원하지 않는 응답 프로필 버전');
  if (versioned) required(object(payload.profile) && Object.keys(payload).every(key =>
    ['schema_version', 'profile', 'questions', 'core_experiences', 'experience_answers', 'provenance', 'history'].includes(key)), '알 수 없는 프로필 필드');
  const content = versioned ? { questions: payload.questions ?? {}, core_experiences: payload.core_experiences ?? {} } : payload;
  const copy = new session.constructor(session.bank, { budget: session.budget });
  importRecommendationAnswers(copy, content, features);
  if (versioned && payload.experience_answers !== undefined) {
    required(object(payload.experience_answers), '독립 경험 응답 객체 필요');
    const ids = new Set(loadInformationExperiences().map(e => e.id));
    required(Object.entries(payload.experience_answers).every(([id, value]) => ids.has(id) && RATINGS.includes(value)), '독립 경험 의미/응답 오류');
    copy.experienceAnswers = new Map(Object.entries(payload.experience_answers));
    copy.experienceSchema = 2;
  }
  const state = initializeResponseProfile(copy, versioned ? payload.profile : null);
  if (versioned && payload.provenance !== undefined) {
    required(object(payload.provenance), '응답 출처 객체 필요');
    const catalogs = [loadExperienceQuestions(session.bank), loadExperienceQuestions(session.bank, { version: 2 })];
    for (const [key, entry] of Object.entries(payload.provenance)) {
      required(state.entries[key] && object(entry) && entry.value === state.entries[key].value && entry.scope_ref === key &&
        typeof entry.question_version === 'string' && entry.question_version.trim() && validSource(entry.source) &&
        Number.isSafeInteger(entry.revision) && entry.revision > 0 && entry.revision <= state.version, '응답 출처/범위 불일치');
      required(key.startsWith('core:') ? entry.question_version === 'core-experience/1'
        : entry.question_version === questionVersion && !key.startsWith('experience:') || catalogs.some(catalog => catalog.questions.some(q =>
          entry.question_version === `${catalog.schema_version}:${q.id}@${q.version}` && q.targets.some(target => slotKey(target) === key))),
      '지원하지 않거나 응답 범위가 다른 질문 버전');
      state.entries[key] = structuredClone(entry);
    }
  }
  if (versioned && payload.history !== undefined) {
    required(Array.isArray(payload.history), '정정 이력 배열 필요');
    for (const event of payload.history) required(object(event) && state.entries[event.target] &&
      ['answer', 'correction', 'confirmation', 'scope_clarification'].includes(event.kind) && validSource(event.source) &&
      Number.isSafeInteger(event.revision) && event.revision <= state.version && event.revision > 0 &&
      object(event.after) && typeof event.after.question_version === 'string' &&
      event.after.scope_ref === event.target && validSource(event.after.source) &&
      event.after.revision === event.revision &&
      (event.before === null || object(event.before) && event.before.scope_ref === event.target && validSource(event.before.source)), '정정 이력 형식 오류');
    for (const event of payload.history.filter(event => event.kind === 'scope_clarification')) required(
      event.source.kind === 'user_correction' && Array.isArray(event.clarified_from) && event.clarified_from.length > 0 &&
      event.clarified_from.every(ref => typeof ref.document === 'string' && typeof ref.question_id === 'string' &&
        typeof ref.question_version === 'string' && RATINGS.includes(ref.response)), '의미 정정 원본 참조 필요');
    for (let index = 1; index < payload.history.length; index++) required(
      payload.history[index].revision > payload.history[index - 1].revision, '정정 이력 버전 순서 오류');
    const lastByTarget = new Map(payload.history.map(event => [event.target, event]));
    for (const [key, event] of lastByTarget) required(isDeepStrictEqual(event.after, state.entries[key]),
      '정정 이력과 최종 응답 불일치');
    state.history = structuredClone(payload.history);
  }
  required(!session.responseProfile, '빈 프로필에만 응답을 불러올 수 있습니다.');
  importRecommendationAnswers(session, content, features);
  if (copy.experienceAnswers) { session.experienceAnswers = structuredClone(copy.experienceAnswers); session.experienceSchema = 2; }
  session.responseProfile = structuredClone(state);
}

function note(session, target, value, version, reference, options = {}) {
  const state = initializeResponseProfile(session);
  const before = state.entries[target] ? structuredClone(state.entries[target]) : null;
  const source = options.source ?? { kind: state.kind === 'synthetic' ? 'synthetic_test'
    : before && before.value !== value ? 'user_correction' : 'direct_cli_input', reference };
  required(validSource(source), '응답 출처 오류');
  state.version++;
  const after = { value, question_version: version, scope_ref: target, source, revision: state.version };
  state.entries[target] = after;
  state.history.push({ kind: options.clarified_from ? 'scope_clarification' : before ? before.value === value ? 'confirmation' : 'correction' : 'answer',
    target, before, after: structuredClone(after), source, revision: state.version,
    ...(options.clarified_from ? { clarified_from: structuredClone(options.clarified_from) } : {}) });
}

export function validateScopedAnswers(session, targets, values) {
  required(object(values) && Object.keys(values).length === targets.length, '노출된 경험 항목 모두에 응답이 필요합니다.');
  for (const target of targets) {
    if (target.experience_id) {
      required(loadInformationExperiences().some(e => e.id === target.experience_id) && RATINGS.includes(values[target.experience_id]), '독립 경험 의미/응답 오류');
      continue;
    }
    const q = session.questions.get(target.question_id);
    required(q?.enabled_in_10game_mvp, '지원하지 않는 질문 대상');
    required(target.facet_id ? q.facets.some(facet => facet.id === target.facet_id) && RATINGS.includes(values[target.facet_id])
      : q.mode === 'single_choice' && q.answer_codes.includes(values[target.question_id]), '경험 응답 대상/값 오류');
  }
}

// Only the reviewed equivalents in the experience registry use this path. Sparse
// answers remain sparse; no legacy budget, exposure condition or scenario fills them.
export function recordScopedAnswers(session, targets, values, metadata) {
  const { id, version } = metadata;
  validateScopedAnswers(session, targets, values);
  required(typeof id === 'string' && typeof version === 'string' && version.trim() &&
    (metadata.source === undefined || validSource(metadata.source)), '응답 버전/출처 오류');
  const catalogs = [loadExperienceQuestions(session.bank), loadExperienceQuestions(session.bank, { version: 2 })];
  required(targets.every(target => version === questionVersion && !target.experience_id ||
    catalogs.some(catalog => catalog.questions.some(q => q.id === id &&
      version === `${catalog.schema_version}:${q.id}@${q.version}` && q.targets.some(t => slotKey(t) === slotKey(target))))),
  '질문 버전과 응답 의미 불일치');
  if (metadata.clarified_from) required(metadata.source?.kind === 'user_correction' &&
    Array.isArray(metadata.clarified_from) && metadata.clarified_from.length > 0 && metadata.clarified_from.every(ref =>
      typeof ref.document === 'string' && typeof ref.question_id === 'string' && typeof ref.question_version === 'string' &&
      RATINGS.includes(ref.response)), '의미 정정 원본 참조 필요');
  initializeResponseProfile(session);
  for (const target of targets) {
    if (target.experience_id) {
      const value = values[target.experience_id];
      session.experienceAnswers ??= new Map();
      session.experienceAnswers.set(target.experience_id, value);
      session.experienceSchema = 2;
      note(session, slotKey(target), value, version, id, metadata);
      continue;
    }
    const q = session.questions.get(target.question_id), value = values[target.facet_id ?? target.question_id];
    if (target.facet_id) {
      const previous = session.answers.get(q.id) ?? {};
      session.answers.set(q.id, { ...previous, [target.facet_id]: value });
      session.presented.set(q.id, { ...structuredClone(q), facets: structuredClone(q.facets.filter(f =>
        Object.hasOwn(session.answers.get(q.id), f.id))) });
    } else { session.answers.set(q.id, value); session.presented.set(q.id, structuredClone(q)); }
    note(session, slotKey(target), value, version, id, metadata);
  }
}

export function recordCorePreference(session, question, response, features, origin) {
  initializeResponseProfile(session);
  answerCoreExperience(session, question.appid, { response, evidence_ref: question.evidence_ref }, features);
  note(session, `core:${question.appid}:${question.evidence_ref}`, response, 'core-experience/1', origin);
}

export function exportResponseProfile(session) {
  const state = initializeResponseProfile(session);
  return structuredClone({ schema_version: 'response-profile/1',
    profile: { id: state.id, version: state.version, kind: state.kind, source: state.source },
    questions: Object.fromEntries(session.answers), core_experiences: Object.fromEntries(session.coreExperienceAnswers ?? []),
    ...(session.experienceAnswers ? { experience_answers: Object.fromEntries(session.experienceAnswers) } : {}),
    provenance: state.entries, history: state.history });
}
