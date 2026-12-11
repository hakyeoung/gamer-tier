import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadDiscoverInputs } from '../discover-inputs.mjs';
import { createDevelopmentSession } from '../development-session.mjs';
import { Session } from '../engine.mjs';
import { recommendGames, coreExperienceQuestion } from '../recommendation.mjs';
import { exportResponseProfile, importResponseProfile, recordScopedAnswers, recordCorePreference } from '../response-profile.mjs';
import { validateGameMechanismPreferences } from '../game-mechanism-preferences.mjs';
import { createEvidenceApplicability } from '../evidence-applicability.mjs';
import { loadDDCampaignApplication, recommendWithDDCampaignReview, describeDDCampaignApplication } from '../dd-campaign-application.mjs';
import { CandidateFlow } from '../experiments/candidate-flow-2026-11-14/flow.mjs';

const base = await loadDiscoverInputs();
const actual = () => createDevelopmentSession(base.input, base.envelope);
const dd = r => r.games.find(g => g.appid === 262060);
const link = g => g.evidence_applicability.applications.find(row => row.target === 'Q08/Q08_b');
const compareOthers = (a, b) => a.games.filter(g => g.appid !== 262060).forEach(g => assert.deepEqual(g, b.games.find(o => o.appid === g.appid)));

// Synthetic continuations copy the existing answer values, not the user's
// identity. All new answers below remain synthetic and in memory.
function fixture() {
  const inputs = loadDDCampaignApplication(), source = inputs.profile.response_profile;
  const metadata = { id: 'synthetic:dd-campaign', version: 1, kind: 'synthetic', source: { kind: 'synthetic_test' } };
  source.profile = structuredClone(metadata); source.history = [];
  for (const row of Object.values(source.provenance)) { row.revision = 1; row.source = { kind: 'synthetic_test' }; }
  const baseline = structuredClone(source), key = 'core:881100:v09_881100_D3';
  baseline.profile.version = 2;
  baseline.core_experiences['881100'] = structuredClone(base.envelope.response_profile.core_experiences['881100']);
  baseline.provenance[key] = { value: 'like', question_version: 'core-experience/1', scope_ref: key, revision: 2, source: { kind: 'synthetic_test' } };
  baseline.history = [{ kind: 'answer', target: key, before: null, after: structuredClone(baseline.provenance[key]),
    source: { kind: 'synthetic_test' }, revision: 2 }];
  inputs.baseline_profile.response_profile = baseline;
  inputs.config.profile_id = metadata.id; inputs.config.source_profile_version = 1; inputs.config.baseline_profile_version = 2;
  inputs.preferences.profile_ref = { id: metadata.id, version: 1 };
  for (const row of inputs.preferences.sources) row.kind = 'synthetic_test';
  inputs.reviews.profile_ref = structuredClone(inputs.preferences.profile_ref);
  for (const row of inputs.reviews.reviews) row.provenance.kind = 'synthetic_test';
  inputs.confirmation.source.kind = 'synthetic_test';
  const session = new Session(inputs.bank); importResponseProfile(session, baseline);
  return { inputs, session, features: structuredClone(base.features) };
}
const evaluate = f => recommendWithDDCampaignReview(f.session, f.features, { inputs: f.inputs });

test('실제 v13 원본 검증과 v14 호환 확인 후 캠페인 직접 like만 Q08_b 우려를 대체한다', () => {
  const inputs = loadDDCampaignApplication(), session = actual(), profile = exportResponseProfile(session);
  const source = new Session(inputs.bank); importResponseProfile(source, inputs.profile.response_profile);
  validateGameMechanismPreferences(inputs.preferences, source, base.features);
  assert.throws(() => validateGameMechanismPreferences(inputs.preferences, session, base.features), /exact loaded profile/);
  const before = recommendGames(session, base.features), after = recommendWithDDCampaignReview(session, base.features), game = dd(after), app = link(game);
  assert.equal(dd(before).status, 'caution'); assert.equal(game.status, 'supported');
  assert.equal(app.action, 'adjust_target_scope'); assert.equal(app.original_general_evidence.used_in_calculation, false);
  assert.deepEqual(app.applied_direct_evidence[0].preference_ids, ['dd_campaign_progression']);
  assert.equal(app.applied_direct_evidence[0].response, 'like');
  assert.ok(app.direct_assessments.filter(r => r.preference_id !== 'dd_campaign_progression').every(r => r.state === 'maintain' && !r.used_in_calculation));
  assert.equal(game.evidence_applicability.profile_reuse.source_profile_ref.version, 13);
  assert.equal(game.evidence_applicability.profile_reuse.target_profile_ref.version, 14);
  assert.deepEqual(game.evidence_applicability.profile_reuse.added_slots, ['core:881100:v09_881100_D3']);
  assert.equal(session.rating('Q08_b'), 'avoid'); assert.deepEqual(exportResponseProfile(session), profile);
  assert.deepEqual(loadDDCampaignApplication(), inputs);
  compareOthers(after, before);
  assert.deepEqual(game.sufficiency, dd(before).sufficiency); assert.deepEqual(game.worth_replaying, dd(before).worth_replaying);
  assert.match(describeDDCampaignApplication(game), /시체 생성 해제는 전투 예외/);
});

test('정상 후보 흐름의 공식 판단에 연결하되 일반 선호 탐색에는 직접 like를 섞지 않는다', () => {
  const flow = new CandidateFlow(base), first = flow.snapshot();
  assert.equal(dd(first.current_recommendation).status, 'supported');
  assert.ok(first.discovery.games.find(g => g.appid === 262060).concerns.some(group => group.claims.some(c => c.evidence.facet_id === 'Q08_b')));
  flow.reaction(262060, 'learn_more');
  assert.equal(flow.prepareActivity(262060).kind, 'existing_answer_reused');
  assert.deepEqual(flow.snapshot().response_envelope, base.envelope);
  assert.equal(flow.snapshot().metrics.explicit_new_activity_answers, 0);
});

test('CLI v14 JSON과 사람용 출력에서 적용 이유·원본 버전을 확인한다', () => {
  const args = ['recommender-mvp/cli.mjs', '--adaptive-v2', '--answers',
    'recommender-mvp/experiments/noita-d1d2-audit-2026-11-14/responses.recovered.development.json'];
  const options = { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', windowsHide: true, maxBuffer: 14 * 1024 * 1024 };
  const result = JSON.parse(execFileSync(process.execPath, [...args, '--json'], options));
  assert.equal(dd(result.recommendations).status, 'supported');
  assert.deepEqual(result.response_profile, base.envelope.response_profile);
  assert.equal(dd(result.recommendations).stored_preference_application.source_profile_ref.version, 13);
  assert.match(execFileSync(process.execPath, [...args, '--recommend'], options), /Q08_b 우려 한 건을 대체/);
  const comparison = JSON.parse(execFileSync(process.execPath, [...args, '--compare', '262060', '646570', '--json'], options)).comparison;
  assert.ok(!comparison.left.concerns.some(row => row.facet_id === 'Q08_b'));
  assert.deepEqual(comparison.left.game_mechanism_matches[0].preference_ids, ['dd_campaign_progression']);
  assert.match(comparison.left.preference_application_notice, /일반 avoid는 유지/);
});

for (const [name, change] of [
  ['다른 판본', c => { c.confirmed_scope.edition = 'Different edition'; }],
  ['다른 모드', c => { c.confirmed_scope.mode = 'different_mode'; }],
  ['진행 변경 규칙', c => { c.confirmed_scope.progression_changing_mods_or_special_rules = true; }],
  ['미확정 범위', c => { c.confirmed_scope.mode = null; }],
]) test(`${name}에서는 일반 우려를 유지한다 — 합성 범위 검사`, () => {
  const f = fixture(); change(f.inputs.confirmation);
  const before = recommendGames(f.session, f.features), result = evaluate(f);
  assert.equal(dd(result).status, 'caution');
  assert.equal(dd(result).stored_preference_application.state, 'retained_general');
  assert.deepEqual(dd(result).concerns, dd(before).concerns); compareOthers(result, before);
});

test('검토가 unresolved/different이거나 실제 경험 범위의 일부만 덮으면 대체하지 않는다', () => {
  for (const relation of ['unresolved', 'different', 'direct_subset']) {
    const f = fixture(); f.inputs.reviews.reviews.find(r => r.preference_id === 'dd_campaign_progression').scope_relations.mode = relation;
    const result = evaluate(f);
    assert.equal(dd(result).status, 'caution'); assert.equal(link(dd(result)).action, 'keep_general');
    assert.ok(dd(result).concerns.some(c => c.facet_id === 'Q08_b'));
  }
});

test('영웅/영지 호감은 캠페인 like를 대신하지 않는다', () => {
  const f = fixture(); f.inputs.preferences.preferences.find(r => r.id === 'dd_campaign_progression').response = 'unknown';
  const result = evaluate(f);
  assert.equal(dd(result).status, 'caution'); assert.ok(dd(result).concerns.some(c => c.facet_id === 'Q08_b'));
});

test('새로 보고된 독립 우려는 남고 append-only 후속 세션에서도 원본 like를 재사용한다 — 합성 응답', () => {
  const f = fixture();
  recordScopedAnswers(f.session, [{ question_id: 'Q09', facet_id: 'Q09_b' }], { Q09_b: 'avoid' },
    { id: 'Q09', version: 'bank-v03/review-1', source: { kind: 'synthetic_test' } });
  const before = recommendGames(f.session, f.features), result = evaluate(f);
  assert.equal(dd(result).status, 'caution'); assert.equal(link(dd(result)).action, 'adjust_target_scope');
  assert.deepEqual(dd(result).concerns.map(c => c.facet_id), ['Q09_b']); compareOthers(result, before);
  assert.equal(f.session.responseProfile.kind, 'synthetic');
});

test('기존 응답/출처/이력 또는 근거 없는 버전 변경은 실패하고 원래 우려를 유지한다', () => {
  for (const mutate of [
    f => { f.session.responseProfile.version++; },
    f => { f.session.responseProfile.entries['Q08/Q08_b'].source.reference = 'changed'; },
    f => { f.session.responseProfile.history[0].source.reference = 'changed'; },
    f => { f.session.responseProfile.id = 'another-user'; },
    f => { f.inputs.preferences.profile_ref.version++; },
    f => { f.inputs.profile.response_profile.profile.version++; },
  ]) {
    const f = fixture(); mutate(f);
    const before = recommendGames(f.session, f.features), result = evaluate(f);
    assert.equal(dd(result).status, 'caution'); assert.equal(dd(result).stored_preference_application.state, 'retained_general');
    assert.deepEqual(dd(result).positive, dd(before).positive); assert.deepEqual(dd(result).concerns, dd(before).concerns);
  }
});

test('D5 인용/상태나 추천 대상 판본 변경은 사용자 범위 확인으로 덮지 않는다', () => {
  for (const change of [
    game => { game.dimensions.D5.legacy_v09.description += ' synthetic change'; },
    game => { game.dimensions.D5.legacy_v09.status = 'partial'; },
    game => { game.edition_scope = 'Synthetic different target edition'; },
  ]) {
    const f = fixture(); change(f.features.games.find(g => g.appid === 262060));
    const result = evaluate(f);
    assert.equal(dd(result).status, 'caution');
    assert.match(dd(result).stored_preference_application.reasons[0], /Feature reference|Target mapping\/scope/);
  }
});

test('출처 파일 경로와 지문을 고정하고 임의 파일로 재지정할 수 없다', () => {
  const config = loadDDCampaignApplication().config;
  config.documents.profile.sha256 = '0'.repeat(64);
  assert.throws(() => loadDDCampaignApplication(config), /digest mismatch/);
  config.documents.profile.document = 'synthetic-not-read.json';
  assert.throws(() => loadDDCampaignApplication(config), /path mismatch/);
});

test('합성·다른 사용자·과거 v13에는 정상 경로의 실제 범위 확인을 자동 적용하지 않는다', () => {
  const f = fixture();
  assert.deepEqual(recommendWithDDCampaignReview(f.session, f.features), recommendGames(f.session, f.features));
  const inputs = loadDDCampaignApplication(), old = new Session(inputs.bank); importResponseProfile(old, inputs.profile.response_profile);
  assert.deepEqual(recommendWithDDCampaignReview(old, base.features), recommendGames(old, base.features));
  const other = actual(); other.responseProfile.id = 'other-user';
  assert.deepEqual(recommendWithDDCampaignReview(other, base.features), recommendGames(other, base.features));
});

test('원본 v13 컨텍스트를 v14에 복사하거나 사용 후 변경한 컨텍스트를 재사용할 수 없다', () => {
  const inputs = loadDDCampaignApplication(), target = actual(), source = new Session(inputs.bank);
  importResponseProfile(source, inputs.profile.response_profile);
  const oldContext = createEvidenceApplicability(source, inputs.preferences, inputs.reviews, base.features);
  assert.throws(() => recommendGames(target, base.features, { evidenceApplicability: oldContext }), /another input/);
  const context = createEvidenceApplicability(target, inputs.preferences, inputs.reviews, base.features, { sourceSession: source });
  source.responseProfile.version++;
  assert.throws(() => recommendGames(target, base.features, { evidenceApplicability: context }), /stale/);
});

test('무관한 새 core 답변의 append-only 추가가 기존 DD 적용을 취소하지 않는다 — 합성 응답', () => {
  const f = fixture();
  recordCorePreference(f.session, coreExperienceQuestion(f.session, 1942280, f.features), 'neutral', f.features, 'synthetic-only');
  const result = evaluate(f);
  assert.equal(dd(result).status, 'supported'); assert.equal(link(dd(result)).action, 'adjust_target_scope');
});
