import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { randomBytes, randomUUID, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createPilot, startCandidateStage, pilotSnapshot, feedbackRecord } from '../user-test/session.mjs';
import {SupportedFirstQuestions,QUESTION_POLICY_B} from '../adaptive-supported-b.mjs';
import { answerTarget, skipTarget, questionTargets } from '../user-test/questionnaire.mjs';
import { slotKey } from '../experience-questions.mjs';
import { atomicJSON, checkpointFiles } from '../user-test/storage.mjs';
import { RATINGS } from '../policy.mjs';
import { STATUS_LABELS } from '../recommendation.mjs';
import { webConfig } from './config.mjs';
import { Analytics, handoffCommitted } from './analytics.mjs';
import { presentationFor } from './presentation.mjs';
import { CatalogReleases, CatalogReleaseError } from '../catalog-releases.mjs';
import { normalizeReferenceInput } from '../reference-input.mjs';
import { questionPresentation, questionScope } from './question-presentation.mjs';
import { questionMediaSnapshot, validQuestionMediaSnapshot } from './question-media.mjs';
import { ReferenceExamples, REFERENCE_RESULT_CONTRACT } from './reference-examples.mjs';
import { SteamImportError, validateSteamReference } from './steam-import.mjs';
import { CANDIDATE_POLICY, CANDIDATE_RESULT_CONTRACT, validateCandidateContext,
  applyCandidateScope, candidateAppids } from '../candidate-context.mjs';

export class WebError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const requireInput = (ok, message = '입력 형식을 확인해 주세요.') => { if (!ok) throw new WebError(400, message); };
const object = x => x && typeof x === 'object' && !Array.isArray(x);
export function fields(value, allowed) {
  requireInput(object(value) && Object.keys(value).every(k => allowed.includes(k)));
}
const digest = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const attemptId = state => state.attempt_id ?? state.id;
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/;
const isAnswer = event => event.type === 'answer' || event.type === 'edit' || event.type === 'group_response';
const staged = state => state.question_policy === QUESTION_POLICY_B;
function enableB(pilot) {
  pilot.planner = new SupportedFirstQuestions(pilot.session,{features:pilot.features,registryVersion:2,maxQuestions:12,activity:pilot.activity});
  if(pilot.candidateContext) applyCandidateScope(pilot);
  return pilot;
}
function reconcileBudget(state) {
  if(!staged(state))return;
  state.question_budget.current=state.events.filter(e=>e.type==='budget_extended').at(-1)?.to??12;
  state.budget_pause=null;
}
function referenceFromSetup(setup) {
  if (setup?.schema_version !== 'activity-discovery/2') return undefined;
  return { version: 2, library_snapshot: setup.library_snapshot, anchors: setup.anchors,
    ...(setup.anchor_selection === undefined ? {} : { anchor_selection: setup.anchor_selection }) };
}
const idFromHash = hash => `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
function options({ kind, question }) {
  if (kind === 'activity_group') return question.options;
  return question.mode === 'single_choice'
    ? question.answer_codes.map((value, i) => ({ value, label: question.answer_options[i] }))
    : RATINGS.map((value, i) => ({ value, label: ['마음에 들 것 같다', '피하고 싶다', '상관없다', '잘 모르겠다'][i] }));
}
const activityRestoreError = () => new WebError(401,
  '저장 당시의 활동 그룹 또는 질문 선택 설정을 복구할 수 없습니다. 새 세션으로 시작해 주세요.', 'activity_setup_changed');
const scopePolicy = 'exclude_verified_activity_groups/1';
const scopeSource = 'explicit_activity_scope';
const scopeFields = ['attempt_id', 'revision', 'registry_fingerprint', 'action'];
const scopeTypes = new Map([['apply', 'scope_applied'], ['revoke_group', 'scope_revoked'],
  ['restore_game', 'game_restored'], ['remove_restore', 'restore_revoked']]);
const scopeEventTypes = new Set(scopeTypes.values());
const groupChange = type => type === 'scope_applied' || type === 'scope_revoked';
const isScopeEvent = event => scopeEventTypes.has(event.type);
const hexDigest = value => typeof value === 'string' && /^[\da-f]{64}$/.test(value);
const scopeUsed = state => state.events.some(isScopeEvent);
const staleScope = () => new WebError(409, '미리보기와 현재 적용 범위가 일치하지 않습니다. 범위를 다시 미리 확인해 주세요.', 'activity_scope_stale');
const scopePaused = () => new WebError(409, '내부 활동 범위를 변경한 시도에서는 이 작업을 할 수 없습니다.', 'activity_scope_paused');
const resultRestoreError = () => new WebError(500, '저장 당시의 추천 결과를 복구할 수 없습니다. 새 세션으로 시작해 주세요.', 'activity_result_changed');
const fixedResult = () => new WebError(409, '확정한 추천 결과는 변경할 수 없습니다. 범위를 바꾸려면 새 시도로 시작해 주세요.', 'activity_result_finalized');
const resultId = state => state.result_id ?? digest(`${state.id}:${state.results_delivered_at}`);
const resultContract = 'web-result-integrity/1';
const candidateContracts = [CANDIDATE_RESULT_CONTRACT, REFERENCE_RESULT_CONTRACT];
const resultContracts = [resultContract, ...candidateContracts];
const referenceRegistry = new ReferenceExamples();
const referenceRestoreError = () => new WebError(401, '저장된 질문 사례를 복구할 수 없습니다. 기존 응답은 보존됩니다.', 'reference_presentation_changed');
const candidateRestricted = state => Boolean(state.candidate_context?.excluded_appids.length);
const candidateRestoreError = () => new WebError(401, '저장 당시의 신규 추천 후보를 확인할 수 없습니다. 기존 기록은 보존됩니다.', 'candidate_context_changed');
const legacyGeneralResult = state => state.phase !== 'questions' && !scopeUsed(state) &&
  state.result_contract === undefined && state.result_integrity === undefined;
const resultSections = ['main', 'more_supported', 'conditional', 'needs_review', 'excluded'];
const exposedSections = resultSections.slice(0, 3);
const ids = games => games.map(game => game.appid);
const cardIds = list => Object.fromEntries(resultSections.map(key => [key, ids(list[key])]));
const exposedIds = list => exposedSections.flatMap(key => ids(list[key]));
const supportedCount = list => list.main.length + list.more_supported.length;
const resultCards = list => Object.fromEntries(resultSections.map(key => [key, list[key].map(gameView)]));
const feedbackOrder = (appids, games) => appids.filter(appid => games.some(game => game.appid === appid));
const feedbackFields = ['revision', 'result_id', 'submission_id', 'games', 'service'];
function hiddenSummary({ active_exclusion_keys, hidden_games }) {
  return { count: hidden_games.length, groups: active_exclusion_keys, appids: ids(hidden_games), games: hidden_games };
}
function validateFeedbackGames(games, displayed) {
  requireInput(Array.isArray(games) && games.length <= 10);
  const selected = new Set();
  for (const game of games) {
    fields(game, ['appid', 'familiarity', 'interest', 'wishlist_consideration', 'purchase_consideration', 'comment']);
    requireInput(displayed.includes(game.appid) && !selected.has(game.appid), '실제로 제공된 추천 게임만 평가할 수 있습니다.');
    selected.add(game.appid);
  }
}
function scopeInput(body, applying) {
  const action = body?.action === undefined && !applying ? 'apply' : body?.action;
  const type = scopeTypes.get(action);
  const isGroup = groupChange(type);
  const allowed = [...scopeFields, isGroup ? 'group_key' : 'appid'];
  fields(body, applying ? [...allowed, 'preview_id'] : allowed);
  requireInput(typeof body.attempt_id === 'string' && uuid.test(body.attempt_id) &&
    Number.isSafeInteger(body.revision) && body.revision >= 0 && hexDigest(body.registry_fingerprint) && type &&
    (isGroup ? typeof body.group_key === 'string' && body.group_key.length > 0 && body.group_key.length <= 100
      : Number.isSafeInteger(body.appid) && body.appid > 0) && (!applying || hexDigest(body.preview_id)));
  return { action, type };
}

function changeScope(pilot, { type, group_key, appid }) {
  const current = pilot.activityScope;
  const exclusions = new Set(current.active_exclusion_keys);
  const restored = new Set(current.restored_appids);
  if (type === 'scope_applied') {
    if (exclusions.has(group_key)) return null;
    exclusions.add(group_key);
  } else if (type === 'scope_revoked') {
    if (!exclusions.delete(group_key)) return null;
  } else if (type === 'game_restored') {
    if (!current.hidden_games.some(game => game.appid === appid)) return null;
    restored.add(appid);
  } else if (!restored.delete(appid)) return null;
  return pilot.activity.calculateScope([...exclusions], [...restored]);
}

function questionSlot(task, index) {
  return task.kind === 'experience' ? slotKey(questionTargets(task)[index]) : task.key;
}
function applyAnswer(pilot, shown, value) {
  if (shown.task.kind === 'activity_group') {
    pilot.planner.answerActivity(shown.task, value);
    const { active_exclusion_keys, restored_appids } = pilot.activityScope;
    pilot.activityScope = pilot.activity.calculateScope(active_exclusion_keys, restored_appids);
    return;
  }
  const target = questionTargets(shown.task)[shown.index];
  if (value === null) return skipTarget(pilot, shown.task, target);
  return answerTarget(pilot, shown.task, target, value);
}
const context = rows => (rows ?? []).map(r => ({ dimension: r.dimension, description: r.description, status: r.status, scope: r.scope }));
function questionView(task, index, id, presentation, mediaSnapshot) {
  const q = task.question, target = questionTargets(task)[index];
  // Only explicit game-specific questions may use that game's footage. Generic
  // preference questions can bind several games; do not pick an example by name.
  const copy = task.kind === 'core_experience' ? presentationFor(q.appid) : null;
  const legacyHelp = copy?.media.length ? { introduction: copy.introduction,
    media: copy.media.map(({ scene_review, reviewed_on, ...media }) => media) } : null;
  const gameplay_help = mediaSnapshot === undefined ? legacyHelp : structuredClone(mediaSnapshot.gameplay_help);
  return { id, title: q.title ?? q.name ?? '게임의 주요 활동', prompt: q.prompt ?? q.text,
    target: target?.text ?? (task.kind === 'activity_group' ? q.title : '이 주요 활동 묶음에 대한 예상 선호'), options: options(task),
    context: context(q.context), kind: task.kind, gameplay_help, question_scope: questionScope(task),
    ...(presentation ? { presentation: structuredClone(presentation) } : {}) };
}
function gameView(game) {
  const evidence = rows => (rows ?? []).map(r => ({ text: r.text ?? r.kind, response: r.response,
    scope: r.scope_or_note ?? r.scope }));
  return { appid: game.appid, name: game.name, status: game.status, status_label: STATUS_LABELS[game.status],
    activities: context(game.core_experience_question?.context ?? game.objective_core),
    positive: evidence(game.positive), concerns: evidence(game.concerns),
    missing: (game.missing ?? []).map(r => ({ text: r.text, category: r.remediation?.category,
      user_answerable: Boolean(r.remediation?.question_resolvable), required: Boolean(r.blocking_worth_trying) })),
    presentation: presentationFor(game.appid),
    edition_scope: game.edition_scope, steam_url: `https://store.steampowered.com/app/${game.appid}/` };
}

// One process, no shared mutable recommendation session. A bounded journal restores
// the existing planner; web-state.json is the authoritative atomic commit marker.
export class WebSessions {
  #scopeSecret;
  #releases;
  #defaultReleaseId;
  #referenceExamples;

  constructor({ root = webConfig().root, synthetic = false, environment = synthetic ? 'synthetic' : webConfig().environment,
    analyticsRoot = join(root, '_analytics'), save = atomicJSON, exportFiles = checkpointFiles,
    now = () => Date.now(), ttl = 7 * 86400000, activityScopeTesting = false,
    releases = new CatalogReleases(), defaultReleaseId = webConfig().defaultReleaseId, candidatePolicy = CANDIDATE_POLICY,
    referenceExamples = candidatePolicy === null ? null : referenceRegistry, analytics = null, questionPolicy = QUESTION_POLICY_B } = {}) {
    if (!['synthetic', 'development', 'production'].includes(environment) || synthetic !== (environment === 'synthetic')) throw new Error('Invalid server analytics classification');
    if (typeof activityScopeTesting !== 'boolean' || (activityScopeTesting && !synthetic))
      throw new Error('Activity scope testing requires an explicitly opted-in synthetic server');
    if (activityScopeTesting) this.#scopeSecret = randomBytes(32);
    if (candidatePolicy !== null && candidatePolicy !== CANDIDATE_POLICY) throw new Error('Unsupported candidate policy');
    this.candidatePolicy = candidatePolicy;
    if(![null,QUESTION_POLICY_B].includes(questionPolicy))throw new Error('Unsupported question policy');
    this.questionPolicy=questionPolicy;
    if (referenceExamples !== null && candidatePolicy === null) throw new Error('Reference cues require candidate policy');
    this.#referenceExamples = referenceExamples;
    this.#releases = releases;
    this.#defaultReleaseId = defaultReleaseId;
    this.root = root; this.synthetic = synthetic; this.save = save; this.exportFiles = exportFiles; this.now = now; this.ttl = ttl;
    this.analytics = analytics ?? new Analytics({ root: analyticsRoot, environment, now });
    this.analytics.repair(root);
    this.locks = new Map();
  }
  get activityScopeTesting() { return this.#scopeSecret !== undefined; }
  async #defaultRelease() {
    try { return await this.#releases.load(this.#defaultReleaseId); }
    catch (error) {
      if (!(error instanceof CatalogReleaseError)) throw error;
      throw new WebError(503, '현재 추천 릴리스를 확인할 수 없습니다. 나중에 다시 시도해 주세요.', error.code);
    }
  }
  async anchorGames() {
    const { features } = await this.#defaultRelease();
    return features.games.map(({ appid, name }) => ({ appid, name }));
  }
  async preparationRelease() { return this.#defaultRelease(); }
  async serialized(id, operation) {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const running = previous.catch(() => {}).then(operation);
    this.locks.set(id, running);
    try { return await running; } finally { if (this.locks.get(id) === running) this.locks.delete(id); }
  }
  read(credential, { handoff = false } = {}) {
    const match = /^([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})\.([\w-]{43})$/.exec(credential ?? '');
    if (!match) throw new WebError(401, '세션을 복구할 수 없습니다. 새로 시작해 주세요.');
    let state;
    try { state = JSON.parse(readFileSync(join(this.root, match[1], 'web-state.json'), 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) throw new WebError(401, '세션이 없거나 복구할 수 없습니다. 새로 시작해 주세요.');
      throw error;
    }
    if (!['pilot-web/1','pilot-web/2'].includes(state.schema_version) || state.id !== match[1] || !/^[\da-f]{64}$/.test(state.token_hash ?? '') ||
      !timingSafeEqual(Buffer.from(digest(match[2])), Buffer.from(state.token_hash)) || !Number.isFinite(state.expires_at) || state.expires_at <= this.now())
      throw new WebError(401, '세션이 만료되었거나 소유권을 확인할 수 없습니다. 새로 시작해 주세요.');
    if ((!handoff && state.handoff) || !handoffCommitted(this.root, state))
      throw new WebError(401, '이 기기의 이전 세션은 종료되었습니다.');
    return state;
  }
  async restore(state) {
    if(staged(state) ? state.schema_version!=='pilot-web/2'||state.question_budget?.version!=='staged-budget/1'||state.question_budget.initial!==12||state.question_budget.maximum!==20||![12,16,20].includes(state.question_budget.current)
      : state.schema_version!=='pilot-web/1'||state.question_policy!==undefined||state.question_budget!==undefined)
      throw new WebError(401,'저장 당시의 질문 정책과 예산을 복구할 수 없습니다.','question_contract_changed');
    const setup = state.activity_setup;
    if (setup && !['activity-discovery/1', 'activity-discovery/2'].includes(setup.schema_version)) throw activityRestoreError();
    const scoped = scopeUsed(state);
    const finalizedScope = scoped && ['results', 'complete'].includes(state.phase);
    if (finalizedScope ? !object(state.result_scope) : state.result_scope !== undefined || (scoped && state.phase !== 'questions'))
      throw resultRestoreError();
    if ((state.result_contract !== undefined && !resultContracts.includes(state.result_contract)) ||
        (state.phase === 'questions' ? state.result_integrity !== undefined
          : (state.result_contract !== undefined) !== (state.result_integrity !== undefined)))
      throw resultRestoreError();
    const hasCandidates = state.candidate_policy !== undefined || state.candidate_context !== undefined || candidateContracts.includes(state.result_contract);
    if (hasCandidates && (state.candidate_policy !== CANDIDATE_POLICY || !object(state.candidate_context) ||
        !candidateContracts.includes(state.result_contract))) throw candidateRestoreError();
    const hasReference = state.reference_presentation !== undefined || state.result_contract === REFERENCE_RESULT_CONTRACT;
    if (hasReference) {
      if (!hasCandidates || state.result_contract !== REFERENCE_RESULT_CONTRACT) throw referenceRestoreError();
      try { referenceRegistry.entries(state.reference_presentation); } catch { throw referenceRestoreError(); }
    }
    let release;
    try { release = await this.#releases.forSession(state); }
    catch (error) {
      if (!(error instanceof CatalogReleaseError)) throw error;
      throw new WebError(401, '저장 당시의 추천 릴리스를 확인할 수 없습니다. 기존 응답은 보존되며 새 독립 세션을 시작할 수 있습니다.', error.code);
    }
    let pilot;
    try {
      const trusted = state.steam_import === undefined ? {} : validateSteamReference(referenceFromSetup(setup),
        state.steam_import, release.receipt, release.input.bank.metadata.games);
      pilot = await createPilot({ synthetic: state.synthetic,
        ...(referenceFromSetup(setup) ? { referenceInput: referenceFromSetup(setup) } : { anchors: setup?.anchors }),
        trustedObservations: trusted.trustedObservations, release, candidatePolicy: hasCandidates ? CANDIDATE_POLICY : null });
      if(staged(state))enableB(pilot);
    } catch (error) {
      if (setup !== undefined) throw activityRestoreError();
      throw error;
    }
    if (!isDeepStrictEqual(setup, pilot.activity?.setup)) throw activityRestoreError();
    if (hasCandidates) {
      try { validateCandidateContext(state.candidate_context, pilot); }
      catch { throw candidateRestoreError(); }
    }
    pilot.id = attemptId(state); pilot.createdAt = state.attempt_created_at ?? state.created_at;
    Object.assign(pilot.session.responseProfile, structuredClone(state.profile));
    pilot.feedback.session_id = pilot.id;
    const records = new Map();
    if (pilot.activity) pilot.activityScope = pilot.activity.calculateScope([]);
    let lastScopeRevision = -1;
    let lastBudgetRevision=-1;
    let budgetCheckpoint=null;
    for (const event of state.events) {
      if(event.type==='budget_checkpoint') {
        if(!staged(state)||event.limit!==pilot.planner.maxQuestions||![12,16].includes(event.limit)||pilot.planner.exposureCount()!==event.limit)
          throw new WebError(401,'질문 단계 기록을 복구할 수 없습니다.','question_contract_changed');
        budgetCheckpoint=event.limit;continue;
      }
      if(event.type==='budget_extended') {
        if(!staged(state)||budgetCheckpoint!==event.from||!uuid.test(event.request_id??'')||event.from!==pilot.planner.maxQuestions||event.to!==event.from+4||event.to>20||pilot.planner.exposureCount()!==event.from||!Number.isSafeInteger(event.from_revision)||event.from_revision<=lastBudgetRevision||event.from_revision>=state.revision)
          throw new WebError(401,'질문 연장 기록을 복구할 수 없습니다.','question_contract_changed');
        pilot.planner.maxQuestions=event.to;lastBudgetRevision=event.from_revision;budgetCheckpoint=null;continue;
      }
      if (event.type === 'present' && event.presentation && event.presentation.schema_version !== 'question-presentation/1')
        throw new WebError(401, '저장된 질문 표시 버전을 복구할 수 없습니다.', 'question_presentation_changed');
      if (event.type === 'present') {
        let expected = null;
        try { if (hasReference) expected = referenceRegistry.exampleFor(state.reference_presentation, pilot, event.task, event.index); }
        catch { throw referenceRestoreError(); }
        if (!isDeepStrictEqual(event.presentation?.reference_example ?? null, expected)) throw referenceRestoreError();
      }
      if (event.type === 'present' && event.question_media !== undefined && !validQuestionMediaSnapshot(event.question_media, event.task, event.index))
        throw new WebError(401, '저장된 질문 영상을 복구할 수 없습니다. 기존 응답은 보존됩니다.', 'question_media_changed');
      if (isScopeEvent(event)) {
        const validTarget = groupChange(event.type)
          ? pilot.activity?.scopeGroup(event.group_key)?.version === event.group_version && Number.isSafeInteger(event.group_version)
          : pilot.activity?.scopeGame(event.appid);
        if (state.synthetic !== true || !validTarget ||
            event.attempt_id !== pilot.id || event.registry_fingerprint !== setup.registry_fingerprint ||
            event.scope_policy !== scopePolicy || event.source !== scopeSource ||
            !hexDigest(event.preview_id) || typeof event.at !== 'string' || !Number.isFinite(Date.parse(event.at)) ||
            !Number.isSafeInteger(event.from_revision) || event.from_revision <= lastScopeRevision || event.from_revision >= state.revision)
          throw activityRestoreError();
        const scope = changeScope(pilot, event);
        if (!scope) throw activityRestoreError();
        pilot.activityScope = scope;
        applyCandidateScope(pilot, scope.remaining_appids);
        lastScopeRevision = event.from_revision;
        continue;
      }
      if (event.type === 'present') {
        try { pilot.planner.present(event.task); }
        catch (error) {
          if (event.task.kind === 'activity_group') throw activityRestoreError();
          throw error;
        }
        records.set(event.id, event);
      }
      if (isAnswer(event)) {
        const shown = records.get(event.id);
        const groupResponse = event.type === 'group_response';
        if (groupResponse !== (shown?.task.kind === 'activity_group')) throw activityRestoreError();
        try { applyAnswer(pilot, shown, event.value); }
        catch (error) {
          if (groupResponse) throw activityRestoreError();
          throw error;
        }
      }
    }
    if(staged(state)&&(pilot.planner.maxQuestions!==state.question_budget.current||
      (state.budget_pause!==null&&state.budget_pause!==undefined&&(budgetCheckpoint!==state.budget_pause||state.phase!=='questions'||state.current!==null||state.budget_pause!==pilot.planner.maxQuestions||![12,16].includes(state.budget_pause)||pilot.planner.exposureCount()!==state.budget_pause))))
      throw new WebError(401,'저장된 질문 예산이 일치하지 않습니다.','question_contract_changed');
    if (state.phase !== 'questions') {
      const flow = startCandidateStage(pilot, { clock: () => state.results_delivered_at });
      this.#verifyFrozenResult(state, pilot);
      if (state.exposed_appids.length) flow.presented(state.exposed_appids);
    }
    pilot.rawInputs = state.events.filter(e => ['answer', 'edit'].includes(e.type)).map((e, i) => ({
      sequence: i + 1, recorded_at: e.at, category: 'web_preference', target: e.id, raw: e.value }));
    if (state.feedback) pilot.feedback = structuredClone(state.feedback);
    return pilot;
  }
  async newAttempt(state, id, anchors, referenceInput, { steamImport, preparationReceipt } = {}) {
    const release = await this.#defaultRelease();
    if (preparationReceipt !== undefined && !isDeepStrictEqual(preparationReceipt, release.receipt))
      throw new SteamImportError('preparation_catalog_changed', 409);
    let pilot;
    try {
      const trusted = steamImport === undefined ? {} : validateSteamReference(referenceInput, steamImport,
        release.receipt, release.input.bank.metadata.games);
      pilot = await createPilot({ synthetic: this.synthetic, anchors, referenceInput, trustedObservations: trusted.trustedObservations, release,
        candidatePolicy: this.candidatePolicy });
      if(this.questionPolicy===QUESTION_POLICY_B)enableB(pilot);
    } catch (error) {
      if (error.code === 'invalid_activity_anchors') throw new WebError(400, error.message);
      throw error;
    }
    pilot.id = id;
    pilot.createdAt = new Date(this.now()).toISOString();
    pilot.feedback.session_id = id;
    pilot.session.responseProfile.id = `pilot:${id}`;
    pilot.session.responseProfile.source = { kind: this.synthetic ? 'synthetic_test' : 'user_report', reference: `web:${id}` };
    Object.assign(state, { attempt_id: id, attempt_created_at: pilot.createdAt,
      profile: structuredClone(pilot.session.responseProfile), events: [], phase: 'questions', current: null,
      feedback: null, receipt: null, exposed_appids: [], results_delivered_at: null, result_id: null, supported_count: 0,
      catalog_release: structuredClone(release.receipt), input_fingerprint: release.receipt.fingerprints.web_input,
      result_contract: pilot.candidateContext ? CANDIDATE_RESULT_CONTRACT : resultContract });
    if(this.questionPolicy===QUESTION_POLICY_B){state.schema_version='pilot-web/2';state.question_policy=QUESTION_POLICY_B;state.question_budget={version:'staged-budget/1',initial:12,current:12,maximum:20};state.budget_pause=null;state.budget_audit=[];delete state.question_end;delete state.processing;}
    else {state.schema_version='pilot-web/1';delete state.question_policy;delete state.question_budget;delete state.budget_pause;}
    if (this.#referenceExamples) {
      state.reference_presentation = this.#referenceExamples.currentContext();
      referenceRegistry.entries(state.reference_presentation);
      state.result_contract = REFERENCE_RESULT_CONTRACT;
    } else delete state.reference_presentation;
    if (pilot.candidateContext) {
      state.candidate_policy = CANDIDATE_POLICY;
      state.candidate_context = structuredClone(pilot.candidateContext);
    } else { delete state.candidate_policy; delete state.candidate_context; }
    if (pilot.activity) state.activity_setup = structuredClone(pilot.activity.setup);
    else delete state.activity_setup;
    if (steamImport !== undefined) state.steam_import = structuredClone(steamImport);
    else delete state.steam_import;
    delete state.question_ui;
    this.next(state, pilot);
    return pilot;
  }
  next(state, pilot, previous = null) {
    if (scopeUsed(state) || candidateRestricted(state)) {
      const plan = pilot.planner.plan();
      const continuation = previous?.task.kind === 'experience' && pilot.planner.newExposures.has(previous.task.key) &&
        plan.candidates.find(task => task.key === previous.task.key);
      const task = continuation || plan.next_question;
      if (scopeUsed(state)) state.question_pause = task ? null : pilot.planner.exposureCount() >= pilot.planner.maxQuestions ? 'question_limit' : 'scope_review';
      state.current = null;
      if (task) {
        const id = idFromHash(digest([attemptId(state), state.revision, state.events.length, task.key, questionSlot(task, 0)]));
        this.present(state, pilot, task, 0, id);
      } else if (!scopeUsed(state)) this.finishStage(state,pilot);
      return;
    }
    let task, index;
    if (previous && previous.index + 1 < questionTargets(previous.task).length) {
      task = previous.task; index = previous.index + 1;
    } else { task = pilot.planner.plan().next_question; index = 0; }
    if (!task) { this.finishStage(state,pilot); return; }
    this.present(state, pilot, task, index);
  }
  finishStage(state,pilot) {
    if(!staged(state)){this.results(state,pilot);return;}
    const limit=pilot.planner.maxQuestions,count=pilot.planner.exposureCount();let more=false;
    if(count>=limit&&limit<20){try{pilot.planner.maxQuestions=limit+4;more=Boolean(pilot.planner.plan().next_question);}finally{pilot.planner.maxQuestions=limit;}}
    if(more){state.current=null;state.budget_pause=limit;if(state.events.at(-1)?.type!=='budget_checkpoint'||state.events.at(-1).limit!==limit){const event={type:'budget_checkpoint',limit,at:new Date(this.now()).toISOString()};state.events.push(event);(state.budget_audit??=[]).push({...event});}return;}
    this.results(state,pilot,count>=limit&&limit===20?'question_limit':'questions_exhausted');
  }
  present(state, pilot, task, index, id = randomUUID()) {
    if(staged(state))state.budget_pause=null;
    const shown = { type: 'present', id, task: structuredClone(task), index,...(staged(state)?{at:new Date(this.now()).toISOString()}: {}) };
    const presentation = questionPresentation(task, index);
    if (presentation && state.reference_presentation) {
      const example = referenceRegistry.exampleFor(state.reference_presentation, pilot, task, index);
      if (example) presentation.reference_example = example;
    }
    if (presentation) shown.presentation = presentation;
    shown.question_media = questionMediaSnapshot(task, index);
    pilot.planner.present(task); state.events.push(shown); state.current = shown.id;
  }
  async #replanScopeRoute(state, pilot) {
    const pending = state.events.find(event => event.type === 'present' && event.id === state.current);
    if (pending) {
      // Reassess from before the pending slot. A first core exposure is otherwise
      // absent from plan(), and a partly answered task keeps its earlier exposures.
      const events = state.events.filter(event => event !== pending);
      const probe = await this.restore({ ...state, events });
      const plan = probe.planner.plan();
      const { task, index } = pending;
      const equivalent = task.kind === 'activity_group' ? plan.next_question?.key === task.key &&
        (!pilot.candidateContext || isDeepStrictEqual(plan.next_question.question, task.question)) :
        plan.candidates.some(candidate => candidate.key === task.key && (task.kind === 'core_experience' ||
          candidate.question.semantic_keys.includes(questionSlot(task, index))));
      if (equivalent) {
        state.question_pause = null;
        return pilot;
      }
      state.events = events;
      pilot = probe;
    }
    this.next(state, pilot, pending);
    return pilot;
  }
  async #restoreRoute(state) {
    const pilot = await this.restore(state);
    // A 4-A journal has scope events but no scoped route marker. Project the
    // route without writing on GET or preview. The next mutation persists it.
    return state.phase === 'questions' && scopeUsed(state) && state.question_pause === undefined
      ? this.#replanScopeRoute(state, pilot) : pilot;
  }
  results(state, pilot, trigger = 'requested') {
    const scoped = scopeUsed(state);
    if (scoped && (!this.activityScopeTesting || state.synthetic !== true)) throw scopePaused();
    const unfinished=state.current&&!state.events.some(e=>isAnswer(e)&&e.id===state.current);
    const completedQuestions=pilot.planner.exposureCount()-(unfinished?1:0);
    state.phase = 'results'; state.current = null;
    if(staged(state)){state.budget_pause=null;state.question_end={trigger,at:new Date(this.now()).toISOString(),count:pilot.planner.exposureCount(),completed_questions:completedQuestions};}
    state.results_delivered_at = new Date(this.now()).toISOString();
    const flow = startCandidateStage(pilot, { clock: () => state.results_delivered_at });
    const snapshot = pilotSnapshot(pilot, {
      visibleAppids: candidateAppids(pilot, scoped ? pilot.activityScope.remaining_appids : undefined),
    });
    const { recommendation, recommendation_list: list } = snapshot;
    state.exposed_appids = exposedIds(list);
    state.result_id = randomUUID();
    state.supported_count = supportedCount(list);
    if (scoped) {
      const { active_exclusion_keys, restored_appids, hidden_games } = pilot.activity.describeScope(pilot.activityScope);
      state.result_scope = {
        schema_version: 'web-result-scope/1', result_id: state.result_id, attempt_id: attemptId(state), revision: state.revision + 1,
        registry_fingerprint: pilot.activity.setup.registry_fingerprint, trigger, active_exclusion_keys, restored_appids, hidden_games,
        visible_appids: list.visible_appids, card_appids: cardIds(list), recommendation_sha256: digest(recommendation),
      };
      state.question_pause = null;
    }
    state.result_contract = state.reference_presentation ? REFERENCE_RESULT_CONTRACT : pilot.candidateContext ? CANDIDATE_RESULT_CONTRACT : resultContract;
    state.result_integrity = { sha256: this.#resultFingerprint(state, pilot, snapshot), card_appids: cardIds(list) };
    if (state.exposed_appids.length) flow.presented(state.exposed_appids);
  }
  #resultFingerprint(state, pilot, { recommendation, recommendation_list: list, response_envelope }) {
    return digest({ schema_version: state.result_contract ?? resultContract, session_id: state.id, attempt_id: attemptId(state),
      result_id: state.result_id, delivered_at: state.results_delivered_at, release: pilot.release,
      input_fingerprint: state.input_fingerprint, activity_setup: state.activity_setup ?? null,
      ...(state.steam_import === undefined ? {} : { steam_import: state.steam_import }),
      ...(candidateContracts.includes(state.result_contract) ? { candidate_policy: state.candidate_policy,
        candidate_context: state.candidate_context } : {}),
      ...(state.result_contract === REFERENCE_RESULT_CONTRACT ? { reference_presentation: state.reference_presentation } : {}),
      responses: response_envelope, events: state.events, scope: state.result_scope ?? null,
      ...(staged(state)?{question_policy:state.question_policy,question_budget:state.question_budget,question_end:state.question_end}:{}),
      recommendation_sha256: digest(recommendation), visible_appids: list.visible_appids,
      cards: resultCards(list), exposed_appids: state.exposed_appids, supported_count: state.supported_count });
  }
  #snapshot(state, pilot) {
    const frozen = state.result_scope;
    const snapshot = pilotSnapshot(pilot, { visibleAppids: candidateAppids(pilot, frozen ? pilot.activityScope.remaining_appids : undefined) });
    if(staged(state)){snapshot.questionnaire.limit=state.question_budget.current;snapshot.question_policy=state.question_policy;snapshot.question_budget=structuredClone(state.question_budget);snapshot.question_end=structuredClone(state.question_end??null);}
    if (state.steam_import !== undefined) snapshot.steam_import = structuredClone(state.steam_import);
    if (frozen) snapshot.web_result = { ...frozen, exposed_appids: state.exposed_appids,
      supported_count: state.supported_count, results_delivered_at: state.results_delivered_at };
    if (state.result_integrity !== undefined) snapshot.web_result = { ...snapshot.web_result,
      integrity_schema_version: state.result_contract, integrity_sha256: state.result_integrity?.sha256,
      attempt_id: attemptId(state), result_id: state.result_id, catalog_release: pilot.release,
      exposed_appids: state.exposed_appids, supported_count: state.supported_count,
      results_delivered_at: state.results_delivered_at };
    return snapshot;
  }
  #verifyFrozenResult(state, pilot) {
    const frozen = state.result_scope;
    const snapshot = this.#snapshot(state, pilot);
    const { recommendation, recommendation_list: list } = snapshot;
    if (!['results', 'complete'].includes(state.phase) || state.current !== null ||
        (state.phase === 'complete') !== Boolean(state.receipt) ||
        !Number.isFinite(Date.parse(state.results_delivered_at)) ||
        !isDeepStrictEqual(state.exposed_appids, exposedIds(list)) || state.supported_count !== supportedCount(list))
      throw resultRestoreError();
    if (frozen) this.#verifyResultScope(state, pilot, frozen, recommendation, list);
    if (resultContracts.includes(state.result_contract)) {
      const games = state.feedback?.games;
      const integrity = state.result_integrity;
      if (!uuid.test(state.result_id ?? '') || !hexDigest(integrity?.sha256) ||
          !isDeepStrictEqual(integrity.card_appids, cardIds(list)) ||
          integrity.sha256 !== this.#resultFingerprint(state, pilot, snapshot) ||
          (state.phase === 'complete' && (!state.receipt || state.feedback?.result_id !== state.result_id ||
            state.feedback.session_id !== attemptId(state) || !Array.isArray(games) || !games.every(object) ||
            !isDeepStrictEqual(ids(games), feedbackOrder(state.exposed_appids, games)))))
        throw resultRestoreError();
    } else if (!frozen) this.#verifyLegacyGeneralResult(state, snapshot);
  }
  #verifyResultScope(state, pilot, frozen, recommendation, list) {
    const { active_exclusion_keys, restored_appids, hidden_games } = pilot.activity.describeScope(pilot.activityScope);
    if (frozen.schema_version !== 'web-result-scope/1' || !uuid.test(state.result_id ?? '') ||
        frozen.result_id !== state.result_id || frozen.attempt_id !== attemptId(state) ||
        frozen.revision !== state.revision - Number(state.phase === 'complete') || !Number.isSafeInteger(frozen.revision) ||
        !['requested', 'question_limit'].includes(frozen.trigger) ||
        frozen.registry_fingerprint !== pilot.activity.setup.registry_fingerprint ||
        !isDeepStrictEqual(frozen.active_exclusion_keys, active_exclusion_keys) ||
        !isDeepStrictEqual(frozen.restored_appids, restored_appids) || !isDeepStrictEqual(frozen.hidden_games, hidden_games) ||
        !Array.isArray(frozen.visible_appids) || !isDeepStrictEqual([...frozen.visible_appids].sort(), [...candidateAppids(pilot, pilot.activityScope.remaining_appids)].sort()))
      throw resultRestoreError();
    if (frozen.recommendation_sha256 !== digest(recommendation) || !isDeepStrictEqual(frozen.visible_appids, list.visible_appids) ||
        !isDeepStrictEqual(frozen.card_appids, cardIds(list)) || (state.phase === 'complete' &&
          (state.feedback?.result_id !== state.result_id || state.feedback.session_id !== attemptId(state) || !state.receipt)))
      throw resultRestoreError();
  }
  #verifyLegacyGeneralResult(state, snapshot) {
    // The checkpoint predates the integrity contract. It is corroboration of
    // the attempt's original cards and responses, and must never be replaced by
    // a newly computed checkpoint when serving an old result.
    let saved;
    try { saved = JSON.parse(readFileSync(join(this.root, state.id, 'session.json'), 'utf8')); }
    catch { throw resultRestoreError(); }
    const events = saved?.candidate_flow?.events;
    const deliveries = Array.isArray(events) ? events.filter(event => event?.type === 'cards_presented') : null;
    const metrics = state.analytics?.events;
    const marks = Array.isArray(metrics) ? metrics.filter(event => event?.attempt_id === attemptId(state) &&
      ['recommendation_viewed', 'feedback_submitted'].includes(event.type)) : [];
    // A legacy random result ID is only corroborated if the original view or
    // submission was recorded. Timestamp-derived IDs instead need a delivery
    // event that preserves the attempt's original delivery timestamp.
    const knownId = state.result_id == null ? deliveries?.length === 1
      : uuid.test(state.result_id) && marks.length > 0 && marks.every(event => event.result_id === state.result_id);
    if (saved?.schema_version !== 'pilot-session/1' || saved.session_id !== attemptId(state) ||
        saved.web_result !== undefined || saved.candidate_flow?.flow_id !== attemptId(state) || !Array.isArray(deliveries) || !knownId ||
        !isDeepStrictEqual(saved.response_envelope, snapshot.response_envelope) ||
        !isDeepStrictEqual(saved.recommendation, snapshot.recommendation) ||
        !isDeepStrictEqual(saved.recommendation_list, snapshot.recommendation_list) ||
        (state.exposed_appids.length ? deliveries.length !== 1 || deliveries[0].recorded_at !== state.results_delivered_at ||
          !isDeepStrictEqual(deliveries[0].appids, state.exposed_appids) : deliveries.length !== 0) ||
        (state.phase === 'complete' && (!state.receipt || state.feedback?.session_id !== attemptId(state) ||
          (state.feedback.result_id !== undefined && state.feedback.result_id !== resultId(state)))))
      throw resultRestoreError();
  }
  commit(state, pilot, publish = true) {
    const directory = join(this.root, state.id);
    pilot.rawInputs = state.events.filter(e => ['answer', 'edit'].includes(e.type)).map((e, i) => ({
      sequence: i + 1, recorded_at: e.at, category: 'web_preference', target: e.id, raw: e.value }));
    // Commit the authoritative journal/feedback first. A failed commit leaves
    // both the prior state and prior exports intact. Export failure after a
    // successful commit cannot undo a receipt; the next GET repairs exports.
    if (state.phase !== 'questions') this.#verifyFrozenResult(state, pilot);
    else this.#snapshot(state, pilot); // validate before committing
    this.save(directory, 'web-state.json', state);
    if (publish) this.export(state, pilot);
  }
  export(state, pilot) {
    try { this.analytics.publish(state); }
    catch { console.error('통계 투영 저장 실패: 다음 조회 또는 서버 재시작에서 복구합니다.'); }
    try { this.exportFiles(join(this.root, state.id), this.#snapshot(state, pilot), state.feedback ?? pilot.feedback,
      { preserveSession: legacyGeneralResult(state) }); }
    catch { /* The durable authoritative state is intact; retry exports on GET. */ }
  }
  async create(identity = null, startId = null, { anchors = [], reference_input: referenceInput, steamImport, preparationReceipt } = {}) {
    // A stable click key plus the server-issued browser secret makes a retry
    // resolve to the same independent run, even after a server restart.
    const key = identity?.token && startId ? digest(`start:${identity.token}:${startId}`) : null;
    const id = key ? idFromHash(key) : randomUUID();
    const secret = key ? createHash('sha256').update(`owner:${identity.token}:${startId}`).digest('base64url') : randomBytes(32).toString('base64url');
    return this.serialized(`create:${id}`, async () => {
      const credential = `${id}.${secret}`;
      if (existsSync(join(this.root, id, 'web-state.json'))) {
        const saved = this.read(credential);
        let same;
        if (referenceInput !== undefined) {
          try {
            const release = await this.#releases.forSession(saved);
            const trusted = steamImport === undefined ? {} : validateSteamReference(referenceInput, steamImport,
              release.receipt, release.input.bank.metadata.games);
            same = Array.isArray(anchors) && anchors.length === 0 && isDeepStrictEqual(
              normalizeReferenceInput(referenceInput, release.input.bank.metadata.games, { trustedObservations: trusted.trustedObservations }),
              referenceFromSetup(saved.activity_setup)) && isDeepStrictEqual(saved.steam_import, steamImport);
          } catch (error) {
            if (error.code === 'invalid_activity_anchors') throw new WebError(400, error.message);
            throw error;
          }
        } else same = saved.activity_setup?.schema_version !== 'activity-discovery/2' && isDeepStrictEqual(saved.activity_setup?.anchors ?? [], anchors);
        if (!same)
          throw new WebError(409, '대표 게임 선택이 달라 새 시도로 시작해야 합니다.');
        return { credential, view: await this.get(credential) };
      }
      const { state, pilot } = await this.initialState(id, secret, identity, anchors, referenceInput, { steamImport, preparationReceipt });
      this.commit(state, pilot);
      return { credential, view: this.view(state, pilot) };
    });
  }
  async recoverStart(identity, startId) {
    requireInput(typeof identity?.token === 'string' && uuid.test(startId ?? ''));
    const id = idFromHash(digest(`start:${identity.token}:${startId}`));
    const secret = createHash('sha256').update(`owner:${identity.token}:${startId}`).digest('base64url');
    return this.serialized(`create:${id}`, async () => {
      if (!existsSync(join(this.root, id, 'web-state.json')))
        throw new WebError(404, '이 시작 요청으로 생성된 추천이 없습니다.', 'start_not_found');
      const credential = `${id}.${secret}`;
      return { credential, view: await this.get(credential) };
    });
  }
  async initialState(id, secret, identity, anchors, referenceInput, preparation) {
    const at = new Date(this.now()).toISOString();
    const state = { schema_version: 'pilot-web/1', id, created_at: at, expires_at: this.now() + this.ttl,
      token_hash: digest(secret), synthetic: this.synthetic, revision: 0, analytics: this.analytics.begin(identity, id, at) };
    const pilot = await this.newAttempt(state, id, anchors, referenceInput, preparation);
    mkdirSync(join(this.root, id), { recursive: true, mode: 0o700 });
    return { state, pilot };
  }
  async handoff(credential, body, visit) {
    fields(body, ['revision', 'attempt_id', 'start_id']);
    requireInput(typeof body.start_id === 'string' && uuid.test(body.start_id) && uuid.test(body.attempt_id ?? '') && Number.isSafeInteger(body.revision));
    const initial = this.read(credential, { handoff: true });
    return this.serialized(initial.id, async () => {
      const previous = this.read(credential, { handoff: true });
      this.checkMutation(previous, body.revision, body.attempt_id);
      const id = idFromHash(digest(`handoff:${credential}:${body.start_id}`));
      const secret = createHash('sha256').update(`handoff-owner:${credential}:${body.start_id}`).digest('base64url');
      const nextCredential = `${id}.${secret}`;
      if (previous.handoff) {
        if (previous.handoff.next_id !== id) throw new WebError(401, '이 기기의 이전 세션은 종료되었습니다.');
        return this.serialized(id, async () => {
          const replacement = this.read(nextCredential);
          if (replacement.revision !== 0) throw new WebError(401, '새 사용자 세션이 이미 시작되었습니다.');
          const pilot = await this.restore(replacement);
          this.detachHandoff(replacement);
          this.export(replacement, pilot);
          return { credential: nextCredential, view: this.view(replacement, pilot) };
        });
      }
      const { state, pilot } = await this.initialState(id, secret, visit());
      state.replaces = previous.id;
      this.commit(state, pilot, false);
      // This write is the handoff commit point. The replacement is inaccessible
      // and omitted from metrics until the old credential is revoked.
      previous.handoff = { next_id: id };
      this.save(join(this.root, previous.id), 'web-state.json', previous);
      this.detachHandoff(state);
      this.export(state, pilot);
      return { credential: nextCredential, view: this.view(state, pilot) };
    });
  }
  detachHandoff(state) {
    if (!state.replaces) return;
    const { replaces, ...independent } = state;
    try {
      this.save(join(this.root, state.id), 'web-state.json', independent);
      delete state.replaces;
    } catch { /* The committed source link still authorizes recovery. Retry on GET. */ }
  }
  view(state, pilot) {
    const presented = state.events.filter(e => e.type === 'present');
    const history = presented.filter(e => e.id !== state.current).map(e => {
      const answer = state.events.filter(a => isAnswer(a) && a.id === e.id).at(-1);
      return { ...questionView(e.task, e.index, e.id, e.presentation, e.question_media), value: answer?.value ?? null,
        editable: state.phase === 'questions' && Boolean(answer) };
    });
    const shown = presented.find(e => e.id === state.current);
    const view = { phase: state.phase, revision: state.revision, attempt_id: attemptId(state), created_at: state.created_at, limit: staged(state)?state.question_budget.current:12,
      questions_presented: pilot.planner.newExposures.size, history,
      question: shown ? questionView(shown.task, shown.index, shown.id, shown.presentation, shown.question_media) : null,
      receipt: state.receipt, expires_at: state.expires_at, holdout_overlap: 'not_checked' };
    if(staged(state)){view.question_policy=state.question_policy;view.question_budget=structuredClone(state.question_budget);view.budget_choice=state.phase==='questions'&&Boolean(state.budget_pause);view.question_end=state.question_end??null;}
    if (pilot.candidateContext) view.candidate_summary = {
      catalog_count: pilot.input.bank.metadata.games.length,
      new_candidate_count: pilot.candidateContext.candidate_appids.length,
      excluded_count: pilot.candidateContext.excluded_appids.length,
    };
    view.game_intro_acknowledged = state.question_ui?.attempt_id === attemptId(state) && state.question_ui.game_intro_acknowledged === true ||
      state.events.some(event => isAnswer(event) && questionScope(presented.find(shown => shown.id === event.id)?.task ?? { kind: 'unknown', question: {} }).game_specific);
    if (state.phase === 'questions' && this.activityScopeTesting && state.synthetic === true && pilot.activity) {
      const scope = pilot.activityScope ?? pilot.activity.calculateScope([]);
      view.scope_controls = pilot.activity.scopeControls(scope);
      view.activity_scope = pilot.activity.describeScope(scope);
      if (state.question_pause) view.question_pause = state.question_pause;
    }
    if (state.phase !== 'questions') {
      view.result_id = resultId(state);
      const list = this.#snapshot(state, pilot).recommendation_list;
      view.results = resultCards(list);
      // These are the cards delivered to this browser, not a claim of reading.
      const delivered = new Map(exposedSections.flatMap(key => view.results[key]).map(game => [game.appid, game]));
      view.feedback_games = state.exposed_appids.map(appid => {
        const { name, status } = delivered.get(appid);
        return { appid, name, status };
      });
      if (pilot.candidateContext) { view.exposed_appids = [...state.exposed_appids];view.supported_count = state.supported_count; }
      if (state.result_scope) {
        const { active_exclusion_keys, hidden_games, restored_appids, visible_appids } = state.result_scope;
        const labelKeys = new Set([...active_exclusion_keys, ...hidden_games.flatMap(game => game.interested_in)]);
        view.hidden_summary = { ...hiddenSummary(state.result_scope), visible_count: visible_appids.length,
          group_titles: [...labelKeys].map(key => ({ key, title: pilot.activity.scopeGroup(key).title })),
          restored_games: restored_appids.map(appid => pilot.activity.scopeGame(appid)) };
        view.exposed_appids = state.exposed_appids;
        view.supported_count = state.supported_count;
      }
    }
    return view;
  }
  async get(credential) {
    const initial = this.read(credential);
    return this.serialized(initial.id, async () => {
      const state = this.read(credential);
      const scoped = scopeUsed(state);
      if (scoped && !this.activityScopeTesting) throw scopePaused();
      const pilot = await this.#restoreRoute(state);
      if (scoped && state.phase === 'questions') return this.view(state, pilot);
      this.detachHandoff(state);
      this.export(state, pilot); return this.view(state, pilot);
    });
  }

  async acknowledgeQuestionIntro(credential, body) {
    fields(body, ['attempt_id']);
    const initial = this.read(credential);
    return this.serialized(initial.id, async () => {
      const state = this.read(credential);
      requireInput(body.attempt_id === attemptId(state) && state.phase === 'questions');
      if (state.question_ui?.attempt_id === body.attempt_id && state.question_ui.game_intro_acknowledged)
        return { attempt_id: body.attempt_id, acknowledged: true };
      const shown = state.events.find(event => event.id === state.current && event.type === 'present');
      requireInput(shown && questionScope(shown.task).game_specific);
      state.question_ui = { attempt_id: body.attempt_id, game_intro_acknowledged: true };
      // UI acknowledgement has no revision, preference, planner call, or question exposure.
      this.save(join(this.root, state.id), 'web-state.json', state);
      return { attempt_id: body.attempt_id, acknowledged: true };
    });
  }
  async acknowledge(credential, body) {
    fields(body, ['result_id']);
    const initial = this.read(credential);
    return this.serialized(initial.id, async () => {
      const state = this.read(credential);
      if (scopeUsed(state) && !this.activityScopeTesting) throw scopePaused();
      requireInput(state.phase !== 'questions' && body.result_id === resultId(state), '현재 추천 결과만 확인할 수 있습니다.');
      const pilot = await this.restore(state);
      this.analytics.viewed(state);
      // Receipt/revision are unchanged: this acknowledgement is not a preference edit.
      this.commit(state, pilot);
      return { recorded: true };
    });
  }
  checkMutation(state, revision, expectedAttempt) {
    if ((expectedAttempt !== undefined && expectedAttempt !== attemptId(state)) || state.revision !== revision)
      throw new WebError(409, '다른 탭에서 진행 상태가 바뀌었습니다. 현재 상태를 다시 불러와 주세요.');
  }
  async #withScopeSession(credential, body, applying, operation) {
    if (!this.activityScopeTesting) throw new WebError(404, '요청한 기능이 없습니다.');
    const { type, action } = scopeInput(body, applying);
    const initial = this.read(credential);
    return this.serialized(initial.id, async () => {
      const state = this.read(credential);
      if (state.synthetic !== true) throw new WebError(403, '내부 합성 시도에서만 활동 범위를 확인할 수 있습니다.');
      if (body.attempt_id !== attemptId(state)) throw staleScope();
      if (state.phase !== 'questions') throw fixedResult();
      const pilot = await this.#restoreRoute(state);
      const group = groupChange(type) && pilot.activity?.scopeGroup(body.group_key);
      const game = !groupChange(type) && pilot.activity?.scopeGame(body.appid);
      if (!group && !game) throw new WebError(403, '이 시도에서 선택할 수 있는 검수 그룹 또는 게임을 확인해 주세요.');
      if (body.registry_fingerprint !== pilot.activity.setup.registry_fingerprint) throw staleScope();
      return operation(state, pilot, { action, type, group, game });
    });
  }
  #scopeProjection(state, pilot, { action, group, game }) {
    return {
      attempt_id: attemptId(state), revision: state.revision,
      registry_fingerprint: pilot.activity.setup.registry_fingerprint,
      action, ...(group ? { group: { key: group.group_key, version: group.version, title: group.title } } : { game }),
      scope: pilot.activity.describeScope(pilot.activityScope),
    };
  }
  async #stageScope(state, pilot, change, previewID = '0'.repeat(64)) {
    const { type, group, game } = change;
    const revision = state.revision;
    const event = {
      type, source: scopeSource, scope_policy: scopePolicy, attempt_id: attemptId(state), from_revision: revision,
      ...(group ? { group_key: group.group_key, group_version: group.version } : { appid: game.appid }),
      registry_fingerprint: pilot.activity.setup.registry_fingerprint, preview_id: previewID, at: new Date(this.now()).toISOString(),
    };
    const nextScope = changeScope(pilot, event);
    if (!nextScope) throw new WebError(409, '현재 범위에 이 변경을 적용할 수 없습니다.', 'activity_scope_unavailable');
    const before_scope = pilot.activity.describeScope(pilot.activityScope);
    state.events.push(event);
    state.revision++;
    pilot.activityScope = nextScope;
    applyCandidateScope(pilot, nextScope.remaining_appids);
    pilot = await this.#replanScopeRoute(state, pilot);
    const after = this.#scopeProjection(state, pilot, change);
    const previouslyHidden = new Set(before_scope.hidden_games.map(row => row.appid));
    const requestedMembers = new Set(group ? group.members.map(member => member.appid) : [game.appid]);
    const ongoing = after.scope.hidden_games.filter(row => previouslyHidden.has(row.appid));
    const plan = pilot.planner.plan();
    const pending = state.events.find(row => row.type === 'present' && row.id === state.current);
    const remaining_questions = Math.max(0, pilot.planner.maxQuestions - pilot.planner.exposureCount());
    const data = {
      ...after, revision,
      reviewed_feature_version: pilot.activity.setup.reviewed_feature_version,
      before_scope,
      interest_overlap_appids: after.scope.hidden_games.filter(row => row.interested_in.length).map(row => row.appid),
      existing_exclusion_overlap_appids: ongoing.filter(row => requestedMembers.has(row.appid)).map(row => row.appid),
      still_hidden_games: ongoing,
      newly_hidden_appids: after.scope.hidden_games.filter(row => !previouslyHidden.has(row.appid)).map(row => row.appid),
      newly_visible_games: after.scope.remaining_games.filter(row => previouslyHidden.has(row.appid)),
      question_plan: {
        next_question: pending ? { id: pending.id, key: pending.task.key, target: questionSlot(pending.task, pending.index) } : null,
        candidates: plan.candidates.filter(task => remaining_questions > 0 || pilot.planner.newExposures.has(task.key))
          .map(task => ({ key: task.key, targets: task.kind === 'experience' ? task.question.semantic_keys : [task.key] })),
        questions_presented: pilot.planner.exposureCount(), remaining_questions, pause: state.question_pause,
      },
    };
    const preview_id = createHmac('sha256', this.#scopeSecret).update(JSON.stringify(data)).digest('hex');
    return { preview: { ...data, preview_id }, pilot };
  }
  previewActivityScope(credential, body) {
    return this.#withScopeSession(credential, body, false, async (state, pilot, change) => {
      if (body.revision !== state.revision) throw staleScope();
      return (await this.#stageScope(state, pilot, change)).preview;
    });
  }
  applyActivityScope(credential, body) {
    return this.#withScopeSession(credential, body, true, async (state, pilot, change) => {
      const existing = state.events.find(event => event.type === change.type && event.preview_id === body.preview_id &&
        event.from_revision === body.revision && event.group_key === change.group?.group_key && event.appid === change.game?.appid);
      if (!existing) {
        if (body.revision !== state.revision) throw staleScope();
        if (state.events.length >= 250) throw new WebError(409, '이 시도의 수정 횟수 상한에 도달했습니다.');
        const staged = await this.#stageScope(state, pilot, change, body.preview_id);
        const { preview } = staged;
        if (!timingSafeEqual(Buffer.from(preview.preview_id, 'hex'), Buffer.from(body.preview_id, 'hex')))
          throw staleScope();
        pilot = staged.pilot;
        this.commit(state, pilot, false);
      }
      return { ...this.#scopeProjection(state, pilot, change), preview_id: body.preview_id, session: this.view(state, pilot) };
    });
  }
  answerEvent(shown, value, type = 'answer', receivedAt = undefined) {
    return { type: shown.task.kind === 'activity_group' ? 'group_response' : type,
      id: shown.id, value, at: new Date(this.now()).toISOString(),...(receivedAt?{received_at:receivedAt}:{}) };
  }
  recordAnswer(state, pilot, shown, value, type = 'answer', receivedAt = undefined) {
    applyAnswer(pilot, shown, value);
    state.events.push(this.answerEvent(shown, value, type, staged(state)?receivedAt:undefined));
    this.next(state, pilot, shown);
  }
  async mutate(credential, action, body, expectedAttempt) {
    const receivedAt=new Date(this.now()).toISOString();
    const initial = this.read(credential);
    return this.serialized(initial.id, async () => {
      const processingStart=performance.now();
      const state = this.read(credential);
      const scoped = scopeUsed(state);
      if (scoped && !this.activityScopeTesting) throw scopePaused();
      requireInput(object(body));
      if (expectedAttempt !== undefined && expectedAttempt !== attemptId(state))
        this.checkMutation(state, body.revision, expectedAttempt);
      if(action==='extend'){
        fields(body,['revision','request_id','from_budget']);
        requireInput(staged(state)&&state.phase==='questions'&&!state.receipt,'확정 전 신규 질문 세션에서만 연장할 수 있습니다.');
        requireInput(uuid.test(body.request_id??'')&&Number.isSafeInteger(body.revision)&&[12,16].includes(body.from_budget));
        const previous=state.events.find(e=>e.type==='budget_extended'&&e.request_id===body.request_id);
        if(previous){if(previous.from!==body.from_budget||previous.from_revision!==body.revision)throw new WebError(409,'이미 사용한 연장 요청입니다.');return this.view(state,await this.restore(state));}
        this.checkMutation(state,body.revision,expectedAttempt);
        requireInput(state.budget_pause===body.from_budget&&state.question_budget.current===body.from_budget&&!state.current,'현재 질문 단계를 완료한 뒤 연장할 수 있습니다.');
        const pilot=await this.restore(state),to=body.from_budget+4;
        if(pilot.planner.exposureCount()!==body.from_budget||to>20)throw new WebError(409,'질문 예산을 연장할 수 없습니다.');
        pilot.planner.maxQuestions=to;
        if(!pilot.planner.plan().next_question)throw new WebError(409,'더 확인할 유효 질문이 없습니다.');
        const event={type:'budget_extended',request_id:body.request_id,from:body.from_budget,to,from_revision:state.revision,at:new Date(this.now()).toISOString()};state.events.push(event);(state.budget_audit??=[]).push({...event});
        state.question_budget.current=to;state.budget_pause=null;this.next(state,pilot);state.revision++;
        state.processing??={};(state.processing.extensions??=[]).push(performance.now()-processingStart);
        this.commit(state,pilot);return this.view(state,pilot);
      }
      if (scoped && state.phase !== 'questions') {
        if (action === 'recommend') {
          fields(body, ['revision']);
          if (state.result_scope?.trigger === 'requested' && body.revision === state.result_scope.revision - 1)
            return this.view(state, await this.restore(state));
          throw fixedResult();
        }
        if (action === 'answer' || action === 'edit') throw fixedResult();
      }
      if (action === 'feedback') {
        fields(body, feedbackFields);
        if (scoped || body.result_id !== undefined) requireInput(state.phase !== 'questions' && body.result_id === resultId(state),
          '이 시도에서 확정한 추천 결과만 평가할 수 있습니다.');
      }
      if (action === 'feedback' && state.receipt) {
        if (body.submission_id !== state.receipt.submission_id) throw new WebError(409, '이미 평가가 접수되었습니다.');
        const pilot = await this.restore(state);
        validateFeedbackGames(body.games, state.exposed_appids);
        return this.view(state, pilot);
      }
      requireInput(Number.isSafeInteger(body.revision));
      this.checkMutation(state, body.revision, expectedAttempt);
      if (state.receipt) throw new WebError(409, '제출이 완료된 세션입니다.');
      if (action !== 'edit' && state.events.length >= 250) throw new WebError(409, '이 시도의 수정 횟수 상한에 도달했습니다.');
      let pilot;
      if (action === 'edit') {
        fields(body, ['revision', 'question_id', 'value']);
        requireInput(state.phase === 'questions', '결과를 확정하기 전까지만 수정할 수 있습니다.');
        const index = state.events.findIndex(event => event.type === 'present' && event.id === body.question_id);
        const shown = state.events[index];
        const responses = state.events.filter(event => isAnswer(event) && event.id === body.question_id);
        const previous = responses.at(-1);
        requireInput(shown && previous && (body.value === null || options(shown.task).some(o => o.value === body.value && !o.disabled)));
        if (previous.value === body.value) return this.view(state, await this.#restoreRoute(state));
        if (state.events.length >= 250) throw new WebError(409, '이 시도의 수정 횟수 상한에 도달했습니다.');
        // Keep the committed prefix of the adaptive route and replay its answers.
        // Skips carry no preference, so changing to or from skip replaces that event.
        const keepOriginal = shown.task.kind !== 'activity_group' && previous.value !== null && body.value !== null;
        if (scoped) {
          const first = state.events.indexOf(responses[0]);
          // The scope menu creates explicit decisions independent of any
          // answer. Replay them in order after replacing the dependent answers.
          state.events = [...state.events.slice(0, first), ...(keepOriginal ? responses : []),
            this.answerEvent(shown, body.value, keepOriginal ? 'edit' : 'answer',staged(state)?receivedAt:undefined), ...state.events.slice(first).filter(isScopeEvent)];
          pilot = await this.restore(state);
          this.next(state, pilot, shown);
        } else {
          state.events = state.events.filter((event, position) =>
            position <= index || (keepOriginal && isAnswer(event) && event.id === shown.id));
          state.current = shown.id;
          reconcileBudget(state);
          pilot = await this.restore(state);
          this.recordAnswer(state, pilot, shown, body.value, keepOriginal ? 'edit' : 'answer',receivedAt);
        }
      } else pilot = await this.#restoreRoute(state);
      if (action === 'answer') {
        fields(body, ['revision', 'question_id', 'value']);
        requireInput(state.phase === 'questions' && state.current && body.question_id === state.current, '현재 표시된 질문에만 답할 수 있습니다.');
        const shown = state.events.find(e => e.type === 'present' && e.id === state.current);
        requireInput(body.value === null || options(shown.task).some(o => o.value === body.value && !o.disabled));
        this.recordAnswer(state, pilot, shown, body.value,'answer',receivedAt);
      } else if (action === 'recommend') {
        fields(body, ['revision']);
        requireInput(state.phase === 'questions', '이미 결과를 확정했습니다. 현재 결과를 조회해 주세요.');
        this.results(state, pilot);
      } else if (action === 'feedback') {
        requireInput(state.phase === 'results', '먼저 추천 결과를 확인해 주세요.');
        this.feedback(state, pilot, body);
      } else if (action !== 'edit') throw new WebError(404, '요청한 기능이 없습니다.');
      if (scoped && state.phase === 'questions' && state.question_pause === 'question_limit') this.results(state, pilot, 'question_limit');
      state.revision++;
      if(staged(state)){state.processing??={};const rows=state.processing[action]??=[];rows.push(performance.now()-processingStart);state.processing[action]=rows.slice(-250);}
      this.commit(state, pilot, !scoped || state.phase !== 'questions');
      return this.view(state, pilot);
    });
  }
  feedback(state, pilot, body) {
    requireInput(typeof body.submission_id === 'string' && /^[\w-]{16,80}$/.test(body.submission_id));
    validateFeedbackGames(body.games, state.exposed_appids);
    const snapshot = this.#snapshot(state, pilot);
    pilot.feedback.result_id = resultId(state);
    const text = value => { requireInput(value === undefined || (typeof value === 'string' && value.length <= 2000)); return value ?? ''; };
    const choice = (value, allowed) => { requireInput(value === undefined || allowed.includes(value)); return value ?? null; };
    for (const appid of feedbackOrder(state.exposed_appids, body.games)) {
      const game = body.games.find(row => row.appid === appid);
      const familiarity = choice(game.familiarity, ['new', 'known_unplayed', 'played', 'unknown']);
      const interest = choice(game.interest, ['yes', 'no', 'unknown']);
      const wishlist = choice(game.wishlist_consideration, ['yes', 'no', 'unknown']);
      const purchase = choice(game.purchase_consideration, ['yes', 'no', 'unknown']);
      const record = feedbackRecord(pilot, game.appid, { snapshot });
      record.familiarity = familiarity;
      Object.assign(record.answers, { known_before: familiarity === 'new' ? 'no' : ['known_unplayed', 'played'].includes(familiarity) ? 'yes' : 'unknown',
        played: familiarity === 'played' ? 'yes' : ['new', 'known_unplayed'].includes(familiarity) ? 'no' : 'unknown',
        interest_after_recommendation: interest ?? 'unknown', wishlist_consideration: wishlist ?? 'unknown', purchase_consideration: purchase ?? 'unknown' });
      record.reason_raw = text(game.comment) || null; record.completed = true;
      record.web_optional = { familiarity, interest, wishlist_consideration: wishlist, purchase_consideration: purchase };
      record.actual_wishlist_action = 'not_collected'; record.actual_purchase_action = 'not_collected';
    }
    fields(body.service, ['reasons_convincing', 'questions_clear', 'too_many_questions', 'interested_game_found', 'difficulties', 'improvements']);
    const service = body.service, record = feedbackRecord(pilot, null, { snapshot });
    const clear = choice(service.questions_clear, ['yes', 'no', 'unknown']);
    Object.assign(record.answers, { reasons_convincing: choice(service.reasons_convincing, ['yes', 'no', 'unknown']) ?? 'unknown',
      questions_hard_to_understand: clear === 'yes' ? 'no' : clear === 'no' ? 'yes' : 'unknown',
      too_many_questions: choice(service.too_many_questions, ['yes', 'no', 'unknown']) ?? 'unknown',
      selectable_game_found: choice(service.interested_game_found, ['yes', 'no', 'unknown']) ?? 'unknown' });
    record.difficulties_raw = text(service.difficulties) || null; record.improvements_raw = text(service.improvements) || null;
    record.web_optional = structuredClone(service); record.completed = true;
    state.feedback = pilot.feedback;
    state.receipt = { id: randomUUID(), submission_id: body.submission_id, saved_at: new Date(this.now()).toISOString() };
    state.phase = 'complete';
    this.analytics.feedback(state);
  }
}
