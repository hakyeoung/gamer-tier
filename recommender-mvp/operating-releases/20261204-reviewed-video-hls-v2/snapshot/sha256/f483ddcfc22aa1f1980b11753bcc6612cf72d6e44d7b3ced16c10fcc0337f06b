// Local pilot orchestration. Judgments and response semantics belong to the existing engine.
import { randomUUID } from 'node:crypto';
import { loadDevelopmentCatalog } from '../development-catalog.mjs';
import { loadReviewedFeatureSet } from '../reviewed-features.mjs';
import { createDevelopmentSession } from '../development-session.mjs';
import { initializeResponseProfile, exportResponseProfile } from '../response-profile.mjs';
import { AdaptiveQuestionsV2 } from '../question-planner-v2.mjs';
import { CandidateFlow } from '../experiments/candidate-flow-2026-11-14/flow.mjs';
import { buildRecommendationList } from '../recommendation-list.mjs';
import { createCandidateContext, applyCandidateScope, candidateAppids } from '../candidate-context.mjs';

export async function createPilot({ synthetic = false, reviewedVersion = 2, anchors = [], referenceInput, trustedObservations, release = null, candidatePolicy = null } = {}) {
  // Web callers pass a validated server-side release; standalone CLI retains its legacy input.
  const input = release?.input ?? await loadDevelopmentCatalog();
  if (!release && (input.input.approved_appids.length || input.bank.metadata.games.length !== 10))
    throw new Error('이번 테스트는 기존 개발용 10개만 사용합니다. 후보 집합 변경은 별도 검토가 필요합니다.');
  const reviewed = release ? { features: release.features, featureInput: release.featureInput }
    : loadReviewedFeatureSet(input.bank, { version: reviewedVersion });
  let activity = null;
  if (referenceInput !== undefined || !Array.isArray(anchors) || anchors.length) {
    const { setupActivityDiscovery, setupReleaseActivityDiscovery, setupReferenceDiscovery } = await import('../activity-discovery.mjs');
    const inputs = { bank: input.bank, ...reviewed };
    if (referenceInput !== undefined) {
      if (!release || !Array.isArray(anchors) || anchors.length) throw Object.assign(new Error('복수 참고 입력에는 승인 릴리스와 독립 입력이 필요합니다.'), { code: 'invalid_activity_anchors' });
      activity = setupReferenceDiscovery(referenceInput, inputs, release.registry, { trustedObservations });
    } else activity = release ? setupReleaseActivityDiscovery(anchors, inputs, release.registry) : setupActivityDiscovery(anchors, inputs);
  }
  const session = createDevelopmentSession(input);
  const id = randomUUID();
  initializeResponseProfile(session, { id: `pilot:${id}`, version: 1,
    kind: synthetic ? 'synthetic' : 'current_user',
    source: { kind: synthetic ? 'synthetic_test' : 'direct_cli_input', reference: `pilot:${id}` } });
  const planner = new AdaptiveQuestionsV2(session, { features: reviewed.features, registryVersion: 2, maxQuestions: 12, activity });
  const pilot = { id, input, ...reviewed, session, planner, synthetic, ...(activity ? { activity } : {}),
    ...(release ? { release: release.receipt } : {}),
    createdAt: new Date().toISOString(), flow: null, rawInputs: [],
    feedback: { schema_version: 'pilot-feedback/1', session_id: id,
      kind: synthetic ? 'synthetic_test' : 'user_feedback', recommendation_input: false,
      actual_play_satisfaction: 'unknown', games: [], process: [], events: [] } };
  if (candidatePolicy !== null) {
    pilot.candidateContext = createCandidateContext(pilot, candidatePolicy);
    activity?.useNewCandidates();
    applyCandidateScope(pilot);
  }
  return pilot;
}

export function envelope(pilot) {
  return { schema_version: 'development-response/1', input_sha256: pilot.input.input.input_sha256,
    response_profile: exportResponseProfile(pilot.session) };
}

export function startCandidateStage(pilot, { clock } = {}) {
  pilot.flow ??= new CandidateFlow({ input: pilot.input, envelope: envelope(pilot),
    features: pilot.features, featureInput: pilot.featureInput, responseFeatures: pilot.features,
    reviewedRelease: Boolean(pilot.release), id: pilot.id, clock });
  return pilot.flow;
}

export function pilotSnapshot(pilot, { visibleAppids = candidateAppids(pilot) } = {}) {
  const flow = pilot.flow?.snapshot();
  const report = flow?.current_recommendation ?? pilot.planner.report();
  return { schema_version: 'pilot-session/1', session_id: pilot.id,
    kind: pilot.synthetic ? 'synthetic_test' : 'local_user_test', created_at: pilot.createdAt,
    catalog: { role: pilot.input.input.execution_scope === 'isolated_development_experiment'
      ? 'reviewed_release' : 'existing_development_ten', approved_additional_games: 0,
      ...(pilot.release ? { release: structuredClone(pilot.release) } : {}),
      reviewed_feature_version: pilot.featureInput.version,
      frozen_before_user_evaluation: true, holdout_overlap: 'not_checked',
      input: pilot.input.input, features: pilot.featureInput,
      games: pilot.features.games.map(game => ({ appid: game.appid, name: game.name,
        core_statuses: Object.fromEntries(['D1', 'D2', 'D3'].map(d => [d, game.dimensions[d].status])) })) },
    response_envelope: flow?.response_envelope ?? envelope(pilot),
    questionnaire: { limit: 12, history: pilot.planner.history,
      automatic_exposures: pilot.planner.newExposures.size,
      selected_activity_exposures: flow?.metrics.activity_questions_presented ?? 0 },
    ...(pilot.activity ? { activity_discovery: pilot.activity.snapshot() } : {}),
    ...(pilot.candidateContext ? { candidate_context: structuredClone(pilot.candidateContext) } : {}),
    raw_inputs: structuredClone(pilot.rawInputs), candidate_flow: flow ?? null,
    recommendation: report, recommendation_list: buildRecommendationList(report, {
      visibleAppids: pilot.candidateContext ? candidateAppids(pilot, visibleAppids) : visibleAppids }) };
}

export const GAME_FEEDBACK = [
  ['known_before', '추천 전에 이미 알고 있던 게임인가요?'],
  ['owned', '이미 보유한 게임인가요?'],
  ['played', '이미 플레이한 게임인가요?'],
  ['interest_after_recommendation', '이번 설명과 결과를 보고 관심이 생겼나요?'],
  ['wishlist_consideration', '찜 목록 추가를 고려하나요?'],
  ['purchase_consideration', '구매를 고려하나요?'],
];
export const PROCESS_FEEDBACK = [
  ['questions_hard_to_understand', '질문을 이해하기 어려웠나요?'],
  ['too_many_questions', '질문이 지나치게 많았나요?'],
  ['reasons_convincing', '추천 이유가 납득되나요?'],
  ['selectable_game_found', '실제로 선택해 볼 만한 게임이 있었나요?'],
];
export const emptyFeedback = fields => Object.fromEntries(fields.map(([key]) => [key, 'unknown']));

export function feedbackRecord(pilot, appid = null, { snapshot = pilotSnapshot(pilot) } = {}) {
  const game = appid === null ? null : snapshot.recommendation.games.find(g => g.appid === appid);
  if (appid !== null && !game) throw new Error('이번 후보 집합의 게임만 평가할 수 있습니다.');
  const record = { id: randomUUID(), recorded_at: new Date().toISOString(),
    answers: emptyFeedback(appid === null ? PROCESS_FEEDBACK : GAME_FEEDBACK),
    reason_raw: null, completed: false,
    // Preserve the actual report seen, including zero recommendations and non-main status.
    recommendation_at_feedback: snapshot.recommendation_list,
    ...(game ? { appid, name: game.name, engine_status: game.status,
      presented_as: game.status === 'supported' ? 'main' : game.status === 'caution' ? 'conditional' : 'not_recommended' } : {}) };
  pilot.feedback[game ? 'games' : 'process'].push(record);
  return record;
}
