/*
 * Decides whether a given video should be protected.
 * `settings.rules` are the rules of the video's own site (settings.forSite); each site starts
 * from its template's defaults (shared/sites.js).
 * Precedence (first match wins):
 *   extension off → one-off reveal → "never" channel → "always" channel → site off
 *   → video type hiding off ("always") → category (Off / Rounding / Vague / Blackout lists)
 *   → Off keyword → Blackout keyword → `unsure` fallback.
 * Each video type rule carries a level: Off shows the length, the others hide it at that
 * level whatever the site's own level is (`level` in the result, as for a channel's own).
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.Obf = root.Obf || {}).rules = mod;
})(globalThis, function () {
  const norm = (s) =>
    String(s || '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\u2018\u2019\u02bc]/g, "'") // curly apostrophes: "let’s play" is "let's play"
      .replace(/^@/, '')
      .replace(/\s+/g, ' ')
      .trim();

  /** Does a channel list entry ({id?, name, handle?}) refer to this video's channel? */
  function channelMatches(entry, meta) {
    if (!entry) return false;
    if (entry.id && meta.channelId && entry.id === meta.channelId) return true;
    const names = [entry.name, entry.handle].map(norm).filter(Boolean);
    if (!names.length) return false;
    return [meta.channel, meta.channelHandle].some((c) => c && names.includes(norm(c)));
  }

  const kwCache = new Map();
  function keywordRegex(kw) {
    let re = kwCache.get(kw);
    if (!re) {
      // A space or hyphen in a keyword matches any run of them, or none: "semi final" finds
      // "semi-final", "Semi Final" and "semifinal".
      const escaped = norm(kw)
        .split(/[\s-]+/)
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('[\\s-]*');
      // Unicode-aware "word" boundaries so "vs" doesn't match "canvas".
      re = new RegExp('(?<![\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])', 'u');
      kwCache.set(kw, re);
    }
    return re;
  }

  function findKeyword(list, title) {
    const t = norm(title);
    if (!t) return null;
    return (list || []).find((kw) => norm(kw) && keywordRegex(kw).test(t)) || null;
  }

  /**
   * @param {object} meta  { site, videoId?, title?, channel?, channelId?, channelHandle?, category? }
   * @param {object} settings  merged settings
   * @param {object} [opts] { revealedVideoId }
   * @returns {{protect: boolean, reason: string, rule: string, level?: string|null}}
   *   level: the channel's own level ('peek' | 'vague' | 'blackout') when it has custom rules
   */
  /** Levels a channel can have of its own (Off is "Never hide"). */
  const CHANNEL_LEVELS = ['peek', 'vague', 'blackout'];
  const LEVEL_NAMES = { off: 'Off', peek: 'Rounding', vague: 'Vague', blackout: 'Blackout' };
  /** The category lists, checked in this order; each holds the categories at that level. */
  const CATEGORY_LISTS = [['ignoreCategories', 'off'], ['peekCategories', 'peek'], ['vagueCategories', 'vague'], ['protectCategories', 'blackout']];
  /** What "When nothing matches" can say besides 'protect' (the site's level). */
  const UNSURE_LEVELS = { reveal: 'off', peek: 'peek', vague: 'vague', blackout: 'blackout' };

  /** Is `category` in a category list? Names typed in by hand (Twitch games) match loosely. */
  const inCategories = (list, category) => (list || []).some((c) => norm(c) === norm(category));

  function decide(meta, settings, opts = {}) {
    // No rules: a page outside any site. Hide, the safe choice.
    const r = settings.rules || { mode: 'always', alwaysChannels: [], neverChannels: [] };
    const yes = (rule, reason) => ({ protect: true, rule, reason });
    const no = (rule, reason) => ({ protect: false, rule, reason });

    if (!settings.enabled) return no('disabled', 'Obfuscator is turned off');
    // A site set to Off still hides the channels given custom rules (the master switch doesn't).
    const siteOff = !!meta.site && settings.sites[meta.site] === false;
    if (opts.revealedVideoId && meta.videoId && opts.revealedVideoId === meta.videoId)
      return no('revealed', 'You chose to show it');

    const never = r.neverChannels.find((e) => channelMatches(e, meta));
    if (never) return no('channel-never', 'This channel is set to never hide');
    // A channel with custom rules is always hidden, at its own level if it has one.
    const always = r.alwaysChannels.find((e) => channelMatches(e, meta));
    if (always) {
      // "The site's level" means nothing while the site is off: hide it all then.
      const level = CHANNEL_LEVELS.includes(always.level) ? always.level : siteOff ? 'blackout' : null;
      const name = level && LEVEL_NAMES[level];
      return { ...yes('channel-always', level ? `This channel's own level: ${name}` : 'This channel is set to always hide'), level };
    }

    if (siteOff) return no('site', 'Obfuscator is off on this site');

    if (r.mode !== 'auto') return yes('mode', 'Video type hiding is off: every video hidden');

    // A video type rule at a level: Off shows the length, any other level hides it at that one.
    const at = (rule, level, reason) =>
      level === 'off' ? no(rule, reason) : { ...yes(rule, `${reason}: ${LEVEL_NAMES[level]}`), level };

    if (meta.category) {
      for (const [list, level] of CATEGORY_LISTS)
        if (inCategories(r[list], meta.category)) return at(level === 'off' ? 'category-ignore' : 'category-protect', level, `Category: ${meta.category}`);
    }

    const ign = findKeyword(r.ignoreKeywords, meta.title);
    if (ign) return at('keyword-ignore', 'off', `Title contains "${ign}"`);
    const pro = findKeyword(r.protectKeywords, meta.title);
    if (pro) return at('keyword-protect', 'blackout', `Title contains "${pro}"`);

    const fallback = UNSURE_LEVELS[r.unsure];
    if (fallback) return at('unsure', fallback, fallback === 'off' ? 'No rule matched, so it shows' : 'No rule matched');
    return yes('unsure', 'No rule matched, so it hides');
  }

  return { decide, channelMatches, findKeyword, norm, CHANNEL_LEVELS, LEVEL_NAMES, CATEGORY_LISTS, UNSURE_LEVELS };
});
