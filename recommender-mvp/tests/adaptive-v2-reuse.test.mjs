import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadDiscoverInputs } from '../discover-inputs.mjs';
import { createDevelopmentSession } from '../development-session.mjs';
import { AdaptiveQuestionsV2 } from '../question-planner-v2.mjs';
import { loadPreplayEvaluations } from '../preplay-evaluations.mjs';
import { coreExperienceQuestion, loadRecommendationFeatures } from '../recommendation.mjs';
import { exportResponseProfile, initializeResponseProfile, recordScopedAnswers } from '../response-profile.mjs';
import { loadBank, Session } from '../engine.mjs';
import { coreTask } from '../question-planner.mjs';
import { runInteractive } from '../cli.mjs';

const base = await loadDiscoverInputs();
const actual = () => createDevelopmentSession(base.input, base.envelope);
const planner = (session, options = {}) => new AdaptiveQuestionsV2(session, { registryVersion: 2, features: base.features, ...options });
const synthetic = () => {
  const profile = structuredClone(base.envelope.response_profile);
  profile.profile = { ...profile.profile, id: 'synthetic:reuse', kind: 'synthetic', source: { kind: 'synthetic_test' } };
  profile.history = [];
  for (const entry of Object.values(profile.provenance)) entry.source = { kind: 'synthetic_test' };
  return createDevelopmentSession(base.input, { ...base.envelope, response_profile: profile });
};

test('기존 평가의 원문·출처·미플레이를 보존하며 응답이나 독립 발견 평가로 이전하지 않는다', () => {
  const session = actual(), before = exportResponseProfile(session);
  const stored = JSON.parse(readFileSync(new URL('../experiments/spatial-shadow-2026-11-14/user-evaluation.json', import.meta.url), 'utf8'));
  const rows = loadPreplayEvaluations(session);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].evaluation, stored.game);
  assert.deepEqual(rows[0].source, stored.source);
  assert.equal(rows[0].evaluation.played, false);
  assert.equal(rows[0].usage, 'question_selection_only');
  assert.equal(rows[0].converted_to_response, false);
  assert.equal(rows[0].independent_discovery_evaluation, false);
  rows[0].evaluation.raw_user_reason = 'mutation of returned copy';
  assert.equal(loadPreplayEvaluations(session)[0].evaluation.raw_user_reason, stored.game.raw_user_reason);
  assert.deepEqual(exportResponseProfile(session), before);
});

test('실제 v14의 과거 13개 응답은 새 12개 예산을 소진하지 않고 Brotato 자동 core를 제외한다', () => {
  const p = planner(actual()), original = p.report(), profile = exportResponseProfile(p.session), plan = p.plan();
  assert.equal(plan.budget_accounting.imported_question_count, 13);
  assert.equal(plan.questions_presented, 0);
  assert.equal(plan.budget_accounting.remaining_question_count, 12);
  assert.equal(plan.budget_accounting.imported_responses_consume_budget, false);
  assert.equal(plan.stop_reason, null);
  assert.equal(plan.next_question.question.appid, 590380);
  assert.equal(plan.next_question.reason.budget_context.selection_stage, 'answerable_requirement');
  assert.ok(!plan.candidates.some(task => task.question.appid === 1942280));
  assert.ok(plan.deferred.some(row => row.appid === 1942280 && row.reason === 'known_negative_preplay_intention'));
  assert.ok(plan.remaining_blockers.some(row => row.appid === 1942280 && row.id === 'core_preference'));
  assert.ok(!plan.uncertainty_policy.paths.some(row => row.appid === 1942280));
  assert.equal(original.games.find(g => g.appid === 1942280).status, 'insufficient');
  assert.equal(p.session.rating('Q01_b'), 'neutral');
  assert.equal(p.session.coreExperienceAnswers.has(1942280), false);
  p.plan(); p.plan();
  assert.deepEqual(p.report(), original); // All ten states AND evidence remain identical.
  assert.deepEqual(exportResponseProfile(p.session), profile);
});

test('다른 사용자·합성·역사·출처 불명 프로필에 기존 사용자의 사전 평가를 복사하지 않는다', () => {
  const p = planner(synthetic());
  assert.deepEqual(p.preplayEvaluations, []);
  assert.ok(p.plan().candidates.some(task => task.question.appid === 1942280));
  for (const [id, kind] of [['another-user', 'current_user'], ['current-user-reported', 'historical'], ['current-user-reported', 'unattributed']]) {
    const session = actual(); session.responseProfile.id = id; session.responseProfile.kind = kind;
    assert.deepEqual(loadPreplayEvaluations(session), []);
  }
});

test('같은 목적의 자동 응답 입력은 거부하지만 명시적 재평가와 응답은 가능하다 — 합성 사례', () => {
  const p = planner(synthetic());
  // Explicit synthetic boundary context, not an actual response or persisted profile.
  p.preplayEvaluations = loadPreplayEvaluations(actual());
  p.preplayEvaluations[0].source = { kind: 'synthetic_test', reference: 'copied decline boundary case' };
  const before = exportResponseProfile(p.session), question = coreExperienceQuestion(p.session, 1942280, base.features);
  assert.throws(() => p.answerCore(question, 'neutral'), /자동 재질문/);
  assert.deepEqual(exportResponseProfile(p.session), before);
  p.present(coreTask(question));
  const report = p.answerCore(question, 'neutral', 'manual');
  assert.equal(p.session.coreExperienceAnswers.get(1942280).response, 'neutral');
  assert.equal(p.session.rating('Q01_b'), 'neutral');
  assert.equal(report.games.find(g => g.appid === 1942280).status, 'insufficient');
  assert.equal(p.preplayEvaluations[0].evaluation.worth_trying.user_verdict, 'negative');
  assert.equal(p.plan().questions_presented, 1);
  assert.equal(p.session.responseProfile.kind, 'synthetic');
});

test('새 노출·취소는 한 번씩 세고 상한 이후에도 기존 응답 수정은 예산을 더 쓰지 않는다', () => {
  const p = planner(synthetic(), { maxQuestions: 2 });
  const existing = coreExperienceQuestion(p.session, 881100, base.features);
  p.answerCore(existing, 'like', 'manual');
  assert.equal(p.plan().questions_presented, 0);
  for (let i = 0; i < 2; i++) { const task = p.plan().next_question; p.present(task); p.cancel(task); }
  assert.equal(p.plan().questions_presented, 2);
  assert.equal(p.plan().stop_reason.code, 'total_question_limit');
  p.answerCore(existing, 'like', 'manual');
  assert.equal(p.plan().questions_presented, 2);
  assert.throws(() => p.present(p.plan().candidates[0]), /상한/);
});

test('같은 묶음 질문을 가져왔어도 남은 미응답 항목의 새 노출은 부담에 포함한다', () => {
  const session = new Session(base.input.bank);
  initializeResponseProfile(session, { id: 'synthetic:partial', kind: 'synthetic', version: 1, source: { kind: 'synthetic_test' } });
  recordScopedAnswers(session, [{ question_id: 'Q04', facet_id: 'Q04_a' }], { Q04_a: 'neutral' },
    { id: 'E_ORIENTATION', version: 'experience-questions/2:E_ORIENTATION@1' });
  const p = planner(session, { maxQuestions: 1 });
  const task = p.plan().candidates.find(task => task.question.id === 'E_ORIENTATION');
  assert.deepEqual(task.question.targets.map(t => t.facet_id), ['Q04_b']);
  assert.equal(p.initialCount, 1);
  p.present(task); p.cancel(task);
  assert.equal(p.seen.size, 1);
  assert.equal(p.plan().questions_presented, 1);
  assert.equal(p.plan().budget_accounting.remaining_question_count, 0);
  assert.equal(session.rating('Q04_a'), 'neutral');
  assert.equal(session.rating('Q04_b'), undefined);
});

test('필수 부족 경로가 선택 탐색보다 먼저이며 선택 질문도 후보로 유지한다', () => {
  const p = planner(synthetic()), plan = p.plan();
  const optional = plan.candidates.find(task => task.question.id === 'E_ORIENTATION');
  assert.ok(optional);
  assert.equal(optional.reason.budget_context.selection_stage, 'optional_exploration');
  assert.equal(plan.next_question.reason.budget_context.selection_stage, 'answerable_requirement');
  assert.ok(plan.candidates.indexOf(optional) > plan.candidates.indexOf(plan.next_question));
  // No favorable answer, status-change probability or score was needed to plan.
  assert.equal(p.session.coreExperienceAnswers.has(1942280), false);
});

test('다음 조건부 문항이 아직 열리지 않아도 지금 해소할 수 있는 필수 박자 질문을 선택 탐색보다 우선한다', () => {
  const p = planner(synthetic());
  for (const appid of [1942280, 590380]) p.answerCore(coreExperienceQuestion(p.session, appid, base.features), 'neutral', 'manual');
  const next = p.plan().next_question;
  assert.equal(next.question.id, 'E_BEAT');
  assert.equal(next.reason.budget_context.selection_stage, 'answerable_requirement');
  assert.ok(p.plan().candidates.some(task => task.question.id === 'E_ORIENTATION'));
});

test('객관 사실이 부족한 게임은 필수 해결 경로로 승격하지 않고 사용자 like도 사실을 메우지 않는다', async () => {
  const bank = await loadBank(), features = loadRecommendationFeatures(bank);
  features.games.find(g => g.appid === 590380).dimensions.D2.status = 'partial';
  const session = new Session(bank);
  const p = new AdaptiveQuestionsV2(session, { registryVersion: 2, features,
    profile: { id: 'synthetic:data-gap', kind: 'synthetic', version: 1, source: { kind: 'synthetic_test' } } });
  assert.ok(p.plan().deferred.some(row => row.appid === 590380 && row.reason === 'non_user_blockers'));
  assert.ok(!p.plan().uncertainty_policy.paths.some(row => row.appid === 590380));
  assert.ok(!p.plan().candidates.some(task => task.reason.blocking_targets?.some(row => row.appid === 590380)));
  p.answerCore(coreExperienceQuestion(session, 590380, features), 'like', 'manual');
  const game = p.report().games.find(g => g.appid === 590380);
  assert.equal(game.status, 'insufficient');
  assert.ok(game.sufficiency.blocking_ids.includes('core_D2'));
});

test('실제 입력의 CLI에서는 사전 의향을 안내하고 :assess로 재평가 화면을 열되 응답 없이 취소 가능하다', async () => {
  let output = '';
  const session = actual(), before = exportResponseProfile(session);
  const sink = new Writable({ write(chunk, encoding, callback) { output += chunk.toString(); callback(); } });
  const result = await runInteractive(session, Readable.from([':cancel\n:assess 1942280\n:cancel\n:json\n:quit\n']), sink,
    { adaptiveV2: true, maxQuestions: 3 });
  assert.match(output, /같은 목적의 활동 질문은 자동 반복하지 않습니다/);
  assert.match(output, /요청하신 주요 활동 재평가/);
  assert.equal(result.adaptive.budget_accounting.new_question_count, 2);
  assert.deepEqual(exportResponseProfile(session), before);
  assert.equal(result.recommendations.games.find(g => g.appid === 1942280).status, 'insufficient');
  assert.equal(result.recommendations.games.find(g => g.appid === 262060).status, 'supported');
});

test('CLI는 실제 v14의 기존 development-response 입력을 검증해 재사용하며 별도 응답 파일이 필요 없다', () => {
  const text = execFileSync(process.execPath, ['recommender-mvp/cli.mjs', '--adaptive-v2', '--answers',
    'recommender-mvp/experiments/noita-d1d2-audit-2026-11-14/responses.recovered.development.json', '--json'],
  { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', windowsHide: true, maxBuffer: 12 * 1024 * 1024 });
  const result = JSON.parse(text);
  assert.deepEqual(result.response_profile, base.envelope.response_profile);
  assert.equal(result.response_profile.profile.version, 14);
  assert.equal(result.adaptive.budget_accounting.imported_question_count, 13);
  assert.equal(result.adaptive.budget_accounting.new_question_count, 0);
  assert.equal(result.adaptive.next_question.question.appid, 590380);
  assert.equal(result.recommendations.games.find(g => g.appid === 1942280).status, 'insufficient');
});
