// Public-record input automation only. Never supplies preferences to the engine.
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { normalizeReferenceInput } from '../reference-input.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const uint32 = value => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff;
const uuid = value => typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const messages = {
  steam_invalid_account: 'SteamID64 또는 지원하는 Steam 프로필 주소를 확인해 주세요.',
  steam_missing_key: 'Steam 조회가 설정되지 않았습니다. 게임을 직접 선택해 시작할 수 있습니다.',
  steam_profile_unresolved: '이 사용자 지정 프로필을 확인하지 못했습니다.',
  steam_upstream_auth: 'Steam 조회 권한을 확인하지 못했습니다.',
  steam_upstream_rate_limited: 'Steam 조회가 제한되었습니다. 나중에 다시 시도해 주세요.',
  steam_upstream_unavailable: 'Steam 조회 서비스를 사용할 수 없습니다.',
  steam_network_error: 'Steam에 연결하지 못했습니다.',
  steam_timeout: 'Steam 조회 시간이 초과되었습니다.',
  steam_cancelled: 'Steam 조회가 취소되었습니다.',
  steam_redirect_rejected: '예상하지 못한 Steam 응답을 거절했습니다.',
  steam_invalid_json: 'Steam 응답을 해석하지 못했습니다.',
  steam_invalid_response: 'Steam 응답 형식을 확인하지 못했습니다.',
  steam_response_too_large: 'Steam 응답이 허용된 크기를 초과했습니다.',
  preparation_expired: '준비 정보가 없거나 만료되었습니다. 새로 준비해 주세요.',
  preparation_owner_mismatch: '이 브라우저의 준비 정보를 확인할 수 없습니다.',
  preparation_catalog_changed: '준비 이후 카탈로그가 변경되었습니다. 새로 준비해 주세요.',
  steam_import_mismatch: '조회 증거가 일치하지 않습니다. 다시 조회하거나 직접 입력해 주세요.',
  steam_import_busy: '이 브라우저에서 Steam 조회가 이미 진행 중입니다.',
  steam_import_rate_limited: '조회 요청이 많습니다. 잠시 후 다시 시도해 주세요.',
};
export class SteamImportError extends Error {
  constructor(code, status = 502) { super(messages[code]); this.name = 'SteamImportError'; this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new SteamImportError(code, status); };
function steamID(value) {
  if (typeof value !== 'string' || !/^\d{17}$/.test(value)) fail('steam_invalid_account', 400);
  const id = BigInt(value);
  // Public universe, individual account, desktop instance, nonzero account ID.
  if (id >> 56n !== 1n || (id >> 52n & 15n) !== 1n || (id >> 32n & 0xfffffn) !== 1n || (id & 0xffffffffn) === 0n)
    fail('steam_invalid_account', 400);
  return value;
}
export function parseSteamAccount(input) {
  if (typeof input !== 'string' || input.length > 256) fail('steam_invalid_account', 400);
  const text = input.trim();
  if (/^\d+$/.test(text)) return { steamid: steamID(text) };
  // Validate raw syntax too: URL() would silently normalize ports, dot paths and credentials.
  const match = /^https:\/\/steamcommunity\.com\/(profiles|id)\/([A-Za-z0-9_-]+)\/?$/i.exec(text);
  if (!match) fail('steam_invalid_account', 400);
  if (match[1] === 'profiles') return { steamid: steamID(match[2]) };
  if (match[1] !== 'id' || match[2].length > 64) fail('steam_invalid_account', 400);
  return { vanity: match[2] };
}

// A finite race is required even when a fetch implementation ignores AbortSignal.
async function bounded(operation, parent, timeoutMs) {
  const controller = new AbortController();
  const abort = () => controller.abort(parent.reason instanceof SteamImportError ? parent.reason : new SteamImportError('steam_cancelled', 499));
  parent?.addEventListener('abort', abort, { once: true });
  if (parent?.aborted) abort();
  const timer = setTimeout(() => controller.abort(new SteamImportError('steam_timeout', 504)), timeoutMs);
  let rejectAbort;
  const cancelled = new Promise((resolve, reject) => { rejectAbort = () => reject(controller.signal.reason); controller.signal.addEventListener('abort', rejectAbort, { once: true }); });
  try {
    if (controller.signal.aborted) throw controller.signal.reason;
    return await Promise.race([operation(controller.signal), cancelled]);
  } finally {
    clearTimeout(timer); parent?.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', rejectAbort); controller.abort();
  }
}

export class SteamClient {
  #key; #fetch;
  constructor({ apiKey = process.env.STEAM_API_KEY, fetchImpl = globalThis.fetch, requestTimeoutMs = 8000,
    totalTimeoutMs = 16000, maxResponseBytes = 131072 } = {}) {
    this.#key = typeof apiKey === 'string' ? apiKey.trim() : '';
    this.#fetch = fetchImpl; this.requestTimeoutMs = requestTimeoutMs; this.totalTimeoutMs = totalTimeoutMs;
    this.maxResponseBytes = maxResponseBytes;
  }
  get available() { return Boolean(this.#key); }
  async #request(path, params, parent) {
    return bounded(async signal => {
      const url = new URL(path, 'https://api.steampowered.com');
      url.search = new URLSearchParams({ key: this.#key, format: 'json', ...params }).toString();
      let response, reader;
      const cancel = () => { void reader?.cancel().catch(() => {}); };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        response = await this.#fetch(url, { method: 'GET', redirect: 'error', headers: { Accept: 'application/json' }, signal });
        if (signal.aborted) throw signal.reason;
        if (response.redirected || response.status >= 300 && response.status < 400) fail('steam_redirect_rejected');
        if ([401, 403].includes(response.status)) fail('steam_upstream_auth');
        if (response.status === 429) fail('steam_upstream_rate_limited', 503);
        if (response.status !== 200) fail('steam_upstream_unavailable');
        if (Number(response.headers.get('content-length')) > this.maxResponseBytes) fail('steam_response_too_large');
        reader = response.body?.getReader();
        const chunks = []; let size = 0;
        if (reader) for (;;) {
          const { done, value } = await reader.read(); if (done) break;
          size += value.byteLength; if (size > this.maxResponseBytes) fail('steam_response_too_large');
          chunks.push(Buffer.from(value));
        }
        if (signal.aborted) throw signal.reason;
        try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { fail('steam_invalid_json'); }
      } catch (error) {
        // Do not retain a fetch exception/cause: it may contain key/account/URL data.
        if (signal.aborted) throw signal.reason;
        if (error instanceof SteamImportError) throw error;
        fail('steam_network_error');
      } finally {
        signal.removeEventListener('abort', cancel);
        if (reader) { void reader.cancel().catch(() => {}); }
        else { void response?.body?.cancel().catch(() => {}); }
      }
    }, parent, this.requestTimeoutMs);
  }
  async lookup(account, appids, { signal } = {}) {
    const parsed = parseSteamAccount(account);
    if (!this.available) fail('steam_missing_key', 503);
    if (!Array.isArray(appids) || !appids.length || appids.length > 100 || new Set(appids).size !== appids.length || !appids.every(id => uint32(id) && id > 0))
      fail('steam_invalid_response', 400);
    return bounded(async totalSignal => {
      let steamid = parsed.steamid;
      if (!steamid) {
        const payload = await this.#request('/ISteamUser/ResolveVanityURL/v1/', { vanityurl: parsed.vanity, url_type: '1' }, totalSignal);
        if (!object(payload?.response) || !Number.isSafeInteger(payload.response.success)) fail('steam_invalid_response');
        if (payload.response.success !== 1) fail('steam_profile_unresolved', 422);
        try { steamid = steamID(payload.response.steamid); } catch { fail('steam_invalid_response'); }
      }
      // Service-interface arguments, including the array, travel in one JSON value.
      return this.#request('/IPlayerService/GetOwnedGames/v1/', { input_json: JSON.stringify({ steamid,
        include_appinfo: false, include_played_free_games: true, appids_filter: appids }) }, totalSignal);
    }, signal, this.totalTimeoutMs);
  }
}

function observationRow(appid, minutes, timeStatus, at) {
  return { appid, owned: 'yes', played: minutes !== null && minutes > 0 ? 'yes' : 'unknown',
    source: { owned: { kind: 'steam_api', user_modified: false }, played: { kind: 'steam_playtime_inference', user_modified: false } },
    steam_observation: { owned_listed: true, playtime_minutes: minutes, playtime_status: timeStatus, observed_at: at } };
}
export function normalizeSteamGames(payload, appids, at) {
  if (!object(payload) || payload.response !== undefined && !object(payload.response)) fail('steam_invalid_response');
  if (payload.response === undefined && Object.keys(payload).length) fail('steam_invalid_response');
  const response = payload.response ?? {}, warnings = new Set();
  if (response.games === undefined) return { status: response.game_count === 0 ? 'no_supported_games' : 'insufficient_information', observations: [], warnings: [] };
  if (!Array.isArray(response.games) || response.games.length > 500) fail('steam_invalid_response');
  if (!uint32(response.game_count)) warnings.add('game_count_unconfirmed');
  const allowed = new Set(appids), rows = new Map(), seen = new Set();
  for (const game of response.games) {
    if (!object(game) || !uint32(game.appid) || game.appid === 0) { warnings.add('invalid_row'); continue; }
    if (!allowed.has(game.appid)) continue;
    if (seen.has(game.appid)) { rows.delete(game.appid); warnings.add('duplicate_appid'); continue; }
    seen.add(game.appid);
    const valid = uint32(game.playtime_forever), missing = game.playtime_forever === undefined;
    if (!valid && !missing) warnings.add('invalid_playtime');
    if (missing) warnings.add('missing_playtime');
    rows.set(game.appid, observationRow(game.appid, valid ? game.playtime_forever : null, valid ? 'reported' : missing ? 'missing' : 'invalid', at));
  }
  const observations = [...rows.values()].sort((a, b) => a.appid - b.appid);
  return { status: warnings.size ? 'partial' : observations.length ? 'observed' : 'no_supported_games', observations, warnings: [...warnings].sort() };
}

// The durable form is account-free. Validate it again on replay, with no API calls.
export function trustedSteamObservations(snapshot, receipt, games) {
  if (!only(snapshot, ['schema_version', 'import_id', 'catalog_release', 'observed_at', 'observations']) || snapshot.schema_version !== 'steam-import-snapshot/1' ||
      !uuid(snapshot.import_id) || !isDeepStrictEqual(snapshot.catalog_release, receipt) || typeof snapshot.observed_at !== 'string' ||
      !Number.isFinite(Date.parse(snapshot.observed_at)) || !Array.isArray(snapshot.observations) || snapshot.observations.length > games.length)
    fail('steam_import_mismatch', 400);
  const allowed = new Set(games.map(g => g.appid)), trusted = new Map();
  for (const row of snapshot.observations) {
    const obs = row?.steam_observation;
    if (!allowed.has(row?.appid) || trusted.has(row.appid) || !object(obs) ||
        !(obs.playtime_status === 'reported' ? uint32(obs.playtime_minutes) : ['missing', 'invalid'].includes(obs.playtime_status) && obs.playtime_minutes === null) ||
        !isDeepStrictEqual(row, observationRow(row.appid, obs.playtime_minutes, obs.playtime_status, snapshot.observed_at)))
      fail('steam_import_mismatch', 400);
    trusted.set(row.appid, structuredClone(row));
  }
  return trusted;
}
export function validateSteamReference(input, snapshot, receipt, games) {
  const trustedObservations = trustedSteamObservations(snapshot, receipt, games);
  let normalized;
  try { normalized = normalizeReferenceInput(input, games, { trustedObservations }); }
  catch { fail('steam_import_mismatch', 400); }
  if (normalized.anchor_selection !== 'enjoyed_played/1') fail('steam_import_mismatch', 400);
  for (const [appid, original] of trustedObservations) {
    const row = normalized.library_snapshot.find(row => row.appid === appid);
    if (!row || !isDeepStrictEqual(row.steam_observation, original.steam_observation)) fail('steam_import_mismatch', 400);
    for (const field of ['owned', 'played']) {
      if (isDeepStrictEqual(row.source[field], original.source[field]) && row[field] === original[field]) continue;
      if (row.source[field].kind !== 'self_report' || row.source[field].user_modified !== true) fail('steam_import_mismatch', 400);
    }
  }
  return { referenceInput: normalized, trustedObservations };
}

export class SteamImports {
  #owners = new Map(); #preparations = new Map(); #global = []; #active = 0;
  constructor({ client = new SteamClient(), now = () => Date.now(), ttlMs = 15 * 60000, minIntervalMs = 5000,
    windowMs = 10 * 60000, perBrowser = 5, globalLimit = 50, maxConcurrent = 8, maxContexts = 1000 } = {}) {
    Object.assign(this, { client, now, ttlMs, minIntervalMs, windowMs, perBrowser, globalLimit, maxConcurrent, maxContexts });
  }
  cleanup() {
    const time = this.now();
    for (const [id, context] of this.#preparations) if (context.expires_at <= time) {
      context.active?.abort(new SteamImportError('preparation_expired', 410)); this.#preparations.delete(id);
    }
    for (const [id, owner] of this.#owners) if (owner.expires_at <= time && !owner.active) this.#owners.delete(id);
    this.#global = this.#global.filter(at => at > time - this.windowMs);
  }
  prepare(token, release) {
    this.cleanup();
    let key = typeof token === 'string' && /^[\w-]{43}$/.test(token) ? hash(token) : null, owner = this.#owners.get(key);
    if (this.#preparations.size >= this.maxContexts || !owner && this.#owners.size >= this.maxContexts) fail('steam_import_rate_limited', 429);
    if (!owner) {
      token = randomBytes(32).toString('base64url'); key = hash(token);
      owner = { attempts: [], expires_at: 0 }; this.#owners.set(key, owner);
    }
    const created_at = this.now(), preparation_id = randomUUID(), expires_at = created_at + this.ttlMs;
    owner.expires_at = created_at + Math.max(this.ttlMs, this.windowMs);
    const context = { owner: key, receipt: structuredClone(release.receipt), games: release.features.games.map(({ appid, name }) => ({ appid, name })), created_at, expires_at };
    this.#preparations.set(preparation_id, context);
    return { token, view: { preparation_id, release_id: release.receipt.id, fingerprint: release.receipt.manifest_sha256,
      created_at, expires_at, steam_available: this.client.available, games: structuredClone(context.games) } };
  }
  #context(token, id, receipt) {
    this.cleanup(); const context = this.#preparations.get(id);
    if (!context) fail('preparation_expired', 410);
    if (typeof token !== 'string' || context.owner !== hash(token)) fail('preparation_owner_mismatch', 403);
    if (!isDeepStrictEqual(context.receipt, receipt)) fail('preparation_catalog_changed', 409);
    return context;
  }
  async import(token, id, account, receipt, { signal } = {}) {
    const context = this.#context(token, id, receipt), owner = this.#owners.get(context.owner), time = this.now();
    if (owner.active) fail('steam_import_busy', 409);
    // A new account/retry replaces this context's evidence, even if it fails.
    delete context.snapshot;
    parseSteamAccount(account);
    if (!this.client.available) fail('steam_missing_key', 503);
    owner.attempts = owner.attempts.filter(at => at > time - this.windowMs);
    if (owner.last !== undefined && time - owner.last < this.minIntervalMs || owner.attempts.length >= this.perBrowser ||
        this.#global.length >= this.globalLimit || this.#active >= this.maxConcurrent) fail('steam_import_rate_limited', 429);
    owner.last = time; owner.attempts.push(time); this.#global.push(time);
    const controller = new AbortController(), abort = () => controller.abort(new SteamImportError('steam_cancelled', 499));
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    const timer = setTimeout(() => controller.abort(new SteamImportError('preparation_expired', 410)), Math.max(1, context.expires_at - time));
    owner.active = context.active = controller; this.#active++;
    try {
      const payload = await this.client.lookup(account, context.games.map(g => g.appid), { signal: controller.signal });
      if (controller.signal.aborted) throw controller.signal.reason;
      this.#context(token, id, receipt);
      const observed_at = new Date(this.now()).toISOString(), result = normalizeSteamGames(payload, context.games.map(g => g.appid), observed_at);
      context.snapshot = { schema_version: 'steam-import-snapshot/1', import_id: randomUUID(), catalog_release: structuredClone(receipt), observed_at,
        observations: result.observations };
      return { status: result.status, import_id: context.snapshot.import_id, preparation_id: id, expires_at: context.expires_at, observed_at,
        warnings: result.warnings, reference_input: { version: 2, anchor_selection: 'enjoyed_played/1', anchors: [], library_snapshot: structuredClone(result.observations) } };
    } finally {
      clearTimeout(timer); signal?.removeEventListener('abort', abort);
      owner.active = context.active = null; this.#active--;
    }
  }
  evidence(token, id, importId, receipt, input) {
    const context = this.#context(token, id, receipt);
    if (context.active) fail('steam_import_busy', 409);
    if (importId === undefined) return { referenceInput: input };
    if (!uuid(importId) || context.snapshot?.import_id !== importId) fail('steam_import_mismatch', 400);
    const snapshot = structuredClone(context.snapshot);
    return { ...validateSteamReference(input, snapshot, receipt, context.games), snapshot };
  }
  dispose() {
    for (const owner of this.#owners.values()) owner.active?.abort(new SteamImportError('steam_cancelled', 499));
    this.#preparations.clear(); this.#owners.clear();
  }
}
