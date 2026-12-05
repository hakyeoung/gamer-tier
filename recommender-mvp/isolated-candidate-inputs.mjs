// Explicit frozen experiment input, using the existing isolated catalog/session.
// No catalog scanning, account lookup, holdout access, ranking or response merging.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { loadDiscoverInputs } from './discover-inputs.mjs';
import { loadIsolatedDevelopmentExperiment, combineIsolatedDevelopmentExperiments } from './development-catalog.mjs';
import { createDevelopmentSession } from './development-session.mjs';
import { exportResponseProfile } from './response-profile.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const required = (condition, message) => { if (!condition) throw new Error(message); };

export async function loadIsolatedCandidateSet({ manifestPath, answersPath = null }) {
  const file = realpathSync(manifestPath), directory = dirname(file);
  const bytes = readFileSync(file), manifest = JSON.parse(bytes.toString('utf8'));
  if (manifest.schema_version === 'prepared-candidate-set/1')
    return (await import('./candidate-registration.mjs')).loadPreparedCandidateSet({ manifestPath: file, answersPath });
  required(manifest.schema_version === 'isolated-candidate-set/1' &&
    manifest.dataset_role === 'development_experiment_only' && manifest.holdout_overlap === 'not_checked',
  'Explicit isolated candidate experiment required; no admission or overlap claim');
  const local = name => {
    required(/^(?:sources\/)?[a-zA-Z0-9_.-]+\.json$/.test(name), 'Only explicit local JSON experiment files allowed');
    const target = realpathSync(resolve(directory, name)), rel = relative(directory, target);
    required(rel && !rel.startsWith('..') && !isAbsolute(rel), 'Experiment file escapes its directory');
    return target;
  };
  const parse = name => JSON.parse(readFileSync(local(name), 'utf8'));
  const freeze = parse('freeze.json');
  required(freeze.schema_version === 'isolated-candidate-freeze/1' && freeze.manifest_sha256 === hash(bytes),
    'Candidate selection must be frozen before disclosure or user answers');
  required(['discovery.before-evaluation.json', 'questions.before-evaluation.json',
    'general-preferences.used.json', 'evaluation.pending.json'].every(name => freeze.files?.[name]),
  'Frozen discovery, questions, general preferences and pending evaluation required');
  for (const [name, digest] of Object.entries({ ...manifest.files, ...freeze.files }))
    required(hash(readFileSync(local(name))) === digest, `Frozen experiment file changed: ${name}`);
  required(Array.isArray(manifest.candidates) && manifest.candidates.length > 0 &&
    new Set(manifest.candidates.map(c => c.appid)).size === manifest.candidates.length, 'Invalid/duplicate candidates');
  required(manifest.files['exclusions.json'], 'Pinned development-only exclusions required');
  const exclusions = Object.values(parse('exclusions.json')).filter(Array.isArray).flat();
  required(!manifest.candidates.some(c => exclusions.some(e => e.appid === c.appid ||
    e.name?.toLowerCase() === c.name.toLowerCase())), 'Previously evaluated candidate is not new');
  const base = await loadDiscoverInputs();
  required(hash(JSON.stringify(base.features)) === manifest.base_features_sha256, 'Frozen base feature set changed');
  const inputs = [];
  for (const candidate of manifest.candidates) {
    required(candidate.feature_file === `${candidate.appid}.features.json` &&
      candidate.mapping_file === `${candidate.appid}.mapping.json` &&
      manifest.files[candidate.feature_file] && manifest.files[candidate.mapping_file], 'Unpinned candidate packet');
    inputs.push(await loadIsolatedDevelopmentExperiment({ experiment: {
      id: `${manifest.id}/${candidate.appid}`, appid: candidate.appid,
      authorization_reference: manifest.authorization_reference,
      dataset_role: manifest.dataset_role, holdout_overlap: manifest.holdout_overlap,
    }, featureBytes: readFileSync(local(candidate.feature_file)), mappingBytes: readFileSync(local(candidate.mapping_file)),
    featureDocument: local(candidate.feature_file), mappingDocument: local(candidate.mapping_file), baseFeatures: base.features }));
  }
  const input = combineIsolatedDevelopmentExperiments(inputs, { id: manifest.id,
    authorizationReference: manifest.authorization_reference, baseFeatures: base.features });
  required(input.input.input_sha256 === freeze.input_sha256, 'Frozen experiment/runtime binding changed');
  required(manifest.files['responses.seed.json'], 'Pinned seed response required');
  const seed = parse('responses.seed.json');
  required(!manifest.candidates.some(c => seed.core_experiences?.[c.appid]), 'Pre-evaluation seed contains candidate answers');
  const envelope = answersPath ? JSON.parse(readFileSync(answersPath, 'utf8').replace(/^\uFEFF/, ''))
    : { schema_version: 'development-response/1', input_sha256: input.input.input_sha256, response_profile: seed };
  const checked = createDevelopmentSession(input, envelope);
  required(isDeepStrictEqual(exportResponseProfile(checked), envelope.response_profile),
    'Explicit response provenance/version required; no normalization or automatic profile merge');
  return { input, envelope, visibleAppids: manifest.candidates.map(c => c.appid), spatialInputs: null,
    featureInput: { ...structuredClone(base.featureInput), isolated_manifest: file,
      isolated_manifest_sha256: hash(bytes), holdout_overlap: 'not_checked',
      independent_performance_evaluation: false, selection_frozen_before_user_evaluation: true } };
}
