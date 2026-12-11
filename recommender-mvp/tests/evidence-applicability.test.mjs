import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadBank, Session } from '../engine.mjs';
import { loadRecommendationFeatures, importRecommendationAnswers, recommendGames } from '../recommendation.mjs';
import { initializeResponseProfile, importResponseProfile, exportResponseProfile } from '../response-profile.mjs';
import { createEvidenceApplicability } from '../evidence-applicability.mjs';
import { runDevelopmentCLI } from '../cli-development.mjs';

const read = p => JSON.parse(readFileSync(new URL('../../' + p, import.meta.url), 'utf8'));
const originalBank = await loadBank(), originalFeatures = loadRecommendationFeatures(originalBank);
const A = 590380, B = 1868140; // Allowed metadata IDs with explicitly synthetic mechanisms/scope below. Not real-game conclusions.
const facetId = 'Q09_b', mechanism = 'synthetic.power_retention/1'; // Deliberately not DD or Q08_b.

function synthetic(options = {}) {
  const { general = 'avoid', direct = 'like', appid = A, includeDirect = true,
    meaning = 'same', basis = 'direct_play', featureStatus = 'confirmed', mappingStatus = featureStatus,
    edition = 'same', mode = 'same', phase = 'same', transfer = 'not_transferable_in_target_scope' } = options;
  const bank = structuredClone(originalBank), features = structuredClone(originalFeatures);
  for (const id of [A, B]) {
    const game = features.games.find(g => g.appid === id);
    game.edition_scope = 'Synthetic base PC single-player';
    game.dimensions.D5.legacy_v09 = { description: 'Synthetic existing-power retention between challenges.', status: featureStatus,
      scope: 'synthetic campaign', note: 'Invented test-only fact', evidence_ref: `synthetic_${id}_D5` };
    features.evidence.push({ id: `synthetic_${id}_D5`, kind: 'external_mechanic' });
  }
  const facet = bank.questions.find(q => q.id === 'Q09').facets.find(f => f.id === facetId);
  facet.supported_examples = [A, B].map(id => ({ game: bank.metadata.games.find(g => g.appid === id).name,
    appid: id, scope_or_note: 'synthetic campaign', source_document: bank.metadata.based_on, source_dimensions: ['D5'], source_status: mappingStatus }));
  const questions = Object.fromEntries(bank.questions.filter(q => q.enabled_in_10game_mvp && q.mode === 'independent_ratings')
    .map(q => [q.id, Object.fromEntries(q.facets.map(f => [f.id, 'neutral']))]));
  questions.Q09[facetId] = general;
  if (options.missingControl) { delete questions.Q02; delete questions.Q01; }
  if (options.coreStatus) features.games.find(g => g.appid === A).dimensions.D1.status = options.coreStatus;
  const session = new Session(bank);
  const main = features.games.find(g => g.appid === A).dimensions.D3;
  importRecommendationAnswers(session, { questions, core_experiences: options.noCore ? {} : { [A]: { response: 'like', evidence_ref: main.evidence_ref } } }, features);
  initializeResponseProfile(session, { id: 'synthetic-applicability', version: 1, kind: 'synthetic', source: { kind: 'synthetic_test', reference: 'synthetic-policy-matrix' } });
  const game = features.games.find(g => g.appid === appid), fact = game.dimensions.D5.legacy_v09;
  const ref = { path: '/dimensions/D5/legacy_v09', quote: fact.description, status: fact.status, evidence_refs: [fact.evidence_ref] };
  const scope = { edition: 'Synthetic reported edition', unit: 'campaign', conditions: ['Invented test-only reported scope'] };
  const row = { id: 'synthetic_direct', appid, mechanism: { id: mechanism, label: 'Synthetic existing-power retention', feature_definition_version: '0.10',
    feature_refs: [ref], reference_limits: [] }, scope, response: direct,
    evaluation_basis: { kind: basis, evidence: [basis === 'direct_play' ? 'direct_play' : 'video'] }, source_id: 'synthetic_source',
    statement: 'Synthetic explicit mechanism response.', general_relation: { question_id: 'Q09', facet_id: facetId, question_version: 'bank-v03/review-1',
      relation: meaning === 'different' ? 'different_meaning' : 'narrower_scope', rationale: 'Synthetic semantic review only', review_reference: 'synthetic-policy-matrix' }, part_of: null };
  if (meaning === 'different') row.mechanism.id = 'synthetic.unrelated_activity/1';
  const notes = { schema_version: 'game-mechanism-preferences/1', record_version: 1, dataset_role: 'development_only',
    profile_ref: { id: 'synthetic-applicability', version: 1 }, sources: [{ id: 'synthetic_source', kind: 'synthetic_test', reference: 'synthetic-policy-matrix',
      recorded_on: '2026-11-14', record_version: 1, raw_statements: [row.statement] }], preferences: includeDirect ? [row] : [], experiences: [] };
  const review = { id: 'synthetic_review', preference_id: row.id, appid, mechanism_id: row.mechanism.id, direct_scope: scope,
    target: { question_id: 'Q09', facet_id: facetId, question_version: 'bank-v03/review-1',
      scope: { edition: game.edition_scope, mode: 'Synthetic default mode', phase: 'synthetic campaign' }, feature_refs: [ref] },
    meaning_match: meaning, scope_relations: { edition, mode, phase }, general_transfer: transfer,
    reason: 'Explicitly synthetic applicability assessment, not an observation about a real game',
    provenance: { kind: 'synthetic_test', reference: 'synthetic-policy-matrix', recorded_on: '2026-11-14', record_version: 1 } };
  const reviews = { schema_version: 'mechanism-applicability-reviews/1', record_version: 1, profile_ref: notes.profile_ref,
    preference_record_version: 1, reviews: includeDirect ? [review] : [] };
  return { bank, features, session, notes, reviews };
}
function evaluate(f) {
  const baseline = recommendGames(f.session, f.features);
  const context = createEvidenceApplicability(f.session, f.notes, f.reviews, f.features);
  const result = recommendGames(f.session, f.features, { evidenceApplicability: context });
  const game = result.games.find(g => g.appid === A), before = baseline.games.find(g => g.appid === A);
  return { baseline, before, result, game, context, application: game.evidence_applicability.applications.find(a => a.target === `Q09/${facetId}`) };
}

const matrix = [
  ['same game/mechanism direct like', {}, 'adjustable', 'adjust_target_scope', 'supported'],
  ['different game direct like', { appid: B }, 'maintain', 'keep_general', 'caution'],
  ['unrelated mechanism', { meaning: 'different' }, 'maintain', 'keep_general', 'caution'],
  ['direct narrower phase', { phase: 'direct_subset' }, 'review', 'keep_general', 'caution'],
  ['direct neutral', { direct: 'neutral' }, 'adjustable', 'adjust_target_scope', 'supported'],
  ['no direct response', { includeDirect: false }, 'maintain', 'keep_general', 'caution'],
  ['video anticipated like', { basis: 'anticipated' }, 'review', 'keep_general', 'caution'],
  ['general like / direct avoid', { general: 'like', direct: 'avoid' }, 'adjustable', 'adjust_target_scope', 'caution'],
  ['partial objective facts', { featureStatus: 'partial' }, 'review', 'keep_general', 'caution'],
  ['unknown objective facts', { featureStatus: 'unknown' }, 'review', 'keep_general', 'supported'],
  ['unresolved edition', { edition: 'unresolved' }, 'review', 'keep_general', 'caution'],
  ['unresolved mode', { mode: 'unresolved' }, 'review', 'keep_general', 'caution'],
  ['unknown direct response', { direct: 'unknown' }, 'review', 'keep_general', 'caution'],
  ['different phase', { phase: 'different' }, 'maintain', 'keep_general', 'caution'],
  ['direct covers target', { phase: 'direct_covers_target' }, 'adjustable', 'adjust_target_scope', 'supported'],
  ['transfer not yet resolved', { transfer: 'unresolved' }, 'review', 'keep_general', 'caution'],
];
for (const [name, options, state, action, status] of matrix) test(`합성 정책 행렬: ${name}`, () => {
  const f = synthetic(options), originalProfile = exportResponseProfile(f.session), originalBankCopy = structuredClone(f.bank);
  const { baseline, result, game, application } = evaluate(f);
  assert.equal(application.state, state); assert.equal(application.action, action); assert.equal(game.status, status);
  assert.deepEqual(exportResponseProfile(f.session), originalProfile); assert.deepEqual(f.bank, originalBankCopy);
  assert.equal(f.session.answers.get('Q09')[facetId], options.general ?? 'avoid');
  assert.deepEqual(game.sufficiency, baseline.games.find(g => g.appid === A).sufficiency);
  assert.deepEqual(game.worth_replaying, baseline.games.find(g => g.appid === A).worth_replaying);
  for (const other of result.games.filter(g => g.appid !== (options.appid ?? A))) {
    const { evidence_applicability, ...unchanged } = other;
    assert.deepEqual(unchanged, baseline.games.find(g => g.appid === other.appid));
  }
  if (action === 'adjust_target_scope') {
    assert.equal(application.original_general_evidence.used_in_calculation, false);
    assert.equal(application.applied_direct_evidence[0].response, options.direct ?? 'like');
    assert.equal(application.applied_direct_evidence[0].used_in_calculation, true);
    assert.ok(application.direct_assessments.filter(row => row.state === 'adjustable').every(row => row.used_in_calculation));
  } else {
    assert.deepEqual(game.positive, baseline.games.find(g => g.appid === A).positive);
    assert.deepEqual(game.concerns, baseline.games.find(g => g.appid === A).concerns);
  }
});

test('직접 메커니즘 응답으로 D1~D3·주요 활동·조작/시간 필수 부족을 대신할 수 없음', () => {
  for (const options of [{ coreStatus: 'partial' }, { noCore: true }, { missingControl: true }]) {
    const out = evaluate(synthetic(options));
    assert.equal(out.application.action, 'adjust_target_scope');
    assert.equal(out.game.status, 'insufficient');
    assert.deepEqual(out.game.sufficiency.blocking_ids, out.before.sufficiency.blocking_ids);
    assert.ok(out.game.sufficiency.blocking_ids.length > 0);
  }
});

test('서로 다른 직접 응답·검토 누락·부분 확인 매핑은 자동 우선 없이 재검토', () => {
  const f = synthetic(), second = structuredClone(f.notes.preferences[0]); second.id = 'opposed_direct'; second.response = 'avoid';
  f.notes.preferences.push(second);
  f.reviews.reviews.push({ ...structuredClone(f.reviews.reviews[0]), id: 'opposed_review', preference_id: second.id });
  const out = evaluate(f); assert.equal(out.application.state, 'review'); assert.equal(out.application.action, 'keep_general');
  const absent = synthetic(); absent.reviews.reviews = [];
  assert.equal(evaluate(absent).application.state, 'review');
  assert.equal(evaluate(synthetic({ mappingStatus: 'partial' })).application.state, 'review');
});

test('변경·위조된 입력 연결과 다른 세션의 정책 컨텍스트를 거부', () => {
  const f = synthetic(), out = evaluate(f);
  assert.throws(() => recommendGames(f.session, f.features, { evidenceApplicability: {} }), /missing, stale/);
  assert.throws(() => recommendGames(synthetic().session, f.features, { evidenceApplicability: out.context }), /another input/);
  f.features.games.find(g => g.appid === A).edition_scope += ' changed';
  assert.throws(() => recommendGames(f.session, f.features, { evidenceApplicability: out.context }), /stale/);
  const bad = synthetic(); bad.reviews.reviews[0].mechanism_id = 'synthetic.other/1';
  assert.throws(() => createEvidenceApplicability(bad.session, bad.notes, bad.reviews, bad.features), /mechanism/);
  const wrong = synthetic(); wrong.reviews.reviews[0].target.scope.phase = 'wrong phase';
  assert.throws(() => createEvidenceApplicability(wrong.session, wrong.notes, wrong.reviews, wrong.features), /scope mismatch/);
});

test('실제 DD는 판본·모드 미보고로 재검토이며 기본 판정·v13·다른 게임 보존', async () => {
  const args = ['--answers', 'recommender-mvp/experiments/game-mechanism-diagnostics-2026-11-14/responses.development.json',
    '--mechanism-preferences', 'recommender-mvp/profiles/current-user-game-mechanisms.json'];
  const before = await runDevelopmentCLI(args), after = await runDevelopmentCLI([...args, '--applicability-reviews', 'recommender-mvp/development-catalog/dd-mechanism-applicability.json']);
  assert.deepEqual(after.recommendation, before.recommendation);
  const dd = after.policy_recommendation.games.find(g => g.appid === 262060);
  assert.equal(dd.status, 'caution');
  const q08 = dd.evidence_applicability.applications.find(row => row.target === 'Q08/Q08_b');
  assert.equal(q08.state, 'review'); assert.equal(q08.original_general_evidence.used_in_calculation, true);
  assert.ok(q08.direct_assessments.every(row => row.used_in_calculation === false));
  assert.equal(q08.direct_assessments.find(row => row.preference_id === 'dd_campaign_progression').review.meaning_match, 'same');
  assert.ok(q08.direct_assessments.filter(row => row.preference_id !== 'dd_campaign_progression').every(row => row.state === 'maintain'));
  assert.deepEqual(dd.sufficiency.blocking_ids, []);
  for (const game of after.policy_recommendation.games) {
    const { evidence_applicability, ...unchanged } = game;
    assert.deepEqual(unchanged, before.recommendation.games.find(g => g.appid === game.appid));
  }
  await assert.rejects(runDevelopmentCLI(['--applicability-reviews', 'not-read-without-preferences.json']), /Explicit --mechanism-preferences/);
});
