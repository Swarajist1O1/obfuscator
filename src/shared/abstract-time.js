/*
 * Turns real durations into less revealing ones. Used for thumbnail badges, the player
 * clock and the "time left" readout. Every function is pure so it can be unit-tested.
 *
 * Styles:
 *   exact    "23:47"                 (a clock)
 *   rounded  "~25 min"               (coarse buckets; see ROUNDING)
 *   vague    "Long"                  (words from user-editable thresholds)
 *   acts     "Act II"                (time-left only: where you are in a 3-act shape)
 *   hidden / off                     (nothing shown)
 *
 * Decoy (cfg.decoy, "false intelligence") is not a style: when on, every style above is
 * computed from a believable but deliberately wrong length instead of the real one.
 * Colour coding (cfg.colorCode) tints whatever is shown by how long it is.
 */
(function (root, factory) {
  const mod = factory(typeof module === 'object' && module.exports ? require('./timestamps.js') : root.Obf.timestamps);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.Obf = root.Obf || {}).abstractTime = mod;
})(globalThis, function (T) {
  // [upper bound in seconds, step in seconds]: values below the bound round to the step.
  const ROUNDING = {
    fine: [[600, 60], [3600, 300], [Infinity, 600]],
    normal: [[300, 60], [1800, 300], [7200, 900], [Infinity, 1800]],
    coarse: [[1800, 600], [7200, 1800], [Infinity, 3600]],
  };

  /** "1 hr 30 min", "45 min", "2 hr", "40 sec" */
  function humanize(secs) {
    secs = Math.max(0, Math.round(secs));
    if (secs < 60) return `${secs} sec`;
    const h = Math.floor(secs / 3600);
    const m = Math.round((secs % 3600) / 60);
    if (!h) return `${m} min`;
    return m ? `${h} hr ${m} min` : `${h} hr`;
  }

  function roundSeconds(secs, rounding = 'normal') {
    const table = ROUNDING[rounding] || ROUNDING.normal;
    const step = table.find(([limit]) => secs < limit)[1];
    return Math.max(step, Math.round(secs / step) * step);
  }

  function roundedText(secs, rounding) {
    return '~' + humanize(roundSeconds(secs, rounding));
  }

  function normBuckets(buckets) {
    return (Array.isArray(buckets) ? buckets : [])
      .filter((b) => b && typeof b.label === 'string' && b.label.trim())
      .map((b) => ({ max: Number(b.max) > 0 ? Number(b.max) : Infinity, label: b.label.trim() }))
      .sort((a, b) => a.max - b.max);
  }

  /**
   * Finds the bucket whose `max` (seconds, or fraction for acts) is the first one above
   * the value. Entries with max null/0/missing are "and above". Tolerates junk input.
   * Returns { index, count, label } or null when there are no usable buckets.
   */
  function bucketIndex(value, buckets) {
    const list = normBuckets(buckets);
    if (!list.length) return null;
    let index = list.findIndex((b) => value < b.max);
    if (index < 0) index = list.length - 1;
    return { index, count: list.length, label: list[index].label };
  }

  function bucketLabel(value, buckets) {
    const b = bucketIndex(value, buckets);
    return b ? b.label : null;
  }

  // ---- colour coding: short → long ----
  const COLOR_SCHEMES = {
    // Light green → green → amber → red: reads as "quick" to "big time commitment".
    heat: ['#bbf7d0', '#4ade80', '#fbbf24', '#f87171'],
    // The same the other way round: red for short, green for long.
    heatReverse: ['#f87171', '#fbbf24', '#4ade80', '#bbf7d0'],
    // Viridis: gets steadily darker, so it also works without telling red from green.
    viridis: ['#fde725', '#7ad151', '#22a884', '#2a788e', '#414487', '#440154'],
  };

  const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  function luminance([r, g, b]) {
    const lin = (c) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  /** Colour at position t (0 = shortest, 1 = longest): { bg, fg }, fg chosen for contrast. */
  function rampColor(t, scheme) {
    const stops = (COLOR_SCHEMES[scheme] || COLOR_SCHEMES.heat).map(hexToRgb);
    const x = Math.min(1, Math.max(0, Number(t) || 0)) * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(x));
    const rgb = stops[i].map((c, k) => Math.round(c + (stops[i + 1][k] - c) * (x - i)));
    const bg = '#' + rgb.map((c) => c.toString(16).padStart(2, '0')).join('');
    // Black or white text, whichever contrasts more with the background.
    return { bg, fg: luminance(rgb) > 0.179 ? '#0f0f0f' : '#ffffff' };
  }

  /** Colour for a value among buckets (first bucket = start of the ramp, last = end), or null. */
  function bucketColor(value, buckets, cfg = {}) {
    if (!cfg.colorCode) return null;
    const b = bucketIndex(value, buckets);
    return b ? rampColor(b.count > 1 ? b.index / (b.count - 1) : 0, cfg.colorScheme) : null;
  }

  // ---- decoys: seeded so the same video always gets the same lie ----
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }
  /** Deterministic value in [-1, 1]. */
  function signedRand(key) {
    let t = (hash(key) + 0x6d2b79f5) | 0;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  }
  /** Signed error for knot i: its size is between lo and hi, so a decoy is always noticeably off. */
  function knot(key, i, lo, hi) {
    const u = signedRand(`${key}#${i}`);
    return Math.sign(u || 1) * (lo + (hi - lo) * Math.abs(u));
  }

  /** The configured error range as fractions [lo, hi], repaired if out of bounds or reversed. */
  function decoyRange({ decoyMin, decoyMax } = {}) {
    const num = (v, fallback) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : fallback);
    const hi = Math.min(0.9, Math.max(0.05, num(decoyMax, 0.5)));
    const lo = Math.min(hi, Math.max(0, num(decoyMin, 0.15)));
    return [lo, hi];
  }

  /**
   * Fake total length: wrong by between decoyMin and decoyMax of the real length, shorter
   * or longer. Without drift it is fixed per video. With drift it wanders smoothly as
   * playback goes on (new target every `driftSeconds`), like an estimate that keeps
   * being revised — sometimes too short, sometimes too long.
   */
  function decoySeconds(secs, key, cfg = {}, elapsed = 0) {
    if (!Number.isFinite(secs) || secs <= 0) return secs;
    const [lo, hi] = decoyRange(cfg);
    let n;
    if (!cfg.decoyDrift) {
      n = knot(key, 0, lo, hi);
    } else {
      const x = Math.max(0, elapsed) / Math.max(10, Number(cfg.decoyDriftSeconds) || 120);
      const i = Math.floor(x);
      const f = (1 - Math.cos((x - i) * Math.PI)) / 2; // cosine ease between knots
      n = knot(key, i, lo, hi) * (1 - f) + knot(key, i + 1, lo, hi) * f;
    }
    // Seeded extra seconds so decoy clocks don't all end in :00 (scaled down for short videos).
    const jitter = signedRand(key + '#s') * Math.min(30, secs * 0.05);
    let d = Math.max(5, Math.round(secs * (1 + n) + jitter));
    // Never land on the real length (only possible for very short videos).
    if (Math.abs(d - secs) < 1) d = Math.max(5, Math.round(secs) + (n < 0 ? -2 : 2));
    return d;
  }

  /**
   * The decoy as seen while watching. When playback runs past a (too short) decoy the
   * estimate is revised upward in steps, like a real estimate would be, instead of
   * sitting on "any minute now" until the real end. Revisions are seeded, so they can
   * still land before or after the true ending.
   */
  function liveDecoySeconds(secs, key, cfg = {}, elapsed = 0) {
    const d = decoySeconds(secs, key, cfg, elapsed);
    if (!Number.isFinite(d) || elapsed < d - 10) return d;
    const step = Math.max(60, secs * 0.15);
    const k = Math.floor((elapsed - d + 10) / step);
    return Math.round(d + (k + 1) * step + step * 0.6 * Math.abs(signedRand(`${key}#over${k}`)));
  }

  /** A length (seconds) written in the given style, or null when nothing should be shown. */
  function formatLength(secs, style, cfg = {}) {
    switch (style) {
      case 'exact':
        return T.formatClock(secs);
      case 'rounded':
        return roundedText(secs, cfg.rounding);
      case 'vague':
        return bucketLabel(secs, cfg.durationLabels);
      default:
        return null;
    }
  }

  /** The total a thumbnail describes: the real one, or its decoy when Decoy is on. */
  function shownDuration(secs, cfg, key) {
    return cfg.decoy ? decoySeconds(secs, key, cfg) : secs;
  }

  /** The total the player describes right now. A decoy may drift, but never below elapsed. */
  function shownPlayerTotal(elapsed, total, cfg, key) {
    if (!cfg.decoy) return total;
    return Math.max(liveDecoySeconds(total, key, cfg, elapsed), Math.ceil(elapsed || 0));
  }

  /** Text for a total length (thumbnail badges). With cfg.decoy it describes the decoy length. */
  function formatDuration(secs, style, cfg = {}, key = '') {
    if (!Number.isFinite(secs) || secs <= 0) return null;
    return formatLength(shownDuration(secs, cfg, key), style, cfg);
  }

  /** Text for the player's total ("4:12 / ___"). */
  function formatPlayerTotal(elapsed, total, style, cfg = {}, key = '') {
    if (!Number.isFinite(total) || total <= 0) return null;
    return formatLength(shownPlayerTotal(elapsed, total, cfg, key), style, cfg);
  }

  /** Seconds left according to what is shown (the decoy total when Decoy is on). */
  function shownTimeLeft(elapsed, total, cfg, key) {
    const shown = cfg.decoy ? liveDecoySeconds(total, key, cfg, elapsed) : total;
    return { shown, left: Math.max(0, shown - elapsed) };
  }

  /** Text for "time left", or null. `total` is the real duration. */
  function formatTimeLeft(elapsed, total, style, cfg = {}, key = '') {
    if (cfg.showTimeLeft === false) return null; // the Time left switch is off
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(elapsed)) return null;
    const { shown, left } = shownTimeLeft(elapsed, total, cfg, key);
    switch (style) {
      case 'exact':
        return `${T.formatClock(left)} left`;
      case 'rounded':
        return left < 60 ? 'Under a minute left' : `${roundedText(left, cfg.rounding)} left`;
      case 'vague':
        return bucketLabel(left, cfg.timeLeftLabels);
      case 'acts':
        return bucketLabel(Math.min(0.999, elapsed / shown), cfg.acts);
      default:
        return null;
    }
  }

  // Colours (cfg.colorCode) are always worked out from the same number as the text next to
  // them, so a colour never says more than the wording does, and never contradicts a decoy.

  /** Colour for a thumbnail badge, or null. */
  function durationColor(secs, cfg = {}, key = '') {
    if (!Number.isFinite(secs) || secs <= 0) return null;
    return bucketColor(shownDuration(secs, cfg, key), cfg.durationLabels, cfg);
  }

  /** Colour for the player's total, or null. */
  function playerTotalColor(elapsed, total, cfg = {}, key = '') {
    if (!Number.isFinite(total) || total <= 0) return null;
    return bucketColor(shownPlayerTotal(elapsed, total, cfg, key), cfg.durationLabels, cfg);
  }

  /** Colour for "time left", or null (acts have no amount of time to colour). */
  function timeLeftColor(elapsed, total, style, cfg = {}, key = '') {
    if (cfg.showTimeLeft === false) return null;
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(elapsed)) return null;
    const { left } = shownTimeLeft(elapsed, total, cfg, key);
    // Words use their own table, so the colour changes exactly when the word does.
    if (style === 'vague') return bucketColor(left, cfg.timeLeftLabels, cfg);
    if (style === 'rounded' || style === 'exact') return bucketColor(left, cfg.durationLabels, cfg);
    return null;
  }

  /** True when our own badge/clock must replace the site's even for the plain clock style. */
  function replacesClock(cfg = {}) {
    return !!(cfg.decoy || cfg.colorCode);
  }

  /**
   * A playlist's size on its thumbnail ("62 videos"), told like lengths are at each level:
   * exact/clock → "62 videos", rounded (Rounding) → "~60 videos", vague → "Long playlist",
   * hidden (Blackout) → just "Playlist".
   */
  function playlistCountText(count, style) {
    const n = Math.round(Number(count));
    if (!(n > 0)) return 'Playlist';
    switch (style) {
      case 'exact':
      case 'clock':
        return `${n} video${n === 1 ? '' : 's'}`;
      case 'rounded': {
        if (n <= 5) return 'A few videos';
        const step = n < 20 ? 5 : n < 200 ? 10 : n < 1000 ? 50 : 100;
        return `~${Math.max(step, Math.round(n / step) * step)} videos`;
      }
      case 'vague':
        return ['Short playlist', 'Medium playlist', 'Long playlist', 'Very long playlist'][playlistStep(n)];
      default:
        return 'Playlist';
    }
  }

  /** 0–3: short (up to 10 videos), medium (30), long (100), very long. */
  function playlistStep(n) {
    return n <= 10 ? 0 : n <= 30 ? 1 : n <= 100 ? 2 : 3;
  }

  /**
   * Colour for a playlist's size with colour coding on: the same four steps as its words,
   * on the same short → long scale as lengths. None when the size isn't shown (Blackout).
   */
  function playlistCountColor(count, style, cfg = {}) {
    const n = Math.round(Number(count));
    if (!cfg.colorCode || !(n > 0) || !['exact', 'clock', 'rounded', 'vague'].includes(style)) return null;
    return rampColor(playlistStep(n) / 3, cfg.colorScheme);
  }

  return {
    playlistCountText, playlistCountColor,
    ROUNDING, COLOR_SCHEMES, humanize, roundSeconds, roundedText, bucketIndex, bucketLabel,
    rampColor, bucketColor, signedRand, decoyRange, decoySeconds, liveDecoySeconds,
    formatDuration, formatTimeLeft, formatPlayerTotal,
    durationColor, playerTotalColor, timeLeftColor, replacesClock,
  };
});
