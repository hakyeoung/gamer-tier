import { preservedInputBytes } from '../preserved-inputs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadBank, Session } from '../engine.mjs';
import { importResponseProfile, exportResponseProfile } from '../response-profile.mjs';
import { recommendGames } from '../recommendation.mjs';
import { CONDITIONS, assessSpatialCondition, buildSpatialShadow, validateScopes } from '../experiments/spatial-shadow-2026-11-14/shadow.mjs';

const root = new URL('../../', import.meta.url), base = 'recommender-mvp/experiments/spatial-shadow-2026-11-14/';
const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const bank = await loadBank(), spatial = read(base + 'features.json'), scopes = read(base + 'scopes.json');
const interview = read('recommender-mvp/experiments/spatial-progression-2026-11-14/interview.json');
const profiles = new Map(interview.response_analysis.preferences.map(p => [p.id, p]));
const factor = (value = null, status = value === null ? 'unknown' : 'confirmed') => ({ value, status, claim_refs: [] });
// Pure matching counterexamples only. No invented game, media claim or response is saved as actual data.
function example(values = {}, level = 'run_progression') {
  const keys = ['activity_context', 'extent', 'room_passage', 'place_discovery', 'route_choice', 'decision_frequency', 'exhaustive_search'];
  return { level, review: { meaning_match: 'same', scope_match: 'same' },
    factors: Object.fromEntries(keys.map(key => [key, factor(values[key] ?? null)])) };
}
const match = (id, scope, pref = null) => {
  const condition = CONDITIONS.find(row => row.id === id);
  return assessSpatialCondition(condition, scope, pref ?? profiles.get(condition.preference));
};

test('합성 반례: 고정 공간 + 직접 캐릭터 조작에는 조건부 우려', () => {
  const s = example({ activity_context: 'avatar_control', extent: 'fixed_area' });
  assert.equal(match('A', s).evidence_role, 'concern'); assert.equal(match('B', s).state, 'not_applicable');
});
test('합성 반례: 고정 공간 + 전략 관리 중심은 neutral이며 직접 조작으로 복사하지 않음', () => {
  const s = example({ activity_context: 'strategic_management', extent: 'fixed_area' });
  assert.equal(match('B', s).evidence_role, 'neutral'); assert.equal(match('A', s).state, 'not_applicable');
});
test('합성 반례: 진행 있음 + 적은 판단 기회도 긍정 가능', () => {
  const s = example({ extent: 'progressing_spaces', room_passage: 'present', decision_frequency: 'few' });
  assert.equal(match('C', s).evidence_role, 'positive'); assert.equal(match('F', s).evidence_role, 'positive');
});
test('합성 반례: 진행 있음 + 많은 판단을 적은 판단 조건과 동일시하지 않음', () => {
  const s = example({ extent: 'progressing_spaces', room_passage: 'present', decision_frequency: 'many' });
  assert.equal(match('C', s).evidence_role, 'positive'); assert.equal(match('F', s).state, 'not_applicable');
});
test('합성 반례: 방 전환이 있어도 경로 선택이 없다면 별도 유지', () => {
  const s = example({ room_passage: 'present', route_choice: 'absent' });
  assert.equal(match('C', s).evidence_role, 'positive'); assert.equal(match('E', s).state, 'not_applicable');
});
test('합성 반례: 장소 발견 호감과 과도한 필수 수색 우려는 공존하며 상쇄하지 않음', () => {
  const s = example({ place_discovery: 'present', exhaustive_search: 'present' });
  assert.equal(match('D', s).evidence_role, 'positive'); assert.equal(match('G', s).evidence_role, 'concern');
});
test('합성 반례: 공간 특징 partial은 우려로 승격하지 않음', () => {
  const s = example({ activity_context: 'avatar_control', extent: 'fixed_area' }); s.factors.extent.status = 'partial';
  assert.equal(match('A', s).state, 'deferred'); assert.equal(match('A', s).evidence_role, null);
});
test('합성 반례: 사용자 공간 unknown은 다른 응답에서 채우지 않음', () => {
  const s = example({ activity_context: 'avatar_control', extent: 'fixed_area' });
  const out = match('A', s, { response: 'unknown' }); assert.equal(out.reason, 'user_preference_unknown'); assert.equal(out.evidence_role, null);
});
test('합성 반례: 다른 국면의 조작과 공간 정보를 합쳐 하나의 조건을 만들지 않음', () => {
  const combat = example({ activity_context: 'avatar_control' });
  const management = example({ activity_context: 'strategic_management', extent: 'fixed_area' }, 'inter_wave');
  assert.equal(match('A', combat).state, 'deferred'); assert.equal(match('A', management).state, 'not_applicable');
  assert.equal(match('B', management).reason, 'spatial_duration_or_unit_mismatch');
});
test('합성 반례: 한 방의 일시적 전투 경계를 런 전체 고정 공간 회피로 확대하지 않음', () => {
  const s = example({ activity_context: 'avatar_control', extent: 'fixed_area' }, 'encounter');
  assert.equal(match('A', s).reason, 'spatial_duration_or_unit_mismatch');
});
test('합성 반례: 혼합 활동은 전략/직접 조작 중 임의로 하나를 골라 적용하지 않음', () => {
  const s = example({ activity_context: 'mixed', extent: 'fixed_area' });
  assert.equal(match('A', s).reason, 'mixed_activity_requires_phase_review');
  assert.equal(match('B', s).state, 'deferred');
});

function actual() {
  const profile = read('recommender-mvp/experiments/current-user-evaluation-2026-11-14/responses.evaluated.json');
  const session = new Session(bank); importResponseProfile(session, profile);
  return { session, profile, spatial, interview, scopes, baseline: recommendGames(session) };
}
test('실제 개발 비교: 공식 결과·필수 부족을 보존하며 공간 근거만 제한적으로 추가', () => {
  const args = actual(), out = buildSpatialShadow(args);
  const isaac = out.games.find(g => g.appid === 250900), brotato = out.games.find(g => g.appid === 1942280);
  assert.deepEqual(isaac.spatial_positive.map(row => row.condition), ['C', 'D']);
  assert.deepEqual(brotato.spatial_concerns.map(row => row.condition), ['A']);
  assert.equal(isaac.unresolved_discovery_constraint, true);
  assert.ok(brotato.spatial_neutral.length === 0); // Shop management never cancels avatar-combat concern.
  assert.deepEqual(brotato.official_blocking.map(row => row.id), ['core_preference']);
  assert.equal(out.final_verdict_policy, 'not_defined_evidence_only');
  assert.ok(out.games.every(g => g.shadow_final_status === 'not_assigned'));
  assert.deepEqual(recommendGames(args.session), args.baseline); assert.deepEqual(exportResponseProfile(args.session), args.profile);
});
test('사용자 총평 라벨은 공간 매칭 입력이 아니며 게임 ID·장르 예외 없음', () => {
  const args = actual(), negative = read(base + 'user-evaluation.json'), opposite = structuredClone(negative);
  opposite.game.worth_trying.user_verdict = 'positive'; opposite.game.raw_user_reason = 'Synthetic opposite evaluation, not a real report';
  assert.deepEqual(buildSpatialShadow({ ...args, userEvaluation: negative }), buildSpatialShadow({ ...args, userEvaluation: opposite }));
  const code = readFileSync(new URL('../experiments/spatial-shadow-2026-11-14/shadow.mjs', import.meta.url), 'utf8');
  assert.ok(!/1942280|250900|Vampire|Brotato|Isaac/.test(code));
  assert.equal(negative.game.played, false); assert.equal(negative.game.experienced_play_satisfaction.user_verdict, 'unknown');
  assert.equal(negative.game.experienced_replay_satisfaction.user_verdict, 'unknown');
  assert.equal(negative.game.core_experience_response, null); assert.equal(negative.recommendation_input, false);
});
test('원문 근거 상태·게임·국면 참조가 안 맞거나 범위 미검토이면 보류/거부', () => {
  const bad = structuredClone(scopes); bad.scopes[0].factors.route_choice.status = 'confirmed';
  assert.throws(() => validateScopes(bad, spatial, interview, bank), /cannot promote/);
  const wrong = structuredClone(scopes); wrong.scopes[0].factors.activity_context.claim_refs = ['brotato_avatar_context'];
  assert.throws(() => validateScopes(wrong, spatial, interview, bank), /wrong game/);
  const args = actual(), uncertain = structuredClone(scopes); uncertain.scopes[1].review.scope_match = 'unresolved';
  const out = buildSpatialShadow({ ...args, scopes: uncertain });
  assert.deepEqual(out.games.find(g => g.appid === 1942280).spatial_concerns, []);
});
test('기존 프로필·공간 인터뷰·DD 정책·질문·원본 특징 35개와 공식 10개 결과 보존', () => {
  const protectedInputs = read(base + 'preservation-baseline.json').files;
  for (const [p, sha] of Object.entries(protectedInputs)) assert.equal(createHash('sha256').update(preservedInputBytes(p, sha)).digest('hex'), sha, p);
  const args = actual();
  assert.deepEqual(args.baseline, read('recommender-mvp/experiments/dd-sts-preference-analysis-2026-11-14/recommendation.snapshot.json').recommendations);
  assert.equal(args.profile.core_experiences['1942280'], undefined);
});
