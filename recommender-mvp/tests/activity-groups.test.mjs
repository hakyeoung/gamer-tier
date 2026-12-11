import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadActivityGroups, validateActivityGroups } from '../activity-groups.mjs';
import { createPilot } from '../user-test/session.mjs';

const pilot = await createPilot({ synthetic: true });
const inputs = { bank: pilot.input.bank, features: pilot.features, featureInput: pilot.featureInput };
const document = JSON.parse(readFileSync(new URL('../activity-groups/v1.json', import.meta.url), 'utf8'));
const group = (value, id) => value.groups.find(item => item.id === id);
const member = (value, id, appid) => group(value, id).members.find(item => item.appid === appid);

test('loads the eleven reviewed gameplay groups and all expected memberships', () => {
  const result = loadActivityGroups(inputs);
  assert.equal(result.holdout_overlap, 'not_checked');
  const memberships = Object.fromEntries(result.groups.map(g => [g.id, g.members.map(m => m.appid)]));
  assert.deepEqual(memberships, {
    cards: [266510, 646570, 2379780],
    dive_food: [1868140],
    expedition: [262060],
    physical_environment: [881100],
    positions: [262060, 590380],
    realtime_combat: [250900, 266510, 881100],
    realtime_dungeon: [250900, 881100],
    rhythm: [247080],
    score: [2379780],
    turncombat: [262060, 590380, 646570],
    waves: [1942280],
  });
  assert.equal(result.runtime_sha256, inputs.featureInput.runtime_sha256);
  assert.deepEqual(result.groups, validateActivityGroups(document, inputs).groups);
  for (const activityGroup of result.groups) {
    for (const row of activityGroup.members) {
      assert.equal(row.status, 'confirmed');
      assert.deepEqual(new Set(row.evidence.map(e => e.claim_id)), new Set(activityGroup.required_claims.map(c => c.id)));
      assert(row.evidence.every(e => e.fact_status === 'confirmed'));
    }
  }
});

test('indexes multiple memberships, singleton comparison availability and actual overlaps', () => {
  const { byGroupKey, groupKeysByAppid, overlapByGroupKey, anchorHintsByAppid } = loadActivityGroups(inputs);
  assert.deepEqual(groupKeysByAppid.get(266510), ['cards@1', 'realtime_combat@1']);
  assert.deepEqual(groupKeysByAppid.get(646570), ['cards@1', 'turncombat@1']);
  assert.deepEqual(groupKeysByAppid.get(590380), ['positions@1', 'turncombat@1']);
  assert.deepEqual(groupKeysByAppid.get(262060), ['expedition@1', 'positions@1', 'turncombat@1']);
  assert.deepEqual(byGroupKey.get('positions@1').members.map(game => game.appid), [262060, 590380]);
  assert.equal(byGroupKey.get('positions@1').has_comparison_candidates, true);
  assert.equal(byGroupKey.get('waves@1').has_comparison_candidates, false);
  assert.deepEqual(overlapByGroupKey.get('cards@1').get('realtime_combat@1'), [266510]);
  assert.deepEqual(overlapByGroupKey.get('realtime_combat@1').get('cards@1'), [266510]);
  assert.deepEqual(overlapByGroupKey.get('positions@1').get('turncombat@1'), [262060, 590380]);
  assert.deepEqual(overlapByGroupKey.get('expedition@1').get('positions@1'), [262060]);
  assert.equal(overlapByGroupKey.get('waves@1').size, 0);
  assert.equal(overlapByGroupKey.get('cards@1').has('cards@1'), false);
  assert.deepEqual(anchorHintsByAppid.get(250900), ['realtime_dungeon@1', 'realtime_combat@1']);
});

test('uses the confirmed D2 record directly for every turncombat member', () => {
  const result = loadActivityGroups(inputs);
  const activity = result.byGroupKey.get('turncombat@1');
  assert.deepEqual(activity.required_claims.find(claim => claim.id === 'turns').dimensions, ['D2']);
  const expectedRefs = new Map([
    [262060, 'v09_262060_D2'],
    [590380, 'v09_590380_D2'],
    [646570, 'pilot_v2_646570_D2_20261116'],
  ]);
  for (const { appid, evidence } of activity.members) {
    assert.equal(evidence.length, 1);
    const [link] = evidence;
    const fact = inputs.features.games.find(game => game.appid === appid).dimensions.D2;
    assert.equal(link.claim_id, 'turns');
    assert.equal(link.dimension, 'D2');
    assert.equal(link.evidence_ref, expectedRefs.get(appid));
    assert.equal(link.record_path, undefined);
    assert.equal(link.source_scope, fact.scope);
    assert.equal(link.fact_text, fact.description);
    assert.equal(link.fact_status, 'confirmed');
    assert.equal(link.dimension_status, 'confirmed');
  }
});

test('uses confirmed structured records without upgrading the partial D4 summary', () => {
  const result = loadActivityGroups(inputs);
  const guild = member(result, 'expedition', 262060).evidence.find(link => link.claim_id === 'train_skills');
  assert.equal(guild.dimension, 'D4');
  assert.equal(guild.dimension_status, 'partial');
  assert.equal(guild.fact_status, 'confirmed');
  assert.equal(guild.evidence_ref, 'dd1_guild');
  assert.match(guild.fact_text, /Guild.*기술을 학습/);
  assert.deepEqual(guild.phases, ['before_expedition']);
  const campaign = member(result, 'expedition', 262060).evidence.find(link => link.claim_id === 'campaign_management');
  assert.equal(campaign.dimension, 'D5');
  assert.equal(campaign.fact_status, 'confirmed');
  assert.equal(campaign.source_scope, 'campaign');
});

test('normalizes unordered groups, members, claims and scopes while retaining hint priority', () => {
  const first = loadActivityGroups(inputs);
  const reversed = structuredClone(document);
  reversed.groups.reverse();
  reversed.anchor_hints.reverse();
  for (const item of reversed.groups) {
    item.scope.phases.reverse();
    item.required_claims.reverse();
    item.members.reverse();
    for (const claim of item.required_claims) {
      claim.phases.reverse();
      claim.dimensions.reverse();
    }
    for (const row of item.members) {
      row.scope.phases.reverse();
      row.evidence.reverse();
      row.evidence.forEach(link => link.phases.reverse());
    }
  }
  const second = validateActivityGroups(reversed, inputs);
  assert.deepEqual(second, first);
  assert.deepEqual([...second.byGroupKey.keys()], [...first.byGroupKey.keys()]);
  assert.deepEqual([...second.groupKeysByAppid.keys()], [...first.groupKeysByAppid.keys()]);
  reversed.anchor_hints.find(hint => hint.appid === 250900).group_keys.reverse();
  assert.notEqual(validateActivityGroups(reversed, inputs).fingerprint, first.fingerprint);
});

test('loading the registry leaves the feature, group document and existing recommendation untouched', () => {
  const before = structuredClone({ features: inputs.features, document, report: pilot.planner.report() });
  const result = validateActivityGroups(document, inputs);
  result.byGroupKey.get('cards@1').required_claims[0].phases.push('test_only');
  result.groups[0].members[0].evidence[0].basis = 'test-only change to returned data';
  assert.deepEqual(inputs.features, before.features);
  assert.deepEqual(document, before.document);
  assert.deepEqual(pilot.planner.report(), before.report);
});

test('rejects malformed synthetic changes to the reviewed registry', async t => {
  const cases = [
    ['schema version', d => { d.schema_version = 'activity-groups/2'; }, /schema or version/],
    ['review version', d => { d.reviewed_feature_version = 1; }, /schema or version/],
    ['runtime hash', d => { d.runtime_sha256 = '0'.repeat(64); }, /fingerprint mismatch/],
    ['outside-catalog AppID', d => { d.groups[0].members[0].appid = 1; }, /outside the development catalog/],
    ['duplicate group ID and version', d => d.groups.push(structuredClone(d.groups[0])), /Duplicate activity group ID/],
    ['two active versions', d => d.groups.push({ ...structuredClone(d.groups[0]), version: 2 }), /Duplicate activity group ID/],
    ['duplicate member', d => d.groups[0].members.push(structuredClone(d.groups[0].members[0])), /duplicate member/],
    ['invalid dimension', d => { d.groups[0].members[0].evidence[0].dimension = 'D7'; }, /malformed claim evidence/],
    ['other group claim dimension', d => { d.groups[0].members[0].evidence.find(e => e.claim_id === 'build_deck').dimension = 'D2'; }, /outside the required claim/],
    ['turns rejects the D5 battle record even with its original D2 evidence ID', d => {
      const link = member(d, 'turncombat', 590380).evidence[0];
      Object.assign(link, { dimension: 'D5', record_path: 'challenge_units/1', source_scope: 'run / battle' });
    }, /outside the required claim/],
    ['missing evidence ID', d => { d.groups[0].members[0].evidence[0].evidence_ref = 'missing'; }, /unlinked objective evidence ID/],
    ['evidence of a different game', d => { d.groups[0].members[0].evidence[0].evidence_ref = 'v09_2379780_D4'; }, /unlinked objective evidence ID/],
    ['required claim omitted', d => { group(d, 'waves').members[0].evidence = group(d, 'waves').members[0].evidence.filter(e => e.claim_id !== 'wave_timing'); }, /lacks evidence for required claim wave_timing/],
    ['required phase omitted', d => { group(d, 'dive_food').members[0].evidence.find(e => e.claim_id === 'restaurant').phases = ['diving']; }, /lacks evidence for required claim restaurant/],
    ['duplicate claim', d => d.groups[0].required_claims.push(structuredClone(d.groups[0].required_claims[0])), /duplicate required claims/],
    ['blank summary', d => { d.groups[0].summary = ' '; }, /Invalid activity group/],
    ['empty evidence', d => { d.groups[0].members[0].evidence = []; }, /invalid member/],
    ['blank evidence basis', d => { d.groups[0].members[0].evidence[0].basis = ''; }, /malformed claim evidence/],
    ['group and member phase mismatch', d => { group(d, 'waves').members[0].scope.phases = ['wave_combat']; }, /group\/member scope mismatch/],
    ['out-of-scope member mode', d => { d.groups[0].members[0].scope.mode = 'co_op'; }, /invalid scope/],
    ['evidence phase outside the claim', d => { d.groups[0].members[0].evidence[0].phases = ['battle']; }, /outside the required claim/],
    ['source scope differs from the fact', d => { d.groups[0].members[0].evidence[0].source_scope = 'all modes'; }, /source scope mismatch/],
    ['invalid anchor group', d => { d.anchor_hints[0].group_keys = ['cards@1']; }, /Invalid anchor hint/],
    ['unknown anchor game', d => { d.anchor_hints[0].appid = 1; }, /Invalid anchor hint/],
    ['duplicate anchor game', d => d.anchor_hints.push(structuredClone(d.anchor_hints[0])), /Duplicate anchor hint/],
  ];
  for (const [name, change, error] of cases) {
    await t.test(name, () => {
      const draft = structuredClone(document);
      change(draft);
      assert.throws(() => validateActivityGroups(draft, inputs), error);
    });
  }
});

function syntheticChange(change) {
  const features = structuredClone(inputs.features);
  const registry = structuredClone(document);
  change(registry, features);
  const runtime_sha256 = createHash('sha256').update(JSON.stringify(features)).digest('hex');
  registry.runtime_sha256 = runtime_sha256;
  return [registry, { ...inputs, features, featureInput: { ...inputs.featureInput, runtime_sha256 } }];
}

test('checks the actual runtime fingerprint, not just the two declared values', () => {
  const changed = structuredClone(inputs.features);
  changed.games[0].dimensions.D3.description += ' test-only';
  assert.throws(() => loadActivityGroups({ ...inputs, features: changed }), /fingerprint mismatch/);
});

test('never treats the partial dimension, missing selector or unknown child as confirmed evidence', () => {
  const parent = structuredClone(document);
  const guild = member(parent, 'expedition', 262060).evidence.find(link => link.claim_id === 'train_skills');
  delete guild.record_path;
  guild.evidence_ref = 'v09_262060_D4';
  assert.throws(() => validateActivityGroups(parent, inputs), /requires a confirmed fact/);

  const missing = structuredClone(document);
  const campaign = member(missing, 'expedition', 262060).evidence.find(link => link.claim_id === 'campaign_management');
  campaign.record_path = 'challenge_units/999';
  assert.throws(() => validateActivityGroups(missing, inputs), /missing structured fact/);

  for (const status of ['partial', 'unknown']) {
    const fixture = syntheticChange((registry, features) => {
      const link = member(registry, 'waves', 1942280).evidence.find(e => e.claim_id === 'shop');
      const row = features.games.find(g => g.appid === 1942280).dimensions.D4.growth_operations[0];
      assert.equal(row.status, 'confirmed');
      const result = row.results[0];
      result.status = status;
      if (status === 'unknown') result.value = null;
      link.record_path += '/results/0';
    });
    assert.throws(() => validateActivityGroups(...fixture), /requires a confirmed fact/);
  }
});

test('checks structured phase provenance even if registry claim and member are widened together', () => {
  const draft = structuredClone(document);
  const activity = group(draft, 'waves');
  const claim = activity.required_claims.find(c => c.id === 'shop');
  const row = activity.members[0];
  for (const scope of [activity.scope, row.scope, claim, row.evidence.find(e => e.claim_id === 'shop')]) {
    scope.phases = scope.phases.map(phase => phase === 'between_waves' ? 'wave_combat' : phase);
    scope.phases = [...new Set(scope.phases)];
  }
  assert.throws(() => validateActivityGroups(draft, inputs), /source scope mismatch/);
});

test('rejects unknown dimension facts even when an objective source still exists', () => {
  const fixture = syntheticChange((_, features) => {
    features.games.find(g => g.appid === 2379780).dimensions.D3.status = 'unknown';
  });
  assert.throws(() => validateActivityGroups(...fixture), /requires a confirmed fact/);
});
