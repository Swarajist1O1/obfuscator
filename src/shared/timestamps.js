/*
 * Recognises text that reveals how long a video is: clock-style timestamps
 * ("12:34", "1:02:03") and runtime phrases ("1h 47m", "52 min", "2 hours").
 * Works in content scripts (attaches to globalThis.Obf) and in Node tests.
 */
(function (root, factory) {
  const mod = factory();
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else (root.Obf = root.Obf || {}).timestamps = mod;
})(globalThis, function () {
  // h:mm:ss or m:ss, not part of a longer number/clock sequence.
  const CLOCK = '(?:\\d{1,2}:)?\\d{1,2}:\\d{2}';
  const CLOCK_EXACT = new RegExp('^\\s*' + CLOCK + '\\s*$');

  const H = '\\d+\\s*(?:h|hr|hrs|hour|hours)\\.?';
  const M = '\\d+\\s*(?:m|min|mins|minute|minutes)\\.?';
  const S = '\\d+\\s*(?:s|sec|secs|second|seconds)\\.?';
  const SEP = '\\s*,?\\s*(?:and\\s+)?';
  // At least one unit, in h → m → s order, each optional.
  const PHRASE_EXACT = new RegExp(
    '^\\s*(?=\\d)(?:' + H + ')?' + SEP + '(?:' + M + ')?' + SEP + '(?:' + S + ')?\\s*$',
    'i'
  );

  /** True when the whole string is a clock timestamp, e.g. "12:34". */
  function isClock(text) {
    return typeof text === 'string' && CLOCK_EXACT.test(text) && validClock(text.trim());
  }

  /** True when the whole string is a runtime phrase, e.g. "1h 47m" or "45 min". */
  function isRuntimePhrase(text) {
    if (typeof text !== 'string' || !/\d/.test(text)) return false;
    const t = text.trim();
    if (!/[a-z]/i.test(t)) return false; // bare numbers are not runtimes
    return PHRASE_EXACT.test(t);
  }

  const COUNT_EXACT = /^\s*\d[\d,.\s]*[KkMm]?\s*(?:videos?|episodes?|parts?|lessons?)\s*$/i;

  /** True when the whole string is a playlist size, e.g. "86 videos". */
  function isVideoCount(text) {
    return typeof text === 'string' && COUNT_EXACT.test(text);
  }

  // A series' size: "5 Seasons", "1 Season", "8 Episodes", "2 Parts", "3 Volumes", "4 Collections".
  const SERIES_COUNT = /^\s*\d+\s+(seasons?|episodes?|parts?|volumes?|collections?)\s*$/i;
  // A season list entry with its episode count: "Season 1 (8 Episodes)", "Part 2 (5 episodes)".
  const WITH_EPISODES = /^\s*(.*?)\s*\(\s*\d+\s+episodes?\s*\)\s*$/i;
  // A long season split into ranges (Prime Video): "Episodes 49-72"; the last one ends at the
  // season's last episode. Also inside a sentence ("…selector, Episode 1-24 are selected").
  const EPISODE_RANGE = /\b(episodes?\s+\d+)\s*[-–]\s*\d+\b/i;
  // The count as one item of a list in a sentence (JioHotstar's label: "Release Year: 2025,
  // Age Rating: U/A 16+, 3 Seasons, Language: 7 Languages").
  const COUNT_ITEM = /(^|,\s*)\d+\s+(seasons?)(?=\s*(?:,|$))/i;

  /**
   * "5 Seasons" → "? Seasons" (always plural, so "1 Season" looks the same as "5 Seasons");
   * "Season 1 (8 Episodes)" → "Season 1"; "(8 Episodes)" → ""; "Episodes 49-72" → "Episodes 49–?"
   * (anywhere in the text); "…, 3 Seasons, …" → "…, ? Seasons, …". null when the text holds no count.
   */
  function maskSeriesCount(text) {
    if (typeof text !== 'string') return null;
    const m = SERIES_COUNT.exec(text);
    if (m) {
      // Plural ("1 Season" → "? Seasons"), in the site's case ("2 seasons" → "? seasons").
      const word = m[1].toLowerCase().replace(/s$/, '') + 's';
      return '? ' + (m[1][0] === m[1][0].toUpperCase() ? word.charAt(0).toUpperCase() + word.slice(1) : word);
    }
    const e = WITH_EPISODES.exec(text);
    if (e) return e[1];
    if (EPISODE_RANGE.test(text)) return text.trim().replace(EPISODE_RANGE, '$1–?');
    const i = COUNT_ITEM.exec(text);
    return i ? text.trim().replace(COUNT_ITEM, (all, lead, word) => lead + maskSeriesCount('1 ' + word)) : null;
  }

  /** True for an episode range, "Episodes 49-72" (the whole text). */
  function isEpisodeRange(text) {
    return typeof text === 'string' && new RegExp('^\\s*' + EPISODE_RANGE.source + '\\s*$', 'i').test(text);
  }

  /** "3 / 86" or "3/86" → 3 (the current position); null if the text isn't a position. */
  function parsePosition(text) {
    const m = /^\s*(\d+)\s*\/\s*\d+\s*$/.exec(text || '');
    return m ? Number(m[1]) : null;
  }

  // How far you got out of the whole: "34 of 49m", "1h 2m of 1h 58m", "12:30 of 45:00".
  const OF_EXACT = /^\s*(\S.*?)\s+of\s+(\S.*?)\s*$/i;

  /** True when the whole string is progress against a length, e.g. "34 of 49m" (Netflix). */
  function isWatchedOf(text) {
    const m = typeof text === 'string' && OF_EXACT.exec(text);
    if (!m) return false;
    const whole = m[2];
    // The first part can be a bare number of the same unit ("34 of 49m").
    const part = /^\d+$/.test(m[1]) || isClock(m[1]) || isRuntimePhrase(m[1]);
    return part && (isClock(whole) || isRuntimePhrase(whole));
  }

  /** True when the whole string, on its own, reveals a duration. */
  function isDurationText(text) {
    return isClock(text) || isRuntimePhrase(text) || isWatchedOf(text);
  }

  const UNIT_SECS = [[/^h/i, 3600], [/^m/i, 60], [/^s/i, 1]];
  /**
   * A length in seconds from a clock or a runtime phrase: "1:02:03" → 3723, "1h 3m" → 3780,
   * "52 min" → 3120, "2m 15s" → 135. NaN for anything else (including "34 of 49m").
   */
  function parseDuration(text) {
    if (isClock(text)) return parseClock(text);
    if (!isRuntimePhrase(text)) return NaN;
    let secs = 0;
    for (const [, n, unit] of text.matchAll(/(\d+)\s*([a-z]+)/gi)) {
      const u = UNIT_SECS.find(([re]) => re.test(unit));
      if (u) secs += Number(n) * u[1];
    }
    return secs;
  }

  function validClock(t) {
    const parts = t.split(':').map(Number);
    // Seconds (and minutes when hours present) must be < 60.
    if (parts[parts.length - 1] >= 60) return false;
    if (parts.length === 3 && parts[1] >= 60) return false;
    return true;
  }

  /** "1:02:03" → 3723. Returns NaN for anything that is not a clock. */
  function parseClock(text) {
    if (!isClock(text)) return NaN;
    return text.trim().split(':').reduce((acc, n) => acc * 60 + Number(n), 0);
  }

  /** Finds every clock timestamp inside free text. */
  function findClocks(text) {
    const re = new RegExp('(?<![\\d:])' + CLOCK + '(?![\\d:])', 'g');
    const out = [];
    let m;
    while ((m = re.exec(text))) {
      if (validClock(m[0])) out.push({ index: m.index, text: m[0], seconds: parseClock(m[0]) });
    }
    return out;
  }

  /** Replaces every clock timestamp in free text with a mask. */
  function maskClocks(text, mask = '••:••') {
    const hits = findClocks(text);
    if (!hits.length) return { text, count: 0 };
    let out = '';
    let last = 0;
    for (const h of hits) {
      out += text.slice(last, h.index) + mask;
      last = h.index + h.text.length;
    }
    return { text: out + text.slice(last), count: hits.length };
  }

  /** Formats seconds as m:ss / h:mm:ss (used for elapsed-time labels). */
  function formatClock(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
    const s = Math.floor(seconds % 60);
    const m = Math.floor((seconds / 60) % 60);
    const h = Math.floor(seconds / 3600);
    const ss = String(s).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  }

  // ---------- Which way a playlist runs ----------
  // "S01E05", then "Part 13", "Ep. 5", "Episode 5", "Chapter 3", "Day 4", "Vol 2", "#13".
  const EPISODE = [
    /\bS\d{1,2}\s*E(\d{1,4})\b/i,
    /(?:\b(?:part|pt|episode|ep|chapter|ch|day|vol|volume)\.?\s*|#)(\d{1,4})\b/i,
  ];
  /** The part number in a video title ("… Part 13 …" → 13), or null. */
  function episodeNumber(title) {
    if (typeof title !== 'string') return null;
    for (const re of EPISODE) {
      const m = re.exec(title);
      if (m) return Number(m[1]);
    }
    return null;
  }

  const AGE = /(\d+)\s*(years?|yrs?|y|months?|mo|weeks?|wks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\s+ago\b/i;
  /** "3mo ago" / "2 years ago" → seconds (roughly), or null. */
  function ageSeconds(text) {
    const m = typeof text === 'string' && AGE.exec(text);
    if (!m) return null;
    const u = m[2].toLowerCase();
    const unit = /^y/.test(u) ? 31536000 : /^mo/.test(u) ? 2592000 : /^w/.test(u) ? 604800 : /^d/.test(u) ? 86400
      : /^h/.test(u) ? 3600 : /^m/.test(u) ? 60 : 1;
    return Number(m[1]) * unit;
  }

  /**
   * True when a playlist runs last part first ("Part 13, Part 12, …"). Goes by part numbers in
   * the titles where at least two neighbours have one, else by upload ages ("3mo ago" growing
   * down the list means newest first). Needs a clear majority; anything unclear is in order.
   * entries: [{ title, text }] in list order (text: anything that holds the age).
   */
  function isNewestFirst(entries) {
    const trend = (values) => {
      let up = 0;
      let down = 0;
      let prev = null;
      for (const v of values) {
        if (v == null) continue;
        if (prev != null && v !== prev) v > prev ? up++ : down++;
        prev = v;
      }
      return { up, down };
    };
    const parts = trend(entries.map((e) => episodeNumber(e.title)));
    if (parts.up + parts.down >= 2) return parts.down >= 2 * parts.up + 1;
    const ages = trend(entries.map((e) => ageSeconds(e.text)));
    return ages.up + ages.down >= 2 && ages.up >= 3 * ages.down + 2;
  }

  return {
    isClock, isRuntimePhrase, isWatchedOf, isDurationText, isVideoCount, maskSeriesCount, isEpisodeRange, parsePosition, parseClock, parseDuration, findClocks, maskClocks, formatClock,
    episodeNumber, ageSeconds, isNewestFirst,
  };
});
