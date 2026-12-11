import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CatalogReleases } from '../catalog-releases.mjs';
import { createPilot } from '../user-test/session.mjs';
import { WebSessions } from '../web/service.mjs';
import { questionPresentation, questionScope } from '../web/question-presentation.mjs';
import { presentationFor } from '../web/presentation.mjs';

const release = await new CatalogReleases().load('reviewed-thirteen-v1');
const root = () => mkdtempSync(join(tmpdir(), 'rogue-question-presentation-'));
const webFor = directory => new WebSessions({ root: directory ?? root(), synthetic: true });
const read = (web, v) => JSON.parse(readFileSync(join(web.root, v.attempt_id, 'web-state.json'), 'utf8'));

test('question scope uses task identity and explicit binding contracts, never titles or a singleton alone', async () => {
  const p = await createPilot({ release, synthetic: true });
  const tasks = p.planner.registry.questions.map(definition => ({ kind: 'experience', question: p.planner.resolve(definition) }));
  const control = tasks.find(task => task.question.id === 'E_X13_RQ_AIM');
  assert.deepEqual(questionScope(control), { category: 'game_control', game_specific: true, appid: 692890 });
  const generic = tasks.find(task => task.question.id === 'E_BEAT');
  generic.question.title = 'Noita and Roboquest';
  assert.equal(questionScope(generic).game_specific, false);
  assert.equal(questionScope({ kind: 'activity_group', question: { title: 'Noita' } }).game_specific, false);
});

test('all thirteen cores and eighteen connected experience definitions have a separate presentation', async () => {
  const p = await createPilot({ release, synthetic: true });
  const cores = p.planner.report().games.map(game => game.core_experience_question);
  assert.equal(cores.length, 13);
  for (const q of cores) {
    const original = structuredClone(q), display = questionPresentation({ kind: 'core_experience', question: q });
    assert.equal(display.schema_version, 'question-presentation/1');
    assert.equal(display.appid, q.appid);
    assert(display.prompt.length > 20);
    assert(!/D[1-6]|core|추정하지|검수된 주장|판단 대상 계약/.test(display.prompt));
    assert.deepEqual(q, original);
  }
  const definitions = p.planner.registry.questions.map(definition => p.planner.resolve(definition)).filter(q => q.bindings.some(b => b.usable));
  assert.equal(definitions.length, 18);
  for (const q of definitions) for (let i = 0; i < q.targets.length; i++) {
    const before = structuredClone(q);
    assert(questionPresentation({ kind: 'experience', question: q }, i));
    assert.deepEqual(q, before);
  }
});

test('display retains important control/time/activity distinctions and all media coordinates', async () => {
  const p = await createPilot({ release, synthetic: true });
  const core = appid => questionPresentation({ kind: 'core_experience', question: p.planner.report().games.find(game => game.appid === appid).core_experience_question });
  assert.match(core(881100).prompt, /직접.*조준.*물질.*지형.*실시간/);
  assert.match(core(266510).prompt, /덱.*카드.*직접.*실시간.*반격.*회피/);
  assert.match(core(1102190).essential.join(' '), /자동.*위층/);
  assert.match(core(1868140).essential.join(' '), /실시간.*시간에 맞춘/);
  assert.match(core(2379780).essential.join(' '), /시간 제한이 없/);
  assert.match(core(262060).essential.join(' '), /보급품.*위치.*기술/);
  const noita = presentationFor(881100), hof = presentationFor(266510);
  assert.deepEqual(noita.media[0].scenes.map(scene => scene.start), [0, 1, 35.5, 65, 70, 80]);
  assert.deepEqual(hof.media[0].scenes.map(scene => scene.start), [6, 12, 18, 20, 26]);
});

test('intro acknowledgement has zero budget, zero responses, no planner call and persists across restart', async () => {
  const web = webFor(), created = await web.create();
  const { credential, view } = created;
  assert.equal(view.question.question_scope.game_specific, true);
  const before = read(web, view), restore = web.restore;
  web.restore = () => { throw new Error('Intro must not invoke planner replay'); };
  const ack = await web.acknowledgeQuestionIntro(credential, { attempt_id: view.attempt_id });
  web.restore = restore;
  const after = read(web, view);
  assert.deepEqual(after.events, before.events);
  assert.deepEqual(after.profile, before.profile);
  assert.equal(after.revision, before.revision);
  assert.equal(after.current, before.current);
  assert.equal(ack.acknowledged, true);
  const restarted = await webFor(web.root).get(credential);
  assert.equal(restarted.game_intro_acknowledged, true);
  assert.equal(restarted.questions_presented, view.questions_presented);
  assert.deepEqual(restarted.question, view.question);
  assert.deepEqual(await web.acknowledgeQuestionIntro(credential, { attempt_id: view.attempt_id }), ack);
});

test('intro remains pending across reload before acknowledgement and never blocks ordinary/B-Choice tasks', async () => {
  const web = webFor(), created = await web.create();
  assert.equal((await web.get(created.credential)).game_intro_acknowledged, false);
  assert.deepEqual(await web.get(created.credential), created.view);
  await assert.rejects(web.acknowledgeQuestionIntro(created.credential, { attempt_id: 'other' }), { status: 400 });
  const data = { version: 2, anchors: [250900], library_snapshot: [{ appid: 250900, owned: 'yes', played: 'yes',
    source: { owned: { kind: 'self_report', user_modified: false }, played: { kind: 'self_report', user_modified: false } } }] };
  const anchor = await web.create(null, null, { reference_input: data });
  assert.equal(anchor.view.question.question_scope.category, 'activity');
  await assert.rejects(web.acknowledgeQuestionIntro(anchor.credential, { attempt_id: anchor.view.attempt_id }), { status: 400 });
});

test('presentation snapshots can be removed for legacy replay without changing path, answers or raw judgments', async () => {
  const web = webFor(), created = await web.create();
  let v = created.view;
  for (let i = 0; v.phase === 'questions'; i++) {
    assert(i < 16);
    const state = read(web, v), legacy = structuredClone(state);
    legacy.events.forEach(event => { delete event.presentation; });
    const a = await web.restore(state), b = await web.restore(legacy);
    assert.deepEqual(a.planner.report(), b.planner.report());
    assert.deepEqual(a.planner.plan(), b.planner.plan());
    assert.equal(a.planner.exposureCount(), b.planner.exposureCount());
    v = await web.mutate(created.credential, 'answer', { revision: v.revision, question_id: v.question.id, value: v.question.options[0].value });
  }
  assert.equal(v.questions_presented, 12);
  assert.equal(v.game_intro_acknowledged, true);
  assert.equal((await web.get(created.credential)).result_id, v.result_id);
});

test('exposed copy is frozen and old finalized results reject copy tampering or intro writes', async () => {
  const web = webFor(), { credential, view } = await web.create();
  const state = read(web, view);
  const shown = state.events.find(event => event.id === view.question.id);
  shown.presentation.prompt = '이전에 노출한 표시 문구';
  const pilot = await web.restore(state);
  assert.equal(web.view(state, pilot).question.presentation.prompt, '이전에 노출한 표시 문구');
  const result = await web.mutate(credential, 'recommend', { revision: view.revision });
  const path = join(web.root, view.attempt_id, 'web-state.json'), original = readFileSync(path, 'utf8');
  await assert.rejects(web.acknowledgeQuestionIntro(credential, { attempt_id: view.attempt_id }), { status: 400 });
  assert.equal(readFileSync(path, 'utf8'), original);
  const changed = JSON.parse(original); changed.events[0].presentation.prompt = '변조한 표시';
  writeFileSync(path, JSON.stringify(changed));
  await assert.rejects(web.get(credential), { code: 'activity_result_changed' });
  assert(result.result_id);
});
