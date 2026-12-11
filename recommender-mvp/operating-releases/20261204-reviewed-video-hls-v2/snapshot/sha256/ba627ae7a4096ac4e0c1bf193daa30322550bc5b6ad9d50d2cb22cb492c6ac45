// Explicit development evidence only. Never reads evaluation labels, assigns a verdict, or edits a Session.
import { validateSpatialStudy, spatialResponseFindings } from '../spatial-progression-2026-11-14/study.mjs';

export const CONDITIONS = [
  { id: 'A', preference: 'fixed_area_character_control_context', level: 'run_progression', needs: { activity_context: 'avatar_control', extent: 'fixed_area' } },
  { id: 'B', preference: 'fixed_area_strategy_context', level: 'run_progression', needs: { activity_context: 'strategic_management', extent: 'fixed_area' } },
  { id: 'C', preference: 'room_area_traversal', needs: { room_passage: 'present' } },
  { id: 'D', preference: 'place_discovery', needs: { place_discovery: 'present' } },
  { id: 'E', preference: 'route_destination_choice', needs: { route_choice: 'present' } },
  { id: 'F', preference: 'new_spaces_few_decisions_scenario', level: 'run_progression', needs: { extent: 'progressing_spaces', decision_frequency: 'few' } },
  { id: 'G', preference: 'exhaustive_hidden_search', needs: { exhaustive_search: 'present' } },
];
const FACTORS = {
  activity_context: { values: ['avatar_control', 'strategic_management', 'mixed'], axes: ['decision_opportunities', 'in_area_objectives'] },
  extent: { values: ['fixed_area', 'progressing_spaces'], axes: ['spatial_units', 'spatial_change', 'spatial_transitions'] },
  room_passage: { values: ['present', 'absent'], axes: ['spatial_transitions'] },
  place_discovery: { values: ['present', 'absent'], axes: ['place_discovery'] },
  route_choice: { values: ['present', 'absent'], axes: ['route_decisions'] },
  decision_frequency: { values: ['few', 'many'], axes: ['decision_opportunities'] },
  exhaustive_search: { values: ['present', 'absent'], axes: ['place_discovery'] },
};
const required = (v, message) => { if (!v) throw new Error(message); };
const text = v => typeof v === 'string' && v.trim().length > 0;
const exact = (v, keys) => required(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length &&
  keys.every(k => Object.hasOwn(v, k)), 'Unexpected spatial scope fields');
const strength = { unknown: 0, partial: 1, confirmed: 2 };

export function validateScopes(document, spatial, interview, bank) {
  validateSpatialStudy(spatial, bank);
  spatialResponseFindings(interview);
  exact(document, ['schema_version', 'record_version', 'feature_record_version', 'interview_record_version', 'scopes']);
  required(document.schema_version === 'spatial-shadow-scopes/1' && document.record_version === 1 &&
    document.feature_record_version === spatial.record_version && document.interview_record_version === interview.record_version &&
    Array.isArray(document.scopes), 'Spatial scope version mismatch');
  const ids = new Set();
  for (const scope of document.scopes) {
    exact(scope, ['id', 'appid', 'edition', 'mode', 'phase', 'unit', 'level', 'review', 'factors']);
    const game = spatial.games.find(g => g.appid === scope.appid);
    required(game && text(scope.id) && !ids.has(scope.id) && ['edition', 'mode', 'phase', 'unit'].every(k => text(scope[k])) &&
      ['run_progression', 'encounter', 'inter_wave'].includes(scope.level), 'Scoped allowed game/unit required'); ids.add(scope.id);
    exact(scope.review, ['meaning_match', 'scope_match', 'reference', 'reason']);
    required(['same', 'unresolved'].includes(scope.review.meaning_match) && ['same', 'unresolved'].includes(scope.review.scope_match) &&
      text(scope.review.reference) && text(scope.review.reason), 'Explicit spatial meaning/scope review required');
    exact(scope.factors, Object.keys(FACTORS));
    for (const [name, factor] of Object.entries(scope.factors)) {
      exact(factor, ['value', 'status', 'claim_refs']);
      required(Object.hasOwn(strength, factor.status) && Array.isArray(factor.claim_refs) &&
        factor.claim_refs.every(text), 'Spatial factor status/reference required');
      const claims = factor.claim_refs.map(id => game.claims.find(c => c.id === id));
      required(claims.every(c => c && FACTORS[name].axes.includes(c.axis)), 'Factor references wrong game/axis');
      if (factor.status === 'unknown') required(factor.value === null, 'Unknown factor is not absence');
      else required(FACTORS[name].values.includes(factor.value) && claims.length > 0 &&
        claims.every(c => strength[c.status] >= strength[factor.status]), 'Factor cannot promote source claims');
    }
  }
  return structuredClone(document);
}

export function assessSpatialCondition(condition, scope, preference) {
  const factors = Object.entries(condition.needs).map(([key, value]) => ({ key, expected: value, ...scope.factors[key] }));
  let state, reason;
  if (factors.some(f => f.key === 'activity_context' && f.status === 'confirmed' && f.value === 'mixed')) { state = 'deferred'; reason = 'mixed_activity_requires_phase_review'; }
  else if (factors.some(f => f.status === 'confirmed' && f.value !== f.expected)) { state = 'not_applicable'; reason = 'confirmed_condition_not_met'; }
  else if (condition.level && scope.level !== condition.level) { state = 'deferred'; reason = 'spatial_duration_or_unit_mismatch'; }
  else if (scope.review.meaning_match !== 'same' || scope.review.scope_match !== 'same') { state = 'deferred'; reason = 'meaning_or_scope_unresolved'; }
  else if (factors.some(f => f.status !== 'confirmed')) { state = 'deferred'; reason = 'objective_partial_or_unknown'; }
  else if (!preference || preference.response === 'unknown') { state = 'deferred'; reason = 'user_preference_unknown'; }
  else { state = 'matched'; reason = 'reviewed_condition_and_direct_conditional_preference'; }
  return { state, reason, objective_factors: factors, used_in_shadow: state === 'matched',
    evidence_role: state !== 'matched' ? null : { like: 'positive', avoid: 'concern', neutral: 'neutral' }[preference.response] };
}

export function buildSpatialShadow({ session, spatial, interview, scopes, baseline }) {
  const checked = validateScopes(scopes, spatial, interview, session.bank);
  const findings = spatialResponseFindings(interview);
  const preferences = new Map(findings.conditional_preferences.map(p => [p.id, p]));
  return { schema_version: 'spatial-shadow-report/1', execution_scope: 'explicit_development_shadow',
    official_result_changed: false, final_verdict_policy: 'not_defined_evidence_only',
    source_contract: spatial.schema_version, interview_record_version: interview.record_version,
    games: baseline.games.filter(g => checked.scopes.some(s => s.appid === g.appid)).map(game => {
      const applications = checked.scopes.filter(s => s.appid === game.appid).flatMap(scope => CONDITIONS.map(condition => {
        const pref = preferences.get(condition.preference), result = assessSpatialCondition(condition, scope, pref), factors = result.objective_factors;
        const base = { condition: condition.id, scope_id: scope.id, scope: { edition: scope.edition, mode: scope.mode, phase: scope.phase, unit: scope.unit, level: scope.level },
          preference_id: condition.preference, preference_response: pref?.response ?? 'unknown',
          response_source: pref?.response_source ?? null, evaluation_basis: pref?.evaluation_basis ?? null,
          preference_conditions: pref?.conditions ?? [], preference_limits: pref?.limits ?? [], review: scope.review,
          objective_factors: factors, used_in_official_calculation: false };
        return { ...base, ...result,
          source_claims: spatial.games.find(g => g.appid === game.appid).claims.filter(c => factors.some(f => f.claim_refs.includes(c.id))) };
      }));
      return { appid: game.appid, name: game.name, official_status: game.status, official_positive: structuredClone(game.positive),
        official_concerns: structuredClone(game.concerns), official_blocking: game.missing.filter(m => m.blocking_worth_trying),
        spatial_positive: applications.filter(a => a.evidence_role === 'positive'),
        spatial_concerns: applications.filter(a => a.evidence_role === 'concern'),
        spatial_neutral: applications.filter(a => a.evidence_role === 'neutral'),
        deferred: applications.filter(a => a.state === 'deferred'), applications,
        unresolved_discovery_constraint: applications.some(d => d.condition === 'D' && d.state === 'matched' &&
          applications.some(g => g.condition === 'G' && g.scope_id === d.scope_id && g.state === 'deferred')),
        shadow_final_status: 'not_assigned', ranking: 'not_performed',
        limitation: 'Spatial evidence is scoped and may overlap. No summing, concern cancellation, game-intention prediction or replacement of mandatory core answers.' };
    }),
    limitation: 'Evaluation labels are not inputs. Conditional preferences are not observed satisfaction. No new supported/caution/conflict policy is defined.' };
}
