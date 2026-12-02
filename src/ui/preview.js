/*
 * Shared by the popup and the options page: level icons and a preview of what the
 * current settings look like (thumbnail badges, and the player at three moments).
 * Uses the same shared/abstract-time.js + fakebar-math.js code as the content scripts,
 * so the preview can't drift from what actually shows on YouTube.
 */
(function () {
  const AT = Obf.abstractTime;
  const M = Obf.fakebarMath;
  const T = Obf.timestamps;

  // 24px stroke icons: one per level, the Time left / colour / Subversion switches, 'custom' and the settings gear.
  const ICON_PATHS = {
    off: '<path d="M12 3v8"/><path d="M6.4 6.6a8 8 0 1 0 11.2 0"/>',
    peek: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    vague: '<path d="M3 8.5c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0"/><path d="M3 12.5c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0" opacity=".6"/><path d="M3 16.5c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0" opacity=".3"/>',
    decoy: '<path d="M16 4h4v4"/><path d="M4 20 20 4"/><path d="M20 16v4h-4"/><path d="M14.5 14.5 20 20"/><path d="M4 4l5 5"/>',
    timeleft: '<path d="M6 3h12M6 21h12"/><path d="M7 3c0 5 5 6.5 5 9s-5 4-5 9M17 3c0 5-5 6.5-5 9s5 4 5 9"/><path d="M9.5 18.5h5" opacity=".6"/>',
    color: '<path d="M12 3s6 6.2 6 10.6a6 6 0 0 1-12 0C6 9.2 12 3 12 3z"/><path d="M9 14a3 3 0 0 0 3 3" opacity=".6"/>',
    blackout: '<path d="M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-2.4 3.3M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="M3 3l18 18"/>',
    settings: '<path d="M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.3a2 2 0 0 1-2 0l-.2-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.2.1a2 2 0 0 1 1 1.7v.5a2 2 0 0 1-1 1.7l-.2.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.2-.1a2 2 0 0 1 2 0l.4.3a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.3a2 2 0 0 1 2 0l.2.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.2-.1a2 2 0 0 1-1-1.7v-.5a2 2 0 0 1 1-1.7l.2-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.2.1a2 2 0 0 1-2 0l-.4-.3a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
    bar: '<rect x="2.5" y="9.5" width="19" height="5" rx="2.5"/><path d="M5 12h8"/><path d="M13 7v10"/>',
    type: '<path d="M3 5h18l-7 8.5V19l-4 2v-7.5z"/>',
    playlist: '<path d="M3 6h13M3 12h13M3 18h7"/><path d="M15 15.5v6l5-3z"/>',
    custom: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
  };

  function icon(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'level-icon');
    svg.innerHTML = ICON_PATHS[id] || ICON_PATHS.custom;
    return svg;
  }

  const SAMPLES = [
    { key: 'sample-a', secs: 4 * 60 + 12, hue: 200 },
    { key: 'sample-b', secs: 23 * 60 + 47, hue: 330 },
    { key: 'sample-c', secs: 1 * 3600 + 32 * 60 + 5, hue: 40 },
  ];
  const PLAYER_SAMPLE = SAMPLES[1];

  // Stills of the player sample, instead of a running clock: the three moments where
  // "time left", acts and drifting decoys read differently.
  const FRAMES = [
    { at: 0.06, label: 'Early', title: 'Early on' },
    { at: 0.5, label: 'Midway', title: 'Midway' },
    { at: 0.93, label: 'Late', title: 'Near the end' },
  ];
  const frameSeconds = (f) => Math.round(PLAYER_SAMPLE.secs * f.at);

  /** What the settings amount to on screen. With Obfuscator off that is the site's own player. */
  function view(settings) {
    if (settings.enabled !== false) return settings;
    return {
      ...settings,
      display: { ...settings.display, thumbnails: 'exact', playerTotal: 'exact', timeLeft: 'off', decoy: false, colorCode: false },
      player: { ...settings.player, showElapsed: true, showBar: true, progressBar: 'native' },
    };
  }

  function el(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function tint(node, color, className) {
    node.classList.toggle(className, !!color);
    node.style.background = color ? color.bg : '';
    node.style.color = color ? color.fg : '';
  }

  function badgeText(secs, settings, key) {
    const d = view(settings).display;
    return AT.formatDuration(secs, d.thumbnails, d, key);
  }

  function renderThumbs(box, settings) {
    if (box.children.length !== SAMPLES.length) {
      box.textContent = '';
      for (const s of SAMPLES) {
        const t = el('div', 'thumb');
        t.style.setProperty('--hue', s.hue);
        t.appendChild(el('span', 'thumb-badge'));
        box.appendChild(t);
      }
    }
    const d = view(settings).display;
    SAMPLES.forEach((s, i) => {
      const thumb = box.children[i];
      const text = AT.formatDuration(s.secs, d.thumbnails, d, s.key);
      const badge = thumb.firstChild;
      badge.textContent = text || '';
      badge.hidden = !text;
      tint(badge, text ? AT.durationColor(s.secs, d, s.key) : null, 'tint');
      thumb.title = `Really ${T.formatClock(s.secs)} long`;
    });
  }

  /**
   * The player line as pieces: "14:10", " / ", "Long", " · ", "Under an hour". Same rules as
   * content/timeinfo.js; pieces that describe a length carry their colour (or null).
   */
  function clockParts(settings, elapsed) {
    const shown = view(settings);
    const cfg = { ...shown.player, ...shown.display };
    const { secs, key } = PLAYER_SAMPLE;
    const parts = [];
    if (cfg.showElapsed) parts.push({ text: T.formatClock(elapsed) });
    const total = AT.formatPlayerTotal(elapsed, secs, cfg.playerTotal, cfg, key);
    if (total) {
      if (parts.length) parts.push({ text: ' / ' });
      parts.push({ text: total, color: AT.playerTotalColor(elapsed, secs, cfg, key) });
    }
    const left = AT.formatTimeLeft(elapsed, secs, cfg.timeLeft, cfg, key);
    if (left) {
      if (parts.length) parts.push({ text: ' · ' });
      parts.push({ text: left, color: AT.timeLeftColor(elapsed, secs, cfg.timeLeft, cfg, key) });
    }
    return parts;
  }

  function clockText(settings, elapsed) {
    return clockParts(settings, elapsed).map((p) => p.text).join('') || 'Nothing shown';
  }

  function renderFrame(node, settings, elapsed) {
    const shown = view(settings);
    const cfg = { ...shown.player, ...shown.display };
    const mode = Obf.settings.barMode(cfg);
    const { secs, key } = PLAYER_SAMPLE;
    const bar = node.querySelector('.mini-bar');
    bar.hidden = mode === 'hidden';
    if (mode !== 'hidden') {
      const ceiling = mode === 'native' ? secs : M.computeCeiling(secs, cfg, key);
      bar.firstElementChild.style.width = `${M.toFraction(elapsed, ceiling) * 100}%`;
      // A decoy bar that "ended" early keeps going in a different colour.
      bar.classList.toggle('overtime', elapsed > ceiling);
    }
    const clock = node.querySelector('.mini-clock');
    const parts = clockParts(settings, elapsed);
    clock.textContent = '';
    clock.classList.toggle('empty', !parts.length);
    if (!parts.length) clock.textContent = 'Nothing shown';
    for (const p of parts) {
      const span = el('span');
      span.textContent = p.text;
      if (p.color) tint(span, p.color, 'pill');
      clock.appendChild(span);
    }
  }

  function buildFrames(box) {
    box.textContent = '';
    box.classList.add('frames');
    FRAMES.forEach((f, i) => {
      const frame = el('div', 'frame');
      frame.title = `${f.title}: ${T.formatClock(frameSeconds(f))} into a ${T.formatClock(PLAYER_SAMPLE.secs)} video`;
      const still = el('div', 'frame-still');
      still.style.setProperty('--hue', PLAYER_SAMPLE.hue + i * 35);
      still.textContent = f.label;
      const body = el('div', 'frame-body');
      const bar = el('div', 'mini-bar');
      bar.appendChild(el('span'));
      body.append(bar, el('div', 'mini-clock'));
      frame.append(still, body);
      box.appendChild(frame);
    });
  }

  /**
   * Draws the sample thumbnails into `thumbs` and three still frames of the player into
   * `frames`. Returns a function that re-renders with new settings.
   */
  function mount({ thumbs, frames }) {
    buildFrames(frames);
    return (settings) => {
      renderThumbs(thumbs, settings);
      FRAMES.forEach((f, i) => renderFrame(frames.children[i], settings, frameSeconds(f)));
    };
  }

  window.ObfPreview = { icon, mount, clockParts, clockText, badgeText, SAMPLES, FRAMES, frameSeconds };
})();
