// Development orchestration only. Reactions never become preference answers.
import { randomUUID, createHash } from 'node:crypto';
import { createDevelopmentSession } from '../../development-session.mjs';
import { formatCoreExperienceQuestion, validateRecommendationFeatures, FEATURE_PATH, recommendGames as recommendBaseline } from '../../recommendation.mjs';
import { recommendWithDDCampaignReview as recommendGames, describeDDCampaignApplication } from '../../dd-campaign-application.mjs';
import { exportResponseProfile, recordCorePreference } from '../../response-profile.mjs';
import { RATINGS } from '../../policy.mjs';
import { buildCandidateDiscovery, discoveryCards, projectGeneralSession, projectSpatialInterview } from '../candidate-discovery-2026-11-14/discovery.mjs';
import { buildSpatialShadow } from '../spatial-shadow-2026-11-14/shadow.mjs';
import { classifyReadiness, formatPreflight, meaning } from './readiness.mjs';
import { admissionSummary } from '../../development-catalog.mjs';
import { concernExplanation, discoveryConcernExplanation, concernExplanationDetails } from '../../concern-explanations.mjs';
import { buildRecommendationList, formatRecommendationList } from '../../recommendation-list.mjs';

const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
const clone = structuredClone;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const REACTIONS = { learn_more: '더 알아보고 싶음', defer: '일단 보류', not_interested: '관심 없음' };
const spatialLabels = { room_area_traversal: '방·구역 통과', place_discovery: '장소 탐색·발견',
  fixed_area_character_control_context: '직접 캐릭터 조작 중 고정 지역 진행', fixed_area_strategy_context: '전략 중심 고정 지역 진행',
  route_destination_choice: '경로·목적지 선택', exhaustive_hidden_search: '과도한 숨은 요소 수색',
  new_spaces_few_decisions_scenario: '새 공간 진행과 적은 판단 기회' };
const describe = group => [...new Set(group.claims.map(row => spatialLabels[row.text] ?? row.text))].join(' / ');

export class CandidateFlow {
  #session; #input; #base; #initial; #discovery; #events = []; #pending = null; #clock; #id; #features; #featureInput; #visible; #responseInputReuse;
  constructor({ input, envelope, spatialInputs = null, features = null, featureInput = null, responseFeatures = undefined,
    visibleAppids = null, reviewedRelease = false, responseInputReuse = null, id = randomUUID(), clock = () => new Date().toISOString() }) {
    const admitted = admissionSummary(input.bank), isolated = admitted?.execution_scope === 'isolated_development_experiment';
    requireValue(input.input.approved_appids.length === 0 && (input.bank.metadata.games.length === 10 ||
      isolated && input.bank.metadata.games.length === 10 + admitted.experiment_appids.length),
    'Existing ten or an explicitly registered isolated development input required; no extra admissions');
    const roster = isolated && !reviewedRelease ? admitted.experiment_appids : input.bank.metadata.games.map(g => g.appid);
    this.#visible = clone(visibleAppids ?? roster);
    requireValue(Array.isArray(this.#visible) && this.#visible.length > 0 && new Set(this.#visible).size === this.#visible.length &&
      this.#visible.every(id => roster.includes(id)),
    'Displayed candidates must belong to the verified input');
    this.#input = input;
    this.#responseInputReuse = clone(responseInputReuse);
    // Historical answers may belong to the original facts even when diagnostic facts are unknown.
    // New D3 responses must explicitly select their own source input; never try a fallback on failure.
    this.#session = createDevelopmentSession(input, envelope, { features: responseFeatures });
    this.#base = exportResponseProfile(this.#session);
    requireValue(['current_user', 'synthetic'].includes(this.#base.profile.kind), 'Explicit current-user or synthetic profile required');
    requireValue(typeof id === 'string' && id.trim(), 'Flow ID required');
    this.#id = id; this.#clock = clock;
    requireValue(features === null || featureInput?.document && Array.isArray(featureInput.evidence_refs), 'Explicit reviewed feature input metadata required');
    this.#features = features === null ? undefined : clone(validateRecommendationFeatures(features, input.bank));
    this.#featureInput = clone(featureInput);
    this.#initial = { recommendation: this.#recommendation() };
    this.#discovery = buildCandidateDiscovery({ bank: input.bank, profile: this.#base, spatialInputs, features: this.#features, responseFeatures });
    if (this.#features) {
      const general = projectGeneralSession(input.bank, this.#base, responseFeatures).session, baseline = this.#recommendation(general);
      const spatial = spatialInputs === null ? null : buildSpatialShadow({ session: general, spatial: spatialInputs.features,
        scopes: spatialInputs.scopes, interview: projectSpatialInterview(spatialInputs.interview), baseline });
      this.#discovery.games = discoveryCards(baseline, spatial);
      this.#discovery.feature_input = clone(this.#featureInput);
    }
    this.#discovery.games = this.#discovery.games.filter(game => this.#visible.includes(game.appid));
  }
  #event(type, data) {
    const event = { sequence: this.#events.length + 1, recorded_at: this.#clock(), type,
      source: { kind: this.#base.profile.kind === 'synthetic' ? 'synthetic_test' : 'direct_cli_input',
        reference: `candidate-flow:${this.#id}` }, ...clone(data) };
    this.#events.push(event); return clone(event);
  }
  card(appid) {
    requireValue(Number.isSafeInteger(appid), 'Integer development game ID required');
    const card = this.#discovery.games.find(row => row.appid === appid);
    requireValue(card, this.#input.input.execution_scope === 'isolated_development_experiment'
      ? 'Game is not in the displayed development candidates' : 'Game is not in the existing development ten');
    return clone(card);
  }
  cards() { return this.#discovery.games.map(row => this.card(row.appid)); }
  presented(appids) {
    requireValue(Array.isArray(appids) && appids.length > 0, 'Presented game IDs required');
    appids.forEach(id => this.card(id));
    return this.#event('cards_presented', { appids, source: { kind: 'application', reference: 'candidate-card-render' },
      stage: 'candidate_discovery', user_reading_not_observed: true });
  }
  reaction(appid, reaction, reason = null) {
    this.card(appid);
    requireValue(this.#pending === null, 'Answer or cancel the pending activity question first');
    requireValue(Object.hasOwn(REACTIONS, reaction) && (reason === null || typeof reason === 'string'), 'Invalid discovery reaction/reason');
    return this.#event('candidate_reaction', { appid, reaction, stage: 'candidate_discovery',
      reason_raw: reason, reason_mechanism_review: 'not_reviewed',
      converted_to_core_or_mechanism_preference: false, converted_to_play_satisfaction: false });
  }
  #latestReaction(appid) { return this.#events.findLast(row => row.type === 'candidate_reaction' && row.appid === appid); }
  prepareActivity(appid) {
    this.card(appid);
    requireValue(this.#pending === null, 'An activity question is already pending');
    const reaction = this.#latestReaction(appid);
    requireValue(reaction?.reaction === 'learn_more', 'Explicit learn_more reaction required for this game');
    const before = this.#official(appid);
    const preflight = this.#event('assessment_preflight', { appid, readiness: classifyReadiness(before),
      known_before_question_blocking_ids: before.sufficiency.blocking_ids,
      source: { kind: 'application', reference: 'existing missing/remediation contract' } });
    if (!before.core_experience_question) return { kind: 'data_blocked', preflight };
    const question = clone(before.core_experience_question);
    const existing = this.#session.coreExperienceAnswers.get(appid);
    if (existing?.evidence_ref === question.evidence_ref) {
      return { kind: 'existing_answer_reused', preflight, assessment: this.#assess(appid, reaction, 'existing_direct_answer', before) };
    }
    const event = this.#event('activity_question_presented', { appid, reaction_sequence: reaction.sequence,
      source: { kind: 'application', reference: 'existing-core-experience-question' },
      question_version: 'core-experience/1', question, response_basis: 'description_based_expected_preference',
      actual_play_required: false });
    this.#pending = { appid, question, reaction, event, before };
    return { kind: 'question', preflight, question: clone(question), question_sequence: event.sequence };
  }
  answerActivity(appid, response) {
    requireValue(this.#pending?.appid === appid, 'No matching selected activity question is pending');
    requireValue(RATINGS.includes(response), 'Use like / avoid / neutral / unknown');
    const pending = this.#pending;
    recordCorePreference(this.#session, pending.question, response, this.#features,
      `candidate-flow:${this.#id}:question:${pending.event.sequence}`);
    this.#event('activity_answer', { appid, response, question_sequence: pending.event.sequence,
      question_version: 'core-experience/1', evidence_ref: pending.question.evidence_ref,
      response_basis: 'description_based_expected_preference', actual_satisfaction_inferred: false });
    this.#pending = null;
    return this.#assess(appid, pending.reaction, 'new_explicit_activity_answer', pending.before);
  }
  cancelActivity(reason = 'user_back') {
    requireValue(this.#pending, 'No activity question is pending');
    const { appid, event } = this.#pending;
    this.#pending = null;
    return this.#event('activity_question_skipped', { appid, question_sequence: event.sequence, reason, preference_created: false });
  }
  #recommendation(session = this.#session) {
    // Read-only general projections never consume stored game-specific taste.
    const report = session === this.#session ? recommendGames(session, this.#features) : recommendBaseline(session, this.#features);
    if (!this.#featureInput) return report;
    // The existing engine emits historical default source paths for explicit inputs.
    // Qualify only the reviewed evidence refs; judgments remain the raw engine's values.
    const refs = new Set(this.#featureInput.evidence_refs);
    const claims = new Map((this.#featureInput.claims ?? []).map(row => [row.evidence_ref, row]));
    const qualify = value => {
      if (!value || typeof value !== 'object') return;
      if (value.document === FEATURE_PATH && refs.has(value.evidence_ref)) {
        const claim = claims.get(value.evidence_ref);
        value.engine_default_document = value.document;
        value.document = claim?.document ?? this.#featureInput.document;
        if (claim) {
          value.document_sha256 = claim.document_sha256; value.locator = claim.locator;
          value.feature_set_document = this.#featureInput.document;
        }
      }
      Object.values(value).forEach(qualify);
    };
    qualify(report); report.explicit_feature_input = clone(this.#featureInput);
    return report;
  }
  #official(appid) { return clone(this.#recommendation().games.find(g => g.appid === appid)); }
  details(appid) { const game = this.#official(appid); this.card(appid);
    const explanations = concernExplanationDetails(game);
    return { stage: 'details_only', feature_input: clone(this.#featureInput), discovery: this.card(appid),
      official: game, readiness: classifyReadiness(game),
      ...(explanations.length ? { concern_explanations: explanations } : {}) }; }
  #assess(appid, reaction, answerUse, before) {
    const final = this.#official(appid), initial = this.#initial.recommendation.games.find(g => g.appid === appid);
    const answer = this.#session.coreExperienceAnswers.get(appid);
    return this.#event('recommendation_assessment', { appid, stage: 'existing_recommendation_judgment',
      source: { kind: 'application', reference: 'developmentReport; existing recommendation engine' },
      reaction_sequence: reaction.sequence, selection_reaction: reaction.reaction, selection_reason_raw: reaction.reason_raw,
      selection_reason_interpretation: 'not_inferred; ask the user if causal attribution is needed',
      activity_answer_use: answerUse, activity_answer: clone(answer), discovery_evidence: this.card(appid),
      original_official: initial, before_activity_answer: before, official: final,
      newly_confirmed_positive: final.positive.filter(row => !before.positive.some(old => JSON.stringify(old) === JSON.stringify(row))),
      resolved_blocking_ids: before.sufficiency.blocking_ids.filter(id => !final.sufficiency.blocking_ids.includes(id)),
      known_before_question_blocking_ids: before.sufficiency.blocking_ids,
      newly_observed_blocking_ids: final.sufficiency.blocking_ids.filter(id => !before.sufficiency.blocking_ids.includes(id)),
      readiness: classifyReadiness(final),
      remaining_blocking_ids: final.sufficiency.blocking_ids,
      reaction_and_activity_are_distinct: true, spatial_shadow_used_in_official_calculation: false,
      new_rule_or_preference_inference: false });
  }
  snapshot() {
    return clone({ schema_version: 'candidate-selection-flow/1', record_version: 2, flow_id: this.#id,
      kind: this.#base.profile.kind === 'synthetic' ? 'synthetic_boundary_example' : 'development_user_session',
      source_profile: { ...this.#base.profile, canonical_sha256: digest(this.#base), modified: false },
      input_sha256: this.#input.input.input_sha256,
      ...(this.#input.input.execution_scope === 'isolated_development_experiment' ? {
        isolated_input: clone(this.#input.input), visible_appids: clone(this.#visible),
        ...(this.#responseInputReuse ? { response_input_reuse: clone(this.#responseInputReuse) } : {}) } : {}),
      feature_input: clone(this.#featureInput),
      discovery: this.#discovery, initial_recommendation: this.#initial.recommendation,
      events: this.#events, pending_activity: this.#pending ? { appid: this.#pending.appid, question_sequence: this.#pending.event.sequence } : null,
      metrics: { candidates_presented: new Set(this.#events.filter(e => e.type === 'cards_presented').flatMap(e => e.appids)).size,
        activity_questions_presented: this.#events.filter(e => e.type === 'activity_question_presented').length,
        explicit_new_activity_answers: this.#events.filter(e => e.type === 'activity_answer').length,
        existing_activity_answers_reused: this.#events.filter(e => e.type === 'recommendation_assessment' && e.activity_answer_use === 'existing_direct_answer').length,
        actual_question_burden_reduction: 'not_measured', actual_user_reading_or_reason_attribution: 'not_inferred' },
      current_recommendation: this.#recommendation(),
      response_envelope: { schema_version: 'development-response/1', input_sha256: this.#input.input.input_sha256,
        response_profile: exportResponseProfile(this.#session) } });
  }
}

export function formatCard(card, reaction = null) {
  const facts = card.activity_review.preview?.context ?? [];
  const concerns = card.concerns.map(g => discoveryConcernExplanation(card.appid, g)?.short ??
    `${describe(g)}${g.confirmation === 'confirmed' ? '' : ' [부분 근거]'}`);
  return [`\n[후보 탐색 · 확정 추천 아님] ${card.name} (${card.appid}) — ${card.evidence_label}`,
    ...(reaction ? [`나의 탐색 반응: ${REACTIONS[reaction]}`] : []),
    `확인된 관심 요소: ${card.confirmed_positive_elements.map(describe).join(' / ') || '미확인 — 긍정으로 취급하지 않음'}`,
    `부분 근거: ${card.limited_positive_elements.map(describe).join(' / ') || '없음'}`,
    `우려: ${concerns.join(' / ') || '현재 연결 없음; 우려가 없다는 보증은 아님'}`,
    `객관 특징: ${facts.map(f => `${f.dimension}=${f.status} (${f.scope})`).join('; ') || '미확인'}`,
    `공간 근거 범위: ${card.spatial_review.coverage === 'not_reviewed_for_this_game' ? '미검수' : '검수한 게임·국면에 한정; 경로·수색 등 보류 정보 유지'}`,
    `필수 조작·시간 미응답: ${card.user_preference_gaps.filter(g => g.blocking_worth_trying).map(g => `${g.question_id ?? g.id}${g.facet_id ? '/' + g.facet_id : ''}`).join(', ') || '현재 연결의 별도 항목 없음'}`,
    `객관 정보 부족: ${card.objective_feature_gaps.map(g => g.text).join(' / ') || '현재 필수 검사에서 별도 항목 없음'}`,
    `상세 정보: details ${card.appid} (선택 정보·매핑·원문 범위)`].join('\n');
}

export function formatActivity(question) {
  return [formatCoreExperienceQuestion(question), `확인 범위: ${question.context.map(d => `${d.dimension}=${d.status}`).join(', ')}. 원문은 details ${question.appid}`,
    '이 질문은 후보 선택 반응과 별개입니다. 미확인 사실을 답변으로 확정하지 않습니다.',
    'like / avoid / neutral / unknown (또는 1 / 2 / 3 / 4), :back=응답 없이 돌아가기'].join('\n');
}

export function formatAssessment(event) {
  const g = event.official, r = event.readiness ?? classifyReadiness(g);
  const explanations = concernExplanationDetails(g);
  const evidence = rows => rows.map(row => row.kind === 'direct_core_experience_preference' ? `문서화된 주요 활동 묶음: ${row.response}`
    : row.text ?? `${row.kind}: ${row.response}`).join(' / ') || '없음';
  const gaps = rows => rows.map(row => `${row.id}: ${row.text}`).join(' / ') || '없음';
  return [`\n[기존 추천 판단] ${g.name} (${g.appid})`,
    `공식 판단: ${event.before_activity_answer.status} → ${g.status}`,
    `판단 의미: ${meaning(g.status)}`,
    `이번 응답으로 새롭게 확인된 긍정: ${evidence(event.newly_confirmed_positive ?? [])}`,
    `해소된 필수 부족: ${event.resolved_blocking_ids.map(id => id === 'core_preference' ? 'core_preference (주요 활동 묶음의 직접 선호 확인)' : id).join(', ') || '없음'}`,
    `남은 사용자 필수 응답: ${gaps(r.user_required)}`,
    `남은 시스템 데이터 검수: ${gaps(r.data_required)}`,
    ...(r.engine_required.length || r.other_required.length ? [`남은 시스템 판단 범위 검토: ${gaps([...r.engine_required, ...r.other_required])}`] : []),
    ...(r.data_required.some(row => event.known_before_question_blocking_ids?.includes(row.id))
      ? ['위 데이터 부족 중 질문 전부터 확인된 조건은 추가 사용자 답변으로 해소할 수 없습니다.'] : []),
    `답변 후 새로 발견된 필수 부족: ${(event.newly_observed_blocking_ids ?? []).join(', ') || '없음'}`,
    `탐색 반응: ${REACTIONS[event.selection_reaction]} / 이유 원문: ${event.selection_reason_raw ?? '(미제공)'}`,
    `탐색 관심 요소 (확정 추천 아님): ${event.discovery_evidence.confirmed_positive_elements.map(describe).join(' / ') || '미확인'}`,
    `탐색 부분 근거: ${event.discovery_evidence.limited_positive_elements.map(describe).join(' / ') || '없음'}`,
    `탐색 우려: ${event.discovery_evidence.concerns.map(group => discoveryConcernExplanation(g.appid, group)?.short ??
      `${describe(group)}${group.confirmation === 'confirmed' ? '' : ' [부분 근거]'}`).join(' / ') || '현재 연결 없음'}`,
    `활동 응답: ${event.activity_answer.response} (${event.activity_answer_use === 'existing_direct_answer' ? '기존 직접 응답 재사용; 재질문 없음' : '새 직접 응답'})`,
    `공식 긍정: ${evidence(g.positive)}`,
    `공식 우려: ${g.concerns.map(row => concernExplanation(g.appid, row)?.concern ??
      evidence([row])).join(' / ') || '없음'}`,
    ...[...new Set(explanations.map(row => row.unconfirmed_summary))].map(text => `추가 확인 필요: ${text}`),
    ...(g.stored_preference_application ? [describeDDCampaignApplication(g)] : []),
    `남은 필수 부족: ${event.remaining_blocking_ids.join(', ') || '없음'}`,
    `필수 조건이 아닌 추가 정보는 details ${g.appid}에서 확인할 수 있습니다.`,
    '탐색 공간 근거는 별도 진단이며 위 공식 계산에 사용되지 않았습니다.',
    '선택 이유의 메커니즘 해석·선호 변환은 하지 않았습니다. 선택과 활동 응답의 값이 달라도 자동 충돌로 보지 않습니다.'].join('\n');
}

export async function runCandidateFlow(flow, { read, write, checkpoint = () => {} }) {
  function showRecommendations(includeRemaining = false) {
    const snapshot = flow.snapshot();
    const view = buildRecommendationList(snapshot.current_recommendation, {
      visibleAppids: flow.cards().map(game => game.appid), isolated: Boolean(snapshot.isolated_input) });
    write(formatRecommendationList(view, { includeRemaining }));
  }
  function showCards(ids = flow.cards().map(g => g.appid)) {
    flow.presented(ids);
    checkpoint(flow.snapshot());
    const events = flow.snapshot().events;
    for (const id of ids) write(formatCard(flow.card(id), events.findLast(e => e.type === 'candidate_reaction' && e.appid === id)?.reaction));
  }
  write('개발용 후보 탐색 → 선택한 게임만 주요 활동 확인 → 기존 추천 판단');
  write('순위·점수 없음. 먼저 모든 게임의 활동 선호를 답할 필요가 없습니다.');
  showCards();
  showRecommendations();
  write('select <ID>=플레이 방식 확인·추천 판단 / hold <ID>=보류 / exclude <ID>=관심 없음 / show <ID> / details <ID> / list / recommendations [all] / :quit');
  while (true) {
    const line = await read('후보 명령:');
    if (line === null || line.trim() === ':quit') break;
    if (['recommendations', 'recommendations all'].includes(line.trim())) {
      showRecommendations(line.trim() === 'recommendations all'); continue;
    }
    if (line.trim() === 'list') { showCards(); continue; }
    const match = /^(select|hold|exclude|show|details)\s+([1-9]\d*)$/.exec(line.trim());
    if (!match) { write('명령과 개발용 게임 ID를 입력해 주세요.'); continue; }
    const [, command, rawId] = match, appid = Number(rawId);
    try { flow.card(appid); } catch (error) { write(error.message); continue; }
    if (command === 'show') { showCards([appid]); continue; }
    if (command === 'details') { write(JSON.stringify(flow.details(appid), null, 2)); continue; }
    const reason = await read('이 후보를 선택·보류·관심 없음으로 고른 이유 (선택 사항; Enter=이유 없이 계속, :cancel=후보 명령 취소):');
    if (reason === null) break;
    if (reason === ':cancel') continue;
    const reaction = { select: 'learn_more', hold: 'defer', exclude: 'not_interested' }[command];
    flow.reaction(appid, reaction, reason === '' ? null : reason);
    checkpoint(flow.snapshot());
    write(`${REACTIONS[reaction]} 기록. 주요 활동 응답·실제 만족도로 변환하지 않습니다.`);
    if (reaction !== 'learn_more') continue;
    const prepared = flow.prepareActivity(appid);
    checkpoint(flow.snapshot());
    write(formatPreflight(prepared.preflight));
    if (prepared.kind === 'data_blocked') { write('활동 자체가 미확인이라 질문을 열지 않았습니다. 후보 탐색으로 돌아갑니다.'); continue; }
    if (prepared.kind === 'existing_answer_reused') { write(formatAssessment(prepared.assessment)); showRecommendations(); continue; }
    write(formatActivity(prepared.question));
    let ended = false;
    while (true) {
      const answer = await read('주요 활동 예상 선호:');
      if (answer === null || answer.trim() === ':quit') { flow.cancelActivity('session_end_without_answer'); checkpoint(flow.snapshot()); ended = true; break; }
      if (answer.trim() === ':back') { flow.cancelActivity(); checkpoint(flow.snapshot()); write('활동 응답 없이 후보 탐색으로 돌아갑니다.'); break; }
      const value = /^[1-4]$/.test(answer.trim()) ? RATINGS[Number(answer.trim()) - 1] : answer.trim();
      if (!RATINGS.includes(value)) { write('like / avoid / neutral / unknown 또는 :back을 입력해 주세요.'); continue; }
      const assessment = flow.answerActivity(appid, value); checkpoint(flow.snapshot());
      write(formatAssessment(assessment)); showRecommendations(); break;
    }
    if (ended) break;
  }
  showRecommendations();
  return flow.snapshot();
}
