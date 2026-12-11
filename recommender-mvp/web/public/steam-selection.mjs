import { setReferenceSelected, referenceInputFromDraft } from './reference-selection.mjs';

export const selectedAppids = library => [...library.values()].filter(row => row.selected).map(row => row.appid);
export function useManualSelection(library) {
  const selected = selectedAppids(library);library.clear();
  for (const appid of selected) setReferenceSelected(library, appid, true);
}
export function mergeSteamSelection(library, input, games, selected = selectedAppids(library)) {
  const allowed = new Set(games.map(game => game.appid));library.clear();
  for (const row of input.library_snapshot) library.set(row.appid, { ...structuredClone(row), selected: false });
  for (const appid of selected) if (allowed.has(appid)) setReferenceSelected(library, appid, true);
}
export function orderedSteamGames(games, observations) {
  const rows = new Map(observations.map(row => [row.appid, row]));
  const rank = game => !rows.has(game.appid) ? 2 : rows.get(game.appid).steam_observation.playtime_minutes > 0 ? 0 : 1;
  return games.map((game, index) => ({ game, index })).sort((a, b) => rank(a.game) - rank(b.game) || a.index - b.index).map(row => row.game);
}
const positivePlaytime = row => row.steam_observation?.playtime_status === 'reported'
  && Number.isSafeInteger(row.steam_observation.playtime_minutes) && row.steam_observation.playtime_minutes > 0;
export function steamGameLists(games, observations) {
  const played = new Set(observations.filter(positivePlaytime).map(row => row.appid));
  return { primary: games.filter(game => played.has(game.appid)), additional: games.filter(game => !played.has(game.appid)) };
}
export function steamMessage(error) {
  const messages = {
    steam_missing_key: '지금은 Steam 기록을 가져올 수 없어요. 직접 게임을 선택해 주세요.',
    steam_invalid_account: 'Steam 프로필 주소 또는 SteamID64를 다시 확인해 주세요.',
    steam_profile_unresolved: '이 프로필을 찾지 못했어요. 주소를 확인하거나 직접 선택해 주세요.',
    steam_timeout: '기록을 가져오는 데 시간이 오래 걸려요. 다시 시도하거나 직접 선택해 주세요.',
    steam_import_rate_limited: '잠시 후 다시 가져와 주세요. 지금은 직접 선택할 수 있어요.',
    steam_upstream_rate_limited: 'Steam 조회가 잠시 제한됐어요. 나중에 다시 시도하거나 직접 선택해 주세요.',
    steam_import_busy: '이전 조회를 정리하고 있어요. 잠시 후 다시 시도해 주세요.',
    preparation_expired: '게임 기록을 다시 가져와야 해요. 선택한 게임은 유지했어요.',
    preparation_catalog_changed: '지원 게임 목록이 바뀌었어요. 새 목록을 확인해 주세요.',
    steam_import_mismatch: '기록을 다시 확인해야 해요. 다시 가져오거나 직접 선택해 주세요.',
  };
  const text = messages[error.code] ?? 'Steam 기록을 가져오지 못했어요. 다시 시도하거나 직접 선택해 주세요.';
  return text + (Number.isFinite(error.retryAfter) && error.retryAfter > 0 ? ` 약 ${error.retryAfter}초 후 다시 시도할 수 있어요.` : '');
}
export function steamResultMessage(result) {
  const count = result.reference_input.library_snapshot.filter(positivePlaytime).length;
  if (result.status === 'insufficient_information') return '게임 기록을 확인하기 어려워요. 공개 설정을 확인하거나 아래에서 직접 선택해 주세요.';
  if (!count) return 'Steam에서 플레이 기록이 확인된 지원 게임이 없어요. 재미있게 플레이했던 게임을 직접 선택할 수 있어요.';
  return `Steam에서 플레이 기록이 확인된 게임 ${count}개${result.status === 'partial' ? ' · 일부 정보는 확인하지 못했어요.' : ''}`;
}
const accountKey = input => {
  const text = input.trim().replace(/\/$/, '');
  return /^https:\/\/steamcommunity\.com\/profiles\/(\d+)$/i.exec(text)?.[1] ?? text;
};
export class SteamSelection {
  constructor({ library, request, now = () => Date.now() }) {
    Object.assign(this, { library, request, now, preparation: null, result: null, account: '', accountKey: null,
      phase: 'idle', notice: '', invalid: true, reviewRequired: false, sequence: 0, order: null, fingerprint: null, extrasExpanded: false });
  }
  cancel() {
    this.sequence++;this.controller?.abort();this.controller = null;
    if (['loading', 'preparing'].includes(this.phase)) this.phase = 'idle';
  }
  invalidate(error) {
    this.invalid = true;this.errorCode = error.code;this.notice = steamMessage(error);
    if (['preparation_catalog_changed', 'preparation_expired'].includes(error.code)) this.preparation = null;
  }
  valid() { return !this.invalid && this.result && this.preparation && this.preparation.expires_at > this.now() && !this.reviewRequired; }
  async #prepare(signal, generation) {
    const next = await this.request('/api/preparation', {}, 'POST', { signal });
    if (generation !== this.sequence) return null;
    this.preparation = next;
    this.invalid = true;
    if (this.fingerprint && this.fingerprint !== next.fingerprint) this.reviewRequired = true;
    this.fingerprint = next.fingerprint;
    return next;
  }
  async prepare() {
    if (this.preparation?.expires_at > this.now()) return;
    this.cancel();const generation = this.sequence, controller = this.controller = new AbortController();
    this.phase = 'preparing';this.notice = '';
    try {
      const p = await this.#prepare(controller.signal, generation);
      if (!p) return;
      this.phase = 'idle';if (!p.steam_available) this.notice = steamMessage({ code: 'steam_missing_key' });
    } catch (error) {
      if (generation === this.sequence) { this.phase = 'error';this.notice = steamMessage(error); }
    }
  }
  async lookup(input) {
    this.cancel();const generation = this.sequence, controller = this.controller = new AbortController();
    const key = accountKey(input), changed = this.accountKey !== key;
    const selected = changed ? [] : selectedAppids(this.library);
    if (changed) { this.library.clear();this.extrasExpanded = false; }
    this.account = input.trim();this.accountKey = key;this.invalid = true;this.result = null;
    this.phase = 'loading';this.notice = '';this.errorCode = null;
    try {
      const p = this.preparation?.expires_at > this.now() ? this.preparation : await this.#prepare(controller.signal, generation);
      if (!p || generation !== this.sequence) return false;
      if (!p.steam_available) throw { code: 'steam_missing_key' };
      const result = await this.request('/api/steam/import', { preparation_id: p.preparation_id, account: this.account }, 'POST', { signal: controller.signal });
      if (generation !== this.sequence) return false;
      this.result = result;this.invalid = false;this.phase = 'ready';this.notice = steamResultMessage(result);
      mergeSteamSelection(this.library, result.reference_input, p.games, selected);
      this.order = orderedSteamGames(p.games, result.reference_input.library_snapshot);
      return true;
    } catch (error) {
      if (generation === this.sequence) {
        this.phase = 'error';this.invalidate(error);
        if (error.code === 'preparation_expired') this.preparation = null;
      }
      return false;
    }
  }
  manual() { this.cancel();useManualSelection(this.library);this.result = null;this.invalid = true;this.order = null;this.extrasExpanded = false; }
  body() {
    if (!this.valid()) { this.invalidate({ code: 'preparation_expired' });return null; }
    return { preparation_id: this.preparation.preparation_id, import_id: this.result.import_id, reference_input: referenceInputFromDraft(this.library) };
  }
  clear() { this.cancel();this.account = '';this.accountKey = null;this.preparation = null;this.result = null;this.invalid = true;this.order = null;this.notice = '';this.reviewRequired = false;this.fingerprint = null;this.phase = 'idle';this.extrasExpanded = false; }
}
