import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable, Writable } from 'node:stream';
import { loadBank, Session } from '../engine.mjs';
import { loadRecommendationFeatures, recommendGames, coreExperienceQuestion } from '../recommendation.mjs';
import { loadExperienceQuestions, validateExperienceQuestions } from '../experience-questions.mjs';
import { initializeResponseProfile, importResponseProfile, exportResponseProfile } from '../response-profile.mjs';
import { AdaptiveQuestionsV2, preferenceMetrics } from '../question-planner-v2.mjs';
import { AdaptiveQuestions } from '../question-planner.mjs';
import { compareAdaptiveModes } from '../experiments/compare-adaptive-v2.mjs';
import { runInteractive } from '../cli.mjs';

const bank = await loadBank(), features = loadRecommendationFeatures(bank), registry = loadExperienceQuestions(bank);
const metadata = id => ({ id: `synthetic:${id}`, version: 1, kind: 'synthetic', source: { kind: 'synthetic_test' } });
const make = (id = 'test', options = {}) => new AdaptiveQuestionsV2(new Session(bank), { profile: metadata(id), ...options });
const q = (planner, id) => planner.resolve(planner.registry.questions.find(question => question.id === id));
const give = (planner, id, values) => planner.answerExperience(q(planner, id), values);
const orient = (planner, a, b) => give(planner, 'E_ORIENTATION', { Q04_a: a, Q04_b: b });
const game = (planner, appid) => planner.report().games.find(game => game.appid === appid);
const fixture = JSON.parse(readFileSync(new URL('../profiles/current-user-reported.json', import.meta.url), 'utf8'));
const cliOptions = { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 };
const cliJSON = args => JSON.parse(execFileSync(process.execPath, ['recommender-mvp/cli.mjs', ...args, '--json'], cliOptions));
const hash = path => createHash('sha256').update(readFileSync(new URL(path, import.meta.url))).digest('hex');
async function interact(planner, input) {
  let output = '';
  const sink = new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } });
  const snapshot = await runInteractive(planner.session, Readable.from([input]), sink,
    { adaptiveV2: true, maxQuestions: planner.maxQuestions,
      experienceVersion: planner.registry.schema_version === 'experience-questions/1' ? 1 : 2 });
  return { snapshot, output };
}
const extractJSON = output => {
  const start = output.indexOf('{\n  "bank_version"');
  return JSON.parse(output.slice(start, output.indexOf('\n}\n', start) + 2));
};

test('새 질문은 제한한 기존 경험과 검토된 범위만 연결하고 근거 상태를 승격하지 않는다', () => {
  const planner = make(), before = structuredClone(features), seen = new Set();
  for (const definition of registry.questions) {
    const resolved = planner.resolve(definition);
    assert.ok(resolved.bindings.length);
    assert.doesNotMatch(resolved.prompt, /\bD[1-6]\b|confirmed|source_status/);
    for (const target of resolved.targets) {
      assert.ok(['Q01', 'Q02', 'Q02-R', 'Q04', 'Q05', 'Q10', 'Q13'].includes(target.question_id));
      const key = `${target.question_id}/${target.facet_id}`;
      assert.ok(!seen.has(key)); seen.add(key);
    }
    for (const binding of resolved.bindings) {
      assert.ok(bank.metadata.games.some(game => game.appid === binding.appid));
      assert.ok(binding.source.startsWith('questions/roguelike_question_bank_v03.json#'));
      for (const dimension of binding.dimensions) assert.equal(dimension.status,
        features.games.find(game => game.appid === binding.appid).dimensions[dimension.dimension].status);
    }
  }
  assert.deepEqual(features, before);
});

test('경험 스키마는 잘못된 대상·중복 의미·후속 응답·버전을 거부한다', () => {
  for (const mutate of [
    data => { data.questions[0].version = 0; },
    data => { data.questions[1].targets[0].question_id = 'Q06'; },
    data => { data.questions[1].targets = structuredClone(data.questions[0].targets); },
    data => { data.questions[1].followups[0].ratings = ['yes']; },
    data => { data.questions[1].followups[0].facet_id = 'not_recorded'; },
    data => { data.questions[1].unused_code = 'never execute this'; },
  ]) { const copy = structuredClone(registry); mutate(copy); assert.throws(() => validateExperienceQuestions(copy, bank)); }
});

test('2차 계획과 응답은 기존 nextQuestion·selectionDiagnostics를 사용하지 않는다', () => {
  const planner = make();
  planner.session.nextQuestion = () => { throw new Error('legacy nextQuestion called'); };
  planner.session.selectionDiagnostics = () => { throw new Error('legacy selection called'); };
  assert.equal(planner.plan().next_question.question.id, 'E_ORIENTATION');
  orient(planner, 'like', 'avoid');
  assert.equal(planner.plan().next_question.question.id, 'E_REALTIME');
});

test('첫 응답 세 종류에서 다음 질문이 다르고 선택 이유에 실제 응답을 기록한다', () => {
  for (const [a, b, expected, parent] of [
    ['like', 'avoid', 'E_REALTIME', 'Q04_a'],
    ['avoid', 'like', 'E_TURN', 'Q04_b'],
    ['unknown', 'unknown', 'E_AUTO_MOVE', 'Q04_a'],
  ]) {
    const planner = make(expected);
    orient(planner, a, b);
    const next = planner.plan().next_question;
    assert.equal(next.question.id, expected);
    assert.equal(next.reason.rule, 'response_specific_followup');
    assert.ok(next.reason.matched_followups.some(condition => condition.facet_id === parent && condition.response === (parent === 'Q04_a' ? a : b)));
    assert.deepEqual(Object.keys(next.reason.response_outcomes), ['like', 'avoid', 'neutral', 'unknown']);
    planner.present(next);
    assert.deepEqual(planner.history.at(-1).selection_reason, next.reason);
  }
});

test('neutral은 회피가 아니며 같은 자동 공격 의미를 재질문하지 않는다', () => {
  const planner = make();
  orient(planner, 'like', 'neutral');
  give(planner, 'E_AUTO_MOVE', { Q01_b: 'neutral' });
  give(planner, 'E_REALTIME', { Q02_a: 'neutral' });
  planner.answerCore(coreExperienceQuestion(planner.session, 1942280), 'like');
  assert.equal(game(planner, 1942280).status, 'supported');
  assert.ok(!game(planner, 1942280).concerns.some(e => e.facet_id === 'Q01_b'));
  assert.ok(!planner.plan().candidates.some(task => task.question.id === 'E_AUTO_MOVE'));
});

test('회피를 중립으로 정정하면 해당 우려만 사라지고 원본·정정·질문 버전을 보존한다', () => {
  const planner = make();
  give(planner, 'E_AUTO_MOVE', { Q01_b: 'avoid' });
  give(planner, 'E_REALTIME', { Q02_a: 'avoid' });
  assert.ok(game(planner, 1942280).concerns.some(e => e.facet_id === 'Q01_b'));
  const count = planner.seen.size;
  give(planner, 'E_AUTO_MOVE', { Q01_b: 'neutral' });
  assert.equal(planner.seen.size, count);
  assert.ok(!game(planner, 1942280).concerns.some(e => e.facet_id === 'Q01_b'));
  assert.ok(game(planner, 1942280).concerns.some(e => e.facet_id === 'Q02_a'));
  const profile = exportResponseProfile(planner.session), correction = profile.history.at(-1);
  assert.equal(correction.kind, 'correction');
  assert.equal(correction.before.value, 'avoid');
  assert.equal(correction.after.value, 'neutral');
  assert.equal(correction.source.kind, 'synthetic_test');
  assert.match(correction.after.question_version, /E_AUTO_MOVE@1/);
  assert.ok(profile.profile.version > 1);
});

test('현재 직접 보고 프로필에는 두 항목만 있으며 역사 actual이나 다른 세션으로 채우지 않는다', () => {
  const session = new Session(bank);
  importResponseProfile(session, fixture);
  assert.deepEqual(Object.fromEntries(session.answers), { Q01: { Q01_b: 'neutral' }, Q08: { Q08_b: 'avoid' } });
  assert.equal(session.rating('Q01_a'), undefined);
  assert.equal(session.rating('Q08_a'), undefined);
  assert.equal(session.rating('Q02_b'), undefined);
  assert.deepEqual(Object.keys(session.responseProfile.entries).sort(), ['Q01/Q01_b', 'Q08/Q08_b']);
  assert.equal(session.responseProfile.kind, 'current_user');
  assert.equal(session.responseProfile.source.kind, 'user_report');
  assert.deepEqual(fixture.history, []); // No invented correction from a historical avoid.
  const result = recommendGames(session);
  const dd = result.games.find(game => game.appid === 262060);
  assert.ok(dd.concerns.some(entry => entry.facet_id === 'Q08_b' && entry.response_provenance.source.kind === 'user_report'));
  assert.ok(!result.games.find(game => game.appid === 1942280).concerns.some(entry => entry.facet_id === 'Q01_b'));
  assert.equal(dd.status, 'insufficient');
});

test('출처 없는 과거 응답은 unattributed이며 파일 이름이나 값으로 현재 사용자로 승격하지 않는다', () => {
  const session = new Session(bank);
  importResponseProfile(session, { questions: { Q01: { Q01_b: 'neutral' } } });
  assert.equal(session.responseProfile.kind, 'unattributed');
  assert.equal(session.responseProfile.entries['Q01/Q01_b'].source.kind, 'unattributed_legacy');
  assert.equal(session.answers.size, 1);
  const another = new Session(bank);
  importResponseProfile(another, { questions: { Q01: { Q01_b: 'neutral' } } });
  assert.equal(another.responseProfile.id, session.responseProfile.id);
});

test('실제 정정 입력은 user_correction 출처로 기록하며 이전 사용자 보고를 보존한다', () => {
  const session = new Session(bank); importResponseProfile(session, fixture);
  const planner = new AdaptiveQuestionsV2(session);
  give(planner, 'E_AUTO_MOVE', { Q01_b: 'avoid' });
  const event = exportResponseProfile(session).history.at(-1);
  assert.equal(event.before.source.kind, 'user_report');
  assert.equal(event.after.source.kind, 'user_correction');
  assert.equal(event.before.value, 'neutral');
  assert.equal(event.after.value, 'avoid');
  assert.equal(event.target, 'Q01/Q01_b');
});

test('정정 이력을 포함한 프로필을 내보내고 다시 읽어도 원본·범위·버전이 같다', () => {
  const planner = make();
  give(planner, 'E_AUTO_MOVE', { Q01_b: 'avoid' });
  give(planner, 'E_AUTO_MOVE', { Q01_b: 'neutral' });
  planner.answerCore(coreExperienceQuestion(planner.session, 1942280), 'unknown');
  const exported = exportResponseProfile(planner.session), copy = new Session(bank);
  importResponseProfile(copy, exported);
  assert.deepEqual(exportResponseProfile(copy), exported);
  assert.equal(new AdaptiveQuestionsV2(copy).plan().candidates.some(task => task.question.id === 'E_AUTO_MOVE'), false);
});

test('잘못된 프로필·출처·정정 이력은 원자적으로 거부한다', () => {
  const planner = make(); give(planner, 'E_AUTO_MOVE', { Q01_b: 'avoid' });
  const valid = exportResponseProfile(planner.session);
  for (const mutate of [
    data => { delete data.profile; },
    data => { data.profile.kind = 'current_user'; },
    data => { data.profile.version = 0; },
    data => { data.provenance['Q01/Q01_b'].value = 'neutral'; },
    data => { data.provenance['Q01/Q01_b'].question_version = 'experience-questions/1:E_TURN@1'; },
    data => { data.history[0].after.value = 'neutral'; },
    data => { data.history[0].after.scope_ref = 'different_scope'; },
  ]) {
    const copy = structuredClone(valid); mutate(copy);
    const session = new Session(bank);
    assert.throws(() => importResponseProfile(session, copy));
    assert.equal(session.answers.size, 0);
    assert.equal(session.responseProfile, undefined);
  }
});

test('같은 응답의 재확인은 값 정정으로 기록하지 않으며 최신 버전만 검증해 읽는다', () => {
  const session = new Session(bank); importResponseProfile(session, fixture);
  const planner = new AdaptiveQuestionsV2(session);
  give(planner, 'E_AUTO_MOVE', { Q01_b: 'neutral' });
  const last = session.responseProfile.history.at(-1);
  assert.equal(last.kind, 'confirmation');
  assert.equal(last.source.kind, 'direct_cli_input');
  assert.equal(last.before.value, last.after.value);
  const payload = exportResponseProfile(session);
  payload.provenance['Q01/Q01_b'].question_version = 'experience-questions/2:E_AUTO_MOVE@99';
  assert.throws(() => importResponseProfile(new Session(bank), payload), /질문 버전/);
});

test('버전 있는 프로필을 1차 적응형에서 사용해도 명시적 응답 수정의 출처가 뒤처지지 않는다', () => {
  const session = new Session(bank); importResponseProfile(session, fixture);
  const planner = new AdaptiveQuestions(session);
  planner.answerBank(session.presented.get('Q01'), { Q01_b: 'avoid' });
  planner.answerCore(coreExperienceQuestion(session, 262060), 'unknown', 'manual');
  const payload = exportResponseProfile(session), copy = new Session(bank);
  assert.equal(payload.provenance['Q01/Q01_b'].value, 'avoid');
  assert.equal(payload.history[0].kind, 'correction');
  importResponseProfile(copy, payload);
  assert.deepEqual(exportResponseProfile(copy), payload);
});

test('가져온 일부 항목만 중복 제거하고 빠진 항목은 직접 질문한다', () => {
  const session = new Session(bank);
  importResponseProfile(session, { questions: { Q04: { Q04_a: 'neutral' }, Q01: { Q01_b: 'unknown' } } });
  const planner = new AdaptiveQuestionsV2(session), next = planner.plan().next_question;
  assert.equal(next.question.id, 'E_ORIENTATION');
  assert.deepEqual(next.question.targets.map(t => t.facet_id), ['Q04_b']);
  assert.deepEqual(next.question.semantic_keys, ['Q04/Q04_b']);
  assert.ok(!planner.plan().candidates.some(task => task.question.id === 'E_AUTO_MOVE'));
  planner.answerExperience(next.question, { Q04_b: 'like' });
  assert.equal(session.rating('Q04_a'), 'neutral');
  assert.equal(session.rating('Q01_b'), 'unknown');
});

test('unknown을 긍정으로 채우지 않고 한 번의 구체 경험 확인 뒤 같은 의미는 반복하지 않는다', () => {
  const planner = make(); orient(planner, 'unknown', 'unknown');
  const next = planner.plan().next_question;
  assert.equal(next.question.id, 'E_AUTO_MOVE');
  planner.answerExperience(next.question, { Q01_b: 'unknown' });
  assert.equal(planner.session.rating('Q04_a'), 'unknown');
  assert.equal(planner.session.rating('Q01_b'), 'unknown');
  assert.ok(!planner.plan().candidates.some(task => task.question.id === 'E_AUTO_MOVE' || task.question.id === 'E_ORIENTATION'));
});

test('공유 경험은 기존 매핑 범위에만 적용하고 다른 게임·전체 활동 선호로 일반화하지 않는다', () => {
  const planner = make(); give(planner, 'E_PREPARE', { Q05_a: 'like' });
  assert.ok(game(planner, 262060).positive.some(e => e.facet_id === 'Q05_a'));
  assert.ok(!game(planner, 590380).positive.some(e => e.facet_id === 'Q05_a'));
  assert.equal(planner.session.coreExperienceAnswers?.size ?? 0, 0);
  assert.equal(planner.session.rating('Q13_a'), undefined);
  const proof = game(planner, 262060).positive.find(e => e.facet_id === 'Q05_a');
  assert.equal(proof.response_provenance.source.kind, 'synthetic_test');
  assert.match(proof.response_provenance.question_version, /E_PREPARE/);
});

test('전체 활동 like는 장기 진행 회피를 지우지 않고 우려 공존을 유지한다', () => {
  const planner = make();
  planner.session.importAnswers({ Q08: { Q08_b: 'avoid' } });
  // This seed is explicitly synthetic, not copied into a real user profile.
  planner.session.responseProfile = undefined;
  initializeResponseProfile(planner.session, metadata('coexisting'));
  give(planner, 'E_TURN', { Q02_b: 'neutral' });
  planner.answerCore(coreExperienceQuestion(planner.session, 262060), 'like');
  assert.equal(game(planner, 262060).status, 'caution');
  assert.ok(game(planner, 262060).concerns.some(e => e.facet_id === 'Q08_b' && e.response === 'avoid'));
  assert.equal(planner.session.rating('Q05_a'), undefined);
});

test('객관적 특징 unknown은 직접 선호·주요 활동 like로 해소되지 않는다', () => {
  const data = structuredClone(features);
  data.games.find(game => game.appid === 1942280).dimensions.D2.status = 'unknown';
  const planner = make('missing-fact', { features: data });
  give(planner, 'E_REALTIME', { Q02_a: 'like' });
  give(planner, 'E_AUTO_MOVE', { Q01_b: 'like' });
  planner.answerCore(coreExperienceQuestion(planner.session, 1942280, data), 'like');
  assert.equal(game(planner, 1942280).status, 'insufficient');
  assert.ok(game(planner, 1942280).missing.some(gap => gap.id === 'core_D2' && gap.remediation.owner === 'data'));
  assert.ok(!planner.plan().candidates.some(task => task.kind === 'core_experience' && task.question.appid === 1942280));
});

test('필수 박자 입력은 일반 관심이나 다른 긍정으로 덮어쓰지 않는다', () => {
  const planner = make(); give(planner, 'E_BEAT', { Q02_c: 'avoid' });
  give(planner, 'E_BEAT_COMFORT', { 'Q02-R': 'comfortable_and_interested' });
  planner.answerCore(coreExperienceQuestion(planner.session, 247080), 'like');
  assert.equal(game(planner, 247080).status, 'conflict');
  assert.equal(planner.session.rating('Q02_c'), 'avoid');
  assert.ok(game(planner, 247080).concerns.some(e => e.kind === 'mode_compatibility' && e.response_provenance));
});

test('단일 게임의 중요한 자동 공격·박자 경험도 질문 후보에 포함한다', () => {
  const planner = make(); orient(planner, 'unknown', 'unknown');
  const auto = planner.plan().candidates.find(task => task.question.id === 'E_AUTO_MOVE');
  assert.equal(auto.reason.reusable_game_count, 1);
  assert.equal(planner.plan().next_question.key, auto.key);
  assert.ok(planner.plan().candidates.some(task => task.question.id === 'E_BEAT'));
});

test('총 상한·취소·명시적 수정과 보존된 주요 활동 연결이 함께 동작한다', () => {
  const planner = make('limit', { maxQuestions: 2 });
  orient(planner, 'like', 'avoid');
  const next = planner.plan().next_question;
  planner.present(next); planner.cancel(next);
  assert.equal(planner.plan().stop_reason.code, 'total_question_limit');
  assert.equal(planner.session.rating('Q02_a'), undefined);
  orient(planner, 'neutral', 'like'); // Existing semantic targets: no extra exposure.
  assert.equal(planner.plan().questions_presented, 2);
  assert.equal(planner.session.rating('Q04_b'), 'like');
  assert.throws(() => give(planner, 'E_MANUAL', { Q01_a: 'like' }), /총 질문 상한/);
});

test('동일한 입력은 동일 경로·이유를 만들고 가상 응답으로 추천 충분 수를 가정하지 않는다', () => {
  const a = make('same'), b = make('same');
  orient(a, 'avoid', 'like'); orient(b, 'avoid', 'like');
  give(a, 'E_TURN', { Q02_b: 'neutral' }); give(b, 'E_TURN', { Q02_b: 'neutral' });
  assert.deepEqual(a.snapshot(), b.snapshot());
  const selected = a.plan().next_question;
  assert.equal(selected.question.id, 'E_FORECAST');
  assert.ok(selected.reason.matched_followups.some(condition => condition.response === 'neutral'));
  const before = JSON.stringify(exportResponseProfile(a.session)); a.plan(); a.plan();
  assert.equal(JSON.stringify(exportResponseProfile(a.session)), before);
});

test('질문·답변 검증 실패는 사용자 응답과 프로필 이력을 변경하지 않는다', () => {
  const planner = make(), before = exportResponseProfile(planner.session);
  assert.throws(() => give(planner, 'E_REALTIME', { Q02_a: 'yes' }));
  const altered = q(planner, 'E_REALTIME'); altered.version++;
  assert.throws(() => planner.answerExperience(altered, { Q02_a: 'like' }));
  assert.deepEqual(exportResponseProfile(planner.session), before);
  assert.equal(planner.seen.size, 0);
});

test('같은 다섯 질문의 비교는 응답 항목 수·중립·질문 부담 차이를 숨기지 않는다', async () => {
  const report = await compareAdaptiveModes();
  assert.equal(report.data_role, 'development_synthetic');
  for (const row of report.results) {
    for (const mode of Object.values(row.modes)) {
      assert.equal(mode.questions_presented, 5);
      assert.equal(mode.profile_kind, 'synthetic');
      assert.ok(mode.metrics.focused_known_slots <= mode.metrics.known_slots);
    }
    assert.ok(row.modes.legacy.metrics.total_response_slots > row.modes['adaptive-v2'].metrics.total_response_slots);
  }
  const tactics = report.results.find(row => row.case === 'tactics');
  assert.ok(tactics.modes['adaptive-v2'].metrics.focused_topics > tactics.modes.legacy.metrics.focused_topics);
});

test('CLI는 현재 보고 두 값·역사 actual·출처 없는 파일을 구별하고 기존 모드는 그대로다', () => {
  const before = hash('../scenarios.mjs');
  const historical = cliJSON(['--scenario', 'actual', '--adaptive-v2']);
  assert.equal(historical.response_profile.profile.kind, 'historical');
  assert.equal(historical.answers.Q01.Q01_b, 'avoid');
  assert.equal(historical.answers.Q08.Q08_b, 'neutral');
  const current = cliJSON(['--answers', 'recommender-mvp/profiles/current-user-reported.json', '--adaptive-v2']);
  assert.deepEqual(current.answers, fixture.questions);
  assert.equal(current.response_profile.profile.kind, 'current_user');
  assert.equal(current.response_profile.profile.source.kind, 'user_report');
  const old = cliJSON(['--answers', 'recommender-mvp/examples/answers.synthetic.json', '--adaptive-v2']);
  assert.equal(old.response_profile.profile.kind, 'unattributed');
  const legacy = cliJSON(['--scenario', 'actual']);
  assert.equal(legacy.response_profile, undefined);
  assert.equal(legacy.adaptive, undefined);
  assert.equal(hash('../scenarios.mjs'), before);
  const human = execFileSync(process.execPath, ['recommender-mvp/cli.mjs', '--scenario', 'actual', '--adaptive-v2', '--recommend'], cliOptions);
  assert.match(human, /historical/);
  assert.match(human, /과거 시나리오/);
});

test('CLI 2차 모드에서 경험 수정·compare·assess·JSON이 현재 응답과 출처를 사용한다', async () => {
  const planner = make('interactive', { maxQuestions: 8 });
  const result = await interact(planner,
    '1\n2\n:edit E_ORIENTATION\n2\n1\n:compare 250900 646570\n:assess 262060\n1\n:json\n:quit\n');
  const during = extractJSON(result.output);
  assert.equal(during.answers.Q04.Q04_a, 'avoid');
  assert.equal(during.answers.Q04.Q04_b, 'like');
  assert.equal(during.adaptive.next_question.question.id, 'E_TURN');
  assert.equal(during.comparison.left.appid, 250900);
  assert.equal(during.recommendations.core_experience_answers['262060'].response, 'like');
  assert.equal(during.answers.Q02, undefined);
  assert.ok(during.response_profile.history.some(event => event.kind === 'correction'));
  assert.equal(result.snapshot.adaptive.stop_reason.code, 'user_stopped');
});

test('현재 CLI는 답변 가능한 필수 질문부터 시작하고 모름은 재질문하지 않으며 다섯 새 질문에서 종료한다', () => {
  for (const [first, next] of [['1', 'core:590380:'], ['2', 'core:590380:'], ['4', 'experience:E_REALTIME@']]) {
    const result = spawnSync(process.execPath, ['recommender-mvp/cli.mjs', '--adaptive-v2', '--max-questions', '5',
      '--answers', 'recommender-mvp/examples/synthetic-empty.profile.json'],
    { ...cliOptions, input: `${first}\n\n3\n\n3\n\n3\n\n3\n3\n3\n:json\n\n` });
    assert.equal(result.status, 0, result.stderr);
    const json = extractJSON(result.stdout), shown = json.adaptive.history.filter(event => event.event === 'presented');
    assert.match(shown[0].key, /E_TURN/);
    assert.match(shown[1].key, new RegExp(next));
    assert.equal(json.adaptive.questions_presented, 5);
    assert.equal(json.adaptive.stop_reason.code, 'total_question_limit');
    assert.equal(json.response_profile.profile.kind, 'synthetic');
  }
});

test('CLI 2차 모드의 EOF·건너뛰기·상한은 부분 응답을 만들지 않는다', async () => {
  const incomplete = await interact(make('eof'), '1\n');
  assert.deepEqual(incomplete.snapshot.answers, {});
  assert.deepEqual(incomplete.snapshot.response_profile.provenance, {});
  assert.equal(incomplete.snapshot.adaptive.stop_reason.code, 'input_ended');
  const cancelled = await interact(make('cancel'), ':cancel\n:json\n:quit\n');
  const during = extractJSON(cancelled.output);
  assert.deepEqual(during.answers, {});
  assert.ok(!during.adaptive.candidates.some(task => task.question.id === 'E_ORIENTATION'));
  const limited = await interact(make('cap', { maxQuestions: 1 }), '1\n2\n');
  assert.equal(limited.snapshot.adaptive.stop_reason.code, 'total_question_limit');
  const invalid = spawnSync(process.execPath, ['recommender-mvp/cli.mjs', '--adaptive', '--adaptive-v2'], cliOptions);
  assert.equal(invalid.status, 1);
});

test('입력 자료·성장 질문·반복 판단을 변경하지 않고 범위 한계를 보존한다', () => {
  const planner = make(), before = structuredClone(features);
  orient(planner, 'like', 'like');
  assert.ok(planner.plan().candidates.filter(task => task.kind === 'experience').every(task =>
    task.question.targets.every(target => !/^Q0[6-9]$/.test(target.question_id))));
  assert.ok(planner.report().games.every(game => game.worth_replaying.result === 'unknown'));
  assert.deepEqual(features, before);
  const metrics = preferenceMetrics(planner.session);
  assert.equal(metrics.total_response_slots, 2);
});
