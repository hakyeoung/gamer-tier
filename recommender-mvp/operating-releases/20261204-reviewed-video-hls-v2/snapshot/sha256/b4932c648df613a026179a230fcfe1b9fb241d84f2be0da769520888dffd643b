import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { validateRecommendationFeatures } from './recommendation.mjs';
import { admissionSummary } from './development-catalog.mjs';

const registryURL = new URL('./activity-groups/v1.json', import.meta.url);
const dimensions = new Set(['D1', 'D2', 'D3', 'D4', 'D5', 'D6A', 'D6B']);
const objectiveKinds = new Set(['legacy_feature', 'external_mechanic']);
const structuredPaths = new Map([
  ['D4', /^(?:growth_operations\/\d+(?:\/results\/\d+)?|configuration_context\/\d+)$/],
  ['D5', /^(?:challenge_units\/\d+|reset_events\/\d+\/(?:lost_state|retained_state)|persistent_state\/\d+\/(?:state|condition)|progression\/\d+\/(?:condition|effect))$/],
]);
const hash = value => createHash('sha256').update(value).digest('hex');
const id = value => typeof value === 'string' && /^[a-z][a-z0-9_]*$/.test(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nonemptyArray = value => Array.isArray(value) && value.length > 0;
const compare = (a, b) => a === b ? 0 : a < b ? -1 : 1;
const subset = (items, allowed) => items.every(item => allowed.includes(item));
const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
const hasOnly = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));

function unique(items, key, message) {
  const index = new Map();
  for (const item of items) {
    const value = key(item);
    requireValue(!index.has(value), message);
    index.set(value, item);
  }
  return index;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!object(value)) return value;
  return Object.fromEntries(Object.keys(value).sort(compare).map(key => [key, canonical(value[key])]));
}

function validList(value, check) {
  return nonemptyArray(value) && value.every(check) && new Set(value).size === value.length;
}

function validateScope(scope, label) {
  requireValue(hasOnly(scope, ['edition', 'platform', 'mode', 'phases', 'detail']) &&
    scope.edition === 'base_game' && scope.platform === 'pc' && scope.mode === 'solo' &&
    validList(scope.phases, id) && text(scope.detail), label + ' has an invalid scope');
  return { ...scope, phases: [...scope.phases].sort(compare) };
}

function validateInputs(document, { bank, features, featureInput }) {
  requireValue(hasOnly(document, ['schema_version', 'reviewed_feature_version', 'runtime_sha256', 'groups', 'anchor_hints']) &&
    document.schema_version === 'activity-groups/1' && document.reviewed_feature_version === 2 &&
    nonemptyArray(document.groups), 'Invalid activity group document schema or version');
  requireValue(featureInput?.feature_set === 'reviewed' && featureInput.version === 2 &&
    featureInput.document === 'recommender-mvp/reviewed-features/v2.json' &&
    hex(document.runtime_sha256) && document.runtime_sha256 === featureInput.runtime_sha256 &&
    object(features) && document.runtime_sha256 === hash(JSON.stringify(features)), 'Reviewed v2 runtime fingerprint mismatch');
  requireValue(bank?.metadata?.games?.length === 10, 'Activity groups require the existing ten-game development catalog');
  validateRecommendationFeatures(features, bank);
}

function resolveFact(game, dimension, recordPath, label) {
  const entry = game.dimensions[dimension];
  const dimensionFact = entry?.legacy_v09 ?? entry;
  if (recordPath === undefined) {
    return {
      fact: dimensionFact, refs: [dimensionFact?.evidence_ref], value: dimensionFact?.description,
      sourceScope: dimensionFact?.scope, dimensionStatus: dimensionFact?.status,
    };
  }
  requireValue(typeof recordPath === 'string' && structuredPaths.get(dimension)?.test(recordPath),
    label + ' has an invalid structured fact path for its dimension');
  const [collection, index, field, nestedIndex] = recordPath.split('/');
  const parent = entry?.[collection]?.[Number(index)];
  const fact = field === 'results' ? parent?.results?.[Number(nestedIndex)] : field ? parent?.[field] : parent;
  requireValue(fact, label + ' refers to a missing structured fact');
  const sourcePhases = parent.phases ?? (collection === 'challenge_units' ? [parent.kind] : undefined);
  const scopeParts = collection === 'challenge_units' ? [parent.parent_unit_id, parent.id]
    : sourcePhases ? [parent.unit_id, ...sourcePhases]
      : [parent.unit_id ?? parent.from_unit_id, parent.to_unit_id, dimensionFact?.scope];
  const sourceScope = scopeParts.filter(Boolean).join(' / ');
  return { fact, refs: fact.evidence_refs, value: fact.value, sourceScope, sourcePhases, dimensionStatus: dimensionFact?.status };
}

function validateEvidence(entry, game, scope, claims, sources, label) {
  requireValue(hasOnly(entry, ['claim_id', 'dimension', 'evidence_ref', 'record_path', 'phases', 'source_scope', 'basis']) &&
    claims.has(entry.claim_id) && dimensions.has(entry.dimension) && text(entry.evidence_ref) &&
    validList(entry.phases, id) && text(entry.source_scope) && text(entry.basis), label + ' has malformed claim evidence');
  const claim = claims.get(entry.claim_id);
  requireValue(claim.dimensions.includes(entry.dimension) && subset(entry.phases, claim.phases) &&
    subset(entry.phases, scope.phases), label + ' has evidence outside the required claim or member scope');

  // Status belongs to the selected record. The evidence source and parent
  // dimension are provenance, and cannot promote an unknown child record.
  const resolved = resolveFact(game, entry.dimension, entry.record_path, label);
  requireValue(resolved.fact?.status === 'confirmed' && text(resolved.value), label + ' requires a confirmed fact');
  requireValue(resolved.refs?.includes(entry.evidence_ref) && objectiveKinds.has(sources.get(entry.evidence_ref)?.kind),
    label + ' has an unlinked objective evidence ID for this game and record');
  requireValue(entry.source_scope === resolved.sourceScope &&
    (!resolved.sourcePhases || subset(entry.phases, resolved.sourcePhases)), label + ' has a source scope mismatch');
  // Free-text gameplay claims and scope narrowing are curated in v1.json.
  // Exact provenance and phase checks here do not prove the prose claim.
  return {
    ...entry, phases: [...entry.phases].sort(compare), fact_status: resolved.fact.status,
    dimension_status: resolved.dimensionStatus, fact_text: resolved.value,
  };
}

function validateGroup(group, games, sources) {
  requireValue(hasOnly(group, ['id', 'version', 'title', 'summary', 'scope', 'required_claims', 'members']) &&
    id(group.id) && Number.isSafeInteger(group.version) && group.version > 0 &&
    text(group.title) && text(group.summary) && nonemptyArray(group.required_claims) && nonemptyArray(group.members),
  'Invalid activity group');
  const groupKey = group.id + '@' + group.version;
  const scope = validateScope(group.scope, groupKey);
  const claims = unique(group.required_claims.map(claim => {
    requireValue(hasOnly(claim, ['id', 'description', 'phases', 'dimensions']) && id(claim.id) &&
      text(claim.description) && validList(claim.phases, id) && subset(claim.phases, scope.phases) &&
      validList(claim.dimensions, dim => dimensions.has(dim)), groupKey + ' has an invalid required claim');
    return { ...claim, phases: [...claim.phases].sort(compare), dimensions: [...claim.dimensions].sort(compare) };
  }), claim => claim.id, groupKey + ' has duplicate required claims');
  requireValue(subset(scope.phases, [...claims.values()].flatMap(claim => claim.phases)), groupKey + ' has a phase without a required claim');
  const members = unique(group.members.map(member => {
    requireValue(hasOnly(member, ['appid', 'reason', 'scope', 'status', 'evidence']) && games.has(member.appid) &&
      text(member.reason) && member.status === 'confirmed' && nonemptyArray(member.evidence),
    groupKey + ' has an invalid member or AppID outside the development catalog');
    const label = groupKey + '/' + member.appid;
    const memberScope = validateScope(member.scope, label);
    // Each member must cover the phases advertised by this group. Edition
    // details can narrow the common default scope for the specific game.
    requireValue(subset(memberScope.phases, scope.phases) && subset(scope.phases, memberScope.phases),
      label + ' has a group/member scope mismatch');
    const evidence = member.evidence.map(link => validateEvidence(link, games.get(member.appid), memberScope, claims, sources, label));
    const key = link => [link.claim_id, link.dimension, link.record_path ?? '', link.evidence_ref, ...link.phases].join('|');
    unique(evidence, key, label + ' has duplicate claim evidence');
    for (const claim of claims.values()) {
      const covered = evidence.filter(link => link.claim_id === claim.id).flatMap(link => link.phases);
      requireValue(subset(claim.phases, covered), label + ' lacks evidence for required claim ' + claim.id);
    }
    return { ...member, scope: memberScope, evidence: evidence.sort((a, b) => compare(key(a), key(b))) };
  }), member => member.appid, groupKey + ' has a duplicate member AppID');
  return {
    ...group, scope, group_key: groupKey,
    required_claims: [...claims.values()].sort((a, b) => compare(a.id, b.id)),
    members: [...members.values()].sort((a, b) => a.appid - b.appid),
    has_comparison_candidates: members.size > 1,
  };
}

export function validateActivityGroups(document, inputs) {
  validateInputs(document, inputs);
  return validateRegistry(document, inputs);
}

export function validateIsolatedActivityGroups(document, inputs) {
  const admission = admissionSummary(inputs.bank);
  requireValue(admission?.execution_scope === 'isolated_development_experiment' &&
    admission.holdout_overlap === 'not_checked' && admission.approved_appids.length === 0 &&
    admission.experiment_appids.length > 0 &&
    inputs.featureInput?.feature_set === 'isolated_reviewed' && inputs.featureInput.version === 2,
  'Explicit expanded reviewed context required');
  requireValue(hasOnly(document, ['schema_version', 'reviewed_feature_version', 'runtime_sha256', 'groups', 'anchor_hints',
    'catalog_input_sha256', 'base_registry_sha256', 'activity_review_sha256']) &&
    document.schema_version === 'activity-groups/isolated/1' && document.reviewed_feature_version === 2 &&
    document.catalog_input_sha256 === admission.input_sha256 && hex(document.activity_review_sha256) &&
    document.runtime_sha256 === inputs.featureInput.runtime_sha256 &&
    document.runtime_sha256 === hash(JSON.stringify(inputs.features)) && nonemptyArray(document.groups),
  'Expanded activity registry fingerprint mismatch');
  validateRecommendationFeatures(inputs.features, inputs.bank);
  const baseBytes = readFileSync(registryURL);
  const base = JSON.parse(baseBytes.toString('utf8'));
  const added = new Set(admission.experiment_appids);
  const projected = document.groups.map(group => ({ ...group, members: group.members.filter(member => !added.has(member.appid)) }));
  requireValue(document.base_registry_sha256 === hash(baseBytes) &&
    isDeepStrictEqual(projected, base.groups) && isDeepStrictEqual(document.anchor_hints, base.anchor_hints),
  'Isolated activity registry must preserve existing definitions, memberships and hints');
  return validateRegistry(document, inputs, {
    catalog_input_sha256: document.catalog_input_sha256,
    base_registry_sha256: document.base_registry_sha256,
    activity_review_sha256: document.activity_review_sha256,
  });
}

function validateRegistry(document, inputs, isolated = {}) {
  const games = new Map(inputs.features.games.map(game => [game.appid, game]));
  const sources = new Map(inputs.features.evidence.map(source => [source.id, source]));
  const groups = document.groups.map(group => validateGroup(group, games, sources))
    .sort((a, b) => compare(a.id, b.id));
  unique(groups, group => group.id, 'Duplicate activity group ID (one active version per ID)');
  const byGroupKey = new Map(groups.map(group => [group.group_key, group]));
  const groupKeysByAppid = new Map([...games.keys()].sort(compare).map(appid => [appid, []]));
  for (const group of groups) {
    for (const member of group.members) groupKeysByAppid.get(member.appid).push(group.group_key);
  }

  const hints = document.anchor_hints === undefined ? [] : document.anchor_hints;
  requireValue(Array.isArray(hints), 'Invalid anchor hints');
  const anchorPairs = hints.map(hint => {
    requireValue(hasOnly(hint, ['appid', 'group_keys']) && groupKeysByAppid.has(hint.appid) &&
      validList(hint.group_keys, text) && subset(hint.group_keys, groupKeysByAppid.get(hint.appid)),
    'Invalid anchor hint: the game must belong to every referenced group');
    return [hint.appid, [...hint.group_keys]];
  }).sort((a, b) => a[0] - b[0]);
  unique(anchorPairs, pair => pair[0], 'Duplicate anchor hint AppID');
  const anchorHintsByAppid = new Map(anchorPairs);

  const overlapByGroupKey = new Map(groups.map(group => [group.group_key, new Map()]));
  for (const group of groups) {
    const overlaps = overlapByGroupKey.get(group.group_key);
    for (const other of groups) {
      if (other === group) continue;
      const shared = group.members.filter(member => groupKeysByAppid.get(member.appid).includes(other.group_key))
        .map(member => member.appid);
      if (shared.length) overlaps.set(other.group_key, shared);
    }
  }
  const fingerprint = hash(JSON.stringify(canonical({
    schema_version: document.schema_version, reviewed_feature_version: document.reviewed_feature_version,
    runtime_sha256: document.runtime_sha256, groups, anchor_hints: [...anchorHintsByAppid], ...isolated,
  })));
  return {
    schema_version: document.schema_version, reviewed_feature_version: document.reviewed_feature_version,
    runtime_sha256: document.runtime_sha256, groups, byGroupKey, groupKeysByAppid, overlapByGroupKey,
    anchorHintsByAppid, fingerprint, holdout_overlap: 'not_checked', ...isolated,
  };
}

export function loadActivityGroups(inputs) {
  const document = JSON.parse(readFileSync(registryURL, 'utf8'));
  return validateActivityGroups(document, inputs);
}
