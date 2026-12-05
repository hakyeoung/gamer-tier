// Side-by-side evidence inspection only. All fact/preference/mapping readiness
// comes from feature-diagnostics; CandidateFlow remains the sole baseline policy.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { buildFeatureDiagnostics } from './feature-diagnostics.mjs';
import { CandidateFlow, formatCard } from './experiments/candidate-flow-2026-11-14/flow.mjs';
import { loadRecommendationFeatures } from './recommendation.mjs';

const clone = structuredClone;
const required = (ok, message) => { if (!ok) throw new Error(message); };
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const roles = { like: 'positive', avoid: 'concern', neutral: 'neutral' };
const summaryPath = dimension => dimension === 'D3' ? '/dimensions/D3' : `/dimensions/${dimension}/legacy_v09`;

function gapsFor(record) {
  const gaps = [];
  if (record.objective.state === 'structural_container_no_status') return [{ axis: 'structure', reason: 'inspect_children_individually', question_resolvable: false }];
  if (record.objective.state !== 'confirmed') gaps.push({ axis: 'objective', reason: `objective_${record.objective.state}`, question_resolvable: false });
  if (!record.mapping.exact_record_scope_reviewed) gaps.push({ axis: 'mapping', reason: record.mapping.state === 'feature_reference_only'
    ? 'direct_feature_reference_without_same_scope_review' : 'no_exact_record_scope_mapping', question_resolvable: false });
  const direct = record.preference.direct_records;
  if (!direct.length) gaps.push({ axis: 'preference', reason: 'no_exact_record_direct_response', question_resolvable: false,
    note: 'Related general/core responses are not atomic responses. A new question is not generated.' });
  else if (record.preference.state === 'same_scope_response_unknown' || direct.every(row => row.response === 'unknown')) gaps.push({ axis: 'preference', reason: 'direct_response_unknown', question_resolvable: false,
    note: 'Existing unknown is preserved, not automatically asked again.' });
  return gaps;
}

function containsDirectEvidence(evidence, path, direct) {
  return evidence.some(row => row.response === direct.response && row.preference_ids?.includes(direct.preference_id) &&
    row.sources?.some(ref => ref.path === path && isDeepStrictEqual(ref.evidence_refs, direct.feature_reference.evidence_refs)));
}

// This is a question-scope audit, not a new atomic mapping. Only the existing
// Q06/Q07/Q09 summary bindings are inspected. Child records never inherit them.
function questionReview(diagnostics) {
  const checks = diagnostics.games.flatMap((game, gi) => game.general_preference_links.flatMap((link, li) => {
    const [question, facet] = link.id.split('/');
    if (!['Q06', 'Q07', 'Q09'].includes(question)) return [];
    const records = link.dimensions.map(dimension => game.records.find(row => row.path === summaryPath(dimension)));
    const objectiveReady = records.length > 0 && records.every(row => row?.objective.state === 'confirmed');
    const mappingReady = link.mapping.state === 'recorded_question_scope' && link.mapping.source_status === 'confirmed';
    const hasAnswer = link.preference.state !== 'not_answered';
    return [{ appid: game.appid, name: game.name, question_id: question, facet_id: facet,
      diagnostic_link: `/diagnostics/games/${gi}/general_preference_links/${li}`,
      meaning: link.meaning, response: link.preference.response, response_state: link.preference.state,
      records: records.filter(Boolean).map(row => ({ path: row.path, source: clone(row.source), objective_state: row.objective.state,
        scope: clone(row.objective.scope) })),
      mapping: clone(link.mapping), objective_ready: objectiveReady, mapping_ready: mappingReady,
      state: !objectiveReady ? 'objective_review_first' : !mappingReady ? 'mapping_review_first'
        : hasAnswer ? 'existing_answer_not_reasked' : 'unanswered_existing_question_scope_ready',
      atomic_preference_created: false, atomic_mapping_created: false,
      expected_scope: 'Original question meaning and its documented game scope only; no descendant action/result transfer.' }];
  }));
  const suggestions = [];
  for (const question of ['Q06', 'Q07', 'Q09']) {
    const ready = checks.filter(row => row.question_id === question && row.objective_ready && row.mapping_ready && row.response_state !== 'unknown');
    const contrasts = [];
    for (let i = 0; i < ready.length; i++) for (let j = i + 1; j < ready.length; j++) {
      const a = ready[i], b = ready[j];
      // Different, positively documented question facets on two actual selected
      // candidates. An absent mapping is never the negative comparison witness.
      if (a.appid === b.appid || a.facet_id === b.facet_id ||
        [a, b].every(row => row.response_state !== 'not_answered')) continue;
      contrasts.push({ sides: [a, b].map(row => ({ appid: row.appid, name: row.name, facet_id: row.facet_id,
        meaning: row.meaning, records: clone(row.records), mapping_reference: row.mapping.reference,
        mapping_scope: row.mapping.scope, mapping_source_status: row.mapping.source_status })),
        expected_distinction: 'Different direct facet responses could distinguish these documented activities at their own question scopes. No answer or preferred game is predicted.',
        other_facet_absence_established: false, cross_game_scope_equivalence: 'not_established' });
    }
    if (!contrasts.length) continue;
    const involved = new Set(contrasts.flatMap(c => c.sides.map(s => `${s.appid}/${s.facet_id}`)));
    const targets = ready.filter(row => row.response_state === 'not_answered' && involved.has(`${row.appid}/${row.facet_id}`));
    suggestions.push({ question_id: question, purpose: 'existing_scoped_facet_contrast_only',
      facet_ids: [...new Set(targets.map(row => row.facet_id))], targets: clone(targets), contrasts,
      question_presented: false, answer_generated: false, guaranteed_candidate_separation: false,
      limitation: 'Equal, neutral or unknown responses may leave no distinction. Unmapped facets remain unknown, not absent.' });
  }
  for (const check of checks) if (check.state === 'unanswered_existing_question_scope_ready') {
    check.suggestion_state = suggestions.some(s => s.targets.some(row => row.appid === check.appid && row.facet_id === check.facet_id))
      ? 'scoped_contrast_available' : 'no_reviewed_candidate_contrast_no_question_suggested';
  }
  return { checks, suggestions, questions_presented: 0, selection_algorithm_changed: false,
    limitation: 'Question eligibility is at existing summary/question scope. Exact subrecord preferences need separate reviewed design.' };
}

export function buildFeaturePreferenceShadow(inputs, { appids, mechanisms = null } = {}) {
  // Validate explicit IDs/isolation and reuse the complete existing diagnosis.
  const diagnostics = buildFeatureDiagnostics(inputs, { appids, mechanisms });
  const flow = new CandidateFlow(inputs), snapshot = flow.snapshot();
  required(isDeepStrictEqual(diagnostics.profile, snapshot.response_envelope.response_profile.profile) &&
    diagnostics.input_sha256 === snapshot.input_sha256, 'Baseline/diagnostic input or response version mismatch');
  const requested = new Set(diagnostics.candidate_appids);
  const cards = flow.cards().filter(card => requested.has(card.appid));
  const candidates = cards.map(card => card.appid);
  required(candidates.length === requested.size, 'Baseline/diagnostic candidate sets differ');
  // Keep original input order, not an order derived from shadow evidence.
  const official = snapshot.current_recommendation.games.filter(game => requested.has(game.appid));
  required(isDeepStrictEqual(official.map(g => g.appid), candidates), 'Baseline card/official candidate order mismatch');
  const context = { candidate_appids: candidates, input_sha256: snapshot.input_sha256,
    response_sha256: digest(snapshot.response_envelope.response_profile), profile: clone(diagnostics.profile),
    features_sha256: digest(inputs.features ?? loadRecommendationFeatures(inputs.input.bank)),
    bank_sha256: digest(inputs.input.bank), feature_input: clone(inputs.featureInput ?? null),
    mechanism_input_sha256: mechanisms === null ? null : digest(mechanisms),
    mechanism_documents: clone(mechanisms?.documents ?? null) };
  const baseline = { context: clone(context), cards, official_games: official,
    general_projection: clone(snapshot.discovery.projection), events_created: snapshot.events.length,
    spatial_shadow_in_official_calculation: false };
  const games = candidates.map(appid => {
    const gi = diagnostics.games.findIndex(g => g.appid === appid), game = diagnostics.games[gi];
    const card = cards.find(c => c.appid === appid), judgment = official.find(g => g.appid === appid);
    const discoveryEvidence = [...card.confirmed_positive_elements, ...card.limited_positive_elements, ...card.concerns]
      .flatMap(group => group.claims.map(claim => claim.evidence).filter(Boolean));
    const officialEvidence = [...judgment.positive, ...judgment.concerns];
    const records = game.records.map((record, ri) => {
      const links = record.use.personalized_record_evidence ? record.preference.direct_records.filter(row => row.reusable_for_record).map(direct => {
        const inDiscovery = containsDirectEvidence(discoveryEvidence, record.path, direct);
        const inOfficial = containsDirectEvidence(officialEvidence, record.path, direct);
        return { preference_id: direct.preference_id, response: direct.response, role: roles[direct.response],
          evaluation_basis: clone(direct.evaluation_basis), scope: clone(direct.scope),
          diagnostic_preference: `/diagnostics/games/${gi}/records/${ri}/preference/direct_records/${record.preference.direct_records.indexOf(direct)}`,
          present_in_baseline_discovery: inDiscovery, present_in_baseline_official: inOfficial,
          change: inDiscovery ? 'already_in_discovery' : inOfficial ? 'new_to_discovery_already_in_official' : 'eligible_shadow_only_not_in_baseline',
          official_result_changed: false };
      }) : [];
      return { path: record.path, diagnostic_record: `/diagnostics/games/${gi}/records/${ri}`,
        source: clone(record.source), objective_state: record.objective.state,
        mapping_state: record.mapping.state, preference_state: record.preference.state,
        baseline_representation: record.path === summaryPath(record.path.split('/')[2])
          ? 'documented_preview_or_legacy_summary_question_scope' : 'atomic_record_not_queried_by_discovery',
        links, missing: gapsFor(record),
        explanation: record.use.objective_explanation,
        requires_separate_preference_design: record.objective.state === 'confirmed' && !record.mapping.exact_record_scope_reviewed,
        baseline_unused_reason: links.length ? 'Exact record link exposed alongside baseline; original evidence is retained.'
          : 'No eligible exact-record link. Missing axes are reported separately; general/core preferences are not propagated.' };
    });
    const added = records.flatMap(row => row.links.filter(link => !link.present_in_baseline_discovery).map(link => ({ path: row.path, ...link })));
    const existingOfficial = added.filter(link => link.present_in_baseline_official);
    return { appid, name: game.name, official_status: judgment.status, records,
      added_positive: added.filter(link => link.role === 'positive'), added_concerns: added.filter(link => link.role === 'concern'),
      added_neutral: added.filter(link => link.role === 'neutral'),
      comparison: { personalized_evidence_change: added.length ? 'additional_discovery_explanation' : 'none',
        genuinely_new_to_official_evidence: added.filter(link => !link.present_in_baseline_official),
        already_used_in_official: existingOfficial,
        no_change_reason: added.length ? null : mechanisms === null
          ? 'No eligible exact-record response/mapping in the loaded context; external mechanism context was not requested.'
          : 'No confirmed record with a same-scope direct response and reviewed mapping beyond baseline discovery.',
        detail_explanations_available: true, pending_review_details_available: records.some(row => row.missing.length > 0),
        existing_official_missing_ids: judgment.missing.map(row => row.id),
        more_specific_diagnostic_targets: records.filter(row => row.baseline_representation === 'atomic_record_not_queried_by_discovery' &&
          row.missing.some(gap => gap.axis !== 'structure')).map(row => ({ path: row.path, diagnostic_record: row.diagnostic_record,
          missing_axes: row.missing.map(gap => gap.axis) })),
        official_blocking_conditions_changed: false,
        official_status_changed: false, candidate_exposure_changed: false } };
  });
  const questions = questionReview(diagnostics);
  return { schema_version: 'feature-preference-shadow/1', purpose: 'evidence_comparison_only',
    candidate_appids: candidates, baseline, shadow: { context: clone(context), games, questions }, diagnostics,
    summary: { new_discovery_links: games.flatMap(g => [...g.added_positive, ...g.added_concerns, ...g.added_neutral]
      .map(link => ({ appid: g.appid, ...link }))),
    personalization_change: games.some(g => g.comparison.personalized_evidence_change !== 'none') ? 'additional_discovery_explanation' : 'none',
    official_recommendation_changed: false, exposure_policy_changed: false, quality_improvement: 'not_evaluated', ranking: 'not_performed' },
    limits: ['Baseline cards and official judgments are unchanged existing CandidateFlow results.',
      'Summary mappings do not become atomic mappings; partial/unknown and reset events remain separate.',
      'No cross-game scope equivalence, preference propagation, scoring or quality-gain claim.'] };
}

const gapText = { objective: '객관 사실 검수', mapping: '동일 범위 매핑 검토', preference: '직접 선호 확인', structure: '하위 상태 각각 확인' };
export function formatFeaturePreferenceShadow(report) {
  const lines = ['D3·D4·D5 Baseline / Shadow 비교 — 공식 상태·노출·순위 변경 없음',
    `동일 후보: ${report.candidate_appids.join(', ')} / 프로필 ${report.shadow.context.profile.id} v${report.shadow.context.profile.version}`,
    `개인화 근거 변화: ${report.summary.personalization_change} / 품질 향상: 미평가`];
  for (const game of report.shadow.games) {
    const card = report.baseline.cards.find(row => row.appid === game.appid);
    lines.push(`\n${game.name} (${game.appid}) — 공식 ${game.official_status} 유지`,
      `Baseline (기존 카드 원문):\n${formatCard(card)}`,
      `Shadow: ${game.comparison.personalized_evidence_change}${game.comparison.no_change_reason ? ` — ${game.comparison.no_change_reason}` : ''}`);
    for (const row of game.records) {
      lines.push(`  ${row.path} [${row.objective_state}] / ${row.preference_state} / ${row.mapping_state}`,
        `    근거 ${row.source.document}#${row.source.pointer}`);
      for (const link of row.links) lines.push(`    ${link.role}: ${link.preference_id}=${link.response} (${link.evaluation_basis.kind}); ${link.change}`);
      if (row.missing.length) lines.push(`    보류: ${row.missing.map(g => `${gapText[g.axis]} (${g.reason})`).join(' / ')}`);
    }
  }
  lines.push('\n기존 질문의 검수된 대비 가능성 (질문 제시·응답 생성 없음)');
  for (const suggestion of report.shadow.questions.suggestions) lines.push(
    `  ${suggestion.question_id}: ${suggestion.facet_ids.join(', ')} — ${suggestion.targets.map(t => `${t.name} ${t.records.map(r => r.path).join(', ')} [${t.mapping.source_status}; ${t.mapping.scope}]`).join(' / ')}`,
    '    서로 다른 응답이면 각 문서화된 구성/진행 관심을 구분할 수 있습니다. 같은 응답·neutral·unknown이면 구분되지 않을 수 있습니다. 원자 행위로 전파하지 않습니다.');
  if (!report.shadow.questions.suggestions.length) lines.push('  현재 집합에서 검수된 질문 대비 없음. 차이를 만들기 위해 질문을 추가하지 않습니다.');
  const pending = report.shadow.questions.checks.filter(row => row.state === 'unanswered_existing_question_scope_ready' && row.suggestion_state !== 'scoped_contrast_available');
  for (const row of pending) lines.push(`  ${row.name} ${row.question_id}/${row.facet_id}: 사실·기존 매핑은 있으나 후보 간 검수된 대비가 없어 질문 제안 보류`);
  lines.push('원문·범위·상태·응답 출처·매핑 검토·데이터 우선 공백 전체는 --json에서 확인합니다.');
  return lines.join('\n');
}
