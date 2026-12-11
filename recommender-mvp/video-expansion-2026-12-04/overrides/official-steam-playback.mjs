// Existing MP4s remain unchanged. New HLS sources must identify the same Steam app and trailer.
export function officialPlayback(v) {
  if(v.playback_url===`https://cdn.akamai.steamstatic.com/steam/apps/${v.legacy_movie_id}/movie480.mp4`)return true;
  try {
    const u=new URL(v.playback_url),parts=u.pathname.split('/');
    return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&u.hostname==='video.fastly.steamstatic.com'&&
      parts.length===7&&parts[1]==='store_trailers'&&parts[2]===String(v.appid)&&parts[3]===String(v.registration?.streaming_id)&&
      /^[a-f0-9]+$/.test(parts[4])&&/^\d+$/.test(parts[5])&&parts[6]==='hls_264_master.m3u8'&&/^\?t=\d+$/.test(u.search)&&
      v.id===`steam:${v.appid}:${v.registration?.streaming_id}`;
  } catch { return false; }
}
