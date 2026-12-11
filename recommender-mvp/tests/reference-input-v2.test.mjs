import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogReleases } from '../catalog-releases.mjs';
import { normalizeReferenceInput } from '../reference-input.mjs';
import { createPilot } from '../user-test/session.mjs';
import { answerTarget, skipTarget, questionTargets } from '../user-test/questionnaire.mjs';
import { WebSessions } from '../web/service.mjs';
import { createWebServer } from '../web/server.mjs';

const release = await new CatalogReleases().load('reviewed-thirteen-v1');
const games = release.input.bank.metadata.games;
const row = (appid, played = 'yes') => ({ appid, owned: 'yes', played,
  source: { owned: { kind: 'self_report', user_modified: false }, played: { kind: 'self_report', user_modified: false } } });
const input = (ids, library = ids) => ({ version: 2, anchors: ids, library_snapshot: library.map(id => row(id)) });
const pilotFor = referenceInput => createPilot({ synthetic: true, referenceInput, release });
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const root = () => mkdtempSync(join(tmpdir(), 'rogue-reference-v2-'));
const service = (directory = root(), defaultReleaseId = 'reviewed-thirteen-v1') => new WebSessions({ root: directory,
  synthetic: true, defaultReleaseId, activityScopeTesting: true });
function answer(pilot, task, value) {
  pilot.planner.present(task);
  if (task.kind === 'activity_group') pilot.planner.answerActivity(task, value);
  else for (const target of questionTargets(task)) {
    if (value === null) skipTarget(pilot, task, target);
    else answerTarget(pilot, task, target, value);
  }
}
const boosted = pilot => pilot.planner.plan().candidates.filter(task => task.reason.activity_interest).map(task => ({ key: task.key,
  appids: task.reason.activity_interest.appids, priority: task.priority }));

test('library retains four known games while two normalized anchors determine the union', async () => {
  const data = input([262060, 250900], [2379780, 588650, 262060, 250900]);
  const p = await pilotFor(data);
  assert.equal(p.activity.setup.library_snapshot.length, 4);
  assert.deepEqual(p.activity.setup.anchors, [250900, 262060]);
  assert.equal(p.activity.setup.groups.length, 5);
  assert(!p.activity.setup.groups.some(group => group.group_key === 'cards@1'));
  assert.deepEqual(normalizeReferenceInput(data, games), normalizeReferenceInput({ ...data,
    anchors: [...data.anchors].reverse(), library_snapshot: [...data.library_snapshot].reverse() }, games));
});

test('invalid inputs, unsupported versions and client-claimed Steam sources are rejected', () => {
  const invalid = [input([1]), input([250900, 250900]), { ...input([250900]), version: 3 },
    input([250900], []), { ...input([]), extra: true }];
  const spoof = input([250900]); spoof.library_snapshot[0].source.owned.kind = 'steam_api'; invalid.push(spoof);
  const forged = input([250900]); forged.library_snapshot[0].steam_observation = { playtime_minutes: 10 }; invalid.push(forged);
  const unclear = input([250900]); unclear.library_snapshot[0].owned = unclear.library_snapshot[0].played = 'unknown'; invalid.push(unclear);
  for (const data of invalid) assert.throws(() => normalizeReferenceInput(data, games), { code: 'invalid_activity_anchors' });
});

test('future trusted server observations allow independent fields and manual overrides', () => {
  const record = row(588650, 'unknown');
  record.source.owned.kind = 'steam_api';
  record.steam_observation = { owned_listed: true, playtime_minutes: 0 };
  const data = { version: 2, anchors: [588650], library_snapshot: [record] };
  const trusted = new Map([[588650, structuredClone(record)]]);
  assert.deepEqual(normalizeReferenceInput(data, games, { trustedObservations: trusted }).library_snapshot[0], record);
  record.played = 'yes'; record.source.played.user_modified = true;
  assert.equal(normalizeReferenceInput(data, games, { trustedObservations: trusted }).library_snapshot[0].source.owned.kind, 'steam_api');
  assert.equal(record.source.played.kind, 'self_report');
});

test('two similar anchors share two groups and source counts never multiply Fine bonus', async () => {
  const single = await pilotFor(input([250900])), multiple = await pilotFor(input([250900, 588650]));
  const task = multiple.planner.plan().next_question;
  assert.equal(task.question.options.filter(option => option.source_appids).length, 2);
  for (const option of task.question.options.filter(option => option.source_appids)) assert.deepEqual(option.source_appids, [250900, 588650]);
  answer(single, single.planner.plan().next_question, 'realtime_combat@1');
  answer(multiple, task, 'realtime_combat@1');
  assert.deepEqual(multiple.activity.snapshot().group_responses, { 'realtime_combat@1': 'more' });
  assert.deepEqual(boosted(single), boosted(multiple));
  assert.deepEqual(multiple.planner.report(), single.planner.report());
});

test('v1 excludes the anchor and v2 includes it with the same binary Fine vector', async () => {
  const old = await createPilot({ synthetic: true, release, anchors: [{ appid: 590380, owned: 'yes', played: 'yes', source: 'self_report' }] });
  const fresh = await pilotFor(input([590380]));
  answer(old, old.planner.plan().next_question, 'more');
  answer(fresh, fresh.planner.plan().next_question, 'positions@1');
  assert(!boosted(old).some(task => task.appids.includes(590380)));
  assert(boosted(fresh).some(task => task.appids.includes(590380)));
  assert(fresh.planner.report().games.every(game => game.status !== 'supported'));
});

for (const value of ['no_focus', 'unknown', null]) test('choice ' + value + ' creates no group preferences or exclusions', async () => {
  const p = await pilotFor(input([250900, 262060, 2379780]));
  answer(p, p.planner.plan().next_question, value);
  assert.equal(p.planner.exposureCount(), 1); assert.deepEqual(boosted(p), []);
  assert.deepEqual(p.activity.calculateScope([]).active_exclusion_keys, []);
  assert.equal(p.activity.snapshot().group_key, null);
  assert.deepEqual(p.activity.snapshot().group_responses, {});
  assert.equal(p.session.coreExperienceAnswers?.size ?? 0, 0);
});

test('all thirteen anchors expose eleven groups once and use reference-game targets', async () => {
  const p = await pilotFor(input(games.map(game => game.appid)));
  const task = p.planner.plan().next_question;
  assert.equal(task.question.options.filter(option => option.source_appids).length, 11);
  assert(task.question.options.some(option => !option.disabled && option.target_appids?.length));
  assert(task.question.options.filter(option => option.comparison_appids).every(option => option.comparison_appids.length === 0));
  assert.throws(() => answer(p, task, 'invented@1'));
  p.planner.answerActivity(task, 'cards@1');
  assert(boosted(p).some(task => task.appids.includes(2379780)));
  assert.equal(p.planner.exposureCount(), 1);
});

test('ordinary flow skips B-Choice when there are no anchors or no eligible questions', async () => {
  const p = await pilotFor(input([], [250900]));
  assert.notEqual(p.planner.plan().next_question.kind, 'activity_group');
  const other = await pilotFor(input([250900]));
  assert.equal(other.activity.choosePrompt([], 12, { candidates: [], statuses: new Map(), answerableGames: new Set() }), null);
  assert.equal(other.activity.choosePrompt([], 1), null);
});

test('source property order is normalized and unsupported saved contracts fail explicitly', async () => {
  const data = input([250900]);
  const reordered = structuredClone(data);
  reordered.library_snapshot[0].source.owned = { user_modified: false, kind: 'self_report' };
  assert.equal(JSON.stringify(normalizeReferenceInput(data, games)), JSON.stringify(normalizeReferenceInput(reordered, games)));
  const web = service(), created = await web.create(null, null, { reference_input: data });
  const journal = join(web.root, created.view.attempt_id, 'web-state.json');
  const saved = read(journal); saved.activity_setup.schema_version = 'activity-discovery/99';
  writeFileSync(journal, JSON.stringify(saved));
  await assert.rejects(web.get(created.credential), { code: 'activity_setup_changed' });
});

test('v2 ten-game session retains its release when the server default returns to thirteen', async () => {
  const directory = root(), old = service(directory, 'reviewed-ten-v1');
  const created = await old.create(null, null, { reference_input: input([250900, 262060]) });
  const saved = read(join(directory, created.view.attempt_id, 'web-state.json'));
  assert.equal(saved.catalog_release.id, 'reviewed-ten-v1');
  assert.deepEqual(await service(directory).get(created.credential), created.view);
});

async function trace(data, choice, overrides = {}) {
  const p = await pilotFor(data), steps = [];
  for (let task; (task = p.planner.plan().next_question);) {
    const value = task.kind === 'activity_group' ? choice : overrides[task.key] ?? (task.question.mode === 'single_choice' ? task.question.answer_codes[0] : 'like');
    steps.push({ n: p.planner.exposureCount() + 1, key: task.key, value,
      boosted: task.reason.activity_interest?.appids ?? [] });
    answer(p, task, value);
    assert(steps.length <= 12);
  }
  const report = p.planner.report();
  const interested = p.activity.scopeGroup(choice)?.members.map(member => member.appid) ?? [];
  return { anchors: data.anchors.length, groups: p.activity.setup.groups.length, choice, steps,
    activity_cost: steps.filter(step => step.key === 'activity:choice@2').length,
    first_related_core: steps.find(step => step.key.startsWith('core:') && interested.includes(Number(step.key.split(':')[1])))?.n ?? null,
    final_questions: p.planner.exposureCount(), statuses: report.games.map(game => [game.appid, game.status]),
    direct_core: [...p.session.coreExperienceAnswers], core_answers_required: report.games.filter(game => game.status === 'supported')
      .every(game => p.session.coreExperienceAnswers.get(game.appid)?.response === 'like') };
}

test('representative choices are deterministic, distinguish priorities and preserve direct core/control contracts', async () => {
  const traces = [];
  for (const choice of ['realtime_combat@1', 'positions@1', 'cards@1']) {
    const data = input([250900, 262060, 2379780]);
    const first = await trace(data, choice), second = await trace(data, choice);
    assert.deepEqual(first, second); assert(first.core_answers_required); assert.equal(first.activity_cost, 1);
    traces.push(first);
  }
  assert.equal(new Set(traces.map(t => t.steps[1].key)).size, 3);
  const ownedAvoid = await trace(input([2379780]), 'cards@1', { 'core:2379780:v09_2379780_D3': 'avoid' });
  assert.equal(ownedAvoid.statuses.find(([appid]) => appid === 2379780)[1], 'conflict');
  for (const rating of ['like', 'avoid']) {
    const unknown = await trace(input([692890]), 'realtime_combat@1', {
      'experience:E_X13_RQ_AIM@1': 'unknown', 'core:692890:rq_D3': rating });
    assert(unknown.steps.some(step => step.key === 'core:692890:rq_D3' && step.value === rating));
    assert.notEqual(unknown.statuses.find(([appid]) => appid === 692890)[1], 'supported');
    traces.push(unknown);
  }
  traces.push(await trace(input(games.map(game => game.appid)), 'positions@1'), ownedAvoid);
  if (process.env.V2_VERIFICATION_DIR) {
    mkdirSync(process.env.V2_VERIFICATION_DIR, { recursive: true });
    writeFileSync(join(process.env.V2_VERIFICATION_DIR, 'traces.json'), JSON.stringify({ holdout_overlap: 'not_checked', traces }, null, 2));
  }
});

test('web retries, edits, restart, scope, rollback and frozen results retain v2 input', async () => {
  const directory = root(), web = service(directory), startId = randomUUID(), identity = { token: 'synthetic-v2-browser' };
  const data = input([250900, 262060], [250900, 262060, 588650, 2379780]);
  const created = await web.create(identity, startId, { reference_input: data });
  const { credential } = created; let v = created.view;
  const journal = join(directory, v.attempt_id, 'web-state.json');
  const original = read(journal);
  assert.equal(original.activity_setup.library_snapshot.length, 4);
  const reordered = { ...data, anchors: [...data.anchors].reverse(), library_snapshot: [...data.library_snapshot].reverse() };
  assert.deepEqual(await web.create(identity, startId, { reference_input: reordered }), created);
  const changed = structuredClone(data); changed.library_snapshot[2].played = 'no';
  await assert.rejects(web.create(identity, startId, { reference_input: changed }), { status: 409 });
  const groupQuestion = v.question.id;
  v = await web.mutate(credential, 'answer', { revision: v.revision, question_id: groupQuestion, value: 'positions@1' });
  const beforeEditCount = v.questions_presented;
  v = await web.mutate(credential, 'edit', { revision: v.revision, question_id: groupQuestion, value: 'realtime_combat@1' });
  assert(v.questions_presented <= beforeEditCount);
  const restart = service(directory, 'reviewed-ten-v1');
  assert.deepEqual(await restart.get(credential), v);
  const scope = async (action, key) => {
    const body = { attempt_id: v.attempt_id, revision: v.revision,
      registry_fingerprint: v.scope_controls.registry_fingerprint, action,
      ...(typeof key === 'string' ? { group_key: key } : { appid: key }) };
    const preview = await restart.previewActivityScope(credential, body);
    v = (await restart.applyActivityScope(credential, { ...body, preview_id: preview.preview_id })).session;
  };
  await scope('apply', 'realtime_combat@1'); await scope('apply', 'realtime_dungeon@1');
  await scope('restore_game', 250900); await scope('remove_restore', 250900);
  await scope('revoke_group', 'realtime_combat@1'); await scope('revoke_group', 'realtime_dungeon@1');
  for (let n = 0; v.phase === 'questions' && v.question; n++) {
    assert(n < 13);
    v = await restart.mutate(credential, 'answer', { revision: v.revision, question_id: v.question.id, value: v.question.options[0].value });
  }
  if (v.phase === 'questions') v = await restart.mutate(credential, 'recommend', { revision: v.revision });
  const frozen = await restart.get(credential);
  assert(v.questions_presented <= 12);
  assert.deepEqual(await service(directory).get(credential), frozen);
  assert.equal(read(journal).catalog_release.id, 'reviewed-thirteen-v1');
  assert.deepEqual(read(journal).activity_setup.library_snapshot, original.activity_setup.library_snapshot);
  const feedback = await restart.mutate(credential, 'feedback', { revision: v.revision, result_id: v.result_id,
    submission_id: randomUUID(), games: v.feedback_games.slice(0, 2).map(({ appid }) => ({ appid })), service: {} });
  assert.equal(feedback.result_id, v.result_id);
  assert.deepEqual(feedback.results, v.results);
  const state = read(journal); state.activity_setup.library_snapshot[0].played = 'no';
  writeFileSync(journal, JSON.stringify(state));
  await assert.rejects(service(directory).get(credential));
});

test('HTTP rejects forged source, mixed v1/v2, and arbitrary versions without creating a journal', async t => {
  const web = service(), server = createWebServer({ sessions: web, rateLimit: 1000 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = 'http://localhost:' + server.address().port;
  const spoof = input([250900]); spoof.library_snapshot[0].source.owned.kind = 'steam_api';
  for (const body of [{ reference_input: spoof }, { reference_input: { ...input([250900]), version: 99 } },
    { reference_input: input([250900]), anchors: [{ appid: 250900 }] }]) {
    const response = await fetch(origin + '/api/session', { method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Recommend-Request': '1' }, body: JSON.stringify(body) });
    assert.equal(response.status, 400);
  }
});
