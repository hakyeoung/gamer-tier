// Local playback state only. No session, analytics, preference, or budget writes.
export function createSegmentPlayer(video, { timeoutMs = 12000, onState = () => {}, onError = () => {} } = {}) {
  let disposed = false, sequence = 0, pending, source = null, scene = null, status = 'idle';
  const listeners = [];
  let hls, loadedUrl=null;
  const destroyStream=()=>{if(hls){hls.destroy();hls=undefined;}loadedUrl=null;};
  const state = () => ({ status, scene, source });
  const notify = () => onState(state());
  const listen = (event, callback) => { video.addEventListener(event, callback); listeners.push([event, callback]); };
  function cancelOperation() { sequence++; pending?.abort(); pending = undefined; }
  function failure(error) {
    if (disposed) return;
    video.pause(); status = error.name === 'NotAllowedError' ? 'blocked' : 'error'; notify(); onError(error);
  }
  function waitFor(event, ready, signal) {
    if (ready()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(limit); video.removeEventListener(event, complete); video.removeEventListener('error', failed);
        signal.removeEventListener('abort', aborted); error ? reject(error) : resolve();
      };
      const complete = () => { if (ready()) finish(); }, failed = () => finish(new Error('media_load_failed'));
      const aborted = () => finish(Object.assign(new Error('superseded'), { name: 'AbortError' }));
      const limit = setTimeout(() => finish(new Error(event === 'seeked' ? 'media_seek_timeout' : 'media_load_timeout')), timeoutMs);
      video.addEventListener(event, complete); video.addEventListener('error', failed, { once: true });
      signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted) aborted();
    });
  }
  function waitPlay(promise, signal) {
    return new Promise((resolve, reject) => {
      const finish = error => { clearTimeout(limit); signal.removeEventListener('abort', abort); error ? reject(error) : resolve(); };
      const abort = () => finish(Object.assign(new Error('superseded'), { name: 'AbortError' }));
      const limit = setTimeout(() => finish(new Error('media_play_timeout')), timeoutMs);
      signal.addEventListener('abort', abort, { once: true });
      Promise.resolve(promise).then(() => finish(), finish);
      if (signal.aborted) abort();
    });
  }
  async function select(nextSource, nextScene = null) {
    if (disposed) return;
    cancelOperation(); const generation = sequence; pending = new AbortController(); const { signal } = pending;
    video.pause(); source = nextSource; scene = nextScene;
    status = 'loading'; notify();
    try {
      if ((hls ? loadedUrl : video.getAttribute('src')) !== source.playback_url || video.error) {
        destroyStream();
        if (new URL(source.playback_url).pathname.endsWith('.m3u8') && !video.canPlayType('application/vnd.apple.mpegurl')) {
          const {default:Hls}=await import('./vendor/hls.light-1.7.3.mjs');
          if(disposed||generation!==sequence)return;
          if(!Hls.isSupported())throw new Error('official_stream_not_supported');
          hls=new Hls({enableWorker:false,capLevelToPlayerSize:true,maxBufferLength:20,xhrSetup(xhr,url){if(new URL(url).origin!=='https://video.fastly.steamstatic.com')throw new Error('Unexpected stream origin');}});
          const instance=hls; hls.on(Hls.Events.ERROR,(_,data)=>{if(data.fatal&&!disposed&&hls===instance){cancelOperation();failure(new Error('official_stream_failed'));}});
          loadedUrl=source.playback_url;hls.attachMedia(video);hls.loadSource(source.playback_url);
        } else {video.src = source.playback_url; video.load();}
      }
      await waitFor('loadedmetadata', () => video.readyState >= 1, signal);
      if (disposed || generation !== sequence) return;
      // The reviewed end is evidence metadata, never a playback boundary.
      const start = scene?.start ?? 0;
      if (!Number.isFinite(video.duration) || !Number.isFinite(start) || start < 0 || start >= video.duration) throw new Error('media_start_unavailable');
      if (Math.abs(video.currentTime - start) > 0.01 || video.seeking) {
        video.currentTime = start;
        await waitFor('seeked', () => !video.seeking && Math.abs(video.currentTime - start) < 0.08, signal);
      }
      if (disposed || generation !== sequence) return;
      await waitPlay(video.play(), signal);
      if (disposed || generation !== sequence) return;
      status = video.paused ? 'paused' : 'playing'; notify();
    } catch (error) {
      if (error.name !== 'AbortError' && !disposed && generation === sequence) failure(error);
    }
  }
  listen('play', () => {
    if (disposed) { video.pause(); return; }
    status = 'playing'; notify();
  });
  listen('pause', () => { if (!['error', 'blocked'].includes(status)) status = 'paused'; notify(); });
  listen('ended', () => { status = 'ended'; notify(); });
  listen('error', () => { if (source && !disposed) { cancelOperation(); failure(new Error('media_load_failed')); } });
  return {
    select,
    restart: () => source && select(source),
    state,
    dispose() {
      if (disposed) return;
      disposed = true; cancelOperation();
      listeners.forEach(([event, callback]) => video.removeEventListener(event, callback));
      destroyStream(); video.pause(); video.removeAttribute('src'); video.load();
    },
  };
}
