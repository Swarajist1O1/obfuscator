/*
 * Site-independent runtime shared by every adapter.
 *
 * It owns the settings, the per-page protect/reveal decision, and the CSS flags on
 * <html> that the stylesheets key off:
 *   obf-pending        settings not loaded yet → hide everything (no flash of durations)
 *   obf-on             extension + this site enabled
 *   obf-own            this site is off, but some channels have custom rules: only their
 *                      videos are hidden (cards marked data-obf-item="protect")
 *   obf-thumbs         hide real duration badges on thumbnails/cards (per-item reveal allowed)
 *   obf-thumb-sub      …and show an abstract/decoy badge in their place (adapter renders it)
 *   obf-hide-total     hide the player's real total length (protected; not for a real clock)
 *   obf-protect        the video on this page is protected
 *   obf-p-<leak>       one per enabled leak (chapters, heatmap, …), only while protected
 *   obf-bar-<mode>     fuzzy (padded) | decoy | native | hidden (bar switched off), while protected
 */
(function () {
  const Obf = (globalThis.Obf = globalThis.Obf || {});
  if (Obf.core) return; // injected twice (e.g. extension reload): keep the first

  const { settings: S, rules, timestamps } = Obf;
  const html = document.documentElement;
  html.classList.add('obf-pending');

  // Thumbnail styles that replace the real badge with one of ours.
  const SUBSTITUTE = ['rounded', 'vague', 'clock'];
  const kebab = (s) => s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

  /** Colour coding on a stand-in badge: { bg, fg }, or null for the site's plain badge. */
  function setTint(el, color) {
    const tint = color ? `${color.bg}|${color.fg}` : '';
    if ((el.getAttribute('data-tint') || '') === tint) return;
    if (color) {
      el.setAttribute('data-tint', tint);
      el.style.setProperty('background', color.bg, 'important');
      el.style.setProperty('color', color.fg, 'important');
    } else {
      el.removeAttribute('data-tint');
      el.style.removeProperty('background');
      el.style.removeProperty('color');
    }
  }

  /**
   * Development only: dev/reloader.js refreshes open tabs after a code change, and a
   * refreshed video page starts playing by itself. If this tab was one of those, keep its
   * video paused for a few seconds, then let the reloader unmute the tab. In a packaged
   * build there's no reloader, nothing answers, and this does nothing.
   */
  function devQuiet() {
    let answer;
    try {
      answer = chrome.runtime.sendMessage({ type: 'obf:dev-quiet' });
    } catch (_) {
      return;
    }
    Promise.resolve(answer).then((r) => {
      if (!r || !r.quiet) return;
      const hold = (e) => e.target instanceof HTMLMediaElement && e.target.pause();
      document.addEventListener('play', hold, true);
      document.querySelectorAll('video, audio').forEach((m) => m.pause());
      setTimeout(() => {
        document.removeEventListener('play', hold, true);
        chrome.runtime.sendMessage({ type: 'obf:dev-unmute' }).catch(() => {});
      }, 6000);
    }, () => {});
  }

  const core = {
    adapter: null,
    // This site's settings (its own level, or the default). Thumbnails in lists use these.
    siteSettings: null,
    // The page's settings: siteSettings, or the level of the video's channel if it has its own.
    settings: null,
    meta: null, // metadata of the video on this page (null when there is none)
    decision: null,
    revealedVideoId: null,
    generation: 0, // bumps whenever settings change, so per-item decisions are recomputed

    get siteOn() {
      const s = core.siteSettings;
      return !!(s && s.enabled && s.sites[core.adapter.site] !== false);
    },

    /**
     * The site is off, but some channels have custom rules of their own. Their videos are
     * still hidden, at their own level; everything else shows as YouTube draws it.
     */
    get channelsOnly() {
      const s = core.siteSettings;
      const site = core.adapter.site;
      return !!(s && s.enabled && s.sites[site] === false && Obf.sites.has(site, 'channels') && s.rules && s.rules.alwaysChannels.length);
    },

    /** Whether cards in lists are looked at at all (decided, badges drawn). */
    get marking() {
      return core.thumbStyle !== 'exact' || core.channelsOnly;
    },

    /** How thumbnail badges are shown on this site: 'exact' when the site is off. */
    get thumbStyle() {
      if (!core.siteOn) return 'exact';
      return core.thumbStyleFor(core.siteSettings.display);
    },

    thumbStyleFor(d) {
      // With Decoy or colours on, even the clock style is replaced by ours (a wrong and/or
      // tinted clock).
      return d.thumbnails === 'exact' && Obf.abstractTime.replacesClock(d) ? 'clock' : d.thumbnails;
    },

    /** Display settings for a thumbnail: the site's, or those of its channel's own level. */
    displayFor(level) {
      if (!level) return core.siteSettings.display;
      const key = core.generation + '|' + level;
      if (core._levelCache.key !== key) core._levelCache = { key, display: Obf.presets.apply(core.siteSettings, level).display };
      return core._levelCache.display;
    },
    _levelCache: {},

    get protecting() {
      return html.classList.contains('obf-protect');
    },

    async run(adapter) {
      core.adapter = adapter;
      html.classList.add('obf-site-' + adapter.site);
      // Listen to the main-world bridge before anything async so no early message is lost.
      window.addEventListener('message', (e) => {
        if (e.source === window && e.data && e.data.source === 'obf-bridge' && adapter.onBridge) {
          adapter.onBridge(e.data, core);
        }
      });
      window.postMessage({ source: 'obf-content', type: 'hello' }, location.origin);
      adapter.init && adapter.init(core);

      // This site's view: its own level/switches if it has them, else the default.
      core.siteSettings = core.settings = S.applyPlaylists(S.forSite(await S.load(), adapter.site));
      S.onChange((next) => {
        core.siteSettings = core.settings = S.applyPlaylists(S.forSite(next, adapter.site));
        core.generation++;
        core.refresh();
      });
      chrome.runtime.onMessage.addListener(onMessage);
      devQuiet();
      chrome.runtime.onConnect.addListener(onConnect);

      core.refresh();
      observe();
    },

    /** Recompute the decision for this page and re-apply flags. Safe to call often. */
    refresh() {
      if (!core.siteSettings) return;
      const site = core.siteSettings;
      const meta = core.adapter.getMeta(core);
      core.meta = meta;

      let protect = false;
      if (meta && meta.pending) {
        // We know there's a video but not yet whose; stay hidden until we do. With the site
        // off that matters only if some channel has rules of its own.
        protect = core.siteOn || core.channelsOnly;
        core.decision = { protect, rule: 'pending', reason: 'Waiting for video details…' };
      } else if (meta) {
        core.decision = rules.decide(meta, site, { revealedVideoId: core.revealedVideoId });
        protect = core.decision.protect;
      } else {
        core.decision = null;
      }
      // A channel with its own level: the player and this page's leaks follow that level.
      const level = core.decision && core.decision.level;
      core.settings = level ? Obf.presets.apply(site, level) : site;
      const s = core.settings;

      const thumbs = core.thumbStyle;
      const flags = {
        'obf-on': core.siteOn,
        'obf-own': core.channelsOnly,
        'obf-thumbs': thumbs !== 'exact',
        'obf-thumb-sub': SUBSTITUTE.includes(thumbs),
        'obf-hide-total': protect && (s.display.playerTotal !== 'exact' || Obf.abstractTime.replacesClock(s.display)),
        'obf-thumb-progress': core.siteOn && s.leaks.thumbnailProgress,
        'obf-hover-reveal': s.leaks.hoverToReveal,
        'obf-protect': protect,
        'obf-hide-elapsed': protect && !s.player.showElapsed,
        'obf-pl-trunc': protect && s.leaks.playlistUpcoming >= 0,
      };
      for (const [leak, on] of Object.entries(s.leaks)) {
        if (typeof on === 'boolean') flags['obf-p-' + kebab(leak)] = protect && on;
      }
      const bar = S.barMode(s.player);
      for (const mode of ['fuzzy', 'decoy', 'hidden', 'native']) flags['obf-bar-' + mode] = protect && bar === mode;
      Object.assign(flags, core.adapter.flags ? core.adapter.flags(core, protect) : {});

      for (const [cls, on] of Object.entries(flags)) html.classList.toggle(cls, !!on);
      html.classList.remove('obf-pending');

      core.adapter.apply && core.adapter.apply(core, protect);
      core.scan();
    },

    scan() {
      if (core.settings && core.adapter.scan) core.adapter.scan(core);
      for (const notify of channelWatchers) notify();
    },

    /**
     * For the popup on pages with many videos: the channels whose videos are on screen now,
     * in reading order. null where the adapter has no such list (a video page, a playlist).
     */
    visibleChannels() {
      try {
        return core.adapter.visibleChannels ? core.adapter.visibleChannels(core) : null;
      } catch (_) {
        return null;
      }
    },

    /** Same decision logic, for a thumbnail/card rather than the current page. */
    decideItem(meta) {
      return rules.decide({ site: core.adapter.site, ...meta }, core.siteSettings);
    },

    /**
     * Marks list items (thumbnails, cards) as data-obf-item="protect|reveal".
     * Items without a title yet stay unmarked, which the CSS treats as hidden.
     */
    markItems(selector, extract) {
      if (!core.marking) return;
      for (const el of document.querySelectorAll(selector)) {
        const meta = extract(el);
        if (!meta || !meta.title) continue;
        // Ends with the channel (dev/live.mjs checks that it was read); a category goes first,
        // a handle just before the channel (a card can gain one after its name).
        const key = `${core.generation}|${meta.category ? meta.category + '|' : ''}${meta.title}|${meta.channelHandle ? meta.channelHandle + '|' : ''}${meta.channel || ''}`;
        if (el.dataset.obfKey === key) continue;
        el.dataset.obfKey = key;
        const d = core.decideItem(meta);
        el.dataset.obfItem = d.protect ? 'protect' : 'reveal';
        // Its channel's own level, for the badge (see adapters' renderBadges).
        if (d.level) el.dataset.obfLevel = d.level;
        else delete el.dataset.obfLevel;
      }
    },

    /**
     * Fallback for badges whose class names we don't know: inside each container,
     * find leaf elements whose whole text is a duration ("12:34", "1h 5m") and tag
     * the outermost wrapper that contains only that text with data-obf-dur. The parsed
     * length goes in data-obf-secs so adapters can draw an abstract badge from it.
     */
    markDurationLeaves(containerSelector, { phrases = false, keep = 'img, video' } = {}) {
      if (!core.marking) return;
      const test = phrases ? timestamps.isDurationText : timestamps.isClock;
      for (const box of document.querySelectorAll(containerSelector)) {
        const sig = box.textContent;
        // Same text, but the site may have rebuilt the badge: a fresh node without our mark.
        if (box.__obfSig === sig && (!box.__obfFound || box.querySelector('[data-obf-dur]'))) continue;
        box.__obfSig = sig;
        box.__obfFound = false;
        for (const old of box.querySelectorAll('[data-obf-dur]')) {
          if (test(old.textContent)) continue;
          old.removeAttribute('data-obf-dur');
          old.removeAttribute('data-obf-secs');
        }
        const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const text = n.nodeValue;
          if (!text || !/\d/.test(text) || !test(text)) continue;
          let target = n.parentElement;
          while (
            target.parentElement &&
            target.parentElement !== box &&
            // Never climb into a nested thumbnail container, or over what must stay seen (the
            // image; on Netflix also the play icon next to a trailer's length).
            !target.parentElement.matches(containerSelector) &&
            !target.parentElement.querySelector(keep) &&
            target.parentElement.textContent.trim() === text.trim()
          ) {
            target = target.parentElement;
          }
          target.setAttribute('data-obf-dur', '');
          box.__obfFound = true;
          const secs = phrases ? timestamps.parseDuration(text.trim()) : timestamps.parseClock(text.trim());
          if (secs > 0) target.setAttribute('data-obf-secs', String(secs));
          else target.removeAttribute('data-obf-secs');
        }
      }
    },

    /**
     * Stand-in badges ("Long", "~20 min", a decoy or tinted clock) where a site's length badge
     * was, for badges found by markDurationLeaves. Each is a copy of the site's own badge
     * without its text, so it has the same place and look; the label is an attribute that
     * CSS draws (o.faceClass::after), so the copy holds no text that could be read as a
     * length, and the real badge stays for hover-to-reveal.
     *   within      selector of the thumbnails whose badges get one
     *   badgeClass  class of the copy (CSS shows it per level)
     *   faceClass   class of the element inside it that carries data-label
     *   face(badge) that element (default: the one that held the length's text)
     *   seed(dur)   a stable id for the card, so decoys don't change between renders
     */
    renderStandIns({ within, badgeClass, faceClass, face, seed }) {
      const live = new Set();
      if (core.marking) {
        for (const dur of document.querySelectorAll('[data-obf-secs]')) {
          if (!dur.parentElement || !dur.parentElement.closest(within)) continue;
          const item = dur.closest('[data-obf-level]');
          // Site off: only videos of channels with custom rules (they always have a level then).
          if (!core.siteOn && !item) continue;
          const display = core.displayFor(item && item.dataset.obfLevel);
          if (!SUBSTITUTE.includes(core.thumbStyleFor(display))) continue;
          const secs = Number(dur.getAttribute('data-obf-secs'));
          const key = (seed && seed(dur)) || dur.textContent.trim();
          const label = Obf.abstractTime.formatDuration(secs, display.thumbnails, display, key);
          if (!label) continue;
          let badge = dur.nextElementSibling;
          if (!badge || !badge.classList.contains(badgeClass)) {
            badge = dur.cloneNode(true);
            badge.removeAttribute('data-obf-dur');
            badge.removeAttribute('data-obf-secs');
            badge.classList.add(badgeClass);
            badge.setAttribute('aria-hidden', 'true');
            for (const e of [badge, ...badge.querySelectorAll('[id]')]) e.removeAttribute('id');
            const walker = document.createTreeWalker(badge, NodeFilter.SHOW_TEXT);
            const gone = [];
            for (let n = walker.nextNode(); n; n = walker.nextNode()) gone.push(n);
            // The label goes where the length's text was (unless the adapter says otherwise).
            const held = gone.find((n) => n.nodeValue.trim());
            const f = (face && face(badge)) || (held && held.parentElement) || badge;
            f.classList.add(faceClass);
            gone.forEach((n) => n.remove());
            dur.after(badge);
          }
          const f = badge.classList.contains(faceClass) ? badge : badge.querySelector('.' + faceClass);
          if (!f) continue;
          if (f.getAttribute('data-label') !== label) f.setAttribute('data-label', label);
          setTint(f, Obf.abstractTime.durationColor(secs, display, key));
          live.add(badge);
        }
      }
      for (const badge of document.querySelectorAll('.' + badgeClass)) if (!live.has(badge)) badge.remove();
    },

    /**
     * Tags timestamp links ("12:34") inside the given scopes with data-obf-ts so CSS can
     * replace their text with a fixed-width mask (an exact width would leak h:mm:ss vs m:ss).
     */
    markTimestampLinks(scopeSelector, enabled) {
      for (const a of document.querySelectorAll(`:is(${scopeSelector}) a`)) {
        const isTs = enabled && timestamps.isClock(a.textContent);
        if (isTs && !a.hasAttribute('data-obf-ts')) {
          a.style.setProperty('--obf-fs', getComputedStyle(a).fontSize);
          a.setAttribute('data-obf-ts', '');
        } else if (!isTs && a.hasAttribute('data-obf-ts')) {
          a.removeAttribute('data-obf-ts');
        }
      }
    },
  };

  // The popup keeps a port open while it shows the channels on screen; each open port gets
  // the list again whenever it changes (scrolling, new cards loading, navigation).
  const channelWatchers = new Set();
  function onConnect(port) {
    if (port.name !== 'obf-channels') return;
    let last = '';
    let timer = 0;
    const send = () => {
      timer = 0;
      const channels = core.visibleChannels();
      const json = JSON.stringify(channels);
      if (json === last) return;
      last = json;
      try {
        port.postMessage({ channels });
      } catch (_) {}
    };
    const schedule = () => {
      if (!timer) timer = setTimeout(send, 120);
    };
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
    channelWatchers.add(schedule);
    port.onDisconnect.addListener(() => {
      clearTimeout(timer);
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
      channelWatchers.delete(schedule);
    });
    send();
  }

  let scanTimer = 0;
  function observe() {
    const mo = new MutationObserver(() => {
      if (scanTimer) return;
      scanTimer = setTimeout(() => {
        scanTimer = 0;
        if (core.adapter.onDomChange) core.adapter.onDomChange(core);
        core.scan();
      }, 150);
    });
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  function onMessage(msg, _sender, sendResponse) {
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('obf:')) return;
    if (msg.type === 'obf:reveal') {
      core.revealedVideoId = core.meta && core.meta.videoId;
      core.refresh();
    } else if (msg.type === 'obf:unreveal') {
      core.revealedVideoId = null;
      core.refresh();
    }
    if (msg.type === 'obf:state' || msg.type === 'obf:reveal' || msg.type === 'obf:unreveal') {
      sendResponse({
        site: core.adapter.site,
        meta: core.meta,
        decision: core.decision,
        siteOn: core.siteOn,
        revealed: !!core.revealedVideoId,
        channels: core.visibleChannels(),
        ...pictures(),
      });
    }
  }

  /** For the popup: the video's thumbnail and the creator's picture, as https URLs (or null). */
  function pictures() {
    const meta = core.meta;
    if (!meta || meta.pending) return { thumbnail: null, avatar: null };
    let found = {};
    try {
      found = (core.adapter.pictures && core.adapter.pictures(meta)) || {};
    } catch (_) {}
    const og = document.querySelector('meta[property="og:image"]');
    const https = (url) => (typeof url === 'string' && url.startsWith('https://') ? url : null);
    return {
      thumbnail: https(found.thumbnail) || (core.adapter.pictures ? null : https(og && og.content)),
      avatar: https(found.avatar),
    };
  }

  Obf.core = core;
})();
