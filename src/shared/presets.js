/*
 * Obfuscation levels: named bundles of settings a user can pick in one click.
 * A level only touches the "what you see" settings listed in PRESET_FIELDS; tuning
 * (labels, rounding, decoy spread, rules, sites, skip steps…) is left alone, so a
 * technical user's tweaks survive switching levels.
 *
 * Time left (display.showTimeLeft), colour coding (display.colorCode) and Subversion
 * (display.decoy) are switches on top of a level, not levels: they are deliberately not in
 * PRESET_FIELDS, so flipping one keeps the level and switching levels keeps the switch.
 * The progress bar (player.progressBar, player.showBar) is its own setting the same way.
 */
(function (root, factory) {
  const mod = factory(typeof module === 'object' && module.exports ? require('./settings.js') : root.Obf.settings);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.Obf = root.Obf || {}).presets = mod;
})(globalThis, function (S) {
  const LEAK_FIELDS = [
    'leaks.thumbnailProgress', 'leaks.chapters', 'leaks.heatmap', 'leaks.commentTimestamps',
    'leaks.descriptionTimestamps', 'leaks.transcript', 'leaks.endScreen',
  ];
  const allLeaks = (on) => Object.fromEntries(LEAK_FIELDS.map((f) => [f, on]));

  const PRESETS = [
    {
      id: 'peek',
      name: 'Rounding',
      level: 1,
      tagline: 'Rounded times',
      description: 'Lengths are rounded ("~20 min"). You get a feel for how long something is, never the exact end.',
      patch: {
        'display.thumbnails': 'rounded',
        'display.playerTotal': 'rounded',
        'display.timeLeft': 'rounded',
        'player.showElapsed': true,
        ...allLeaks(false),
        'leaks.heatmap': true,
        'leaks.endScreen': true,
      },
    },
    {
      id: 'vague',
      name: 'Vague',
      level: 2,
      tagline: 'Words, not numbers',
      description: 'Lengths become words like "Short" or "Long", and time left reads "Under an hour". Chapters and timestamps are hidden.',
      patch: {
        'display.thumbnails': 'vague',
        'display.playerTotal': 'vague',
        'display.timeLeft': 'vague',
        'player.showElapsed': true,
        ...allLeaks(true),
      },
    },
    {
      id: 'blackout',
      name: 'Blackout',
      level: 3,
      tagline: 'Nothing at all',
      description: 'No lengths and no time left: only how long you have watched.',
      patch: {
        'display.thumbnails': 'hidden',
        'display.playerTotal': 'hidden',
        'display.timeLeft': 'off',
        'player.showElapsed': true,
        ...allLeaks(true),
      },
    },
  ];

  // "Off" sits before level 1 in the pickers. It is the master switch (settings.enabled),
  // not a preset: nothing is patched, so turning back on returns to exactly what was set.
  const OFF = {
    id: 'off',
    name: 'Off',
    level: 0,
    tagline: 'Nothing hidden',
    description: 'Obfuscator does nothing: every length, bar and count shows as normal. Your level and settings are kept for when you pick a level again.',
  };
  /** Everything the level pickers offer, least to most hidden. */
  const LEVELS = [OFF, ...PRESETS];

  const PRESET_FIELDS = Object.keys(PRESETS[0].patch);
  const byId = (id) => PRESETS.find((p) => p.id === id) || null;

  /** Settings with a level applied (only PRESET_FIELDS change). */
  function apply(settings, id) {
    const preset = byId(id);
    if (!preset) return settings;
    let out = settings;
    for (const [path, value] of Object.entries(preset.patch)) out = S.setPath(out, path, value);
    return S.setPath(out, 'preset', id);
  }

  function matches(settings, id) {
    const preset = byId(id);
    return !!preset && Object.entries(preset.patch).every(([path, v]) => S.getPath(settings, path) === v);
  }

  /** The level the settings currently equal, or 'custom'. Prefers the last one picked. */
  function detect(settings) {
    if (matches(settings, settings.preset)) return settings.preset;
    const hit = PRESETS.find((p) => matches(settings, p.id));
    return hit ? hit.id : 'custom';
  }

  /** Which preset fields differ from the given level (for "Custom: 2 changes" hints). */
  function differences(settings, id) {
    const preset = byId(id);
    if (!preset) return [];
    return Object.entries(preset.patch)
      .filter(([path, v]) => S.getPath(settings, path) !== v)
      .map(([path]) => path);
  }

  /** False when Obfuscator is off everywhere, or (given a site) off on that site. */
  function isOn(settings, site) {
    return settings.enabled !== false && !(site && settings.sites && settings.sites[site] === false);
  }

  /** What the picker should show as selected: 'off', a level id, or 'custom'. */
  function current(settings, site) {
    return isOn(settings, site) ? detect(settings) : 'off';
  }

  /**
   * Picks a stop on the scale. For a site, 'off' switches just that site off; without one
   * it switches Obfuscator off. A level applies it and switches back on.
   */
  function choose(settings, id, site) {
    if (id === 'off') return S.setPath(settings, site ? `sites.${site}` : 'enabled', false);
    let out = S.setPath(apply(settings, id), 'enabled', true);
    if (site) out = S.setPath(out, `sites.${site}`, true);
    return out;
  }

  /**
   * False when no length is shown anywhere (e.g. Blackout). The Decoy and colour switches
   * then have nothing to work on, so the UI greys them out.
   */
  function showsLengths(settings) {
    const d = settings.display;
    return d.thumbnails !== 'hidden' || d.playerTotal !== 'hidden' || showsTimeLeft(settings);
  }

  /** True when the level has a time-left style (the Time left switch then has something to hide). */
  function hasTimeLeft(settings) {
    return settings.display.timeLeft !== 'off';
  }

  /** True when time left actually shows: the level has a style and the switch is on. */
  function showsTimeLeft(settings) {
    return hasTimeLeft(settings) && settings.display.showTimeLeft !== false;
  }

  return { PRESETS, OFF, LEVELS, PRESET_FIELDS, byId, apply, matches, detect, differences, current, choose, isOn, showsLengths, hasTimeLeft, showsTimeLeft };
});
