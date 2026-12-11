import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { loadBank, Session, auditBank } from './engine.mjs';
import { GROUPS, GROUP_LABELS, RATINGS } from './policy.mjs';
import { SCENARIOS, playScenario } from './scenarios.mjs';
import { compareGames } from './comparison.mjs';
import { withStrategyCases } from './strategy-cases.mjs';
import { buildJudgmentScopes, judgmentSnapshot } from './judgment-scope.mjs';
import { formatRecommendations as formatBaseRecommendations, coreExperienceQuestion, answerCoreExperience,
  importRecommendationAnswers, formatCoreExperienceQuestion, STATUS_LABELS } from './recommendation.mjs';
import { AdaptiveQuestions, bankTask, coreTask } from './question-planner.mjs';
import { AdaptiveQuestionsV2 } from './question-planner-v2.mjs';
import { initializeResponseProfile, importResponseProfile, exportResponseProfile, recordScopedAnswers, recordCorePreference } from './response-profile.mjs';
import { questionVersion } from './experience-questions.mjs';
import { retiredInformationFacets } from './information-experiences.mjs';
import { loadDevelopmentCatalog } from './development-catalog.mjs';
import { createDevelopmentSession } from './development-session.mjs';
import { recommendWithDDCampaignReview as recommendGames, describeDDCampaignApplication } from './dd-campaign-application.mjs';

function formatRecommendations(report) {
  return [formatBaseRecommendations(report), ...report.games.map(describeDDCampaignApplication).filter(Boolean)].join('\n');
}

export function recommendationSnapshot(session, selectedIds = null, planner = null) {
  const snapshot = judgmentSnapshot(session, selectedIds), recommendations = recommendGames(session);
  if (snapshot.comparison) snapshot.comparison = informationComparison(snapshot.comparison, recommendations);
  return { ...snapshot, recommendations,
    ...(recommendations.information_schema_version ? { legacy_candidate_diagnostics_notice:
      'games/evidence_summaries/judgment_scopes는 기존 질문 은행의 관측 진단입니다. 독립 경험의 추천 판단은 recommendations, 비교는 comparison을 사용하세요.' } : {}),
    ...(planner ? { adaptive: planner.snapshot() } : {}),
    ...(session.responseProfile ? { response_profile: exportResponseProfile(session) } : {}) };
}

function informationComparison(comparison, recommendations) {
  if (!recommendations.information_schema_version) return comparison;
  const enrich = summary => {
    const game = recommendations.games.find(g => g.appid === summary.appid);
    const inactive = new Set((game.evidence_applicability?.applications ?? []).filter(a => a.action === 'adjust_target_scope').map(a => a.target));
    const active = e => !retiredInformationFacets.has(e.facet_id) && !inactive.has(`${e.question_id}/${e.facet_id}`);
    return { ...summary, matches: summary.matches.filter(active),
      concerns: summary.concerns.filter(active),
      ...(game.stored_preference_application ? {
        game_mechanism_matches: game.positive.filter(e => e.kind === 'game_mechanism_direct_preference'),
        preference_application_notice: describeDDCampaignApplication(game) } : {}),
      independent_status: game.status,
      information_matches: game.positive.filter(e => e.semantic_id), information_concerns: game.concerns.filter(e => e.semantic_id),
      information_assessments: game.information_assessments };
  };
  return { ...comparison, left: enrich(comparison.left), right: enrich(comparison.right),
    common_matches: comparison.common_matches.filter(e => !retiredInformationFacets.has(e.facet_id)),
    information_notice: '과거 혼합 문항은 원본 관측에 보존하며 독립 경험 근거로 재사용하지 않습니다.' };
}

function profileNotice(profile) {
  const lines = [`응답 프로필: ${profile.id} · 버전 ${profile.version} · 종류 ${profile.kind} · 출처 ${profile.source.kind}`];
  if (profile.kind === 'historical') lines.push('과거 시나리오를 바탕으로 한 재현입니다. 현재 사용자 프로필과 구분하며 새 입력의 출처는 항목별로 기록합니다.');
  if (profile.kind === 'unattributed') lines.push('출처 없는 과거 응답입니다. 현재 사용자 프로필로 간주하지 않습니다.');
  if (profile.kind === 'synthetic') lines.push('가상 응답 프로필입니다. 실제 사용자 선호나 추천 품질의 관측 결과가 아닙니다.');
  return lines.join('\n');
}

function adaptiveBudgetNotice(planner) {
  const plan = planner.plan(), budget = plan.budget_accounting;
  return budget ? `질문 예산: 과거 응답의 질문 ${budget.imported_question_count}개는 재사용합니다. 이번 세션 새 질문 ${budget.new_question_count}/${plan.total_question_limit}개, 남은 질문 ${budget.remaining_question_count}개. 기존 응답 수정은 추가로 세지 않으며, 건너뛴 새 질문과 미응답 항목의 추가 노출은 포함합니다.` : null;
}

function preplayNotice(planner) {
  return (planner?.plan().reused_preplay_evaluations ?? []).filter(row => row.evaluation.worth_trying.user_verdict === 'negative')
    .map(row => `${row.evaluation.name}: 미플레이 상태의 기존 영상·설명 기반 의향은 '${row.evaluation.worth_trying.statement}'입니다. 같은 목적의 활동 질문은 자동 반복하지 않습니다. 명시적 재평가: :assess ${row.appid}. 공식 선호 응답이나 추천 상태로 변환하지 않습니다.`).join('\n');
}

export function formatResults(results, { brief = false, judgmentScopes = null } = {}) {
  const lines = ['\n근거별 후보 비교 · 같은 그룹은 실제 적합도가 같다는 뜻이 아닙니다. 그룹 안의 우열은 정하지 않았습니다.'];
  if (judgmentScopes && !brief) {
    lines.push(judgmentScopes.session_context.response_state === 'no_answers'
      ? '판단 범위 입력: 선호 응답 없음. 문서에 기록된 국면과 미질문·매핑 보류만 설명합니다.'
      : `판단 범위 입력: 현재 세션의 ${judgmentScopes.session_context.answered_question_ids.join(', ')} 응답만 사용합니다.`,
    '긍정·우려는 한정된 특징과 직접 응답의 연결입니다. 실제 사용·전체 만족·반복 의향·중요도를 확인한 기록이 아니며 근거끼리 겹칠 수 있습니다.',
    judgmentScopes.policy_notice.text);
  }
  const summarize = list => {
    const ordered = [...list].sort((a, b) => Number(a.question_id === 'Q04') - Number(b.question_id === 'Q04'));
    return ordered.slice(0, 2).map(e => `${e.text}${e.source_status === 'partial' ? ' · 원문 부분 확인' : ''} (${e.scope_or_note})`).join(' / ') +
      (ordered.length > 2 ? ` · 그 외 ${ordered.length - 2}건은 JSON 참조` : '');
  };
  for (const group of GROUPS) {
    const games = results.filter(r => r.group === group);
    if (!games.length) continue;
    lines.push(`\n[${GROUP_LABELS[group]}]`);
    for (const r of games) {
      lines.push(`- ${r.name} (App ID ${r.appid})`);
      if (brief) continue;
      if (r.positive.length) lines.push(`  긍정: ${summarize(r.positive)}`);
      if (r.concerns.length) lines.push(`  명시적 회피와 일치: ${summarize(r.concerns)}`);
      if (!r.positive.length && !r.concerns.length) lines.push('  비교할 선호 근거가 아직 부족합니다. 부적합 판정은 아닙니다.');
      if (r.unconfirmed.length || r.unjudged.length) {
        lines.push(`  확인 필요: 게임 특징·범위 ${r.unconfirmed.length}항목 / 사용자 판단 미정 ${r.unjudged.length}항목 (세부 기록은 JSON)`);
      }
    if (r.standard_mode !== 'not_applicable') {
      const labels = { not_recommended: '추천하지 않음', compatible: '적합성 확인', caution: '어려움 확인: 우선순위 낮춤',
        unconfirmed: '적합성 미확인: 일반 리듬 플레이 확정 추천 보류' };
      lines.push(`  기본 리듬 플레이: ${labels[r.standard_mode]} [${r.compatibility_evidence.question_id}${r.compatibility_evidence.facet_id ? `/${r.compatibility_evidence.facet_id}` : ''}]`);
    }
      if (r.alternative) lines.push(`  대안: ${r.alternative.explanation}`);
      const scope = judgmentScopes?.games.find(game => game.appid === r.appid);
      if (scope) {
        const matching = scope.supported_claims.filter(entry => entry.user_response === 'like').map(entry => entry.facet_id);
        const avoiding = scope.supported_claims.filter(entry => entry.user_response === 'avoid').map(entry => entry.facet_id);
        lines.push(`  판단 연결: 선호 ${matching.join(', ') || '미확인'} / 회피 ${avoiding.join(', ') || '미확인'} (각 근거의 원래 범위에 한정)`);
        const notes = scope.unanswered_experiences.filter(entry => entry.question_id === null);
        if (notes.length) lines.push(`  직접 미질문 경험: ${[...new Set(notes.map(entry => entry.text))].join(' / ')}`);
        const unasked = scope.unanswered_experiences.filter(entry => entry.preference_knowledge === 'not_asked');
        const hidden = scope.unanswered_experiences.filter(entry => entry.preference_knowledge === 'not_presented');
        const questions = entries => entries.map(entry => entry.facet_id).join(', ');
        const unresolved = [...new Set(scope.unresolved_mappings.map(entry => entry.feature_knowledge))];
        const pending = [
          unasked.length ? `미질문 ${questions(unasked)}` : null,
          hidden.length ? `미노출 ${questions(hidden)}` : null,
          scope.unknown_responses.length ? `모름 응답 ${questions(scope.unknown_responses)}` : null,
          scope.neutral_responses.length ? `상관없음 ${questions(scope.neutral_responses)}` : null,
          unresolved.length ? `매핑·범위 보류 (${unresolved.map(state => ({ not_recorded: '미기록', mapping_deferred: '매핑 보류', scope_unconfirmed: '판본·범위 미확인', source_unconfirmed: '원 특징 미확인' })[state]).join(', ')})` : null,
        ].filter(Boolean);
        if (pending.length) lines.push(`  구분해서 보존: ${pending.join(' / ')}. 세부 출처는 :json.`);
        for (const context of scope.documented_contexts) lines.push(`  주장 한계: 문서 국면 [${context.scope}] 전체의 선호·만족으로 확대하지 않습니다.`);
        if (scope.judgment_limits.some(limit => limit.id === 'coexisting_directions')) lines.push('  선호·회피가 다른 범위에서 공존합니다. 전체 비선호나 상쇄를 판단하지 않았습니다.');
      }
    }
  }
  return lines.join('\n');
}

export function parseCompareCommand(command) {
  const match = /^:compare\s+([1-9]\d*)\s+([1-9]\d*)(?:\s+--cases)?$/.exec(command.trim());
  if (!match) throw new Error('사용법: :compare <appid1> <appid2> [--cases] (양의 정수 두 개)');
  const appids = match.slice(1).map(Number);
  if (!appids.every(Number.isSafeInteger)) throw new Error('App ID가 정수 범위를 벗어났습니다.');
  return appids;
}

export function formatComparison(comparison, { hasSessionAnswers } = {}) {
  const { left, right } = comparison;
  const games = [left, right];
  hasSessionAnswers ??= games.some(game => game.observations.some(entry => entry.user_response !== null) ||
    game.mode_assessment.user_response !== null);
  const groupLabel = game => {
    if (game.independent_status) return STATUS_LABELS[game.independent_status];
    if (game.group !== 'insufficient') return GROUP_LABELS[game.group];
    if (!hasSessionAnswers) return '선호 응답 없음 · 객관적 특징만 비교';
    const mapped = game.observations.some(entry => entry.user_response !== null && entry.feature_knowledge === 'recorded_for_scope');
    return mapped ? '응답 있음 · 선호·회피 방향의 근거 미확인' : '응답 있음 · 해당 범위의 매핑 근거 부족';
  };
  const partial = entry => entry.source_status === 'partial' ? ' · 원문 부분 확인' : '';
  const facetText = entry => ({
    Q06_b: '아이템·무기·스킬을 선택·조합해 빌드 발전',
    Q01_b: '자동 공격 중심 방식',
    Q02_c: '박자에 맞춘 이동·공격',
  }[entry.facet_id] ?? entry.text);
  const lines = ['\n근거 중심 비교: ' + left.name + ' ↔ ' + right.name,
    '\n① 비교 개요',
    '- ' + left.name + ' (App ID ' + left.appid + '): ' + groupLabel(left),
    '- ' + right.name + ' (App ID ' + right.appid + '): ' + groupLabel(right),
    '같은 그룹도 실제 적합도·검증 수준이 같다는 뜻은 아닙니다. 순위와 점수는 없습니다.',
    '\n② 공통으로 확인된 선호 일치'];
  const common = [...new Map(comparison.common_matches.map(entry => [entry.facet_id, entry])).values()];
  if (!hasSessionAnswers) lines.push('선호 응답이 없어 공통 선호 일치를 아직 확인하지 않았습니다.');
  else if (!common.length) {
    const mapped = comparison.common_experiences.some(entry => entry.user_response !== null);
    lines.push(mapped
      ? '공통 특징에 응답은 있으나 선호 일치(like)는 없습니다. 상관없음·모름·회피는 구분해 보존합니다.'
      : '응답은 전달됐지만 양쪽에 함께 매핑되는 응답 근거가 없습니다. 특징의 부재나 상대 선호를 뜻하지 않습니다.');
  }
  for (const entry of common) lines.push('- ' + facetText(entry));
  if (common.length) lines.push('공통 선호 근거는 있으나 게임 간 선호 우열은 미판정입니다.');
  if (common.some(entry => entry.left.source_status === 'partial' || entry.right.source_status === 'partial')) {
    lines.push('일부 근거는 원문 부분 확인이며, 구체 적용 범위는 :json에서 확인할 수 있습니다.');
  }

  lines.push('\n③ 확인된 플레이 경험 비교');
  const axes = comparison.play_experience_comparisons ?? [];
  if (!axes.length) lines.push('같은 비교 축의 대응 근거가 부족해 병렬 설명을 생략했습니다.');
  for (const axis of axes) {
    lines.push(axis.title);
    for (const [game, record] of [[left, axis.left], [right, axis.right]]) {
      lines.push('- ' + game.name + ': ' + record.text + ' [' + record.scope_or_note + partial(record) + ']');
    }
  }
  if (axes.length) lines.push('각 국면에서 기록된 경험을 나란히 설명하며, 다른 형태의 플레이가 없다는 뜻은 아닙니다.');

  const alternative = game => {
    const mode = game.mode_assessment.alternative;
    if (!mode) return;
    lines.push('  별도 대안: ' + mode.alternative_mode + ' (' + mode.alternative_scope + ')');
    lines.push('  기본 모드의 긍정 근거를 대안 모드에 자동 적용하지 않습니다.');
  };
  lines.push('\n④ 확인된 우려');
  let hasConcern = false;
  for (const game of games) {
    const mode = game.mode_assessment;
    const restricted = mode.standard_mode === 'not_recommended';
    for (const entry of game.concerns) {
      // The beat restriction below already explains the same direct avoid.
      if (restricted && entry.facet_id === mode.facet_id) continue;
      hasConcern = true;
      lines.push('- ' + game.name + ': ' + facetText(entry) + ' 회피 [' + entry.scope_or_note + partial(entry) + ']');
    }
    if (restricted) {
      hasConcern = true;
      lines.push('- ' + game.name + ': 박자 입력 회피 응답으로 기본 리듬 플레이 추천 제한');
      alternative(game);
    }
  }
  if (!hasConcern) lines.push(hasSessionAnswers ? '현재 확인된 우려 없음.' : '선호 응답이 없어 우려도 아직 평가하지 않았습니다.');

  lines.push('\n⑤ 아직 판단하지 못한 핵심 경험');
  let hasUnassessed = false;
  for (const game of games) {
    for (const note of game.additional_experiences) {
      hasUnassessed = true;
      lines.push('- ' + game.name + ': ' + note.text + ' [' + note.source_scope + partial(note) + ']');
      lines.push('  이 경험 자체를 사용자가 좋아하는지는 아직 확인하지 않았습니다.');
    }
    const mode = game.mode_assessment;
    if (mode.standard_mode === 'unconfirmed') {
      hasUnassessed = true;
      lines.push('- ' + game.name + ': 기본 박자 조작 적합성은 아직 미확인입니다.');
    } else if (mode.standard_mode === 'caution') {
      hasUnassessed = true;
      lines.push('- ' + game.name + ': 박자 조작이 어렵다는 응답으로 기본 플레이에 주의가 필요합니다.');
      alternative(game);
    }
  }
  if (!hasUnassessed) lines.push('이 비교에서 별도로 정리한 미평가 핵심 경험 없음. 전체 선호 확인을 뜻하지는 않습니다.');

  lines.push('\n⑥ 비교 한계',
    '기록이 없다는 것은 해당 특징이 없다는 뜻이 아닙니다.',
    '확인된 경험의 비교는 실제 선호의 우열이 아니며, 전체 적합도 순위는 계산하지 않습니다.',
    '상세 근거·원문·모든 미확인 사유는 :json에서 확인하세요.');
  if (comparison.strategy_cases) lines.push(formatStrategyCases(comparison.strategy_cases));
  if (comparison.information_notice) {
    lines.push('\n독립 정보 경험 비교', comparison.information_notice);
    for (const game of games) {
      lines.push(`- ${game.name}: 선호 ${game.information_matches.map(e => `${e.text} [${e.scope_or_note}]`).join(' / ') || '미확인'}`);
      if (game.preference_application_notice) lines.push(`  ${game.preference_application_notice}`);
      if (game.information_concerns.length) lines.push(`  우려: ${game.information_concerns.map(e => e.text).join(' / ')}`);
      const deferred = game.information_assessments.filter(e => e.connection === 'deferred');
      for (const entry of deferred) lines.push(`  연결 보류: ${entry.reason}`);
    }
  }
  return lines.join('\n');
}

function formatStrategyCases(section) {
  const games = [section.left, section.right];
  const labels = { confirmed: '확인', partial: '부분 확인', unknown: '미확인' };
  const bases = { documented_strategy: '문서화된 활용', rule_based_inference: '규칙에서 도출한 가능성', not_documented: '활용 자료 부족' };
  const name = record => record.title.split(':')[0];
  const summary = (record, key) => {
    const brief = record.brief[key];
    const states = brief.source_fields.map(field => record[field].status);
    const status = states.includes('unknown') ? 'unknown' : states.includes('partial') ? 'partial' : 'confirmed';
    return `${name(record)} — ${brief.text} [${labels[status]}]`;
  };
  const lines = ['\n⑦ 공략 사례 · 설명 전용 시범',
    '같은 관점으로 각 게임의 독립 사례를 읽습니다. 서로 같은 전략이거나 사례 수로 우열이 정해진다는 뜻은 아닙니다.'];
  for (const [key, title] of [['change', '구성 요소·변화'], ['action', '가능해진 행동'], ['conditions', '필요 조건']]) {
    lines.push(title);
    for (const game of games) {
      lines.push(`- ${game.name}: ${game.cases.length ? game.cases.map(record => summary(record, key)).join(' / ') : '사례 정보 부족 (전략이 없다는 뜻은 아닙니다.)'}`);
    }
  }
  lines.push('확인 수준');
  const observationFields = [
    ['player_use', '실제 사용'], ['frequency', '빈도'], ['necessity', '필수성'],
    ['strategy_shift', '실제 전략 전환'], ['importance', '중요도'],
  ];
  for (const game of games) {
    if (!game.cases.length) continue;
    const usage = game.cases.map(record => `${name(record)}: ${bases[record.usage.basis]} [${labels[record.usage.status]}]`);
    lines.push(`- ${game.name}: ${usage.join(' / ')}`);
    const unknown = observationFields.filter(([key]) => game.cases.every(record => record[key].status === 'unknown'));
    if (unknown.length) lines.push(`  ${unknown.map(([, label]) => label).join('·')} 미확인.`);
    for (const [key, label] of observationFields.filter(field => !unknown.includes(field))) {
      lines.push(`  ${label}: ${game.cases.map(record => `${name(record)} [${labels[record[key].status]}]${record[key].text ? ` ${record[key].text}` : ''}`).join(' / ')}`);
    }
    for (const record of game.cases.filter(record => record.external_player_use.status !== 'unknown')) {
      lines.push(`  외부 사용 자료 — ${name(record)} [${labels[record.external_player_use.status]}]; 현재 사용자 사용·실제 전환과는 별도 (:json).`);
    }
  }
  lines.push('가능한 대응과 실제 전략 전환은 다릅니다. 사례는 추천 근거로 사용하지 않습니다.',
    '사례 ID·사실별 상태·변경 전후 조건·판본·해금·효과 예외·출처 URL은 :json / --json에서 확인하세요.');
  return lines.join('\n');
}

export async function runInteractive(session, input = process.stdin, output = process.stdout,
  { adaptive = false, adaptiveV2 = false, maxQuestions = 12, experienceVersion = 2 } = {}) {
  const planner = adaptiveV2 ? new AdaptiveQuestionsV2(session, { maxQuestions, registryVersion: experienceVersion })
    : adaptive ? new AdaptiveQuestions(session, { maxQuestions }) : null;
  const rl = createInterface({ input, crlfDelay: Infinity });
  const iterator = rl[Symbol.asyncIterator]();
  const write = text => output.write(`${text}\n`);
  const read = async prompt => {
    write(prompt);
    const next = await iterator.next();
    return next.done ? null : next.value.trim();
  };
  const stopInput = line => {
    const stopped = line === null || line === ':quit' || (planner && line === ':done');
    if (stopped) planner?.finish(line === null ? 'input_ended' : 'user_stopped');
    return stopped;
  };
  const nextTask = () => {
    if (planner) return planner.plan().next_question;
    const question = session.nextQuestion({ finish: finishing });
    return question ? bankTask(question) : null;
  };
  async function collect(q) {
    planner?.present(bankTask(q));
    write(`\n${q.id} · ${q.title}\n${q.prompt}`);
    if (q.mode === 'single_choice') {
      q.answer_options.forEach((label, i) => write(`${i + 1}: ${label}`));
      while (true) {
        const line = await read('선택 (1~4, 또는 응답 코드):');
        if (stopInput(line)) return false;
        const value = /^[1-4]$/.test(line) ? q.answer_codes[Number(line) - 1] : line;
        try {
          if (planner) planner.answerBank(q, value);
          else {
            session.answer(q.id, value);
            if (session.responseProfile) recordScopedAnswers(session, [{ question_id: q.id }], { [q.id]: value }, { id: q.id, version: questionVersion });
          }
          return true;
        }
        catch (error) { write(error.message); }
      }
    }
    const answer = {};
    for (const facet of q.facets) {
      while (true) {
        const description = facet.description ? `\n부연 설명: ${facet.description}` : '';
        const line = await read(`${facet.text}${description}\n1=like(선호), 2=avoid(회피), 3=neutral(상관없음), 4=unknown(모름):`);
        if (stopInput(line)) return false;
        const value = /^[1-4]$/.test(line) ? RATINGS[Number(line) - 1] : line;
        if (!RATINGS.includes(value)) { write('1~4 또는 표준 응답 코드를 입력해 주세요.'); continue; }
        answer[facet.id] = value;
        break;
      }
    }
    if (planner) planner.answerBank(q, answer);
    else {
      session.answer(q.id, answer);
      if (session.responseProfile) recordScopedAnswers(session, q.facets.map(f => ({ question_id: q.id, facet_id: f.id })), answer,
        { id: q.id, version: questionVersion });
    }
    return true;
  }
  async function collectCore(q, origin) {
    const task = coreTask(q);
    if (origin === 'manual' && planner?.preplayEvaluations?.some(row => row.appid === q.appid)) {
      write('기존 사전 평가는 보존합니다. 요청하신 주요 활동 재평가를 별도로 진행하며, 실제 플레이 만족도로 기록하지 않습니다.');
    }
    planner?.present(task);
    write(formatCoreExperienceQuestion(q));
    while (true) {
      const line = await read('주요 활동 선호: 1=like(마음에 들 것 같다), 2=avoid(피하고 싶다), 3=neutral(상관없다), 4=unknown(모르겠다) (:cancel=건너뛰기):');
      if (stopInput(line)) return false;
      if (line === ':cancel') { planner?.cancel(task); return true; }
      const response = /^[1-4]$/.test(line) ? RATINGS[Number(line) - 1] : line;
      if (!RATINGS.includes(response)) { write('1~4 또는 표준 응답 코드를 입력해 주세요.'); continue; }
      if (planner) {
        const report = planner.answerCore(q, response, origin);
        write(`예상 선호를 반영했습니다: ${q.name} · ${STATUS_LABELS[report.games.find(game => game.appid === q.appid).status]}`);
      } else {
        if (session.responseProfile) recordCorePreference(session, q, response, undefined, origin);
        else answerCoreExperience(session, q.appid, { response, evidence_ref: q.evidence_ref });
        write(formatRecommendations(recommendGames(session)));
      }
      return true;
    }
  }
  async function collectExperience(task) {
    const q = task.question;
    planner.present(task);
    write(`\n${q.title} (${q.id})\n${q.prompt}\n지금 설명한 방식에 대한 예상 선호를 답해 주세요.`);
    const values = {};
    if (q.mode === 'single_choice') {
      q.answer_options.forEach((label, index) => write(`${index + 1}: ${label}`));
      while (true) {
        const line = await read('선택 (1~4 또는 응답 코드, :cancel=건너뛰기):');
        if (stopInput(line)) return false;
        if (line === ':cancel') { planner.cancel(task); return true; }
        const value = /^[1-4]$/.test(line) ? q.answer_codes[Number(line) - 1] : line;
        if (!q.answer_codes.includes(value)) { write('지원하는 응답을 선택해 주세요.'); continue; }
        values[q.targets[0].question_id] = value;
        break;
      }
    } else for (const target of q.targets) {
      while (true) {
        const line = await read(`${target.text}\n1=like(마음에 들 것 같다), 2=avoid(피하고 싶다), 3=neutral(상관없다), 4=unknown(모르겠다), :cancel=건너뛰기:`);
        if (stopInput(line)) return false;
        if (line === ':cancel') { planner.cancel(task); return true; }
        const value = /^[1-4]$/.test(line) ? RATINGS[Number(line) - 1] : line;
        if (!RATINGS.includes(value)) { write('1~4 또는 표준 응답 코드를 입력해 주세요.'); continue; }
        values[target.experience_id ?? target.facet_id] = value;
        break;
      }
    }
    planner.answerExperience(q, values);
    write('이 경험의 응답을 반영하고 다음 질문을 다시 선택합니다.');
    return true;
  }
  write(adaptiveV2 ? `2차 적응형 추천 질문 · 응답마다 다음 경험 질문을 다시 선택합니다. 이번 세션의 새 질문 상한 ${maxQuestions}개.`
    : planner ? `적응형 추천 질문 · 기본 질문 ${session.budget}개 뒤에도 유용한 주요 활동 질문을 이어갑니다. 총 상한 ${maxQuestions}개.`
    : '대표 10개 로그라이크 추천 시뮬레이터 · 기본 질문 3~5개, 박자 확인은 별도입니다.');
  if (adaptiveV2) {
    write(profileNotice(session.responseProfile));
    const budgetNotice = adaptiveBudgetNotice(planner);
    if (budgetNotice) write(budgetNotice);
    const previousNotice = preplayNotice(planner);
    if (previousNotice) write(previousNotice);
  }
  write(`질문 사이 Enter=계속, :edit Q04=재응답, :results=핵심 근거, :assess <appid>=문서화된 주요 활동 선호 확인, :recommend=추천 판단, :compare <appid1> <appid2> [--cases]=게임 비교·공략 사례, :json=전체 근거·비교·추천 판단, :done=${planner ? '모든 질문 종료' : '탐색 종료 후 적합성 확인'}, :quit=종료`);
  if (planner) write('적응형 모드에서 :done / :quit는 모든 질문을 종료합니다. 주요 활동 응답 수정은 :assess <appid>를 사용하세요.');
  let finishing = false;
  let atBoundary = false;
  let selectedIds = null;
  let includeCases = false;
  try {
    while (true) {
      const next = nextTask()?.question;
      if (atBoundary || !next) {
        if (!next) write(planner ? planner.plan().stop_reason.text
          : '유의미한 추가 질문이 없거나 예산에 도달했습니다. 재응답 또는 :quit로 종료할 수 있습니다.');
        const command = await read('명령 / Enter:');
        // When automatic questions are exhausted, EOF acknowledges that natural
        // stop; EOF during an available/in-progress question is a separate reason.
        if (planner && !next && command === null) break;
        if (stopInput(command)) break;
        if (command === ':results') {
          write(session.experienceSchema === 2 ? formatRecommendations(recommendGames(session))
            : formatResults(session.results(), { judgmentScopes: buildJudgmentScopes(session) })); continue;
        }
        if (command === ':recommend') { write(formatRecommendations(recommendGames(session))); continue; }
        if (command.startsWith(':assess')) {
          try {
            const match = /^:assess\s+([1-9]\d*)$/.exec(command);
            if (!match) throw new Error('사용법: :assess <appid>');
            const q = coreExperienceQuestion(session, Number(match[1]));
            if (!await collectCore(q, 'manual')) break;
          } catch (error) { write(`주요 활동 확인 오류: ${error.message}`); }
          continue;
        }
        if (command.startsWith(':compare')) {
          try {
            const appids = parseCompareCommand(command);
            const requestedCases = /\s--cases$/.test(command.trim());
            const base = informationComparison(compareGames(session, ...appids), recommendGames(session));
            const comparison = requestedCases ? withStrategyCases(base) : base;
            selectedIds = appids;
            includeCases = requestedCases;
            write(formatComparison(comparison, { hasSessionAnswers: session.answers.size > 0 }));
          } catch (error) { write(`비교 오류: ${error.message}`); }
          continue;
        }
        if (command === ':json') {
          const snapshot = recommendationSnapshot(session, selectedIds, planner);
          if (includeCases) snapshot.comparison = withStrategyCases(snapshot.comparison);
          write(JSON.stringify(snapshot, null, 2));
          continue;
        }
        if (command.startsWith(':edit ')) {
          const id = command.slice(6).trim();
          if (adaptiveV2 && experienceVersion === 2 && ['E_MOTION', 'E_FORECAST'].includes(id)) {
            write('과거 혼합 질문은 원본으로 보존합니다. 새 독립 경험 질문에 별도로 답해 주세요.');
            continue;
          }
          const experience = adaptiveV2 ? planner.experienceForEdit(id) : null;
          if (experience) {
            if (!await collectExperience({ kind: 'experience', key: `experience:${experience.id}@${experience.version}`, question: experience,
              reason: { rule: 'explicit_manual_edit' } })) break;
            continue;
          }
          const q = session.presented.get(id);
          if (!q) { write('이미 응답한 질문 ID를 입력해 주세요.'); continue; }
          if (!await collect(q)) break;
          write(session.experienceSchema === 2 ? formatRecommendations(recommendGames(session)) : formatResults(session.results(), { brief: true }));
          continue;
        }
        if (command === ':done') finishing = true;
        else if (command !== '') { write('지원하지 않는 명령입니다.'); continue; }
        if (!nextTask()) {
          break;
        }
      }
      const task = nextTask();
      if (task.kind === 'core_experience') {
        if (!await collectCore(task.question, 'automatic')) break;
      } else if (task.kind === 'experience') {
        if (!await collectExperience(task)) break;
      } else if (!await collect(task.question)) break;
      if (task.kind === 'bank') write(session.experienceSchema === 2 ? formatRecommendations(recommendGames(session)) : formatResults(session.results(), { brief: true }));
      atBoundary = true;
    }
    if (session.experienceSchema !== 2) write(formatResults(session.results(), { judgmentScopes: buildJudgmentScopes(session) }));
    write(formatRecommendations(recommendGames(session)));
    if (planner) write(`질문 종료: ${planner.plan().stop_reason.text}`);
    write(`응답한 기본 질문: ${session.coreCount}개. 미확인은 부정이나 제외 조건으로 사용하지 않았습니다.`);
  } finally { rl.close(); }
  return recommendationSnapshot(session, selectedIds, planner);
}

async function main() {
  const args = process.argv.slice(2);
  const options = { budget: 5 };
  let adaptive = false, adaptiveV2 = false, maxQuestions = 12, totalLimitSpecified = false;
  let scenario, answersPath, selectedIds = null, json = false, audit = false, includeCases = false, recommend = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--questions') options.budget = Number(args[++i]);
    else if (args[i] === '--adaptive') adaptive = true;
    else if (args[i] === '--adaptive-v2') adaptiveV2 = true;
    else if (args[i] === '--max-questions') { maxQuestions = Number(args[++i]); totalLimitSpecified = true; }
    else if (args[i] === '--scenario') {
      scenario = args[++i];
      if (!Object.hasOwn(SCENARIOS, scenario)) throw new Error('--scenario 뒤에 지원하는 시나리오 이름이 필요합니다.');
    }
    else if (args[i] === '--json') json = true;
    else if (args[i] === '--recommend') recommend = true;
    else if (args[i] === '--answers') {
      answersPath = args[++i];
      if (!answersPath || answersPath.startsWith('--')) throw new Error('--answers 뒤에 응답 JSON 파일 경로가 필요합니다.');
    }
    else if (args[i] === '--cases') includeCases = true;
    else if (args[i] === '--compare') {
      selectedIds = parseCompareCommand(`:compare ${args[i + 1]} ${args[i + 2]}`);
      i += 2;
    }
    else if (args[i] === '--audit') audit = true;
    else if (args[i] === '--help') {
      console.log(`node recommender-mvp/cli.mjs [--questions 3|4|5] [--scenario ${Object.keys(SCENARIOS).join('|')} | --answers responses.json] [--adaptive | --adaptive-v2] [--max-questions 12] [--recommend] [--compare appid1 appid2 [--cases]] [--json] [--audit]\n대화형 주요 활동 확인: :assess <appid>; 경험 수정: :edit E_REALTIME; 추천 판단: :recommend\n적응형 모드는 불러온 응답 이후에도 대화를 이어갑니다. --json/--recommend/--compare를 함께 지정하면 현재 결과와 계획을 출력합니다. 역사 actual은 현재 사용자 프로필이 아닙니다.`);
      return;
    } else throw new Error(`지원하지 않는 옵션: ${args[i]}`);
  }
  if (includeCases && (!selectedIds || audit)) throw new Error('--cases는 --compare와 함께 사용해 주세요. --audit과는 함께 사용할 수 없습니다.');
  if (answersPath && scenario !== undefined) throw new Error('--answers와 --scenario는 함께 사용할 수 없습니다.');
  if (adaptive && adaptiveV2) throw new Error('--adaptive와 --adaptive-v2는 함께 사용할 수 없습니다.');
  if (totalLimitSpecified && !adaptive && !adaptiveV2) throw new Error('--max-questions는 --adaptive 또는 --adaptive-v2와 함께 사용해 주세요.');
  if ((adaptive || adaptiveV2) && audit) throw new Error('적응형 모드와 --audit은 함께 사용할 수 없습니다.');
  if (!Number.isSafeInteger(maxQuestions) || maxQuestions < 1) throw new Error('총 질문 상한은 양의 정수여야 합니다.');
  const bank = await loadBank();
  if (audit) { console.log(JSON.stringify(auditBank(bank), null, 2)); return; }
  const session = new Session(bank, options);
  if (scenario !== undefined) {
    playScenario(session, scenario);
    if (adaptiveV2) initializeResponseProfile(session, { id: `historical:${scenario}`, version: 1, kind: 'historical',
      source: { kind: 'historical_scenario', reference: `recommender-mvp/scenarios.mjs#${scenario}` } });
  }
  if (answersPath) {
    let payload = JSON.parse((await readFile(answersPath, 'utf8')).replace(/^\uFEFF/, ''));
    // The current v14 already lives in the existing input-bound envelope.
    // Validate that binding with its original loader; do not ask the user to
    // create a second response file or silently accept another catalog.
    if (payload.schema_version === 'development-response/1') {
      const checked = createDevelopmentSession(await loadDevelopmentCatalog(), payload);
      payload = exportResponseProfile(checked);
    }
    if (adaptiveV2 || payload.schema_version) importResponseProfile(session, payload);
    else importRecommendationAnswers(session, payload);
  }
  if ((adaptive || adaptiveV2) && !json && !selectedIds && !recommend) {
    await runInteractive(session, process.stdin, process.stdout, { adaptive, adaptiveV2, maxQuestions });
    return;
  }
  const planner = adaptiveV2 ? new AdaptiveQuestionsV2(session, { maxQuestions, registryVersion: 2 })
    : adaptive ? new AdaptiveQuestions(session, { maxQuestions }) : null;
  if (adaptiveV2 && !json) console.log(profileNotice(initializeResponseProfile(session)));
  if (scenario !== undefined || selectedIds || recommend || answersPath || adaptive || adaptiveV2) {
    if (json) {
      const snapshot = recommendationSnapshot(session, selectedIds, planner);
      if (includeCases) snapshot.comparison = withStrategyCases(snapshot.comparison);
      console.log(JSON.stringify(snapshot, null, 2));
    } else if (selectedIds) {
      const comparison = informationComparison(compareGames(session, ...selectedIds), recommendGames(session));
      console.log(formatComparison(includeCases ? withStrategyCases(comparison) : comparison,
        { hasSessionAnswers: session.answers.size > 0 }));
      if (recommend) console.log(formatRecommendations(recommendGames(session)));
    } else {
      if (!recommend && session.experienceSchema !== 2) console.log(formatResults(session.results(), { judgmentScopes: buildJudgmentScopes(session) }));
      console.log(formatRecommendations(recommendGames(session)));
    }
    if ((adaptive || adaptiveV2) && !json) {
      const plan = planner.plan();
      const budgetNotice = adaptiveBudgetNotice(planner);
      if (budgetNotice) console.log(budgetNotice);
      const previousNotice = preplayNotice(planner);
      if (previousNotice) console.log(previousNotice);
      console.log(plan.stop_reason ? `질문 종료: ${plan.stop_reason.text}`
        : `다음 자동 질문: ${plan.next_question.kind === 'core_experience' ? '주요 활동의 예상 선호' : plan.next_question.question.title}. 대화를 이어가려면 --json/--recommend/--compare 없이 실행하세요.`);
    }
  } else {
    if (json) throw new Error('--json은 --scenario 또는 --compare와 함께 사용하거나 대화 중 :json 명령을 사용하세요.');
    await runInteractive(session);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`오류: ${error.message}`); process.exitCode = 1; });
}
