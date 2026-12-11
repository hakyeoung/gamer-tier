// Read-only inspection. No recommendation execution, selection, status or answer writes.
import { createDevelopmentSession } from './development-session.mjs';
import { admissionSummary, admittedFeatureSource, mappingReviews } from './development-catalog.mjs';
import { loadRecommendationFeatures, validateRecommendationFeatures, FEATURE_PATH } from './recommendation.mjs';
import { validateV010Records } from './v010-record-validation.mjs';
import { scopePending, Session } from './engine.mjs';
import { importResponseProfile, exportResponseProfile } from './response-profile.mjs';
import { createEvidenceApplicability } from './evidence-applicability.mjs';

const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
const clone = structuredClone;
const dimensions = ['D3', 'D4', 'D5'];
const summary = (game, dimension) => game.dimensions[dimension].legacy_v09 ?? game.dimensions[dimension];
const ratingState = response => response === undefined ? 'not_answered' : response === 'unknown' ? 'unknown' : 'direct_response_recorded';
const valueText = record => record.description ?? record.value ?? null;
const pointerValue = (object, pointer) => pointer.slice(1).split('/').reduce((v, key) => v?.[key], object);

// Structural addresses only. Never split natural-language activities into inferred tags.
function recordEntries(game) {
  const entries = [];
  const add = (path, kind, context = {}) => {
    const record = pointerValue(game, path);
    entries.push({ path, kind, context, record });
  };
  add('/dimensions/D3', 'activity_bundle');
  add('/dimensions/D4/legacy_v09', 'dimension_summary');
  const d4 = game.dimensions.D4, d5 = game.dimensions.D5;
  d4.growth_operations.forEach((operation, i) => {
    const path = `/dimensions/D4/growth_operations/${i}`;
    const context = { action: operation.action, targets: operation.targets, phases: operation.phases, unit_id: operation.unit_id };
    add(path, 'growth_operation', context);
    operation.results.forEach((_, j) => add(`${path}/results/${j}`, 'growth_result', context));
  });
  d4.unresolved_actions.forEach((row, i) => add(`/dimensions/D4/unresolved_actions/${i}`, 'unresolved_action', { action: row.action }));
  d4.configuration_context.forEach((_, i) => add(`/dimensions/D4/configuration_context/${i}`, 'configuration_context'));
  add('/dimensions/D5/legacy_v09', 'dimension_summary');
  d5.challenge_units.forEach((_, i) => add(`/dimensions/D5/challenge_units/${i}`, 'challenge_unit'));
  d5.reset_events.forEach((row, i) => {
    const path = `/dimensions/D5/reset_events/${i}`, context = { trigger: row.trigger, unit_id: row.unit_id };
    add(path, 'reset_event', context);
    for (const part of ['lost_state', 'retained_state']) add(`${path}/${part}`, part, context);
  });
  d5.persistent_state.forEach((row, i) => {
    const path = `/dimensions/D5/persistent_state/${i}`;
    const context = { kind: row.kind, from_unit_id: row.from_unit_id, to_unit_id: row.to_unit_id };
    add(path, 'persistent_state', context);
    for (const part of ['state', 'condition']) add(`${path}/${part}`, `persistent_${part}`, context);
  });
  d5.progression.forEach((row, i) => {
    const path = `/dimensions/D5/progression/${i}`, context = { kind: row.kind, unit_id: row.unit_id, targets: row.targets };
    add(path, 'progression', context);
    for (const part of ['condition', 'effect']) add(`${path}/${part}`, `progression_${part}`, context);
  });
  d5.unresolved.forEach((_, i) => add(`/dimensions/D5/unresolved/${i}`, 'unresolved_progression'));
  return entries;
}

function sourceFor(game, data, featureInput, path) {
  const dimension = path.split('/')[2];
  const reviewed = featureInput?.claims?.find(row => row.appid === game.appid && row.dimension === dimension);
  if (reviewed) return { document: reviewed.document, document_sha256: reviewed.document_sha256,
    pointer: `${reviewed.locator}${path.slice(`/dimensions/${dimension}`.length)}`, packet: clone(reviewed.packet) };
  const admitted = admittedFeatureSource(game);
  return admitted ? { ...admitted, pointer: `/games/0${path}` }
    : { document: FEATURE_PATH, document_sha256: featureInput?.base?.sha256 ?? null,
      pointer: `/games/${data.games.findIndex(row => row.appid === game.appid)}${path}` };
}

// Related facet mappings are explicitly at their original question scope. They do
// not grant an exact preference for a descendant operation/result/condition.
function generalLinks(session, game) {
  const reviews = mappingReviews(session.bank, game.appid) ?? [];
  return session.bank.questions.filter(q => q.enabled_in_10game_mvp && q.mode === 'independent_ratings')
    .flatMap(question => question.facets.flatMap(facet => {
      const example = facet.supported_examples.find(e => e.appid === game.appid);
      const review = reviews.find(row => row.target.kind === 'bank_facet' && row.target.facet_id === facet.id);
      const linkedDimensions = example?.source_dimensions ?? review?.claims.map(row => row.dimension) ?? question.dimension.split('+');
      const relevant = linkedDimensions.filter(d => dimensions.includes(d));
      if (!relevant.length) return [];
      const response = session.answers.get(question.id)?.[facet.id];
      const reference = example?.mapping_reference ?? (review ? null
        : `questions/roguelike_question_bank_v03.json#${question.id}/${facet.id}`);
      const featureKnown = example && linkedDimensions.every(d => summary(game, d)?.status === 'confirmed');
      return [{ id: `${question.id}/${facet.id}`, meaning: facet.text, dimensions: relevant,
        preference: { state: ratingState(response), response: response ?? null,
          evaluation_basis: 'general_preference_not_play_satisfaction',
          provenance: clone(session.responseProfile?.entries[`${question.id}/${facet.id}`] ?? null) },
        mapping: { state: example ? scopePending(example) ? 'scope_or_source_unconfirmed' : 'recorded_question_scope'
          : review ? review.disposition : 'not_recorded',
        reference, source_status: example?.source_status ?? null, scope: example?.scope_or_note ?? review?.scope ?? null,
        review: clone(review ?? null), exact_atomic_record_mapping: false },
        reusable_at_question_scope: Boolean(example && !scopePending(example) && featureKnown && response !== undefined && response !== 'unknown'),
        propagated_to_subrecords: false }];
    }));
}

function validateMechanisms(mechanisms, session, data) {
  if (mechanisms === null) return null;
  const source = mechanisms.sourceProfile ? new Session(session.bank) : null;
  if (source) importResponseProfile(source, mechanisms.sourceProfile);
  // Existing validators check exact feature quotes/status/refs, profile reuse and
  // explicit edition/mode/phase reviews. The policy is validated, never applied.
  createEvidenceApplicability(session, mechanisms.preferences, mechanisms.reviews, data, { sourceSession: source });
  return mechanisms;
}

function directLinks(mechanisms, game, entry) {
  if (!mechanisms) return [];
  return mechanisms.preferences.preferences.filter(row => row.appid === game.appid &&
    row.mechanism.feature_refs.some(ref => ref.path === entry.path)).map(row => {
    const review = mechanisms.reviews.reviews.find(review => review.preference_id === row.id &&
      review.meaning_match === 'same' && Object.values(review.scope_relations).every(v => ['same', 'direct_covers_target'].includes(v)) &&
      review.target.feature_refs.some(ref => ref.path === entry.path));
    return { preference_id: row.id, response: row.response, state: ratingState(row.response),
      evaluation_basis: clone(row.evaluation_basis), scope: clone(row.scope),
      feature_reference: clone(row.mechanism.feature_refs.find(ref => ref.path === entry.path)),
      source: clone(mechanisms.preferences.sources.find(s => s.id === row.source_id)),
      preference_document: mechanisms.documents?.preferences ?? null,
      mapping: { state: review ? 'same_meaning_scope_reviewed' : 'feature_reference_only_scope_unreviewed',
        review: clone(review ?? null), review_document: mechanisms.documents?.reviews ?? null },
      reusable_for_record: Boolean(review && row.response !== 'unknown'), propagation: 'exact_record_only' };
  });
}

/** Inputs are existing development loader results. IDs are mandatory, never an
 * implicit default to all internal games. The result contains no verdicts. */
export function buildFeatureDiagnostics(inputs, { appids, mechanisms = null } = {}) {
  const session = createDevelopmentSession(inputs.input, inputs.envelope ?? null);
  const admission = admissionSummary(session.bank), isolated = admission?.execution_scope === 'isolated_development_experiment';
  requireValue(inputs.input.input.approved_appids.length === 0 && (isolated || session.bank.metadata.games.length === 10),
    'Only existing development ten or registered isolated inputs are supported');
  const permitted = isolated ? admission.experiment_appids : session.bank.metadata.games.map(g => g.appid);
  const visible = inputs.visibleAppids ?? permitted;
  requireValue(Array.isArray(visible) && visible.every(id => permitted.includes(id)), 'Visible set escapes the input isolation boundary');
  requireValue(Array.isArray(appids) && appids.length > 0 && new Set(appids).size === appids.length &&
    appids.every(id => Number.isSafeInteger(id) && visible.includes(id)), 'Explicit unique permitted candidate IDs required');
  const data = inputs.features ?? loadRecommendationFeatures(session.bank);
  validateRecommendationFeatures(data, session.bank);
  const checked = validateMechanisms(mechanisms, session, data);
  const games = appids.map(appid => {
    const game = data.games.find(row => row.appid === appid);
    validateV010Records(game, data.evidence);
    const related = generalLinks(session, game);
    const records = recordEntries(game).map(entry => {
      const dimension = entry.path.split('/')[2], record = entry.record;
      const refs = record.evidence_refs ?? (record.evidence_ref ? [record.evidence_ref] : []);
      const direct = directLinks(checked, game, entry), reusable = direct.filter(row => row.reusable_for_record);
      const exactMapping = direct.some(row => row.mapping.state === 'same_meaning_scope_reviewed');
      const contextLinks = related.filter(row => row.dimensions.includes(dimension));
      const responses = contextLinks.filter(row => row.preference.response !== null);
      const units = [...new Set([entry.context.unit_id, entry.context.from_unit_id, entry.context.to_unit_id].filter(Boolean))]
        .map(id => ({ path: `/dimensions/D5/challenge_units/${game.dimensions.D5.challenge_units.findIndex(row => row.id === id)}`,
          record: clone(game.dimensions.D5.challenge_units.find(row => row.id === id)) }));
      const known = record.status === 'confirmed';
      return { path: entry.path, kind: entry.kind, record: clone(record),
        source: sourceFor(game, data, inputs.featureInput, entry.path),
        objective: { state: record.status ?? 'structural_container_no_status',
          scope: { edition_scope: game.edition_scope, dimension_scope: summary(game, dimension).scope,
            record_scope: record.scope ?? null, context: clone(entry.context), units },
          evidence: refs.map(id => clone(data.evidence.find(row => row.id === id))),
          semantic_source_support: 'stored_review_scope_only_not_reverified', parent_status_inherited: false },
        preference: { state: reusable.length ? 'same_scope_direct_response_available' : exactMapping ? 'same_scope_response_unknown'
          : direct.length ? 'direct_response_scope_unreviewed'
          : responses.length ? 'related_general_response_only' : 'no_applicable_direct_response',
          direct_records: direct, related_general_ids: contextLinks.map(row => row.id), inherited_core_response: false },
        mapping: { state: exactMapping ? 'same_meaning_scope_reviewed' : direct.length ? 'feature_reference_only'
          : contextLinks.some(row => row.mapping.state === 'recorded_question_scope') ? 'question_scope_only' : 'not_recorded',
          exact_record_scope_reviewed: exactMapping },
        use: { objective_explanation: known ? 'confirmed_record_only' : record.status === 'partial' ? 'limited_scope_only'
          : record.status === 'unknown' ? 'defer_unknown' : 'inspect_children_individually',
          personalized_record_evidence: known && reusable.length > 0,
          selection_policy_applied: false, ranking: 'not_performed' } };
    });
    const main = game.dimensions.D3, core = session.coreExperienceAnswers?.get(appid);
    const coreReview = mappingReviews(session.bank, appid)?.find(row => row.target.kind === 'core_experience');
    return { appid, name: game.name, edition_scope: game.edition_scope,
      activity_components: 'D3 prose preserved; no separately classified action records in the current schema',
      general_preference_links: related,
      core_bundle_response: { response: core?.response ?? null, evidence_ref: core?.evidence_ref ?? null,
        matches_current_D3: core?.evidence_ref === main.evidence_ref,
        evaluation_basis: 'core_question_response; actual_play_basis_not_encoded_in_profile',
        scope: 'D1-D3 bundle only; never inherited by individual actions, results or conditions',
        mapping: { state: coreReview ? 'reviewed_D1_D3_bundle' : 'existing_core_question_contract',
          review: clone(coreReview ?? null), exact_atomic_record_mapping: false },
        reusable_for_same_bundle: Boolean(core && core.evidence_ref === main.evidence_ref && core.response !== 'unknown'),
        provenance: clone(session.responseProfile?.entries[`core:${appid}:${core?.evidence_ref}`] ?? null) },
      records };
  });
  return { schema_version: 'detailed-feature-diagnostics/1', purpose: 'read_only_explanation_only',
    input_sha256: inputs.input.input.input_sha256, execution_scope: isolated ? 'isolated_development_experiment' : 'existing_development_ten_only',
    candidate_appids: clone(appids), holdout_overlap: admission?.holdout_overlap ?? null,
    registration_reuse: inputs.featureInput?.registration_reuse ?? false,
    profile: clone(exportResponseProfile(session).profile), mechanism_context_loaded: checked !== null,
    recommendation_executed: false, recommendation_state_changed: false, games,
    limits: ['No feature absence inferred from missing records.', 'No new activity tags, scores, weights or ranks.',
      'Confirmed actions do not confirm results; confirmed unlock state does not confirm conditions.',
      'Growth presence does not establish mandatory repeated collection or satisfaction.'] };
}

/** Parallel, scope-qualified descriptions. Current schemas contain no cross-game
 * equivalence review, so even identical scope strings cannot prove equivalence. */
export function compareFeatureDiagnostics(report, leftId, rightId) {
  requireValue(report?.schema_version === 'detailed-feature-diagnostics/1' && leftId !== rightId,
    'Two distinct diagnosed candidates required');
  const pair = [leftId, rightId].map(id => {
    const game = report.games.find(row => row.appid === id);
    requireValue(game && report.candidate_appids.includes(id), 'Comparison candidate outside the explicit diagnosed set');
    return game;
  });
  const sections = [];
  for (const dimension of dimensions) {
    const kinds = [...new Set(pair.flatMap(game => game.records.filter(row => row.path.startsWith(`/dimensions/${dimension}`)).map(row => row.kind)))];
    for (const kind of kinds) {
      const sides = pair.map(game => ({ appid: game.appid, records: game.records.filter(row =>
        row.path.startsWith(`/dimensions/${dimension}`) && row.kind === kind).map(row => clone(row)) }));
      const both = sides.every(side => side.records.length > 0);
      sections.push({ dimension, kind, coverage: both ? 'both_recorded' : 'one_sided_recording_not_feature_absence', sides,
        explainable: sides.map(side => ({ appid: side.appid,
          confirmed_descriptions: side.records.filter(row => row.objective.state === 'confirmed').map(row => ({
            path: row.path, text: valueText(row.record), source: clone(row.source), scope: clone(row.objective.scope),
            context: clone(row.objective.scope.context), evidence_refs: row.objective.evidence.map(e => e.id) })) })),
        deferred_record_paths: sides.map(side => ({ appid: side.appid, paths: side.records.filter(row =>
          row.objective.state !== 'confirmed').map(row => row.path) })),
        comparison: 'scope_qualified_parallel_descriptions_only', scope_equivalence: 'not_reviewed_in_existing_schema',
        established_mechanic_difference: false, personalized_winner: null,
        reason: both ? 'Explain each confirmed fact in its own edition/mode/phase. Same labels or different prose do not establish equivalent scopes or a mechanical difference.'
          : 'The other side has no record here; feature absence is not established.' });
    }
  }
  return { schema_version: 'detailed-feature-comparison/1', candidate_appids: [leftId, rightId],
    games: pair.map(game => ({ appid: game.appid, name: game.name, edition_scope: game.edition_scope })),
    sections, established_differences: [], relative_fit: 'not_determined', ranking: 'not_performed' };
}

export function formatFeatureDiagnostics(report, comparison = null) {
  const lines = ['D3·D4·D5 상세 특징 진단 — 추천 판정·순위 계산 없음',
    '원문과 범위를 병렬 설명합니다. 미기록은 부재가 아니며, 상위 confirmed는 하위 상태에 전파되지 않습니다.'];
  for (const game of report.games) {
    lines.push(`\n${game.name} (${game.appid}) — ${game.edition_scope}`,
      `주요 활동 묶음 응답: ${game.core_bundle_response.response ?? '미응답'} (세부 행위로 전파하지 않음; 실제 플레이 근거는 프로필에 별도 미기록)`);
    for (const link of game.general_preference_links) lines.push(
      `관련 ${link.id}: ${link.preference.response ?? '미응답'} / 매핑 ${link.mapping.state} [${link.mapping.scope ?? '범위 미기록'}] — 원자 특징 직접 응답 아님`);
    for (const row of game.records) {
      lines.push(`  ${row.path} [${row.objective.state}] ${valueText(row.record) ?? JSON.stringify(row.record)}`,
        `    원본 ${row.source.document}#${row.source.pointer}`,
        `    범위 ${row.objective.scope.dimension_scope} / ${JSON.stringify(row.objective.scope.context)}`,
        `    근거 ${row.objective.evidence.map(e => e.id).join(', ') || '이 레코드 자체의 근거 미기록; 하위 상태 각각 확인'}`,
        `    직접 선호 ${row.preference.state} / 매핑 ${row.mapping.state} / 개인화 근거 ${row.use.personalized_record_evidence}`);
      for (const direct of row.preference.direct_records) lines.push(
        `    ${direct.preference_id}: ${direct.response} (${direct.evaluation_basis.kind}) / ${direct.mapping.state}`);
    }
  }
  if (comparison) {
    lines.push('\n후보 비교: 각 범위의 확인 사실을 병렬 설명. 범위 동등성·객관적 우열은 미확정.');
    for (const section of comparison.sections) {
      lines.push(`  ${section.dimension}/${section.kind}: ${section.coverage}; ${section.scope_equivalence}`);
      for (const side of section.explainable) {
        const name = comparison.games.find(g => g.appid === side.appid).name;
        lines.push(`    ${name}: ${side.confirmed_descriptions.map(row => `${row.path}: ${row.text ?? '구조 레코드 원문 참조'} [${row.scope.dimension_scope}]`).join(' / ') || '이 범주의 confirmed 설명 없음; 특징 부재가 아님'}`);
      }
    }
  }
  lines.push('\n해금·영구 성장의 존재로 필수 반복 수집·만족도를 추론하지 않습니다. JSON에는 원문 레코드·하위 결과·근거·한계 전체가 있습니다.');
  return lines.join('\n');
}
