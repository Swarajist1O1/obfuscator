/*
 * A series' size, on streaming sites (Netflix, Prime Video): how many seasons it has, and
 * how far its episode list runs (down to the finale), give away how much story is left.
 * Two leak switches, shared with YouTube's playlists:
 *   leaks.playlistPosition  "5 Seasons" → "? Seasons", "(8 Episodes)" dropped, and the
 *                           season picker lists no season after the one you're on
 *   leaks.playlistUpcoming  the episode list stops this many episodes after where you are
 * Both follow the series' level (its card's or modal's, or its episodes'), like everything
 * else. A note under a cut-short list says so, with "Show the next 3" and "Show the next
 * season"; what those list stays for the tab (sessionStorage), since a site may load each
 * season as a page of its own.
 *
 * Obf.Series({ ... }) takes where things are on the site and returns { shape(core), scanned }:
 *   countScopes   where counts are written ("5 Seasons", "8 episodes")
 *   episodes      an episode in a list
 *   seasonScopes  where a season picker is (a <select>, a dropdown of "Season N" entries, or a
 *                 row of tabs)
 *   seasonItems   what a picker's entries are, if not the usual menu items (Hotstar's tabs)
 *   selectedIndex(items, scope)  which entry is picked, if the site marks it in its own way
 *                 (-1: work it out as usual)
 *   newestFirst(eps)  true for a list running from the latest episode back (a daily show):
 *                 it isn't cut short, there's no "after where you are" to hide
 *   rangeScopes   where a long season's range picker is ("Episodes 1-24", "Episodes 25-48", …)
 *   player        the player (inside it, the playing title's settings apply)
 *   container     a card or modal that is itself a title, holding a series (its level applies)
 *   key(el)       which series an element belongs to (state is kept per series)
 *   watched(ep)   how much of an episode was watched, 0–100 (default: a progress bar's width)
 *   expander(list)  the site's "more episodes" arrow under a list: { box, button } or null
 *   noteSection   the list's section: the note goes under its child holding the list
 *   onScan(el)    lists (season menus) to mark as looked at, for pre-scan CSS
 */
(function (root) {
  const Obf = (root.Obf = root.Obf || {});
  const T = () => Obf.timestamps;
  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  // What an entry says, without its icons' names (Prime Video's "Store Filled" before "Season 1").
  const NOT_TEXT = 'svg, style, script';
  function label(el) {
    if (!el || !el.querySelector(NOT_TEXT)) return text(el);
    const copy = el.cloneNode(true);
    for (const e of copy.querySelectorAll(NOT_TEXT)) e.remove();
    return text(copy);
  }

  const SEASON_NAME = /^(?:season|part|volume|series|collection|book)\s+\d+\b/i;
  const SEASON_ITEMS = '[role="menuitem"], [role="menuitemradio"], [role="option"], [data-uia*="menu-item"], li';
  const SHOW_MORE = 3;
  const REVEAL_WINDOW = 4000;

  /** How much of an episode was watched (0–100), from its progress bar. */
  function progressWidth(item) {
    let best = 0;
    for (const el of item.querySelectorAll('[class*="progress"] [style*="width"], [class*="progress"][style*="width"], [data-testid*="progress"] [style*="width"]')) {
      const m = /width:\s*([\d.]+)%/.exec(el.getAttribute('style') || '');
      if (m) best = Math.max(best, Number(m[1]));
    }
    return best;
  }

  Obf.Series = function Series(cfg) {
    const watched = cfg.watched || progressWidth;
    const inPlayer = (el) => !!cfg.player && !!el.closest(cfg.player);

    // ---------------------------------------------------------------- state
    // Per series: "Show the next …" presses, the furthest season picked (going back to
    // season 1 doesn't hide season 3 again), and where the list stopped (for the animation).
    const states = new Map();
    const STORE = 'obf-series:';
    function state(key) {
      if (!states.has(key)) {
        let saved = {};
        try {
          saved = JSON.parse(sessionStorage.getItem(STORE + key) || '{}') || {};
        } catch (e) {
          saved = {};
        }
        states.set(key, {
          episodes: saved.episodes || 0, seasons: saved.seasons || 0, furthest: saved.furthest || 0,
          reach: 0, rendered: 0, revealAbove: Infinity, revealAt: 0,
        });
      }
      return states.get(key);
    }
    function save(key) {
      const s = states.get(key);
      try {
        sessionStorage.setItem(STORE + key, JSON.stringify({ episodes: s.episodes, seasons: s.seasons, furthest: s.furthest }));
      } catch (e) {
        /* storage off: kept in memory only */
      }
    }

    /** The settings a series is shaped by (null: shown as the site draws it). */
    function settingsFor(c, el, cache) {
      if (inPlayer(el)) return c.protecting ? c.settings : null;
      if (!c.marking) return null;
      const box = cfg.container && el.closest(cfg.container);
      const marks = box && box.dataset.obfItem ? [box] : [...document.querySelectorAll(cfg.episodes)].filter((e) => e.dataset.obfItem);
      if (marks.length && marks.every((m) => m.dataset.obfItem === 'reveal')) return null;
      const levels = new Set(marks.map((m) => m.dataset.obfLevel || ''));
      const level = levels.size === 1 ? [...levels][0] : '';
      if (!level) return c.siteOn ? c.siteSettings : null;
      if (!cache.has(level)) cache.set(level, Obf.presets.apply(c.siteSettings, level));
      return cache.get(level);
    }

    // ---------------------------------------------------------------- counts
    /** "5 Seasons" → "? Seasons", "Season 1 (8 Episodes)" → "Season 1" (drawn by CSS). */
    function maskCounts(c, cache) {
      const live = new Set();
      for (const scope of document.querySelectorAll(cfg.countScopes)) {
        const s = settingsFor(c, scope, cache);
        if (!s || !s.leaks.playlistPosition) continue;
        const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
          acceptNode: (n) => (/\d/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
        });
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const el = n.parentElement;
          if (!el || el.childElementCount || el.matches('option, script, style') || live.has(el)) continue;
          const label = T().maskSeriesCount(el.textContent);
          if (label == null) continue;
          live.add(el);
          if (el.getAttribute('data-obf-ser-count') === label) continue;
          if (!el.hasAttribute('data-obf-ser-count')) el.style.setProperty('--obf-fs', getComputedStyle(el).fontSize);
          el.setAttribute('data-obf-ser-count', label);
        }
        // A screen reader's label says it too ("2 seasons", "Episode range selector,
        // Episode 1-24 are selected"), on the text or on a control without any.
        for (const el of [scope, ...scope.querySelectorAll('[aria-label]')]) {
          // Ours still there, or the site's own (new) label.
          const now = el.getAttribute('aria-label');
          const kept = el.dataset.obfAria;
          const aria = kept && now === T().maskSeriesCount(kept) ? kept : now;
          const masked = aria && T().maskSeriesCount(aria);
          if (masked == null) continue;
          live.add(el);
          if (el.dataset.obfAria !== aria) el.dataset.obfAria = aria;
          if (el.getAttribute('aria-label') !== masked) el.setAttribute('aria-label', masked);
        }
      }
      for (const el of document.querySelectorAll('[data-obf-ser-count], [data-obf-aria]')) {
        if (live.has(el)) continue;
        el.removeAttribute('data-obf-ser-count');
        if (el.dataset.obfAria) {
          el.setAttribute('aria-label', el.dataset.obfAria);
          delete el.dataset.obfAria;
        }
      }
    }

    // ---------------------------------------------------------------- seasons and ranges
    const seasonNumber = (el) => {
      const m = /\d+/.exec(T().maskSeriesCount(label(el)) ?? label(el));
      return m ? Number(m[0]) : null;
    };
    // An entry linking to the page you're on (each season a page of its own).
    const isHere = (el) => {
      const a = el.matches('a[href]') ? el : el.querySelector('a[href]');
      if (!a) return false;
      try {
        return new URL(a.href, location.href).pathname === location.pathname;
      } catch (e) {
        return false;
      }
    };

    // Two kinds of picker: a series' seasons, and the ranges a long season is split into
    // (Prime Video: "Episodes 1-24", "Episodes 25-48", …, the last ending at its last episode).
    const KINDS = {
      season: {
        scopes: () => cfg.seasonScopes,
        named: (el) => SEASON_NAME.test(T().maskSeriesCount(label(el)) ?? label(el)),
        selects: true,
        on: (s) => !!s.leaks.playlistPosition,
        key: (scope) => cfg.key(scope),
        note: ['Later seasons (if any) hidden by Obfuscator', 'Show the next season', 'Lists one more season until you close the tab'],
      },
      range: {
        scopes: () => cfg.rangeScopes,
        named: (el) => T().isEpisodeRange(label(el)),
        selects: false,
        on: (s) => s.leaks.playlistUpcoming >= 0,
        // Per season: each has its own ranges.
        key: (scope) => cfg.key(scope) + '|range|' + location.pathname,
        note: ['Later episodes (if any) hidden by Obfuscator', 'Show the next range', 'Lists one more range of episodes until you close the tab'],
      },
    };

    /**
     * The pickers on the page: { kind, scope, items, selected, list } where items are the
     * seasons (or ranges) in order (<option>s, or a dropdown's entries), selected is the
     * index of the one picked (-1 if unknown) and list holds the dropdown's entries.
     */
    function pickers() {
      const out = [];
      for (const [kind, k] of Object.entries(KINDS)) {
        const scopes = k.scopes();
        if (!scopes) continue;
        for (const scope of document.querySelectorAll(scopes)) {
          if (scope.parentElement && scope.parentElement.closest(scopes)) continue;
          if (k.selects) {
            for (const select of scope.querySelectorAll('select')) {
              const items = [...select.options].filter((o) => !o.classList.contains('obf-picker-note'));
              if (items.length > 1) out.push({ kind, scope, items, selected: items.indexOf(select.selectedOptions[0]), list: select });
            }
          }
          // A dropdown: entries named "Season 2", "Part 3", … grouped by their list.
          const groups = new Map();
          const itemSel = (kind === 'season' && cfg.seasonItems) || SEASON_ITEMS;
          for (const el of scope.querySelectorAll(itemSel)) {
            if (el.matches('option') || el.closest('.obf-picker-note') || !k.named(el)) continue;
            const outer = el.parentElement.closest(itemSel);
            if (outer && scope.contains(outer) && k.named(outer)) continue;
            const g = groups.get(el.parentElement) || [];
            g.push(el);
            groups.set(el.parentElement, g);
          }
          const toggle = [...scope.querySelectorAll('[aria-haspopup], [data-uia="dropdown-toggle"], label')].find(k.named);
          const picked = toggle ? seasonNumber(toggle) : null;
          for (const [list, items] of groups) {
            if (items.length < 2) continue;
            let selected = cfg.selectedIndex ? cfg.selectedIndex(items, scope) : -1;
            if (selected < 0) selected = items.findIndex((el) =>
              el.matches('[aria-selected="true"], [aria-checked="true"], [aria-current]:not([aria-current="false"]), .selected, .active'));
            if (selected < 0) selected = items.findIndex(isHere);
            if (selected < 0 && picked != null) selected = items.findIndex((el) => seasonNumber(el) === picked);
            out.push({ kind, scope, items, selected, list });
          }
          // The dropdown closed: only its button says which season is picked.
          if (kind === 'season' && !groups.size && picked != null && toggle) out.push({ kind, scope, items: [], selected: picked - 1, list: null });
        }
      }
      return out;
    }

    /**
     * Seasons (and ranges) after the one you're on, or the furthest you've picked, aren't
     * listed. A note at the end of the dropdown says so, with a button to list one more.
     */
    function limitPickers(c, cache, all) {
      const live = new Set();
      const notes = new Set();
      for (const { kind, scope, items, selected, list } of all) {
        const k = KINDS[kind];
        const s = settingsFor(c, scope, cache);
        const key = k.key(scope);
        const st = state(key);
        if (selected > st.furthest) {
          st.furthest = selected;
          save(key);
        }
        if (!s || !k.on(s)) continue;
        const reach = st.furthest + st.seasons;
        items.forEach((el, i) => {
          if (i > reach) live.add(el);
          else if (el.hasAttribute('data-obf-ser-season') && Date.now() - (st.pickAt || 0) < REVEAL_WINDOW) animateIn(el, 0);
        });
        if (list && items.length) notes.add(pickerNote(list, items, key, st, k.note));
      }
      for (const el of document.querySelectorAll('[data-obf-ser-season]')) if (!live.has(el)) el.removeAttribute('data-obf-ser-season');
      for (const el of live) if (!el.hasAttribute('data-obf-ser-season')) el.setAttribute('data-obf-ser-season', '');
      for (const note of document.querySelectorAll('.obf-picker-note')) if (!notes.has(note)) note.remove();
    }

    /**
     * "Later seasons (if any) hidden by Obfuscator", the dropdown's last entry: whether or not
     * there are more, so it gives nothing away. In a <select>, an entry that can't be picked.
     */
    function pickerNote(list, items, key, st, [text, more, title]) {
      if (list.matches('select')) {
        let opt = [...list.options].find((o) => o.classList.contains('obf-picker-note'));
        if (!opt) {
          opt = Object.assign(document.createElement('option'), { className: 'obf-picker-note', disabled: true, textContent: text });
          opt.value = '';
          list.append(opt);
        } else if (opt !== list.lastElementChild) list.append(opt);
        return opt;
      }
      let note = [...list.children].find((el) => el.classList.contains('obf-picker-note'));
      if (!note) {
        // Shaped like the site's entries: the same element, and the classes every entry's
        // inner element has in common (not the one marking the picked entry).
        const like = items[items.length - 1];
        // Not a button or link (a tab row's entries): the note holds a button of its own.
        note = document.createElement(like.matches('button, a') ? 'div' : like.tagName);
        note.className = 'obf-picker-note';
        note.setAttribute('role', 'none');
        const inner = items.map((el) => el.firstElementChild);
        const body = document.createElement('div');
        if (inner.every(Boolean)) {
          const common = [...inner[0].classList].filter((cl) => inner.every((el) => el.classList.contains(cl)));
          body.className = common.join(' ');
        }
        body.classList.add('obf-picker-note-body');
        // The site may space its entries by their place in the list rather than a class.
        const cs = inner[0] && getComputedStyle(inner[0]);
        if (cs) body.style.padding = cs.padding;
        const span = Object.assign(document.createElement('span'), { textContent: text });
        const b = Object.assign(document.createElement('button'), { type: 'button', className: 'obf-series-more', textContent: more, title });
        // The site's dropdown shouldn't take this click as picking an entry (or close).
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) b.addEventListener(type, (e) => e.stopPropagation());
        b.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          st.seasons += 1;
          st.pickAt = Date.now();
          save(key);
          Obf.core.scan();
        });
        body.append(span, b);
        note.append(body);
        // Clicks on the note's text are not a pick either.
        note.addEventListener('click', (e) => e.stopPropagation());
      }
      if (note !== list.lastElementChild) list.append(note);
      return note;
    }

    // ---------------------------------------------------------------- episodes
    /** The element holding all of a list's episodes, and each episode's row in it. */
    function episodeLists() {
      // Each episode may sit in a wrapper of its own (Prime Video's do): the list is the
      // first element up from it holding more than it, and its row the child of that.
      const lists = new Map();
      for (const ep of document.querySelectorAll(cfg.episodes)) {
        let row = ep;
        while (row.parentElement && row.parentElement !== document.body && row.parentElement.childElementCount === 1) row = row.parentElement;
        const list = row.parentElement;
        if (!list) continue;
        const g = lists.get(list) || { eps: [], rows: [] };
        g.eps.push(ep);
        g.rows.push(row);
        lists.set(list, g);
      }
      return [...lists].map(([list, { eps, rows }]) => ({ list, eps, rows }));
    }

    const isExpanded = ({ box, button }) =>
      box.classList.contains('expanded') ||
      (!!button && (button.getAttribute('aria-expanded') === 'true' || /collapse/i.test(button.getAttribute('aria-label') || '')));

    /**
     * The episode list runs only this many episodes past where you are: the first one you
     * haven't finished, or episode 1. A note after it says so, with buttons to list more
     * (and, with the season count hidden, the next season).
     */
    function limitEpisodes(c, cache, pickers) {
      const withSeasons = new Set(pickers.filter((p) => p.kind === 'season').map((p) => cfg.key(p.scope)));
      const notes = new Set();
      const hidden = new Set();
      const expanders = new Set();
      for (const { list, eps, rows } of episodeLists()) {
        const s = settingsFor(c, list, cache);
        if (!s) continue;
        const key = cfg.key(list);
        const st = state(key);
        const limit = s.leaks.playlistUpcoming;
        const episodesOn = limit >= 0 && !(cfg.newestFirst && cfg.newestFirst(eps));
        const seasonsOn = !!s.leaks.playlistPosition && withSeasons.has(key);
        if (episodesOn) {
          let next = 0;
          eps.forEach((ep, i) => {
            const w = watched(ep);
            if (w) next = w >= 90 ? i + 1 : i;
          });
          const reach = next + limit + st.episodes;
          st.reach = reach;
          st.rendered = rows.length;
          rows.forEach((row, i) => {
            if (i > reach) hidden.add(row);
            else reveal(row, st, i);
          });
          // The site's "more episodes" arrow: pointless, and a hint that there are more,
          // while we're still cutting the episodes it shows short.
          const ex = cfg.expander && cfg.expander(list);
          if (ex && rows.length > reach + 1 && !isExpanded(ex)) expanders.add(ex.box);
        }
        if (episodesOn || seasonsOn) notes.add(laterNote(list, key, st, episodesOn, seasonsOn));
      }
      for (const el of document.querySelectorAll('[data-obf-ser-later]')) if (!hidden.has(el)) el.removeAttribute('data-obf-ser-later');
      for (const el of hidden) if (!el.hasAttribute('data-obf-ser-later')) el.setAttribute('data-obf-ser-later', '');
      for (const el of document.querySelectorAll('[data-obf-ser-expander]')) {
        if (expanders.has(el)) continue;
        el.removeAttribute('data-obf-ser-expander');
        animateIn(el, 0);
      }
      for (const el of expanders) if (!el.hasAttribute('data-obf-ser-expander')) el.setAttribute('data-obf-ser-expander', '');
      for (const note of document.querySelectorAll('.obf-series-note')) if (!notes.has(note)) note.remove();
    }

    // Episodes listed by "Show the next 3" slide open one after another. Only those: not
    // the list as the site first draws it, nor everything when the level changes.
    const revealed = new WeakSet();
    function reveal(row, st, i) {
      if (!(Date.now() - st.revealAt < REVEAL_WINDOW) || i <= st.revealAbove || revealed.has(row)) return;
      revealed.add(row);
      animateIn(row, Math.max(0, i - st.revealAbove - 1) * 80);
    }
    function animateIn(el, delay) {
      el.style.setProperty('--obf-delay', delay + 'ms');
      el.setAttribute('data-obf-revealing', '');
      const done = () => el.removeAttribute('data-obf-revealing');
      el.addEventListener('animationend', (e) => e.target === el && done());
      setTimeout(done, delay + 1000);
    }

    /**
     * "Later episodes hidden by Obfuscator", after the list, with "Show the next 3" and
     * "Show the next season". Shown whether or not there are more, so it gives nothing away.
     */
    function laterNote(list, key, st, episodes, seasons) {
      // A list in a sideways row (a fade over its end): the note goes under the whole row.
      let anchor = list;
      const section = cfg.noteSection && list.closest(cfg.noteSection);
      while (section && anchor.parentElement && anchor.parentElement !== section) anchor = anchor.parentElement;
      let note = anchor.nextElementSibling;
      if (!note || !note.classList.contains('obf-series-note')) {
        note = document.createElement('div');
        note.className = 'obf-series-note';
        anchor.after(note);
      }
      note.obfList = list; // the site may draw the list anew; the buttons use the latest
      const want = `${episodes}|${seasons}`;
      if (note.dataset.kind === want) return note;
      note.dataset.kind = want;
      note.textContent = '';
      const label = document.createElement('span');
      label.textContent = episodes && seasons ? 'Later episodes and seasons hidden by Obfuscator'
        : episodes ? 'Later episodes hidden by Obfuscator' : 'Later seasons hidden by Obfuscator';
      note.append(label);
      const button = (textContent, title, field, step) => {
        const b = Object.assign(document.createElement('button'), { type: 'button', className: 'obf-series-more', textContent, title });
        b.dataset.more = field;
        b.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (field === 'episodes') {
            st.revealAbove = st.reach;
            st.revealAt = Date.now();
          }
          st[field] += step;
          save(key);
          Obf.core.scan();
          // Past what the site lists at first: open its full list (the extra ones slide in
          // as it draws them; those past the new limit stay hidden).
          const ex = field === 'episodes' && cfg.expander && note.obfList && note.obfList.isConnected && cfg.expander(note.obfList);
          if (ex && ex.button && !isExpanded(ex) && st.reach >= st.rendered) ex.button.click();
        });
        note.append(b);
      };
      if (episodes) button(`Show the next ${SHOW_MORE}`, `Lists ${SHOW_MORE} more episodes until you close the tab`, 'episodes', SHOW_MORE);
      if (seasons) button('Show the next season', 'Lists one more season in the season picker until you close the tab', 'seasons', 1);
      return note;
    }

    return {
      progressWidth,
      shape(c) {
        const cache = new Map();
        const all = pickers();
        maskCounts(c, cache);
        limitPickers(c, cache, all);
        limitEpisodes(c, cache, all);
      },
    };
  };
})(globalThis);
