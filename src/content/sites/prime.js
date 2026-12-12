/*
 * Prime Video adapter (experimental): the player, and every card that shows a runtime.
 *
 * The player opens over a title's page (/detail/<id>, the address stays the same). Its
 * video can be sought by setting video.currentTime, as Firefox's picture-in-picture does,
 * so the fake bar and skip buttons work as on YouTube. Prime takes its controls off the page
 * while you watch, the title in them too: what they last said is remembered per video.
 *
 * Class names are hashed: it leans on ids (atvwebplayersdk-…) and data-testid attributes.
 *
 * Pages (all work signed out, apart from playing anything not free):
 *   /detail/<id>         a film or one season of a series: the runtime badge, the season
 *                        picker (each season is a page of its own) and the episode list
 *   /, /movie, /tv, …    rows of cards; a card's hover box has the runtime
 *   primevideo.com and amazon.<tld>/gp/video/… are the same site
 */
(function () {
  const { core, FakeBar, TimeInfo } = Obf;

  const PLAYER = '#dv-web-player';
  const SEEK = 'input[type="range"][aria-label="Seek" i]';
  const ELAPSED = '#atvwebplayersdk-time-indicator';
  const REMAINING = '#atvwebplayersdk-time-remaining-indicator';
  const FORWARD = '#atvwebplayersdk-skip-forward-button';
  const BACK = '#atvwebplayersdk-skip-backward-button';

  const ATF = '[data-testid="atf-component-next-gen"]'; // the top of a title's page
  const CARDS = 'article[data-testid="card"], article[data-testid="top-hero-card"], article[data-testid="super-carousel-card"]';
  const EPISODES = 'li[data-testid="episode-list-item"]';
  const ITEMS = [
    EPISODES,
    ATF, // "2 h 15 min" by a film's title
    '#tab-content-details', // the Details tab: the runtime again
    CARDS,
  ].join(', ');

  const config = () => ({ ...core.settings.player, ...core.settings.display });

  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const alt = (el) => (el ? (el.getAttribute('alt') || el.getAttribute('aria-label') || '').trim() : '');

  // ---------------------------------------------------------------- the player
  function player() {
    return document.querySelector(PLAYER);
  }
  const visible = (el) => !!el && el.getClientRects().length > 0;

  /**
   * The video playing. The player can hold two (one about to play): the one that's playing,
   * else one that has something loaded. Only while the player is open.
   */
  function playerVideo() {
    const root = player();
    if (!visible(root)) return null;
    const vids = [...root.querySelectorAll('video')].filter((v) => (v.currentSrc || v.src || '').startsWith('blob:'));
    return vids.find((v) => !v.paused && v.readyState > 0) || vids.find((v) => v.readyState > 0) || vids[0] || null;
  }
  function duration(video) {
    const d = video && video.duration;
    return Number.isFinite(d) && d > 0 ? d : NaN;
  }
  // A paused video doesn't load the new spot by itself: play it a moment, as Firefox's
  // picture-in-picture does for Prime Video.
  function seek(video, time) {
    const playing = !video.paused;
    video.currentTime = time;
    if (playing || video.readyState >= 2) return;
    const p = video.play();
    if (p && p.then) p.then(() => video.pause(), () => {});
  }

  const bar = new FakeBar({
    getConfig: config,
    getDuration: duration,
    seek,
    onToggleBar: (show) => Obf.settings.updateFor('prime', 'player.showBar', show),
  });
  // Prime shows the elapsed time itself (kept or hidden by "Show elapsed time"), so ours
  // has no " / " in front.
  const clock = new TimeInfo({
    getConfig: () => ({ ...config(), showElapsed: false }),
    getDuration: duration,
    isActive: () => core.protecting,
  });

  let lastHref = location.href;
  let lastSig = '';
  // What the player's title said, by video source: Prime takes its controls (and the title
  // in them) off the page while you watch.
  const titles = new Map();

  const detailId = () => (/\/detail\/([^/?#]+)/.exec(location.pathname) || [])[1] || location.pathname;

  /** "Beast Games · S3 E1 The World Competes for $5,000,000" from the player's title. */
  function playerTitle(root) {
    const parts = ['.atvwebplayersdk-title-text', '.atvwebplayersdk-subtitle-text, .atvwebplayersdk-episode-info']
      .map((sel) => text(root.querySelector(sel)))
      .filter(Boolean);
    return parts.join(' · ');
  }

  function getMeta() {
    const video = playerVideo();
    if (!video) return null;
    const src = video.currentSrc || video.src;
    const now = playerTitle(player());
    if (now) titles.set(src, now);
    const title = titles.get(src);
    return title
      ? { site: 'prime', videoId: `${detailId()}|${title}`, title }
      : { site: 'prime', videoId: detailId(), pending: true };
  }

  /** The child of the time row holding Prime's seek bar (and its hover preview). */
  function seekBox(root) {
    const input = root.querySelector(SEEK);
    if (!input) return null;
    const row = (root.querySelector(ELAPSED) || root.querySelector(REMAINING) || {}).parentElement;
    let el = input;
    if (row && row.contains(input)) {
      while (el.parentElement !== row) el = el.parentElement;
      return el;
    }
    return input.parentElement;
  }

  /** The wrapper around one of Prime's buttons, to put ours next to it. */
  function buttonSlot(root) {
    const btn = root.querySelector(FORWARD) || root.querySelector(BACK);
    let slot = btn;
    while (slot && slot.parentElement && slot.parentElement !== root && slot.parentElement.childElementCount === 1) slot = slot.parentElement;
    return slot;
  }

  /**
   * Ours the size of Prime's ±10s, which grow with the window: the same button, and a circle
   * as wide as Prime's (ours is 18/24 of its icon box, Prime's nearly all of its picture).
   */
  function matchSkipSize(root) {
    const btn = root.querySelector(FORWARD) || root.querySelector(BACK);
    const img = btn && btn.querySelector('img, svg');
    const size = btn ? Math.round(btn.getBoundingClientRect().width) : 0;
    const icon = img ? Math.round(img.getBoundingClientRect().width * (24 / 18)) : 0;
    const style = bar.buttons.style;
    if (size > 20 && icon > 12) {
      style.setProperty('--obf-pv-skip', size + 'px');
      style.setProperty('--obf-pv-icon', Math.min(icon, size) + 'px');
    } else {
      style.removeProperty('--obf-pv-skip');
      style.removeProperty('--obf-pv-icon');
    }
  }

  window.addEventListener('resize', () => {
    const root = bar.buttons.isConnected && player();
    if (root) matchSkipSize(root);
  });

  function mountBar(protect) {
    const video = protect ? playerVideo() : null;
    const root = video && player();
    const key = (core.meta && core.meta.videoId) || '';
    const mode = Obf.settings.barMode(core.settings.player);
    bar.setVideo(video);
    bar.setKey(key);

    const box = root && seekBox(root);
    for (const el of document.querySelectorAll('[data-obf-pv-seek]')) if (el !== box) el.removeAttribute('data-obf-pv-seek');
    if (box && !box.hasAttribute('data-obf-pv-seek')) box.setAttribute('data-obf-pv-seek', '');
    if (box && ['fuzzy', 'decoy'].includes(mode)) {
      if (bar.track.parentElement !== box) box.appendChild(bar.track);
    } else bar.track.remove();

    // Always there while protected: they hold the show/hide-bar toggle.
    const slot = root && buttonSlot(root);
    if (slot) {
      if (bar.buttons.previousElementSibling !== slot) slot.after(bar.buttons);
      matchSkipSize(root);
    } else bar.buttons.remove();
    bar.render();

    // Ours ("Long · Under an hour") after Prime's (hidden) time remaining, in Prime's text size.
    clock.setVideo(video);
    clock.setKey(key);
    const own = root && root.querySelector(REMAINING);
    const anchor = own || box;
    if (anchor) {
      if (clock.el.previousElementSibling !== anchor) anchor.after(clock.el);
      const size = own && getComputedStyle(own).fontSize;
      if (size && clock.el.style.fontSize !== size) clock.el.style.fontSize = size;
    } else clock.el.remove();
    clock.render();
  }

  // ---------------------------------------------------------------- pages and cards
  /** The film or show a title page is about ("Signal", not "Signal - Season 2"). */
  function pageTitle() {
    const h1 = document.querySelector('h1[data-automation-id="title"]');
    const name = text(h1) || alt(h1 && h1.querySelector('img')) || alt(document.querySelector('[data-testid="title-art"] img'));
    if (name) return name.replace(/\s*[-–:]\s*(season|series|part|volume)\s+\d+\s*$/i, '');
    const m = /^(?:Prime Video: |Watch )?(.+?)(?: \| Prime Video)?$/.exec(document.title);
    return m ? m[1].replace(/\s*[-–:]\s*(season|series|part|volume)\s+\d+\s*$/i, '') : '';
  }
  const cardTitle = (card) =>
    card.getAttribute('data-card-title') || alt(card.querySelector('[data-testid="packshot"] [aria-label], a[aria-label]')) ||
    alt(card.querySelector('[data-testid="title-art"] img, img[alt]'));

  function extractItem(el) {
    let title = '';
    if (el.matches(EPISODES)) {
      const ep = text(el.querySelector('[data-automation-id^="ep-title-episode"] h3, [data-automation-id^="ep-title-episode"]'));
      title = ep && [pageTitle(), ep].filter(Boolean).join(' · ');
    } else if (el.matches(CARDS)) {
      title = cardTitle(el);
    } else {
      title = pageTitle();
    }
    return title ? { title } : null;
  }

  /** What has been looked at: until then CSS hides the runtimes and counts it knows. */
  function markScanned(c) {
    for (const el of document.querySelectorAll(`${ITEMS}, [data-testid="dp-atf-badges"], [data-testid="dp-season-selector"], #tab-content-episodes`)) {
      if (!c.marking) delete el.dataset.obfScanned;
      else if (!el.hasAttribute('data-obf-scanned')) el.setAttribute('data-obf-scanned', '');
    }
  }

  // ---------------------------------------------------------------- a series' size
  // "2 seasons", the season picker and the episode list down to the finale (content/series.js).
  const series = Obf.Series({
    countScopes: [
      // "2026 · 2 seasons · Suspense": twice, in dp-atf-badges and (the one on screen at
      // desktop widths) straight in the top of the page.
      ATF,
      '[data-testid="dp-season-selector"]',
      '#tab-content-episodes', // "5 episodes" over the list
      '#tab-content-details',
      CARDS,
    ].join(', '),
    episodes: EPISODES,
    // A dropdown of links, one per season's page; the one you're on links here.
    seasonScopes: '[data-testid="dp-season-selector"]',
    // A long season lists its episodes in ranges: "Episodes 1-24", …, "Episodes 73-80".
    rangeScopes: '#tab-content-episodes',
    player: PLAYER,
    container: `${CARDS}, ${ATF}`,
    key(el) {
      const card = el.closest(CARDS);
      if (card) return 'prime|card|' + cardTitle(card);
      // Each season is a page: they share what "Show the next …" listed through the show.
      return 'prime|show|' + (pageTitle() || location.pathname);
    },
    // Watched episodes are marked as such; one under way has a bar.
    watched: (ep) => (ep.querySelector('[data-is-watched="true"]') ? 100 : series.progressWidth(ep)),
    // A long season may list the first episodes and a button for the rest.
    expander(list) {
      const tab = list.closest('#tab-content-episodes');
      if (!tab) return null;
      const button = [...tab.querySelectorAll('button, a[role="button"]')].find(
        (b) => !b.closest(EPISODES) && !b.closest('.obf-series-note') && /^(show|see|load|view) (more|all)\b|more episodes/i.test(text(b) || alt(b)),
      );
      if (!button) return null;
      let box = button;
      while (box.parentElement && box.parentElement !== tab && box.parentElement.childElementCount === 1 && !box.parentElement.contains(list)) box = box.parentElement;
      return { box, button };
    },
  });

  const sig = (m) => (m ? [m.videoId, m.pending ? 'pending' : '', m.title].join('|') : '');

  core.run({
    site: 'prime',
    getMeta,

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
      // The player opened or closed, its title showed up (the controls came back) or changed
      // (the next episode); else the controls may have come back and need ours again.
      if (sig(getMeta()) !== lastSig) c.refresh();
      else if (c.protecting) mountBar(true);
    },

    scan(c) {
      c.markItems(ITEMS, extractItem);
      c.markDurationLeaves(ITEMS, { phrases: true, keep: 'img, video, svg' });
      markScanned(c);
      series.shape(c);
      c.renderStandIns({
        within: ITEMS,
        badgeClass: 'obf-pv-badge',
        faceClass: 'obf-pv-face',
        seed: (dur) => {
          const item = dur.closest(ITEMS);
          return item && item.dataset.obfKey ? item.dataset.obfKey.replace(/^\d+\|/, '') : '';
        },
      });
    },
  });
})();
