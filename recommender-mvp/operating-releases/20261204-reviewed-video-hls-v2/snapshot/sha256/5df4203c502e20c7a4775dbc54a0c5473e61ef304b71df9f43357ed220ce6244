// Versioned, explicit objective inputs. The legacy loader remains the original baseline.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { loadRecommendationFeatures, validateRecommendationFeatures, FEATURE_PATH } from './recommendation.mjs';
import { validateV010Records } from './v010-record-validation.mjs';

const root = new URL('../', import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
const readPinned = descriptor => {
  // Only explicit local development documents; no directory scans or user-selected paths.
  requireValue(typeof descriptor.document === 'string' &&
    /^(questions|recommender-mvp)\/[\w./-]+\.json$/.test(descriptor.document) &&
    !descriptor.document.split('/').includes('..'), 'Invalid reviewed input document');
  const bytes = readFileSync(new URL(descriptor.document, root));
  requireValue(hash(bytes) === descriptor.sha256, `Reviewed input SHA-256 mismatch: ${descriptor.document}`);
  return JSON.parse(bytes.toString('utf8'));
};

// Pure composition is exported for boundary tests. It consumes only facts explicitly
// named by the versioned manifest, never an entire experimental runtime packet.
export function composeReviewedFeatures(original, manifest, read = readPinned) {
  requireValue(manifest.schema_version === 'reviewed-feature-set/1' &&
    Number.isSafeInteger(manifest.version) && manifest.version > 0 &&
    manifest.base.document === FEATURE_PATH && Array.isArray(manifest.reviews), 'Invalid reviewed feature set');
  requireValue(isDeepStrictEqual(read(manifest.base), original), 'Reviewed feature base differs from loaded original');
  const features = structuredClone(original), claims = [], selected = new Set();
  const evidenceIds = new Set(features.evidence.map(row => row.id));
  for (const entry of manifest.reviews) {
    const game = features.games.find(row => row.appid === entry.appid);
    requireValue(game && Array.isArray(entry.dimensions) && entry.dimensions.length > 0, 'Review must target an existing development game');
    const packet = read(entry.packet), review = read(entry.review);
    const reviewed = packet.games.find(row => row.appid === entry.appid);
    requireValue(review.appid === entry.appid && reviewed?.name === game.name &&
      typeof review.scope === 'string' && review.scope.trim(), 'Review game/scope mismatch');
    for (const dimension of entry.dimensions) {
      const key = `${entry.appid}/${dimension}`;
      requireValue(['D1', 'D2', 'D3', 'D4', 'D5', 'D6A', 'D6B'].includes(dimension) &&
        !selected.has(key), 'Duplicate or invalid reviewed dimension');
      selected.add(key);
      const fact = reviewed.dimensions[dimension];
      requireValue(fact?.status === 'confirmed' && isDeepStrictEqual(fact, review.facts?.[dimension]),
        `Reviewed fact/scope mismatch: ${key}`);
      const evidence = packet.evidence.filter(row => row.id === fact.evidence_ref);
      requireValue(evidence.length === 1 && evidence[0].kind === 'external_mechanic' &&
        evidence[0].document === entry.review.document && evidence[0].document_sha256 === entry.review.sha256 &&
        !evidenceIds.has(fact.evidence_ref), `Reviewed objective evidence mismatch: ${key}`);
      game.dimensions[dimension] = structuredClone(fact);
      features.evidence.push(structuredClone(evidence[0])); evidenceIds.add(fact.evidence_ref);
      claims.push({ appid: game.appid, dimension, evidence_ref: fact.evidence_ref,
        scope: fact.scope, document: entry.review.document, document_sha256: entry.review.sha256,
        locator: `/facts/${dimension}`, packet: structuredClone(entry.packet) });
    }
    validateV010Records(game, features.evidence);
  }
  return { features, claims };
}

export function loadReviewedFeatureSet(bank, { featureSet = 'reviewed', version = 1 } = {}) {
  requireValue(['original', 'reviewed'].includes(featureSet), 'featureSet must be original or reviewed');
  requireValue([1, 2].includes(version), 'Reviewed feature version must be 1 or 2');
  const manifestPath = `recommender-mvp/reviewed-features/v${version}.json`;
  const original = loadRecommendationFeatures(bank);
  const baseBytes = readFileSync(new URL(FEATURE_PATH, root));
  const base = { document: FEATURE_PATH, sha256: hash(baseBytes) };
  if (featureSet === 'original') return { features: original, featureInput: {
    feature_set: 'original', version: '0.10', ...base, base, evidence_refs: [], claims: [],
    original_feature_file_modified: false } };
  const manifestBytes = readFileSync(new URL(manifestPath, root)), manifest = JSON.parse(manifestBytes.toString('utf8'));
  const { features, claims } = composeReviewedFeatures(original, manifest);
  validateRecommendationFeatures(features, bank);
  return { features, featureInput: { feature_set: 'reviewed', version: manifest.version,
    document: manifestPath, sha256: hash(manifestBytes), base: manifest.base,
    runtime_sha256: hash(JSON.stringify(features)), evidence_refs: claims.map(row => row.evidence_ref), claims,
    original_feature_file_modified: false } };
}
