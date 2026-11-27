/*
 * Maths for the fake progress bar.
 *
 * The bar is drawn against a "ceiling" that is longer than the real video, so its
 * position tells you how much you've watched but not how much is left.
 *   fixed: ceiling = N minutes (default 3h). Videos longer than ~90% of it get a
 *          randomly padded ceiling instead, so a full bar never means "ending now".
 *   fuzzy: ceiling = duration × random factor (default 1.3–2.2), seeded by video id
 *          so it's stable across reloads but differs between videos.
 *   decoy: ceiling = the decoy length (abstract-time.decoySeconds), which may be SHORTER
 *          than the video: the bar can fill up early ("overtime") or the video can end
 *          with the bar only part-way. `cfg` must then include the display settings.
 */
(function (root, factory) {
  const mod = factory(typeof module === 'object' && module.exports ? require('./abstract-time.js') : root.Obf.abstractTime);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.Obf = root.Obf || {}).fakebarMath = mod;
})(globalThis, function (AT) {
  // FNV-1a string hash → mulberry32 PRNG, so a given key always gives the same sequence.
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  function seededRandom(key) {
    let a = hash(String(key));
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function fuzzFactor(key, cfg) {
    const lo = Math.max(1.05, Number(cfg.fuzzMin) || 1.3);
    const hi = Math.max(lo, Number(cfg.fuzzMax) || 2.2);
    return lo + seededRandom(key)() * (hi - lo);
  }

  /**
   * The length the full bar stands for. Padded ('fuzzy'): 1.3–2.2× the video (a different
   * amount per video), so the end is never at the right edge. Subversion ('decoy'): the
   * decoy length, which can be shorter than the video (the bar then fills early and pulses).
   * @returns {number|null} seconds, or null when there's no finite duration (live streams)
   *          and no bar should be drawn.
   */
  function computeCeiling(duration, cfg, key) {
    if (!Number.isFinite(duration) || duration <= 0) return null;
    if (cfg.progressBar === 'decoy') return AT.decoySeconds(duration, key, cfg, 0);
    return duration * fuzzFactor(key, cfg);
  }

  /** Fraction of the bar to fill for a time. Never reaches 1. */
  function toFraction(t, ceiling) {
    if (!ceiling || !Number.isFinite(t)) return 0;
    return Math.min(Math.max(t / ceiling, 0), 0.999);
  }

  /**
   * Converts a click on the bar into a seek target.
   * @returns {{time: number, limited: boolean}} limited=true when the target was pulled back.
   */
  function fromFraction(fraction, { ceiling, duration, maxWatched, forwardSeek }) {
    const wanted = Math.max(0, Math.min(1, fraction)) * ceiling;
    let time = wanted;
    let limited = false;
    if (forwardSeek !== 'free') {
      const limit = Math.max(0, maxWatched || 0);
      if (time > limit) {
        time = limit;
        limited = true;
      }
    }
    const end = Math.max(0, duration - 0.5);
    if (time > end) {
      time = end;
      limited = true;
    }
    return { time, limited };
  }

  return { hash, seededRandom, fuzzFactor, computeCeiling, toFraction, fromFraction };
});
