/*
 * Runs in YouTube's own JS world (manifest: "world": "MAIN"), where the player API is
 * reachable. Its only job is to report metadata of the current video (title, channel,
 * category, live state) to the content script via window.postMessage. It never sends
 * the duration — the content script doesn't need it to decide.
 */
(function () {
  if (window.__obfBridge) return;
  window.__obfBridge = true;

  let last = '';

  function handleFrom(url) {
    const m = /\/(@[^/?#]+)/.exec(url || '');
    return m ? decodeURIComponent(m[1]) : undefined;
  }

  /**
   * The creator's picture, from the data behind the owner row under the video. The <img> there
   * only gets its address once it has scrolled into view; this is there from the start.
   */
  function ownerAvatar(channelId) {
    try {
      const o = document.querySelector('ytd-watch-metadata ytd-video-owner-renderer, ytd-video-owner-renderer');
      const d = o && (o.data || (o.__data && o.__data.data));
      if (!d) return undefined;
      const ep = d.navigationEndpoint && d.navigationEndpoint.browseEndpoint;
      if (channelId && ep && ep.browseId && ep.browseId !== channelId) return undefined; // still the last video's
      const t = d.thumbnail && d.thumbnail.thumbnails;
      const url = t && t.length && t[t.length - 1].url;
      return typeof url === 'string' && url.startsWith('https://') ? url : undefined;
    } catch (_) {
      return undefined;
    }
  }

  function read() {
    const p = document.getElementById('movie_player');
    if (!p) return null;
    let r = null;
    try {
      r = p.getPlayerResponse && p.getPlayerResponse();
    } catch (_) {}
    const vd = r && r.videoDetails;
    if (vd && vd.videoId) {
      const mf = (r.microformat && r.microformat.playerMicroformatRenderer) || {};
      return {
        videoId: vd.videoId,
        title: vd.title,
        channel: vd.author,
        channelId: vd.channelId,
        channelHandle: handleFrom(mf.ownerProfileUrl),
        category: mf.category,
        isLive: !!vd.isLive,
        channelAvatar: ownerAvatar(vd.channelId),
      };
    }
    let d = null;
    try {
      d = p.getVideoData && p.getVideoData();
    } catch (_) {}
    if (d && d.video_id) return { videoId: d.video_id, title: d.title, channel: d.author, isLive: !!d.isLive };
    return null;
  }

  function post(force) {
    const meta = read();
    if (!meta) return;
    const s = JSON.stringify(meta);
    if (s === last && !force) return;
    last = s;
    window.postMessage({ source: 'obf-bridge', type: 'meta', meta }, location.origin);
  }

  for (const ev of ['yt-navigate-finish', 'yt-page-data-updated', 'yt-player-updated']) {
    document.addEventListener(ev, () => post(false));
  }
  window.addEventListener('message', (e) => {
    if (e.source === window && e.data && e.data.source === 'obf-content' && e.data.type === 'hello') post(true);
  });
  // Cheap safety net: the player response can update without any of the events above.
  setInterval(() => post(false), 1000);
})();
