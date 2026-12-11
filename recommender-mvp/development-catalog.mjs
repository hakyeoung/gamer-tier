// Explicit, digest-pinned development admission. Never scans candidate/holdout dirs.
import { readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { loadBank } from './engine.mjs';
import { loadRecommendationFeatures, coreExperienceQuestion } from './recommendation.mjs';
import { loadExperienceQuestions } from './experience-questions.mjs';
import { loadInformationExperiences } from './information-experiences.mjs';
import { validateV010Records } from './v010-record-validation.mjs';

export const DEVELOPMENT_ROOT = fileURLToPath(new URL('./development-catalog/', import.meta.url));
const contexts = new WeakMap(), gameSources = new WeakMap();
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = v => typeof v === 'string' && v.trim().length > 0;
const digest = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const requireValue = (v, message) => { if (!v) throw new Error(message); };
const exact = (v, keys, label) => requireValue(object(v) && Object.keys(v).length === keys.length &&
  keys.every(k => Object.hasOwn(v, k)), `${label}: invalid fields`);
const parse = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
const fact = (game, dim) => game.dimensions[dim]?.legacy_v09 ?? game.dimensions[dim];
const within = (root, target) => { const r = path.relative(root, target); return r && !r.startsWith('..') && !path.isAbsolute(r); };

function state(bank) {
  const s = contexts.get(bank);
  if (s) requireValue(isDeepStrictEqual(bank, s.bank), 'Admitted question bank was mutated; reload the catalog');
  return s;
}

// Only the explicit catalog/isolated loaders create registrations. JSON flags cannot forge them.
export function isAdmittedDevelopmentBank(bank) { return Boolean(state(bank)); }
export function cloneInputBank(bank) {
  const s = state(bank), copy = structuredClone(bank);
  if (s) contexts.set(copy, s);
  return copy;
}
export function admittedFeatures(bank) {
  const s = state(bank);
  if (!s) return null;
  const data = structuredClone(s.features);
  validateAdmittedFeatures(data, bank);
  return data;
}
export function validateAdmittedFeatures(data, bank) {
  const s = state(bank);
  if (!s) return false;
  requireValue(isDeepStrictEqual(data, s.features), 'Admitted objective data was mutated or replaced');
  for (const game of data.games) if (s.sources.has(game.appid)) gameSources.set(game, s.sources.get(game.appid));
  return true;
}
export function admittedFeatureSource(game) { return structuredClone(gameSources.get(game) ?? null); }
export function admissionSummary(bank) { return structuredClone(state(bank)?.summary ?? null); }
export function mappingReviews(bank, appid) { return structuredClone(state(bank)?.reviews.get(appid) ?? null); }
export function isolatedQuestionAppid(bank, questionId) {
  return contexts.get(bank)?.isolatedQuestions?.get(questionId)?.appid;
}
export function isolatedExperienceQuestions(bank) {
  const rows = contexts.get(bank)?.isolatedQuestions;
  return rows ? [...rows.values()].map(row => structuredClone(row.experience)) : [];
}

// A reviewed existing core question can cover its explicitly presented controls.
// It never supplies a general Q01 answer; the separate direct-core preference
// requirement still rejects missing/unknown/neutral answers for sufficiency.
export function developmentMappingGaps(bank, appid) {
  const s = state(bank);
  if (!s?.reviews.has(appid)) return [];
  const mapped = s.reviews.get(appid).filter(row => row.disposition === 'reuse_same_scope');
  return ['D1', 'D2'].filter(dim => !mapped.some(row =>
    row.claims.some(claim => claim.dimension === dim) &&
    (row.target.kind === 'bank_facet' &&
      (dim === 'D1' ? row.target.question_id === 'Q01' ||
        s.isolatedQuestions?.get(row.target.question_id)?.appid === appid : row.target.question_id === 'Q02') ||
      dim === 'D1' && row.target.kind === 'core_experience')))
    .map(dimension => ({ id: `catalog_mapping_${dimension}`, dimension,
      text: `${dimension}: no reviewed same-scope control/time question binding`,
      knowledge: 'mapping_review_required', blocking_worth_trying: true,
      remediation: { category: 'mapping_scope_review', owner: 'data', question_resolvable: false, target: null } }));
}

export function developmentInformationBindings(bank, features, id) {
  const s = state(bank);
  if (!s) return [];
  validateAdmittedFeatures(features, bank);
  return s.information.filter(row => row.target.experience_id === id).map(row => {
    const game = features.games.find(g => g.appid === row.appid);
    return { appid: row.appid, semantic_id: id, target: `experience:${id}`, scope: row.scope,
      claims: structuredClone(row.claims), basis: row.basis, limits: [row.reason],
      dimensions: row.claims.map(claim => ({ ...structuredClone(fact(game, claim.dimension)), dimension: claim.dimension,
        excerpt: claim.excerpt, claim_supported: true,
        source: { document: s.sources.get(game.appid).document, evidence_ref: claim.evidence_ref,
          document_sha256: s.sources.get(game.appid).document_sha256 } })),
      usable: true, source_status: 'confirmed', source: row.mapping_reference };
  });
}

function artifactPath(root, relative) {
  requireValue(text(relative) && relative.startsWith('artifacts/') && !relative.includes('\\') &&
    relative.split('/').every(part => part && part !== '.' && part !== '..') && relative.endsWith('.json'), 'Invalid catalog artifact path');
  const file = realpathSync(path.resolve(root, relative));
  const artifacts = realpathSync(path.join(root, 'artifacts'));
  requireValue(within(root, artifacts), 'Artifacts directory escapes dedicated development root');
  requireValue(within(artifacts, file), 'Artifact escapes dedicated development artifacts root');
  return file;
}

function validateApproval(document, catalog) {
  exact(document, ['schema_version', 'issuer', 'issued_at', 'decisions'], 'External approval');
  requireValue(document.schema_version === 'external-development-approval/1' && text(document.issued_at), 'External approval version/date');
  exact(document.issuer, ['id', 'reference'], 'Approval issuer');
  requireValue(text(document.issuer.id) && text(document.issuer.reference) && Array.isArray(document.decisions), 'Approval provenance missing');
  const decisions = new Map();
  for (const row of document.decisions) {
    exact(row, ['approval_id', 'appid', 'decision', 'dataset_role', 'feature_sha256', 'mapping_sha256', 'isolation'], 'Approval decision');
    requireValue(text(row.approval_id) && !decisions.has(row.approval_id) && Number.isSafeInteger(row.appid) && row.appid > 0 &&
      ['approved', 'rejected', 'pending'].includes(row.decision) && row.dataset_role === 'development_only' &&
      digest(row.feature_sha256) && digest(row.mapping_sha256), 'Invalid/duplicate approval decision');
    exact(row.isolation, ['status', 'overlap', 'assessment_ref'], 'Isolation result');
    requireValue(['cleared', 'unknown', 'rejected'].includes(row.isolation.status) &&
      ['no_overlap', 'unknown', 'overlap'].includes(row.isolation.overlap) && text(row.isolation.assessment_ref), 'Invalid isolation result');
    decisions.set(row.approval_id, row);
  }
  requireValue(document.decisions.length === catalog.games.length, 'External admission results must cover only selected catalog entries');
  // Validate ALL admissions before reading ANY feature/mapping artifact.
  for (const entry of catalog.games) {
    const approval = decisions.get(entry.approval_id);
    requireValue(approval?.decision === 'approved' && approval.appid === entry.appid &&
      approval.isolation.status === 'cleared' && approval.isolation.overlap === 'no_overlap' &&
      approval.feature_sha256 === entry.feature_sha256 && approval.mapping_sha256 === entry.mapping_sha256,
    `Development admission missing/not cleared: ${entry.appid}`);
  }
}

function validatePacket(packet, entry) {
  exact(packet, ['document_type', 'schema_version', 'feature_definition_version', 'dataset_role', 'games', 'evidence'], 'Approved feature packet');
  requireValue(packet.document_type === 'development_feature_packet' && packet.schema_version === 'development-feature-packet/1' &&
    packet.feature_definition_version === '0.10' && packet.dataset_role === 'development_only' &&
    Array.isArray(packet.games) && packet.games.length === 1 && packet.games[0].appid === entry.appid, 'Invalid development feature packet');
  validateV010Records(packet.games[0], packet.evidence);
  requireValue(packet.evidence.every(e => e.kind === 'external_mechanic' && text(e.url) && text(e.excerpt)), 'New features require objective external mechanic evidence');
  return packet.games[0];
}

function validateReviews(document, entry, bank, bankHash, game, informationQuestions, definitions) {
  exact(document, ['document_type', 'schema_version', 'appid', 'feature_sha256', 'bank_sha256', 'reviews'], 'Question mapping review');
  requireValue(document.document_type === 'development_question_mapping_review' && document.schema_version === 'development-mapping-review/1' &&
    document.appid === entry.appid && document.feature_sha256 === entry.feature_sha256 && document.bank_sha256 === bankHash &&
    Array.isArray(document.reviews), 'Mapping review input/version mismatch');
  const seen = new Set();
  for (const row of document.reviews) {
    exact(row, ['id', 'target', 'disposition', 'semantic_text', 'scope', 'reason', 'reviewer', 'meaning_match', 'scope_match', 'basis', 'claims'], 'Mapping row');
    requireValue(text(row.id) && !seen.has(row.id) && object(row.target) && text(row.scope) && text(row.reason) &&
      ['reuse_same_scope', 'game_review_required', 'not_expressible', 'deferred_objective_partial'].includes(row.disposition) &&
      ['same', 'unconfirmed', 'different'].includes(row.meaning_match) && ['same', 'unconfirmed', 'different'].includes(row.scope_match), 'Invalid mapping disposition/scope');
    exact(row.reviewer, ['id', 'reference'], 'Mapping reviewer');
    requireValue(text(row.reviewer.id) && text(row.reviewer.reference) && text(row.semantic_text) && text(row.basis) && Array.isArray(row.claims), 'Missing explicit mapping review');
    seen.add(row.id);
    let meaning, dimensions;
    if (row.target.kind === 'bank_facet') {
      exact(row.target, ['kind', 'question_id', 'facet_id'], 'Facet target');
      const q = bank.questions.find(q => q.id === row.target.question_id);
      const f = q?.facets.find(f => f.id === row.target.facet_id);
      requireValue(q?.enabled_in_10game_mvp && q.mode === 'independent_ratings' && f, 'Unsupported bank question mapping target');
      // Retired mixed-scope information slots must use their independent IDs.
      requireValue(!['Q10_a', 'Q10_b', 'Q12_a'].includes(f.id), 'Use independent information experience ID');
      meaning = f.text; dimensions = q.dimension.split('+');
    } else if (row.target.kind === 'scoped_experience') {
      exact(row.target, ['kind', 'experience_id'], 'Scoped target');
      const q = informationQuestions.find(q => q.targets.some(t => t.experience_id === row.target.experience_id));
      requireValue(q, 'Unknown independent experience ID');
      const definition = definitions.find(d => d.id === row.target.experience_id);
      meaning = q.targets[0].text;
      dimensions = [...new Set(definition.bindings.flatMap(b => b.claims.map(c => c.dimension)))];
    } else if (row.target.kind === 'core_experience') {
      exact(row.target, ['kind', 'appid', 'evidence_ref'], 'Core question target');
      const question = coreExperienceQuestion({ bank }, game.appid, { games: [game] });
      requireValue(row.target.appid === game.appid && row.target.evidence_ref === question.evidence_ref &&
        row.disposition === 'reuse_same_scope' && row.basis === 'documented_mechanic' &&
        row.scope === question.scope && row.claims.length === 3 &&
        question.context.every(context => context.status === 'confirmed' && context.scope === row.scope &&
          row.claims.some(claim => claim.dimension === context.dimension &&
            claim.evidence_ref === context.evidence_ref && claim.scope === context.scope &&
            claim.excerpt === context.description)),
      'Core control mapping requires the exact confirmed D1-D3 question bundle and same scope');
      meaning = question.prompt; dimensions = ['D1', 'D2', 'D3'];
    } else {
      exact(row.target, ['kind', 'experience_id'], 'Unexpressed experience target');
      requireValue(row.target.kind === 'unexpressed_experience' && text(row.target.experience_id) &&
        row.disposition === 'not_expressible', 'New experiences cannot become runtime questions');
      dimensions = ['D1', 'D2', 'D3', 'D4', 'D5', 'D6A', 'D6B'];
    }
    if (meaning) requireValue(row.semantic_text === meaning, 'Mapping semantic text differs from the current question');
    const claimKeys = new Set();
    for (const claim of row.claims) {
      exact(claim, ['dimension', 'evidence_ref', 'excerpt', 'scope'], 'Mapping claim');
      const source = fact(game, claim.dimension);
      requireValue(source && dimensions?.includes(claim.dimension) && text(claim.excerpt) &&
        source.evidence_ref === claim.evidence_ref && source.description.includes(claim.excerpt) && source.scope === claim.scope &&
        !claimKeys.has(claim.dimension), 'Mapping claim/source/scope mismatch');
      claimKeys.add(claim.dimension);
    }
    if (row.disposition === 'reuse_same_scope') {
      requireValue(!(row.target.kind === 'bank_facet' && row.target.facet_id === 'Q02_c'),
        'Additional required-mode compatibility is unsupported; keep the rhythm mapping pending');
      requireValue(row.meaning_match === 'same' && row.scope_match === 'same' && row.claims.length &&
        row.claims.every(c => fact(game, c.dimension).status === 'confirmed'), 'Partial/unreviewed mapping cannot be activated');
      if (row.target.kind === 'bank_facet') requireValue(row.basis === 'documented_mechanic', 'Facet mapping basis');
      else if (row.target.kind === 'scoped_experience') {
        const def = definitions.find(d => d.id === row.target.experience_id);
        requireValue(def?.bindings.some(b => b.basis === row.basis), 'Information mapping basis differs from reviewed experience');
        requireValue(row.claims.some(c => c.dimension.startsWith('D6')), 'Information mapping needs information evidence');
      }
    }
  }
  const targets = document.reviews.filter(r => r.disposition === 'reuse_same_scope').map(r => JSON.stringify(r.target));
  requireValue(new Set(targets).size === targets.length, 'Duplicate activated mapping target');
  return document.reviews;
}

// Static preparation only: reuse the runtime's exact record/mapping checks without
// creating a bank, an admission, a session, or a recommendation for this game.
export async function reviewDevelopmentArtifacts({ featureBytes, mappingBytes }) {
  const packet = parse(featureBytes), mapping = parse(mappingBytes);
  const entry = { appid: mapping.appid, feature_sha256: hash(featureBytes) };
  const game = validatePacket(packet, entry), bank = await loadBank();
  requireValue(!bank.metadata.games.some(g => g.appid === game.appid), 'Cannot replace a base development game');
  const baseFeatures = loadRecommendationFeatures(bank);
  requireValue(packet.evidence.every(e => !baseFeatures.evidence.some(base => base.id === e.id)), 'Evidence ID collision with base record');
  const bankHash = hash(readFileSync(new URL('../questions/roguelike_question_bank_v03.json', import.meta.url)));
  const rows = validateReviews(mapping, entry, bank, bankHash, game,
    loadExperienceQuestions(bank, { version: 2 }).questions, loadInformationExperiences());
  return { schema_version: 'development-artifact-review/1', appid: game.appid,
    feature_sha256: entry.feature_sha256, mapping_sha256: hash(mappingBytes), bank_sha256: bankHash,
    objective_core: Object.fromEntries(['D1', 'D2', 'D3'].map(dim => [dim, fact(game, dim).status])),
    mappings: rows.map(row => ({ id: row.id, target: structuredClone(row.target), disposition: row.disposition })),
    admission: 'not_granted', runtime_registered: false, recommendation_executed: false };
}

export async function loadDevelopmentCatalog({ catalogPath = path.join(DEVELOPMENT_ROOT, 'catalog.json'),
  approvalPath = null, approvalSha256 = null, root = DEVELOPMENT_ROOT } = {}) {
  root = realpathSync(root);
  const selected = realpathSync(catalogPath);
  requireValue(within(root, selected) && selected.endsWith('.json'), 'Catalog must be inside the dedicated development root');
  const catalogBytes = readFileSync(selected), catalog = parse(catalogBytes);
  exact(catalog, ['schema_version', 'catalog_id', 'version', 'games'], 'Development catalog');
  requireValue(catalog.schema_version === 'approved-development-catalog/1' && text(catalog.catalog_id) &&
    Number.isSafeInteger(catalog.version) && catalog.version > 0 && Array.isArray(catalog.games), 'Invalid development catalog');
  const baseBank = await loadBank(), baseFeatures = loadRecommendationFeatures(baseBank);
  const baseIds = new Set(baseBank.metadata.games.map(g => g.appid)), selectedIds = new Set(), approvalIds = new Set();
  for (const entry of catalog.games) {
    exact(entry, ['appid', 'feature_file', 'feature_sha256', 'mapping_file', 'mapping_sha256', 'approval_id'], 'Catalog entry');
    requireValue(Number.isSafeInteger(entry.appid) && entry.appid > 0 && !baseIds.has(entry.appid) && !selectedIds.has(entry.appid) &&
      text(entry.approval_id) && !approvalIds.has(entry.approval_id) && digest(entry.feature_sha256) && digest(entry.mapping_sha256), 'Duplicate/base/invalid development entry');
    selectedIds.add(entry.appid); approvalIds.add(entry.approval_id);
  }
  let approval = null;
  if (catalog.games.length) {
    requireValue(text(approvalPath) && digest(approvalSha256), 'Explicit external approval file and trusted SHA-256 required');
    const bytes = readFileSync(approvalPath);
    requireValue(hash(bytes) === approvalSha256, 'External approval SHA-256 mismatch');
    approval = parse(bytes); validateApproval(approval, catalog);
  }
  const bankHash = hash(readFileSync(new URL('../questions/roguelike_question_bank_v03.json', import.meta.url)));
  const featureHash = hash(readFileSync(new URL('../questions/roguelike_10games_features_v010.json', import.meta.url)));
  const bank = structuredClone(baseBank), features = {
    document_type: 'internal_game_features', schema_version: '0.10', dataset_role: 'development_only',
    validation_games_accessed: false, games: structuredClone(baseFeatures.games), evidence: structuredClone(baseFeatures.evidence),
  };
  const sources = new Map(), reviews = new Map(), information = [], evidenceIds = new Set(features.evidence.map(e => e.id));
  const questions = loadExperienceQuestions(baseBank, { version: 2 }).questions, definitions = loadInformationExperiences();
  for (const entry of catalog.games) {
    const featureFile = artifactPath(root, entry.feature_file), mappingFile = artifactPath(root, entry.mapping_file);
    const featureBytes = readFileSync(featureFile), mappingBytes = readFileSync(mappingFile);
    requireValue(hash(featureBytes) === entry.feature_sha256 && hash(mappingBytes) === entry.mapping_sha256, 'Approved artifact SHA-256 mismatch');
    const packet = parse(featureBytes), game = validatePacket(packet, entry);
    const rows = validateReviews(parse(mappingBytes), entry, baseBank, bankHash, game, questions, definitions);
    requireValue(packet.evidence.every(e => !evidenceIds.has(e.id)), 'Evidence ID collision with another approved/base record');
    packet.evidence.forEach(e => evidenceIds.add(e.id));
    bank.metadata.games.push({ appid: game.appid, name: game.name });
    features.games.push(game); features.evidence.push(...packet.evidence);
    sources.set(game.appid, { document: featureFile, document_sha256: entry.feature_sha256 });
    reviews.set(game.appid, rows);
    for (const [index, row] of rows.entries()) {
      const reference = `${mappingFile}#/reviews/${index}`;
      if (row.disposition !== 'reuse_same_scope') continue;
      if (row.target.kind === 'scoped_experience') {
        information.push({ ...row, appid: game.appid, mapping_reference: reference }); continue;
      }
      if (row.target.kind === 'core_experience') continue;
      const facet = bank.questions.find(q => q.id === row.target.question_id).facets.find(f => f.id === row.target.facet_id);
      facet.supported_examples.push({ game: game.name, appid: game.appid, scope_or_note: row.scope,
        source_document: featureFile, source_dimensions: row.claims.map(c => c.dimension), source_status: 'confirmed',
        mapping_reference: reference });
    }
  }
  const inputSha = hash(JSON.stringify({ catalog: hash(catalogBytes), approval: catalog.games.length ? approvalSha256 : null, bank: bankHash, features: featureHash }));
  const summary = { catalog_id: catalog.catalog_id, catalog_version: catalog.version, input_sha256: inputSha,
    catalog_sha256: hash(catalogBytes), approval_sha256: catalog.games.length ? approvalSha256 : null,
    issuer: approval?.issuer ?? null, approved_appids: [...selectedIds], automatic_candidate_inclusion: false,
    admission_isolation: 'external_result_only_no_validation_data_read' };
  const s = { bank: structuredClone(bank), features: structuredClone(features), sources, reviews, information, summary };
  if (catalog.games.length) contexts.set(bank, s);
  // Empty explicit catalogs preserve an ordinary bank, down to the default output.
  return { bank, input: structuredClone(summary) };
}

// Explicit user-requested experiment only. This does not modify/admit to a catalog,
// issue external approval, or assert holdout non-overlap. Reuses the same record,
// mapping and immutable in-memory context checks as the existing development engine.
export async function loadIsolatedDevelopmentExperiment({ experiment, featureBytes, mappingBytes,
  featureDocument, mappingDocument, baseFeatures, baseReviewedVersion }) {
  exact(experiment, ['id', 'appid', 'authorization_reference', 'dataset_role', 'holdout_overlap'], 'Isolated experiment');
  requireValue(text(experiment.id) && Number.isSafeInteger(experiment.appid) && text(experiment.authorization_reference) &&
    experiment.dataset_role === 'development_experiment_only' && experiment.holdout_overlap === 'not_checked',
  'Explicit isolated experiment scope required; no fabricated isolation clearance');
  requireValue(text(featureDocument) && text(mappingDocument), 'Experiment document references required');
  const baseBank = await loadBank(), original = loadRecommendationFeatures(baseBank);
  requireValue(!baseBank.metadata.games.some(g => g.appid === experiment.appid), 'Cannot replace a base development game');
  const entry = { appid: experiment.appid, feature_sha256: hash(featureBytes) };
  const packet = parse(featureBytes), game = validatePacket(packet, entry);
  const { loadReviewedFeatureSet } = await import('./reviewed-features.mjs');
  const reviewedVersions = baseReviewedVersion === undefined ? [1, 2] : [baseReviewedVersion];
  requireValue(isDeepStrictEqual(baseFeatures, original) || reviewedVersions.some(version =>
    isDeepStrictEqual(baseFeatures, loadReviewedFeatureSet(baseBank, { version }).features)),
  'Existing ten features must equal the unchanged original or reviewed input');
  requireValue(packet.evidence.every(e => !baseFeatures.evidence.some(base => base.id === e.id)), 'Experiment evidence ID collision');
  const bankHash = hash(readFileSync(new URL('../questions/roguelike_question_bank_v03.json', import.meta.url)));
  const rows = validateReviews(parse(mappingBytes), entry, baseBank, bankHash, game,
    loadExperienceQuestions(baseBank, { version: 2 }).questions, loadInformationExperiences());
  const bank = structuredClone(baseBank), features = structuredClone(baseFeatures);
  bank.metadata.games.push({ appid: game.appid, name: game.name });
  features.games.push(structuredClone(game)); features.evidence.push(...structuredClone(packet.evidence));
  const information = [];
  for (const [index, row] of rows.entries()) {
    if (row.disposition !== 'reuse_same_scope') continue;
    const reference = `${mappingDocument}#/reviews/${index}`;
    if (row.target.kind === 'scoped_experience') {
      information.push({ ...row, appid: game.appid, mapping_reference: reference }); continue;
    }
    if (row.target.kind === 'core_experience') continue;
    const facet = bank.questions.find(q => q.id === row.target.question_id).facets.find(f => f.id === row.target.facet_id);
    facet.supported_examples.push({ game: game.name, appid: game.appid, scope_or_note: row.scope,
      source_document: featureDocument, source_dimensions: row.claims.map(c => c.dimension), source_status: 'confirmed',
      mapping_reference: reference });
  }
  const inputSha = hash(JSON.stringify({ experiment, bank: bankHash, base: hash(JSON.stringify(baseFeatures)),
    features: entry.feature_sha256, mappings: hash(mappingBytes) }));
  const summary = { execution_scope: 'isolated_development_experiment', experiment_id: experiment.id,
    input_sha256: inputSha, approved_appids: [], experiment_appids: [game.appid],
    authorization_reference: experiment.authorization_reference, holdout_overlap: 'not_checked',
    catalog_modified: false, automatic_candidate_inclusion: false, validation_data_read: false };
  contexts.set(bank, { bank: structuredClone(bank), features,
    sources: new Map([[game.appid, { document: featureDocument, document_sha256: entry.feature_sha256 }]]),
    reviews: new Map([[game.appid, rows]]), information, summary });
  return { bank, input: structuredClone(summary) };
}

// Compose already validated isolated inputs; never admits new records or scans
// a catalog. Each constituent keeps its own feature/mapping/source validation.
export function combineIsolatedDevelopmentExperiments(inputs, { id, authorizationReference, baseFeatures, controlQuestions = null }) {
  requireValue(Array.isArray(inputs) && inputs.length > 0 && text(id) && text(authorizationReference), 'Explicit isolated input group required');
  const checked = inputs.map(input => {
    const s = state(input.bank);
    requireValue(s?.summary.execution_scope === 'isolated_development_experiment' &&
      isDeepStrictEqual(input.input, s.summary) && s.summary.experiment_appids.length === 1 &&
      s.summary.approved_appids.length === 0, 'Only registered single isolated inputs can be combined');
    return s;
  });
  const ids = checked.map(s => s.summary.experiment_appids[0]);
  requireValue(new Set(ids).size === ids.length, 'Duplicate isolated game');
  const withoutExtra = (s, appid) => {
    const bank = structuredClone(s.bank);
    bank.metadata.games = bank.metadata.games.filter(g => g.appid !== appid);
    for (const q of bank.questions) for (const f of q.facets) f.supported_examples = f.supported_examples.filter(e => e.appid !== appid);
    return bank;
  };
  const bank = withoutExtra(checked[0], ids[0]), features = structuredClone(baseFeatures);
  const sources = new Map(), reviews = new Map(), information = [], evidence = new Set(features.evidence.map(e => e.id));
  for (const [i, s] of checked.entries()) {
    const appid = ids[i];
    requireValue(baseFeatures.games.length === 10 &&
      isDeepStrictEqual(withoutExtra(s, appid), withoutExtra(checked[0], ids[0])) &&
      isDeepStrictEqual({ ...s.features, games: s.features.games.slice(0, 10),
        evidence: s.features.evidence.slice(0, baseFeatures.evidence.length) }, baseFeatures), 'Isolated base inputs differ');
    bank.metadata.games.push(structuredClone(s.bank.metadata.games.find(g => g.appid === appid)));
    features.games.push(structuredClone(s.features.games.find(g => g.appid === appid)));
    for (const e of s.features.evidence.slice(baseFeatures.evidence.length)) {
      requireValue(!evidence.has(e.id), 'Combined evidence ID collision'); evidence.add(e.id); features.evidence.push(structuredClone(e));
    }
    for (const q of bank.questions) for (const f of q.facets) {
      const original = s.bank.questions.find(row => row.id === q.id).facets.find(row => row.id === f.id);
      f.supported_examples.push(...structuredClone(original.supported_examples.filter(e => e.appid === appid)));
    }
    sources.set(appid, structuredClone(s.sources.get(appid))); reviews.set(appid, structuredClone(s.reviews.get(appid)));
    information.push(...structuredClone(s.information));
  }
  const isolatedQuestions = controlQuestions === null ? undefined
    : addIsolatedControlQuestions(controlQuestions, bank, features, reviews, sources);
  const sourceInputs = checked.map(s => s.summary.input_sha256);
  const questionSha = isolatedQuestions && hash(JSON.stringify(controlQuestions));
  const summary = { execution_scope: 'isolated_development_experiment', experiment_id: id,
    input_sha256: hash(JSON.stringify({ id, authorizationReference, sourceInputs, questionSha })), approved_appids: [], experiment_appids: ids,
    source_input_sha256: sourceInputs, authorization_reference: authorizationReference, holdout_overlap: 'not_checked',
    ...(isolatedQuestions ? { isolated_questions_sha256: questionSha } : {}),
    catalog_modified: false, automatic_candidate_inclusion: false, validation_data_read: false };
  contexts.set(bank, { bank: structuredClone(bank), features, sources, reviews, information, summary, isolatedQuestions });
  return { bank, input: structuredClone(summary) };
}

function addIsolatedControlQuestions(config, bank, features, reviews, sources) {
  exact(config, ['schema_version', 'questions'], 'Isolated control registry');
  requireValue(config.schema_version === 'isolated-control-questions/1' && Array.isArray(config.questions) &&
    config.questions.length === sources.size, 'One scoped control question per isolated game is required');
  const questions = new Map(), usedGames = new Set();
  const answerOptions = bank.questions.find(q => q.id === 'Q01').answer_options;
  for (const row of config.questions) {
    exact(row, ['appid', 'id', 'version', 'title', 'prompt', 'text', 'scope', 'evidence_ref', 'excerpt'], 'Isolated control question');
    requireValue(sources.has(row.appid) && !usedGames.has(row.appid) && /^X[A-Z0-9]*_[A-Z_]+$/.test(row.id) &&
      !questions.has(row.id) && !bank.questions.some(q => q.id === row.id) && Number.isSafeInteger(row.version) && row.version >= 1 &&
      [row.title, row.prompt, row.text, row.excerpt, row.scope, row.evidence_ref].every(text),
    'Invalid or duplicate isolated control question');
    const d1 = features.games.find(g => g.appid === row.appid).dimensions.D1;
    requireValue(d1.status === 'confirmed' && d1.evidence_ref === row.evidence_ref &&
      d1.scope === row.scope && d1.description.includes(row.excerpt), 'Isolated control requires exact confirmed D1 support');
    const facetId = row.id + '_a', experienceId = 'E_' + row.id;
    const source = sources.get(row.appid).document;
    const reference = 'isolated-control-questions/1#' + row.id;
    const target = { kind: 'bank_facet', question_id: row.id, facet_id: facetId };
    const bankQuestion = { id: row.id, dimension: 'D1', title: row.title, prompt: row.prompt,
      mode: 'independent_ratings', enabled_in_10game_mvp: true, priority: 'isolated_experiment',
      ask_when: row.scope, interpretation: row.text, answer_options: structuredClone(answerOptions),
      facets: [{ id: facetId, text: row.text, supported_examples: [{ appid: row.appid,
        game: bank.metadata.games.find(g => g.appid === row.appid).name, scope_or_note: row.scope,
        source_document: source, source_dimensions: ['D1'], source_status: 'confirmed', mapping_reference: reference }] }] };
    const experience = { id: experienceId, version: row.version, title: row.title, prompt: row.prompt,
      targets: [{ question_id: row.id, facet_id: facetId, text: row.text }], followups: [] };
    bank.questions.push(bankQuestion);
    reviews.get(row.appid).push({ id: row.id, target, disposition: 'reuse_same_scope', semantic_text: row.text,
      scope: row.scope, reason: 'Isolated game-specific control preference', reviewer: { id: 'codex', reference },
      meaning_match: 'same', scope_match: 'same', basis: 'documented_mechanic',
      claims: [{ dimension: 'D1', evidence_ref: row.evidence_ref, scope: row.scope, excerpt: row.excerpt }] });
    questions.set(row.id, { appid: row.appid, experience });
    usedGames.add(row.appid);
  }
  return questions;
}
