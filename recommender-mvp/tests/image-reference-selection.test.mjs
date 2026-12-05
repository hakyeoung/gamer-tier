import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setReferenceSelected, referenceInputFromDraft } from '../web/public/reference-selection.mjs';
import { normalizeReferenceInput } from '../reference-input.mjs';
import { CatalogReleases } from '../catalog-releases.mjs';
import { createPilot } from '../user-test/session.mjs';
import { WebSessions } from '../web/service.mjs';
import { createWebServer } from '../web/server.mjs';

const release = await new CatalogReleases().load('reviewed-thirteen-v1');
const games = release.input.bank.metadata.games;

test('image selection records played yes and unknown ownership, deselection creates no preferences', () => {
  const draft = new Map();
  for (const appid of [250900, 262060, 588650]) setReferenceSelected(draft, appid, true);
  const input = normalizeReferenceInput(referenceInputFromDraft(draft), games);
  assert.deepEqual(input.anchors, [250900, 262060, 588650]);
  assert.equal(input.anchor_selection, 'enjoyed_played/1');
  assert(input.library_snapshot.every(row => row.owned === 'unknown' && row.played === 'yes' && row.source.played.kind === 'self_report'));
  setReferenceSelected(draft, 588650, false);
  assert(!referenceInputFromDraft(draft).library_snapshot.some(row => row.appid === 588650));
  for (const appid of [...draft.keys()]) setReferenceSelected(draft, appid, false);
  assert.deepEqual(referenceInputFromDraft(draft).library_snapshot, []);
  assert.deepEqual(referenceInputFromDraft(draft).anchors, []);
});

test('imported library starts unselected and survives user selection and deselection', () => {
  const row = { appid: 588650, owned: 'yes', played: 'unknown',
    source: { owned: { kind: 'steam_api', user_modified: false }, played: { kind: 'self_report', user_modified: false } },
    steam_observation: { owned_listed: true, playtime_minutes: 0 }, selected: false };
  const draft = new Map([[588650, structuredClone(row)]]);
  assert.deepEqual(referenceInputFromDraft(draft).anchors, []);
  setReferenceSelected(draft, 588650, true);
  setReferenceSelected(draft, 588650, false);
  const result = referenceInputFromDraft(draft);
  assert.deepEqual(result.anchors, []);
  assert.equal(result.library_snapshot.length, 1);
  assert.equal(result.library_snapshot[0].owned, 'yes');
  assert.deepEqual(result.library_snapshot[0].source.owned, row.source.owned);
  assert.deepEqual(result.library_snapshot[0].steam_observation, row.steam_observation);
  assert.deepEqual(result.library_snapshot[0].source.played, { kind: 'self_report', user_modified: true });
  assert.throws(() => normalizeReferenceInput(result, games));
  const trusted = new Map([[588650, row]]);
  assert.equal(normalizeReferenceInput(result, games, { trustedObservations: trusted }).library_snapshot[0].owned, 'yes');
});

test('enjoyed selection metadata never becomes core, group or control preference', async () => {
  const draft = new Map();
  for (const appid of games.map(game => game.appid)) setReferenceSelected(draft, appid, true);
  const input = referenceInputFromDraft(draft);
  const modern = await createPilot({ release, referenceInput: input, synthetic: true });
  const previous = structuredClone(input); delete previous.anchor_selection;
  const legacyV2 = await createPilot({ release, referenceInput: previous, synthetic: true });
  assert.deepEqual(modern.planner.report(), legacyV2.planner.report());
  assert.deepEqual(modern.planner.plan().next_question, legacyV2.planner.plan().next_question);
  assert.equal(modern.activity.setup.groups.length, 11);
  assert.deepEqual(modern.activity.snapshot().group_responses, {});
  assert.equal(modern.session.coreExperienceAnswers?.size ?? 0, 0);
  assert(modern.planner.report().games.every(game => game.status === 'insufficient'));
});

test('old v2 snapshot omits the new meaning while a new marked session resumes unchanged', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rogue-image-selection-'));
  const web = new WebSessions({ root, synthetic: true });
  const draft = new Map(); setReferenceSelected(draft, 250900, true);
  const modern = referenceInputFromDraft(draft);
  const old = structuredClone(modern); delete old.anchor_selection;
  for (const input of [old, modern]) {
    const { credential, view } = await web.create(null, null, { reference_input: input });
    const state = JSON.parse(readFileSync(join(root, view.attempt_id, 'web-state.json'), 'utf8'));
    assert.equal(state.activity_setup.anchor_selection, input.anchor_selection);
    const reboot = new WebSessions({ root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1' });
    assert.deepEqual(await reboot.get(credential), view);
  }
  assert.throws(() => normalizeReferenceInput({ ...modern, anchor_selection: 'automatically_liked' }, games));
  const contradictory = structuredClone(modern);
  contradictory.library_snapshot[0].owned = 'yes'; contradictory.library_snapshot[0].played = 'no';
  assert.throws(() => normalizeReferenceInput(contradictory, games));
});

test('all thirteen display assets match approved AppIDs and downloaded JPEG fingerprints', () => {
  const document = JSON.parse(readFileSync(new URL('../web/public/game-images.json', import.meta.url), 'utf8'));
  assert.deepEqual(document.images.map(image => image.appid), games.map(game => game.appid));
  for (const image of document.images) {
    assert.equal(image.path, '/game-images/' + image.appid + '.jpg');
    assert.equal(image.source_url, 'https://cdn.akamai.steamstatic.com/steam/apps/' + image.appid + '/library_600x900.jpg');
    assert.equal(image.width / image.height, 2 / 3);
    const bytes = readFileSync(new URL('../web/public' + image.path, import.meta.url));
    assert.equal(bytes.readUInt16BE(0), 0xffd8);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), image.sha256);
  }
});

test('display images and shared draft module are served independently of session creation', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rogue-image-assets-'));
  const server = createWebServer({ sessions: new WebSessions({ root, synthetic: true }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const base = 'http://localhost:' + server.address().port;
  for (const path of ['/game-images.json', '/reference-selection.mjs', '/game-images/250900.jpg']) {
    const response = await fetch(base + path); assert.equal(response.status, 200); await response.arrayBuffer();
  }
  assert.equal((await fetch(base + '/game-images/1.jpg')).status, 404);
  const response = await fetch(base + '/api/session', { method: 'POST', headers: { Origin: base,
    'Content-Type': 'application/json', 'X-Recommend-Request': '1' }, body: '{}' });
  assert.equal(response.status, 201);
  assert.notEqual((await response.json()).question.kind, 'activity_group');
});
