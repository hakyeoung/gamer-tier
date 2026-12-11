import { preservedInputBytes } from '../preserved-inputs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { createHash } from 'node:crypto';
import { loadFlowInputs } from '../experiments/candidate-flow-2026-11-14/inputs.mjs';
import { loadDiscoverInputs } from '../discover-inputs.mjs';
import { CandidateFlow, runCandidateFlow, formatAssessment, formatCard } from '../experiments/candidate-flow-2026-11-14/flow.mjs';
import { classifyReadiness, formatPreflight } from '../experiments/candidate-flow-2026-11-14/readiness.mjs';
import { runCLI } from '../experiments/candidate-flow-2026-11-14/cli.mjs';
import { createDevelopmentSession } from '../development-session.mjs';
import { recommendGames, validateRecommendationFeatures } from '../recommendation.mjs';
import { exportResponseProfile } from '../response-profile.mjs';
import { validateV010Records } from '../v010-record-validation.mjs';

const base = new URL('../experiments/noita-d1d2-audit-2026-11-14/', import.meta.url), root = new URL('../../', import.meta.url);
const read = p => JSON.parse(readFileSync(new URL(p, base), 'utf8'));
const original = await loadFlowInputs(), recovered = await loadFlowInputs({ answersPath: new URL('responses.recovered.development.json', base) });
const reviewed = await loadFlowInputs({ answersPath: new URL('responses.recovered.development.json', base), reviewedNoita: true });
const game = report => report.games.find(g => g.appid === 881100);
function synthetic(args = original) {
  const envelope = structuredClone(args.envelope), p = envelope.response_profile;
  p.profile = { ...p.profile, id: 'synthetic-noita-flow-boundary', kind: 'synthetic', source: { kind: 'synthetic_test', reference: 'noita-flow-review.test.mjs' } };
  p.history = [];
  for (const entry of Object.values(p.provenance)) entry.source = structuredClone(p.profile.source);
  return { ...args, envelope, id: 'synthetic-noita-flow-test', clock: () => '2026-11-14T00:00:00.000Z' };
}

test('복구한 Noita like는 실제 user_report이며 원래 v13 모든 슬롯·이력·질문 범위 보존', () => {
  const p = recovered.envelope.response_profile, old = original.envelope.response_profile, response = read('user-response.json');
  assert.equal(p.profile.kind, 'current_user'); assert.equal(p.profile.version, 14);
  assert.equal(response.synthetic, false); assert.equal(response.raw_answer, '1'); assert.equal(response.original_cli_timestamp, null);
  assert.equal(p.core_experiences[881100].response, 'like'); assert.equal(p.core_experiences[881100].evidence_ref, 'v09_881100_D3');
  assert.equal(p.provenance['core:881100:v09_881100_D3'].source.kind, 'user_report');
  assert.deepEqual(p.questions, old.questions); assert.deepEqual(p.experience_answers, old.experience_answers);
  assert.deepEqual(p.history.slice(0, -1), old.history);
  for (const [key, value] of Object.entries(old.provenance)) assert.deepEqual(p.provenance[key], value);
  const session = createDevelopmentSession(recovered.input, recovered.envelope);
  assert.deepEqual(exportResponseProfile(session), p);
  const text = readFileSync(new URL('user-cli-transcript.txt', base), 'utf8');
  assert.match(text, /주요 활동 예상 선호:\n1/); assert.match(text, /core_D1, core_D2/);
});

test('원본 특징과 별도 검수 입력은 D1·D2만 다르며 동일 v0.10 검증 기준 유지', () => {
  const before = read('../../../questions/roguelike_10games_features_v010.json');
  const features = validateRecommendationFeatures(reviewed.features, reviewed.input.bank);
  const noita = features.games.find(g => g.appid === 881100), previous = before.games.find(g => g.appid === 881100);
  validateV010Records(noita, features.evidence);
  assert.equal(previous.dimensions.D1.status, 'partial'); assert.equal(previous.dimensions.D2.status, 'partial');
  assert.equal(noita.dimensions.D1.status, 'confirmed'); assert.equal(noita.dimensions.D2.status, 'confirmed');
  for (const [id, value] of Object.entries(previous.dimensions)) if (!['D1','D2'].includes(id)) assert.deepEqual(noita.dimensions[id], value);
  assert.ok(read('noita-core.review.json').remaining_unknowns.every(row => row.status === 'unknown'));
  assert.equal(read('noita-core.review.json').preference_data_used_as_fact_evidence, false);
  assert.equal(read('media-observation.json').video.duration_seconds, 110);
});

test('실제 like는 core_preference만 해소하고 검수된 D1·D2만 나머지 두 blocker를 해소', () => {
  const before = recommendGames(createDevelopmentSession(original.input, original.envelope));
  const after = recommendGames(createDevelopmentSession(recovered.input, recovered.envelope));
  const checked = recommendGames(createDevelopmentSession(reviewed.input, reviewed.envelope), reviewed.features);
  const cliChecked = new CandidateFlow(reviewed).snapshot().current_recommendation;
  assert.deepEqual(game(before).sufficiency.blocking_ids, ['core_D1', 'core_D2', 'core_preference']);
  assert.deepEqual(game(after).sufficiency.blocking_ids, ['core_D1', 'core_D2']);
  assert.equal(game(after).positive.some(e => e.kind === 'direct_core_experience_preference' && e.response === 'like'), true);
  assert.equal(game(checked).status, 'supported'); assert.deepEqual(game(checked).sufficiency.blocking_ids, []);
  for (const g of before.games.filter(g => g.appid !== 881100)) {
    assert.deepEqual(after.games.find(n => n.appid === g.appid), g); assert.deepEqual(checked.games.find(n => n.appid === g.appid), g);
    const current = cliChecked.games.find(n => n.appid === g.appid);
    if (g.appid === 262060) {
      // The raw historical Noita comparison above stays unchanged. The current
      // CLI separately consumes the later, explicit DD campaign scope review.
      assert.equal(current.status, 'supported');
      assert.equal(current.stored_preference_application.state, 'applied');
      assert.deepEqual(current.sufficiency, g.sufficiency);
      assert.ok(current.evidence_applicability.applications.some(a => a.target === 'Q08/Q08_b' && a.action === 'adjust_target_scope'));
    } else assert.deepEqual(current, g);
  }
});

test('필수 사용자 응답·시스템 데이터·선택 정보를 기존 remediation으로 분리', () => {
  const g = game(recommendGames(createDevelopmentSession(recovered.input, recovered.envelope))), r = classifyReadiness(g);
  assert.deepEqual(r.user_required, []); assert.deepEqual(r.data_required.map(g => g.id), ['core_D1', 'core_D2']);
  assert.ok(r.optional_for_trying.some(g => g.id === 'preference_Q04_a'));
  assert.ok(r.optional_for_trying.some(g => g.id === 'replay_satisfaction'));
  const text = formatPreflight({ readiness: r });
  assert.match(text, /사용자 답변으로 해결할 수 없습니다/); assert.match(text, /활동 선호 기록은 계속할 수/);
});

test('질문 전 partial을 고지하고 답변 후에도 같은 시스템 부족임을 표시: 합성 경계', async () => {
  const flow = new CandidateFlow(synthetic()), lines = ['select 881100', '', 'like', ':quit'], out = [];
  const report = await runCandidateFlow(flow, { read: async () => lines.shift() ?? null, write: text => out.push(text) });
  const event = report.events.find(e => e.type === 'recommendation_assessment');
  const text = out.join('\n');
  assert.ok(text.indexOf('[질문 전 확인]') < text.indexOf('주요 활동의 예상 선호'));
  assert.equal(event.official.status, 'insufficient'); assert.deepEqual(event.resolved_blocking_ids, ['core_preference']);
  assert.deepEqual(event.newly_observed_blocking_ids, []);
  assert.ok(event.known_before_question_blocking_ids.includes('core_D1'));
  assert.equal(report.response_envelope.response_profile.core_experiences[881100].response, 'like');
  assert.match(formatAssessment(event), /질문 전부터 확인된 조건/);
  assert.match(formatAssessment(event), /이번 응답으로 새롭게 확인된 긍정: 문서화된 주요 활동 묶음: like/);
});

test('복구된 활동 답이 있으면 원본·검수 입력 모두 재질문하지 않음: 합성 UI 경계', () => {
  for (const [args, status] of [[recovered, 'insufficient'], [reviewed, 'supported']]) {
    const flow = new CandidateFlow(synthetic(args)), before = flow.snapshot().response_envelope;
    flow.reaction(881100, 'learn_more'); const next = flow.prepareActivity(881100);
    assert.equal(next.kind, 'existing_answer_reused'); assert.equal(next.assessment.official.status, status);
    assert.equal(flow.snapshot().metrics.activity_questions_presented, 0);
    assert.deepEqual(flow.snapshot().response_envelope, before);
  }
});

test('기본 결과는 선택적 미응답 나열을 숨기고 details에는 범위·선택 정보·원래 근거 보존', () => {
  const flow = new CandidateFlow(synthetic(recovered)); flow.reaction(881100, 'learn_more');
  const next = flow.prepareActivity(881100), text = formatAssessment(next.assessment);
  assert.ok(!text.includes('Q04_a')); assert.ok(!text.includes('남은 정보:')); assert.match(text, /details 881100/);
  assert.ok(!formatCard(flow.card(881100)).includes('Q04_a'));
  const detail = flow.details(881100);
  assert.ok(detail.readiness.optional_for_trying.some(g => g.id === 'preference_Q04_a'));
  assert.ok(detail.official.core_experience_question.context.some(d => d.dimension === 'D1' && d.status === 'partial'));
});

test('unknown 핵심 활동은 질문할 수 없지만 후보 탐색·기존 답 보존을 막지 않음: 합성 특징 경계', () => {
  const args = synthetic(reviewed), features = structuredClone(args.features);
  features.games.find(g => g.appid === 881100).dimensions.D3.status = 'unknown';
  const flow = new CandidateFlow({ ...args, features });
  assert.equal(flow.card(881100).activity_review.preview, null);
  flow.reaction(881100, 'learn_more'); assert.equal(flow.prepareActivity(881100).kind, 'data_blocked');
  assert.equal(flow.snapshot().response_envelope.response_profile.core_experiences[881100].response, 'like');
  assert.equal(flow.snapshot().metrics.activity_questions_presented, 0);
});

test('CLI가 끝나기 전에 실제 저장 파일에 명시적 답이 체크포인트됨: 합성 입력 경계', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'noita-checkpoint-')), directory = join(parent, 'run');
  const stdin = new PassThrough();
  let rendered;
  const waiting = new Promise(resolve => { rendered = resolve; });
  const stdout = new Writable({ write(chunk, encoding, done) { if (chunk.toString().includes('[기존 추천 판단]')) rendered(); done(); } });
  const cli = runCLI(['--output', directory], { stdin, stdout, loadInputs: async () => synthetic(original) });
  stdin.write('select 881100\n\nlike\n');
  await waiting;
  const stored = JSON.parse(readFileSync(join(directory, 'responses.development.json'), 'utf8'));
  assert.equal(stored.response_profile.core_experiences[881100].response, 'like');
  assert.equal(stored.response_profile.profile.kind, 'synthetic');
  assert.equal(JSON.parse(readFileSync(join(directory, 'workflow.json'), 'utf8')).pending_activity, null);
  stdin.end(':quit\n'); await cli;
});

test('CLI 기본은 복구 응답 v14와 공통 검수 입력이며 Noita like를 재사용', async () => {
  const directory = join(mkdtempSync(join(tmpdir(), 'noita-cli-review-')), 'run');
  const stdin = new PassThrough(), stdout = new Writable({ write(chunk, encoding, done) { done(); } });
  const promise = runCLI(['--output', directory], { stdin, stdout,
    loadInputs: async options => {
      assert.equal(options.featureSet, 'reviewed'); assert.ok(String(options.answersPath).includes('responses.recovered.development.json'));
      return synthetic(await loadDiscoverInputs(options));
    } });
  stdin.end('select 881100\n\n:quit\n'); const result = await promise;
  assert.equal(result.metrics.activity_questions_presented, 0);
  assert.equal(game(result.current_recommendation).status, 'supported');
  const raw = new CandidateFlow(recovered).snapshot(); assert.equal(raw.feature_input, null);
  assert.equal(game(raw.current_recommendation).status, 'insufficient');
});

test('기존 원본·과거 산출물 57개와 원래 사용자 응답·후보 격리 보존', () => {
  const preserved = read('preservation-baseline.json').files; assert.equal(Object.keys(preserved).length, 57);
  for (const [path, expected] of Object.entries(preserved)) assert.equal(createHash('sha256').update(preservedInputBytes(path, expected)).digest('hex'), expected, path);
  assert.equal(original.envelope.response_profile.profile.version, 13);
  assert.equal(recovered.envelope.response_profile.questions.Q08.Q08_b, 'avoid');
  assert.equal(recovered.envelope.response_profile.core_experiences[646570].response, 'neutral');
  assert.deepEqual(original.input.input.approved_appids, []);
});
