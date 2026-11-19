/*
 * The websites Obfuscator runs on, built from templates. This is for us, not for users: it
 * is the one place that says what a site has (channels? categories? which bar styles and
 * leaks?) and what its auto-mode rules start as.
 *
 * Templates, one per kind of site:
 *   channels   Uploads from many creators: YouTube, Twitch VODs. Whether a video is worth
 *              hiding depends on who made it and what it is, so channels, title keywords
 *              and categories all decide. Our own bar and skip buttons replace the site's.
 *   streaming  Films and series: Netflix, Prime Video, JioHotstar. Nearly everything is a story and
 *              there are no channels. By default the site keeps its own player (we only hide
 *              its timeline and clock): these players break when a script seeks the video.
 *              Netflix can seek through its own player API, so it gets our bar too.
 *
 * A site names its template and adds what's particular to it. In `rules`, a list is added
 * to the template's list (`drop` takes entries out of it); anything else replaces it.
 *
 * Rules are stored per site (settings.siteRules). Only what a user changed is saved, so a
 * better default list here reaches everyone who hasn't edited that list.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.Obf = root.Obf || {}).sites = mod;
})(globalThis, function () {
  const ALL_LEAKS = [
    'thumbnailProgress', 'chapters', 'heatmap', 'commentTimestamps', 'descriptionTimestamps',
    'transcript', 'endScreen', 'playlists', 'playlistPosition', 'playlistUpcoming', 'hoverToReveal',
  ];

  // Keywords are matched as whole words, case-insensitive. A space or hyphen in a keyword
  // also matches none ("semi final" matches "semi-final" and "semifinal").
  const TEMPLATES = {
    channels: {
      features: {
        channels: true, // channel lists, the popup's channel card, "Channels on screen"
        categories: null, // 'fixed' (categoryList) | 'free' (typed in) | null
        keywords: true,
        styles: true, // rounded / words / acts are drawn (not just hidden)
        bar: ['off', 'fuzzy', 'decoy', 'native'],
        player: ['showElapsed', 'fuzz', 'forwardSeek', 'skipSteps'],
        leaks: ['hoverToReveal'],
      },
      rules: {
        // The "Video type hiding" switch. 'auto' (on): decide per video with the rules below.
        // 'always' (off): hide them all. Either way a channel's own rule comes first.
        mode: 'auto',
        // Entries: { id?, name, handle?, level? }
        alwaysChannels: [],
        neverChannels: [],
        // The Blackout list: these hide the length at Blackout. Checked after the Off list,
        // so "vs" in "iPhone vs Pixel review" still shows. Categories come before both.
        protectKeywords: [
          // Sport
          'vs', 'v', 'match', 'highlights', 'final', 'finals', 'semi final', 'quarter final',
          'round', 'derby', 'cup', 'tournament', 'championship', 'grand prix', 'qualifying',
          'race', 'stage', 'fight', 'bout',
          // Stories
          'episode', 'ep', 'part', 'pt', 'season', 'series', 'pilot', 'finale', 'chapter',
          'movie', 'film', 'documentary', 'story',
          // Games
          'game', 'full game', 'gameplay', 'walkthrough', 'playthrough', "let's play",
          'no commentary', 'blind', 'first time', 'speedrun', 'vod',
        ],
        // The Off list: videos whose length gives nothing away. Checked before the Blackout
        // list: keep these narrow.
        ignoreKeywords: [
          'tutorial', 'how to', 'guide', 'tips', 'explained', 'lesson', 'lecture', 'course',
          'workshop', 'webinar', 'keynote', 'review', 'unboxing', 'comparison', 'benchmark',
          'setup', 'install', 'recipe', 'podcast', 'interview', 'q&a', 'news', 'trailer', 'teaser',
        ],
        // Categories by level, checked before the title: Off, Rounding, Vague, Blackout.
        ignoreCategories: [],
        peekCategories: [],
        vagueCategories: [],
        protectCategories: [],
        // When no rule matches: 'protect' (the site's level) | 'reveal' (Off) | 'peek' | 'vague' | 'blackout'
        unsure: 'protect',
      },
    },

    streaming: {
      features: {
        channels: false,
        categories: null,
        keywords: true,
        styles: false, // runtimes are hidden outright; nothing is drawn in their place
        bar: ['off', 'native'], // a padded bar would need seeking the players don't allow
        player: [],
        leaks: ['thumbnailProgress', 'hoverToReveal'],
      },
      rules: {
        // Video type hiding starts off here: every title is hidden. Turned on, trailers, recaps
        // and extras show their length and anything else is hidden (unsure: protect).
        mode: 'always',
        alwaysChannels: [],
        neverChannels: [],
        // The Blackout list only matters when "When nothing matches" is not Blackout.
        protectKeywords: ['episode', 'season', 'part', 'chapter', 'finale', 'series', 'movie', 'film', 'documentary', 'match', 'final'],
        ignoreKeywords: ['trailer', 'teaser', 'preview', 'recap', 'behind the scenes', 'making of', 'featurette', 'bonus', 'interview'],
        ignoreCategories: [],
        peekCategories: [],
        vagueCategories: [],
        protectCategories: [],
        unsure: 'protect',
      },
    },
  };

  const YT_CATEGORIES = [
    'Film & Animation', 'Autos & Vehicles', 'Music', 'Pets & Animals', 'Sports',
    'Travel & Events', 'Gaming', 'People & Blogs', 'Comedy', 'Entertainment',
    'News & Politics', 'Howto & Style', 'Education', 'Science & Technology',
    'Nonprofits & Activism',
  ];

  const DEFS = {
    youtube: {
      name: 'YouTube',
      template: 'channels',
      // Accent for the settings page and popup while this site is picked: [accent, text on it].
      theme: { light: ['#cc0000', '#ffffff'], dark: ['#ff4e45', '#1a0505'] },
      features: {
        categories: 'fixed',
        categoryList: YT_CATEGORIES,
        player: ['showElapsed', 'fuzz', 'forwardSeek', 'skipSteps'],
        leaks: ALL_LEAKS,
      },
      rules: {
        ignoreKeywords: [
          '#shorts', 'music video', 'official audio', 'lyrics', 'lyric video', 'full album',
          'soundtrack', 'ost', 'lofi', 'asmr', 'white noise', 'sleep music', 'study with me',
        ],
        // Every category has a level. Stories and contests get the most; vlogs a rounded length.
        ignoreCategories: [
          'Music', 'Howto & Style', 'Education', 'Science & Technology', 'News & Politics',
          'Autos & Vehicles', 'Pets & Animals', 'Nonprofits & Activism',
        ],
        peekCategories: ['People & Blogs', 'Travel & Events'],
        vagueCategories: ['Gaming', 'Entertainment', 'Comedy'],
        protectCategories: ['Film & Animation', 'Sports'],
      },
    },

    twitch: {
      name: 'Twitch VODs',
      template: 'channels', // streamers are channels; the game is the category
      experimental: true,
      theme: { light: ['#772ce8', '#ffffff'], dark: ['#bf94ff', '#170a2e'] },
      features: {
        categories: 'free', // the game, typed in: Twitch has thousands
        // The watched bar on cards needs a signed-in account; chapters are the games played.
        leaks: ['thumbnailProgress', 'chapters', 'hoverToReveal'],
      },
      rules: {
        protectKeywords: ['any%', '100%', 'no hit', 'hitless', 'marathon'],
        // Nearly every Twitch VOD is a game and a VOD: these would overrule the game rules
        // ("Just Chatting about the new game"). The game (category) decides instead.
        drop: { protectKeywords: ['game', 'gameplay', 'vod'] },
        ignoreKeywords: ['just chatting', 'ama', 'coding', 'programming', 'dev stream'],
        protectCategories: ['Sports', 'Special Events', 'Chess', 'Poker'],
        ignoreCategories: [
          'Just Chatting', 'Talk Shows & Podcasts', 'Music', 'ASMR', 'Art', 'Makers & Crafting',
          'Software and Game Development', 'Science & Technology', 'Food & Drink', 'Politics',
          'Fitness & Health',
        ],
      },
    },

    netflix: {
      name: 'Netflix',
      template: 'streaming',
      experimental: true,
      theme: { light: ['#b20710', '#ffffff'], dark: ['#f5404a', '#1a0204'] },
      features: {
        // Our bar and skip buttons seek through Netflix's player (content/main-world/netflix-bridge.js),
        // and runtimes on cards get stand-ins. Netflix shows no elapsed time to keep or hide.
        // A series' size ("5 Seasons", the episode list down to the finale) uses the
        // playlist switches (options.js words them for Netflix).
        styles: true,
        leaks: ['thumbnailProgress', 'hoverToReveal', 'playlists', 'playlistPosition', 'playlistUpcoming'],
        bar: ['off', 'fuzzy', 'decoy', 'native'],
        player: ['fuzz', 'forwardSeek', 'skipSteps'],
      },
    },
    prime: {
      name: 'Prime Video',
      template: 'streaming',
      experimental: true,
      theme: { light: ['#0b72a8', '#ffffff'], dark: ['#1ab7ea', '#00171f'] },
      features: {
        // Like Netflix, but Prime's player lets a script set video.currentTime, and it shows
        // the elapsed time (kept or hidden). Each season is a page of its own.
        styles: true,
        leaks: ['thumbnailProgress', 'hoverToReveal', 'playlists', 'playlistPosition', 'playlistUpcoming'],
        bar: ['off', 'fuzzy', 'decoy', 'native'],
        player: ['showElapsed', 'fuzz', 'forwardSeek', 'skipSteps'],
      },
    },
    hotstar: {
      name: 'JioHotstar',
      template: 'streaming',
      experimental: true,
      theme: { light: ['#b8146f', '#ffffff'], dark: ['#ff70c0', '#25041a'] }, // the magenta end of its Watch button's gradient (Prime is the blue one)
      features: {
        // Like Netflix: the player shows only the time remaining, no elapsed time to keep.
        // Its video can be sought directly (as on Prime). Season tabs on a show's page.
        styles: true,
        leaks: ['thumbnailProgress', 'hoverToReveal', 'playlists', 'playlistPosition', 'playlistUpcoming'],
        bar: ['off', 'fuzzy', 'decoy', 'native'],
        player: ['fuzz', 'forwardSeek', 'skipSteps'],
      },
    },
  };

  const uniq = (list) => [...new Set(list)];

  function build(id, def) {
    const t = TEMPLATES[def.template];
    const rules = structuredClone(t.rules);
    const drop = (def.rules && def.rules.drop) || {};
    for (const [k, v] of Object.entries(def.rules || {})) {
      if (k === 'drop') continue;
      rules[k] = Array.isArray(rules[k]) ? uniq([...rules[k], ...v]) : v;
    }
    for (const [k, gone] of Object.entries(drop)) rules[k] = rules[k].filter((x) => !gone.includes(x));
    return Object.freeze({
      id,
      name: def.name,
      template: def.template,
      experimental: !!def.experimental,
      theme: def.theme || null,
      features: Object.freeze({ ...t.features, ...(def.features || {}) }),
      rules: Object.freeze(rules),
      // What a site starts with, where it differs from settings.js DEFAULTS: its level,
      // switches, player and leaks (SITE_FIELDS), e.g. { preset: 'vague', player: { … } }.
      settings: Object.freeze(structuredClone({ ...(t.settings || {}), ...(def.settings || {}) })),
    });
  }

  const SITES = Object.freeze(Object.fromEntries(Object.entries(DEFS).map(([id, def]) => [id, build(id, def)])));
  const IDS = Object.keys(SITES);

  /** A site's definition, or undefined. */
  const get = (id) => SITES[id];
  /** id → name, in the order sites are listed. */
  const NAMES = Object.freeze(Object.fromEntries(IDS.map((id) => [id, SITES[id].name])));
  /** A fresh copy of a site's default rules. */
  const defaultRules = (id) => structuredClone(SITES[id] ? SITES[id].rules : TEMPLATES.channels.rules);
  /** A fresh copy of what a site starts with beyond the shared defaults (see build). */
  const defaultSettings = (id) => structuredClone(SITES[id] ? SITES[id].settings : {});
  /**
   * Whether a site has a feature: has(id, 'channels'), has(id, 'bar', 'fuzzy'),
   * has(id, 'leaks', 'chapters'), has(id, 'categories', 'free').
   */
  function has(id, feature, item) {
    const f = SITES[id] && SITES[id].features[feature];
    if (item === undefined) return !!f;
    return Array.isArray(f) ? f.includes(item) : f === item;
  }

  /**
   * Gives a page (the popup, the settings page) a site's accent colours, or the usual ones
   * for null. Sets --site-* on <html>; ui.css switches --accent over to them, light or dark.
   */
  function applyTheme(root, id) {
    const theme = SITES[id] && SITES[id].theme;
    if (!theme) {
      delete root.dataset.theme;
      return;
    }
    root.dataset.theme = id;
    root.style.setProperty('--site-accent', theme.light[0]);
    root.style.setProperty('--site-ink', theme.light[1]);
    root.style.setProperty('--site-accent-dark', theme.dark[0]);
    root.style.setProperty('--site-ink-dark', theme.dark[1]);
  }

  return { applyTheme, TEMPLATES, SITES, IDS, NAMES, YT_CATEGORIES, ALL_LEAKS, get, has, defaultRules, defaultSettings };
});
