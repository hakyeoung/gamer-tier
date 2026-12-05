import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadDevelopmentCatalog, loadIsolatedDevelopmentExperiment,
  combineIsolatedDevelopmentExperiments, admittedFeatures } from './development-catalog.mjs';
import { loadReviewedFeatureSet } from './reviewed-features.mjs';
import { loadExperienceQuestions } from './experience-questions.mjs';
import { validateActivityGroups, validateIsolatedActivityGroups } from './activity-groups.mjs';

export const DEFAULT_RELEASE_ID = 'reviewed-thirteen-v1';
const root = new URL('../', import.meta.url);
const indexDocument = 'recommender-mvp/catalog-releases/index.json';
const contract = { session: 'pilot-web/1', response: 'response-profile/1', activity: 'fine',
  question_schema: 'experience-questions/2', question_limit: 12 };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => digest(JSON.stringify(value));
const isId = value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const isSha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const parse = bytes => JSON.parse(bytes.toString('utf8'));

export class CatalogReleaseError extends Error {
  constructor(code, message, cause) {
    super(message, { cause });
    this.code = code;
  }
}

const check = (value, message, code = 'catalog_release_invalid') => {
  if (!value) throw new CatalogReleaseError(code, message);
};

// The fixed server-side index is the allowlist. A release pins its complete
// input assembly and the hashes of the assembled artifacts used during replay.
export class CatalogReleases {
  #records;
  #read;

  constructor({ read = readFileSync, allowedIds } = {}) {
    this.#read = read;
    const indexBytes = this.#bytes(indexDocument);
    let index;
    try { index = parse(indexBytes); }
    catch (cause) { throw new CatalogReleaseError('catalog_release_invalid', 'Invalid catalog release index JSON', cause); }
    check(index.schema_version === 'catalog-release-index/1' && Array.isArray(index.releases) && index.releases.length,
      'Invalid catalog release index');
    this.#records = new Map();
    const legacy = new Set();
    for (const record of index.releases) {
      check(isId(record?.id) && !this.#records.has(record.id) && isSha(record.sha256), 'Invalid or duplicate release ID');
      if (record.legacy_input_fingerprint !== undefined) {
        check(isSha(record.legacy_input_fingerprint) && !legacy.has(record.legacy_input_fingerprint),
          'Invalid or ambiguous legacy fingerprint');
        legacy.add(record.legacy_input_fingerprint);
      }
      this.#records.set(record.id, record);
    }
    if (allowedIds !== undefined) {
      check(Array.isArray(allowedIds) && allowedIds.length && allowedIds.every(id => this.#records.has(id)),
        'Unknown release in server allowlist');
      const enabled = new Set(allowedIds);
      this.#records = new Map([...this.#records].filter(([id]) => enabled.has(id)));
    }
  }

  #bytes(document) {
    check(typeof document === 'string' && /^(?:questions|recommender-mvp)\/(?:[\w.-]+\/)*[\w.-]+\.json$/.test(document) &&
      document.split('/').every(part => part !== '.' && part !== '..'), 'Invalid release document path');
    try { return this.#read(new URL(document, root)); }
    catch (cause) {
      throw new CatalogReleaseError(cause.code === 'ENOENT' ? 'catalog_release_input_missing' : 'catalog_release_invalid',
        'Cannot read release input: ' + document, cause);
    }
  }

  #pinned(pin) {
    check(isSha(pin?.sha256), 'Invalid release input pin');
    const bytes = this.#bytes(pin.document);
    check(digest(bytes) === pin.sha256, 'Release input SHA-256 mismatch: ' + pin.document, 'catalog_release_fingerprint_changed');
    return bytes;
  }

  async load(id) {
    const record = this.#records.get(id);
    check(isId(id) && record, 'Unknown catalog release ID', 'catalog_release_unavailable');
    try {
      const manifest = parse(this.#pinned(record));
      check(manifest.schema_version === 'catalog-release/1' && manifest.id === id &&
        manifest.holdout_overlap === 'not_checked' && isDeepStrictEqual(manifest.contract, contract) &&
        manifest.legacy_without_release === (record.legacy_input_fingerprint !== undefined), 'Unsupported catalog release contract');
      const base = manifest.base;
      this.#pinned(base.catalog);
      const bank = parse(this.#pinned(base.bank));
      const reviewedManifest = parse(this.#pinned(base.reviewed_features));
      for (const pin of [reviewedManifest.base, ...reviewedManifest.reviews.flatMap(review => [review.packet, review.review]),
        ...manifest.question_inputs]) this.#pinned(pin);

      let input = await loadDevelopmentCatalog({ catalogPath: fileURLToPath(new URL(base.catalog.document, root)) });
      let { features, featureInput } = loadReviewedFeatureSet(input.bank, { version: base.reviewed_version });
      check(input.input.approved_appids.length === 0 && isDeepStrictEqual(input.bank, bank) &&
        featureInput.document === base.reviewed_features.document &&
        featureInput.sha256 === base.reviewed_features.sha256, 'Reviewed release base differs from the pinned input');
      const groups = parse(this.#pinned(manifest.groups));

      if (manifest.expansion) {
        const expansion = manifest.expansion;
        check(Array.isArray(expansion.additions) && expansion.additions.length, 'Release expansion is empty');
        const controlQuestions = parse(this.#pinned(expansion.control_questions));
        const children = await Promise.all(expansion.additions.map(addition => loadIsolatedDevelopmentExperiment({
          experiment: { id: expansion.id + '/' + addition.appid, appid: addition.appid,
            authorization_reference: expansion.authorization_reference, dataset_role: 'development_experiment_only',
            holdout_overlap: 'not_checked' },
          featureBytes: this.#pinned(addition.features), mappingBytes: this.#pinned(addition.mapping),
          featureDocument: addition.features.document, mappingDocument: addition.mapping.document,
          baseFeatures: features, baseReviewedVersion: base.reviewed_version,
        })));
        input = combineIsolatedDevelopmentExperiments(children, { id: expansion.id,
          authorizationReference: expansion.authorization_reference, baseFeatures: features, controlQuestions });
        features = admittedFeatures(input.bank);
        featureInput = { feature_set: 'isolated_reviewed', version: base.reviewed_version, document: record.document,
          base_runtime_sha256: featureInput.runtime_sha256, runtime_sha256: hash(features),
          evidence_refs: features.evidence.map(row => row.id) };
      }

      const inputs = { bank: input.bank, features, featureInput };
      const registry = manifest.expansion ? validateIsolatedActivityGroups(groups, inputs) : validateActivityGroups(groups, inputs);
      const questions = loadExperienceQuestions(input.bank, { version: 2 });
      const fingerprints = { catalog: input.input.input_sha256, features: featureInput.runtime_sha256,
        groups: registry.fingerprint, group_schema: registry.schema_version, question_registry: hash(questions),
        web_input: hash({ input: input.input.input_sha256, features }) };
      check(isDeepStrictEqual(fingerprints, manifest.fingerprints) &&
        isDeepStrictEqual(features.games.map(game => game.appid), manifest.appids) &&
        (record.legacy_input_fingerprint === undefined || fingerprints.web_input === record.legacy_input_fingerprint),
      'Assembled catalog release fingerprint mismatch', 'catalog_release_fingerprint_changed');
      return { input, features, featureInput, registry, receipt: { id, manifest_sha256: record.sha256, fingerprints } };
    } catch (error) {
      if (error instanceof CatalogReleaseError) throw error;
      const code = error.code === 'ENOENT' ? 'catalog_release_input_missing' : 'catalog_release_invalid';
      throw new CatalogReleaseError(code, 'Catalog release validation failed: ' + id + ': ' + error.message, error);
    }
  }

  async forSession(state) {
    const receipt = state.catalog_release;
    const id = receipt === undefined
      ? [...this.#records.values()].find(entry => isSha(state.input_fingerprint) &&
        entry.legacy_input_fingerprint === state.input_fingerprint)?.id
      : receipt?.id;
    check(id !== undefined, 'Session release cannot be identified', 'catalog_release_unidentified');
    const release = await this.load(id);
    check(state.input_fingerprint === release.receipt.fingerprints.web_input &&
      (receipt === undefined || isDeepStrictEqual(receipt, release.receipt)),
    'Session release fingerprint mismatch', 'catalog_release_fingerprint_changed');
    return release;
  }

  async verifyAll() {
    for (const id of this.#records.keys()) await this.load(id);
  }
}
