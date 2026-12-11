import { readFileSync } from 'node:fs';
import { summarizeCandidates, comparisonSnapshot } from './comparison.mjs';

const BANK = 'questions/roguelike_question_bank_v03.json';
const FEATURES = 'questions/roguelike_10games_features_v010.json';
const byId = (a, b) => a.id.localeCompare(b.id);
const source = (document, locator) => ({ document, locator });

function observationRecord(entry) {
  return {
    ...structuredClone(entry), id: entry.facet_id,
    sources: [
      source(BANK, `question_id=${entry.question_id}; facet_id=${entry.facet_id}; appid=${entry.appid}`),
      ...(entry.source_document ? [source(`questions/${entry.source_document}`,
        `App ID ${entry.appid} / ${entry.source_dimensions.join('+')}`)] : []),
    ],
  };
}

function featureSources(data, ids) {
  return ids.map(id => {
    const evidence = data.evidence.find(record => record.id === id);
    if (!evidence) throw new Error(`판단 범위 출처를 찾을 수 없습니다: ${id}`);
    return { ...structuredClone(evidence), registry: FEATURES };
  });
}

export function buildJudgmentScopes(session) {
  // Read only. No manual reviews, game preference labels, pilot answers or strategy cases.
  const data = JSON.parse(readFileSync(new URL('../questions/roguelike_10games_features_v010.json', import.meta.url), 'utf8'));
  const ids = session.bank.metadata.games.map(game => game.appid).sort();
  if (JSON.stringify(ids) !== JSON.stringify(data.games.map(game => game.appid).sort())) {
    throw new Error('판단 범위 문서와 개발용 게임 범위가 다릅니다.');
  }
  const generalBuild = session.bank.questions.find(question => question.id === 'Q06');
  const relatedBuildResponse = generalBuild ? [{
    question_id: generalBuild.id,
    response: structuredClone(session.answers.get(generalBuild.id) ?? null),
    relation: 'general_build_question_not_a_direct_answer_to_this_operation',
    sources: [source(BANK, 'question_id=Q06')],
  }] : [];

  const games = summarizeCandidates(session).map(summary => {
    const game = data.games.find(game => game.appid === summary.appid);
    const observations = summary.observations.map(observationRecord).sort(byId);
    const supported = observations.filter(entry => entry.feature_knowledge === 'recorded_for_scope' &&
      ['like', 'avoid'].includes(entry.user_response)).map(entry => ({
      ...entry,
      claim_kind: entry.user_response === 'like' ? 'general_preference_match' : 'explicit_avoidance_concern',
      claim_scope: entry.scope_or_note,
      interpretation: '기록된 범위의 특징과 직접 응답의 연결. 실제 사용·만족·중요도의 확인이 아님.',
    }));
    const unanswered = observations.filter(entry => entry.feature_knowledge === 'recorded_for_scope' &&
      ['not_asked', 'not_presented'].includes(entry.preference_knowledge));

    for (const note of summary.additional_experiences) {
      unanswered.push({
        ...structuredClone(note), id: note.id,
        feature_knowledge: 'recorded_for_scope',
        preference_knowledge: 'not_directly_assessed',
        reason: '기존 설명 문서에 기록된 경험. 다른 항목의 응답을 이 경험의 직접 응답으로 대체하지 않음.',
        sources: [source('recommender-mvp/experience-notes.json', `id=${note.id}`),
          source(`questions/${note.source_document}`, `App ID ${note.appid} / ${note.source_dimensions.join('+')}`)],
      });
    }
    for (const operation of game.dimensions.D4.growth_operations) {
      if (!['confirmed', 'partial'].includes(operation.status)) continue;
      unanswered.push({
        id: operation.id, appid: game.appid,
        question_id: null, facet_id: null, user_response: null,
        text: operation.value,
        feature_knowledge: 'recorded_for_scope', source_status: operation.status,
        preference_knowledge: 'not_directly_assessed',
        scope_or_note: operation.phases.join(' / '),
        operation: structuredClone(operation),
        related_questions: structuredClone(relatedBuildResponse),
        reason: '현재 Q06은 일반 빌드·편성을 묻는다. 이 대상·국면·행위의 개별 선호를 직접 질문하지 않았으며 일반 응답에서 추론하지 않음.',
        sources: [source(FEATURES, `appid=${game.appid}; D4.growth_operations.id=${operation.id}`),
          ...featureSources(data, operation.evidence_refs)],
      });
    }

    const context = game.dimensions.D3;
    const contextRecord = {
      id: `documented_D3_${game.appid}`, appid: game.appid, question_id: null, facet_id: null,
      text: context.description, scope: context.scope, source_status: context.status,
      interpretation: '문서에 명시된 국면 설명. 핵심 활동을 새로 추론하거나 이 국면 전체의 선호를 확인한 것이 아님.',
      sources: featureSources(data, [context.evidence_ref]),
    };
    const limits = [
      {
        id: 'feature_match_is_not_reported_experience',
        text: '일반 선호와 특징의 일치는 실제 플레이·만족·중요도·반복 의향을 확인한 기록이 아니다.',
        sources: [source(BANK, 'metadata.rules')],
      },
      {
        id: 'evidence_may_overlap',
        text: '여러 긍정 근거가 같은 경험을 겹쳐 설명할 수 있다. 각각을 독립적인 만족 보증이나 가산점으로 보지 않는다.',
        sources: [source(BANK, 'metadata.rules'), source('recommender-mvp/policy.mjs', 'reasonFamily')],
      },
      {
        id: 'documented_context_not_fully_assessed',
        text: `부분적인 선호 일치를 다음 활동 전체의 추천으로 확대하지 않음: ${context.description}`,
        sources: structuredClone(contextRecord.sources),
      },
    ];
    if (supported.some(entry => entry.user_response === 'like') && supported.some(entry => entry.user_response === 'avoid')) {
      limits.push({
        id: 'coexisting_directions',
        text: '다른 범위의 선호와 회피가 공존한다. 모순·상쇄·전체 비선호로 단정하지 않는다.',
        sources: supported.flatMap(entry => structuredClone(entry.sources)),
      });
    }
    const mode = structuredClone(summary.mode_assessment);
    if (mode.alternative) limits.push({
      id: 'mode_evidence_is_scoped',
      text: '기본 모드의 제한과 대안 모드를 구분한다. 기본 모드의 긍정 근거를 대안 모드 선호로 전용하지 않는다.',
      sources: [source(BANK, 'question_id=Q02-R; game_specific_modes')],
    });
    for (const limit of limits) {
      limit.related_question_ids = [...new Set(supported.map(entry => entry.question_id))].sort();
      limit.applies_to_claim_ids = supported.map(entry => entry.id);
    }

    return {
      appid: summary.appid, name: summary.name,
      recommendation_group: summary.group,
      supported_claims: supported,
      unanswered_experiences: unanswered.sort(byId),
      unknown_responses: observations.filter(entry => entry.preference_knowledge === 'unknown'),
      neutral_responses: observations.filter(entry => entry.preference_knowledge === 'neutral'),
      unresolved_mappings: observations.filter(entry => entry.feature_knowledge !== 'recorded_for_scope'),
      documented_contexts: [contextRecord],
      mode_constraints: mode.standard_mode === 'not_applicable' ? [] : [{
        ...mode, sources: [source(BANK, `question_id=${mode.question_id}; facet_id=${mode.facet_id ?? 'single_choice'}`),
          source(BANK, 'question_id=Q02-R'), source('recommender-mvp/engine.mjs', 'Session.results: rhythm compatibility')],
      }],
      judgment_limits: limits,
    };
  });
  return {
    schema_version: '1.0', purpose: 'judgment_scope_explanation_only',
    session_context: {
      response_state: session.answers.size ? 'answers_present' : 'no_answers',
      answered_question_ids: [...session.answers.keys()].sort(),
    },
    policy_notice: {
      text: '현재 후보 탐색은 positive_only를 우선한다. 판단 범위의 넓이를 검사해 순서를 정하는 구조가 아니므로, 설명 범위가 좁은 게임이 먼저 제시될 수 있다.',
      sources: [source('recommender-mvp/engine.mjs', 'Session.candidates / Session.comparisonPool')],
    },
    games,
  };
}

export function judgmentSnapshot(session, selectedIds = null) {
  return { ...comparisonSnapshot(session, selectedIds), judgment_scopes: buildJudgmentScopes(session) };
}
