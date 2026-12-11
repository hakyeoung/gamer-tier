// Shared CLI/web adapter. The planner owns selection, semantics and the budget.
import { RATINGS } from '../policy.mjs';

export const targetKey = (question, target) => target?.experience_id ?? target?.facet_id ?? target?.question_id ?? `core:${question.appid}`;
export const questionTargets = task => task.kind === 'core_experience' ? [null] : task.question.targets;
export function answerTarget(pilot, task, target, value) {
  const q = task.question;
  if (!(q.mode === 'single_choice' ? q.answer_codes : RATINGS).includes(value)) throw new Error('표시된 응답 코드가 필요합니다.');
  if (task.kind === 'core_experience') pilot.planner.answerCore(q, value);
  else pilot.planner.answerExperience({ ...q, targets: [target] }, { [targetKey(q, target)]: value });
}
export function skipTarget(pilot, task, target) {
  pilot.planner.cancel(target ? { ...task, question: { ...task.question, targets: [target] } } : task);
}
