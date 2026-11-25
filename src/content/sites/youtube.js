/*
 * YouTube adapter: watch pages, embeds, miniplayer, and every list of thumbnails.
 * Most hiding is pure CSS (styles/youtube.css) keyed off the flags core.js sets;
 * this file supplies metadata, per-thumbnail decisions, and the fake bar.
 */
(function () {
  const { core, FakeBar, TimeInfo, timestamps, abstractTime: AT } = Obf;

  // Anything that renders a single video card.
  const ITEM_SELECTOR = [
    'ytd-rich-item-renderer', 'ytd-video-renderer', 'ytd-compact-video-renderer',
    'ytd-grid-video-renderer', 'ytd-playlist-video-renderer', 'ytd-playlist-panel-video-renderer',
    'ytd-movie-renderer', 'yt-lockup-view-model',
  ].join(',');
  // Where duration badges live; scanned for any leaf whose text is a timestamp.
  const THUMB_CONTAINERS = [
    'ytd-thumbnail', 'yt-thumbnail-view-model', 'ytd-playlist-thumbnail',
    '.ytLockupViewModelContentImage', '.yt-lockup-view-model-wiz__content-image',
  ].join(',');
  // YouTube's own thumbnail badges. CSS hides them all while protecting; markSafeBadges
  // lets the ones that can't say anything about length ("LIVE", "UPCOMING") show again.
  const BADGE_SEL = [
    'ytd-thumbnail-overlay-time-status-renderer', 'yt-thumbnail-overlay-badge-view-model', 'yt-thumbnail-badge-view-model',
  ].join(',');
  const TITLE_SEL = [
    '#video-title', '.ytLockupMetadataViewModelTitle', '.yt-lockup-metadata-view-model-wiz__title', 'h3 a', 'h3',
  ].join(',');
  // On the 2025+ "lockup" cards the first metadata text is the channel name.
  const CHANNEL_SEL = [
    'ytd-channel-name #text', 'ytd-channel-name a', '#channel-name #text', '#byline',
    '.ytContentMetadataViewModelMetadataText', '.yt-content-metadata-view-model-wiz__metadata-text',
  ].join(',');
  // "3 / 86" in the playlist panel header and "3/86" on the player's playlist button.
  const PLAYLIST_POSITION = 'ytd-playlist-panel-renderer .index-message, #movie_player .ytp-playlist-menu-button-text';
  // Where "86 videos" appears on playlist pages.
  const PLAYLIST_COUNT_SCOPE = 'yt-page-header-view-model, ytd-playlist-header-renderer, ytd-playlist-sidebar-primary-info-renderer';
  // The videos listed on a playlist page (2025+ lockups, and the older rows).
  const PLAYLIST_PAGE_ROWS = 'ytd-browse[page-subtype="playlist"] #primary :is(yt-lockup-view-model, ytd-playlist-video-renderer)';
  // The red "you got this far" bar on a thumbnail.
  const RESUME_SEL = 'ytd-thumbnail-overlay-resume-playback-renderer, yt-thumbnail-overlay-progress-bar-view-model';
  const COMMENT_SCOPE = 'ytd-comments, #comments';
  const DESCRIPTION_SCOPE = '#description, ytd-text-inline-expander, ytd-structured-description-content-renderer';

  let bridgeMeta = null;
  let navStartedAt = Date.now();
  let lastWatchMeta = null;
  let fallbackTimer = 0;

  const config = () => ({ ...core.settings.player, ...core.settings.display });
  const adShowing = () => !!player() && player().classList.contains('ad-showing');

  const bar = new FakeBar({
    getConfig: config,
    isPaused: adShowing,
    onToggleBar: (show) => Obf.settings.updateFor('youtube', 'player.showBar', show),
  });
  const clock = new TimeInfo({
    getConfig: config,
    isActive: () => core.protecting && !(core.meta && core.meta.isLive) && !adShowing(),
  });

  function player() {
    return document.getElementById('movie_player');
  }

  function currentVideoId() {
    const path = location.pathname;
    if (path === '/watch') return new URLSearchParams(location.search).get('v');
    const m = /^\/(?:embed|live|shorts)\/([\w-]{6,})/.exec(path);
    return m ? m[1] : null;
  }

  function miniplayerActive() {
    const app = document.querySelector('ytd-app');
    return !!(app && app.hasAttribute('miniplayer-is-active'));
  }

  function text(el) {
    return el ? (el.getAttribute('title') || el.textContent || '').trim() : '';
  }

  /** Metadata straight from the page, used if the bridge is slow or blocked. */
  function domMeta(videoId) {
    const root = document.querySelector('ytd-watch-metadata') || document;
    const chanLink = root.querySelector('ytd-channel-name a, #owner a[href^="/@"]');
    const handle = chanLink && /\/(@[^/?#]+)/.exec(chanLink.getAttribute('href') || '');
    return {
      site: 'youtube',
      videoId,
      title: text(root.querySelector('h1')) || document.title.replace(/ - YouTube$/, ''),
      channel: text(chanLink),
      channelHandle: handle ? decodeURIComponent(handle[1]) : undefined,
    };
  }

  function getMeta() {
    const id = currentVideoId();
    if (!id) return miniplayerActive() ? lastWatchMeta : null;
    let meta;
    if (bridgeMeta && bridgeMeta.videoId === id) meta = { site: 'youtube', ...bridgeMeta };
    else if (Date.now() - navStartedAt > 2500) meta = domMeta(id);
    else meta = { site: 'youtube', videoId: id, pending: true };
    if (!meta.pending) lastWatchMeta = meta;
    return meta;
  }

  function onNavigate() {
    navStartedAt = Date.now();
    clearTimeout(fallbackTimer);
    fallbackTimer = setTimeout(() => core.refresh(), 2600);
    core.refresh();
  }

  function mountBar(protect) {
    const p = player();
    const mode = Obf.settings.barMode(core.settings.player);
    const live = core.meta && core.meta.isLive;
    const wantTrack = protect && !live && ['fuzzy', 'decoy'].includes(mode);
    // Always present while protected: they hold the show/hide-bar toggle.
    const wantButtons = protect && !live;

    if (!p) return;
    const video = p.querySelector('video.html5-main-video') || p.querySelector('video');
    bar.setVideo(video);
    bar.setKey((core.meta && core.meta.videoId) || currentVideoId() || '');

    const container = p.querySelector('.ytp-progress-bar-container');
    if (wantTrack && container) {
      if (bar.track.parentElement !== container) container.appendChild(bar.track);
    } else bar.track.remove();

    const left = p.querySelector('.ytp-left-controls');
    if (wantButtons && left) {
      if (bar.buttons.parentElement !== left) left.appendChild(bar.buttons);
    } else bar.buttons.remove();

    bar.render();
    mountClock(p, video, protect && !live);
  }

  /** Our " / Long · Under an hour" goes right after YouTube's (hidden) total. */
  function mountClock(p, video, want) {
    clock.setVideo(video);
    clock.setKey((core.meta && core.meta.videoId) || currentVideoId() || '');
    const host = p.querySelector('.ytp-time-contents') || p.querySelector('.ytp-time-display');
    if (want && host) {
      const dur = host.querySelector('.ytp-time-duration');
      const after = dur && dur.parentElement === host ? dur : host.lastElementChild;
      if (clock.el.previousElementSibling !== after || clock.el.parentElement !== host) {
        if (after) after.after(clock.el);
        else host.appendChild(clock.el);
      }
    } else clock.el.remove();
    clock.render();
  }

  function videoIdFromHref(href) {
    if (!href) return '';
    try {
      const u = new URL(href, location.origin);
      if (u.searchParams.get('v')) return u.searchParams.get('v');
      const m = /^\/(?:shorts|embed|live)\/([\w-]{6,})/.exec(u.pathname);
      return m ? m[1] : '';
    } catch {
      return '';
    }
  }

  function cardVideoId(box) {
    const link =
      box.closest('a[href]') ||
      box.querySelector('a[href]') ||
      (box.closest(ITEM_SELECTOR) || box).querySelector('a[href*="v="], a[href^="/shorts/"]');
    return videoIdFromHref(link && link.getAttribute('href'));
  }

  /** Colour coding on a stand-in badge: { bg, fg }, or null for the plain dark badge. */
  function setTint(badge, color) {
    const tint = color ? `${color.bg}|${color.fg}` : '';
    if ((badge.getAttribute('data-tint') || '') === tint) return;
    if (color) {
      badge.setAttribute('data-tint', tint);
      badge.style.setProperty('background', color.bg);
      badge.style.setProperty('color', color.fg);
    } else {
      badge.removeAttribute('data-tint');
      badge.removeAttribute('style');
    }
  }

  /** The playlist a card links to ("list=…"), or ''. */
  function cardListId(box) {
    const link = box.closest('a[href]') || box.querySelector('a[href*="list="]') ||
      (box.closest(ITEM_SELECTOR) || box).querySelector('a[href*="list="]');
    try {
      return (link && new URL(link.getAttribute('href'), location.origin).searchParams.get('list')) || '';
    } catch {
      return '';
    }
  }

  /**
   * Draws our stand-in badge ("Long", "~20 min", a decoy or tinted clock, "~60 videos") on each
   * thumbnail whose real badge is hidden. The label lives in an attribute and is drawn by CSS,
   * so no text nodes are added (they would look like durations to markDurationLeaves).
   *
   * Each badge also keeps what it was drawn from (data-secs / data-videos, data-exact) and for
   * which video (data-for). YouTube takes the real badge away while the pointer is over some
   * thumbnails (playlist pages swap in "Watch later" and "Add to queue"); ours then carries on
   * from what it kept, for as long as the card still shows the same video.
   */
  function renderBadges(c) {
    const DRAWN = ['rounded', 'vague', 'clock'];
    const live = new Set();
    // Thumbnails follow the site's level, except those from a channel with a level of its own.
    const draw = (box, src) => {
      const item = box.closest('[data-obf-level]');
      // Site off: only videos of channels with custom rules (they always have a level then).
      if (!c.siteOn && !item) return;
      const display = c.displayFor(item && item.dataset.obfLevel);
      const style = c.thumbStyleFor(display);
      let label, tint, kind;
      if (src.videos != null) {
        // Playlists: "62 videos" becomes "~60 videos", "Long playlist" or just "Playlist" by level.
        kind = 'playlist';
        label = AT.playlistCountText(src.videos, style);
        tint = AT.playlistCountColor(src.videos, style, display);
      } else {
        if (!DRAWN.includes(style)) return;
        kind = style;
        label = AT.formatDuration(src.secs, display.thumbnails, display, src.seed);
        // Colour coding: tinted by the same (possibly decoy) length the label describes.
        tint = AT.durationColor(src.secs, display, src.seed);
      }
      if (!label) return;
      live.add(box);
      let badge = box.querySelector(':scope > .obf-badge');
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'obf-badge';
        box.appendChild(badge);
      }
      const attrs = {
        'data-label': label, 'data-style': kind, 'data-for': src.key, 'data-exact': src.exact,
        'data-secs': src.secs != null ? String(src.secs) : null, 'data-videos': src.videos != null ? String(src.videos) : null,
      };
      for (const [name, value] of Object.entries(attrs)) {
        if (value == null || value === '') badge.removeAttribute(name);
        else if (badge.getAttribute(name) !== value) badge.setAttribute(name, value);
      }
      setTint(badge, tint);
      box.setAttribute('data-obf-badged', '');
    };
    if (c.marking) {
      for (const dur of document.querySelectorAll('[data-obf-secs]')) {
        const box = dur.parentElement && dur.parentElement.closest(THUMB_CONTAINERS);
        if (!box || live.has(box)) continue;
        const id = cardVideoId(box);
        const exact = dur.textContent.trim();
        draw(box, { secs: Number(dur.getAttribute('data-obf-secs')), seed: id || exact, key: id, exact });
      }
      for (const real of document.querySelectorAll('[data-obf-videos]')) {
        const box = real.closest(THUMB_CONTAINERS);
        if (!box || live.has(box)) continue;
        const videos = Number(real.getAttribute('data-obf-videos'));
        draw(box, { videos, key: cardListId(box), exact: `${videos} video${videos === 1 ? '' : 's'}` });
      }
      // Real badge gone for a moment (hover): keep ours, recomputed from what it kept.
      for (const badge of document.querySelectorAll('.obf-badge[data-for]')) {
        const box = badge.parentElement;
        if (live.has(box)) continue;
        const videos = badge.hasAttribute('data-videos');
        const key = badge.getAttribute('data-for');
        if (key !== (videos ? cardListId(box) : cardVideoId(box))) continue;
        if (box.querySelector(videos ? '[data-obf-secs]' : '[data-obf-videos]')) continue;
        const exact = badge.getAttribute('data-exact') || '';
        draw(box, videos
          ? { videos: Number(badge.getAttribute('data-videos')), key, exact }
          : { secs: Number(badge.getAttribute('data-secs')), seed: key, key, exact });
      }
    }
    for (const badge of document.querySelectorAll('.obf-badge')) {
      if (live.has(badge.parentElement)) continue;
      badge.parentElement.removeAttribute('data-obf-badged');
      badge.remove();
    }
  }

  /**
   * Playlist cards in search results list their first videos with exact lengths
   * ("Part 1 - The Phantom Pokemon! · 26:03"). YouTube's text is left as it is; CSS draws the
   * line again from data-obf-line, with the length as the card's level shows lengths (a
   * word, a rounded time, a decoy clock) or without it at Blackout.
   */
  const PREVIEW_LINE = 'yt-lockup-view-model .ytContentMetadataViewModelMetadataText a[href*="/watch"]';
  const LINE_LENGTH = /^([\s\S]*?)\s+[·•]\s+(\d{1,2}(?::\d{2}){1,2})\s*$/;
  function maskPreviewLines(c) {
    for (const a of document.querySelectorAll(PREVIEW_LINE)) {
      let line = null;
      const m = c.marking && LINE_LENGTH.exec(a.textContent);
      const item = m && a.closest('[data-obf-item]');
      // Cards not decided yet follow the site's level for the moment.
      const level = item ? item.dataset.obfLevel : undefined;
      const hide = m && (item ? item.dataset.obfItem === 'protect' : c.siteOn) && (c.siteOn || level);
      if (hide) {
        const display = c.displayFor(level);
        const style = c.thumbStyleFor(display);
        if (style !== 'exact') {
          const secs = timestamps.parseClock(m[2]);
          const seed = videoIdFromHref(a.getAttribute('href')) || m[2];
          const label = ['rounded', 'vague', 'clock'].includes(style) ? AT.formatDuration(secs, display.thumbnails, display, seed) : '';
          line = label ? `${m[1]} · ${label}` : m[1];
        }
      }
      if (line == null) {
        a.removeAttribute('data-obf-line');
      } else if (a.getAttribute('data-obf-line') !== line) {
        if (!a.hasAttribute('data-obf-line')) a.style.setProperty('--obf-fs', getComputedStyle(a).fontSize);
        a.setAttribute('data-obf-line', line);
      }
    }
  }

  /**
   * A badge without any digit ("LIVE", "UPCOMING", "PREMIERE", "SHORTS", in any language)
   * can't reveal a length or a playlist count, so it gets data-obf-safe and stays visible.
   * Anything with a digit ("12:34", "86 videos") stays hidden.
   *
   * YouTube recycles card elements, so a LIVE badge node can later get "12:34" written
   * into it. Each safe badge is watched, and any change inside it drops the mark straight
   * away: MutationObserver callbacks run before the next paint, so the new text is never
   * shown. The next scan then decides again.
   */
  const safeWatch = new MutationObserver((records) => {
    for (const r of records) {
      const node = r.target.nodeType === 1 ? r.target : r.target.parentElement;
      const badge = node && (node.matches(BADGE_SEL) ? node : node.closest('[data-obf-safe]'));
      // A wrapper and the badge inside it are both marked; clear both.
      for (let el = badge; el; el = el.parentElement && el.parentElement.closest('[data-obf-safe]')) el.removeAttribute('data-obf-safe');
    }
  });

  function isSafeBadgeText(text) {
    const t = text.replace(/\s+/g, ' ').trim();
    return t.length > 0 && !/\d/.test(t);
  }

  /** "62 videos" → 62 (also "1.2K videos"); null if the text isn't a playlist size. */
  function videoCount(text) {
    if (!timestamps.isVideoCount(text)) return null;
    const m = /(\d[\d,.]*)\s*([KkMm]?)/.exec(text);
    if (!m) return null;
    const k = m[2] ? (/k/i.test(m[2]) ? 1e3 : 1e6) : 1;
    const n = k > 1 ? parseFloat(m[1].replace(',', '.')) * k : Number(m[1].replace(/[,.\s]/g, ''));
    return n > 0 ? Math.round(n) : null;
  }

  function markSafeBadges(c) {
    if (!c.marking) return; // nothing is hidden, nothing to undo
    for (const el of document.querySelectorAll(BADGE_SEL)) {
      // A playlist's size: hidden like the rest, with ours drawn over it (renderBadges).
      const count = videoCount(el.textContent.replace(/\s+/g, ' ').trim());
      if (count == null) el.removeAttribute('data-obf-videos');
      else if (el.getAttribute('data-obf-videos') !== String(count)) el.setAttribute('data-obf-videos', String(count));
      const safe = isSafeBadgeText(el.textContent);
      if (safe === el.hasAttribute('data-obf-safe')) continue;
      if (safe) {
        el.setAttribute('data-obf-safe', '');
        safeWatch.observe(el, { childList: true, subtree: true, characterData: true });
      } else {
        el.removeAttribute('data-obf-safe');
      }
    }
  }

  /** "Remaining time" mode shows "-12:34" in the current-time slot; hide that. */
  function markRemaining(protect) {
    const p = player();
    if (!p) return;
    for (const el of p.querySelectorAll('.ytp-time-current, .ytp-time-display span:not(.obf-time-info, .obf-time-info *)')) {
      const remaining = protect && /^\s*[-−]/.test(el.textContent);
      el.toggleAttribute('data-obf-remaining', remaining);
    }
  }

  /** "3 / 86" → "3 / ?": keeps where you are, hides how many there are. */
  function maskPlaylistPosition(protect) {
    const on = protect && core.settings.leaks.playlistPosition;
    for (const el of document.querySelectorAll(PLAYLIST_POSITION)) {
      const pos = on ? timestamps.parsePosition(el.textContent) : null;
      if (pos == null) {
        el.removeAttribute('data-obf-plpos');
      } else if (el.getAttribute('data-obf-plpos') !== String(pos)) {
        if (!el.hasAttribute('data-obf-plpos')) el.style.setProperty('--obf-fs', getComputedStyle(el).fontSize);
        el.setAttribute('data-obf-plpos', String(pos));
      }
    }
  }

  // "Show the next 3" under a cut-off playlist: more of it, for that playlist, until the page
  // is reloaded (kept only in memory here, so a reload starts over).
  const SHOW_MORE = 3;
  const extraShown = new Map();
  const listId = () => new URLSearchParams(location.search).get('list') || '';
  const extraFor = () => extraShown.get(listId()) || 0;

  /**
   * The "Later videos hidden" note and its button, right after a cut-off list (kind: 'panel'
   * next to the player, 'page' on a playlist page). Shown whether or not more videos exist,
   * so it gives nothing away.
   */
  function laterNote(list, on, kind, above = false) {
    const isNote = (el) => !!el && el.classList.contains('obf-later');
    const here = above ? list.previousElementSibling : list.nextElementSibling;
    const there = above ? list.nextElementSibling : list.previousElementSibling;
    // One left on the other side from before the list's order was known.
    if (isNote(there)) there.remove();
    let note = isNote(here) ? here : null;
    if (!on) {
      if (note) note.remove();
      return;
    }
    if (note) return;
    note = document.createElement('div');
    note.className = 'obf-later';
    note.dataset.kind = kind;
    const text = document.createElement('span');
    text.textContent = 'Later videos hidden by Obfuscator';
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'obf-later-more';
    more.textContent = `Show the next ${SHOW_MORE}`;
    more.title = 'Lists 3 more videos of this playlist until you reload the page';
    more.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      extraShown.set(listId(), extraFor() + SHOW_MORE);
      core.scan();
    });
    note.append(text, more);
    if (above) list.before(note);
    else list.after(note);
  }

  /**
   * Some playlists run last part first ("Part 13, Part 12, …"). Then the later parts are the
   * ones above, and the note goes on top. Decided from part numbers in the titles, else from
   * upload ages (timestamps.isNewestFirst).
   */
  function newestFirst(rows, titleOf) {
    return timestamps.isNewestFirst(rows.map((row) => ({ title: titleOf(row), text: row.textContent })));
  }

  /**
   * The panel loads the whole playlist, so scrolling down shows how many parts are
   * left (and the last one's title is often "… FINALE"). List only the next N. In a playlist
   * that runs last part first, the later parts are above the current one, so those go.
   */
  function truncatePlaylist(protect) {
    const limit = core.settings.leaks.playlistUpcoming;
    const on = protect && limit >= 0;
    for (const panel of document.querySelectorAll('ytd-playlist-panel-renderer')) {
      const list = panel.querySelector('#items');
      const items = [...panel.querySelectorAll('#items > ytd-playlist-panel-video-renderer, #items > ytd-continuation-item-renderer')];
      const videos = items.filter((it) => it.matches('ytd-playlist-panel-video-renderer'));
      const reversed = on && newestFirst(videos, (it) => text(it.querySelector('#video-title')) || it.textContent);
      if (list) laterNote(list, on && items.length > 0, 'panel', reversed);
      if (!items.length) continue;
      let current = items.findIndex((it) => it.hasAttribute('selected'));
      if (current < 0) current = Math.max(0, (Number(new URLSearchParams(location.search).get('index')) || 1) - 1);
      const reach = limit + extraFor();
      items.forEach((it, i) => it.toggleAttribute('data-obf-later', on && (reversed ? i < current - reach : i > current + reach)));
    }
  }

  /** "86 videos" on playlist pages. */
  function markPlaylistCounts(on) {
    for (const scope of document.querySelectorAll(PLAYLIST_COUNT_SCOPE)) {
      for (const el of scope.querySelectorAll('span, yt-formatted-string')) {
        const hit = on && timestamps.isVideoCount(el.textContent) && !el.parentElement.closest('[data-obf-count]');
        el.toggleAttribute('data-obf-count', hit);
      }
    }
  }

  /**
   * How much of a row's video was watched (0–100), from YouTube's red resume bar.
   * Remembered per video: YouTube removes the bar (with the time badge) while a row is
   * hovered, and forgetting it then would move "where you are", change which rows are
   * listed, reflow the page under the pointer, hover another row, and so on, flickering.
   */
  const watchedSeen = new Map();
  function watchedPercent(row) {
    const id = videoIdFromHref((row.querySelector('a[href*="v="]') || {}).getAttribute?.('href'));
    const bar = row.querySelector(RESUME_SEL);
    let best = 0;
    if (bar) {
      for (const el of [bar, ...bar.querySelectorAll('[style*="width"]')]) {
        const m = /width:\s*([\d.]+)%/.exec(el.getAttribute('style') || '');
        if (m) best = Math.max(best, Number(m[1]));
      }
      if (!best && !row.matches(':hover')) best = 1; // a bar we can't measure still means "started"
    }
    if (!id) return best;
    best = Math.max(best, watchedSeen.get(id) || 0);
    if (best) watchedSeen.set(id, best);
    return best;
  }

  /**
   * A playlist page is treated as one series, like the list next to the player:
   *  - Its level is its channel's when every video comes from one channel with a rule of
   *    its own (a "Never hide" channel shows it all), else the site's. With the site off,
   *    only such a channel's playlist is shaped.
   *  - "86 videos" in the header is hidden (Playlist length switch).
   *  - The list stops a few videos after where you are, so scrolling can't show how many
   *    parts are left or the last one's title ("… FINALE"). Where you are is the first video
   *    after the last one you've finished (from the red resume bars), or part 1. A playlist
   *    that runs last part first is walked from the bottom, with the note on top. "Show the
   *    next 3" in the note lists more until the page is reloaded.
   *  - Badges on each row follow the level as everywhere else (renderBadges).
   */
  function shapePlaylistPage(c) {
    const rows = [...document.querySelectorAll(PLAYLIST_PAGE_ROWS)];
    let s = null;
    if (c.marking) {
      const marked = rows.filter((r) => r.dataset.obfItem);
      const levels = new Set(marked.map((r) => r.dataset.obfLevel || ''));
      if (!marked.length || !marked.every((r) => r.dataset.obfItem === 'reveal')) {
        const level = levels.size === 1 ? [...levels][0] : '';
        // With the site off, only a playlist all from one channel with custom rules is shaped.
        s = level ? Obf.presets.apply(c.siteSettings, level) : c.siteOn ? c.siteSettings : null;
      }
    }
    markPlaylistCounts(!!s && s.leaks.playlistPosition);

    const limit = s ? s.leaks.playlistUpcoming : -1;
    const list = rows.length ? rows[0].closest('#contents') || rows[0].parentElement : null;
    const on = limit >= 0 && !!list;
    // Walk the series from part 1, wherever that is in the list.
    const reversed = on && newestFirst(rows, (row) => text(row.querySelector(TITLE_SEL)));
    const order = reversed ? [...rows].reverse() : rows;
    let next = 0;
    order.forEach((row, i) => {
      const watched = watchedPercent(row);
      if (watched) next = watched >= 90 ? i + 1 : i;
    });
    order.forEach((row, i) => {
      // Hide the row's wrapper (each sits in its own <div>), so no gap is left.
      let item = row;
      while (list && item.parentElement && item.parentElement !== list) item = item.parentElement;
      item.toggleAttribute('data-obf-later', on && i > next + limit + extraFor());
    });
    for (const el of document.querySelectorAll('[data-obf-pl-list]')) if (el !== list || !on) el.removeAttribute('data-obf-pl-list');
    for (const note of document.querySelectorAll('.obf-later[data-kind="page"]')) {
      if (!on || (note.previousElementSibling !== list && note.nextElementSibling !== list)) note.remove();
    }
    if (on) {
      list.setAttribute('data-obf-pl-list', '');
      laterNote(list, true, 'page', reversed);
    }
  }

  /** "@handle" or "UC…" id from a channel link on a card, or undefined. */
  function channelLink(el, re) {
    for (const a of el.querySelectorAll('a[href]')) {
      const m = re.exec(a.getAttribute('href') || '');
      if (m) return decodeURIComponent(m[1]);
    }
    return undefined;
  }
  const HANDLE_HREF = /^(?:https:\/\/www\.youtube\.com)?\/(@[^/?#]+)/;
  const ID_HREF = /^(?:https:\/\/www\.youtube\.com)?\/channel\/(UC[\w-]{10,})/;

  /** The channel whose page this is (/@handle, /channel/UC…), or null on other pages. */
  let pageChannelCache = { href: '', value: null };
  function pageChannel() {
    if (pageChannelCache.href === location.href && pageChannelCache.value && pageChannelCache.value.named) return pageChannelCache.value;
    const handle = HANDLE_HREF.exec(location.pathname);
    const id = ID_HREF.exec(location.pathname);
    let value = null;
    if (handle || id) {
      const header = document.querySelector('yt-page-header-view-model, ytd-c4-tabbed-header-renderer, #page-header');
      const name = header ? text(header.querySelector('h1, #channel-name #text')).split('\n')[0].trim() : '';
      const img = header && header.querySelector('yt-avatar-shape img, #avatar img, img');
      value = {
        channel: name || (handle ? decodeURIComponent(handle[1]) : ''),
        channelHandle: handle ? decodeURIComponent(handle[1]) : undefined,
        channelId: id ? id[1] : undefined,
        avatar: img && img.src,
        named: !!name,
      };
    }
    pageChannelCache = { href: location.href, value };
    return value;
  }

  function extractItem(el) {
    const meta = {
      title: text(el.querySelector(TITLE_SEL)),
      channel: text(el.querySelector(CHANNEL_SEL)),
      channelHandle: channelLink(el, HANDLE_HREF),
      channelId: channelLink(el, ID_HREF),
    };
    // Cards on a channel's own page don't name it.
    if (!meta.channel && !meta.channelHandle && !meta.channelId) {
      const page = pageChannel();
      if (page) Object.assign(meta, { channel: page.channel, channelHandle: page.channelHandle, channelId: page.channelId });
    }
    return meta;
  }

  const AVATAR_SEL = '#avatar img, yt-avatar-shape img, img.yt-spec-avatar-shape__image, img[src*="yt3.ggpht"], img[src*="yt3.googleusercontent"]';
  const https = (url) => (typeof url === 'string' && url.startsWith('https://') ? url : undefined);

  /**
   * Channels whose videos are on screen, top to bottom, for the popup. Only on pages that list
   * many videos (home, search, subscriptions, channel and playlist pages): null on a video
   * page, where the popup shows that video instead.
   */
  function visibleChannels() {
    if (currentVideoId()) return null;
    const h = window.innerHeight;
    const w = window.innerWidth;
    const found = []; // in the order first seen
    const byAlias = new Map(); // id, handle and name → the channel, so cards that name it differently merge
    const add = (meta, avatar, top, left) => {
      const norm = Obf.rules.norm;
      const aliases = [meta.channelId && 'id:' + meta.channelId, meta.channelHandle && 'n:' + norm(meta.channelHandle), meta.channel && 'n:' + norm(meta.channel)].filter(Boolean);
      if (!aliases.length) return;
      let ch = aliases.map((a) => byAlias.get(a)).find(Boolean);
      if (ch) {
        ch.videos++;
        ch.avatar = ch.avatar || https(avatar);
        ch.handle = ch.handle || meta.channelHandle;
        ch.id = ch.id || meta.channelId;
      } else {
        // Keyed by name where there is one: the same on every card, so the popup's row stays put.
        const key = aliases[aliases.length - 1];
        ch = { key, name: meta.channel || meta.channelHandle || meta.channelId, handle: meta.channelHandle, id: meta.channelId, avatar: https(avatar), videos: 1, top, left };
        found.push(ch);
      }
      for (const a of aliases) byAlias.set(a, ch);
    };
    // On a channel's page, that channel comes first.
    const page = pageChannel();
    if (page) add(page, page.avatar, -Infinity, 0);
    for (const el of document.querySelectorAll(ITEM_SELECTOR)) {
      if (el.querySelector(ITEM_SELECTOR)) continue; // the innermost card only, so nothing counts twice
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom <= 0 || r.top >= h || r.right <= 0 || r.left >= w) continue;
      const img = el.querySelector(AVATAR_SEL);
      add(extractItem(el), img && img.src, r.top, r.left);
    }
    const list = found.sort((a, b) => a.top - b.top || a.left - b.left);
    return list.map(({ top, left, ...ch }) => (page && ch.key === list[0].key ? { ...ch, videos: ch.videos - 1 } : ch));
  }

  const adapter = {
    site: 'youtube',

    init() {
      document.addEventListener('yt-navigate-finish', onNavigate);
      window.addEventListener('popstate', onNavigate);
    },

    onBridge(msg) {
      if (msg.type !== 'meta' || !msg.meta) return;
      const changed = JSON.stringify(msg.meta) !== JSON.stringify(bridgeMeta);
      bridgeMeta = msg.meta;
      if (changed) core.refresh();
    },

    getMeta,
    visibleChannels,

    // YouTube's thumbnail images carry no length (the badge is drawn on top), so they're safe to show.
    pictures(meta) {
      const avatar = document.querySelector('ytd-watch-metadata #owner #avatar img, ytd-video-owner-renderer #avatar img');
      return {
        thumbnail: /^[\w-]{11}$/.test(meta.videoId || '') ? `https://i.ytimg.com/vi/${meta.videoId}/mqdefault.jpg` : null,
        avatar: (avatar && avatar.src) || meta.channelAvatar,
      };
    },

    flags(c, protect) {
      // Live streams have no fixed end, so leave their bar alone.
      if (protect && c.meta && c.meta.isLive) {
        return {
          'obf-bar-fuzzy': false, 'obf-bar-decoy': false, 'obf-bar-hidden': false,
          'obf-bar-native': true, 'obf-hide-total': false,
        };
      }
      return {};
    },

    apply(c, protect) {
      mountBar(protect);
    },

    onDomChange(c) {
      // The player (or its controls) can be rebuilt; keep our elements attached.
      if (c.protecting) mountBar(true);
      if (currentVideoId() && core.meta && core.meta.pending) core.refresh();
    },

    scan(c) {
      const s = c.settings;
      c.markItems(ITEM_SELECTOR, extractItem);
      c.markDurationLeaves(THUMB_CONTAINERS);
      markSafeBadges(c);
      renderBadges(c);
      maskPreviewLines(c);
      if (location.pathname === '/playlist') shapePlaylistPage(c);
      if (currentVideoId() || miniplayerActive()) {
        const protect = c.protecting;
        maskPlaylistPosition(protect);
        truncatePlaylist(protect);
        c.markTimestampLinks(COMMENT_SCOPE, protect && s.leaks.commentTimestamps);
        c.markTimestampLinks(DESCRIPTION_SCOPE, protect && s.leaks.descriptionTimestamps);
        markRemaining(protect);
      }
    },
  };

  core.run(adapter);
})();
