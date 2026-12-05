import { setReferenceSelected, referenceInputFromDraft } from './reference-selection.mjs';
import { createQuestionVideo, disposeQuestionVideos } from './question-video.mjs';
import { SteamSelection, steamGameLists } from './steam-selection.mjs';
import { studyUI, renderStudyFeedback } from './user-study.mjs';
import { createSteamProfileHelp } from './steam-profile-help.mjs';

const main = document.querySelector('#main'), errorBox = document.querySelector('#error');
let state = null, busy = false, screen = 'start', draft = null;
let scopeMenu = null;
let pendingStart = null, anchorCatalog = null, anchorRequest = null, anchorLoadError = null;
const libraryDraft = new Map();
const steam = new SteamSelection({ library: libraryDraft, request: (...args) => api(...args) });
let steamMode = false, anchorImages = null, manualNotice = '', uncertainStart = null;
const startKey = 'rogue-start';
let reviewing = null, handoffId = null, sessionVersion = 0;
const handoffSignal = 'rogue-session-replaced';
const sessionChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(handoffSignal) : null;
let lastHandoff = null;
const dimensionLabels = { D1: '조작 방식', D2: '전투·시간 진행 방식', D3: '주요 활동', D4: '아이템·능력 구성', D5: '도전과 성장', D6: '탐색 및 정보 안내', D6A: '화면의 정보 안내', D6B: '탐색하며 배우는 규칙' };
const friendly = value => String(value ?? '').replace(/\bD[1-6](?:[AB])?\b/g, code => dimensionLabels[code] ?? '게임 특징');
const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = friendly(text);
  if (className) node.className = className;
  return node;
};
const append = (parent, ...children) => { parent.append(...children.filter(Boolean)); return parent; };
function button(label, action, secondary = false) {
  const node = el('button', label, secondary ? 'button secondary' : 'button'); node.type = 'button';
  node.addEventListener('click', action); return node;
}
const paragraph = text => el('p', text);
function header(eyebrow, title, description) {
  return append(el('div', null, 'page-heading'), el('p', eyebrow, 'eyebrow'), el('h1', title), paragraph(description));
}
const needsNewSession = error => error.status === 401 || error.code === 'activity_result_changed';
function setError(error, retry = null, retryLabel = '다시 시도') {
  errorBox.replaceChildren(paragraph(error.message ?? '잠시 후 다시 시도해 주세요.'));
  if (needsNewSession(error)) errorBox.append(button('새 독립 세션 시작', () => start(), true));
  else if (retry) errorBox.append(button(retryLabel, retry, true));
  else errorBox.append(button('현재 진행 상태 다시 불러오기', restore, true));
  errorBox.hidden = false;
}
async function api(path, body, method = 'POST', { signal } = {}) {
  const version = sessionVersion;
  const response = await fetch(path, { method: body === undefined ? 'GET' : method, credentials: 'same-origin', signal,
    headers: body === undefined ? { Accept: 'application/json','X-Question-Contract':'staged-budget/1' } : { 'Content-Type': 'application/json', 'X-Recommend-Request': '1','X-Question-Contract':'staged-budget/1',
      ...(state?.attempt_id ? { 'X-Recommend-Attempt': state.attempt_id } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const value = await response.json();
  if (version !== sessionVersion) throw new Error('Session changed', { cause: handoffSignal });
  if (!response.ok) throw Object.assign(new Error(value.error), { status: response.status, code: value.code,
    retryAfter: /^\d+$/.test(response.headers.get('retry-after') ?? '') ? Math.min(3600, Number(response.headers.get('retry-after'))) : null });
  return value;
}
async function work(action, onError = setError) {
  if (busy) return; busy = true; errorBox.hidden = true;
  main.setAttribute('aria-busy', 'true');
  const controls = [...main.querySelectorAll('button:enabled, input:enabled, select:enabled, textarea:enabled')];
  controls.forEach(node => { node.disabled = true; });
  try { await action(); } catch (error) { if (error.cause !== handoffSignal) await onError(error); }
  finally { busy = false; main.removeAttribute('aria-busy'); controls.forEach(node => { node.disabled = false; }); }
}
function clearPendingStart() {
  pendingStart = null;
  try { sessionStorage.removeItem(startKey); } catch { /* Optional storage. */ }
}
function startRequest(anchors, referenceInput, proof) {
  const selection = JSON.stringify(proof ? { referenceInput, proof } : referenceInput ?? anchors);
  if (!pendingStart) {
    try {
      const stored = sessionStorage.getItem(startKey);
      pendingStart = /^[a-f\d-]{36}$/.test(stored ?? '') ? { id: stored, selection: '[]' } : JSON.parse(stored);
    } catch { /* Memory still deduplicates retries. */ }
  }
  if (pendingStart?.selection !== selection || typeof pendingStart.id !== 'string')
    pendingStart = { id: crypto.randomUUID(), selection };
  try { sessionStorage.setItem(startKey, JSON.stringify(proof ? { id: pendingStart.id, selection: 'steam', kind: 'steam' } : pendingStart)); } catch { /* Optional storage. */ }
  return { start_id: pendingStart.id, ...(referenceInput ? { reference_input: referenceInput } : anchors.length ? { anchors } : {}), ...proof,
    ...(studyUI.enabled?{study_consent:studyUI.checked}:{}) };
}
function acceptStart(view) {
  uncertainStart = null;main.inert = false;
  clearPendingStart(); clearDrafts(); libraryDraft.clear();steam.clear();steamMode = false;manualNotice = '';showSession(view);
}
async function recoverPendingStart() {
  await work(async () => {
    try { acceptStart(await api('/api/session/recover-start', { start_id: uncertainStart.start_id })); }
    catch (error) {
      if (error.code === 'start_not_found') {
        const fromReload = uncertainStart.fromReload;
        uncertainStart = null;main.inert = false;render();
        if (steamMode && !steam.valid()) { steam.invalidate({ code: 'preparation_expired' });render(); }
        if (fromReload) {
          clearPendingStart();setError({ message: '이 요청으로 시작된 추천은 없어요. 기록을 다시 가져오거나 직접 게임을 선택해 주세요.' }, openSteamPrivacy, 'Steam 기록으로 시작하기');return;
        }
        setError({ message: '추천은 아직 시작되지 않았어요. 선택한 내용으로 다시 시작할 수 있어요.' }, () => {
          const form = main.querySelector('.anchor-selection');if (form) form.requestSubmit();else start();
        }, '선택한 내용으로 다시 시작');
        return;
      }
      throw error;
    }
  }, () => setError({ message: '추천 시작 상태를 확인하지 못했어요. 연결을 확인하고 다시 확인해 주세요.' }, recoverPendingStart, '추천 시작 상태 확인'));
}
async function start(anchors = [], referenceInput, proof) {
  await work(async () => {
    const request = startRequest(anchors, referenceInput, proof);
    let view;
    try { view = await api('/api/session', request); }
    catch (error) {
      if (proof && (!error.status || error.status >= 500)) {
        try { view = await api('/api/session/recover-start', { start_id: request.start_id }); }
        catch (recovery) {
          if (recovery.code !== 'start_not_found') { uncertainStart = request;main.inert = true; }
          throw error;
        }
      } else { if (needsNewSession(error) || error.status === 409) clearPendingStart();throw error; }
    }
    acceptStart(view);
  }, error => {
    if (uncertainStart) return setError({ message: '추천 시작 상태를 확인해야 해요. 같은 요청을 확인한 뒤 계속할게요.' }, recoverPendingStart, '추천 시작 상태 확인');
    if (proof && ['preparation_expired', 'preparation_catalog_changed', 'steam_import_mismatch'].includes(error.code)) {
      steam.invalidate(error);render();return;
    }
    if (proof) return setError({ message: '추천을 시작하지 못했어요. 선택한 내용은 유지했으니 다시 시도해 주세요.' }, () => main.querySelector('.anchor-selection')?.requestSubmit());
    if (!anchors.length && !referenceInput) return setError(error, () => start());
    if (error.status === 400) return setError(error, () => main.querySelector('.reference-card')?.focus(), '선택 수정하기');
    setError(error, () => main.querySelector('.anchor-selection')?.requestSubmit());
  });
}
async function openAnchorSelection() {
  if (busy) return;
  if (steamMode) {
    steam.manual();steamMode = false;anchorCatalog = null;
    manualNotice = '선택한 지원 게임은 유지했어요. 이제 직접 선택한 경험으로 시작해요.';
  }
  screen = 'anchors';
  anchorLoadError = null;
  render();
  if (anchorCatalog || anchorRequest) return;
  anchorRequest = Promise.all([api('/api/activity-anchors'), api('/game-images.json').catch(() => ({ images: [] }))]);
  try {
    const [{ games }, { images }] = await anchorRequest;
    anchorImages = images;
    if (!steamMode) {
      anchorCatalog = games.map(game => ({ ...game, image: images.find(image => image.appid === game.appid)?.path }));
      const allowed = new Set(games.map(game => game.appid));for (const appid of libraryDraft.keys()) if (!allowed.has(appid)) libraryDraft.delete(appid);
    }
  } catch (error) {
    if (error.cause !== handoffSignal) anchorLoadError = '게임 목록을 불러오지 못했어요.';
  } finally {
    anchorRequest = null;
    if (screen === 'anchors' && !steamMode && !busy) render();
  }
}
function openSteamPrivacy() { if (busy) return;steam.cancel();steamMode = true;screen = 'steam-privacy';render(); }
async function openSteamProfile() {
  if (busy) return;
  steam.cancel();steamMode = true;screen = 'steam-profile';
  const preparing = steam.prepare(), generation = steam.sequence;render();
  if (!anchorImages) anchorImages = (await api('/game-images.json').catch(() => ({ images: [] }))).images;
  await preparing;
  if (screen === 'steam-profile' && steamMode && generation === steam.sequence) render();
}
function showSteamSelection() {
  anchorCatalog = steam.order.map(game => ({ ...game, image: anchorImages?.find(image => image.appid === game.appid)?.path }));
  screen = 'anchors';render();
}
function startSteam() {
  if (steam.reviewRequired) return;
  const body = steam.body();if (!body) { render();return; }
  const { reference_input, ...proof } = body;start([], reference_input, proof);
}
function renderSteamPrivacy() {
  main.append(header('STEAM 기록', '게임 기록 공개 범위를 먼저 확인해 주세요.', '공개 설정을 바꾸지 않고 직접 게임을 선택해도 괜찮아요.'));
  const panel = el('section', null, 'panel steam-privacy');
  const list = el('ul');
  for (const text of ['Steam 프로필의 게임 정보가 공개되어 있어야 기록을 확인할 수 있어요.',
    '플레이 시간은 따로 숨길 수 있고, 개별 비공개 게임은 조회되지 않을 수 있어요.',
    '게임 정보를 공개하면 이 서비스뿐 아니라 다른 사람도 볼 수 있어요.',
    '친구 목록이나 인벤토리는 공개하지 않아도 돼요.']) list.append(el('li', text));
  panel.append(list, externalLink('Steam 공개 설정 열기 ↗', 'https://steamcommunity.com/my/edit/settings'),
    paragraph('Steam에서 설정을 확인한 뒤 이 페이지로 돌아와 주세요.'),
    append(el('div', null, 'actions'), button('프로필 주소 입력하기', openSteamProfile), button('직접 게임 선택하기', openAnchorSelection, true),
      button('시작 화면으로', () => { steam.cancel();screen = 'start';render(); }, true)));
  main.append(panel);
}
function renderSteamProfile() {
  main.append(header('STEAM 기록', 'Steam 게임 기록 가져오기', '프로필 주소를 입력하면 지원 게임의 기록만 확인해요.'));
  const form = el('form', null, 'panel steam-profile');
  const label = el('label', 'Steam 프로필 주소 또는 SteamID64');label.htmlFor = 'steam-account';
  const input = el('input');input.id = 'steam-account';input.name = 'account';input.type = 'text';input.maxLength = 256;
  input.autocomplete = 'off';input.setAttribute('autocapitalize', 'off');input.spellcheck = false;input.required = true;input.value = steam.account;
  input.setAttribute('aria-describedby', 'steam-input-help steam-status');
  if (steam.errorCode === 'steam_invalid_account') input.setAttribute('aria-invalid', 'true');
  input.addEventListener('input', () => { steam.account = input.value; });
  const help = paragraph('Steam 앱에서 복사한 프로필 주소를 붙여넣어 주세요. /profiles/ 또는 /id/로 된 주소와 SteamID64를 사용할 수 있어요.');help.id = 'steam-input-help';help.className = 'meta';
  const waiting = ['preparing', 'loading'].includes(steam.phase);
  const status = paragraph(steam.phase === 'loading' ? 'Steam 게임 기록을 가져오는 중이에요.' : steam.phase === 'preparing' ? 'Steam 조회를 준비하고 있어요.' : steam.notice);
  status.id = 'steam-status';status.setAttribute('role', steam.phase === 'error' ? 'alert' : 'status');
  if (waiting) status.setAttribute('aria-busy', 'true');
  const submit = el('button', '게임 기록 가져오기', 'button');submit.type = 'submit';submit.disabled = waiting || steam.preparation?.steam_available === false;
  input.disabled = waiting;
  form.append(label, input, createSteamProfileHelp(), help, status, paragraph('Steam 로그인이나 계정 소유 인증은 아니에요. 비밀번호나 API 키는 입력하지 않아요. 입력한 주소는 이번 조회에만 사용하고 저장하지 않아요.'),
    append(el('div', null, 'actions'), submit, button('직접 게임 선택하기', openAnchorSelection, true),
      button('공개 설정 안내', () => { steam.cancel();screen = 'steam-privacy';render(); }, true)));
  form.addEventListener('submit', async event => {
    event.preventDefault();if (waiting || busy) return;
    const pending = steam.lookup(input.value);render();
    const generation = steam.sequence, ok = await pending;
    if (generation !== steam.sequence || !steamMode || screen !== 'steam-profile') return;
    if (ok) showSteamSelection();else { render();main.querySelector('#steam-account')?.focus(); }
  });
  main.append(form);
}
async function restore() {
  await work(async () => { showSession(await api('/api/session')); });
}
function showSession(view) {
  if(state?.attempt_id!==view?.attempt_id)studyUI.reset();
  state = view; reviewing = null; scopeMenu = null; screen = view?.phase ?? 'start'; render();
}
async function mutate(path, body, method) {
  await work(async () => {
    showSession(await api(path, { revision: state.revision, ...body }, method));
  });
}
function clearDrafts(keep = null) {
  if (draft?.key !== keep) draft = null;
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith('rogue-feedback:') && key !== keep) sessionStorage.removeItem(key);
    }
  } catch { /* The in-memory draft has already been cleared. */ }
}
async function beginAgain() {
  if (busy || !state) return;
  if (!window.confirm('처음부터 다시 시작할까요? 첫 질문으로 돌아가며 제출한 피드백은 보관됩니다.')) return;
  await work(async () => {
    const version = sessionVersion;
    if (screen === 'results') await acknowledgeVisibleResult();
    if (version !== sessionVersion) return;
    handoffId ??= crypto.randomUUID();
    const view = await api('/api/session/handoff', {
      revision: state.revision, attempt_id: state.attempt_id, start_id: handoffId
    });
    clearDrafts();
    lastHandoff = view.attempt_id;
    sessionChannel?.postMessage(lastHandoff);
    try { localStorage.setItem(handoffSignal, lastHandoff); } catch { /* Broadcast still reaches open tabs. */ }
    sessionVersion++;
    clearPendingStart();
    viewedResults.clear();
    handoffId = null;
    showSession(view);
  });
}
function restartButton() {
  return append(el('div', null, 'actions'), button('처음부터 다시 시작', beginAgain, true));
}
async function refreshAfterSessionChange(preserve = null) {
  steam.clear();steamMode = false;manualNotice = '';libraryDraft.clear();uncertainStart = null;main.inert = false;
  sessionVersion++;
  const version = sessionVersion;
  if (!preserve) clearDrafts();
  pendingStart = null; handoffId = null; viewedResults.clear();
  state = null; reviewing = null; scopeMenu = null; screen = 'start';
  main.querySelectorAll('video').forEach(video => video.pause());
  main.replaceChildren(paragraph('현재 세션을 확인하고 있습니다…'));
  errorBox.hidden = true;
  try {
    const view = await api('/api/session');
    clearDrafts(view.attempt_id === preserve ? `rogue-feedback:${preserve}` : null);
    showSession(view);
  }
  catch (error) {
    if (version !== sessionVersion) return;
    clearDrafts();
    showSession(null);
    if (error.status !== 401 || error.code === 'activity_setup_changed') setError(error);
  }
}
function receiveHandoff(id) {
  if (!id || id === lastHandoff) return;
  lastHandoff = id;
  clearPendingStart();
  refreshAfterSessionChange();
}
sessionChannel?.addEventListener('message', event => receiveHandoff(event.data));
window.addEventListener('storage', event => { if (event.key === handoffSignal) receiveHandoff(event.newValue); });
window.addEventListener('pagehide', () => { steam.clear();const input = main.querySelector('#steam-account');if (input) input.value = '';disposeQuestionVideos(); main.querySelectorAll('video').forEach(v => v.pause()); main.hidden = true; errorBox.hidden = true; });
window.addEventListener('pageshow', event => {
  if (event.persisted) { refreshAfterSessionChange(state?.attempt_id); main.hidden = false; }
});
function render() {
  disposeQuestionVideos();
  main.querySelectorAll('video').forEach(video => { video.pause(); video.removeAttribute('src'); video.load(); });
  errorBox.hidden = true; main.replaceChildren();
  const index = ({ start: 0, anchors: 0, 'steam-privacy': 0, 'steam-profile': 0, questions: 1, results: 2, feedback: 3, complete: 4 })[screen];
  const steps = document.querySelector('#steps'); steps.replaceChildren();
  ['시작', '선호 질문', '추천 결과', '피드백', '완료'].forEach((title, i) => {
    const item = el('li', `${i + 1}. ${title}`, i === index ? 'current' : i < index ? 'done' : '');
    if (i === index) item.setAttribute('aria-current', 'step'); steps.append(item);
  });
  ({ start: renderStart, anchors: renderAnchorSelection, 'steam-privacy': renderSteamPrivacy, 'steam-profile': renderSteamProfile, questions: renderQuestions,
    results: renderResults, feedback: renderFeedback, complete: renderComplete })[screen]();
  (main.querySelector('#scope-panel-title') ?? main).focus(); window.scrollTo(0, 0);
}
function renderStart() {
  main.append(header('FIND YOUR NEXT RUN', '다음 한 판, 어떤 경험을 원하나요?',
    '로그라이크·로그라이트 게임의 실제 조작, 주요 활동, 진행 방식을 살펴보고 지금의 취향과 연결해 드려요.'));
  const panel = el('section', null, 'panel intro');
  panel.append(el('h2', '몇 가지 질문으로 시작해요'));
  const consent = studyUI.panel();if(consent)panel.append(consent);
  const list = el('ul');
  ['태그 대신 검수한 게임플레이 특징을 바탕으로 추천합니다.', '최대 12개 질문에 답해요. 모르겠는 질문은 건너뛰어도 됩니다.',
    '언제든 현재 답변만으로 결과를 볼 수 있어요.', '결과를 살펴본 뒤 이 페이지에서 짧은 피드백을 남겨 주세요.'].forEach(t => list.append(el('li', t)));
  panel.append(list, append(el('div', null, 'actions'),
    button('Steam 기록으로 시작하기', openSteamPrivacy), button('아는 게임으로 시작', openAnchorSelection, true), button('바로 추천 시작', () => start(), true)),
    paragraph('Steam 기록을 가져오거나 재미있게 플레이한 게임을 직접 선택해 보세요. 선택 없이 취향 질문부터 시작해도 괜찮아요.'));
  main.append(panel, privacy());
}
function renderAnchorSelection() {
  main.append(header('게임 선택', '재미있게 플레이했던 게임을 선택해 주세요.', '여러 게임을 선택할 수 있어요. 선택한 게임을 바탕으로 어떤 플레이를 좋아하는지 알아볼게요.'));
  const back = button(steamMode ? '프로필 다시 입력' : '시작 화면으로', () => { if (steamMode) openSteamProfile();else { screen = 'start';render(); } }, true);
  const direct = button('게임 선택 없이 시작', () => {
    if (!steamMode) return start();
    for (const appid of libraryDraft.keys()) setReferenceSelected(libraryDraft, appid, false);startSteam();
  }, true);
  if (!anchorCatalog) {
    const status = paragraph(anchorLoadError ?? '게임 목록을 불러오는 중이에요…');
    status.setAttribute('role', 'status');
    main.append(append(el('section', null, 'panel'), status, append(el('div', null, 'actions'),
      anchorLoadError ? button('목록 다시 불러오기', openAnchorSelection) : null, direct, back)));
    return;
  }
  const form = el('form', null, 'panel anchor-selection');
  if (steamMode) {
    const notice = paragraph(steam.reviewRequired ? '지원 게임 목록이 바뀌었어요. 선택을 다시 확인한 뒤 계속해 주세요.' : steam.notice);
    notice.className = 'steam-result';notice.setAttribute('role', 'status');form.append(notice);
    if (steam.reviewRequired) form.append(button('새 지원 목록 확인했어요', () => { steam.reviewRequired = false;render(); }, true));
    form.append(append(el('div', null, 'actions steam-options'), button('기록 다시 가져오기', openSteamProfile, true), button('직접 선택으로 계속', openAnchorSelection, true)));
  } else if (manualNotice) { const notice = paragraph(manualNotice);notice.setAttribute('role', 'status');form.append(notice); }
  const count = el('p', '', 'selection-count'); count.setAttribute('role', 'status');
  const grid = el('div', null, 'reference-grid'); grid.setAttribute('role', 'group'); grid.setAttribute('aria-label', '재미있게 플레이한 게임');
  const lists = steamMode ? steamGameLists(anchorCatalog, steam.result?.reference_input.library_snapshot ?? []) : { primary: anchorCatalog, additional: [] };
  const primaryIds = new Set(lists.primary.map(game => game.appid));
  const extraGrid = el('div', null, 'reference-grid');extraGrid.id = 'additional-reference-games';
  extraGrid.setAttribute('role', 'group');extraGrid.setAttribute('aria-label', '목록에 없는 지원 게임 직접 추가');
  const extraHeading = el('p', '', 'additional-selection-label');
  const extraToggle = button('', () => { steam.extrasExpanded = !steam.extrasExpanded;updateSelection(); }, true);
  extraToggle.id = 'additional-games-toggle';extraToggle.setAttribute('aria-controls', extraGrid.id);
  const cards = [];
  const updateSelection = () => {
    const selectedCount = [...libraryDraft.values()].filter(row => row.selected).length;
    count.textContent = `${selectedCount}개 선택`;
    clear.disabled = selectedCount === 0;
    for (const card of cards) {
      const selected = Boolean(libraryDraft.get(Number(card.dataset.appid))?.selected);
      card.setAttribute('aria-pressed', String(selected));
      card.querySelector('.reference-state').textContent = selected ? '✓ 선택됨' : '+ 선택';
      if (card.parentNode === extraGrid) card.hidden = !steam.extrasExpanded && !selected;
    }
    const extrasSelected = lists.additional.some(game => libraryDraft.get(game.appid)?.selected);
    extraGrid.hidden = !steam.extrasExpanded && !extrasSelected;
    extraHeading.hidden = extraGrid.hidden;
    extraHeading.textContent = steam.extrasExpanded ? '다른 지원 게임' : '직접 추가한 선택 게임';
    extraToggle.textContent = steam.extrasExpanded ? '추가 목록 접기' : lists.primary.length ? '목록에 없는 게임 직접 추가하기' : '지원 게임 직접 선택하기';
    extraToggle.setAttribute('aria-expanded', String(steam.extrasExpanded));
  };
  const clear = button('전체 선택 해제', () => {
    for (const appid of [...libraryDraft.keys()]) setReferenceSelected(libraryDraft, appid, false);
    updateSelection();
  }, true);
  form.append(append(el('div', null, 'reference-toolbar'), count, clear));
  for (const { appid, name, image } of anchorCatalog) {
    const card = button('', () => {
      setReferenceSelected(libraryDraft, appid, !libraryDraft.get(appid)?.selected);
      updateSelection();
      if (card.hidden) extraToggle.focus();
    }, true);
    card.className = 'reference-card'; card.dataset.appid = appid; card.id = `reference-${appid}`;
    card.setAttribute('aria-label', name);
    const artwork = el('span', null, 'reference-artwork');
    const fallback = el('span', name, 'reference-image-fallback');
    artwork.append(fallback);
    if (image || studyUI.enabled) {
      const img = el('img'); img.alt = ''; img.width = 300; img.height = 450;
      img.decoding = 'async';
      img.onload = () => { fallback.hidden = true; };
      img.onerror = () => { img.hidden = true; fallback.hidden = false; };
      img.src = image ?? `https://cdn.akamai.steamstatic.com/steam/apps/${appid}/library_600x900.jpg`;
      artwork.append(img);
    }
    card.append(artwork, el('span', '', 'reference-state'), el('span', name, 'reference-name'));
    (primaryIds.has(appid) ? grid : extraGrid).append(card);cards.push(card);
  }
  grid.hidden = lists.primary.length === 0;
  form.append(grid);
  if (steamMode && lists.additional.length) form.append(append(el('div', null, 'additional-games'), extraToggle, extraHeading, extraGrid));
  updateSelection();
  const submit = el('button', '선택한 게임으로 시작', 'button'); submit.type = 'submit';
  if (steamMode) { submit.disabled = !steam.valid();direct.disabled = !steam.valid(); }
  form.append(append(el('div', null, 'actions'), submit, direct, back));
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (steamMode) { startSteam();return; }
    const referenceInput = referenceInputFromDraft(libraryDraft);
    if (!referenceInput.library_snapshot.length) start();
    else start([], referenceInput);
  });
  main.append(form);
}
function privacy() {
  if(studyUI.enabled){const box=el('section',null,'panel privacy');box.append(el('h2','테스트 기록 안내'),paragraph(studyUI.notice),paragraph('새로고침 복구와 사용자 분리를 위한 기본 세션은 서버에 저장하며 복구 쿠키는 7일간 유효합니다. 동의 여부와 관계없이 추천을 이용할 수 있습니다. 동의한 익명 평가만 발표용 내보내기에 포함하고, 미선택 평가는 부정 평가로 처리하지 않습니다. 영상과 이미지는 기존 공식 Steam 자료를 사용합니다.'));return box;}
  const box = el('aside', null, 'privacy');
  box.append(el('h2', '테스트 기록 안내'), paragraph('선택한 게임과 보유·플레이 경험, 질문 응답, 추천 결과와 선택적 평가를 서비스 개선을 위해 서버에 저장합니다. 이름과 연락처는 요청하지 않습니다. Steam 경로에서 입력한 프로필 주소는 조회에만 사용하며 저장하지 않습니다. 자유 의견에도 식별 가능한 개인정보를 적지 말아 주세요.'),
    paragraph('기록은 세션 생성일부터 최대 30일 보관 후 삭제합니다. 조기 삭제는 테스트 진행자에게 제출 완료 화면의 접수 번호로 요청할 수 있습니다. 브라우저 복구 쿠키는 7일간 유효하며 같은 브라우저의 새로고침에서 이어갈 수 있습니다.'),
    paragraph('서비스 이용 규모와 이탈 구간을 확인하고 최종 발표에 집계로 활용하기 위해 방문·추천 시작·결과 화면 표시·피드백 제출을 기록합니다. 이름·Steam 계정·IP 주소는 이용 통계에 저장하지 않습니다. 무작위 브라우저 쿠키는 30일간 유지하며 서버에는 해시만 저장합니다. 쿠키 삭제·다른 기기 사용 시 중복될 수 있어 방문자는 추정치입니다. 결과 화면 표시는 실제 읽음이나 구매를 뜻하지 않습니다. 영상 미리보기 이미지는 Steam에서 가져오며, 영상을 재생하거나 장면을 선택할 때 영상 파일에 연결합니다.'));
  return box;
}
function activities(rows) {
  const list = el('div', null, 'activities');
  const sorted = [...rows].sort((a, b) => (a.dimension === 'D3' ? -1 : 0) - (b.dimension === 'D3' ? -1 : 0));
  sorted.forEach(row => list.append(append(el('div'), el('h3', dimensionLabels[row.dimension] ?? '게임 특징'), paragraph(row.description), el('p', `${({ confirmed: '확인됨', partial: '일부 확인', unknown: '미확인' })[row.status] ?? row.status} · ${row.scope ?? '기록된 범위에 한함'}`, 'meta'))));
  if (!rows.length) list.append(paragraph('주요 활동 설명 미확인. 활동이 없다는 뜻은 아닙니다.'));
  return list;
}
function questionProgress() {
  const progress = el('progress'); progress.max = state.limit; progress.value = state.questions_presented;
  progress.setAttribute('aria-label', '제시된 질문 수');
  const remaining = Math.max(0, state.limit - state.questions_presented);
  return append(el('div', null, 'progress'), el('p', state.question_policy?`질문 ${state.questions_presented}/${state.limit} · ${state.budget_choice?'현재 단계 완료':`이후 최대 ${remaining}개`}`:`최대 ${state.limit}개 중 ${state.questions_presented}개 질문 제시 · 이후 최대 ${remaining}개`), progress);
}
function renderQuestions() {
  if(state.budget_choice&&reviewing===null){
    main.append(header('선호 질문','여기서 추천을 확인할까요?',
      '지금까지 답변한 내용으로 추천 결과를 확인할 수 있어요. 원하시면 4문항을 더 답할 수 있어요. 추가 질문이 추천 게임의 증가를 보장하지는 않아요.'),questionProgress(),
      append(el('section',null,'panel budget-choice'),button('← 이전 질문',()=>moveQuestion(-1),true),append(el('div',null,'actions'),
        button('지금 추천 결과 보기',()=>mutate('/api/recommendations',{})),
        button('4문항 더 답하기',()=>{const key=`rogue-budget-extension:${state.attempt_id}:${state.limit}:${state.revision}`;let request=sessionStorage.getItem(key);if(!request){request=crypto.randomUUID();sessionStorage.setItem(key,request);}return mutate('/api/questions/extend',{request_id:request,from_budget:state.limit});},true))));
    return;
  }
  if (scopeMenu) { renderScopeMenu(); return; }
  const q = reviewing === null ? state.question : state.history[reviewing];
  if (!q && state.scope_controls) {
    const limit = state.question_pause === 'question_limit';
    main.append(header('선호 질문', limit ? '질문 한도에 도달했어요' : '현재 범위에서 더 물을 질문이 없어요',
      limit ? '현재 답변을 바탕으로 결과를 확인할 수 있어요.' :
        '그룹 제외를 철회하거나 게임을 개별 복구해 질문을 이어갈 수 있어요.'), questionProgress(),
    append(el('section', null, 'panel scope-pause'), scopeStatus(), append(el('div', null, 'actions'),
      scopeEntry('추천 범위 다시 조정'),
      button('현재 응답으로 결과 보기 →', () => mutate('/api/recommendations', {})),
      state.history.length ? button('← 이전 질문', () => moveQuestion(-1), true) : null)));
    return;
  }
  if (!q) { screen = 'results'; render(); return; }
  if (reviewing === null && q.question_scope?.game_specific && !state.game_intro_acknowledged) {
    main.append(header('게임별 플레이', '이제 실제 게임을 살펴볼게요.',
      '게임의 플레이 방식을 살펴보면서 취향을 조금 더 구체적으로 알아볼게요.'),
    append(el('section', null, 'panel game-intro'), paragraph('플레이해 본 적이 없어도 괜찮아요. 영상이나 설명을 보고 답변해 주세요.'),
      button('게임별 질문 시작하기', async () => {
        await work(async () => {
          await api('/api/question-intro', { attempt_id: state.attempt_id });
          state.game_intro_acknowledged = true;
          render();
        });
      })));
    main.querySelector('.game-intro button').id = 'game-intro-start';
    return;
  }
  const activityQuestion = q.kind === 'activity_group';
  if (state.candidate_summary?.excluded_count) main.append(el('p', '이미 보유하거나 재미있게 플레이했다고 선택한 게임은 새로운 추천 대상에서 제외했어요.', 'candidate-notice meta'));
  const display = q.presentation;
  if (display) main.append(el('h1', '선호 질문', 'sr-only'), el('p', display.game_specific ? '게임별 플레이' : '플레이 취향', 'eyebrow'), questionProgress());
  else main.append(activityQuestion
    ? header('활동 탐색', '아는 게임의 플레이 활동', '설명에 나온 활동이 있는 게임을 더 찾아보고 싶은지 답해 주세요.')
    : header('YOUR PLAY STYLE', '어떤 플레이가 마음에 드나요?', '설명에 대한 예상 선호를 답해 주세요. 직접 플레이한 경험은 없어도 괜찮아요.'), questionProgress());
  if (state.scope_controls) main.append(append(el('section', null, 'scope-toolbar'), scopeStatus(), scopeEntry()));
  const panel = el('section', null, 'panel question');
  const back = button('← 이전 질문', () => moveQuestion(-1), true);
  back.disabled = (reviewing ?? state.history.length) === 0;
  const next = reviewing === null ? null : button('다음 질문 →', () => moveQuestion(1), true);
  panel.append(append(el('div', null, 'actions question-navigation'), back, next));
  if (display) {
    panel.append(el('h2', display.title));
    if (q.gameplay_help) panel.append(questionMedia(q.gameplay_help, true));
    if (display.reference_example) panel.append(el('p', display.reference_example.cue, 'meta'));
    panel.append(el('p', display.reference_example?.prompt ?? display.prompt, 'question-prompt'));
    display.essential.forEach(text => panel.append(paragraph(text)));
    if (display.details.length) panel.append(append(el('details', null, 'play-details'),
      el('summary', '플레이 방식 자세히 알아보기'), ...display.details.map(paragraph)));
  } else {
    panel.append(el('h2', q.title), paragraph(q.prompt));
    if (q.gameplay_help) panel.append(questionMedia(q.gameplay_help));
    if (q.context.length) panel.append(activities(q.context));
  }
  if (reviewing !== null) panel.append(paragraph(state.question_policy?'답을 바꾸면 이 질문 이후의 응답과 단계 연장을 취소하고 다음 질문을 다시 고릅니다.':'답을 바꾸면 이 질문 이후의 응답을 지우고 다음 질문을 다시 고릅니다.'));
  const group = el('div', null, 'choices'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', q.target);
  q.options.forEach(option => {
    const b = button(option.label, () => selectAnswer(q, option.value), true);
    b.disabled = Boolean(option.disabled);
    if (option.description) b.append(el('span', option.description, 'choice-description'));
    if (option.source_games) {
      b.append(el('span', `참고 게임 · ${option.source_games.slice(0, 2).map(game => game.name).join(' · ')}${option.source_games.length > 2 ? ` 외 ${option.source_games.length - 2}개` : ''}`, 'choice-description'));
    }
    if (option.disabled) b.append(el('span', '지금 더 살펴볼 질문이 없어요', 'choice-description'));
    if (reviewing !== null) b.setAttribute('aria-pressed', String(q.value === option.value));
    group.append(b);
    if (option.source_games?.length > 2) group.append(append(el('details'), el('summary', `${option.label}의 전체 참고 게임`),
      paragraph(option.source_games.map(game => game.name).join(' · '))));
  });
  const skip = button(activityQuestion ? '이 활동 질문 건너뛰기' : '이 항목 건너뛰기', () => selectAnswer(q, null), true);
  if (reviewing !== null) skip.setAttribute('aria-pressed', String(q.value === null));
  if (activityQuestion) group.append(skip);
  else if (!display) panel.append(el('h3', q.target));
  panel.append(group, append(el('div', null, 'actions'), activityQuestion ? null : skip,
    button('현재 응답으로 결과 보기 →', () => mutate('/api/recommendations', {}))));
  if (display) {
    const videoInformation = panel.querySelector('.video-information');
    if (videoInformation) panel.append(videoInformation);
  }
  main.append(panel);
}
function moveQuestion(direction) {
  const index = (reviewing ?? state.history.length) + direction;
  if (index < 0 || index > state.history.length) return;
  reviewing = index === state.history.length ? null : index;
  render();
}
function selectAnswer(question, value) {
  if (reviewing === null) return mutate('/api/answers', { question_id: question.id, value });
  if (question.value === value) { moveQuestion(1); return; }
  return mutate('/api/answers', { question_id: question.id, value }, 'PATCH');
}

const scopeActions = {
  apply: { label: '그룹 제외', confirm: '이 범위로 제외 확정' },
  revoke_group: { label: '그룹 제외 철회', confirm: '그룹 제외 철회 확정' },
  restore_game: { label: '개별 복구', confirm: '이 게임 복구 확정' },
  remove_restore: { label: '개별 복구 취소', confirm: '개별 복구 취소 확정' },
};
const scopeGroupLabel = (key, groups = state.scope_controls.groups) => groups.find(group => group.key === key)?.title ?? key;
function scopeStatus() {
  const { hidden_games, active_exclusion_keys } = state.activity_scope;
  const groups = active_exclusion_keys.map(key => scopeGroupLabel(key)).join(' · ');
  return el('p', groups ? `활성 제외 ${active_exclusion_keys.length}개 · 숨긴 게임 ${hidden_games.length}개 · ${groups}`
    : '활성 제외 없음', 'meta');
}
function scopeEntry(label = '추천 범위 조정') {
  const control = button(label, () => {
    if (busy) return;
    scopeMenu = {}; render();
  }, true);
  control.id = 'scope-entry';
  return control;
}
function closeScopeMenu() {
  if (busy) return;
  scopeMenu = null; render();
  document.querySelector('#scope-entry')?.focus();
}
function cancelScopePreview() {
  if (busy) return;
  const { triggerId } = scopeMenu; scopeMenu = {}; render();
  document.getElementById(triggerId)?.focus();
}
main.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !scopeMenu || busy) return;
  event.preventDefault();
  if (scopeMenu.preview) cancelScopePreview();
  else closeScopeMenu();
});
async function scopeError(error) {
  if (error.status !== 409) {
    setError(error.status ? error : new Error('서버 응답을 확인하지 못했습니다. 현재 진행 상태를 다시 불러와 주세요.'));
    return;
  }
  scopeMenu = null;
  try {
    showSession(await api('/api/session'));
    if (state.scope_controls) { scopeMenu = {}; render(); }
    setError(new Error('최신 진행 상태를 불러왔습니다. 범위를 바꾸려면 미리보기에서 변경 내용을 다시 확인해 주세요.'));
  } catch (refreshError) {
    if (refreshError.cause !== handoffSignal) { render(); setError(refreshError); }
  }
}
function scopeAction(action, target, name) {
  const triggerId = `scope-${action}-${target.group_key ?? target.appid}`;
  const control = button(scopeActions[action].label + ' 미리보기', () => work(async () => {
    const request = { action, ...target, attempt_id: state.attempt_id, revision: state.revision,
      registry_fingerprint: state.scope_controls.registry_fingerprint };
    const preview = await api('/api/activity-scope/preview', request);
    scopeMenu = { request, preview, triggerId }; render();
  }, scopeError), true);
  control.id = triggerId;
  control.setAttribute('aria-label', `${name} ${control.textContent}`);
  return control;
}
function confirmScope() {
  return work(async () => {
    const { request, preview } = scopeMenu;
    const { session } = await api('/api/activity-scope', { ...request, preview_id: preview.preview_id });
    showSession(session);
  }, scopeError);
}
function scopeGameRow(game, groups) {
  const row = el('li', game.name);
  if (game.excluded_by?.length) row.append(el('p', `제외 이유 · ${game.excluded_by.map(key => scopeGroupLabel(key, groups)).join(' / ')}`, 'meta'));
  if (game.interested_in?.length) row.append(el('p', `더 찾고 싶은 활동 · ${game.interested_in.map(key => scopeGroupLabel(key, groups)).join(' / ')}`, 'meta'));
  return row;
}
function scopeGameList(games, groups) {
  const list = el('ul', null, 'scope-games');
  games.forEach(game => list.append(scopeGameRow(game, groups)));
  return list;
}
function renderScopeSettings(panel) {
  const { anchor, groups } = state.scope_controls;
  const { hidden_games, remaining_games, restored_games, restored_appids } = state.activity_scope;
  panel.append(el('h2', anchor ? `${anchor.name}의 검수 활동` : '참고 게임의 검수 활동'), scopeStatus());
  for (const group of groups) {
    const item = el('section', null, 'scope-group');
    item.append(el('h3', group.title), el('p', group.active ? '제외 적용 중' : '제외 적용 안 함', 'meta'),
      group.interested ? el('p', '이 활동을 더 찾고 싶다고 답했어요.', 'meta') : null, paragraph(group.summary),
      el('p', `검수 범위 · ${group.scope}`, 'meta'), el('p', '이 활동에 해당하는 게임', 'scope-label'),
      scopeGameList(group.members),
      scopeAction(group.active ? 'revoke_group' : 'apply', { group_key: group.key }, group.title));
    panel.append(item);
  }
  if (hidden_games.length) {
    panel.append(el('h2', '숨긴 게임 개별 복구'), paragraph('선택한 게임만 활성 그룹 제외의 예외로 둡니다.'));
    const list = el('ul', null, 'scope-games');
    hidden_games.forEach(game => list.append(append(scopeGameRow(game), scopeAction('restore_game', { appid: game.appid }, game.name))));
    panel.append(list);
  }
  if (restored_appids.length) {
    panel.append(el('h2', '개별 복구한 게임'));
    const list = el('ul', null, 'scope-games');
    for (const appid of restored_appids) {
      const game = restored_games.find(row => row.appid === appid) ?? remaining_games.find(row => row.appid === appid);
      list.append(append(el('li', game.name), scopeAction('remove_restore', { appid }, game.name)));
    }
    panel.append(list);
  }
  panel.append(append(el('div', null, 'actions'), button('질문으로 돌아가기', closeScopeMenu, true)));
}
function renderScopePreview(panel, preview) {
  const { scope } = preview;
  const newlyHidden = scope.hidden_games.filter(game => preview.newly_hidden_appids.includes(game.appid));
  panel.append(el('h2', preview.group?.title ?? preview.game.name),
    paragraph(`조작 · ${scopeActions[preview.action].label}`),
    paragraph(state.scope_controls.anchors ? `제외 범위에 포함된 참고 게임 ${scope.excluded_anchors.length}개` :
      scope.anchor_excluded ? `대표 게임 ${state.scope_controls.anchor.name}도 제외 범위에 포함돼요.` :
      `대표 게임 ${state.scope_controls.anchor.name}은 탐색 범위에 남아요.`),
    preview.interest_overlap_appids.length ? paragraph('더 찾고 싶다고 답한 활동에 속하는 게임에도 이번 제외 범위가 적용돼요.') : null);
  for (const [title, games] of [['새로 제외되는 게임', newlyHidden],
    ['계속 제외되는 게임', preview.still_hidden_games], ['다시 탐색할 수 있는 게임', preview.newly_visible_games]]) {
    const section = append(el('section', null, 'scope-change-list'), el('h3', title),
      games.length ? scopeGameList(games) : el('p', '없음', 'meta'));
    panel.append(section);
  }
  panel.append(append(el('details', null, 'scope-remaining'), el('summary', `변경 후 탐색 가능한 게임 ${scope.remaining_count}개`),
    scopeGameList(scope.remaining_games)),
  el('p', `이후 최대 ${preview.question_plan.remaining_questions}개 질문 · 변경하면 다음 질문이 바뀔 수 있어요.`, 'meta'),
  append(el('div', null, 'actions'), button(scopeActions[preview.action].confirm, confirmScope),
    button('취소하고 돌아가기', cancelScopePreview, true)));
}
function renderScopeMenu() {
  const preview = scopeMenu.preview;
  const title = header('선호 질문', preview ? '추천 범위 미리보기' : '추천 범위 조정',
    preview ? '확정하면 이 시도의 추천 범위가 바뀝니다.' :
      '활동 질문의 관심 응답은 질문 순서에 반영됩니다. 이번 추천에서 게임을 빼려면 여기에서 제외를 확정해 주세요.');
  const heading = title.querySelector('h1'); heading.id = 'scope-panel-title'; heading.tabIndex = -1;
  const panel = el('section', null, 'panel scope-panel');
  if (preview) renderScopePreview(panel, preview);
  else renderScopeSettings(panel);
  main.append(title, questionProgress(), panel);
}
function evidence(title, rows, fallback) {
  const section = el('section'); section.append(el('h3', title));
  if (!rows.length) section.append(paragraph(fallback));
  else {
    const list = el('ul'); rows.forEach(row => list.append(append(el('li'), el('span', row.text),
      row.response ? el('span', ` · 내 응답: ${row.response}`, 'meta') : null,
      row.scope ? el('p', row.scope, 'meta') : null))); section.append(list);
  }
  return section;
}
function externalLink(label, url) {
  const link = el('a', label, 'store-link'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; return link;
}
function questionMedia(help, compact = false) {
  if (help.schema_version === 'question-media/1') return createQuestionVideo(help);
  const section = el('section', null, 'question-media');
  if (!compact) section.append(el('h3', '질문 속 플레이를 영상으로 확인하기'), paragraph(help.introduction),
    paragraph('장면 버튼으로 이 게임에서 실제로 하는 행동을 살펴보세요. 영상은 이해를 돕는 보조 자료입니다. 답변은 질문에 적힌 활동·조작·진행 방식 전체를 기준으로 선택해 주세요.'));
  help.media.forEach(media => section.append(gameplayMedia(media, compact)));
  return section;
}
function gameplayMedia(media, compact = false) {
  const section = el('section', null, 'gameplay-media');
  const preview = el('button', null, 'video-preview');
  preview.type = 'button';
  preview.setAttribute('aria-label', `${media.title} 재생`);
  if (media.poster_url) {
    const thumbnail = el('img');
    thumbnail.alt = '';
    thumbnail.loading = 'lazy';
    thumbnail.decoding = 'async';
    thumbnail.addEventListener('error', () => thumbnail.remove());
    thumbnail.src = media.poster_url;
    preview.append(thumbnail);
  }
  const icon = el('span', '▶', 'video-play-icon');
  icon.setAttribute('aria-hidden', 'true');
  preview.append(icon);
  const status = el('p', '영상을 불러오지 못했습니다. 아래 원본 영상 또는 Steam 대체 링크에서 확인해 주세요.', 'meta');
  status.setAttribute('role', 'status');
  status.hidden = true;
  let video;
  function loadPlayer() {
    if (video) return video;
    video = el('video');
    video.controls = true;
    video.preload = 'metadata';
    video.playsInline = true;
    video.setAttribute('aria-label', media.title);
    video.addEventListener('error', () => { status.hidden = false; });
    video.src = media.playback_url;
    preview.replaceWith(video);
    return video;
  }
  preview.addEventListener('click', () => {
    const player = loadPlayer();
    player.focus({ preventScroll: true });
    player.play().catch(() => { /* The native play control is available if playback is prevented. */ });
  });
  if (compact) section.append(preview, status);
  else section.append(el('h3', media.title), preview, status, paragraph(media.description));
  if (media.scenes?.length) {
    const scenes = el('div', null, 'scene-links');
    if (!compact) scenes.append(el('p', '살펴볼 장면 · 선택하면 정지 상태로 이동합니다.', 'meta'));
    for (const { start, end, label } of media.scenes) {
      const time = end === undefined ? start : `${start}–${end}`;
      scenes.append(button(`${time}초 · ${label}`, () => {
        const player = loadPlayer();
        player.pause();
        player.currentTime = start;
        player.scrollIntoView({ block: 'nearest' });
      }, true));
    }
    if (compact) section.append(append(el('details', null, 'scene-options'), el('summary', '장면 선택'), scenes));
    else section.append(scenes);
  }
  const information = compact ? append(el('details', null, 'video-information'), el('summary', '영상 정보와 출처'),
    el('h3', media.title), paragraph(media.description)) : section;
  information.append(el('p', `${media.source} · ${media.edition}`, 'meta'), el('p', media.limitation, 'meta'),
    externalLink('원본 영상 열기 ↗', media.url), document.createTextNode(' · '), externalLink('Steam 대체 링크 ↗', media.fallback_url),
    document.createTextNode(' · '), externalLink('공식 출처 ↗', media.source_url));
  if (compact) section.append(information);
  return section;
}
function gameCard(game) {
  const card = el('article', null, 'panel game-card');
  const copy = game.presentation;
  card.append(el('p', game.status_label, `badge ${game.status}`), el('h2', game.name));
  if (copy) card.append(paragraph(copy.introduction));
  card.append(el('h3', '실제로 주로 하는 활동'));
  if (copy) copy.activities.forEach(text => card.append(paragraph(text)));
  else card.append(activities(game.activities.filter(r => r.dimension === 'D3')));
  (copy?.media ?? []).forEach(media => card.append(gameplayMedia(media)));
  card.append(
    evidence('내 선호와 연결된 추천 이유', game.positive, '현재 연결된 긍정 근거가 없습니다.'),
    evidence('확인된 우려 사항', game.concerns, '현재 연결된 우려가 없습니다. 우려가 없다는 보증은 아닙니다.'));
  const more = el('details'); more.append(el('summary', `아직 확인되지 않은 정보 (${game.missing.length})`));
  if (!game.missing.length) more.append(paragraph('현재 기록된 추가 공백이 없습니다. 모든 구매 조건을 검수한 것은 아닙니다.'));
  game.missing.forEach(row => more.append(paragraph(`${row.required ? '[필수 확인] ' : ''}${row.user_answerable ? '[선호 미확인] ' : '[정보·범위 미확인] '}${row.text}`)));
  card.append(more);
  if (copy?.limits) card.append(el('p', copy.limits, 'meta'));
  const details = el('details'); details.append(el('summary', '더 자세한 게임 설명'), activities(game.activities)); card.append(details);
  const link = el('a', 'Steam 상점에서 확인 ↗', 'store-link'); link.href = game.steam_url; link.target = '_blank'; link.rel = 'noopener noreferrer';
  card.append(el('p', game.edition_scope ?? '판단은 기록된 판본·범위에 한합니다.', 'meta'), link); return card;
}
function renderResults() {
  const r = state.results, supported = [...r.main, ...r.more_supported];
  const noCandidates = state.candidate_summary?.new_candidate_count === 0;
  main.append(header('YOUR NEXT RUN', noCandidates ? '새로운 추천 후보가 없어요' : '지금의 답변으로 찾은 게임', noCandidates
    ? '현재 지원하는 게임 중 이미 보유했거나 재미있게 플레이했던 게임을 제외하면 새로운 추천 후보가 없어요.'
    : '표시 순서는 기존 입력 순서이며 적합도 순위가 아닙니다. 주요 활동과 추천 근거를 함께 살펴보세요.'));
  if (!noCandidates && state.candidate_summary?.excluded_count) main.append(el('p', '이미 보유하거나 재미있게 플레이했다고 선택한 게임은 새로운 추천 대상에서 제외했어요.', 'candidate-notice meta'));
  if (state.hidden_summary) {
    const summary = state.hidden_summary;
    const groups = summary.groups.map(key => scopeGroupLabel(key, summary.group_titles)).join(' · ');
    const panel = append(el('aside', null, 'panel scope-result'), el('h2', '확정한 추천 범위'),
      paragraph(`표시한 게임 ${summary.visible_count}개 · 추천 및 조건부 대안 ${state.exposed_appids.length}개`),
      paragraph(groups ? `활성 제외 ${summary.groups.length}개 · ${groups}` : '활성 제외 없음'),
      summary.count ? append(el('details'), el('summary', `숨긴 게임 ${summary.count}개`),
        scopeGameList(summary.games, summary.group_titles)) : paragraph('숨긴 게임 0개'),
      summary.restored_games.length ? el('p', `개별 복구 · ${summary.restored_games.map(game => game.name).join(' · ')}`, 'meta') : null,
      el('p', '다른 범위로 추천을 받으려면 새 독립 세션을 시작해 주세요.', 'meta'));
    main.append(panel);
  }
  main.append(el('h2', `주 추천 ${supported.length}개`));
  if (!supported.length && !noCandidates) main.append(append(el('div', null, 'panel empty'), el('h3', '현재 주 추천이 없어요'), paragraph('현재 답변으로 추천을 뒷받침할 근거가 충분하지 않거나 우려가 확인됐습니다. 정상적인 결과이며, 아래에서 부족한 정보와 다른 판단 상태를 확인할 수 있어요.')));
  supported.forEach(g => main.append(gameCard(g)));
  if (r.conditional.length) { main.append(el('h2', `조건부 대안 ${r.conditional.length}개`), paragraph('확인된 우려가 있어 주 추천과 구분합니다.')); r.conditional.forEach(g => main.append(gameCard(g))); }
  for (const [key, title] of [['needs_review', '추가 확인 필요'], ['excluded', '추천 제외']]) {
    if (!r[key].length) continue;
    const details = el('details', null, 'remaining'); details.append(el('summary', `${title} ${r[key].length}개 · 추천 수에 포함하지 않음`));
    details.addEventListener('toggle',()=>{if(details.open)studyUI.markExposed(state,r[key].map(g=>g.appid),api);});
    r[key].forEach(g => details.append(gameCard(g))); main.append(details);
  }
  main.append(append(el('aside', null, 'panel notice'), el('h2', '구매 전에는 직접 확인해 주세요'),
    paragraph('현재 가격·구매 판본, 게임 분량, 최신 사용자 리뷰는 평가 범위 밖입니다. 게임플레이의 예상 선호 일치는 구매나 실제 플레이 만족을 보장하지 않습니다.')),
    state.receipt ? button('피드백 접수 완료 확인', () => { screen = 'complete'; render(); }) :
      button('결과에 대한 피드백 남기기 →', () => { screen = 'feedback'; render(); }));
  if (state.history.length) {
    const history = el('details', null, 'panel'); history.append(el('summary', '내가 입력한 응답 확인'));
    state.history.forEach(q => history.append(paragraph(`${q.title} · ${q.target}: ${q.options.find(o => o.value === q.value)?.label ?? '미응답'}`))); main.append(history);
  }
  main.append(restartButton());
  scheduleViewAcknowledgement();
}
const viewedResults = new Set();
let pendingAcknowledgement = null;
async function acknowledgeVisibleResult() {
  if (document.visibilityState !== 'visible' || screen !== 'results' || !state?.result_id || viewedResults.has(state.result_id)) return;
  const result_id = state.result_id;
  if (pendingAcknowledgement?.result_id === result_id) return pendingAcknowledgement.request;
  const request = api('/api/recommendations/viewed', { result_id })
    .then(() => viewedResults.add(result_id))
    .catch(() => { /* Retry on focus/visibility/online if available. */ });
  pendingAcknowledgement = { result_id, request };
  await request;
  if (pendingAcknowledgement?.request === request) pendingAcknowledgement = null;
}
function scheduleViewAcknowledgement() { requestAnimationFrame(() => requestAnimationFrame(acknowledgeVisibleResult)); }
document.addEventListener('visibilitychange', scheduleViewAcknowledgement);
window.addEventListener('focus', scheduleViewAcknowledgement);
window.addEventListener('online', scheduleViewAcknowledgement);
function draftKey() { return `rogue-feedback:${state.attempt_id}`; }
function getDraft() {
  if (draft?.key === draftKey()) return draft;
  try { draft = JSON.parse(sessionStorage.getItem(draftKey())); } catch { draft = null; }
  if (!draft) draft = { key: draftKey(), submission_id: crypto.randomUUID(), games: {}, service: {} };
  return draft;
}
function saveDraft() { try { sessionStorage.setItem(draftKey(), JSON.stringify(draft)); } catch { /* In-memory retry still works. */ } }
function selectField(parent, labelText, value, values, update) {
  const label = el('label', labelText), select = el('select');
  const empty = el('option', '선택하지 않음'); empty.value = ''; select.append(empty);
  values.forEach(([code, title]) => { const option = el('option', title); option.value = code; select.append(option); });
  select.value = value ?? ''; select.addEventListener('change', () => { update(select.value || undefined); saveDraft(); });
  label.append(select); parent.append(label);
}
function textareaField(parent, title, value, update) {
  const label = el('label', title), area = el('textarea'); area.rows = 3; area.maxLength = 2000; area.value = value ?? '';
  area.addEventListener('input', () => { update(area.value); saveDraft(); }); label.append(area); parent.append(label);
}
const yesNo = [['yes', '예'], ['no', '아니요'], ['unknown', '판단하기 어려움']];
function renderFeedback() {
  if(studyUI.enabled)return renderStudyFeedback({main,state,api,work,setError,back:()=>{screen='results';render();}});
  const d = getDraft();
  main.append(header('HELP THE NEXT PLAYER', '추천 경험은 어땠나요?', '모든 평가는 선택 사항입니다. 일부만 답하거나 의견만 남겨도 괜찮아요. 평가 응답은 추천 선호로 자동 반영되지 않습니다.'));
  const form = el('form');
  form.append(el('h2', 'A. 추천 게임별 평가'), paragraph('기존 인지·플레이 경험과 추천 이후 관심을 구분합니다. 찜·구매 항목은 실제 행동이 아닌 고려 의향입니다.'));
  if (!state.feedback_games.length) form.append(paragraph('제공된 주 추천·조건부 대안이 없습니다. 아래 서비스 전체 평가를 남겨 주세요.'));
  state.feedback_games.forEach(game => {
    const value = d.games[game.appid] ??= { appid: game.appid };
    const section = el('fieldset', null, 'panel'); section.append(el('legend', game.name));
    selectField(section, '기존 인지·경험', value.familiarity, [['new', '이번에 처음 알게 된 게임'], ['known_unplayed', '알고 있지만 플레이한 적 없음'], ['played', '이미 플레이한 게임'], ['unknown', '잘 모르겠음']], v => { value.familiarity = v; });
    selectField(section, '추천 이후 관심', value.interest, [['yes', '플레이해 보고 싶음'], ['no', '별로 관심 없음'], ['unknown', '판단하기 어려움']], v => { value.interest = v; });
    const pair = el('div', null, 'field-pair');
    selectField(pair, '찜 목록 추가 고려', value.wishlist_consideration, yesNo, v => { value.wishlist_consideration = v; });
    selectField(pair, '구매 고려', value.purchase_consideration, yesNo, v => { value.purchase_consideration = v; }); section.append(pair);
    textareaField(section, '관심이 생긴·생기지 않은 이유, 이해되지 않은 추천 설명 (선택, 최대 2,000자)', value.comment, v => { value.comment = v; }); form.append(section);
  });
  const service = el('fieldset', null, 'panel'); service.append(el('legend', 'B. 서비스 전체 평가'));
  for (const [key, label] of [['reasons_convincing', '추천 이유가 납득됐나요?'], ['questions_clear', '질문을 이해하기 쉬웠나요?'], ['too_many_questions', '질문이 지나치게 많았나요?'], ['interested_game_found', '추천 게임 중 실제로 관심이 생긴 게임이 있었나요?']])
    selectField(service, label, d.service[key], yesNo, v => { d.service[key] = v; });
  textareaField(service, '사용 과정에서 불편했던 점 (선택, 최대 2,000자)', d.service.difficulties, v => { d.service.difficulties = v; });
  textareaField(service, '그 밖에 개선했으면 하는 점 (선택, 최대 2,000자)', d.service.improvements, v => { d.service.improvements = v; });
  form.append(service, paragraph('개인정보는 적지 말아 주세요. 저장 성공을 확인한 뒤 접수 완료 화면으로 이동합니다. 실패하면 입력을 보존하고 같은 내용으로 재시도할 수 있습니다.'));
  const submit = el('button', '피드백 제출하기 →', 'button'); submit.type = 'submit';
  form.append(append(el('div', null, 'actions'), button('추천 결과 다시 보기', () => { saveDraft(); screen = 'results'; render(); }, true), submit));
  form.addEventListener('submit', event => {
    event.preventDefault(); saveDraft();
    const games = state.feedback_games.map(g => d.games[g.appid]);
    work(async () => {
      state = await api('/api/feedback', { revision: state.revision, result_id: state.result_id,
        submission_id: d.submission_id, games, service: d.service });
      try { sessionStorage.removeItem(d.key); } catch { /* Nothing to clear. */ }
      screen = state.phase; render();
    });
  }); main.append(form);
}
function renderComplete() {
  main.append(header('THANK YOU FOR PLAYING', '피드백이 정상적으로 접수됐어요.', '남겨 주신 평가는 질문과 추천 설명을 개선하는 데 사용하겠습니다. 참여해 주셔서 감사합니다.'));
  main.append(append(el('section', null, 'panel'), el('h2', '접수 완료'), paragraph(`접수 번호: ${state.receipt.id}`),
    paragraph(`저장 시각: ${new Date(state.receipt.saved_at).toLocaleString('ko-KR')}`),
    paragraph('조기 삭제를 원하면 이 접수 번호를 테스트 진행자에게 알려 주세요.'),
    button('내 추천 결과 다시 보기', () => { screen = 'results'; render(); }, true)), privacy());
  main.append(restartButton());
}
await studyUI.initialize(api);
try { await api('/api/visit', {}); } catch { /* The questionnaire remains usable if visit recording fails. */ }
let savedSteamStart;
try { const saved = JSON.parse(sessionStorage.getItem(startKey));if (saved?.kind === 'steam' && /^[a-f\d-]{36}$/.test(saved.id)) savedSteamStart = saved.id; } catch { /* Optional storage. */ }
try {
  state = savedSteamStart ? await api('/api/session/recover-start', { start_id: savedSteamStart }) : await api('/api/session');screen = state.phase;
  clearPendingStart();
} catch (error) {
  if (savedSteamStart && error.code !== 'start_not_found') { uncertainStart = { start_id: savedSteamStart, fromReload: true };main.inert = true; }
  else if (savedSteamStart) clearPendingStart();
  else if (error.status !== 401 || error.code === 'activity_setup_changed') setError(error);
}
clearDrafts(state ? draftKey() : null);
const initialError = errorBox.hidden ? null : [...errorBox.childNodes];
render();
if (initialError) { errorBox.replaceChildren(...initialError); errorBox.hidden = false; }
if (uncertainStart) setError({ message: '이전 추천 시작 상태를 확인해야 해요. 연결을 확인한 뒤 계속해 주세요.' }, recoverPendingStart, '추천 시작 상태 확인');
