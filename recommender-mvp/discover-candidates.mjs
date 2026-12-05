// Interactive reuse of the four pinned research candidates. No evaluation labels.
import { readFileSync } from 'node:fs';
import { createCandidateRuntime, read } from './experiments/post-2023-discovery-2026-11-15/run.mjs';
import { combineIsolatedDevelopmentExperiments, loadIsolatedDevelopmentExperiment } from './development-catalog.mjs';
import { createDevelopmentSession } from './development-session.mjs';
import { createHash } from 'node:crypto';
import { exportResponseProfile } from './response-profile.mjs';
import { isDeepStrictEqual } from 'node:util';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const researchRoot = new URL('./experiments/post-2023-discovery-2026-11-15/', import.meta.url);
const reviewDocument = 'recommender-mvp/experiments/candidate-d1-mapping-review-2026-11-15/';
const reviewRoot = new URL('../' + reviewDocument, import.meta.url);

// Append a reviewed binding to the existing bundled question. Frozen research
// packets and their historical runtime remain usable without this overlay.
async function reviewedControlInput(runtime, manifest) {
  const entry = manifest.games.find(row => row.appid === runtime.experiment.appid);
  if (!entry) return { input: runtime.input, review: null };
  if (entry.document !== `${entry.appid}.mapping.v2.json` || entry.question_version !== 'core-experience/1')
    throw new Error('Invalid reviewed control mapping document/version');
  const docs = runtime.candidate.documents;
  const featureBytes = readFileSync(new URL(docs.features, researchRoot));
  const sourceBytes = readFileSync(new URL(docs.mapping, researchRoot));
  const mappingBytes = readFileSync(new URL(entry.document, reviewRoot));
  if (hash(featureBytes) !== entry.feature_sha256 || hash(sourceBytes) !== entry.source_mapping_sha256 ||
      hash(mappingBytes) !== entry.sha256) throw new Error('Reviewed control mapping source/hash mismatch');
  const original = JSON.parse(sourceBytes), reviewed = JSON.parse(mappingBytes);
  if (!isDeepStrictEqual({ ...reviewed, reviews: reviewed.reviews?.slice(0, -1) }, original) ||
      reviewed.reviews.length !== original.reviews.length + 1 ||
      reviewed.reviews.at(-1).target.kind !== 'core_experience')
    throw new Error('Reviewed control mapping must preserve every original review and append only a core binding');
  const input = await loadIsolatedDevelopmentExperiment({ experiment: runtime.experiment,
    featureBytes, mappingBytes, baseFeatures: runtime.base.features,
    featureDocument: 'recommender-mvp/experiments/post-2023-discovery-2026-11-15/' + docs.features,
    mappingDocument: reviewDocument + entry.document });
  const withoutReviewLocations = bank => JSON.parse(JSON.stringify(bank,
    (key, value) => key === 'mapping_reference' ? undefined : value));
  if (!isDeepStrictEqual(withoutReviewLocations(input.bank), withoutReviewLocations(runtime.input.bank)))
    throw new Error('Core binding must not change general-preference question mappings');
  return { input, review: { document: reviewDocument + entry.document, sha256: entry.sha256,
    source_mapping: 'recommender-mvp/experiments/post-2023-discovery-2026-11-15/' + docs.mapping,
    source_mapping_sha256: entry.source_mapping_sha256, question_version: entry.question_version } };
}

export async function loadPost2023FlowInputs({ answersPath = null, mappingSet = 'reviewed' } = {}) {
  if (!['original', 'reviewed'].includes(mappingSet)) throw new Error('Unknown candidate mapping set');
  const candidates = read('candidates.json').candidates, runtimes = [];
  for (const candidate of candidates) runtimes.push(await createCandidateRuntime(candidate.appid));
  const first = runtimes[0], base = first.base;
  const groupOptions = {
    id: 'post-2023-discovery-2026-11-15/interactive-four',
    authorizationReference: 'user-request:new-candidate-full-flow-test', baseFeatures: base.features,
  };
  const originalInput = combineIsolatedDevelopmentExperiments(runtimes.map(r => r.input), groupOptions);
  let selected = runtimes.map(r => ({ input: r.input, review: null }));
  if (mappingSet === 'reviewed') {
    const manifest = JSON.parse(readFileSync(new URL('mapping-manifest.json', reviewRoot), 'utf8'));
    if (manifest.schema_version !== 'candidate-core-control-mapping/1' ||
        new Set(manifest.games.map(g => g.appid)).size !== manifest.games.length ||
        manifest.games.some(g => !candidates.some(c => c.appid === g.appid)))
      throw new Error('Invalid candidate control mapping manifest');
    selected = await Promise.all(runtimes.map(r => reviewedControlInput(r, manifest)));
  }
  const input = mappingSet === 'original' ? originalInput
    : combineIsolatedDevelopmentExperiments(selected.map(r => r.input), groupOptions);
  const answerBytes = answersPath ? readFileSync(answersPath) : null;
  let envelope = answerBytes ? JSON.parse(answerBytes.toString('utf8').replace(/^\uFEFF/, ''))
    : { schema_version: 'development-response/1', input_sha256: input.input.input_sha256,
      response_profile: structuredClone(base.envelope.response_profile) };
  let responseInputReuse = null;
  // Validate the original 10+1 or 10+4 input before rebinding its unchanged
  // profile. Both versions present the identical questions and objective facts.
  try {
    if (envelope.input_sha256 !== input.input.input_sha256) {
      const source = [originalInput, ...runtimes.map(r => r.input)]
        .find(candidate => candidate.input.input_sha256 === envelope.input_sha256);
      if (!source) throw new Error('Unrecognized source input');
      const checked = createDevelopmentSession(source, envelope);
      const storedProfile = exportResponseProfile(checked);
      if (!isDeepStrictEqual(storedProfile, envelope.response_profile)) throw new Error('Source profile requires normalization; explicit provenance/history required for reuse');
      responseInputReuse = { source_document: String(answersPath), source_input_sha256: envelope.input_sha256,
        source_envelope_sha256: createHash('sha256').update(answerBytes).digest('hex'),
        target_input_sha256: input.input.input_sha256, profile_modified: false, official_profile_merged: false };
      envelope = { ...envelope, input_sha256: input.input.input_sha256, response_profile: storedProfile };
    }
    createDevelopmentSession(input, envelope);
  }
  catch (error) { throw new Error(`신규 후보 입력에 결합된 유효한 분기 응답이 필요합니다. 다른 실험/기본 프로필은 자동 병합하지 않습니다. ${error.message}`); }
  return { input, envelope, responseInputReuse, visibleAppids: candidates.map(c => c.appid), featureInput: {
    ...structuredClone(base.featureInput), isolated_sources: runtimes.map((r, index) => ({ appid: r.experiment.appid,
      input_sha256: selected[index].input.input.input_sha256,
      documents: structuredClone(r.candidate.documents),
      ...(selected[index].review ? { control_mapping_review: selected[index].review } : {}) })),
    holdout_overlap: 'not_checked', independent_performance_evaluation: false },
  spatialInputs: {
    features: { ...structuredClone(base.spatialInputs.features),
      sources: [...base.spatialInputs.features.sources, ...runtimes.flatMap(r => read(r.candidate.documents['spatial-features']).sources)],
      games: [...base.spatialInputs.features.games, ...runtimes.flatMap(r => read(r.candidate.documents['spatial-features']).games)] },
    scopes: { ...structuredClone(base.spatialInputs.scopes), scopes: [...base.spatialInputs.scopes.scopes,
      ...runtimes.flatMap(r => read(r.candidate.documents['spatial-scopes']).scopes)] }, interview: structuredClone(base.spatialInputs.interview),
  } };
}
