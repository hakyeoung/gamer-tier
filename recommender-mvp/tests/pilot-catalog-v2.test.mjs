import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { loadDevelopmentCatalog } from '../development-catalog.mjs';
import { loadReviewedFeatureSet, composeReviewedFeatures } from '../reviewed-features.mjs';
import { validateV010Records } from '../v010-record-validation.mjs';
import { createPilot, startCandidateStage, pilotSnapshot, envelope } from '../user-test/session.mjs';
import { runCLI } from '../user-test/cli.mjs';
import { createDevelopmentSession } from '../development-session.mjs';
import { recordScopedAnswers, recordCorePreference } from '../response-profile.mjs';
import { questionVersion } from '../experience-questions.mjs';
import { coreExperienceQuestion, recommendGames } from '../recommendation.mjs';
import { preservedInputBytes } from '../preserved-inputs.mjs';

const root = new URL('../../', import.meta.url);
const read = p => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const extra = [2379780, 646570, 266510, 1868140];
const six = [250900, 1942280, 881100, 247080, 590380, 262060];
const input = await loadDevelopmentCatalog();
const old = loadReviewedFeatureSet(input.bank);
const current = loadReviewedFeatureSet(input.bank, { version: 2 });
const manifest = read('recommender-mvp/reviewed-features/v2.json');
const make = reviewedVersion => createPilot({ synthetic: true, reviewedVersion });
function answer(pilot, qid, fid, value) {
  recordScopedAnswers(pilot.session, [{ question_id: qid, ...(fid ? { facet_id: fid } : {}) }],
    { [fid ?? qid]: value }, { id: qid, version: questionVersion });
}
function controls(pilot, value = 'like') {
  for (const [q, f] of [['Q01', 'Q01_a'], ['Q01', 'Q01_b'], ['Q02', 'Q02_a'], ['Q02', 'Q02_b'], ['Q02', 'Q02_c']]) answer(pilot, q, f, value);
  answer(pilot, 'Q02-R', null, 'comfortable_and_interested');
}
function cores(pilot, select = () => 'like') {
  for (const game of pilot.features.games) recordCorePreference(pilot.session,
    coreExperienceQuestion(pilot.session, game.appid, pilot.features), select(game), pilot.features, 'synthetic-catalog-v2-test');
}
const summary = report => report.games.map(g => ({ appid: g.appid, name: g.name, status: g.status,
  blocking: g.sufficiency.blocking_ids, positive: g.positive.map(p => p.kind), concerns: g.concerns.map(c => ({ kind: c.kind, response: c.response })) }));
const scenarios = [];

test('핵심 5개 주장만 변경: 기본 10개·기존 6개·D4/D5/D6·질문/매핑 원본 보존', () => {
  assert.equal(current.features.games.length, 10);
  assert.equal(current.featureInput.version, 2);
  let changed = 0;
  for (const before of old.features.games) {
    const after = current.features.games.find(g => g.appid === before.appid);
    for (const dimension of ['D1', 'D2', 'D3', 'D4', 'D5', 'D6A', 'D6B']) {
      const expected = extra.includes(before.appid) && dimension === 'D2' || before.appid === 646570 && dimension === 'D3';
      if (expected) { changed++; assert.equal(after.dimensions[dimension].status, 'confirmed'); assert.notDeepEqual(after.dimensions[dimension], before.dimensions[dimension]); }
      else assert.deepEqual(after.dimensions[dimension], before.dimensions[dimension]);
    }
    assert.ok(['D1', 'D2', 'D3'].every(d => after.dimensions[d].status === 'confirmed'));
    validateV010Records(after, current.features.evidence);
  }
  assert.equal(changed, 5);
  assert.deepEqual(input.input.approved_appids, []);
  assert.equal(manifest.holdout_overlap, 'not_checked');
  assert.equal(read('recommender-mvp/reviewed-features/pilot-v2/mapping-audit.json').mappings_changed, false);
});

test('검수 출처·새 패킷·review 지문과 실제 문구 일치, 변조 및 기존 근거 ID 충돌 거부', () => {
  const original = loadReviewedFeatureSet(input.bank, { featureSet: 'original' }).features;
  for (const entry of manifest.reviews.filter(e => extra.includes(e.appid))) {
    const review = read(entry.review.document), packet = read(entry.packet.document);
    assert.equal(createHash('sha256').update(readFileSync(new URL(entry.review.document, root))).digest('hex'), entry.review.sha256);
    assert.equal(review.holdout_overlap, 'not_checked');
    for (const d of entry.dimensions) {
      assert.deepEqual(packet.games[0].dimensions[d], review.facts[d]);
      assert.ok(review.evidence_support[d].source_ids.every(id => review.sources.some(s => s.id === id && s.url.startsWith('https://'))));
    }
    assert.ok(review.sources.some(s => s.kind.startsWith('official_')));
  }
  const broken = structuredClone(manifest); broken.reviews.at(-1).dimensions = ['D3'];
  assert.throws(() => composeReviewedFeatures(original, broken));
});

test('전 게임 추천 가능성: 직접 like와 기존 관문 응답에서 10개 supported, 기준 완화 없음', async () => {
  const pilot = await make(); controls(pilot); cores(pilot);
  const report = pilot.planner.report();
  assert.equal(report.games.filter(g => g.status === 'supported').length, 10);
  assert.ok(report.games.every(g => g.sufficiency.blocking_ids.length === 0 && g.worth_replaying.status === 'insufficient'));
  const snapshot = startCandidateStage(pilot).snapshot();
  assert.equal(snapshot.current_recommendation.games.filter(g => g.status === 'supported').length, 10);
  assert.ok(snapshot.current_recommendation.games.every(g => !g.stored_preference_application));
  assert.deepEqual(snapshot.response_envelope, envelope(pilot));
  scenarios.push({ name: 'all_core_likes_test_only', results: summary(report) });
});

for (const name of ['real_time_action', 'turn_based_strategy', 'item_ability_combinations', 'explicit_core_avoid', 'partial_answers', 'mostly_unknown']) {
  test(`합성 사용자 조건: ${name}`, async () => {
    const pilot = await make();
    if (name === 'mostly_unknown') {
      controls(pilot, 'unknown'); cores(pilot, () => 'unknown');
    } else if (name === 'partial_answers') {
      answer(pilot, 'Q02', 'Q02_a', 'like');
    } else {
      controls(pilot);
      if (name === 'real_time_action') {
        answer(pilot, 'Q01', 'Q01_b', 'avoid'); answer(pilot, 'Q02', 'Q02_b', 'avoid');
        cores(pilot, g => [2379780, 646570, 590380, 262060].includes(g.appid) ? 'avoid' : 'like');
      } else if (name === 'turn_based_strategy') {
        answer(pilot, 'Q01', 'Q01_a', 'avoid'); answer(pilot, 'Q02', 'Q02_a', 'avoid'); answer(pilot, 'Q02', 'Q02_c', 'avoid');
        cores(pilot, g => [2379780, 646570, 590380, 262060].includes(g.appid) ? 'like' : 'avoid');
      } else if (name === 'item_ability_combinations') {
        answer(pilot, 'Q06', 'Q06_a', 'like'); answer(pilot, 'Q06', 'Q06_b', 'like');
        cores(pilot);
      } else {
        answer(pilot, 'Q06', 'Q06_a', 'like'); cores(pilot, g => extra.includes(g.appid) ? 'avoid' : 'like');
      }
    }
    const report = pilot.planner.report();
    if (['mostly_unknown', 'partial_answers'].includes(name)) assert.ok(report.games.every(g => g.status === 'insufficient'));
    if (name === 'real_time_action') {
      assert.equal(report.games.find(g => g.appid === 266510).status, 'supported');
      assert.equal(report.games.find(g => g.appid === 1868140).status, 'supported');
      assert.equal(report.games.find(g => g.appid === 646570).status, 'conflict');
    }
    if (name === 'turn_based_strategy') {
      for (const id of [2379780, 646570, 590380, 262060]) assert.equal(report.games.find(g => g.appid === id).status, 'supported');
      assert.equal(report.games.find(g => g.appid === 266510).status, 'conflict');
    }
    if (name === 'item_ability_combinations') assert.ok(extra.every(id => report.games.find(g => g.appid === id).status === 'supported'));
    if (name === 'explicit_core_avoid') assert.ok(extra.every(id => report.games.find(g => g.appid === id).status === 'conflict'));
    const view = pilotSnapshot(pilot).recommendation_list;
    assert.ok([...view.main, ...view.more_supported].every(g => g.status === 'supported'));
    scenarios.push({ name, kind: 'synthetic_test_only', profile: envelope(pilot), results: summary(report) });
  });
}

test('일반 avoid는 삭제·상쇄하지 않고 caution, 직접 core avoid는 conflict', async () => {
  const pilot = await make(); controls(pilot); cores(pilot);
  answer(pilot, 'Q02', 'Q02_b', 'avoid');
  const game = pilot.planner.report().games.find(g => g.appid === 646570);
  assert.equal(game.status, 'caution');
  assert.ok(game.concerns.some(c => c.response === 'avoid'));
});

test('새 D3 답변을 해당 특징 버전으로만 재사용: 원본/잘못된 근거 ID로 import 거부', async () => {
  const pilot = await make(); controls(pilot); cores(pilot);
  const data = envelope(pilot);
  assert.throws(() => createDevelopmentSession(pilot.input, data));
  const restored = createDevelopmentSession(pilot.input, data, { features: pilot.features });
  assert.equal(recommendGames(restored, pilot.features).games.filter(g => g.status === 'supported').length, 10);
  const wrong = structuredClone(data); wrong.response_profile.core_experiences[646570].evidence_ref = 'wrong';
  assert.throws(() => createDevelopmentSession(pilot.input, wrong, { features: pilot.features }));
});

test('기존 6개 게임은 동일 응답에서 v1/v2 전체 판단·근거 동일', async () => {
  const before = await make(1), after = await make(2);
  // Give both the same explicit synthetic profile metadata, then replay identical direct responses.
  after.session.responseProfile = structuredClone(before.session.responseProfile);
  controls(before); controls(after);
  for (const id of six) {
    for (const pilot of [before, after]) recordCorePreference(pilot.session,
      coreExperienceQuestion(pilot.session, id, pilot.features), 'like', pilot.features, 'same-synthetic-input');
  }
  const left = before.planner.report(), right = after.planner.report();
  for (const id of six) assert.deepEqual(right.games.find(g => g.appid === id), left.games.find(g => g.appid === id));
});

test('신규 사용자 CLI에서 보완한 4개 실제 후보와 새 활동 응답을 사용·저장', async () => {
  const directory = join(mkdtempSync(join(tmpdir(), 'pilot-v2-cli-')), 'run');
  let output = '';
  const sink = new Writable({ write(chunk, _, done) { output += chunk.toString(); done(); } });
  const snapshot = await runCLI(['--output', directory], { synthetic: true,
    stdin: Readable.from(['1\n'.repeat(12) + '5\n\n6\n\n9\n\n10\n\n']), stdout: sink });
  assert.equal(snapshot.catalog.reviewed_feature_version, 2);
  for (const id of extra) {
    const game = snapshot.recommendation.games.find(g => g.appid === id);
    assert.ok(game.objective_core.every(row => row.status === 'confirmed'));
    assert.ok(output.includes(game.name));
    assert.ok(output.includes(`https://store.steampowered.com/app/${id}/`));
  }
  const saved = JSON.parse(readFileSync(join(directory, 'responses.json'), 'utf8'));
  assert.ok(Object.hasOwn(saved.response_profile.core_experiences, 646570));
  assert.equal(saved.response_profile.core_experiences[646570].evidence_ref, current.features.games.find(g => g.appid === 646570).dimensions.D3.evidence_ref);
  scenarios.push({ name: 'actual_cli_execution_with_synthetic_input', kind: 'synthetic_test_only',
    profile: saved, results: summary(snapshot.recommendation), automatic_question_count: snapshot.questionnaire.automatic_exposures });
  if (process.env.PILOT_VERIFICATION_DIR) writeFileSync(join(process.env.PILOT_VERIFICATION_DIR, 'catalog-v2-cli.log'), 'SYNTHETIC INPUT ONLY\n' + output);
});

test('보존 지문과 연구 격리 상태 유지; 합성 결과만 별도 검증 산출물로 저장', () => {
  const before = read('recommender-mvp/reviewed-features/pilot-v2/verification/protected-before.json');
  for (const [p, digest] of Object.entries(before)) {
    assert.equal(createHash('sha256').update(preservedInputBytes(p, digest)).digest('hex'), digest, p);
  }
  assert.equal(scenarios.length, 8);
  if (process.env.PILOT_VERIFICATION_DIR) writeFileSync(join(process.env.PILOT_VERIFICATION_DIR, 'catalog-v2-scenarios.json'),
    JSON.stringify({ schema_version: 'synthetic-catalog-verification/1', real_user_results: false,
      holdout_overlap: 'not_checked', original_data_preserved: true, scenarios }, null, 2) + '\n');
});
