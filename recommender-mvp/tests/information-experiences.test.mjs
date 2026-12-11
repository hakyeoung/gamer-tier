import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable, Writable } from 'node:stream';
import { loadBank, Session } from '../engine.mjs';
import { loadRecommendationFeatures, coreExperienceQuestion } from '../recommendation.mjs';
import { AdaptiveQuestionsV2 } from '../question-planner-v2.mjs';
import { loadExperienceQuestions } from '../experience-questions.mjs';
import { loadInformationExperiences, resolveInformationExperience, informationSlot } from '../information-experiences.mjs';
import { importResponseProfile, exportResponseProfile, initializeResponseProfile, recordScopedAnswers } from '../response-profile.mjs';
import { runInteractive } from '../cli.mjs';

const bank = await loadBank(), features = loadRecommendationFeatures(bank);
const A = 'combat.attack_cue/1', B = 'combat.pattern_prediction/1', C = 'combat.action_disclosure/1', D = 'combat.attack_location/1';
const ids = { [A]: 'E_ATTACK_CUE', [B]: 'E_PATTERN_PREDICTION', [C]: 'E_ACTION_DISCLOSURE', [D]: 'E_ATTACK_LOCATION' };
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const original = JSON.parse(read('../profiles/information-test-original.report.json'));
const clarified = JSON.parse(read('../profiles/current-user-clarified-information.json'));
const originalBase = JSON.parse(read('../profiles/current-user-reported.json'));
const make = (questions = {}, options = {}) => {
  const session = new Session(bank);
  if (Object.keys(questions).length) session.importAnswers(questions);
  initializeResponseProfile(session, { id: 'synthetic:information', version: 1, kind: 'synthetic', source: { kind: 'synthetic_test' } });
  return new AdaptiveQuestionsV2(session, { maxQuestions: 30, ...options, registryVersion: 2 });
};
const give = (p, semantic, response) => {
  const q = p.resolve(p.registry.questions.find(q => q.id === ids[semantic]));
  return p.answerExperience(q, { [semantic]: response });
};
const game = (p, id) => p.report().games.find(g => g.appid === id);
const basics = { Q04: { Q04_a: 'neutral', Q04_b: 'neutral' }, Q01: { Q01_a: 'neutral', Q01_b: 'neutral' },
  Q02: { Q02_a: 'neutral', Q02_b: 'neutral', Q02_c: 'avoid' } };
const cliOptions = { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', windowsHide: true, maxBuffer: 10 * 1024 * 1024 };
const cli = args => JSON.parse(execFileSync(process.execPath, ['recommender-mvp/cli.mjs', ...args, '--json'], cliOptions));

test('현재 목록은 네 독립 ID·의미·저장 범위를 사용하고 혼합 ID는 보관 목록에만 남긴다', () => {
  const current = loadExperienceQuestions(bank, { version: 2 }), archive = loadExperienceQuestions(bank);
  assert.ok(!current.questions.some(q => ['E_MOTION', 'E_FORECAST'].includes(q.id)));
  assert.ok(archive.questions.some(q => q.id === 'E_MOTION' && q.version === 1));
  assert.ok(archive.questions.some(q => q.id === 'E_FORECAST' && q.version === 1));
  for (const semantic of [A, B, C, D]) {
    const q = current.questions.find(q => q.id === ids[semantic]);
    assert.deepEqual(q.targets.map(t => t.experience_id), [semantic]);
    assert.ok(!q.targets.some(t => t.question_id || t.facet_id));
  }
});

test('패턴 like가 전조 like나 구 Q12·Q10 응답으로 변환되지 않는다', () => {
  const p = make(); give(p, B, 'like');
  assert.equal(p.session.experienceAnswers.get(B), 'like');
  assert.equal(p.session.experienceAnswers.has(A), false);
  assert.equal(p.session.rating('Q10_b'), undefined);
  assert.equal(p.session.rating('Q12_a'), undefined);
  assert.ok(p.plan().candidates.some(t => t.question.id === ids[A]));
});

test('행동 공개 neutral이 위치 예고 응답으로 복사되지 않는다', () => {
  const p = make(); give(p, C, 'neutral');
  assert.equal(p.session.experienceAnswers.has(D), false);
  assert.equal(p.session.rating('Q10_a'), undefined);
  assert.ok(p.plan().candidates.some(t => t.question.id === ids[D]));
  assert.ok(p.report().games.every(g => !g.concerns.some(e => e.semantic_id === C)));
});

test('구 혼합 응답과 Q12_a like는 원본으로 보존하며 새 의미의 응답·긍정으로 재사용하지 않는다', () => {
  const p = make({ Q10: { Q10_a: 'like', Q10_b: 'like' }, Q12: { Q12_a: 'like' } });
  assert.equal(p.session.experienceAnswers, undefined);
  assert.equal(p.report().legacy_information_records.length, 3);
  assert.ok(p.report().games.every(g => !g.positive.some(e => e.semantic_id || ['Q10_a', 'Q10_b', 'Q12_a'].includes(e.facet_id))));
  for (const semantic of [A, B, C, D]) assert.ok(p.plan().candidates.some(t => t.question.id === ids[semantic]));
  assert.equal(p.session.rating('Q10_a'), 'like');
});

test('A는 확인된 모션 전조만 연결하며 Hand of Fate의 표시 신호는 보류한다', () => {
  const p = make(); give(p, A, 'like');
  const positives = p.report().games.filter(g => g.positive.some(e => e.semantic_id === A));
  assert.deepEqual(positives.map(g => g.appid), [247080]);
  assert.equal(positives[0].positive.find(e => e.semantic_id === A).source_status, 'partial');
  assert.ok(game(p, 266510).information_assessments.some(e => e.semantic_id === A && e.connection === 'deferred'));
});

test('B는 반복 패턴 또는 추가적인 단일 행동 근거가 있는 범위만 연결한다', () => {
  const p = make(); give(p, B, 'like');
  assert.deepEqual(p.report().games.filter(g => g.positive.some(e => e.semantic_id === B)).map(g => g.appid), [247080, 262060]);
  const dd = game(p, 262060).positive.find(e => e.semantic_id === B);
  assert.equal(dd.basis, 'bounded_rule_inference');
  assert.equal(dd.source_status, 'partial');
  assert.equal(dd.sources.length, 2);
  assert.match(dd.scope_or_note, /일부 적/);
  assert.ok(!game(p, 646570).positive.some(e => e.semantic_id === B));
  assert.match(game(p, 646570).information_assessments.find(e => e.semantic_id === B).reason, /이후 행동/);
});

test('행동 조건 학습만 남고 단일 행동 근거가 없으면 DD의 예측 연결도 보류한다', () => {
  const data = structuredClone(features);
  const dd = data.games.find(g => g.appid === 262060);
  dd.dimensions.D3.description = '파티 전투와 준비만 기록된 가상 불완전 문서';
  const p = make({}, { features: data }); give(p, B, 'like');
  assert.ok(!game(p, 262060).positive.some(e => e.semantic_id === B));
  const binding = resolveInformationExperience(B, bank, data).bindings.find(b => b.appid === 262060);
  assert.equal(binding.usable, false);
  assert.equal(binding.dimensions.find(d => d.dimension === 'D6B').claim_supported, true);
  assert.equal(binding.dimensions.find(d => d.dimension === 'D3').claim_supported, false);
});

test('C와 D는 서로 다른 확인 내용만 연결하며 공개 내용 전체나 모든 위험으로 확대하지 않는다', () => {
  const p = make(); give(p, C, 'like'); give(p, D, 'like');
  assert.deepEqual(p.report().games.filter(g => g.positive.some(e => e.semantic_id === C)).map(g => g.appid), [646570]);
  assert.deepEqual(p.report().games.filter(g => g.positive.some(e => e.semantic_id === D)).map(g => g.appid), [590380]);
  assert.equal(game(p, 646570).positive.find(e => e.semantic_id === C).source_status, 'partial');
  assert.match(game(p, 646570).positive.find(e => e.semantic_id === C).limits.join(' '), /의도가 바뀔/);
  assert.equal(game(p, 590380).positive.find(e => e.semantic_id === D).source_status, 'confirmed');
  assert.match(game(p, 590380).positive.find(e => e.semantic_id === D).limits.join(' '), /모든 환경/);
});

test('질문 계획과 추천은 같은 연결 검토를 사용하고 근거가 없으면 이유를 기록한다', () => {
  const data = structuredClone(features);
  data.games.find(g => g.appid === 247080).dimensions.D6B.status = 'unknown';
  data.games.find(g => g.appid === 262060).dimensions.D3.status = 'unknown';
  const p = make({}, { features: data });
  const q = p.resolve(p.registry.questions.find(q => q.id === ids[B]));
  assert.ok(q.bindings.every(b => !b.usable));
  assert.ok(!p.plan().candidates.some(t => t.question.id === ids[B]));
  assert.ok(p.plan().deferred.some(e => e.question_id === ids[B] && e.reason === 'no_scoped_feature_evidence'));
  give(p, B, 'like');
  assert.ok(p.report().games.every(g => !g.positive.some(e => e.semantic_id === B)));
});

test('네 경험에 서로 다른 응답이 있어도 정상이며 긍정이 별도 회피를 삭제하지 않는다', () => {
  const p = make();
  for (const [semantic, value] of [[A, 'avoid'], [B, 'like'], [C, 'neutral'], [D, 'unknown']]) give(p, semantic, value);
  const crypt = game(p, 247080);
  assert.ok(crypt.positive.some(e => e.semantic_id === B));
  assert.ok(crypt.concerns.some(e => e.semantic_id === A));
  assert.equal(p.session.experienceAnswers.get(C), 'neutral');
  assert.equal(p.session.experienceAnswers.get(D), 'unknown');
  assert.ok(p.report().games.every(g => g.worth_replaying.result === 'unknown'));
});

test('패턴 학습 선호는 관련 행동 제한 질문의 우선순위를 바꾸며 위치 선호를 만들지 않는다', () => {
  const neutral = make(basics), like = make(basics);
  give(neutral, B, 'neutral'); give(like, B, 'like');
  give(neutral, C, 'neutral'); give(like, C, 'neutral');
  const optional = p => p.plan().candidates.filter(task => task.reason.budget_context.selection_stage === 'optional_exploration');
  assert.notEqual(optional(neutral)[0].key, optional(like)[0].key);
  assert.equal(optional(like)[0].question.id, 'E_LIMIT_ACTION');
  assert.ok(optional(like)[0].reason.matched_followups.some(c => c.experience_id === B && c.response === 'like'));
  assert.equal(like.plan().next_question.reason.budget_context.selection_stage, 'answerable_requirement');
  assert.equal(like.session.rating('Q13_a'), undefined);
  assert.equal(like.session.experienceAnswers.has(A), false);
  assert.equal(like.session.experienceAnswers.has(D), false);
});

test('한정된 질문을 모두 강제하지 않고 상한·중복 방지·명시적 수정을 유지한다', () => {
  const p = make({}, { maxQuestions: 1 });
  const first = p.plan().next_question.question;
  p.answerExperience(first, Object.fromEntries(first.targets.map(t => [t.facet_id, 'neutral'])));
  assert.equal(p.plan().stop_reason.code, 'total_question_limit');
  assert.equal(p.session.experienceAnswers, undefined);
  const other = make(); give(other, B, 'unknown');
  assert.ok(!other.plan().candidates.some(t => t.question.id === ids[B]));
  const count = other.seen.size; give(other, B, 'like');
  assert.equal(other.seen.size, count);
});

test('실제 정정 프로필은 새 두 값만 기록하고 A/D 및 다른 사용자 응답을 생성하지 않는다', () => {
  assert.deepEqual(clarified.questions, originalBase.questions);
  assert.deepEqual(clarified.experience_answers, { [B]: 'like', [C]: 'neutral' });
  assert.ok(!Object.hasOwn(clarified.experience_answers, A));
  assert.ok(!Object.hasOwn(clarified.experience_answers, D));
  assert.equal(clarified.profile.id, originalBase.profile.id);
  assert.equal(clarified.profile.version, 3);
  for (const event of clarified.history) {
    assert.equal(event.kind, 'scope_clarification');
    assert.equal(event.before, null); // New meaning, not a fabricated same-slot old value.
    assert.equal(event.source.kind, 'user_correction');
    assert.equal(event.clarified_from[0].response, 'neutral');
    assert.match(event.clarified_from[0].document, /original.report/);
  }
  assert.deepEqual(original.questions, { Q10: { Q10_a: 'neutral', Q10_b: 'neutral' } });
  assert.equal(original.profile.source.kind, 'user_report');
  assert.equal(original.history.length, 0);
});

test('정정 프로필·출처·원본 참조를 왕복하며 기존 프로필 파일을 변경하지 않는다', () => {
  const before = read('../profiles/current-user-reported.json');
  const session = new Session(bank); importResponseProfile(session, clarified);
  assert.deepEqual(exportResponseProfile(session), clarified);
  const p = new AdaptiveQuestionsV2(session, { registryVersion: 2 });
  assert.equal(p.plan().questions_presented, 0);
  assert.equal(p.plan().budget_accounting.imported_question_count, 4);
  assert.ok(!p.plan().candidates.some(t => [ids[B], ids[C]].includes(t.question.id)));
  assert.ok(p.plan().candidates.some(t => t.question.id === ids[A]));
  assert.ok(p.plan().candidates.some(t => t.question.id === ids[D]));
  assert.equal(read('../profiles/current-user-reported.json'), before);
});

test('원본 v1 혼합 프로필은 여전히 읽지만 새 질문에서 이미 답한 것으로 취급하지 않는다', () => {
  const session = new Session(bank); importResponseProfile(session, original);
  const p = new AdaptiveQuestionsV2(session, { registryVersion: 2 });
  assert.equal(p.plan().questions_presented, 0);
  assert.equal(p.plan().budget_accounting.imported_question_count, 2);
  assert.equal(p.report().legacy_information_records.length, 2);
  assert.equal(p.session.experienceAnswers, undefined);
  for (const semantic of [A, B, C, D]) assert.ok(p.plan().candidates.some(t => t.question.id === ids[semantic]));
  assert.deepEqual(exportResponseProfile(session), original);
});

test('의미 유지 문구 버전은 원래 저장 범위를 유지하고 기존 응답의 재질문을 만들지 않는다', () => {
  const p = make({ Q01: { Q01_a: 'like', Q01_b: 'neutral' }, Q05: { Q05_a: 'like', Q05_b: 'neutral' } });
  for (const id of ['E_MANUAL', 'E_AUTO_MOVE', 'E_PREPARE', 'E_RESPOND', 'E_REDIRECT', 'E_BEAT_COMFORT']) {
    const old = loadExperienceQuestions(bank).questions.find(q => q.id === id), current = p.registry.questions.find(q => q.id === id);
    assert.deepEqual(current.targets, old.targets);
    assert.equal(current.version, 2);
  }
  assert.ok(!p.plan().candidates.some(t => ['E_MANUAL', 'E_AUTO_MOVE', 'E_PREPARE', 'E_RESPOND'].includes(t.question.id)));
});

test('독립 응답·정정의 잘못된 의미나 출처는 원자적으로 거부한다', () => {
  const p = make(), before = exportResponseProfile(p.session);
  assert.throws(() => recordScopedAnswers(p.session, [{ experience_id: 'unknown-scope' }], { 'unknown-scope': 'like' }, { id: 'x', version: 'x' }));
  assert.throws(() => recordScopedAnswers(p.session, [{ experience_id: B }], { [B]: 'like' }, { id: ids[B], version: 'x', source: { kind: 'invented' } }));
  assert.throws(() => recordScopedAnswers(p.session, [{ experience_id: B }], { [B]: 'like' }, { id: ids[A], version: `experience-questions/2:${ids[A]}@1` }));
  assert.deepEqual(exportResponseProfile(p.session), before);
  const invalid = structuredClone(clarified); invalid.history[0].clarified_from = [];
  const empty = new Session(bank); assert.throws(() => importResponseProfile(empty, invalid));
  assert.equal(empty.answers.size, 0);
  assert.equal(empty.experienceAnswers, undefined);
});

test('관찰된 조건·핵심 특징의 미확인을 선호 응답으로 해소하지 않는다', () => {
  const data = structuredClone(features);
  data.games.find(g => g.appid === 262060).dimensions.D2.status = 'unknown';
  const p = make({}, { features: data }); give(p, B, 'like');
  p.answerCore(coreExperienceQuestion(p.session, 262060, data), 'like');
  assert.equal(game(p, 262060).status, 'insufficient');
  assert.ok(game(p, 262060).sufficiency.blocking_ids.includes('core_D2'));
});

test('같은 독립 입력은 동일한 질문·이유를 생성하고 계산은 사용자 기록을 변경하지 않는다', () => {
  const a = make(basics), b = make(basics);
  give(a, B, 'like'); give(b, B, 'like'); give(a, C, 'neutral'); give(b, C, 'neutral');
  const before = exportResponseProfile(a.session);
  assert.deepEqual(a.snapshot(), b.snapshot());
  a.plan(); a.report();
  assert.deepEqual(exportResponseProfile(a.session), before);
});

test('실제 CLI는 새 목록과 두 미응답을 내보내며 비교에서도 혼합 응답을 새 근거로 쓰지 않는다', () => {
  const json = cli(['--adaptive-v2', '--answers', 'recommender-mvp/profiles/current-user-clarified-information.json', '--compare', '262060', '646570']);
  assert.equal(json.adaptive.question_schema_version, 'experience-questions/2');
  assert.deepEqual(json.response_profile.experience_answers, { [B]: 'like', [C]: 'neutral' });
  assert.ok(json.comparison.left.information_matches.some(e => e.semantic_id === B));
  assert.ok(!json.comparison.right.information_matches.some(e => e.semantic_id === B));
  assert.match(json.comparison.information_notice, /자동|재사용/);
  const archive = cli(['--adaptive-v2', '--answers', 'recommender-mvp/profiles/information-test-original.report.json']);
  assert.equal(archive.recommendations.legacy_information_records.length, 2);
  assert.equal(archive.response_profile.experience_answers, undefined);
});

test('대화형 새 독립 질문 입력·수정·JSON과 상한이 함께 동작한다', async () => {
  const p = make(basics);
  // Resolve the answerable core slots in this synthetic case so optional
  // information questions can be exercised without assuming the old ordering.
  for (const appid of [1942280, 590380, 262060]) p.answerCore(coreExperienceQuestion(p.session, appid), 'neutral');
  const next = p.plan().next_question;
  assert.ok(next.question.targets[0].experience_id);
  let output = '';
  const sink = new Writable({ write(chunk, encoding, cb) { output += chunk.toString(); cb(); } });
  const snapshot = await runInteractive(p.session, Readable.from([`1\n:edit ${next.question.id}\n3\n:json\n:quit\n`]), sink,
    { adaptiveV2: true, maxQuestions: 20 });
  assert.equal(snapshot.response_profile.experience_answers[next.question.targets[0].experience_id], 'neutral');
  assert.ok(snapshot.response_profile.history.some(e => e.kind === 'correction'));
  assert.match(output, /이미|현재|예정|위치|행동/);
  assert.equal(snapshot.adaptive.stop_reason.code, 'user_stopped');
});

test('새 의미의 like를 avoid로 정정하면 원본·출처를 보존하며 해당 의미의 긍정만 우려로 바뀐다', () => {
  const session = new Session(bank); importResponseProfile(session, clarified);
  const p = new AdaptiveQuestionsV2(session, { registryVersion: 2 });
  give(p, B, 'avoid');
  for (const id of [247080, 262060]) {
    assert.ok(!game(p, id).positive.some(e => e.semantic_id === B));
    assert.ok(game(p, id).concerns.some(e => e.semantic_id === B && e.response_provenance.source.kind === 'user_correction'));
  }
  const exported = exportResponseProfile(session);
  assert.deepEqual(exported.history.slice(0, 2), clarified.history);
  assert.equal(exported.history.at(-1).before.value, 'like');
  assert.equal(exported.history.at(-1).after.value, 'avoid');
  assert.equal(exported.experience_answers[C], 'neutral');
  assert.ok(!Object.hasOwn(exported.experience_answers, A) && !Object.hasOwn(exported.experience_answers, D));
  assert.ok(game(p, 262060).concerns.some(e => e.facet_id === 'Q08_b'));
});

test('비대화형 사람용 compare도 출력 전에 새 의미 목록을 활성화한다', () => {
  const output = execFileSync(process.execPath, ['recommender-mvp/cli.mjs', '--adaptive-v2', '--answers',
    'recommender-mvp/profiles/information-test-original.report.json', '--compare', '247080', '266510'], cliOptions);
  assert.match(output, /독립 정보 경험 비교/);
  assert.match(output, /과거 혼합 문항/);
});

test('실제 특징·질문 은행·역사 actual·보관 질문은 이번 작업에서 변경되지 않는다', () => {
  const paths = ['../../questions/roguelike_10games_features_v010.json', '../../questions/roguelike_question_bank_v03.json', '../scenarios.mjs', '../experience-questions-v1.json'];
  const hashes = paths.map(path => createHash('sha256').update(read(path)).digest('hex'));
  const p = make(); for (const id of [A, B, C, D]) give(p, id, 'neutral'); p.plan();
  assert.deepEqual(paths.map(path => createHash('sha256').update(read(path)).digest('hex')), hashes);
  assert.deepEqual(loadInformationExperiences().map(e => e.id), [A, B, C, D]);
  assert.equal(p.session.rating('Q12_a'), undefined);
});
