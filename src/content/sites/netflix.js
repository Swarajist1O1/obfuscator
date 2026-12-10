/*
 * Netflix adapter (experimental): the player, and every card that shows a runtime.
 *
 * Netflix's player breaks when a script sets video.currentTime, so the fake bar and skip
 * buttons seek through Netflix's own player API, reached from main-world/netflix-bridge.js.
 * Until the bridge says it can seek (or if it never can) there is no fake bar: the
 * timeline is hidden and you seek with Netflix's own ±10s buttons and arrow keys.
 *
 * Class names on the player are hashed, so it leans on data-uia attributes. Runtimes on
 * cards are found by their text ("49m", "1h 58m", "34 of 49m") with core.markDurationLeaves.
 *
 * Pages:
 *   /watch/<id>              the player (needs an account)
 *   /browse, /search, …      rows of title cards, the hover card and the details modal
 *                            (needs an account; the modal is /browse?jbv=<id>)
 *   /title/<id>              signed out: a title's public page, with episode runtimes
 *                            and trailers
 */
(function () {
  const { core, FakeBar, TimeInfo } = Obf;

  const PLAYER = '.watch-video, [data-uia="watch-video"]';
  // Cards with a runtime, signed out ([data-uia] ones, on /title/<id>) and signed in.
  const ITEMS = [
    '[data-uia="episode-card"]', // an episode on a title's public page
    '[data-uia="video-card-container"]', // a trailer or clip on a title's public page
    '.titleCardList--container', // an episode (or similar title) in the details modal
    '.title-card-container', // a title in a browse row
    '.previewModal--container', // the hover card and the details modal
  ].join(', ');
  // The player's episode list.
  const PLAYER_LISTS = '.watch-video [data-uia*="episode"]:not([data-uia^="control"])';

  const config = () => ({ ...core.settings.player, ...core.settings.display });

  // What the bridge last said: whether the title playing can be sought, and its length.
  const bridge = { canSeek: false, duration: null };
  function duration(video) {
    if (bridge.duration > 0) return bridge.duration;
    const d = video && video.duration;
    return Number.isFinite(d) && d > 0 ? d : NaN;
  }
  const seek = (video, time) => window.postMessage({ source: 'obf-content', type: 'netflix-seek', time }, location.origin);

  const bar = new FakeBar({
    getConfig: config,
    getDuration: duration,
    seek,
    onToggleBar: (show) => Obf.settings.updateFor('netflix', 'player.showBar', show),
  });
  // Netflix shows no elapsed time, so ours has no " / " in front.
  const clock = new TimeInfo({
    getConfig: () => ({ ...config(), showElapsed: false }),
    getDuration: duration,
    isActive: () => core.protecting,
  });

  let lastHref = location.href;
  let lastSig = '';
  // Titles seen on the player, by title id: Netflix takes its controls (and the title in
  // them) off the page while you watch.
  const titles = new Map();

  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const alt = (el) => (el ? (el.getAttribute('alt') || el.getAttribute('aria-label') || '').trim() : '');

  const watchId = () => (/^\/watch\/(\d+)/.exec(location.pathname) || [])[1] || null;

  /** "Stranger Things · E3 · Chapter Three: Holly, Jolly" from the player's title. */
  function playerTitle() {
    const el = document.querySelector('[data-uia="video-title"]');
    if (!el) return '';
    const parts = [...el.children].map(text).filter(Boolean);
    return parts.length ? parts.join(' · ') : text(el);
  }

  function getMeta() {
    const id = watchId();
    if (!id) return null;
    const now = playerTitle();
    if (now) titles.set(id, now);
    const title = titles.get(id);
    return title ? { site: 'netflix', videoId: id, title } : { site: 'netflix', videoId: id, pending: true };
  }

  function player() {
    return document.querySelector(PLAYER);
  }

  /** The wrapper around one of Netflix's buttons, to put ours next to it. */
  function buttonSlot(root) {
    const btn = root && (root.querySelector('[data-uia="control-forward10"]') || root.querySelector('[data-uia="control-back10"]'));
    let slot = btn;
    while (slot && slot.parentElement && slot.parentElement !== root && slot.parentElement.childElementCount === 1) slot = slot.parentElement;
    return slot;
  }

  function mountBar(protect) {
    const root = protect && watchId() ? player() : null;
    const video = root && root.querySelector('video');
    const key = (core.meta && core.meta.videoId) || '';
    const mode = Obf.settings.barMode(core.settings.player);
    // Without the bridge our bar and buttons couldn't move the video.
    const seekable = !!video && bridge.canSeek;
    bar.setVideo(video);
    bar.setKey(key);

    const timeline = seekable && root.querySelector('[data-uia="timeline"]');
    if (timeline && ['fuzzy', 'decoy'].includes(mode)) {
      if (bar.track.parentElement !== timeline) timeline.appendChild(bar.track);
    } else bar.track.remove();

    // Always there while protected and seekable: they hold the show/hide-bar toggle.
    const slot = seekable && buttonSlot(root);
    if (slot) {
      if (bar.buttons.previousElementSibling !== slot) slot.after(bar.buttons);
    } else bar.buttons.remove();
    bar.render();
    mountClock(root, video, key);
  }

  /**
   * Ours ("Long · Under an hour") goes in the timeline's row, after Netflix's (hidden) time
   * remaining. Not inside the box that holds it: that is sized for "42:18", and the words
   * spilled out past the window's edge. So climb from Netflix's clock to the row's child that
   * holds it, and put ours after that, with the timeline's box free to shrink for it.
   */
  function clockSlot(root, own, timeline) {
    let el = own;
    const stop = (p) => !p || p === root || (timeline ? p.contains(timeline) : p.children.length > 1);
    while (!stop(el.parentElement)) el = el.parentElement;
    return el;
  }
  function timelineBox(root, timeline, slot) {
    let el = timeline;
    while (el && el.parentElement && el.parentElement !== root && el.parentElement !== slot.parentElement) el = el.parentElement;
    return el && el.parentElement === slot.parentElement ? el : null;
  }
  function mountClock(root, video, key) {
    clock.setVideo(video);
    clock.setKey(key);
    const own = root && root.querySelector('[data-uia="controls-time-remaining"]');
    const timeline = root && root.querySelector('[data-uia="timeline"]');
    const anchor = own ? clockSlot(root, own, timeline) : timeline;
    if (anchor) {
      if (clock.el.previousElementSibling !== anchor) anchor.after(clock.el);
      // Netflix's text size, not its class: the class carries the box's fixed width.
      if (own) {
        const size = getComputedStyle(own).fontSize;
        if (size && clock.el.style.fontSize !== size) clock.el.style.fontSize = size;
      }
      const box = timeline && timelineBox(root, timeline, anchor);
      for (const el of document.querySelectorAll('[data-obf-nf-timeline-box]')) if (el !== box) el.removeAttribute('data-obf-nf-timeline-box');
      if (box) box.setAttribute('data-obf-nf-timeline-box', '');
    } else clock.el.remove();
    clock.render();
  }

  /** The show or film a page or modal is about. */
  function pageTitle() {
    const h2 = document.querySelector('[data-uia="metadata"] h2, [data-uia="hero"] h1');
    if (h2) return text(h2);
    const m = /^Watch (.+?) \| Netflix/.exec(document.title);
    return m ? m[1] : '';
  }
  function modalTitle(modal) {
    if (!modal) return '';
    const logo = modal.querySelector('.previewModal--player-titleTreatment-logo, .previewModal--boxart, [class*="titleTreatment"] img');
    return alt(logo) || text(modal.querySelector('.previewModal--section-header strong')) || '';
  }

  function extractItem(el) {
    let title = '';
    if (el.matches('[data-uia="episode-card"]')) {
      const show = pageTitle();
      const ep = text(el.querySelector('[data-uia="episode-title"]'));
      title = ep && [show, ep].filter(Boolean).join(' · ');
    } else if (el.matches('[data-uia="video-card-container"]')) {
      // "TRAILER · Franchise Trailer: Stranger Things": the type is what the rules go by.
      title = [text(el.querySelector('[data-uia="playable-type-heading"]')), text(el.querySelector('[data-uia="playable-title"]'))]
        .filter(Boolean).join(' · ');
    } else if (el.matches('.titleCardList--container')) {
      const show = modalTitle(el.closest('.previewModal--container'));
      const own = text(el.querySelector('.titleCard-title_text')) || alt(el.querySelector('img'));
      title = show && own && show !== own ? `${show} · ${own}` : own;
    } else if (el.matches('.previewModal--container')) {
      title = modalTitle(el);
    } else {
      title = text(el.querySelector('.fallback-text')) || alt(el.querySelector('a[aria-label]')) || alt(el.querySelector('img'));
    }
    return title ? { title } : null;
  }

  /** Cards whose runtimes have been looked at: until then CSS hides the ones it knows. */
  function markScanned(c) {
    const lists = '[data-uia="season-selector"] :is(ul, [role="menu"], [role="listbox"]), .episodeSelector :is(ul, [role="menu"], [role="listbox"])';
    for (const el of document.querySelectorAll(`${ITEMS}, [data-uia="metadata"], [data-uia="season-selector"], ${lists}`)) {
      if (!c.marking) delete el.dataset.obfScanned;
      else if (!el.hasAttribute('data-obf-scanned')) el.setAttribute('data-obf-scanned', '');
    }
  }

  // ---------------------------------------------------------------- a series' size
  // "5 Seasons", the season picker and the episode list down to the finale (content/series.js).
  const series = Obf.Series({
    countScopes: [
      '[data-uia="metadata"]', // the title page's facts: "2025 · 5 Seasons · U/A 16+"
      '[data-uia="season-selector"]',
      '.previewModal--container', // the hover card and the details modal ("3 Seasons")
      '.episodeSelector',
      PLAYER,
    ].join(', '),
    episodes: '[data-uia="episode-card"], .episodeSelector .titleCardList--container',
    // A native <select> signed out, Netflix's dropdown signed in.
    seasonScopes: `[data-uia="season-selector"], .episodeSelector, ${PLAYER}`,
    player: PLAYER,
    container: '.previewModal--container',
    key(el) {
      const modal = el.closest('.previewModal--container');
      if (modal) return 'netflix|modal|' + (modalTitle(modal) || '');
      if (el.closest(PLAYER)) return 'netflix|watch|' + (watchId() || '');
      return 'netflix|page|' + location.pathname;
    },
    // The details modal lists 10 episodes, then an arrow for the rest.
    expander(list) {
      const scope = list.closest('.episodeSelector') || list.parentElement;
      if (!scope) return null;
      const box = scope.querySelector('.section-divider');
      const button = (box && box.querySelector('button')) ||
        scope.querySelector('[data-uia="section-expand"], button[aria-label*="xpand" i], button[aria-label*="ollapse" i]');
      if (!box && !button) return null;
      return { box: box || button, button };
    },
    // On the title page the episodes are a sideways row with a fade over its right end.
    noteSection: '[data-uia="episodes"]',
  });

  const sig = (m) => (m ? [m.videoId, m.pending ? 'pending' : '', m.title].join('|') : '');

  core.run({
    site: 'netflix',
    getMeta,

    onBridge(data, c) {
      if (data.type !== 'netflix-player') return;
      const was = bridge.canSeek;
      bridge.canSeek = !!data.canSeek;
      bridge.duration = data.duration > 0 ? data.duration : null;
      if (bridge.canSeek !== was && c.siteSettings) c.refresh();
      else if (c.protecting) {
        bar.render();
        clock.render();
      }
    },

    flags(c, protect) {
      // No fake bar without the bridge: a padded style can't be drawn, so it stays hidden.
      const mode = Obf.settings.barMode(c.settings.player);
      if (bridge.canSeek || mode === 'native' || mode === 'hidden') return {};
      return { 'obf-bar-fuzzy': false, 'obf-bar-decoy': false, 'obf-bar-hidden': protect };
    },

    apply(c, protect) {
      lastSig = sig(c.meta);
      mountBar(protect && !!(c.meta && c.meta.videoId));
    },

    onDomChange(c) {
      if (location.href !== lastHref) {
        lastHref = location.href;
        c.refresh();
        return;
      }
      // The title showed up (the controls came back) or changed (the next episode).
      if (watchId() && sig(getMeta()) !== lastSig) c.refresh();
      else if (c.protecting) mountBar(true);
    },

    scan(c) {
      c.markItems(ITEMS, extractItem);
      // A trailer's length sits in one box with its play icon: mark the length alone.
      c.markDurationLeaves(`${ITEMS}, ${PLAYER_LISTS}`, { phrases: true, keep: 'img, video, svg' });
      markScanned(c);
      series.shape(c);
      c.renderStandIns({
        within: ITEMS,
        badgeClass: 'obf-nf-badge',
        faceClass: 'obf-nf-face',
        seed: (dur) => {
          const item = dur.closest(ITEMS);
          return item && item.dataset.obfKey ? item.dataset.obfKey.replace(/^\d+\|/, '') : '';
        },
      });
    },
  });
})();
