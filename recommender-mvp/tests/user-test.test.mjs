import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { createPilot, startCandidateStage, pilotSnapshot } from '../user-test/session.mjs';
import { runPilot, runCLI, formatPilotGame } from '../user-test/cli.mjs';
import { recordScopedAnswers } from '../response-profile.mjs';
import { questionVersion } from '../experience-questions.mjs';
import { recommendGames } from '../recommendation.mjs';

const make = () => createPilot({ synthetic: true });
async function scripted(pilot, lines) {
  let output = '';
  const result = await runPilot(pilot, { read: async () => lines.length ? lines.shift() : null,
    write: message => { output += message + '\n'; } });
  return { result, output };
}
function scoped(pilot, question_id, facet_id, value) {
  recordScopedAnswers(pilot.session, [{ question_id, facet_id }], { [facet_id]: value }, { id: question_id, version: questionVersion });
}
function control(pilot) {
  for (const [qid, fid] of [['Q01', 'Q01_a'], ['Q02', 'Q02_a'], ['Q02', 'Q02_b']]) scoped(pilot, qid, fid, 'like');
}
function activity(flow, appid, response) {
  flow.reaction(appid, 'learn_more');
  const task = flow.prepareActivity(appid);
  assert.equal(task.kind, 'question');
  return flow.answerActivity(appid, response);
}

test('아무 응답 없는 신규 사용자: 빈 독립 프로필, 0개 주 추천, 부족 이유와 평가 가능', async () => {
  const pilot = await make();
  assert.deepEqual(pilotSnapshot(pilot).response_envelope.response_profile.questions, {});
  const { result, output } = await scripted(pilot, ['결과', '종료', '', '', '', '', '']);
  assert.equal(result.recommendation_list.main.length, 0);
  assert.equal(result.recommendation_list.needs_review.length, 10);
  assert.match(output, /현재 주 추천 없음/);
  assert.deepEqual(result.response_envelope.response_profile.core_experiences, {});
  assert.deepEqual(result.response_envelope.response_profile.questions, {});
  assert.ok(Object.values(pilot.feedback.process[0].answers).every(v => v === 'unknown'));
  assert.equal(pilot.feedback.actual_play_satisfaction, 'unknown');
  assert.equal(result.catalog.holdout_overlap, 'not_checked');
});

test('일부 응답만 입력·모름·건너뛰기는 그대로 보존하고 선호를 채우지 않는다', async () => {
  const pilot = await make();
  const { result } = await scripted(pilot, ['4', '결과']);
  assert.deepEqual(Object.values(result.response_envelope.response_profile.provenance).map(row => row.value), ['unknown']);
  assert.equal(Object.keys(result.response_envelope.response_profile.provenance).length, 1);
  assert.equal(result.recommendation_list.main.length, 0);
  const other = await make();
  const skipped = await scripted(other, ['', '결과']);
  assert.deepEqual(skipped.result.response_envelope.response_profile.questions, {});
});

test('다른 취향: 실시간 avoid, 턴제 like는 해당 신규 사용자에게만 반영', async () => {
  const pilot = await make();
  scoped(pilot, 'Q02', 'Q02_a', 'avoid'); scoped(pilot, 'Q02', 'Q02_b', 'like');
  const flow = startCandidateStage(pilot), snapshot = flow.snapshot();
  assert.deepEqual(snapshot.response_envelope.response_profile.questions.Q02, { Q02_a: 'avoid', Q02_b: 'like' });
  const isaac = snapshot.current_recommendation.games.find(g => g.appid === 250900);
  assert.ok(isaac.concerns.some(c => c.response === 'avoid'));
  assert.ok(!snapshot.current_recommendation.games.some(g => g.stored_preference_application));
  assert.ok(!pilot.planner.preplayEvaluations.length);
});

test('명확한 주요 활동 avoid는 다른 like 근거가 있어도 conflict, 주 추천에서 제외', async () => {
  const pilot = await make(); control(pilot); scoped(pilot, 'Q04', 'Q04_a', 'like');
  const flow = startCandidateStage(pilot);
  activity(flow, 250900, 'avoid');
  const view = pilotSnapshot(pilot).recommendation_list;
  assert.ok(view.excluded.some(g => g.appid === 250900 && g.status === 'conflict'));
  assert.ok(![...view.main, ...view.more_supported, ...view.conditional].some(g => g.appid === 250900));
});

test('활동 선택만으로 like를 생성하지 않으며 객관적 partial은 답변으로 해결되지 않는다', async () => {
  const pilot = await createPilot({ synthetic: true, reviewedVersion: 1 }); control(pilot);
  const flow = startCandidateStage(pilot);
  flow.reaction(250900, 'learn_more');
  assert.deepEqual(flow.snapshot().response_envelope.response_profile.core_experiences, {});
  flow.prepareActivity(250900); flow.cancelActivity();
  assert.deepEqual(flow.snapshot().response_envelope.response_profile.core_experiences, {});
  activity(flow, 646570, 'like');
  const game = pilotSnapshot(pilot).recommendation.games.find(g => g.appid === 646570);
  assert.equal(game.status, 'insufficient');
  assert.match(formatPilotGame(game), /객관적 정보·매핑 부족/);
  assert.equal(pilotSnapshot(pilot).recommendation_list.main.length, 0);
});

test('여러 추천: 기존 엔진 supported만 순서대로 표시, 엔진 판단과 완전히 동일', async () => {
  const pilot = await make(); control(pilot);
  const flow = startCandidateStage(pilot);
  for (const id of [250900, 881100, 590380, 262060]) activity(flow, id, 'like');
  const snapshot = pilotSnapshot(pilot);
  assert.ok(snapshot.recommendation_list.main.length >= 3);
  assert.ok(snapshot.recommendation_list.main.every(g => g.status === 'supported'));
  // CandidateFlow only qualifies reviewed source paths; statuses and sufficiency are the engine's.
  const { createDevelopmentSession } = await import('../development-session.mjs');
  const raw = recommendGames(createDevelopmentSession(pilot.input, snapshot.response_envelope), pilot.features);
  assert.deepEqual(snapshot.recommendation.games.map(g => [g.appid, g.status, g.sufficiency]), raw.games.map(g => [g.appid, g.status, g.sufficiency]));
});

test('CLI 전체 흐름: 선택→명시적 활동 like→추천→평가 원문, core와 평가 지표 분리', async () => {
  const pilot = await make(); control(pilot);
  const { result, output } = await scripted(pilot, ['결과', '1', '1', '1', '2', '1', '2', '2', '1', '2', '', '  아직 가격을 모르겠어요  ', '종료', '2', '1', '1', '1', ' 질문 수 의견 ']);
  assert.equal(result.recommendation.games.find(g => g.appid === 250900).status, 'supported');
  const feedback = pilot.feedback.games[0];
  assert.deepEqual(feedback.answers, { known_before: 'yes', owned: 'no', played: 'no', interest_after_recommendation: 'yes', wishlist_consideration: 'no', purchase_consideration: 'unknown' });
  assert.equal(feedback.reason_raw, '  아직 가격을 모르겠어요  ');
  assert.equal(feedback.engine_status, 'supported');
  assert.equal(pilot.feedback.process[0].answers.too_many_questions, 'yes');
  assert.match(output, /https:\/\/store.steampowered.com\/app\/250900\//);
  assert.equal(Object.keys(result.response_envelope.response_profile.core_experiences).length, 1);
  assert.equal(pilot.feedback.recommendation_input, false);
  assert.equal(pilot.feedback.kind, 'synthetic_test');
});

test('두 사용자의 디스크 응답·평가 분리, EOF 저장 및 기존 폴더 덮어쓰기 거부', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roguelike-pilot-'));
  const run = async (name, lines) => {
    let output = '';
    const stdout = new Writable({ write(chunk, _, cb) { output += chunk; cb(); } });
    const result = await runCLI(['--output', join(root, name)], { synthetic: true, stdin: Readable.from([lines]), stdout });
    return { result, output };
  };
  const a = await run('a', '1\n결과\n종료\n1\n');
  const b = await run('b', '2\n결과\n');
  assert.notEqual(a.result.session_id, b.result.session_id);
  const read = (name, file) => JSON.parse(readFileSync(join(root, name, file), 'utf8'));
  assert.deepEqual(Object.values(read('a', 'responses.json').response_profile.provenance).map(row => row.value), ['like']);
  assert.deepEqual(Object.values(read('b', 'responses.json').response_profile.provenance).map(row => row.value), ['avoid']);
  assert.equal(read('a', 'feedback.json').process[0].answers.questions_hard_to_understand, 'yes');
  assert.deepEqual(read('b', 'feedback.json').process, []);
  const bytes = readFileSync(join(root, 'a', 'responses.json'), 'utf8');
  await assert.rejects(run('a', ''));
  assert.equal(readFileSync(join(root, 'a', 'responses.json'), 'utf8'), bytes);
  assert.ok(existsSync(join(root, 'b', 'session.json')));
});

test('입력 상한 12개, 미응답 반복 강요 없음, CLI에서 타인 프로필을 불러올 수 없음', async () => {
  const pilot = await make();
  const { result } = await scripted(pilot, Array(80).fill(''));
  assert.ok(result.questionnaire.automatic_exposures <= 12);
  assert.deepEqual(result.response_envelope.response_profile.questions, {});
  await assert.rejects(runCLI(['--answers', 'someone.json']), /사용법/);
});

test('빈 프로필에서 기존 자동 질문→복수 추천→게임 평가까지 개발자 선호 주입 없이 완료 (합성)', async () => {
  const pilot = await make();
  let feedbackStarted = false;
  let output = '';
  const result = await runPilot(pilot, { write: message => { output += message + '\n'; },
    read: async prompt => {
      if (prompt === '번호 또는 명령:') return feedbackStarted ? null : '1';
      if (prompt.startsWith('1=이 활동')) { feedbackStarted = true; return '2'; }
      if (prompt.includes('완료=평가 중단')) return '1';
      if (prompt.includes('기타 의견')) return '합성 통합 테스트: 실제 사용자 성과가 아님';
      return '1';
    } });
  assert.ok(result.recommendation_list.main.length > 1);
  assert.equal(result.questionnaire.automatic_exposures, 12);
  assert.equal(pilot.feedback.games.length, 1);
  assert.equal(pilot.feedback.games[0].answers.interest_after_recommendation, 'yes');
  if (process.env.PILOT_VERIFICATION_DIR) {
    const directory = process.env.PILOT_VERIFICATION_DIR;
    writeFileSync(join(directory, 'synthetic-cli.log'), 'SYNTHETIC TEST ONLY\n' + output);
    writeFileSync(join(directory, 'synthetic-example.json'), JSON.stringify({ kind: 'synthetic_test_only',
      real_user_performance: false, session: result, feedback: pilot.feedback }, null, 2) + '\n');
  }
});

test('보류 후보의 평가·중도 EOF도 저장하며 관심·구매 응답은 추천 입력과 판단을 전혀 바꾸지 않는다', async () => {
  const pilot = await make();
  startCandidateStage(pilot); // compare the same qualified CandidateFlow report before and after feedback
  const before = pilotSnapshot(pilot);
  const { result } = await scripted(pilot, ['결과', '1', '2', '잘못된 선택', '1', '', '', '1']);
  const record = pilot.feedback.games[0];
  assert.equal(record.presented_as, 'not_recommended');
  assert.equal(record.completed, false);
  assert.equal(record.answers.known_before, 'yes');
  assert.equal(record.answers.interest_after_recommendation, 'yes');
  assert.equal(record.answers.purchase_consideration, 'unknown');
  assert.equal(record.reason_raw, null);
  assert.deepEqual(result.response_envelope, before.response_envelope);
  assert.deepEqual(result.recommendation, before.recommendation);
  assert.ok(result.raw_inputs.some(row => row.raw === '잘못된 선택'));
});
