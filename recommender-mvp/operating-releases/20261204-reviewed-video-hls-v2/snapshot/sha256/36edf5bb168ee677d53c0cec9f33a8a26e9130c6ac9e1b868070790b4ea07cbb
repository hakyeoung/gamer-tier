import { AdaptiveQuestions, bankTask, coreTask } from './question-planner.mjs';
import { loadExperienceQuestions, resolveExperienceQuestion, slotKey, questionVersion } from './experience-questions.mjs';
import { initializeResponseProfile, recordScopedAnswers, validateScopedAnswers, recordCorePreference } from './response-profile.mjs';
import { loadPreplayEvaluations, preplayDecline } from './preplay-evaluations.mjs';
import { recommendWithDDCampaignReview } from './dd-campaign-application.mjs';

const answer = (session, target) => target.experience_id ? session.experienceAnswers?.get(target.experience_id)
  : target.facet_id ? session.answers.get(target.question_id)?.[target.facet_id]
  : session.answers.get(target.question_id);
const facetAnswer = (session, id) => session.rating(id);
const outcomes = { like: 'scoped_match', avoid: 'scoped_concern', neutral: 'known_no_direction', unknown: 'preference_unresolved' };

export class AdaptiveQuestionsV2 extends AdaptiveQuestions {
  constructor(session, options = {}) {
    super(session, options);
    initializeResponseProfile(session, options.profile ?? null);
    this.registry = loadExperienceQuestions(session.bank, { version: options.registryVersion ?? 1 });
    if (options.registryVersion === 2) {
      session.experienceSchema = 2;
      // Preserve the distinct original question exposures when provenance exists;
      // two archived questions grouped under Q10 are not one new-scope answer.
      this.seen = new Set();
      for (const [qid, values] of session.answers) {
        const keys = typeof values === 'object' ? Object.keys(values).map(f => `${qid}/${f}`) : [qid];
        for (const key of keys) {
          // Edits can update wording/provenance without exposing a new question.
          // Keep the earliest recorded exposure, including a legacy grouped bank
          // question, so exporting and re-importing an edit does not add budget.
          const first = session.responseProfile.history.find(event => event.target === key);
          const version = (first?.before ?? first?.after ?? session.responseProfile.entries[key])?.question_version;
          const original = /^experience-questions\/[12]:(.+@\d+)$/.exec(version ?? '');
          this.seen.add(original ? `experience:${original[1]}` : `bank:${qid}`);
        }
      }
      for (const [appid, value] of session.coreExperienceAnswers ?? []) this.seen.add(`core:${appid}:${value.evidence_ref}`);
    }
    for (const id of session.experienceAnswers?.keys() ?? []) {
      const q = this.registry.questions.find(q => q.targets.some(t => t.experience_id === id));
      this.seen.add(q ? `experience:${q.id}@${q.version}` : `scope:${id}`);
    }
    this.initialCount = this.seen.size;
    this.newExposures = new Set();
    this.preplayEvaluations = this.registry.schema_version === 'experience-questions/2' ? loadPreplayEvaluations(session) : [];
    this.skippedSlots = new Set();
    this.activity = options.activity ?? null;
    this.visibleAppids = null;
  }

  resolve(definition) { return resolveExperienceQuestion(definition, this.session.bank, this.features); }
  report() { return recommendWithDDCampaignReview(this.session, this.features); }
  exposureCount() { return this.registry.schema_version === 'experience-questions/2' ? this.newExposures.size : this.seen.size; }

  setQuestionScope(appids) { this.visibleAppids = new Set(appids); }

  plan() {
    const report = this.report(), candidates = [], deferred = [];
    const games = this.visibleAppids ? report.games.filter(game => this.visibleAppids.has(game.appid)) : report.games;
    const restricted = games.length !== report.games.length;
    const statuses = new Map(games.map(game => [game.appid, game.status]));
    const remaining = games.flatMap(game => game.missing.filter(gap => gap.blocking_worth_trying)
      .map(gap => ({ appid: game.appid, id: gap.id, remediation: structuredClone(gap.remediation) })));
    const answerableGames = new Set(games.filter(game => !preplayDecline(this.preplayEvaluations, game.appid) &&
      game.missing.filter(gap => gap.blocking_worth_trying).every(gap => gap.remediation.question_resolvable)).map(game => game.appid));
    for (const definition of this.registry.questions) {
      const q = this.resolve(definition);
      q.targets = q.targets.filter(target => answer(this.session, target) === undefined && !this.skippedSlots.has(slotKey(target)));
      const key = `experience:${q.id}@${q.version}`;
      if (restricted) {
        q.bindings = q.bindings.filter(binding => this.visibleAppids.has(binding.appid));
        const activeSlots = new Set(q.bindings.filter(binding => binding.usable && statuses.get(binding.appid) !== 'conflict' &&
          !preplayDecline(this.preplayEvaluations, binding.appid)).map(binding => binding.target));
        q.targets = q.targets.filter(target => activeSlots.has(slotKey(target)));
      }
      q.semantic_keys = q.targets.map(slotKey);
      // A partially imported question may still have unanswered targets. Exposure
      // identity controls the budget; semantic slots control duplicate answers.
      if (!q.targets.length) continue;
      const slots = new Set(q.targets.map(slotKey));
      q.bindings = q.bindings.filter(binding => slots.has(binding.target));
      const usable = q.bindings.filter(binding => binding.usable && statuses.get(binding.appid) !== 'conflict' &&
        !preplayDecline(this.preplayEvaluations, binding.appid));
      if (!usable.length) {
        deferred.push({ question_id: q.id, reason: q.bindings.some(binding => binding.usable &&
          preplayDecline(this.preplayEvaluations, binding.appid)) ? 'known_negative_preplay_intention' : 'no_scoped_feature_evidence' });
        continue;
      }
      if (definition.targets[0].question_id === 'Q02-R' && [undefined, 'avoid'].includes(facetAnswer(this.session, 'Q02_c'))) continue;
      const conditionAnswer = condition => condition.experience_id ? this.session.experienceAnswers?.get(condition.experience_id)
        : facetAnswer(this.session, condition.facet_id);
      const matched = q.followups.filter(condition => condition.ratings.includes(conditionAnswer(condition)))
        .map(condition => ({ ...condition, response: conditionAnswer(condition) }));
      const blocked = remaining.filter(gap => answerableGames.has(gap.appid) && gap.remediation.question_resolvable &&
        q.targets.some(target => {
          const binding = gap.remediation.target;
          const matches = target.experience_id ? binding?.experience_id === target.experience_id
            : target.facet_id ? binding?.facet_id === target.facet_id : binding?.question_id === target.question_id;
          return matches && usable.some(b => b.appid === gap.appid && (!restricted || b.target === slotKey(target)));
        }));
      const tier = q.id === 'E_ORIENTATION' ? 9 : blocked.length && matched.length ? 5 : matched.length ? 4 : blocked.length ? 3 : 2;
      const reason = { rule: q.id === 'E_ORIENTATION' ? 'broad_preference_missing' : matched.length ? 'response_specific_followup'
        : blocked.length ? 'required_preference_missing' : 'new_scoped_experience',
        matched_followups: matched, blocking_targets: blocked, reusable_game_count: new Set(usable.map(b => b.appid)).size,
        burden: q.prompt.length + q.targets.reduce((size, target) => size + (target.text?.length ?? 0), 0),
        response_outcomes: q.mode === 'single_choice' ? 'existing_four_compatibility_codes' : outcomes };
      candidates.push({ kind: 'experience', key, question: q, reason,
        priority: [tier, matched.some(condition => condition.purpose === 'clarify') ? 2 : matched.length ? 1 : 0,
          new Set(blocked.map(gap => gap.appid)).size, reason.reusable_game_count, -reason.burden] });
    }
    for (const [index, game] of report.games.entries()) {
      if (!statuses.has(game.appid)) continue;
      const blocking = game.missing.filter(gap => gap.blocking_worth_trying);
      if (!blocking.some(gap => gap.remediation.category === 'core_experience_preference')) continue;
      const q = game.core_experience_question;
      if (game.status === 'conflict' || !q) continue;
      const previousEvaluation = preplayDecline(this.preplayEvaluations, game.appid);
      if (previousEvaluation) {
        deferred.push({ appid: game.appid, reason: 'known_negative_preplay_intention',
          reused_evaluation: structuredClone(previousEvaluation), explicit_reassessment: `:assess ${game.appid}` });
        continue;
      }
      const task = coreTask(q);
      if (this.seen.has(task.key)) continue;
      if (blocking.some(gap => !gap.remediation.question_resolvable)) {
        deferred.push({ appid: game.appid, reason: 'non_user_blockers' }); continue;
      }
      const other = blocking.filter(gap => gap.remediation.category !== 'core_experience_preference');
      candidates.push({ ...task, priority: [other.length ? 1 : 4, 0, 1, 1, -q.text.length],
        reason: { rule: 'direct_whole_activity_confirmation', remaining_user_blockers: other.length,
          response_outcomes: outcomes, bank_order: index } });
    }
    const budgetPolicy = this.registry.schema_version === 'experience-questions/2'
      ? this.prioritizeUncertainty(candidates, games) : null;
    if (budgetPolicy) this.activity?.prioritize(candidates, statuses, answerableGames);
    candidates.sort((a, b) => {
      for (let index = 0; index < a.priority.length; index++) {
        if (a.priority[index] !== b.priority[index]) return b.priority[index] - a.priority[index];
      }
      return a.key.localeCompare(b.key, 'en');
    });
    const atLimit = this.exposureCount() >= this.maxQuestions;
    const available = (this.visibleAppids && atLimit ? candidates.find(task => this.newExposures.has(task.key)) : candidates[0]) ?? null;
    let code = this.closed;
    if (!code && candidates.length && atLimit && (!this.visibleAppids || !available)) code = 'total_question_limit';
    if (!code && !available) code = remaining.some(gap => !gap.remediation.question_resolvable)
      ? 'data_review_required' : 'no_useful_core_questions';
    const activityPrompt = !code && budgetPolicy && this.exposureCount() === 0
      ? this.activity?.choosePrompt(budgetPolicy.paths, budgetPolicy.remaining_questions, { candidates, statuses, answerableGames }) : null;
    const texts = { total_question_limit: '이번 세션의 질문 상한에 도달했습니다. 남은 선호와 정보 부족은 그대로 보존합니다.',
      data_review_required: '현재 물을 수 있는 경험 질문을 마쳤습니다. 남은 객관적 특징·범위는 자료 확인이 필요합니다.',
      no_useful_core_questions: '현재 물을 수 있는 경험 질문을 마쳤습니다. 모름·중립·건너뛰기를 같은 질문으로 반복하지 않습니다.',
      user_stopped: '사용자가 질문을 종료했습니다. 완료한 응답만 반영합니다.',
      input_ended: '입력이 끝났습니다. 작성 중인 응답은 저장하지 않았습니다.' };
    return { mode: 'adaptive-v2', goal: 'worth_trying', question_schema_version: this.registry.schema_version,
      survey_budget: this.session.budget, total_question_limit: this.maxQuestions, questions_presented: this.exposureCount(),
      ...(budgetPolicy ? { budget_accounting: { imported_question_count: this.initialCount,
        new_question_count: this.newExposures.size,
        remaining_question_count: Math.max(0, this.maxQuestions - this.newExposures.size),
        unit: 'new_question_exposure_this_session_including_cancellations',
        imported_responses_consume_budget: false,
        known_distinct_exposure_count: this.seen.size,
        imported_count_basis: 'earliest_recorded_answer_provenance_or_legacy_bank_grouping',
        unanswered_past_exposures_restored: false,
        edits_consume_budget: false }, uncertainty_policy: budgetPolicy,
        reused_preplay_evaluations: structuredClone(this.preplayEvaluations) } : {}),
      next_question: code ? null : activityPrompt ?? available, candidates, deferred, remaining_blockers: remaining,
      selection_rule: budgetPolicy ? 'answerable blocking scopes before optional exploration; existing followup, coverage and reading-burden criteria; stable key'
        : 'broad-or-followup-or-required; clarification; required scoped targets; reuse; reading burden; stable key',
      stop_reason: code ? { code, text: texts[code], ...(budgetPolicy ? {
        remaining_blocking_gap_count: remaining.length,
        available_unasked_question_count: candidates.length,
        user_resolvable_blocking_gap_count: remaining.filter(gap => gap.remediation.question_resolvable).length,
        data_or_engine_blocking_gap_count: remaining.filter(gap => !gap.remediation.question_resolvable).length,
      } : {}) } : null,
      ...(this.session.experienceSchema === 2 ? { connection_reviews: report.information_connection_reviews,
        legacy_information_records: report.legacy_information_records } : {}) };
  }

  // A planning rule over existing gaps, not a prediction of favorable answers.
  // Consider still-askable requirements before optional exploration. Never
  // impose a fixed number of whole-activity questions, invent
  // answers, retry unknowns, or treat non-user gaps as question-resolvable.
  prioritizeUncertainty(candidates, games) {
    const remainingBudget = Math.max(0, this.maxQuestions - this.exposureCount());
    const paths = [], deferred = [];
    const covers = (task, game, gap) => task.kind === 'core_experience'
      ? task.question.appid === game.appid && gap.remediation.category === 'core_experience_preference'
      : task.reason.blocking_targets?.some(target => target.appid === game.appid && target.id === gap.id);
    for (const game of games.filter(game => game.status !== 'conflict')) {
      const gaps = game.missing.filter(gap => gap.blocking_worth_trying);
      if (!gaps.length) continue;
      if (preplayDecline(this.preplayEvaluations, game.appid)) {
        deferred.push({ appid: game.appid, reason: 'known_negative_preplay_intention', unavailable_blocking_ids: gaps.map(gap => gap.id) });
        continue;
      }
      const needed = new Set(), unavailable = [];
      for (const gap of gaps) {
        const task = gap.remediation.question_resolvable && candidates.find(task => covers(task, game, gap));
        if (task) needed.add(task.key);
        else unavailable.push(gap.id);
      }
      if (unavailable.length) deferred.push({ appid: game.appid, unavailable_blocking_ids: unavailable });
      else paths.push({ appid: game.appid, question_keys: [...needed].sort(),
        required_question_count: this.visibleAppids ? [...needed].filter(key => !this.newExposures.has(key)).length : needed.size });
    }
    // A required answer can be useful before a conditional followup becomes
    // available. Do not demote the current control/time question merely because
    // a later step of that same user-only path is not yet askable.
    const requiredKeys = new Set(candidates.filter(task => task.kind === 'core_experience' ||
      task.reason.blocking_targets?.length).map(task => task.key));
    const requiredCount = this.visibleAppids ? [...requiredKeys].filter(key => !this.newExposures.has(key)).length : requiredKeys.size;
    const pressure = requiredCount >= remainingBudget;
    for (const task of candidates) {
      const relevant = paths.filter(path => path.question_keys.includes(task.key));
      const readyCore = task.kind === 'core_experience' && task.reason.remaining_user_blockers === 0;
      const protectedTask = requiredKeys.has(task.key);
      const oldPriority = task.priority;
      task.reason.budget_context = {
        remaining_questions: remainingBudget, required_distinct_questions: requiredCount,
        budget_pressure: pressure, protects_blocking_scope: protectedTask,
        ready_whole_activity: readyCore, affected_path_appids: relevant.map(path => path.appid),
        selection_stage: protectedTask ? 'answerable_requirement' : 'optional_exploration',
        minimum_path_questions: relevant.length ? Math.min(...relevant.map(path => path.required_question_count)) : null,
      };
      // A categorical stage, not a new fit/utility score. Optional orientation
      // and followups remain available after answerable requirements.
      task.priority = [protectedTask ? 1 : 0, oldPriority[0],
        protectedTask && task.reason.matched_followups?.length ? 1 : 0,
        protectedTask ? relevant.length : 0,
        protectedTask && relevant.length ? -Math.min(...relevant.map(path => path.required_question_count)) : 0,
        ...oldPriority.slice(1)];
    }
    return { rule: 'answerable_requirements_before_optional_exploration', remaining_questions: remainingBudget,
      required_distinct_questions: requiredCount, budget_pressure: pressure,
      paths, deferred_paths: deferred,
      assumption: 'Counts are conditional on informative replies; no preference, verdict or success probability is assumed.' };
  }

  present(task) {
    if (this.closed) return super.present(task);
    if (task.kind === 'activity_group') {
      if (!this.activity) throw new Error('활동 탐색을 설정한 시도가 필요합니다.');
      const planned = this.newExposures.has(task.key) ? null : this.plan().next_question;
      this.activity.present(task, planned);
    }
    const targets = task.question.targets ?? (task.kind === 'bank' ? task.question.facets.length
      ? task.question.facets.map(facet => ({ question_id: task.question.id, facet_id: facet.id }))
      : [{ question_id: task.question.id }] : []);
    // An imported equivalent answer is an edit, not another question exposure.
    if (targets.length && targets.every(target => answer(this.session, target) !== undefined)) return;
    if (this.registry.schema_version === 'experience-questions/2') {
      const existing = task.kind === 'core_experience' && this.session.coreExperienceAnswers?.get(task.question.appid);
      if (existing && existing.evidence_ref === task.question.evidence_ref || this.newExposures.has(task.key)) return;
      if (this.newExposures.size >= this.maxQuestions) throw new Error('이번 세션의 새 질문 상한에 도달했습니다.');
      this.seen.add(task.key);
      this.newExposures.add(task.key);
      this.history.push({ event: 'presented', kind: task.kind, key: task.key,
        selection_reason: structuredClone(task.reason ?? { rule: 'explicit_manual_question' }) });
      return;
    }
    const previous = this.history.length;
    super.present(task);
    if (this.history.length !== previous) this.history.at(-1).selection_reason = structuredClone(task.reason ?? { rule: 'explicit_manual_question' });
  }

  answerActivity(task, value) {
    if (!this.activity) throw new Error('활동 탐색을 설정한 시도가 필요합니다.');
    this.activity.answer(task, value);
  }

  answerExperience(question, values) {
    const definition = this.registry.questions.find(q => q.id === question.id && q.version === question.version);
    if (!definition || !question.targets.length || question.targets.some(target => !definition.targets.some(original =>
      slotKey(original) === slotKey(target)))) throw new Error('경험 질문 버전/응답 범위 불일치');
    validateScopedAnswers(this.session, question.targets, values);
    const task = this.plan().candidates.find(task => task.question.id === question.id)
      ?? { kind: 'experience', key: `experience:${question.id}@${question.version}`, question, reason: { rule: 'explicit_manual_edit' } };
    const before = this.report(), isEdit = question.targets.some(target => answer(this.session, target) !== undefined);
    this.present(task);
    recordScopedAnswers(this.session, question.targets, values, { id: question.id, version: `${this.registry.schema_version}:${question.id}@${question.version}` });
    return this.recordAnswer(task, before, values, isEdit, 'experience');
  }

  answerBank(question, value) {
    const targets = question.mode === 'single_choice' ? [{ question_id: question.id }]
      : question.facets.map(facet => ({ question_id: question.id, facet_id: facet.id }));
    const values = question.mode === 'single_choice' ? { [question.id]: value } : value;
    validateScopedAnswers(this.session, targets, values);
    const before = this.report(), isEdit = targets.some(target => answer(this.session, target) !== undefined), task = bankTask(question);
    this.present(task);
    recordScopedAnswers(this.session, targets, values, { id: question.id, version: questionVersion });
    return this.recordAnswer(task, before, value, isEdit, 'manual_bank_edit');
  }

  answerCore(question, response, origin = 'automatic') {
    const task = coreTask(question), before = this.report();
    if (origin === 'automatic' && preplayDecline(this.preplayEvaluations, question.appid)) {
      throw new Error('기존 사전 의향이 있어 자동 재질문하지 않습니다. 명시적 재평가를 요청해 주세요.');
    }
    // Validation before exposure: the inherited contract remains authoritative.
    const current = this.report().games.find(game => game.appid === question.appid)?.core_experience_question;
    if (!current || current.evidence_ref !== question.evidence_ref || !['like', 'avoid', 'neutral', 'unknown'].includes(response)) {
      throw new Error('주요 활동 응답/출처 오류');
    }
    const isEdit = this.session.coreExperienceAnswers?.get(question.appid)?.evidence_ref === question.evidence_ref;
    const planned = this.plan().candidates.find(candidate => candidate.key === task.key);
    this.present(planned ?? { ...task, reason: { rule: 'direct_whole_activity_confirmation' } });
    recordCorePreference(this.session, question, response, this.features, origin);
    return this.recordAnswer(task, before, response, isEdit, origin);
  }

  experienceForEdit(id) {
    const definition = this.registry.questions.find(question => question.id === id);
    if (!definition) return null;
    const q = this.resolve(definition);
    q.targets = q.targets.filter(target => answer(this.session, target) !== undefined || this.seen.has(`experience:${q.id}@${q.version}`));
    q.semantic_keys = q.targets.map(slotKey);
    q.bindings = q.bindings.filter(binding => q.semantic_keys.includes(binding.target));
    return q.targets.length ? q : null;
  }

  cancel(task) {
    super.cancel(task);
    if (task.kind === 'experience') for (const target of task.question.targets) this.skippedSlots.add(slotKey(target));
  }
}

// Counts of known preference slots, not recommendation accuracy or scores.
export function preferenceMetrics(session) {
  const registry = loadExperienceQuestions(session.bank);
  const focus = new Set(registry.questions.flatMap(q => q.targets.map(slotKey)));
  const all = [...session.answers].flatMap(([qid, value]) => typeof value === 'string' ? [[qid, value]]
    : Object.entries(value).map(([facet, rating]) => [`${qid}/${facet}`, rating]));
  const core = [...(session.coreExperienceAnswers ?? [])].map(([, value]) => value.response);
  const known = rating => rating !== 'unknown' && rating !== 'uncertain';
  return { answered_slots: all.length, known_slots: all.filter(([, rating]) => rating !== 'unknown' && rating !== 'uncertain').length,
    focused_known_slots: all.filter(([key, rating]) => focus.has(key) && rating !== 'unknown' && rating !== 'uncertain').length,
    focused_topics: new Set(all.filter(([key, rating]) => focus.has(key) && known(rating)).map(([key]) => key.split('/')[0])).size,
    core_slots: core.length, known_core_slots: core.filter(known).length,
    total_response_slots: all.length + core.length };
}
