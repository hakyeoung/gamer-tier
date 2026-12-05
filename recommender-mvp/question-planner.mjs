import { RATINGS } from './policy.mjs';
import { recommendGames, loadRecommendationFeatures, answerCoreExperience, coreExperienceQuestion } from './recommendation.mjs';
import { recordScopedAnswers, recordCorePreference } from './response-profile.mjs';
import { questionVersion } from './experience-questions.mjs';

const bankTask = question => ({ kind: 'bank', key: `bank:${question.id}`, question });
const coreTask = question => ({ kind: 'core_experience', key: `core:${question.appid}:${question.evidence_ref}`, question });
const blockers = report => report.games.flatMap(game => game.missing.filter(gap => gap.blocking_worth_trying)
  .map(gap => ({ appid: game.appid, id: gap.id, remediation: structuredClone(gap.remediation) })));
const blockerKey = gap => `${gap.appid}/${gap.id}`;
const STOP_TEXT = {
  total_question_limit: '총 질문 상한에 도달해 종료합니다. 남은 정보 부족은 판단 보류로 유지합니다.',
  data_review_required: '자동으로 물을 수 있는 주요 활동 질문을 마쳤습니다. 남은 게임 특징·매핑은 자료 확인이 필요합니다.',
  no_useful_core_questions: '자동으로 물을 수 있는 주요 활동 질문이 없습니다. 모름·중립·건너뛰기 응답은 반복해서 묻지 않으며, 다른 선호 질문의 확장은 후속 단계입니다.',
  user_stopped: '사용자가 질문을 종료했습니다. 완료한 응답만 반영합니다.',
  input_ended: '입력이 끝나 질문을 종료했습니다. 작성 중인 응답은 저장하지 않았습니다.',
};

// Additive controller: legacy Session owns ordinary survey selection and answers.
// Recommendation remains a pure consumer of answers; it never calls this planner.
export class AdaptiveQuestions {
  constructor(session, { maxQuestions = 12, features = loadRecommendationFeatures(session.bank) } = {}) {
    if (!Number.isSafeInteger(maxQuestions) || maxQuestions < 1) throw new Error('총 질문 상한은 양의 정수여야 합니다.');
    this.session = session;
    this.features = features;
    this.maxQuestions = maxQuestions;
    this.seen = new Set([...session.answers.keys()].map(id => `bank:${id}`));
    for (const [appid, answer] of session.coreExperienceAnswers ?? []) {
      this.seen.add(`core:${appid}:${answer.evidence_ref}`);
    }
    this.initialCount = this.seen.size;
    this.history = [];
    this.closed = null;
  }

  report() { return recommendGames(this.session, this.features); }

  plan() {
    const report = this.report(), remaining = blockers(report), deferred = [], candidates = [];
    for (const [index, game] of report.games.entries()) {
      const blocking = game.missing.filter(gap => gap.blocking_worth_trying);
      const core = blocking.find(gap => gap.remediation.category === 'core_experience_preference');
      if (!core) continue;
      if (game.status === 'conflict') { deferred.push({ appid: game.appid, reason: 'known_conflict' }); continue; }
      const question = game.core_experience_question;
      if (!question) { deferred.push({ appid: game.appid, reason: 'core_context_unavailable' }); continue; }
      const task = coreTask(question);
      // Includes imported, manually answered, unknown, neutral and cancelled tasks.
      if (this.seen.has(task.key)) { deferred.push({ appid: game.appid, reason: 'already_presented_or_answered' }); continue; }
      const dataGaps = blocking.filter(gap => !gap.remediation.question_resolvable);
      if (dataGaps.length) {
        deferred.push({ appid: game.appid, reason: 'non_user_blockers', blocking_ids: dataGaps.map(gap => gap.id) });
        continue;
      }
      candidates.push({ ...task, remaining_user_blockers: blocking.filter(gap => gap !== core).length,
        resolves: [core.id], order: index });
    }
    // Judgment readiness, then stable bank order. Never positive-evidence counts,
    // desired verdicts, names, or special-cased game IDs. Mixed games remain eligible.
    candidates.sort((a, b) => a.remaining_user_blockers - b.remaining_user_blockers || a.order - b.order);
    const bankQuestion = this.session.nextQuestion();
    const available = bankQuestion ? bankTask(bankQuestion) : candidates[0] ?? null;
    let stopCode = this.closed;
    if (!stopCode && available && this.seen.size >= this.maxQuestions) stopCode = 'total_question_limit';
    const next = stopCode ? null : available;
    if (!stopCode && !next) {
      stopCode = remaining.some(gap => ['objective_feature', 'mapping_scope_review'].includes(gap.remediation.category))
        ? 'data_review_required' : 'no_useful_core_questions';
    }
    return { mode: 'adaptive', goal: 'worth_trying', survey_budget: this.session.budget,
      survey_budget_reached: this.session.coreCount >= this.session.budget,
      total_question_limit: this.maxQuestions, questions_presented: this.seen.size,
      next_question: next, candidates, deferred, remaining_blockers: remaining,
      stop_reason: stopCode ? { code: stopCode, text: STOP_TEXT[stopCode] } : null };
  }

  present(task) {
    if (this.closed) throw new Error(STOP_TEXT[this.closed]);
    const repeat = this.seen.has(task.key);
    if (!repeat && this.seen.size >= this.maxQuestions) throw new Error(STOP_TEXT.total_question_limit);
    if (!repeat) {
      this.seen.add(task.key);
      this.history.push({ event: 'presented', kind: task.kind, key: task.key });
    }
  }

  recordAnswer(task, before, response, isEdit, origin) {
    const after = this.report(), original = blockers(before), updated = blockers(after);
    const beforeKeys = new Set(original.map(blockerKey)), afterKeys = new Set(updated.map(blockerKey));
    this.history.push({ event: 'answered', kind: task.kind, key: task.key, origin, is_edit: isEdit,
      response: structuredClone(response),
      resolved_blockers: original.filter(gap => !afterKeys.has(blockerKey(gap))),
      added_blockers: updated.filter(gap => !beforeKeys.has(blockerKey(gap))),
      status_changes: after.games.filter(game => before.games.find(old => old.appid === game.appid).status !== game.status)
        .map(game => ({ appid: game.appid, before: before.games.find(old => old.appid === game.appid).status, after: game.status })) });
    return after;
  }

  answerBank(question, value) {
    const task = bankTask(question), before = this.report(), isEdit = this.session.answers.has(question.id);
    this.present(task);
    this.session.answer(question.id, value);
    if (this.session.responseProfile) recordScopedAnswers(this.session,
      question.mode === 'single_choice' ? [{ question_id: question.id }]
        : question.facets.map(facet => ({ question_id: question.id, facet_id: facet.id })),
      question.mode === 'single_choice' ? { [question.id]: value } : value, { id: question.id, version: questionVersion });
    return this.recordAnswer(task, before, value, isEdit, 'survey');
  }

  answerCore(question, response, origin = 'automatic') {
    if (!RATINGS.includes(response)) throw new Error('1~4 또는 표준 응답 코드를 입력해 주세요.');
    if (coreExperienceQuestion(this.session, question.appid, this.features).evidence_ref !== question.evidence_ref) {
      throw new Error('현재 주요 활동의 출처와 응답 범위가 다릅니다.');
    }
    const task = coreTask(question), before = this.report();
    const isEdit = this.session.coreExperienceAnswers?.get(question.appid)?.evidence_ref === question.evidence_ref;
    this.present(task);
    if (this.session.responseProfile) recordCorePreference(this.session, question, response, this.features, origin);
    else answerCoreExperience(this.session, question.appid, { response, evidence_ref: question.evidence_ref }, this.features);
    return this.recordAnswer(task, before, response, isEdit, origin);
  }

  cancel(task) {
    this.present(task);
    this.history.push({ event: 'cancelled', kind: task.kind, key: task.key });
  }

  finish(code) {
    if (!['user_stopped', 'input_ended'].includes(code)) throw new Error('지원하지 않는 사용자 종료 이유');
    this.closed = code;
  }

  snapshot() {
    return structuredClone({ ...this.plan(), initial_answered_question_count: this.initialCount, history: this.history });
  }
}

export { bankTask, coreTask };
