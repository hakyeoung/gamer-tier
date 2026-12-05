import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ACTIONS, GrowthExperiment, loadExperimentInputs, runInteractive, saveReport, formatReport, reviewMappings, SCOPES } from '../experiments/q06-growth.mjs';
import { runDevEvaluation } from '../evaluate-dev.mjs';

// All scripted responses in this file are synthetic test inputs, never user observations.
const inputs = await loadExperimentInputs();
const create = (options = {}, data = inputs) => new GrowthExperiment(data, { ...options, responseSource: 'synthetic_test' });
function answerQuestion(experiment, rating = 'like') {
  const question = experiment.nextQuestion();
  assert.ok(question);
  experiment.presentQuestion(question.id);
  for (const facet of question.facets) experiment.answer(question.id, facet.id, rating);
  return question.id;
}
function prefix(experiment, rating = 'like') {
  for (const id of ['Q04', 'Q01', 'Q02', 'Q06']) assert.equal(answerQuestion(experiment, rating), id);
}
const gameAction = (report, appid, action) => report.mapping_review.find(game => game.appid === appid).actions.find(row => row.action === action);
async function cli(lines, options) {
  const experiment = create(options);
  let output = '';
  const report = await runInteractive(experiment, {
    input: Readable.from(lines.length ? [lines.join('\n') + '\n'] : []),
    output: new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } }),
  });
  return { report, output };
}

test('기존 Q06의 문구·항목은 그대로이며 like 응답을 새 성장 선호로 복사하지 않는다', () => {
  const experiment = create();
  prefix(experiment);
  const original = inputs.bank.questions.find(question => question.id === 'Q06');
  const report = experiment.snapshot();
  assert.deepEqual(report.question_presentations.find(question => question.id === 'Q06'), original);
  assert.ok(Object.values(report.responses.Q06).every(answer => answer.value === 'like'));
  assert.ok(Object.values(report.responses['Q06-G']).every(answer => answer.state === 'not_asked' && answer.value === null));
  assert.deepEqual(report.recommendation_evidence, []);
  assert.equal(report.comparison.improvement.status, 'not_evaluated');
});

test('질문·응답·기록에 대상과 국면을 저장하고 교체 항목은 노출·응답에서 제외한다', () => {
  const experiment = create({ scope: 'run-build' });
  prefix(experiment);
  const question = experiment.presentQuestion('Q06-G');
  assert.equal(question.facets.length, 3);
  assert.deepEqual(question.facets.map(facet => facet.id), ACTIONS.map(action => `Q06-G_${action.id}`));
  assert.match(question.prompt, /한 번의 도전/);
  assert.throws(() => experiment.answer('Q06-G', 'Q06-G_replace', 'like'));
  const report = experiment.snapshot();
  assert.equal(report.scope.unit, 'run');
  assert.equal(report.scope.persistence, 'current_run');
  assert.deepEqual(report.question_presentations.at(-1).scope, report.scope);
  assert.deepEqual(report.comparison.growth_direct.scope, report.scope);
});

test('세 행위에 서로 다른 독립 응답을 받으며 unknown을 미질문·응답 없음과 구별한다', () => {
  const experiment = create();
  prefix(experiment);
  assert.equal(experiment.snapshot().responses['Q06-G']['Q06-G_acquire'].state, 'not_asked');
  experiment.presentQuestion('Q06-G');
  assert.equal(experiment.snapshot().responses['Q06-G']['Q06-G_acquire'].state, 'unanswered');
  experiment.answer('Q06-G', 'Q06-G_acquire', 'unknown');
  experiment.answer('Q06-G', 'Q06-G_upgrade', 'neutral');
  experiment.answer('Q06-G', 'Q06-G_remove_refine', 'avoid');
  const report = experiment.snapshot();
  assert.deepEqual(Object.values(report.responses['Q06-G']).map(answer => [answer.state, answer.value]),
    [['answered', 'unknown'], ['answered', 'neutral'], ['answered', 'avoid']]);
  for (const answer of Object.values(report.responses['Q06-G'])) assert.deepEqual(answer.scope, report.scope);
  assert.equal(gameAction(report, 646570, 'acquire').recommendation_status, 'user_unknown');
  assert.equal(gameAction(report, 646570, 'upgrade').recommendation_status, 'user_neutral');
  assert.equal(report.comparison.growth_direct.status, 'complete');
});

test('기본 질문 다섯 개를 넘기지 않고 Q08에서 잃은 정보를 두 항목 모두 기록한다', () => {
  const experiment = create();
  prefix(experiment);
  assert.equal(answerQuestion(experiment), 'Q06-G');
  const report = experiment.snapshot();
  assert.equal(report.question_budget.consumed, 5);
  assert.equal(experiment.nextQuestion(), null);
  assert.throws(() => experiment.presentQuestion('Q08'));
  assert.equal(report.comparison.Q08_information.status, 'omitted_for_Q06-G');
  assert.deepEqual(report.comparison.Q08_information.lost_information.map(row => row.facet_id), ['Q08_a', 'Q08_b']);
  assert.ok(Object.values(report.responses.Q08).every(answer => answer.state === 'not_asked'));
});

test('baseline 경로는 같은 Q06 이후 Q08을 직접 묻고 성장 응답을 만들지 않는다', () => {
  const experiment = create({ fifth: 'baseline' });
  prefix(experiment);
  assert.equal(answerQuestion(experiment, 'neutral'), 'Q08');
  const report = experiment.snapshot();
  assert.equal(report.question_budget.consumed, 5);
  assert.equal(report.comparison.growth_direct.status, 'not_asked');
  assert.equal(report.responses.Q08.Q08_b.value, 'neutral');
  assert.match(formatReport(report), /Q08_b: 상관없어요 \(neutral\)/);
  assert.deepEqual(report.comparison.Q08_information.lost_information, []);
});

test('Q06 미완료 또는 같은 범위의 둘 이상의 게임·행위 기록이 없으면 성장 질문을 생략한다', () => {
  const early = create();
  assert.equal(early.growthEligibility().eligible, false);
  assert.throws(() => early.presentQuestion('Q06-G'));
  for (const onlyAcquisition of [true, false]) {
    const limited = structuredClone(inputs);
    for (const game of limited.features.games) {
      if (onlyAcquisition) game.dimensions.D4.growth_operations = game.dimensions.D4.growth_operations.filter(row => row.action === 'acquire');
      else if (game.appid !== 646570) game.dimensions.D4.growth_operations = [];
    }
    const experiment = create({}, limited);
    prefix(experiment);
    assert.equal(experiment.growthEligibility().eligible, false);
    assert.equal(experiment.nextQuestion(), null);
    assert.equal(experiment.snapshot().question_budget.consumed, 4);
    assert.equal(experiment.snapshot().comparison.Q08_information.status, 'not_reached');
  }
});

test('카드 범위 답변을 무기 제거·캠페인 강화·잠수 장비 발전으로 옮기지 않는다', () => {
  const experiment = create();
  prefix(experiment);
  answerQuestion(experiment, 'avoid');
  const report = experiment.snapshot();
  assert.equal(gameAction(report, 646570, 'remove_refine').scope_status, 'scope_matched');
  assert.equal(gameAction(report, 1942280, 'remove_refine').feature_presence, 'confirmed');
  assert.equal(gameAction(report, 1942280, 'remove_refine').scope_status, 'scope_mismatch');
  assert.equal(gameAction(report, 262060, 'upgrade').scope_status, 'scope_mismatch');
  assert.equal(gameAction(report, 1868140, 'upgrade').scope_status, 'scope_mismatch');
  const broad = create({ scope: 'run-build' });
  prefix(broad); answerQuestion(broad);
  assert.equal(gameAction(broad.snapshot(), 262060, 'upgrade').scope_status, 'scope_mismatch');
});

test('여러 대상이 있는 기록에서도 질문 범위에 맞는 대상만 한정하고 unknown을 부재로 취급하지 않는다', () => {
  const experiment = create({ scope: 'run-build' });
  const report = experiment.snapshot();
  const weapon = gameAction(report, 590380, 'acquire').records[0];
  assert.deepEqual(weapon.matched_targets, ['weapon']);
  assert.deepEqual(weapon.excluded_targets, ['pilot']);
  for (const appid of [247080, 266510]) {
    for (const row of report.mapping_review.find(game => game.appid === appid).actions) {
      assert.equal(row.feature_presence, 'unknown');
      assert.equal(row.scope_status, 'feature_unknown');
      assert.equal(row.recommendation_use, 'withheld');
    }
  }
});

test('존재·선택 가능성이 확인돼도 필수성·빈도·비중이 불명확하면 like/avoid를 추천 근거로 쓰지 않는다', () => {
  for (const rating of ['like', 'avoid']) {
    const experiment = create();
    prefix(experiment); answerQuestion(experiment, rating);
    const report = experiment.snapshot();
    const removal = gameAction(report, 646570, 'remove_refine');
    assert.equal(removal.optional_choice.status, 'confirmed');
    assert.equal(removal.optional_choice.value, 'selectable_action');
    assert.equal(removal.recommendation_status, 'feature_present_recommendation_evidence_insufficient');
    for (const game of report.mapping_review) for (const action of game.actions) {
      assert.equal(action.necessity.status, 'unknown');
      assert.equal(action.frequency.status, 'unknown');
      assert.equal(action.importance.status, 'unknown');
      assert.equal(action.recommendation_use, 'withheld');
    }
    assert.deepEqual(report.recommendation_evidence, []);
  }
});

test('CLI는 실제 입력 스트림의 독립 응답을 받고 빈칸·잘못된 응답을 기본값으로 저장하지 않는다', async () => {
  const prefixAnswers = Array(10).fill('3');
  const { report, output } = await cli([...prefixAnswers, '', 'invalid', '1', '2', '4']);
  assert.equal(report.response_source, 'synthetic_test');
  assert.deepEqual(Object.values(report.responses['Q06-G']).map(answer => answer.value), ['like', 'avoid', 'unknown']);
  assert.match(output, /빈 입력은 답으로 저장하지 않습니다/);
  assert.match(output, /추천 근거로 사용하기에는 부족/);
  assert.match(output, /잃는 정보/);
  assert.equal(report.question_budget.consumed, 5);
});

test('CLI EOF/중단의 부분 응답을 보존하고 나머지를 unknown으로 채우지 않는다', async () => {
  const { report, output } = await cli([...Array(10).fill('1'), '2']);
  assert.equal(report.responses['Q06-G']['Q06-G_acquire'].value, 'avoid');
  assert.equal(report.responses['Q06-G']['Q06-G_upgrade'].state, 'unanswered');
  assert.equal(report.responses['Q06-G']['Q06-G_remove_refine'].value, null);
  assert.equal(report.comparison.growth_direct.status, 'incomplete');
  assert.match(output, /unanswered/);
  const quit = await cli([':quit']);
  assert.equal(quit.report.question_budget.consumed, 1);
  assert.equal(quit.report.responses.Q06.Q06_a.state, 'not_asked');
});

test('사용자 응답을 받기 전에는 미응답 상태만 출력하고 개선 결과를 만들지 않는다', async () => {
  const experiment = create();
  assert.equal(experiment.snapshot().collection_status, 'no_answers_received');
  assert.equal(experiment.snapshot().comparison.improvement.status, 'not_evaluated');
  const { report } = await cli([]);
  assert.equal(report.collection_status, 'no_answers_received');
  assert.ok(Object.values(report.responses['Q06-G']).every(answer => answer.state === 'not_asked'));
  assert.deepEqual(report.recommendation_evidence, []);
  assert.match(formatReport(report), /추천 개선: not_evaluated/);
});

test('JSON 반환 객체와 입력 특징·은행을 분리하고 개발용 10게임 범위를 지킨다', () => {
  const before = JSON.stringify(inputs);
  const experiment = create(); prefix(experiment);
  const returned = experiment.snapshot();
  returned.scope.targets.push('hero');
  returned.responses.Q06.Q06_a.value = 'avoid';
  assert.ok(!experiment.snapshot().scope.targets.includes('hero'));
  assert.equal(experiment.snapshot().responses.Q06.Q06_a.value, 'like');
  assert.equal(JSON.stringify(inputs), before);
  const invalid = structuredClone(inputs); invalid.features.games[0].appid = 123;
  assert.throws(() => create({}, invalid));
  assert.throws(() => create({ scope: 'campaign' }));
});

test('응답 JSON은 명시한 경우에만 저장하고 기존 파일이나 지정 밖 경로를 덮어쓰지 않는다', async () => {
  const base = path.resolve(tmpdir());
  const directory = await mkdtemp(path.join(base, 'q06-growth-test-'));
  const url = pathToFileURL(directory + path.sep);
  try {
    const report = create().snapshot();
    const saved = await saveReport(report, 'test-only.json', url);
    assert.deepEqual(JSON.parse(await readFile(saved, 'utf8')), report);
    await assert.rejects(saveReport(report, 'test-only.json', url), /EEXIST/);
    for (const bad of ['../old.json', 'C:\\old.json', 'folder/test.json', '']) await assert.rejects(saveReport(report, bad, url));
    await assert.rejects(saveReport(report, 'test-only.json'), /자동 테스트 응답/);
  } finally {
    assert.equal(path.dirname(path.resolve(directory)), base);
    assert.ok(path.basename(directory).startsWith('q06-growth-test-'));
    await rm(directory, { recursive: true, force: true });
  }
});

test('저장된 카드 범위 응답을 다른 범위로 해석하려 하면 범위 불일치 상태로 보류한다', () => {
  const experiment = create(); prefix(experiment); answerQuestion(experiment, 'avoid');
  const report = experiment.snapshot();
  const broadened = reviewMappings(inputs.features, SCOPES['run-build'], report.responses['Q06-G']);
  for (const game of broadened) for (const action of game.actions) {
    assert.equal(action.response_scope_status, 'response_scope_mismatch');
    assert.equal(action.recommendation_status, 'response_scope_mismatch');
    assert.equal(action.recommendation_use, 'withheld');
  }
});

test('실험 모듈이 정식 추천 경로로 역수입되지 않고 실험 응답이 현재 평가를 바꾸지 않는다', async () => {
  const before = await runDevEvaluation();
  const experiment = create(); prefix(experiment); answerQuestion(experiment, 'avoid');
  assert.deepEqual(await runDevEvaluation(), before);
  for (const filename of ['engine.mjs', 'policy.mjs', 'cli.mjs', 'comparison.mjs', 'evaluate-dev.mjs']) {
    const source = await readFile(new URL(`../${filename}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /q06-growth|Q06-G|q06-g-results/);
  }
  assert.equal(inputs.bank.questions.some(question => question.id === 'Q06-G'), false);
});
