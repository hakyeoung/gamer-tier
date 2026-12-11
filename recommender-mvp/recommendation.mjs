import { readFileSync } from 'node:fs';
import { validateBank } from './engine.mjs';
import { RATINGS } from './policy.mjs';
import { loadInformationExperiences, resolveInformationExperience, informationSlot, retiredInformationFacets } from './information-experiences.mjs';
import { loadExperienceQuestions } from './experience-questions.mjs';
import { admittedFeatures, validateAdmittedFeatures, admittedFeatureSource, developmentMappingGaps, isolatedQuestionAppid } from './development-catalog.mjs';
import { validateEvidenceApplicability, applyEvidenceApplicability } from './evidence-applicability.mjs';
import { concernExplanation, concernExplanationDetails } from './concern-explanations.mjs';

export const FEATURE_PATH = 'questions/roguelike_10games_features_v010.json';
const featureURL = new URL('../questions/roguelike_10games_features_v010.json', import.meta.url);
const coreDimensions = ['D1', 'D2', 'D3'];
const states = ['supported', 'caution', 'insufficient', 'conflict'];
export const STATUS_LABELS = {
  supported: '추천 근거 충분', caution: '긍정·중요 우려 공존',
  insufficient: '정보 부족 · 판단 보류', conflict: '주요 선호와 충돌',
};
const requireValue = (value, message) => { if (!value) throw new Error(message); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
// Additive contract for question planning. These fields never change judgment rules.
export const GAP_CATEGORIES = {
  user_preference: 'user', core_experience_preference: 'user', control_time_preference: 'user',
  objective_feature: 'data', mapping_scope_review: 'data', unsupported_judgment: 'engine',
};
const remediation = (category, target = null) => ({ category, owner: GAP_CATEGORIES[category],
  question_resolvable: GAP_CATEGORIES[category] === 'user', target });
const source = (game, dimension) => ({ ...(admittedFeatureSource(game) ?? { document: FEATURE_PATH }),
  locator: `appid=${game.appid}; dimensions.${dimension}`,
  evidence_ref: (game.dimensions[dimension]?.legacy_v09 ?? game.dimensions[dimension])?.evidence_ref ?? null });

// Deliberately one explicit development file. No catalog, review labels, historical
// user profile, auxiliary cases, globbing, network, or validation-set access.
export function loadRecommendationFeatures(bank) {
  const admitted = admittedFeatures(bank);
  if (admitted) return validateRecommendationFeatures(admitted, bank);
  return validateRecommendationFeatures(JSON.parse(readFileSync(featureURL, 'utf8')), bank);
}

// Validate the consumed subset, rather than interpreting every v0.10 field.
export function validateRecommendationFeatures(data, bank) {
  validateBank(bank);
  validateAdmittedFeatures(data, bank);
  requireValue(data?.document_type === 'internal_game_features' && data.schema_version === '0.10' &&
    data.dataset_role === 'development_only' && data.validation_games_accessed === false,
  '추천 특징 데이터는 v0.10 개발용이어야 합니다.');
  requireValue(Array.isArray(data.games) && Array.isArray(data.evidence), '추천 특징 games/evidence 배열 필요');
  const expected = bank.metadata.games.map(game => game.appid).sort((a, b) => a - b);
  const actual = data.games.map(game => game.appid).sort((a, b) => a - b);
  requireValue(JSON.stringify(expected) === JSON.stringify(actual), '추천은 질문 은행의 개발용 10게임만 허용합니다.');
  const refs = new Map(data.evidence.map(record => [record.id, record]));
  requireValue(refs.size === data.evidence.length, '중복 특징 출처 ID');
  for (const game of data.games) {
    requireValue(object(game.dimensions) && nonempty(game.edition_scope), '특징 dimensions/edition_scope 필요');
    requireValue(bank.metadata.games.find(record => record.appid === game.appid)?.name === game.name, '게임 참조 불일치');
    for (const dimension of ['D1', 'D2', 'D3', 'D4', 'D5', 'D6A', 'D6B']) {
      const fact = game.dimensions[dimension]?.legacy_v09 ?? game.dimensions[dimension];
      // A missing dimension is an explicit information gap, never an absent mechanic.
      if (!fact) continue;
      requireValue(['confirmed', 'partial', 'unknown'].includes(fact.status) && nonempty(fact.scope) &&
        nonempty(fact.description), `잘못된 특징: ${game.appid}/${dimension}`);
      requireValue(refs.has(fact.evidence_ref) &&
        ['legacy_feature', 'external_mechanic'].includes(refs.get(fact.evidence_ref).kind), '객관 특징 출처 누락/종류 불일치');
    }
  }
  return data;
}

export function coreExperienceQuestion(session, appid, data = loadRecommendationFeatures(session.bank)) {
  const game = data.games.find(game => game.appid === appid);
  requireValue(game, '주요 활동 확인은 개발용 10게임의 App ID만 허용합니다.');
  const fact = game.dimensions.D3;
  requireValue(fact && fact.status !== 'unknown', '주요 활동 자체가 미확인이라 질문할 수 없습니다.');
  const context = coreDimensions.map(dimension => ({ dimension, ...structuredClone(game.dimensions[dimension] ?? {
    description: '미기록', scope: '미확인', status: 'unknown',
  }), source: source(game, dimension) }));
  return { appid, name: game.name,
    text: context.map(entry => `${entry.dimension} [${entry.status} · ${entry.scope}] ${entry.description}`).join('\n'),
    context, scope: fact.scope,
    source_status: fact.status, evidence_ref: fact.evidence_ref, source: source(game, 'D3'),
    prompt: '다음에 기록된 주요 활동·조작·시간 구조를 함께 경험하는 것에 대한 선호는? (다른 질문에서 추정하지 않습니다.)' };
}

export function answerCoreExperience(session, appid, answer, data = loadRecommendationFeatures(session.bank)) {
  const question = coreExperienceQuestion(session, appid, data);
  requireValue(object(answer) && RATINGS.includes(answer.response) && answer.evidence_ref === question.evidence_ref &&
    Object.keys(answer).every(key => ['response', 'evidence_ref'].includes(key)),
  '주요 활동 응답에는 response와 현재 D3 evidence_ref가 필요합니다.');
  session.coreExperienceAnswers ??= new Map();
  session.coreExperienceAnswers.set(appid, structuredClone(answer));
}

// Presentation only: keep the original facts, scopes and evidence in the question.
// Never present a partial feature as established, or turn a missing timer into
// a claim that there is no time pressure. No game identity or verdict rules here.
export function formatCoreExperienceQuestion(question) {
  const clean = text => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*/g, '').trim();
  const experiences = question.context.filter(entry => entry.status === 'confirmed').map(entry =>
    clean(entry.description).split(/(?<=[.!?])\s+/u)
      .filter(sentence => !/미확인|확정 불가|확인하지 않|검토하지 않|별도 조건/.test(sentence)).join(' '))
    .filter(Boolean);
  return ['\n주요 활동의 예상 선호',
    '아직 해 보지 않은 게임이라고 생각하고, 아래 활동을 함께 하는 방식이 얼마나 마음에 들 것 같은지 답해 주세요.',
    ...[...new Set(experiences)].map(text => `- ${text}`),
    '실제 플레이 경험을 묻는 질문은 아닙니다. 설명만으로 예상하기 어렵다면 모르겠다고 답해도 됩니다.'].join('\n');
}

// File import is independent of the interactive question budget and adaptive path.
// Validate everything on a disposable Session before making the import visible.
export function importRecommendationAnswers(session, payload, data = loadRecommendationFeatures(session.bank)) {
  requireValue(object(payload) && Object.keys(payload).every(key => ['questions', 'core_experiences'].includes(key)),
    '응답 파일은 questions/core_experiences 객체만 지원합니다.');
  const questions = payload.questions ?? {}, core = payload.core_experiences ?? {};
  requireValue(object(questions) && object(core), 'questions/core_experiences 객체 필요');
  const copy = new session.constructor(session.bank, { budget: session.budget });
  requireValue(!session.answers.size && !session.coreExperienceAnswers?.size, '응답 파일은 빈 세션에만 불러올 수 있습니다.');
  copy.importAnswers(questions);
  for (const [id, answer] of Object.entries(core)) {
    requireValue(/^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)), '잘못된 주요 활동 App ID');
    answerCoreExperience(copy, Number(id), answer, data);
  }
  session.importAnswers(questions);
  session.coreExperienceAnswers = copy.coreExperienceAnswers ?? new Map();
}

const goal = (status, rule) => ({ status, assessable: status !== 'insufficient',
  result: { supported: 'recommend', caution: 'consider_with_caution', insufficient: 'unknown', conflict: 'not_recommended' }[status], rule });

export function recommendGames(session, data = loadRecommendationFeatures(session.bank), { evidenceApplicability = null } = {}) {
  validateRecommendationFeatures(data, session.bank);
  if (evidenceApplicability !== null) validateEvidenceApplicability(evidenceApplicability, session, data);
  const separate = session.experienceSchema === 2 || Boolean(session.experienceAnswers?.size);
  const information = separate ? loadInformationExperiences().map(e => resolveInformationExperience(e.id, session.bank, data)) : [];
  const informationQuestions = separate ? loadExperienceQuestions(session.bank, { version: 2 }).questions : [];
  const legacyInformation = separate ? [...session.answers].flatMap(([qid, values]) => typeof values === 'object'
    ? Object.entries(values).filter(([facet]) => retiredInformationFacets.has(facet)).map(([facet, response]) => ({
      question_id: qid, facet_id: facet, response, reason: '과거 혼합·다른 범위의 응답 보존. 독립 경험에 자동 재사용하지 않음',
      provenance: structuredClone(session.responseProfile?.entries[`${qid}/${facet}`] ?? null) })) : []) : [];
  const legacy = new Map(session.results().map(game => [game.appid, game]));
  const results = session.bank.metadata.games.map(record => {
    const game = data.games.find(game => game.appid === record.appid);
    const observed = legacy.get(game.appid), positive = [], concerns = [], missing = [];
    const addMissing = (id, text, blocking, extra) => missing.push({ id, text, blocking_worth_trying: blocking, ...extra });
    const fact = dimension => game.dimensions[dimension]?.legacy_v09 ?? game.dimensions[dimension];
    const observedEvidence = new Map([...observed.positive, ...observed.concerns].map(entry => [entry.facet_id, entry]));

    for (const question of session.bank.questions.filter(q => q.enabled_in_10game_mvp && q.mode === 'independent_ratings')) {
      const isolatedAppid = isolatedQuestionAppid(session.bank, question.id);
      if (isolatedAppid !== undefined && isolatedAppid !== game.appid) continue;
      for (const facet of question.facets) {
        const response = session.answers.get(question.id)?.[facet.id];
        if (separate && retiredInformationFacets.has(facet.id)) continue;
        const example = facet.supported_examples.find(example => example.appid === game.appid);
        const evidence = observedEvidence.get(facet.id);
        const controlOrTime = ['D1', 'D2'].some(dimension => example?.source_dimensions?.includes(dimension)) &&
          question.dimension !== 'D3'; // Broad Q04 interest is not a second mandatory control answer.
        if (!example) {
          if (['like', 'avoid'].includes(response)) addMissing(`mapping_${facet.id}`,
            `${facet.id}: 해당 게임의 특징 매핑 미기록; 존재·부재를 추정하지 않음`, false,
            { question_id: question.id, facet_id: facet.id, response, knowledge: 'not_recorded',
              remediation: remediation('mapping_scope_review') });
          continue;
        }
        const linked = (example.source_dimensions ?? []).map(fact);
        const known = linked.length && linked.every(entry => entry && entry.status !== 'unknown');
        if (evidence && known) {
          const item = { ...structuredClone(evidence), kind: 'objective_feature_preference_link',
            ...(session.responseProfile?.entries[`${question.id}/${facet.id}`] ? {
              response_provenance: structuredClone(session.responseProfile.entries[`${question.id}/${facet.id}`]) } : {}),
            sources: example.source_dimensions.map(dimension => source(game, dimension)),
            feature_dimensions: example.source_dimensions.map(dimension => ({ dimension, status: fact(dimension).status })),
            importance: 'not_reported', // avoid is a concern, not an invented absolute veto.
            interpretation: '기록된 특징과 직접 응답의 연결이며 실제 만족·빈도는 미확인' };
          (response === 'like' ? positive : concerns).push(item);
        } else if (!known || !evidence && ['like', 'avoid'].includes(response)) {
          addMissing(`feature_${facet.id}`, `${facet.id}: 특징·판본·적용 범위 확인 필요`, Boolean(controlOrTime),
            { question_id: question.id, facet_id: facet.id, response: response ?? null, knowledge: 'feature_or_scope_unconfirmed',
              remediation: remediation(!known ? 'objective_feature' : 'mapping_scope_review') });
        }
        if (response === undefined || response === 'unknown') addMissing(`preference_${facet.id}`,
          `${facet.id}: ${response === 'unknown' ? '모름 응답' : '미응답'} — ${facet.text}`, Boolean(controlOrTime),
          { question_id: question.id, facet_id: facet.id, response: response ?? null, knowledge: response === 'unknown' ? 'unknown' : 'not_answered',
            remediation: remediation(controlOrTime ? 'control_time_preference' : 'user_preference',
              { kind: 'bank_facet', question_id: question.id, facet_id: facet.id }) });
      }
    }

    missing.push(...developmentMappingGaps(session.bank, game.appid));
    const informationAssessments = information.map(experience => {
      const response = session.experienceAnswers?.get(experience.id), binding = experience.bindings.find(b => b.appid === game.appid);
      const review = experience.deferred.find(entry => entry.appid === game.appid);
      const assessment = { semantic_id: experience.id, response: response ?? null,
        answer_state: response === undefined ? 'not_answered' : response,
        connection: binding?.usable ? 'recorded_for_scope' : binding ? 'source_unconfirmed' : review ? 'deferred' : 'not_recorded',
        reason: review?.reason ?? (binding ? binding.usable ? null
          : '등록한 근거 인용 또는 원문 확인 상태가 현재 연결 조건을 충족하지 않음. 사용자 선호로 보완하지 않음'
          : '이 경험의 특징 연결 미기록. 특징 부재가 아님') };
      if (!binding?.usable) {
        if (['like', 'avoid'].includes(response)) addMissing(`information_mapping:${experience.id}`,
          review?.reason ?? '독립 경험의 게임별 근거·적용 범위 미확인. 특징 부재를 뜻하지 않음', false,
          { semantic_id: experience.id, knowledge: assessment.connection, remediation: remediation('mapping_scope_review') });
        return assessment;
      }
      if (response === undefined || response === 'unknown') {
        addMissing(`information_preference:${experience.id}`, '독립 경험의 직접 예상 선호 미확인', false,
          { semantic_id: experience.id, knowledge: response ?? 'not_answered',
            remediation: remediation('user_preference', { kind: 'scoped_experience', experience_id: experience.id }) });
      } else if (['like', 'avoid'].includes(response)) {
        const q = informationQuestions.find(q => q.id === experience.question_id);
        const evidence = { kind: 'scoped_information_preference', semantic_id: experience.id,
          question_id: experience.question_id, text: q.targets[0].text, response,
          source_status: binding.source_status, scope_or_note: binding.scope, basis: binding.basis, limits: binding.limits,
          source: binding.source, sources: binding.dimensions.map(d => d.source),
          feature_dimensions: binding.dimensions.map(d => ({ dimension: d.dimension, status: d.status })),
          importance: 'not_reported',
          ...(session.responseProfile?.entries[informationSlot(experience.id)] ? {
            response_provenance: structuredClone(session.responseProfile.entries[informationSlot(experience.id)]) } : {}),
          interpretation: '검토한 독립 경험 범위의 예상 선호. 다른 정보 방식·전체 게임·예측 성공을 보증하지 않음' };
        (response === 'like' ? positive : concerns).push(evidence);
      }
      return assessment;
    });

    for (const dimension of coreDimensions) {
      const entry = fact(dimension);
      if (entry?.status !== 'confirmed') addMissing(`core_${dimension}`,
        `${dimension}: ${entry?.status === 'partial' ? '주요 특징이 부분 확인에 그침' : '주요 특징 미확인'}${entry ? ` (${entry.scope})` : ''}`,
        true, { knowledge: entry?.status ?? 'not_recorded', source: source(game, dimension),
          description: entry?.description ?? null, note: entry?.note ?? null,
          remediation: remediation('objective_feature') });
    }
    const main = fact('D3'), coreAnswer = session.coreExperienceAnswers?.get(game.appid);
    const coreResponse = coreAnswer && coreAnswer.evidence_ref === main?.evidence_ref ? coreAnswer.response : undefined;
    const coreEvidence = { kind: 'direct_core_experience_preference', response: coreResponse ?? null,
      ...(session.responseProfile?.entries[`core:${game.appid}:${main?.evidence_ref}`] ? {
        response_provenance: structuredClone(session.responseProfile.entries[`core:${game.appid}:${main?.evidence_ref}`]) } : {}),
      text: main?.description ?? '주요 활동 미확인', scope_or_note: main?.scope ?? '미확인',
      context_dimensions: coreDimensions.map(dimension => source(game, dimension)),
      source_status: main?.status ?? 'unknown', source: source(game, 'D3'),
      interpretation: 'D1~D3의 주요 활동·조작·시간 구조를 함께 제시한 직접 선호. 실제 만족이나 미기록 활동의 수용을 보증하지 않음' };
    if (coreResponse === 'like') positive.push(coreEvidence);
    else if (coreResponse === 'avoid') concerns.push({ ...coreEvidence, importance: 'core_experience_directly_avoided' });
    else addMissing('core_preference', '문서화된 주요 활동 전체의 직접 선호가 확인되지 않음. 일부 특징의 선호를 전체 활동으로 확대하지 않음',
      true, { knowledge: coreResponse ?? 'not_answered', source: source(game, 'D3'),
        remediation: remediation('core_experience_preference',
          { kind: 'core_experience', appid: game.appid, evidence_ref: main?.evidence_ref ?? null }) });

    const mode = observed.standard_mode;
    if (mode === 'not_recommended' || mode === 'caution') concerns.push({ kind: 'mode_compatibility',
      ...(session.responseProfile?.entries[observed.compatibility_evidence.facet_id
        ? `${observed.compatibility_evidence.question_id}/${observed.compatibility_evidence.facet_id}`
        : observed.compatibility_evidence.question_id] ? { response_provenance: structuredClone(session.responseProfile.entries[
          observed.compatibility_evidence.facet_id ? `${observed.compatibility_evidence.question_id}/${observed.compatibility_evidence.facet_id}`
            : observed.compatibility_evidence.question_id]) } : {}),
      text: mode === 'not_recommended' ? '기본 모드의 필수 박자 입력을 명시적으로 회피함' : '기본 모드의 박자 입력에 어려움을 보고함',
      ...structuredClone(observed.compatibility_evidence), alternative: structuredClone(observed.alternative),
      interpretation: '기본 모드에 한정. 대안 모드에는 긍정 근거를 전용하지 않음' });
    if (mode === 'unconfirmed') addMissing('mode_compatibility', '기본 모드의 박자 입력 적합성 미확인', true,
      { remediation: remediation('control_time_preference', { kind: 'bank_question', question_id: 'Q02-R' }) });

    const applicability = evidenceApplicability === null ? null : applyEvidenceApplicability(evidenceApplicability, session, game, positive, concerns);
    const conflict = (coreDimensions.every(dimension => fact(dimension)?.status === 'confirmed') && coreResponse === 'avoid') || mode === 'not_recommended';
    const sufficient = !missing.some(item => item.blocking_worth_trying) && coreResponse === 'like';
    const status = conflict ? 'conflict' : !sufficient ? 'insufficient' : concerns.length ? 'caution' : 'supported';
    const rule = conflict ? 'direct_core_avoidance_or_existing_required_mode_restriction'
      : !sufficient ? 'core_facts_or_direct_core_preference_or_control_preferences_missing'
      : concerns.length ? 'core_supported_with_unresolved_explicit_concerns' : 'core_supported_without_recorded_conflict';
    addMissing('replay_satisfaction', '반복 시 새로움·피로·지속 의향에 대한 직접 응답/관측이 없음. 초기화·해금·영구 강화의 존재를 반복 재미로 변환하지 않음', false,
      { blocking_worth_replaying: true, source: source(game, 'D5'), remediation: remediation('unsupported_judgment') });
    return { appid: game.appid, name: game.name, status, assessment_scope: 'documented_base_game_experience',
      edition_scope: game.edition_scope,
      positive, concerns, missing,
      ...(applicability === null ? {} : { evidence_applicability: applicability }),
      ...(separate ? { information_assessments: informationAssessments } : {}),
      core_experience_question: main && main.status !== 'unknown' ? coreExperienceQuestion(session, game.appid, data) : null,
      sufficiency: { sufficient_for_trying: sufficient && !conflict, blocking_ids: missing.filter(item => item.blocking_worth_trying).map(item => item.id) },
      objective_core: coreDimensions.map(dimension => ({ dimension, ...structuredClone(fact(dimension) ?? { status: 'unknown' }), source: source(game, dimension) })),
      worth_trying: goal(status, rule),
      worth_replaying: goal('insufficient', 'no_direct_longitudinal_replay_evidence'),
    };
  });
  const statusCounts = Object.fromEntries(states.map(status => [status, results.filter(game => game.status === status).length]));
  return { policy_version: '1.0', gap_contract_version: '1.0', feature_document: FEATURE_PATH,
    ...(evidenceApplicability === null ? {} : { evidence_applicability_policy: 'evidence-applicability-policy/1', execution_scope: 'explicit_development_policy' }),
    ...(separate ? { information_schema_version: 'information-experiences/1',
      legacy_information_records: legacyInformation,
      information_connection_reviews: information.map(e => ({ semantic_id: e.id, bindings: e.bindings, deferred: e.deferred })) } : {}),
    policy: {
      sufficiency: 'D1/D2/D3 확인 + 세 차원의 주요 활동·조작·시간 구조 묶음에 직접 like + 기록된 조작/시간 항목 응답 확인. partial은 보수적으로 보류.',
      concerns: evidenceApplicability === null ? '일반 avoid는 상쇄하거나 자동 제외하지 않음. 직접 주요 활동 회피 또는 기존 필수 모드 제한은 충돌.'
        : '검토된 같은 게임·메커니즘·전체 적용 범위에서만 일반 근거의 사용을 조정. 원래 근거·응답은 보존하며 충분성·주요 활동/모드 충돌 규칙은 유지.',
      ranking: '점수·순위 없음. 추천 근거가 충분한 게임만 recommended_appids에 포함.',
      user_experience: '보관된 v0.10 사용자 경험은 recommendation_use=excluded. 현재 사용자 응답으로 자동 적용하거나 다른 게임에 일반화하지 않음.',
      replay: '현재 입력으로 반복 만족은 평가 불가. worth_trying과 별도로 보류.',
    },
    core_experience_answers: structuredClone(Object.fromEntries([...(session.coreExperienceAnswers ?? [])].sort(([a], [b]) => a - b))),
    recommended_appids: results.filter(game => game.status === 'supported').map(game => game.appid),
    conditional_appids: results.filter(game => game.status === 'caution').map(game => game.appid),
    status_counts: statusCounts,
    diagnostic: statusCounts.insufficient === results.length
      ? '전부 보류: 주요 활동 직접 응답과 핵심 특징의 확인 상태를 확인해야 함. 추천 성능 검증 성공을 뜻하지 않음.'
      : '규칙에 따른 판단이며 실제 추천 만족도 검증은 아직 수행하지 않음.',
    games: results };
}

export function formatRecommendations(report) {
  const counts = report.status_counts;
  const lines = ['\n실제 추천 판단 · worth_trying / worth_replaying (점수·순위 없음)',
    `판정 집계: 충분 ${counts.supported} / 우려 ${counts.caution} / 보류 ${counts.insufficient} / 충돌 ${counts.conflict}`, report.diagnostic];
  for (const game of report.games) {
    lines.push(`\n- ${game.name} (App ID ${game.appid}): ${STATUS_LABELS[game.status]}`);
    lines.push(`  긍정: ${game.positive.map(item => `${item.text} [${item.scope_or_note ?? '기본 모드'}]`).join(' / ') || '확인된 긍정 근거 없음'}`);
    lines.push(`  우려: ${game.concerns.map(item => concernExplanation(game.appid, item)?.concern ?? item.text).join(' / ') || '현재 응답에서 확인된 우려 없음 (우려 부재의 증명은 아님)'}`);
    lines.push(...[...new Set(concernExplanationDetails(game).map(row => row.unconfirmed_summary))]
      .map(text => `  추가 확인 필요: ${text}`));
    const blocking = game.missing.filter(item => item.blocking_worth_trying);
    lines.push(`  부족: ${blocking.map(item => item.text).join(' / ') || '시도 판단의 필수 근거 충족'}`);
    lines.push(`  worth_trying: ${game.worth_trying.result} · 판단 ${game.worth_trying.assessable ? '가능' : '보류'}`,
      '  worth_replaying: unknown · 반복 만족 근거 부족',
      '  모든 미확인 항목·출처·적용 범위: :json / --json');
  }
  return lines.join('\n');
}
