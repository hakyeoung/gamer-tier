import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { CatalogReleases } from '../../catalog-releases.mjs';
import { WebSessions } from '../service.mjs';
import { createWebServer, COOKIE, PREPARATION_COOKIE } from '../server.mjs';
import { SteamClient, SteamImports } from '../steam-import.mjs';
import { referenceInputFromDraft, setReferenceSelected } from '../public/reference-selection.mjs';

const id = (76561197960265728n + 123456789n).toString(), key = 'synthetic-api-key-for-mocks-only';
const loaded = new Map();
for(const release of ['reviewed-ten-v1', 'reviewed-thirteen-v1']) loaded.set(release, await new CatalogReleases().load(release));
class CachedReleases extends CatalogReleases { async load(name) { return loaded.get(name) ?? super.load(name); } }
const data = games => ({ response: { game_count: games.length, games } });
const selfRow = appid => ({ appid, owned: 'unknown', played: 'yes', source: {
  owned: { kind: 'self_report', user_modified: false }, played: { kind: 'self_report', user_modified: false } } });
async function fixture(t, { release = 'reviewed-thirteen-v1', apiKey = key, fetchImpl, now = () => Date.now(), root, candidatePolicy,
  ...limits } = {}) {
  const calls = [], directory = root ?? mkdtempSync(join(tmpdir(), 'steam-api-synthetic-'));
  const client = new SteamClient({ apiKey, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    assert.equal(url.origin, 'https://api.steampowered.com');
    assert(['/IPlayerService/GetOwnedGames/v1/', '/ISteamUser/ResolveVanityURL/v1/'].includes(url.pathname));
    if(fetchImpl)return fetchImpl(url, options);
    return new Response(JSON.stringify(data([{ appid: 250900, playtime_forever: 125 }, { appid: 588650, playtime_forever: 0 },
      { appid: 42, playtime_forever: 999, name: 'out-of-catalog mock row' }])));
  } });
  const imports = new SteamImports({ client, now, ...limits });
  const sessions = new WebSessions({ root: directory, synthetic: true, now, releases: new CachedReleases(), defaultReleaseId: release, candidatePolicy });
  const server = createWebServer({ sessions, steamImports: imports, rateLimit: 5000, creationLimit: 100, now });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections();server.close(resolve); }));
  const origin = `http://localhost:${server.address().port}`;
  const browser = () => {
    const cookies = new Map();
    const request = async (path, body, { method = body === undefined ? 'GET' : 'POST', headers = {}, signal } = {}) => {
      const response = await fetch(origin + path, { method, signal, headers: { Origin: origin, 'Content-Type': 'application/json',
        'X-Recommend-Request': '1', Cookie: [...cookies].map(([k,v]) => `${k}=${v}`).join('; '), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      for(const value of response.headers.getSetCookie()) { const pair = value.split(';')[0], index = pair.indexOf('=');cookies.set(pair.slice(0,index), pair.slice(index+1)); }
      return { status: response.status, body: await response.json(), headers: response.headers };
    };
    return { request, credential: () => cookies.get(COOKIE), owner: () => cookies.get(PREPARATION_COOKIE), cookies };
  };
  return { sessions, imports, server, origin, calls, client, root: directory, browser };
}
async function prepare(c) { const r = await c.request('/api/preparation', {});assert.equal(r.status, 201);return r.body; }
async function lookup(c, p, account = id) { const r = await c.request('/api/steam/import', { preparation_id: p.preparation_id, account });assert.equal(r.status, 200);return r.body; }
const start = (c, p, result, reference_input = result.reference_input, extra = {}) => c.request('/api/session', {
  start_id: randomUUID(), preparation_id: p.preparation_id, import_id: result.import_id, reference_input, ...extra });
const draftFrom = result => new Map(result.reference_input.library_snapshot.map(row => [row.appid, { ...structuredClone(row), selected: false }]));

test('preparation is server-issued and inherits HTTP origin/body/cookie protections without creating a session', async t => {
  const f = await fixture(t), c = f.browser(), p = await prepare(c);
  assert.equal(p.release_id, 'reviewed-thirteen-v1');assert.equal(p.games.length, 13);assert.equal(p.steam_available, true);
  assert(Number.isFinite(p.created_at));assert.equal(p.expires_at - p.created_at, 900000);
  assert.match(p.preparation_id, /^[a-f\d-]{36}$/);assert.match(c.owner(), /^[\w-]{43}$/);assert.equal(c.credential(), undefined);
  assert.deepEqual(p.games.map(g => g.appid), loaded.get(p.release_id).features.games.map(g => g.appid));
  assert.equal(f.calls.length, 0);
  for(const body of [{ appids: [42] }, { release_id: 'reviewed-ten-v1' }, { fingerprint: 'forged' }]) assert.equal((await c.request('/api/preparation', body)).status, 400);
  assert.equal((await c.request('/api/preparation', {}, { headers: { Origin: 'https://example.test' } })).status, 403);
  assert.equal((await c.request('/api/preparation', {}, { headers: { 'X-Recommend-Request': '' } })).status, 403);
  assert.equal((await c.request('/api/preparation', {}, { headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await c.request('/api/preparation', { padding: 'x'.repeat(33000) })).status, 413);
  assert.equal((await c.request('/api/preparation')).status, 404);
  const response = await c.request('/api/preparation', {});
  assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Max-Age=900/);
});

test('missing API key disables only Steam; preparations and existing manual starts remain functional', async t => {
  const f = await fixture(t, { apiKey: '' }), c = f.browser(), p = await prepare(c);
  assert.equal(p.steam_available, false);
  const failed = await c.request('/api/steam/import', { preparation_id: p.preparation_id, account: id });
  assert.equal(failed.status, 503);assert.equal(failed.body.code, 'steam_missing_key');assert.equal(f.calls.length, 0);
  const manual = await c.request('/api/session', {});assert.equal(manual.status, 201);assert.equal(manual.body.limit, 12);
  assert.equal(f.sessions.read(c.credential()).steam_import, undefined);
});

test('13 and 10 game releases send only their pinned AppIDs and discard out-of-scope results', async t => {
  for(const release of loaded.keys()) await t.test(release, async t => {
    const f = await fixture(t, { release }), c = f.browser(), p = await prepare(c), result = await lookup(c, p);
    const sent = JSON.parse(f.calls[0].url.searchParams.get('input_json'));
    assert.deepEqual(sent.appids_filter, p.games.map(g => g.appid));assert.equal(sent.appids_filter.length, release.includes('thirteen') ? 13 : 10);
    assert.equal(sent.steamid, id);assert.equal(sent.include_appinfo, false);assert.equal(sent.include_played_free_games, true);
    assert(result.reference_input.library_snapshot.every(row => p.games.some(game => game.appid === row.appid)));
    assert.deepEqual(result.reference_input.anchors, []);
    if(release.includes('ten'))assert(!result.reference_input.library_snapshot.some(row => row.appid === 588650));
    assert.equal((await c.request('/api/steam/import', { preparation_id: p.preparation_id, account: id, appids: [42] })).status, 400);
    assert.equal(f.calls.length, 1);
  });
});

test('successful API evidence permits selected/edited fields and manual additions without dropping unselected observations', async t => {
  const f = await fixture(t), c = f.browser(), p = await prepare(c), result = await lookup(c, p), draft = draftFrom(result);
  setReferenceSelected(draft, 588650, true);setReferenceSelected(draft, 266510, true);
  const input = referenceInputFromDraft(draft), r = await start(c, p, result, input);
  assert.equal(r.status, 201);assert.equal(r.body.question.kind, 'activity_group');
  const saved = f.sessions.read(c.credential());assert.deepEqual(saved.activity_setup.anchors, [266510, 588650]);
  assert.equal(saved.activity_setup.library_snapshot.length, 3);
  const zero = saved.activity_setup.library_snapshot.find(row => row.appid === 588650);
  assert.deepEqual(zero.source.played, { kind: 'self_report', user_modified: true });assert.equal(zero.steam_observation.playtime_minutes, 0);
  const unselected = saved.activity_setup.library_snapshot.find(row => row.appid === 250900);
  assert.equal(unselected.owned, 'yes');assert.equal(unselected.source.owned.kind, 'steam_api');
  const pilot = await f.sessions.restore(saved);assert(pilot.planner.report().games.every(game => game.status === 'insufficient'));
  assert.deepEqual(pilot.activity.snapshot().group_responses, {});
  assert.equal(f.calls.length, 1);
});

test('session creation refuses forged sources, import IDs, browser/context reuse, missing rows and altered observations', async t => {
  const f = await fixture(t), c = f.browser(), p = await prepare(c), result = await lookup(c, p);
  const noEvidence = await c.request('/api/session', { reference_input: result.reference_input });assert.equal(noEvidence.status, 400);
  const foreign = f.browser();assert.equal((await start(foreign, p, result)).status, 403);
  const another = await prepare(c);assert.equal((await start(c, another, result)).body.code, 'steam_import_mismatch');
  assert.equal((await start(c, p, result, result.reference_input, { import_id: randomUUID() })).body.code, 'steam_import_mismatch');
  assert.equal((await c.request('/api/session', { import_id: result.import_id, reference_input: result.reference_input })).status, 400);
  for(const modify of [input => input.library_snapshot[0].steam_observation.playtime_minutes++, input => input.library_snapshot.pop(),
    input => input.library_snapshot[0].source.owned.user_modified = true, input => input.library_snapshot.push({ ...selfRow(42) })]) {
    const changed = structuredClone(result.reference_input);modify(changed);const response = await start(c, p, result, changed);
    assert.equal(response.status, 400);assert.equal(response.body.code, 'steam_import_mismatch');
  }
  assert.equal(c.credential(), undefined);assert.equal(f.calls.length, 1);
});

test('release changes and expired preparations fail explicitly instead of creating sessions under another catalog', async t => {
  let time = Date.parse('2026-12-01T00:00:00Z');
  const f = await fixture(t, { now: () => time }), c = f.browser(), p = await prepare(c), result = await lookup(c, p);
  const original = f.sessions.preparationRelease.bind(f.sessions);
  f.sessions.preparationRelease = async () => loaded.get('reviewed-ten-v1');
  assert.equal((await start(c, p, result)).body.code, 'preparation_catalog_changed');
  assert.equal((await c.request('/api/steam/import', { preparation_id: p.preparation_id, account: id })).body.code, 'preparation_catalog_changed');
  f.sessions.preparationRelease = original;time += 900000;
  assert.equal((await start(c, p, result)).status, 410);
  assert.equal((await c.request('/api/steam/import', { preparation_id: p.preparation_id, account: id })).status, 410);
  assert.equal(f.calls.length, 1);
  await assert.rejects(f.sessions.create(null, null, { reference_input: { version: 2, anchor_selection: 'enjoyed_played/1', anchors: [], library_snapshot: [] },
    preparationReceipt: loaded.get('reviewed-ten-v1').receipt }), { code: 'preparation_catalog_changed' });
});

test('legacy: all thirteen observed but unselected retain the library and follow the full ordinary twelve-question path', async t => {
  const catalog = loaded.get('reviewed-thirteen-v1');
  const f = await fixture(t, { candidatePolicy: null, fetchImpl: async () => new Response(JSON.stringify(data(catalog.features.games.map((g,i) => ({ appid: g.appid, playtime_forever: i * 100 }))))) });
  const c = f.browser(), p = await prepare(c), result = await lookup(c, p), created = await start(c, p, result);
  assert.equal(created.status, 201);assert.notEqual(created.body.question.kind, 'activity_group');
  const state = f.sessions.read(c.credential());assert.equal(state.activity_setup.library_snapshot.length, 13);assert.deepEqual(state.activity_setup.anchors, []);
  const plain = await f.sessions.create(), a = c.credential(), b = plain.credential;
  let left = created.body, right = plain.view;
  while(left.phase === 'questions') {
    const pa = await f.sessions.restore(f.sessions.read(a)), pb = await f.sessions.restore(f.sessions.read(b));
    assert.deepEqual(pa.planner.plan().next_question, pb.planner.plan().next_question);
    assert.deepEqual(pa.planner.report().games, pb.planner.report().games);assert.equal(left.questions_presented, right.questions_presented);
    assert.notEqual(left.question.kind, 'activity_group');
    const option = left.question.options.find(o => !o.disabled && o.value === 'like') ?? left.question.options.find(o => !o.disabled);
    left = await f.sessions.mutate(a, 'answer', { revision: left.revision, question_id: left.question.id, value: option.value });
    right = await f.sessions.mutate(b, 'answer', { revision: right.revision, question_id: right.question.id, value: option.value });
  }
  assert.equal(left.questions_presented, 12);assert.equal(right.phase, 'results');assert.deepEqual(left.results, right.results);
  assert.equal(f.sessions.read(b).activity_setup, undefined);assert.equal(f.sessions.read(b).steam_import, undefined);assert.equal(f.calls.length, 1);
});

test('legacy: same anchors/responses yield identical B-Choice, Fine paths, raw judgments and card order for manual and Steam inputs', async t => {
  for(const release of loaded.keys()) await t.test(release, async t => {
    const catalog = loaded.get(release), anchors = [250900, 1942280];
    const f = await fixture(t, { release, candidatePolicy: null, fetchImpl: async () => new Response(JSON.stringify(data(catalog.features.games.map((g,i) => ({ appid: g.appid, playtime_forever: (i + 1) * 1000 }))))) });
    const c = f.browser(), p = await prepare(c), result = await lookup(c, p), draft = draftFrom(result);
    anchors.forEach(appid => setReferenceSelected(draft, appid, true));
    const created = await start(c, p, result, referenceInputFromDraft(draft));assert.equal(created.status, 201);
    const manual = await f.sessions.create(null, null, { reference_input: { version: 2, anchor_selection: 'enjoyed_played/1', anchors, library_snapshot: anchors.map(selfRow) } });
    let left = created.body, right = manual.view;assert.equal(left.question.kind, 'activity_group');
    while(left.phase === 'questions') {
      const a = await f.sessions.restore(f.sessions.read(c.credential())), b = await f.sessions.restore(f.sessions.read(manual.credential));
      assert.deepEqual(a.planner.plan().next_question, b.planner.plan().next_question);assert.deepEqual(a.planner.report().games, b.planner.report().games);
      assert.equal(left.questions_presented, right.questions_presented);
      const option = left.question.options.find(o => !o.disabled && (left.question.kind === 'activity_group' ? o.source_appids : o.value === 'like')) ?? left.question.options.find(o => !o.disabled);
      left = await f.sessions.mutate(c.credential(), 'answer', { revision: left.revision, question_id: left.question.id, value: option.value });
      right = await f.sessions.mutate(manual.credential, 'answer', { revision: right.revision, question_id: right.question.id, value: option.value });
    }
    assert.equal(right.phase, 'results');assert.equal(left.questions_presented, right.questions_presented);assert.deepEqual(left.results, right.results);
    assert.deepEqual(left.feedback_games, right.feedback_games);assert.equal(f.calls.length, 1);
  });
});

test('Steam sessions survive expiration and restart/rollback without API calls, retain result IDs and protect evidence/feedback integrity', async t => {
  let time = Date.parse('2026-12-01T00:00:00Z');const f = await fixture(t, { now: () => time }), c = f.browser(), p = await prepare(c), result = await lookup(c, p);
  const draft = draftFrom(result);setReferenceSelected(draft, 250900, true);
  const start_id = randomUUID(), reference_input = referenceInputFromDraft(draft);
  const first = await start(c, p, result, reference_input, { start_id });assert.equal(first.status, 201);
  const again = await start(c, p, result, reference_input, { start_id });assert.deepEqual(again.body, first.body);
  const credential = c.credential(), stored = f.sessions.read(credential), path = join(f.root, stored.id, 'web-state.json');
  const bytes = readFileSync(path, 'utf8');time += 900000;f.imports.cleanup();
  const reboot = new WebSessions({ root: f.root, synthetic: true, now: () => time, defaultReleaseId: 'reviewed-ten-v1', releases: new CachedReleases() });
  assert.deepEqual(await reboot.get(credential), first.body);assert.equal(readFileSync(path, 'utf8'), bytes);assert.equal(f.calls.length, 1);
  let view = await reboot.mutate(credential, 'recommend', { revision: first.body.revision });assert(view.result_id);
  const finalBytes = readFileSync(path, 'utf8'), finalState = JSON.parse(finalBytes);
  finalState.steam_import.import_id = randomUUID();writeFileSync(path, JSON.stringify(finalState));
  await assert.rejects(reboot.get(credential), { code: 'activity_result_changed' });writeFileSync(path, finalBytes);
  assert.equal((await reboot.get(credential)).result_id, view.result_id);assert.equal(readFileSync(path, 'utf8'), finalBytes);
  const completed = await reboot.mutate(credential, 'feedback', { revision: view.revision, submission_id: 'synthetic-steam-feedback', games: [], service: {} });
  assert.equal(completed.phase, 'complete');assert.equal(completed.result_id, view.result_id);
  assert.equal(reboot.read(credential).feedback.result_id, view.result_id);
  const last = new WebSessions({ root: f.root, synthetic: true, now: () => time, releases: new CachedReleases() });
  assert.deepEqual(await last.get(credential), completed);assert.equal(f.calls.length, 1);
  for(const file of readdirSync(join(f.root, stored.id)).filter(name => name.endsWith('.json'))) {
    const text = readFileSync(join(f.root, stored.id, file), 'utf8');
    assert(!text.includes(id));assert(!text.includes(key));assert(!text.includes('steamcommunity.com/id/'));assert(!text.includes('out-of-catalog mock row'));
  }
});

test('failed lookup preserves an existing session and exposes no account/key or upstream error data', async t => {
  const f = await fixture(t, { fetchImpl: async () => { throw Error(`mock upstream ${key} ${id}`); } }), c = f.browser();
  const manual = await c.request('/api/session', {});const credential = c.credential(), state = f.sessions.read(credential);
  const path = join(f.root, state.id, 'web-state.json'), before = readFileSync(path, 'utf8');
  const p = await prepare(c), failure = await c.request('/api/steam/import', { preparation_id: p.preparation_id, account: id });
  assert.equal(failure.body.code, 'steam_network_error');assert.equal(failure.status, 502);
  assert(!JSON.stringify(failure.body).includes(id));assert(!JSON.stringify(failure.body).includes(key));
  assert.equal(c.credential(), credential);assert.deepEqual((await c.request('/api/session')).body, manual.body);assert.equal(readFileSync(path, 'utf8'), before);
});

test('HTTP disconnect aborts upstream work and keeps subsequent manual requests usable', async t => {
  let started, upstreamSignal;const waiting = new Promise(resolve => { started = resolve; });
  const f = await fixture(t, { fetchImpl: async (url, options) => { upstreamSignal = options.signal;started();return new Promise(() => {}); } });
  const c = f.browser(), p = await prepare(c), controller = new AbortController();
  const request = c.request('/api/steam/import', { preparation_id: p.preparation_id, account: id }, { signal: controller.signal });
  await waiting;const rejected = assert.rejects(request, { name: 'AbortError' });controller.abort();await rejected;
  for(let i = 0; i < 30 && !upstreamSignal.aborted; i++)await new Promise(resolve => setTimeout(resolve, 10));
  assert(upstreamSignal.aborted);assert.equal((await c.request('/api/session', {})).status, 201);assert.equal(f.calls.length, 1);
});

test('independent server processes resume Steam history and frozen feedback after preparation loss with zero refetches', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'steam-process-synthetic-')), entry = join(directory, 'server-fixture.mjs');
  const moduleURL = name => new URL('../' + name, import.meta.url).href;
  writeFileSync(entry, `import { WebSessions } from ${JSON.stringify(moduleURL('service.mjs'))};
import { createWebServer } from ${JSON.stringify(moduleURL('server.mjs'))};
import { SteamImports, SteamClient } from ${JSON.stringify(moduleURL('steam-import.mjs'))};
const now = () => Number(process.env.SYNTHETIC_TIME);
const sessions = new WebSessions({root:process.env.SYNTHETIC_ROOT,synthetic:true,now,defaultReleaseId:process.env.SYNTHETIC_RELEASE});
const steamImports = new SteamImports({now,client:new SteamClient({apiKey:process.env.SYNTHETIC_KEY==='1'?'synthetic-key':'',fetchImpl:async()=>{
process.send({upstream:true});return new Response(JSON.stringify({response:{game_count:1,games:[{appid:250900,playtime_forever:10}]}}));}})});
const server=createWebServer({sessions,steamImports,rateLimit:1000});
server.listen(0,'127.0.0.1',()=>process.send({origin:'http://localhost:'+server.address().port}));
process.on('message',message=>{if(message==='stop'){server.closeAllConnections();server.close(()=>process.exit(0));}});
`);
  let child, origin, upstream = 0;
  const stop = async () => {
    if(!child || child.exitCode !== null)return;
    const done = once(child, 'exit');child.send('stop');await done;
  };
  t.after(stop);
  const launch = async (release, time, withKey = false) => {
    child = spawn(process.execPath, [entry], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, STEAM_API_KEY: '', SYNTHETIC_ROOT: directory, SYNTHETIC_RELEASE: release,
        SYNTHETIC_TIME: String(time), SYNTHETIC_KEY: withKey ? '1' : '0' } });
    origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Synthetic server startup timeout')), 15000);
      child.on('message', message => { if(message.upstream)upstream++;if(message.origin){clearTimeout(timer);resolve(message.origin);} });
      child.once('error', error => { clearTimeout(timer);reject(error); });
      child.once('exit', code => { clearTimeout(timer);reject(Error('Synthetic server exited ' + code)); });
    });
  };
  const cookies = new Map(), c = { request: async (path, body) => {
    const response = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin,
      'Content-Type': 'application/json', 'X-Recommend-Request': '1', Cookie: [...cookies].map(([k,v]) => `${k}=${v}`).join('; ') },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    for(const value of response.headers.getSetCookie()){const [pair] = value.split(';'), at = pair.indexOf('=');cookies.set(pair.slice(0,at),pair.slice(at+1));}
    return { status: response.status, body: await response.json() };
  } };
  const time = Date.parse('2026-12-01T00:00:00Z');await launch('reviewed-thirteen-v1', time, true);
  const p = await prepare(c), imported = await lookup(c, p), draft = draftFrom(imported);setReferenceSelected(draft, 250900, true);
  let view = (await start(c, p, imported, referenceInputFromDraft(draft))).body;
  const option = view.question.options.find(o => o.source_appids && !o.disabled);
  view = (await c.request('/api/answers', { revision: view.revision, question_id: view.question.id, value: option.value })).body;
  const statePath = join(directory, view.attempt_id, 'web-state.json'), before = readFileSync(statePath, 'utf8');
  assert.equal(upstream, 1);await stop();await launch('reviewed-ten-v1', time + 20 * 60000);
  assert.deepEqual((await c.request('/api/session')).body, view);assert.equal(readFileSync(statePath, 'utf8'), before);assert.equal(upstream, 1);
  view = (await c.request('/api/recommendations', { revision: view.revision })).body;const resultId = view.result_id;assert(resultId);
  view = (await c.request('/api/feedback', { revision: view.revision, submission_id: 'synthetic-process-steam', games: [], service: {} })).body;
  assert.equal(view.phase, 'complete');assert.equal(view.result_id, resultId);
  const frozen = readFileSync(statePath, 'utf8');await stop();await launch('reviewed-thirteen-v1', time + 21 * 60000);
  assert.deepEqual((await c.request('/api/session')).body, view);assert.equal(readFileSync(statePath, 'utf8'), frozen);assert.equal(upstream, 1);
  await stop();
});
