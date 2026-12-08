/*
 * Twitch adapter (experimental): VOD pages and every list of VOD cards.
 * Live streams are left alone: they have no fixed end to spoil.
 *
 * Twitch's class names are hashed, so this leans on data-a-target / data-test-selector
 * attributes, the few stable class names (tw-media-card-stat, vod-seekbar-time-labels,
 * chapter-select-button__chapters, search-result-card) and text-based badge detection
 * (core.markDurationLeaves).
 *
 * Pages:
 *   /videos/<id>, /<login>/video/<id>   a VOD (the player, its clock and chapters)
 *   /<login>, /<login>/videos…          a channel: its cards don't name it
 *   /directory/category/<slug>/videos   a game's VODs: its cards don't name the game
 *   /search?type=videos                 search results (.search-result-card)
 */
(function () {
  const { core, FakeBar, TimeInfo } = Obf;

  // A card for one video: lists, carousels and shelves use <article>, search its own card.
  // The same <article> is used for live channels and clips; only VOD cards are looked at
  // (extractItem skips the rest). Clips are capped at a minute, so their lengths stay.
  const ITEM_SELECTOR = 'article, [data-a-target="search-result-video"]';
  // Where VOD length badges live (the thumbnail, which links to the VOD), scanned for any
  // leaf whose text is a clock. Highlights and uploads link to /videos/ too.
  const THUMBS = 'article [data-a-target="preview-card-image-link"][href*="/videos/"], [data-a-target="search-result-video"] .search-result-card__img-wrapper';
  // The VOD player; the channel page's trailer player isn't a VOD.
  const PLAYER = '[data-a-target="video-player"]:not([data-a-player-type="channel_trailer"])';
  // First path segments that aren't channels.
  const NOT_CHANNELS = new Set([
    'directory', 'search', 'videos', 'settings', 'subscriptions', 'inventory', 'wallet', 'drops',
    'friends', 'messages', 'downloads', 'jobs', 'turbo', 'prime', 'p', 'u', 'popout', 'embed',
    'moderator', 'broadcast', 'following', 'store', 'bits', 'event', 'team', 'collections',
    'login', 'logout', 'signup', 'redeem', 'activate', 'checkout', 'creatorcamp', 'clips',
  ]);
  // How long a new VOD page may take to show its own title and channel. Until then (or until
  // they differ from the previous VOD's) it counts as pending, which hides.
  const SETTLE_MS = 8000;

  const config = () => ({ ...core.settings.player, ...core.settings.display });
  /**
   * The VOD's real length. Twitch's player sometimes gives the <video> a stand-in length of
   * 2^30 seconds (about 34 years); its own (hidden) duration label has the real one, in seconds.
   */
  function vodDuration(video) {
    const label = controls(player()) && controls(player()).querySelector('[data-a-target="player-seekbar-duration"]');
    const fromLabel = label ? parseFloat(label.getAttribute('data-a-value')) : NaN;
    if (fromLabel > 0) return fromLabel;
    const d = video && video.duration;
    return Number.isFinite(d) && d > 0 && d < 2 ** 29 ? d : NaN;
  }
  const bar = new FakeBar({
    getConfig: config,
    getDuration: vodDuration,
    onToggleBar: (show) => Obf.settings.updateFor('twitch', 'player.showBar', show),
  });
  const clock = new TimeInfo({ getConfig: config, getDuration: vodDuration, isActive: () => core.protecting });

  let lastHref = location.href;
  let navStartedAt = Date.now();
  let lastSig = '';
  // The last VOD decided: its details count as stale on the next VOD page until they change,
  // and it is the video in Twitch's mini player after leaving its page.
  let lastVod = null;
  let staleVod = null;
  // Thumbnails of VOD cards seen in this tab, for the popup once one of them is opened
  // (a VOD page has no picture of itself: its og:image is Twitch's logo).
  const thumbs = new Map();

  const text = (el) => (el ? (el.getAttribute('title') || el.textContent || '').trim() : '');
  const https = (url) => (typeof url === 'string' && url.startsWith('https://') ? url : undefined);

  /** The VOD id in a path or link: /videos/123, /login/video/123, /login/v/123. */
  function vodIdFrom(path) {
    const m = /^(?:https:\/\/www\.twitch\.tv)?\/(?:videos|[\w-]+\/v(?:ideo)?)\/(\d+)(?:[/?#]|$)/.exec(path || '');
    return m ? m[1] : '';
  }
  const vodId = () => vodIdFrom(location.pathname) || null;

  /** "gamesdonequick" from "/gamesdonequick" (or "/gamesdonequick/videos"), else undefined. */
  function loginFrom(href) {
    const m = /^(?:https:\/\/www\.twitch\.tv)?\/([a-zA-Z0-9_]{2,25})(?:\/(?:videos|about|schedule|clips|home)?)?\/?(?:[?#]|$)/.exec(href || '');
    return m && !NOT_CHANNELS.has(m[1].toLowerCase()) ? m[1].toLowerCase() : undefined;
  }

  function player() {
    return document.querySelector(PLAYER);
  }

  /** The player's controls on screen (Twitch keeps a second, hidden set in the player). */
  function controls(p) {
    if (!p) return null;
    const all = [...p.querySelectorAll('[data-a-target="player-controls"]')];
    return all.find((c) => c.getClientRects().length) || all[0] || p;
  }

  /** The VOD's title: the line under the player, or (late, as a fallback) the tab's title. */
  function vodTitle(late) {
    const top = document.querySelector('[data-test-selector="metadata-layout__split-top"]');
    const stamp = top && top.querySelector('.timestamp-metadata__bar');
    // [timestamp row][title] share a parent; the title is the row's next sibling.
    let row = stamp && stamp.parentElement;
    while (row && row.parentElement !== top && !row.nextElementSibling) row = row.parentElement;
    const fromPage = row && row.nextElementSibling ? text(row.nextElementSibling) : '';
    if (fromPage || !late) return fromPage;
    // The tab can show just the channel's name for a moment while a VOD loads.
    const tab = document.title.replace(/\s+-\s+Twitch$/, '');
    return tab !== document.title && tab !== 'Twitch' ? tab : '';
  }

  /** The VOD's channel: { channel, channelHandle, avatar } from the header under the player. */
  function vodChannel() {
    const h1 = document.querySelector('.metadata-layout__support h1, [data-test-selector="metadata-layout__split-top"] ~ * h1, h1.tw-title');
    const link = h1 && h1.closest('a[href]');
    const login = link ? loginFrom(link.getAttribute('href')) : undefined;
    const img = login && document.querySelector(`a[href="/${login}"] img.tw-image-avatar`);
    return { channel: text(h1) || login || '', channelHandle: login, avatar: img && img.src };
  }

  /** A VOD still playing in Twitch's mini player after leaving its page. */
  function miniPlayerVod() {
    const p = player();
    return lastVod && p && p.querySelector('.vod-seekbar-time-labels') ? lastVod : null;
  }

  function getMeta() {
    const id = vodId();
    if (!id) return miniPlayerVod();
    const pending = { site: 'twitch', videoId: id, pending: true };
    const late = Date.now() - navStartedAt >= SETTLE_MS;
    const title = vodTitle(late);
    const ch = vodChannel();
    // Both are needed: a channel alone could match a never-hide channel, a title alone a keyword.
    if (!title || !ch.channel) return pending;
    // Twitch keeps the previous VOD's header up for a moment after navigating: don't decide on
    // it. (Two VODs with the same title and channel wait the whole SETTLE_MS, hidden.)
    if (!late && staleVod && staleVod.id !== id && staleVod.title === title && staleVod.channel === ch.channel) return pending;
    const game = text(document.querySelector('[data-a-target="video-info-game-boxart-link"]'));
    // The game is Twitch's "category" and is matched against the site's category rules.
    return {
      site: 'twitch', videoId: id, title, channel: ch.channel, channelHandle: ch.channelHandle,
      category: game || undefined,
    };
  }

  function mountBar(protect) {
    const p = protect ? player() : null;
    const video = p && p.querySelector('video');
    const ctl = controls(p);
    const mode = Obf.settings.barMode(core.settings.player);
    const key = (core.meta && core.meta.videoId) || '';
    bar.setVideo(video);
    bar.setKey(key);

    const seekbar = ctl && ctl.querySelector('[data-a-target="player-seekbar"]');
    if (seekbar && ['fuzzy', 'decoy'].includes(mode)) {
      if (bar.track.parentElement !== seekbar) seekbar.appendChild(bar.track);
    } else bar.track.remove();

    // Always there while protected: they hold the show/hide-bar toggle.
    const left = ctl && ctl.querySelector('.player-controls__left-control-group');
    if (left) {
      if (bar.buttons.parentElement !== left) left.appendChild(bar.buttons);
    } else bar.buttons.remove();
    bar.render();
    mountClock(ctl, video, key);
  }

  /** Our " / Long · Under an hour" goes right after Twitch's (hidden) total. */
  function mountClock(ctl, video, key) {
    clock.setVideo(video);
    clock.setKey(key);
    const labels = ctl && ctl.querySelector('.vod-seekbar-time-labels');
    const dur = labels && labels.querySelector('[data-a-target="player-seekbar-duration"]');
    if (labels) {
      if (dur ? clock.el.previousElementSibling !== dur : clock.el.parentElement !== labels) {
        if (dur) dur.after(clock.el);
        else labels.appendChild(clock.el);
      }
      // Same type as Twitch's own clock.
      const own = dur || labels.querySelector('[data-a-target="player-seekbar-current-time"]');
      const cls = 'obf-time-info' + (own ? ' ' + own.className : '');
      if (clock.el.className !== cls) clock.el.className = cls;
    } else clock.el.remove();
    clock.render();
  }

  /** The channel whose page this is (/<login>, /<login>/videos…), or null. */
  let pageChannelCache = { href: '', value: null };
  function pageChannel() {
    if (vodId()) return null;
    const cached = pageChannelCache;
    if (cached.href === location.href && cached.value && cached.value.named) return cached.value;
    const login = loginFrom(location.pathname);
    let value = null;
    if (login) {
      // Only from a link to this login, so a header left from the previous channel can't name it.
      const h1 = document.querySelector(`a[href="/${login}"] h1`);
      const img = document.querySelector(`a[href="/${login}"] img.tw-image-avatar`);
      value = { channel: text(h1) || login, channelHandle: login, avatar: img && img.src, named: !!text(h1) };
    }
    pageChannelCache = { href: location.href, value };
    return value;
  }

  /** The game whose VOD list this is (/directory/category/<slug>/videos), or undefined. */
  function pageCategory() {
    if (!/^\/directory\/(?:category|game)\//.test(location.pathname)) return undefined;
    return text(document.querySelector('main h1, h1')) || undefined;
  }

  function cardVideoId(el) {
    const item = el.closest(ITEM_SELECTOR) || el;
    for (const a of item.querySelectorAll('a[href]')) {
      const id = vodIdFrom(a.getAttribute('href'));
      if (id) return id;
    }
    return '';
  }

  function extractItem(el) {
    if (!cardVideoId(el)) return null; // a live channel, a clip, a game
    let meta;
    if (el.matches('[data-a-target="search-result-video"]')) {
      const link = el.querySelector('a[href]');
      const game = el.querySelector('a[href^="/directory/category/"], a[href^="/directory/game/"]');
      meta = {
        title: text(el.querySelector('strong a, strong')) || (el.querySelector('img') || {}).alt || '',
        channel: text(el.querySelector('p[title]')),
        channelHandle: link ? (/^\/([\w]+)\/v(?:ideo)?\//.exec(link.getAttribute('href') || '') || [])[1] : undefined,
        category: text(game) || undefined,
      };
      if (meta.channelHandle) meta.channelHandle = meta.channelHandle.toLowerCase();
    } else {
      const title = el.querySelector('h4[title], h3[title], [data-a-target="preview-card-title-link"]');
      const chan = el.querySelector('[data-a-target="preview-card-channel-link"]');
      const art = el.querySelector('[data-a-target="preview-card-boxart-link"] img, [data-a-target="preview-card-game-link"]');
      meta = {
        title: text(title) || (el.querySelector('[data-a-target="preview-card-image-link"] img') || {}).alt || '',
        channel: text(chan),
        channelHandle: chan ? loginFrom(chan.getAttribute('href')) : undefined,
        category: (art && (art.alt || text(art))) || undefined,
      };
    }
    // Cards on a channel's own page (and under its VODs) don't name it; on a game's page they
    // don't name the game.
    if (!meta.channel && !meta.channelHandle) {
      const page = vodId() ? vodChannel() : pageChannel();
      if (page) Object.assign(meta, { channel: page.channel, channelHandle: page.channelHandle });
    }
    if (!meta.category) meta.category = pageCategory();
    if (!meta.category) delete meta.category;
    return meta;
  }

  function rememberThumbs() {
    for (const img of document.querySelectorAll('[data-a-target="preview-card-image-link"] img.tw-image, img.search-result-card__img')) {
      const id = cardVideoId(img);
      if (id && https(img.src) && !thumbs.has(id)) thumbs.set(id, img.src);
    }
  }

  /** Stand-in badges in place of Twitch's length badge (see core.renderStandIns). */
  function renderBadges(c) {
    c.renderStandIns({
      within: THUMBS,
      badgeClass: 'obf-tw-badge',
      faceClass: 'obf-tw-face',
      face: (badge) => (badge.matches('.tw-media-card-stat') ? badge : badge.querySelector('.tw-media-card-stat')),
      seed: cardVideoId,
    });
  }

  /** Thumbnails whose badges have been looked at: until then CSS hides all of their stats. */
  function markScanned(c) {
    for (const box of document.querySelectorAll(THUMBS)) {
      if (!c.marking) delete box.dataset.obfScanned;
      else if (!box.hasAttribute('data-obf-scanned')) box.setAttribute('data-obf-scanned', '');
    }
  }

  /**
   * Channels whose videos are on screen, top to bottom, for the popup. null on a VOD page,
   * where the popup shows that video instead.
   */
  function visibleChannels() {
    if (vodId()) return null;
    const h = window.innerHeight;
    const w = window.innerWidth;
    const found = [];
    const byAlias = new Map();
    const norm = Obf.rules.norm;
    const add = (meta, avatar, top, left) => {
      const aliases = [meta.channelHandle && norm(meta.channelHandle), meta.channel && norm(meta.channel)].filter(Boolean);
      if (!aliases.length) return;
      let ch = aliases.map((a) => byAlias.get(a)).find(Boolean);
      if (ch) {
        ch.videos++;
        ch.avatar = ch.avatar || https(avatar);
        ch.handle = ch.handle || meta.channelHandle;
      } else {
        const name = meta.channel || meta.channelHandle;
        ch = { key: 'n:' + norm(name), name, handle: meta.channelHandle, avatar: https(avatar), videos: 1, top, left };
        found.push(ch);
      }
      for (const a of aliases) byAlias.set(a, ch);
    };
    const page = pageChannel();
    if (page) add(page, page.avatar, -Infinity, 0);
    for (const el of document.querySelectorAll(ITEM_SELECTOR)) {
      // VOD cards only (they have a length or link to a VOD), not live channels or clips.
      if (!cardVideoId(el)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom <= 0 || r.top >= h || r.right <= 0 || r.left >= w) continue;
      const img = el.querySelector('.preview-card-avatar img, img.tw-image-avatar');
      add(extractItem(el), img && img.src, r.top, r.left);
    }
    const list = found.sort((a, b) => a.top - b.top || a.left - b.left);
    return list.map(({ top, left, ...ch }) => (page && ch.key === list[0].key ? { ...ch, videos: ch.videos - 1 } : ch));
  }

  const sig = (m) => (m ? [m.videoId, m.pending ? 'pending' : '', m.title, m.channel, m.channelHandle, m.category].join('|') : '');

  core.run({
    site: 'twitch',
    getMeta,
    visibleChannels,

    init() {
      // getMeta waits for the page's details; look again once the wait is over.
      setTimeout(() => core.refresh(), SETTLE_MS + 100);
    },

    pictures(meta) {
      const ch = vodChannel();
      return { thumbnail: thumbs.get(meta.videoId) || null, avatar: ch.avatar };
    },

    flags(c) {
      const s = c.siteSettings;
      // Cards' "Chapters N" button lists each game's length: hidden with the chapters leak,
      // whatever the thumbnails show. With the site off, only on custom-rule channels' cards.
      return { 'obf-tw-card-chapters': (c.siteOn && s.leaks.chapters) || c.channelsOnly };
    },

    apply(c, protect) {
      lastSig = sig(c.meta);
      if (c.meta && !c.meta.pending && vodId()) lastVod = c.meta;
      mountBar(protect && !!(c.meta && c.meta.videoId));
    },

    onDomChange(c) {
      if (location.href !== lastHref) {
        lastHref = location.href;
        navStartedAt = Date.now();
        staleVod = lastVod && { id: lastVod.videoId, title: lastVod.title, channel: lastVod.channel };
        // Pending until the new page has its details; check again once the wait is over.
        setTimeout(() => core.refresh(), SETTLE_MS + 100);
        c.refresh();
        return;
      }
      // The title, channel or game filled in or changed (Twitch reuses the page).
      if ((vodId() || lastVod) && sig(getMeta()) !== lastSig) c.refresh();
      else if (c.protecting) mountBar(true);
    },

    scan(c) {
      c.markItems(ITEM_SELECTOR, extractItem);
      c.markDurationLeaves(THUMBS);
      markScanned(c);
      renderBadges(c);
      rememberThumbs();
    },
  });
})();
