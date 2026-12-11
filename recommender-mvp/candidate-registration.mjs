// Offline preparation only. Original facts, reviews and mappings remain authoritative.
import { readFileSync, realpathSync, existsSync, mkdirSync, writeFileSync, renameSync, rmdirSync, unlinkSync } from 'node:fs';
import { resolve, relative, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { loadBank } from './engine.mjs';
import { validateV010Records } from './v010-record-validation.mjs';
import { reviewDevelopmentArtifacts, loadIsolatedDevelopmentExperiment, combineIsolatedDevelopmentExperiments } from './development-catalog.mjs';
import { loadDiscoverInputs } from './discover-inputs.mjs';
import { projectGeneralSession } from './experiments/candidate-discovery-2026-11-14/discovery.mjs';
import { createDevelopmentSession } from './development-session.mjs';
import { exportResponseProfile } from './response-profile.mjs';

const ROOT = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
export const REGISTRATION_ROOT = join(ROOT, 'recommender-mvp/game-catalog/prepared');
const dimensions = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6A', 'D6B'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const jsonBytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const parse = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fact = (game, dim) => game.dimensions?.[dim]?.legacy_v09 ?? game.dimensions?.[dim];
const inside = (root, file) => { const p = relative(root, file); return p && !p.startsWith('..') && !isAbsolute(p); };
const required = (condition, message) => { if (!condition) throw new Error(message); };
const documentPath = file => relative(ROOT, file).replaceAll('\\', '/');

// No directory scans, external paths, validation-set paths or recursive source reads.
function localFile(input) {
  const selected = resolve(ROOT, input), lexical = documentPath(selected);
  required(/^recommender-mvp\/(?:game-catalog|experiments|development-candidates)\/.+\.json$/.test(lexical) &&
    !/(?:^|\/)(?:holdout[^/]*|validation[^/]*)(?:\/|$)/i.test(lexical), 'Only explicit development JSON documents are allowed');
  const file = realpathSync(selected), actual = documentPath(file);
  required(inside(ROOT, file) && actual === lexical, 'Document escapes its explicit development location (symlink/path mismatch)');
  return file;
}
function readDocument(input) {
  const file = localFile(input), bytes = readFileSync(file);
  const value = parse(bytes);
  required(object(value), 'JSON document must be an object');
  return { file, bytes, value, reference: { document: documentPath(file), sha256: hash(bytes) } };
}
function readPinned(reference) {
  required(reference && Object.keys(reference).length === 2 && nonempty(reference.document) &&
    /^[a-f0-9]{64}$/.test(reference.sha256), 'Invalid document/hash reference');
  const result = readDocument(reference.document);
  required(result.reference.sha256 === reference.sha256, `Input SHA-256 mismatch: ${reference.document}`);
  return result;
}
const binding = references => hash(JSON.stringify(references));
function unconfirmedRecords(value, path = 'dimensions', records = []) {
  if (value && typeof value === 'object') {
    if (['partial', 'unknown'].includes(value.status)) records.push({ path, status: value.status });
    for (const [key, child] of Object.entries(value)) unconfirmedRecords(child, `${path}.${key}`, records);
  }
  return records;
}

/** Validates existing contracts, then adds review/source agreement checks. Never edits inputs. */
export async function inspectCandidate({ featurePath, mappingPath, reviewPath, storeRoot = REGISTRATION_ROOT,
  checkExisting = true }) {
  const errors = [], warnings = [], inputs = {};
  const issue = (code, path, message) => errors.push({ code, path, message });
  const check = (condition, code, path, message) => { if (!condition) issue(code, path, message); };
  for (const [key, path] of Object.entries({ features: featurePath, mapping: mappingPath, review: reviewPath })) {
    try { inputs[key] = readDocument(path); }
    catch (error) { issue('input_read', key, error.message); }
  }
  const packet = inputs.features?.value, mapping = inputs.mapping?.value, review = inputs.review?.value;
  const mappingRows = Array.isArray(mapping?.reviews) ? mapping.reviews.filter(object) : [];
  const game = packet?.games?.[0], appid = game?.appid;
  check(Number.isSafeInteger(appid) && appid > 0, 'appid', 'features.games[0].appid', 'Positive integer Steam App ID required');
  check(packet?.document_type === 'development_feature_packet' && packet.schema_version === 'development-feature-packet/1' &&
    packet.feature_definition_version === '0.10' && packet.dataset_role === 'development_only' &&
    packet.games?.length === 1 && Object.keys(packet).length === 6,
  'packet_contract', 'features', 'Expected unchanged single-game development-feature-packet/1 (definition 0.10)');
  let recordsValid = false;
  if (game && Array.isArray(packet.evidence)) {
    for (const dim of dimensions) check(Boolean(game.dimensions?.[dim]), 'missing_dimension',
      `features.games[0].dimensions.${dim}`, `${dim} record required; missing is not absence`);
    try { validateV010Records(game, packet.evidence); recordsValid = true; }
    catch (error) { issue('record_schema', 'features.games[0]/evidence', error.message); }
  }
  check(review?.schema_version === 'scoped-existing-game-feature-review/1', 'review_contract', 'review.schema_version',
    'Supported review contract: scoped-existing-game-feature-review/1');
  const reviewKeys = ['schema_version', 'appid', 'name', 'recorded_on', 'edition', 'scope', 'method', 'facts',
    'sources', 'limits', 'remaining_unknowns', 'manual_core_requests', 'user_preferences_used_as_objective_evidence'];
  check(review && Object.keys(review).every(key => reviewKeys.includes(key)), 'review_fields', 'review',
    'Only objective review fields are supported; keep user evaluations and new review contracts separate');
  check(review?.appid === appid && review?.name === game?.name && nonempty(game?.name),
    'review_identity', 'review.appid/name', 'Feature and objective review identity must match');
  for (const field of ['recorded_on', 'edition', 'scope', 'method']) check(nonempty(review?.[field]),
    'review_context', `review.${field}`, `${field} required; preserve edition, mode and review method`);
  check(nonempty(game?.edition_scope) && game.edition_scope === review?.edition,
    'edition_mismatch', 'features.games[0].edition_scope', 'edition_scope must equal the explicitly reviewed edition; semantic equivalence requires human review');
  check(review?.user_preferences_used_as_objective_evidence === false, 'subjective_evidence',
    'review.user_preferences_used_as_objective_evidence', 'User preference must not be objective evidence');
  check(Array.isArray(review?.sources) && review.sources.length > 0, 'sources_missing', 'review.sources', 'Stored objective source references required');
  const sources = Array.isArray(review?.sources) ? review.sources.filter(object) : [];
  check(sources.length === review?.sources?.length, 'source_record', 'review.sources', 'Each source must be an object');
  const sourceIds = new Set();
  for (const [i, source] of sources.entries()) {
    const path = `review.sources[${i}]`;
    check(nonempty(source.id) && !sourceIds.has(source.id), 'source_id', `${path}.id`, 'Unique source ID required');
    sourceIds.add(source.id);
    for (const field of ['kind', 'locator', 'accessed_on']) check(nonempty(source[field]), 'source_metadata', `${path}.${field}`, `${field} required`);
    check(/^https?:\/\//.test(source.url), 'source_url', `${path}.url`, 'Explicit HTTP(S) source URL required (never fetched)');
    check(Array.isArray(source.supports), 'source_support', `${path}.supports`, 'Explicit supported dimensions required');
  }
  if (recordsValid && review) {
    const evidence = new Map(packet.evidence.map(row => [row.id, row]));
    for (const dim of dimensions) {
      const entry = fact(game, dim), reviewed = review.facts?.[dim], path = `features.games[0].dimensions.${dim}`;
      check(isDeepStrictEqual(entry, reviewed), 'review_fact_mismatch', path,
        'Summary/status/scope/note/evidence_ref must exactly equal stored review.facts; no automatic promotion');
      check(nonempty(entry?.scope) && entry.scope === review.scope, 'feature_scope', `${path}.scope`,
        'This preparation contract requires the explicit review scope; split different scopes into a separate review');
      const support = evidence.get(entry?.evidence_ref);
      if (support) {
        check(support.document === inputs.review.reference.document && support.document_sha256 === inputs.review.reference.sha256,
          'review_hash', `evidence:${support.id}`, 'Evidence must pin the selected objective review document and exact SHA-256');
        check(support.locator === `/facts/${dim}` && support.excerpt === reviewed?.description,
          'review_locator', `evidence:${support.id}`, 'Evidence locator/excerpt must match the stored review fact');
        check(sources.some(s => s.url === support.url && s.accessed_on === support.accessed_on &&
          (entry.status === 'unknown' || s.supports?.includes(dim))), 'source_link', `evidence:${support.id}.url`,
        'Source URL/date and supported dimension must match review.sources (unknown does not assert support)');
      }
    }
    // Do not silently accept unrelated evidence records outside this review contract.
    for (const row of packet.evidence) check(row.kind === 'external_mechanic' &&
      row.document === inputs.review.reference.document && row.document_sha256 === inputs.review.reference.sha256 &&
      sources.some(source => source.url === row.url && source.accessed_on === row.accessed_on),
    'evidence_reference', `evidence:${row.id}`, 'All evidence must reference the selected stored review and its sources');
  }
  let artifactReview = null;
  if (inputs.features && inputs.mapping && recordsValid) {
    try { artifactReview = await reviewDevelopmentArtifacts({ featureBytes: inputs.features.bytes, mappingBytes: inputs.mapping.bytes }); }
    catch (error) {
      issue('artifact_contract', 'features/mapping', error.message);
      // Existing validator is also used per row to locate failures; no second schema engine.
      if (Array.isArray(mapping?.reviews)) for (const [i, row] of mapping.reviews.entries()) {
        try { await reviewDevelopmentArtifacts({ featureBytes: inputs.features.bytes,
          mappingBytes: jsonBytes({ ...mapping, reviews: [row] }) }); }
        catch (rowError) { issue('mapping_row', `mapping.reviews[${i}] (${row?.id ?? '?'})`, rowError.message); }
      }
    }
    for (const [i, row] of mappingRows.entries()) if (row.disposition === 'reuse_same_scope') {
      check(row.claims?.every(claim => claim.scope === row.scope), 'mapping_scope', `mapping.reviews[${i}].scope`,
        'Active mapping scope must exactly equal every reviewed claim scope');
    }
  }
  const references = Object.fromEntries(Object.entries(inputs).map(([key, value]) => [key, value.reference]));
  const bank = await loadBank();
  check(!bank.metadata.games.some(g => g.appid === appid), 'base_game', 'features.games[0].appid', 'Base development games cannot be replaced');
  const catalog = parse(readFileSync(new URL('./development-catalog/catalog.json', import.meta.url)));
  check(!catalog.games.some(g => g.appid === appid), 'already_admitted', 'features.games[0].appid', 'Game already has an explicit development catalog entry');
  if (Number.isSafeInteger(appid) && checkExisting) {
    const existing = join(storeRoot, String(appid), 'registration.json');
    if (existsSync(existing)) {
      try {
        const previous = parse(readFileSync(existing));
        issue(binding(previous.references) === binding(references) ? 'duplicate_registration' : 'existing_record_conflict',
          documentPath(existing), 'Existing App ID preparation is immutable; reuse it or review a separate revision explicitly');
      } catch (error) { issue('existing_record_invalid', documentPath(existing), error.message); }
    }
  }
  warnings.push({ code: 'human_review_required', path: 'review', message:
    'Checks prove stored contract/reference agreement, not factual truth or semantic scope equivalence. Edition/mode wording and atomic D4/D5 claims require source review.' });
  return { schema_version: 'candidate-registration-validation/1', ok: errors.length === 0, appid,
    name: game?.name ?? null, validation_state: errors.length ? 'failed' : 'passed',
    dataset_role: 'development_experiment_only', approval_state: 'pending', holdout_overlap: 'not_checked',
    automatic_approval: false, independent_performance_evaluation: false, references,
    contracts: { features: packet?.schema_version, feature_definition: packet?.feature_definition_version,
      review: review?.schema_version, mapping: mapping?.schema_version },
    deferred: mappingRows.filter(row => row.disposition !== 'reuse_same_scope').map(row => ({ id: row.id, disposition: row.disposition })),
    unconfirmed: dimensions.filter(dim => fact(game ?? {}, dim)?.status !== 'confirmed'),
    unconfirmed_records: unconfirmedRecords(game?.dimensions),
    artifact_review: artifactReview, errors, warnings };
}

function registrationFrom(report) {
  return { schema_version: 'candidate-registration/1', appid: report.appid, name: report.name,
    dataset_role: 'development_experiment_only', validation_state: 'passed', approval_state: 'pending',
    holdout_overlap: 'not_checked', purpose: 'registration_reuse', independent_performance_evaluation: false,
    references: report.references, contracts: report.contracts };
}

async function composePrepared(entries, manifest) {
  const base = await loadDiscoverInputs(), inputs = [];
  required(hash(JSON.stringify(base.features)) === manifest.base_features_sha256, 'Prepared base features changed; prepare a new explicit revision');
  const projected = projectGeneralSession(base.input.bank, base.envelope.response_profile);
  const seed = exportResponseProfile(projected.session);
  required(hash(JSON.stringify(seed)) === manifest.general_preferences_sha256, 'Prepared general preferences changed; no automatic response rebinding');
  for (const entry of entries) {
    const registration = entry.value;
    required(registration.schema_version === 'candidate-registration/1' && registration.validation_state === 'passed' &&
      registration.approval_state === 'pending' && registration.holdout_overlap === 'not_checked' &&
      registration.dataset_role === 'development_experiment_only' && registration.purpose === 'registration_reuse' &&
      registration.independent_performance_evaluation === false, 'Only pending isolated registration reuse is supported');
    const references = Object.fromEntries(['features', 'mapping', 'review'].map(key => [key, readPinned(registration.references[key])]));
    const report = await inspectCandidate({ featurePath: references.features.file, mappingPath: references.mapping.file,
      reviewPath: references.review.file, checkExisting: false });
    required(report.ok, JSON.stringify(report.errors));
    required(isDeepStrictEqual(registration, registrationFrom(report)), 'Registration metadata differs from validated inputs');
    inputs.push(await loadIsolatedDevelopmentExperiment({ experiment: { id: `${manifest.id}/${registration.appid}`,
      appid: registration.appid, authorization_reference: manifest.authorization_reference,
      dataset_role: 'development_experiment_only', holdout_overlap: 'not_checked' },
    featureBytes: references.features.bytes, mappingBytes: references.mapping.bytes,
    featureDocument: references.features.reference.document, mappingDocument: references.mapping.reference.document, baseFeatures: base.features }));
  }
  const input = combineIsolatedDevelopmentExperiments(inputs, { id: manifest.id,
    authorizationReference: manifest.authorization_reference, baseFeatures: base.features });
  return { base, input, seed };
}

/** Writes two reference-only manifests in a new App ID directory; never an approval/catalog. */
export async function prepareCandidate(options) {
  const report = await inspectCandidate(options);
  if (!report.ok) return report;
  const storeRoot = resolve(options.storeRoot ?? REGISTRATION_ROOT);
  required(inside(join(ROOT, 'recommender-mvp/game-catalog'), storeRoot), 'Preparation store must be within game-catalog');
  const registration = registrationFrom(report), base = await loadDiscoverInputs();
  const projected = projectGeneralSession(base.input.bank, base.envelope.response_profile);
  const candidateSet = { schema_version: 'prepared-candidate-set/1', id: `registration-reuse:${report.appid}:${binding(report.references)}`,
    authorization_reference: 'explicit-offline-candidate-registration', dataset_role: 'development_experiment_only',
    purpose: 'registration_reuse', holdout_overlap: 'not_checked', independent_performance_evaluation: false,
    selection_frozen_before_user_evaluation: false,
    base_features_sha256: hash(JSON.stringify(base.features)),
    general_preferences_sha256: hash(JSON.stringify(exportResponseProfile(projected.session))),
    registrations: [{ document: documentPath(join(storeRoot, String(report.appid), 'registration.json')), sha256: hash(jsonBytes(registration)) }] };
  // Check the exact existing isolated runtime before publishing any preparation.
  const composed = await composePrepared([{ value: registration }], candidateSet);
  candidateSet.input_sha256 = composed.input.input.input_sha256;
  mkdirSync(storeRoot, { recursive: true });
  required(realpathSync(storeRoot) === storeRoot, 'Preparation store symlink is not supported');
  const destination = join(storeRoot, String(report.appid)), staging = join(storeRoot, `.staging-${randomUUID()}`);
  mkdirSync(staging);
  try {
    writeFileSync(join(staging, 'registration.json'), jsonBytes(registration), { flag: 'wx' });
    writeFileSync(join(staging, 'candidate-set.json'), jsonBytes(candidateSet), { flag: 'wx' });
    required(!existsSync(destination), 'App ID preparation already exists; refusing overwrite');
    renameSync(staging, destination);
  } catch (error) {
    // Only two known files in our newly created directory; no recursive cleanup.
    for (const name of ['registration.json', 'candidate-set.json']) if (existsSync(join(staging, name))) unlinkSync(join(staging, name));
    rmdirSync(staging); throw error;
  }
  return { ...report, preparation: 'ready_pending_approval',
    registration: documentPath(join(destination, 'registration.json')),
    candidate_set: documentPath(join(destination, 'candidate-set.json')), input_sha256: candidateSet.input_sha256 };
}

/** Revalidates pinned originals on every load; saved passed=true never grants trust. */
export async function loadPreparedCandidateSet({ manifestPath, answersPath = null }) {
  const manifestFile = readDocument(manifestPath), manifest = manifestFile.value;
  const keys = ['schema_version', 'id', 'authorization_reference', 'dataset_role', 'purpose', 'holdout_overlap',
    'independent_performance_evaluation', 'selection_frozen_before_user_evaluation', 'base_features_sha256',
    'general_preferences_sha256', 'registrations', 'input_sha256'];
  required(Object.keys(manifest).length === keys.length && keys.every(key => Object.hasOwn(manifest, key)) &&
    manifest.schema_version === 'prepared-candidate-set/1' && manifest.purpose === 'registration_reuse' &&
    manifest.dataset_role === 'development_experiment_only' && manifest.holdout_overlap === 'not_checked' &&
    manifest.independent_performance_evaluation === false && manifest.selection_frozen_before_user_evaluation === false &&
    nonempty(manifest.id) && nonempty(manifest.authorization_reference) &&
    Array.isArray(manifest.registrations) && manifest.registrations.length > 0, 'Invalid pending registration reuse manifest');
  const entries = manifest.registrations.map(readPinned);
  required(new Set(entries.map(e => e.value.appid)).size === entries.length, 'Duplicate App ID in prepared candidate set');
  const { base, input, seed } = await composePrepared(entries, manifest);
  required(input.input.input_sha256 === manifest.input_sha256, 'Prepared runtime binding mismatch');
  const envelope = answersPath ? parse(readFileSync(answersPath))
    : { schema_version: 'development-response/1', input_sha256: input.input.input_sha256, response_profile: seed };
  const session = createDevelopmentSession(input, envelope);
  required(isDeepStrictEqual(exportResponseProfile(session), envelope.response_profile), 'Explicit provenance required; no normalization or response merging');
  return { input, envelope, visibleAppids: entries.map(e => e.value.appid), spatialInputs: null,
    featureInput: { ...base.featureInput, isolated_manifest: manifestFile.file, isolated_manifest_sha256: manifestFile.reference.sha256,
      holdout_overlap: 'not_checked', independent_performance_evaluation: false,
      selection_frozen_before_user_evaluation: false, registration_reuse: true,
      registrations: manifest.registrations } };
}
