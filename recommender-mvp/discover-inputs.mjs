import { loadFlowInputs } from './experiments/candidate-flow-2026-11-14/inputs.mjs';
import { loadReviewedFeatureSet } from './reviewed-features.mjs';

// Normal discovery uses reviewed objective facts and the existing recovered answers.
// The old experiment loader stays unchanged for historical replay only.
export async function loadDiscoverInputs({ answersPath = new URL(
  './experiments/noita-d1d2-audit-2026-11-14/responses.recovered.development.json', import.meta.url),
  featureSet = 'reviewed' } = {}) {
  const inputs = await loadFlowInputs({ answersPath });
  return { ...inputs, ...loadReviewedFeatureSet(inputs.input.bank, { featureSet }) };
}
