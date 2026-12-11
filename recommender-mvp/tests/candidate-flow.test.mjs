import { preservedInputBytes } from '../preserved-inputs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { createHash } from 'node:crypto';
import { CandidateFlow, runCandidateFlow, formatCard, formatActivity, formatAssessment } from '../experiments/candidate-flow-2026-11-14/flow.mjs';
import { loadFlowInputs } from '../experiments/candidate-flow-2026-11-14/inputs.mjs';
import { runCLI } from '../experiments/candidate-flow-2026-11-14/cli.mjs';
import { createDevelopmentSession } from '../development-session.mjs';
import { coreExperienceQuestion } from '../recommendation.mjs';
import { exportResponseProfile } from '../response-profile.mjs';
import { runDevelopmentCLI } from '../cli-development.mjs';

const inputs = await loadFlowInputs();
const profile = inputs.envelope.response_profile;
const root = new URL('../../', import.meta.url), base = 'recommender-mvp/experiments/candidate-flow-2026-11-14/';
const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
function syntheticInputs() {
  const envelope = structuredClone(inputs.envelope), p = envelope.response_profile;
  p.profile = { ...p.profile, id: 'synthetic-flow-test', kind: 'synthetic', source: { kind: 'synthetic_test', reference: 'boundary-test-only' } };
  p.history = [];
  for (const entry of Object.values(p.provenance)) entry.source = { ...p.profile.source };
  return { ...inputs, envelope };
}
const make = () => new CandidateFlow({ ...syntheticInputs(), id: 'synthetic-flow-test', clock: () => '2026-11-14T00:00:00.000Z' });
const official = (flow, id) => flow.snapshot().current_recommendation.games.find(g => g.appid === id);
const answers = flow => flow.snapshot().response_envelope.response_profile;

test('실제 v13에서 첫 후보 표시에는 게임별 활동 평가를 요구하지 않고 10개 원래 순서 유지', async () => {
  const flow = new CandidateFlow(inputs), original = structuredClone(inputs.envelope), output = [];
  const before = flow.snapshot();
  const result = await runCandidateFlow(flow, { read: async () => null, write: text => output.push(text) });
  assert.equal(result.metrics.candidates_presented, 10);
  assert.equal(result.metrics.activity_questions_presented, 0);
  assert.equal(result.metrics.explicit_new_activity_answers, 0);
  assert.deepEqual(flow.cards().map(g => g.appid), inputs.input.bank.metadata.games.map(g => g.appid));
  assert.deepEqual(answers(flow), profile); assert.deepEqual(inputs.envelope, original);
  assert.deepEqual(result.current_recommendation, before.initial_recommendation);
  assert.ok(!output.join('\n').includes('주요 활동의 예상 선호'));
  const noPositive = formatCard(flow.card(2379780));
  assert.match(noPositive, /미확인 — 긍정으로 취급하지 않음/);
  assert.match(noPositive, /확정 추천 아님/);
});

test('보류·관심 없음·이유 원문은 별도 탐색 반응이며 응답이나 메커니즘으로 변환되지 않음', () => {
  const flow = make(), before = flow.snapshot(), raw = '  원문: 그냥 지금은 안 끌림  ';
  flow.reaction(1942280, 'not_interested', raw);
  flow.reaction(881100, 'defer');
  const report = flow.snapshot(), reaction = report.events[0];
  assert.equal(reaction.reason_raw, raw); assert.equal(reaction.reason_mechanism_review, 'not_reviewed');
  assert.equal(reaction.converted_to_core_or_mechanism_preference, false);
  assert.deepEqual(report.response_envelope, before.response_envelope);
  assert.deepEqual(report.current_recommendation, before.current_recommendation);
  assert.throws(() => flow.prepareActivity(1942280), /learn_more/);
  flow.reaction(1942280, 'learn_more'); // Explicit revisit; exclusion was not a persistent preference.
  assert.equal(flow.prepareActivity(1942280).kind, 'question');
});

test('선택한 미응답 후보만 원래 질문·범위·evidence_ref로 질문하며 선택만으로 답을 만들지 않음', () => {
  const flow = make(), before = answers(flow);
  flow.reaction(1942280, 'learn_more', '합성 이유');
  const q = flow.prepareActivity(1942280);
  const session = createDevelopmentSession(inputs.input, syntheticInputs().envelope);
  assert.deepEqual(q.question, coreExperienceQuestion(session, 1942280));
  assert.deepEqual(answers(flow), before);
  assert.match(formatActivity(q.question), /실제 플레이 경험을 묻는 질문은 아닙니다/);
  assert.match(formatActivity(q.question), /confirmed/);
  assert.throws(() => flow.reaction(881100, 'learn_more'), /pending/);
  assert.throws(() => flow.answerActivity(881100, 'like'), /matching/);
  assert.throws(() => flow.answerActivity(1942280, 'maybe'), /like/);
  assert.deepEqual(answers(flow), before);
});

test('합성 더 알아보기와 활동 avoid는 공존하며 기존 엔진만 conflict를 계산', () => {
  const flow = make(), before = answers(flow), original = flow.snapshot().current_recommendation;
  flow.reaction(1942280, 'learn_more', '합성: 긍정과 우려를 모두 보고 확인'); flow.prepareActivity(1942280);
  const event = flow.answerActivity(1942280, 'avoid');
  assert.equal(event.selection_reaction, 'learn_more'); assert.equal(event.activity_answer.response, 'avoid');
  assert.equal(event.official.status, 'conflict'); assert.equal(event.reaction_and_activity_are_distinct, true);
  assert.ok(event.discovery_evidence.confirmed_positive_elements.length);
  assert.ok(event.discovery_evidence.concerns.some(g => g.semantic_key.startsWith('spatial:')));
  assert.equal(event.spatial_shadow_used_in_official_calculation, false);
  assert.equal(answers(flow).profile.version, before.profile.version + 1);
  assert.deepEqual(answers(flow).questions, before.questions);
  assert.deepEqual(answers(flow).experience_answers, before.experience_answers);
  for (const row of original.games.filter(g => g.appid !== 1942280)) assert.deepEqual(official(flow, row.appid), row);
  const key = `core:1942280:${event.activity_answer.evidence_ref}`;
  assert.equal(answers(flow).provenance[key].source.kind, 'synthetic_test');
  assert.match(formatAssessment(event), /공식 판단: insufficient → conflict/);
});

test('선택 이후 like·neutral·unknown은 명시적 응답만 저장하고 동일 규칙으로 평가: 합성 경계', () => {
  for (const [value, status] of [['like', 'supported'], ['neutral', 'insufficient'], ['unknown', 'insufficient']]) {
    const flow = make(); flow.reaction(590380, 'learn_more'); flow.prepareActivity(590380);
    const event = flow.answerActivity(590380, value);
    assert.equal(event.official.status, status);
    assert.equal(answers(flow).core_experiences[590380].response, value);
    assert.equal(flow.snapshot().kind, 'synthetic_boundary_example');
  }
});

test('partial 객관 특징은 새 활동 like로 해소되지 않고 Isaac 원본 insufficient도 유지', () => {
  const flow = make(); flow.reaction(881100, 'learn_more'); const q = flow.prepareActivity(881100);
  assert.ok(q.question.context.some(row => row.status === 'partial'));
  const event = flow.answerActivity(881100, 'like');
  assert.equal(event.official.status, 'insufficient');
  assert.ok(event.remaining_blocking_ids.includes('core_D1')); assert.ok(event.remaining_blocking_ids.includes('core_D2'));
  assert.ok(!event.remaining_blocking_ids.includes('core_preference'));
  flow.reaction(250900, 'learn_more'); const reused = flow.prepareActivity(250900);
  assert.equal(reused.kind, 'existing_answer_reused'); assert.equal(reused.assessment.official.status, 'insufficient');
});

test('DD like·StS neutral 등 기존 core 답은 재질문·덮어쓰기 없이 재사용하고 원본 정책 유지', () => {
  const flow = new CandidateFlow(inputs), before = answers(flow);
  for (const id of [262060, 646570]) {
    flow.reaction(id, 'learn_more'); const result = flow.prepareActivity(id);
    assert.equal(result.kind, 'existing_answer_reused');
    assert.equal(result.assessment.activity_answer.response, before.core_experiences[id].response);
  }
  assert.equal(official(flow, 262060).status, 'caution'); assert.equal(official(flow, 646570).status, 'insufficient');
  assert.deepEqual(answers(flow), before); assert.equal(answers(flow).questions.Q08.Q08_b, 'avoid');
  assert.equal(flow.snapshot().metrics.activity_questions_presented, 0);
  assert.equal(flow.snapshot().metrics.existing_activity_answers_reused, 2);
});

test('질문 건너뛰기와 EOF는 unknown 응답조차 생성하지 않고 중단 이력을 남김', async () => {
  const flow = make(), before = answers(flow);
  const input = ['select 1942280', '합성 이유', ':back', 'select 590380', '', null];
  const out = await runCandidateFlow(flow, { read: async () => input.shift(), write: () => {} });
  assert.equal(out.metrics.activity_questions_presented, 2); assert.equal(out.metrics.explicit_new_activity_answers, 0);
  assert.equal(out.pending_activity, null); assert.deepEqual(answers(flow), before);
  assert.equal(out.events.filter(e => e.type === 'activity_question_skipped').length, 2);
});

test('순위 없이 선택·보류·제외하고 입력 오류·명령 취소가 답을 만들지 않음: 합성 CLI 흐름', async () => {
  const flow = make(), lines = ['bogus', 'select 999999999', 'hold 881100', ':cancel', 'exclude 2379780', '합성 관심 없음',
    'select 1942280', '  합성 이유 그대로  ', 'wrong', '3', 'show 1942280', ':quit'], output = [];
  const out = await runCandidateFlow(flow, { read: async () => lines.shift() ?? null, write: text => output.push(text) });
  assert.equal(out.metrics.activity_questions_presented, 1); assert.equal(out.metrics.explicit_new_activity_answers, 1);
  assert.equal(out.events.filter(e => e.type === 'candidate_reaction').length, 2);
  assert.equal(out.events.find(e => e.reaction === 'learn_more').reason_raw, '  합성 이유 그대로  ');
  assert.equal(answers(flow).core_experiences[1942280].response, 'neutral');
  assert.ok(!answers(flow).core_experiences[2379780]);
  assert.match(output.join('\n'), /기존 추천 판단/); assert.match(output.join('\n'), /관심 없음/);
  assert.equal(out.metrics.actual_question_burden_reduction, 'not_measured');
});

test('개발용 저장은 새 디렉터리에만 수행하고 분기 응답을 기존 계약으로 다시 불러올 수 있음', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'candidate-flow-test-')), output = join(parent, 'new-run');
  const stdin = Readable.from(['select 1942280\n합성 저장 검사\nunknown\n:quit\n']);
  const stdout = new Writable({ write(chunk, encoding, done) { done(); } });
  const result = await runCLI(['--output', output], { stdin, stdout, loadInputs: async () => syntheticInputs() });
  const envelope = JSON.parse(readFileSync(join(output, 'responses.development.json'), 'utf8'));
  const restored = createDevelopmentSession(inputs.input, envelope);
  assert.deepEqual(exportResponseProfile(restored), result.response_envelope.response_profile);
  assert.equal(result.kind, 'synthetic_boundary_example');
  assert.equal(envelope.response_profile.core_experiences[1942280].response, 'unknown');
  assert.equal(envelope.response_profile.provenance[`core:1942280:${envelope.response_profile.core_experiences[1942280].evidence_ref}`].source.kind, 'synthetic_test');
  const existing = join(parent, 'existing'); mkdirSync(existing);
  await assert.rejects(runCLI(['--output', existing], { stdin: Readable.from([]), stdout, loadInputs: async () => syntheticInputs() }), /EEXIST/);
  assert.equal(existsSync(join(existing, 'workflow.json')), false);
  await assert.rejects(runCLI(['--catalog', 'anything']), /Only --output/);
});

test('미승인 게임·다른 카탈로그를 거부하고 공개 스냅샷 수정이 내부 응답으로 전파되지 않음', () => {
  const flow = make();
  assert.throws(() => flow.reaction(999999999, 'learn_more'), /existing development ten/);
  assert.throws(() => flow.reaction(1942280, 'like'), /Invalid discovery/);
  assert.throws(() => flow.answerActivity(1942280, 'like'), /pending/);
  assert.throws(() => new CandidateFlow({ ...inputs, input: { ...inputs.input,
    input: { ...inputs.input.input, approved_appids: [999999999] } } }), /no extra admissions/);
  const before = flow.snapshot(), copy = flow.snapshot();
  copy.response_envelope.response_profile.questions.Q08.Q08_b = 'like'; copy.discovery.games.reverse();
  assert.deepEqual(flow.snapshot(), before);
});

test('기존 개발 CLI·10개 공식 결과·v13·공간·DD 정책·이전 탐색 등 51개 원본 보존', async () => {
  for (const [path, expected] of Object.entries(read(base + 'preservation-baseline.json').files))
    assert.equal(createHash('sha256').update(preservedInputBytes(path, expected)).digest('hex'), expected, path);
  const result = await runDevelopmentCLI([]);
  assert.equal(result.recommendation.games.length, 10);
  const actual = new CandidateFlow(inputs).snapshot();
  assert.deepEqual(actual.current_recommendation, read('recommender-mvp/experiments/candidate-discovery-2026-11-14/development-report.json').recommendation);
  assert.deepEqual(actual.response_envelope, inputs.envelope);
  assert.deepEqual(read('recommender-mvp/development-catalog/catalog.json').games, []);
  assert.ok(read('recommender-mvp/development-catalog/pending-candidates.json').candidates.every(c => c.admission === 'quarantined'));
});
