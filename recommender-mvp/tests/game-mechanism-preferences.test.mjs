import { preservedInputBytes } from '../preserved-inputs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadBank, Session } from '../engine.mjs';
import { importResponseProfile, exportResponseProfile } from '../response-profile.mjs';
import { recommendGames } from '../recommendation.mjs';
import { validateGameMechanismPreferences, preferencesForMechanism, gameMechanismDiagnostics } from '../game-mechanism-preferences.mjs';
import { loadDevelopmentCatalog } from '../development-catalog.mjs';
import { createDevelopmentSession, developmentReport } from '../development-session.mjs';
import { runDevelopmentCLI } from '../cli-development.mjs';
import { analyzeQ08MappingApplicability } from '../experiments/game-mechanism-diagnostics-2026-11-14/run.mjs';

const root = new URL('../../', import.meta.url);
const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const bank = await loadBank();
const profile = read('recommender-mvp/experiments/current-user-evaluation-2026-11-14/responses.evaluated.json');
const notes = read('recommender-mvp/profiles/current-user-game-mechanisms.json');
const create = (p = profile) => { const s = new Session(bank); importResponseProfile(s, structuredClone(p)); return s; };
const snapshot = read('recommender-mvp/experiments/dd-sts-preference-analysis-2026-11-14/recommendation.snapshot.json');
const campaign = 'progression.campaign_continuity/1';

test('실제 v13과 기존 열 게임 판정은 새 진단 후에도 전체 동일하며 DD caution 유지', () => {
  const session = create(), before = exportResponseProfile(session);
  const recommendation = recommendGames(session), diagnostics = gameMechanismDiagnostics(session, notes, recommendation);
  assert.deepEqual(recommendation, snapshot.recommendations);
  assert.equal(diagnostics.games[0].official_status, 'caution');
  assert.deepEqual(exportResponseProfile(session), before);
  assert.equal(before.questions.Q08.Q08_b, 'avoid');
  assert.deepEqual(recommendGames(session), recommendation);
});

test('DD 일반 우려는 계산용, 게임별 진행 like는 진단용으로 출처·범위를 구분', () => {
  const session = create(), result = gameMechanismDiagnostics(session, notes, recommendGames(session));
  const dd = result.games.find(g => g.appid === 262060);
  const comparison = dd.scope_reviews.find(r => r.mechanism_id === campaign);
  assert.equal(comparison.general_response, 'avoid');
  assert.equal(comparison.game_specific_response, 'like');
  assert.equal(comparison.relation.relation, 'narrower_scope');
  assert.equal(comparison.assessment, 'different_scope_applicability_requires_review');
  assert.equal(comparison.general_evidence.length, 1);
  assert.equal(comparison.general_evidence[0].used_in_recommendation, true);
  assert.equal(comparison.general_response_provenance.revision, 1);
  assert.equal(comparison.automatic_override, false);
  assert.equal(comparison.creates_recommendation_conflict, false);
  assert.ok(dd.direct_mechanism_preferences.every(r => r.used_in_recommendation === false));
});

test('DD 기록은 같은 메커니즘을 조회해도 다른 게임으로 전파되지 않음', () => {
  const data = validateGameMechanismPreferences(notes, create());
  assert.equal(preferencesForMechanism(data, 262060, campaign).length, 1);
  assert.deepEqual(preferencesForMechanism(data, 646570, campaign), []);
  const session = create();
  assert.deepEqual(gameMechanismDiagnostics(session, data, recommendGames(session)).games.map(g => g.appid), [262060]);
});

test('상위·하위 관계는 선호 상속이 아니며 다른 메커니즘과 일반 응답을 채우지 않음', () => {
  for (const row of notes.preferences) {
    const single = structuredClone(notes); single.preferences = [{ ...structuredClone(row), part_of: null }];
    const data = validateGameMechanismPreferences(single, create());
    const other = row.mechanism.id === campaign ? 'progression.hero_development/1' : campaign;
    assert.deepEqual(preferencesForMechanism(data, 262060, other), []);
    const copy = preferencesForMechanism(data, 262060, row.mechanism.id); copy[0].response = 'avoid';
    assert.equal(preferencesForMechanism(data, 262060, row.mechanism.id)[0].response, 'like');
  }
});

test('허탈감과 재도전 행동에는 rating이 없으며 avoid·worth_replaying으로 변환하지 않음', () => {
  const session = create(), before = recommendGames(session), diag = gameMechanismDiagnostics(session, notes, before);
  assert.equal(diag.games[0].experiences.length, 2);
  assert.ok(diag.games[0].experiences.every(e => e.inferred_rating === null && !Object.hasOwn(e, 'response')));
  assert.equal(before.games.find(g => g.appid === 262060).worth_replaying.result, 'unknown');
  const bad = structuredClone(notes); bad.experiences[0].response = 'avoid';
  assert.throws(() => validateGameMechanismPreferences(bad, session), /invalid fields/);
});

test('실제 플레이와 영상 기반 예상은 별도 보존: 명시적 합성 계약 검사', () => {
  const p = structuredClone(profile); p.profile.kind = 'synthetic'; p.profile.source = { kind: 'synthetic_test', reference: 'synthetic-contract-test' };
  // Test-only provenance throughout; these are not additional actual user answers.
  for (const entry of Object.values(p.provenance)) entry.source = { kind: 'synthetic_test', reference: 'synthetic-contract-test' };
  p.history = [];
  const s = create(p), d = structuredClone(notes);
  d.sources.forEach(source => { source.kind = 'synthetic_test'; source.reference = 'synthetic-contract-test'; });
  d.preferences[1].evaluation_basis = { kind: 'anticipated', evidence: ['video'] };
  const out = validateGameMechanismPreferences(d, s);
  assert.equal(out.preferences[0].evaluation_basis.kind, 'direct_play');
  assert.deepEqual(out.preferences[1].evaluation_basis, { kind: 'anticipated', evidence: ['video'] });
  d.preferences[1].evaluation_basis.kind = 'direct_play';
  assert.throws(() => validateGameMechanismPreferences(d, s), /remain distinct/);
});

test('프로필 ID·버전과 실제/합성 출처가 맞지 않으면 거부', () => {
  for (const change of [d => d.profile_ref.version++, d => d.profile_ref.id = 'someone-else', d => d.sources[0].kind = 'synthetic_test']) {
    const bad = structuredClone(notes); change(bad);
    assert.throws(() => validateGameMechanismPreferences(bad, create()));
  }
});

test('객관 특징 참조의 문장·상태·출처 불일치를 사용자 like로 보완하지 않음', () => {
  for (const change of [r => r.quote += ' invented', r => r.status = 'unknown', r => r.evidence_refs = ['nonexistent']]) {
    const bad = structuredClone(notes); change(bad.preferences[0].mechanism.feature_refs[0]);
    assert.throws(() => validateGameMechanismPreferences(bad, create()), /mismatch/);
  }
});

test('미승인 게임 기록은 후보 파일을 읽지 않고 입력 게임 집합에서 거부', () => {
  const bad = structuredClone(notes); bad.preferences[0].appid = 3405340;
  assert.throws(() => validateGameMechanismPreferences(bad, create()), /approved development input/);
});

test('관계의 의미 버전 오류와 순환을 거부하고 별도 의미는 충돌로 간주하지 않음', () => {
  const session = create(), diag = gameMechanismDiagnostics(session, notes, recommendGames(session));
  assert.ok(diag.games[0].scope_reviews.filter(r => r.relation.relation === 'different_meaning')
    .every(r => r.assessment === 'different_meaning_not_a_direct_comparison'));
  const bad = structuredClone(notes); bad.preferences[0].general_relation.question_version = 'different-version';
  assert.throws(() => validateGameMechanismPreferences(bad, session), /meaning\/scope/);
  const cyclic = structuredClone(notes); cyclic.preferences[2].part_of = cyclic.preferences[0].id;
  assert.throws(() => validateGameMechanismPreferences(cyclic, session), /Cyclic/);
  // A test-only relation review still cannot create an official conflict or precedence rule.
  const sameScope = structuredClone(notes); sameScope.preferences[2].general_relation.relation = 'same_meaning_same_scope';
  const review = gameMechanismDiagnostics(session, sameScope, recommendGames(session)).games[0].scope_reviews.find(r => r.mechanism_id === campaign);
  assert.equal(review.assessment, 'same_scope_opposed_reports_require_review');
  assert.equal(review.creates_recommendation_conflict, false);
  assert.equal(recommendGames(session).games.find(g => g.appid === 262060).status, 'caution');
});

test('개발용 보고는 명시적 선택 입력에서만 진단을 추가하며 기존 recommendation 불변', async () => {
  const input = await loadDevelopmentCatalog();
  const envelope = { schema_version: 'development-response/1', input_sha256: input.input.input_sha256, response_profile: profile };
  const session = createDevelopmentSession(input, envelope);
  const before = developmentReport(session, input), after = developmentReport(session, input, { mechanismPreferences: notes });
  assert.ok(!Object.hasOwn(before, 'game_mechanism_diagnostics'));
  const { game_mechanism_diagnostics, ...unchanged } = after;
  assert.deepEqual(unchanged, before);
  assert.equal(game_mechanism_diagnostics.recommendation_input, false);
});

test('개발 CLI 선택 입력으로 진단을 표시하며 응답 없는 로드와 중복 옵션은 거부', async () => {
  const responsePath = 'recommender-mvp/experiments/game-mechanism-diagnostics-2026-11-14/responses.development.json';
  const notesPath = 'recommender-mvp/profiles/current-user-game-mechanisms.json';
  const report = await runDevelopmentCLI(['--answers', responsePath, '--mechanism-preferences', notesPath, '--compare', '262060', '646570']);
  assert.equal(report.comparison.left.status, 'caution');
  assert.equal(report.game_mechanism_diagnostics.games[0].direct_mechanism_preferences.length, 3);
  await assert.rejects(runDevelopmentCLI(['--mechanism-preferences', notesPath]), /exact loaded profile/);
  await assert.rejects(runDevelopmentCLI(['--mechanism-preferences', notesPath, '--mechanism-preferences', notesPath]), /Duplicate/);
});

test('B는 DD 매핑만 보류한 별도 가정이며 프로필·은행·다른 게임의 전체 결과 유지', () => {
  const session = create(), before = recommendGames(session), profileBefore = exportResponseProfile(session);
  const result = analyzeQ08MappingApplicability(session);
  assert.equal(result.analysis_only, true); assert.equal(result.official_result_changed, false);
  assert.equal(result.A.dd.status, 'caution'); assert.equal(result.B.dd.status, 'supported');
  assert.equal(result.game_specific_preferences_used_in_B, false);
  assert.ok(result.changes.filter(r => r.appid !== 262060).every(r => r.recommendation_unchanged));
  assert.deepEqual(exportResponseProfile(session), profileBefore);
  assert.deepEqual(recommendGames(session), before);
});

test('기존 사용자·특징·질문·검수 결과 지문 보존과 신규 카탈로그 격리 유지', () => {
  const protectedInputs = read('recommender-mvp/experiments/dd-sts-preference-analysis-2026-11-14/input-sha256.json');
  for (const [p, expected] of Object.entries(protectedInputs)) {
    // The optional applicability hook is an authorized code change. The first test
    // compares all ten default outputs, while original data/profile hashes remain pinned.
    if (p === 'recommender-mvp/recommendation.mjs') continue;
    assert.equal(createHash('sha256').update(preservedInputBytes(p, expected)).digest('hex'), expected, p);
  }
  assert.deepEqual(read('recommender-mvp/development-catalog/catalog.json').games, []);
  const pending = read('recommender-mvp/development-catalog/pending-candidates.json');
  assert.ok(pending.candidates.every(g => g.admission === 'quarantined' && g.validation_overlap === 'unknown'));
  const interview = read('recommender-mvp/experiments/dd-sts-preference-analysis-2026-11-14/interview.json');
  assert.deepEqual(notes.sources[0].raw_statements, interview.clarifications[0].raw_user_statements);
  assert.equal(notes.sources[0].reference, interview.clarifications[0].source.reference);
  assert.equal(notes.sources[0].record_version, interview.record_version);
});
