import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const data = JSON.parse(await read('questions/roguelike_10games_features_v010.json'));
const experiences = JSON.parse(await read('recommender-mvp/user-experience-v010.json'));
const source = await read('questions/roguelike_10games_features_v09.md');
const byId = new Map(data.games.map(game => [game.appid, game]));
const actions = ['acquire', 'replace', 'upgrade', 'remove_refine'];
const dimensions = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6A', 'D6B'];

function visit(value, callback) {
  if (value === null || typeof value !== 'object') return;
  callback(value);
  for (const child of Object.values(value)) visit(child, callback);
}

function assertReferences(document) {
  const ids = new Set(document.evidence.map(row => row.id));
  assert.equal(ids.size, document.evidence.length);
  visit(document.games, row => {
    if (row.evidence_ref) assert.ok(ids.has(row.evidence_ref), row.evidence_ref);
    for (const id of row.evidence_refs ?? []) assert.ok(ids.has(id), id);
  });
  visit(document.auxiliary_cases, row => {
    for (const id of row.evidence_refs ?? []) assert.ok(ids.has(id), id);
  });
}

test('v0.10 개발용 10게임만 기록하고 D1~D6 및 v0.9의 모든 차원 문구·상태·범위를 보존한다', () => {
  const headers = [...source.matchAll(/^### \d+\. (.+?) — App ID (\d+)/gm)];
  assert.deepEqual(data.games.map(game => game.appid), headers.map(row => Number(row[2])));
  assert.equal(byId.size, 10);
  assert.deepEqual(data.dimension_model, { top_level: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'], D6_subdimensions: ['D6A', 'D6B'] });
  const translated = { '확인': 'confirmed', '부분 확인': 'partial', '미확인': 'unknown' };
  for (const [index, header] of headers.entries()) {
    const game = byId.get(Number(header[2]));
    const section = source.slice(header.index, headers[index + 1]?.index ?? source.length);
    assert.equal(game.name, header[1]);
    assert.deepEqual(Object.keys(game.dimensions), dimensions);
    for (const dimension of dimensions) {
      const row = section.split('\n').find(line => line.startsWith(`| **${dimension} `));
      const cells = row.split('|').slice(1, -1).map(value => value.trim());
      const actual = ['D4', 'D5'].includes(dimension) ? game.dimensions[dimension].legacy_v09 : game.dimensions[dimension];
      assert.equal(actual.description, cells[1]);
      assert.equal(actual.status, translated[cells[2]]);
      assert.equal(actual.scope, cells[3]);
      assert.equal(actual.note, cells[4]);
      const evidence = data.evidence.find(record => record.id === actual.evidence_ref);
      assert.equal(evidence.excerpt, row.trim());
    }
  }
});

test('먼저 검토한 3게임에서 획득·강화·제거의 공존과 기존 장비 강화의 의미를 보존한다', () => {
  assert.deepEqual(data.primary_review_appids, [250900, 262060, 646570]);
  const isaac = byId.get(250900).dimensions.D4;
  const dd = byId.get(262060).dimensions.D4;
  const sts = byId.get(646570).dimensions.D4;
  assert.ok(isaac.growth_operations.some(row => row.action === 'acquire' && row.targets.includes('item')));
  assert.ok(dd.growth_operations.some(row => row.action === 'acquire' && row.targets.includes('hero')));
  assert.ok(dd.growth_operations.some(row => row.action === 'upgrade' && row.targets.includes('skill')));
  const gear = dd.growth_operations.find(row => row.targets.includes('armor'));
  assert.equal(gear.action, 'upgrade');
  assert.ok(gear.evidence_refs.includes('dd1_linear_gear'));
  assert.deepEqual([...new Set(sts.growth_operations.map(row => row.action))].sort(), ['acquire', 'remove_refine', 'upgrade']);
  assert.ok(sts.unresolved_actions.some(row => row.action === 'replace' && row.status === 'unknown'));
});

test('10게임 모두 단일 유형 대신 독립 행위와 명시적 unknown을 사용하고 단위를 참조한다', () => {
  for (const game of data.games) {
    const d4 = game.dimensions.D4, d5 = game.dimensions.D5;
    const knownActions = [...new Set(d4.growth_operations.map(row => row.action))];
    const unknownActions = d4.unresolved_actions.map(row => row.action);
    assert.deepEqual([...knownActions, ...unknownActions].sort(), [...actions].sort());
    assert.equal(new Set(unknownActions).size, unknownActions.length);
    const units = new Set(d5.challenge_units.map(row => row.id));
    assert.equal(units.size, d5.challenge_units.length);
    for (const unit of d5.challenge_units) {
      assert.ok(unit.parent_unit_id === null || units.has(unit.parent_unit_id));
      const visited = new Set([unit.id]);
      let ancestor = unit.parent_unit_id;
      while (ancestor !== null) {
        assert.ok(!visited.has(ancestor), '순환 도전 단위');
        visited.add(ancestor);
        ancestor = d5.challenge_units.find(row => row.id === ancestor).parent_unit_id;
      }
    }
    for (const row of [...d4.growth_operations, ...d5.reset_events, ...d5.progression]) assert.ok(units.has(row.unit_id));
    for (const row of d5.persistent_state) {
      assert.ok(units.has(row.from_unit_id));
      assert.ok(units.has(row.to_unit_id));
    }
    assert.ok(!('growth_type' in d4));
  }
  // Character selection and deck editing do not establish a specific growth operation.
  for (const appid of [247080, 266510]) {
    const d4 = byId.get(appid).dimensions.D4;
    assert.equal(d4.growth_operations.length, 0);
    assert.equal(d4.unresolved_actions.length, 4);
    assert.ok(d4.configuration_context.length > 0);
  }
  assert.ok(byId.get(881100).dimensions.D4.growth_operations.some(row => row.action === 'replace'));
});

test('unknown은 null과 이유를 유지하고 객관 근거는 사용자 만족도 기록을 참조하지 않는다', () => {
  assertReferences(data);
  for (const row of data.evidence) assert.ok(['legacy_feature', 'external_mechanic'].includes(row.kind));
  visit(data, row => {
    if ('value' in row && 'status' in row) {
      assert.ok(['confirmed', 'partial', 'unknown'].includes(row.status));
      assert.ok(Array.isArray(row.evidence_refs));
      if (row.status === 'unknown') {
        assert.equal(row.value, null);
        assert.ok(row.limits.length > 0);
      } else {
        assert.ok(typeof row.value === 'string' && row.value.trim());
        assert.ok(row.evidence_refs.length > 0);
      }
      if (row.status === 'partial') assert.ok(row.limits.length > 0);
    }
  });
  const broken = structuredClone(data);
  broken.games[0].dimensions.D4.growth_operations[0].evidence_refs = ['user_likes_this'];
  assert.throws(() => assertReferences(broken));
});

test('사망·실패·새 시도에서 확인된 손실을 중도 포기에 자동 복사하지 않는다', () => {
  for (const game of data.games) {
    const events = game.dimensions.D5.reset_events;
    assert.ok(events.some(row => row.trigger === 'failure'));
    assert.equal(new Set(events.map(row => row.trigger)).size, events.length);
    const abandon = events.find(row => row.trigger === 'abandonment');
    assert.equal(abandon.lost_state.status, 'unknown');
    assert.equal(abandon.retained_state.status, 'unknown');
  }
  assert.ok(byId.get(646570).dimensions.D5.reset_events.find(row => row.trigger === 'new_attempt').lost_state.value.includes('덱'));
  assert.ok(byId.get(247080).dimensions.D5.reset_events.find(row => row.trigger === 'death').lost_state.value.includes('금화'));
  assert.ok(byId.get(1868140).dimensions.D5.reset_events.find(row => row.trigger === 'oxygen_depletion').lost_state.value.includes('물고기'));
});

test('콘텐츠·난이도 접근과 기존 전력 발전·조건부 계승을 서로 다른 기록으로 둔다', () => {
  const dd = byId.get(262060).dimensions.D5;
  assert.ok(dd.progression.length > 0);
  assert.ok(dd.progression.every(row => row.kind === 'power_development'));
  assert.ok(dd.unresolved.some(row => row.status === 'unknown'));
  const stsKinds = new Set(byId.get(646570).dimensions.D5.progression.map(row => row.kind));
  assert.deepEqual([...stsKinds].sort(), ['content_unlock', 'difficulty_unlock']);
  const pilot = byId.get(590380).dimensions.D5.persistent_state.find(row => row.kind === 'conditional_carryover');
  assert.ok(pilot.state.value.includes('한 명'));
  assert.equal(pilot.condition.status, 'partial');
  assert.equal(byId.get(881100).dimensions.D5.persistent_state.length, 0);
  assert.ok(byId.get(881100).dimensions.D5.unresolved.some(row => row.status === 'unknown'));
  assert.equal(byId.get(1868140).dimensions.D5.progression[0].kind, 'power_development');
});

test('사례·사용자 경험은 추천에서 제외하고 DD 보상·회피·치명타·생존을 나눈다', async () => {
  assert.equal(data.runtime_integration, 'recommendation_readonly_subset');
  assert.equal(experiences.runtime_integration, 'none');
  for (const row of data.auxiliary_cases) {
    assert.equal(row.recommendation_use, 'excluded');
    assert.equal(row.generalization, 'single_documented_case_only');
    assert.equal(row.reward_impact.status, 'unknown');
    assert.equal(row.solution_shift.status, 'unknown');
  }
  const objectiveIds = new Set(data.auxiliary_cases.map(row => row.id));
  visit(data.games, row => { if (row.id) objectiveIds.add(row.id); });
  const manual = JSON.parse(await read(experiences.source.path));
  const observationIds = new Set();
  for (const row of experiences.observations) {
    assert.ok(!observationIds.has(row.id));
    observationIds.add(row.id);
    assert.ok([250900, 262060, 646570].includes(row.appid));
    assert.equal(row.objective_feature_status, 'unknown');
    assert.equal(row.recommendation_use, 'excluded');
    const pointed = row.source_pointer.slice(1).split('/').reduce((value, key) => value[key], manual);
    assert.ok(typeof pointed === 'string' && pointed.trim());
    for (const id of row.linked_record_ids) assert.ok(objectiveIds.has(id), id);
  }
  const events = new Set(experiences.observations.filter(row => row.appid === 262060).map(row => row.event_type));
  for (const type of ['reward_acquisition', 'combat_dodge', 'combat_critical_hit', 'combat_deaths_door_resistance']) assert.ok(events.has(type));
  for (const game of data.games) {
    assert.ok(!('reward_impact' in game.dimensions.D4));
    assert.ok(!('solution_shift' in game.dimensions.D4));
  }
});

