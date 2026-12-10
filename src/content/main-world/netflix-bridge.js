/*
 * Runs in Netflix's own JS world (manifest: "world": "MAIN"), where its player API is
 * reachable. Netflix's player breaks (error M7375) when a script sets video.currentTime,
 * so the content script seeks through here instead, the way Firefox's picture-in-picture
 * does for Netflix (browser/extensions/pictureinpicture/video-wrappers/netflix.js).
 *
 * Messages (window.postMessage, this page only):
 *   in   { source: 'obf-content', type: 'hello' }              → report the state now
 *   in   { source: 'obf-content', type: 'netflix-seek', time } → seek to `time` seconds
 *   out  { source: 'obf-bridge', type: 'netflix-player', canSeek, duration }
 *        whenever it changes: whether a playing title can be sought, and its length in
 *        seconds (null when unknown). The length goes no further than the content script.
 */
(function () {
  if (window.__obfNetflixBridge) return;
  window.__obfNetflixBridge = true;

  /** The player of the title being watched (not a preview on the browse pages), or null. */
  function player() {
    try {
      const api = window.netflix.appContext.state.playerApp.getAPI().videoPlayer;
      const id = (api.getAllPlayerSessionIds() || []).find((s) => String(s).startsWith('watch-'));
      const p = id ? api.getVideoPlayerBySessionId(id) : null;
      return p && typeof p.seek === 'function' ? p : null;
    } catch (_) {
      return null;
    }
  }

  let last = '';
  function report(force) {
    const p = player();
    let duration = null;
    if (p) {
      try {
        const ms = p.getDuration();
        if (Number.isFinite(ms) && ms > 0) duration = ms / 1000;
      } catch (_) {}
    }
    const state = { canSeek: !!p, duration };
    const sig = JSON.stringify(state);
    if (!force && sig === last) return;
    last = sig;
    window.postMessage({ source: 'obf-bridge', type: 'netflix-player', ...state }, location.origin);
  }

  window.addEventListener('message', (e) => {
    const d = e.source === window && e.data;
    if (!d || d.source !== 'obf-content') return;
    if (d.type === 'hello') report(true);
    else if (d.type === 'netflix-seek' && Number.isFinite(d.time)) {
      const p = player();
      try {
        if (p) p.seek(Math.max(0, Math.round(d.time * 1000)));
      } catch (_) {}
    }
  });

  // The player comes and goes as titles are opened and closed (Netflix is one page).
  setInterval(() => report(false), 1000);
})();
