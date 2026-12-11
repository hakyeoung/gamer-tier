import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { loadDiscoverInputs } from '../discover-inputs.mjs';
import { composeReviewedFeatures, loadReviewedFeatureSet } from '../reviewed-features.mjs';
import { loadRecommendationFeatures, validateRecommendationFeatures } from '../recommendation.mjs';
import { CandidateFlow } from '../experiments/candidate-flow-2026-11-14/flow.mjs';
import { runCLI } from '../experiments/candidate-flow-2026-11-14/cli.mjs';

const root = new URL('../../', import.meta.url);
const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const manifest = read('recommender-mvp/reviewed-features/v1.json');
const original = await loadDiscoverInputs({ featureSet: 'original' });
const reviewed = await loadDiscoverInputs();
const targets = new Set(manifest.reviews.map(row => row.appid));
const report = args => new CandidateFlow(args).snapshot();

test('명시한 네 D1·D2만 기존 v0.10 계약으로 반영; D3·다른 partial/unknown·원본 근거 유지', () => {
  const originalCopy = structuredClone(original.features);
  assert.equal(validateRecommendationFeatures(reviewed.features, reviewed.input.bank), reviewed.features);
  for (const old of original.features.games) {
    const current = reviewed.features.games.find(g => g.appid === old.appid);
    assert.equal(current.edition_scope, old.edition_scope);
    for (const [dimension, fact] of Object.entries(old.dimensions)) {
      if (targets.has(old.appid) && ['D1', 'D2'].includes(dimension)) {
        const entry = manifest.reviews.find(row => row.appid === old.appid);
        assert.deepEqual(current.dimensions[dimension], read(entry.review.document).facts[dimension]);
      } else assert.deepEqual(current.dimensions[dimension], fact);
    }
  }
  assert.deepEqual(reviewed.features.evidence.slice(0, original.features.evidence.length), original.features.evidence);
  assert.equal(reviewed.features.evidence.length, original.features.evidence.length + 4);
  assert.deepEqual(original.features, originalCopy);
  assert.deepEqual(loadRecommendationFeatures(original.input.bank), original.features);
});

test('같은 실제 v14로 비교: 두 게임 핵심 데이터 부족만 해소; 나머지 8개 전체 판단·탐색 카드 동일', () => {
  const before = report(original), after = report(reviewed);
  assert.deepEqual(before.response_envelope, after.response_envelope);
  assert.equal(after.source_profile.version, 14);
  assert.equal(after.response_envelope.response_profile.core_experiences[881100].response, 'like');
  assert.equal(after.response_envelope.response_profile.provenance['core:881100:v09_881100_D3'].source.kind, 'user_report');
  for (const old of before.current_recommendation.games) {
    const current = after.current_recommendation.games.find(g => g.appid === old.appid);
    if (targets.has(old.appid)) {
      assert.equal(old.status, 'insufficient'); assert.deepEqual(old.sufficiency.blocking_ids, ['core_D1', 'core_D2']);
      assert.equal(current.status, 'supported'); assert.deepEqual(current.sufficiency.blocking_ids, []);
      assert.deepEqual(current.worth_replaying, old.worth_replaying);
    } else {
      assert.deepEqual(current, old);
      assert.deepEqual(after.discovery.games.find(g => g.appid === old.appid), before.discovery.games.find(g => g.appid === old.appid));
    }
  }
});

test('두 게임 기존 활동 답 재사용: 질문·답변 추가와 프로필 변경 없음', () => {
  const flow = new CandidateFlow(reviewed), before = flow.snapshot().response_envelope;
  for (const appid of targets) {
    flow.reaction(appid, 'learn_more');
    const next = flow.prepareActivity(appid);
    assert.equal(next.kind, 'existing_answer_reused'); assert.equal(next.assessment.official.status, 'supported');
  }
  assert.equal(flow.snapshot().metrics.activity_questions_presented, 0);
  assert.equal(flow.snapshot().metrics.explicit_new_activity_answers, 0);
  assert.deepEqual(flow.snapshot().response_envelope, before);
});

test('검수 사실만으로 선호를 생성하지 않음: Noita 활동 답 없는 역사 v13은 계속 insufficient', async () => {
  const args = await loadDiscoverInputs({ answersPath: new URL(
    '../experiments/game-mechanism-diagnostics-2026-11-14/responses.development.json', import.meta.url) });
  const snapshot = report(args), game = snapshot.current_recommendation.games.find(g => g.appid === 881100);
  assert.equal(game.status, 'insufficient'); assert.deepEqual(game.sufficiency.blocking_ids, ['core_preference']);
  assert.equal(snapshot.response_envelope.response_profile.core_experiences[881100], undefined);
  assert.deepEqual(snapshot.response_envelope, args.envelope);
});

test('실행마다 입력 버전·base/manifest/runtime SHA와 차원별 원문 출처·범위 보존', () => {
  const snapshot = report(reviewed), meta = snapshot.feature_input;
  assert.equal(meta.version, 1); assert.equal(meta.feature_set, 'reviewed'); assert.equal(meta.claims.length, 4);
  assert.equal(meta.sha256, createHash('sha256').update(readFileSync(new URL(meta.document, root))).digest('hex'));
  assert.equal(meta.runtime_sha256, createHash('sha256').update(JSON.stringify(reviewed.features)).digest('hex'));
  for (const claim of meta.claims) {
    const game = snapshot.current_recommendation.games.find(g => g.appid === claim.appid);
    const fact = game.core_experience_question.context.find(row => row.dimension === claim.dimension);
    assert.equal(fact.scope, claim.scope); assert.equal(fact.source.document, claim.document);
    assert.equal(fact.source.document_sha256, claim.document_sha256);
    assert.equal(fact.source.locator, `/facts/${claim.dimension}`);
    assert.equal(read(claim.document).facts[claim.dimension].scope, fact.scope);
  }
});

test('base·packet·review 지문 변경 거부: 조용한 원본 fallback 없음', () => {
  for (const edit of [m => { m.base.sha256 = '0'.repeat(64); },
    m => { m.reviews[0].packet.sha256 = '0'.repeat(64); },
    m => { m.reviews[0].review.sha256 = '0'.repeat(64); }]) {
    const m = structuredClone(manifest); edit(m);
    assert.throws(() => composeReviewedFeatures(original.features, m), /SHA-256 mismatch/);
  }
  assert.throws(() => loadReviewedFeatureSet(original.input.bank, { featureSet: 'other' }), /featureSet/);
});

test('합성 오류 경계: 중복 차원·미등록 게임·비객관 근거·scope 불일치 거부', () => {
  const duplicate = structuredClone(manifest); duplicate.reviews[0].dimensions.push('D1');
  assert.throws(() => composeReviewedFeatures(original.features, duplicate), /Duplicate/);
  const unlisted = structuredClone(manifest); unlisted.reviews[0].appid = 700000001;
  assert.throws(() => composeReviewedFeatures(original.features, unlisted), /existing development/);
  for (const mutate of [p => { p.games.find(g => g.appid === 250900).dimensions.D1.scope = 'synthetic other edition'; },
    p => { p.evidence.find(e => e.id === 'isaac_pc_D1_review_20261114').kind = 'user_report'; }]) {
    const syntheticRead = descriptor => { const value = read(descriptor.document);
      if (descriptor.document === manifest.reviews[0].packet.document) mutate(value); return value; };
    assert.throws(() => composeReviewedFeatures(original.features, manifest, syntheticRead), /mismatch/);
  }
});

test('패킷의 무관한 게임 변경·새 ID는 기본 입력에 유입하지 않음: 합성 경계', () => {
  const syntheticRead = descriptor => {
    const value = read(descriptor.document);
    if (descriptor.document === manifest.reviews[0].packet.document) {
      value.games.find(g => g.appid === 646570).dimensions.D2.status = 'confirmed';
      value.games.push({ appid: 700000001, name: 'synthetic ignored game' });
    }
    return value;
  };
  const result = composeReviewedFeatures(original.features, manifest, syntheticRead);
  assert.deepEqual(result.features, reviewed.features);
});

test('일반 CLI는 기본 검수/공통 original 옵션으로 기록하며 게임별 옵션은 받지 않음', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'reviewed-features-cli-'));
  for (const featureSet of ['reviewed', 'original']) {
    const directory = join(parent, featureSet);
    const argv = ['--output', directory, ...(featureSet === 'original' ? ['--feature-set', 'original'] : [])];
    const snapshot = await runCLI(argv, { stdin: Readable.from(['select 881100\n\nselect 250900\n\n:quit\n']),
      stdout: new Writable({ write(chunk, encoding, done) { done(); } }) });
    assert.equal(snapshot.feature_input.feature_set, featureSet);
    assert.equal(snapshot.metrics.activity_questions_presented, 0);
    assert.deepEqual(snapshot.response_envelope, original.envelope);
    const saved = JSON.parse(readFileSync(join(directory, 'workflow.json'), 'utf8'));
    assert.deepEqual(saved.feature_input, snapshot.feature_input);
    assert.equal(saved.current_recommendation.games.find(g => g.appid === 881100).status,
      featureSet === 'reviewed' ? 'supported' : 'insufficient');
    assert.equal(existsSync(join(directory, 'responses.development.json')), true);
  }
  await assert.rejects(runCLI(['--reviewed-noita']), /Only --output/);
  await assert.rejects(runCLI(['--feature-set', 'invalid']), /featureSet/);
});
