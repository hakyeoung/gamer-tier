import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadBank, Session } from '../engine.mjs';
import { loadExperienceQuestions, slotKey } from '../experience-questions.mjs';
import { importResponseProfile, exportResponseProfile } from '../response-profile.mjs';
import { AdaptiveQuestionsV2 } from '../question-planner-v2.mjs';
import { reviewAdaptiveV2 } from '../experiments/review-adaptive-v2.mjs';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const current = JSON.parse(read('../profiles/current-user-adaptive-v2.json'));
const original = JSON.parse(read('../profiles/adaptive-v2-test-original.report.json'));
const observations = JSON.parse(read('../user-experience-adaptive-v2-review.json'));
const bank = await loadBank();
const D = 'combat.attack_location/1';
function make(maxQuestions = 12, payload = current) {
  const s = new Session(bank);
  importResponseProfile(s, structuredClone(payload));
  return new AdaptiveQuestionsV2(s, { registryVersion: 2, maxQuestions });
}
const question = (p, id) => p.resolve(p.registry.questions.find(q => q.id === id));

test('실제 정정은 location neutral과 redirect like를 원래 출처·이력·의미로 보존한다', () => {
  const p = make(), exported = exportResponseProfile(p.session);
  assert.deepEqual(exported, current);
  assert.equal(original.experience_answers[D], 'like');
  assert.equal(exported.experience_answers[D], 'neutral');
  const change = exported.history.find(e => e.target === `experience:${D}` && e.kind === 'correction');
  assert.deepEqual(change.before, original.provenance[`experience:${D}`]);
  assert.equal(change.after.value, 'neutral');
  assert.equal(change.source.kind, 'user_correction');
  assert.equal(change.before.source.kind, 'user_report');
  assert.equal(exported.questions.Q13.Q13_b, 'like');
  assert.deepEqual(exported.history.at(-1).before, original.provenance['Q13/Q13_b']);
  assert.equal(exported.history.at(-1).kind, 'confirmation');
  assert.equal(exported.provenance['Q13/Q13_b'].question_version, 'experience-questions/2:E_REDIRECT@2');
  const copy = new Session(bank); importResponseProfile(copy, exported);
  assert.deepEqual(exportResponseProfile(copy), exported);
});

test('공격 표시 neutral과 결과 변경 like는 섞이지 않고 기존 Into the Breach 범위만 연결한다', () => {
  const p = make();
  assert.ok(p.report().games.every(g => !g.positive.some(e => e.semantic_id === D)));
  const positives = p.report().games.filter(g => g.positive.some(e => e.facet_id === 'Q13_b'));
  assert.deepEqual(positives.map(g => g.appid), [590380]);
  assert.equal(positives[0].positive.find(e => e.facet_id === 'Q13_b').source_status, 'partial');
  assert.ok(!p.report().games.find(g => g.appid === 262060).positive.some(e => e.facet_id === 'Q13_b'));
  assert.ok(!p.plan().candidates.some(c => ['E_REDIRECT', 'E_ATTACK_LOCATION'].includes(c.question.id)));
  const q = question(p, 'E_REDIRECT');
  assert.deepEqual(q.targets.map(slotKey), ['Q13/Q13_b']);
  assert.equal(q.version, 2);
  assert.deepEqual(q.bindings.filter(b => b.usable).map(b => b.appid), [590380]);
});

test('사용자 사례는 객관적 사실·설문 응답·장르 선호로 가져올 수 없고 세 의미를 분리한다', () => {
  assert.equal(observations.runtime_integration, 'none');
  assert.equal(observations.recommendation_use, 'excluded');
  const byId = new Map(observations.observations.map(o => [o.experience_id, o]));
  assert.equal(byId.get('reflection.failure_cause_analysis/1').contextual_preference, 'neutral');
  assert.equal(byId.get('combat.learned_response_execution/1').contextual_preference, 'like');
  assert.equal(byId.get('achievement.challenge_overcome/1').contextual_preference, 'like');
  assert.match(byId.get('reflection.failure_cause_analysis/1').statement, /보스전 이전/);
  assert.match(byId.get('combat.learned_response_execution/1').statement, /희망/);
  assert.equal(observations.unconfirmed.enjoyment_of_repeated_failure_itself, 'unknown');
  const runtimeIds = new Set(loadExperienceQuestions(bank, { version: 2 }).questions.flatMap(q => q.targets.map(slotKey)));
  for (const o of observations.observations) {
    assert.equal(o.runtime_answer_slot, null);
    assert.equal(o.objective_feature_status, 'not_assessed');
    assert.equal(o.recommendation_use, 'excluded');
    assert.ok(!runtimeIds.has(`experience:${o.experience_id}`));
    const invalid = structuredClone(current);
    invalid.experience_answers[o.experience_id] = o.contextual_preference;
    assert.throws(() => importResponseProfile(new Session(bank), invalid));
  }
  for (const proposal of observations.question_proposals) {
    assert.equal(proposal.automatic_answer_migration, false);
    assert.deepEqual(proposal.game_bindings, []);
  }
  const p = make();
  const before = exportResponseProfile(p.session);
  p.plan(); p.report();
  assert.deepEqual(exportResponseProfile(p.session), before);
  assert.equal(p.session.rating('Q05_a'), undefined);
  assert.ok(p.report().games.every(g => g.worth_replaying.result === 'unknown'));
  for (const name of ['engine', 'recommendation', 'question-planner-v2', 'response-profile', 'comparison'])
    assert.doesNotMatch(read(`../${name}.mjs`), /user-experience-adaptive-v2-review\.json/);
});

test('과거 응답은 새 예산에서 제외하고 새 노출·취소는 세며 기존 응답 정정은 다시 세지 않는다', () => {
  const p = make(1);
  assert.equal(p.initialCount, 6);
  const next = p.plan().next_question;
  p.present(next); p.cancel(next);
  assert.equal(p.plan().questions_presented, 1);
  assert.equal(p.plan().stop_reason.code, 'total_question_limit');
  assert.equal(p.plan().budget_accounting.new_question_count, 1);
  assert.equal(p.plan().budget_accounting.remaining_question_count, 0);
  assert.ok(p.plan().stop_reason.user_resolvable_blocking_gap_count > 0);
  p.answerExperience(question(p, 'E_REDIRECT'), { Q13_b: 'like' });
  p.answerExperience(question(p, 'E_ATTACK_LOCATION'), { [D]: 'neutral' });
  assert.equal(p.plan().questions_presented, 1);
  assert.equal(make(6).plan().stop_reason, null);
  assert.equal(make(5).plan().budget_accounting.remaining_question_count, 5);
});

test('일부만 가져온 묶음 질문은 미응답 의미를 버리지 않고 기존 노출로 이어간다', () => {
  const seed = { questions: { Q04: { Q04_a: 'neutral' } }, core_experiences: {} };
  const p = make(12, seed);
  // Use the registry's own exposure provenance to reproduce a partial import.
  p.session.responseProfile.entries['Q04/Q04_a'].question_version = 'experience-questions/2:E_ORIENTATION@1';
  const copy = make(12, exportResponseProfile(p.session));
  const q = copy.plan().candidates.find(task => task.question.id === 'E_ORIENTATION').question;
  assert.equal(q.id, 'E_ORIENTATION');
  assert.deepEqual(q.targets.map(slotKey), ['Q04/Q04_b']);
  assert.equal(copy.initialCount, 1);
  copy.answerExperience(q, { Q04_b: 'neutral' });
  assert.equal(copy.seen.size, 1);
  assert.equal(copy.plan().budget_accounting.new_question_count, 1);
  assert.equal(copy.session.rating('Q04_a'), 'neutral');
  assert.equal(copy.session.rating('Q04_b'), 'neutral');
});

test('기존 묶음 질문의 한 항목을 새 문구로 수정한 뒤 다시 읽어도 예산이 늘지 않는다', () => {
  const p = make(12, { questions: { Q01: { Q01_a: 'like', Q01_b: 'neutral' } } });
  const count = p.initialCount;
  p.answerExperience(question(p, 'E_MANUAL'), { Q01_a: 'neutral' });
  assert.equal(p.seen.size, count);
  const reloaded = make(12, exportResponseProfile(p.session));
  assert.equal(reloaded.initialCount, count);
  assert.equal(reloaded.session.rating('Q01_a'), 'neutral');
  assert.ok(!reloaded.plan().candidates.some(c => ['E_MANUAL', 'E_AUTO_MOVE'].includes(c.question.id)));
});

test('새 세션 예산의 경로는 필수 부족을 먼저 확인하며 neutral·unknown에서 충분 판정을 만들지 않는다', async () => {
  const before = JSON.parse(read('../experiments/adaptive-v2-user-review-before.json'));
  const after = await reviewAdaptiveV2();
  assert.equal(after.max_questions, before.max_questions);
  assert.equal(after.actual_replay.initial.initial_count, 6);
  assert.deepEqual(after.actual_replay.steps, []);
  assert.match(after.actual_replay.stopped_before_unreported_question, /E_TURN/);
  for (const row of after.synthetic) {
    const old = before.synthetic.find(s => s.response === row.response);
    assert.equal(row.profile_kind, 'synthetic');
    // The old cap included six imported questions; it is not an equal-new-
    // exposure comparison. Exhausted useful questions may stop below the cap.
    assert.ok(row.result.questions_presented <= 12);
    assert.ok(row.result.questions_presented >= old.result.questions_presented - 6);
    assert.equal(row.result.stop_reason.code, row.result.questions_presented === 12 ? 'total_question_limit' : 'data_review_required');
    for (const step of row.path) assert.ok(step.reason.budget_context);
    if (['like', 'neutral', 'avoid'].includes(row.response)) {
      const reserved = row.path.find(s => s.reason.budget_context.protects_blocking_scope);
      assert.equal(reserved.reason.budget_context.selection_stage, 'answerable_requirement');
    }
    if (['neutral', 'unknown'].includes(row.response)) assert.equal(row.result.status_counts.insufficient, 10);
  }
});

test('실제 프로필 CLI는 예산을 설명하고 JSON·기존 response-profile/1과 호환된다', () => {
  const args = ['recommender-mvp/cli.mjs', '--adaptive-v2', '--answers', 'recommender-mvp/profiles/current-user-adaptive-v2.json'];
  const options = { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', windowsHide: true, maxBuffer: 10 * 1024 * 1024 };
  const json = JSON.parse(execFileSync(process.execPath, [...args, '--json'], options));
  assert.deepEqual(json.response_profile, current);
  assert.equal(json.adaptive.budget_accounting.imported_question_count, 6);
  const text = execFileSync(process.execPath, [...args, '--recommend'], options);
  assert.match(text, /과거 응답의 질문 6개는 재사용/);
  assert.match(text, /이번 세션 새 질문 0\/12개/);
});

test('회귀 실행은 고정 게임 사실·과거 질문과 actual fixture를 변경하지 않는다', async () => {
  const paths = ['../../questions/roguelike_10games_features_v010.json', '../../questions/roguelike_question_bank_v03.json',
    '../scenarios.mjs', '../experience-questions-v1.json', '../experience-questions-v2.json',
    '../profiles/current-user-reported.json', '../profiles/current-user-clarified-information.json'];
  const hash = p => createHash('sha256').update(read(p)).digest('hex');
  const hashes = paths.map(hash);
  await reviewAdaptiveV2();
  assert.deepEqual(paths.map(hash), hashes);
});
