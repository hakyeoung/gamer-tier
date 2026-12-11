// Presentation only. Never adds/removes evidence or changes recommendation input.
import { readFileSync } from 'node:fs';

let cachedData;
const explanationData = () => cachedData ??= JSON.parse(readFileSync(new URL('./concern-explanations.json', import.meta.url), 'utf8'));

export function concernExplanation(appid, evidence) {
  if (evidence?.kind !== 'objective_feature_preference_link' || evidence.response !== 'avoid' ||
      evidence.source_status !== 'confirmed') return null;
  const data = explanationData();
  if (data.schema_version !== 'concern-explanations/1' || data.presentation_only !== true) return null;
  const entry = data.entries.find(row => row.appid === appid && row.question_id === evidence.question_id &&
    row.facet_id === evidence.facet_id && row.scope === evidence.scope_or_note &&
    evidence.feature_dimensions?.some(d => d.dimension === 'D5' && d.status === 'confirmed') &&
    evidence.sources?.some(source => Object.entries(row.feature_source).every(([key, value]) => source[key] === value)));
  return entry ? structuredClone(entry) : null;
}

export function discoveryConcernExplanation(appid, group) {
  // A grouped concern with another scope/claim must retain its original text.
  return group.role === 'concern' && group.confirmation === 'confirmed' && group.claims.length === 1
    ? concernExplanation(appid, group.claims[0].evidence) : null;
}

export const concernExplanationDetails = game => game.concerns
  .map(row => concernExplanation(game.appid, row)).filter(Boolean);
