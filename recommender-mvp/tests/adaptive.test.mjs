import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadBank, Session } from '../engine.mjs';
import { SCENARIOS, playScenario } from '../scenarios.mjs';
import { recommendGames, loadRecommendationFeatures, GAP_CATEGORIES, importRecommendationAnswers,
  coreExperienceQuestion, formatCoreExperienceQuestion } from '../recommendation.mjs';
import { AdaptiveQuestions } from '../question-planner.mjs';
import { runInteractive } from '../cli.mjs';

const bank = await loadBank(), features = loadRecommendationFeatures(bank);
const actual = (source = bank) => { const session = new Session(source); playScenario(session, 'actual'); return session; };
const make = options => new AdaptiveQuestions(actual(), options);
const game = (report, appid) => report.games.find(game => game.appid === appid);
const cliOptions = { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', windowsHide: true, maxBuffer: 6 * 1024 * 1024 };
async function interactive(session, input, options = {}) {
  let output = '';
  const sink = new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } });
  const snapshot = await runInteractive(session, Readable.from([input]), sink, { adaptive: true, ...options });
  return { output, snapshot };
}
function printedJSON(output) {
  const start = output.indexOf('{\n  "bank_version"');
  assert.ok(start >= 0);
  return JSON.parse(output.slice(start, output.indexOf('\n}\n', start) + 2));
}

test('부족 계약은 여섯 종류·책임 주체·질문 대상을 구분하고 기존 blocking을 보존한다', () => {
  const reports = [recommendGames(new Session(bank)), recommendGames(actual())];
  const gaps = reports.flatMap(report => report.games.flatMap(game => game.missing));
  assert.deepEqual([...new Set(gaps.map(gap => gap.remediation.category))].sort(), Object.keys(GAP_CATEGORIES).sort());
  for (const gap of gaps) {
    const fix = gap.remediation;
    assert.equal(fix.owner, GAP_CATEGORIES[fix.category]);
    assert.equal(fix.question_resolvable, fix.owner === 'user');
    if (fix.owner === 'user') assert.ok(fix.target.kind);
    if (fix.category === 'control_time_preference') assert.ok(fix.target.question_id);
    if (fix.category === 'core_experience_preference') assert.ok(fix.target.evidence_ref);
    if (fix.category === 'unsupported_judgment') assert.equal(gap.blocking_worth_replaying, true);
  }
  assert.deepEqual(reports[1].status_counts, { supported: 0, caution: 0, insufficient: 9, conflict: 1 });
});

test('적응형도 기존 5개 기본 경로를 재사용하고 종료 뒤에는 주요 활동 질문으로 이어진다', () => {
  const session = new Session(bank), planner = new AdaptiveQuestions(session);
  for (const [id, answer] of SCENARIOS.actual) {
    const next = planner.plan().next_question;
    assert.equal(next.kind, 'bank');
    assert.equal(next.question.id, id);
    planner.answerBank(next.question, answer);
  }
  assert.equal(session.nextQuestion(), null);
  assert.equal(planner.plan().survey_budget_reached, true);
  assert.equal(planner.plan().questions_presented, 5);
  assert.equal(planner.plan().next_question.kind, 'core_experience');
  assert.equal(planner.plan().stop_reason, null);
});

test('actual 뒤에는 판단 준비가 된 세 게임만 질문하며 mixed 후보도 포함한다', () => {
  const planner = make(), plan = planner.plan();
  assert.deepEqual(plan.candidates.map(task => task.question.appid), [1942280, 590380, 262060]);
  assert.equal(planner.session.results().find(game => game.appid === plan.next_question.question.appid).group, 'mixed');
  assert.equal(plan.deferred.filter(entry => entry.reason === 'non_user_blockers').length, 6);
  assert.ok(plan.deferred.some(entry => entry.reason === 'known_conflict'));
  assert.ok(plan.candidates.every(task => task.resolves.includes('core_preference')));
});

test('추가 직접 like는 세 core_preference만 해소하고 우려·객관적 보류·반복 판단을 유지한다', () => {
  const planner = make(), before = planner.session.snapshot(), facts = structuredClone(planner.features);
  while (planner.plan().next_question) {
    const task = planner.plan().next_question;
    assert.equal(task.kind, 'core_experience');
    planner.answerCore(task.question, 'like');
  }
  const report = planner.report();
  assert.deepEqual(report.status_counts, { supported: 2, caution: 1, insufficient: 6, conflict: 1 });
  assert.deepEqual(planner.session.snapshot(), before); // Ordinary answers/legacy selection stay unchanged.
  assert.deepEqual(planner.features, facts);
  assert.ok(report.games.every(game => game.worth_replaying.result === 'unknown'));
  const resolved = planner.history.flatMap(event => event.resolved_blockers ?? []);
  assert.equal(resolved.length, 3);
  assert.ok(resolved.every(gap => gap.id === 'core_preference'));
  assert.equal(planner.plan().questions_presented, 8);
  assert.equal(planner.plan().stop_reason.code, 'data_review_required');
  assert.ok(game(report, 1942280).concerns.some(entry => entry.facet_id === 'Q01_b'));
});

test('긍정 답을 요구하지 않음: 회피도 판정을 구체화하고 해당 게임 범위를 벗어나지 않는다', () => {
  const planner = make(), first = planner.plan().next_question.question, before = planner.report();
  planner.answerCore(first, 'avoid');
  assert.equal(game(planner.report(), first.appid).status, 'conflict');
  for (const other of before.games.filter(game => game.appid !== first.appid)) {
    assert.deepEqual(game(planner.report(), other.appid), other);
  }
  assert.equal(planner.session.coreExperienceAnswers.size, 1);
  assert.equal(planner.plan().next_question.question.appid, 590380);
});

test('unknown·neutral은 보류를 유지하지만 자동으로 반복하지 않는다', () => {
  for (const response of ['unknown', 'neutral']) {
    const planner = make(), question = planner.plan().next_question.question;
    planner.answerCore(question, response);
    const result = game(planner.report(), question.appid);
    assert.equal(result.status, 'insufficient');
    assert.equal(result.missing.find(gap => gap.id === 'core_preference').knowledge, response);
    assert.ok(!planner.plan().candidates.some(task => task.question.appid === question.appid));
    assert.equal(planner.history.at(-1).resolved_blockers.length, 0);
    assert.ok(planner.plan().deferred.some(entry => entry.appid === question.appid && entry.reason === 'already_presented_or_answered'));
  }
});

test('주요 활동 수정은 같은 범위에 덮어쓰며 총 질문 수를 늘리지 않고 blocking도 다시 생길 수 있다', () => {
  const planner = make(), question = planner.plan().next_question.question;
  planner.answerCore(question, 'like');
  planner.answerCore(question, 'unknown', 'manual');
  assert.equal(planner.plan().questions_presented, 6);
  assert.equal(planner.history.at(-1).is_edit, true);
  assert.ok(planner.history.at(-1).added_blockers.some(gap => gap.id === 'core_preference'));
  assert.equal(game(planner.report(), question.appid).status, 'insufficient');
  planner.answerCore(question, 'avoid', 'manual');
  assert.equal(game(planner.report(), question.appid).status, 'conflict');
  assert.equal(planner.session.coreExperienceAnswers.size, 1);
});

test('일반 응답 수정도 반영하지만 전체 주요 활동 선호를 생성하지 않는다', () => {
  const planner = make(), q = planner.session.presented.get('Q01');
  planner.answerBank(q, { Q01_a: 'like', Q01_b: 'like' });
  assert.equal(planner.session.coreExperienceAnswers?.size ?? 0, 0);
  assert.equal(game(planner.report(), 1942280).status, 'insufficient');
  planner.answerCore(planner.plan().next_question.question, 'like');
  assert.equal(game(planner.report(), 1942280).status, 'supported');
  planner.answerBank(q, { Q01_a: 'like', Q01_b: 'avoid' });
  assert.equal(game(planner.report(), 1942280).status, 'caution');
  assert.equal(planner.plan().questions_presented, 6);
});

test('가져온 주요 활동 unknown 응답도 다시 자동 질문하지 않으며 이전 응답을 상한에 포함한다', () => {
  const session = new Session(bank);
  importRecommendationAnswers(session, { questions: Object.fromEntries(SCENARIOS.actual), core_experiences: {
    '1942280': { response: 'unknown', evidence_ref: 'v09_1942280_D3' },
  } });
  const planner = new AdaptiveQuestions(session);
  assert.equal(planner.plan().questions_presented, 6);
  assert.equal(planner.plan().next_question.question.appid, 590380);
  assert.equal(planner.snapshot().initial_answered_question_count, 6);
  assert.equal(planner.history.length, 0); // Imported answers do not fabricate interaction events.
});

test('질문 취소는 자동 중복을 막고 응답은 만들지 않는다. 명시적 재응답은 가능하다', () => {
  const planner = make(), task = planner.plan().next_question;
  planner.present(task); planner.cancel(task);
  assert.equal(planner.session.coreExperienceAnswers?.size ?? 0, 0);
  assert.equal(planner.plan().questions_presented, 6);
  assert.notEqual(planner.plan().next_question.key, task.key);
  planner.answerCore(task.question, 'like', 'manual');
  assert.equal(planner.plan().questions_presented, 6);
  assert.equal(game(planner.report(), task.question.appid).status, 'caution');
});

test('총 상한은 기본·박자·주요 활동을 합산하고 신규 수동 질문도 제한하지만 기존 응답 수정은 허용한다', () => {
  const planner = make({ maxQuestions: 6 }), question = planner.plan().next_question.question;
  planner.answerCore(question, 'like');
  assert.equal(planner.plan().next_question, null);
  assert.equal(planner.plan().stop_reason.code, 'total_question_limit');
  assert.throws(() => planner.answerCore(coreExperienceQuestion(planner.session, 590380), 'like'), /총 질문 상한/);
  planner.answerCore(question, 'avoid', 'manual');
  assert.equal(planner.plan().questions_presented, 6);
  const lower = make({ maxQuestions: 4 });
  assert.equal(lower.plan().next_question, null);
  assert.equal(lower.plan().questions_presented, 5);
  assert.equal(lower.plan().stop_reason.code, 'total_question_limit');
  for (const invalid of [0, -1, 1.5, NaN]) assert.throws(() => make({ maxQuestions: invalid }), /양의 정수/);
});

test('박자 관문도 총 질문에 포함하며 상한과 질문 소진이 겹치면 실제 소진 이유를 보존한다', () => {
  const session = new Session(bank, { budget: 3 });
  playScenario(session, 'rhythm');
  const withGate = new AdaptiveQuestions(session, { maxQuestions: 4 });
  assert.equal(withGate.plan().questions_presented, 4);
  assert.equal(withGate.plan().stop_reason.code, 'total_question_limit');
  const exhausted = make({ maxQuestions: 8 });
  for (let index = 0; index < 3; index++) exhausted.answerCore(exhausted.plan().next_question.question, 'like');
  assert.equal(exhausted.plan().questions_presented, 8);
  assert.equal(exhausted.plan().stop_reason.code, 'data_review_required');
});

test('계약의 종류를 사용하므로 설명 문구나 부족 ID를 파싱해 질문을 정하지 않는다', () => {
  const planner = make(), expected = planner.plan().next_question.key, report = planner.report();
  for (const game of report.games) for (const gap of game.missing) {
    gap.text = '설명 문구 변경';
    if (gap.remediation.category === 'core_experience_preference') gap.id = 'opaque-gap-id';
  }
  planner.report = () => structuredClone(report);
  assert.equal(planner.plan().next_question.key, expected);
  assert.deepEqual(planner.plan().next_question.resolves, ['opaque-gap-id']);
});

test('객관적 특징·매핑 범위가 부족한 게임은 질문으로 해결되는 대상으로 분류하지 않는다', () => {
  const data = structuredClone(features);
  data.games.find(game => game.appid === 590380).dimensions.D2.status = 'partial';
  const planner = make({ features: data });
  assert.ok(!planner.plan().candidates.some(task => task.question.appid === 590380));
  assert.equal(game(planner.report(), 590380).missing.find(gap => gap.id === 'core_D2').remediation.category, 'objective_feature');
  const copy = structuredClone(bank);
  copy.questions.find(q => q.id === 'Q01').facets.find(f => f.id === 'Q01_b')
    .supported_examples.find(e => e.appid === 1942280).scope_or_note += ' DLC 범위 확인 필요';
  const mapped = new AdaptiveQuestions(actual(copy));
  assert.ok(!mapped.plan().candidates.some(task => task.question.appid === 1942280));
  assert.equal(game(mapped.report(), 1942280).missing.find(gap => gap.id === 'feature_Q01_b').remediation.category, 'mapping_scope_review');
});

test('게임 정체성 대신 현재 blocking과 은행 순서로 선택하며 긍정 기록 수는 사용하지 않는다', () => {
  const normal = make(), copy = structuredClone(bank);
  copy.metadata.games.reverse();
  const reversed = new AdaptiveQuestions(actual(copy));
  assert.notEqual(reversed.plan().next_question.question.appid, normal.plan().next_question.question.appid);
  assert.deepEqual(reversed.plan().candidates.map(task => task.question.appid), normal.plan().candidates.map(task => task.question.appid).reverse());
  const session = actual(), original = session.results.bind(session);
  session.results = () => original().map(game => ({ ...game, positive: [...game.positive, ...game.positive] }));
  assert.deepEqual(new AdaptiveQuestions(session).plan(), normal.plan());
});

test('질문 표시는 예상 선호와 확인된 활동을 설명하고 내부 분류·상태·게임 지식을 요구하지 않는다', () => {
  const planner = make();
  for (const task of planner.plan().candidates) {
    const before = structuredClone(task.question), text = formatCoreExperienceQuestion(task.question);
    assert.match(text, /예상 선호/);
    assert.match(text, /실제 플레이 경험을 묻는 질문은 아닙니다/);
    assert.doesNotMatch(text, /\bD[123]\b|\bconfirmed\b|\bpartial\b|source_status|evidence_ref/);
    assert.ok(!text.includes(task.question.name));
    assert.deepEqual(task.question, before);
    assert.equal(task.question.context.length, 3);
  }
  const text = formatCoreExperienceQuestion(planner.plan().next_question.question);
  assert.match(text, /상점/);
  assert.doesNotMatch(text, /시간 제한이 없|시간 압박이 없/);
});

test('질문 계획·JSON은 결정론적이며 반환 객체 수정은 세션·근거·이력에 영향을 주지 않는다', () => {
  const a = make(), b = make(), original = a.session.snapshot(), facts = structuredClone(features);
  assert.deepEqual(a.plan(), a.plan());
  assert.deepEqual(a.snapshot(), b.snapshot());
  assert.deepEqual(a.session.snapshot(), original);
  a.answerCore(a.plan().next_question.question, 'like');
  const saved = a.snapshot();
  saved.history[0].key = 'changed';
  saved.next_question.question.context[0].description = 'changed';
  assert.notDeepEqual(a.snapshot(), saved);
  assert.deepEqual(features, facts);
});

test('CLI actual 재현: 자동 질문 세 개·:json·:compare가 함께 동작하고 자연 소진 이유를 표시한다', () => {
  const result = spawnSync(process.execPath, ['recommender-mvp/cli.mjs', '--scenario', 'actual', '--adaptive'],
    { ...cliOptions, input: '1\n:compare 250900 646570\n\n1\n\n1\n:json\n\n' });
  assert.equal(result.status, 0, result.stderr);
  const json = printedJSON(result.stdout);
  assert.equal(json.adaptive.questions_presented, 8);
  assert.equal(json.adaptive.stop_reason.code, 'data_review_required');
  assert.equal(json.comparison.left.appid, 250900);
  assert.deepEqual(json.recommendations.status_counts, { supported: 2, caution: 1, insufficient: 6, conflict: 1 });
  assert.equal((result.stdout.match(/\n주요 활동의 예상 선호/g) ?? []).length, 3);
  assert.match(result.stdout, /질문 종료:.*자료 확인/);
});

test('대화형 unknown·응답 수정·수동 :assess는 자동 경로와 같은 저장소·상한을 사용한다', async () => {
  const result = await interactive(actual(), '4\n:assess 1942280\n1\n:edit Q01\n1\n1\n:json\n:quit\n');
  const during = printedJSON(result.output);
  assert.equal(during.recommendations.core_experience_answers['1942280'].response, 'like');
  assert.equal(game(during.recommendations, 1942280).status, 'supported');
  assert.equal(during.adaptive.questions_presented, 6);
  assert.equal(during.adaptive.next_question.question.appid, 590380);
  assert.equal(result.snapshot.adaptive.stop_reason.code, 'user_stopped');
  assert.ok(result.snapshot.adaptive.history.some(event => event.is_edit && event.origin === 'manual'));
});

test('CLI 총 상한·사용자 종료·입력 종료·불완전 응답은 서로 구분한다', async () => {
  const limited = await interactive(actual(), '1\n', { maxQuestions: 6 });
  assert.equal(limited.snapshot.adaptive.stop_reason.code, 'total_question_limit');
  assert.equal(limited.snapshot.adaptive.questions_presented, 6);
  const stopped = await interactive(actual(), ':done\n');
  assert.equal(stopped.snapshot.adaptive.stop_reason.code, 'user_stopped');
  assert.deepEqual(stopped.snapshot.recommendations.core_experience_answers, {});
  const ended = await interactive(actual(), '');
  assert.equal(ended.snapshot.adaptive.stop_reason.code, 'input_ended');
  assert.deepEqual(ended.snapshot.recommendations.core_experience_answers, {});
  const partial = await interactive(new Session(bank), '1\n');
  assert.equal(partial.snapshot.adaptive.stop_reason.code, 'input_ended');
  assert.deepEqual(partial.snapshot.answers, {});
  const manual = await interactive(actual(), ':assess 590380\n:json\n\n', { maxQuestions: 5 });
  assert.match(manual.output, /총 질문 상한/);
  assert.deepEqual(manual.snapshot.recommendations.core_experience_answers, {});
});

test('기존 기본 모드와 --answers·--json 형식을 유지하고 적응형 계획만 추가한다', () => {
  const cli = args => JSON.parse(execFileSync(process.execPath, ['recommender-mvp/cli.mjs', ...args], cliOptions));
  const legacy = cli(['--scenario', 'actual', '--json']);
  const adaptive = cli(['--scenario', 'actual', '--adaptive', '--json']);
  const { adaptive: plan, ...compatible } = adaptive;
  assert.deepEqual(compatible, legacy);
  assert.equal(plan.next_question.kind, 'core_experience');
  assert.equal(plan.questions_presented, 5);
  const file = cli(['--answers', 'recommender-mvp/examples/answers.synthetic.json', '--adaptive', '--json']);
  assert.equal(file.core_question_count, 6);
  assert.equal(file.adaptive.initial_answered_question_count, 10);
  assert.deepEqual(file.recommendations.recommended_appids, [590380]);
  const invalid = spawnSync(process.execPath, ['recommender-mvp/cli.mjs', '--max-questions', '8'], cliOptions);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /--adaptive/);
});

test('잘못된 주요 활동 응답은 질문 상태·사용자 응답을 변경하지 않는다', () => {
  const planner = make(), question = planner.plan().next_question.question, before = planner.snapshot();
  assert.throws(() => planner.answerCore(question, 'yes'));
  assert.throws(() => planner.answerCore({ ...question, evidence_ref: 'other_scope' }, 'like'));
  assert.deepEqual(planner.snapshot(), before);
  assert.equal(planner.session.coreExperienceAnswers?.size ?? 0, 0);
});
