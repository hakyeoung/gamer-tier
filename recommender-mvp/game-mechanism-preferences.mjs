// Separate explicit records, never Session answers. Diagnostics are the default;
// the opt-in reviewed applicability policy may consume them as scoped evidence.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { RATINGS } from './policy.mjs';
import { questionVersion } from './experience-questions.mjs';
import { loadRecommendationFeatures, validateRecommendationFeatures } from './recommendation.mjs';

const requireValue = (v, message) => { if (!v) throw new Error(message); };
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = v => typeof v === 'string' && v.trim().length > 0;
const texts = v => Array.isArray(v) && v.every(text);
const exact = (v, keys, label) => requireValue(object(v) && Object.keys(v).length === keys.length &&
  keys.every(k => Object.hasOwn(v, k)), `${label}: invalid fields`);
const sourceKinds = ['user_report', 'user_correction', 'synthetic_test'];

function validateBasis(basis) {
  exact(basis, ['kind', 'evidence'], 'Evaluation basis');
  requireValue(['direct_play', 'anticipated'].includes(basis.kind) && texts(basis.evidence) && basis.evidence.length > 0 &&
    basis.evidence.every(m => ['direct_play', 'video', 'screenshot', 'description'].includes(m)) &&
    (basis.kind === 'direct_play' ? basis.evidence.every(m => m === 'direct_play') : !basis.evidence.includes('direct_play')),
  'Direct experience and anticipated preference must remain distinct');
}

// A reference is checked against an already loaded/admitted game's facts; no arbitrary file reads.
export function validateMechanismFeatureRef(ref, game, evidence) {
  exact(ref, ['path', 'quote', 'status', 'evidence_refs'], 'Feature reference');
  requireValue(typeof ref.path === 'string' && /^\/dimensions\/D[1-6][AB]?(?:\/[A-Za-z0-9_]+)*$/.test(ref.path), 'Feature path required');
  let fact = game;
  for (const key of ref.path.slice(1).split('/')) fact = fact?.[key];
  requireValue(object(fact) && text(ref.quote) && (fact.description ?? fact.value) === ref.quote && fact.status === ref.status,
    'Feature reference text/status mismatch');
  const refs = fact.evidence_refs ?? (fact.evidence_ref ? [fact.evidence_ref] : []);
  requireValue(texts(ref.evidence_refs) && ref.evidence_refs.length > 0 && isDeepStrictEqual(ref.evidence_refs, refs) &&
    refs.every(id => evidence.has(id)), 'Feature evidence reference mismatch');
}

export function validateGameMechanismPreferences(document, session, features = loadRecommendationFeatures(session.bank)) {
  validateRecommendationFeatures(features, session.bank);
  exact(document, ['schema_version', 'record_version', 'dataset_role', 'profile_ref', 'sources', 'preferences', 'experiences'], 'Mechanism preferences');
  requireValue(document.schema_version === 'game-mechanism-preferences/1' && document.dataset_role === 'development_only' &&
    Number.isSafeInteger(document.record_version) && document.record_version > 0, 'Mechanism record contract/version');
  exact(document.profile_ref, ['id', 'version'], 'Profile reference');
  requireValue(session.responseProfile && document.profile_ref.id === session.responseProfile.id &&
    document.profile_ref.version === session.responseProfile.version, 'Mechanism records require the exact loaded profile ID/version');
  requireValue(Array.isArray(document.sources) && Array.isArray(document.preferences) && Array.isArray(document.experiences), 'Record arrays required');
  const games = new Map(features.games.map(g => [g.appid, g]));
  const evidence = new Set(features.evidence.map(e => e.id)), sources = new Map(), ids = new Set();
  for (const source of document.sources) {
    exact(source, ['id', 'kind', 'reference', 'recorded_on', 'record_version', 'raw_statements'], 'Record source');
    requireValue(text(source.id) && !sources.has(source.id) && sourceKinds.includes(source.kind) && text(source.reference) &&
      /^\d{4}-\d{2}-\d{2}$/.test(source.recorded_on) && Number.isSafeInteger(source.record_version) && source.record_version > 0 &&
      texts(source.raw_statements) && source.raw_statements.length > 0, 'Invalid source/provenance');
    requireValue(session.responseProfile.kind === 'synthetic' ? source.kind === 'synthetic_test' :
      session.responseProfile.kind === 'current_user' && source.kind !== 'synthetic_test', 'Actual/synthetic record source mismatch');
    sources.set(source.id, source);
  }
  function record(row) {
    requireValue(text(row.id) && !ids.has(row.id), 'Duplicate or missing record ID'); ids.add(row.id);
    requireValue(Number.isSafeInteger(row.appid) && games.has(row.appid), 'Mechanism record game must be in the approved development input');
    requireValue(text(row.statement) && sources.get(row.source_id)?.raw_statements.includes(row.statement), 'Statement/source mismatch');
    validateBasis(row.evaluation_basis);
  }
  for (const row of document.preferences) {
    exact(row, ['id', 'appid', 'mechanism', 'scope', 'response', 'evaluation_basis', 'source_id', 'statement', 'general_relation', 'part_of'], 'Mechanism preference');
    record(row);
    exact(row.mechanism, ['id', 'label', 'feature_definition_version', 'feature_refs', 'reference_limits'], 'Mechanism');
    requireValue(text(row.mechanism.id) && text(row.mechanism.label) && row.mechanism.feature_definition_version === '0.10' &&
      Array.isArray(row.mechanism.feature_refs) && row.mechanism.feature_refs.length > 0 && texts(row.mechanism.reference_limits), 'Mechanism definition/reference required');
    for (const ref of row.mechanism.feature_refs) validateMechanismFeatureRef(ref, games.get(row.appid), evidence);
    exact(row.scope, ['edition', 'unit', 'conditions'], 'Mechanism scope');
    requireValue(text(row.scope.edition) && text(row.scope.unit) && texts(row.scope.conditions) && RATINGS.includes(row.response), 'Scope and explicit rating required');
    requireValue(row.part_of === null || text(row.part_of), 'Part-of record reference must be explicit');
    if (row.general_relation !== null) {
      const rel = row.general_relation;
      exact(rel, ['question_id', 'facet_id', 'question_version', 'relation', 'rationale', 'review_reference'], 'General question relation');
      const question = session.bank.questions.find(q => q.id === rel.question_id);
      requireValue(question?.facets?.some(f => f.id === rel.facet_id) && rel.question_version === questionVersion &&
        ['same_meaning_same_scope', 'narrower_scope', 'different_meaning'].includes(rel.relation) && text(rel.rationale) && text(rel.review_reference),
      'Reviewed question meaning/scope relation required');
    }
  }
  const byId = new Map(document.preferences.map(row => [row.id, row]));
  for (const row of document.preferences) {
    requireValue(row.part_of === null || (byId.has(row.part_of) && byId.get(row.part_of).appid === row.appid), 'Part-of must reference the same game');
    const seen = new Set([row.id]); let parent = row.part_of;
    while (parent !== null) { requireValue(!seen.has(parent), 'Cyclic part-of relation'); seen.add(parent); parent = byId.get(parent).part_of; }
  }
  for (const row of document.experiences) {
    exact(row, ['id', 'appid', 'kind', 'scope', 'statement', 'evaluation_basis', 'source_id'], 'Experience note');
    record(row);
    requireValue(['affective_experience', 'past_behavior'].includes(row.kind) && text(row.scope) && row.evaluation_basis.kind === 'direct_play',
      'Reported play experience kind/scope required; no rating is inferred');
  }
  return structuredClone(document);
}

export function loadGameMechanismPreferences(file, session) {
  return validateGameMechanismPreferences(JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')), session);
}

// Exact keys only: parent/child records never transfer ratings to one another.
export function preferencesForMechanism(document, appid, mechanismId) {
  return structuredClone(document.preferences.filter(row => row.appid === appid && row.mechanism.id === mechanismId));
}

export function gameMechanismDiagnostics(session, document, recommendation) {
  const data = validateGameMechanismPreferences(document, session);
  const ids = new Set([...data.preferences, ...data.experiences].map(row => row.appid));
  return { schema_version: 'game-mechanism-diagnostics/1', record_version: data.record_version,
    profile_ref: data.profile_ref, sources: data.sources, recommendation_input: false,
    games: recommendation.games.filter(game => ids.has(game.appid)).map(game => {
      const preferences = data.preferences.filter(row => row.appid === game.appid);
      return { appid: game.appid, name: game.name, official_status: game.status, official_rule: game.worth_trying.rule,
        direct_mechanism_preferences: preferences.map(row => ({ ...row, used_in_recommendation: false, usage: 'diagnostic_only' })),
        experiences: data.experiences.filter(row => row.appid === game.appid).map(row => ({ ...row, used_in_recommendation: false, inferred_rating: null })),
        scope_reviews: preferences.filter(row => row.general_relation !== null).map(row => {
          const rel = row.general_relation;
          const matched = [...game.positive, ...game.concerns].filter(e => e.question_id === rel.question_id && e.facet_id === rel.facet_id);
          const response = session.answers.get(rel.question_id)?.[rel.facet_id] ?? null;
          const opposed = (response === 'avoid' && row.response === 'like') || (response === 'like' && row.response === 'avoid');
          return { preference_id: row.id, mechanism_id: row.mechanism.id, relation: structuredClone(rel),
            general_response: response, game_specific_response: row.response,
            general_evidence: matched.map(e => ({ ...e, used_in_recommendation: true })),
            general_response_provenance: structuredClone(session.responseProfile.entries[`${rel.question_id}/${rel.facet_id}`] ?? null),
            assessment: rel.relation === 'different_meaning' ? 'different_meaning_not_a_direct_comparison' :
              opposed ? rel.relation === 'narrower_scope' ? 'different_scope_applicability_requires_review' : 'same_scope_opposed_reports_require_review' : 'no_opposed_direction_reported',
            creates_recommendation_conflict: false, automatic_override: false };
        }),
        interpretation_limit: 'General evidence remains in the official calculation. Game-specific records describe their exact scope only; no value, causality, priority, or replay intent is inferred.' };
    }) };
}
