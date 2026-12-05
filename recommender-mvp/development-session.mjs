// Batch development evaluation using the existing recommendation engine.
import { isDeepStrictEqual } from 'node:util';
import { Session } from './engine.mjs';
import { recommendGames } from './recommendation.mjs';
import { importResponseProfile } from './response-profile.mjs';
import { admissionSummary, mappingReviews } from './development-catalog.mjs';
import { gameMechanismDiagnostics } from './game-mechanism-preferences.mjs';
import { createEvidenceApplicability } from './evidence-applicability.mjs';

const requireValue = (value, message) => { if (!value) throw new Error(message); };

export function createDevelopmentSession(input, responseEnvelope = null, { features = undefined } = {}) {
  const admitted = admissionSummary(input.bank);
  if (admitted) requireValue(isDeepStrictEqual(input.input, admitted), 'Catalog context metadata was changed');
  const session = new Session(input.bank);
  if (responseEnvelope !== null) {
    requireValue(responseEnvelope?.schema_version === 'development-response/1' &&
      Object.keys(responseEnvelope).length === 3 &&
      responseEnvelope.input_sha256 === input.input.input_sha256 &&
      responseEnvelope.response_profile?.schema_version === 'response-profile/1',
    'Explicit versioned response profile bound to this development input is required');
    importResponseProfile(session, responseEnvelope.response_profile, features);
  }
  return session;
}

export function developmentReport(session, input, { mechanismPreferences = null, applicabilityReviews = null } = {}) {
  const current = admissionSummary(session.bank);
  if (current) requireValue(isDeepStrictEqual(current, input.input), 'Development report/catalog mismatch');
  const recommendation = recommendGames(session);
  const diagnose = recommendation => recommendation.games.map(game => {
    const byCategory = (...categories) => game.missing.filter(row => categories.includes(row.remediation.category));
    const review = mappingReviews(session.bank, game.appid);
    return { appid: game.appid, name: game.name, status: game.status,
      user_response_gaps: byCategory('user_preference', 'core_experience_preference', 'control_time_preference'),
      objective_feature_gaps: byCategory('objective_feature'),
      question_mapping_gaps: byCategory('mapping_scope_review'),
      unsupported_judgments: byCategory('unsupported_judgment'),
      mapping_reviews: review,
      experiences_not_expressible: review?.filter(row => row.disposition === 'not_expressible') ?? [],
      unable_to_judge: !game.worth_trying.assessable,
      blocking_reasons: game.missing.filter(row => row.blocking_worth_trying),
      rule: game.worth_trying.rule };
  });
  requireValue(applicabilityReviews === null || mechanismPreferences !== null, 'Explicit mechanism preferences are required for the applicability policy');
  const policyRecommendation = applicabilityReviews === null ? null : recommendGames(session, undefined, {
    evidenceApplicability: createEvidenceApplicability(session, mechanismPreferences, applicabilityReviews) });
  return { schema_version: 'development-comparison-report/1', input: structuredClone(input.input),
    response_source: session.responseProfile ? { id: session.responseProfile.id, version: session.responseProfile.version,
      kind: session.responseProfile.kind } : null,
    automatic_candidate_inclusion: false, recommendation, diagnostics: diagnose(recommendation),
    ...(policyRecommendation === null ? {} : { policy_recommendation: policyRecommendation, policy_diagnostics: diagnose(policyRecommendation) }),
    ...(mechanismPreferences === null ? {} : {
      game_mechanism_diagnostics: gameMechanismDiagnostics(session, mechanismPreferences, recommendation) }) };
}

export function compareDevelopmentGames(report, leftId, rightId) {
  requireValue(Number.isSafeInteger(leftId) && Number.isSafeInteger(rightId) && leftId !== rightId,
    'Two distinct admitted game IDs required');
  const games = [leftId, rightId].map(id => {
    const game = report.recommendation.games.find(game => game.appid === id);
    requireValue(game, `Game is not in this approved development input: ${id}`);
    return { ...game, diagnostics: report.diagnostics.find(d => d.appid === id) };
  });
  return { schema_version: 'development-pair/1', left: games[0], right: games[1],
    relative_fit: { status: 'not_determined', winner_appid: null },
    limitation: 'Recommendation evidence and missing information are compared; no ranking or user intention label is inferred.' };
}
