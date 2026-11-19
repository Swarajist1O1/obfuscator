/*
 * Settings schema, defaults and storage helpers.
 * Everything lives in storage.sync under one key so it follows the user's browser profile.
 *
 * Per site: each site has its own SITE_FIELDS (the level, the switches on top of it, and
 * everything in "Advanced Obfuscation Settings", "Progress bar" and "Length leaks"). A site starts from its
 * defaults (DEFAULTS below, plus its own `settings` in shared/sites.js); once one is changed
 * it keeps its own copy under perSite.<site>. The top-level SITE_FIELDS are only those
 * defaults: nothing a user does changes them. forSite() gives the settings as one site sees
 * them; commitSite() writes a changed view back, sending site fields to that site's entry
 * and the rest to the shared settings.
 *
 * Auto-mode rules are per site and always were meant to be: siteRules.<site> holds the mode
 * and the rule lists, starting from that site's template (see shared/sites.js). The view
 * forSite() gives has them as `rules`. Storage keeps only the parts a user changed.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.Obf = root.Obf || {}).settings = mod;
})(globalThis, function () {
  const Sites = typeof module === 'object' && module.exports ? require('./sites.js') : globalThis.Obf.sites;
  const STORAGE_KEY = 'obfuscator.settings';

  const SITES = Sites.NAMES; // id → name
  const { YT_CATEGORIES } = Sites;

  // The skip buttons in the player, in seconds. Fixed: not a setting (one stored from before
  // is dropped like any unknown key).
  const SKIP_STEPS = Object.freeze([-60, -10, 10, 60]);

  // Bump when a default changes in a way stored settings should pick up (see migrate()).
  const SCHEMA_VERSION = 15;

  const DEFAULTS = Object.freeze({
    version: SCHEMA_VERSION,
    enabled: true,
    // Last level picked (see shared/presets.js). The UI shows "Custom" when settings drift from it.
    preset: 'blackout',
    sites: { youtube: true, twitch: true, netflix: true, prime: true, hotstar: true },

    player: {
      // The bar, whatever the level: 'off' (no bar, just skip buttons, plus a button in the
      // player that shows a padded one) | 'fuzzy' (padded) | 'decoy' (drawn against the
      // decoy length, so it can end early or run into "overtime") | 'native' (the site's own).
      // Any style but 'off' is always shown, and the player has no show/hide button then.
      // Padded by default.
      progressBar: 'fuzzy',
      // With progressBar 'off': whether the player's button has the (padded) bar showing.
      showBar: false,
      showElapsed: true, // elapsed time alone never reveals the ending
      // Forward scrubbing on the fake bar: 'watched' (only up to the furthest point seen) or 'free'.
      forwardSeek: 'watched',
      fuzzMin: 1.3,
      fuzzMax: 2.2,
    },

    // How lengths are shown instead of the real number. See shared/abstract-time.js.
    display: {
      thumbnails: 'hidden', // 'hidden' | 'rounded' | 'vague' | 'exact' (a clock)
      playerTotal: 'hidden', // same choices, for "4:12 / ___" in the player
      timeLeft: 'off', // 'off' | 'rounded' | 'vague' | 'acts' | 'exact'
      // Time left switch: off hides time left whatever the level's style is (the style is kept).
      showTimeLeft: true,
      // Subversion switch (stored as `decoy`): every length shown above is based on a believable but wrong length
      // (sometimes shorter, sometimes longer). Works with any style; nothing to do when all are hidden.
      decoy: false,
      // Colour switch: tint each shown length by how long it is (short → long). The colour
      // always follows the length that is shown, so with Decoy on it follows the decoy.
      colorCode: false,
      // 'heat' (light green → green → amber → red) | 'heatReverse' (the same, red → green)
      // | 'viridis' (colour-blind friendly)
      colorScheme: 'heat',
      rounding: 'normal', // 'fine' | 'normal' | 'coarse'
      // Words for a total length. max = upper bound in seconds; null = no limit.
      durationLabels: [
        { max: 300, label: 'Short' },
        { max: 1200, label: 'Medium' },
        { max: 3600, label: 'Long' },
        { max: null, label: 'Very long' },
      ],
      // Words for the time remaining. Same steps as the length words (5 / 20 / 60 min).
      timeLeftLabels: [
        { max: 300, label: 'Nearly there' },
        { max: 1200, label: 'Some time left' },
        { max: 3600, label: 'Under an hour' },
        { max: null, label: 'Over an hour' },
      ],
      // Story-shape readout; max = fraction of the video watched.
      acts: [
        { max: 0.25, label: 'Act I' },
        { max: 0.75, label: 'Act II' },
        { max: null, label: 'Act III' },
      ],
      // Decoys are wrong by between decoyMin and decoyMax of the real length, in either direction.
      decoyMin: 0.15,
      decoyMax: 0.5,
      decoyDrift: true, // decoy estimates wander while you watch
      decoyDriftSeconds: 120, // how often the wandering picks a new direction
    },

    leaks: {
      thumbnailProgress: true, // red "resume" bar on watched thumbnails
      chapters: true,
      heatmap: true, // "Most replayed" graph
      commentTimestamps: true,
      descriptionTimestamps: true,
      transcript: true,
      endScreen: true, // end-screen cards pop up in the final seconds
      // Playlist hiding ("Series length hiding" on streaming sites): its own switch, not part
      // of any level. Off, the two below are kept but do nothing (see applyPlaylists).
      playlists: true,
      playlistPosition: true, // "3 / 8" → "3 / ?", and "8 videos" counts
      // How many upcoming videos the playlist panel lists after the current one (-1 = all).
      playlistUpcoming: 0,
      hoverToReveal: false, // hover a hidden thumbnail badge to peek
    },

    // { youtube: { mode, alwaysChannels, neverChannels, protectKeywords (Blackout),
    // ignoreKeywords (Off), ignoreCategories (Off), peekCategories (Rounding), vagueCategories,
    // protectCategories (Blackout), unsure }, … }: every site's video type rules,
    // complete (see cleanSiteRules). Defaults come from the site's template in shared/sites.js.
    siteRules: {},

    // { youtube: { preset, display: {…}, player: {…}, leaks: {…} } } for each site that has
    // its own settings (see SITE_FIELDS). Sites not listed use the values above.
    perSite: {},
  });

  /** What each site remembers for itself. Everything else is shared by all sites. */
  const SITE_FIELDS = [
    'preset',
    'display.thumbnails', 'display.playerTotal', 'display.timeLeft',
    'display.showTimeLeft', 'display.colorCode', 'display.decoy',
    ...Object.keys(DEFAULTS.player).map((k) => 'player.' + k),
    ...Object.keys(DEFAULTS.leaks).map((k) => 'leaks.' + k),
  ];

  function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  /** Deep-merges stored values onto defaults; unknown keys are dropped, wrong types fall back. */
  function merge(defaults, stored) {
    const out = mergeTree(defaults, stored);
    // perSite and siteRules have one key per site, which a plain merge onto {} would drop.
    if (defaults === DEFAULTS) {
      out.perSite = cleanPerSite(isPlainObject(stored) ? stored.perSite : null);
      // The top-level site fields are the defaults, whatever was stored (see the top).
      for (const path of SITE_FIELDS) assign(out, path, structuredClone(getPath(DEFAULTS, path)));
      out.siteRules = cleanSiteRules(isPlainObject(stored) ? stored.siteRules : null);
    }
    return out;
  }

  // Allowed values for the rules that are a choice rather than a list.
  const RULE_CHOICES = { mode: ['always', 'auto'], unsure: ['protect', 'reveal', 'peek', 'vague', 'blackout'] };

  /** One site's rules, with anything missing or invalid taken from the site's defaults. */
  function cleanRules(site, stored) {
    const out = Sites.defaultRules(site);
    if (!isPlainObject(stored)) return out;
    for (const [k, def] of Object.entries(out)) {
      const v = stored[k];
      if (Array.isArray(def)) {
        if (Array.isArray(v)) out[k] = k.endsWith('Channels') ? v.filter((e) => isPlainObject(e) && e.name) : v.filter((x) => typeof x === 'string');
      } else if (RULE_CHOICES[k] ? RULE_CHOICES[k].includes(v) : typeof v === typeof def) out[k] = v;
    }
    return out;
  }

  /** Every site's rules, complete. */
  function cleanSiteRules(raw) {
    const src = isPlainObject(raw) ? raw : {};
    return Object.fromEntries(Object.keys(SITES).map((site) => [site, cleanRules(site, src[site])]));
  }

  /** For storage: only the rules that differ from the site's defaults (merge fills the rest in). */
  function compactSiteRules(all) {
    const out = {};
    for (const [site, rules] of Object.entries(all || {})) {
      const def = Sites.defaultRules(site);
      const own = Object.fromEntries(Object.entries(rules).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(def[k])));
      if (Object.keys(own).length) out[site] = own;
    }
    return out;
  }

  function mergeTree(defaults, stored) {
    if (!isPlainObject(stored)) return structuredClone(defaults);
    const out = {};
    for (const [k, def] of Object.entries(defaults)) {
      const v = stored[k];
      if (isPlainObject(def)) out[k] = mergeTree(def, v);
      else if (Array.isArray(def)) out[k] = Array.isArray(v) ? structuredClone(v) : structuredClone(def);
      else out[k] = typeof v === typeof def ? v : def;
    }
    return out;
  }

  function assign(obj, path, value) {
    const keys = path.split('.');
    let cur = obj;
    for (const k of keys.slice(0, -1)) cur = isPlainObject(cur[k]) ? cur[k] : (cur[k] = {});
    cur[keys[keys.length - 1]] = structuredClone(value);
  }

  /**
   * Keeps entries for known sites only, each a complete copy of SITE_FIELDS: missing or
   * wrongly typed values are filled in from the site's defaults.
   */
  function cleanPerSite(raw) {
    const out = {};
    if (!isPlainObject(raw)) return out;
    for (const site of Object.keys(SITES)) {
      if (!isPlainObject(raw[site])) continue;
      const base = siteDefaults(site);
      const entry = {};
      for (const path of SITE_FIELDS) {
        const def = getPath(base, path);
        const v = getPath(raw[site], path);
        const ok = Array.isArray(def) ? Array.isArray(v) : v !== undefined && typeof v === typeof def;
        assign(entry, path, ok ? v : def);
      }
      out[site] = entry;
    }
    return out;
  }

  /** What a site starts with: DEFAULTS, with the site's own starting values on top. */
  function siteDefaults(site) {
    const out = {};
    const own = Sites.defaultSettings(site) || {};
    for (const path of SITE_FIELDS) {
      const v = getPath(own, path);
      assign(out, path, structuredClone(v !== undefined ? v : getPath(DEFAULTS, path)));
    }
    return out;
  }

  /** True when `site` has been changed from its defaults (and keeps its own copy). */
  function hasOwn(settings, site) {
    return !!(site && settings.perSite && settings.perSite[site]);
  }

  /**
   * The settings as `site` sees them: its own SITE_FIELDS if it has them, else its defaults,
   * and its rules as `rules` (null for no site: rules always belong to one).
   */
  function forSite(settings, site) {
    const out = structuredClone(settings);
    if (site in SITES) {
      const src = hasOwn(settings, site) ? settings.perSite[site] : siteDefaults(site);
      for (const path of SITE_FIELDS) assign(out, path, structuredClone(getPath(src, path)));
    }
    const all = settings.siteRules || {};
    out.rules = site && site in SITES ? structuredClone(all[site] || Sites.defaultRules(site)) : null;
    return out;
  }

  /**
   * Writes back a view made with forSite(raw, site) and then changed. Shared fields go to
   * the shared settings. Site fields go to the site's own entry, which is created the first
   * time one of them differs from its defaults; with no site they aren't saved anywhere.
   */
  function commitSite(raw, site, view) {
    const out = structuredClone(view);
    delete out.rules;
    out.perSite = structuredClone(raw.perSite || {});
    out.siteRules = structuredClone(raw.siteRules || {});
    if (!site) {
      for (const path of SITE_FIELDS) assign(out, path, getPath(raw, path));
      return out;
    }
    if (isPlainObject(view.rules)) out.siteRules[site] = structuredClone(view.rules);
    const before = forSite(raw, site);
    const changed = SITE_FIELDS.some((p) => JSON.stringify(getPath(view, p)) !== JSON.stringify(getPath(before, p)));
    for (const path of SITE_FIELDS) assign(out, path, getPath(raw, path)); // the default stays as it was
    if (hasOwn(raw, site) || changed) {
      const entry = {};
      for (const path of SITE_FIELDS) assign(entry, path, getPath(view, path));
      out.perSite[site] = entry;
    }
    return out;
  }

  /** Forgets a site's own settings: it's back to its defaults. */
  function resetSite(raw, site) {
    const out = structuredClone(raw);
    if (out.perSite) delete out.perSite[site];
    return out;
  }

  /** Upgrades settings saved by an older version before merging onto defaults. */
  function migrate(stored) {
    if (!isPlainObject(stored)) return stored;
    const out = structuredClone(stored);
    const from = Number(out.version) || 1;
    if (from < 2) {
      // v1 shipped with playlist hiding off; a playlist's length is a spoiler too.
      out.leaks = { ...(isPlainObject(out.leaks) ? out.leaks : {}), playlistPosition: true };
    }
    if (from < 3) {
      // v2 had a 4-way choice that included 'hidden'; v3 splits it into on/off + style.
      const p = isPlainObject(out.player) ? { ...out.player } : {};
      if (p.progressBar === 'hidden') p.progressBar = 'fuzzy';
      out.player = p;
    }
    if (from < 4) {
      // v4 adds levels. Thumbnail hiding moved from leaks.thumbnails to display.thumbnails.
      const leaks = isPlainObject(out.leaks) ? { ...out.leaks } : {};
      const display = isPlainObject(out.display) ? { ...out.display } : {};
      if (leaks.thumbnails === false) display.thumbnails = 'exact';
      delete leaks.thumbnails;
      // Old default was "next 1"; the Blackout level (what v3 behaved like) lists none.
      if (leaks.playlistUpcoming === 1) leaks.playlistUpcoming = 0;
      out.leaks = leaks;
      out.display = display;
      out.preset = 'blackout';
    }
    if (from < 5) {
      // v5: "decoy" stops being a style and a level; it is a switch that skews any style.
      const display = isPlainObject(out.display) ? { ...out.display } : {};
      const style = display.decoyStyle === 'rounded' ? 'rounded' : 'exact';
      for (const k of ['thumbnails', 'playerTotal', 'timeLeft']) {
        if (display[k] !== 'decoy') continue;
        display[k] = style;
        display.decoy = true;
      }
      delete display.decoyStyle;
      out.display = display;
      if (out.preset === 'decoy') out.preset = 'vague'; // the closest remaining level
    }
    if (from < 6) {
      // v6: one "spread" became an adjustable range (and the default range got wider).
      const display = isPlainObject(out.display) ? { ...out.display } : {};
      const spread = Number(display.decoySpread);
      if (Number.isFinite(spread) && spread !== 0.35) {
        // A hand-picked spread is kept: it was "up to spread, at least about a third of it".
        display.decoyMax = Math.min(0.9, Math.max(0.05, spread));
        display.decoyMin = Math.round(display.decoyMax * 0.35 * 100) / 100;
      }
      delete display.decoySpread;
      out.display = display;
    }
    if (from < 7) {
      // v7: four time-left words instead of three. Untouched old defaults get the new ones;
      // words someone edited are kept.
      const display = isPlainObject(out.display) ? { ...out.display } : {};
      const OLD = [[300, 'Not long now'], [1200, 'A while yet'], [null, 'Plenty left']];
      const t = display.timeLeftLabels;
      if (Array.isArray(t) && t.length === OLD.length && t.every((b, i) => b && b.max === OLD[i][0] && b.label === OLD[i][1]))
        delete display.timeLeftLabels;
      out.display = display;
    }
    if (from < 8) {
      // v8: "Padded, fixed" is gone; it becomes Padded, for the default and every site's own copy.
      const fix = (p) => (isPlainObject(p) && p.progressBar === 'fixed' ? { ...p, progressBar: 'fuzzy' } : p);
      out.player = fix(out.player);
      if (isPlainObject(out.perSite)) {
        out.perSite = { ...out.perSite };
        for (const [site, entry] of Object.entries(out.perSite)) {
          if (isPlainObject(entry)) out.perSite[site] = { ...entry, player: fix(entry.player) };
        }
      }
    }
    if (from < 9) {
      // v9: the bar stops being part of a level and 'off' becomes a choice of its own (the
      // player's button shows a padded bar then). A bar that was showing Padded keeps showing
      // that way; Subversion and Normal stay as they were; a bar that was off stays off.
      const fix = (p) => {
        if (!isPlainObject(p)) return p;
        const q = { ...p };
        if (!q.showBar || !['decoy', 'native'].includes(q.progressBar)) q.progressBar = 'off';
        return q;
      };
      out.player = fix(out.player);
      if (isPlainObject(out.perSite)) {
        out.perSite = { ...out.perSite };
        for (const [site, entry] of Object.entries(out.perSite)) {
          if (isPlainObject(entry)) out.perSite[site] = { ...entry, player: fix(entry.player) };
        }
      }
    }
    if (from < 10) migrateRules(out);
    if (from < 11) {
      // v11: no more "Default" for sites without their own settings; each starts from its
      // defaults. Whatever was changed in the old default stays, on the sites that used it.
      const changed = SITE_FIELDS.filter((p) => {
        const v = getPath(out, p);
        return v !== undefined && JSON.stringify(v) !== JSON.stringify(getPath(DEFAULTS, p));
      });
      if (changed.length) {
        const perSite = isPlainObject(out.perSite) ? { ...out.perSite } : {};
        for (const site of Object.keys(SITES)) {
          if (isPlainObject(perSite[site])) continue;
          const entry = siteDefaults(site);
          for (const p of changed) assign(entry, p, structuredClone(getPath(out, p)));
          perSite[site] = entry;
        }
        out.perSite = perSite;
      }
    }
    if (from < 12) {
      // v12: new time-left words ("Nearly there" … "Over an hour"). Untouched old defaults
      // get the new ones; words someone edited are kept.
      const display = isPlainObject(out.display) ? { ...out.display } : {};
      const OLD = [[300, 'A few minutes left'], [1200, 'A while left'], [3600, 'Plenty left'], [null, 'Over an hour left']];
      const t = display.timeLeftLabels;
      if (Array.isArray(t) && t.length === OLD.length && t.every((b, i) => b && b.max === OLD[i][0] && b.label === OLD[i][1]))
        delete display.timeLeftLabels;
      out.display = display;
    }
    // v13 switched "Block jump keys" off everywhere; the setting is gone now, and merge drops
    // a stored player.blockJumpKeys like any unknown key.
    if (from < 14) {
      // v14: YouTube's categories have a level each (Off, Rounding, Vague, Blackout) instead of
      // hide / no rule / show. A stored table keeps what was changed in it; a category left
      // as it came takes its new suggested level.
      const yt = isPlainObject(out.siteRules) && out.siteRules.youtube;
      if (isPlainObject(yt) && (Array.isArray(yt.protectCategories) || Array.isArray(yt.ignoreCategories))) {
        const OLD_HIDE = ['Film & Animation', 'Sports', 'Gaming', 'Entertainment', 'Comedy'];
        const OLD_SHOW = ['Music', 'Howto & Style', 'Education', 'Science & Technology', 'News & Politics', 'Autos & Vehicles'];
        const was = (list, c) => (Array.isArray(list) ? list : []).includes(c);
        const oldRule = (hide, show, c) => (was(hide, c) ? 'hide' : was(show, c) ? 'show' : 'none');
        const def = Sites.defaultRules('youtube');
        // A list that wasn't stored was as it came.
        const mine = (c) => oldRule(yt.protectCategories || OLD_HIDE, yt.ignoreCategories || OLD_SHOW, c);
        const untouched = (c) => mine(c) === oldRule(OLD_HIDE, OLD_SHOW, c);
        const lists = {};
        for (const key of ['ignoreCategories', 'peekCategories', 'vagueCategories', 'protectCategories'])
          lists[key] = def[key].filter(untouched);
        for (const c of YT_CATEGORIES.filter((c) => !untouched(c))) {
          if (mine(c) === 'hide') lists.protectCategories.push(c);
          else if (mine(c) === 'show') lists.ignoreCategories.push(c);
        }
        out.siteRules = { ...out.siteRules, youtube: { ...yt, ...lists } };
      }
    }
    if (from < 15) {
      // v15: playlist hiding has a switch of its own, no longer set by the level. A copy that
      // hid nothing in playlists (Rounding did that) starts with the switch off, the two
      // settings at their defaults for when it's turned on.
      const fix = (o) => {
        if (!isPlainObject(o) || !isPlainObject(o.leaks)) return o;
        const l = o.leaks;
        if (l.playlistPosition === false && (l.playlistUpcoming === -1 || l.playlistUpcoming === undefined))
          return { ...o, leaks: { ...l, playlists: false, playlistPosition: true, playlistUpcoming: 0 } };
        return o;
      };
      Object.assign(out, fix(out));
      if (isPlainObject(out.perSite))
        out.perSite = Object.fromEntries(Object.entries(out.perSite).map(([k, v]) => [k, fix(v)]));
    }
    out.version = SCHEMA_VERSION;
    return out;
  }

  // The shared rules as v9 shipped them, to tell edited lists from untouched ones.
  const V9_RULES = {
    protectKeywords: [
      'full match', 'highlights', 'extended highlights', 'vs', 'v', 'final', 'finale',
      'episode', 'ep', 'season', 'chapter', 'short film', 'movie', 'film', 'story',
      'walkthrough', 'playthrough', "let's play", 'speedrun', 'race', 'grand prix',
      'round', 'match', 'game', 'tournament', 'championship',
    ],
    ignoreKeywords: [
      'tutorial', 'how to', 'how-to', 'guide', 'review', 'unboxing', 'explained',
      'podcast', 'interview', 'news', 'lecture', 'course', 'lesson', 'tips', 'setup',
      'install', 'recipe', 'asmr', 'lofi', 'music video', 'official audio', 'lyrics',
      'trailer', 'teaser',
    ],
    protectCategories: ['Film & Animation', 'Sports', 'Gaming', 'Entertainment', 'Comedy'],
    ignoreCategories: ['Music', 'Howto & Style', 'Education', 'Science & Technology', 'News & Politics', 'Autos & Vehicles'],
  };

  /**
   * v10: one set of rules for every site becomes rules per site. What someone changed is
   * kept, on the sites it makes sense for; lists left as they shipped get each site's new
   * defaults. Netflix and Prime hid every title whatever the mode, so they stay that way.
   */
  function migrateRules(out) {
    const old = isPlainObject(out.rules) ? out.rules : {};
    const siteRules = isPlainObject(out.siteRules) ? { ...out.siteRules } : {};
    const put = (site, k, v) => (siteRules[site] = { ...(isPlainObject(siteRules[site]) ? siteRules[site] : {}), [k]: structuredClone(v) });
    const channelSites = ['youtube', 'twitch'];
    if (out.mode === 'auto') for (const site of channelSites) put(site, 'mode', 'auto');
    if (old.unsure === 'reveal') for (const site of channelSites) put(site, 'unsure', 'reveal');
    for (const k of ['protectKeywords', 'ignoreKeywords']) {
      if (Array.isArray(old[k]) && JSON.stringify(old[k]) !== JSON.stringify(V9_RULES[k])) for (const site of channelSites) put(site, k, old[k]);
    }
    for (const k of ['protectCategories', 'ignoreCategories']) {
      // Those were YouTube's categories.
      if (Array.isArray(old[k]) && JSON.stringify(old[k]) !== JSON.stringify(V9_RULES[k])) put('youtube', k, old[k]);
    }
    for (const k of ['alwaysChannels', 'neverChannels']) {
      if (!Array.isArray(old[k]) || !old[k].length) continue;
      // An id or @handle is a YouTube channel; a bare name could be either site's.
      const yt = (e) => isPlainObject(e) && (String(e.id || '').startsWith('UC') || String(e.handle || e.name || '').startsWith('@'));
      put('youtube', k, old[k]);
      const rest = old[k].filter((e) => !yt(e));
      if (rest.length) put('twitch', k, rest);
    }
    delete out.rules;
    delete out.mode;
    out.siteRules = siteRules;
  }

  const BAR_STYLES = ['fuzzy', 'decoy', 'native'];

  /** What the bar should do right now: its style, or 'hidden'. */
  function barMode(player) {
    if (!player) return 'hidden';
    if (BAR_STYLES.includes(player.progressBar)) return player.progressBar;
    // Off: no bar, unless the player's button shows one (padded).
    return player.showBar ? 'fuzzy' : 'hidden';
  }

  /** Whether the player gets a show/hide-bar button: only while the bar is set to Off. */
  function barToggle(player) {
    return !!player && !BAR_STYLES.includes(player.progressBar);
  }

  /** Sets `value` at a dotted path ("leaks.chapters") on a copy of `obj`. */
  function setPath(obj, path, value) {
    const copy = structuredClone(obj);
    const keys = path.split('.');
    let cur = copy;
    for (const k of keys.slice(0, -1)) cur = cur[k];
    cur[keys[keys.length - 1]] = value;
    return copy;
  }

  function getPath(obj, path) {
    return path.split('.').reduce((cur, k) => (cur == null ? undefined : cur[k]), obj);
  }

  function storage() {
    return globalThis.chrome && chrome.storage && chrome.storage.sync;
  }

  async function load() {
    const area = storage();
    if (!area) return structuredClone(DEFAULTS);
    const got = await area.get(STORAGE_KEY);
    return merge(DEFAULTS, migrate(got[STORAGE_KEY]));
  }

  /** What goes into storage for merged settings: rules only where they differ from the site's. */
  function toStored(clean) {
    return { ...clean, siteRules: compactSiteRules(clean.siteRules) };
  }

  async function save(settings) {
    const clean = merge(DEFAULTS, settings);
    await storage().set({ [STORAGE_KEY]: toStored(clean) });
    return clean;
  }

  /** Read-modify-write a single dotted path. */
  async function update(path, value) {
    return save(setPath(await load(), path, value));
  }

  /** update() for one site: site fields land in that site's own settings. */
  async function updateFor(site, path, value) {
    const raw = await load();
    return save(commitSite(raw, site, setPath(forSite(raw, site), path, value)));
  }

  async function reset() {
    return save(structuredClone(DEFAULTS));
  }

  function onChange(cb) {
    if (!(globalThis.chrome && chrome.storage)) return;
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes[STORAGE_KEY]) cb(merge(DEFAULTS, migrate(changes[STORAGE_KEY].newValue)));
    });
  }

  /**
   * Settings as the page should act on them: with playlist hiding switched off, nothing about
   * a playlist is hidden (its two settings are kept for when it's back on).
   */
  function applyPlaylists(settings) {
    if (!settings || !settings.leaks || settings.leaks.playlists !== false) return settings;
    return { ...settings, leaks: { ...settings.leaks, playlistPosition: false, playlistUpcoming: -1 } };
  }

  return {
    applyPlaylists,
    STORAGE_KEY, SCHEMA_VERSION, SKIP_STEPS, SITES, YT_CATEGORIES, DEFAULTS, SITE_FIELDS, siteDefaults,
    merge, migrate, cleanSiteRules, compactSiteRules, toStored, barMode, barToggle, setPath, getPath, load, save, update, updateFor, reset, onChange,
    hasOwn, forSite, commitSite, resetSite,
  };
});
