import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { SCENARIOS } from '../fixtures/v03-review1/recommender-mvp/scenarios.mjs';

const root = new URL('../../', import.meta.url);
const read = relative => readFile(new URL(relative, root), 'utf8');
const document = JSON.parse(await read('recommender-mvp/user-experience-interpretations.json'));
const observations = JSON.parse(await read(document.source_documents.observations.path));
const manual = JSON.parse(await read(document.source_documents.manual_review.path));
const pointer = (value, location) => location.slice(1).split('/').reduce((row, key) => row[key], value);

function validateInterpretations(value) {
  assert.equal(value.document_type, 'user_experience_interpretations');
  assert.equal(value.schema_version, '1.0');
  assert.equal(value.runtime_integration, 'none');
  assert.equal(value.recommendation_use, 'excluded');
  const ids = new Set();
  for (const row of value.interpretations) {
    assert.ok(!ids.has(row.id));
    ids.add(row.id);
    assert.ok(Object.hasOwn(value.relation_definitions, row.reviewed_relation));
    assert.equal(row.recommendation_use, 'excluded');
    assert.ok(row.basis.trim());
    assert.ok(row.limits.length);
    if (row.reviewed_relation === 'neutral') {
      assert.equal(row.source.kind, 'survey_answer');
      assert.equal(row.source.document, 'actual_scenario');
      assert.equal(row.appid, null, '일반 설문을 특정 게임의 neutral로 바꾸지 않는다');
      const answer = SCENARIOS[row.source.scenario].find(([id]) => id === row.source.question_id)?.[1];
      assert.equal(answer?.[row.source.facet_id], row.source.original_response);
      assert.equal(row.source.original_response, 'neutral');
    } else {
      assert.equal(row.source.kind, 'observation');
      assert.equal(row.source.document, 'observations');
      const original = observations.observations.find(observation => observation.id === row.source.observation_id);
      assert.ok(original);
      assert.equal(row.appid, original.appid);
      assert.equal(original.reported_relation, row.source.original_reported_relation);
      assert.equal(original.recommendation_use, 'excluded');
      assert.ok(typeof pointer(manual, original.source_pointer) === 'string');
      assert.ok(typeof pointer(manual, row.source.manual_pointer) === 'string');
    }
  }
}

test('해석 파일은 원본과 별개이며 출처 파일들의 고정 지문을 확인한다', async () => {
  validateInterpretations(document);
  assert.equal(document.interpretation_authority, 'developer_review_of_reported_experience_not_new_user_answers');
  for (const source of Object.values(document.source_documents)) {
    const bytes = await readFile(new URL(source.path, root));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), source.sha256);
  }
});

test('StS 원본 positive는 보존하고 첫 클리어 수용만 accepted로 해석한다', () => {
  const original = observations.observations.find(row => row.id === 'sts_combat');
  const reviewed = document.interpretations.find(row => row.source.observation_id === 'sts_combat');
  assert.equal(original.reported_relation, 'positive');
  assert.equal(reviewed.reviewed_relation, 'accepted');
  assert.equal(pointer(manual, reviewed.source.manual_pointer), original.statement);
  assert.equal(new Map(SCENARIOS.actual).get('Q02').Q02_b, 'like');
  assert.equal(manual.evidence_review_overrides.find(row => row.appid === 646570 && row.facet_id === 'Q02_b')
    .satisfaction_explanation.relation, 'explains_positive');
});

test('명시적 즐거움과 실제 neutral 응답은 서로 다른 종류의 출처에 연결한다', () => {
  const positive = document.interpretations.find(row => row.id === 'isaac_growth_reported_enjoyment');
  assert.equal(positive.reviewed_relation, 'positive');
  assert.match(pointer(manual, positive.source.manual_pointer), /가장 중요한 재미/);
  const neutral = document.interpretations.find(row => row.id === 'actual_q08_b_direct_neutral');
  assert.equal(neutral.reviewed_relation, 'neutral');
  assert.equal(neutral.source.facet_id, 'Q08_b');
  assert.equal(neutral.appid, null);
});

test('수용을 설문 neutral로 변환하거나 일반 neutral을 게임에 귀속시키면 검증에 실패한다', () => {
  const fromAcceptance = structuredClone(document);
  fromAcceptance.interpretations.find(row => row.id === 'sts_combat_acceptance').reviewed_relation = 'neutral';
  assert.throws(() => validateInterpretations(fromAcceptance));
  const gameNeutral = structuredClone(document);
  gameNeutral.interpretations.find(row => row.reviewed_relation === 'neutral').appid = 262060;
  assert.throws(() => validateInterpretations(gameNeutral));
});

test('현재 추천·비교·평가 경로에서 사용자 경험·해석 파일을 읽지 않는다', async () => {
  for (const file of ['engine.mjs', 'policy.mjs', 'comparison.mjs', 'scenarios.mjs', 'cli.mjs', 'evaluation.mjs', 'evaluate-dev.mjs']) {
    const source = await read(`recommender-mvp/${file}`);
    assert.doesNotMatch(source, /user-experience-(?:interpretations|v010)\.json/);
  }
});
