import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { loadActivityGroups, validateIsolatedActivityGroups } from './activity-groups.mjs';
import { normalizeReferenceInput } from './reference-input.mjs';

const ownership = new Set(['yes', 'no', 'unknown']);
const anchorFields = new Set(['appid', 'owned', 'played', 'source']);
const options = [
  { value: 'more', label: '비슷한 활동의 게임을 더 찾고 싶어요' },
  { value: 'not_now', label: '지금은 비슷한 게임에 관심이 없어요' },
  { value: 'unknown', label: '잘 모르겠어요' },
];

function invalidAnchors() {
  throw Object.assign(new Error('개발용 게임 한 개의 보유·플레이 경험을 확인해 주세요.'), { code: 'invalid_activity_anchors' });
}

export function setupActivityDiscovery(anchors, inputs) {
  return setup(anchors, inputs, () => loadActivityGroups(inputs));
}

export function setupIsolatedActivityDiscovery(anchors, inputs, document) {
  return setup(anchors, inputs, () => validateIsolatedActivityGroups(document, inputs));
}

export function setupReleaseActivityDiscovery(anchors, inputs, registry) {
  return setup(anchors, inputs, () => registry);
}

export function setupReferenceDiscovery(referenceInput, inputs, registry, { trustedObservations } = {}) {
  const normalized = normalizeReferenceInput(referenceInput, inputs.bank.metadata.games, { trustedObservations });
  return new ActivityDiscovery(normalized.anchors.map(appid => normalized.library_snapshot.find(row => row.appid === appid)),
    registry, inputs.bank.metadata.games, normalized);
}

function setup(anchors, inputs, registry) {
  if (!Array.isArray(anchors) || anchors.length > 1) invalidAnchors();
  const normalized = Array.from(anchors, anchor => {
    if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor) ||
        Object.keys(anchor).some(key => !anchorFields.has(key)) ||
        !Number.isSafeInteger(anchor.appid) || !inputs.bank.metadata.games.some(game => game.appid === anchor.appid) ||
        !ownership.has(anchor.owned) || !ownership.has(anchor.played) || anchor.source !== 'self_report' ||
        (anchor.owned !== 'yes' && anchor.played !== 'yes')) invalidAnchors();
    return { appid: anchor.appid, owned: anchor.owned, played: anchor.played, source: anchor.source };
  });
  return normalized.length ? new ActivityDiscovery(normalized, registry(), inputs.bank.metadata.games) : null;
}

function requiredAppids(task) {
  if (task.kind === 'core_experience') return [task.question.appid];
  return [...new Set(task.reason.blocking_targets.map(gap => gap.appid))];
}

export function calculateActivityScope({ registry, excludedGroupKeys = [], interestedGroupKeys = [], restoredAppids = [] }) {
  const active = [...new Set(excludedGroupKeys)].sort();
  const interested = [...new Set(interestedGroupKeys)].sort();
  for (const key of [...active, ...interested]) {
    if (!registry.byGroupKey.has(key)) throw new Error('Unknown activity group: ' + key);
  }
  const restored = new Set(restoredAppids);
  const hiddenGames = [], remainingAppids = [], restoredGames = [];
  const appids = [...registry.groupKeysByAppid.keys()].sort((a, b) => a - b);
  for (const appid of appids) {
    const memberships = registry.groupKeysByAppid.get(appid);
    const excludedBy = active.filter(key => memberships.includes(key));
    if (excludedBy.length) {
      const game = { appid, excluded_by: excludedBy, interested_in: interested.filter(key => memberships.includes(key)) };
      if (!restored.has(appid)) {
        hiddenGames.push(game);
        continue;
      }
      restoredGames.push(game);
    }
    remainingAppids.push(appid);
  }
  return { active_exclusion_keys: active, hidden_games: hiddenGames, remaining_appids: remainingAppids, restored_games: restoredGames,
    restored_appids: appids.filter(appid => restored.has(appid)) };
}

class ActivityDiscovery {
  #registry;
  #anchor;
  #anchorName;
  #gameNames;
  #task;
  #response;
  #reference;
  #groups;
  #newCandidates = false;

  constructor(anchors, registry, games, reference = null) {
    this.#reference = reference;
    this.#registry = registry;
    this.#anchor = anchors[0];
    this.#gameNames = new Map(games.map(game => [game.appid, game.name]));
    this.#anchorName = this.#gameNames.get(this.#anchor?.appid);
    this.setup = {
      schema_version: 'activity-discovery/1', anchors,
      reviewed_feature_version: registry.reviewed_feature_version,
      feature_runtime_sha256: registry.runtime_sha256, registry_fingerprint: registry.fingerprint, policy_id: 'fine',
      ...(registry.catalog_input_sha256 ? { catalog_input_sha256: registry.catalog_input_sha256,
        registry_schema_version: registry.schema_version } : {}),
    };
    if (reference) {
      const keys = [...new Set(reference.anchors.flatMap(appid => registry.groupKeysByAppid.get(appid)))].sort();
      this.#groups = keys.map(key => ({ group_key: key, version: registry.byGroupKey.get(key).version,
        source_appids: reference.anchors.filter(appid => registry.groupKeysByAppid.get(appid).includes(key)) }));
      Object.assign(this.setup, { schema_version: 'activity-discovery/2', anchors: reference.anchors,
        library_snapshot: reference.library_snapshot, selection_rule: 'user_activity_choice/1',
        bonus_targets: 'include_reference_games/1', groups: structuredClone(this.#groups),
        reference_input_sha256: createHash('sha256').update(JSON.stringify(reference)).digest('hex') });
      if (reference.anchor_selection !== undefined) this.setup.anchor_selection = reference.anchor_selection;
    }
  }

  useNewCandidates() { this.#newCandidates = true; }

  choosePrompt(paths, remaining, eligibility) {
    if (this.#task || remaining < 2) return null;
    if (this.#reference) return this.chooseActivity(remaining, eligibility);
    const anchor = this.#anchor;
    // The activity exposure costs one slot, in addition to all still-required questions.
    const reachable = new Set(paths.filter(path => path.required_question_count <= remaining - 1).map(path => path.appid));
    const hints = this.#registry.anchorHintsByAppid.get(anchor.appid) ?? [];
    const choices = (this.#registry.groupKeysByAppid.get(anchor.appid) ?? []).map(key => {
      const group = this.#registry.byGroupKey.get(key);
      const peers = group.members.filter(member => member.appid !== anchor.appid && reachable.has(member.appid))
        .map(member => member.appid);
      const index = hints.indexOf(key);
      return { group, peers, rank: index < 0 ? hints.length : index };
    }).filter(choice => choice.peers.length > 0);
    choices.sort((a, b) => a.rank - b.rank || b.peers.length - a.peers.length || a.group.group_key.localeCompare(b.group.group_key, 'en'));
    if (!choices.length) return null;
    const { group, peers } = choices[0];
    return {
      kind: 'activity_group', key: 'activity:' + group.group_key,
      question: { id: group.id, version: group.version, group_key: group.group_key, anchor_appid: anchor.appid,
        title: group.title, prompt: this.#anchorName + '의 활동입니다. ' + group.summary + ' 이런 활동이 있는 게임을 더 찾고 싶나요?',
        targets: [], options: structuredClone(options) },
      reason: { rule: 'reviewed_anchor_activity_with_reachable_peers', anchor_appid: anchor.appid,
        group_key: group.group_key, comparison_appids: peers, remaining_questions: remaining, activity_exposure_cost: 1 },
    };
  }

  chooseActivity(remaining, { candidates, statuses, answerableGames }) {
    const eligible = new Set(candidates.filter(task => task.priority[0]).flatMap(requiredAppids)
      .filter(appid => statuses.get(appid) === 'insufficient' && answerableGames.has(appid)));
    const choices = this.#groups.map(origin => {
      const group = this.#registry.byGroupKey.get(origin.group_key);
      const targets = group.members.map(member => member.appid).filter(appid => eligible.has(appid));
      return { value: group.group_key, label: group.title, description: group.summary,
        source_appids: [...origin.source_appids], source_games: origin.source_appids.map(appid => this.scopeGame(appid)),
        target_appids: targets, comparison_appids: targets.filter(appid => !origin.source_appids.includes(appid)),
        disabled: targets.length === 0 };
    });
    if (!choices.some(choice => !choice.disabled)) return null;
    return { kind: 'activity_group', key: 'activity:choice@2',
      question: { id: 'activity_choice', version: 2, title: '탐색할 활동 선택',
        prompt: '선택한 게임에서 어떤 플레이를 더 찾아보고 싶으신가요?', targets: [],
        options: [...choices.filter(choice => !this.#newCandidates || !choice.disabled), { value: 'no_focus', label: '특별히 정해진 활동 없음' },
          { value: 'unknown', label: '잘 모르겠음' }] },
      reason: { rule: 'user_activity_choice/1', remaining_questions: remaining, activity_exposure_cost: 1 } };
  }

  interestedKey() {
    if (this.#reference) return this.#groups.some(group => group.group_key === this.#response) ? this.#response : null;
    return this.#response === 'more' ? this.#task.question.group_key : null;
  }

  present(task, planned) {
    if (!isDeepStrictEqual(task, this.#task ?? planned) || task.kind !== 'activity_group')
      throw new Error('현재 시도에서 해당 활동 질문을 제시할 수 없습니다.');
    this.#task ??= structuredClone(task);
  }

  answer(task, value) {
    const allowed = this.#reference ? this.#task?.question.options : options;
    if (!this.#task || !isDeepStrictEqual(task, this.#task) || !(value === null || allowed.some(option => option.value === value && !option.disabled)))
      throw new Error('제시된 활동 질문과 응답 값을 확인해 주세요.');
    this.#response = value;
  }

  scopeGroup(key) {
    const memberships = this.#reference ? this.#groups.map(group => group.group_key) : this.#registry.groupKeysByAppid.get(this.#anchor.appid) ?? [];
    return memberships.includes(key) ? this.#registry.byGroupKey.get(key) : undefined;
  }

  calculateScope(excludedGroupKeys, restoredAppids) {
    const key = this.interestedKey();
    const interestedGroupKeys = key ? [key] : [];
    return calculateActivityScope({ registry: this.#registry, excludedGroupKeys, interestedGroupKeys, restoredAppids });
  }

  scopeGame(appid) {
    return this.#gameNames.has(appid) ? { appid, name: this.#gameNames.get(appid) } : undefined;
  }

  scopeControls(scope) {
    const keys = this.#reference ? this.#groups.map(group => group.group_key) : this.#registry.groupKeysByAppid.get(this.#anchor.appid);
    return {
      registry_fingerprint: this.setup.registry_fingerprint,
      ...(this.#reference ? { anchors: this.#reference.anchors.map(appid => this.scopeGame(appid)) } : { anchor: this.scopeGame(this.#anchor.appid) }),
      groups: keys.map(key => {
        const group = this.scopeGroup(key);
        return { key, title: group.title, summary: group.summary, scope: group.scope.detail,
          members: group.members.map(member => this.scopeGame(member.appid)),
          active: scope.active_exclusion_keys.includes(key),
          interested: this.interestedKey() === key };
      }),
    };
  }

  describeScope({ active_exclusion_keys, hidden_games, remaining_appids, restored_games, restored_appids }) {
    const names = game => ({ ...this.scopeGame(game.appid), ...game });
    return {
      active_exclusion_keys,
      hidden_games: hidden_games.map(names),
      remaining_games: remaining_appids.map(appid => this.scopeGame(appid)),
      remaining_count: remaining_appids.length,
      ...(this.#reference ? { excluded_anchors: hidden_games.filter(game => this.#reference.anchors.includes(game.appid)).map(names) }
        : { anchor_excluded: hidden_games.some(game => game.appid === this.#anchor.appid) }),
      restored_games: restored_games.map(names),
      restored_appids,
    };
  }

  prioritize(candidates, statuses, answerableGames) {
    const response = this.#reference && this.interestedKey() ? 'more' : this.#response;
    if (response !== 'more' && response !== 'not_now') return;
    const groupKey = this.#reference ? this.interestedKey() : this.#task.question.group_key;
    const peers = new Set(this.#registry.byGroupKey.get(groupKey).members.map(member => member.appid));
    if (!this.#reference) peers.delete(this.#anchor.appid);
    const active = appid => statuses.get(appid) === 'insufficient' && answerableGames.has(appid);
    for (const task of candidates) {
      const priority = task.priority;
      const matching = priority[0] ? requiredAppids(task).filter(appid => peers.has(appid) && active(appid)) : [];
      if (response === 'more') {
        task.priority = [priority[0], Number(matching.length > 0), ...priority.slice(1)];
      } else {
        // A shared question keeps its baseline tie-break if it still serves any other eligible game.
        const otherBinding = task.kind === 'experience' && task.question.bindings.some(binding =>
          binding.usable && active(binding.appid) && !peers.has(binding.appid));
        const penalty = matching.length > 0 && !otherBinding;
        task.priority = [...priority.slice(0, -1), penalty ? -1 : 0, priority.at(-1)];
        if (!penalty) continue;
      }
      if (matching.length) task.reason.activity_interest = { policy_id: 'fine', group_key: groupKey,
        response, appids: matching };
    }
  }

  snapshot() {
    return { setup: structuredClone(this.setup), group_key: this.#reference ? this.interestedKey() : this.#task?.question.group_key ?? null,
      ...(this.#reference ? { group_responses: this.interestedKey() ? { [this.interestedKey()]: 'more' } : {} } : {}),
      question_exposures: this.#task ? 1 : 0, ...(this.#response !== undefined ? { response: this.#response } : {}) };
  }
}
