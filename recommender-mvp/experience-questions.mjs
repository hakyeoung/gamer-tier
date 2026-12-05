import { readFileSync } from 'node:fs';
import { scopePending } from './engine.mjs';
import { RATINGS } from './policy.mjs';
import { loadInformationExperiences, resolveInformationExperience, informationSlot } from './information-experiences.mjs';
import { isolatedExperienceQuestions, isolatedQuestionAppid } from './development-catalog.mjs';

export const slotKey = target => target.experience_id ? informationSlot(target.experience_id)
  : target.facet_id ? `${target.question_id}/${target.facet_id}` : target.question_id;
export const questionVersion = 'bank-v03/review-1';
const allowed = new Set(['Q01', 'Q02', 'Q02-R', 'Q04', 'Q05', 'Q10', 'Q13']);
const required = (value, message) => { if (!value) throw new Error(message); };

// The on-disk format is small; this validator is its executable schema.
// Targets are reviewed semantic equivalents of existing facets, not new facts.
export function validateExperienceQuestions(document, bank) {
  required(['experience-questions/1', 'experience-questions/2'].includes(document?.schema_version) && Array.isArray(document.questions) &&
    Object.keys(document).every(key => ['schema_version', 'questions'].includes(key)), '경험 질문 버전/배열 오류');
  const ids = new Set(), semantics = new Set();
  for (const q of document.questions) {
    required(typeof q.id === 'string' && !ids.has(q.id) && Number.isSafeInteger(q.version) && q.version > 0, '경험 질문 ID/버전 오류');
    ids.add(q.id);
    required(Object.keys(q).every(key => ['id', 'version', 'title', 'prompt', 'targets', 'followups'].includes(key)), '알 수 없는 경험 질문 필드');
    required(typeof q.prompt === 'string' && q.prompt.trim() && typeof q.title === 'string' && q.title.trim(), '경험 질문 표시 문구 필요');
    required(Array.isArray(q.targets) && q.targets.length > 0 && Array.isArray(q.followups), '경험 질문 대상/후속 조건 필요');
    for (const target of q.targets) {
      required(Object.keys(target).every(key => ['question_id', 'facet_id', 'experience_id', 'text'].includes(key)), '알 수 없는 경험 범위 필드');
      if (target.experience_id) {
        required(document.schema_version === 'experience-questions/2' && !target.question_id && !target.facet_id && target.text?.trim() &&
          loadInformationExperiences().some(e => e.id === target.experience_id && e.question_id === q.id), '독립 경험 응답 대상 불일치');
        required(!semantics.has(slotKey(target)), '같은 의미의 경험 질문 중복');
        semantics.add(slotKey(target));
        continue;
      }
      const original = bank.questions.find(original => original.id === target.question_id);
      required((allowed.has(target.question_id) || (document.schema_version === 'experience-questions/2' &&
        isolatedQuestionAppid(bank, target.question_id) !== undefined)) && original?.enabled_in_10game_mvp, '범위 밖 경험 질문 대상');
      required(target.facet_id ? original.facets.some(f => f.id === target.facet_id) && target.text?.trim()
        : original.mode === 'single_choice' && q.targets.length === 1, '경험 질문 항목 불일치');
      required(!semantics.has(slotKey(target)), '같은 의미의 경험 질문 중복');
      semantics.add(slotKey(target));
    }
    for (const condition of q.followups) {
      required((condition.experience_id ? document.schema_version === 'experience-questions/2' && !condition.facet_id &&
        loadInformationExperiences().some(e => e.id === condition.experience_id)
        : bank.questions.some(original => original.facets.some(f => f.id === condition.facet_id))) &&
        Object.keys(condition).every(key => ['facet_id', 'experience_id', 'ratings', 'purpose'].includes(key)) &&
        Array.isArray(condition.ratings) && condition.ratings.length && condition.ratings.every(value => RATINGS.includes(value)) &&
        [undefined, 'clarify'].includes(condition.purpose), '지원하지 않는 경험 질문 후속 조건');
    }
  }
  return document;
}

export function loadExperienceQuestions(bank, { version = 1 } = {}) {
  const archive = validateExperienceQuestions(JSON.parse(readFileSync(new URL('./experience-questions-v1.json', import.meta.url), 'utf8')), bank);
  if (version === 1) return archive;
  required(version === 2, '지원하지 않는 경험 질문 목록 버전');
  const config = JSON.parse(readFileSync(new URL('./experience-questions-v2.json', import.meta.url), 'utf8'));
  required(config.schema_version === 'experience-questions/2' && config.extends === archive.schema_version &&
    Array.isArray(config.exclude) && Array.isArray(config.overrides) && Array.isArray(config.questions), '독립 경험 목록 오류');
  const questions = archive.questions.filter(q => !config.exclude.includes(q.id));
  for (const override of config.overrides) {
    const index = questions.findIndex(q => q.id === override.id);
    required(index >= 0 && Object.keys(override).every(key => ['id', 'version', 'prompt', 'followups'].includes(key)) &&
      override.version >= questions[index].version, '의미 유지 문구 개정 오류');
    questions[index] = { ...questions[index], ...override };
  }
  return validateExperienceQuestions({ schema_version: config.schema_version,
    questions: [...questions, ...config.questions, ...isolatedExperienceQuestions(bank)] }, bank);
}

export function resolveExperienceQuestion(definition, bank, features) {
  const bindings = definition.targets.flatMap(target => {
    if (target.experience_id) return resolveInformationExperience(target.experience_id, bank, features).bindings;
    const q = bank.questions.find(q => q.id === target.question_id);
    const facet = q.facets.find(f => f.id === target.facet_id);
    const examples = facet?.supported_examples ?? q.candidate_game_ids.map(appid => ({ appid, source_dimensions: ['D2'],
      source_status: features.games.find(game => game.appid === appid).dimensions.D2.status,
      scope_or_note: q.game_specific_modes.find(mode => mode.appid === appid)?.standard_mode }));
    return examples.map(example => {
      const game = features.games.find(game => game.appid === example.appid);
      const dimensions = example.source_dimensions.map(dimension => ({ dimension,
        ...(game.dimensions[dimension]?.legacy_v09 ?? game.dimensions[dimension]) }));
      return { target: slotKey(target), appid: game.appid, meaning: facet?.text ?? q.prompt,
        scope: example.scope_or_note, source_status: example.source_status,
        source: isolatedQuestionAppid(bank, target.question_id) === undefined
          ? `questions/roguelike_question_bank_v03.json#${target.question_id}${target.facet_id ? `/${target.facet_id}` : ''}`
          : example.mapping_reference,
        dimensions, usable: !scopePending(example) && dimensions.every(fact => ['confirmed', 'partial'].includes(fact.status)) };
    });
  });
  return { ...structuredClone(definition), mode: definition.targets[0].facet_id || definition.targets[0].experience_id ? 'independent_ratings' : 'single_choice',
    answer_options: bank.questions.find(q => q.id === definition.targets[0].question_id)?.answer_options ?? ['좋아요', '피하고 싶어요', '상관없어요', '잘 모르겠어요'],
    answer_codes: bank.questions.find(q => q.id === definition.targets[0].question_id)?.answer_codes,
    semantic_keys: definition.targets.map(slotKey), bindings };
}
