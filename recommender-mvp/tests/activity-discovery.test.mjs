import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPilot, envelope, pilotSnapshot } from '../user-test/session.mjs';
import { answerTarget, questionTargets, skipTarget } from '../user-test/questionnaire.mjs';
import { atomicJSON } from '../user-test/storage.mjs';
import { WebSessions } from '../web/service.mjs';

const anchor = (appid, owned = 'yes', played = 'unknown') => [{ appid, owned, played, source: 'self_report' }];
const status = (pilot, appid) => pilot.planner.report().games.find(game => game.appid === appid).status;
const pilotFor = anchors => createPilot({ synthetic: true, anchors });
const coreFor = (pilot, appid) => pilot.planner.plan().candidates.find(task => task.kind === 'core_experience' && task.question.appid === appid);
const groupAnswer = (pilot, value) => {
  const task = pilot.planner.plan().next_question;
  assert.equal(task.kind, 'activity_group');
  pilot.planner.present(task);
  pilot.planner.answerActivity(task, value);
  return task;
};
function applyOrdinary(pilot, task, value) {
  for (const target of questionTargets(task)) {
    if (value === null) skipTarget(pilot, task, target);
    else answerTarget(pilot, task, target, value);
  }
}
function run(pilot, fixture = {}) {
  const steps = [];
  for (let task; (task = pilot.planner.plan().next_question);) {
    const id = task.question.id ?? task.question.appid;
    const value = task.question.mode === 'single_choice' ? 'comfortable_and_interested' : fixture[id] ?? 'neutral';
    if (task.kind === 'core_experience' && value === 'like') assert.equal(status(pilot, task.question.appid), 'insufficient');
    pilot.planner.present(task);
    applyOrdinary(pilot, task, value);
    steps.push({ id, key: task.key, value, interest: task.reason.activity_interest });
  }
  return steps;
}

const cases = [
  { name: 'Balatro', appid: 2379780, group: 'cards', candidate: 646570, firstCore: [0, 6],
    fixture: { 2379780: 'like', 646570: 'like', 266510: 'like', E_TURN: 'like', E_BEAT: 'avoid', E_ACTION_DISCLOSURE: 'like' } },
  { name: 'Into the Breach', appid: 590380, group: 'positions', candidate: 262060, firstCore: [12, 3],
    fixture: { 590380: 'like', 262060: 'like', E_TURN: 'like', E_BEAT: 'avoid', E_REDIRECT: 'like', E_PREPARE: 'like' } },
  { name: 'Isaac', appid: 250900, group: 'realtime_dungeon', candidate: 881100, firstCore: [6, 4],
    fixture: { 881100: 'like', 1868140: 'like', E_REALTIME: 'like', E_MANUAL: 'like' } },
];

for (const scenario of cases) test(scenario.name + ' prioritizes only verified peers and requires direct core like', async () => {
  const baseline = await pilotFor(), fine = await pilotFor(anchor(scenario.appid));
  assert.deepEqual(fine.planner.report(), baseline.planner.report());
  const before = envelope(fine);
  const prompt = groupAnswer(fine, 'more');
  assert.equal(prompt.key, 'activity:' + scenario.group + '@1');
  assert(prompt.reason.comparison_appids.includes(scenario.candidate));
  assert(!prompt.reason.comparison_appids.includes(scenario.appid));
  assert.deepEqual(envelope(fine), before);
  assert.deepEqual(fine.planner.report(), baseline.planner.report());
  assert.equal(status(fine, scenario.candidate), 'insufficient');
  assert.equal(fine.planner.exposureCount(), 1);

  const nativeSteps = run(baseline, scenario.fixture);
  const fineSteps = run(fine, scenario.fixture);
  assert.equal(nativeSteps.findIndex(step => step.id === scenario.candidate) + 1, scenario.firstCore[0]);
  assert.equal(fineSteps.findIndex(step => step.id === scenario.candidate) + 2, scenario.firstCore[1]);
  const peer = fineSteps.find(step => step.id === scenario.candidate);
  assert.deepEqual(peer.interest.appids, [scenario.candidate]);
  for (const step of fineSteps.filter(step => step.interest))
    assert(step.interest.appids.every(appid => prompt.reason.comparison_appids.includes(appid)));
  if (scenario.group === 'positions') assert.equal(fineSteps.find(step => step.id === 646570).interest, undefined);
  if (scenario.group === 'realtime_dungeon') assert.equal(fineSteps.find(step => step.id === 1868140).interest, undefined);
  for (const game of fine.planner.report().games.filter(game => game.status === 'supported'))
    assert.equal(fine.session.coreExperienceAnswers.get(game.appid).response, 'like');
  assert.equal(status(fine, scenario.candidate), 'supported');
  assert.equal(fineSteps.length, 11);
  assert.equal(fine.planner.exposureCount(), 12);
});

test('validates anchor inputs independently of ownership, play and preference', async () => {
  const pilot = await pilotFor(anchor(2379780, 'no', 'yes'));
  assert.deepEqual(pilot.activity.setup.anchors, anchor(2379780, 'no', 'yes'));
  assert.equal(pilot.planner.exposureCount(), 0);
  assert.equal(pilot.session.answers.size, 0);
  assert.equal(pilot.session.coreExperienceAnswers?.size ?? 0, 0);
  assert.equal(pilot.activity.setup.policy_id, 'fine');
  assert.equal(pilot.activity.setup.reviewed_feature_version, 2);
  for (const input of [null, {}, anchor(1), anchor(2379780, 'no', 'unknown'),
    anchor(2379780, 'yes', 'often'), [...anchor(2379780), ...anchor(250900)],
    [{ ...anchor(2379780)[0], source: 'external' }]]) {
    await assert.rejects(pilotFor(input), { code: 'invalid_activity_anchors' });
  }
});

test('activity requires genuine reachable comparison paths and room for the extra exposure', async () => {
  const pilot = await pilotFor(anchor(2379780));
  const paths = pilot.planner.plan().uncertainty_policy.paths;
  const sts = paths.find(path => path.appid === 646570);
  assert.equal(sts.required_question_count, 2);
  assert.equal(pilot.activity.choosePrompt([sts], 2), null);
  assert.deepEqual(pilot.activity.choosePrompt([sts], 3).reason.comparison_appids, [646570]);
  assert.equal(pilot.activity.choosePrompt(paths.filter(p => ![646570, 266510].includes(p.appid)), 12), null);
  for (const game of pilot.features.games.filter(g => [646570, 266510].includes(g.appid))) game.dimensions.D3.status = 'partial';
  assert.notEqual(pilot.planner.plan().next_question.kind, 'activity_group');
});

test('an empty selection or Brotato singleton uses the ordinary twelve-step route', async () => {
  const original = await pilotFor(), empty = await pilotFor([]), singleton = await pilotFor(anchor(1942280));
  assert.equal(original.activity, undefined);
  assert.deepEqual(original.planner.plan(), empty.planner.plan());
  assert.deepEqual(original.planner.plan(), singleton.planner.plan());
  const expected = run(original);
  assert.equal(expected.length, 12);
  assert.deepEqual(run(empty), expected);
  assert.deepEqual(run(singleton), expected);
  assert.equal(singleton.activity.snapshot().question_exposures, 0);
});

test('unknown and skip remain distinct and use the first eleven ordinary baseline choices', async () => {
  const baseline = run(await pilotFor());
  for (const response of ['unknown', null]) {
    const pilot = await pilotFor(anchor(2379780));
    const task = groupAnswer(pilot, response);
    assert.equal(pilot.activity.snapshot().response, response);
    assert.equal(pilot.activity.snapshot().question_exposures, 1);
    pilot.planner.present(task);
    assert.equal(pilot.planner.exposureCount(), 1);
    assert.equal(pilot.planner.plan().budget_accounting.remaining_question_count, 11);
    assert.deepEqual(run(pilot), baseline.slice(0, 11));
    assert.equal(pilot.planner.exposureCount(), 12);
    assert.equal(pilot.planner.history.filter(row => row.kind === 'activity_group').length, 1);
  }
});

test('not_now only breaks baseline ties and keeps shared questions and direct verdicts available', async () => {
  const neutral = await pilotFor(anchor(2379780)), reluctant = await pilotFor(anchor(2379780));
  groupAnswer(neutral, 'unknown');
  groupAnswer(reluctant, 'not_now');
  const before = neutral.planner.plan(), after = reluctant.planner.plan();
  assert.equal(before.next_question.key, after.next_question.key);
  const baseByKey = new Map(before.candidates.map(task => [task.key, task]));
  for (const task of after.candidates) {
    const original = baseByKey.get(task.key);
    assert.deepEqual([...task.priority.slice(0, -2), task.priority.at(-1)], original.priority);
    if (task.question.id === 'E_TURN') assert.equal(task.priority.at(-2), 0);
  }
  const sts = coreFor(reluctant, 646570);
  assert.equal(sts.priority.at(-2), -1);
  assert.equal(sts.reason.activity_interest.response, 'not_now');
  assert.deepEqual(neutral.planner.report(), reluctant.planner.report());
  applyOrdinary(reluctant, after.candidates.find(task => task.question.id === 'E_TURN'), 'like');
  applyOrdinary(reluctant, coreFor(reluctant, 646570), 'like');
  assert.equal(status(reluctant, 646570), 'supported');
});

test('group interest preserves both direct core conflict and caution from ordinary responses', async () => {
  const pilot = await pilotFor(anchor(250900));
  groupAnswer(pilot, 'more');
  assert.equal(status(pilot, 881100), 'insufficient');
  const apply = (id, response) => applyOrdinary(pilot, pilot.planner.plan().candidates.find(t => t.question.id === id), response);
  apply('E_REALTIME', 'avoid');
  apply('E_MANUAL', 'like');
  assert.equal(status(pilot, 881100), 'insufficient');
  applyOrdinary(pilot, coreFor(pilot, 881100), 'like');
  assert.equal(status(pilot, 881100), 'caution');
  const question = pilot.planner.report().games.find(game => game.appid === 881100).core_experience_question;
  pilot.planner.answerCore(question, 'avoid');
  assert.equal(status(pilot, 881100), 'conflict');
  assert(!coreFor(pilot, 881100));
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'rogue-activity-synthetic-'));
  // This suite freezes the original activity policy; the new policy has independent web tests.
  return { root, start: () => new WebSessions({ root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1', candidatePolicy: null }) };
}
const answerWeb = (web, credential, view, value, question = view.question, action = 'answer') =>
  web.mutate(credential, action, { revision: view.revision, question_id: question.id, value }, view.attempt_id);

test('web journal replays group and ordinary answers and preserves the correct prefix after edits', async () => {
  const { start } = fixture();
  let web = start();
  const { credential, view: first } = await web.create(null, null, { anchors: anchor(2379780) });
  assert.equal(first.question.kind, 'activity_group');
  assert.equal(first.questions_presented, 1);
  assert.deepEqual(first.question.options.map(option => option.value), ['more', 'not_now', 'unknown']);
  const more = await answerWeb(web, credential, first, 'more');
  const answeredOrdinary = await answerWeb(web, credential, more, 'neutral');
  const withOrdinary = await answerWeb(web, credential, answeredOrdinary, null);
  web = start();
  assert.deepEqual(await web.get(credential), withOrdinary);
  const state = web.read(credential);
  assert.deepEqual(state.activity_setup.anchors, anchor(2379780));
  assert.equal(state.activity_setup.policy_id, 'fine');
  assert.equal(state.events[0].task.key, 'activity:cards@1');
  assert.deepEqual(state.events.filter(e => e.type === 'group_response').map(e => e.value), ['more']);
  assert.deepEqual(pilotSnapshot(await web.restore(state)).raw_inputs.map(input => input.raw), ['neutral', null]);
  const editedOrdinary = await answerWeb(web, credential, withOrdinary, 'like', more.question, 'edit');
  assert.equal(pilotSnapshot(await web.restore(web.read(credential))).activity_discovery.response, 'more');
  const editedGroup = await answerWeb(web, credential, editedOrdinary, 'unknown', first.question, 'edit');
  assert.equal(editedGroup.history[0].value, 'unknown');
  assert.equal(editedGroup.history.length, 1);
  assert.equal(editedGroup.questions_presented, 2);
  assert.equal(editedGroup.question.kind, 'core_experience');
  const skippedGroup = await answerWeb(web, credential, editedGroup, null, first.question, 'edit');
  web = start();
  assert.deepEqual(await web.get(credential), skippedGroup);
  const restored = web.read(credential);
  assert.equal(restored.events.filter(e => e.type === 'present' && e.task.kind === 'activity_group').length, 1);
  assert.deepEqual(restored.events.filter(e => e.type === 'group_response').map(e => e.value), [null]);
  assert.equal(pilotSnapshot(await web.restore(restored)).activity_discovery.response, null);
  const reopened = await answerWeb(web, credential, skippedGroup, 'more', first.question, 'edit');
  assert.equal(reopened.questions_presented, 2);
  assert.equal(reopened.question.kind, 'experience');
  assert.equal(web.read(credential).events.at(-1).task.key, state.events.find(e => e.id === more.question.id).task.key);
});

test('web rejects stale activity setups while an ordinary session remains replayable', async () => {
  const { root, start } = fixture(), web = start();
  const ordinary = await web.create();
  const { credential, view } = await web.create(null, null, { anchors: anchor(590380) });
  await answerWeb(web, credential, view, 'more');
  const state = web.read(credential);
  state.activity_setup.registry_fingerprint = '0'.repeat(64);
  atomicJSON(join(root, state.id), 'web-state.json', state);
  const rebooted = start();
  await assert.rejects(rebooted.get(credential), { status: 401, message: /활동 그룹/ });
  assert.deepEqual(await rebooted.get(ordinary.credential), ordinary.view);
  assert.equal(rebooted.read(ordinary.credential).activity_setup, undefined);
});

test('internal creation validates inputs and binds the retry key to the original anchors', async () => {
  const web = fixture().start();
  await assert.rejects(web.create(null, null, { anchors: anchor(1) }), { status: 400 });
  const identity = web.analytics.visit(), startId = randomUUID();
  const first = await web.create(identity, startId, { anchors: anchor(250900) });
  assert.deepEqual(await web.create(identity, startId, { anchors: anchor(250900) }), first);
  await assert.rejects(web.create(identity, startId, { anchors: anchor(590380) }), { status: 409 });
  await assert.rejects(answerWeb(web, first.credential, first.view, 'exclude'), { status: 400 });
  assert.deepEqual(await web.get(first.credential), first.view);
});
