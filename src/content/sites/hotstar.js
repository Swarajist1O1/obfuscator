/*
 * JioHotstar adapter (experimental): the player, and every card and page that shows a runtime.
 *
 * Its video can be sought by setting video.currentTime, so the fake bar and skip buttons work
 * as on YouTube. The player shows only the time remaining (no elapsed time), under a seek bar
 * whose hover preview names the time at the pointer. Live streams (cricket, news) are left
 * alone: they have no length to give away.
 *
 * Class names are hashed: it leans on data-testid and aria-label attributes, and on where
 * things sit (the time remaining is the seek bar's neighbour).
 *
 * Pages (signed out, everything but the player works; clips and trailers play too):
 *   /in/shows/<name>/<id>      a show: "3 Seasons", season tabs, the episode list
 *   /in/movies/<name>/<id>     a film: its runtime
 *   /in/…/<id>/watch           the player
 *   /in/home, /in/movies, …    a hero (masthead) with a runtime, rows of cards; hovering a
 *                              poster opens a box with its runtime
 */
(function () {
  const { core, FakeBar, TimeInfo } = Obf;
  const T = () => Obf.timestamps;

  const PLAYER = '[data-testid="player-space-container"]';
  const POSITION = '[aria-label="Current position"]';
  const FORWARD = '[data-testid="seek-forward"]';
  const BACK = '[data-testid="seek-rewind"]';

  const HERO = '[data-testid="dt-hero-id"]'; // the top of a show's or film's page
  const MAST = '[data-testid="masthead-container"]'; // the hero on home, Movies, Shows…
  const INFO = '[data-test-id="content-info-widget"]'; // a box further down: "IMDB 6.5 · 1990 · U/A 16+ · 1h 27m"
  const CARDS = '[data-testid="tray-card-default"], [data-testid="tray-card-hover"]';
  const EPISODES = 'li[data-testid="episode-card"]';
  const EPISODES_TAB = '[data-testid="scroll-section-Episodes"]';
  const ITEMS = [EPISODES, HERO, MAST, INFO, CARDS].join(', ');

  const config = () => ({ ...core.settings.player, ...core.settings.display });

  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const alt = (el) => (el ? (el.getAttribute('alt') || el.getAttribute('aria-label') || '').trim() : '');
  const visible = (el) => !!el && el.getClientRects().length > 0;

  // ---------------------------------------------------------------- the player
  function player() {
    return document.querySelector(PLAYER);
  }
  /** The title playing (not an ad: those play in a video of their own). */
  function playerVideo() {
    const root = player();
    const v = root && root.querySelector('#video-container video');
    return v && visible(root) ? v : null;
  }
  function duration(video) {
    const d = video && video.duration;
    return Number.isFinite(d) && d > 0 ? d : NaN;
  }
  // A paused video doesn't load the new spot by itself: play it a moment.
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
    onToggleBar: (show) => Obf.settings.updateFor('hotstar', 'player.showBar', show),
  });
  // JioHotstar shows no elapsed time, so ours has no " / " in front.
  const clock = new TimeInfo({
    getConfig: () => ({ ...config(), showElapsed: false }),
    getDuration: duration,
    isActive: () => core.protecting,
  });

  let lastHref = location.href;
  let lastSig = '';

  const contentId = () => (/\/(\d+)\/watch\b/.exec(location.pathname) || [])[1] || location.pathname;

  /** "Rishton Ka Recap – Anupama – April": the title block names itself for screen readers. */
  function playerTitle(root) {
    const h1 = root.querySelector('h1');
    if (!h1) return '';
    return alt(h1.closest('[role="button"][aria-label]')) || text(h1);
  }

  function getMeta() {
    const video = playerVideo();
    if (!video) return null;
    // A live stream: nothing to hide.
    if (video.duration === Infinity) return null;
    const title = playerTitle(player());
    return title
      ? { site: 'hotstar', videoId: `${contentId()}|${title}`, title }
      : { site: 'hotstar', videoId: contentId(), pending: true };
  }

  /**
   * The seek bar's box (its track, fill, handle and hover preview) and the row it shares with
   * the time remaining.
   */
  function seekParts(root) {
    const pos = root.querySelector(POSITION);
    const handle = pos && pos.parentElement && pos.parentElement.closest('[role="button"]'); // (the handle is one too)
    if (!handle) return {};
    // Up through wrappers with nothing else in them. Ours (the track, the clock) don't count,
    // or the box would change with them and the track hop between two places.
    const others = (el) => [...el.children].filter((c) => !c.matches('.obf-track, .obf-time-info, .obf-skip-group')).length;
    let box = handle;
    while (box.parentElement && box.parentElement !== root && others(box.parentElement) === 1) box = box.parentElement;
    const row = box.parentElement;
    const remaining = row && [...row.children].find((el) => el !== box && !el.classList.contains('obf-time-info') && T().isClock(text(el)));
    return { box, row, remaining };
  }

  function mountBar(protect) {
    const video = protect ? playerVideo() : null;
    const root = video && player();
    const key = (core.meta && core.meta.videoId) || '';
    const mode = Obf.settings.barMode(core.settings.player);
    bar.setVideo(video);
    bar.setKey(key);

    const { box, remaining } = root ? seekParts(root) : {};
    for (const el of document.querySelectorAll('[data-obf-hs-seek]')) if (el !== box) el.removeAttribute('data-obf-hs-seek');
    if (box && !box.hasAttribute('data-obf-hs-seek')) box.setAttribute('data-obf-hs-seek', '');
    if (box && ['fuzzy', 'decoy'].includes(mode)) {
      if (bar.track.parentElement !== box) box.appendChild(bar.track);
    } else bar.track.remove();
    // The hover preview's time ("1:30:38" half way along) gives the length away with
    // JioHotstar's own bar too: its picture stays, the time goes.
    if (box) {
      for (const el of box.querySelectorAll('*')) {
        if (!el.childElementCount && T().isClock(text(el)) && !el.hasAttribute('data-obf-hs-preview')) el.setAttribute('data-obf-hs-preview', '');
      }
    }
    for (const el of document.querySelectorAll('[data-obf-hs-remaining]')) if (el !== remaining) el.removeAttribute('data-obf-hs-remaining');
    if (remaining && !remaining.hasAttribute('data-obf-hs-remaining')) remaining.setAttribute('data-obf-hs-remaining', '');

    // Always there while protected: they hold the show/hide-bar toggle. After the group of
    // rewind, play and forward.
    const own = root && (root.querySelector(FORWARD) || root.querySelector(BACK));
    const slot = own && own.parentElement;
    if (slot) {
      if (bar.buttons.previousElementSibling !== slot) slot.after(bar.buttons);
    } else bar.buttons.remove();
    bar.render();

    // Ours ("Long · Under an hour") where the time remaining was, in its text size.
    clock.setVideo(video);
    clock.setKey(key);
    if (remaining) {
      if (clock.el.previousElementSibling !== remaining) remaining.after(clock.el);
      const size = getComputedStyle(remaining.querySelector('span') || remaining).fontSize;
      if (size && clock.el.style.fontSize !== size) clock.el.style.fontSize = size;
    } else clock.el.remove();
    clock.render();
  }

  // ---------------------------------------------------------------- pages and cards
  const strip = (name) => name.replace(/\s*[-–:]\s*(season|part|volume)\s+\d+\s*$/i, '');
  /** The film or show a page is about: its title art's name, or the tab's title. */
  function pageTitle() {
    const hero = document.querySelector(HERO);
    const art = hero && hero.querySelector('h1 img[alt], h2 img[alt]');
    const name = alt(art) || text(hero && hero.querySelector('h1, h2'));
    if (name) return strip(name);
    const m = /^(?:Watch )?(.+?)(?: on JioHotstar| - JioHotstar)?$/.exec(document.title);
    return m ? strip(m[1]) : '';
  }
  // "The Great Indian Murder,Show" (a poster's label), or its picture's name.
  function cardTitle(card) {
    const label = alt(card.querySelector('[data-testid="action"][aria-label]')).replace(/,\s*(show|movie|film|episode|clip|sport|channel|live)\s*$/i, '');
    if (label) return label;
    const img = [...card.querySelectorAll('img[alt]')].map(alt).find((a) => a && !/icon$/i.test(a));
    return img || text(card.querySelector('[data-testid="card-hover-title-cutout"], h3'));
  }

  function extractItem(el) {
    let title = '';
    if (el.matches(EPISODES)) {
      const ep = text(el.querySelector('h3'));
      title = ep && [pageTitle(), ep].filter(Boolean).join(' · ');
    } else if (el.matches(CARDS)) {
      title = cardTitle(el);
    } else if (el.matches(MAST)) {
      title = alt(el.querySelector('[data-testid="masthead-title-cutout"] img[alt]')) || text(el.querySelector('h1, h2'));
    } else {
      title = pageTitle();
    }
    return title ? { title } : null;
  }

  /** What has been looked at: until then CSS hides the runtimes and counts it knows. */
  function markScanned(c) {
    for (const el of document.querySelectorAll(`${ITEMS}, ${EPISODES_TAB}`)) {
      if (!c.marking) delete el.dataset.obfScanned;
      else if (!el.hasAttribute('data-obf-scanned')) el.setAttribute('data-obf-scanned', '');
    }
  }

  /** The settings a page's hero is shaped by (null: shown as the site draws it). */
  function heroSettings(c) {
    const hero = document.querySelector(HERO);
    if (!c.marking || !hero || hero.dataset.obfItem === 'reveal') return null;
    const level = hero.dataset.obfLevel;
    return level ? Obf.presets.apply(c.siteSettings, level) : c.siteOn ? c.siteSettings : null;
  }

  // ---------------------------------------------------------------- a series' size
  // A show's page opens on its latest season ("Watch Latest Season, S4 E1"), its tabs listing
  // every one. Unless you're part way through one ("Continue Watching S2 E3"), it is moved to
  // the season you got to (the first, at first), once per visit, until you pick one yourself.
  const showKey = () => 'hotstar|show|' + (pageTitle() || location.pathname);
  let scanning = null; // the core, during a scan
  const opened = new Map(); // page → { at, want, tries, user }: where we moved its season tabs to
  const undecided = new Map(); // page → when it was first seen, before its hero was ready
  const UNDECIDED = 6000;
  const SETTLE = 2500;
  const TRIES = 8; // a click before the page has started up does nothing: try again
  let ourClick = false;

  // A tab picked by hand: from then on it's yours.
  document.addEventListener('click', (e) => {
    if (ourClick || !(e.target instanceof Element) || !e.target.closest(`${EPISODES_TAB} button[value]`)) return;
    const done = opened.get(location.pathname) || { at: 0, want: -1, tries: 0 };
    done.user = true;
    opened.set(location.pathname, done);
  }, true);
  function pick(tab) {
    ourClick = true;
    try {
      tab.click();
    } finally {
      ourClick = false;
    }
    // Look again once it has had time to take, whether or not the page changes meanwhile.
    setTimeout(() => core.scan(), SETTLE + 100);
  }
  // While the latest season is listed, waiting for the move: its episodes stay out of sight.
  function waiting(scope, on) {
    if (on !== scope.hasAttribute('data-obf-hs-moving')) scope.toggleAttribute('data-obf-hs-moving', on);
  }

  function cta() {
    const hero = document.querySelector(HERO);
    return hero ? [...hero.querySelectorAll('[aria-label]')].map(alt).find((a) => /^(watch|continue|resume|start)\b/i.test(a)) || '' : '';
  }

  // The tab picked has a class the others don't (its look).
  function pickedTab(items) {
    const own = items.filter((el) => [...el.classList].some((cl) => items.filter((o) => o.classList.contains(cl)).length === 1));
    return own.length === 1 ? items.indexOf(own[0]) : -1;
  }
  const seasonOf = (el) => {
    const m = /\d+/.exec(el.value || text(el));
    return m ? Number(m[0]) : null;
  };
  // The season listed, from its episodes ("S2 E1"); else the tab that looks picked.
  function shownIndex(items, scope) {
    const ep = scope.querySelector(EPISODES);
    const tag = ep && [...ep.querySelectorAll('[data-testid="textTag"]')].map(text).find((t) => /^S\d+\s*E\d+$/i.test(t));
    const i = tag ? items.findIndex((el) => seasonOf(el) === Number(/^S(\d+)/i.exec(tag)[1])) : -1;
    return i >= 0 ? i : pickedTab(items);
  }

  function savedFurthest(key) {
    try {
      return (JSON.parse(sessionStorage.getItem('obf-series:' + key) || '{}') || {}).furthest || 0;
    } catch (e) {
      return 0;
    }
  }

  function selectedIndex(items, scope) {
    const picked = shownIndex(items, scope);
    if (picked < 0) return picked;
    const page = location.pathname;
    const done = opened.get(page);
    waiting(scope, !!done && !done.user && done.want >= 0 && done.want !== picked && done.tries < TRIES);
    if (done) {
      if (done.user || done.want < 0) return picked;
      const now = Date.now();
      if (done.want === picked) {
        // Its episodes are listed, but JioHotstar may not have marked its tab: once more.
        if (pickedTab(items) !== picked && done.tries < TRIES && now - done.at > 600) {
          Object.assign(done, { at: now, tries: done.tries + 1 });
          pick(items[picked]);
        }
        return picked;
      }
      if (now - done.at < SETTLE) return done.want;
      if (done.tries >= TRIES) return picked;
      Object.assign(done, { at: now, tries: done.tries + 1 });
      pick(items[done.want]);
      return done.want;
    }
    const want = Math.min(savedFurthest(showKey()), items.length - 1);
    // Until the hero has been looked at and its button drawn, it's too soon to tell. Meanwhile
    // say it's on the season we'd move to: saying the latest would have it saved as the
    // furthest you got to, and nothing moved. Its episodes stay out of sight; give up after a while.
    const hero = document.querySelector(HERO);
    if (!(hero && hero.dataset.obfItem && cta()) && picked > want) {
      if (!undecided.has(page)) {
        undecided.set(page, Date.now());
        setTimeout(() => core.scan(), UNDECIDED + 100);
      }
      if (Date.now() - undecided.get(page) < UNDECIDED) {
        waiting(scope, true);
        return want;
      }
    }
    const s = scanning && heroSettings(scanning);
    if (!s) return picked; // shown as JioHotstar has it
    const button = cta();
    if (!s.leaks.playlistPosition || picked <= want || !/latest/i.test(button)) {
      opened.set(page, { at: 0, want: -1, tries: 0 });
      return picked;
    }
    opened.set(page, { at: Date.now(), want, tries: 1 });
    waiting(scope, true);
    pick(items[want]);
    return want;
  }

  // Rows of clips under a show ("Special Moments from Season 4") name its seasons: those
  // after the ones the tabs still list go with them.
  const TRAY = '[data-testid="tray-container-base-wrapper"]';
  function hideLaterTrays() {
    const tabs = [...document.querySelectorAll(`${EPISODES_TAB} button[value]`)];
    const later = new Set();
    if (tabs.some((el) => el.hasAttribute('data-obf-ser-season'))) {
      const listed = Math.max(0, ...tabs.filter((el) => !el.hasAttribute('data-obf-ser-season')).map(seasonOf));
      for (const h of document.querySelectorAll(`${TRAY} h2[title], ${TRAY} h2`)) {
        const m = /\bseason\s+(\d+)\b/i.exec(h.getAttribute('title') || text(h));
        if (m && Number(m[1]) > listed) later.add(h.closest(TRAY));
      }
    }
    for (const el of document.querySelectorAll('[data-obf-hs-later]')) if (!later.has(el)) el.removeAttribute('data-obf-hs-later');
    for (const el of later) if (!el.hasAttribute('data-obf-hs-later')) el.setAttribute('data-obf-hs-later', '');
  }

  // "Watch Latest Season" with "S4 E1" under it: the latest season's number is the count.
  function maskLatest(c) {
    const s = heroSettings(c);
    const live = new Set();
    const hero = document.querySelector(HERO);
    if (s && s.leaks.playlistPosition && hero) {
      for (const button of hero.querySelectorAll('[aria-label]')) {
        if (!/^watch latest season\b/i.test(alt(button))) continue;
        for (const el of button.querySelectorAll('*')) if (!el.childElementCount && /^S\d+\s*E\d+$/i.test(text(el))) live.add(el);
        if (!button.dataset.obfAria) button.dataset.obfAria = alt(button);
        button.setAttribute('aria-label', 'Watch Latest Season');
        live.add(button);
      }
    }
    for (const el of document.querySelectorAll('[data-obf-hs-latest]')) {
      if (live.has(el)) continue;
      el.removeAttribute('data-obf-hs-latest');
      if (el.dataset.obfAria) {
        el.setAttribute('aria-label', el.dataset.obfAria);
        delete el.dataset.obfAria;
      }
    }
    for (const el of live) if (!el.hasAttribute('data-obf-hs-latest')) el.setAttribute('data-obf-hs-latest', '');
  }

  // "S1 E2235" → 2235
  const episodeNumber = (ep) => {
    const tag = [...ep.querySelectorAll('[data-testid="textTag"]')].map(text).find((t) => /^S\d+\s*E\d+$/i.test(t) || /^E\d+$/i.test(t));
    const m = tag && /E(\d+)$/i.exec(tag);
    return m ? Number(m[1]) : NaN;
  };

  const series = Obf.Series({
    countScopes: [HERO, MAST, INFO, CARDS].join(', '), // "3 Seasons", by the title and in a card's hover box
    episodes: EPISODES,
    seasonScopes: EPISODES_TAB,
    seasonItems: 'button[value]',
    selectedIndex,
    player: PLAYER,
    container: `${CARDS}, ${HERO}, ${MAST}, ${INFO}`,
    key(el) {
      const card = el.closest(CARDS);
      return card ? 'hotstar|card|' + cardTitle(card) : showKey();
    },
    // A daily show lists its latest episode first: there's no "after where you are" to cut.
    newestFirst(eps) {
      const first = episodeNumber(eps[0]);
      const last = episodeNumber(eps[eps.length - 1]);
      return first > last;
    },
    // A long list ends with "View More", over its last episode.
    expander(list) {
      const tab = list.closest(EPISODES_TAB);
      const button = tab && tab.querySelector('button[data-testid="pill-View More"], button[data-testid^="pill-View"]');
      return button ? { box: button.parentElement, button } : null;
    },
  });

  const sig = (m) => (m ? [m.videoId, m.pending ? 'pending' : '', m.title].join('|') : '');

  core.run({
    site: 'hotstar',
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
      // The player opened or closed, its title showed up or changed; else its controls may
      // have changed (the hover preview) and need ours again.
      if (sig(getMeta()) !== lastSig) c.refresh();
      else if (c.protecting) mountBar(true);
    },

    scan(c) {
      c.markItems(ITEMS, extractItem);
      c.markDurationLeaves(ITEMS, { phrases: true, keep: 'img, video, svg, i' });
      markScanned(c);
      scanning = c;
      try {
        series.shape(c);
      } finally {
        scanning = null;
      }
      maskLatest(c);
      hideLaterTrays();
      c.renderStandIns({
        within: ITEMS,
        badgeClass: 'obf-hs-badge',
        faceClass: 'obf-hs-face',
        seed: (dur) => {
          const item = dur.closest(ITEMS);
          return item && item.dataset.obfKey ? item.dataset.obfKey.replace(/^\d+\|/, '') : '';
        },
      });
    },
  });
})();
