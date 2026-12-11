import { preservedInputBytes } from '../preserved-inputs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadBank, Session } from '../engine.mjs';
import { recommendGames } from '../recommendation.mjs';
import { importResponseProfile, exportResponseProfile } from '../response-profile.mjs';
import { validateSpatialStudy, compareSpatialFacts, interviewStatus, spatialResponseFindings } from '../experiments/spatial-progression-2026-11-14/study.mjs';

const root = new URL('../../', import.meta.url), base = 'recommender-mvp/experiments/spatial-progression-2026-11-14/';
const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const bank = await loadBank(), data = read(base + 'features.json'), interview = read(base + 'interview.json');

test('실제 공간 관찰의 범위·원문 D3 참조·확인 상태와 출처를 분리해 검증', () => {
  const checked = validateSpatialStudy(data, bank);
  assert.equal(checked.games.length, 2);
  const comparison = compareSpatialFacts(checked, 250900, 1942280);
  assert.ok(comparison.axes.find(row => row.axis === 'spatial_transitions').left.some(c => c.status === 'confirmed'));
  assert.ok(comparison.axes.find(row => row.axis === 'phase_transitions').right.some(c => c.value === 'wave_rewards_upgrades_shop_next_wave'));
  assert.equal(comparison.winner_appid, null);
  assert.deepEqual(comparison.inferred_game_preferences, []);
});

test('unknown을 부재로 바꾸거나 검색 발췌·추론을 confirmed로 승격하면 거부', () => {
  const unknown = structuredClone(data); unknown.games[1].claims.find(c => c.status === 'unknown').value = 'absent';
  assert.throws(() => validateSpatialStudy(unknown, bank), /Unknown is not absence/);
  const inference = structuredClone(data); inference.games[0].claims.find(c => c.basis === 'bounded_inference').status = 'confirmed';
  assert.throws(() => validateSpatialStudy(inference, bank), /cannot be promoted/);
  const snippet = structuredClone(data); snippet.games[0].claims.find(c => c.id === 'isaac_exit_conditions').status = 'confirmed';
  assert.throws(() => validateSpatialStudy(snippet, bank), /cannot be promoted/);
});

test('공간 전환과 선택 기회의 2×2 조합을 별개로 표현: 명시적 합성 표현 검사', () => {
  // These are invented conditions, not observed game facts or actual user replies.
  for (const transitions of ['rooms', 'single_area']) for (const choices of ['many_choices', 'few_choices']) {
    const synthetic = { games: [{ appid: 990000011, claims: [
      { id: 'synthetic_spatial', axis: 'spatial_transitions', value: transitions },
      { id: 'synthetic_choices', axis: 'decision_opportunities', value: choices }] }, { appid: 990000012, claims: [] }] };
    const out = compareSpatialFacts(synthetic, 990000011, 990000012);
    assert.equal(out.axes.find(row => row.axis === 'spatial_transitions').left[0].value, transitions);
    assert.equal(out.axes.find(row => row.axis === 'decision_opportunities').left[0].value, choices);
    assert.deepEqual(out.inferred_game_preferences, []);
    assert.equal(out.winner_appid, null);
  }
});

test('질문 대기·조건부 답은 실제 게임 선호나 기존 슬롯으로 변환되지 않음', () => {
  const status = interviewStatus(interview);
  assert.equal(status.asked, 3);
  assert.equal(status.game_preference_inference, 'not_performed');
  const syntheticReply = structuredClone(interview);
  syntheticReply.questions[0].status = 'direct_response_received';
  syntheticReply.questions[0].raw_user_response = 'Synthetic conditional like for room traversal only.';
  syntheticReply.questions[0].response_source = { reference: 'synthetic-test-only-not-user-data' };
  const out = interviewStatus(syntheticReply);
  assert.equal(out.game_preference_inference, 'not_performed');
  assert.equal(out.causal_hypothesis_verdict, 'not_established');
  const fabricated = structuredClone(interview);
  fabricated.questions[1].status = 'awaiting_direct_response'; fabricated.questions[1].response_source = null;
  fabricated.questions[1].raw_user_response = 'invented';
  assert.throws(() => interviewStatus(fabricated), /fabricate/);
});

test('실제 공간 답변은 조건별 공존으로 보존하며 영상 접촉을 게임 평가로 바꾸지 않음', () => {
  const findings = spatialResponseFindings(interview);
  assert.equal(findings.status.received, 3); assert.deepEqual(findings.status.pending, []);
  const byId = new Map(findings.conditional_preferences.map(row => [row.id, row]));
  for (const id of ['room_area_traversal', 'place_discovery', 'route_destination_choice']) assert.equal(byId.get(id).response, 'like');
  assert.equal(byId.get('exhaustive_hidden_search').response, 'avoid');
  assert.equal(byId.get('fixed_area_strategy_context').response, 'neutral');
  assert.equal(byId.get('fixed_area_character_control_context').response, 'avoid');
  assert.equal(byId.get('new_spaces_few_decisions_scenario').response, 'like');
  assert.equal(findings.scenario_A_unconditional_response, 'unknown');
  assert.equal(findings.exposure_reports[0].direct_play_reported, false);
  assert.equal(findings.exposure_reports[0].game_preference, null);
  assert.equal(findings.recommendation_input, false);
  const old = read(base + 'history/interview.v1.pending.json');
  assert.deepEqual(interview.known_observations, old.known_observations);
  for (const [index, row] of old.questions.entries()) for (const key of Object.keys(row))
    if (!['status', 'raw_user_response', 'response_source'].includes(key)) assert.deepEqual(interview.questions[index][key], row[key]);
  const preservation = read(base + 'history/direct-replies-baseline.json');
  for (const row of preservation.archived) assert.equal(createHash('sha256').update(readFileSync(new URL(base + row.archive, root))).digest('hex'), row.sha256);
  assert.equal(createHash('sha256').update(readFileSync(new URL(base + 'features.json', root))).digest('hex'), preservation.objective_features_sha256);
});

test('사용자 호불호·임의 점수는 객관 공간 특징 계약에 섞을 수 없음', () => {
  const preference = structuredClone(data); preference.games[1].response = 'avoid';
  assert.throws(() => validateSpatialStudy(preference, bank), /Unexpected/);
  const weight = structuredClone(data); weight.games[0].claims[0].weight = 2;
  assert.throws(() => validateSpatialStudy(weight, bank), /Unexpected/);
  const source = structuredClone(data); source.sources[0].kind = 'user_preference';
  assert.throws(() => validateSpatialStudy(source, bank), /Objective source/);
});

test('공간 실험 실행은 v13·정책·특징과 전체 기본 판정 및 Brotato 미응답을 보존', () => {
  const hashes = read(base + 'preservation-baseline.json').files;
  for (const [p, expected] of Object.entries(hashes)) assert.equal(createHash('sha256').update(preservedInputBytes(p, expected)).digest('hex'), expected, p);
  const profile = read('recommender-mvp/experiments/current-user-evaluation-2026-11-14/responses.evaluated.json');
  const session = new Session(bank); importResponseProfile(session, profile);
  const before = recommendGames(session); compareSpatialFacts(validateSpatialStudy(data, bank), 250900, 1942280); interviewStatus(interview);
  assert.deepEqual(recommendGames(session), before); assert.deepEqual(exportResponseProfile(session), profile);
  assert.deepEqual(before, read('recommender-mvp/experiments/dd-sts-preference-analysis-2026-11-14/recommendation.snapshot.json').recommendations);
  assert.equal(session.coreExperienceAnswers.has(1942280), false);
  assert.equal(before.games.find(g => g.appid === 250900).status, 'insufficient');
});

test('새 게임·출처 미기록 참조를 기존 개발 입력에 임의 편입할 수 없음', () => {
  const candidate = structuredClone(data); candidate.games[1].appid = 990000013;
  assert.throws(() => validateSpatialStudy(candidate, bank), /allowed development/);
  const missing = structuredClone(data); missing.games[0].claims[0].source_refs = ['not-registered'];
  assert.throws(() => validateSpatialStudy(missing, bank), /not found/);
});
