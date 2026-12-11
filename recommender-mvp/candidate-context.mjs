// Candidate membership is independent of preference judgments and explicit activity scope.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const CANDIDATE_POLICY = 'owned-or-enjoyed-reference/1';
export const CANDIDATE_RESULT_CONTRACT = 'web-result-integrity/2';
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function candidateInput(activity) {
  const setup = activity?.setup;
  if (setup?.schema_version === 'activity-discovery/2') return {
    version: 2, library_snapshot: structuredClone(setup.library_snapshot), anchors: [...setup.anchors],
    ...(setup.anchor_selection === undefined ? {} : { anchor_selection: setup.anchor_selection }),
  };
  if (setup) return { version: 1, anchors: structuredClone(setup.anchors) };
  return { version: 2, library_snapshot: [], anchors: [] };
}

export function createCandidateContext(pilot, policy = CANDIDATE_POLICY) {
  if (policy !== CANDIDATE_POLICY || !pilot.release) throw new Error('Unsupported candidate policy or missing release');
  // The caller has already normalized input and verified any Steam evidence.
  const input = candidateInput(pilot.activity);
  const rows = input.version === 2 ? input.library_snapshot : input.anchors;
  const byAppid = new Map(rows.map(row => [row.appid, row]));
  const enjoyed = new Set(input.anchor_selection === 'enjoyed_played/1' ? input.anchors : []);
  const excluded = [], candidate_appids = [];
  for (const game of pilot.input.bank.metadata.games) {
    const row = byAppid.get(game.appid), reasons = [];
    if (row?.owned === 'yes') reasons.push({ kind: 'owned_confirmed', field: 'owned', value: 'yes',
      source: input.version === 2 ? structuredClone(row.source.owned) : { kind: row.source, user_modified: false } });
    if (enjoyed.has(game.appid)) reasons.push({ kind: 'enjoyed_reference', contract: 'enjoyed_played/1',
      source: { kind: 'explicit_reference_selection' } });
    if (reasons.length) excluded.push({ appid: game.appid, reasons });
    else candidate_appids.push(game.appid);
  }
  return { schema_version: 'candidate-context/1', policy_id: policy, policy_version: 1,
    catalog_release: structuredClone(pilot.release), reference_input_sha256: fingerprint(input),
    candidate_appids, excluded_appids: excluded.map(row => row.appid), excluded };
}

export function validateCandidateContext(saved, pilot) {
  if (!isDeepStrictEqual(saved, createCandidateContext(pilot)))
    throw Object.assign(new Error('저장 당시의 신규 추천 후보를 확인할 수 없습니다. 기존 기록은 보존됩니다.'), { code: 'candidate_context_changed' });
}

export function candidateAppids(pilot, activityAppids) {
  const candidates = pilot.candidateContext?.candidate_appids ?? pilot.input.bank.metadata.games.map(game => game.appid);
  if (activityAppids === undefined) return [...candidates];
  const visible = new Set(activityAppids);
  return candidates.filter(appid => visible.has(appid));
}

export function applyCandidateScope(pilot, activityAppids) {
  // A full-catalog new attempt keeps the legacy no-setter path, including its budget semantics.
  if (activityAppids !== undefined || pilot.candidateContext?.excluded_appids.length)
    pilot.planner.setQuestionScope(candidateAppids(pilot, activityAppids));
}
