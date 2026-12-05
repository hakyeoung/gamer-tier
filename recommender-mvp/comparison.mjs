import { readFileSync } from 'node:fs';
import { scopePending } from './engine.mjs';

const experienceNotes = JSON.parse(readFileSync(new URL('./experience-notes.json', import.meta.url), 'utf8'));
const comparisonAxes = JSON.parse(readFileSync(new URL('./comparison-axes.json', import.meta.url), 'utf8'));
const isRecorded = entry => entry.feature_knowledge === 'recorded_for_scope';
const isNotAsked = entry => ['not_asked', 'not_presented'].includes(entry.preference_knowledge);
const LIMITS = [
  '같은 추천 그룹은 실제 게임 적합도가 같다는 뜻이 아닙니다. 순위와 점수는 계산하지 않습니다.',
  '한쪽에서만 기록이 확인돼도 다른 게임에 그 특징이 없다는 뜻은 아닙니다.',
  '같은 facet의 기록도 판본·모드·국면과 세부 작동 방식까지 동일함을 보장하지 않습니다.',
  '부분 확인은 원문의 상태 그대로입니다. 질문하지 않은 취향과 반복 경험의 다양성·만족도는 추론하지 않습니다.',
];

function validateGame(session, appid) {
  if (!Number.isSafeInteger(appid) || appid <= 0) throw new Error('App ID는 양의 정수로 입력해 주세요.');
  if (!session.bank.metadata.games.some(g => g.appid === appid)) {
    throw new Error(`대표 10개에 없는 App ID: ${appid}`);
  }
}

function observation(session, game, question, facet) {
  const example = facet.supported_examples.find(e => e.appid === game.appid);
  const review = session.bank.metadata.mapping_review?.find(r => r.appid === game.appid && r.facet_id === facet.id);
  const answer = session.answers.get(question.id);
  const response = answer?.[facet.id] ?? null;
  let featureKnowledge, featureReason;
  if (example && !scopePending(example)) {
    featureKnowledge = 'recorded_for_scope';
    featureReason = '질문 은행에 이 범위의 긍정 사례가 기록됨. 원문 전체의 완전성을 보장하지 않음';
  } else if (example) {
    featureKnowledge = example.source_status === 'unknown' ? 'source_unconfirmed' : 'scope_unconfirmed';
    featureReason = example.source_status === 'unknown' ? '원문 특징이 미확인이라 집계 보류' : '판본·적용 범위 확인 전 집계 보류';
  } else {
    featureKnowledge = review ? 'mapping_deferred' : 'not_recorded';
    featureReason = review?.reason ?? '긍정 사례 목록에 없어 해당 특징의 존재·부재를 판단할 수 없음';
  }
  const preferenceKnowledge = response === null ? (answer ? 'not_presented' : 'not_asked')
    : response === 'unknown' ? 'unknown' : response === 'neutral' ? 'neutral' : 'known_direction';
  const preferenceReason = {
    not_asked: '이 항목의 선호를 아직 질문하지 않음',
    not_presented: '문항에는 응답했지만 이 조건부 항목은 노출되지 않아 선호를 묻지 않음',
    unknown: '사용자가 잘 모르겠다고 응답함. 질문하지 않은 상태와 구별',
    neutral: '사용자가 상관없다고 응답함. 선호 방향을 부여하지 않음',
    known_direction: '사용자가 이 항목의 선호 또는 회피를 직접 응답함',
  }[preferenceKnowledge];
  return {
    appid: game.appid, question_id: question.id, facet_id: facet.id, text: facet.text,
    user_response: response, feature_knowledge: featureKnowledge, feature_reason: featureReason,
    preference_knowledge: preferenceKnowledge, preference_reason: preferenceReason,
    source_document: example?.source_document ?? (review ? session.bank.metadata.based_on : null),
    source_dimensions: [...(example?.source_dimensions ?? (review ? question.dimension.split('+') : []))],
    source_status: example?.source_status ?? review?.source_status ?? 'not_recorded',
    scope_or_note: example?.scope_or_note ?? review?.reason ?? '게임 특징과 적용 범위가 기록되지 않음',
    mapping_reference: example?.mapping_reference ?? `questions/roguelike_question_bank_v03.json#${question.id}/${facet.id}`,
    comparison_status: !['recorded_for_scope'].includes(featureKnowledge) ? 'feature_comparison_insufficient'
      : response === 'like' ? 'confirmed_match' : response === 'avoid' ? 'confirmed_concern'
      : response === 'neutral' ? 'no_preference' : 'preference_unassessed',
  };
}

function additionalExperiences(session, game) {
  if (experienceNotes.based_on !== session.bank.metadata.based_on) throw new Error('추가 경험의 근거 문서 불일치');
  return experienceNotes.experiences.filter(note => note.appid === game.appid).map(note => ({
    ...structuredClone(note), question_id: null, facet_id: null, user_response: null,
    preference_knowledge: 'not_assessed_by_current_questions',
    comparison_status: 'additional_experience_preference_unassessed',
    reason: '기존 특징표의 설명 전용 경험. 이 경험 자체의 선호를 묻지 않았으므로 다른 응답에서 추론하지 않음',
    source_reference: `questions/${note.source_document}#App-ID-${note.appid}/${note.source_dimensions.join('+')}`,
  }));
}

function makeSummary(session, result) {
  const observations = session.bank.questions.filter(q => q.enabled_in_10game_mvp && q.mode === 'independent_ratings')
    .flatMap(q => q.facets.map(f => observation(session, result, q, f)));
  const enrich = evidence => ({ ...structuredClone(evidence),
    ...observations.find(entry => entry.facet_id === evidence.facet_id),
  });
  const beatExample = session.bank.questions.find(q => q.id === 'Q02')?.facets.find(f => f.id === 'Q02_c')
    ?.supported_examples.find(e => e.appid === result.appid);
  return {
    appid: result.appid, name: result.name, group: result.group, rank: result.rank,
    matches: result.positive.map(enrich), concerns: result.concerns.map(enrich),
    not_judged: {
      known_feature_preference_not_asked: observations.filter(e => isRecorded(e) && isNotAsked(e)),
      known_feature_user_unknown: observations.filter(e => isRecorded(e) && e.preference_knowledge === 'unknown'),
      game_feature_or_scope_unconfirmed: observations.filter(e => !isRecorded(e)),
    },
    no_preference: observations.filter(e => isRecorded(e) && e.preference_knowledge === 'neutral'),
    additional_experiences: additionalExperiences(session, result),
    mode_assessment: {
      appid: result.appid,
      standard_mode: result.standard_mode,
      question_id: result.compatibility_evidence?.question_id ?? null,
      facet_id: result.compatibility_evidence?.facet_id ?? null,
      user_response: result.compatibility_evidence?.response ?? null,
      source_document: beatExample?.source_document ?? null,
      source_dimensions: [...(beatExample?.source_dimensions ?? [])],
      source_status: beatExample?.source_status ?? 'not_recorded',
      scope_or_note: beatExample?.scope_or_note ?? '별도 모드 적합성 관문 없음',
      compatibility_evidence: structuredClone(result.compatibility_evidence ?? null),
      compatibility_answers: structuredClone(result.compatibility_answers ?? null),
      alternative: structuredClone(result.alternative),
      reason: result.standard_mode === 'not_applicable' ? '별도 적합성 관문 없음'
        : '기본 리듬 모드 적합성은 박자 조작에 대한 직접 응답으로 판단. 기본 모드의 근거를 대안 모드에 자동 적용하지 않음',
      mapping_reference: result.standard_mode === 'not_applicable' ? null : 'questions/roguelike_question_bank_v03.json#Q02-R',
    },
    observations,
    limits: [...LIMITS],
  };
}

export function summarizeCandidates(session) {
  return session.results().map(result => makeSummary(session, result));
}

export function summarizeGame(session, appid) {
  validateGame(session, appid);
  return makeSummary(session, session.results().find(result => result.appid === appid));
}

function playExperienceComparisons(session, leftId, rightId) {
  const comparisons = [], omitted = [];
  for (const axis of comparisonAxes.axes) {
    const left = axis.entries.find(entry => entry.appid === leftId);
    const right = axis.entries.find(entry => entry.appid === rightId);
    const supported = entry => entry && comparisonAxes.based_on === session.bank.metadata.based_on &&
      entry.source_document === comparisonAxes.based_on && entry.text && entry.scope_or_note &&
      ['confirmed', 'partial'].includes(entry.source_status) &&
      Array.isArray(entry.source_components) &&
      axis.required_dimensions.every(dimension => entry.source_components.some(component =>
        component.dimension === dimension && ['confirmed', 'partial'].includes(component.source_status) &&
        component.source_excerpt && component.source_scope));
    if (!supported(left) || !supported(right)) {
      omitted.push({ axis_id: axis.id, title: axis.title, comparison_status: 'insufficient_axis_alignment',
        reason: '같은 비교 축의 양쪽 대응 근거가 충분하지 않아 병렬 설명을 생략함. 게임 특징의 부재를 뜻하지 않음' });
      continue;
    }
    comparisons.push({ axis_id: axis.id, title: axis.title, criterion: axis.criterion,
      comparison_status: 'parallel_scoped_records',
      left: { ...structuredClone(left), metadata_reference: `comparison-axes.json#${axis.id}/${leftId}` },
      right: { ...structuredClone(right), metadata_reference: `comparison-axes.json#${axis.id}/${rightId}` },
      reason: '명시적으로 대응한 같은 축의 원문 경험을 각 국면에 한정해 병렬 설명함. 배타성·기능 부재·상대 선호를 추론하지 않음' });
  }
  return { comparisons, omitted };
}

export function compareGames(session, leftId, rightId) {
  validateGame(session, leftId);
  validateGame(session, rightId);
  if (leftId === rightId) throw new Error('서로 다른 두 게임의 App ID를 입력해 주세요.');
  const results = session.results();
  const left = makeSummary(session, results.find(g => g.appid === leftId));
  const right = makeSummary(session, results.find(g => g.appid === rightId));
  const common = [], oneSided = [], bothUnconfirmed = [];
  for (let i = 0; i < left.observations.length; i++) {
    const a = left.observations[i], b = right.observations[i];
    const entry = { question_id: a.question_id, facet_id: a.facet_id, text: a.text,
      user_response: a.user_response, left: a, right: b };
    if (isRecorded(a) && isRecorded(b)) {
      common.push({ ...entry, comparison_status: 'recorded_in_both',
        reason: '같은 facet의 경험이 양쪽 범위에서 기록됨. 세부 작동 방식이나 전체 적합도가 같다는 뜻은 아님' });
    } else if (isRecorded(a) || isRecorded(b)) {
      oneSided.push({ ...entry, comparison_status: 'one_sided_record',
        recorded_appid: isRecorded(a) ? leftId : rightId,
        unconfirmed_appid: isRecorded(a) ? rightId : leftId,
        actual_difference_status: 'not_established',
        reason: '한쪽의 적용 가능한 기록만 확인됨. 다른 게임에서의 부재·열위나 실제 차이는 입증되지 않음' });
    } else {
      bothUnconfirmed.push({ ...entry, comparison_status: 'comparison_insufficient',
        reason: '양쪽 게임의 특징 또는 적용 범위가 부족해 이 항목을 비교할 수 없음' });
    }
  }
  const playExperiences = playExperienceComparisons(session, leftId, rightId);
  return {
    comparison_version: 1, left, right,
    play_experience_comparisons: playExperiences.comparisons,
    omitted_play_experience_axes: playExperiences.omitted,
    common_experiences: common,
    common_matches: common.filter(e => e.user_response === 'like'),
    one_sided_records: oneSided,
    unconfirmed_on_both_sides: bothUnconfirmed,
    actual_differences: { status: 'insufficient_evidence', items: [],
      reason: '현재 긍정 사례 자료는 특징의 부재·배타성 또는 동일 조건에서의 실제 차이를 입증하지 못함' },
    relative_fit: { status: 'not_determined', winner_appid: null,
      reason: '근거별 비교만 제공하며 같은 그룹·기록 개수로 실제 적합도 우열을 결정하지 않음' },
    limits: [...LIMITS],
  };
}

export function comparisonSnapshot(session, selectedIds = null) {
  if (selectedIds !== null && (!Array.isArray(selectedIds) || selectedIds.length !== 2)) {
    throw new Error('비교할 App ID 두 개가 필요합니다.');
  }
  const comparison = selectedIds ? compareGames(session, ...selectedIds) : null;
  return { ...session.snapshot(), evidence_summaries: summarizeCandidates(session), comparison };
}
