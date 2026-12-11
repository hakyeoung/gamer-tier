import { createSegmentPlayer } from './segment-player.mjs';
const disposers = new Set();
export function disposeQuestionVideos() { for (const dispose of disposers) dispose(); disposers.clear(); }
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const action = (text, callback, className = 'button secondary') => {
  const b = node('button', text, className); b.type = 'button'; b.addEventListener('click', callback); return b;
};
const link = (text, href) => { const a = node('a', text); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; };
export function createQuestionVideo(help) {
  const section = node('section', null, 'question-media');
  const panel = node('section', null, 'gameplay-media reviewed-question-video');
  const slots = help.media.flatMap(source => source.scenes.map(scene => ({ source, scene })));
  const first = slots[0], preview = action('', () => play(first), 'video-preview');
  preview.setAttribute('aria-label', `${first.scene.label} 재생`);
  const image = node('img'); image.alt = ''; image.loading = 'lazy';
  image.addEventListener('error', () => image.remove()); preview.append(image, node('span', '▶', 'video-play-icon'));
  image.src = first.source.poster_url;
  const status = node('p', '', 'meta video-status'); status.setAttribute('role', 'status'); status.hidden = true;
  const selected = node('p', '관련 장면', 'meta selected-scene'); selected.setAttribute('aria-live', 'polite');
  const controls = node('div', null, 'scene-links');
  let controller, video, disposed = false;
  const sceneButtons = new Map();
  function load() {
    if (controller) return controller;
    video = node('video'); video.controls = true; video.preload = 'metadata'; video.playsInline = true;
    video.setAttribute('aria-label', '질문의 게임 플레이 영상');
    preview.replaceWith(video);
    controller = createSegmentPlayer(video, {
      onState(s) {
        if (disposed) return;
        selected.textContent = s.scene ? `선택한 장면 · ${s.scene.label}` : '처음부터 보기';
        for (const [button, slot] of sceneButtons) button.setAttribute('aria-pressed', String(s.source?.id === slot.source.id && s.scene?.id === slot.scene.id));
        panel.dataset.playbackStatus = s.status;
        if (s.status === 'loading') { status.textContent = '영상을 불러오는 중이에요…'; status.hidden = false; }
        else if (!['error', 'blocked'].includes(s.status)) status.hidden = true;
      },
      onError(error) {
        if (disposed) return;
        status.textContent = error.name === 'NotAllowedError'
          ? '브라우저가 재생을 막았어요. 영상의 재생 버튼을 눌러 주세요. 설명만 보고 답해도 괜찮아요.'
          : '영상을 불러오거나 장면으로 이동하지 못했어요. 아래 원본 영상 또는 Steam 링크를 이용하거나 설명만 보고 답해 주세요.';
        status.hidden = false;
      },
    });
    return controller;
  }
  function play(slot) { if (!disposed) void load().select(slot.source, slot.scene); }
  slots.forEach((slot, index) => {
    const b = action(`▶ ${slot.scene.label}`, () => play(slot));
    b.dataset.sceneId = slot.scene.id; b.dataset.videoId = slot.source.id;
    b.setAttribute('aria-label', `${slot.scene.label} 재생`);
    b.setAttribute('aria-pressed', 'false'); if (!index) b.classList.add('scene-primary');
    sceneButtons.set(b, slot); controls.append(b);
  });
  const full = action('처음부터 보기', () => { if (!disposed) { const player = load(); if (!player.state().source) void player.select(first.source); else void player.restart(); } });
  full.classList.add('full-video');
  panel.append(preview, selected, controls, full, status);
  const information = node('details', null, 'video-information'); information.append(node('summary', '영상 정보와 출처'), node('p', help.limitation));
  information.append(node('p', '장면을 선택하면 해당 위치부터 영상이 계속 재생돼요. 이후에는 질문과 다른 장면이나 홍보 연출도 포함될 수 있어요.', 'meta'));
  for (const media of help.media) {
    information.append(node('h3', media.title), node('p', `${media.source} · ${media.edition}`, 'meta'),
      link('원본 영상 열기 ↗', media.url), document.createTextNode(' · '), link('Steam 대체 링크 ↗', media.fallback_url), document.createTextNode(' · '), link('공식 출처 ↗', media.source_url));
  }
  section.append(panel, information);
  const dispose = () => { disposed = true; controller?.dispose(); };
  disposers.add(dispose);
  return section;
}
