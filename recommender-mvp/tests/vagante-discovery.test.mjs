import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Session } from '../engine.mjs';
import { loadDiscoverInputs } from '../discover-inputs.mjs';
import { loadDevelopmentCatalog, loadIsolatedDevelopmentExperiment, reviewDevelopmentArtifacts } from '../development-catalog.mjs';
import { loadRecommendationFeatures, recommendGames, validateRecommendationFeatures } from '../recommendation.mjs';
import { exportResponseProfile } from '../response-profile.mjs';
import { projectGeneralSession } from '../experiments/candidate-discovery-2026-11-14/discovery.mjs';
import { CONDITIONS, assessSpatialCondition } from '../experiments/spatial-shadow-2026-11-14/shadow.mjs';
import { createExperimentRuntime, applyActivityAnswer, freezeExperiment, checkObjectiveInputs } from '../experiments/vagante-discovery-2026-11-15/run.mjs';
import { saveExplicitActivityAnswer } from '../experiments/vagante-discovery-2026-11-15/answer.mjs';
import { preservedInputBytes } from '../preserved-inputs.mjs';

const base = new URL('../experiments/vagante-discovery-2026-11-15/', import.meta.url);
const root = new URL('../../', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, base), 'utf8'));
const bytes = name => readFileSync(new URL(name, base));
const hash = b => createHash('sha256').update(b).digest('hex');
const actual = await createExperimentRuntime(), old = read('existing-ten.before.json');
const candidate = report => report.games.find(g => g.appid === actual.experiment.appid);
function syntheticProfile() {
  const profile = structuredClone(actual.envelope.response_profile);
  profile.profile = { ...profile.profile, id: 'synthetic-vagante-boundary', kind: 'synthetic',
    source: { kind: 'synthetic_test', reference: 'vagante-discovery.test.mjs:boundary-only' } };
  profile.history = [];
  for (const value of Object.values(profile.provenance)) value.source = structuredClone(profile.profile.source);
  return profile;
}
const isolatedArgs = () => ({ experiment: read('experiment.json'), featureBytes: bytes('features.json'), mappingBytes: bytes('mapping.json'),
  featureDocument: 'recommender-mvp/experiments/vagante-discovery-2026-11-15/features.json',
  mappingDocument: 'recommender-mvp/experiments/vagante-discovery-2026-11-15/mapping.json', baseFeatures: actual.base.features });

test('기존 특징·매핑 검증기를 재사용: D1~D5 핵심만 확인하고 예외·D6의 미확인 보존', async () => {
  const review = read('objective-review.json'), packet = read('features.json');
  const result = await reviewDevelopmentArtifacts({ featureBytes: bytes('features.json'), mappingBytes: bytes('mapping.json') });
  assert.equal(result.admission, 'not_granted'); assert.equal(result.runtime_registered, false);
  for (const dim of ['D1', 'D2', 'D3', 'D4', 'D5']) assert.equal(review.facts[dim].status, 'confirmed');
  for (const dim of ['D6A', 'D6B']) assert.equal(review.facts[dim].status, 'unknown');
  assert.equal(review.local_game_input_test_performed, false); assert.equal(review.preference_data_used_as_fact_evidence, false);
  assert.deepEqual(review.unresolved_core_manual_requests, []);
  assert.ok(review.remaining_unknowns.some(row => row.id === 'menu_timing' && row.status === 'unknown'));
  assert.ok(packet.games[0].dimensions.D4.unresolved_actions.some(row => row.action === 'remove_refine' && row.status === 'unknown'));
  assert.ok(packet.games[0].dimensions.D5.reset_events.some(row => row.lost_state.status === 'partial'));
});

test('단독 실험의 메모리 입력만 확장; 정식 카탈로그·기존 열 게임·미승인 네 후보 유지', async () => {
  assert.equal(actual.input.bank.metadata.games.length, 11);
  assert.equal(actual.input.input.execution_scope, 'isolated_development_experiment');
  assert.deepEqual(actual.input.input.approved_appids, []); assert.deepEqual(actual.input.input.experiment_appids, [323220]);
  assert.equal(actual.input.input.holdout_overlap, 'not_checked'); assert.equal(actual.input.input.catalog_modified, false);
  assert.equal((await loadDevelopmentCatalog()).bank.metadata.games.length, 10);
  assert.equal((await loadDiscoverInputs()).input.bank.metadata.games.length, 10);
  assert.deepEqual(JSON.parse(readFileSync(new URL('recommender-mvp/development-catalog/catalog.json', root), 'utf8')).games, []);
  const pending = JSON.parse(readFileSync(new URL('recommender-mvp/development-catalog/pending-candidates.json', root), 'utf8'));
  assert.equal(pending.candidates.length, 4); assert.ok(pending.candidates.every(row => row.admission === 'quarantined'));
});

test('기존 열 게임의 전체 추천·근거·탐색 카드는 동일하고 기존 실제 프로필도 그대로', () => {
  assert.deepEqual(actual.recommendation.games.filter(g => g.appid !== 323220), old.recommendation.games);
  assert.deepEqual(actual.discovery.games.filter(g => g.appid !== 323220), old.discovery.games);
  assert.deepEqual(exportResponseProfile(actual.session), old.response_envelope.response_profile);
  assert.equal(actual.envelope.response_profile.core_experiences[323220], undefined);
});

test('사용자 게임별 답을 제거한 탐색: 일반 like 두 개와 공간 like 두 개, 점수·전체 평가는 없음', () => {
  const card = actual.candidate;
  assert.equal(actual.discovery.projection.game_activity_answers_used, false);
  assert.equal(actual.discovery.ranking, 'not_performed'); assert.equal(card.final_recommendation, null);
  assert.deepEqual(card.confirmed_positive_elements.map(row => row.semantic_key), [
    'question:Q01/Q01_a', 'question:Q02/Q02_a', 'spatial:room_area_traversal', 'spatial:place_discovery']);
  assert.deepEqual(card.concerns, []);
  assert.ok(card.user_preference_gaps.some(row => row.facet_id === 'Q06_b'));
  assert.ok(card.user_preference_gaps.some(row => row.facet_id === 'Q08_a'));
  assert.equal(candidate(actual.recommendation).status, 'insufficient');
  assert.deepEqual(candidate(actual.recommendation).sufficiency.blocking_ids, ['core_preference']);
});

test('해금을 캠페인 회피로 전환하지 않으며 경로·과도한 숨김·새 결과 조합은 보류', () => {
  assert.equal(actual.envelope.response_profile.questions.Q08.Q08_b, 'avoid');
  assert.ok(!actual.candidate.concerns.some(g => g.semantic_key === 'question:Q08/Q08_b'));
  assert.ok(actual.candidate.spatial_review.deferred.some(row => row.condition === 'E' && row.reason === 'objective_partial_or_unknown'));
  assert.ok(actual.candidate.spatial_review.deferred.some(row => row.condition === 'G' && row.reason === 'objective_partial_or_unknown'));
  assert.equal(actual.candidate.spatial_review.unresolved_discovery_constraint, true);
  const mapping = read('mapping.json');
  for (const fid of ['Q07_a', 'Q08_b', 'Q13_b']) assert.notEqual(mapping.reviews.find(row => row.target.facet_id === fid).disposition, 'reuse_same_scope');
});

test('선호 차단 경계: 다른 게임 core 제거와 읽지 않는 찜·총평 속성이 탐색 근거를 바꾸지 않음', async () => {
  const projected = projectGeneralSession(actual.base.input.bank, actual.envelope.response_profile);
  const noCore = await createExperimentRuntime({ profile: exportResponseProfile(projected.session),
    get wishlist() { throw new Error('Wishlist must not be consumed'); },
    get overall_evaluation() { throw new Error('Whole-game evaluation must not be consumed'); } });
  assert.deepEqual(noCore.candidate, actual.candidate);
  const rated = structuredClone(actual.envelope.response_profile);
  rated.core_experiences[323220] = { response: 'like', evidence_ref: actual.question.evidence_ref };
  await assert.rejects(createExperimentRuntime({ profile: rated }), /precede any candidate core answer/);
  const tainted = structuredClone(actual.envelope.response_profile); tainted.wishlist = true;
  await assert.rejects(createExperimentRuntime({ profile: tainted }), /응답|프로필|profile|키/);
});

test('허위 비중복 승인·기존 특징 변경·JSON 복제 은행·선호 삽입 특징은 거부', async () => {
  const args = isolatedArgs();
  await assert.rejects(loadIsolatedDevelopmentExperiment({ ...args, experiment: { ...args.experiment, holdout_overlap: 'no_overlap' } }), /no fabricated/);
  const changed = structuredClone(args.baseFeatures); changed.games[0].dimensions.D1.description += ' synthetic change';
  await assert.rejects(loadIsolatedDevelopmentExperiment({ ...args, baseFeatures: changed }), /unchanged original or reviewed/);
  assert.throws(() => new Session(structuredClone(actual.input.bank)), /10/);
  const packet = read('features.json'); packet.games[0].expected_user_rating = 'like';
  await assert.rejects(loadIsolatedDevelopmentExperiment({ ...args, featureBytes: Buffer.from(JSON.stringify(packet)) }), /schema mismatch/);
  const features = loadRecommendationFeatures(actual.input.bank); features.games.at(-1).dimensions.D1.status = 'unknown';
  assert.throws(() => validateRecommendationFeatures(features, actual.input.bank), /mutated or replaced/);
});

test('동일한 공간 matcher: unknown 수색 부담은 우려가 아니며 합성 확인 사실이면 기존 avoid와 연결', () => {
  const scope = read('spatial-scopes.json').scopes[0], condition = CONDITIONS.find(row => row.id === 'G');
  assert.equal(assessSpatialCondition(condition, scope, { response: 'avoid' }).state, 'deferred');
  const synthetic = structuredClone(scope); synthetic.factors.exhaustive_search = { value: 'present', status: 'confirmed', claim_refs: ['synthetic-only'] };
  const result = assessSpatialCondition(condition, synthetic, { response: 'avoid' });
  assert.equal(result.state, 'matched'); assert.equal(result.evidence_role, 'concern');
});

test('합성 경계: 응답 like/avoid/neutral/unknown을 기존 엔진이 그대로 판단하고 일반 선호·열 게임은 불변', async () => {
  for (const [response, expected] of [['like', 'supported'], ['avoid', 'conflict'], ['neutral', 'insufficient'], ['unknown', 'insufficient']]) {
    const runtime = await createExperimentRuntime({ profile: syntheticProfile() });
    const before = structuredClone(runtime.recommendation), preferences = structuredClone(runtime.envelope.response_profile);
    const out = applyActivityAnswer(runtime, response, 'synthetic-boundary-test');
    assert.equal(candidate(out.recommendation).status, expected);
    assert.deepEqual(out.response_envelope.response_profile.questions, preferences.questions);
    assert.deepEqual(out.recommendation.games.filter(g => g.appid !== 323220), before.games.filter(g => g.appid !== 323220));
    assert.equal(candidate(out.recommendation).worth_replaying.result, 'unknown');
    const key = `core:323220:${runtime.question.evidence_ref}`;
    assert.equal(out.response_envelope.response_profile.provenance[key].source.kind, 'synthetic_test');
  }
});

test('고정한 탐색 산출물은 변조·불완전 manifest·재저장을 거부하고 응답 전에는 새 답을 생성하지 않음', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'vagante-freeze-')), directory = join(parent, 'pre');
  const result = await freezeExperiment(directory);
  assert.equal(result.pending.response, null); assert.equal(result.pending.status, 'awaiting_direct_response');
  assert.equal(result.report.preference_firewall.game_activity_answers_used_for_discovery, false);
  await assert.rejects(freezeExperiment(directory), /EEXIST/);
  await assert.rejects(saveExplicitActivityAnswer({ frozenDirectory: directory, outputDirectory: join(parent, 'invalid-response'), response: 'maybe' }), /response|응답/);
  assert.equal(existsSync(join(parent, 'invalid-response')), false);
  const text = join(directory, 'discovery.before-evaluation.txt'); writeFileSync(text, readFileSync(text, 'utf8') + 'synthetic tamper');
  await assert.rejects(saveExplicitActivityAnswer({ frozenDirectory: directory, outputDirectory: join(parent, 'tampered'), response: 'like' }), /Frozen discovery changed/);
  assert.equal(existsSync(join(parent, 'tampered')), false);
  writeFileSync(join(directory, 'freeze.json'), JSON.stringify({ schema_version: 'pre-evaluation-freeze/1', files: {} }));
  await assert.rejects(saveExplicitActivityAnswer({ frozenDirectory: directory, outputDirectory: join(parent, 'incomplete'), response: 'like' }), /Invalid frozen manifest/);
});

test('실제 후속 응답 1은 user_report 예상 활동 like이며 고정 탐색·기존 v14를 덮어쓰지 않음', () => {
  const reply = read('user-response.json'), post = read('after-user-answer/responses.experiment.json'), assessment = read('after-user-answer/assessment.json');
  assert.equal(reply.raw_answer, '1'); assert.equal(reply.response, 'like'); assert.equal(reply.synthetic, false);
  assert.equal(reply.actual_play_reported, false); assert.equal(reply.source.kind, 'user_report');
  assert.equal(assessment.discovery_modified, false); assert.equal(assessment.candidate.status, 'supported');
  assert.equal(assessment.candidate.worth_replaying.result, 'unknown');
  const oldProfile = old.response_envelope.response_profile, profile = post.response_profile;
  assert.deepEqual(profile.questions, oldProfile.questions);
  for (const [id, answer] of Object.entries(oldProfile.core_experiences)) assert.deepEqual(profile.core_experiences[id], answer);
  assert.deepEqual(profile.history.slice(0, oldProfile.history.length), oldProfile.history);
  for (const [id, provenance] of Object.entries(oldProfile.provenance)) assert.deepEqual(profile.provenance[id], provenance);
  assert.equal(profile.provenance[`core:323220:${actual.question.evidence_ref}`].source.kind, 'user_report');
  const frozen = read('frozen/freeze.json');
  for (const [name, expected] of Object.entries(frozen.files)) assert.equal(hash(bytes('frozen/' + name)), expected);
  assert.equal(assessment.frozen_discovery_sha256, frozen.files['discovery.before-evaluation.json']);
});

test('고정 객관 입력·보존 86개와 실제 영상 지문 검사; 검증용 데이터 접근·중복 확인 주장은 없음', () => {
  checkObjectiveInputs();
  const preserved = read('preservation-baseline.json').files; assert.equal(Object.keys(preserved).length, 86);
  for (const [document, expected] of Object.entries(preserved)) assert.equal(hash(preservedInputBytes(document, expected)), expected, document);
  for (const name of ['media-source.json', 'pc-video-metadata.json']) {
    const meta = read(name); assert.equal(hash(bytes(meta.local_file)), meta.sha256);
  }
  const frozen = read('frozen/discovery.before-evaluation.json');
  assert.equal(frozen.preservation.validation_twenty_accessed, false);
  assert.equal(frozen.preservation.holdout_non_overlap, 'not_checked_no_safe_service_available');
});
