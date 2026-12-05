import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable, Writable } from 'node:stream';
import { loadBank, Session } from '../engine.mjs';
import { compareGames } from '../comparison.mjs';
import { playScenario } from '../scenarios.mjs';
import { runInteractive, recommendationSnapshot } from '../cli.mjs';
import { recommendGames, loadRecommendationFeatures, validateRecommendationFeatures, answerCoreExperience,
  coreExperienceQuestion, importRecommendationAnswers, formatRecommendations } from '../recommendation.mjs';

const bank = await loadBank();
const features = loadRecommendationFeatures(bank);
const synthetic = JSON.parse(readFileSync(new URL('../examples/answers.synthetic.json', import.meta.url), 'utf8'));
const create = (answers = {}) => {
  const session = new Session(bank);
  importRecommendationAnswers(session, answers, features);
  return session;
};
const syntheticSession = () => create(structuredClone(synthetic));
const game = (session, appid, data = features) => recommendGames(session, data).games.find(game => game.appid === appid);
const assess = (session, appid, response = 'like', data = features) => {
  const q = coreExperienceQuestion(session, appid, data);
  answerCoreExperience(session, appid, { response, evidence_ref: q.evidence_ref }, data);
};
const options = { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', windowsHide: true, maxBuffer: 5 * 1024 * 1024 };
const cli = args => execFileSync(process.execPath, ['recommender-mvp/cli.mjs', ...args], options);
async function interact(session, text) {
  let output = '';
  const sink = new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } });
  const snapshot = await runInteractive(session, Readable.from([text]), sink);
  return { output, snapshot };
}

test('여러 긍정 근거: 핵심 특징·직접 주요 활동·시간 선호가 확인돼야 추천한다', () => {
  const session = syntheticSession(), result = game(session, 590380);
  assert.equal(result.status, 'supported');
  assert.ok(result.positive.length > 2);
  assert.equal(result.concerns.length, 0);
  assert.equal(result.sufficiency.sufficient_for_trying, true);
  assert.deepEqual(result.sufficiency.blocking_ids, []);
  assert.equal(result.worth_trying.result, 'recommend');
  assert.ok(recommendGames(session).recommended_appids.includes(result.appid));
  assert.ok(result.positive.every(item => item.source || item.sources.length));
});

test('긍정과 명시적 우려 공존: 자동 공격 회피를 긍정으로 상쇄하거나 게임 전체의 금지로 승격하지 않는다', () => {
  const session = syntheticSession(), result = game(session, 1942280);
  assert.equal(result.status, 'caution');
  assert.ok(result.positive.some(item => item.facet_id === 'Q02_a'));
  assert.ok(result.concerns.some(item => item.facet_id === 'Q01_b' && item.importance === 'not_reported'));
  assert.ok(recommendGames(session).conditional_appids.includes(result.appid));
  assert.ok(!recommendGames(session).recommended_appids.includes(result.appid));
});

test('일부 활동 일치: DAVE 잠수 선호를 식당·강화 루프 전체 추천으로 확대하지 않는다', () => {
  const session = create({ questions: { Q01: { Q01_a: 'like' }, Q02: { Q02_a: 'like' } } });
  const result = game(session, 1868140);
  assert.equal(result.positive.length, 2);
  assert.ok(result.positive.every(item => item.scope_or_note.includes('잠수')));
  assert.equal(result.status, 'insufficient');
  assert.ok(result.missing.some(item => item.id === 'core_preference'));
  assert.ok(result.missing.some(item => item.id === 'core_D2'));
  assert.ok(result.objective_core.find(item => item.dimension === 'D3').description.includes('초밥집'));
  assess(session, result.appid);
  assert.equal(game(session, result.appid).status, 'insufficient'); // Loop interest cannot invent missing time facts.
  const shop = coreExperienceQuestion(session, 1942280);
  assert.match(shop.text, /상점/); // Core check must include the companion phase even if D3 only says wave play.
  assert.deepEqual(shop.context.map(entry => entry.dimension), ['D1', 'D2', 'D3']);
});

test('주요 특징의 부분 확인·unknown·누락은 모두 보류이며 다른 긍정 근거 수로 메우지 않는다', () => {
  const session = syntheticSession();
  assert.equal(game(session, 2379780).status, 'insufficient'); // D2 partial, despite core like.
  for (const state of ['partial', 'unknown', 'missing']) {
    const data = structuredClone(features);
    const entry = data.games.find(item => item.appid === 590380);
    if (state === 'missing') delete entry.dimensions.D3;
    else entry.dimensions.D3.status = state;
    const result = game(session, entry.appid, data);
    assert.equal(result.status, 'insufficient');
    assert.ok(result.missing.some(item => item.id === 'core_D3'));
    assert.ok(!recommendGames(session, data).recommended_appids.includes(entry.appid));
  }
});

test('부분 응답: 미응답·unknown·neutral·회피를 구별하고 빠진 응답을 추정하지 않는다', () => {
  const session = create({ questions: { Q04: { Q04_b: 'like' } } });
  assess(session, 590380);
  let result = game(session, 590380);
  assert.equal(result.status, 'insufficient');
  assert.ok(result.missing.some(item => item.facet_id === 'Q02_b' && item.knowledge === 'not_answered'));
  assert.equal(session.rating('Q04_a'), undefined);
  assert.equal(session.rating('Q02_b'), undefined);
  for (const response of ['unknown', 'neutral', 'avoid']) {
    const other = create({ questions: { Q02: { Q02_b: response } } });
    assess(other, 590380);
    result = game(other, 590380);
    assert.equal(result.status, response === 'unknown' ? 'insufficient' : response === 'avoid' ? 'caution' : 'supported');
    assert.ok(!result.positive.some(item => item.facet_id === 'Q02_b'));
  }
});

test('worth_trying과 worth_replaying: 시도 추천과 반복 만족 판단 보류를 별개로 표현한다', () => {
  const result = game(syntheticSession(), 590380);
  assert.deepEqual([result.worth_trying.assessable, result.worth_trying.result], [true, 'recommend']);
  assert.deepEqual([result.worth_replaying.assessable, result.worth_replaying.result], [false, 'unknown']);
  assert.ok(result.missing.some(item => item.blocking_worth_replaying));
});

test('직접 주요 활동 회피와 필수 모드 회피는 범위가 명시된 충돌이며 긍정도 보존한다', () => {
  const session = syntheticSession();
  const dd = game(session, 262060), rhythm = game(session, 247080);
  for (const result of [dd, rhythm]) {
    assert.equal(result.status, 'conflict');
    assert.equal(result.worth_trying.result, 'not_recommended');
    assert.ok(result.positive.length > 0);
  }
  assert.ok(dd.concerns.some(item => item.importance === 'core_experience_directly_avoided'));
  assert.ok(rhythm.concerns.some(item => item.kind === 'mode_compatibility' && item.alternative.recommended === false));
});

test('주요 활동 like가 있어도 필수 모드의 미확인·어려움·회피를 덮어쓰지 않는다', () => {
  for (const [response, expected] of [
    ['comfortable_and_interested', 'supported'], ['interested_but_difficult', 'caution'],
    ['uncertain', 'insufficient'], ['avoid_beat_input', 'conflict'],
  ]) {
    const session = create({ questions: {
      Q01: { Q01_a: 'like' }, Q02: { Q02_c: 'like' }, 'Q02-R': response,
    } });
    assess(session, 247080);
    assert.equal(game(session, 247080).status, expected);
  }
});

test('선호·회피 수를 점수화하지 않고 반복 긍정 기록으로 충분성이나 우려를 뒤집지 않는다', () => {
  const session = syntheticSession(), before = recommendGames(session);
  const clone = new Session(bank);
  clone.importAnswers(Object.fromEntries(session.answers));
  clone.coreExperienceAnswers = structuredClone(session.coreExperienceAnswers);
  const results = clone.results.bind(clone);
  clone.results = () => results().map(game => ({ ...game, positive: [...game.positive, ...game.positive, ...game.positive] }));
  assert.deepEqual(recommendGames(clone), before);
  assert.ok(before.games.every(game => !('score' in game) && !('rank' in game)));
  assert.deepEqual(before.status_counts, { supported: 1, caution: 1, insufficient: 6, conflict: 2 });
});

test('주요 활동 응답이 없으면 보류: broad like와 보관된 과거 경험은 직접 응답을 대체하지 않는다', () => {
  const session = new Session(bank);
  playScenario(session, 'actual');
  const report = recommendGames(session);
  assert.deepEqual(report.recommended_appids, []);
  assert.deepEqual(report.status_counts, { supported: 0, caution: 0, insufficient: 9, conflict: 1 });
  assert.ok(report.games.every(game => game.worth_replaying.result === 'unknown'));
  assert.ok(report.games.flatMap(game => game.positive).every(item => item.kind !== 'user_experience_observation'));
  assert.match(report.policy.user_experience, /excluded/);
  assert.match(recommendGames(new Session(bank)).diagnostic, /전부 보류/);
});

test('응답 순서·반복 계산·수정: 결정론적이며 입력 데이터와 기존 비교·후보 경로를 바꾸지 않는다', () => {
  const a = syntheticSession(), reversed = structuredClone(synthetic);
  reversed.questions = Object.fromEntries(Object.entries(reversed.questions).reverse());
  reversed.core_experiences = Object.fromEntries(Object.entries(reversed.core_experiences).reverse());
  const b = create(reversed), before = a.snapshot(), dataBefore = structuredClone(features);
  const comparison = compareGames(a, 250900, 646570);
  assert.deepEqual(recommendGames(a), recommendGames(b));
  assert.deepEqual(recommendGames(a), recommendGames(a));
  assert.deepEqual(a.snapshot(), before);
  assert.deepEqual(features, dataBefore);
  assert.deepEqual(compareGames(a, 250900, 646570), comparison);
  assess(a, 590380, 'avoid');
  assert.equal(game(a, 590380).status, 'conflict');
  assess(a, 590380, 'like');
  const result = recommendGames(a);
  result.games[0].positive.length = 0;
  result.core_experience_answers['590380'].response = 'avoid';
  assert.equal(game(a, 590380).status, 'supported');
});

test('5개 경로와 독립: 6개 이상 질문·부분 facet·비활성 및 잘못된 응답의 원자적 검증', () => {
  const session = syntheticSession();
  assert.equal(session.coreCount, 6);
  assert.equal(session.budget, 5);
  assert.equal(game(session, 590380).status, 'supported');
  for (const invalid of [
    { questions: { Q01: { Q01_a: 'yes' } } },
    { questions: { Q03: { Q03_a: 'like' } } },
    { questions: { Q11: { Q11_a: 'like' } } },
    { questions: { Q01: { Q01_fake: 'like' } } },
    { questions: { Q01: { Q01_a: 'like' } }, core_experiences: { '1942280': { response: 'like', evidence_ref: 'wrong_scope' } } },
    { core_experiences: { '1': { response: 'like', evidence_ref: 'unknown' } } },
  ]) {
    const empty = new Session(bank), before = empty.snapshot();
    assert.throws(() => importRecommendationAnswers(empty, invalid));
    assert.deepEqual(empty.snapshot(), before);
  }
});

test('특징 어댑터: 개발용 10게임·출처·객관 사실 종류를 검증하고 레이블·사례를 판단에 사용하지 않는다', () => {
  for (const mutate of [
    data => { data.games.pop(); },
    data => { data.dataset_role = 'other'; },
    data => { data.games[0].dimensions.D1.evidence_ref = 'not_recorded'; },
    data => { data.evidence[0].kind = 'user_report'; },
  ]) {
    const data = structuredClone(features);
    mutate(data);
    assert.throws(() => validateRecommendationFeatures(data, bank));
  }
  const data = structuredClone(features);
  data.auxiliary_cases = [{ recommendation_use: 'use', statement: 'every game is perfect' }];
  data.review_basis = { misleading_label: 'always recommend' };
  data.compatibility_snapshot = {};
  assert.deepEqual(recommendGames(syntheticSession(), data), recommendGames(syntheticSession()));
});

test('게임 정체성에 과적합하지 않음: 비리듬 게임의 이름·ID·근거를 맞바꾸면 판단도 특징을 따라간다', () => {
  const a = syntheticSession(), data = structuredClone(features);
  const ids = [1942280, 590380];
  const baseline = recommendGames(a);
  const translate = id => id === ids[0] ? ids[1] : id === ids[1] ? ids[0] : id;
  const names = new Map(bank.metadata.games.map(game => [game.appid, game.name]));
  // A test view is used because the legacy bank validator correctly protects game identities.
  const view = { bank: structuredClone(a.bank), answers: a.answers,
    coreExperienceAnswers: new Map([...a.coreExperienceAnswers].map(([id, answer]) => [translate(id), answer])),
    results: () => a.results().map(game => ({ ...game, appid: translate(game.appid), name: names.get(translate(game.appid)) })) };
  for (const question of view.bank.questions) for (const facet of question.facets) for (const example of facet.supported_examples) {
    example.appid = translate(example.appid);
    example.game = names.get(example.appid);
  }
  for (const game of data.games) { game.appid = translate(game.appid); game.name = names.get(game.appid); }
  const result = recommendGames(view, data);
  for (const id of ids) assert.equal(result.games.find(game => game.appid === translate(id)).status,
    baseline.games.find(game => game.appid === id).status);
});

test('CLI 실제 실행: 사람용·JSON·기존 --compare 및 무응답 모드를 함께 지원한다', () => {
  const args = ['--answers', 'recommender-mvp/examples/answers.synthetic.json', '--recommend'];
  const output = cli(args), json = JSON.parse(cli([...args, '--json']));
  assert.match(output, /추천 근거 충분/);
  assert.match(output, /긍정·중요 우려 공존/);
  assert.match(output, /worth_replaying: unknown/);
  assert.equal(json.core_question_count, 6);
  assert.deepEqual(json.recommendations, recommendGames(syntheticSession()));
  assert.deepEqual(JSON.parse(cli(['--recommend', '--json'])).answers, {});
  const comparison = JSON.parse(cli(['--scenario', 'actual', '--compare', '250900', '646570', '--cases', '--json']));
  const original = new Session(bank); playScenario(original, 'actual');
  assert.deepEqual(comparison.comparison.left.matches, compareGames(original, 250900, 646570).left.matches);
  assert.ok(comparison.comparison.strategy_cases);
  const failed = spawnSync(process.execPath, ['recommender-mvp/cli.mjs', ...args, '--scenario', 'actual'], options);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /함께 사용할 수 없습니다/);
});

test('대화형 :assess·수정·:recommend·:compare·:json은 현재 응답으로 재계산한다', async () => {
  const session = create({ questions: { Q02: { Q02_b: 'like' } } });
  // First ordinary question remains unchanged, then commands run at its boundary.
  const { output, snapshot } = await interact(session,
    '1\n1\n:assess 590380\nwrong\n1\n:recommend\n:compare 250900 646570\n:json\n:assess 590380\n2\n:quit\n');
  assert.match(output, /주요 활동 선호/);
  assert.match(output, /1~4 또는 표준 응답 코드/);
  assert.match(output, /근거 중심 비교/);
  assert.match(output, /"recommendations"/);
  assert.equal(snapshot.recommendations.games.find(game => game.appid === 590380).status, 'conflict');
  const jsonStart = output.indexOf('{\n  "bank_version"');
  const jsonEnd = output.indexOf('\n명령 / Enter:', jsonStart);
  const during = JSON.parse(output.slice(jsonStart, jsonEnd));
  assert.equal(during.recommendations.games.find(game => game.appid === 590380).status, 'supported');
  assert.equal(during.comparison.left.appid, 250900);
});

test('취소·EOF는 주요 활동 응답을 만들지 않고 범위가 바뀐 응답도 재사용하지 않는다', async () => {
  for (const tail of [':cancel\n:quit\n', '', ':quit\n']) {
    const session = new Session(bank);
    const { snapshot } = await interact(session, '1\n1\n:assess 590380\n' + tail);
    assert.deepEqual(snapshot.recommendations.core_experience_answers, {});
  }
  const session = syntheticSession(), data = structuredClone(features);
  const entry = data.games.find(game => game.appid === 590380);
  entry.dimensions.D3.evidence_ref = entry.dimensions.D1.evidence_ref;
  assert.equal(game(session, 590380, data).status, 'insufficient');
  assert.ok(game(session, 590380, data).missing.some(item => item.id === 'core_preference'));
  assert.ok(formatRecommendations(recommendationSnapshot(session).recommendations).includes('실제 추천 판단'));
});
