import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportResponseProfile } from '../response-profile.mjs';
import { loadDevelopmentCatalog, reviewDevelopmentArtifacts } from '../development-catalog.mjs';
import { projectGeneralSession } from '../experiments/candidate-discovery-2026-11-14/discovery.mjs';
import { createCandidateRuntime, freezeExperiment, checkObjectiveInputs, checkPreservation, applyActivityAnswer, read, hash } from '../experiments/post-2023-discovery-2026-11-15/run.mjs';
import { verifyFreeze, saveExplicitActivityAnswer } from '../experiments/post-2023-discovery-2026-11-15/answer.mjs';
const local = new URL('../experiments/post-2023-discovery-2026-11-15/', import.meta.url);
const bytes = name => readFileSync(new URL(name, local));
const candidates = read('candidates.json').candidates, runtimes = [];
for (const c of candidates) runtimes.push(await createCandidateRuntime(c.appid));
const old = read('existing-ten.before.json');
const game = r => r.recommendation.games.find(g => g.appid === r.experiment.appid);
function synthetic(r) {
  const profile = structuredClone(r.envelope.response_profile);
  profile.profile = { ...profile.profile, id: 'synthetic-post2023-boundary', kind: 'synthetic',
    source: { kind: 'synthetic_test', reference: 'post-2023-discovery.test.mjs:in-memory-only' } };
  profile.history = [];
  for (const row of Object.values(profile.provenance)) row.source = structuredClone(profile.profile.source);
  return profile;
}

test('2023 이후 실제 플레이 시점·EA·1.0 구분; 연도 미검증과 이전 EA는 보류', () => {
  const ledger = read('research-ledger.json');
  assert.equal(candidates.length, 4);
  assert.ok(candidates.every(c => c.dates.first_public_playable.date >= '2023-01-01'));
  assert.equal(candidates.find(c => c.appid === 2179850).dates.first_public_playable.status, 'partial');
  assert.equal(candidates.find(c => c.appid === 2131010).dates.first_public_playable.status, 'partial');
  const wind = candidates.find(c => c.appid === 1911610);
  assert.equal(wind.dates.first_public_playable.date, '2024-10-11');
  assert.equal(wind.dates.currently_early_access, true); assert.equal(wind.dates.full_release, null);
  assert.equal(candidates.find(c => c.appid === 1494560).dates.full_release, '2026-05-01');
  assert.equal(ledger.considered.filter(c => c.disposition === 'deprioritized_pre_2023_playable').length, 2);
  assert.equal(ledger.exhaustive_search, false);
});

test('기존 계약·검증기 재사용; 범위 내 D1~D4만 확인하며 D5·세부 초기화 공백 유지', async () => {
  for (const c of candidates) {
    const result = await reviewDevelopmentArtifacts({ featureBytes: bytes(c.documents.features), mappingBytes: bytes(c.documents.mapping) });
    assert.equal(result.admission, 'not_granted'); assert.equal(result.runtime_registered, false);
    const review = read(c.documents['objective-review']), dims = read(c.documents.features).games[0].dimensions;
    for (const d of ['D1', 'D2', 'D3', 'D4']) assert.equal(review.facts[d].status, 'confirmed');
    assert.equal(review.facts.D5.status, c.appid === 2179850 ? 'partial' : 'confirmed');
    assert.equal(review.facts.D6A.status, 'unknown'); assert.equal(review.facts.D6B.status, 'unknown');
    assert.deepEqual(review.unresolved_core_manual_requests, []);
    assert.equal(review.preference_data_used_as_fact_evidence, false);
    assert.equal(review.local_game_input_test_performed, false);
    assert.ok(dims.D4.unresolved_actions.some(a => a.status === 'unknown'));
    assert.ok(dims.D5.reset_events.some(e => e.lost_state.status !== 'confirmed'));
  }
});

test('일반 선호만 입력하고 알고 있음·찜·플레이·관심·플레이 의향은 전부 미응답', () => {
  const snapshot = read('general-preferences.used.json'), exclusions = read('exclusion-identities.json');
  assert.deepEqual(snapshot.response_profile.core_experiences, {});
  assert.equal(snapshot.projection.game_activity_answers_used, false);
  assert.deepEqual(snapshot.spatial_interview.known_observations, []);
  assert.equal(exclusions.evaluation_values_used, false); assert.equal(exclusions.holdout_identities_read, false);
  const { report } = verifyFreeze(new URL('frozen/', local).pathname.replace(/^\/(\w:)/, '$1'));
  assert.equal(report.preference_firewall.wishlist_or_overall_evaluations_used, false);
  for (const c of report.research.selected)
    for (const key of ['awareness', 'wishlist', 'played', 'interest', 'play_intention']) assert.equal(c[key], null);
  assert.ok(report.candidates.every(c => c.discovery.final_recommendation === null));
});

test('기존 열 게임 추천·탐색 카드·실제 프로필이 후보별로 완전 동일', () => {
  for (const r of runtimes) {
    assert.deepEqual(r.recommendation.games.filter(g => g.appid !== r.experiment.appid), old.recommendation.games);
    assert.deepEqual(r.discovery.games.filter(g => g.appid !== r.experiment.appid), old.discovery.games);
    assert.deepEqual(exportResponseProfile(r.session), old.response_envelope.response_profile);
  }
});

test('격리 10+1 입력: 정식 카탈로그·미승인 네 후보를 확장하거나 검증 중복 판정하지 않음', async () => {
  for (const r of runtimes) {
    assert.equal(r.input.bank.metadata.games.length, 11);
    assert.deepEqual(r.input.input.approved_appids, []);
    assert.deepEqual(r.input.input.experiment_appids, [r.experiment.appid]);
    assert.equal(r.input.input.holdout_overlap, 'not_checked'); assert.equal(r.input.input.catalog_modified, false);
  }
  assert.equal((await loadDevelopmentCatalog()).bank.metadata.games.length, 10);
  assert.equal(read('exclusion-identities.json').pending_four.length, 4);
});

test('기존 엔진 연결: 턴제/실시간 긍정, 세 후보의 지속 성장 우려, 추정 점수 없음', () => {
  for (const r of runtimes) {
    const keys = r.card.confirmed_positive_elements.map(e => e.semantic_key);
    assert.ok(keys.includes(r.experiment.appid === 1911610 ? 'question:Q02/Q02_a' : 'question:Q02/Q02_b'));
    assert.equal(r.card.concerns.some(e => e.semantic_key === 'question:Q08/Q08_b'), r.experiment.appid !== 2179850);
    assert.equal(r.discovery.ranking, 'not_performed'); assert.equal(r.card.whole_activity_acceptance, 'not_established_by_feature_matches');
    assert.equal(r.discovery.projection.game_activity_answers_used, false);
    assert.equal(game(r).status, 'insufficient');
  }
});

test('공간 조건: 추상 지도와 방 통과를 구별하고 숨김 수색 unknown을 부정 근거로 쓰지 않음', () => {
  for (const r of runtimes) {
    const factors = read(r.candidate.documents['spatial-scopes']).scopes[0].factors;
    assert.equal(factors.exhaustive_search.status, 'unknown');
    assert.ok(!r.card.concerns.some(e => e.semantic_key === 'spatial:exhaustive_hidden_search'));
    const keys = r.card.confirmed_positive_elements.map(e => e.semantic_key);
    if ([2131010, 1911610].includes(r.experiment.appid)) assert.ok(keys.includes('spatial:room_area_traversal'));
    else assert.ok(!keys.includes('spatial:room_area_traversal'));
    assert.ok(!r.card.concerns.some(e => e.semantic_key === 'spatial:fixed_area_character_control_context'));
  }
});

test('다른 게임의 활동 응답 제거·찜/총평 접근 차단이 후보 근거를 바꾸지 않음', async () => {
  const r = runtimes[0], projection = projectGeneralSession(r.input.bank, r.envelope.response_profile);
  const result = await createCandidateRuntime(r.experiment.appid, { profile: exportResponseProfile(projection.session),
    get wishlist() { throw new Error('No wishlist'); }, get overall_evaluation() { throw new Error('No overall rating'); } });
  assert.deepEqual(result.card, r.card);
  const profile = structuredClone(r.envelope.response_profile); profile.core_experiences[r.experiment.appid] = { response: 'like' };
  await assert.rejects(createCandidateRuntime(r.experiment.appid, { profile }), /precede any candidate core answer/);
});

test('합성 활동 답도 D1 매핑 공백을 우회하지 못하며 회피·중립·미확인과 반복 만족은 기존 규칙 적용', async () => {
  for (const r of runtimes) {
    const s = await createCandidateRuntime(r.experiment.appid, { profile: synthetic(r) });
    const out = applyActivityAnswer(s, 'like', 'synthetic-test-only');
    const g = out.recommendation.games.find(g => g.appid === r.experiment.appid);
    assert.equal(g.status, r.experiment.appid === 1911610 ? 'caution' : 'insufficient');
    if (r.experiment.appid !== 1911610) assert.ok(g.sufficiency.blocking_ids.includes('catalog_mapping_D1'));
    assert.equal(g.worth_replaying.result, 'unknown');
    assert.deepEqual(out.response_envelope.response_profile.questions, r.envelope.response_profile.questions);
    assert.deepEqual(out.recommendation.games.filter(g => g.appid !== r.experiment.appid), s.recommendation.games.filter(g => g.appid !== r.experiment.appid));
  }
  for (const [response, status] of [['avoid', 'conflict'], ['neutral', 'insufficient'], ['unknown', 'insufficient']]) {
    const r = runtimes.at(-1), s = await createCandidateRuntime(r.experiment.appid, { profile: synthetic(r) });
    assert.equal(applyActivityAnswer(s, response, 'synthetic-test-only').recommendation.games.at(-1).status, status);
  }
});

test('평가 전 고정은 덮어쓰기·변조·불완전 manifest를 거부하고 실제 답은 별도 저장', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'post2023-freeze-')), directory = join(parent, 'frozen');
  const frozen = await freezeExperiment(directory);
  assert.ok(frozen.questions.every(q => q.response === null));
  assert.ok(frozen.pending.games.every(g => g.interest === null));
  await assert.rejects(freezeExperiment(directory), /EEXIST/);
  await assert.rejects(saveExplicitActivityAnswer({ frozenDirectory: directory, appid: 1911610, response: 'maybe', outputDirectory: join(parent, 'invalid') }), /response|응답/);
  assert.equal(existsSync(join(parent, 'invalid')), false);
  await assert.rejects(saveExplicitActivityAnswer({ frozenDirectory: directory, appid: 323220, response: 'like', outputDirectory: join(parent, 'other') }), /Not a frozen candidate/);
  writeFileSync(join(directory, 'discovery.before-evaluation.txt'), 'synthetic tamper');
  assert.throws(() => verifyFreeze(directory), /Frozen discovery changed/);
  writeFileSync(join(directory, 'freeze.json'), JSON.stringify({ schema_version: 'post-2023-pre-evaluation-freeze/1', files: {} }));
  assert.throws(() => verifyFreeze(directory), /Invalid frozen manifest/);
});

test('기존 입력·Vagante 실제 like 포함 101개 바이트와 영상·고정 산출물 지문 보존', () => {
  checkObjectiveInputs(); assert.equal(checkPreservation(), 101);
  const freeze = read('frozen/freeze.json');
  for (const [name, expected] of Object.entries(freeze.files)) assert.equal(hash(bytes('frozen/' + name)), expected);
  const report = read('frozen/discovery.before-evaluation.json');
  assert.equal(report.preservation.validation_twenty_accessed, false);
  assert.equal(report.preservation.holdout_non_overlap, 'not_checked_no_safe_service_available');
});


