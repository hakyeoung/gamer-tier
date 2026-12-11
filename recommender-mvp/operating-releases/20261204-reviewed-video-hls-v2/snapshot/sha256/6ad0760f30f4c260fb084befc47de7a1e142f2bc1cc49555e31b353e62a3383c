// Development-only inspection. No recommendation, question-bank or preference-policy changes.
import { loadRecommendationFeatures } from '../../recommendation.mjs';
import { admittedFeatureSource } from '../../development-catalog.mjs';

export const AXES = ['spatial_units', 'spatial_transitions', 'phase_transitions', 'place_discovery',
  'route_decisions', 'spatial_change', 'decision_opportunities', 'in_area_objectives'];
const sourceKinds = ['retained_gameplay_observation', 'official_mechanic_description', 'search_excerpt_only',
  'community_mechanic_document', 'official_gameplay_image', 'existing_objective_feature'];
const required = (v, message) => { if (!v) throw new Error(message); };
const text = v => typeof v === 'string' && v.trim().length > 0;
const texts = v => Array.isArray(v) && v.every(text);
const exact = (v, keys) => required(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length &&
  keys.every(k => Object.hasOwn(v, k)), 'Unexpected spatial study fields');

export function validateSpatialStudy(data, bank) {
  exact(data, ['schema_version', 'record_version', 'dataset_role', 'runtime_integration', 'recorded_on', 'sources', 'games']);
  required(data.schema_version === 'spatial-progression-study/1' && data.record_version === 1 &&
    data.dataset_role === 'development_experiment_only' && data.runtime_integration === 'none', 'Spatial experiment contract');
  required(text(data.recorded_on) && Array.isArray(data.sources) && Array.isArray(data.games), 'Spatial source/game arrays required');
  const features = loadRecommendationFeatures(bank), sources = new Map(), ids = new Set();
  for (const source of data.sources) {
    exact(source, ['id', 'kind', 'reference', 'url', 'locator', 'limits']);
    required(text(source.id) && !sources.has(source.id) && sourceKinds.includes(source.kind) && text(source.reference) &&
      (source.url === null || /^https:\/\//.test(source.url)) && text(source.locator) && texts(source.limits), 'Objective source reference required');
    sources.set(source.id, source);
  }
  for (const game of data.games) {
    exact(game, ['appid', 'scope', 'd3_reference', 'claims']);
    const original = features.games.find(g => g.appid === game.appid);
    required(original && !ids.has(game.appid) && text(game.scope) && Array.isArray(game.claims), 'Only allowed development game references');
    ids.add(game.appid);
    exact(game.d3_reference, ['document', 'evidence_ref']);
    required(game.d3_reference.document === (admittedFeatureSource(original)?.document ?? 'questions/roguelike_10games_features_v010.json') &&
      game.d3_reference.evidence_ref === original.dimensions.D3.evidence_ref, 'Existing D3 source mismatch');
    const claims = new Set();
    for (const claim of game.claims) {
      exact(claim, ['id', 'axis', 'value', 'status', 'basis', 'scope', 'statement', 'source_refs', 'limits']);
      required(text(claim.id) && !claims.has(claim.id) && AXES.includes(claim.axis) && text(claim.scope) && text(claim.statement) &&
        ['confirmed', 'partial', 'unknown'].includes(claim.status) &&
        ['observed', 'documented', 'bounded_inference', 'not_checked'].includes(claim.basis) &&
        texts(claim.source_refs) && texts(claim.limits), 'Invalid scoped spatial claim');
      claims.add(claim.id);
      required(claim.source_refs.every(id => sources.has(id)), 'Spatial source not found');
      if (claim.status === 'unknown') required(claim.value === null, 'Unknown is not absence or a negative value');
      else required(text(claim.value) && claim.source_refs.length > 0, 'Known spatial claim needs evidence');
      if (claim.status === 'confirmed') required(!['bounded_inference', 'not_checked'].includes(claim.basis) &&
        claim.source_refs.some(id => sources.get(id).kind !== 'search_excerpt_only'), 'Unreviewed inference/search snippet cannot be promoted');
    }
  }
  return structuredClone(data);
}

export function compareSpatialFacts(data, leftId, rightId) {
  required(leftId !== rightId && [leftId, rightId].every(id => data.games.some(g => g.appid === id)), 'Two recorded spatial games required');
  const games = [leftId, rightId].map(id => data.games.find(g => g.appid === id));
  return { schema_version: 'spatial-comparison/1',
    axes: AXES.map(axis => ({ axis, left: structuredClone(games[0].claims.filter(c => c.axis === axis)),
      right: structuredClone(games[1].claims.filter(c => c.axis === axis)),
      interpretation: 'Parallel scoped records; missing/unknown is not absence, dislike or an advantage for the other game.' })),
    inferred_game_preferences: [], winner_appid: null, recommendation_input: false };
}

export function interviewStatus(interview) {
  required(interview?.schema_version === 'spatial-preference-interview/1' && interview.runtime_integration === 'none' &&
    Array.isArray(interview.questions) && interview.questions.length <= 3, 'Separate spatial interview required');
  for (const row of interview.questions) {
    required(text(row.id) && text(row.question) && row.question_version === 1 && row.engine_slot_mapping === null,
      'Interview meaning must remain outside existing answer slots');
    required(['awaiting_direct_response', 'direct_response_received'].includes(row.status), 'Interview response state');
    if (row.status === 'awaiting_direct_response') required(row.raw_user_response === null && row.response_source === null, 'Do not fabricate pending responses');
    else required(text(row.raw_user_response) && text(row.response_source?.reference), 'Direct reply/provenance required');
  }
  return { asked: interview.questions.length, received: interview.questions.filter(q => q.status === 'direct_response_received').length,
    pending: interview.questions.filter(q => q.status === 'awaiting_direct_response').map(q => q.id),
    causal_hypothesis_verdict: 'not_established', game_preference_inference: 'not_performed',
    limitation: 'Conditional reports do not become actual game satisfaction, avoidance of all fixed spaces, or a measured causal contribution.' };
}

// Display explicitly coded interview observations, never infer a game answer from them.
export function spatialResponseFindings(interview) {
  const status = interviewStatus(interview), analysis = interview.response_analysis;
  if (!analysis) return { status, conditional_preferences: [], exposure_reports: [], game_preference_inference: 'not_performed' };
  required(analysis.kind === 'analyst_coded_direct_report' && analysis.runtime_integration === 'none' &&
    analysis.analysis_version === 1 && Array.isArray(analysis.preferences) && Array.isArray(analysis.exposure_reports), 'Separate response analysis required');
  const question = id => {
    const row = interview.questions.find(q => q.id === id);
    required(row?.status === 'direct_response_received', 'Coded finding requires an actual received reply');
    return row;
  };
  const conditional = analysis.preferences.map(row => {
    exact(row, ['id', 'question_id', 'target', 'response', 'conditions', 'limits', 'evaluation_basis']);
    required(text(row.id) && text(row.target) && ['like', 'avoid', 'neutral', 'unknown'].includes(row.response) &&
      texts(row.conditions) && texts(row.limits) && row.evaluation_basis === 'conditional_self_report', 'Conditional preference scope/basis required');
    const source = question(row.question_id);
    return { ...structuredClone(row), raw_user_response: source.raw_user_response,
      response_source: structuredClone(source.response_source), recommendation_input: false };
  });
  const exposures = analysis.exposure_reports.map(row => {
    question(row.question_id);
    required(Number.isSafeInteger(row.appid) && row.appid > 0 && row.game_preference === null,
      'Exposure is not a game preference');
    return { ...structuredClone(row), response_source: structuredClone(question(row.question_id).response_source) };
  });
  return { status, finding_status: 'conditional_self_reports_received', conditional_preferences: conditional,
    scenario_A_unconditional_response: analysis.scenario_A_unconditional_response,
    scenario_A_limit: analysis.scenario_A_limit, exposure_reports: exposures, unresolved: structuredClone(analysis.unresolved),
    game_preference_inference: 'not_performed', recommendation_input: false };
}
