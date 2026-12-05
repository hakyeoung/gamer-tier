// Reuse one explicitly associated development observation for question selection.
// This is not a response importer or a recommendation-engine input.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const documentPath = 'experiments/spatial-shadow-2026-11-14/user-evaluation.json';
const sourcePath = 'experiments/spatial-shadow-2026-11-14/request.source.txt';

export function loadPreplayEvaluations(session) {
  // The historical observation belongs to this user, never to synthetic,
  // historical, unattributed or other current-user sessions. Profile revisions
  // do not turn the old observation into a new answer.
  if (session.responseProfile?.kind !== 'current_user' || session.responseProfile.id !== 'current-user-reported') return [];
  const record = JSON.parse(readFileSync(new URL(documentPath, import.meta.url), 'utf8'));
  const game = record.game;
  if (record.schema_version !== 'development-evaluation-observation/1' || record.recommendation_input !== false ||
      record.independent_final_test_eligible !== false || record.source?.kind !== 'direct_user_report' ||
      createHash('sha256').update(readFileSync(new URL(sourcePath, import.meta.url))).digest('hex') !== record.source.sha256 ||
      !Number.isSafeInteger(record.record_version) || game?.played !== false ||
      game.worth_trying?.evaluation_target !== 'preplay_trial_intention' ||
      !['negative', 'positive', 'unknown'].includes(game.worth_trying.user_verdict)) {
    throw new Error('Invalid stored preplay evaluation/source; no preference is inferred');
  }
  if (!session.bank.metadata.games.some(row => row.appid === game.appid)) return [];
  return [{ appid: game.appid, usage: 'question_selection_only',
    document: `recommender-mvp/${documentPath}`, source_document: `recommender-mvp/${sourcePath}`,
    record_version: record.record_version, recorded_on: record.recorded_on,
    source: structuredClone(record.source), evaluation: structuredClone(game),
    converted_to_response: false, independent_discovery_evaluation: false }];
}

export function preplayDecline(evaluations, appid) {
  return evaluations.find(row => row.appid === appid && row.evaluation.played === false &&
    row.evaluation.worth_trying.evaluation_target === 'preplay_trial_intention' &&
    row.evaluation.worth_trying.user_verdict === 'negative') ?? null;
}
