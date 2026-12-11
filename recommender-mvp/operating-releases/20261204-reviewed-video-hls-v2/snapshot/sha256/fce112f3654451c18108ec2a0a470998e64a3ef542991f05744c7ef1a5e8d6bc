import { readFile } from 'node:fs/promises';
import { GAME_IDS, START, FOLLOWUP, RATINGS, CONDITIONS, reasonFamily, GROUPS } from './policy.mjs';
import { isAdmittedDevelopmentBank, cloneInputBank } from './development-catalog.mjs';

export const BANK_URL = new URL('../questions/roguelike_question_bank_v03.json', import.meta.url);
const RHYTHM = 247080;
const required = (value, message) => { if (!value) throw new Error(message); };
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const array = (value, label) => required(Array.isArray(value), `${label}: 배열 필요`);

export function validateBank(bank) {
  if (isAdmittedDevelopmentBank(bank)) return bank;
  required(bank && typeof bank === 'object', '질문 은행 객체 필요');
  required(bank.metadata?.version === '0.3', 'metadata.version: 지원 버전은 0.3');
  required(bank.metadata?.based_on === 'roguelike_10games_features_v09.md', 'metadata.based_on 누락/불일치');
  array(bank.metadata.games, 'metadata.games');
  required(bank.metadata.games.length === 10, '대표 게임은 정확히 10개여야 함');
  const games = new Map();
  for (const game of bank.metadata.games) {
    required(Number.isSafeInteger(game.appid) && GAME_IDS.includes(game.appid), '대표 10개 외 App ID');
    required(!games.has(game.appid), `중복 App ID: ${game.appid}`);
    required(nonempty(game.name), '게임 name 누락');
    games.set(game.appid, game.name);
  }
  array(bank.questions, 'questions');
  const ids = new Set(), facets = new Set();
  const reference = appid => required(games.has(appid), `존재하지 않는 App ID: ${appid}`);
  for (const q of bank.questions) {
    for (const key of ['id', 'dimension', 'title', 'priority', 'mode', 'prompt', 'ask_when', 'interpretation']) {
      required(nonempty(q[key]), `질문 ${q.id ?? '?'}: ${key} 누락`);
    }
    required(!ids.has(q.id), `중복 질문 ID: ${q.id}`);
    ids.add(q.id);
    required(typeof q.enabled_in_10game_mvp === 'boolean', `${q.id}: 활성 상태 누락`);
    required(['independent_ratings', 'single_choice', 'game_experience', 'feature_metadata_only'].includes(q.mode),
      `${q.id}: 지원하지 않는 응답 유형 ${q.mode}`);
    required(q.mode !== 'game_experience' || q.id === 'A00', 'game_experience는 A00 메타데이터 전용');
    required(q.mode !== 'feature_metadata_only' || (!q.enabled_in_10game_mvp && q.id === 'Q11'),
      '특징 메타데이터 질문 노출 금지');
    required(!['Q03', 'Q11'].includes(q.id) || !q.enabled_in_10game_mvp, `${q.id}: 비활성 질문 노출 금지`);
    required(q.priority !== 'dormant' || !q.enabled_in_10game_mvp, `${q.id}: dormant 질문 노출 금지`);
    array(q.facets, `${q.id}.facets`);
    array(q.answer_options, `${q.id}.answer_options`);
    required(q.answer_options.every(nonempty), `${q.id}: 빈 answer_options`);
    if (q.mode === 'independent_ratings') {
      required(q.facets.length > 0 && q.answer_options.length === 4, `${q.id}: 항목/4개 응답 필요`);
    }
    if (q.mode === 'single_choice') {
      required(q.id === 'Q02-R', `${q.id}: 지원하지 않는 단일 선택 질문`);
      array(q.answer_codes, 'Q02-R.answer_codes');
      required(q.answer_codes.length === 4 && new Set(q.answer_codes).size === 4 &&
        ['comfortable_and_interested', 'interested_but_difficult', 'avoid_beat_input', 'uncertain']
          .every(code => q.answer_codes.includes(code)), 'Q02-R: 응답 코드 불일치');
      required(q.answer_options.length === 4 && q.facets.length === 0, 'Q02-R: 선택지/항목 불일치');
      required(q.counts_toward_core_question_budget === false, 'Q02-R은 기본 예산에서 제외');
      array(q.candidate_game_ids, 'Q02-R.candidate_game_ids');
      required(q.candidate_game_ids.length === 1 && q.candidate_game_ids[0] === RHYTHM, '박자 후보 불일치');
      array(q.game_specific_modes, 'Q02-R.game_specific_modes');
      required(q.game_specific_modes.length === 1, '박자 대안 모드 누락');
      for (const mode of q.game_specific_modes) {
        reference(mode.appid);
        for (const key of ['standard_mode', 'alternative_mode', 'alternative_scope', 'source']) {
          required(nonempty(mode[key]), `대안 모드 ${key} 누락`);
        }
      }
    }
    for (const f of q.facets) {
      required(nonempty(f.id) && nonempty(f.text), `${q.id}: facet id/text 누락`);
      required(!facets.has(f.id), `중복 facet ID: ${f.id}`);
      facets.add(f.id);
      required(f.display_when === undefined || CONDITIONS.has(f.display_when), `${f.id}: 지원하지 않는 노출 조건`);
      array(f.supported_examples, `${f.id}.supported_examples`);
      const examples = new Set();
      for (const example of f.supported_examples) {
        reference(example.appid);
        required(example.game === games.get(example.appid), `${f.id}: App ID와 게임명 불일치`);
        required(nonempty(example.scope_or_note), `${f.id}: 적용 범위 누락`);
        if (example.source_status !== undefined) {
          required(['confirmed', 'partial', 'unknown'].includes(example.source_status), `${f.id}: 잘못된 근거 상태`);
          required(example.source_document === bank.metadata.based_on, `${f.id}: 근거 문서 불일치`);
          array(example.source_dimensions, `${f.id}.source_dimensions`);
          required(example.source_dimensions.length > 0 && example.source_dimensions.every(d =>
            ['D1', 'D2', 'D3', 'D4', 'D5', 'D6A', 'D6B'].includes(d)), `${f.id}: 근거 차원 불일치`);
        }
        required(!examples.has(example.appid), `${f.id}: 중복 긍정 사례`);
        examples.add(example.appid);
      }
    }
  }
  for (const id of [...START, ...FOLLOWUP, 'Q02-R', 'Q03', 'Q11', 'A00']) {
    required(ids.has(id), `필수 질문 누락: ${id}`);
  }
  for (const review of bank.metadata.mapping_review ?? []) {
    reference(review.appid);
    required(facets.has(review.facet_id) && review.decision === 'deferred' && nonempty(review.reason) &&
      ['confirmed', 'partial', 'unknown'].includes(review.source_status), '매핑 보류 기록 불일치');
  }
  return bank;
}

export async function loadBank() {
  // Deliberately no directory scanning, full catalog, training or holdout reads.
  return validateBank(JSON.parse(await readFile(BANK_URL, 'utf8')));
}

// A caution about editions is not silently promoted to a base-game fact.
export function scopePending(example) {
  return example.source_status === 'unknown' || /DLC|판본/.test(example.scope_or_note);
}

const evidenceGroup = (positive, concerns) => positive ? (concerns ? 'mixed' : 'positive_only')
  : concerns ? 'concern_only' : 'insufficient';

export class Session {
  constructor(bank, { budget = 5 } = {}) {
    required(Number.isInteger(budget) && budget >= 3 && budget <= 5, '질문 예산은 3~5');
    this.bank = cloneInputBank(validateBank(bank));
    this.questions = new Map(this.bank.questions.map(q => [q.id, q]));
    this.budget = budget;
    this.answers = new Map();
    this.presented = new Map();
    this.answerEffects = [];
    this.selectionHistory = [];
  }

  get coreCount() { return [...this.answers.keys()].filter(id => id !== 'Q02-R').length; }
  rating(facetId) {
    return [...this.answers.values()].find(a => typeof a === 'object' && facetId in a)?.[facetId];
  }

  results() {
    const results = this.bank.metadata.games.map(game => {
      const positive = [], concerns = [], unconfirmed = [], noPreference = [], unjudged = [];
      for (const q of this.bank.questions) {
        const answer = this.answers.get(q.id);
        if (!answer || q.mode !== 'independent_ratings') continue;
        for (const f of q.facets) {
          const response = answer[f.id];
          if (response === undefined) continue;
          const example = f.supported_examples.find(e => e.appid === game.appid);
          const review = this.bank.metadata.mapping_review?.find(r => r.appid === game.appid && r.facet_id === f.id);
          const evidence = {
            question_id: q.id, facet_id: f.id, text: f.text, response,
            family: reasonFamily(f.id), feature_status: example ? 'recorded_positive_example' : 'unconfirmed',
            source_status: example?.source_status ?? review?.source_status ?? 'not_recorded',
            source_document: example?.source_document ?? this.bank.metadata.based_on,
            source_dimensions: example?.source_dimensions ?? (review ? q.dimension.split('+') : []),
            scope_or_note: example?.scope_or_note ?? '긍정 사례 목록에 없음: 특징의 부재를 뜻하지 않음',
            source: example?.mapping_reference ?? `questions/roguelike_question_bank_v03.json#${q.id}/${f.id}`,
          };
          if (!example || scopePending(example)) {
            unconfirmed.push({ ...evidence, reason: example ?
              (example.source_status === 'unknown' ? '원문 특징 미확인: 집계 보류' : '판본·적용 범위 확인 전 집계 보류')
              : review?.reason ?? '게임 특징 미확인' });
          }
          if (response === 'neutral') noPreference.push(evidence);
          else if (response === 'unknown') unjudged.push(evidence);
          else if (example && !scopePending(example)) {
            (response === 'like' ? positive : concerns).push(evidence);
          }
        }
      }
      const group = evidenceGroup(positive.length, concerns.length);
      const families = list => [...new Set(list.map(e => e.family))].sort();
      const result = {
        ...game, group, evidence_group: group, positive, concerns, unconfirmed, no_preference: noPreference, unjudged,
        positive_families: families(positive), concern_families: families(concerns),
        comparison: '긍정 사례만 관측됨: 다른 게임보다 더 적합하다는 확신도는 계산하지 않음',
        standard_mode: 'not_applicable', alternative: null,
      };
      if (game.appid === RHYTHM) {
        const gate = this.answers.get('Q02-R');
        const avoid = gate === 'avoid_beat_input' || this.rating('Q02_c') === 'avoid';
        result.standard_mode = avoid ? 'not_recommended'
          : gate === 'comfortable_and_interested' ? 'compatible'
          : gate === 'interested_but_difficult' ? 'caution' : 'unconfirmed';
        result.compatibility_evidence = {
          question_id: this.rating('Q02_c') === 'avoid' ? 'Q02' : gate ? 'Q02-R' : 'Q02',
          facet_id: this.rating('Q02_c') === 'avoid' || !gate ? 'Q02_c' : null,
          response: this.rating('Q02_c') === 'avoid' ? 'avoid' : gate ?? this.rating('Q02_c') ?? 'not_answered',
        };
        result.compatibility_answers = {
          Q02_c: this.rating('Q02_c') ?? 'not_answered', 'Q02-R': gate ?? 'not_answered',
          rule: '명시적 박자 회피가 남아 있으면 편안함 응답과 공존해도 기본 모드 제한 유지',
        };
        if (avoid) result.group = 'alternative_only';
        else if (gate === 'interested_but_difficult') result.group = 'compatibility_caution';
        if (avoid || gate === 'interested_but_difficult') {
          result.alternative = {
            ...this.questions.get('Q02-R').game_specific_modes[0],
            explanation: '관심이 있다면 Bard / No Beat를 별도 검토. 기본 리듬 경험과 다르며 위 긍정 근거의 대안 모드 적용은 미확인.',
            recommended: false,
          };
        }
      }
      return result;
    });
    // Counts do NOT break ties. Missing records cannot affect evidence scores.
    results.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.appid - b.appid);
    return results.map(r => ({ ...r, rank: null }));
  }

  candidates() {
    const results = this.results();
    const group = results.some(r => r.group === 'positive_only') ? 'positive_only' : 'mixed';
    return results.filter(r => r.group === group); // Include every tied candidate.
  }

  comparisonPool() {
    const candidates = this.candidates();
    if (candidates.length) return { mode: 'positive_candidates', games: candidates };
    const results = this.results();
    const insufficient = results.filter(r => r.group === 'insufficient');
    return insufficient.length ? { mode: 'insufficient_exploration', games: insufficient }
      : { mode: 'concern_recheck', games: results.filter(r => r.group === 'concern_only') };
  }

  visibleFacets(q) {
    const candidates = new Set(this.candidates().map(g => g.appid));
    return q.facets.filter(f => {
      if (!f.display_when) return true;
      if (f.display_when === 'only_if_verified_beat_synced_candidates_remain') return candidates.has(RHYTHM);
      return this.coreCount >= 3 && this.answers.has('Q08') &&
        ['Q08_a', 'Q08_b'].some(id => ['like', 'avoid'].includes(this.rating(id))) &&
        candidates.has(590380) && candidates.size >= 2 &&
        q.facets.some(other => other.id !== f.id && other.supported_examples.some(e =>
          candidates.has(e.appid) && e.appid !== 590380));
    });
  }

  eligible(q) {
    if (!q.enabled_in_10game_mvp || ['Q03', 'Q11', 'A00'].includes(q.id)) return false;
    if (START.includes(q.id)) return true;
    if (q.id === 'Q02-R') {
      return this.candidates().some(g => g.appid === RHYTHM) && this.rating('Q02_c') !== 'avoid';
    }
    return FOLLOWUP.includes(q.id) && this.followupDiagnostic(q).eligible;
  }

  followupDiagnostic(q, pool = this.comparisonPool()) {
    const facets = this.visibleFacets(q);
    const known = new Map(pool.games.map(g => [g.appid, facets.filter(f =>
      f.supported_examples.some(e => e.appid === g.appid && !scopePending(e))).map(f => f.id)]));
    const facetEvidence = facets.map(f => ({ facet_id: f.id, text: f.text,
      supported_candidates: f.supported_examples.filter(e => known.get(e.appid)?.includes(f.id))
        .map(e => ({ appid: e.appid, source_status: e.source_status ?? 'not_recorded', scope_or_note: e.scope_or_note })),
    }));
    const comparisons = [];
    for (let i = 0; i < pool.games.length; i++) {
      for (let j = i + 1; j < pool.games.length; j++) {
        const a = pool.games[i], b = pool.games[j];
        const left = known.get(a.appid), right = known.get(b.appid);
        if (!left.length || !right.length || left.join(',') === right.join(',')) continue;
        // Both sides must have a positively documented experience. Differing
        // RECORDS are comparison opportunities, never proof of missing features.
        const witness = left.flatMap(x => right.filter(y => y !== x).map(y => [x, y]))[0];
        if (witness) comparisons.push({
          appids: [a.appid, b.appid],
          witnesses: [{ appid: a.appid, facet_id: witness[0] }, { appid: b.appid, facet_id: witness[1] }],
          absence_inferred: false,
        });
      }
    }
    // Diagnostic counterfactuals reuse the EXISTING group rule. They do not
    // introduce probabilities, entropy, negative feature labels or game scores.
    const outcomes = [];
    for (let mask = 0; mask < 2 ** facets.length; mask++) {
      const responses = Object.fromEntries(facets.map((f, i) => [f.id, mask & (1 << i) ? 'avoid' : 'like']));
      const groups = pool.games.map(g => {
        const supported = known.get(g.appid);
        const positive = g.positive.some(e => e.question_id !== q.id) || supported.some(id => responses[id] === 'like');
        const concerns = g.concerns.some(e => e.question_id !== q.id) || supported.some(id => responses[id] === 'avoid');
        return { appid: g.appid, group: evidenceGroup(positive, concerns) };
      });
      outcomes.push({ responses, groups });
    }
    const split = outcomes.find(outcome => comparisons.some(pair =>
      outcome.groups.find(g => g.appid === pair.appids[0]).group !==
        outcome.groups.find(g => g.appid === pair.appids[1]).group));
    const coveredIds = [...known].filter(([, ids]) => ids.length).map(([id]) => id);
    let blocked = null;
    if (!q.enabled_in_10game_mvp || this.coreCount < 3) blocked = '기본 3문항 이전 또는 비활성';
    else if (q.id === 'Q13' && this.rating('Q04_b') !== 'like') blocked = '전술 중심 선호 미확인';
    else if (q.id === 'Q07') {
      if (coveredIds.length < 2 || !['Q06_a', 'Q06_b'].some(id => this.rating(id) === 'like')) {
        blocked = '시너지 후보 둘 이상과 직접 확인한 빌드 선호 필요';
      }
    } else if (!comparisons.length) blocked = '서로 다른 항목의 긍정 근거를 가진 후보 쌍 부족';
    return {
      question_id: q.id, eligible: !blocked, blocked_reason: blocked, answered: this.answers.has(q.id),
      pool_mode: pool.mode, candidate_ids: pool.games.map(g => g.appid),
      facet_evidence: facetEvidence, covered_candidate_ids: coveredIds, comparison_pairs: comparisons,
      context_refinement: q.id === 'Q13' && this.rating('Q06_c') === 'like',
      all_like_preserves_groups: outcomes[0].groups.every(g =>
        pool.games.find(original => original.appid === g.appid).evidence_group === g.group),
      can_separate_groups: Boolean(split), split_example: split ?? null,
      note: '양쪽의 기록된 긍정 사례를 비교함. 미기록은 특징 부재가 아니며, 그룹 분리는 답변에 따라 달라져 보장하지 않음.',
    };
  }

  selectionDiagnostics() {
    const pool = this.comparisonPool();
    const alternatives = FOLLOWUP.map(id => this.followupDiagnostic(this.questions.get(id), pool));
    const eligible = alternatives.filter(d => d.eligible && !d.answered).sort((a, b) =>
      Number(b.can_separate_groups) - Number(a.can_separate_groups) ||
      b.comparison_pairs.length - a.comparison_pairs.length ||
      Number(b.context_refinement) - Number(a.context_refinement) ||
      b.covered_candidate_ids.length - a.covered_candidate_ids.length ||
      FOLLOWUP.indexOf(a.question_id) - FOLLOWUP.indexOf(b.question_id));
    const selected = this.coreCount >= 3 && this.coreCount < this.budget ? eligible[0] : null;
    return { pool_mode: pool.mode, candidate_ids: pool.games.map(g => g.appid),
      selected_question_id: selected?.question_id ?? null,
      reason: selected ? (pool.mode === 'insufficient_exploration' ? '긍정 후보가 없어 정보 부족 게임의 확인된 경험을 추가 탐색. ' : '') +
        '그룹 구별 가능한 응답 유무 → 서로 다른 긍정 사례의 후보 쌍 수 → 유닛 구성 후 전술 세분 → 확인된 후보 범위 → 기존 우선순위 순으로 선택'
        : this.coreCount >= this.budget ? '기본 질문 예산 도달' : '조건에 맞는 추가 비교 질문 없음',
      alternatives,
    };
  }

  question(id) {
    const q = this.questions.get(id);
    required(q && this.eligible(q), `노출 조건 불충족/비활성 질문: ${id}`);
    return { ...structuredClone(q), facets: structuredClone(this.visibleFacets(q)),
      selection_diagnostic: FOLLOWUP.includes(id) ? this.followupDiagnostic(q)
        : { question_id: id, reason: id === 'Q02-R' ? '최종 박자 후보의 조작 적합성 미확인' : '범용 시작 질문 순서' } };
  }

  nextQuestion({ finish = false } = {}) {
    if (!finish && this.coreCount < this.budget) {
      for (const id of START) {
        const q = this.questions.get(id);
        if (!this.answers.has(id) && this.eligible(q)) return this.question(id);
      }
      const diagnosis = this.selectionDiagnostics();
      if (diagnosis.selected_question_id) {
        return { ...this.question(diagnosis.selected_question_id), selection_reason: diagnosis.reason };
      }
    }
    if (!this.answers.has('Q02-R') && this.eligible(this.questions.get('Q02-R'))) {
      return this.question('Q02-R');
    }
    return null;
  }

  answer(id, value) {
    required(id === 'Q02-R' || this.answers.has(id) || this.coreCount < this.budget,
      '기본 질문 예산 초과: 기존 응답만 수정 가능');
    // Previously shown questions can be edited even if candidate ordering changed.
    const q = this.presented.get(id) ?? this.question(id);
    if (q.mode === 'independent_ratings') {
      required(value && typeof value === 'object' && !Array.isArray(value), `${id}: 항목별 응답 객체 필요`);
      const expected = q.facets.map(f => f.id);
      required(Object.keys(value).length === expected.length && expected.every(key => RATINGS.includes(value[key])),
        `${id}: 노출된 모든 항목에 like/avoid/neutral/unknown 필요; 숨겨진 항목은 응답 불가`);
    } else {
      required(q.mode === 'single_choice' && q.answer_codes.includes(value), `${id}: 지원하지 않는 응답`);
    }
    const isEdit = this.answers.has(id);
    const selection = FOLLOWUP.includes(id) ? this.selectionDiagnostics() : null;
    const before = this.results();
    // Full replacement, no accumulated score, and failed edits are atomic.
    this.presented.set(id, structuredClone(q));
    this.answers.set(id, structuredClone(value));
    const after = this.results();
    const changes = after.map(result => {
      const original = before.find(r => r.appid === result.appid);
      const difference = (left, right) => left.filter(e => !right.some(other => other.facet_id === e.facet_id)).map(e => e.facet_id);
      return { appid: result.appid, group_before: original.group, group_after: result.group,
        group_changed: original.group !== result.group,
        positive_added: difference(result.positive, original.positive), positive_removed: difference(original.positive, result.positive),
        concerns_added: difference(result.concerns, original.concerns), concerns_removed: difference(original.concerns, result.concerns),
        experience_categories_before: original.positive_families, experience_categories_after: result.positive_families,
      };
    });
    this.answerEffects.push({ question_id: id, changes });
    this.selectionHistory.push({ question_id: id, ...structuredClone(q.selection_diagnostic), is_edit: isEdit,
      reason: isEdit ? '기존 질문 재응답; 최초 노출 항목 유지' : selection ?
        (selection.selected_question_id === id ? selection.reason : '명시적으로 선택한 기존 질문; 노출 조건 충족')
        : q.selection_diagnostic.reason });
    return after;
  }

  // Explicit sparse answers imported from a file are not adaptive question events.
  // This path accepts every active bank question, independent of the 5-question
  // interactive trial. Missing facets stay missing; hidden survey facets are not
  // invented, but may be explicitly answered in an external response file.
  importAnswers(answers) {
    required(answers && typeof answers === 'object' && !Array.isArray(answers), '질문 응답 객체 필요');
    required(this.answers.size === 0, '빈 세션에만 질문 응답을 불러올 수 있습니다.');
    const pending = [];
    for (const [id, value] of Object.entries(answers)) {
      const q = this.questions.get(id);
      required(q?.enabled_in_10game_mvp && ['independent_ratings', 'single_choice'].includes(q.mode),
        `비활성/미지원 질문 응답: ${id}`);
      if (q.mode === 'independent_ratings') {
        required(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0,
          `${id}: 항목별 응답 객체 필요`);
        required(Object.entries(value).every(([facet, rating]) => q.facets.some(f => f.id === facet) && RATINGS.includes(rating)),
          `${id}: 알 수 없는 항목 또는 응답`);
      } else required(q.answer_codes.includes(value), `${id}: 지원하지 않는 응답`);
      pending.push([id, structuredClone(value), q]);
    }
    for (const [id, value, q] of pending) {
      this.answers.set(id, value);
      this.presented.set(id, { ...structuredClone(q), facets: q.mode === 'independent_ratings'
        ? structuredClone(q.facets.filter(f => Object.hasOwn(value, f.id))) : [] });
    }
  }

  snapshot() {
    return { bank_version: this.bank.metadata.version, budget: this.budget,
      mapping_revision: this.bank.metadata.mapping_revision ?? 'original',
      core_question_count: this.coreCount, answers: structuredClone(Object.fromEntries(this.answers)),
      results: this.results(), next_question_id: this.nextQuestion()?.id ?? null,
      selection_diagnostics: this.selectionDiagnostics(), selection_history: structuredClone(this.selectionHistory),
      answer_effects: structuredClone(this.answerEffects) };
  }
}

export function auditBank(bank) {
  validateBank(bank);
  return bank.metadata.games.map(game => {
    const mappings = bank.questions.filter(q => q.enabled_in_10game_mvp && q.mode === 'independent_ratings')
      .flatMap(q => q.facets.filter(f => f.supported_examples.some(e => e.appid === game.appid)).map(f => f.id));
    const scopePendingCount = bank.questions.filter(q => q.enabled_in_10game_mvp && q.mode === 'independent_ratings')
      .flatMap(q => q.facets).reduce((count, f) => count +
      f.supported_examples.filter(e => e.appid === game.appid && scopePending(e)).length, 0);
    const examples = bank.questions.filter(q => q.enabled_in_10game_mvp && q.mode === 'independent_ratings')
      .flatMap(q => q.facets).flatMap(f => f.supported_examples.filter(e => e.appid === game.appid));
    const sourceStatusCounts = Object.fromEntries(['confirmed', 'partial', 'unknown'].map(status =>
      [status, examples.filter(e => e.source_status === status).length]));
    return { ...game, recorded_mapping_count: mappings.length, source_status_counts: sourceStatusCounts,
      scope_pending_count: scopePendingCount,
      opening_signature: mappings.filter(id => /^(Q04|Q01|Q02)_/.test(id)).sort(), facets: mappings };
  });
}
