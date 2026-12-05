// One stored DD case, using the existing applicability policy. No verdict rule.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Session } from './engine.mjs';
import { importResponseProfile, exportResponseProfile } from './response-profile.mjs';
import { recommendGames, loadRecommendationFeatures } from './recommendation.mjs';
import { createEvidenceApplicability, validateAppendOnlyProfileReuse } from './evidence-applicability.mjs';

const root = new URL('../', import.meta.url);
const paths = {
  bank: 'questions/roguelike_question_bank_v03.json',
  profile: 'recommender-mvp/experiments/game-mechanism-diagnostics-2026-11-14/responses.development.json',
  baseline_profile: 'recommender-mvp/experiments/noita-d1d2-audit-2026-11-14/responses.recovered.development.json',
  preferences: 'recommender-mvp/profiles/current-user-game-mechanisms.json',
  reviews: 'recommender-mvp/development-catalog/dd-mechanism-applicability.v2.json',
  confirmation: 'recommender-mvp/experiments/dd-campaign-application-2026-11-15/scope-confirmation.json',
};
const required = (ok, message) => { if (!ok) throw new Error(message); };
const parse = b => JSON.parse(b.toString('utf8').replace(/^\uFEFF/, ''));

export function loadDDCampaignApplication(config = null) {
  config ??= parse(readFileSync(new URL('recommender-mvp/development-catalog/dd-campaign-application.json', root)));
  const inputs = { config };
  // Only explicit known development files; a changed config cannot redirect
  // this reader to another catalog, user, candidate or holdout document.
  for (const [key, document] of Object.entries(paths)) {
    const ref = config.documents[key];
    required(ref?.document === document, `DD application source path mismatch: ${key}`);
    const bytes = readFileSync(new URL(document, root));
    required(createHash('sha256').update(bytes).digest('hex') === ref.sha256, `DD application source digest mismatch: ${key}`);
    inputs[key] = parse(bytes);
  }
  return inputs;
}

function prepare(session, features, inputs) {
  const { config, profile, baseline_profile: baseline, bank, preferences, reviews, confirmation } = inputs;
  required(config.appid === 262060 && config.preference_id === 'dd_campaign_progression', 'DD application target mismatch');
  required(session.responseProfile.id === config.profile_id && profile.response_profile.profile.version === config.source_profile_version &&
    baseline.response_profile.profile.version === config.baseline_profile_version &&
    profile.input_sha256 === baseline.input_sha256, 'DD application source/baseline profile mismatch');
  required(profile.schema_version === 'development-response/1' && baseline.schema_version === 'development-response/1', 'DD application envelope mismatch');
  const sourceSession = new Session(bank), baselineSession = new Session(bank);
  importResponseProfile(sourceSession, profile.response_profile);
  importResponseProfile(baselineSession, baseline.response_profile);
  const baselineReuse = validateAppendOnlyProfileReuse(exportResponseProfile(baselineSession), exportResponseProfile(session));
  required(confirmation.kind === 'user_scope_confirmation' && confirmation.source?.kind ===
    (session.responseProfile.kind === 'synthetic' ? 'synthetic_test' : 'user_report') &&
    confirmation.appid === config.appid && confirmation.preference_id === config.preference_id &&
    confirmation.mechanism_id === 'progression.campaign_continuity/1' && confirmation.creates_preference_response === false,
  'DD campaign scope confirmation provenance mismatch');
  const scope = confirmation.confirmed_scope;
  required(scope?.edition === 'Darkest Dungeon 1' && scope.mode === 'ordinary_base_campaign' &&
    scope.progression_changing_mods_or_special_rules === false &&
    confirmation.combat_exception?.changes_campaign_continuity === false, 'DD campaign scope unconfirmed or different');
  const direct = preferences.preferences.find(row => row.id === config.preference_id);
  required(direct?.appid === config.appid && direct.response === 'like' && direct.evaluation_basis.kind === 'direct_play' &&
    direct.mechanism.id === confirmation.mechanism_id && preferences.preferences.every(row => row.appid === config.appid),
  'DD stored campaign preference mismatch');
  const review = reviews.reviews.find(row => row.preference_id === config.preference_id);
  required(review?.provenance.reference === paths.confirmation, 'DD campaign scope review source mismatch');
  const context = createEvidenceApplicability(session, preferences, reviews, features, { sourceSession });
  return { context, trace: { state: 'validated', preference_id: direct.id,
    source_profile_ref: structuredClone(preferences.profile_ref),
    target_profile_ref: { id: session.responseProfile.id, version: session.responseProfile.version },
    baseline_reuse: baselineReuse, original_record_rewritten: false, new_preference_response_created: false,
    source_documents: structuredClone(config.documents), scope_confirmation: structuredClone(confirmation) } };
}

export function recommendWithDDCampaignReview(session, features = loadRecommendationFeatures(session.bank), { inputs = null } = {}) {
  const baseline = recommendGames(session, features);
  if (session.bank.metadata.games.length !== 10 || !session.responseProfile ||
    !inputs && (session.responseProfile.kind !== 'current_user' || session.responseProfile.id !== 'current-user-reported' ||
      session.responseProfile.version < 14)) return baseline;
  try {
    const checked = prepare(session, features, inputs ?? loadDDCampaignApplication());
    const policy = recommendGames(session, features, { evidenceApplicability: checked.context });
    const adjusted = policy.games.find(g => g.appid === 262060);
    const application = adjusted.evidence_applicability.applications.find(row => row.target === 'Q08/Q08_b');
    const trace = { ...checked.trace, state: application?.action === 'adjust_target_scope' ? 'applied' : 'retained_general',
      reasons: application?.reasons ?? ['no_matching_application'] };
    // Other games retain their complete baseline objects, including diagnostics.
    // Policy aggregate counts already reflect exactly the one DD adjustment.
    return { ...policy, games: baseline.games.map(game => game.appid === 262060
      ? { ...adjusted, stored_preference_application: trace } : game) };
  } catch (error) {
    return { ...baseline, games: baseline.games.map(game => game.appid === 262060
      ? { ...game, stored_preference_application: { state: 'retained_general', reasons: [error.message],
        original_record_rewritten: false, new_preference_response_created: false } } : game) };
  }
}

export function describeDDCampaignApplication(game) {
  const trace = game.stored_preference_application;
  if (!trace) return '';
  return trace.state === 'applied'
    ? `${game.name}: 기본 캠페인 범위를 확인한 기존 실제 플레이 like로 Q08_b 우려 한 건을 대체했습니다. 일반 avoid는 유지합니다. 시체 생성 해제는 전투 예외로 기록하며 이 장기 진행 적용을 막지 않습니다.`
    : `${game.name}: 기존 직접 경험의 적용을 보류하고 일반 근거를 유지합니다. 이유: ${trace.reasons.join(' / ')}`;
}
