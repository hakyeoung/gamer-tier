import { preservedInputBytes } from '../preserved-inputs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadBank, Session } from '../engine.mjs';
import { importResponseProfile, exportResponseProfile } from '../response-profile.mjs';
import { recommendGames } from '../recommendation.mjs';
import { projectGeneralSession, projectSpatialInterview, buildCandidateDiscovery, groupDiscoveryEvidence, formatCandidateDiscovery } from '../experiments/candidate-discovery-2026-11-14/discovery.mjs';

const root = new URL('../../', import.meta.url), base = 'recommender-mvp/experiments/candidate-discovery-2026-11-14/';
const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const bank = await loadBank(), profile = read('recommender-mvp/experiments/current-user-evaluation-2026-11-14/responses.evaluated.json');
const spatialInputs = { features: read('recommender-mvp/experiments/spatial-shadow-2026-11-14/features.json'),
  scopes: read('recommender-mvp/experiments/spatial-shadow-2026-11-14/scopes.json'),
  interview: read('recommender-mvp/experiments/spatial-progression-2026-11-14/interview.json') };
const build = (p = profile, spatial = spatialInputs) => buildCandidateDiscovery({ bank, profile: p, spatialInputs: spatial });
const game = (report, id) => report.games.find(g => g.appid === id);
function syntheticProfile(response = 'like') {
  const p = structuredClone(profile);
  p.profile = { ...p.profile, id: 'synthetic-discovery-test', kind: 'synthetic', source: { kind: 'synthetic_test', reference: 'synthetic-only' } };
  p.history = [];
  for (const [id, row] of Object.entries(p.core_experiences)) {
    row.response = response;
    p.provenance[`core:${id}:${row.evidence_ref}`].value = response;
  }
  for (const entry of Object.values(p.provenance)) entry.source = { kind: 'synthetic_test', reference: 'synthetic-only' };
  return p;
}

test('주요 활동 답을 뺀 별도 세션도 실제 일반 근거를 만들며 원본 응답·출처 유지', () => {
  const p = structuredClone(profile), { session, projection } = projectGeneralSession(bank, p);
  assert.equal(session.coreExperienceAnswers.size, 0);
  assert.ok(recommendGames(session).games.every(g => g.status === 'insufficient'));
  assert.ok(recommendGames(session).games.some(g => g.positive.length));
  assert.deepEqual(p, profile); assert.equal(projection.persisted_as_user_profile, false);
  const out = exportResponseProfile(session);
  for (const [key, entry] of Object.entries(profile.provenance).filter(([key]) => !key.startsWith('core:'))) assert.deepEqual(out.provenance[key], entry);
});

test('core like/neutral/avoid/unknown과 유무는 탐색 카드에 영향을 주지 않음: 합성 경계 검사', () => {
  const expected = build(syntheticProfile('like')).games;
  for (const rating of ['neutral', 'avoid', 'unknown']) assert.deepEqual(build(syntheticProfile(rating)).games, expected);
  const none = syntheticProfile(); none.core_experiences = {};
  none.provenance = Object.fromEntries(Object.entries(none.provenance).filter(([key]) => !key.startsWith('core:')));
  assert.deepEqual(build(none).games, expected);
});

test('공간은 새 조건 정보를 더하지만 partial 조작·시간과 수색/경로 부족을 해소하지 않음', () => {
  const original = build(profile, null), spatial = build();
  assert.equal(game(original, 250900).evidence_state, 'partial_evidence_to_review');
  const isaac = game(spatial, 250900);
  assert.equal(isaac.evidence_state, 'interest_elements_observed');
  assert.deepEqual(isaac.limited_positive_elements.map(e => e.semantic_key), ['question:Q01/Q01_a', 'question:Q02/Q02_a']);
  assert.ok(isaac.objective_feature_gaps.some(g => g.id === 'core_D1'));
  assert.equal(isaac.spatial_review.unresolved_discovery_constraint, true);
  assert.equal(game(spatial, 646570).evidence_state, 'partial_evidence_to_review');
});

test('총평·예상 의향·노출 여부는 입력으로 사용하지 않고 공간 인터뷰도 일반 조건만 투영', () => {
  const changed = structuredClone(spatialInputs);
  changed.interview.known_observations = [{ target: 'Synthetic opposite whole-game label', response: 'avoid' }];
  changed.interview.response_analysis.exposure_reports = [{ appid: 1942280, game_preference: 'positive', statement: 'Synthetic-only opposite label' }];
  assert.deepEqual(build(profile, changed).games, build().games);
  const projected = projectSpatialInterview(spatialInputs.interview);
  assert.deepEqual(projected.known_observations, []);
  assert.deepEqual(projected.response_analysis.exposure_reports, []);
  assert.equal(projected.questions.some(q => q.id === 'brotato_exposure'), false);
  const invalid = structuredClone(profile); invalid.user_evaluation = { verdict: 'avoid' };
  assert.throws(() => build(invalid), /알 수 없는 프로필 필드/);
});

test('같은 의미·같은 범위의 반복 근거는 합산하지 않고 다른 범위의 partial도 보존', () => {
  const { session } = projectGeneralSession(bank, profile);
  const item = recommendGames(session).games.find(g => g.appid === 1942280).positive[0];
  const partial = { ...structuredClone(item), source_status: 'partial', scope_or_note: 'synthetic narrower uncertain scope' };
  const out = groupDiscoveryEvidence({ positive: [item, structuredClone(item), partial,
    { kind: 'direct_core_experience_preference', response: 'like', text: 'synthetic core must be ignored' }], concerns: [] }, null);
  assert.equal(out.length, 1); assert.equal(out[0].claims.length, 2);
  assert.equal(out[0].confirmation, 'partial_or_unconfirmed');
  assert.ok(!Object.hasOwn(out[0], 'score')); assert.ok(!Object.hasOwn(out[0], 'weight'));
});

test('일부 긍정은 전체 활동 회피와 공존할 수 있으며 탐색은 확정 추천이 아님', () => {
  const p = syntheticProfile('avoid'), session = new Session(bank); importResponseProfile(session, p);
  assert.equal(recommendGames(session).games.find(g => g.appid === 262060).status, 'conflict');
  const discovery = build(p), dd = game(discovery, 262060);
  assert.equal(dd.evidence_state, 'interest_elements_observed');
  assert.equal(dd.whole_activity_acceptance, 'not_established_by_feature_matches');
  assert.equal(dd.final_recommendation, null);
  assert.equal(game(discovery, 1942280).concerns.some(e => e.semantic_key === 'spatial:fixed_area_character_control_context'), true);
  assert.equal(discovery.final_recommendation, null);
});

test('미응답/unknown을 긍정으로 채우지 않음: 명시적 합성 전부 unknown 경계', () => {
  const p = syntheticProfile('unknown');
  for (const values of Object.values(p.questions)) for (const key of Object.keys(values)) values[key] = 'unknown';
  for (const key of Object.keys(p.experience_answers)) p.experience_answers[key] = 'unknown';
  for (const [key, entry] of Object.entries(p.provenance)) {
    if (key.startsWith('core:')) continue;
    entry.value = 'unknown';
  }
  const spatial = structuredClone(spatialInputs);
  for (const row of spatial.interview.response_analysis.preferences) row.response = 'unknown';
  const out = build(p, spatial);
  assert.ok(out.games.every(g => g.evidence_state === 'no_positive_evidence'));
  assert.ok(out.games.every(g => !g.confirmed_positive_elements.length && !g.limited_positive_elements.length));
});

test('네 실제 개발 사례의 병렬 의미와 미검수 게임의 공간 부족을 그대로 표시', () => {
  const out = build();
  assert.ok(game(out, 1942280).confirmed_positive_elements.some(e => e.semantic_key === 'question:Q02/Q02_a'));
  assert.ok(game(out, 262060).concerns.some(e => e.semantic_key === 'question:Q08/Q08_b'));
  assert.ok(!game(out, 646570).concerns.some(e => e.semantic_key.startsWith('core:')));
  assert.equal(game(out, 262060).spatial_review.coverage, 'not_reviewed_for_this_game');
  assert.equal(game(out, 2379780).evidence_state, 'no_positive_evidence');
  assert.ok(game(out, 2379780).user_preference_gaps.length > 0);
});

test('탐색은 카탈로그 순서이며 supported/점수/확률/게임 ID 예외를 도입하지 않음', () => {
  const out = build();
  assert.deepEqual(out.games.map(g => g.appid), bank.metadata.games.map(g => g.appid));
  assert.equal(out.ranking, 'not_performed');
  assert.ok(out.games.every(g => !['supported', 'caution', 'conflict', 'insufficient'].includes(g.evidence_state)));
  const text = formatCandidateDiscovery(out);
  assert.match(text, /확정 추천이나 순위가 아닙니다/); assert.ok(!text.includes('추천 근거 충분'));
  const code = readFileSync(new URL('../experiments/candidate-discovery-2026-11-14/discovery.mjs', import.meta.url), 'utf8');
  assert.ok(!/1942280|250900|262060|646570|Brotato|Vampire|Isaac/.test(code));
});

test('보존 입력 41개·공식 열 게임 판단·v13·기존 후보 격리 유지', () => {
  for (const [p, expected] of Object.entries(read(base + 'preservation-baseline.json').files))
    assert.equal(createHash('sha256').update(preservedInputBytes(p, expected)).digest('hex'), expected, p);
  const actual = new Session(bank); importResponseProfile(actual, profile);
  build(); assert.deepEqual(exportResponseProfile(actual), profile);
  assert.deepEqual(recommendGames(actual), read('recommender-mvp/experiments/dd-sts-preference-analysis-2026-11-14/recommendation.snapshot.json').recommendations);
  assert.deepEqual(read('recommender-mvp/development-catalog/catalog.json').games, []);
  assert.ok(read('recommender-mvp/development-catalog/pending-candidates.json').candidates.every(row => row.admission === 'quarantined'));
});
