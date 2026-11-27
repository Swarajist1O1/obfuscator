/*
 * The fake progress bar: a track drawn against a padded "ceiling" (see
 * shared/fakebar-math.js) plus skip buttons. Site adapters decide where the
 * track and the buttons go; this component only needs the <video> element.
 */
(function () {
  const Obf = (globalThis.Obf = globalThis.Obf || {});
  if (Obf.FakeBar) return;
  const M = Obf.fakebarMath;
  const T = Obf.timestamps;

  const VIDEO_EVENTS = ['timeupdate', 'durationchange', 'loadedmetadata', 'seeked', 'emptied', 'play'];
  // Swallow these so the site's own seek bar / hover preview never sees our interactions.
  const SWALLOW = ['mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'click', 'dblclick', 'pointerover', 'pointermove'];

  const SVG_NS = 'http://www.w3.org/2000/svg';

  /** "10" for seconds, "1m" for whole minutes — short enough to sit inside the icon. */
  function stepLabel(s) {
    const abs = Math.abs(s);
    return abs >= 60 && abs % 60 === 0 ? `${abs / 60}m` : String(abs);
  }

  function stepName(s) {
    const abs = Math.abs(s);
    const amount = abs >= 60 && abs % 60 === 0 ? `${abs / 60} minute${abs === 60 ? '' : 's'}` : `${abs} seconds`;
    return `${s < 0 ? 'Back' : 'Forward'} ${amount}`;
  }

  /**
   * Circular-arrow skip icon with the amount inside (like the ⟲10 / 10⟳ icons on phones).
   * Back turns counter-clockwise (arrow at the top pointing left), forward clockwise.
   * Built with createElementNS so the icons stay crisp SVG at any player size.
   */
  function skipIcon(step) {
    const back = step < 0;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'obf-icon');
    const add = (tag, attrs, text) => {
      const el = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      if (text) el.textContent = text;
      svg.appendChild(el);
    };
    // Circle centred at (12,13), r=8, open between the top and the upper side.
    add('path', { class: 'obf-icon-stroke', d: back ? 'M12 5A8 8 0 1 1 4.6 10' : 'M12 5A8 8 0 1 0 19.4 10' });
    add('path', { class: 'obf-icon-stroke', d: back ? 'M14.5 2.5 12 5l2.5 2.5' : 'M9.5 2.5 12 5l-2.5 2.5' });
    const label = stepLabel(step);
    add('text', { x: '12', y: '15.9', class: 'obf-icon-text', 'font-size': label.length > 2 ? '6' : '7.2' }, label);
    return svg;
  }

  /** A progress bar (rail + knob); the slash shows when the bar is switched off. */
  function barIcon() {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'obf-icon');
    const parts = [
      ['rect', { class: 'obf-icon-dim', x: '2.5', y: '11', width: '19', height: '2', rx: '1' }],
      ['rect', { class: 'obf-icon-fill', x: '2.5', y: '11', width: '9', height: '2', rx: '1' }],
      ['circle', { class: 'obf-icon-fill', cx: '11.5', cy: '12', r: '3' }],
      ['path', { class: 'obf-icon-stroke obf-icon-slash', d: 'M4 20 20 4' }],
    ];
    for (const [tag, attrs] of parts) {
      const el = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      svg.appendChild(el);
    }
    return svg;
  }

  class FakeBar {
    /**
     * @param {object} o
     * @param {() => object} o.getConfig     returns settings.player merged with settings.display
     * @param {() => boolean} [o.isPaused]   e.g. YouTube ad playing → freeze bar
     * @param {(show: boolean) => void} [o.onToggleBar]  adds a show/hide-bar button when given
     *                                                    (shown only while the bar is set to Off)
     * @param {(video: HTMLVideoElement) => number} [o.getDuration]  the real length, where the
     *        <video> doesn't have it (Twitch's player sometimes reports 2^30 seconds)
     * @param {(video: HTMLVideoElement, time: number) => void} [o.seek]  for players that break
     *        when a script sets currentTime (Netflix seeks through its own player instead)
     */
    constructor({ getConfig, isPaused, onToggleBar, getDuration, seek }) {
      this.getConfig = getConfig;
      this.getDuration = getDuration || ((v) => v.duration);
      this.seek = seek || ((v, t) => (v.currentTime = t));
      this.isPaused = isPaused || (() => false);
      this.onToggleBar = onToggleBar;
      this.video = null;
      this.key = '';
      this.maxWatched = 0;
      this.ceilingKey = '';
      this.ceiling = null;
      this.onVideoEvent = () => this.render();

      this.track = document.createElement('div');
      this.track.className = 'obf-track';
      this.track.setAttribute('role', 'slider');
      this.track.setAttribute('aria-label', 'Spoiler-free progress');
      this.track.tabIndex = -1;
      this.track.innerHTML =
        '<div class="obf-track-rail"><div class="obf-track-watched"></div><div class="obf-track-fill"></div><div class="obf-track-knob"></div></div><div class="obf-track-tip" hidden></div>';
      this.fillEl = this.track.querySelector('.obf-track-fill');
      this.watchedEl = this.track.querySelector('.obf-track-watched');
      this.knobEl = this.track.querySelector('.obf-track-knob');
      this.tipEl = this.track.querySelector('.obf-track-tip');

      this.buttons = document.createElement('div');
      this.buttons.className = 'obf-skip-group';
      // Buttons are built on first render(): settings may not be loaded yet at construction.

      for (const ev of SWALLOW) {
        this.track.addEventListener(ev, (e) => e.stopPropagation());
        this.buttons.addEventListener(ev, (e) => e.stopPropagation());
      }
      this.track.addEventListener('pointerdown', (e) => this.onPointerDown(e));
      this.track.addEventListener('pointermove', (e) => this.onHover(e));
      this.track.addEventListener('pointerleave', () => (this.tipEl.hidden = true));
    }

    buildButtons() {
      const cfg = this.getConfig();
      const steps = Obf.settings.SKIP_STEPS;
      // The show/hide-bar button is there only while the bar is set to Off; a bar style
      // picked in the settings is always shown.
      const toggle = !!this.onToggleBar && Obf.settings.barToggle(cfg);
      const sig = steps.join(',') + (toggle ? '|toggle' : '');
      if (this.buttons.dataset.steps !== sig) {
        this.buttons.dataset.steps = sig;
        this.buttons.textContent = '';
        this.toggleBtn = null;
        const make = (cls, label, icon, onClick) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = cls;
          b.setAttribute('aria-label', label);
          b.title = label;
          b.appendChild(icon);
          b.addEventListener('click', (e) => {
            e.preventDefault();
            onClick();
          });
          this.buttons.appendChild(b);
          return b;
        };
        // Back steps, then the bar toggle in the middle, then forward steps.
        const sorted = [...steps].sort((a, b) => a - b);
        for (const step of sorted.filter((s) => s < 0)) make('obf-skip', stepName(step), skipIcon(step), () => this.skip(step));
        if (toggle) {
          this.toggleBtn = make('obf-skip obf-bar-toggle', '', barIcon(), () => this.onToggleBar(!this.getConfig().showBar));
        }
        for (const step of sorted.filter((s) => s > 0)) make('obf-skip', stepName(step), skipIcon(step), () => this.skip(step));
      }
      if (this.toggleBtn) {
        const on = !!cfg.showBar;
        const label = on ? 'Hide progress bar (Obfuscator)' : 'Show progress bar (Obfuscator)';
        this.toggleBtn.setAttribute('aria-pressed', String(on));
        this.toggleBtn.setAttribute('aria-label', label);
        this.toggleBtn.title = label;
      }
    }

    /** Point the bar at a (possibly new) video element. */
    setVideo(video) {
      if (video === this.video) return;
      if (this.video) for (const ev of VIDEO_EVENTS) this.video.removeEventListener(ev, this.onVideoEvent);
      this.video = video;
      if (video) for (const ev of VIDEO_EVENTS) video.addEventListener(ev, this.onVideoEvent);
      this.render();
    }

    /** Identify the current video (resets the "furthest watched" point). */
    setKey(key) {
      if (key === this.key) return;
      this.key = key;
      this.maxWatched = this.video ? this.video.currentTime || 0 : 0;
      this.ceilingKey = '';
      this.render();
    }

    currentCeiling() {
      const v = this.video;
      if (!v) return null;
      const cfg = this.getConfig();
      const dur = this.getDuration(v);
      const ck = [this.key, Math.round(dur), cfg.progressBar, cfg.fuzzMin, cfg.fuzzMax, cfg.decoyMin, cfg.decoyMax].join('|');
      if (ck !== this.ceilingKey) {
        this.ceilingKey = ck;
        this.ceiling = M.computeCeiling(dur, cfg, this.key || location.pathname);
      }
      return this.ceiling;
    }

    render() {
      const v = this.video;
      this.buildButtons();
      if (!v || this.isPaused()) return;
      if (Number.isFinite(v.currentTime) && v.currentTime > this.maxWatched) this.maxWatched = v.currentTime;
      const ceiling = this.currentCeiling();
      this.track.classList.toggle('obf-track-live', ceiling == null);
      // Decoy bars can be shorter than the video: past the end they pulse instead of filling.
      this.track.classList.toggle('obf-track-overtime', ceiling != null && v.currentTime > ceiling);
      const f = M.toFraction(v.currentTime, ceiling);
      const w = M.toFraction(this.maxWatched, ceiling);
      this.fillEl.style.width = `${f * 100}%`;
      this.knobEl.style.left = `${f * 100}%`;
      this.watchedEl.style.width = `${w * 100}%`;
      this.track.setAttribute('aria-valuetext', `${T.formatClock(v.currentTime)} elapsed`);
    }

    fractionAt(e) {
      const r = this.track.getBoundingClientRect();
      return r.width ? (e.clientX - r.left) / r.width : 0;
    }

    seekTarget(fraction) {
      const v = this.video;
      const ceiling = this.currentCeiling();
      if (!v || !ceiling) return null;
      return M.fromFraction(fraction, {
        ceiling,
        duration: this.getDuration(v),
        maxWatched: Math.max(this.maxWatched, v.currentTime),
        forwardSeek: this.getConfig().forwardSeek,
      });
    }

    onHover(e) {
      e.stopPropagation();
      const f = Math.max(0, Math.min(1, this.fractionAt(e)));
      const target = this.seekTarget(f);
      if (!target) return;
      this.tipEl.hidden = false;
      // In free-seek mode never say where the clamp kicks in — that would mark the ending.
      if (this.getConfig().forwardSeek === 'free') this.tipEl.textContent = T.formatClock(f * this.currentCeiling());
      else this.tipEl.textContent = target.limited ? 'Not watched yet — use skip buttons' : T.formatClock(target.time);
      this.tipEl.style.left = `${f * 100}%`;
    }

    onPointerDown(e) {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.track.setPointerCapture(e.pointerId);
      const finish = (up) => {
        this.track.removeEventListener('pointerup', finish);
        this.track.removeEventListener('pointercancel', finish);
        if (up.type !== 'pointerup') return;
        const target = this.seekTarget(this.fractionAt(up));
        if (!target) return;
        this.seek(this.video, target.time);
        if (target.limited) this.flash();
      };
      this.track.addEventListener('pointerup', finish);
      this.track.addEventListener('pointercancel', finish);
    }

    skip(delta) {
      const v = this.video;
      const dur = v && this.getDuration(v);
      if (!Number.isFinite(dur)) return;
      this.seek(v, Math.max(0, Math.min(dur - 0.25, v.currentTime + delta)));
    }

    flash() {
      this.track.classList.remove('obf-track-denied');
      void this.track.offsetWidth; // restart the animation
      this.track.classList.add('obf-track-denied');
    }

    destroy() {
      this.setVideo(null);
      this.track.remove();
      this.buttons.remove();
    }
  }

  Obf.FakeBar = FakeBar;
})();
