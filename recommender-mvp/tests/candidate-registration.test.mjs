import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join, dirname, basename, resolve, relative } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { inspectCandidate, prepareCandidate, loadPreparedCandidateSet } from '../candidate-registration.mjs';
import { loadIsolatedCandidateSet } from '../isolated-candidate-inputs.mjs';
import { loadDiscoverInputs } from '../discover-inputs.mjs';
import { CandidateFlow } from '../experiments/candidate-flow-2026-11-14/flow.mjs';
import { runCLI } from '../experiments/candidate-flow-2026-11-14/cli.mjs';
import { runRegistrationCLI } from '../game-catalog/register.mjs';
import { createDevelopmentSession } from '../development-session.mjs';
import { recommendGames } from '../recommendation.mjs';

const workspace = fileURLToPath(new URL('../../', import.meta.url));
const source = new URL('../experiments/independent-discovery-2026-11-16/', import.meta.url);
const scratch = fileURLToPath(new URL('../game-catalog/verification/', import.meta.url));
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const bytes = data => Buffer.from(JSON.stringify(data, null, 2) + '\n');
const sha = data => createHash('sha256').update(data).digest('hex');
const doc = path => relative(workspace, path).replaceAll('\\', '/');
const original = () => ({ featurePath: fileURLToPath(new URL('2071280.features.json', source)),
  mappingPath: fileURLToPath(new URL('2071280.mapping.json', source)),
  reviewPath: fileURLToPath(new URL('2071280.objective-review.json', source)) });

function fixture(t, { reviewMutation, featureMutation, mappingMutation } = {}) {
  mkdirSync(scratch, { recursive: true });
  const folder = mkdtempSync(join(scratch, 'synthetic-registration-'));
  t.after(() => {
    assert.equal(dirname(resolve(folder)), resolve(scratch));
    assert.ok(basename(folder).startsWith('synthetic-registration-'));
    rmSync(folder, { recursive: true, force: true });
  });
  const options = { featurePath: join(folder, 'features.json'), reviewPath: join(folder, 'review.json'),
    mappingPath: join(folder, 'mapping.json'), storeRoot: join(folder, 'prepared') };
  const r = read(original().reviewPath); reviewMutation?.(r);
  writeFileSync(options.reviewPath, bytes(r));
  const f = read(original().featurePath);
  for (const row of f.evidence) { row.document = doc(options.reviewPath); row.document_sha256 = sha(bytes(r)); }
  featureMutation?.(f); writeFileSync(options.featurePath, bytes(f));
  const m = read(original().mappingPath); m.feature_sha256 = sha(bytes(f));
  mappingMutation?.(m); writeFileSync(options.mappingPath, bytes(m));
  return { options, folder, f, m, r };
}
const quiet = { write() {} };
const sink = () => { let text = ''; return { stream: new Writable({ write(chunk, encoding, done) { text += chunk; done(); } }), text: () => text }; };

test('기존 Ravenswatch 패킷의 계약·상태·범위와 보류 매핑을 보존하며 승인하지 않는다', async t => {
  const { options, f } = fixture(t);
  const before = JSON.stringify(f), result = await inspectCandidate(options);
  assert.equal(result.ok, true); assert.equal(result.validation_state, 'passed');
  assert.equal(result.approval_state, 'pending'); assert.equal(result.holdout_overlap, 'not_checked');
  assert.equal(result.automatic_approval, false);
  assert.deepEqual(result.unconfirmed, ['D5', 'D6A', 'D6B']);
  assert.equal(result.unconfirmed_records.filter(r => r.path.startsWith('dimensions.D4.unresolved_actions')).length, 3);
  assert.deepEqual(result.deferred, [{ id: '2071280_Q08_scope_pending', disposition: 'game_review_required' }]);
  assert.equal(JSON.stringify(read(options.featurePath)), before);
  assert.equal(existsSync(options.storeRoot), false);
});

test('준비는 사실 복사 없이 참조 두 문서만 만들며 기존 격리 로더·추천 엔진에서 읽힌다', async t => {
  const { options } = fixture(t), prepared = await prepareCandidate(options);
  assert.equal(prepared.ok, true);
  const registration = read(join(workspace, prepared.registration));
  assert.deepEqual(Object.keys(registration.references), ['features', 'mapping', 'review']);
  assert.equal(registration.games, undefined); assert.equal(registration.facts, undefined);
  const manifestPath = join(workspace, prepared.candidate_set);
  const inputs = await loadIsolatedCandidateSet({ manifestPath }), flow = new CandidateFlow(inputs);
  assert.deepEqual(flow.cards().map(c => c.appid), [2071280]);
  assert.equal(inputs.input.bank.metadata.games.length, 11);
  assert.deepEqual(inputs.input.input.approved_appids, []);
  assert.equal(inputs.featureInput.registration_reuse, true);
  assert.equal(inputs.featureInput.independent_performance_evaluation, false);
  assert.equal(inputs.featureInput.selection_frozen_before_user_evaluation, false);
  assert.deepEqual(inputs.envelope.response_profile.core_experiences, {});
  const game = flow.snapshot().current_recommendation.games.find(g => g.appid === 2071280);
  assert.equal(game.status, 'insufficient'); assert.deepEqual(game.sufficiency.blocking_ids, ['core_preference']);
  assert.equal(game.objective_core.every(row => row.status === 'confirmed'), true);
  assert.equal(game.missing.some(row => row.id === 'mapping_Q08_b'), true);
  const base = await loadDiscoverInputs();
  const baseline = recommendGames(createDevelopmentSession(base.input, { ...base.envelope,
    response_profile: inputs.envelope.response_profile }), base.features);
  const isolated = recommendGames(createDevelopmentSession(inputs.input, inputs.envelope));
  assert.deepEqual(isolated.games.filter(g => g.appid !== 2071280), baseline.games);
});

test('중복 App ID와 같은 App ID의 다른 패킷을 거부하고 기존 등록을 덮어쓰지 않는다', async t => {
  const { options } = fixture(t), first = await prepareCandidate(options);
  const file = join(workspace, first.registration), before = readFileSync(file);
  const duplicate = await prepareCandidate(options);
  assert.equal(duplicate.ok, false); assert.ok(duplicate.errors.some(e => e.code === 'duplicate_registration'));
  const f = read(options.featurePath); f.games[0].dimensions.D3.note += ' synthetic conflict';
  writeFileSync(options.featurePath, bytes(f));
  const conflict = await inspectCandidate(options);
  assert.ok(conflict.errors.some(e => e.code === 'existing_record_conflict'));
  assert.deepEqual(readFileSync(file), before);
});

test('필수 차원·D4 확장·판본·출처·검수 상태의 오류를 구체적인 위치와 함께 거부한다', async t => {
  for (const [mutation, code, pointer] of [
    [{ featureMutation: f => { delete f.games[0].dimensions.D2; } }, 'missing_dimension', 'D2'],
    [{ featureMutation: f => { f.games[0].dimensions.D4.inferred_complexity = 'high'; } }, 'record_schema', 'games[0]'],
    [{ featureMutation: f => { f.games[0].edition_scope = 'synthetic different mode'; } }, 'edition_mismatch', 'edition_scope'],
    [{ reviewMutation: r => { r.method = ''; } }, 'review_context', 'method'],
    [{ reviewMutation: r => { delete r.sources[0].locator; } }, 'source_metadata', 'locator'],
    [{ featureMutation: f => { f.games[0].dimensions.D6A.status = 'confirmed'; } }, 'review_fact_mismatch', 'D6A'],
    [{ featureMutation: f => { f.evidence[0].document_sha256 = '0'.repeat(64); } }, 'review_hash', 'evidence:'],
    [{ featureMutation: f => { f.evidence[0].url = 'https://example.invalid/unreviewed'; } }, 'source_link', 'url'],
    [{ featureMutation: f => { f.games[0].appid = '2071280'; } }, 'appid', 'appid'],
    [{ reviewMutation: r => { r.user_preferences_used_as_objective_evidence = true; } }, 'subjective_evidence', 'user_preferences'],
    [{ reviewMutation: r => { r.rating = 'like'; } }, 'review_fields', 'review'],
    [{ reviewMutation: r => { r.sources = [null]; } }, 'source_record', 'sources'],
  ]) {
    const { options } = fixture(t, mutation), result = await prepareCandidate(options);
    assert.equal(result.ok, false, code);
    assert.ok(result.errors.some(e => e.code === code && e.path.includes(pointer)), JSON.stringify(result.errors));
    assert.equal(existsSync(options.storeRoot), false);
  }
});

test('기존 매핑 검증기를 사용해 질문 의미·해시·원문·활성 범위 오류를 찾는다', async t => {
  for (const mutation of [
    m => { m.reviews[1].semantic_text = 'synthetic changed meaning'; },
    m => { m.bank_sha256 = '0'.repeat(64); },
    m => { m.reviews[1].claims[0].excerpt = 'synthetic nonexistent quotation'; },
    m => { m.reviews[1].scope = 'synthetic broader scope'; },
    m => { m.reviews.at(-1).disposition = 'reuse_same_scope'; },
    m => { m.reviews[1] = null; },
  ]) {
    const { options } = fixture(t, { mappingMutation: mutation }), result = await inspectCandidate(options);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(e => ['mapping_row', 'mapping_scope'].includes(e.code)), JSON.stringify(result.errors));
  }
});

test('로딩 때 원본·매핑·검수·등록 해시를 재확인하며 passed 플래그 변조를 신뢰하지 않는다', async t => {
  for (const target of ['featurePath', 'mappingPath', 'reviewPath', 'registration']) {
    const { options } = fixture(t), result = await prepareCandidate(options);
    const targetPath = target === 'registration' ? join(workspace, result.registration) : options[target];
    writeFileSync(targetPath, '{}');
    await assert.rejects(loadPreparedCandidateSet({ manifestPath: join(workspace, result.candidate_set) }), /SHA-256 mismatch/);
  }
});

test('중복 후보·위조 승인·동결 주장·다른 입력의 응답을 거부한다', async t => {
  const { options, folder } = fixture(t), prepared = await prepareCandidate(options);
  const manifestPath = join(workspace, prepared.candidate_set), originalManifest = read(manifestPath);
  for (const mutate of [m => { m.registrations.push(m.registrations[0]); },
    m => { m.holdout_overlap = 'no_overlap'; }, m => { m.selection_frozen_before_user_evaluation = true; },
    m => { m.approval_state = 'approved'; },
    m => { m.general_preferences_sha256 = '0'.repeat(64); }, m => { m.base_features_sha256 = '0'.repeat(64); }]) {
    const m = structuredClone(originalManifest); mutate(m); writeFileSync(manifestPath, bytes(m));
    await assert.rejects(loadPreparedCandidateSet({ manifestPath }));
  }
  writeFileSync(manifestPath, bytes(originalManifest));
  const inputs = await loadPreparedCandidateSet({ manifestPath }), envelope = structuredClone(inputs.envelope);
  envelope.input_sha256 = '0'.repeat(64);
  const answersPath = join(folder, 'bad-answers.json'); writeFileSync(answersPath, bytes(envelope));
  await assert.rejects(loadPreparedCandidateSet({ manifestPath, answersPath }), /bound to this development input/);
});

test('JSON CLI는 실제 자료 검사·실패 종료코드·옵션 오류를 보고한다', async t => {
  const { options } = fixture(t);
  const args = ['--check', '--features', options.featurePath, '--mapping', options.mappingPath, '--review', options.reviewPath];
  const isolatedCLI = { ...quiet, storeRoot: options.storeRoot };
  const good = await runRegistrationCLI(args, isolatedCLI); assert.equal(good.exitCode, 0);
  const f = read(options.featurePath); f.games[0].dimensions.D1.status = 'unknown'; writeFileSync(options.featurePath, bytes(f));
  const bad = await runRegistrationCLI(args, isolatedCLI); assert.equal(bad.exitCode, 2); assert.equal(bad.report.ok, false);
  for (const args of [[], ['--prepare', '--check'], ['--approve'], ['--features'], ['--check', '--check']])
    assert.equal((await runRegistrationCLI(args, quiet)).exitCode, 2);
  const blocked = await inspectCandidate({ ...options, featurePath: join(workspace, 'package.json') });
  assert.ok(blocked.errors.some(e => e.code === 'input_read'));
});

test('recommend:discover CLI는 준비 입력을 새 발견으로 표시하지 않고 무응답 실행·재개한다', async t => {
  const { options, folder } = fixture(t), result = await prepareCandidate(options);
  const manifest = join(workspace, result.candidate_set), output = sink();
  const first = await runCLI(['--candidates', manifest, '--output', join(folder, 'run')],
    { stdin: Readable.from(['details 2071280\n:quit\n']), stdout: output.stream });
  assert.match(output.text(), /격리 등록 준비 재사용/);
  assert.equal(first.metrics.activity_questions_presented, 0);
  assert.equal(first.response_envelope.response_profile.core_experiences[2071280], undefined);
  const second = await runCLI(['--candidates', manifest, '--answers', join(folder, 'run/responses.development.json'), '--output', join(folder, 'resume')],
    { stdin: Readable.from([':quit\n']), stdout: sink().stream });
  assert.deepEqual(first.response_envelope, second.response_envelope);
});
