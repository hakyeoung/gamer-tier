// Reviewed evidence use, independent of sufficiency/status rules. No game-specific exceptions.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { validateGameMechanismPreferences, validateMechanismFeatureRef } from './game-mechanism-preferences.mjs';
import { loadRecommendationFeatures } from './recommendation.mjs';
import { exportResponseProfile } from './response-profile.mjs';
import { questionVersion } from './experience-questions.mjs';
import { createHash } from 'node:crypto';

const contexts = new WeakMap();
const required = (value, message) => { if (!value) throw new Error(message); };
const text = value => typeof value === 'string' && value.trim().length > 0;
const exact = (value, keys, label) => required(value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)), `${label}: invalid fields`);
const scopeRelations = ['same', 'direct_covers_target', 'direct_subset', 'different', 'unresolved'];
const key = row => `${row.question_id}/${row.facet_id}`;

export function loadApplicabilityReviews(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

// Explicit source validation is still strict. Reuse only accepts an append-only
// continuation: no old answer, provenance or history can silently change.
export function validateAppendOnlyProfileReuse(source, target) {
  required(source.profile.id === target.profile.id && source.profile.kind === target.profile.kind &&
    ['current_user', 'synthetic'].includes(source.profile.kind) && isDeepStrictEqual(source.profile.source, target.profile.source),
  'Profile reuse identity/source mismatch');
  required(isDeepStrictEqual(source.history, target.history.slice(0, source.history.length)), 'Profile reuse history mismatch');
  const slots = p => new Map([
    ...Object.entries(p.questions).flatMap(([qid, v]) => typeof v === 'object'
      ? Object.entries(v).map(([fid, value]) => [`${qid}/${fid}`, value]) : [[qid, v]]),
    ...Object.entries(p.core_experiences).map(([id, v]) => [`core:${id}:${v.evidence_ref}`, v.response]),
    ...Object.entries(p.experience_answers ?? {}).map(([id, v]) => [`experience:${id}`, v]),
  ]);
  const old = slots(source), now = slots(target), added = target.history.slice(source.history.length);
  for (const [key, value] of old) required(now.get(key) === value &&
    isDeepStrictEqual(source.provenance[key], target.provenance[key]), `Profile reuse existing answer/provenance changed: ${key}`);
  const introduced = [...now.keys()].filter(key => !old.has(key));
  required(source.profile.version + added.length === target.profile.version && introduced.length === added.length &&
    new Set(added.map(e => e.target)).size === added.length && added.every((e, i) => e.kind === 'answer' && e.before === null &&
      introduced.includes(e.target) && e.revision === source.profile.version + i + 1 &&
      isDeepStrictEqual(e.after, target.provenance[e.target])), 'Profile reuse version/new-answer history mismatch');
  required(now.size === Object.keys(target.provenance).length && [...now].every(([key, value]) =>
    target.provenance[key]?.value === value), 'Profile reuse response/provenance mismatch');
  const digest = p => createHash('sha256').update(JSON.stringify(p)).digest('hex');
  return { source_profile_ref: { id: source.profile.id, version: source.profile.version },
    target_profile_ref: { id: target.profile.id, version: target.profile.version },
    source_profile_sha256: digest(source), target_profile_sha256: digest(target),
    validation: 'append_only_existing_answers_provenance_and_history_unchanged', added_slots: introduced,
    original_record_rewritten: false };
}

export function createEvidenceApplicability(session, preferences, document, features = loadRecommendationFeatures(session.bank),
  { sourceSession = null } = {}) {
  const notes = validateGameMechanismPreferences(preferences, sourceSession ?? session, features);
  const reuse = sourceSession ? validateAppendOnlyProfileReuse(exportResponseProfile(sourceSession), exportResponseProfile(session)) : null;
  if (sourceSession) required(isDeepStrictEqual(sourceSession.bank, session.bank), 'Profile reuse question bank mismatch');
  exact(document, ['schema_version', 'record_version', 'profile_ref', 'preference_record_version', 'reviews'], 'Applicability reviews');
  required(document.schema_version === 'mechanism-applicability-reviews/1' && Number.isSafeInteger(document.record_version) &&
    document.record_version > 0 && isDeepStrictEqual(document.profile_ref, notes.profile_ref) &&
    document.preference_record_version === notes.record_version && Array.isArray(document.reviews), 'Applicability review version/profile mismatch');
  const ids = new Set(), bindings = new Set(), evidence = new Set(features.evidence.map(row => row.id));
  for (const review of document.reviews) {
    exact(review, ['id', 'preference_id', 'appid', 'mechanism_id', 'direct_scope', 'target', 'meaning_match', 'scope_relations',
      'general_transfer', 'reason', 'provenance'], 'Applicability review');
    const direct = notes.preferences.find(row => row.id === review.preference_id);
    required(text(review.id) && !ids.has(review.id) && direct && direct.appid === review.appid && direct.mechanism.id === review.mechanism_id &&
      isDeepStrictEqual(review.direct_scope, direct.scope), 'Review game/mechanism/direct scope mismatch');
    ids.add(review.id);
    const target = review.target;
    exact(target, ['question_id', 'facet_id', 'question_version', 'scope', 'feature_refs'], 'Reviewed target');
    const rel = direct.general_relation;
    required(rel && key(target) === key(rel) && target.question_version === questionVersion &&
      target.question_version === rel.question_version, 'Reviewed question semantic/version mismatch');
    const binding = `${direct.id}/${key(target)}`;
    required(!bindings.has(binding), 'Duplicate preference/target review'); bindings.add(binding);
    const facet = session.bank.questions.find(q => q.id === target.question_id)?.facets.find(f => f.id === target.facet_id);
    const example = facet?.supported_examples.find(e => e.appid === review.appid);
    const game = features.games.find(game => game.appid === review.appid);
    exact(target.scope, ['edition', 'mode', 'phase'], 'Target scope');
    required(example && target.scope.edition === game.edition_scope && target.scope.phase === example.scope_or_note && text(target.scope.mode) &&
      Array.isArray(target.feature_refs) && target.feature_refs.length > 0, 'Target mapping/scope mismatch');
    for (const ref of target.feature_refs) {
      validateMechanismFeatureRef(ref, game, evidence);
      required(example.source_dimensions.includes(ref.path.split('/')[2]), 'Target feature outside mapped dimensions');
    }
    required(['same', 'different', 'unresolved'].includes(review.meaning_match) &&
      (review.meaning_match !== 'same' || rel.relation !== 'different_meaning'), 'Contradictory meaning review');
    exact(review.scope_relations, ['edition', 'mode', 'phase'], 'Scope relations');
    required(Object.values(review.scope_relations).every(value => scopeRelations.includes(value)) &&
      ['not_transferable_in_target_scope', 'transferable', 'unresolved'].includes(review.general_transfer) && text(review.reason), 'Scope/transfer review required');
    exact(review.provenance, ['kind', 'reference', 'recorded_on', 'record_version'], 'Review provenance');
    required(text(review.provenance.reference) && /^\d{4}-\d{2}-\d{2}$/.test(review.provenance.recorded_on) &&
      Number.isSafeInteger(review.provenance.record_version) && review.provenance.record_version > 0 &&
      review.provenance.kind === (session.responseProfile.kind === 'synthetic' ? 'synthetic_test' : 'analysis_review'), 'Review provenance mismatch');
  }
  const token = Object.freeze({ schema_version: 'evidence-applicability-policy/1' });
  contexts.set(token, { session, notes, reviews: structuredClone(document), bank: structuredClone(session.bank),
    profile: exportResponseProfile(session), features: structuredClone(features), reuse, sourceSession,
    sourceProfile: sourceSession ? exportResponseProfile(sourceSession) : null });
  return token;
}

export function validateEvidenceApplicability(context, session, features) {
  const state = contexts.get(context);
  required(state && state.session === session && isDeepStrictEqual(state.bank, session.bank) &&
    isDeepStrictEqual(state.profile, exportResponseProfile(session)) && isDeepStrictEqual(state.features, features) &&
    (!state.sourceSession || isDeepStrictEqual(state.sourceProfile, exportResponseProfile(state.sourceSession))),
  'Evidence applicability context is missing, stale, or bound to another input/session');
}

function assess(direct, review, example, game) {
  const reasons = [];
  if (direct.general_relation.relation === 'different_meaning' || review?.meaning_match === 'different')
    return { preference_id: direct.id, state: 'maintain', reasons: ['different_meaning'] };
  if (review && Object.values(review.scope_relations).includes('different'))
    return { preference_id: direct.id, state: 'maintain', reasons: ['different_scope'] };
  if (!review) reasons.push('no_explicit_scope_review');
  else {
    if (review.meaning_match !== 'same') reasons.push('meaning_unresolved');
    for (const [axis, relation] of Object.entries(review.scope_relations))
      if (!['same', 'direct_covers_target'].includes(relation)) reasons.push(`${axis}_${relation}`);
    if (review.general_transfer !== 'not_transferable_in_target_scope') reasons.push(`general_transfer_${review.general_transfer}`);
    const targetRefs = new Set(review.target.feature_refs.flatMap(ref => ref.evidence_refs));
    if (!direct.mechanism.feature_refs.some(ref => ref.evidence_refs.some(id => targetRefs.has(id)))) reasons.push('mechanism_feature_link_unconfirmed');
    if (!review.target.feature_refs.every(ref => ref.status === 'confirmed')) reasons.push('target_feature_not_confirmed');
  }
  if (direct.evaluation_basis.kind !== 'direct_play') reasons.push('anticipated_not_direct_play');
  if (direct.response === 'unknown') reasons.push('direct_response_unknown');
  if (!direct.mechanism.feature_refs.every(ref => ref.status === 'confirmed')) reasons.push('direct_feature_not_confirmed');
  if (example?.source_status !== 'confirmed' || !example.source_dimensions.every(dim =>
    (game.dimensions[dim]?.legacy_v09 ?? game.dimensions[dim])?.status === 'confirmed')) reasons.push('general_feature_not_confirmed');
  return { preference_id: direct.id, state: reasons.length ? 'review' : 'adjustable', reasons: reasons.length ? reasons : ['explicit_direct_scope_covers_target'] };
}

// Operates only on generic objective-feature links. Core, controls/time gaps, modes and replay stay untouched.
export function applyEvidenceApplicability(context, session, game, positive, concerns) {
  const { notes, reviews, reuse } = contexts.get(context);
  const rows = notes.preferences.filter(row => row.appid === game.appid && row.general_relation !== null);
  const targets = new Map([...positive, ...concerns].filter(row => row.kind === 'objective_feature_preference_link').map(row => [key(row), row]));
  for (const row of rows) if (!targets.has(key(row.general_relation))) targets.set(key(row.general_relation), null);
  const applications = [];
  for (const [targetKey, original] of targets) {
    const directRows = rows.filter(row => key(row.general_relation) === targetKey);
    const assessments = directRows.map(row => {
      const review = reviews.reviews.find(r => r.preference_id === row.id && key(r.target) === targetKey);
      const facet = session.bank.questions.find(q => q.id === row.general_relation.question_id)?.facets.find(f => f.id === row.general_relation.facet_id);
      return { ...assess(row, review, facet?.supported_examples.find(e => e.appid === game.appid), game),
        direct_record: structuredClone(row), review: structuredClone(review ?? null) };
    });
    const candidates = assessments.filter(row => row.state === 'adjustable');
    const pending = assessments.some(row => row.state === 'review');
    const directions = new Set(candidates.map(row => row.direct_record.response));
    let state = 'maintain', action = 'keep_general', reasons = ['no_relevant_direct_response'];
    if (pending || directions.size > 1) { state = 'review'; reasons = pending ? ['unresolved_related_scope'] : ['opposed_direct_reports']; }
    else if (candidates.length) { state = 'adjustable'; reasons = ['explicit_direct_scope_covers_target']; }
    else if (assessments.length) reasons = ['different_meaning_or_scope'];
    if (state === 'adjustable' && !original) { state = 'review'; reasons = ['no_active_general_evidence']; }
    const activeDirect = [];
    if (state === 'adjustable') {
      const response = candidates[0].direct_record.response;
      if (response === original.response) action = 'keep_aligned_general';
      else {
        action = 'adjust_target_scope';
        for (const list of [positive, concerns]) { const index = list.indexOf(original); if (index !== -1) list.splice(index, 1); }
        const evidence = { kind: 'game_mechanism_direct_preference', response,
          text: candidates[0].direct_record.mechanism.label, scope_or_note: candidates[0].review.target.scope.phase,
          reviewed_scope: structuredClone(candidates[0].review.target.scope),
          mechanism_id: candidates[0].direct_record.mechanism.id, preference_ids: candidates.map(row => row.preference_id),
          mechanism_ids: [...new Set(candidates.map(row => row.direct_record.mechanism.id))],
          source_status: 'confirmed', sources: structuredClone(candidates.flatMap(row => row.direct_record.mechanism.feature_refs)),
          response_sources: structuredClone(notes.sources.filter(source => candidates.some(row => row.direct_record.source_id === source.id))),
          applicability_review_ids: candidates.map(row => row.review.id), importance: 'not_reported',
          interpretation: 'Reviewed direct-play preference for this exact game/mechanism/scope. Does not replace core/control/time answers or imply future replay satisfaction.' };
        if (response === 'like') positive.push(evidence);
        else if (response === 'avoid') concerns.push(evidence);
        activeDirect.push({ ...structuredClone(evidence), used_in_calculation: true,
          calculation_role: response === 'neutral' ? 'non_directional_target_scope' : response === 'like' ? 'positive' : 'concern' });
      }
    }
    const [questionId, facetId] = targetKey.split('/');
    applications.push({ target: targetKey, state, action, reasons,
      preserved_general_response: session.answers.get(questionId)?.[facetId] ?? null,
      preserved_general_provenance: structuredClone(session.responseProfile.entries[targetKey] ?? null),
      original_general_evidence: original ? { ...structuredClone(original), used_in_calculation: action !== 'adjust_target_scope' } : null,
      direct_assessments: assessments.map(row => ({ ...row,
        used_in_calculation: action === 'adjust_target_scope' && candidates.some(candidate => candidate.preference_id === row.preference_id) })),
      applied_direct_evidence: activeDirect,
      general_response_unchanged: true, propagation: 'this_game_and_reviewed_target_scope_only' });
  }
  return { schema_version: 'evidence-applicability-result/1', review_record_version: reviews.record_version,
    ...(reuse ? { profile_reuse: structuredClone(reuse) } : {}),
    applications, used_evidence: [...positive, ...concerns].map(row => ({ kind: row.kind,
      question_id: row.question_id ?? null, facet_id: row.facet_id ?? null,
      preference_ids: structuredClone(row.preference_ids ?? []), response: row.response ?? null })),
    experiences: structuredClone(notes.experiences.filter(row => row.appid === game.appid)),
    policy_limits: 'No automatic general-response deletion, child/parent inference, unplayed-game transfer, core sufficiency substitution, or replay prediction.' };
}
