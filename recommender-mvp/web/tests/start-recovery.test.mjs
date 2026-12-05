import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSessions } from '../service.mjs';
import { createWebServer, COOKIE } from '../server.mjs';
import { SteamImports, SteamClient } from '../steam-import.mjs';
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'start-recovery-synthetic-')), sessions = new WebSessions({ root, synthetic: true });
  const server = createWebServer({ sessions, creationLimit: 100, steamImports: new SteamImports({ client: new SteamClient({ apiKey: '' }) }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));t.after(() => new Promise(resolve => { server.closeAllConnections();server.close(resolve); }));
  const origin = `http://localhost:${server.address().port}`;
  const browser = () => {
    const cookies = new Map();
    return { cookies, request: async (path, body, extra = {}) => {
      const response = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: origin, 'Content-Type': 'application/json',
        'X-Recommend-Request': '1', Cookie: [...cookies].map(([k,v]) => `${k}=${v}`).join('; '), ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      for(const cookie of response.headers.getSetCookie()){const [part] = cookie.split(';'), i = part.indexOf('=');cookies.set(part.slice(0,i),part.slice(i+1));}
      return { status: response.status, body: await response.json() };
    } };
  };
  return { root, sessions, browser };
}
test('recovery finds the exact click under browser ownership even if the active session cookie refers to an older attempt', async t => {
  const f = await fixture(t), c = f.browser();await c.request('/api/visit', {});
  const old = await c.request('/api/session', { start_id: randomUUID() }), oldCookie = c.cookies.get(COOKIE), start_id = randomUUID();
  const created = await c.request('/api/session', { start_id });const path = join(f.root, created.body.attempt_id, 'web-state.json'), bytes = readFileSync(path, 'utf8');
  c.cookies.set(COOKIE, oldCookie);assert.equal((await c.request('/api/session')).body.attempt_id, old.body.attempt_id);
  const recovered = await c.request('/api/session/recover-start', { start_id });assert.equal(recovered.status, 200);assert.deepEqual(recovered.body, created.body);
  assert.equal((await c.request('/api/session')).body.attempt_id, created.body.attempt_id);assert.equal(readFileSync(path, 'utf8'), bytes);
});
test('recovery cannot create a session, return another click or bypass another browser', async t => {
  const f = await fixture(t), a = f.browser(), b = f.browser(), start_id = randomUUID();
  await a.request('/api/visit', {});const created = await a.request('/api/session', { start_id });await b.request('/api/visit', {});
  assert.equal((await b.request('/api/session/recover-start', { start_id })).status, 404);
  assert.equal((await a.request('/api/session/recover-start', { start_id: randomUUID() })).body.code, 'start_not_found');
  assert.equal((await a.request('/api/session/recover-start', { start_id, import_id: 'forged' })).status, 400);
  assert.equal((await a.request('/api/session/recover-start', { start_id }, { Origin: 'https://evil.test' })).status, 403);
  assert.deepEqual((await a.request('/api/session')).body, created.body);
});
test('recovery requires the original visitor secret and survives service restart without changing frozen results', async t => {
  const f = await fixture(t), c = f.browser(), start_id = randomUUID();
  assert.equal((await c.request('/api/session/recover-start', { start_id })).body.code, 'start_owner_unavailable');
  await c.request('/api/visit', {});const created = await c.request('/api/session', { start_id }), credential = c.cookies.get(COOKIE);
  const state = f.sessions.read(credential), identity = { token: c.cookies.get('rogue_visitor') };
  // Use the actual server-issued visitor cookie; no guessed ownership proof.
  identity.token = [...c.cookies].find(([name]) => name !== COOKIE)?.[1];
  const result = await f.sessions.mutate(credential, 'recommend', { revision: created.body.revision });
  const reboot = new WebSessions({ root: f.root, synthetic: true, defaultReleaseId: 'reviewed-ten-v1' });
  const recovered = await reboot.recoverStart(identity, start_id);assert.deepEqual(recovered.view, result);assert.equal(recovered.credential, credential);
  assert.equal(f.sessions.read(credential).result_id, result.result_id);assert(state.id);
});
