import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadBank, Session } from '../engine.mjs';
import { playScenario } from '../scenarios.mjs';
import { summarizeCandidates } from '../comparison.mjs';
import { evaluateSnapshot } from '../evaluation.mjs';
import { replayActual, runDevEvaluation } from '../evaluate-dev.mjs';

const bank = await loadBank();
const actual = replayActual(bank);
const feedback = JSON.parse(await readFile(new URL('../evaluation-dev-labels.json', import.meta.url), 'utf8'));
const evaluate = (labels = feedback) => evaluateSnapshot(bank, actual.snapshot, actual.summaries, labels);

test('actual 기존 시나리오·적응 경로·추천 전체를 그대로 재사용한다', () => {
  const session = new Session(bank);
  assert.deepEqual(actual.snapshot, playScenario(session, 'actual'));
  assert.deepEqual(actual.summaries, summarizeCandidates(session));
  assert.deepEqual(actual.snapshot.selection_history.map(h => h.question_id), ['Q04', 'Q01', 'Q02', 'Q06', 'Q08']);
  assert.equal(actual.snapshot.core_question_count, 5);
  assert.equal(actual.snapshot.next_question_id, null);
});

test('선호 2·상대 비선호 1을 주 평가하고 경험 제한 Balatro와 미지의 6개를 분리한다', () => {
  const report = evaluate();
  assert.deepEqual(report.coverage, {
    total_games: 10, reported_preference_games: 4, primary_games: 3, provisional_games: 1,
    excluded_unknown_games: 6, by_preference: { deferred: 6, less_preferred: 2, preferred: 2 },
  });
  assert.equal(report.games.find(g => g.appid === 2379780).label.experience, 'limited');
  const excludedIds = report.games.filter(g => g.label.preference === 'deferred').map(g => g.appid);
  assert.equal(excludedIds.length, 6);
  assert.ok(report.pairs.every(p => !excludedIds.includes(p.preferred_appid) && !excludedIds.includes(p.less_preferred_appid)));
  assert.deepEqual(report.cross_tab.primary, { preferred: { positive_only: 2 }, less_preferred: { positive_only: 1 } });
});

test('같은 positive_only의 2쌍을 미구별로 기록하고 다른 근거 기록을 성공으로 바꾸지 않는다', () => {
  const report = evaluate();
  for (const stratum of ['primary', 'provisional']) assert.deepEqual(report.pair_summary[stratum], {
    status: 'observed', pair_count: 2, different_group_pairs: 0,
    different_evidence_record_pairs: 2, unseparated_same_positive_only_pairs: 2,
  });
  for (const pair of report.pairs) {
    assert.equal(pair.actual_preference_explanation, '미평가');
    assert.equal(pair.cause, '원인 미확정');
  }
  const pair = report.pairs.find(p => p.preferred_appid === 250900 && p.less_preferred_appid === 646570);
  assert.deepEqual(pair.common_positive_facets, ['Q06_b']);
  assert.equal(report.games.find(g => g.appid === 646570).alignment, 'less_preferred_in_positive_only');
});

test('라벨을 바꾸거나 삭제해도 원래 추천·응답·선택 기록과 입력 객체를 변경하지 않는다', () => {
  const original = structuredClone({ bank, actual, feedback });
  const swapped = structuredClone(feedback);
  for (const label of swapped.games) label.preference = label.preference === 'preferred' ? 'less_preferred' : 'preferred';
  const changed = evaluate(swapped), base = evaluate();
  assert.notDeepEqual(changed.cross_tab, base.cross_tab);
  assert.deepEqual(changed.games.map(g => g.recommendation), actual.snapshot.results);
  assert.deepEqual(evaluate({ ...feedback, games: [] }).games.map(g => g.recommendation), actual.snapshot.results);
  changed.games[0].recommendation.group = 'test_mutation';
  changed.games[0].evidence_reviews[0].source_dimensions.push('test_mutation');
  assert.deepEqual({ bank, actual, feedback }, original);
});

test('비교 대상이 없으면 0% 대신 평가 불가로 남긴다', () => {
  const report = evaluate({ ...feedback, games: [] });
  assert.equal(report.coverage.excluded_unknown_games, 10);
  assert.equal(report.pairs.length, 0);
  assert.equal(report.pair_summary.primary.status, 'not_evaluable');
  assert.equal(report.pair_summary.provisional.status, 'not_evaluable');
});

test('그룹 차이가 생겨도 순위·정답으로 바꾸지 않고 추가 검토로 표시한다', () => {
  const session = new Session(bank);
  playScenario(session, 'actual');
  session.answer('Q06', { Q06_a: 'avoid', Q06_b: 'like', Q06_c: 'like' });
  const report = evaluateSnapshot(bank, session.snapshot(), summarizeCandidates(session), feedback);
  assert.equal(report.pair_summary.primary.different_group_pairs, 2);
  assert.ok(report.pairs.every(p => p.status === 'different_groups_requires_review'));
  assert.ok(report.games.every(g => g.recommendation.rank === null));
});

test('특징 기록·일반 응답·실제 만족도 검토를 분리하고 변경된 출처와 응답을 탐지한다', () => {
  const report = evaluate();
  assert.equal(report.evidence_audit.emitted_records, 40);
  assert.equal(report.evidence_audit.mapping_record_failures, 0);
  assert.equal(report.evidence_audit.general_preference_failures, 0);
  assert.deepEqual(report.evidence_audit.source_status_counts, { confirmed: 20, partial: 20 });
  for (const row of report.games.flatMap(g => g.evidence_reviews)) {
    assert.equal(row.feature_semantics.status, '미평가');
    assert.equal(row.satisfaction_explanation.status, '미평가');
    assert.equal(row.satisfaction_explanation.relation, null);
  }
  const tampered = structuredClone(actual.snapshot);
  tampered.results[0].positive[0].source_status = 'unknown';
  tampered.answers[tampered.results[0].positive[1].question_id][tampered.results[0].positive[1].facet_id] = 'avoid';
  const bad = evaluateSnapshot(bank, tampered, actual.summaries, feedback);
  assert.equal(bad.evidence_audit.mapping_record_failures, 1);
  // The edited Q02_a answer is shared by five emitted game records.
  assert.equal(bad.evidence_audit.general_preference_failures, 5);
});

test('정보 프로필은 neutral·unknown·미질문·미노출·특징 미확인을 분리하고 감점하지 않는다', () => {
  const session = new Session(bank);
  playScenario(session, 'brain');
  session.answer('Q08', { Q08_a: 'unknown', Q08_b: 'neutral' });
  session.answer('Q09', { Q09_a: 'unknown', Q09_b: 'neutral' });
  const report = evaluateSnapshot(bank, session.snapshot(), summarizeCandidates(session), feedback);
  const itb = report.games.find(g => g.appid === 590380).information;
  assert.ok(itb.known_not_presented.includes('Q09_c'));
  assert.ok(itb.known_user_unknown.includes('Q08_a'));
  assert.ok(itb.known_not_asked.includes('Q06_c'));
  const dd = report.games.find(g => g.appid === 262060).information;
  assert.ok(dd.known_neutral.includes('Q08_b'));
  for (const game of report.games) {
    const info = game.information;
    const partition = ['known_directional', 'known_neutral', 'known_user_unknown', 'known_not_asked',
      'known_not_presented', 'feature_or_scope_unconfirmed'].flatMap(key => info[key]);
    assert.equal(partition.length, info.active_facet_count);
    assert.equal(new Set(partition).size, partition.length);
    assert.equal(info.overall_information_sufficiency, '미평가');
    assert.equal(game.recommendation.rank, null);
  }
});

test('진단 라벨의 중복·범위 위반·제한 경험의 주 평가 편입을 거부한다', () => {
  for (const mutate of [
    data => data.games.push(structuredClone(data.games[0])),
    data => { data.games[0].appid = 123; },
    data => { data.games[3].comparison_scope = 'primary'; },
    data => { data.games[0].preference = 'deferred'; },
    data => { data.games[0].strength = 10; },
    data => { data.independent_test_set = true; },
  ]) {
    const invalid = structuredClone(feedback); mutate(invalid);
    assert.throws(() => evaluate(invalid), /라벨|선호/);
  }
});

test('같은 입력의 JSON은 결정론적이며 CLI 출력은 재현 기록과 라벨 이후 평가를 포함한다', async () => {
  const first = await runDevEvaluation(), second = await runDevEvaluation();
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  const cli = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('../evaluate-dev.mjs', import.meta.url))],
    { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 }));
  assert.deepEqual(cli, first);
  assert.deepEqual(cli.reproduction, actual.snapshot);
  assert.equal(cli.input_sha256['evaluation-dev-labels.json'].length, 64);
});

test('추천 경로에 평가 모듈·라벨 역의존성을 추가하지 않는다', async () => {
  for (const file of ['engine.mjs', 'policy.mjs', 'scenarios.mjs', 'comparison.mjs', 'cli.mjs']) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /evaluation(?:-dev-labels)?\.(?:mjs|json)|evaluate-dev\.mjs/);
  }
});
