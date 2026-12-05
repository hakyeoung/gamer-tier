// Post-processing only: no Session, question selection or recommendation calls.
const UNEVALUATED = '미평가';
const directional = response => ['like', 'avoid'].includes(response);
const facetIds = entries => entries.map(e => e.facet_id).sort();
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const countBy = (entries, key) => Object.fromEntries([...new Set(entries.map(e => e[key]))].sort()
  .map(value => [value, entries.filter(e => e[key] === value).length]));

function labelsFor(results, feedback) {
  if (feedback.schema_version !== 1 || feedback.source !== 'user_reported_summary' ||
      feedback.dataset_role !== 'development_diagnostic' || feedback.independent_test_set !== false ||
      !Array.isArray(feedback.games)) throw new Error('개발용 사용자 보고 라벨 형식 불일치');
  const knownIds = new Set(results.map(g => g.appid)), labels = new Map();
  for (const label of feedback.games) {
    if (!knownIds.has(label.appid) || labels.has(label.appid)) throw new Error('라벨 App ID 범위/중복 오류');
    if (!['preferred', 'less_preferred', 'deferred'].includes(label.preference) ||
        !['primary', 'provisional', 'excluded'].includes(label.comparison_scope) ||
        !['reported', 'limited', 'unknown'].includes(label.experience) ||
        label.strength !== 'not_quantified' || !Array.isArray(label.reasons) ||
        !label.reasons.every(r => typeof r === 'string' && r.trim())) throw new Error('라벨 상태/근거 오류');
    if ((label.preference === 'deferred') !== (label.comparison_scope === 'excluded') ||
        (label.experience === 'limited' && label.comparison_scope === 'primary') ||
        (label.preference !== 'deferred' && (!label.reasons.length || label.experience === 'unknown'))) {
      throw new Error('선호·경험 범위 불일치');
    }
    labels.set(label.appid, structuredClone(label));
  }
  return results.map(game => labels.get(game.appid) ?? {
    appid: game.appid, preference: 'deferred', comparison_scope: 'excluded',
    experience: 'unknown', strength: 'not_quantified', reasons: ['실제 게임 선호가 명확하게 제공되지 않음'],
  });
}

function auditEvidence(bank, snapshot, game, evidence, polarity) {
  const q = bank.questions.find(row => row.id === evidence.question_id);
  const f = q?.facets.find(row => row.id === evidence.facet_id);
  const example = f?.supported_examples.find(row => row.appid === game.appid);
  const response = polarity === 'positive' ? 'like' : 'avoid';
  const responseMatches = snapshot.answers[q?.id]?.[f?.id] === response && evidence.response === response;
  // Check emitted evidence against the reviewed mapping, without reimplementing
  // the recommender. Source-row consistency is covered by existing MVP tests.
  const recordMatches = Boolean(q?.enabled_in_10game_mvp && example &&
    evidence.text === f.text && evidence.source_document === example.source_document &&
    evidence.source_status === example.source_status &&
    equal(evidence.source_dimensions, example.source_dimensions) &&
    evidence.scope_or_note === example.scope_or_note &&
    evidence.source === `questions/roguelike_question_bank_v03.json#${q.id}/${f.id}`);
  return {
    appid: game.appid, polarity, ...structuredClone(evidence),
    mapping_record_check: recordMatches ? 'pass' : 'fail',
    general_preference_check: responseMatches ? 'pass' : 'fail',
    feature_semantics: { status: UNEVALUATED, decision: null, note: null },
    satisfaction_explanation: { status: UNEVALUATED, relation: null, note: null },
  };
}

function informationProfile(summary) {
  const observations = summary.observations;
  const known = observations.filter(e => e.feature_knowledge === 'recorded_for_scope');
  const unknown = observations.filter(e => e.feature_knowledge !== 'recorded_for_scope');
  return {
    // These counts partition the active facets; they are not fit/confidence scores.
    active_facet_count: observations.length,
    known_directional: facetIds(known.filter(e => directional(e.user_response))),
    known_neutral: facetIds(known.filter(e => e.preference_knowledge === 'neutral')),
    known_user_unknown: facetIds(known.filter(e => e.preference_knowledge === 'unknown')),
    known_not_asked: facetIds(known.filter(e => e.preference_knowledge === 'not_asked')),
    known_not_presented: facetIds(known.filter(e => e.preference_knowledge === 'not_presented')),
    feature_or_scope_unconfirmed: facetIds(unknown),
    unconfirmed_by_status: countBy(unknown, 'feature_knowledge'),
    answered_directional_but_feature_unconfirmed: facetIds(unknown.filter(e => directional(e.user_response))),
    additional_experiences_unassessed: structuredClone(summary.additional_experiences),
    evidence_availability: known.some(e => directional(e.user_response)) ? 'directional_records_observed' : 'no_directional_records',
    overall_information_sufficiency: UNEVALUATED,
  };
}

function pairRecord(preferred, lessPreferred, stratum) {
  const left = facetIds(preferred.recommendation.positive), right = facetIds(lessPreferred.recommendation.positive);
  const leftConcerns = facetIds(preferred.recommendation.concerns), rightConcerns = facetIds(lessPreferred.recommendation.concerns);
  const groupDifferent = preferred.recommendation.group !== lessPreferred.recommendation.group;
  const samePositive = !groupDifferent && preferred.recommendation.group === 'positive_only';
  return {
    preferred_appid: preferred.appid, less_preferred_appid: lessPreferred.appid, stratum,
    group_different: groupDifferent,
    positive_records_differ: !equal(left, right), concern_records_differ: !equal(leftConcerns, rightConcerns),
    common_positive_facets: left.filter(id => right.includes(id)),
    one_sided_positive_records: {
      preferred: left.filter(id => !right.includes(id)), less_preferred: right.filter(id => !left.includes(id)),
    },
    status: samePositive ? 'unseparated_same_positive_only'
      : groupDifferent ? 'different_groups_requires_review' : 'same_group_requires_review',
    actual_preference_explanation: UNEVALUATED,
    cause: '원인 미확정',
  };
}

function pairCounts(pairs) {
  return {
    status: pairs.length ? 'observed' : 'not_evaluable',
    pair_count: pairs.length,
    different_group_pairs: pairs.filter(p => p.group_different).length,
    different_evidence_record_pairs: pairs.filter(p => p.positive_records_differ || p.concern_records_differ).length,
    unseparated_same_positive_only_pairs: pairs.filter(p => p.status === 'unseparated_same_positive_only').length,
  };
}

export function evaluateSnapshot(bank, snapshot, summaries, feedback) {
  const labels = labelsFor(snapshot.results, feedback);
  const games = snapshot.results.map(recommendation => {
    const label = labels.find(row => row.appid === recommendation.appid);
    const summary = summaries.find(row => row.appid === recommendation.appid);
    const reviews = ['positive', 'concerns'].flatMap(key => recommendation[key].map(e =>
      auditEvidence(bank, snapshot, recommendation, e, key === 'positive' ? 'positive' : 'concern')));
    return {
      appid: recommendation.appid, name: recommendation.name, label,
      recommendation: structuredClone(recommendation), information: informationProfile(summary),
      alignment: label.preference === 'deferred' ? 'excluded_unknown_preference'
        : label.preference === 'less_preferred' && recommendation.group === 'positive_only'
          ? 'less_preferred_in_positive_only'
          : label.preference === 'preferred' && recommendation.group === 'positive_only'
            ? 'positive_evidence_for_preferred_not_success_proof' : 'requires_review',
      evidence_reviews: reviews,
      game_review: { status: UNEVALUATED, explanation: null, missing_experiences: [], cause: '원인 미확정' },
    };
  });
  const preferred = games.filter(g => g.label.preference === 'preferred');
  const lessPreferred = games.filter(g => g.label.preference === 'less_preferred');
  const pairs = preferred.flatMap(left => lessPreferred.map(right => pairRecord(left, right,
    [left, right].some(g => g.label.comparison_scope === 'provisional') ? 'provisional' : 'primary')));
  const primary = games.filter(g => g.label.comparison_scope === 'primary');
  const provisional = games.filter(g => g.label.comparison_scope === 'provisional');
  const reviews = games.flatMap(g => g.evidence_reviews);
  const crossTab = rows => Object.fromEntries(['preferred', 'less_preferred'].map(preference =>
    [preference, countBy(rows.filter(g => g.label.preference === preference).map(g => g.recommendation), 'group')]));
  return {
    schema_version: 1,
    dataset: { role: feedback.dataset_role, source: feedback.source, independent_test_set: false,
      warning: '개발 논의에 사용한 단일 사용자 진단 사례. 일반 추천 정확도·인과 설명력으로 해석하지 않음' },
    coverage: { total_games: games.length, reported_preference_games: primary.length + provisional.length,
      primary_games: primary.length, provisional_games: provisional.length,
      excluded_unknown_games: games.filter(g => g.label.preference === 'deferred').length,
      by_preference: countBy(labels, 'preference') },
    cross_tab: { primary: crossTab(primary), provisional: crossTab(provisional) },
    pair_summary: {
      primary: pairCounts(pairs.filter(p => p.stratum === 'primary')),
      provisional: pairCounts(pairs.filter(p => p.stratum === 'provisional')),
    },
    evidence_audit: { emitted_records: reviews.length,
      mapping_record_failures: reviews.filter(r => r.mapping_record_check === 'fail').length,
      general_preference_failures: reviews.filter(r => r.general_preference_check === 'fail').length,
      source_status_counts: countBy(reviews, 'source_status'),
      feature_semantics: UNEVALUATED, satisfaction_explanation: UNEVALUATED,
      warning: '기록·응답 일관성 통과는 특징의 의미·실제 만족도 설명력의 검증이 아님' },
    manual_review: { status: UNEVALUATED, evidence_rows: reviews.length, game_rows: games.length,
      feature_decisions: ['scoped_support', 'overgeneralized', 'unsupported', 'insufficient_information'],
      satisfaction_relations: ['explains_positive', 'explains_negative', 'not_relevant', 'insufficient_information'],
      instructions: 'games[].evidence_reviews에서 특징 의미와 만족도 관계를 따로 검토하고 note에 근거를 기록. 미검토는 미평가 유지' },
    pairs, games,
  };
}
