import { isDeepStrictEqual } from 'node:util';

const states = new Set(['yes', 'no', 'unknown']);
const kinds = new Set(['self_report', 'steam_api', 'steam_playtime_inference']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
function check(condition) {
  if (!condition) throw Object.assign(new Error('게임별 보유·플레이 정보와 참고 선택을 확인해 주세요.'), { code: 'invalid_activity_anchors' });
}

// trustedObservations belongs to the server-side importer/replay, never to a request body.
export function normalizeReferenceInput(input, games, { trustedObservations = new Map() } = {}) {
  check(only(input, ['version', 'library_snapshot', 'anchors', 'anchor_selection']) && input.version === 2 &&
    (input.anchor_selection === undefined || input.anchor_selection === 'enjoyed_played/1') &&
    Array.isArray(input.library_snapshot) && input.library_snapshot.length <= games.length &&
    Array.isArray(input.anchors) && input.anchors.length <= games.length);
  const allowed = new Set(games.map(game => game.appid)), seen = new Set();
  const library = input.library_snapshot.map(row => {
    check(only(row, ['appid', 'owned', 'played', 'source', 'steam_observation']) && allowed.has(row.appid) &&
      Number.isSafeInteger(row.appid) && !seen.has(row.appid) && states.has(row.owned) && states.has(row.played) &&
      only(row.source, ['owned', 'played']));
    seen.add(row.appid);
    for (const field of ['owned', 'played']) {
      const source = row.source[field];
      check(only(source, ['kind', 'user_modified']) && kinds.has(source.kind) && typeof source.user_modified === 'boolean');
      if (source.kind !== 'self_report') {
        check(field === 'owned' ? source.kind === 'steam_api' : source.kind === 'steam_playtime_inference');
        const trusted = trustedObservations.get(row.appid);
        check(trusted && isDeepStrictEqual(trusted.source[field], source) && trusted[field] === row[field]);
      }
    }
    if (row.steam_observation !== undefined) {
      check(isDeepStrictEqual(trustedObservations.get(row.appid)?.steam_observation, row.steam_observation));
    }
    return { appid: row.appid, owned: row.owned, played: row.played,
      source: {
        owned: { kind: row.source.owned.kind, user_modified: row.source.owned.user_modified },
        played: { kind: row.source.played.kind, user_modified: row.source.played.user_modified },
      },
      ...(row.steam_observation === undefined ? {} : { steam_observation: structuredClone(row.steam_observation) }) };
  }).sort((a, b) => a.appid - b.appid);
  const anchors = [...input.anchors];
  check(new Set(anchors).size === anchors.length);
  for (const appid of anchors) {
    const row = library.find(game => game.appid === appid);
    check(Number.isSafeInteger(appid) && row && (row.owned === 'yes' || row.played === 'yes') &&
      (input.anchor_selection === undefined || row.played === 'yes'));
  }
  return { version: 2, library_snapshot: library, anchors: anchors.sort((a, b) => a - b),
    ...(input.anchor_selection === undefined ? {} : { anchor_selection: input.anchor_selection }) };
}
