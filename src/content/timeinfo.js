/*
 * The player's stand-in clock: " / Long · Under an hour", " / ~25 min", " / 19:12 · 6:40 left".
 * Adapters mount `el` next to the site's own (hidden) total and call render() when
 * settings change; playback events keep it current. Wording comes from shared/abstract-time.js.
 */
(function () {
  const Obf = (globalThis.Obf = globalThis.Obf || {});
  if (Obf.TimeInfo) return;
  const AT = Obf.abstractTime;

  const VIDEO_EVENTS = ['timeupdate', 'durationchange', 'loadedmetadata', 'seeked', 'emptied'];

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  /** Colour coding: turns a value into a tinted pill, or back into plain text. */
  function setPill(el, color) {
    const key = color ? `${color.bg}|${color.fg}` : '';
    if ((el.dataset.obfPill || '') === key) return;
    if (color) {
      el.dataset.obfPill = key;
      el.style.setProperty('background', color.bg, 'important');
      el.style.setProperty('color', color.fg, 'important');
    } else {
      delete el.dataset.obfPill;
      el.style.removeProperty('background');
      el.style.removeProperty('color');
    }
  }

  class TimeInfo {
    /**
     * @param {object} o
     * @param {() => object} o.getConfig   settings.player merged with settings.display
     * @param {() => boolean} o.isActive   false while the real clock should be left alone
     * @param {(video: HTMLVideoElement) => number} [o.getDuration]  the real length, where the
     *        <video> doesn't have it (see FakeBar)
     */
    constructor({ getConfig, isActive, getDuration }) {
      this.getConfig = getConfig;
      this.getDuration = getDuration || ((v) => v.duration);
      this.isActive = isActive;
      this.video = null;
      this.key = '';
      // <sep> / </sep><total>Long</total><sep> · </sep><left>Under an hour</left>
      // Separators are their own spans so a colour pill wraps only the value.
      const span = (cls) => Object.assign(document.createElement('span'), { className: cls });
      this.el = span('obf-time-info');
      this.totalSep = span('obf-time-sep');
      this.totalEl = span('obf-time-total');
      this.leftSep = span('obf-time-sep');
      this.leftEl = span('obf-time-left');
      this.el.append(this.totalSep, this.totalEl, this.leftSep, this.leftEl);
      this.onVideoEvent = () => this.render();
    }

    setVideo(video) {
      if (video === this.video) return;
      if (this.video) for (const ev of VIDEO_EVENTS) this.video.removeEventListener(ev, this.onVideoEvent);
      this.video = video;
      if (video) for (const ev of VIDEO_EVENTS) video.addEventListener(ev, this.onVideoEvent);
      this.render();
    }

    /** Seed for decoys: the same video always gets the same (wrong) numbers. */
    setKey(key) {
      if (key === this.key) return;
      this.key = key;
      this.render();
    }

    /** What to show right now: { total, left } texts (either may be null) and their colours. */
    parts() {
      const none = { total: null, left: null, totalColor: null, leftColor: null };
      const v = this.video;
      if (!v || !this.isActive()) return none;
      const cfg = this.getConfig();
      const dur = this.getDuration(v);
      if (!Number.isFinite(dur) || dur <= 0) return none;
      const t = v.currentTime || 0;
      const key = this.key || location.pathname;
      // An untouched real clock means the site's own total stays visible, so don't repeat it.
      const ownTotal = cfg.playerTotal !== 'exact' || AT.replacesClock(cfg);
      const total = ownTotal ? AT.formatPlayerTotal(t, dur, cfg.playerTotal, cfg, key) : null;
      const left = AT.formatTimeLeft(t, dur, cfg.timeLeft, cfg, key);
      return {
        total,
        left,
        totalColor: total ? AT.playerTotalColor(t, dur, cfg, key) : null,
        leftColor: left ? AT.timeLeftColor(t, dur, cfg.timeLeft, cfg, key) : null,
        showElapsed: cfg.showElapsed,
      };
    }

    render() {
      const { total, left, totalColor, leftColor, showElapsed } = this.parts();
      // " / Long" reads like the native "4:12 / 20:47"; without the elapsed clock drop the slash.
      // Only touch the DOM on change: every write wakes the page's MutationObservers.
      setText(this.totalSep, total && showElapsed ? ' / ' : '');
      setText(this.totalEl, total || '');
      setText(this.leftSep, left && (total || showElapsed) ? ' · ' : '');
      setText(this.leftEl, left || '');
      setPill(this.totalEl, totalColor);
      setPill(this.leftEl, leftColor);
      this.el.hidden = !total && !left;
    }

    destroy() {
      this.setVideo(null);
      this.el.remove();
    }
  }

  Obf.TimeInfo = TimeInfo;
})();
