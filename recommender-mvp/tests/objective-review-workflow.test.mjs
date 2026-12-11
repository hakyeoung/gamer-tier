import { preservedInputBytes } from '../preserved-inputs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { assessObservation, validateReviewItem, formatReviewItem } from '../experiments/objective-review-workflow-2026-11-14/review-record.mjs';
import { loadFlowInputs } from '../experiments/candidate-flow-2026-11-14/inputs.mjs';
import { createDevelopmentSession } from '../development-session.mjs';
import { recommendGames } from '../recommendation.mjs';
import { exportResponseProfile } from '../response-profile.mjs';

const base = new URL('../experiments/objective-review-workflow-2026-11-14/', import.meta.url), root = new URL('../../', import.meta.url);
const read = p => JSON.parse(readFileSync(new URL(p, base), 'utf8'));
// Entirely synthetic boundary claim/observation. Not a real game's fact or a human response.
const scope = { platform: 'PC', edition: 'synthetic base', mode: 'synthetic solo', input: 'keyboard/mouse', phase: 'synthetic active combat' };
const item = { schema_version: 'objective-review-item/1', id: 'synthetic_time_rule', appid: 700000001, dimension: 'D2',
  fact_to_check: 'Synthetic: world progresses during active combat', assertion_type: 'scoped_behavior', scope,
  current_status: 'partial', required_for_current_recommendation: true,
  why_needed: 'Synthetic mandatory temporal fact, not a user taste.',
  sources: [{ id: 'clip', kind: 'video', reference: 'https://example.invalid/synthetic-clip', suggested_interval_seconds: [10,12], support_and_limits: 'Synthetic test interval only.' },
    { id: 'doc', kind: 'document', reference: 'https://example.invalid/synthetic-manual', support_and_limits: 'Synthetic explicit rule only.' },
    { id: 'local', kind: 'local_record', reference: 'synthetic-local-observation', support_and_limits: 'Synthetic direct observation record only.' }] };
const observation = { schema_version: 'objective-observation/1', record_version: 1, item_id: item.id, appid: item.appid,
  observer: 'user', recorded_on: '2026-11-14', result: 'confirmed', method: 'video_observation',
  scope, source_id: 'clip', start_seconds: 10, end_seconds: 12, evidence_basis: 'visible_fact',
  raw_observation: 'Synthetic: visible moving world within a continuous shot.' };

test('영상 검수는 원본 영상·실제 구간·관찰 원문을 연결하고 직접 플레이나 선호를 만들지 않음: 합성 경계', () => {
  const before = structuredClone({ item, observation }), result = assessObservation(item, observation);
  assert.equal(result.disposition, 'scoped_support_recorded'); assert.equal(result.original_source.reference, item.sources[0].reference);
  assert.equal(result.observation.raw_observation, observation.raw_observation);
  assert.equal(result.observation_from_direct_play, false); assert.equal(result.preference_slot_written, false);
  assert.equal(result.automatic_dimension_promotion, false); assert.equal(result.actual_satisfaction_inferred, false);
  assert.deepEqual({ item, observation }, before);
  assert.match(formatReviewItem(item), /확인됨 \/ 반대 사실 확인 \/ 판단 불가/);
  assert.match(formatReviewItem(item), /10~12초/);
});

test('반대 사실은 기존 confirmed를 삭제하지 않고 양쪽 근거를 재검토하도록 보존: 합성 경계', () => {
  const confirmed = { ...item, current_status: 'confirmed' };
  const result = assessObservation(confirmed, { ...observation, result: 'opposite_confirmed', opposite_fact: 'Synthetic visible opposite temporal behavior' });
  assert.equal(result.disposition, 'counterevidence_review_required'); assert.equal(confirmed.current_status, 'confirmed');
  assert.ok(result.observation.opposite_fact);
  assert.throws(() => assessObservation(item, { ...observation, result: 'opposite_confirmed' }), /opposite fact/);
});

test('미관찰·판단 불가는 confirmed/반대로 바꾸지 않으며 모르는 타임스탬프를 요구하지 않음', () => {
  for (const result of ['confirmed','opposite_confirmed']) assert.equal(assessObservation(item, {
    ...observation, result, opposite_fact: 'Synthetic opposite claim', evidence_basis: 'not_observed'
  }).disposition, 'unresolved');
  assert.equal(assessObservation(item, { ...observation, result: 'indeterminate', start_seconds: null, end_seconds: null,
    evidence_basis: 'not_observed', raw_observation: 'Synthetic: cannot access the clip.' }).disposition, 'unresolved');
});

test('영상의 기능 미사용은 전역 부재의 증거가 아니며 실제 기능 관찰은 부재 주장에 반대 근거가 됨', () => {
  const absence = { ...item, assertion_type: 'global_absence' };
  assert.equal(assessObservation(absence, observation).disposition, 'unresolved');
  assert.equal(assessObservation(absence, { ...observation, result: 'opposite_confirmed', opposite_fact: 'Synthetic function visibly used.' }).disposition,
    'counterevidence_review_required');
  assert.equal(assessObservation(absence, { ...observation, method: 'document_read', source_id: 'doc', locator: 'synthetic explicit rule',
    evidence_basis: 'explicit_rule' }).disposition, 'scoped_support_recorded');
});

test('판본·국면·장치가 불명확하거나 범위가 다르면 차원 전체로 일반화하지 않음', () => {
  for (const modified of [{ edition: 'other edition' }, { phase: 'different phase' }, { input: 'unknown' }])
    assert.equal(assessObservation(item, { ...observation, scope: { ...scope, ...modified } }).disposition, 'scope_review_required');
  assert.equal(assessObservation(item, { ...observation, scope: { ...scope, mode: '미확인' } }).disposition, 'scope_review_required');
  const unclear = { ...scope, edition: '판본 미확인 (영상에 표시 없음)' };
  assert.equal(assessObservation({ ...item, scope: unclear }, { ...observation, scope: unclear }).disposition, 'scope_review_required');
});

test('검수 결과·출처·방법을 검증하고 빈 템플릿이나 like를 객관 사실로 받지 않음', () => {
  assert.throws(() => assessObservation(item, { ...observation, result: 'like' }), /Explicit observer/);
  assert.throws(() => assessObservation(item, { ...observation, worth_trying: 'like' }), /Unknown observation field/);
  assert.throws(() => assessObservation(item, { ...observation, source_id: 'missing' }), /original video/);
  assert.throws(() => assessObservation(item, { ...observation, method: 'direct_play_observation' }), /Source\/method/);
  assert.throws(() => assessObservation(item, { ...observation, start_seconds: null, end_seconds: null }), /timestamp/);
  const direct = assessObservation(item, { ...observation, method: 'direct_play_observation', source_id: 'local', locator: 'synthetic session notes' });
  assert.equal(direct.observation_from_direct_play, true); assert.equal(direct.actual_satisfaction_inferred, false);
  assert.throws(() => validateReviewItem(read('review-worksheet.template.json').item), /identity/);
});

test('Noita는 기존 검수만 재사용해 실제 like 유지·수동 핵심 검수 0·다른 9개 결과 동일', async () => {
  const triage = read('noita-triage.json'); assert.deepEqual(triage.unresolved_core_manual_requests, []);
  assert.deepEqual(triage.actual_manual_observations_received_this_run, []);
  assert.ok(triage.optional_unknowns_not_assigned_to_user.every(row => row.status === 'unknown' && !row.needed_for_current_reviewed_scope));
  assert.ok(triage.additional_evidence_already_acquired_and_reused.every(row => row.new_external_research_this_run === false));
  const answersPath = new URL('../noita-d1d2-audit-2026-11-14/responses.recovered.development.json', base);
  const args = await loadFlowInputs({ answersPath, reviewedNoita: true });
  const session = createDevelopmentSession(args.input, args.envelope), originalProfile = exportResponseProfile(session);
  const before = recommendGames(session), after = recommendGames(session, args.features);
  assert.equal(before.games.find(g => g.appid === 881100).status, 'insufficient');
  assert.equal(after.games.find(g => g.appid === 881100).status, 'supported');
  assert.deepEqual(exportResponseProfile(session), originalProfile); assert.equal(originalProfile.core_experiences[881100].response, 'like');
  for (const old of before.games.filter(g => g.appid !== 881100)) assert.deepEqual(after.games.find(g => g.appid === old.appid), old);
});

test('기존 77개 원본·검수·응답 보존; 변경한 실행 파일은 이전 바이트를 별도 보관', () => {
  const files = read('preservation-baseline.json').files; assert.equal(Object.keys(files).length, 77);
  const archives = JSON.parse(readFileSync(new URL('recommender-mvp/reviewed-features/history/manifest.json', root), 'utf8')).files;
  for (const [p, expected] of Object.entries(files)) {
    if (archives[p]) assert.equal(archives[p].sha256, expected, p);
    assert.equal(createHash('sha256').update(preservedInputBytes(p, expected)).digest('hex'), expected, p);
  }
  assert.deepEqual(JSON.parse(readFileSync(new URL('recommender-mvp/development-catalog/catalog.json', root), 'utf8')).games, []);
});
