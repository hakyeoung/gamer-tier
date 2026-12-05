// Stage A only: reuse scoped engine evidence, never infer whole-game answers or rank games.
import { Session } from '../../engine.mjs';
import { importResponseProfile, exportResponseProfile } from '../../response-profile.mjs';
import { recommendGames } from '../../recommendation.mjs';
import { buildSpatialShadow, CONDITIONS } from '../spatial-shadow-2026-11-14/shadow.mjs';
import { admissionSummary } from '../../development-catalog.mjs';

const required = (v, message) => { if (!v) throw new Error(message); };
const generalKinds = new Set(['objective_feature_preference_link', 'scoped_information_preference', 'mode_compatibility']);
const labels = { interest_elements_observed: '관심 요소 있음', partial_evidence_to_review: '일부 근거만 확인', no_positive_evidence: '긍정 근거 미확인' };

export function projectGeneralSession(bank, profile, features = undefined) {
  required(bank.metadata.games.length === 10 || admissionSummary(bank)?.execution_scope === 'isolated_development_experiment',
    'Discovery requires the existing ten or an explicitly registered isolated development experiment');
  const validated = new Session(bank); importResponseProfile(validated, profile, features);
  const original = exportResponseProfile(validated), projected = structuredClone(original);
  projected.core_experiences = {};
  projected.provenance = Object.fromEntries(Object.entries(projected.provenance).filter(([key]) => !key.startsWith('core:')));
  projected.history = projected.history.filter(event => !event.target.startsWith('core:'));
  const session = new Session(bank); importResponseProfile(session, projected, features);
  return { session, projection: { kind: 'read_only_general_preference_projection', persisted_as_user_profile: false,
    source_profile: structuredClone(original.profile), omitted_core_response_count: Object.keys(original.core_experiences).length,
    source_profile_modified: false, game_activity_answers_used: false } };
}

// The spatial matcher receives the two general-condition questions, not exposure/overall game observations.
export function projectSpatialInterview(interview) {
  const copy = structuredClone(interview), ids = new Set(CONDITIONS.map(row => row.preference));
  required(copy.response_analysis, 'Existing conditional spatial interview required');
  copy.response_analysis.preferences = copy.response_analysis.preferences.filter(row => ids.has(row.id));
  const questions = new Set(copy.response_analysis.preferences.map(row => row.question_id));
  copy.questions = copy.questions.filter(row => questions.has(row.id));
  copy.known_observations = [];
  copy.response_analysis.exposure_reports = [];
  copy.response_analysis.unresolved = [];
  return copy;
}

const generalKey = row => row.semantic_id ? `information:${row.semantic_id}` : `question:${row.question_id}/${row.facet_id ?? ''}`;
const confirmed = row => row.source_status === 'confirmed' && (row.feature_dimensions ?? []).every(d => d.status === 'confirmed');

// Pure presentation aggregation. Multiple claims of one meaning remain one group; no arithmetic score.
export function groupDiscoveryEvidence(general, spatial) {
  const groups = new Map();
  function add(key, role, item) {
    const id = `${role}:${key}`;
    if (!groups.has(id)) groups.set(id, { semantic_key: key, role, claims: [] });
    const group = groups.get(id);
    if (!group.claims.some(old => JSON.stringify(old) === JSON.stringify(item))) group.claims.push(structuredClone(item));
  }
  for (const [list, role] of [[general.positive, 'positive'], [general.concerns, 'concern']]) {
    for (const row of list) if (generalKinds.has(row.kind)) add(generalKey(row), role, {
      origin: 'general_preference', confirmation: confirmed(row) ? 'confirmed' : 'partial_or_unconfirmed',
      text: row.text, scope: row.scope_or_note ?? null, evidence: row });
  }
  for (const row of spatial?.applications ?? []) if (row.state === 'matched') add(`spatial:${row.preference_id}`, row.evidence_role, {
    origin: 'spatial_conditional_preference', confirmation: 'confirmed',
    text: row.preference_id, scope: row.scope, evidence: row });
  return [...groups.values()].map(group => ({ ...group,
    confirmation: group.claims.every(row => row.confirmation === 'confirmed') ? 'confirmed' : 'partial_or_unconfirmed',
    overlap_notice: 'One semantic group may contain several scopes and overlap other groups; no independent-vote count, sum or rank.' }));
}

export function discoveryCards(generalReport, spatialReport = null) {
  return generalReport.games.map(game => {
    const spatial = spatialReport?.games.find(row => row.appid === game.appid);
    const evidence = groupDiscoveryEvidence(game, spatial);
    const positives = evidence.filter(e => e.role === 'positive' && e.confirmation === 'confirmed');
    const limited = evidence.filter(e => e.role === 'positive' && e.confirmation !== 'confirmed');
    const concerns = evidence.filter(e => e.role === 'concern');
    const state = positives.length ? 'interest_elements_observed' : limited.length ? 'partial_evidence_to_review' : 'no_positive_evidence';
    const gaps = category => game.missing.filter(g => g.remediation.category === category);
    return { appid: game.appid, name: game.name, stage: 'candidate_discovery_only',
      evidence_state: state, evidence_label: labels[state], confirmed_positive_elements: positives,
      limited_positive_elements: limited, concerns, neutral_elements: evidence.filter(e => e.role === 'neutral'),
      objective_feature_gaps: gaps('objective_feature'), question_mapping_gaps: gaps('mapping_scope_review'),
      user_preference_gaps: game.missing.filter(g => ['user_preference', 'control_time_preference'].includes(g.remediation.category)),
      evidence_scope_gaps: evidence.filter(e => e.confirmation !== 'confirmed').map(e => ({ semantic_key: e.semantic_key,
        reason: 'Original partial/source uncertainty retained; not promoted to a confirmed interest element.', claims: e.claims })),
      spatial_review: spatial ? { coverage: 'reviewed_for_explicit_scopes', deferred: spatial.deferred,
        user_preference_gaps: spatial.deferred.filter(row => row.reason === 'user_preference_unknown'),
        objective_or_scope_gaps: spatial.deferred.filter(row => row.reason !== 'user_preference_unknown'),
        unresolved_discovery_constraint: spatial.unresolved_discovery_constraint }
        : { coverage: 'not_reviewed_for_this_game', deferred: [], reason: 'No spatial facts/mapping reviewed here; not absence or dislike.' },
      activity_review: { response_used_for_discovery: false, preference: 'not_assessed_in_this_stage',
        preview: game.core_experience_question, objectively_ready_for_sufficiency: game.objective_core.every(d => d.status === 'confirmed'),
        next_step: 'Return to the original session after user selection. Reuse an existing core answer without repeating it; otherwise review missing facts and ask about the documented activity bundle. Never persist this projection as actual answers.' },
      whole_activity_acceptance: 'not_established_by_feature_matches', final_recommendation: null,
      limitation: 'Positive elements may coexist with dislike of the full activity. Concerns and unknowns remain; this card is not supported or a predicted trial intention.' };
  });
}

export function buildCandidateDiscovery({ bank, profile, spatialInputs = null, features = undefined, responseFeatures = undefined }) {
  const { session, projection } = projectGeneralSession(bank, profile, responseFeatures);
  const general = recommendGames(session, features);
  const spatial = spatialInputs === null ? null : buildSpatialShadow({ session, spatial: spatialInputs.features,
    scopes: spatialInputs.scopes, interview: projectSpatialInterview(spatialInputs.interview), baseline: general });
  return { schema_version: 'candidate-discovery/1', execution_scope:
    admissionSummary(bank)?.execution_scope ?? 'existing_development_ten_only',
    projection, ranking: 'not_performed', order: 'existing_catalog_order',
    final_recommendation: null, general_evidence_from: 'existing_recommendation_engine_without_core_answers',
    spatial_evidence_from: spatial ? 'existing_spatial_shadow_with_general_interview_projection' : null,
    games: discoveryCards(general, spatial),
    limitation: 'Feature-level discovery before game-specific review. No score, probability, user answer generation, or change to existing sufficiency.' };
}

export function formatCandidateDiscovery(report) {
  const spatialNames = { room_area_traversal: '방·구역 통과', place_discovery: '장소 탐색·발견', route_destination_choice: '경로·목적지 선택',
    fixed_area_character_control_context: '직접 조작하며 같은 지역에서 진행', fixed_area_strategy_context: '전략 중심의 같은 지역 진행',
    exhaustive_hidden_search: '과도하게 숨겨진 것을 샅샅이 수색', new_spaces_few_decisions_scenario: '새 지역 진행과 적은 판단 기회' };
  const describe = group => group.claims.map(row => spatialNames[row.text] ?? row.text).filter(Boolean).filter((v, i, all) => all.indexOf(v) === i).join(' / ');
  const lines = ['후보 탐색 · 확인할 관심 요소와 우려', '전체 활동을 좋아할지는 아직 판단하지 않았습니다. 이 목록은 확정 추천이나 순위가 아닙니다.'];
  for (const game of report.games) {
    lines.push(`\n${game.name} — ${game.evidence_label}`,
      `관심 요소: ${game.confirmed_positive_elements.map(describe).join(' / ') || '아직 확인되지 않음'}`,
      `일부만 확인된 근거: ${game.limited_positive_elements.map(describe).join(' / ') || '없음'}`,
      `우려: ${game.concerns.map(e => `${describe(e)}${e.confirmation === 'confirmed' ? '' : ' (부분 근거)'}`).join(' / ') || '현재 연결된 우려 없음. 우려가 없다는 보증은 아닙니다.'}`,
      `추가 확인: ${game.objective_feature_gaps.length ? '객관적인 활동·조작·시간 정보, ' : ''}주요 활동 전체에 대한 직접 선호`,
      `관련 선호 정보: ${game.user_preference_gaps.length ? '조작·시간 등 아직 답하지 않은 관련 항목이 있음' : '현재 연결된 항목 외의 선호까지 확인됐다는 뜻은 아님'}`,
      `공간 정보: ${game.spatial_review.coverage === 'not_reviewed_for_this_game' ? '별도 검토되지 않음' : '검수한 범위에 한정. 경로·수색 부담 등 보류 정보는 남아 있음'}`,
      `객관 정보 부족: ${game.objective_feature_gaps.map(row => row.text).join(' / ') || '현재 필수 검사에서 별도 부족 없음. 모든 기능을 확인했다는 뜻은 아님'}`,
      `선호 정보 부족: ${game.user_preference_gaps.map(row => row.text).join(' / ') || '현재 연결에서 추가로 확인된 항목 없음'}`,
      `질문 매핑 부족: ${game.question_mapping_gaps.map(row => row.text).join(' / ') || '현재 검사에서 별도 항목 없음'}`,
      `선택 후 확인할 활동 미리보기:\n${game.activity_review.preview.text}`);
  }
  lines.push('\n관심 있는 게임을 고른 뒤 활동 설명과 남은 정보를 확인합니다. 탐색 결과를 질문의 답으로 저장하지 않습니다.');
  return lines.join('\n');
}
